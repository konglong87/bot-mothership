import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { VERIFIED_DS_BOT, isVerifiedDsBot, provisionApiToken, removeProvisionedToken, tokenUsable } from './apitoken.ts'
import type { BindingStatus } from './binding.ts'
import type { ResolvedConfig } from './config.ts'
import { addMcpCapability, capabilityHealth, capabilityState, defaultSecretName, deleteSecret, dsHostRunning, listLocalBots, removeMcpCapability, writeSecret } from './dsfiles.ts'
import { DsBotClient } from './dsbot.ts'
import { MothershipClient } from './mothership.ts'
import { cleanMothershipUrl } from './preset.ts'
import { avatarHash, readLocalProfile } from './profile.ts'
import { PluginStore, newInstance } from './store.ts'
import type { PendingApproval, PendingCapability, StoredConnection } from './store.ts'
import { HttpFailure } from './types.ts'
import type { Credentials, Log } from './types.ts'
import { PLUGIN_VERSION } from './version.ts'
import { detectVersions } from './versions.ts'

/**
 * 「接入母舰」页面背后的逻辑（不含 HTTP，HTTP 在 web.ts）：
 *   info        申请加入页：取母舰公开信息里的角色清单
 *   connect     邀请链接 → 兑换（个人邀请直接拿到令牌；群邀请要填名字；要审核的进入「等管理员审核」）
 *   apply       申请加入：不用邀请码，提交名字（和想要的角色），进入「等管理员审核」
 *   cancel      放弃 / 重新申请：清掉审核记录
 *   finish      接入时 Secrets 没写成的，再试一次
 *   disconnect  断开母舰：马上停掉连接，下次启动时清掉我们加的能力、Secret、我们建的 DS Bot 令牌和本地凭据
 *   status      页面显示的状态（不含任何令牌）
 * 审核结果由 approval.ts 的后台轮询拿到（页面关了、App 重开了也继续等），成功后走和邀请一样的收尾。
 *
 * 为什么最后要成员「退出并重新打开一次 App」（实测，DSH 桌面版 0.2.3-alpha.2 + ds-bot 0.4.3）：
 *   ds-bot 的宿主启动时读一次 secrets.json、state.json 和 api-*.json，运行中不再读（拿到锁的宿主认为只有自己在写）。
 *   所以运行中写进去的令牌（Secrets）它看不见；让 bot 自己用 save_capability / attach_capability 挂能力（试过）能挂上，
 *   但令牌看不见，MCP 连不上，照样要重启——还多一条对话噪音和对模型听话的依赖。于是只做确定的办法：
 *   令牌写进 secrets.json，能力和本机 API 令牌记成「待办」，下次启动时插件在 ds-bot 读文件之前（它还没拿 state.lock）补上。
 */

export const CAPABILITY_NAME = 'mothership'
const MAX_FIELD = 400
const CLIENT = { name: 'bot-team-dsh-mothership', version: PLUGIN_VERSION }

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

const errorCode = (e: HttpFailure): string | undefined => (e.body && typeof e.body === 'object' ? ((e.body as { error?: unknown }).error as string | undefined) : undefined)
/** 母舰写给人看的说明（body.message，中文），可以带进句子里；太长、有控制字符的不要。 */
const serverNote = (e: HttpFailure): string => {
  const m = e.body && typeof e.body === 'object' ? (e.body as { message?: unknown }).message : undefined
  return typeof m === 'string' && m.length <= 120 && !/[\u0000-\u001f]/.test(m) ? m : ''
}
const FULL = '现在等管理员审核的人太多了，请过一会儿再试，或者联系管理员。'
const TOO_FAST = '操作太频繁了，请过几分钟再试。'

