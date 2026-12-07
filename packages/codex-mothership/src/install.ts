import { existsSync, readFileSync } from 'node:fs'
import { inVerifiedRange, VERIFIED_RANGE } from './codex-bin.ts'
import type { Version } from './codex-bin.ts'
import { ConfigError, addServer, inspectConfig, removeServer, writeWithBackup } from './config-toml.ts'
import { HOOK_EVENTS, inspectHooks, installHooks, uninstallHooks } from './hooks-file.ts'
import { shellJoin } from './launcher.ts'
import { configTomlPath, hooksJsonPath } from './paths.ts'
import { inspectSkills, installSkills, uninstallSkills } from './skills.ts'

export interface InstallOptions {
  codexHome: string
  skillsDir: string
  /** 启动命令前缀（不含子命令），写进 config.toml 和 hooks.json；默认 `['mothership-codex']`（要在 Codex 启动它的环境的 PATH 上）。cli 默认传绝对路径：[node, dist 单文件]。 */
  launcher?: string[]
  toolTimeoutSec?: number
  startupTimeoutSec?: number
  /** 已经查到的 Codex 版本（null = 找不到命令或跑不起来）。 */
  version: Version | null
  /** 不管版本，hooks 和技能也装（版本核实范围之外的，自担风险）。 */
  force?: boolean
  now?: () => Date
}

export interface Step {
  name: 'mcp' | 'hooks' | 'skills'
  status: 'done' | 'skipped' | 'unchanged' | 'failed'
  detail: string
}

export interface Report {
  ok: boolean
  steps: Step[]
  backups: string[]
  /** 给人看的几行。 */
  lines: string[]
}

export const DEFAULT_COMMAND = 'mothership-codex'
export const DEFAULT_TOOL_TIMEOUT_SEC = 1800
export const DEFAULT_STARTUP_TIMEOUT_SEC = 30

const MARK = { done: '✓', unchanged: '=', skipped: '!', failed: '✗' } as const
const rangeText = (): string => `${VERIFIED_RANGE.min.join('.')} ≤ 版本 < ${VERIFIED_RANGE.maxExclusive.join('.')}`
const versionText = (v: Version | null): string => (v ? v.raw : '找不到 / 跑不起来')
const errText = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const readIfExists = (path: string): string => (existsSync(path) ? readFileSync(path, 'utf8') : '')

export function installAll(o: InstallOptions): Report {
  const launcher = o.launcher && o.launcher.length > 0 ? o.launcher : [DEFAULT_COMMAND]
  const steps: Step[] = []
  const backups: string[] = []
  const cfg = configTomlPath(o.codexHome)

  try {
    const r = addServer(readIfExists(cfg), { command: launcher[0]!, args: [...launcher.slice(1), 'mcp'], toolTimeoutSec: o.toolTimeoutSec ?? DEFAULT_TOOL_TIMEOUT_SEC, startupTimeoutSec: o.startupTimeoutSec ?? DEFAULT_STARTUP_TIMEOUT_SEC })
    if (r.change === 'unchanged') steps.push({ name: 'mcp', status: 'unchanged', detail: `${cfg} 里已经是最新的` })
    else {
      const backup = writeWithBackup(cfg, r.text, o.now)
      if (backup) backups.push(backup)
      steps.push({ name: 'mcp', status: 'done', detail: `${r.change === 'added' ? '已添加' : '已更新'} [mcp_servers.mothership] 到 ${cfg}${backup ? `（备份：${backup}）` : ''}` })
    }
  } catch (error) {
    steps.push({ name: 'mcp', status: 'failed', detail: error instanceof ConfigError ? error.message : `写 ${cfg} 失败：${errText(error)}` })
  }

  if (o.force !== true && !inVerifiedRange(o.version)) {
    const why = `Codex 版本 ${versionText(o.version)} 不在核实过的范围（${rangeText()}）：只装了 MCP，没动 hooks 和技能。要装可以加 --force（自担风险）。`
    steps.push({ name: 'hooks', status: 'skipped', detail: why }, { name: 'skills', status: 'skipped', detail: why })
  } else {
    try {
      const r = installHooks(hooksJsonPath(o.codexHome), shellJoin(launcher), o.now)
      if (r.backup) backups.push(r.backup)
      steps.push({ name: 'hooks', status: r.change === 'unchanged' ? 'unchanged' : 'done', detail: r.change === 'unchanged' ? 'hooks.json 里已经是最新的' : `已${r.change === 'added' ? '添加' : '更新'} SessionStart、UserPromptSubmit 两个 hook 到 ${hooksJsonPath(o.codexHome)}${r.backup ? `（备份：${r.backup}）` : ''}` })
    } catch (error) {
      steps.push({ name: 'hooks', status: 'failed', detail: errText(error) })
    }
    try {
      const r = installSkills(o.skillsDir)
      steps.push({ name: 'skills', status: r.installed.length > 0 ? 'done' : 'skipped', detail: `已装 ${r.installed.map(n => `$${n}`).join('、') || '（无）'} 到 ${o.skillsDir}${r.skipped.length > 0 ? `；${r.skipped.join('、')} 已有同名技能（不是本工具装的），没有覆盖` : ''}` })
    } catch (error) {
      steps.push({ name: 'skills', status: 'failed', detail: `装技能失败：${errText(error)}` })
    }
  }

  const lines = steps.map(s => `${MARK[s.status]} ${s.name}：${s.detail}`)
  const ok = steps.every(s => s.status !== 'failed')
  if (ok) {
    lines.push('', '接下来：', '  1. 终端运行 mothership-codex login --url <母舰地址>（登录码要管理员批准）；')
    const hooked = steps.some(s => s.name === 'hooks' && (s.status === 'done' || s.status === 'unchanged'))
    lines.push(hooked ? '  2. 重开 Codex（桌面端 / 命令行）。第一次会提示 hooks 需要审核：命令行里输入 /hooks，桌面端点「Review hooks」或 设置 > Hooks，信任母舰的两个 hook；' : '  2. 重开 Codex。')
    lines.push('  3. 值班会话：新开一个对话，输入 $mothership-duty。')
  }
  return { ok, steps, backups, lines }
}

