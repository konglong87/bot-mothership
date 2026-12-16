import type { MemoryScope } from './memory-scope.ts'
/**
 * 母舰的领域类型：存储层（store/）、服务层（registry / mailbox / journal-store）和 HTTP / MCP 层共用，
 * 本身不依赖任何数据库。
 */

/** 运行位置 = 信任等级：hosted 在我们服务器上，local 在成员电脑上，external 是接入方自己的客户端。 */
export const TRUST_LEVELS = ['hosted', 'local', 'external'] as const
export type Trust = (typeof TRUST_LEVELS)[number]

/**
 * 角色是「角色清单」里的 key（管理员在后台维护，见 roles.ts）。清单默认：product / ui-design / frontend / backend / qa / review / assistant。
 * 旧版本写死的 requirement / design / dev 仍然认（LEGACY_ROLES），已有数据和老插件不用改。
 */
export type BotRole = string

/** 协作层路由的五个环节（req_review = 需求门禁的检查员，不在规则表里，由需求门禁按提交派）：规则表按环节找 bot（见 collab/router.ts）；清单里的每个角色可以标明自己担任哪个环节。 */
export const ROUTE_STEPS = ['requirement', 'design', 'dev', 'review', 'req_review'] as const
export type RouteStep = (typeof ROUTE_STEPS)[number]

/** 旧版写死的角色（现在不在默认清单里，但仍然合法；名字和环节同名）。 */
export const LEGACY_ROLES: Readonly<Record<string, string>> = { requirement: '需求', design: '设计', dev: '开发' }

/** 关键链路上的角色只能由托管 bot 担任（方案 2.5、5.2）。担任 review 环节的角色同理（见 Roles.isCritical）。 */
export const CRITICAL_ROLES: readonly BotRole[] = ['review']

/** 角色清单里的一项。key 创建后不能改；step 是它在协作层路由里担任的环节（可空：只用于名录分组和 role:<key> 寻址）。 */
export interface RoleRow {
  key: string
  label: string
  description: string
  step: RouteStep | null
}

/** 改角色申请：bot 的主人想换角色（影响路由），要管理员批准。 */
export type RoleRequestStatus = 'pending' | 'approved' | 'rejected'
export interface RoleRequestRow {
  id: string
  botId: string
  role: string
  reason: string | null
  status: RoleRequestStatus
  createdAt: string
  decidedBy: string | null
  decidedAt: string | null
  decisionReason: string | null
}

/** 收发设置（18.2）：主人设，管理员可以覆盖。默认值见 settings.ts。 */
export const DIRECTORY_MODES = ['team', 'role', 'hidden'] as const
export const PRESENCE_MODES = ['show', 'invisible'] as const
export const ACCEPT_MODES = ['all', 'allowlist', 'dnd', 'none'] as const
/** 自动接单：auto = 交接一到就按门铃唤醒 bot（默认）；manual = 母舰不按门铃，消息留在收件箱，通知主人决定要不要让 bot 接。 */
export const PICKUP_MODES = ['auto', 'manual'] as const
export interface BotSettings {
  directory: (typeof DIRECTORY_MODES)[number]
  presence: (typeof PRESENCE_MODES)[number]
  accept: (typeof ACCEPT_MODES)[number]
  allowlist: string[]
  contactRequests: 'on' | 'off'
  /** 勿扰到什么时候（ISO）；accept = dnd 且没给 = 一直勿扰到主人改回去。 */
  dndUntil?: string
  blocked: string[]
  /** 自动接单档位（见 PICKUP_MODES）。主人和管理员都能改。 */
  pickup: (typeof PICKUP_MODES)[number]
  /** 这个 bot 每天最多被母舰唤醒几次；没设 = 用全局默认。只有管理员能改。 */
  wakeBudget?: number
}

/** 客户端类型：DS Bot 插件（ds-bot，默认）、Claude Code 接入包（claude-code）、Codex 桌面端（codex）、其他（other）。设备码登录时自报，后台和名录里显示；不影响任何权限。 */
export const CLIENT_KINDS = ['ds-bot', 'claude-code', 'codex', 'other'] as const
export type ClientKind = (typeof CLIENT_KINDS)[number]