/** 兑换邀请码失败（body.error）：404 invalid_invite、410 invite_used / invite_expired / invite_revoked、409 bot_id_taken、429 rate_limited / apply_full、400 bad_request。 */
export function redeemMessage(error: unknown, mothershipUrl: string): string {
  if (error instanceof HttpFailure) {
    const code = errorCode(error)
    switch (error.status) {
      case 404:
        return '这个邀请码无效。请向管理员要一个新的邀请链接。'
      case 410:
        if (code === 'invite_used') return '这个邀请的名额已经用完了。请向管理员要一个新的邀请链接。'
        if (code === 'invite_expired') return '这个邀请已经过期了。请向管理员要一个新的邀请链接。'
        if (code === 'invite_revoked') return '这个邀请被管理员作废了。请向管理员要一个新的邀请链接。'
        return '这个邀请码已经用过、已过期，或者被管理员作废了。请向管理员要一个新的邀请链接。'
      case 409:
        return '母舰里已经有一个同名的 bot（名字被占用了）。请换一个 bot，或者请管理员处理。'
      case 429:
        return code === 'apply_full' ? FULL : TOO_FAST
      case 400:
        return `母舰没有接受这次接入${serverNote(error) ? `：${serverNote(error)}` : '：请检查你填的名字（1～32 个字）'}。`
      default:
        return error.status >= 500 ? '母舰暂时出错了，请稍后再试。' : `母舰没有接受这次接入（错误 ${error.status}）。请把这句话发给管理员。`
    }
  }
  return `连不上母舰（${mothershipUrl}）。请检查地址和你的网络。`
}

/** 申请加入失败（body.error）：400 bad_request、403 apply_disabled、429 apply_full / rate_limited、连不上。 */
export function applyMessage(error: unknown, mothershipUrl: string): string {
  if (error instanceof HttpFailure) {
    const code = errorCode(error)
    if (error.status === 403 && code === 'apply_disabled') return '这个母舰不开放申请加入。请向管理员要一个邀请链接。'
    if (error.status === 429) return code === 'apply_full' ? FULL : TOO_FAST
    if (error.status >= 500) return '母舰暂时出错了，请稍后再试。'
    if (error.status === 404 || error.status === 405) return '这个母舰不接受申请加入。请向管理员要一个邀请链接。'
    if (error.status === 400) return `母舰没有接受这个申请${serverNote(error) ? `：${serverNote(error)}` : '：请检查你的名字（1～32 个字）和选的角色'}。`
    return `母舰没有接受这个申请（错误 ${error.status}）。请把这句话发给管理员。`
  }
  return `连不上母舰（${mothershipUrl}）。请检查地址和你的网络。`
}

const DS_OFF = '连不上 DS Bot：请到 DS Bot 设置 → Connect → API，打开 API 后再试。'
const DS_TOKEN = 'DS Bot 的令牌不对，或者权限不够。请在 DS Bot 里重新新建一个：设置 → Connect → API → 新建令牌，名字填「母舰」，权限勾 read、message、memory:write。'

export function dsMessage(error: unknown): string {
  if (error instanceof HttpFailure) return error.status === 401 || error.status === 403 ? DS_TOKEN : `DS Bot 的本机接口出错了（错误 ${error.status}）。`
  return DS_OFF
}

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

export interface BotChoice {
  id: string
  name: string
  isMain: boolean
}

export interface ConnectStatus {
  /** managed = 配置文件里写了（页面只看状态）；pending = 还没接入；awaiting = 已提交，等管理员审核；connected = 页面接入过。 */
  mode: 'managed' | 'pending' | 'awaiting' | 'connected'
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
  /** 等审核时：状态和结果（拒绝的理由）。 */
  approval?: { kind: 'apply' | 'invite'; state: 'waiting' | 'denied' | 'expired' | 'delivered'; reason?: string; personName?: string; submittedAt: string; mothershipUrl: string }
  /** 版本：页面的信息表和各状态页底部的小字用。 */
  versions: { plugin: string; dsh: string | null; dsBot: string | null }
  /** 打包时预置的母舰地址（没有就没有这个字段）：页面默认用它，不显示。 */
  presetUrl?: string
  /** DS Bot 里的 bot（读 state.json）和默认选哪个（主 bot）。只有一个时页面不显示选择。 */
  bots: BotChoice[]
  defaultBotId: string
  /** 页面要不要让成员自己填 DS Bot 令牌：只在不能自动建令牌（DS Bot 版本不在验证过的名单里）又没有可用令牌时。 */
  needsApiToken: boolean
  /** 验证过、能自动建令牌的 DS Bot 版本（页面在要成员自己建令牌时写明）。 */
  supportedDsBot: string[]
  /** 断开已经确认，等下次启动清理。 */
  disconnecting: boolean
  apiUrl: string
  /** 插件刚启动、还没读完状态：页面稍后再问。 */
  ready: boolean
  /**
   * 提示词记录：configEnabled = 配置里没关；enabled = 成员自己的开关（默认开）；dsBotVerified = 这个 DS Bot 版本验证过（没验证过就不读不传）。
   * 三个都为 true 才会上传（还要母舰的团队总开关开着：页面另外问母舰，见 promptLog()）。
   */
  promptLog: { configEnabled: boolean; enabled: boolean; dsBotVerified: boolean; dsBotVersion: string | null }
}

