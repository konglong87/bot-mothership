import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { BindingStatus } from './binding.ts'
import type { ResolvedConfig } from './config.ts'
import { addMcpCapability, capabilityHealth, dsHostRunning, writeSecret, defaultSecretName } from './dsfiles.ts'
import { DsBotClient } from './dsbot.ts'
import { MothershipClient } from './mothership.ts'
import { avatarHash, currentProfile } from './profile.ts'
import { PluginStore, newInstance } from './store.ts'
import type { PendingCapability, StoredConnection } from './store.ts'
import { HttpFailure } from './types.ts'
import type { Credentials, Log } from './types.ts'

/**
 * 「接入母舰」页面背后的逻辑（不含 HTTP，HTTP 在 web.ts）：
 *   check    用成员填的 DS Bot API 令牌列出本机 bot
 *   connect  邀请链接 → 兑换令牌 → 写凭据和接入结果 → 令牌放进 DS Bot Secrets → 记下「待挂能力」→ 让运行时连上母舰
 *   finish   接入时 Secrets 没写成的，再试一次
 *   status   页面显示的状态（不含任何令牌）
 *
 * 为什么最后要成员「退出并重新打开一次 App」（实测，DSH 桌面版 0.2.3-alpha.2 + ds-bot 0.4.3）：
 *   ds-bot 的宿主启动时读一次 secrets.json 和 state.json，运行中不再读（拿到锁的宿主认为只有自己在写）。
 *   所以运行中写进去的令牌（Secrets）它看不见；让 bot 自己用 save_capability / attach_capability 挂能力（试过）能挂上，
 *   但令牌看不见，MCP 连不上，照样要重启——还多一条对话噪音和对模型听话的依赖。于是只做确定的办法：
 *   令牌写进 secrets.json，能力记成「待挂」，下次启动时插件在 ds-bot 读 state.json 之前（它还没拿 state.lock）补上。
 */

export const CAPABILITY_NAME = 'mothership'
const MAX_FIELD = 400

// ---------------------------------------------------------------- 邀请链接

export type InviteParse = { ok: true; mothershipUrl: string; code: string } | { ok: false; message: string }

const BAD_LINK = '邀请链接看不懂。请把管理员发给你的完整链接粘贴进来，形如 https://…/join/msi_…'

/** `<母舰地址>/join/<code>`（code 以 msi_ 开头）→ 地址和 code。地址只收 http(s)，不能带账号密码。 */
export function parseInvite(link: unknown): InviteParse {
  if (typeof link !== 'string' || link.length > MAX_FIELD) return { ok: false, message: BAD_LINK }
  let url: URL
  try {
    url = new URL(link.trim())
  } catch {
    return { ok: false, message: BAD_LINK }
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return { ok: false, message: BAD_LINK }
  const m = /^(.*)\/join\/(msi_[A-Za-z0-9_-]{4,200})\/?$/.exec(url.pathname)
  if (!m) return { ok: false, message: BAD_LINK }
  return { ok: true, mothershipUrl: `${url.origin}${m[1]}`.replace(/\/+$/, ''), code: m[2]! }
}

// ---------------------------------------------------------------- 给人看的错误

/** 兑换邀请码失败：404 无效、410 已用 / 过期 / 作废、409 bot id 被占、429 太频繁。 */
export function redeemMessage(error: unknown, mothershipUrl: string): string {
  if (error instanceof HttpFailure) {
    switch (error.status) {
      case 404:
        return '这个邀请码无效。请向管理员要一个新的邀请链接。'
      case 410:
        return '这个邀请码已经用过、已过期，或者被管理员作废了。请向管理员要一个新的邀请链接。'
      case 409:
        return '母舰里已经有一个同名的 bot（名字被占用了）。请换一个 bot，或者请管理员处理。'
      case 429:
        return '操作太频繁了，请过几分钟再试。'
      default:
        return error.status >= 500 ? '母舰暂时出错了，请稍后再试。' : `母舰没有接受这次接入（错误 ${error.status}）。请把这句话发给管理员。`
    }
  }
  return `连不上母舰（${mothershipUrl}）。请检查链接里的地址和你的网络。`
}

const DS_OFF = '连不上 DS Bot 的本机接口。请先在 DS Bot 里打开 API：设置 → Connect → API。'
const DS_TOKEN = 'DS Bot 的令牌不对，或者权限不够。请在 DS Bot 里重新新建一个：设置 → Connect → API → 新建令牌，名字填「母舰」，权限勾 read、message、memory:write。'

export function dsMessage(error: unknown): string {
  if (error instanceof HttpFailure) return error.status === 401 || error.status === 403 ? DS_TOKEN : `DS Bot 的本机接口出错了（错误 ${error.status}）。`
  return DS_OFF
}

// ---------------------------------------------------------------- DS Bot 本机接口的令牌

const writeAtomic = (path: string, content: string): void => {
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 })
  const temp = `${path}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`
  writeFileSync(temp, content, { mode: 0o600 })
  chmodSync(temp, 0o600)
  renameSync(temp, path)
}

