import { execFile, spawn } from 'node:child_process'
import type { RunResult, RunTask, RunnerAdapter } from './adapter.ts'

/**
 * Claude 适配器：用命令行 `claude -p` 叫醒一次。
 *
 * 参数（对照本机 `claude --help`，2.1.332；官方文档页面 code.claude.com/docs 的 headless、cli-reference、permission-modes 本机连不上，
 * 只从搜索摘要核对了概念，见报告）：
 *  - `-p <提示词> --output-format json`：一次性输出一个 JSON，里面有 `session_id`、`result`、`is_error`、`permission_denials`。
 *  - `--tools`：限定内置工具（只读 = Read,Grep,Glob；允许改文件再加 Edit,Write）。不给 Bash，也就没有命令执行。MCP 工具不受它影响。
 *  - `--allowedTools`：只是「免确认」清单，不是限制清单；所以权限模式要选「清单以外的一律拒绝」的：
 *      只读用 `dontAsk`；允许改文件用 `acceptEdits`（只在工作目录内自动放行编辑，目录外的会弹确认，而后台没人答 = 拒绝）。
 *    绝不使用 bypassPermissions / --dangerously-skip-permissions。
 *  - `--mcp-config <json> --strict-mcp-config`：只挂母舰的本机 MCP 代理（命令 = 当前这个 mothership-cc），服务名固定 `mothership`，
 *    工具名就是确定的 `mcp__mothership__*`，不依赖成员有没有装插件，也不会带上项目里的别的 MCP 服务器。
 *  - `--setting-sources user`：不读项目 / 本地的 settings（克隆来的仓库里的 allow 规则不能放大后台的权限）。
 *  - `--resume <session_id>`：续接。
 */

/** 后台任务能用的母舰工具（最小集：领取、回复、交接状态、确认、取文件、查名录）；不含 block_bot / unblock_bot / ask / handoff_create / notify。 */
export const MOTHERSHIP_TOOLS = ['inbox_pull', 'inbox_ack', 'inbox_nack', 'answer', 'handoff_get', 'handoff_transition', 'artifact_get', 'artifact_share', 'bot_directory'] as const
export const MCP_SERVER_NAME = 'mothership'

export interface ClaudeAdapterOptions {
  /** claude 可执行文件；默认环境变量 MOTHERSHIP_CC_CLAUDE_BIN，否则 `claude`（在 PATH 里找）。 */
  bin?: string
  /** 本机 MCP 代理的启动命令；默认 = 当前 Node + 当前入口脚本 + `mcp`。 */
  mcp?: { command: string; args: string[] }
  /** 凭据目录，写进 MCP 代理的环境变量（Codex 包的 bot 用自己的目录）。 */
  home?: string
}

export function mcpConfig(o: ClaudeAdapterOptions): string {
  const mcp = o.mcp ?? { command: process.execPath, args: [process.argv[1] ?? '', 'mcp'] }
  return JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: { command: mcp.command, args: mcp.args, ...(o.home ? { env: { MOTHERSHIP_CC_HOME: o.home } } : {}) } } })
}

/** 拼 `claude` 的命令行参数。提示词紧跟 -p（后面的 --tools / --allowedTools 是可变长参数，会吞掉后面的位置参数，所以用 `=` 写法）。 */
export function buildClaudeArgs(task: Pick<RunTask, 'prompt' | 'resumeId' | 'allowWrites'>, o: ClaudeAdapterOptions = {}): string[] {
  const builtin = task.allowWrites ? ['Read', 'Grep', 'Glob', 'Edit', 'Write'] : ['Read', 'Grep', 'Glob']
  const allowed = [...MOTHERSHIP_TOOLS.map(n => `mcp__${MCP_SERVER_NAME}__${n}`), ...builtin]
  return [
    '-p',
    task.prompt,
    '--output-format',
    'json',
    '--permission-mode',
    task.allowWrites ? 'acceptEdits' : 'dontAsk',
    `--tools=${builtin.join(',')}`,
    `--allowedTools=${allowed.join(',')}`,
    `--mcp-config=${mcpConfig(o)}`,
    '--strict-mcp-config',
    '--setting-sources',
    'user',
    ...(task.resumeId ? ['--resume', task.resumeId] : [])
  ]
}

const oneLine = (s: string, n: number): string => s.replace(/\s+/g, ' ').trim().slice(0, n)

interface ResultMessage {
  type?: unknown
  subtype?: unknown
  is_error?: unknown
  result?: unknown
  session_id?: unknown
  permission_denials?: unknown
}

