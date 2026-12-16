import { HttpFailure, RevokedError } from './types.ts'
import type { Brand } from './branding.ts'
import type { DiagBody } from './diagnostics.ts'
import type { InviteRedeemResult, PublicInfo, RedeemOutcome, ReviewTicket, HealthReport, MemberProfile, MemberSettings, RoleInfo, DeviceStartResult, DeviceTokenResult, JournalRow, ProposalStatusView, TeamPage, TeamProposal, TeamProposalResult } from './types.ts'

/** 母舰的 HTTP 接口（方案 15.3）。每个方法对应一个端点；鉴权失败（401）一律抛 RevokedError。 */

export interface MothershipClientOptions {
  url: string
  fetch?: typeof fetch
}

function ticketOf(r: Partial<ReviewTicket> | undefined, what: string): ReviewTicket {
  if (!r || typeof r.deviceCode !== 'string' || !r.deviceCode) throw new HttpFailure(what, 502, '母舰的回答里没有设备码')
  const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback)
  return { deviceCode: r.deviceCode, interval: num(r.interval, 5), expiresIn: num(r.expiresIn, 600), ...(typeof r.userCode === 'string' && r.userCode ? { userCode: r.userCode } : {}) }
}

const retryAfter = (res: Response): number | undefined => {
  const v = Number(res.headers.get('retry-after'))
  return Number.isFinite(v) && v > 0 ? v * 1000 : undefined
}

async function body(res: Response): Promise<unknown> {
  const text = await res.text().catch(() => '')
  try {
    return text ? JSON.parse(text) : undefined
  } catch {
    return text
  }
}

export class MothershipClient {
  readonly url: string
  private readonly doFetch: typeof fetch

  constructor(opts: MothershipClientOptions) {
    this.url = opts.url.replace(/\/+$/, '')
    this.doFetch = opts.fetch ?? fetch
  }

  private async call<T>(what: string, path: string, init: RequestInit & { token?: string; instance?: string; idempotencyKey?: string } = {}): Promise<T> {
    const { token, instance, idempotencyKey, ...rest } = init
    const headers: Record<string, string> = { ...(rest.body ? { 'content-type': 'application/json' } : {}) }
    if (token) headers.authorization = `Bearer ${token}`
    if (instance) headers['x-bot-instance'] = instance
    if (idempotencyKey) headers['idempotency-key'] = idempotencyKey
    const res = await this.doFetch(`${this.url}${path}`, { ...rest, headers: { ...headers, ...(rest.headers as Record<string, string> | undefined) } })
    if (res.status === 401 && token) throw new RevokedError(`${what} → 401（令牌被吊销或已过期）`)
    if (!res.ok) throw new HttpFailure(what, res.status, await body(res), retryAfter(res))
    return (await body(res)) as T
  }