// ---------------------------------------------------------------- 状态

/** ready 就绪 / pending-restart 等重开 App / missing 没有 / error 出错（带原因）/ unknown 读不了 state.json。和健康上报里的 capability 一致。 */
export type CapabilityStatus = 'ready' | 'pending-restart' | 'missing' | 'error' | 'unknown'

export interface ConnectStatus {
  /** managed = 配置文件里写了（页面只看状态）；pending = 还没接入；connected = 页面接入过。 */
  mode: 'managed' | 'pending' | 'connected'
  /** 接入的 bot 列表（页面接入只有一个；配置文件管理的可能有多个）。 */
  bindings: Array<{
    localBotId: string
    localBotName: string
    motherBotId: string
    owner: string
    ownerName: string
    role: string
    phase: string
    /** 令牌还剩几天；不过期 = null。 */
    tokenDaysLeft: number | null
    capability: CapabilityStatus
    /** missing / error 时的一句原因。 */
    capabilityNote?: string
  }>
  mothershipUrl: string
  /** 页面里已经存了 DS Bot 的 API 令牌（只告诉有没有，不回显）。 */
  hasApiToken: boolean
  apiUrl: string
  /** 插件刚启动、还没读完状态：页面稍后再问。 */
  ready: boolean
}

export interface ConnectResult {
  ok: boolean
  /** 一句人话：成功时说下一步，失败时说原因和怎么办。 */
  message: string
  status?: ConnectStatus
}

export interface BotChoice {
  id: string
  name: string
  isMain: boolean
}

export interface ConnectorDeps {
  cfg: ResolvedConfig
  store: PluginStore
  log: Log
  /** 接入成功后让运行时按新的接入结果重新启动。 */
  reload: () => void
  runtimeStatus: () => BindingStatus[]
  now?: () => number
  fetch?: typeof fetch
}

export interface Connector {
  status: () => ConnectStatus
  check: (input: { apiToken?: unknown }) => Promise<{ ok: boolean; message: string; bots?: BotChoice[] }>
  connect: (input: { invite?: unknown; apiToken?: unknown; botId?: unknown }) => Promise<ConnectResult>
  finish: () => Promise<ConnectResult>
}

const cleanToken = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  return t && t.length <= MAX_FIELD && !/[\s\u0000-\u001f\u007f]/.test(t) ? t : undefined
}

