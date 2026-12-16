import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Doorbell, JournalRow, MemoryBell, TeamEntry, TeamProposal, TeamProposalResult } from '../src/types.ts'

/**
 * 假母舰：按方案 15.3 的接口约定实现（设备码登录、令牌续期、门铃 + 租约、个人记忆 journal、团队记忆和提议）。
 * 只给测试用，行为尽量贴近真母舰 ae4116f 已有的部分（租约是「拒绝」不是「顶掉」、401 一律不说原因、同一个提议幂等键只收一次）。
 */

interface TokenInfo {
  botId: string
  owner: string
  role: string
  trust: string
  expiresAt: string | null
  revoked: boolean
}

export interface RecordedRequest {
  method: string
  path: string
  token?: string
  instance?: string
  idempotencyKey?: string
  body?: unknown
}

export interface FakeMothership {
  url: string
  requests: RecordedRequest[]
  /** 注册一个 bot，直接发令牌（测试里不走设备码时用）。 */
  issue: (botId: string, opts?: { owner?: string; ttlMs?: number | null; role?: string; trust?: string }) => string
  tokenOf: (botId: string) => string | undefined
  /** 设备码登录：批准 / 拒绝。 */
  approveDevice: (userCode: string, opts: { botId: string; owner: string; role?: string; trust?: string; ttlMs?: number | null }) => void
  denyDevice: (userCode: string, reason?: string) => void
  /** 收到的 POST /v1/device/start 请求体（申请加入带 mode: 'apply' 和 applicant）。 */
  deviceStarts: Array<Record<string, unknown>>
  /** GET /v1/public/info 的返回（不设 = 404）。 */
  setPublicInfo: (value?: Record<string, unknown>) => void
  pendingDevices: () => Array<{ userCode: string; localBotId: string; displayName: string; wantBotId?: string; description?: string; profile?: Record<string, unknown> }>
  /** 角色清单（GET /v1/roles）：测试里直接改。 */
  roles: Array<{ key: string; label: string; description?: string }>
  /** 收到的 PATCH /v1/me/profile 和 POST /v1/me/role-request。 */
  profilePatches: (botId: string) => Array<Record<string, unknown>>
  roleRequests: (botId: string) => Array<Record<string, unknown>>
  /** 收发设置（GET / PATCH /v1/me/settings）：默认值和真母舰一样。 */
  settings: (botId: string) => Record<string, unknown>
  revokeBot: (botId: string) => void
  /** 敲门铃。 */
  ring: (botId: string, bell: Partial<Doorbell> & { id: string; kind: string }) => boolean
  memoryBell: (botId: string, bell: MemoryBell) => boolean
  /** 任意门铃事件（paused / resumed 之类）。 */
  emit: (botId: string, event: string, data: unknown) => boolean
  /** 消息的投递状态（GET /v1/inbox/status 用）：没设过的 id 不出现在返回里（插件当作「还要提醒」）；status 为 pending（或领取超时）才算 open。 */
  setMessageStatus: (id: string, status: 'pending' | 'claimed' | 'acked' | 'dead' | 'expired' | 'withdrawn', open?: boolean) => void
  /** 让 GET /v1/inbox/status 返回某个 HTTP 状态（模拟母舰太旧 404 / 出错 500）；不传 = 恢复。 */
  failInboxStatus: (status?: number) => void
  /** 邀请码（POST /v1/invites/redeem）：addInvite 加一个能用的；之后兑换 404 无效 / 410 已用；failInvite 让某个 code 返回指定状态。redeemed = 收到的兑换请求。 */
  addInvite: (code: string, info: { botId: string; owner?: string; ownerName?: string; role?: string; trust?: string; ttlMs?: number | null; /** 群邀请：兑换要带 personName，没带返回 400 person_name_required */ group?: boolean; /** 兑换后要管理员审核：返回 202 + 设备码，之后用 approveDevice / denyDevice */ review?: boolean }) => void
  failInvite: (code: string, status: number, error?: string) => void
  /** 让接下来的 POST /v1/device/start 返回这个错误（模拟 apply_disabled / apply_full / rate_limited / bad_request）；不传 = 恢复。 */
  failDeviceStart: (status?: number, error?: string) => void
  redeemed: Array<{ code: string; name: string; description?: string; avatar?: string; personName?: string; machine?: string }>
  /** GET /v1/branding 的返回：对象 = 200 + 这个对象；数字 = 返回这个 HTTP 状态；不设（默认）= 404（母舰没有这个接口）。brandingRequests = 收到几次请求。 */
  setBranding: (value?: Record<string, unknown> | number) => void
  brandingRequests: () => number
  /** 名录（GET /v1/directory 返回的 bots）：测试里直接改。 */
  directory: Array<{ id: string; displayName: string }>
  /** 收到的健康上报（POST /v1/health），最新的在最后。 */
  healthReports: (botId: string) => Array<Record<string, unknown>>
  /** 收到的诊断上报（POST /v1/diagnostics），最新的在最后；setDiagnosticsEnabled(false) = 后台全局开关关了（回 { ok: true, enabled: false }，不存）。 */
  diagnosticsReports: (botId: string) => Array<Record<string, unknown>>
  setDiagnosticsEnabled: (on: boolean) => void
  dropPush: (botId: string) => void
  pushConnections: (botId: string) => number
  leaseHolder: (botId: string) => string | undefined
  setLeaseHolder: (botId: string, instance: string | undefined) => void
  /** 会话日志：团队总开关（默认开；undefined = 老母舰，/v1/me 里没有 promptLog、/v1/prompts 返回 404）和母舰存的行。 */
  setPromptLog: (on: boolean | undefined) => void
  /** 母舰是否支持「保存 AI 回复」：undefined = 老母舰（/v1/me 里没有 promptAiReplies）；false = 支持但管理员关了。 */
  setPromptAiReplies: (on: boolean | undefined) => void
  prompts: (botId: string) => Array<{ conversation: string; seq: number; at: string; text: string; role?: string; tools?: string; sessionId?: string }>
  /** 每日记忆快照：收到的 PUT /v1/me/memory-snapshots/:date（按收到顺序）；设置（GET /v1/me/settings 的 snapshot）；setSnapshotSupport(false) = 老母舰，设置里没有 snapshot、PUT 返回 404。 */
  /** 新 bot 自动接入：开了以后，带有效 sponsorToken 的申请当场批准（和 1.0 母舰一样，新 bot 的编号是 <主人>-bot[-n]），设备下一次轮询就能领到令牌。 */
  setAutoApprove: (on: boolean) => void
  snapshots: (botId: string) => Array<{ date: string; body: Record<string, unknown> }>
  setSnapshotSettings: (botId: string, value: { enabled?: boolean; at?: string; visibility?: 'private' | 'team' }) => void
  setSnapshotSupport: (on: boolean) => void
  /** 个人记忆：母舰存的行。 */
  journal: (botId: string) => Array<JournalRow & { seq: number }>
  /** 预置母舰里已有的个人记忆行（restore 测试用）。 */
  seedJournal: (botId: string, rows: JournalRow[]) => void
  /** 团队记忆。 */
  team: { entries: TeamEntry[]; /** 当前的 scopeEpoch；不设 = 像老母舰那样不返回。 */ epoch?: string; /** 模拟「按 bot 过滤」：返回 false 的条目不下发。 */ visible?: (e: TeamEntry) => boolean; proposals: Array<{ id: string; proposal: TeamProposal; status: string; by: string; key: string | null; reason?: string | null }> }
  /** 每个 bot 每天最多提议几条；超了回 429（带 retry-after）。 */
  setProposalLimit: (n: number | undefined) => void
  addTeamEntry: (e: Omit<TeamEntry, 'seq'>) => TeamEntry
  /** 范围变了（条目没变）：给所有在线的插件响一次 rescope 门铃。 */
  rescope: () => void
  /** 批准待批准的提议；opts.text = 审批人改过正文（母舰下发的和本机的不一样）。 */
  approveProposal: (id: string, opts?: { text?: string }) => void
  /** 拒绝待批准的提议（审批人在命令行拒绝）：不下发任何条目，只是提议的状态变成 rejected。 */
  rejectProposal: (id: string, reason?: string) => void
  /** 让下一次对这个路径（前缀）的请求返回指定状态码。 */
  failNext: (pathPrefix: string, status: number, times?: number, retryAfterSec?: number) => void
  tokenRefreshes: () => number
  close: () => Promise<void>
}

