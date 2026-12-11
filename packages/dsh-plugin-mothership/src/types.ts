import type { MemoryScope } from './scope.ts'
/** 插件里各层共用的类型。接口形状按方案 15.3（插件 ↔ 母舰接口约定）。 */

export type Log = (entry: Record<string, unknown>) => void

/** 门铃：母舰通过 /v1/push 发来，只有消息的元数据，没有正文。 */
export interface Doorbell {
  id: string
  kind: string
  from: string
  workItem?: string
  hop: number
  createdAt: string
  /** kind=broadcast 时可选：公告标题、重要程度、是否要求确认（母舰带了就用，没带就退化成「母舰公告」）。 */
  title?: string
  priority?: string
  requireAck?: boolean
  /** kind=message 且消息带共享空间里的文件引用时可选：文件编号、标题、来源链接（只是元数据，不含正文）。母舰没带就没有这个字段。 */
  refs?: DoorbellRef[]
}

/** 门铃里的一个文件引用（共享空间里的文件）。 */
export interface DoorbellRef {
  ref: string
  title?: string
  /** 来源链接（原文所在的网址）。 */
  link?: string
}

/** 门铃 `event: admin` 的数据：管理员对这个 bot 做的操作。 */
export interface AdminEvent {
  /** 母舰写 pause / resume / disable / enable；老写法 paused / resumed / disabled / enabled 也认。 */
  action: 'pause' | 'resume' | 'disable' | 'enable' | 'paused' | 'resumed' | 'disabled' | 'enabled'
  reason?: string
  by?: string
  /** 只在 pause / resume 时带：global / owner / bot。 */
  scope?: string
}

/** 成员自己的名录资料（login 时带上，之后插件自动同步）。头像：https 链接或 data:image/…;base64，≤64 KB。 */
export interface MemberProfile {
  displayName: string
  avatar?: string
  description?: string
  /** 只在 device/start 里带：想要的角色 key（管理员批准时可以改）。 */
  role?: string
}

/** GET / PATCH /v1/me/settings：成员自己设的可见性和收消息规则。 */
export interface MemberSettings {
  directory: 'team' | 'role' | 'hidden'
  presence: 'show' | 'invisible'
  accept: 'all' | 'allowlist' | 'dnd' | 'none'
  allowlist: string[]
  contactRequests: 'on' | 'off'
  dndUntil?: string | null
  blocked: string[]
  /** 每日记忆快照的设置（1.0 起的母舰才有；没有这个字段 = 母舰太旧，插件不交快照）。 */
  snapshot?: { enabled: boolean; at: string; visibility: 'private' | 'team' }
}

/** GET /v1/roles 返回的一项。 */
export interface RoleInfo {
  key: string
  label: string
  description?: string
}

/** 门铃 `event: memory` 的数据。 */
export interface MemoryBell {
  space: string
  seq: number
  /** 适用范围变了（条目没变）：同一个 seq 再响一次，要立刻拉一次并对 scopeEpoch。 */
  rescope?: true
}

/** 一个绑定登录后拿到的凭据（存在插件自己的状态目录里，0600）。 */
export interface Credentials {
  version: 1
  localBotId: string
  motherBotId: string
  owner: string
  /** 主人的显示名（邀请码接入时母舰告知；设备码登录没有）。 */
  ownerName?: string
  role: string
  trust: string
  mothershipUrl: string
  token: string
  issuedAt: string
  expiresAt: string | null
  /** 常驻实例编号：推送通道、记忆同步共用（租约按它区分实例）。 */
  instance: string
  /** 记下这个实例编号是哪个进程用的：进程还活着就不复用，免得两个 DSH 绕过租约。 */
  instancePid: number
  /** 令牌被吊销（401）后写入，绑定停止；重新 login 会清掉。 */
  revokedAt?: string
  revokedReason?: string
}

export interface DeviceStartResult {
  deviceCode: string
  userCode: string
  expiresIn: number
  interval: number
}

export type DeviceTokenResult =
  | { kind: 'pending' }
  /** reason：管理员拒绝时写的理由（母舰带了才有）。 */
  | { kind: 'denied'; reason?: string }
  /** 410：deviceCode 过期，或者令牌已经被领走过（令牌只返回一次）。 */
  | { kind: 'expired'; /** 410 already_delivered：令牌已经领走过（不会再给第二次）。 */ delivered?: boolean }
  /** 429：被限速，等一会儿再轮询。 */
  | { kind: 'rate-limited'; retryAfterMs?: number }
  | { kind: 'approved'; token: string; botId: string; owner: string; ownerName?: string; role: string; trust: string; expiresAt: string | null }

/** `POST /v1/invites/redeem` 成功时的返回：和设备码领令牌成功时一样，多一个主人显示名。 */
export interface InviteRedeemResult {
  token: string
  botId: string
  owner: string
  ownerName?: string
  role: string
  trust: string
  expiresAt: string | null
}