export function uninstallAll(o: { codexHome: string; skillsDir: string; now?: () => Date }): Report {
  const steps: Step[] = []
  const backups: string[] = []
  const cfg = configTomlPath(o.codexHome)
  try {
    if (!existsSync(cfg)) steps.push({ name: 'mcp', status: 'unchanged', detail: `${cfg} 不存在` })
    else {
      const r = removeServer(readFileSync(cfg, 'utf8'))
      if (!r.removed) steps.push({ name: 'mcp', status: 'unchanged', detail: '没有找到本工具添加的 MCP 配置' })
      else {
        const backup = writeWithBackup(cfg, r.text, o.now)
        if (backup) backups.push(backup)
        steps.push({ name: 'mcp', status: 'done', detail: `已从 ${cfg} 删掉 [mcp_servers.mothership]（其余内容原样；备份：${backup}）` })
      }
    }
  } catch (error) {
    steps.push({ name: 'mcp', status: 'failed', detail: errText(error) })
  }
  try {
    const r = uninstallHooks(hooksJsonPath(o.codexHome), o.now)
    if (r.backup) backups.push(r.backup)
    steps.push({ name: 'hooks', status: r.removed ? 'done' : 'unchanged', detail: r.removed ? (r.deletedFile ? 'hooks.json 是本工具建的，已删除' : `已从 hooks.json 删掉母舰的 hook（别人的 hook 原样保留${r.backup ? `；备份：${r.backup}` : ''}）`) : '没有找到本工具添加的 hook' })
  } catch (error) {
    steps.push({ name: 'hooks', status: 'failed', detail: errText(error) })
  }
  try {
    const r = uninstallSkills(o.skillsDir)
    steps.push({ name: 'skills', status: r.removed.length > 0 ? 'done' : 'unchanged', detail: r.removed.length > 0 ? `已删掉技能 ${r.removed.map(n => `$${n}`).join('、')}${r.kept.length > 0 ? `；${r.kept.join('、')} 不是本工具装的，保留` : ''}` : '没有找到本工具装的技能' })
  } catch (error) {
    steps.push({ name: 'skills', status: 'failed', detail: errText(error) })
  }
  const lines = [...steps.map(s => `${MARK[s.status]} ${s.name}：${s.detail}`), '登录凭据没有动（要删用 mothership-codex logout）。']
  return { ok: steps.every(s => s.status !== 'failed'), steps, backups, lines }
}

export interface StatusReport {
  mcp: 'installed' | 'missing' | 'foreign' | 'unreadable'
  hooks: 'installed' | 'partial' | 'missing' | 'unreadable'
  skills: { present: string[]; missing: string[]; foreign: string[] }
  lines: string[]
}

export function statusAll(o: { codexHome: string; skillsDir: string; version: Version | null; bin: string | null }): StatusReport {
  const cfg = inspectConfig(configTomlPath(o.codexHome))
  const hooks = inspectHooks(hooksJsonPath(o.codexHome))
  const skills = inspectSkills(o.skillsDir)
  const mcp: StatusReport['mcp'] = cfg.parseError ? 'unreadable' : cfg.managed ? 'installed' : cfg.foreign ? 'foreign' : 'missing'
  const n = HOOK_EVENTS.filter(e => hooks.installed[e]).length
  const hooksState: StatusReport['hooks'] = hooks.error ? 'unreadable' : n === HOOK_EVENTS.length ? 'installed' : n > 0 ? 'partial' : 'missing'
  const lines = [
    `Codex 命令行：${o.bin ?? '没找到'}（版本 ${versionText(o.version)}${inVerifiedRange(o.version) ? '，在核实范围内' : `，不在核实范围 ${rangeText()}`}）`,
    `MCP（${configTomlPath(o.codexHome)}）：${{ installed: `已装${cfg.command ? `（command = ${cfg.command}）` : ''}`, missing: '没装', foreign: '有一个不是本工具添加的 [mcp_servers.mothership]', unreadable: `config.toml 解析失败：${cfg.parseError ?? ''}` }[mcp]}`,
    `Hooks（${hooksJsonPath(o.codexHome)}）：${{ installed: '已装（别忘了在 Codex 里审核信任）', partial: '只装了一部分', missing: '没装', unreadable: `hooks.json 读取失败：${hooks.error ?? ''}` }[hooksState]}`,
    `技能（${o.skillsDir}）：已装 ${skills.present.map(s => `$${s}`).join('、') || '无'}${skills.missing.length > 0 ? `；缺 ${skills.missing.map(s => `$${s}`).join('、')}` : ''}${skills.foreign.length > 0 ? `；${skills.foreign.join('、')} 是别人的同名技能` : ''}`
  ]
  return { mcp, hooks: hooksState, skills, lines }
}
