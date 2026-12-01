import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { z } from 'zod'
import { CollabError, SAFE_ID } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import { looksSecret } from './journal-store.ts'
import type { Mailbox } from './mailbox.ts'
import { MEMORY_OPS } from './model.ts'
import type { BotRow, ProposalStatus, TeamEntry, TeamProposalRow } from './model.ts'
import type { Registry } from './registry.ts'
import type { MothershipStore, Tx } from './store/types.ts'

export interface TeamMemoryLimits {
  /** 一条记忆的正文最多几个字（记忆是一两句话的事实，长内容应该写成文档）。 */
  maxTextChars: number
  maxTopicChars: number
  /** 每个 bot 每 24 小时最多提议几条（被规则拒绝的也算，不然可以刷）。 */
  maxProposalsPerDay: number
  maxReasonChars: number
  defaultPageSize: number
  maxPageSize: number
}

export const DEFAULT_TEAM_MEMORY_LIMITS: TeamMemoryLimits = { maxTextChars: 500, maxTopicChars: 60, maxProposalsPerDay: 50, maxReasonChars: 200, defaultPageSize: 200, maxPageSize: 500 }

/** 现在只有团队记忆；字段留着，以后加角色记忆再加进来。 */
export const MEMORY_SPACES = ['team'] as const

export interface ProposeResult {
  proposalId: string
  status: ProposalStatus
  /** 条目编号：replace / remove 就是原编号，add 生效后才有（待审批时是 null）。 */
  key: string | null
  seq?: number
  /** 被规则拒绝的原因：TEXT_TOO_LONG | TOPIC_TOO_LONG | LOOKS_SECRET | KEY_NOT_FOUND。 */
  reason?: string
  /** 同一个 Idempotency-Key 重复提交，返回的是第一次存下的结果。 */
  duplicate?: true
}

export interface EntryView {
  seq: number
  op: TeamEntry['op']
  key: string
  topic: string
  text: string
  by: string
  approvedBy: string
  at: string
  proposalId: string
  via: string
}

/** 一次最多查几条提议的结果。 */
export const MAX_STATUS_IDS = 50

export interface ProposalView {
  proposalId: string
  op: TeamProposalRow['op']
  key: string | null
  status: ProposalStatus
  reason: string | null
  seq: number | null
  decidedBy: string | null
  decidedAt: string | null
}

const sha8 = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 8)
const noControl = (s: string): boolean => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)

const ProposalSchema = z.object({
  space: z.string().optional(),
  op: z.enum(MEMORY_OPS),
  key: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).optional(),
  topic: z.string().trim().min(1).max(200).refine(noControl, '不能包含控制字符').optional(),
  text: z.string().refine(noControl, '不能包含控制字符').optional(),
  source: z.object({ kind: z.enum(['person', 'bot']), id: z.string().max(64).regex(SAFE_ID) }),
  localRef: z.string().max(200).optional()
})

const view = (e: TeamEntry): EntryView => ({ seq: e.seq, op: e.op, key: e.key, topic: e.topic, text: e.text, by: e.by, approvedBy: e.approvedBy, at: e.at, proposalId: e.proposalId, via: e.via })

/**
 * 团队记忆：母体保存「已生效」的团队记忆，按 seq 递增下发；各成员的插件把它同步进本机 DS Bot 的团队记忆。
 * 本机新写的团队记忆以「提议」交上来：人写的（source.kind = person，令牌是 local / hosted）直接生效，bot 写的进入 pending，等配置里的审批人批准。
 * 规则都在这里：正文长度、密钥扫描、每个 bot 每天的提议数、编号由母体分配；所有提议和审批写审计，决定以后通知提议 bot 的主人。
 */
export class TeamMemory {
  readonly limits: TeamMemoryLimits
  /** `memory` 事件：{ space, seq }。有条目生效就响（门铃把它推给所有在线的插件）。命令行（另一个进程）批准的由服务的后台扫描补上，见 announce()。 */
  readonly events = new EventEmitter()
  private readonly store: MothershipStore
  private readonly registry: Registry
  private readonly audit: MothershipAudit
  private readonly mailbox: Mailbox
  private readonly approvers: string[]
  private readonly now: () => Date
  private readonly announced = new Map<string, number>()

  constructor(store: MothershipStore, registry: Registry, audit: MothershipAudit, mailbox: Mailbox, opts: { approvers?: string[]; limits?: Partial<TeamMemoryLimits> } = {}, now: () => Date = () => new Date()) {
    this.store = store
    this.registry = registry
    this.audit = audit
    this.mailbox = mailbox
    this.approvers = opts.approvers ?? []
    this.limits = { ...DEFAULT_TEAM_MEMORY_LIMITS, ...opts.limits }
    this.now = now
  }