export function createConnector(deps: ConnectorDeps): Connector {
  const { cfg, store, log } = deps
  const now = deps.now ?? Date.now
  const tokenPath = join(cfg.stateDir, 'ds-bot-api.token')

  const apiUrl = (): string => cfg.dsBot.apiUrlNow()
  const savedToken = (): string | undefined => {
    try {
      return cleanToken(cfg.dsBot.apiToken()) // 配置里指定了来源就用配置的；默认来源是 <stateDir>/ds-bot-api.token
    } catch {
      return undefined
    }
  }
  const dsClient = (token: string): DsBotClient => new DsBotClient({ apiUrl: apiUrl(), apiToken: () => token, ...(deps.fetch ? { fetch: deps.fetch } : {}) })

  /** 页面里填的令牌优先；没填就用存过的（配置里指定了令牌来源时，页面里填的不用）。 */
  const tokenFrom = (input: unknown): string | undefined => (cfg.dsBot.apiTokenGiven ? savedToken() : (cleanToken(input) ?? savedToken()))

  const connection = (): StoredConnection | undefined => (cfg.configured ? undefined : store.loadConnection())

  function capabilityStatus(conn: { localBotId: string; capability: string; mothershipUrl: string; tokenSecret: string }, token: string | undefined): { capability: CapabilityStatus; capabilityNote?: string } {
    const botId = store.loadLocalId(conn.localBotId) ?? conn.localBotId // 配置里写的可能是名字，state.json 里按 DS Bot 的 bot id 找
    const h = capabilityHealth({ home: cfg.dsHome, botId, name: conn.capability, url: `${conn.mothershipUrl}/mcp`, secretName: conn.tokenSecret, token, pending: store.loadPending()?.botId === botId })
    return h ? { capability: h.state, ...(h.note ? { capabilityNote: h.note } : {}) } : { capability: 'unknown' }
  }

  function status(): ConnectStatus {
    const stored = connection()
    const runtime = deps.runtimeStatus()
    const hasApiToken = cfg.dsBot.apiTokenGiven ? savedToken() !== undefined : existsSync(tokenPath)
    const one = (b: { localBotId: string; motherBotId: string; capability: string; tokenSecret: string; localBotName?: string }, mothershipUrl: string) => {
      const c = store.loadCredentials(b.localBotId)
      const left = c?.expiresAt ? Math.max(0, Math.ceil((Date.parse(c.expiresAt) - now()) / 86_400_000)) : null
      return {
        localBotId: b.localBotId,
        localBotName: b.localBotName ?? b.localBotId,
        motherBotId: b.motherBotId,
        owner: c?.owner ?? '',
        ownerName: c?.ownerName ?? c?.owner ?? '',
        role: c?.role ?? '',
        phase: c?.revokedAt ? 'revoked' : (runtime.find(r => r.localBotId === b.localBotId)?.phase ?? 'starting'),
        tokenDaysLeft: left,
        ...capabilityStatus({ localBotId: b.localBotId, capability: b.capability, mothershipUrl, tokenSecret: b.tokenSecret }, c?.token)
      }
    }
    if (cfg.configured) return { mode: 'managed', bindings: cfg.bindings.map(b => one(b, cfg.mothershipUrl)), mothershipUrl: cfg.mothershipUrl, hasApiToken, apiUrl: apiUrl(), ready: true }
    if (!stored) return { mode: 'pending', bindings: [], mothershipUrl: '', hasApiToken, apiUrl: apiUrl(), ready: true }
    return { mode: 'connected', bindings: [one(stored, stored.mothershipUrl)], mothershipUrl: stored.mothershipUrl, hasApiToken, apiUrl: apiUrl(), ready: true }
  }

  async function check(input: { apiToken?: unknown }) {
    const token = tokenFrom(input.apiToken)
    if (!token) return { ok: false, message: '请先填入 DS Bot 的 API 令牌。' }
    try {
      const bots = await dsClient(token).listBots()
      if (bots.length === 0) return { ok: false, message: 'DS Bot 里还没有任何 bot。请先在 DS Bot 里建一个。' }
      return { ok: true, message: '令牌可用。', bots: bots.map(b => ({ id: b.id, name: b.name, isMain: b.isMain })) }
    } catch (error) {
      log({ ev: 'connect.check-failed', error: (error as Error).message })
      return { ok: false, message: dsMessage(error) }
    }
  }

  /** 接入的后半段：令牌放进 Secrets，记下「待挂能力」。兑换已经成功（邀请码用掉了），所以失败了不能让成员重来，只能「再试一次」。 */
  function settle(conn: StoredConnection): { ok: boolean; message: string } {
    const cred = store.loadCredentials(conn.localBotId)
    if (!cred?.token) return { ok: false, message: '本机没有找到接入凭据，请重新接入。' }
    const w = writeSecret(cfg.dsHome, { name: conn.tokenSecret, value: cred.token, botId: conn.localBotId, purpose: `母舰 bot ${conn.motherBotId} 的访问令牌（由母舰插件管理，请勿手动改）` }, now)
    if (!w.ok) {
      log({ ev: 'connect.secret-failed', reason: w.reason })
      return { ok: false, message: w.reason === 'encrypted' ? '你的 DS Bot 开了「静态加密」，插件不能替你保存令牌。请在 DS Bot 设置里关掉加密后点「再试一次」。' : '没能把令牌放进 DS Bot 的保险箱（Secrets）。请稍后点「再试一次」。' }
    }
    // 不论能力在不在：令牌是新写的，运行中的 DS Bot 看不到，都要重启一次；启动时插件补能力（已经有就不动）
    const pending: PendingCapability = { version: 1, botId: conn.localBotId, name: conn.capability, url: `${conn.mothershipUrl}/mcp`, secretName: conn.tokenSecret, at: new Date(now()).toISOString() }
    store.savePending(pending)
    return { ok: true, message: '接入基本完成，还差最后一步：请退出并重新打开一次 App。' }
  }

  async function connect(input: { invite?: unknown; apiToken?: unknown; botId?: unknown }): Promise<ConnectResult> {
    if (cfg.configured) return { ok: false, message: '这台电脑的接入由配置文件管理，不能在这里改。' }
    const invite = parseInvite(input.invite)
    if (!invite.ok) return { ok: false, message: invite.message }
    const token = tokenFrom(input.apiToken)
    if (!token) return { ok: false, message: '请先填入 DS Bot 的 API 令牌。' }
    const botId = typeof input.botId === 'string' ? input.botId : ''
    const ds = dsClient(token)
    let local: Awaited<ReturnType<typeof currentProfile>>
    let bot: { id: string; name: string } | undefined
    try {
      bot = (await ds.listBots()).find(b => b.id === botId)
    } catch (error) {
      return { ok: false, message: dsMessage(error) }
    }
    if (!bot) return { ok: false, message: '在 DS Bot 里找不到你选的 bot。请刷新页面后重选。' }
    local = await currentProfile({ dsHome: cfg.dsHome, bot: bot.id, ds })
    const name = (local?.name ?? bot.name).trim() || bot.name
    const mothership = new MothershipClient({ url: invite.mothershipUrl, ...(deps.fetch ? { fetch: deps.fetch } : {}) })
    let r
    try {
      r = await mothership.redeemInvite({ code: invite.code, name, ...(local?.description ? { description: local.description } : {}), ...(local?.avatar ? { avatar: local.avatar } : {}) })
    } catch (error) {
      log({ ev: 'connect.redeem-failed', status: error instanceof HttpFailure ? error.status : undefined, error: (error as Error).message })
      return { ok: false, message: redeemMessage(error, invite.mothershipUrl) }
    }
    // 令牌只返回这一次：马上落盘
    const issuedAt = new Date(now()).toISOString()
    const cred: Credentials = { version: 1, localBotId: bot.id, motherBotId: r.botId, owner: r.owner, ...(r.ownerName ? { ownerName: r.ownerName } : {}), role: r.role, trust: r.trust, mothershipUrl: invite.mothershipUrl, token: r.token, issuedAt, expiresAt: r.expiresAt, instance: newInstance(), instancePid: 0 }
    store.saveCredentials(cred)
    store.saveLocalId(bot.id, bot.id)
    if (local) store.saveProfile(bot.id, { name: local.name, description: local.description, avatar: avatarHash(local.avatar) })
    if (!cfg.dsBot.apiTokenGiven) writeAtomic(tokenPath, `${token}\n`)
    const conn: StoredConnection = { version: 1, mothershipUrl: invite.mothershipUrl, localBotId: bot.id, localBotName: bot.name, motherBotId: r.botId, capability: CAPABILITY_NAME, tokenSecret: defaultSecretName(r.botId), connectedAt: issuedAt }
    store.saveConnection(conn)
    log({ ev: 'connect.redeemed', mothership: invite.mothershipUrl, bot: r.botId, owner: r.owner })
    const done = settle(conn)
    deps.reload()
    return { ...done, status: status() }
  }

  async function finish(): Promise<ConnectResult> {
    const conn = connection()
    if (!conn) return { ok: false, message: '还没有接入，请先填邀请链接。' }
    return { ...settle(conn), status: status() }
  }

  return { status, check, connect, finish }
}

/** 插件启动时（DS Bot 读 state.json 之前）补上待完成的能力。DS Bot 已在运行（state.lock 有效）就不动：它在内存里有一份，我们改了会被覆盖。 */
export function applyPendingCapability(o: { store: PluginStore; dsHome: string; log: Log; now?: () => number }): 'none' | 'done' | 'running' | 'failed' {
  const p = o.store.loadPending()
  if (!p) return 'none'
  if (dsHostRunning(o.dsHome, o.now)) {
    o.log({ ev: 'connect.pending-deferred', why: 'DS Bot 已在运行，等下次启动' })
    return 'running'
  }
  const r = addMcpCapability(o.dsHome, { name: p.name, url: p.url, secretName: p.secretName, bot: p.botId }, o.now)
  if (!r.ok) {
    o.log({ ev: 'connect.pending-failed', reason: r.reason })
    return 'failed'
  }
  o.store.clearPending()
  o.log({ ev: 'connect.pending-done', bot: r.botName, changed: r.changed })
  return 'done'
}