/** 页面「最近被上传的内容」和团队总开关：向母舰问的结果。supported = false：母舰没有这个功能（老母舰）。 */
export interface PromptLogView {
  ok: boolean
  message?: string
  supported: boolean
  /** 团队总开关；supported = false 时没有。 */
  teamEnabled?: boolean
  items: Array<{ at: string; text: string }>
}

export interface ConnectResult {
  ok: boolean
  /** 一句人话：成功时说下一步，失败时说原因和怎么办。 */
  message: string
  /** 机器可读的原因：群邀请要先填名字时是 person_name_required。 */
  code?: string
  status?: ConnectStatus
}

export interface ConnectorDeps {
  cfg: ResolvedConfig
  store: PluginStore
  log: Log
  /** 接入成功后让运行时按新的接入结果重新启动。 */
  reload: () => void
  runtimeStatus: () => BindingStatus[]
  /** 通知审核轮询：有新的申请，马上开始。 */
  kickApproval?: () => void
  now?: () => number
  fetch?: typeof fetch
  /** 预置的母舰地址（preset.json）。 */
  preset?: { mothershipUrl?: string }
  /** 页面显示的版本：插件、DSH、DS Bot（拿不准的是 null，页面写「未知」）。默认：插件版本常量；DSH 先看 DSH_VERSION 环境变量再看正在运行的那一份，DS Bot 读 profile 里的。 */
  versions?: () => { plugin: string; dsh: string | null; dsBot: string | null }
  /** 本机电脑名（申请里带给管理员认人）。 */
  machine?: () => string
  /** DS Bot（ds-bot 包）的版本；默认从 profile 里读。 */
  dsBotVersion?: () => string | null
}

export interface Connector {
  status: () => ConnectStatus
  info: (input: { mothershipUrl?: unknown }) => Promise<{ ok: boolean; message: string; name?: string; roles: Array<{ key: string; label: string }>; /** 母舰开不开放申请加入（取不到信息时当作开放，由母舰自己拒）。 */ applyEnabled: boolean }>
  connect: (input: { invite?: unknown; botId?: unknown; personName?: unknown; apiToken?: unknown }) => Promise<ConnectResult>
  apply: (input: { mothershipUrl?: unknown; personName?: unknown; role?: unknown; botId?: unknown; apiToken?: unknown }) => Promise<ConnectResult>
  cancel: () => ConnectResult
  finish: () => Promise<ConnectResult>
  disconnect: () => ConnectResult
  /** 页面的「最近被上传的内容」（最近 20 条）和团队总开关：问母舰，只返回自己的。 */
  promptLog: () => Promise<PromptLogView>
  /** 成员在页面里开 / 关「上传我对 bot 说的话」：马上生效（运行时每次上传前都读）。 */
  setPromptLog: (input: { enabled?: unknown }) => ConnectResult
  /** 审核通过后由 approval.ts 调：和邀请兑换成功一样收尾。 */
  completeApproval: (a: PendingApproval, r: IssuedToken) => void
}

export interface IssuedToken {
  token: string
  botId: string
  owner: string
  ownerName?: string | undefined
  role: string
  trust: string
  expiresAt: string | null
}
const cleanToken = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  return t && t.length <= MAX_FIELD && !/[\s\u0000-\u001f\u007f]/.test(t) ? t : undefined
}

/** 一个人的名字：压成一行、去控制字符，1～32 字（母舰的上限）。 */
export const cleanPersonName = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined
  const t = [...v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, 32).join('')
  return t || undefined
}

/** 母舰的 device/start 只收 [A-Za-z0-9._-]{1,64} 的本机 bot 标识：DS Bot 的 bot id 本来就是，不是就换一个短哈希。 */
const remoteLocalId = (id: string): string => (/^[A-Za-z0-9._-]{1,64}$/.test(id) ? id : `bot-${createHash('sha256').update(id).digest('hex').slice(0, 8)}`)

