import type { MemoryScope } from '../memory-scope.ts'
import type { ClientKind, Trust, BotSettings, RoleRequestRow, RoleRequestStatus, RoleRow, BroadcastRecipientRow, BroadcastRow, PresenceRow, AdminRow, ServiceRow, ReportItemRow, ReportNodeRow, RelayEventRow, BotRow, BreakerRow, HealthRow, DiagnosticsRow, KillRow, MessageSearch, DeviceMode, DeviceRequestRow, DeviceStatus, JournalRow, LeaseRow, MessageRecord, MessageStatus, NewMessage, PromptFilter, PromptOwnerCount, PromptRecord, PromptRole, PromptRow, PromptSegmentRow, PromptSessionRow, PromptSummaryRow, ProposalStatus, TeamEntry, TeamProposalRow, BotRepoOverride } from '../model.ts'

/**
 * 存储接口：母舰的所有持久化都走这里，服务层（registry / mailbox / journal-store）不碰任何数据库 API。
 * 先有 SQLite 实现（store/sqlite.ts）；以后换 MySQL，只需要再写一个实现，并跑通同一套契约测试（tests/store-contract.ts）。
 *
 * 约定：
 * - 所有方法都是异步的（MySQL 驱动是异步的，接口一开始就按异步定）。
 * - 需要「先检查再写」的业务（发消息、领取、拿租约）必须放在 `transaction` 里；事务里只能用传进来的 `tx`，不能用外面的仓库
 *   （SQLite 是单连接，事务里再调外面的仓库会死锁）。事务函数里不要做慢的事（网络、模型），也不要在里面写审计 / 发通知，等提交后再做。
 * - 事务函数抛异常 = 回滚。想「提交了再报错」（例如熔断要保存下来再拒绝这条消息），就返回结果，提交后在外面抛。
 * - 时间都是 ISO 字符串（UTC），可以直接按字符串比较；毫秒时间戳只出现在租约上。
 */

/** 唯一键冲突（幂等键重复、bot id 重复）。服务层据此返回「已经有了」，而不是报内部错误。 */
export class StoreConflictError extends Error {
  readonly what: string
  constructor(what: string) {
    super(`存储唯一键冲突：${what}`)
    this.name = 'StoreConflictError'
    this.what = what
  }
}

export interface BotRepo {
  /** 新增；id 或令牌哈希重复 → StoreConflictError。 */
  insert(bot: BotRow, tokenHash: string): Promise<void>
  get(id: string): Promise<BotRow | undefined>
  getByTokenHash(tokenHash: string): Promise<BotRow | undefined>
  /** 宽限期里的旧令牌（已经换发了新令牌，但旧的在 valid_until 之前还认）。过了期限查不到。 */
  getByRetiredTokenHash(tokenHash: string, nowIso: string): Promise<BotRow | undefined>
  /**
   * 换令牌：写入新哈希和新的过期时间。给了 expectedHash 就只在当前令牌正是它时才换（两个并发的续期只有一个成功，返回 false）；
   * retireOldUntil 非空 = 旧令牌在这个时间之前还认（只留一个宽限令牌，更早的宽限令牌一并作废）；为 null = 旧令牌（和任何宽限令牌）立即作废。
   * bot 不存在也返回 false。
   */
  replaceToken(id: string, newHash: string, opts: { expectedHash?: string; retireOldUntil: string | null; expiresAt: string | null; nowIso: string }): Promise<boolean>
  list(): Promise<BotRow[]>
  revoke(id: string, at: string): Promise<void>
  /** 管理员停用 / 启用（disabledAt 为 null = 启用）。 */
  setDisabled(id: string, at: string | null): Promise<void>
  /** 改角色（管理员批准改角色申请时）。 */
  setRole(id: string, role: string): Promise<void>
  /** 改资料：给了哪个字段就改哪个；null = 清空（displayName 清空后名录里显示 id）。 */
  setProfile(id: string, patch: { displayName?: string | null; description?: string | null; avatar?: string | null }): Promise<void>
  /** 改客户端类型（同一个 bot 换了客户端重新登录时）。 */
  setClientKind(id: string, kind: ClientKind): Promise<void>
  /** 记最后在线时间；给了 client 就同时记下客户端名、版本和协商出的协议版本。 */
  touch(id: string, at: string, client?: { name: string; version?: string; protocolVersion?: string }): Promise<void>
}