  private async deny(bot: BotRow, code: string, message: string, extra: Record<string, unknown> = {}): Promise<never> {
    void this.audit.append('memory.denied', { actor: { kind: 'bot', id: bot.id } }, { reason: code, ...extra })
    throw new CollabError(code, message)
  }

  private notInternal(bot: BotRow, op: string): Promise<never> {
    return this.deny(bot, 'NOT_ALLOWED', '团队记忆只对内部 bot（hosted / local）开放', { op })
  }

  // ---------- 读 ----------

  /** space 现在只认 team（别的 → UNSUPPORTED_SPACE）。 */
  private checkSpace(space: string | undefined): string {
    if (space !== undefined && !(MEMORY_SPACES as readonly string[]).includes(space)) throw new CollabError('UNSUPPORTED_SPACE', `space 现在只支持 ${MEMORY_SPACES.join(' | ')}`)
    return space ?? 'team'
  }

  async entries(bot: BotRow, q: { space?: string | undefined; after?: number | undefined; limit?: number | undefined }): Promise<{ entries: EntryView[]; next: number }> {
    if (bot.trust === 'external') return this.notInternal(bot, 'read')
    const space = this.checkSpace(q.space)
    const after = q.after ?? 0
    const limit = Math.min(Math.max(q.limit ?? this.limits.defaultPageSize, 1), this.limits.maxPageSize)
    const found = await this.store.teamMemory.entriesSince(space, after, limit)
    return { entries: found.map(view), next: found.length ? found[found.length - 1]!.seq : after }
  }

  // ---------- 提议的结果（提议方查）----------

  /**
   * 提议方按编号查自己提议的结果（插件据此知道 bot 写的团队记忆被批准还是被拒绝）。
   * 只返回 via = 这个令牌对应 bot 的提议；别人的、不存在的编号直接不出现（探不出来）。被拒绝的不带正文。
   */
  async proposalStatuses(bot: BotRow, ids: readonly string[]): Promise<{ proposals: ProposalView[] }> {
    if (bot.trust === 'external') return this.notInternal(bot, 'proposal-status')
    if (ids.length === 0 || ids.length > MAX_STATUS_IDS) throw new CollabError('BAD_INPUT', `ids 要带 1～${MAX_STATUS_IDS} 个提议编号（逗号分隔）`)
    if (ids.some(id => !/^[A-Za-z0-9._-]{1,64}$/.test(id))) throw new CollabError('BAD_INPUT', 'ids 里有不合规的编号')
    const found: ProposalView[] = []
    for (const id of new Set(ids)) {
      const p = await this.store.teamMemory.getProposal(id)
      if (p && p.via === bot.id) found.push({ proposalId: p.id, op: p.op, key: p.key, status: p.status, reason: p.reason, seq: p.seq, decidedBy: p.decidedBy, decidedAt: p.decidedAt })
    }
    return { proposals: found }
  }

  // ---------- 提议 ----------