export function createConnector(deps: ConnectorDeps): Connector {
  const { cfg, store, log } = deps
  const now = deps.now ?? Date.now
  const tokenPath = join(cfg.stateDir, 'ds-bot-api.token')
  const machineName = deps.machine ?? (() => hostname())
  const machine = (): string => [...machineName().replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()].slice(0, 60).join('')
  const dsBotVersion = deps.dsBotVersion ?? (() => detectVersions({ dsHome: cfg.dsHome }).dsBot)
  let detected: ReturnType<typeof detectVersions> | undefined
  const versions = deps.versions ?? (() => {
    detected ??= detectVersions({ dsHome: cfg.dsHome })
    return { plugin: PLUGIN_VERSION, dsh: process.env.DSH_VERSION || detected.dsh || cfg.settings.health.dsh || null, dsBot: detected.dsBot || cfg.settings.health.dsBot || null }
  })
  const presetUrl = cleanMothershipUrl(deps.preset?.mothershipUrl)

  const apiUrl = (): string => cfg.dsBot.apiUrlNow()
  const savedToken = (): string | undefined => {
    try {
      return cleanToken(cfg.dsBot.apiToken()) // 配置里指定了来源就用配置的；默认来源是 <stateDir>/ds-bot-api.token
    } catch {
      return undefined
    }
  }
  /** 有一个插件能用的 DS Bot 本机 API 令牌吗（配置给了，或 stateDir 里那个在 api-tokens.json 里还认）。 */
  const haveUsableToken = (): boolean => {
    const t = savedToken()
    return t !== undefined && (cfg.dsBot.apiTokenGiven || tokenUsable(cfg.dsHome, t, now))
  }
  /** 要不要让成员自己填令牌：能自动建（DS Bot 版本验证过）就不要；没有可用令牌又不能自动建才要。 */
  const needsApiToken = (): boolean => !cfg.dsBot.apiTokenGiven && !haveUsableToken() && !isVerifiedDsBot(dsBotVersion())

  const connection = (): StoredConnection | undefined => (cfg.configured ? undefined : store.loadConnection())

  function capabilityStatus(conn: { localBotId: string; capability: string; mothershipUrl: string; tokenSecret: string }, token: string | undefined): { capability: CapabilityStatus; capabilityNote?: string } {
    const botId = store.loadLocalId(conn.localBotId) ?? conn.localBotId // 配置里写的可能是名字，state.json 里按 DS Bot 的 bot id 找
    const h = capabilityHealth({ home: cfg.dsHome, botId, name: conn.capability, url: `${conn.mothershipUrl}/mcp`, secretName: conn.tokenSecret, token, pending: store.loadPending()?.botId === botId })
    return h ? { capability: h.state, ...(h.note ? { capabilityNote: h.note } : {}) } : { capability: 'unknown' }
  }

  function promptLogState(): ConnectStatus['promptLog'] {
    const version = dsBotVersion()
    return { configEnabled: cfg.settings.promptLog.enabled, enabled: store.loadPromptPref()?.enabled ?? true, dsBotVerified: isVerifiedDsBot(version), dsBotVersion: version }
  }

  function status(): ConnectStatus {
    const stored = connection()
    const runtime = deps.runtimeStatus()
    const bots = listLocalBots(cfg.dsHome) ?? []
    const base = { presetUrl: undefined as string | undefined, versions: versions(), bots, defaultBotId: (bots.find(b => b.isMain) ?? bots[0])?.id ?? '', needsApiToken: needsApiToken(), supportedDsBot: [...VERIFIED_DS_BOT], disconnecting: store.loadDisconnect() !== undefined, apiUrl: apiUrl(), ready: true, promptLog: promptLogState() }
    const out = <T extends object>(o: T): T & typeof base => {
      const r = { ...base, ...o }
      if (presetUrl) r.presetUrl = presetUrl
      else delete r.presetUrl
      return r as T & typeof base
    }
    const one = (b: { localBotId: string; motherBotId: string; capability: string; tokenSecret: string; localBotName?: string }, mothershipUrl: string) => {
      const c = store.loadCredentials(b.localBotId)
      // 显示 DS Bot 里现在的名字（成员改过名，接入时记下的就旧了）：按记下的 bot id 找；找不到再用记下的名字
      const botId = store.loadLocalId(b.localBotId) ?? b.localBotId
      const current = bots.find(x => x.id === botId || x.id === b.localBotId || x.name === b.localBotId)?.name
      const left = c?.expiresAt ? Math.max(0, Math.ceil((Date.parse(c.expiresAt) - now()) / 86_400_000)) : null
      return {
        localBotId: b.localBotId,
        localBotName: current ?? b.localBotName ?? b.localBotId,
        motherBotId: b.motherBotId,
        owner: c?.owner ?? '',
        ownerName: c?.ownerName ?? c?.owner ?? '',
        role: c?.role ?? '',
        phase: c?.revokedAt ? 'revoked' : (runtime.find(r => r.localBotId === b.localBotId)?.phase ?? 'starting'),
        tokenDaysLeft: left,
        ...capabilityStatus({ localBotId: b.localBotId, capability: b.capability, mothershipUrl, tokenSecret: b.tokenSecret }, c?.token)
      }
    }
    if (cfg.configured) return out({ mode: 'managed' as const, bindings: cfg.bindings.map(b => one(b, cfg.mothershipUrl)), mothershipUrl: cfg.mothershipUrl })
    if (stored) return out({ mode: 'connected' as const, bindings: [one(stored, stored.mothershipUrl)], mothershipUrl: stored.mothershipUrl })
    const a = store.loadApproval()
    if (a) return out({ mode: 'awaiting' as const, bindings: [], mothershipUrl: a.mothershipUrl, approval: { kind: a.kind, state: a.status, ...(a.reason ? { reason: a.reason } : {}), ...(a.personName ? { personName: a.personName } : {}), submittedAt: a.submittedAt, mothershipUrl: a.mothershipUrl } })
    return out({ mode: 'pending' as const, bindings: [], mothershipUrl: '' })
  }

  async function info(input: { mothershipUrl?: unknown }) {
    const url = cleanMothershipUrl(input.mothershipUrl) ?? presetUrl
    if (!url) return { ok: false, message: '请先填母舰地址。', roles: [], applyEnabled: true }
    try {
      const r = await new MothershipClient({ url, ...(deps.fetch ? { fetch: deps.fetch } : {}) }).publicInfo()
      return { ok: true, message: r.applyEnabled ? '' : '这个母舰不开放申请加入。请向管理员要一个邀请链接。', ...(r.name ? { name: r.name } : {}), roles: r.roles, applyEnabled: r.applyEnabled }
    } catch (error) {
      log({ ev: 'connect.info-failed', error: (error as Error).message })
      return { ok: false, message: '暂时取不到角色清单，可以不选。', roles: [], applyEnabled: true }
    }
  }

  /** 接入的后半段：令牌放进 Secrets，记下「待挂能力」。兑换已经成功（令牌只返回这一次），所以失败了不能让成员重来，只能「再试一次」。 */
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

  /** 拿到令牌之后的收尾（邀请兑换成功、审核通过都走这里）：凭据、接入结果、Secrets、待挂能力，让运行时连上。 */
  function complete(r: IssuedToken, c: { mothershipUrl: string; bot: { id: string; name: string }; apiToken?: string | undefined }): ConnectResult {
    const issuedAt = new Date(now()).toISOString()
    const local = readLocalProfile(cfg.dsHome, c.bot.id)
    store.clearDisconnect() // 断开后马上又接入：别让下次启动的清理把新接入删了
    store.clearApproval()
    const cred: Credentials = { version: 1, localBotId: c.bot.id, motherBotId: r.botId, owner: r.owner, ...(r.ownerName ? { ownerName: r.ownerName } : {}), role: r.role, trust: r.trust, mothershipUrl: c.mothershipUrl, token: r.token, issuedAt, expiresAt: r.expiresAt, instance: newInstance(), instancePid: 0 }
    store.saveCredentials(cred) // 令牌只返回这一次：马上落盘
    store.saveLocalId(c.bot.id, c.bot.id)
    if (local) store.saveProfile(c.bot.id, { name: local.name, description: local.description, avatar: avatarHash(local.avatar) })
    if (c.apiToken && !cfg.dsBot.apiTokenGiven) writeAtomic(tokenPath, `${c.apiToken}\n`)
    const conn: StoredConnection = { version: 1, mothershipUrl: c.mothershipUrl, localBotId: c.bot.id, localBotName: c.bot.name, motherBotId: r.botId, capability: CAPABILITY_NAME, tokenSecret: defaultSecretName(r.botId), connectedAt: issuedAt }
    store.saveConnection(conn)
    log({ ev: 'connect.completed', mothership: c.mothershipUrl, bot: r.botId, owner: r.owner })
    const done = settle(conn)
    // 本机 API 令牌要等下次启动才建得出来：现在没有就先不起运行时（起了也唤醒不了 bot），重开 App 时一起起来
    if (haveUsableToken() || savedToken() !== undefined) deps.reload()
    else log({ ev: 'connect.runtime-deferred', why: '本机 API 令牌还没建（重开 App 时建）' })
    return { ...done, status: status() }
  }

  /** 选 bot：没传就是唯一的那个 / 主 bot。 */
  function chooseBot(botId: unknown): { id: string; name: string } | { error: string } {
    const bots = listLocalBots(cfg.dsHome)
    if (!bots || bots.length === 0) return { error: '在 DS Bot 里没找到任何 bot。请先在 DS Bot 里建一个，再回来。' }
    const hit = typeof botId === 'string' && botId ? bots.find(b => b.id === botId) : (bots.find(b => b.isMain) ?? bots[0])
    return hit ? { id: hit.id, name: hit.name } : { error: '在 DS Bot 里找不到你选的 bot。请刷新页面后重选。' }
  }

  /** 手动令牌（只在不能自动建时）：填了就验一下；返回令牌，或一句人话的错。 */
  async function legacyToken(input: unknown): Promise<{ token?: string; error?: string }> {
    if (!needsApiToken()) return {}
    const token = cleanToken(input) ?? savedToken()
    if (!token) return { error: '请先填入 DS Bot 的令牌。' }
    const r = await new DsBotClient({ apiUrl: apiUrl(), apiToken: () => token, ...(deps.fetch ? { fetch: deps.fetch } : {}) }).reachable()
    if (r === 'down') return { error: DS_OFF }
    if (r === 'unauthorized') return { error: DS_TOKEN }
    return { token }
  }

  function remember(a: Omit<PendingApproval, 'version' | 'status' | 'submittedAt'>): void {
    store.saveApproval({ version: 1, status: 'waiting', submittedAt: new Date(now()).toISOString(), ...a })
    deps.kickApproval?.()
  }

  async function connect(input: { invite?: unknown; botId?: unknown; personName?: unknown; apiToken?: unknown }): Promise<ConnectResult> {
    if (cfg.configured) return { ok: false, message: '这台电脑的接入由配置文件管理，不能在这里改。' }
    const invite = parseInvite(input.invite)
    if (!invite.ok) return { ok: false, message: invite.message }
    const bot = chooseBot(input.botId)
    if ('error' in bot) return { ok: false, message: bot.error }
    const legacy = await legacyToken(input.apiToken)
    if (legacy.error) return { ok: false, message: legacy.error }
    const local = readLocalProfile(cfg.dsHome, bot.id)
    const name = (local?.name ?? bot.name).trim() || bot.name
    const personName = cleanPersonName(input.personName)
    const mothership = new MothershipClient({ url: invite.mothershipUrl, ...(deps.fetch ? { fetch: deps.fetch } : {}) })
    let r
    try {
      r = await mothership.redeemInvite({ code: invite.code, name, ...(local?.description ? { description: local.description } : {}), ...(local?.avatar ? { avatar: local.avatar } : {}), ...(personName ? { personName } : {}) })
    } catch (error) {
      if (error instanceof HttpFailure && error.status === 400 && (error.body as { error?: unknown } | undefined)?.error === 'person_name_required') {
        return { ok: false, code: 'person_name_required', message: '这是一个群邀请，请填你的名字（同事们看到的就是它）。' }
      }
      log({ ev: 'connect.redeem-failed', status: error instanceof HttpFailure ? error.status : undefined, error: (error as Error).message })
      return { ok: false, message: redeemMessage(error, invite.mothershipUrl) }
    }
    if (r.kind === 'review') {
      if (legacy.token && !cfg.dsBot.apiTokenGiven) writeAtomic(tokenPath, `${legacy.token}\n`)
      remember({ kind: 'invite', mothershipUrl: invite.mothershipUrl, deviceCode: r.deviceCode, interval: r.interval, expiresAt: now() + r.expiresIn * 1000, localBotId: bot.id, localBotName: bot.name, ...(personName ? { personName } : {}) })
      log({ ev: 'connect.awaiting-review', kind: 'invite' })
      return { ok: true, message: '已提交，等管理员审核。', status: status() }
    }
    return complete(r, { mothershipUrl: invite.mothershipUrl, bot, apiToken: legacy.token })
  }

  async function apply(input: { mothershipUrl?: unknown; personName?: unknown; role?: unknown; botId?: unknown; apiToken?: unknown }): Promise<ConnectResult> {
    if (cfg.configured) return { ok: false, message: '这台电脑的接入由配置文件管理，不能在这里改。' }
    const url = cleanMothershipUrl(input.mothershipUrl) ?? presetUrl
    if (!url) return { ok: false, message: '母舰地址不对。请填形如 https://… 的地址（向管理员要）。' }
    const personName = cleanPersonName(input.personName)
    if (!personName) return { ok: false, message: '请填你的名字（管理员看到的就是它）。' }
    const role = typeof input.role === 'string' && /^[A-Za-z0-9_.-]{1,60}$/.test(input.role) ? input.role : undefined
    const bot = chooseBot(input.botId)
    if ('error' in bot) return { ok: false, message: bot.error }
    const legacy = await legacyToken(input.apiToken)
    if (legacy.error) return { ok: false, message: legacy.error }
    const local = readLocalProfile(cfg.dsHome, bot.id)
    const name = (local?.name ?? bot.name).trim() || bot.name
    let t
    try {
      t = await new MothershipClient({ url, ...(deps.fetch ? { fetch: deps.fetch } : {}) }).applyStart({ applicant: { personName, ...(machine() ? { machine: machine() } : {}) }, profile: { displayName: name, ...(local?.description ? { description: local.description } : {}), ...(local?.avatar ? { avatar: local.avatar } : {}), ...(role ? { role } : {}) }, client: CLIENT, localBotId: remoteLocalId(bot.id) })
    } catch (error) {
      log({ ev: 'connect.apply-failed', status: error instanceof HttpFailure ? error.status : undefined, error: (error as Error).message })
      return { ok: false, message: applyMessage(error, url) }
    }
    if (legacy.token && !cfg.dsBot.apiTokenGiven) writeAtomic(tokenPath, `${legacy.token}\n`)
    remember({ kind: 'apply', mothershipUrl: url, deviceCode: t.deviceCode, interval: t.interval, expiresAt: now() + t.expiresIn * 1000, localBotId: bot.id, localBotName: bot.name, personName, ...(role ? { role } : {}) })
    log({ ev: 'connect.awaiting-review', kind: 'apply' })
    return { ok: true, message: '已提交，等管理员审核。', status: status() }
  }

  /** 放弃等待 / 看了拒绝结果后「重新申请」：清掉审核记录，回到首页。 */
  function cancel(): ConnectResult {
    store.clearApproval()
    deps.kickApproval?.()
    return { ok: true, message: '', status: status() }
  }

  async function finish(): Promise<ConnectResult> {
    const conn = connection()
    if (!conn) return { ok: false, message: '还没有接入，请先填邀请链接。' }
    return { ...settle(conn), status: status() }
  }

  /** 断开：马上停掉连接（运行时不再起），记下清理单；真正清理在下次启动（DS Bot 读配置之前）。母舰那边的令牌不会作废，要作废请管理员吊销。 */
  function disconnect(): ConnectResult {
    const conn = connection()
    if (!conn) return { ok: false, message: '现在没有接入。' }
    store.saveDisconnect({ version: 1, botId: conn.localBotId, capability: conn.capability, tokenSecret: conn.tokenSecret, at: new Date(now()).toISOString() })
    store.clearConnection()
    store.clearPending()
    store.clearApproval()
    deps.reload() // 没有接入结果了：停掉旧的、不再起新的
    log({ ev: 'connect.disconnect-requested' })
    return { ok: true, message: '已断开。重开一次 App 后，插件会清掉在 DS Bot 里加的东西。', status: status() }
  }

  function completeApproval(a: PendingApproval, r: IssuedToken): void {
    complete(r, { mothershipUrl: a.mothershipUrl, bot: { id: a.localBotId, name: a.localBotName } })
  }

  /** 页面连母舰用的第一个绑定（页面接入只有一个）：地址 + 令牌（令牌不出这个函数）。 */
  function firstBinding(): { url: string; token: string } | undefined {
    const b = cfg.configured ? cfg.bindings[0] : connection()
    const url = cfg.configured ? cfg.mothershipUrl : connection()?.mothershipUrl
    const token = b ? store.loadCredentials(b.localBotId)?.token : undefined
    return url && token ? { url, token } : undefined
  }

  async function promptLog(): Promise<PromptLogView> {
    const target = firstBinding()
    if (!target) return { ok: false, supported: false, items: [], message: '还没有接入凭据。' }
    const client = new MothershipClient({ url: target.url, ...(deps.fetch ? { fetch: deps.fetch } : {}) })
    try {
      const me = await client.me(target.token)
      if (typeof me.promptLog !== 'boolean') return { ok: true, supported: false, items: [] }
      const recent = me.promptLog ? await client.promptsRecent(target.token, 20) : { items: [] }
      return { ok: true, supported: true, teamEnabled: me.promptLog, items: recent.items.slice(0, 20).map(i => ({ at: String(i.at), text: String(i.text) })) }
    } catch (error) {
      if (error instanceof HttpFailure && (error.status === 404 || error.status === 405)) return { ok: true, supported: false, items: [] }
      log({ ev: 'prompt-log.page-failed', error: (error as Error).message })
      return { ok: false, supported: true, items: [], message: '暂时取不到最近上传的内容，稍后再看。' }
    }
  }

  function setPromptLog(input: { enabled?: unknown }): ConnectResult {
    if (typeof input.enabled !== 'boolean') return { ok: false, message: '请求内容不对。' }
    store.savePromptPref(input.enabled)
    log({ ev: input.enabled ? 'prompt-log.member-on' : 'prompt-log.member-off' })
    return { ok: true, message: '', status: status() }
  }

  return { status, info, connect, apply, cancel, finish, disconnect, promptLog, setPromptLog, completeApproval }
}