  /** 右侧栏用：带令牌发一个请求，状态码照原样返回（4xx / 5xx 不抛，页面自己看 status）；401 = 令牌被吊销，照旧抛 RevokedError。 */
  async request(token: string, method: 'GET' | 'POST', path: string, payload?: unknown): Promise<{ status: number; value: unknown }> {
    const res = await this.doFetch(`${this.url}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(payload !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}), signal: AbortSignal.timeout(15_000) })
    if (res.status === 401) throw new RevokedError(`${path} → 401（令牌被吊销或已过期）`)
    return { status: res.status, value: await body(res) }
  }

  // ---- 设备码登录（无令牌）----
  deviceStart(input: { client: { name: string; version: string }; localBotId: string; displayName: string; wantBotId?: string; description?: string; profile?: MemberProfile }): Promise<DeviceStartResult> {
    return this.call('device/start', '/v1/device/start', { method: 'POST', body: JSON.stringify(input) })
  }

  /** 团队的角色清单（login --role 用它校验、列出可选项）。接口可以不要令牌；带了令牌也无妨。 */
  async roles(token?: string): Promise<RoleInfo[]> {
    const r = await this.call<RoleInfo[] | { roles: RoleInfo[] }>('roles', '/v1/roles', token ? { token } : {})
    return Array.isArray(r) ? r : (r?.roles ?? [])
  }

  /** 改自己的名录资料（名字 / 头像 / 简介）：不需要审批。 */
  patchProfile(token: string, patch: { displayName?: string; avatar?: string; description?: string }): Promise<unknown> {
    return this.call('me/profile', '/v1/me/profile', { method: 'PATCH', token, body: JSON.stringify(patch) })
  }

  settingsGet(token: string): Promise<MemberSettings> {
    return this.call('me/settings', '/v1/me/settings', { token })
  }

  /** 只发要改的项；返回改完后的全部设置。 */
  settingsPatch(token: string, patch: Record<string, unknown>): Promise<MemberSettings> {
    return this.call('me/settings', '/v1/me/settings', { method: 'PATCH', token, body: JSON.stringify(patch) })
  }

  /** 申请换角色：要管理员批准（角色影响路由）。 */
  roleRequest(token: string, input: { role: string; reason?: string }): Promise<unknown> {
    return this.call('me/role-request', '/v1/me/role-request', { method: 'POST', token, body: JSON.stringify(input) })
  }

  /** 428 未批准、403 拒绝、410 过期或已领过、429 限速都是正常的轮询结果，不抛错。 */
  async deviceToken(deviceCode: string): Promise<DeviceTokenResult> {
    const res = await this.doFetch(`${this.url}/v1/device/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deviceCode }) })
    if (res.status === 428) return { kind: 'pending' }
    if (res.status === 403) {
      const b = await body(res)
      const reason = b && typeof b === 'object' ? (b as { reason?: unknown }).reason : undefined
      return { kind: 'denied', ...(typeof reason === 'string' && reason.trim() ? { reason: reason.trim().slice(0, 200) } : {}) }
    }
    if (res.status === 410) {
      const b = await body(res)
      return (b as { error?: unknown } | undefined)?.error === 'already_delivered' ? { kind: 'expired', delivered: true } : { kind: 'expired' }
    }
    if (res.status === 429) return { kind: 'rate-limited', ...(retryAfter(res) ? { retryAfterMs: retryAfter(res)! } : {}) }
    if (!res.ok) throw new HttpFailure('device/token', res.status, await body(res), retryAfter(res))
    const b = (await body(res)) as { token: string; botId: string; owner: string; ownerName?: string; role: string; trust: string; expiresAt?: string | null }
    return { kind: 'approved', token: b.token, botId: b.botId, owner: b.owner, ...(typeof b.ownerName === 'string' && b.ownerName ? { ownerName: b.ownerName } : {}), role: b.role, trust: b.trust, expiresAt: b.expiresAt ?? null }
  }

  /** 不用令牌就能看的母舰公开信息（GET /v1/public/info）：名字、角色清单、开不开放申请、版本。5 秒没回就放弃；格式不对当作没有角色。 */
  async publicInfo(): Promise<PublicInfo> {
    const r = await this.call<{ name?: unknown; roles?: unknown; applyEnabled?: unknown; version?: unknown; features?: unknown } | undefined>('public/info', '/v1/public/info', { signal: AbortSignal.timeout(5000) })
    const roles = (Array.isArray(r?.roles) ? r!.roles : []).flatMap((x: unknown): Array<{ key: string; label: string }> => {
      if (typeof x === 'string') return x ? [{ key: x, label: x }] : []
      const o = x as { key?: unknown; label?: unknown } | null
      return o && typeof o.key === 'string' && o.key ? [{ key: o.key, label: typeof o.label === 'string' && o.label ? o.label : o.key }] : []
    })
    return { ...(typeof r?.name === 'string' && r.name ? { name: r.name.slice(0, 40) } : {}), roles, applyEnabled: r?.applyEnabled !== false, features: Array.isArray(r?.features) ? r!.features.filter((f: unknown): f is string => typeof f === 'string').slice(0, 50) : [], ...(typeof r?.version === 'string' && r.version ? { version: r.version.slice(0, 20) } : {}) }
  }

  /**
   * 申请加入（POST /v1/device/start，mode=apply）：不需要邀请码，管理员在后台审核。返回的设备码照现有逻辑轮询 deviceToken。
   * 错误：400 bad_request（名字 / 角色不对）、403 apply_disabled（不开放申请）、429 apply_full（等审核的太多）、429 rate_limited——都抛 HttpFailure，调用方翻成人话。
   */
  async applyStart(input: { applicant: { personName: string; machine?: string }; profile: { displayName: string; description?: string; avatar?: string; role?: string }; client: { name: string; version: string }; localBotId: string; /** 新 bot 自动接入：同一个 DS Bot 里已经接入的某个 bot 的令牌（母舰据此确认「这是同一个人的新 bot」）。 */ sponsorToken?: string }): Promise<ReviewTicket> {
    const r = await this.call<Partial<ReviewTicket> | undefined>('device/start', '/v1/device/start', { method: 'POST', body: JSON.stringify({ mode: 'apply', ...input }) })
    return ticketOf(r, 'device/start')
  }

  /**
   * 用邀请码接入（POST /v1/invites/redeem，不需要令牌）：名字、说明、头像和设备码登录带的一样。
   * 不带 machine：老母舰的兑换接口是严格校验，多一个字段就 400（实测）；电脑名只在「申请加入」里带。
   * 群邀请：缺 personName 时母舰返回 400 person_name_required（抛 HttpFailure，调用方让成员填名字再来）；
   * 要管理员审核的返回 202 {deviceCode, interval, expiresIn}（kind: 'review'，照设备码逻辑轮询）。
   * 其它错误（body.error）：404 invalid_invite、410 invite_used（名额满）/ invite_expired / invite_revoked、409 bot_id_taken、429 rate_limited / apply_full。
   */
  async redeemInvite(input: { code: string; name: string; description?: string; avatar?: string; personName?: string }): Promise<RedeemOutcome> {
    const res = await this.doFetch(`${this.url}/v1/invites/redeem`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) })
    const b = (await body(res)) as (Partial<InviteRedeemResult> & Partial<ReviewTicket>) | undefined
    if (res.status === 202) return { kind: 'review', ...ticketOf(b, 'invites/redeem') }
    if (!res.ok) throw new HttpFailure('invites/redeem', res.status, b, retryAfter(res))
    if (!b || typeof b.token !== 'string' || typeof b.botId !== 'string') throw new HttpFailure('invites/redeem', 502, '母舰的回答里没有令牌')
    return { kind: 'approved', token: b.token, botId: b.botId, owner: String(b.owner ?? ''), ...(typeof b.ownerName === 'string' && b.ownerName ? { ownerName: b.ownerName } : {}), role: String(b.role ?? ''), trust: String(b.trust ?? ''), expiresAt: b.expiresAt ?? null }
  }

  refresh(token: string): Promise<{ token: string; expiresAt: string | null }> {
    return this.call('token/refresh', '/v1/token/refresh', { method: 'POST', token, body: '{}' })
  }

  /** promptLog = 团队总开关（老母舰没有这个字段 = undefined = 不支持会话日志）；promptAiReplies = 母舰支持保存 AI 回复且管理员开着（没有 / false = 不要传回复）。 */
  me(token: string): Promise<{ id: string; owner: string; role: string; trust: string; expiresAt: string | null; promptLog?: boolean; promptAiReplies?: boolean }> {
    return this.call('me', '/v1/me', { token })
  }

  // ---- 推送 + 租约 ----
  /** 打开门铃长连接（同时占租约）。返回原始 Response：调用方自己处理 409（租约被占）和 SSE 流。401 抛 RevokedError。 */
  async openPush(token: string, instance: string, signal: AbortSignal): Promise<Response> {
    const res = await this.doFetch(`${this.url}/v1/push`, { headers: { authorization: `Bearer ${token}`, 'x-bot-instance': instance, accept: 'text/event-stream' }, signal })
    if (res.status === 401) throw new RevokedError('push → 401（令牌被吊销或已过期）')
    return res
  }

  // ---- 个人记忆 journal ----
  async syncPush(token: string, instance: string, rows: JournalRow[]): Promise<{ accepted: number; duplicates: number; rejected: Array<{ id: string; reason: string }> }> {
    return this.call('sync/journal', '/v1/sync/journal', { method: 'POST', token, instance, body: JSON.stringify({ rows }) })
  }

  async syncFetch(token: string, since: number): Promise<{ rows: Array<JournalRow & { seq: number }>; last: number }> {
    return this.call('sync/journal', `/v1/sync/journal?since=${since}`, { token })
  }

  // ---- 每日记忆快照 ----
  /** 交一份某一天的记忆快照（同一天重复交，母舰只留最新的）。visibility 不给 = 用母舰上这个 bot 的设置。404 = 母舰太旧。 */
  snapshotPut(token: string, date: string, input: { markdown: string; entries: number; visibility?: 'private' | 'team' }): Promise<{ ok: boolean; ref: string; replaced: boolean }> {
    return this.call('me/memory-snapshots', `/v1/me/memory-snapshots/${encodeURIComponent(date)}`, { method: 'PUT', token, body: JSON.stringify(input) })
  }

  // ---- 会话日志 ----
  /**
   * 上传成员亲手打的字和 AI 的回复（都已在本机脱敏、截断）：按（bot、对话、seq、role）去重。sessionId = DS Bot 自己的会话编号（和 conversation 同一个值，母舰按它把一个会话的来回聚在一起）。
   * 团队总开关关着 = 403 prompt_log_disabled；母舰太旧 = 404。要持有租约（带实例头）。role 缺省 = user（老母舰不认识 role，所以只有 /v1/me 说支持 promptAiReplies 才会带 assistant 条目）。
   */
  promptsPush(token: string, instance: string, conversation: string, items: Array<{ seq: number; at: string; text: string; role?: 'user' | 'assistant'; tools?: string }>): Promise<{ accepted: number; duplicates: number; dropped?: number }> {
    return this.call('prompts', '/v1/prompts', { method: 'POST', token, instance, body: JSON.stringify({ conversation, sessionId: conversation, items }) })
  }

  // ---- 健康上报 ----
  /** 每 5 分钟一次：版本、绑定状态、最近一小时唤醒和失败次数；母舰在管理后台的名录里显示。 */
  health(token: string, report: HealthReport): Promise<{ ok: boolean }> {
    return this.call('health', '/v1/health', { method: 'POST', token, body: JSON.stringify(report) })
  }

  // ---- 诊断上报 ----
  /** 插件诊断（1.4.0）：warn / error 事件 + 团队名状态；母舰按 bot 只存最近一份。{ enabled: false } = 后台全局开关关了；老母舰 404。10 秒没回就放弃。 */
  diagnostics(token: string, body: DiagBody): Promise<{ ok?: boolean; enabled?: boolean } | undefined> {
    return this.call('diagnostics', '/v1/diagnostics', { method: 'POST', token, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) })
  }

  // ---- 名录 ----
  /** 母舰名录（显示名等）：用来把消息里的 bot id 换成成员认得的名字。 */
  directory(token: string): Promise<{ bots: Array<{ id: string; displayName: string }> }> {
    return this.call('directory', '/v1/directory', { token })
  }

  // ---- 品牌 ----
  /**
   * 团队给产品起的名字和对 bot 的叫法（GET /v1/branding）。母舰没配置（返回空对象）或太旧（404 / 405）= undefined。
   * 其它错误（网络、5xx、401）照常抛，调用方决定要不要重试。5 秒没回就放弃。
   */
  async branding(token: string): Promise<Brand | undefined> {
    try {
      const r = await this.call<Brand | undefined>('branding', '/v1/branding', { token, signal: AbortSignal.timeout(5000) })
      return r && typeof r === 'object' ? r : undefined
    } catch (error) {
      if (error instanceof HttpFailure && (error.status === 404 || error.status === 405)) return undefined
      throw error
    }
  }

  // ---- 收件箱状态 ----
  /**
   * 这些消息还要不要提醒（GET /v1/inbox/status）。返回还要提醒的 id；母舰太旧（404）或接口不认（405）= 不知道，返回 undefined（调用方照常提醒）。
   * 其它错误（网络、5xx、401）照常抛。
   */
  async inboxOpen(token: string, ids: readonly string[]): Promise<Set<string> | undefined> {
    try {
      const r = await this.call<{ messages: Array<{ id: string; open: boolean }> }>('inbox/status', `/v1/inbox/status?ids=${ids.map(encodeURIComponent).join(',')}`, { token })
      const seen = new Map((r?.messages ?? []).map(m => [m.id, m.open]))
      // 母舰没列出来的（不是发给自己的 / 不存在）：不确定，当作还要提醒
      return new Set(ids.filter(id => seen.get(id) !== false))
    } catch (error) {
      if (error instanceof HttpFailure && (error.status === 404 || error.status === 405)) return undefined
      throw error
    }
  }

  // ---- 团队记忆 ----
  teamPull(token: string, after: number, limit = 200): Promise<TeamPage> {
    return this.call('memory/team', `/v1/memory/team?after=${after}&limit=${limit}&space=team`, { token })
  }

  /** 查自己提议的结果（别人的、不存在的编号不出现在返回里）。一次最多 50 个。 */
  teamProposalStatus(token: string, ids: readonly string[]): Promise<{ proposals: ProposalStatusView[] }> {
    return this.call('memory/team/proposals', `/v1/memory/team/proposals?ids=${ids.map(encodeURIComponent).join(',')}`, { token })
  }

  teamPropose(token: string, proposal: TeamProposal, idempotencyKey: string): Promise<TeamProposalResult> {
    return this.call('memory/team/proposals', '/v1/memory/team/proposals', { method: 'POST', token, idempotencyKey, body: JSON.stringify(proposal) })
  }
}