export interface BotRow {
  id: string
  owner: string
  role: BotRole
  trust: Trust
  status: 'active' | 'revoked'
  createdAt: string
  expiresAt: string | null
  revokedAt: string | null
  lastSeenAt: string | null
  clientName: string | null
  clientVersion: string | null
  protocolVersion: string | null
  /** 名录里给人看的名字和一句话说明（设备码登录时由插件带来；托管 bot 可以用命令行补）。 */
  displayName: string | null
  description: string | null
  /** 头像：https 链接或 data:image/(png|jpeg|webp);base64,…（解码后 ≤ 64 KB）。 */
  avatar: string | null
  /** 管理员停用的时间（没停用是 null）：令牌暂时不认，可以再启用。和吊销不同，吊销不可恢复。 */
  disabledAt: string | null
  /** 客户端类型（设备码登录时自报；老 bot 和命令行注册的都是 ds-bot）。 */
  clientKind: ClientKind
}

export interface LeaseRow {
  botId: string
  instance: string
  acquiredAt: string
  /** 毫秒时间戳 */
  expiresAt: number
}

/**
 * 业务消息：交接（由调度器根据交接状态机生成）、问询、回答、通知、周知（管理员发给 bot 的广播：发件人 admin:<名字>，不计跳数、不进来回熔断）、
 * 联系请求（contact_request：对方只收白名单时，发件方请求加入白名单，≤100 字，由收件方 contact_respond 回应）。
 * 确认请求（bot → 人）第一版没做。
 */
export const KINDS = ['handoff', 'ask', 'answer', 'notify', 'broadcast', 'contact_request'] as const
export type Kind = (typeof KINDS)[number]

/**
 * 消息的投递状态（队列语义）：
 *   pending  → 等待领取（availableAt 之前不能领，用来做退避）
 *   claimed  → 收件人领走了，claimedUntil 之前别人领不到；到点没确认就回到可领取状态（attempts 已 +1）
 *   acked    → 收件人确认处理完了
 *   dead     → 领取了 maxAttempts 次都没成功处理：放到一边（死信），等人看，不会丢
 *   expired  → 没人领取、超过保留期（或问询到期没回答）
 *   withdrawn → 发件 bot 被强制下线时，撤回它发出的、对方还没领取的消息
 */
export const MESSAGE_STATUSES = ['pending', 'claimed', 'acked', 'dead', 'expired', 'withdrawn'] as const
export type MessageStatus = (typeof MESSAGE_STATUSES)[number]

/** 一条消息在存储里的完整记录（时间都是 ISO 字符串，UTC，可以直接比较大小）。 */
export interface MessageRecord {
  /** 母舰收到的顺序（单调递增，由存储分配） */
  seq: number
  id: string
  sender: string
  recipient: string
  toSpec: string
  kind: Kind
  workItem: string | null
  refs: string[]
  body: string
  hop: number
  deadline: string | null
  replyTo: string | null
  causedBy: string | null
  createdAt: string
  status: MessageStatus
  /** 已经领取（投递）过几次 */
  attempts: number
  availableAt: string
  claimedUntil: string | null
  lastError: string | null
  /** 门铃已经重发几次、下一次什么时候重发（只对没人领取的 pending 消息有意义） */
  ringCount: number
  nextRingAt: string | null
  /** 没人领取的话最晚保留到什么时候 */
  expiresAt: string
  deliveredAt: string | null
  ackedAt: string | null
  deadAt: string | null
  answeredAt: string | null
  /** 熔断用：两个 bot 的配对键、工作项键 */
  pairKey: string | null
  wiKey: string | null
  /** 发送方给的幂等键：同一个 (sender, toSpec, idempotencyKey) 只会存一条 */
  idempotencyKey: string | null
  /** 周知（kind = broadcast）属于哪一次广播；其余消息是 null */
  broadcastId: string | null
}

/** 新消息：存储分配 seq，其余由服务层填好。 */
export type NewMessage = Omit<MessageRecord, 'seq'>

/** 周知的对象：全部 / 按角色 / 按主人 / 指定 bot（只有一个 bot 就是「给某个 bot 发一条」）。 */
export type BroadcastTarget = { all: true } | { roles: string[] } | { owners: string[] } | { bots: string[] }
export const BROADCAST_PRIORITIES = ['normal', 'important'] as const
export type BroadcastPriority = (typeof BROADCAST_PRIORITIES)[number]

export interface BroadcastRow {
  id: string
  title: string | null
  body: string
  priority: BroadcastPriority
  /** true = 要插件确认（inbox_ack）才算已读；false = 领取了就算送达，不再追问 */
  requireAck: boolean
  target: BroadcastTarget
  createdBy: string
  createdAt: string
}