export interface LeaseRepo {
  get(botId: string): Promise<LeaseRow | undefined>
  /** 写入（覆盖）。「能不能拿」的判断在服务层，放在事务里做。 */
  put(lease: LeaseRow): Promise<void>
  /** 给了 instance 就只删这个实例的；不给就强制删。返回有没有删到。 */
  delete(botId: string, instance?: string): Promise<boolean>
}

export interface MessageRepo {
  /** 新增，分配 seq；(sender, toSpec, idempotencyKey) 重复 → StoreConflictError。 */
  insert(message: NewMessage): Promise<MessageRecord>
  get(id: string): Promise<MessageRecord | undefined>
  /** 幂等键按「发件人 + 收件人（发送时给的 to）+ 键」判断：同一个键发给不同的人是不同的消息。 */
  findByIdempotencyKey(sender: string, toSpec: string, key: string): Promise<MessageRecord | undefined>
  /** 只改给出的字段。 */
  update(id: string, patch: Partial<Omit<MessageRecord, 'seq' | 'id'>>): Promise<void>

  /**
   * 现在可以领取的消息，按 seq：pending 且 availableAt ≤ now，或者 claimed 但 claimedUntil ≤ now（上一个领取者超时了）。
   * 在事务里调用；多写入方的数据库（MySQL）实现要在这里加行锁（FOR UPDATE SKIP LOCKED），这样两个领取者不会拿到同一条。
   */
  listClaimable(recipient: string, nowIso: string, limit: number, onlyFromAdminOrSystem?: boolean): Promise<MessageRecord[]>
  /** 某个发件人从 sinceIso（含）起发出的消息，从新到旧（限速、群发 / 重复检测用）。 */
  recentBySender(sender: string, sinceIso: string, limit: number): Promise<MessageRecord[]>
  /** sender 有没有发过一条带这个产物引用（refs 里有它）的消息给 recipient（不含已撤回的）：快照读权限用。 */
  referencedTo(sender: string, recipient: string, ref: string): Promise<boolean>
  /** 把某个发件人发出的、还没人领取（pending）的消息全部撤回（状态 withdrawn），返回撤回的消息。 */
  withdrawPendingBySender(sender: string, reason: string): Promise<MessageRecord[]>
  listByRecipient(recipient: string, statuses: readonly MessageStatus[], limit: number): Promise<MessageRecord[]>
  listByStatus(status: MessageStatus, limit: number): Promise<MessageRecord[]>
  /** 没人领取、该重发门铃的：pending，availableAt ≤ now，nextRingAt ≤ now。 */
  listDueForRing(nowIso: string, limit: number): Promise<MessageRecord[]>
  /** 领取后超时没确认、而且已经领取了 minAttempts 次以上的：claimed，claimedUntil ≤ now，attempts ≥ minAttempts。后台据此转死信（不用等收件人再来拉）。 */
  listClaimTimedOut(nowIso: string, minAttempts: number, limit: number): Promise<MessageRecord[]>
  /** 问询到期没回答的：kind=ask，deadline ≤ now，没有被回答，状态是 pending / claimed / acked。 */
  listAsksPastDeadline(nowIso: string): Promise<MessageRecord[]>
  /** 没人领取、超过保留期的：pending，expiresAt ≤ now（问询另有自己的 deadline）。 */
  listUnclaimedPastRetention(nowIso: string, limit: number): Promise<MessageRecord[]>
  countByStatus(): Promise<Record<MessageStatus, number>>
  /**
   * 每个 bot 从 sinceIso（含）起被唤醒了几次：发给 bot 的消息的领取次数（attempts）之和，按首次投递时间（没投递过的按创建时间）算。
   * 和后台总览的「今天唤醒」同一口径（领取次数）。给了 recipient（`bot:<id>`）只算这一个。返回 recipient → 次数，没有记录的不在里面。
   */
  wakeupCounts(sinceIso: string, recipient?: string): Promise<Map<string, number>>
  /** 管理后台查消息：按 seq 从新到旧，筛选条件都可选；bot 匹配发件人或收件人（bot:<id>）。 */
  search(filter: MessageSearch): Promise<MessageRecord[]>

  /** 一次广播发出去的所有周知消息。 */
  listByBroadcast(broadcastId: string): Promise<MessageRecord[]>

