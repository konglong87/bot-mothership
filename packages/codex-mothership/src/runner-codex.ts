import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { APP_BUNDLE_CODEX, detectCodexVersion, findCodexBinary, inVerifiedRange, runVersion } from './codex-bin.ts'
import type { RunVersion } from './codex-bin.ts'
import type { RunResult, RunTask, RunnerAdapter } from './runner-types.ts'
import { CODEX_PACKAGE_VERSION } from './version.ts'

/**
 * 后台适配器：用桌面端自带的 `codex app-server`（stdio 上的 JSON-RPC，一行一条）替成员开一个 Codex 对话来处理任务。
 * 协议对照官方文档 app-server 页和 `codex app-server generate-json-schema`（0.171）：
 *   initialize → initialized → thread/start 或 thread/resume → turn/start → 读通知直到 turn/completed。
 * 安全：默认只读沙箱；allowWrites 时只开 workspace-write 且可写目录只有 task.cwd；
 * 审批策略固定 on-request——遇到任何要人批准的请求（命令、改文件、额外权限、MCP 工具、向人提问），
 * 一律拒绝并中断本轮，返回 waiting_approval；绝不用 danger-full-access，也绝不自动批准。
 * 对话存在共用的 ~/.codex 里，所以会出现在桌面端的对话列表里（thread id 作为 sessionId，同一个交接下次续接）。
 */

export interface CodexAdapterOptions {
  /** Codex 命令行；默认 MOTHERSHIP_CODEX_BIN → 桌面端自带的 → PATH。 */
  bin?: string
  env?: NodeJS.ProcessEnv
  /** 测试里换成假的 app-server 进程。 */
  spawn?: (bin: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => AppServerProcess
  runVersion?: RunVersion
  /** 指定模型；不指定就用 Codex 自己的配置。 */
  model?: string
  /** 请求 / 中断 / 收尾的等待上限（毫秒）。 */
  rpcTimeoutMs?: number
  /** 限制 `now`，测试用。 */
  homeDir?: string
}

export interface AppServerProcess {
  stdin: Writable
  stdout: Readable
  stderr: Readable
  on(event: 'exit' | 'error', listener: (...args: unknown[]) => void): unknown
  kill(signal?: NodeJS.Signals): boolean
}

const APPROVAL_METHODS = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'item/tool/requestUserInput', 'mcpServer/elicitation/request', 'applyPatchApproval', 'execCommandApproval'])

/** 对每种「要人批准」的服务端请求，回一个「不批准」。 */
function denial(method: string): unknown {
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval':
      return { decision: 'cancel' } // 拒绝并立刻中断本轮
    case 'applyPatchApproval':
    case 'execCommandApproval':
      return { decision: 'denied' }
    case 'item/permissions/requestApproval':
      return { permissions: {} } // 一项权限也不给
    case 'item/tool/requestUserInput':
      return { answers: {} }
    default:
      return { action: 'decline', content: null }
  }
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s)
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e))

class RpcError extends Error {
  readonly code: number | undefined
  /** 是因为 app-server 进程没了。 */
  readonly exited: boolean
  constructor(message: string, code?: number, exited = false) {
    super(message)
    this.code = code
    this.exited = exited
  }
}

interface Rpc {
  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown>
  notify(method: string, params?: unknown): void
  respond(id: unknown, result: unknown): void
  respondError(id: unknown, code: number, message: string): void
  closed: Promise<void>
}

type Message = { id?: unknown; method?: string; params?: unknown; result?: unknown; error?: { code?: number; message?: string } }

function createRpc(child: AppServerProcess, handlers: { onRequest(id: unknown, method: string, params: unknown): void; onNotification(method: string, params: unknown): void }, defaultTimeoutMs: number): Rpc {
  let nextId = 1
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void; timer: NodeJS.Timeout }>()
  let markClosed!: () => void
  const closed = new Promise<void>(r => (markClosed = r))
  const write = (m: Record<string, unknown>): void => {
    if (!child.stdin.writable) return
    child.stdin.write(`${JSON.stringify(m)}\n`)
  }
  const failAll = (why: string): void => {
    for (const [id, p] of pending) {
      clearTimeout(p.timer)
      p.reject(new RpcError(why, undefined, true))
      pending.delete(id)
    }
  }
  const lines = createInterface({ input: child.stdout })
  lines.on('line', line => {
    let m: Message
    try {
      m = JSON.parse(line) as Message
    } catch {
      return
    }
    if (m.method !== undefined && m.id !== undefined) handlers.onRequest(m.id, m.method, m.params)
    else if (m.method !== undefined) handlers.onNotification(m.method, m.params)
    else if (typeof m.id === 'number') {
      const p = pending.get(m.id)
      if (!p) return
      pending.delete(m.id)
      clearTimeout(p.timer)
      if (m.error) p.reject(new RpcError(m.error.message ?? 'JSON-RPC 出错', m.error.code))
      else p.resolve(m.result)
    }
  })
  lines.on('close', () => {
    failAll('codex app-server 已退出')
    markClosed()
  })
  child.stdin.on('error', () => {}) // 对方先退出时写入会报 EPIPE：当作已关闭
  return {
    request(method, params, timeoutMs = defaultTimeoutMs) {
      return new Promise((res, rej) => {
        const id = nextId++
        const timer = setTimeout(() => {
          pending.delete(id)
          rej(new RpcError(`${method} 超时（${timeoutMs} ms）`))
        }, timeoutMs)
        timer.unref?.()
        pending.set(id, { resolve: res, reject: rej, timer })
        write({ method, id, params })
      })
    },
    notify: (method, params) => write({ method, ...(params === undefined ? {} : { params }) }),
    respond: (id, result) => write({ id, result }),
    respondError: (id, code, message) => write({ id, error: { code, message } }),
    closed
  }
}