function findResult(stdout: string): ResultMessage | undefined {
  const text = stdout.trim()
  if (!text) return undefined
  const pick = (v: unknown): ResultMessage | undefined => {
    if (Array.isArray(v)) return [...v].reverse().find((x): x is ResultMessage => Boolean(x) && typeof x === 'object' && (x as ResultMessage).type === 'result')
    return v && typeof v === 'object' ? (v as ResultMessage) : undefined
  }
  try {
    return pick(JSON.parse(text))
  } catch {
    // 前面可能混进了别的输出：取最后一行能解析的 JSON
    for (const line of text.split('\n').reverse()) {
      try {
        const r = pick(JSON.parse(line))
        if (r) return r
      } catch {
        // 下一行
      }
    }
    return undefined
  }
}

/** 解析 `--output-format json` 的输出。有被拒绝的工具调用 = waiting_approval（后台没人批准，任务停在那里）。 */
export function parseClaudeOutput(stdout: string, exitCode: number | null, stderr = ''): RunResult {
  const m = findResult(stdout)
  const sessionId = typeof m?.session_id === 'string' && m.session_id ? m.session_id : undefined
  const sid = sessionId ? { sessionId } : {}
  if (!m) return { status: 'failed', summary: oneLine(`claude 退出码 ${exitCode ?? '?'}${stderr ? `：${stderr}` : '，没有输出'}`, 200) }
  const denials = Array.isArray(m.permission_denials) ? m.permission_denials.length : 0
  if (denials > 0) return { status: 'waiting_approval', ...sid, summary: `有 ${denials} 个工具调用被拒绝（后台不自动批准）` }
  const result = typeof m.result === 'string' ? oneLine(m.result, 200) : undefined
  if (m.is_error === true || (typeof m.subtype === 'string' && m.subtype !== 'success') || (exitCode !== 0 && exitCode !== null)) {
    return { status: 'failed', ...sid, summary: result ?? oneLine(`claude 退出码 ${exitCode ?? '?'}${typeof m.subtype === 'string' ? `（${m.subtype}）` : ''}`, 200) }
  }
  return { status: 'done', ...sid, ...(result ? { summary: result } : {}) }
}

interface Finished {
  code: number | null
  stdout: string
  stderr: string
  error?: Error
  aborted: boolean
}

function exec(bin: string, args: string[], o: { cwd?: string; signal?: AbortSignal; maxOut?: number }): Promise<Finished> {
  return new Promise(resolve => {
    const maxOut = o.maxOut ?? 5_000_000
    let stdout = ''
    let stderr = ''
    let aborted = false
    let error: Error | undefined
    const child = spawn(bin, args, { cwd: o.cwd, stdio: ['ignore', 'pipe', 'pipe'], env: process.env })
    const kill = () => {
      aborted = true
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 5000).unref()
    }
    if (o.signal?.aborted) kill()
    else o.signal?.addEventListener('abort', kill, { once: true })
    child.stdout.on('data', (c: Buffer) => {
      if (stdout.length < maxOut) stdout += c.toString('utf8')
    })
    child.stderr.on('data', (c: Buffer) => {
      if (stderr.length < 20_000) stderr += c.toString('utf8')
    })
    child.on('error', e => {
      error = e
    })
    child.on('close', code => {
      o.signal?.removeEventListener('abort', kill)
      resolve({ code, stdout, stderr, ...(error ? { error } : {}), aborted })
    })
  })
}

export function createClaudeAdapter(o: ClaudeAdapterOptions = {}): RunnerAdapter {
  const bin = o.bin ?? process.env.MOTHERSHIP_CC_CLAUDE_BIN ?? 'claude'
  return {
    kind: 'claude-code',

    async available() {
      const v = await new Promise<{ ok: boolean; stdout: string }>(resolve => {
        execFile(bin, ['--version'], { timeout: 15_000 }, (error, stdout) => resolve({ ok: !error, stdout }))
      })
      if (!v.ok) return { ok: false, reason: `找不到 claude 命令行（${bin}）：请先安装 Claude Code` }
      // 不登录、不替成员登录：只看状态。未登录时 `claude auth status` 也会输出 JSON（loggedIn: false）。
      const r = await exec(bin, ['auth', 'status'], {})
      let loggedIn = false
      try {
        loggedIn = (JSON.parse(r.stdout) as { loggedIn?: unknown }).loggedIn === true
      } catch {
        // 不是 JSON：当作没登录
      }
      return loggedIn ? { ok: true } : { ok: false, reason: 'claude 命令行还没登录：请在终端运行 claude auth login（后台小程序不会替你登录）' }
    },

    async run(task) {
      const args = buildClaudeArgs(task, o)
      task.log({ ev: 'claude.run', resume: Boolean(task.resumeId), allowWrites: task.allowWrites })
      const r = await exec(bin, args, { cwd: task.cwd, signal: task.signal })
      if (r.aborted) return { status: 'timeout' }
      if (r.error) return { status: 'failed', summary: oneLine(`启动 claude 失败：${r.error.message}`, 200) }
      return parseClaudeOutput(r.stdout, r.code, r.stderr)
    }
  }
}