  /** 这一对 bot 在这个工作项键下已有几条消息（熔断用）；给了 sinceIso 只数这个时间（含）之后创建的（滑动窗口）。 */
  countPair(pairKey: string, wiKey: string, sinceIso?: string): Promise<number>
  /** 重置熔断：把这一对在该工作项键下的旧消息改到新键，之后重新计数（旧消息保留）。 */
  rekeyPair(pairKey: string, wiKey: string, newWiKey: string): Promise<void>
  getBreaker(pairKey: string, wiKey: string): Promise<BreakerRow | undefined>
  openBreaker(row: BreakerRow): Promise<void>
  listBreakers(): Promise<BreakerRow[]>
  deleteBreaker(pairKey: string, wiKey: string): Promise<boolean>
}

/** 周知（管理员广播）：一条广播 + 每个收件 bot 一行；每个收件 bot 的投递状态看它那条 broadcast 消息。 */
export interface BroadcastRepo {
  insert(row: BroadcastRow, recipients: BroadcastRecipientRow[]): Promise<void>
  get(id: string): Promise<BroadcastRow | undefined>
  getMany(ids: readonly string[]): Promise<BroadcastRow[]>
  /** 从新到旧。 */
  list(limit: number): Promise<BroadcastRow[]>
  recipients(broadcastId: string): Promise<BroadcastRecipientRow[]>
  /** 重发时改：补上消息、或清掉跳过标记。 */
  updateRecipient(broadcastId: string, botId: string, patch: Partial<Pick<BroadcastRecipientRow, 'messageId' | 'skipped'>>): Promise<void>
}

export interface JournalRepo {
  /** 返回 false 表示这一行已经有了（幂等）。 */
  insert(row: { botId: string; rowId: string; rowTime: string | null; op: string; file: string | null; rowJson: string; receivedAt: string }): Promise<boolean>
  since(botId: string, seq: number, limit: number): Promise<Array<{ seq: number; row: JournalRow }>>
  count(botId: string): Promise<number>
}

/** 会话日志：成员亲手对自己 bot 打的字。时间都是 ISO 字符串；since 含、until 不含。 */
export interface PromptRepo {
  /** 返回 false 表示（bot, 对话, seq, role）已经有了（幂等，不覆盖）。 */
  insert(row: PromptRow): Promise<boolean>
  /** 某个 bot 最近的，新的在前（成员看自己上传了什么）。 */
  recentByBot(botId: string, limit: number, role?: PromptRole): Promise<PromptRecord[]>
  /** 管理后台查：按时间（at）从新到旧，同一时间按 id 从新到旧；q 是正文里的关键词（不分大小写，% 和 _ 当普通字符）。 */
  search(filter: PromptFilter): Promise<PromptRecord[]>
  /** 周报用：这段时间内人打的字（role = user），从旧到新，有上限。AI 回复不进周报。 */
  listRange(sinceIso: string, untilIso: string, limit: number): Promise<PromptRecord[]>
  /** 按人（主人）统计人打的字（role = user）的条数和最近一条的时间，条数多的在前。 */
  countByOwner(filter: { since?: string; until?: string }): Promise<PromptOwnerCount[]>
  /** 删掉 at 早于 beforeIso 的，返回删了几条；role 不给 = 两种角色都删（保留期分角色时分别调）。 */
  purgeBefore(beforeIso: string, role?: PromptRole): Promise<number>
  /**
   * 会话列表：按（bot、会话编号）聚合，会话编号 = sessionId，老记录（没有 sessionId）用 conversation；最近有动静的在前。
   * 筛选条件（owner / bot / since / until / q）只用来「找到有哪些会话」：会话里任何一条命中就整个会话返回，条数和起止时间按整个会话算。不含正文。
   */
  sessions(filter: Omit<PromptFilter, 'id' | 'role' | 'session'>): Promise<PromptSessionRow[]>
  /**
   * 一个会话的全部记录，按时间从旧到新（同一时间：人的话在前，再按 seq、id）。bot 不给 = 所有 bot 里这个编号的。
   * 每条带 segmentId（「一次聊天」的标识；相邻两条间隔超过 gapMs 毫秒就是新的一段，缺省 30 分钟）。
   */
  bySession(sessionId: string, opts: { bot?: string; limit: number; offset?: number; gapMs?: number }): Promise<Array<PromptRecord & { segmentId: string }>>
  /** 一个会话切成的几段（按时间从旧到新）：segmentId、起止时间、条数。 */
  sessionSegments(sessionId: string, opts: { bot?: string; gapMs?: number }): Promise<Array<{ segmentId: string; botId: string; firstAt: string; lastAt: string; count: number }>>
  /**
   * 「一次聊天」列表：筛选条件（owner / bot / since / until / q）只用来找段（段里有一条命中就返回）；条数和起止时间按整段算；最近的在前；不含正文。
   * 用窗口函数在 SQL 里算（LAG 找间隔、SUM 累计段号），不把记录拉进内存。
   */
  segments(filter: Omit<PromptFilter, 'id' | 'role' | 'session'> & { gapMs?: number }): Promise<PromptSegmentRow[]>
  /** 一段里的记录（含正文），按时间从旧到新。segmentId 对不上（不存在，或者间隔改过以后这一段变了）= undefined。 */
  bySegment(sessionId: string, firstId: number, opts: { limit: number; offset?: number; gapMs?: number }): Promise<{ botId: string; rows: PromptRecord[] } | undefined>
}