export async function startFakeMothership(): Promise<FakeMothership> {
  let promptLogOn: boolean | undefined = true
  let promptAiRepliesOn: boolean | undefined
  const promptRows = new Map<string, Array<{ conversation: string; seq: number; at: string; text: string; role?: string; tools?: string; sessionId?: string }>>()
  const tokens = new Map<string, TokenInfo>()
  const botToken = new Map<string, string>()
  const devices = new Map<string, { userCode: string; localBotId: string; displayName: string; wantBotId?: string; description?: string; profile?: Record<string, unknown>; claimed?: boolean; result?: { status: 'approved' | 'denied'; info?: TokenInfo; token?: string; reason?: string } }>()
  /** 续过期的旧令牌：宽限期内别的调用还能用，但再拿它 refresh 回 409。 */
  const superseded = new Set<string>()
  const liveKeys = new Set<string>()
  let proposalLimit: number | undefined
  const proposalCount = new Map<string, number>()
  const leases = new Map<string, string>()
  const pushes = new Map<string, Array<{ res: ServerResponse; instance: string }>>()
  const journals = new Map<string, Array<JournalRow & { seq: number }>>()
  const healths = new Map<string, Array<Record<string, unknown>>>()
  const diagnostics = new Map<string, Array<Record<string, unknown>>>()
  let diagnosticsEnabled = true
  const profilePatches = new Map<string, Array<Record<string, unknown>>>()
  const roleRequests = new Map<string, Array<Record<string, unknown>>>()
  const memberSettings = new Map<string, Record<string, unknown>>()
  const defaultSettings = (): Record<string, unknown> => ({ directory: 'team', presence: 'show', accept: 'all', allowlist: [], contactRequests: 'on', blocked: [] })
  const snapshotLog = new Map<string, Array<{ date: string; body: Record<string, unknown> }>>()
  const snapshotCfg = new Map<string, { enabled: boolean; at: string; visibility: 'private' | 'team' }>()
  let snapshotSupport = true
  let autoApprove = false
  const team: FakeMothership['team'] = { entries: [], proposals: [] }
  const idem = new Map<string, { fingerprint: string; result: TeamProposalResult }>()
  const failures: Array<{ prefix: string; status: number; left: number; retryAfterSec?: number }> = []
  const requests: RecordedRequest[] = []
  let seq = 0
  let counter = 0
  const messageStatuses = new Map<string, { status: string; open: boolean }>()
  const invites = new Map<string, { info: { botId: string; owner?: string; ownerName?: string; role?: string; trust?: string; ttlMs?: number | null; group?: boolean; review?: boolean }; used: boolean; fail?: number; failError?: string }>()
  const deviceStarts: Array<Record<string, unknown>> = []
  let publicInfo: Record<string, unknown> | undefined
  let deviceStartFailure: { status: number; error: string } | undefined
  const redeemed: FakeMothership['redeemed'] = []
  let inboxStatusFailure: number | undefined
  let brandingValue: Record<string, unknown> | number | undefined
  let brandingRequests = 0
  let refreshes = 0

  const mint = (): string => `mst_fake_${++counter}_${Math.random().toString(36).slice(2, 10)}`
  const issue: FakeMothership['issue'] = (botId, opts = {}) => {
    const token = mint()
    tokens.set(token, { botId, owner: opts.owner ?? 'alice', role: opts.role ?? 'dev', trust: opts.trust ?? 'local', expiresAt: opts.ttlMs === null ? null : new Date(Date.now() + (opts.ttlMs ?? 30 * 86_400_000)).toISOString(), revoked: false })
    botToken.set(botId, token)
    return token
  }

  const json = (res: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers })
    res.end(JSON.stringify(value))
  }
  const readBody = async (req: IncomingMessage): Promise<unknown> => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const text = Buffer.concat(chunks).toString('utf8')
    return text ? JSON.parse(text) : undefined
  }
  const bearer = (req: IncomingMessage) => /^Bearer +(\S+)$/i.exec(String(req.headers.authorization ?? ''))?.[1]
  const live = (token: string | undefined): (TokenInfo & { token: string }) | undefined => {
    const info = token ? tokens.get(token) : undefined
    if (!info || info.revoked || (info.expiresAt && Date.parse(info.expiresAt) <= Date.now())) return undefined
    return { ...info, token: token! }
  }

  const push = (botId: string, event: string, data: unknown, id?: string): boolean => {
    const conns = pushes.get(botId) ?? []
    for (const c of conns) c.res.write(`${id ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    return conns.length > 0
  }

  const applyEntry = (e: Omit<TeamEntry, 'seq'>): TeamEntry => {
    const entry = { ...e, seq: ++seq }
    team.entries.push(entry)
    if (e.op === 'remove') liveKeys.delete(e.key)
    else liveKeys.add(e.key)
    for (const botId of pushes.keys()) push(botId, 'memory', { space: 'team', seq: entry.seq })
    return entry
  }

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', 'http://fake')
        const path = url.pathname
        const body = req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT' ? await readBody(req) : undefined
        const instance = typeof req.headers['x-bot-instance'] === 'string' ? req.headers['x-bot-instance'] : undefined
        const idemKey = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined
        requests.push({ method: req.method ?? 'GET', path: path + url.search, ...(bearer(req) ? { token: bearer(req)! } : {}), ...(instance ? { instance } : {}), ...(idemKey ? { idempotencyKey: idemKey } : {}), ...(body !== undefined ? { body } : {}) })

        const fail = failures.find(f => path.startsWith(f.prefix) && f.left > 0)
        if (fail) {
          fail.left -= 1
          return json(res, fail.status, { error: 'injected failure', message: 'injected failure' }, fail.retryAfterSec ? { 'retry-after': String(fail.retryAfterSec) } : {})
        }

        // ---- 设备码（无令牌）----
        if (path === '/v1/invites/redeem' && req.method === 'POST') {
          const b = body as { code?: string; name?: string; description?: string; avatar?: string; personName?: string; machine?: string }
          // 老母舰的兑换接口是严格校验：多一个字段就 400（实测）——插件不能带 machine
          const extra = Object.keys(body as object).filter(k => !['code', 'name', 'description', 'avatar', 'personName'].includes(k))
          if (extra.length > 0) return json(res, 400, { error: 'bad_request', message: `请求体：Unrecognized key: "${extra[0]}"` })
          const inv = typeof b.code === 'string' ? invites.get(b.code) : undefined
          if (!inv) return json(res, 404, { error: 'invalid_invite' })
          if (inv.fail) return json(res, inv.fail, { error: inv.failError ?? 'injected' }, inv.fail === 429 ? { 'retry-after': '30' } : {})
          if (inv.used) return json(res, 410, { error: 'invite_used' })
          if (inv.info.group && !b.personName) return json(res, 400, { error: 'person_name_required' })
          inv.used = !inv.info.group // 群邀请可以多人用
          redeemed.push({ code: b.code!, name: String(b.name), ...(b.description ? { description: b.description } : {}), ...(b.avatar ? { avatar: b.avatar } : {}), ...(b.personName ? { personName: b.personName } : {}), ...(b.machine ? { machine: b.machine } : {}) })
          if (inv.info.review) {
            const deviceCode = `dc_${++counter}`
            devices.set(deviceCode, { userCode: `REVW-${1000 + counter}`, localBotId: inv.info.botId, displayName: String(b.name) })
            return json(res, 202, { deviceCode, userCode: `REVW-${1000 + counter}`, interval: 1, expiresIn: 600 })
          }
          const token = issue(inv.info.botId, { owner: inv.info.owner ?? 'alice', ttlMs: inv.info.ttlMs === undefined ? 30 * 86_400_000 : inv.info.ttlMs, role: inv.info.role ?? 'dev', trust: inv.info.trust ?? 'local' })
          const t = tokens.get(token)!
          return json(res, 200, { token, botId: inv.info.botId, owner: t.owner, ownerName: inv.info.ownerName ?? '孔', role: t.role, trust: t.trust, expiresAt: t.expiresAt })
        }

        if (path === '/v1/device/start' && req.method === 'POST') {
          const b = body as { mode?: string; applicant?: { personName?: string }; localBotId: string; displayName: string; wantBotId?: string; description?: string; profile?: Record<string, unknown> }
          deviceStarts.push(structuredClone(body) as Record<string, unknown>)
          if (b.mode === 'apply') {
            // 申请加入：personName 必填（1～32 字），profile.displayName 不给就用「<名字> 的 DS Bot」（和真母舰一样）
            const person = b.applicant?.personName
            if (typeof person !== 'string' || [...person].length < 1 || [...person].length > 32) return json(res, 400, { error: 'bad_request', message: 'applicant.personName 要是 1～32 个字' })
            b.displayName = String(b.profile?.displayName ?? `${person} 的 DS Bot`)
          }
          if (deviceStartFailure) return json(res, deviceStartFailure.status, { error: deviceStartFailure.error, message: '注入的失败' })
          if (!b.localBotId || !b.displayName) return json(res, 400, { error: 'bad_request', message: 'localBotId 和 displayName 必填' })
          if (!/^[A-Za-z0-9._-]{1,64}$/.test(b.localBotId)) return json(res, 400, { error: 'bad_request', message: 'localBotId：只能包含字母、数字、点、下划线、连字符' }) // 和真母舰一样
          const deviceCode = `dc_${++counter}`
          const userCode = `ABCD-${String(1000 + counter)}`
          const entry: (typeof devices extends Map<string, infer V> ? V : never) = { userCode, localBotId: b.localBotId, displayName: b.displayName, ...(b.wantBotId ? { wantBotId: b.wantBotId } : {}), ...(b.description ? { description: b.description } : {}), ...(b.profile ? { profile: b.profile } : {}) }
          devices.set(deviceCode, entry)
          const sponsor = autoApprove && b.mode === 'apply' ? live((body as { sponsorToken?: string }).sponsorToken) : undefined
          if (sponsor) {
            const token = mint()
            const info: TokenInfo = { botId: `${sponsor.owner}-bot-${counter}`, owner: sponsor.owner, role: sponsor.role, trust: 'local', expiresAt: null, revoked: false }
            tokens.set(token, info)
            botToken.set(info.botId, token)
            entry.result = { status: 'approved', info, token }
            return json(res, 200, { deviceCode, userCode, expiresIn: 600, interval: 1, autoApproved: true })
          }
          return json(res, 200, { deviceCode, userCode, expiresIn: 600, interval: 1 })
        }
        if (path === '/v1/device/token' && req.method === 'POST') {
          const d = devices.get((body as { deviceCode: string }).deviceCode)
          if (!d) return json(res, 410, { error: 'expired_token' })
          if (!d.result) return json(res, 428, { error: 'authorization_pending' })
          if (d.result.status === 'denied') return json(res, 403, { error: 'access_denied', ...(d.result.reason ? { reason: d.result.reason } : {}) })
          if (d.claimed) return json(res, 410, { error: 'already_delivered', message: '令牌已经领过了（只返回一次）' })
          d.claimed = true
          const info = d.result.info!
          return json(res, 200, { token: d.result.token, botId: info.botId, owner: info.owner, role: info.role, trust: info.trust, expiresAt: info.expiresAt })
        }

        if (path === '/v1/public/info' && req.method === 'GET') return publicInfo ? json(res, 200, publicInfo) : json(res, 404, { error: 'not found' })
        if (path === '/v1/roles' && req.method === 'GET') return json(res, 200, api.roles)

        // ---- 以下都要令牌；401 一律不说原因 ----
        const auth = live(bearer(req))
        if (!auth) return json(res, 401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer realm="mothership"' })

        if (path === '/v1/health' && req.method === 'POST') {
          const list = healths.get(auth.botId) ?? []
          list.push(body as Record<string, unknown>)
          healths.set(auth.botId, list)
          return json(res, 200, { ok: true })
        }

        if (path === '/v1/diagnostics' && req.method === 'POST') {
          if (!diagnosticsEnabled) return json(res, 200, { ok: true, enabled: false })
          const list = diagnostics.get(auth.botId) ?? []
          list.push(body as Record<string, unknown>)
          diagnostics.set(auth.botId, list)
          return json(res, 200, { ok: true, enabled: true })
        }

        if (path === '/v1/me/profile' && req.method === 'PATCH') {
          const patch = body as Record<string, unknown>
          if (typeof patch.avatar === 'string' && patch.avatar.length > 65536) return json(res, 400, { error: 'bad_request', message: '头像太大（≤64 KB）' })
          const list = profilePatches.get(auth.botId) ?? []
          list.push(patch)
          profilePatches.set(auth.botId, list)
          return json(res, 200, { ok: true })
        }
        if (path === '/v1/me/role-request' && req.method === 'POST') {
          const b = body as { role?: string; reason?: string }
          if (!api.roles.some(r => r.key === b?.role)) return json(res, 400, { error: 'bad_request', message: `没有这个角色：${b?.role}` })
          const list = roleRequests.get(auth.botId) ?? []
          list.push(b as Record<string, unknown>)
          roleRequests.set(auth.botId, list)
          return json(res, 200, { ok: true, status: 'pending' })
        }
        const snap = /^\/v1\/me\/memory-snapshots\/([^/]+)$/.exec(path)
        if (snap && req.method === 'PUT') {
          if (!snapshotSupport) return json(res, 404, { error: 'not found' })
          const list = snapshotLog.get(auth.botId) ?? []
          list.push({ date: decodeURIComponent(snap[1]!), body: body as Record<string, unknown> })
          snapshotLog.set(auth.botId, list)
          return json(res, 200, { ok: true, ref: `MEM-${auth.botId}/memory@v${list.length}`, replaced: false })
        }
        if (path === '/v1/me/settings' && (req.method === 'GET' || req.method === 'PATCH')) {
          const cur = { ...(memberSettings.get(auth.botId) ?? defaultSettings()), ...(snapshotSupport ? { snapshot: snapshotCfg.get(auth.botId) ?? { enabled: true, at: '21:00', visibility: 'private' } } : {}) }
          if (req.method === 'PATCH') {
            const patch = body as Record<string, unknown>
            const enums: Record<string, string[]> = { directory: ['team', 'role', 'hidden'], presence: ['show', 'invisible'], accept: ['all', 'allowlist', 'dnd', 'none'], contactRequests: ['on', 'off'] }
            for (const [k, v] of Object.entries(patch)) {
              if (enums[k] ? !enums[k]!.includes(String(v)) : !['allowlist', 'dndUntil', 'blocked'].includes(k)) return json(res, 400, { error: 'bad_request', message: `设置 ${k} 的值不对` })
            }
            memberSettings.set(auth.botId, { ...cur, ...patch })
            return json(res, 200, memberSettings.get(auth.botId))
          }
          return json(res, 200, cur)
        }

        if (path === '/v1/branding' && req.method === 'GET') {
          brandingRequests += 1
          if (brandingValue === undefined) return json(res, 404, { error: 'not found' })
          return typeof brandingValue === 'number' ? json(res, brandingValue, { error: 'fail' }) : json(res, 200, brandingValue)
        }

        if (path === '/v1/directory' && req.method === 'GET') return json(res, 200, { bots: api.directory })

        if (path === '/v1/inbox/status' && req.method === 'GET') {
          if (inboxStatusFailure) return json(res, inboxStatusFailure, { error: 'fail' })
          const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean)
          return json(res, 200, { messages: ids.filter(id => messageStatuses.has(id)).map(id => ({ id, ...messageStatuses.get(id)! })) })
        }

        if (path === '/v1/token/refresh' && req.method === 'POST') {
          if (superseded.has(auth.token)) return json(res, 409, { error: 'conflict', message: '这个令牌已经续过期了，旧令牌只在宽限期内能用，不能再续' })
          refreshes += 1
          superseded.add(auth.token)
          const info = tokens.get(auth.token)!
          const token = mint()
          tokens.set(token, { ...info, expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString() })
          botToken.set(info.botId, token)
          return json(res, 200, { token, expiresAt: tokens.get(token)!.expiresAt })
        }
        if (path === '/v1/me') return json(res, 200, { id: auth.botId, owner: auth.owner, role: auth.role, trust: auth.trust, expiresAt: auth.expiresAt, ...(promptLogOn === undefined ? {} : { promptLog: promptLogOn }), ...(promptAiRepliesOn === undefined ? {} : { promptAiReplies: promptAiRepliesOn }) })

        if (path === '/v1/prompts' && req.method === 'POST') {
          if (promptLogOn === undefined) return json(res, 404, { error: 'not_found' })
          if (!promptLogOn) return json(res, 403, { error: 'prompt_log_disabled' })
          if (leases.get(auth.botId) !== instance) return json(res, 409, { code: 'LEASE_REQUIRED' })
          const b = body as { conversation?: string; sessionId?: string; items?: Array<{ seq: number; at: string; text: string; role?: string; tools?: string }> }
          const list = promptRows.get(auth.botId) ?? []
          const out = { accepted: 0, duplicates: 0 }
          for (const it of b.items ?? []) {
            const role = it.role ?? 'user'
            if (list.some(r => r.conversation === b.conversation && r.seq === it.seq && (r.role ?? 'user') === role)) out.duplicates += 1
            else {
              list.push({ conversation: String(b.conversation), seq: it.seq, at: it.at, text: it.text, ...(it.role ? { role: it.role } : {}), ...(it.tools ? { tools: it.tools } : {}), ...(b.sessionId ? { sessionId: b.sessionId } : {}) })
              out.accepted += 1
            }
          }
          promptRows.set(auth.botId, list)
          return json(res, 200, out)
        }
        if (path === '/v1/me/prompts' && req.method === 'GET') {
          if (promptLogOn === undefined) return json(res, 404, { error: 'not_found' })
          const limit = Number(url.searchParams.get('limit') ?? 20)
          return json(res, 200, { items: (promptRows.get(auth.botId) ?? []).slice().reverse().slice(0, limit) })
        }

        if (path === '/v1/push' && req.method === 'GET') {
          if (!instance) return json(res, 400, { code: 'BAD_INSTANCE' })
          const holder = leases.get(auth.botId)
          if (holder && holder !== instance) return json(res, 409, { code: 'LEASE_HELD', heldBy: holder })
          leases.set(auth.botId, instance)
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
          res.write(`event: ready\ndata: ${JSON.stringify({ bot: auth.botId, instance })}\n\n`)
          const conn = { res, instance }
          pushes.set(auth.botId, [...(pushes.get(auth.botId) ?? []), conn])
          req.on('close', () => {
            pushes.set(auth.botId, (pushes.get(auth.botId) ?? []).filter(c => c !== conn))
            if (leases.get(auth.botId) === instance && (pushes.get(auth.botId) ?? []).length === 0) leases.delete(auth.botId)
          })
          return
        }

        if (path === '/v1/sync/journal') {
          if (req.method === 'POST') {
            if (leases.get(auth.botId) !== instance) return json(res, 409, { code: 'LEASE_REQUIRED' })
            const rows = ((body as { rows: JournalRow[] }).rows ?? []) as JournalRow[]
            const list = journals.get(auth.botId) ?? []
            const out = { accepted: 0, duplicates: 0, rejected: [] as Array<{ id: string; reason: string }> }
            for (const row of rows) {
              if (!row.scope.startsWith('bot:')) out.rejected.push({ id: row.id, reason: '只同步 bot 自己的记忆' })
              else if (list.some(r => r.id === row.id)) out.duplicates += 1
              else {
                list.push({ ...row, seq: ++seq })
                out.accepted += 1
              }
            }
            journals.set(auth.botId, list)
            return json(res, 200, out)
          }
          const since = Number(url.searchParams.get('since') ?? 0)
          const rows = (journals.get(auth.botId) ?? []).filter(r => r.seq > since).slice(0, 500)
          return json(res, 200, { rows, last: rows.at(-1)?.seq ?? since })
        }

        if (path.startsWith('/v1/memory/team') && auth.trust === 'external') return json(res, 403, { error: 'forbidden', message: 'external 令牌没有团队记忆权限' })
        if (path === '/v1/memory/team' && req.method === 'GET') {
          const after = Number(url.searchParams.get('after') ?? 0)
          const limit = Number(url.searchParams.get('limit') ?? 200)
          const entries = team.entries.filter(e => e.seq > after && (team.visible?.(e) ?? true)).slice(0, limit)
          const scanned = team.entries.filter(e => e.seq > after).slice(0, limit)
          return json(res, 200, { entries, next: scanned.at(-1)?.seq ?? after, ...(team.epoch !== undefined ? { scopeEpoch: team.epoch } : {}) })
        }
        if (path === '/v1/memory/team/proposals' && req.method === 'POST') {
          const p = body as TeamProposal
          if (!['add', 'replace', 'remove'].includes(p?.op) || p?.space !== 'team' || !p?.source?.kind || !p?.localRef) return json(res, 400, { error: 'bad_request', message: '提议格式不对（要有 space=team、op、source、localRef）' })
          const fingerprint = JSON.stringify([p.op, p.key ?? null, p.topic ?? null, p.text ?? null])
          const cached = idemKey ? idem.get(`${auth.botId}:${idemKey}`) : undefined
          if (cached) {
            if (cached.fingerprint !== fingerprint) return json(res, 409, { error: 'idempotency_conflict', message: '同一个 Idempotency-Key 内容不同' })
            return json(res, 200, { ...cached.result, duplicate: true })
          }
          const used = proposalCount.get(auth.botId) ?? 0
          if (proposalLimit !== undefined && used >= proposalLimit) return json(res, 429, { error: 'rate_limited', message: '今天的提议数超限' }, { 'retry-after': '1' })
          proposalCount.set(auth.botId, used + 1)
          const id = `p${++counter}`
          let result: TeamProposalResult
          if (!p.text && p.op !== 'remove') result = { proposalId: id, status: 'rejected', reason: '正文不能为空', key: null }
          else if (p.text && /sk-[A-Za-z0-9]{10,}/.test(p.text)) result = { proposalId: id, status: 'rejected', reason: '疑似密钥', key: null }
          else if (p.op !== 'add' && !(p.key && liveKeys.has(p.key))) result = { proposalId: id, status: 'rejected', reason: 'key 不存在', key: null }
          else if (p.source.kind === 'person' && auth.trust !== 'external') {
            const key = p.op === 'add' ? `k${++counter}` : p.key!
            const e = applyEntry({ op: p.op, key, ...(p.topic ? { topic: p.topic } : {}), ...(p.text ? { text: p.text } : {}), by: p.source.id, approvedBy: p.source.id, at: new Date().toISOString(), proposalId: id, via: auth.botId })
            result = { proposalId: id, status: 'applied', seq: e.seq, key }
          } else result = { proposalId: id, status: 'pending', key: p.op === 'add' ? null : p.key! }
          team.proposals.push({ id, proposal: p, status: result.status, by: auth.botId, key: result.key ?? null })
          if (idemKey) idem.set(`${auth.botId}:${idemKey}`, { fingerprint, result })
          return json(res, 200, result)
        }

        if (path === '/v1/memory/team/proposals' && req.method === 'GET') {
          const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean)
          if (ids.length === 0 || ids.length > 50) return json(res, 400, { error: 'bad_request', message: 'ids 要带 1～50 个' })
          const proposals = ids.flatMap(id => team.proposals.filter(p => p.id === id && p.by === auth.botId)).map(p => ({ proposalId: p.id, op: p.proposal.op, key: p.key, status: p.status, reason: p.reason ?? null, seq: null, decidedBy: p.status === 'pending' ? null : 'admin', decidedAt: p.status === 'pending' ? null : new Date().toISOString() }))
          return json(res, 200, { proposals })
        }

        json(res, 404, { error: 'not found' })
      } catch (error) {
        if (!res.headersSent) json(res, 500, { error: (error as Error).message })
        else res.end()
      }
    })()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port

  const api: FakeMothership = {
    url: `http://127.0.0.1:${port}`,
    requests,
    issue,
    tokenOf: botId => botToken.get(botId),
    approveDevice: (userCode, o) => {
      const d = [...devices.values()].find(x => x.userCode === userCode)
      if (!d) throw new Error(`没有这个登录码：${userCode}`)
      const token = mint()
      const info: TokenInfo = { botId: o.botId, owner: o.owner, role: o.role ?? 'dev', trust: o.trust ?? 'local', expiresAt: o.ttlMs === null ? null : new Date(Date.now() + (o.ttlMs ?? 30 * 86_400_000)).toISOString(), revoked: false }
      tokens.set(token, info)
      botToken.set(o.botId, token)
      d.result = { status: 'approved', info, token }
    },
    denyDevice: (userCode, reason) => {
      const d = [...devices.values()].find(x => x.userCode === userCode)
      if (d) d.result = { status: 'denied', ...(reason ? { reason } : {}) }
    },
    deviceStarts,
    setPublicInfo: value => {
      publicInfo = value
    },
    pendingDevices: () => [...devices.values()].filter(d => !d.result).map(({ userCode, localBotId, displayName, wantBotId, description, profile }) => ({ userCode, localBotId, displayName, ...(wantBotId ? { wantBotId } : {}), ...(description ? { description } : {}), ...(profile ? { profile } : {}) })),
    roles: [{ key: 'dev', label: '开发', description: '写代码' }, { key: 'ui-design', label: 'UI 设计' }],
    profilePatches: botId => profilePatches.get(botId) ?? [],
    roleRequests: botId => roleRequests.get(botId) ?? [],
    settings: botId => memberSettings.get(botId) ?? defaultSettings(),
    snapshots: botId => snapshotLog.get(botId) ?? [],
    setAutoApprove: on => {
      autoApprove = on
    },
    setSnapshotSettings: (botId, value) => void snapshotCfg.set(botId, { ...(snapshotCfg.get(botId) ?? { enabled: true, at: '21:00', visibility: 'private' }), ...value }),
    setSnapshotSupport: on => {
      snapshotSupport = on
    },
    revokeBot: botId => {
      for (const info of tokens.values()) if (info.botId === botId) info.revoked = true
      for (const c of pushes.get(botId) ?? []) c.res.end()
    },
    ring: (botId, bell) => push(botId, 'message', { hop: 1, from: 'someone', createdAt: new Date().toISOString(), ...bell }, bell.id),
    memoryBell: (botId, bell) => push(botId, 'memory', bell),
    emit: (botId, event, data) => push(botId, event, data),
    setMessageStatus: (id, status, open) => void messageStatuses.set(id, { status, open: open ?? status === 'pending' }),
    failInboxStatus: status => {
      inboxStatusFailure = status
    },
    addInvite: (code, info) => void invites.set(code, { info, used: false }),
    failInvite: (code, status, error) => {
      const inv = invites.get(code)
      if (inv) {
        inv.fail = status
        if (error) inv.failError = error
      }
    },
    failDeviceStart: (status, error) => {
      deviceStartFailure = status ? { status, error: error ?? 'injected' } : undefined
    },
    redeemed,
    setBranding: value => {
      brandingValue = value
    },
    brandingRequests: () => brandingRequests,
    directory: [],
    healthReports: botId => healths.get(botId) ?? [],
    diagnosticsReports: botId => diagnostics.get(botId) ?? [],
    setDiagnosticsEnabled: on => void (diagnosticsEnabled = on),
    dropPush: botId => {
      for (const c of pushes.get(botId) ?? []) c.res.destroy()
    },
    pushConnections: botId => (pushes.get(botId) ?? []).length,
    leaseHolder: botId => leases.get(botId),
    setLeaseHolder: (botId, instance) => (instance ? leases.set(botId, instance) : leases.delete(botId)),
    setPromptLog: on => void (promptLogOn = on),
    setPromptAiReplies: on => void (promptAiRepliesOn = on),
    prompts: botId => promptRows.get(botId) ?? [],
    journal: botId => journals.get(botId) ?? [],
    seedJournal: (botId, rows) => journals.set(botId, [...(journals.get(botId) ?? []), ...rows.map(r => ({ ...r, seq: ++seq }))]),
    team,
    addTeamEntry: applyEntry,
    rescope: () => {
      for (const botId of pushes.keys()) push(botId, 'memory', { space: 'team', seq: team.entries.at(-1)?.seq ?? 0, rescope: true })
    },
    approveProposal: (id, opts) => {
      const p = team.proposals.find(x => x.id === id)
      if (!p || p.status !== 'pending') throw new Error(`没有待批准的提议：${id}`)
      p.status = 'applied'
      applyEntry({ op: p.proposal.op, key: p.proposal.key ?? `k${++counter}`, ...(p.proposal.topic ? { topic: p.proposal.topic } : {}), ...((opts?.text ?? p.proposal.text) ? { text: opts?.text ?? p.proposal.text } : {}), by: p.proposal.source.id, approvedBy: 'admin', proposalId: p.id, via: p.by })
    },
    rejectProposal: (id, reason) => {
      const p = team.proposals.find(x => x.id === id)
      if (!p || p.status !== 'pending') throw new Error(`没有待批准的提议：${id}`)
      p.status = 'rejected'
      p.reason = reason ?? null
    },
    failNext: (pathPrefix, status, times = 1, retryAfterSec) => void failures.push({ prefix: pathPrefix, status, left: times, ...(retryAfterSec ? { retryAfterSec } : {}) }),
    setProposalLimit: n => void (proposalLimit = n),
    tokenRefreshes: () => refreshes,
    close: async () => {
      for (const conns of pushes.values()) for (const c of conns) c.res.destroy()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  }
  return api
}