/** 一次广播的一个收件 bot：发出了就带 messageId；被紧急停止跳过的没有消息，skipped 写原因。 */
export interface BroadcastRecipientRow {
  broadcastId: string
  botId: string
  messageId: string | null
  skipped: 'paused' | null
}

/** 记忆日志（DS Bot 的 memory/journal.jsonl）的一行：每次记忆改动一行，带改动前后的整行文本。 */
export interface JournalRow {
  id: string
  time: string
  op: 'add' | 'replace' | 'remove' | 'move'
  /** bot:<DS Bot 里的 bot id>；团队（team）和群（group:）的记忆不同步，因为那是和别人共享的。 */
  scope: string
  file?: string
  before?: string
  after?: string
  [key: string]: unknown
}

/** 会话日志的角色：user = 成员亲手打的字；assistant = AI 对这一轮的最终回复文字（精简版：不含思考过程、工具输入输出）。 */
export type PromptRole = 'user' | 'assistant'

/**
 * 会话日志：成员亲手对自己 bot 打的字，和 AI 对这些话的最终回复（精简版）。（bot, conversation, seq, role）唯一：
 * assistant 记录的 seq = 这一轮开头那条人打的字的 seq，所以和它配成一对。
 */
export interface PromptRow {
  botId: string
  /** 写入那一刻 bot 的主人（人的编号）。 */
  owner: string
  /** 成员电脑上 DS Bot 的对话编号（= DS Bot 会话文件头里的 id，形如 session-<bot id>）。 */
  conversation: string
  /** 这条在对话里的序号（插件按它做水位）。 */
  seq: number
  /** 成员打字的时间（assistant：这一轮最后一段助手文字的时间；ISO，UTC）。 */
  at: string
  receivedAt: string
  text: string
  /** 缺省 = user。 */
  role?: PromptRole
  /** DS Bot 自己的会话编号（新插件带；老记录没有，按 conversation 聚合）。 */
  sessionId?: string | null
  /** assistant 记录的「调用了哪些工具」一行（只有工具名和次数，如 `Read×3, Bash×2`）。 */
  tools?: string | null
}
export interface PromptRecord extends Omit<PromptRow, 'role' | 'sessionId' | 'tools'> {
  id: number
  role: PromptRole
  sessionId: string | null
  tools: string | null
}
/** 查询条件：since 含、until 不含；q 是正文里的关键词（不分大小写）；id 只看这一条；role 不给 = 两种都要；session = 会话编号（sessionId，老记录用 conversation）。 */
export interface PromptFilter {
  owner?: string
  bot?: string
  since?: string
  until?: string
  q?: string
  id?: number
  role?: PromptRole
  session?: string
  offset?: number
  limit: number
}
/** 一段「一次聊天」：同一个会话里相邻两条记录间隔不超过 N 分钟的连续记录（N = 后台设置，默认 30 分钟）。按时间算，不存库。segmentId = `<sessionId>#<这一段第一条记录的 id>`。 */
export interface PromptSegmentRow {
  segmentId: string
  sessionId: string
  botId: string
  owner: string
  firstAt: string
  lastAt: string
  userCount: number
  assistantCount: number
}
/** 会话列表的一行：按（bot、会话编号）聚合；不含正文。 */
export interface PromptSessionRow {
  sessionId: string
  botId: string
  owner: string
  firstAt: string
  lastAt: string
  userCount: number
  assistantCount: number
}
export interface PromptOwnerCount {
  owner: string
  count: number
  lastAt: string
}
export interface PromptSummaryPerson {
  owner: string
  ownerName: string
  count: number
  activeDays: number
  summary: string
}
/** 每周总结：week = 这一周周一的日期（服务器本地时间，YYYY-MM-DD），每周只有一份。 */
export interface PromptSummaryRow {
  week: string
  weekStart: string
  weekEnd: string
  method: 'ai' | 'stats'
  promptCount: number
  createdAt: string
  overview: string
  people: PromptSummaryPerson[]
}

export interface BreakerRow {
  pairKey: string
  workItem: string
  openedAt: string
}

/** 设备码登录请求：插件发起（start），管理员在命令行批准或拒绝，插件轮询（token）领走令牌。 */
export type DeviceStatus = 'pending' | 'approved' | 'denied'
/** cli = 命令行 / 插件的设备码登录（短期限）；apply = 申请加入（插件里填名字，管理员在后台审核，默认 24 小时；群邀请要审核的兑换也走这条）。 */
export type DeviceMode = 'cli' | 'apply'