/** 每周总结：week（周一的日期）唯一。 */
export interface PromptSummaryRepo {
  /** 返回 false 表示这一周已经有了（不覆盖）。 */
  insert(row: PromptSummaryRow): Promise<boolean>
  get(week: string): Promise<PromptSummaryRow | undefined>
  /** 从新到旧。 */
  list(limit: number): Promise<PromptSummaryRow[]>
}

export interface DeviceRepo {
  /** userCode 或设备码哈希重复 → StoreConflictError。 */
  insert(row: DeviceRequestRow): Promise<void>
  getByDeviceCodeHash(hash: string): Promise<DeviceRequestRow | undefined>
  getByUserCode(userCode: string): Promise<DeviceRequestRow | undefined>
  /** 按创建时间，新的在后。 */
  list(statuses: readonly DeviceStatus[], limit: number): Promise<DeviceRequestRow[]>
  /** 只改给出的字段。 */
  update(id: string, patch: Partial<Omit<DeviceRequestRow, 'id'>>): Promise<void>
  /** 还没批准也没过期的请求数（限制同时挂着的请求总数用）。 */
  countOpen(nowIso: string, mode?: DeviceMode): Promise<number>
  /** 清掉：已过期的请求里没领走的令牌明文；过期超过 purgeBeforeIso 的整行删掉。返回动到的行数。 */
  purgeExpired(nowIso: string, purgeBeforeIso: string): Promise<number>
}

/** 固定窗口计数：限速和失败计数用，数据库里存，所以命令行和服务是两个进程也共用同一份计数。 */
export interface LimitRepo {
  /** 给 key 计一次数，返回窗口内（含这一次）的次数；窗口（从第一次计数起 windowMs）过了就从 1 重新开始。 */
  hit(key: string, windowMs: number, nowMs: number): Promise<number>
  /** 只看不计：窗口内已有几次（窗口过了 = 0）。 */
  peek(key: string, windowMs: number, nowMs: number): Promise<number>
  reset(key: string): Promise<void>
  /** 删掉窗口开始于 olderThanMs 之前的计数，返回删了几个。 */
  prune(olderThanMs: number): Promise<number>
}

export type NewTeamEntry = Omit<TeamEntry, 'seq' | 'key' | 'scope'> & { key: string | null; scope?: MemoryScope | null }

export interface TeamMemoryRepo {
  /** (via, idempotencyKey) 重复 → StoreConflictError。 */
  insertProposal(row: TeamProposalRow): Promise<void>
  getProposal(id: string): Promise<TeamProposalRow | undefined>
  findProposalByIdempotencyKey(via: string, key: string): Promise<TeamProposalRow | undefined>
  /** 只改给出的字段。 */
  updateProposal(id: string, patch: Partial<Omit<TeamProposalRow, 'id'>>): Promise<void>
  /** 按创建时间。 */
  listProposals(statuses: readonly ProposalStatus[], limit: number): Promise<TeamProposalRow[]>
  /** 某个 bot 从 sinceIso（含）以来提交的提议数（每天提议数上限用；被规则拒绝的也算）。 */
  countProposalsSince(via: string, sinceIso: string): Promise<number>
  /**
   * 追加一条生效的变更，分配 seq。op 是 add 且 key 为 null 时，编号取 `TM-<这条自己的 seq>`（唯一、稳定，不需要额外计数器）。
   * 返回带 seq 和 key 的完整条目。
   */
  appendEntry(entry: NewTeamEntry): Promise<TeamEntry>
  /** seq 大于 after 的条目，按 seq，有上限。 */
  entriesSince(space: string, after: number, limit: number): Promise<TeamEntry[]>
  /** 这个编号最近的一条变更（判断它现在还在不在、当前的话题和正文）。 */
  latestEntry(space: string, key: string): Promise<TeamEntry | undefined>
  /** 这个 space 里最大的 seq，没有条目 = 0。 */
  maxSeq(space: string): Promise<number>
  /** 这个编号在 beforeSeq 之前最近的一条变更（判断一次 replace 把范围改窄以后，哪些 bot 原来看得到它）。 */
  previousEntry(space: string, key: string, beforeSeq: number): Promise<TeamEntry | undefined>
}

