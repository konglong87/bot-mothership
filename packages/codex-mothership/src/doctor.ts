import { accessSync, constants } from 'node:fs'
import { delimiter, join } from 'node:path'
import { readRunnerStatus } from 'claude-code-mothership/src/health.ts'
import { ccHome } from 'claude-code-mothership/src/home.ts'
import { isDirectory, readRunnerConfig } from 'claude-code-mothership/src/runner/config.ts'
import { createCodexAdapter } from './runner-codex.ts'
import { inVerifiedRange, VERIFIED_RANGE } from './codex-bin.ts'
import type { Version } from './codex-bin.ts'
import { inspectConfig } from './config-toml.ts'
import { statusAll } from './install.ts'
import { configTomlPath } from './paths.ts'

/** Codex 这一侧的自检（装没装好、Codex 版本、命令在不在 PATH 上）；登录和母舰连通交给核心包的 doctor。 */

export type Level = 'ok' | 'warn' | 'fail'
export interface Check {
  level: Level
  name: string
  detail: string
}

export const MARK: Record<Level, string> = { ok: '✓', warn: '!', fail: '✗' }

export interface CodexDoctorOptions {
  codexHome: string
  skillsDir: string
  bin: string | null
  version: Version | null
  env?: NodeJS.ProcessEnv
  isExecutable?: (path: string) => boolean
}

const isReadable = (p: string): boolean => {
  try {
    accessSync(p, constants.R_OK)
    return true
  } catch {
    return false
  }
}

const isExec = (p: string): boolean => {
  try {
    accessSync(p, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function onPath(command: string, env: NodeJS.ProcessEnv, ok: (p: string) => boolean): string | null {
  if (command.includes('/')) return ok(command) ? command : null
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (dir && ok(join(dir, command))) return join(dir, command)
  }
  return null
}

export function codexChecks(o: CodexDoctorOptions): Check[] {
  const checks: Check[] = []
  const env = o.env ?? process.env
  const ok = o.isExecutable ?? isExec
  if (!o.bin) checks.push({ level: 'warn', name: 'Codex 命令行', detail: '没找到（桌面端自带的在 /Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex；也可设 MOTHERSHIP_CODEX_BIN）：装 hooks 和技能时无法确认版本，只会装 MCP' })
  else if (!o.version) checks.push({ level: 'warn', name: 'Codex 命令行', detail: `${o.bin} 跑不起来（被系统拦了或损坏？）：版本未知，装 hooks 和技能时只装 MCP` })
  else if (!inVerifiedRange(o.version)) checks.push({ level: 'warn', name: 'Codex 版本', detail: `${o.version.raw}：不在核实过的范围（${VERIFIED_RANGE.min.join('.')} ≤ 版本 < ${VERIFIED_RANGE.maxExclusive.join('.')}），hooks 和技能的格式没核实过` })
  else checks.push({ level: 'ok', name: 'Codex 版本', detail: `${o.version.raw}（${o.bin}）` })

  const s = statusAll({ codexHome: o.codexHome, skillsDir: o.skillsDir, version: o.version, bin: o.bin })
  checks.push(
    s.mcp === 'installed' ? { level: 'ok', name: 'MCP 配置', detail: s.lines[1]! } : { level: s.mcp === 'unreadable' ? 'fail' : 'warn', name: 'MCP 配置', detail: `${s.lines[1]!}${s.mcp === 'missing' ? '：运行 mothership-codex install' : ''}` }
  )
  checks.push(s.hooks === 'installed' ? { level: 'ok', name: 'Hooks', detail: s.lines[2]! } : { level: s.hooks === 'unreadable' ? 'fail' : 'warn', name: 'Hooks', detail: `${s.lines[2]!}${s.hooks === 'missing' || s.hooks === 'partial' ? '：运行 mothership-codex install' : ''}` })
  checks.push(s.skills.missing.length === 0 && s.skills.foreign.length === 0 ? { level: 'ok', name: '技能', detail: s.lines[3]! } : { level: 'warn', name: '技能', detail: s.lines[3]! })

  // 配置里写的启动命令现在还在不在（node 升级、包搬家都会让绝对路径失效；裸命令要在 PATH 上）
  const cfg = inspectConfig(configTomlPath(o.codexHome))
  if (cfg.managed && cfg.command) {
    const missing: string[] = []
    if (!onPath(cfg.command, env, ok)) missing.push(cfg.command)
    const entry = cfg.args?.[0]
    // 入口脚本是 node 的参数，只要读得到就行（打包文件没有可执行位）
    if (entry && entry.startsWith('/') && !(o.isExecutable ? ok(entry) : isReadable(entry))) missing.push(entry)
    checks.push(missing.length === 0 ? { level: 'ok', name: 'MCP 启动命令', detail: [cfg.command, ...(cfg.args ?? [])].join(' ') } : { level: 'fail', name: 'MCP 启动命令', detail: `${missing.join('、')} 不存在或不可执行：Codex 启动不了母舰 MCP 服务。重新运行 mothership-codex install（node 升级或包搬了家会这样）` })
  }
  return checks
}

/** 后台接活（Codex 版）：没开就只说一声；开了才检查目录、codex 能不能跑、小程序是否在跑。 */
export async function codexRunnerChecks(available: () => Promise<{ ok: boolean; reason?: string }> = () => createCodexAdapter().available()): Promise<Check[]> {
  const home = ccHome()
  const cfg = readRunnerConfig(home)
  const status = readRunnerStatus(home)
  if (!cfg.enabled && !status) return [{ level: 'ok', name: '后台接活', detail: '没开（可选：mothership-codex runner install --cwd <工作目录>；开着值班会话时不需要）' }]
  const checks: Check[] = []
  checks.push(!cfg.cwd ? { level: 'fail', name: '后台接活目录', detail: '开关是开的，但没登记工作目录：mothership-codex runner install --cwd <目录>' } : isDirectory(cfg.cwd) ? { level: 'ok', name: '后台接活目录', detail: `${cfg.cwd}（${cfg.allowWrites ? '允许改文件' : '只读'}）` } : { level: 'fail', name: '后台接活目录', detail: `${cfg.cwd} 不存在` })
  const a = await available().catch((error: unknown) => ({ ok: false, reason: error instanceof Error ? error.message : String(error) }))
  checks.push(a.ok ? { level: 'ok', name: 'codex 命令行', detail: a.reason ?? '可用（和桌面端共用登录）' } : { level: 'fail', name: 'codex 命令行', detail: a.reason ?? '不可用' })
  checks.push(status ? { level: 'ok', name: '后台小程序', detail: `在运行（pid ${status.pid}，状态 ${status.state}）` } : { level: 'warn', name: '后台小程序', detail: '没有在运行：mothership-codex runner status 看 launchd 状态，日志在数据目录的 logs/' })
  return checks
}