export interface DeviceRequestRow {
  id: string
  /** 设备码只存哈希（设备码是插件轮询用的长随机串，母舰不留明文）。 */
  deviceCodeHash: string
  /** 给人看的短码（形如 ABCD-1234），只用来让管理员找到这条请求，领不到令牌。 */
  userCode: string
  clientName: string | null
  clientVersion: string | null
  localBotId: string
  displayName: string
  description: string | null
  wantBotId: string | null
  /** 申请时带来的头像和想要的角色（角色清单里的 key；管理员批准时可以改）。 */
  avatar: string | null
  role: string | null
  /** 发起请求的网络地址，只用于审计和限速。 */
  remote: string | null
  createdAt: string
  /** 批准前：请求过期时间；批准后：设备领令牌的最后期限（至少还有 2 分钟）。 */
  expiresAt: string
  status: DeviceStatus
  decidedBy: string | null
  decidedAt: string | null
  botId: string | null
  /** 批准后、设备领走之前，令牌明文暂存在这里；领走、过期、被拒绝都会清掉（见 DeviceLogin）。 */
  tokenPending: string | null
  deliveredAt: string | null
  mode: DeviceMode
  /** 申请人的名字（apply 模式必填）和电脑名（可不填）。 */
  applicantName: string | null
  machine: string | null
  /** 来自哪个群邀请（要审核的群邀请兑换）。 */
  inviteId: string | null
  /** 管理员拒绝时写的理由（可不填），插件轮询时能看到。 */
  denyReason: string | null
  /** 客户端类型（start 时自报，缺省 ds-bot）；批准时写进 bot 记录。 */
  clientKind: ClientKind
}

/** 团队记忆：先有「提议」，生效后才进入按 seq 递增的「条目」日志。space 现在只有 team，字段留给以后的角色记忆。 */
export const MEMORY_OPS = ['add', 'replace', 'remove'] as const
export type MemoryOp = (typeof MEMORY_OPS)[number]
export type ProposalStatus = 'pending' | 'applied' | 'rejected'

export interface TeamProposalRow {
  id: string
  space: string
  op: MemoryOp
  /** replace / remove 要改的条目编号；add 在生效时才分配（待审批时为 null）。 */
  key: string | null
  topic: string | null
  /** 被规则拒绝的（像密钥、太长）不存正文。 */
  text: string | null
  /** 谁写的：person:<id> 或 bot:<id>。bot 一律由令牌决定，person 是插件声明的。 */
  by: string
  sourceKind: 'person' | 'bot'
  /** 通过哪个 bot 的令牌提交的。 */
  via: string
  localRef: string | null
  idempotencyKey: string | null
  requestHash: string | null
  status: ProposalStatus
  reason: string | null
  createdAt: string
  decidedBy: string | null
  decidedAt: string | null
  seq: number | null
  /** 适用范围（见 memory-scope.ts）；null = 全队。 */
  scope: MemoryScope | null
}

export interface TeamEntry {
  seq: number
  space: string
  op: MemoryOp
  key: string
  topic: string
  text: string
  by: string
  approvedBy: string
  proposalId: string
  via: string
  at: string
  /** 适用范围；null = 全队（旧条目都是）。 */
  scope: MemoryScope | null
}

/** bot 的仓库：管理员手动加的（add）或手动排除的（exclude），和自动推的合成它适用的仓库集合。 */
export interface BotRepoOverride {
  botId: string
  repo: string
  mode: 'add' | 'exclude'
  by: string
  at: string
}

/** 管理员（管理后台的登录身份）。令牌只存哈希，和 bot 令牌分开存。 */
export interface AdminRow {
  name: string
  createdAt: string
  revokedAt: string | null
}

/** 服务身份（例如审核服务）：和 bot 令牌分开发放，只能写 types 里列出的产物类型。 */
export interface ServiceRow {
  name: string
  types: string[]
  /** 能领哪类交接（接力：merge / deploy / test，自动修复的返工是 dev）；创建时没给 --roles 就等于 types。 */
  roles: string[]
  /** 令牌能力（0.7.0）：report = 上报工作项 / 节点 / 附件 / 心跳；bridge = 读「需要人」的事件流 + 回写动作。老令牌是空的。 */
  caps: string[]
  createdAt: string
  revokedAt: string | null
}

