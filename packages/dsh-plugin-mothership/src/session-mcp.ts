import { createHash } from 'node:crypto'
import type { SessionOwner } from './dsfiles.ts'
import type { Log } from './types.ts'

/**
 * 普通会话（DS Bot 里「DSH Agent」名下的会话）直接用母舰：监听 DSH 的 `agent/created`，给这样的会话挂上母舰的远程 MCP，
 * 不用模型自己去找令牌、写客户端。令牌放在请求头里，只进 mcp-client 的连接配置，不进提示词、不进工具说明、不进日志。
 *
 * 三条铁律（1.1.1 在会话创建的路上抛过一次错，所有 bot 会话都坏了）：
 *  1. 监听本身不抛、不等：登记一下就返回，判断和挂载都在后台做，会话创建一点不被拖慢；所有后台步骤都包在 try/catch 里，失败只记日志。
 *  2. 宁可少挂：只有 state.json 里确认登记在「DSH Agent」名下的会话才挂（sessionOwner = plain）；bot 的会话、群会话、子会话、
 *     还没登记归属的（unknown，包括刚创建的 bot 会话）一律不挂，所以 bot 会话里不会有重复的母舰工具。
 *  3. 挂载有超时：连不上、卡住就放弃，会话照常能用；重试只在后台，隔一阵再试。
 *
 * 只注册白名单里的工具（SESSION_TOOLS）：收件箱类（inbox_*、answer）会拿走 bot 自己的消息，设置 / 屏蔽 / 举报类是 bot 自己的事，
 * 这些一律不注册；白名单之外新增的工具默认也不注册。
 */

/** 普通会话能用的母舰工具（母舰 MCP 里的原名）：发消息、问、派任务、查名录、文件、任务、团队记忆（只读）。 */
export const SESSION_TOOLS: readonly string[] = [
  'bot_directory',
  'notify',
  'ask',
  'artifact_put',
  'artifact_get',
  'artifact_list',
  'artifact_share',
  'handoff_create',
  'handoff_get',
  'task_guide',
  'task_create',
  'task_plan_submit',
  'task_get',
  'task_brief_update',
  'task_close',
  'task_retry_child',
  'team_memory_get'
]

const ALLOWED = new Set(SESSION_TOOLS)

/** 模型看到的工具名是 mcp__<能力名>__<原名>；这个名字在白名单里才注册。 */
export const isSessionTool = (capability: string, publicName: unknown): boolean => {
  const prefix = `mcp__${capability}__`
  return typeof publicName === 'string' && publicName.startsWith(prefix) && ALLOWED.has(publicName.slice(prefix.length))
}

/** 用谁的身份：这台电脑上接入的那个 bot（能力名 = 它在 bot 会话里的能力名，模型看到的工具名两边一样）。 */
export interface SessionIdentity {
  /** 母舰地址（不带 /mcp）。 */
  url: string
  token: string
  capability: string
}

export type SessionMcpState = 'off' | 'no-bot' | 'ready' | 'mounted' | 'error'
export interface SessionMcpStatus {
  state: SessionMcpState
  /** 现在挂着母舰工具的会话数。 */
  mounted: number
  /** state = error 时：最近一次挂载失败的原因（已去掉令牌）。 */
  error?: string
}

interface Fiber {
  await: () => Promise<unknown>
  dispose: () => unknown
}
interface CtxLike {
  tools?: unknown
  extend?: (extra: Record<string, unknown>) => CtxLike
  plugin?: (plugin: unknown, config?: unknown) => Fiber
  effect?: (fn: () => () => unknown, label?: string) => unknown
}
interface AgentLike {
  session?: { id?: unknown }
  ctx?: CtxLike
}

export interface SessionMcpOptions {
  /** 成员的开关（默认开）。 */
  enabled: () => boolean
  /** 现在该用的身份；没接入任何 bot（或令牌已被吊销）= undefined。 */
  identity: () => SessionIdentity | undefined
  /** 这个会话是谁的（读 state.json）。 */
  owner: (sessionId: string) => SessionOwner
  /** 第一个会话出现时提前做的准备（比如把 MCP 客户端加载好）；出错不算。 */
  warm?: () => void
  /** 取 DSH 的 MCP 客户端插件（`loader.import('@deepseek-ai/dsh-mcp-client')` 之后解开的那个）。 */
  loadMcp: () => Promise<unknown>
  log: Log
  /** 等 DS Bot 登记会话归属的最长时间；超过还认不出来就不挂。默认 20 秒。 */
  settleMs?: number
  /** 新会话刚出现时查 state.json 的间隔（前 50 次，约 3 秒；之后逐步拉长到 2 秒）。默认 60 毫秒：DS Bot 登记归属之后尽快挂上，赶在第一轮对话之前。 */
  pollMs?: number
  /** 挂载的总时限。默认 15 秒。 */
  mountTimeoutMs?: number
  /** 挂载失败后多久再试。默认 30 秒。 */
  retryMs?: number
  /** 定时核对：令牌换了、开关关了、身份没了就卸掉或重挂。默认 60 秒。 */
  syncMs?: number
  now?: () => number
}

