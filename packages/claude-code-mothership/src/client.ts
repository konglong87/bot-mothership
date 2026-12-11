import { PLUGIN_VERSION } from './version.ts'
import type { Credentials } from './credentials.ts'
import { cliName } from './identity.ts'

/** 母舰客户端：C2（值班）、C5（记忆）、hook、MCP 代理共用。凭据和目录函数从这里一并导出。 */
export { ccHome } from './home.ts'
export { readCredentials, writeCredentials } from './credentials.ts'
export type { Credentials } from './credentials.ts'

export interface InboxItem {
  id: string
  kind: 'ask' | 'notify' | 'handoff' | 'broadcast' | 'answer' | string
  from: { id: string; displayName: string }
  preview: string
  createdAt: string
  /** 母舰此刻会不会为这条消息按门铃（轮询的客户端照这个判断要不要自动开干）；老母舰没有这个字段。 */
  wakeable?: boolean
  workItem?: string
  /** 只在交接消息上有，用来续接同一个会话。 */
  handoffId?: string
}

export type WakeEvent = { event: 'started' | 'done' | 'failed' | 'waiting_approval' | 'idle'; messageIds?: string[]; handoffId?: string; detail?: string }

/** 令牌被母舰拒绝（吊销或已过期）：要重新 `mothership-cc login`。 */
export class RevokedError extends Error {
  constructor(message = `令牌被母舰拒绝（吊销或已过期），请重新运行 ${cliName()} login`) {
    super(message)
    this.name = 'RevokedError'
  }
}

/** 母舰返回了非 2xx。 */
export class HttpFailure extends Error {
  readonly status: number
  readonly body: unknown
  constructor(what: string, status: number, body: unknown) {
    super(`${what} → HTTP ${status}${body && typeof body === 'object' && 'message' in body ? `：${String((body as { message: unknown }).message)}` : ''}`)
    this.name = 'HttpFailure'
    this.status = status
    this.body = body
  }
}

export interface ClientOptions {
  credentials: Credentials
  fetch?: typeof fetch
  /** 每个请求的超时，默认 10 秒（hook 传 1 秒）。 */
  timeoutMs?: number
  /** 换了新令牌以后调用：调用方把它写回 credentials.json。 */
  onTokenRefreshed?: (c: Credentials) => void
  /** 换令牌前先看一眼磁盘上的凭据：别的进程（另一个会话的代理）已经换过了就直接用它的，不要再换一次。 */
  reloadCredentials?: () => Credentials | null
  now?: () => number
}

/** 剩余寿命不到这么久就换新令牌（凭据里没有签发时间，算不出「剩 1/3」，固定 7 天）。 */
const REFRESH_BEFORE_MS = 7 * 24 * 3600_000
/** 换过一次以后，至少隔这么久才再换（令牌寿命本来就很短时不要每个请求都换）。 */
const REFRESH_MIN_GAP_MS = 3600_000

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text().catch(() => '')
  try {
    return text ? JSON.parse(text) : undefined
  } catch {
    return text
  }
}

export class MothershipClient {
  private cred: Credentials
  private readonly doFetch: typeof fetch
  private readonly timeoutMs: number
  private readonly onTokenRefreshed: ((c: Credentials) => void) | undefined
  private readonly reload: (() => Credentials | null) | undefined
  private readonly now: () => number
  private refreshing: Promise<void> | undefined
  private lastRefreshAt = 0

  constructor(opts: ClientOptions) {
    this.cred = { ...opts.credentials, url: opts.credentials.url.replace(/\/+$/, '') }
    this.doFetch = opts.fetch ?? fetch
    this.timeoutMs = opts.timeoutMs ?? 10_000
    this.onTokenRefreshed = opts.onTokenRefreshed
    this.reload = opts.reloadCredentials
    this.now = opts.now ?? Date.now
  }

  get url(): string {
    return this.cred.url
  }
  get botId(): string {
    return this.cred.botId
  }
  get instance(): string {
    return this.cred.instance
  }

  /** 带令牌和实例头的 fetch：给 MCP 代理转发 /mcp 用；令牌快过期时先换。 */
  readonly authedFetch: typeof fetch = async (input, init) => {
    await this.maybeRefresh()
    const headers = new Headers(init?.headers)
    headers.set('authorization', `Bearer ${this.cred.token}`)
    headers.set('x-bot-instance', this.cred.instance)
    const res = await this.doFetch(input, { ...init, headers })
    if (res.status === 401) throw new RevokedError()
    return res
  }