/** `GET /v1/public/info`：不用令牌就能看的母舰公开信息（申请加入页用它列角色）。 */
export interface PublicInfo {
  name?: string
  roles: Array<{ key: string; label: string }>
  /** 母舰开不开放申请加入；老母舰没有这个字段 = 当作开放。 */
  applyEnabled: boolean
  version?: string
  /** 母舰支持的新功能（memory-snapshot、auto-join、panel……）；老母舰没有这个字段 = 空。 */
  features: string[]
}

/** 申请加入 / 群邀请要管理员审核时，母舰给的设备码（照设备码逻辑轮询 /v1/device/token）。 */
export interface ReviewTicket {
  deviceCode: string
  /** 轮询间隔（秒）。 */
  interval: number
  /** 多久后过期（秒）。 */
  expiresIn: number
  userCode?: string
}

export type RedeemOutcome = ({ kind: 'approved' } & InviteRedeemResult) | ({ kind: 'review' } & ReviewTicket)

export interface TeamEntry {
  seq: number
  op: 'add' | 'replace' | 'remove'
  key: string
  topic?: string | null
  text?: string
  by?: string
  approvedBy?: string
  at?: string
  /** 12-01 补充：这条记录来自哪个提议（插件自己提议的，下发时靠它对上，不再写一遍）。 */
  proposalId?: string
  /** 12-01 补充：提议的 bot。 */
  via?: string
  /** 适用范围；没有 = 全队。母舰已经按这个 bot 过滤过，客户端只负责在本机文字前加「【适用：…】」。 */
  scope?: MemoryScope
}

/** 团队记忆一页：scopeEpoch 是不透明字符串，变了就要整份重拉（老母舰没有这一项）。 */
export interface TeamPage {
  entries: TeamEntry[]
  next: number
  scopeEpoch?: string
}

export interface TeamProposal {
  space: 'team'
  op: 'add' | 'replace' | 'remove'
  key?: string
  topic?: string
  text?: string
  /** 适用范围（可不给：母舰按 bot 当前做的仓库默认）。 */
  scope?: MemoryScope
  source: { kind: 'person' | 'bot'; id: string }
  localRef: string
}

export interface TeamProposalResult {
  proposalId: string
  status: 'applied' | 'pending' | 'rejected'
  seq?: number
  reason?: string
  /** 12-01 补充：add 生效后的新编号；replace / remove 是原编号；add 待批准时为 null。 */
  key?: string | null
  /** 12-01 补充：同一个 Idempotency-Key 重复提交，返回的是第一次的结果。 */
  duplicate?: boolean
}

/** `GET /v1/memory/team/proposals?ids=` 返回的一条：提议方查自己提议的结果。 */
export interface ProposalStatusView {
  proposalId: string
  op: 'add' | 'replace' | 'remove'
  key: string | null
  status: 'pending' | 'applied' | 'rejected'
  reason: string | null
  seq: number | null
  decidedBy: string | null
  decidedAt: string | null
}

/** DS Bot journal.jsonl 的一行（只列我们用到的字段）。 */
export interface JournalRow {
  time?: string
  id: string
  op: string
  scope: string
  file?: string
  actor?: string
  actorName?: string
  before?: string
  after?: string
}

/** DS Bot 本机 API 返回的记忆条目。 */
export interface DsMemoryEntry {
  id: string
  scope: string
  topic: string | null
  text: string
  pinned?: boolean
}

/** 令牌被吊销（或过期）：绑定要停止，重试没有意义。 */
export class RevokedError extends Error {
  constructor(message = '令牌被母舰拒绝（吊销或已过期）') {
    super(message)
    this.name = 'RevokedError'
  }
}

/** 母舰或 DS Bot 返回了非 2xx。 */
export class HttpFailure extends Error {
  readonly status: number
  readonly body: unknown
  readonly retryAfterMs: number | undefined
  constructor(what: string, status: number, body: unknown, retryAfterMs?: number) {
    super(`${what} → HTTP ${status}${body && typeof body === 'object' && 'message' in body ? `：${String((body as { message: unknown }).message)}` : ''}`)
    this.name = 'HttpFailure'
    this.status = status
    this.body = body
    this.retryAfterMs = retryAfterMs
  }
  /** 4xx（除了 408/429）是请求本身有问题，重试不会变好。 */
  get permanent(): boolean {
    return this.status >= 400 && this.status < 500 && this.status !== 408 && this.status !== 429
  }
}

/** POST /v1/health 的内容（插件每 5 分钟上报一次）。 */
export interface HealthReport {
  plugin: string
  dsh: string | null
  dsBot: string | null
  /** bound：已连上母舰、本机 DS Bot 也在；error：连上母舰但本机 DS Bot 连不上（唤醒会失败）。 */
  binding: 'bound' | 'unbound' | 'error'
  wakeups1h: number
  failures1h: number
  usage?: Record<string, number>
  /** bot 的母舰工具（MCP 能力）状态：ready / pending-restart（等主人重开 App）/ missing / error。拿不到就不带。 */
  capability?: 'ready' | 'pending-restart' | 'missing' | 'error'
  /** 一句原因（≤ 120 字），missing / error 时带。 */
  capabilityNote?: string
}