const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

export function createCodexAdapter(o: CodexAdapterOptions = {}): RunnerAdapter {
  const env = o.env ?? process.env
  const rpcTimeout = o.rpcTimeoutMs ?? 30_000
  const home = o.homeDir ?? homedir()
  const doSpawn = o.spawn ?? ((bin, args, opts) => spawn(bin, args, { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }) as ChildProcess as unknown as AppServerProcess)
  const binary = (): string | null => o.bin ?? findCodexBinary({ env })

  return {
    kind: 'codex',

    async available() {
      const bin = binary()
      if (!bin) return { ok: false, reason: `找不到 Codex 命令行（桌面端自带的在 ${APP_BUNDLE_CODEX}；也可设环境变量 MOTHERSHIP_CODEX_BIN）` }
      const version = await detectCodexVersion(bin, o.runVersion ?? runVersion)
      if (!version) return { ok: false, reason: `${bin} 跑不起来（被系统拦了或损坏？）` }
      return inVerifiedRange(version) ? { ok: true } : { ok: true, reason: `Codex 版本 ${version.raw} 不在核实过的范围，app-server 协议可能有变化` }
    },

    async run(task: RunTask): Promise<RunResult> {
      const bin = binary()
      if (!bin) return { status: 'failed', summary: '找不到 Codex 命令行' }
      const cwd = resolve(task.cwd)
      if (task.allowWrites && (cwd === '/' || cwd === resolve(home))) return { status: 'failed', summary: `拒绝在 ${cwd} 开放写入：可写目录必须是具体的项目目录` }
      const writes = task.allowWrites
      const sandbox = writes ? 'workspace-write' : 'read-only'
      const sandboxPolicy = writes ? { type: 'workspaceWrite', writableRoots: [cwd], networkAccess: false, excludeSlashTmp: true, excludeTmpdirEnvVar: true } : { type: 'readOnly', networkAccess: false }
      const approvalPolicy = 'on-request'

      let child: AppServerProcess
      try {
        child = doSpawn(bin, ['app-server'], { cwd, env })
      } catch (error) {
        return { status: 'failed', summary: `启动 codex app-server 失败：${errMsg(error)}` }
      }
      const stderrTail: string[] = []
      child.stderr.on('data', (d: Buffer | string) => {
        stderrTail.push(String(d))
        if (stderrTail.length > 20) stderrTail.shift()
      })

      let threadId: string | undefined
      let turnId: string | undefined
      let lastAgentText = ''
      let finalAgentText = ''
      let result: RunResult | undefined
      let resolveDone!: () => void
      const done = new Promise<void>(r => (resolveDone = r))
      const finish = (r: RunResult): void => {
        if (result) return
        result = { ...r, ...(threadId ? { sessionId: threadId } : {}) }
        resolveDone()
      }
      const earlyCompleted = new Map<string, Record<string, unknown>>()

      const onTurnCompleted = (turn: Record<string, unknown>): void => {
        const status = turn.status
        const summary = clip((finalAgentText || lastAgentText).trim(), 500)
        if (status === 'completed') finish({ status: 'done', ...(summary ? { summary } : {}) })
        else {
          const err = asObj(turn.error).message
          finish({ status: 'failed', summary: clip(typeof err === 'string' && err ? err : status === 'interrupted' ? '这一轮被中断了' : 'Codex 这一轮失败了', 500) })
        }
      }

      const rpc = createRpc(
        child,
        {
          onRequest(id, method, params) {
            if (APPROVAL_METHODS.has(method)) {
              rpc.respond(id, denial(method))
              const p = asObj(params)
              const what = typeof p.command === 'string' ? `命令：${clip(p.command, 120)}` : typeof p.reason === 'string' ? clip(p.reason, 120) : method
              task.log({ ev: 'runner.codex.approval-denied', method })
              finish({ status: 'waiting_approval', summary: `Codex 要求批准（已拒绝，没有执行）：${what}` })
            } else {
              rpc.respondError(id, -32601, `不支持 ${method}`) // 不认识的服务端请求：不处理（不会批准任何东西）
            }
          },
          onNotification(method, params) {
            const p = asObj(params)
            if (method === 'item/completed') {
              const item = asObj(p.item)
              if (item.type === 'agentMessage' && typeof item.text === 'string') {
                lastAgentText = item.text
                if (item.phase === 'final_answer') finalAgentText = item.text
              }
            } else if (method === 'turn/completed') {
              const turn = asObj(p.turn)
              const id = typeof turn.id === 'string' ? turn.id : undefined
              if (turnId === undefined && id) earlyCompleted.set(id, turn)
              else if (!id || id === turnId) onTurnCompleted(turn)
            } else if (method === 'error') {
              const err = asObj(p.error)
              if (p.willRetry !== true) task.log({ ev: 'runner.codex.error', message: typeof err.message === 'string' ? clip(err.message, 200) : undefined })
            }
          }
        },
        rpcTimeout
      )

      const exitSummary = (): string => {
        const tail = clip(stderrTail.join('').trim().slice(-300), 300)
        return `codex app-server 意外退出${tail ? `：${tail}` : ''}`
      }
      child.on('exit', () => setTimeout(() => finish({ status: 'failed', summary: exitSummary() }), 50)) // 等 stderr 的最后几行到齐
      child.on('error', error => finish({ status: 'failed', summary: `codex app-server 出错：${errMsg(error)}` }))

      const timer = setTimeout(() => finish({ status: 'timeout', summary: `超过 ${Math.round(task.timeoutMs / 60000)} 分钟没有完成，已中断` }), task.timeoutMs)
      const onAbort = (): void => finish({ status: 'failed', summary: '已取消' })
      if (task.signal.aborted) onAbort()
      else task.signal.addEventListener('abort', onAbort, { once: true })

      try {
        await Promise.race([
          (async () => {
            await rpc.request('initialize', { clientInfo: { name: 'mothership_runner', title: 'Mothership runner', version: CODEX_PACKAGE_VERSION } })
            rpc.notify('initialized')
            const common = { cwd, approvalPolicy, sandbox, ...(o.model ? { model: o.model } : {}) }
            const started = asObj(await rpc.request(task.resumeId ? 'thread/resume' : 'thread/start', task.resumeId ? { threadId: task.resumeId, ...common } : { ...common, serviceName: 'mothership_runner' }))
            const id = asObj(started.thread).id
            if (typeof id !== 'string') throw new RpcError('app-server 的回答里没有对话 id')
            threadId = id
            if (!task.resumeId) void rpc.request('thread/name/set', { threadId: id, name: '母舰任务' }).catch(() => {}) // 方便在桌面端对话列表里认出来
            const turn = asObj(asObj(await rpc.request('turn/start', { threadId: id, input: [{ type: 'text', text: task.prompt }], cwd, approvalPolicy, sandboxPolicy })).turn)
            turnId = typeof turn.id === 'string' ? turn.id : undefined
            const early = turnId ? earlyCompleted.get(turnId) : undefined
            if (early) onTurnCompleted(early)
            await done
          })(),
          done
        ])
      } catch (error) {
        if (error instanceof RpcError && error.exited) await new Promise(r => setTimeout(r, 100))
        finish({ status: 'failed', summary: error instanceof RpcError && error.exited ? exitSummary() : clip(errMsg(error), 500) })
      } finally {
        clearTimeout(timer)
        task.signal.removeEventListener('abort', onAbort)
        await shutdown(child, rpc, threadId, turnId, result?.status !== 'done')
      }
      return result ?? { status: 'failed', summary: '没有结果' }
    }
  }
}

/** 收尾：没做完的回合先中断，再关 stdin、结束进程。对话本身保留（不归档、不删除）。 */
async function shutdown(child: AppServerProcess, rpc: Rpc, threadId: string | undefined, turnId: string | undefined, interrupt: boolean): Promise<void> {
  try {
    if (interrupt && threadId && turnId) await rpc.request('turn/interrupt', { threadId, turnId }, 3000).catch(() => {})
    child.stdin.end()
  } catch {
    // 已经关了
  }
  const exited = Promise.race([rpc.closed, new Promise<void>(r => setTimeout(r, 2000).unref?.())])
  await exited
  child.kill('SIGTERM')
  setTimeout(() => child.kill('SIGKILL'), 3000).unref?.()
}