  private async call<T>(what: string, path: string, init: RequestInit & { idempotencyKey?: string; tolerate?: readonly number[]; noRefresh?: boolean } = {}): Promise<T | undefined> {
    const { idempotencyKey, tolerate, noRefresh, ...rest } = init
    if (!noRefresh) await this.maybeRefresh()
    const headers: Record<string, string> = { authorization: `Bearer ${this.cred.token}`, 'x-bot-instance': this.cred.instance }
    if (rest.body) headers['content-type'] = 'application/json'
    if (idempotencyKey) headers['idempotency-key'] = idempotencyKey
    const res = await this.doFetch(`${this.cred.url}${path}`, { ...rest, headers: { ...headers, ...(rest.headers as Record<string, string> | undefined) }, signal: rest.signal ?? AbortSignal.timeout(this.timeoutMs) })
    if (res.status === 401) throw new RevokedError(`${what} → 401（令牌被吊销或已过期），请重新运行 ${cliName()} login`)
    if (tolerate?.includes(res.status)) return undefined
    if (!res.ok) throw new HttpFailure(what, res.status, await readBody(res))
    return (await readBody(res)) as T
  }

  // ---- 令牌续期 ----
  private maybeRefresh(): Promise<void> {
    const at = this.cred.expiresAt ? Date.parse(this.cred.expiresAt) : NaN
    if (!Number.isFinite(at) || at - this.now() > REFRESH_BEFORE_MS || this.now() - this.lastRefreshAt < REFRESH_MIN_GAP_MS) return Promise.resolve()
    return (this.refreshing ??= this.doRefresh().finally(() => (this.refreshing = undefined)))
  }

