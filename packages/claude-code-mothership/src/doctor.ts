import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { MothershipClient, RevokedError } from './client.ts'
import { readCredentials, writeCredentials } from './credentials.ts'
import { readRunnerStatus } from './health.ts'
import { ccHome, credentialsPath } from './home.ts'
import { createClaudeAdapter } from './runner/claude.ts'
import { isDirectory, readRunnerConfig } from './runner/config.ts'
import { cliName } from './identity.ts'

/** `mothership-cc doctor`：登录、令牌、母舰连通、插件装好没有。逐项打印 ✓ / ! / ✗；有 ✗ 退出码 1。 */

export type Level = 'ok' | 'warn' | 'fail'
export interface Check {
  level: Level
  name: string
  detail: string
}

const MARK: Record<Level, string> = { ok: '✓', warn: '!', fail: '✗' }

export interface DoctorOptions {
  fetch?: typeof fetch
  /** Claude Code 的配置目录，默认 ~/.claude（测试里换）。 */
  claudeDir?: string
  nodeVersion?: string
  /** 后台接活：检查 claude 命令行（测试里换成假的，不真的跑 claude）。 */
  runnerAvailable?: () => Promise<{ ok: boolean; reason?: string }>
  /** 「Claude Code 插件」这一项的替代：Codex 包传自己的检查；返回 null = 不显示这一项。默认检查 Claude Code 插件。 */
  pluginCheck?: () => Check | null
  /** 「后台接活」这一组的替代（默认按 Claude 的适配器检查）：Codex 包传自己的。 */
  runnerChecks?: () => Promise<Check[]>
  /** 标题里的命令名，默认 mothership-cc。 */
  title?: string
}

/** 后台接活是可选功能：没开就只说一声；开了才检查目录、claude 命令行是否登录、小程序是否在跑。 */
async function runnerChecks(o: DoctorOptions): Promise<Check[]> {
  const home = ccHome()
  const cfg = readRunnerConfig(home)
  const status = readRunnerStatus(home)
  if (!cfg.enabled && !status) return [{ level: 'ok', name: '后台接活', detail: `没开（可选：${cliName()} runner install --cwd <工作目录>；开着值班会话时不需要）` }]
  const checks: Check[] = []
  checks.push(!cfg.cwd ? { level: 'fail', name: '后台接活目录', detail: `开关是开的，但没登记工作目录：${cliName()} runner install --cwd <目录>` } : isDirectory(cfg.cwd) ? { level: 'ok', name: '后台接活目录', detail: `${cfg.cwd}（${cfg.allowWrites ? '允许改文件' : '只读'}）` } : { level: 'fail', name: '后台接活目录', detail: `${cfg.cwd} 不存在` })
  const a = await (o.runnerAvailable ?? (() => createClaudeAdapter({ home }).available()))().catch((error: unknown) => ({ ok: false, reason: error instanceof Error ? error.message : String(error) }))
  checks.push(a.ok ? { level: 'ok', name: 'claude 命令行', detail: '已安装并登录' } : { level: 'fail', name: 'claude 命令行', detail: a.reason ?? '不可用' })
  checks.push(status ? { level: 'ok', name: '后台小程序', detail: `在运行（pid ${status.pid}，状态 ${status.state}）` } : { level: 'warn', name: '后台小程序', detail: '没有在运行：mothership-cc runner status 看 launchd 状态，日志在数据目录的 logs/' })
  return checks
}

function pluginInstalled(claudeDir: string): Check {
  const files = [join(claudeDir, 'plugins', 'installed_plugins.json'), join(claudeDir, 'settings.json')]
  for (const f of files) {
    try {
      if (/mothership@|"mothership"/.test(readFileSync(f, 'utf8'))) return { level: 'ok', name: 'Claude Code 插件', detail: `已安装（在 ${f} 里找到 mothership）` }
    } catch {
      // 文件不存在：看下一个
    }
  }
  const hint = existsSync(claudeDir) ? '没有检测到「母舰」插件：在 Claude Code 里 /plugin marketplace add konglong87/bot-mothership，再 /plugin install mothership@bot-mothership' : `没找到 ${claudeDir}（没装 Claude Code，或配置目录不在默认位置）`
  return { level: 'warn', name: 'Claude Code 插件', detail: hint }
}