/** bot 的仓库手动配置（加 / 排除）。 */
export interface BotRepoRepo {
  /** 一个 bot 的，或（不给 botId）所有的。 */
  list(botId?: string): Promise<BotRepoOverride[]>
  /** 设置一项（同 bot 同仓库已有就覆盖）。 */
  set(row: BotRepoOverride): Promise<void>
  /** 去掉一项；返回有没有这一项。 */
  remove(botId: string, repo: string): Promise<boolean>
}

/** 管理后台用的三样东西：管理员令牌、紧急停止开关、插件健康上报。都放数据库里，命令行和服务两个进程共用。 */
export interface AdminRepo {
  /** 名字重复 → StoreConflictError。 */
  insertAdmin(name: string, tokenHash: string, at: string): Promise<void>
  /** 没吊销的才返回。 */
  getAdminByTokenHash(tokenHash: string): Promise<AdminRow | undefined>
  listAdmins(): Promise<AdminRow[]>
  /** 返回有没有吊销到（已吊销或不存在 = false）。 */
  revokeAdmin(name: string, at: string): Promise<boolean>

  /** 服务身份令牌（只存哈希）。名字重复 → StoreConflictError。 */
  insertService(name: string, types: string[], tokenHash: string, at: string, roles?: string[], caps?: string[]): Promise<void>
  /** 改能力清单（不换令牌）；服务不存在或已吊销返回 false。 */
  setServiceCaps(name: string, caps: string[]): Promise<boolean>
  /** 换令牌哈希（只对有效的服务，旧哈希立即失效）；服务不存在或已吊销返回 false。 */
  rotateService(name: string, tokenHash: string): Promise<boolean>
  /** 没吊销的才返回。 */
  getServiceByTokenHash(tokenHash: string): Promise<ServiceRow | undefined>
  listServices(): Promise<ServiceRow[]>
  /** 返回有没有吊销到（已吊销或不存在 = false）。 */
  revokeService(name: string, at: string): Promise<boolean>

  listKill(): Promise<KillRow[]>
  /** 写入（同 scope + target 覆盖）。 */
  putKill(row: KillRow): Promise<void>
  /** 返回有没有删到。 */
  deleteKill(scope: string, target: string): Promise<boolean>

  addPresence(row: PresenceRow): Promise<void>
  /** 某个 bot 的连上 / 断开记录，按时间从旧到新；since 之后的（含）。 */
  listPresence(botId: string, sinceIso?: string): Promise<PresenceRow[]>
  /** 每个 bot 最近的一条记录（母舰启动时补记「母舰重启」断开用）。 */
  lastPresencePerBot(): Promise<PresenceRow[]>

  putHealth(row: HealthRow): Promise<void>
  getHealth(botId: string): Promise<HealthRow | undefined>
  listHealth(): Promise<HealthRow[]>

  /** 插件诊断：每个 bot 只存最近一份（覆盖）。 */
  putDiagnostics(row: DiagnosticsRow): Promise<void>
  getDiagnostics(botId: string): Promise<DiagnosticsRow | undefined>
  listDiagnostics(): Promise<DiagnosticsRow[]>
  /** 删掉 reportedAt 早于 beforeIso 的，返回删了几份。 */
  purgeDiagnostics(beforeIso: string): Promise<number>
}