export interface SessionMcp {
  /** `agent/created` 的监听：永远不抛、不等。 */
  onCreated: (payload: unknown) => void
  /** 开关或接入状态变了：马上核对一遍。 */
  sync: () => void
  status: () => SessionMcpStatus
  stop: () => Promise<void>
}

interface Mounted {
  dispose: () => Promise<void>
  tokenKey: string
}
interface Entry {
  id: string
  agent: AgentLike
  phase: 'deciding' | 'plain' | 'skip'
  deadline: number
  polls: number
  retryAt: number
  timer?: NodeJS.Timeout
  mounted?: Mounted
  busy?: Promise<void>
}

const tokenKeyOf = (token: string): string => createHash('sha256').update(token).digest('hex').slice(0, 16)

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  work.catch(() => {}) // 超时之后它再出错也不算未处理的拒绝
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what}超时（${Math.round(ms / 1000)} 秒）`)), ms)
    timer.unref?.()
    work.then(
      v => {
        clearTimeout(timer)
        resolve(v)
      },
      e => {
        clearTimeout(timer)
        reject(e instanceof Error ? e : new Error(String(e)))
      }
    )
  })
}

export function createSessionMcp(o: SessionMcpOptions): SessionMcp {
  const settleMs = o.settleMs ?? 20_000
  const pollMs = o.pollMs ?? 60
  const mountTimeoutMs = o.mountTimeoutMs ?? 15_000
  const retryMs = o.retryMs ?? 30_000
  const syncMs = o.syncMs ?? 60_000
  const now = o.now ?? Date.now
  const entries = new Map<string, Entry>()
  let stopped = false
  let warmed = false
  let lastError: string | undefined
  const seenLogs = new Set<string>()

  const safe = <T>(fn: () => T, fallback: T): T => {
    try {
      return fn()
    } catch {
      return fallback
    }
  }
  const log = (entry: Record<string, unknown>) => {
    try {
      o.log(entry as Parameters<Log>[0])
    } catch {
      /* 日志写不了不影响工作 */
    }
  }
  /** 同一件事只记一次（比如每分钟重试都失败，不要刷屏）。 */
  const logOnce = (key: string, entry: Record<string, unknown>) => {
    if (seenLogs.has(key)) return
    seenLogs.add(key)
    log(entry)
  }
  /** 错误文字里去掉令牌：当前的、各个会话挂载时用的、以及任何 Bearer 串。 */
  const clean = (error: unknown): string => {
    let text = error instanceof Error ? error.message : String(error)
    const secrets = [safe(() => o.identity()?.token, undefined)].filter((t): t is string => typeof t === 'string' && t.length > 0)
    for (const secret of secrets) text = text.split(secret).join('***')
    return text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer ***').slice(0, 200)
  }

  const disposeMounted = async (entry: Entry): Promise<void> => {
    const mounted = entry.mounted
    entry.mounted = undefined
    if (mounted) await mounted.dispose().catch(() => {})
  }

  const release = (id: string, only?: Entry): void => {
    const entry = entries.get(id)
    if (!entry || (only && entry !== only)) return
    entries.delete(id)
    if (entry.timer) clearTimeout(entry.timer)
    void disposeMounted(entry).catch(() => {})
  }

  const mountInto = async (entry: Entry, identity: SessionIdentity): Promise<Mounted> => {
    const agentCtx = entry.agent.ctx
    if (!agentCtx || typeof agentCtx.extend !== 'function') throw new Error('这个会话没有可挂工具的上下文')
    const tools = agentCtx.tools as { register?: (...args: unknown[]) => unknown } | undefined
    if (!tools || typeof tools.register !== 'function') throw new Error('这个会话没有工具表')
    const mcp = await withTimeout(o.loadMcp(), mountTimeoutMs, '加载 MCP 客户端')
    // 包一层 register：只放白名单里的工具进工具表，其余（收件箱、设置类等）登记成空操作
    const scoped = Object.create(tools) as { register: (...args: unknown[]) => unknown }
    scoped.register = (...args: unknown[]) => (isSessionTool(identity.capability, (args[0] as { name?: unknown } | undefined)?.name) ? tools.register!(...args) : () => {})
    const mountCtx = agentCtx.extend({ tools: scoped })
    if (typeof mountCtx.plugin !== 'function') throw new Error('这个会话不能挂插件')
    const fiber = mountCtx.plugin(mcp, {
      transport: 'streamable-http',
      serverName: identity.capability,
      url: `${identity.url.replace(/\/+$/, '')}/mcp`,
      headers: { Authorization: `Bearer ${identity.token}` },
      failOnStartupError: true,
      startupTimeoutMs: Math.max(1000, mountTimeoutMs - 2000)
    })
    let disposed: Promise<void> | undefined
    const dispose = (): Promise<void> => (disposed ??= Promise.resolve().then(() => fiber.dispose()).then(() => undefined, () => undefined))
    try {
      await withTimeout(fiber.await(), mountTimeoutMs, '连接母舰')
    } catch (error) {
      await dispose()
      throw error
    }
    return { dispose, tokenKey: tokenKeyOf(identity.token) }
  }

  /** 挂（或重挂）一个已确认是普通会话的条目：开关关着、没有身份就什么也不做。同一个条目同一时间只有一个在跑。 */
  const attach = (entry: Entry): void => {
    if (stopped || entry.busy || entry.mounted || entry.phase !== 'plain') return
    if (!safe(() => o.enabled(), false)) return
    const identity = safe(() => o.identity(), undefined)
    if (!identity) return
    entry.busy = (async () => {
      try {
        const mounted = await mountInto(entry, identity)
        if (stopped || entries.get(entry.id) !== entry) {
          await mounted.dispose()
          return
        }
        entry.mounted = mounted
        lastError = undefined
        log({ ev: 'session-mcp.mounted', session: entry.id, capability: identity.capability })
      } catch (error) {
        const reason = clean(error)
        lastError = reason
        entry.retryAt = now() + retryMs
        logOnce(`mount:${reason}`, { ev: 'session-mcp.mount-failed', session: entry.id, reason })
      } finally {
        entry.busy = undefined
      }
    })().catch(() => {
      entry.busy = undefined
    })
  }

  const decide = (entry: Entry): void => {
    entry.timer = undefined
    if (stopped || entries.get(entry.id) !== entry) return
    try {
      const owner = safe(() => o.owner(entry.id), 'unknown' as SessionOwner)
      if (owner === 'bot') {
        entry.phase = 'skip'
        return
      }
      if (owner === 'plain') {
        entry.phase = 'plain'
        attach(entry)
        return
      }
      if (now() >= entry.deadline) {
        entry.phase = 'skip'
        log({ ev: 'session-mcp.skipped', session: entry.id, why: 'owner-unknown' })
        return
      }
      entry.polls += 1
      entry.timer = setTimeout(() => decide(entry), entry.polls <= 50 ? pollMs : Math.min(2000, 300 * (entry.polls - 50)))
      entry.timer.unref?.()
    } catch (error) {
      entry.phase = 'skip'
      log({ ev: 'session-mcp.decide-failed', session: entry.id, reason: clean(error) })
    }
  }

  let syncing = false
  const runSync = async (): Promise<void> => {
    if (stopped || syncing) return
    syncing = true
    try {
      const enabled = safe(() => o.enabled(), false)
      const identity = enabled ? safe(() => o.identity(), undefined) : undefined
      const key = identity ? tokenKeyOf(identity.token) : undefined
      for (const entry of [...entries.values()]) {
        if (entry.mounted && (!identity || entry.mounted.tokenKey !== key)) {
          await disposeMounted(entry) // 令牌换了、开关关了、身份没了：先卸掉；身份还在的话下面马上按新令牌重挂
          log({ ev: 'session-mcp.unmounted', session: entry.id, why: identity ? 'token-changed' : enabled ? 'no-bot' : 'off' })
        }
        if (entry.phase === 'plain' && !entry.mounted && !entry.busy && now() >= entry.retryAt) attach(entry)
      }
    } catch (error) {
      log({ ev: 'session-mcp.sync-failed', reason: clean(error) })
    } finally {
      syncing = false
    }
  }
  const sync = (): void => {
    void runSync()
  }
  const syncTimer = setInterval(sync, syncMs)
  syncTimer.unref?.()

  const onCreated = (payload: unknown): void => {
    try {
      if (stopped) return
      const agent = (payload as { agent?: AgentLike } | null | undefined)?.agent
      const id = agent?.session?.id
      if (!agent || typeof id !== 'string' || id === '') return
      const held = entries.get(id)
      if (held?.agent === agent) return
      if (held) release(id)
      if (!warmed) {
        warmed = true
        safe(() => o.warm?.(), undefined)
      }
      const entry: Entry = { id, agent, phase: 'deciding', deadline: now() + settleMs, polls: 0, retryAt: 0 }
      entries.set(id, entry)
      // 会话结束 / 被卸载时释放（和 DS Bot 自己挂能力的做法一样）
      try {
        agent.ctx?.effect?.(() => () => release(id, entry), 'mothership: session mcp')
      } catch {
        /* 登记不了就靠定时核对和插件卸载时统一释放 */
      }
      entry.timer = setTimeout(() => decide(entry), 0)
      entry.timer.unref?.()
    } catch (error) {
      log({ ev: 'session-mcp.created-failed', reason: clean(error) })
    }
  }

  const status = (): SessionMcpStatus => {
    const mounted = [...entries.values()].filter(e => e.mounted).length
    if (!safe(() => o.enabled(), false)) return { state: 'off', mounted }
    if (!safe(() => o.identity(), undefined)) return { state: 'no-bot', mounted }
    if (mounted === 0 && lastError) return { state: 'error', mounted, error: lastError }
    return { state: mounted > 0 ? 'mounted' : 'ready', mounted }
  }

  const stop = async (): Promise<void> => {
    stopped = true
    clearInterval(syncTimer)
    const all = [...entries.values()]
    entries.clear()
    for (const entry of all) if (entry.timer) clearTimeout(entry.timer)
    await Promise.allSettled(all.map(e => disposeMounted(e)))
  }

  return { onCreated, sync, status, stop }
}