  async propose(bot: BotRow, raw: unknown, idempotencyKey: string | undefined, ctx: Ctx): Promise<ProposeResult> {
    if (bot.trust === 'external') return this.notInternal(bot, 'propose')
    const parsed = ProposalSchema.safeParse(raw)
    if (!parsed.success) throw new CollabError('BAD_INPUT', parsed.error.issues.map(i => `${i.path.join('.') || '请求体'}：${i.message}`).join('；'))
    const input = parsed.data
    const space = this.checkSpace(input.space)
    if (input.op === 'add' && input.key) throw new CollabError('BAD_INPUT', 'add 不能带 key：编号由母体分配')
    if (input.op !== 'add' && !input.key) throw new CollabError('BAD_INPUT', `${input.op} 要带 key（要改的那条的编号）`)
    if (input.op !== 'remove' && !input.text?.trim()) throw new CollabError('BAD_INPUT', `${input.op} 要带 text`)

    const by = input.source.kind === 'bot' ? `bot:${bot.id}` : `person:${input.source.id}`
    const text = input.op === 'remove' ? null : input.text!.trim()
    const topic = input.topic ?? null
    const requestHash = createHash('sha256').update(JSON.stringify([space, input.op, input.key ?? null, topic, text, input.source.kind, input.source.id, input.localRef ?? null])).digest('hex')
    const nowMs = this.now().getTime()
    const nowIso = new Date(nowMs).toISOString()
    const autoApply = input.source.kind === 'person' // external 上面已经挡掉了

    const outcome = await this.store.transaction(async tx => {
      if (idempotencyKey) {
        const earlier = await tx.teamMemory.findProposalByIdempotencyKey(bot.id, idempotencyKey)
        if (earlier) return earlier.requestHash === requestHash ? ({ kind: 'duplicate', row: earlier } as const) : ({ kind: 'conflict' } as const)
      }
      if ((await tx.teamMemory.countProposalsSince(bot.id, new Date(nowMs - 86_400_000).toISOString())) >= this.limits.maxProposalsPerDay) return { kind: 'quota' } as const

      let reason: string | null = null
      if (input.op !== 'add') {
        const latest = await tx.teamMemory.latestEntry(space, input.key!)
        if (!latest || latest.op === 'remove') reason = 'KEY_NOT_FOUND'
      }
      if (!reason && topic && [...topic].length > this.limits.maxTopicChars) reason = 'TOPIC_TOO_LONG'
      if (!reason && text && [...text].length > this.limits.maxTextChars) reason = 'TEXT_TOO_LONG'
      if (!reason && looksSecret(`${topic ?? ''}\n${text ?? ''}`)) reason = 'LOOKS_SECRET'

      const row: TeamProposalRow = {
        id: `TMP-${randomUUID().slice(0, 8)}`,
        space,
        op: input.op,
        key: input.key ?? null,
        topic: reason ? null : topic,
        text: reason ? null : text, // 被规则拒绝的不存正文（尤其是像密钥的）
        by,
        sourceKind: input.source.kind,
        via: bot.id,
        localRef: input.localRef ?? null,
        idempotencyKey: idempotencyKey ?? null,
        requestHash,
        status: reason ? 'rejected' : 'pending',
        reason,
        createdAt: nowIso,
        decidedBy: reason ? 'mothership' : null,
        decidedAt: reason ? nowIso : null,
        seq: null
      }
      await tx.teamMemory.insertProposal(row)
      if (reason || !autoApply) return { kind: 'stored', row, entry: undefined } as const
      const entry = await this.applyIn(tx, row, `person:${input.source.id}`, `person:${input.source.id}`, nowIso)
      return { kind: 'stored', row: { ...row, status: 'applied' as const, key: entry.key, seq: entry.seq }, entry } as const
    })

    if (outcome.kind === 'conflict') return this.deny(bot, 'IDEMPOTENCY_CONFLICT', '同一个 Idempotency-Key 提交了不同的内容（重试要用原来的内容；新内容换一个键）', { idempotencyKey })
    if (outcome.kind === 'quota') return this.deny(bot, 'QUOTA_EXCEEDED', `提议数已经用完：每个 bot 每 24 小时最多 ${this.limits.maxProposalsPerDay} 条`, { limit: this.limits.maxProposalsPerDay })
    const row = outcome.row
    const result: ProposeResult = { proposalId: row.id, status: row.status, key: row.key, ...(row.seq !== null ? { seq: row.seq } : {}), ...(row.reason ? { reason: row.reason } : {}), ...(outcome.kind === 'duplicate' ? { duplicate: true as const } : {}) }
    if (outcome.kind === 'duplicate') return result
    void this.audit.append('memory.propose', ctx, { proposal: row.id, op: row.op, key: row.key, via: bot.id, by, status: row.status, reason: row.reason, localRef: row.localRef, textChars: text ? [...text].length : 0, textSha: text ? sha8(text) : null })
    if (outcome.entry) {
      // 「人写的」是插件按本机记忆日志自报的，母体没法核实；自动生效的单独记一种事件（memory.apply 只留给审批人批准的），以后好查
      void this.audit.append('memory.apply.self_declared', ctx, { proposal: row.id, seq: outcome.entry.seq, key: outcome.entry.key, declaredPerson: input.source.id, via: bot.id, trust: bot.trust, by, localRef: row.localRef })
      await this.announce()
    }
    return result
  }

  /** 在事务里把一条提议变成生效的条目（追加条目 + 把提议改成 applied）。replace / remove 的目标不在了就报 KEY_NOT_FOUND。 */
  private async applyIn(tx: Tx, p: TeamProposalRow, approvedBy: string, decidedBy: string, nowIso: string): Promise<TeamEntry> {
    const latest = p.op === 'add' ? undefined : await tx.teamMemory.latestEntry(p.space, p.key!)
    if (p.op !== 'add' && (!latest || latest.op === 'remove')) throw new CollabError('KEY_NOT_FOUND', `${p.key} 已经不存在（可能被别的提议删掉了），这条提议没法生效，请拒绝它`)
    const entry = await tx.teamMemory.appendEntry({
      space: p.space,
      op: p.op,
      key: p.op === 'add' ? null : p.key!,
      topic: p.topic ?? latest?.topic ?? 'general',
      text: p.op === 'remove' ? '' : p.text!,
      by: p.by,
      approvedBy,
      proposalId: p.id,
      via: p.via,
      at: nowIso
    })
    await tx.teamMemory.updateProposal(p.id, { status: 'applied', key: entry.key, seq: entry.seq, decidedBy, decidedAt: nowIso })
    return entry
  }

  // ---------- 审批（命令行）----------