/** 角色清单：管理员维护；key 创建后不能改。 */
export interface RoleRepo {
  /** 按添加顺序。 */
  list(): Promise<RoleRow[]>
  get(key: string): Promise<RoleRow | undefined>
  /** key 重复 → StoreConflictError。 */
  insert(row: RoleRow): Promise<void>
  /** 返回有没有这个 key。 */
  update(key: string, patch: Partial<Omit<RoleRow, 'key'>>): Promise<boolean>
  delete(key: string): Promise<boolean>
}

export interface RoleRequestRepo {
  insert(row: RoleRequestRow): Promise<void>
  get(id: string): Promise<RoleRequestRow | undefined>
  /** 这个 bot 现在挂着的（待批准的）改角色申请，最多一条。 */
  findPendingByBot(botId: string): Promise<RoleRequestRow | undefined>
  update(id: string, patch: Partial<Omit<RoleRequestRow, 'id' | 'botId'>>): Promise<void>
  /** 按创建时间。 */
  list(statuses: readonly RoleRequestStatus[], limit: number): Promise<RoleRequestRow[]>
}

/** 每个 bot 的收发设置（只存改过的字段；默认值在服务层补）。 */
export interface SettingsRepo {
  get(botId: string): Promise<Partial<BotSettings> | undefined>
  put(botId: string, settings: Partial<BotSettings>, at: string): Promise<void>
  all(): Promise<Array<{ botId: string; settings: Partial<BotSettings> }>>
}

/** 管理员在后台改的母舰设置（按键存一份 JSON，只存改过的；没有 = 用配置 / 内置默认）。 */
export interface SystemSettingRow {
  key: string
  value: unknown
  updatedAt: string
  updatedBy: string
}
export interface SystemSettingsRepo {
  get(key: string): Promise<SystemSettingRow | undefined>
  put(row: SystemSettingRow): Promise<void>
  /** 删掉 = 恢复默认；本来就没有返回 false。 */
  delete(key: string): Promise<boolean>
}

/** 「人」（bot 的主人）：id 就是 bot 上的 owner 字符串，displayName 是给人看的名字。 */
export interface PersonRow {
  id: string
  displayName: string
  createdAt: string
  updatedAt: string
}
export interface PeopleRepo {
  get(id: string): Promise<PersonRow | undefined>
  list(): Promise<PersonRow[]>
  /** 已经有就报 StoreConflictError。 */
  insert(row: PersonRow): Promise<void>
  rename(id: string, displayName: string, at: string): Promise<void>
}

/** 邀请码（一次性）：库里只有 code 的 sha256，明文只在创建时给管理员一次。 */
export interface InviteRow {
  id: string
  codeHash: string
  owner: string
  /** 创建时填的主人显示名（可不填）；兑换时建人 / 改名用。 */
  ownerName: string | null
  botId: string
  role: string
  trust: Trust
  note: string | null
  createdBy: string
  createdAt: string
  expiresAt: string
  usedAt: string | null
  usedBotId: string | null
  revokedAt: string | null
  revokedBy: string | null
  /** 最多几个人能用（1 = 一次性邀请）；useCount 是已经占用的名额；requireApproval = 兑换后还要管理员在「待批准」里批准。 */
  maxUses: number
  useCount: number
  requireApproval: boolean
}
/** 群邀请的一次使用：谁（填的名字）用的、哪个 bot（要审核的批准之前是 null）。 */
export interface InviteUseRow {
  id: string
  inviteId: string
  personName: string | null
  botId: string | null
  /** 要审核的兑换对应的申请（设备请求）id。 */
  deviceRequestId: string | null
  usedAt: string
}
export interface InviteRepo {
  insert(row: InviteRow): Promise<void>
  get(id: string): Promise<InviteRow | undefined>
  getByCodeHash(hash: string): Promise<InviteRow | undefined>
  /** 从新到旧。 */
  list(limit: number): Promise<InviteRow[]>
  /**
   * 占一个名额：没作废、名额没满才加一，返回是不是这一次占上的（并发兑换靠它再保一道）。
   * botId 只对一次性邀请有意义（写进 usedBotId）；群邀请传 null。
   */
  claim(id: string, at: string, botId: string | null): Promise<boolean>
  addUse(row: InviteUseRow): Promise<void>
  /** 这些邀请的使用记录，按时间从早到晚。 */
  listUses(inviteIds: readonly string[]): Promise<InviteUseRow[]>
  /** 要审核的兑换批准了：把使用记录补上 bot（一次性邀请同时写 usedBotId）。 */
  setUseBot(deviceRequestId: string, botId: string): Promise<void>
  /** 要审核的兑换被拒绝了：删掉使用记录、把名额还回去。返回是否还回了。 */
  releaseUse(deviceRequestId: string): Promise<boolean>
  /** 还没用、没作废才作废；返回是不是这一次作废的。 */
  revoke(id: string, by: string, at: string): Promise<boolean>
}