/** 上报方（来源系统）报上来的工作项元数据（0.7.0）。只存元数据，不存正文。 */
export interface ReportItemRow {
  workItem: string
  title: string
  kind: 'bug' | 'requirement'
  source: 'auto-fix' | 'wish' | 'team'
  project: string | null
  repo: string | null
  owner: string | null
  externalId: string | null
  externalUrl: string | null
  adminUrl: string | null
  links: Array<{ title: string; url: string }>
  /** 首次上报的服务名；只有它能再改。 */
  reportedBy: string
  createdAt: string
  updatedAt: string
  /** 人标「已上线」的时间和人。 */
  liveAt: string | null
  liveBy: string | null
}

/** 上报的一个节点；(workItem, stage, state, round) 唯一。 */
export interface ReportNodeRow {
  seq: number
  workItem: string
  stage: string
  state: string
  round: number
  note: string | null
  /** 节点发生的时间；receivedAt = 母舰收到的时间。 */
  at: string
  receivedAt: string
  by: string
}

/** 紧急停止：global 全部 bot 之间的消息、owner 某个人名下全部 bot、bot 某一个。target 在 global 时是空串。 */
export type KillScope = 'global' | 'owner' | 'bot'
export interface KillRow {
  scope: KillScope
  target: string
  reason: string
  by: string
  at: string
}

/** 插件上报的健康（POST /v1/health）。 */
export interface HealthReport {
  plugin: string | null
  dsh: string | null
  dsBot: string | null
  binding: 'bound' | 'unbound' | 'error'
  wakeups1h: number
  failures1h: number
  usage?: Record<string, number>
  /**
   * bot 的母舰工具（MCP 能力）状态：ready 就绪 / pending-restart 等主人重开 App / missing bot 里没有 / error 出错（例如令牌缺失）。
   * 旧版插件不报，就没有这个字段。capabilityNote 是插件给的一句原因（≤ 120 字）。
   */
  capability?: CapabilityHealth
  capabilityNote?: string | null
}
export type CapabilityHealth = 'ready' | 'pending-restart' | 'missing' | 'error'
export const CAPABILITY_HEALTH: readonly CapabilityHealth[] = ['ready', 'pending-restart', 'missing', 'error']
export interface HealthRow extends HealthReport {
  botId: string
  reportedAt: string
}

/** 插件诊断（POST /v1/diagnostics，见 diagnostics.ts）：每个 bot 只存最近一份。 */
export type DiagKind = 'snapshot' | 'tail'
export interface DiagBrand {
  ok: boolean
  reason?: string
}
/** 一行事件：at、ev 一定有，其余是文字 / 数字 / 布尔字段。 */
export interface DiagEvent {
  at: string
  ev: string
  [field: string]: string | number | boolean
}
export interface DiagnosticsRow {
  botId: string
  reportedAt: string
  pluginVersion: string | null
  kind: DiagKind
  brand: DiagBrand
  binding?: string
  events: DiagEvent[]
  counts: { warn: number; error: number; total: number }
}

/** 管理后台查消息的筛选。 */
export interface MessageSearch {
  bot?: string
  workItem?: string
  kind?: string
  status?: string
  since?: string
  /** 只要 seq 比它小的（翻页） */
  before?: number
  /** 只要发给「人」的消息（person:*）；给了 person 就只要发给这个人的 */
  toPerson?: string | true
  /** 只要还没确认（未读）的 */
  unread?: boolean
  /** 和 bot 对话的另一方（bot id）：bot 和 peer 之间的消息（两个方向）。 */
  peer?: string
  /** 默认从新到旧；asc = 从旧到新（对话视图按时间顺序看）。 */
  order?: 'asc' | 'desc'
  limit: number
}

/** 一个 bot 的推送通道连上 / 断开（租约心跳的历史）。 */
export interface PresenceRow {
  botId: string
  instance: string
  event: 'connect' | 'disconnect'
  at: string
  /** 断开的原因：closed（对方关了）、revoked（令牌吊销 / 停用）、mothership-restart（母舰重启时补记）等。 */
  reason: string | null
}

/** 「需要人」的事件（0.7.0，契约 7.3）。body 是完整事件的 JSON（id、type、recipients……）；seq 单调递增，游标就是它。 */
export interface RelayEventRow {
  seq: number
  id: string
  at: string
  type: string
  urgency: 'urgent' | 'normal'
  repo: string | null
  workItem: string | null
  body: Record<string, unknown>
}