  private async mustBeApprover(by: string, action: string, ctx: Ctx): Promise<void> {
    if (this.approvers.includes(by)) return
    void this.audit.append('memory.denied', ctx, { reason: 'NOT_APPROVER', action })
    throw new CollabError('NOT_APPROVER', this.approvers.length ? `${by} 不是团队记忆审批人（配置里的 mothership.memoryApprovers：${this.approvers.join('、')}）` : '还没有配置团队记忆审批人：在配置文件里加 mothership.memoryApprovers')
  }

  list(status: ProposalStatus | 'all' = 'pending', limit = 200): Promise<TeamProposalRow[]> {
    return this.store.teamMemory.listProposals(status === 'all' ? ['pending', 'applied', 'rejected'] : [status], limit)
  }

  async approve(id: string, by: string, ctx: Ctx): Promise<{ proposal: TeamProposalRow; entry: TeamEntry }> {
    await this.mustBeApprover(by, 'approve', ctx)
    const nowIso = this.now().toISOString()
    const done = await this.store.transaction(async tx => {
      const p = await tx.teamMemory.getProposal(id)
      if (!p) throw new CollabError('UNKNOWN_PROPOSAL', `没有这条提议：${id}`)
      if (p.status !== 'pending') throw new CollabError('NOT_PENDING', `${id} 已经是 ${p.status}，不能再批准`)
      const entry = await this.applyIn(tx, p, `person:${by}`, by, nowIso)
      return { proposal: { ...p, status: 'applied' as const, key: entry.key, seq: entry.seq, decidedBy: by, decidedAt: nowIso }, entry }
    })
    void this.audit.append('memory.apply', ctx, { proposal: id, seq: done.entry.seq, key: done.entry.key, by: done.proposal.by, approvedBy: `person:${by}` })
    await this.tellOwner(done.proposal, `已由 ${by} 批准，已进入团队记忆（序号 ${done.entry.seq}，编号 ${done.entry.key}）`, ctx)
    await this.announce()
    return done
  }

  async reject(id: string, by: string, reason: string | undefined, ctx: Ctx): Promise<TeamProposalRow> {
    await this.mustBeApprover(by, 'reject', ctx)
    if (reason && [...reason].length > this.limits.maxReasonChars) throw new CollabError('BAD_INPUT', `理由最多 ${this.limits.maxReasonChars} 个字`)
    const nowIso = this.now().toISOString()
    const proposal = await this.store.transaction(async tx => {
      const p = await tx.teamMemory.getProposal(id)
      if (!p) throw new CollabError('UNKNOWN_PROPOSAL', `没有这条提议：${id}`)
      if (p.status !== 'pending') throw new CollabError('NOT_PENDING', `${id} 已经是 ${p.status}，不能再拒绝`)
      await tx.teamMemory.updateProposal(id, { status: 'rejected', reason: reason ?? null, decidedBy: by, decidedAt: nowIso, text: null })
      return { ...p, status: 'rejected' as const, reason: reason ?? null, decidedBy: by, decidedAt: nowIso, text: null }
    })
    void this.audit.append('memory.reject', ctx, { proposal: id, by: proposal.by, via: proposal.via, rejectedBy: by, reason: reason ?? null })
    await this.tellOwner(proposal, `已被 ${by} 拒绝${reason ? `：${reason}` : ''}`, ctx)
    return proposal
  }

  /** 决定以后通知提议 bot 的主人（系统通知，进主人的收件箱）。 */
  private async tellOwner(p: TeamProposalRow, outcome: string, ctx: Ctx): Promise<void> {
    const bot = await this.registry.get(p.via)
    if (!bot) return
    await this.mailbox.systemNotify({ kind: 'person', id: bot.owner }, `团队记忆提议 ${p.id}（${p.op}${p.key ? ` ${p.key}` : ''}，来自 ${p.via}）${outcome}。`, undefined, ctx)
  }

  // ---------- 门铃 ----------

  /** 启动时记下现有的最大 seq，之后只为更新的条目响铃（插件上线时自己会先拉一遍，不靠这个）。 */
  async initAnnounce(): Promise<void> {
    for (const space of MEMORY_SPACES) this.announced.set(space, await this.store.teamMemory.maxSeq(space))
  }

  /** 有比上次通知更新的条目就响一次（带最新 seq，多条合并成一次）。HTTP 提议生效后马上调；服务的后台扫描也调，这样命令行批准的（另一个进程）也能响。 */
  async announce(): Promise<void> {
    for (const space of MEMORY_SPACES) {
      const max = await this.store.teamMemory.maxSeq(space)
      if (max > (this.announced.get(space) ?? 0)) {
        this.announced.set(space, max)
        this.events.emit('memory', { space, seq: max })
      }
    }
  }
}