// ---------------------------------------------------------------- 启动时（DS Bot 还没读它的文件）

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

/** 断开的清理：能力、Secret、我们建的本机 API 令牌、本地凭据。DS Bot 在跑就等下次。 */
export function cleanupDisconnect(o: { cfg: ResolvedConfig; store: PluginStore; log: Log; now?: () => number }): 'none' | 'done' | 'running' {
  const d = o.store.loadDisconnect()
  if (!d) return 'none'
  if (dsHostRunning(o.cfg.dsHome, o.now)) {
    o.log({ ev: 'disconnect.deferred', why: 'DS Bot 已在运行，等下次启动' })
    return 'running'
  }
  const cap = removeMcpCapability(o.cfg.dsHome, { name: d.capability, secretName: d.tokenSecret }, o.now)
  const secret = deleteSecret(o.cfg.dsHome, d.tokenSecret)
  const token = removeProvisionedToken({ dsHome: o.cfg.dsHome, store: o.store, log: o.log })
  if (token || existsSync(join(o.cfg.stateDir, 'ds-bot-api.token'))) {
    try {
      unlinkSync(join(o.cfg.stateDir, 'ds-bot-api.token'))
    } catch {
      /* 本来就没有 */
    }
  }
  o.store.deleteCredentials(d.botId)
  o.store.clearConnection()
  o.store.clearPending()
  o.store.clearApproval()
  o.store.clearDisconnect()
  o.log({ ev: 'disconnect.done', capability: cap.ok ? cap.changed : 'skipped', secret, apiToken: token })
  return 'done'
}