  private async doRefresh(): Promise<void> {
    this.lastRefreshAt = this.now()
    const disk = this.reload?.()
    if (disk && disk.token !== this.cred.token) {
      this.cred = { ...disk, url: disk.url.replace(/\/+$/, '') } // 别的进程换过了
      const at = this.cred.expiresAt ? Date.parse(this.cred.expiresAt) : NaN
      if (!Number.isFinite(at) || at - this.now() > REFRESH_BEFORE_MS) return
    }
    const res = await this.doFetch(`${this.cred.url}/v1/token/refresh`, { method: 'POST', headers: { authorization: `Bearer ${this.cred.token}`, 'x-bot-instance': this.cred.instance, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(this.timeoutMs) })
    if (res.status === 401) throw new RevokedError()
    if (res.status === 409) {
      // 旧令牌已经被换发：新令牌应该已经被别的进程写进磁盘了
      const disk2 = this.reload?.()
      if (disk2 && disk2.token !== this.cred.token) this.cred = { ...disk2, url: disk2.url.replace(/\/+$/, '') }
      return
    }
    if (!res.ok) return // 续期失败不挡正事：令牌还没过期，下次再试
    const b = (await readBody(res)) as { token?: unknown; expiresAt?: unknown } | undefined
    if (!b || typeof b.token !== 'string' || !b.token) return
    const next: Credentials = { ...this.cred, token: b.token }
    if (typeof b.expiresAt === 'string' && b.expiresAt) next.expiresAt = b.expiresAt
    else delete next.expiresAt
    this.cred = next
    this.onTokenRefreshed?.({ ...next })
  }

  // ---- 接口 ----
  me(): Promise<unknown> {
    return this.call('me', '/v1/me')
  }

  /** 只看不领。母舰没有这个接口（404 / 405）或回答格式不对时返回 null。 */
  async inboxSummary(limit = 10): Promise<{ unread: number; items: InboxItem[] } | null> {
    const r = await this.call<{ unread?: unknown; items?: unknown }>('inbox/summary', `/v1/inbox/summary?limit=${Math.max(1, Math.min(50, Math.floor(limit)))}`, { tolerate: [404, 405] })
    if (!r || typeof r !== 'object' || typeof r.unread !== 'number' || !Array.isArray(r.items)) return null
    const items = r.items.flatMap((x): InboxItem[] => {
      const o = x as Partial<InboxItem> | null
      if (!o || typeof o.id !== 'string' || typeof o.kind !== 'string') return []
      const from = o.from && typeof o.from === 'object' ? o.from : undefined
      return [{ id: o.id, kind: o.kind, from: { id: String(from?.id ?? ''), displayName: String(from?.displayName ?? from?.id ?? '') }, preview: typeof o.preview === 'string' ? o.preview : '', createdAt: typeof o.createdAt === 'string' ? o.createdAt : '', ...(typeof o.wakeable === 'boolean' ? { wakeable: o.wakeable } : {}), ...(typeof o.workItem === 'string' && o.workItem ? { workItem: o.workItem } : {}), ...(typeof o.handoffId === 'string' && o.handoffId ? { handoffId: o.handoffId } : {}) }]
    })
    return { unread: r.unread, items }
  }

  /** 健康上报（POST /v1/health）。母舰要求 binding 字段，没给就补 bound。 */
  async health(report: Record<string, unknown>): Promise<void> {
    await this.call('health', '/v1/health', { method: 'POST', body: JSON.stringify({ plugin: `claude-code-mothership/${PLUGIN_VERSION}`, binding: 'bound', wakeups1h: 0, failures1h: 0, ...report }) })
  }

  /** 唤醒结果上报；母舰没有这个接口（404 / 405）时静默。 */
  async reportWake(ev: WakeEvent): Promise<void> {
    await this.call('me/wakes', '/v1/me/wakes', { method: 'POST', body: JSON.stringify(ev), tolerate: [404, 405] })
  }

  /** 租约：acquire / renew = POST（被别的实例占着 = { ok: false }），release = DELETE。 */
  async lease(action: 'acquire' | 'renew' | 'release'): Promise<{ ok: boolean; expiresAt?: number }> {
    if (action === 'release') {
      await this.call('lease', '/v1/lease', { method: 'DELETE' })
      return { ok: true }
    }
    const r = await this.call<{ ok?: boolean; ttlMs?: number }>('lease', '/v1/lease', { method: 'POST', body: JSON.stringify({ instance: this.cred.instance }), tolerate: [409] })
    if (!r) return { ok: false }
    return { ok: r.ok !== false, ...(typeof r.ttlMs === 'number' ? { expiresAt: this.now() + r.ttlMs } : {}) }
  }

  async teamMemory(after: number, limit: number): Promise<{ entries: unknown[]; next: number; scopeEpoch?: string }> {
    const r = await this.call<{ entries?: unknown[]; next?: number; scopeEpoch?: string }>('memory/team', `/v1/memory/team?after=${after}&limit=${limit}&space=team`)
    return { entries: Array.isArray(r?.entries) ? r.entries : [], next: typeof r?.next === 'number' ? r.next : after, ...(typeof r?.scopeEpoch === 'string' && r.scopeEpoch ? { scopeEpoch: r.scopeEpoch } : {}) }
  }

  /** 提议一条团队记忆（母舰按 source 决定直接生效还是进待批准）。idempotencyKey 同时用作 localRef，重试不会重复。 */
  proposeTeamMemory(p: { text: string; topic?: string; scope?: { repos?: string[]; tags?: string[]; roles?: string[] }; source: 'person' | 'bot' }, idempotencyKey: string): Promise<unknown> {
    return this.call('memory/team/proposals', '/v1/memory/team/proposals', {
      method: 'POST',
      idempotencyKey,
      body: JSON.stringify({ space: 'team', op: 'add', text: p.text, ...(p.topic ? { topic: p.topic } : {}), ...(p.scope ? { scope: p.scope } : {}), source: { kind: p.source, id: this.cred.botId }, localRef: idempotencyKey })
    })
  }

  teamMemoryProposals(ids: string[]): Promise<unknown> {
    return this.call('memory/team/proposals', `/v1/memory/team/proposals?ids=${ids.map(encodeURIComponent).join(',')}`)
  }

  pushJournal(rows: unknown[]): Promise<unknown> {
    return this.call('sync/journal', '/v1/sync/journal', { method: 'POST', body: JSON.stringify({ rows }) })
  }

  pullJournal(since: number): Promise<unknown> {
    return this.call('sync/journal', `/v1/sync/journal?since=${since}`)
  }
}
