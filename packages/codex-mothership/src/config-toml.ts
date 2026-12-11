import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parse } from 'smol-toml'

/**
 * 往 Codex 的 config.toml 加 / 删 `[mcp_servers.mothership]`。
 * 不用「解析再整体重写」（会丢注释和排版），而是在文件末尾追加一段带标记的文本，卸载时按标记原样删掉；
 * 用 TOML 解析器只做校验：改之前文件必须能解析；改完后解析结果必须 = 原来的内容 + 我们这一个表，否则不写。
 */

export const SERVER_NAME = 'mothership'
const BEGIN = '# >>> mothership-codex managed block >>>'
const BEGIN_EOL = '# >>> mothership-codex managed block (eol) >>>'
const END = '# <<< mothership-codex managed block <<<'

export class ConfigError extends Error {}

/**
 * 免审批的母舰工具（和 Claude 后台的免确认清单一致，另加值班、记忆用的本地工具）。
 * Codex 的 on-request 策略下，没有注解的 MCP 工具默认每次都弹审批；这里只对 mothership 这一个服务、按工具放行。
 * 不在清单里的（ask、notify、handoff_create、block_bot、unblock_bot）继续询问；Codex 自身的沙箱和命令审批不变。
 */
export const APPROVED_TOOLS = ['mothership_status', 'mothership_wait', 'team_memory_propose_local', 'inbox_pull', 'inbox_ack', 'inbox_nack', 'answer', 'handoff_get', 'handoff_transition', 'artifact_get', 'artifact_share', 'bot_directory', 'mothership_team'] as const

export interface McpEntry {
  command: string
  args: string[]
  /** 单次工具调用的超时（秒）。值班用的 mothership_wait 要挂很久，默认 60 秒不够。 */
  toolTimeoutSec: number
  /** MCP 代理启动要连母舰、列工具，默认 10 秒偏紧。 */
  startupTimeoutSec: number
}

const q = (s: string): string => JSON.stringify(s) // JSON 字符串转义和 TOML 基本字符串兼容（\" \\ \n \uXXXX）

export function mcpBlock(e: McpEntry, eolAdded: boolean): string {
  return [
    eolAdded ? BEGIN_EOL : BEGIN,
    '# 由 `mothership-codex install` 添加；`mothership-codex uninstall` 会原样删掉这一段。令牌不在这里（在 ~/.config/mothership-codex/credentials.json）。',
    `[mcp_servers.${SERVER_NAME}]`,
    `command = ${q(e.command)}`,
    `args = [${e.args.map(q).join(', ')}]`,
    `tool_timeout_sec = ${e.toolTimeoutSec}`,
    `startup_timeout_sec = ${e.startupTimeoutSec}`,
    ...APPROVED_TOOLS.flatMap(t => ['', `[mcp_servers.${SERVER_NAME}.tools.${t}]`, 'approval_mode = "approve"']),
    END,
    ''
  ].join('\n')
}

interface Located {
  start: number
  /** END 行结束（含换行）的位置。 */
  end: number
  eol: boolean
}

function locate(text: string): Located | null {
  const lines = text.split('\n')
  let offset = 0
  let start = -1
  let eol = false
  for (const line of lines) {
    const t = line.trimEnd()
    if (start < 0 && (t === BEGIN || t === BEGIN_EOL)) {
      start = offset
      eol = t === BEGIN_EOL
    } else if (start >= 0 && t === END) {
      const end = Math.min(offset + line.length + 1, text.length)
      return { start, end, eol }
    }
    offset += line.length + 1
  }
  return null
}

const asTable = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)

function parseToml(text: string, what: string): Record<string, unknown> {
  try {
    return parse(text) as Record<string, unknown>
  } catch (error) {
    throw new ConfigError(`${what} 不是合法的 TOML（${error instanceof Error ? error.message : String(error)}），没有改动它。`)
  }
}

/** 文件里（我们的标记段之外）有没有别人自己写的 mothership 服务。 */
const foreignServer = (parsed: Record<string, unknown>): boolean => asTable(parsed.mcp_servers)?.[SERVER_NAME] !== undefined

export type Change = 'added' | 'updated' | 'unchanged'