/**
 * 每次启动（DS Bot 还没读文件）：先做断开的清理；已经接入的，自愈——Secret、能力、本机 API 令牌缺了就补
 * （卸载插件再装、DS Bot 被重置之后，stateDir 里的凭据还有效就自动恢复，不用重新接入）。
 */
export function reconcileAtStart(o: { cfg: ResolvedConfig; store: PluginStore; log: Log; now?: () => number; dsBotVersion?: string | null }): void {
  if (cleanupDisconnect(o) !== 'none') return
  const conn = o.cfg.configured ? undefined : o.store.loadConnection()
  if (!conn) return
  const cred = o.store.loadCredentials(conn.localBotId)
  if (!cred?.token || cred.revokedAt) return
  writeSecret(o.cfg.dsHome, { name: conn.tokenSecret, value: cred.token, botId: conn.localBotId, purpose: `母舰 bot ${conn.motherBotId} 的访问令牌（由母舰插件管理，请勿手动改）` }, o.now)
  const want = { botId: conn.localBotId, name: conn.capability, url: `${conn.mothershipUrl}/mcp`, secretName: conn.tokenSecret }
  if (!o.store.loadPending() && capabilityState(o.cfg.dsHome, want) !== 'ok') {
    o.store.savePending({ version: 1, ...want, at: new Date((o.now ?? Date.now)()).toISOString() })
  }
  if (!o.cfg.dsBot.apiTokenGiven) provisionApiToken({ dsHome: o.cfg.dsHome, stateDir: o.cfg.stateDir, dsBotVersion: o.dsBotVersion !== undefined ? o.dsBotVersion : detectVersions({ dsHome: o.cfg.dsHome }).dsBot, store: o.store, log: o.log, ...(o.now ? { now: o.now } : {}) })
}