/** 上报（0.7.0）：来源系统报上来的工作项和节点。 */
export interface ReportRepo {
  getItem(workItem: string): Promise<ReportItemRow | undefined>
  /** 新建或整行覆盖（服务层先合并补丁）。 */
  putItem(row: ReportItemRow): Promise<void>
  listItems(): Promise<ReportItemRow[]>
  /** 记一个节点；(workItem, stage, state, round) 已有 = 不记，返回 recorded=false。 */
  addNode(row: Omit<ReportNodeRow, 'seq'>): Promise<{ recorded: boolean; seq: number }>
  /** 按 at、seq 从早到晚。 */
  listNodes(workItem: string): Promise<ReportNodeRow[]>
  countNodes(workItem: string): Promise<number>
}

/** 「需要人」的事件日志（0.7.0）。 */
export interface RelayEventRepo {
  /** 追加，分配 seq 和 id（EV-<seq>）；body 里的 id / seq 由这里补。 */
  append(row: Omit<RelayEventRow, 'seq' | 'id'>): Promise<RelayEventRow>
  /** seq 大于 after 的，从早到晚；types 给了就只要这些类型。 */
  list(afterSeq: number, limit: number, types?: readonly string[]): Promise<RelayEventRow[]>
  maxSeq(): Promise<number>
  /** 保留期内最早的 seq（没有事件 = 0）。 */
  minSeq(): Promise<number>
  /** 删掉这个时间之前的（保留期清理）。 */
  purgeBefore(iso: string): Promise<number>
}

/** 仓库交付卡的一个版本（0.9.1）。content 是卡的内容（delivery-card.ts 的 schema），meta 是作者、来源、校验结果、确认记录。 */
export interface DeliveryCardRow {
  repo: string
  rev: number
  status: 'checking' | 'ready' | 'failed' | 'active' | 'retired' | 'rejected' | 'superseded'
  baseRev: number | null
  content: unknown
  meta: Record<string, unknown>
  createdAt: string
  updatedAt: string
}
export interface DeliveryCardRepo {
  /** 新版本：rev = 这个仓库现有最大版本 + 1。违反「一个生效 / 一份草稿」抛 StoreConflictError。 */
  insert(row: Omit<DeliveryCardRow, 'rev'>): Promise<DeliveryCardRow>
  get(repo: string, rev: number): Promise<DeliveryCardRow | undefined>
  /** 一个仓库的所有版本，新的在前。 */
  listRepo(repo: string): Promise<DeliveryCardRow[]>
  listByStatus(statuses: readonly DeliveryCardRow['status'][]): Promise<DeliveryCardRow[]>
  repos(): Promise<string[]>
  /** 比较后写入：只有当前状态是 expect 才改，返回改没改。 */
  update(repo: string, rev: number, expect: DeliveryCardRow['status'], patch: { status?: DeliveryCardRow['status']; meta?: Record<string, unknown>; updatedAt: string }): Promise<boolean>
}

export interface Tx {
  admin: AdminRepo,
  reports: ReportRepo
  relayEvents: RelayEventRepo
  bots: BotRepo
  leases: LeaseRepo
  messages: MessageRepo
  broadcasts: BroadcastRepo
  journal: JournalRepo
  prompts: PromptRepo
  promptSummaries: PromptSummaryRepo
  devices: DeviceRepo
  limits: LimitRepo
  teamMemory: TeamMemoryRepo
  botRepos: BotRepoRepo
  roles: RoleRepo
  roleRequests: RoleRequestRepo
  settings: SettingsRepo
  systemSettings: SystemSettingsRepo
  people: PeopleRepo
  invites: InviteRepo
  deliveryCards: DeliveryCardRepo
}

export interface MothershipStore extends Tx {
  /** 在一个事务里运行；函数正常返回 = 提交，抛异常 = 回滚。不同事务之间串行（SQLite）或按数据库的隔离级别（MySQL）。 */
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>
  close(): Promise<void>
}