export async function runChecks(o: DoctorOptions = {}): Promise<Check[]> {
  const checks: Check[] = []
  const node = o.nodeVersion ?? process.versions.node
  const [maj = 0, min = 0] = node.split('.').map(Number)
  checks.push(maj > 22 || (maj === 22 && min >= 19) ? { level: 'ok', name: 'Node', detail: node } : { level: 'fail', name: 'Node', detail: `${node}：需要 22.19 以上` })

  const creds = readCredentials()
  if (!creds) {
    checks.push({ level: 'fail', name: '登录', detail: `没有登录（${credentialsPath()} 不存在或不完整）：运行 ${cliName()} login --url <母舰地址>` })
  } else {
    checks.push({ level: 'ok', name: '登录', detail: `bot ${creds.botId} @ ${creds.url}` })
    try {
      const mode = statSync(credentialsPath()).mode & 0o777
      checks.push(mode & 0o077 ? { level: 'warn', name: '凭据文件权限', detail: `${mode.toString(8)}：令牌文件应该只有自己能读（chmod 600 ${credentialsPath()}）` } : { level: 'ok', name: '凭据文件权限', detail: '600' })
    } catch {
      // 已经读到过，忽略
    }
    if (creds.expiresAt) {
      const left = Date.parse(creds.expiresAt) - Date.now()
      checks.push(left <= 0 ? { level: 'fail', name: '令牌有效期', detail: `${creds.expiresAt} 已过期：重新 login` } : { level: left < 3 * 86_400_000 ? 'warn' : 'ok', name: '令牌有效期', detail: `${creds.expiresAt}（用着会自动续期）` })
    }
    const client = new MothershipClient({ credentials: creds, timeoutMs: 5000, onTokenRefreshed: writeCredentials, reloadCredentials: readCredentials, ...(o.fetch ? { fetch: o.fetch } : {}) })
    try {
      await client.me()
      checks.push({ level: 'ok', name: '母舰连通', detail: '能连上，令牌被接受' })
      try {
        const s = await client.inboxSummary(1)
        checks.push(s ? { level: 'ok', name: '未读提示', detail: `母舰支持（现在 ${s.unread} 条未读）` } : { level: 'warn', name: '未读提示', detail: '这个母舰还没有 /v1/inbox/summary（需要升级母舰）：打开会话时不会提示未读，其它功能不受影响' })
      } catch (error) {
        checks.push({ level: 'warn', name: '未读提示', detail: `查询失败：${error instanceof Error ? error.message : String(error)}` })
      }
    } catch (error) {
      checks.push(error instanceof RevokedError ? { level: 'fail', name: '母舰连通', detail: '令牌被母舰拒绝（吊销或过期）：重新 login' } : { level: 'fail', name: '母舰连通', detail: `连不上 ${creds.url}：${error instanceof Error ? error.message : String(error)}` })
    }
  }
  const plugin = o.pluginCheck ? o.pluginCheck() : pluginInstalled(o.claudeDir ?? join(homedir(), '.claude'))
  if (plugin) checks.push(plugin)
  checks.push(...(await (o.runnerChecks ? o.runnerChecks() : runnerChecks(o))))
  return checks
}

export async function runDoctor(out: (line: string) => void, o: DoctorOptions = {}): Promise<number> {
  out(`${o.title ?? `${cliName()} doctor`}（数据目录 ${ccHome()}）`)
  const checks = await runChecks(o)
  for (const c of checks) out(`${MARK[c.level]} ${c.name}：${c.detail}`)
  return checks.some(c => c.level === 'fail') ? 1 : 0
}