/** 纯函数：给定原文，返回加上（或更新）我们那一段以后的全文。 */
export function addServer(original: string, e: McpEntry): { text: string; change: Change } {
  const found = locate(original)
  const before = parseToml(original, 'config.toml')
  if (found) {
    const block = mcpBlock(e, found.eol)
    const text = original.slice(0, found.start) + block + original.slice(found.end)
    if (text === original) return { text, change: 'unchanged' }
    verify(original, text, e)
    return { text, change: 'updated' }
  }
  if (foreignServer(before)) throw new ConfigError(`config.toml 里已经有一个 [mcp_servers.${SERVER_NAME}]（不是本工具添加的），为免覆盖你的配置没有改动。要让本工具接管，请先删掉那一段。`)
  const eolAdded = original.length > 0 && !original.endsWith('\n')
  const text = (eolAdded ? `${original}\n` : original) + (original.length > 0 ? '\n' : '') + mcpBlock(e, eolAdded)
  verify(original, text, e)
  return { text, change: 'added' }
}

/** 删掉我们那一段，其余原样；没有 = removed false。 */
export function removeServer(text: string): { text: string; removed: boolean } {
  const found = locate(text)
  if (!found) return { text, removed: false }
  let head = text.slice(0, found.start)
  if (head.length > 0) head = head.slice(0, -1) // 追加时加的那一个空行
  if (found.eol && head.endsWith('\n')) head = head.slice(0, -1) // 原文件末尾没有换行，是我们补的
  return { text: head + text.slice(found.end), removed: true }
}

/** 解析结果必须 = 原来的内容 + 我们这一个表（其它一个键都不能变）。 */
function verify(original: string, next: string, e: McpEntry): void {
  const expected = structuredClone(parseToml(original, 'config.toml'))
  const servers = asTable(expected.mcp_servers) ?? {}
  servers[SERVER_NAME] = { command: e.command, args: e.args, tool_timeout_sec: e.toolTimeoutSec, startup_timeout_sec: e.startupTimeoutSec, tools: Object.fromEntries(APPROVED_TOOLS.map(t => [t, { approval_mode: 'approve' }])) }
  expected.mcp_servers = servers
  const actual = parseToml(next, '改完的 config.toml')
  if (!isDeepStrictEqual(actual, expected)) throw new ConfigError('改完以后解析结果和预期不一致，没有写入（config.toml 原样保留）。')
}

/** 当前 config.toml 里的状态。 */
export interface ConfigState {
  exists: boolean
  /** 我们的标记段在不在。 */
  managed: boolean
  /** 别人自己写的 mothership 服务。 */
  foreign: boolean
  /** 标记段里的 command 和 args（给 status、doctor 看）。 */
  command?: string
  args?: string[]
  parseError?: string
}

export function inspectConfig(path: string): ConfigState {
  if (!existsSync(path)) return { exists: false, managed: false, foreign: false }
  const text = readFileSync(path, 'utf8')
  const found = locate(text)
  let parsed: Record<string, unknown>
  try {
    parsed = parse(text) as Record<string, unknown>
  } catch (error) {
    return { exists: true, managed: !!found, foreign: false, parseError: error instanceof Error ? error.message : String(error) }
  }
  const entry = asTable(asTable(parsed.mcp_servers)?.[SERVER_NAME])
  const command = typeof entry?.command === 'string' ? entry.command : undefined
  const args = Array.isArray(entry?.args) && entry.args.every(a => typeof a === 'string') ? (entry.args as string[]) : undefined
  return { exists: true, managed: !!found, foreign: !found && entry !== undefined, ...(command ? { command } : {}), ...(args ? { args } : {}) }
}

const stamp = (d = new Date()): string => d.toISOString().replace(/[-:T]/g, '').slice(0, 14)

/** 写文件：软链接指向的真实文件、原权限都保留；先备份；先写临时文件再改名。返回备份路径（原来没有文件 = null）。 */
export function writeWithBackup(path: string, text: string, now: () => Date = () => new Date()): string | null {
  const real = existsSync(path) ? realpathSync(path) : path
  mkdirSync(dirname(real), { recursive: true })
  let backup: string | null = null
  let mode = 0o600
  if (existsSync(real)) {
    mode = statSync(real).mode & 0o777
    const base = join(dirname(real), `${real.split('/').pop()}.mothership-bak-${stamp(now())}`)
    backup = base
    for (let n = 2; existsSync(backup); n += 1) backup = `${base}-${n}` // 同一秒内改两次也不覆盖前一份备份
    copyFileSync(real, backup)
  }
  const tmp = `${real}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, text, { mode })
  try {
    renameSync(tmp, real)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {
      // 临时文件已经没了
    }
    throw error
  }
  return backup
}
