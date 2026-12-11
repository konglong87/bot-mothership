import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { z } from 'zod'
import { CollabError, SAFE_ID } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import { looksSecret } from './journal-store.ts'
import type { Mailbox } from './mailbox.ts'
import { ScopeError, parseScope, scopeMatches } from './memory-scope.ts'
import type { BotScopeContext, MemoryScope } from './memory-scope.ts'
import type { BotRepos } from './bot-repos.ts'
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
  /** 被规则拒绝的原因：TEXT_TOO_LONG | TOPIC_TOO_LONG | LOOKS_SECRET | KEY_NOT_FOUND | BAD_SCOPE。 */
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
  /** 适用范围；没有这一项 = 全队。 */
  scope?: MemoryScope
}

/** 交接时附上的记忆：编号 + 标题（不含正文）。 */
export interface MemoryRef {
  key: string
  topic: string
}

/** 一次交接最多附几条记忆；`team_memory_get` 一次最多读几条。 */
export const MAX_HANDOFF_MEMORIES = 5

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
  localRef: z.string().max(200).optional(),
  /** 适用范围 { repos?, tags?, roles? }；不给 = add 按 bot 当前的仓库上下文取默认（没有就全队）、replace 沿用原来的；给 null 或 {} = 全队。 */
  scope: z.unknown().optional()
})

const view = (e: TeamEntry): EntryView => ({ seq: e.seq, op: e.op, key: e.key, topic: e.topic, text: e.text, by: e.by, approvedBy: e.approvedBy, at: e.at, proposalId: e.proposalId, via: e.via, ...(e.scope ? { scope: e.scope } : {}) })

/**
 * 团队记忆：母舰保存「已生效」的团队记忆，按 seq 递增下发；各成员的插件把它同步进本机 DS Bot 的团队记忆。
 * 本机新写的团队记忆以「提议」交上来：人写的（source.kind = person，令牌是 local / hosted）直接生效，bot 写的进入 pending，等配置里的审批人批准。
 * 规则都在这里：正文长度、密钥扫描、每个 bot 每天的提议数、编号由母舰分配；所有提议和审批写审计，决定以后通知提议 bot 的主人。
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
  private readonly botRepos: BotRepos | undefined
  private readonly announced = new Map<string, number>()

  constructor(store: MothershipStore, registry: Registry, audit: MothershipAudit, mailbox: Mailbox, opts: { approvers?: string[]; limits?: Partial<TeamMemoryLimits>; botRepos?: BotRepos } = {}, now: () => Date = () => new Date()) {
    this.store = store
    this.registry = registry
    this.audit = audit
    this.mailbox = mailbox
    this.approvers = opts.approvers ?? []
    this.limits = { ...DEFAULT_TEAM_MEMORY_LIMITS, ...opts.limits }
    this.botRepos = opts.botRepos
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

  /** 这个 bot 的过滤上下文：角色 + 仓库集合 + 仓库标签；没装仓库服务（单元测试）就只认角色。 */
  private async contextOf(bot: BotRow): Promise<BotScopeContext & { epoch: string }> {
    if (this.botRepos) return this.botRepos.context(bot)
    return { role: bot.role, repos: new Set(), repoTags: new Map(), epoch: sha8(bot.role) }
  }

  /**
   * 按 bot 过滤的下发：只给全队的和范围命中这个 bot 的条目。
   *  - remove 条目沿用被删条目的范围；
   *  - replace 把范围改窄以后，原来适用、现在不适用的 bot 收到一条合成的 remove（同 seq），好把本机那条撤掉；
   *  - scopeEpoch：这个 bot 现在的「角色 + 仓库集合 + 仓库标签」摘要，变了客户端就整份重拉（after=0），并撤掉不再适用的。
   */
  async entries(bot: BotRow, q: { space?: string | undefined; after?: number | undefined; limit?: number | undefined }): Promise<{ entries: EntryView[]; next: number; scopeEpoch: string }> {
    if (bot.trust === 'external') return this.notInternal(bot, 'read')
    const space = this.checkSpace(q.space)
    const after = q.after ?? 0
    const limit = Math.min(Math.max(q.limit ?? this.limits.defaultPageSize, 1), this.limits.maxPageSize)
    const ctx = await this.contextOf(bot)
    const out: EntryView[] = []
    let cursor = after
    while (out.length < limit) {
      const page = await this.store.teamMemory.entriesSince(space, cursor, limit)
      for (const e of page) {
        cursor = e.seq
        if (scopeMatches(e.scope, ctx)) out.push(view(e))
        else if (e.op === 'replace') {
          const before = await this.store.teamMemory.previousEntry(space, e.key, e.seq)
          if (before && before.op !== 'remove' && scopeMatches(before.scope, ctx)) out.push({ ...view(e), op: 'remove', text: '' })
        }
        if (out.length >= limit) break
      }
      if (page.length < limit) break
    }
    return { entries: out, next: cursor, scopeEpoch: ctx.epoch }
  }

  /** 一个 bot 的角色目录里有没有这些角色（范围里的角色必须是清单里的 key）。 */
  private async checkScope(raw: unknown): Promise<MemoryScope | null> {
    const scope = parseScope(raw)
    if (scope?.roles) {
      const unknown: string[] = []
      for (const r of scope.roles) if (!(await this.registry.roles.has(r))) unknown.push(r)
      if (unknown.length) throw new ScopeError(`scope.roles 里有不认识的角色：${unknown.join('、')}`)
    }
    return scope
  }

  /** 现在生效的条目（回放日志，删掉的不在）。 */
  private async current(space: string): Promise<Map<string, TeamEntry>> {
    const live = new Map<string, TeamEntry>()
    for (const e of await this.store.teamMemory.entriesSince(space, 0, 100_000)) {
      if (e.op === 'remove') live.delete(e.key)
      else live.set(e.key, e)
    }
    return live
  }

  /**
   * 交接到这个 bot 手上的活（工作项）时，附上适用的团队记忆的编号和标题（接手的 bot 用 team_memory_get 读全文）。
   * 现算、不存：记忆之后被改范围 / 撤掉，下次领取看到的就是最新的。
   * 只算「有范围」且命中的：全队的本来就同步到本机了。命中的是这个工作项的仓库（及它的标签）+ 接手 bot 的角色；
   * 排序：命中仓库 > 命中标签 > 只命中角色，同级新的在前；最多 MAX_HANDOFF_MEMORIES 条。没有适用的 = 空数组。
   */
  async forHandoff(bot: BotRow, workItem: string): Promise<MemoryRef[]> {
    if (bot.trust === 'external' || !this.botRepos) return []
    const repo = await this.botRepos.repoOfWorkItem(workItem)
    const tags = repo ? await this.botRepos.tagsOf(repo) : []
    const ctx: BotScopeContext = { role: bot.role, repos: new Set(repo ? [repo] : []), repoTags: new Map(repo && tags.length ? [[repo, tags]] : []) }
    const ranked: Array<{ e: TeamEntry; rank: number }> = []
    for (const e of (await this.current('team')).values()) {
      if (!e.scope || !scopeMatches(e.scope, ctx)) continue
      ranked.push({ e, rank: e.scope.repos?.some(r => r === repo) ? 3 : e.scope.tags?.length ? 2 : 1 })
    }
    ranked.sort((a, b) => b.rank - a.rank || b.e.seq - a.e.seq)
    return ranked.slice(0, MAX_HANDOFF_MEMORIES).map(({ e }) => ({ key: e.key, topic: [...e.topic].slice(0, this.limits.maxTopicChars).join('') }))
  }

  /**
   * 读几条团队记忆的全文（team_memory_get）。只能读自己适用的：全队的、范围命中这个 bot（角色 + 它的仓库集合 + 标签）的；
   * 不适用返回 not_applicable，不存在（或已删）返回 not_found。写审计 memory.read（编号，不含正文）。
   */
  async read(bot: BotRow, keys: readonly string[], ctx: Ctx): Promise<{ memories: Array<{ key: string; status: 'ok' | 'not_found' | 'not_applicable'; topic?: string; text?: string; scope?: MemoryScope; at?: string }> }> {
    if (bot.trust === 'external') return this.notInternal(bot, 'read')
    const unique = [...new Set(keys)]
    if (unique.length === 0 || unique.length > MAX_HANDOFF_MEMORIES) throw new CollabError('BAD_INPUT', `keys 要带 1～${MAX_HANDOFF_MEMORIES} 个记忆编号`)
    if (unique.some(k => !/^[A-Za-z0-9._-]{1,64}$/.test(k))) throw new CollabError('BAD_INPUT', 'keys 里有不合规的编号')
    const live = await this.current('team')
    const sc = await this.contextOf(bot)
    const memories = unique.map(key => {
      const e = live.get(key)
      if (!e) return { key, status: 'not_found' as const }
      if (!scopeMatches(e.scope, sc)) return { key, status: 'not_applicable' as const }
      return { key, status: 'ok' as const, topic: e.topic, text: e.text, ...(e.scope ? { scope: e.scope } : {}), at: e.at }
    })
    void this.audit.append('memory.read', ctx, { bot: bot.id, keys: unique, read: memories.filter(m => m.status === 'ok').map(m => m.key) })
    return { memories }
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
    if (input.op === 'add' && input.key) throw new CollabError('BAD_INPUT', 'add 不能带 key：编号由母舰分配')
    if (input.op !== 'add' && !input.key) throw new CollabError('BAD_INPUT', `${input.op} 要带 key（要改的那条的编号）`)
    if (input.op !== 'remove' && !input.text?.trim()) throw new CollabError('BAD_INPUT', `${input.op} 要带 text`)

    const by = input.source.kind === 'bot' ? `bot:${bot.id}` : `person:${input.source.id}`
    const text = input.op === 'remove' ? null : input.text!.trim()
    const topic = input.topic ?? null
    const requestHash = createHash('sha256').update(JSON.stringify([space, input.op, input.key ?? null, topic, text, input.source.kind, input.source.id, input.localRef ?? null, ...(input.scope === undefined ? [] : [input.scope])])).digest('hex')
    const nowMs = this.now().getTime()
    const nowIso = new Date(nowMs).toISOString()
    const autoApply = input.source.kind === 'person' // external 上面已经挡掉了

    // 范围先在事务外算好（要读角色清单、bot 的仓库，事务里不能用 store 本身的仓库）
    let explicit: MemoryScope | null | undefined
    let badScope = false
    if (input.op !== 'remove' && input.scope !== undefined) {
      try {
        explicit = await this.checkScope(input.scope)
      } catch (error) {
        if (!(error instanceof ScopeError)) throw error
        badScope = true
      }
    }
    let fallback: MemoryScope | null = null
    if (input.op === 'add' && input.scope === undefined && input.source.kind === 'bot') {
      const repo = (await this.botRepos?.currentRepo(bot.id)) ?? null
      fallback = repo ? { repos: [repo] } : null
    }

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
      let scope: MemoryScope | null = null
      if (!reason && input.op !== 'remove') {
        if (badScope) reason = 'BAD_SCOPE'
        else if (explicit !== undefined) scope = explicit
        else if (input.op === 'replace') scope = (await tx.teamMemory.latestEntry(space, input.key!))?.scope ?? null
        else scope = fallback
      }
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
        seq: null,
        scope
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
    void this.audit.append('memory.propose', ctx, { proposal: row.id, op: row.op, key: row.key, via: bot.id, by, status: row.status, reason: row.reason, localRef: row.localRef, scope: row.scope, textChars: text ? [...text].length : 0, textSha: text ? sha8(text) : null })
    if (outcome.entry) {
      // 「人写的」是插件按本机记忆日志自报的，母舰没法核实；自动生效的单独记一种事件（memory.apply 只留给审批人批准的），以后好查
      void this.audit.append('memory.apply.self_declared', ctx, { proposal: row.id, seq: outcome.entry.seq, key: outcome.entry.key, declaredPerson: input.source.id, via: bot.id, trust: bot.trust, by, localRef: row.localRef })
      await this.announce()
    }
    return result
  }

  /** 在事务里把一条提议变成生效的条目（追加条目 + 把提议改成 applied）。replace / remove 的目标不在了就报 KEY_NOT_FOUND。 */
  private async applyIn(tx: Tx, p: TeamProposalRow, approvedBy: string, decidedBy: string, nowIso: string, scopeOverride?: MemoryScope | null): Promise<TeamEntry> {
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
      at: nowIso,
      scope: p.op === 'remove' ? (latest?.scope ?? null) : scopeOverride !== undefined ? scopeOverride : p.scope
    })
    await tx.teamMemory.updateProposal(p.id, { status: 'applied', key: entry.key, seq: entry.seq, decidedBy, decidedAt: nowIso, ...(p.op !== 'remove' ? { scope: entry.scope } : {}) })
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

  /** scope：不给 = 用提议里的；给了（null / {} = 全队）= 批准时改范围。 */
  async approve(id: string, by: string, ctx: Ctx, scope?: unknown): Promise<{ proposal: TeamProposalRow; entry: TeamEntry }> {
    await this.mustBeApprover(by, 'approve', ctx)
    let override: MemoryScope | null | undefined
    try {
      override = scope === undefined ? undefined : await this.checkScope(scope)
    } catch (error) {
      if (error instanceof ScopeError) throw new CollabError('BAD_SCOPE', error.message)
      throw error
    }
    const nowIso = this.now().toISOString()
    const done = await this.store.transaction(async tx => {
      const p = await tx.teamMemory.getProposal(id)
      if (!p) throw new CollabError('UNKNOWN_PROPOSAL', `没有这条提议：${id}`)
      if (p.status !== 'pending') throw new CollabError('NOT_PENDING', `${id} 已经是 ${p.status}，不能再批准`)
      const entry = await this.applyIn(tx, p, `person:${by}`, by, nowIso, override)
      return { proposal: { ...p, status: 'applied' as const, key: entry.key, seq: entry.seq, decidedBy: by, decidedAt: nowIso, scope: p.op === 'remove' ? p.scope : entry.scope }, entry }
    })
    void this.audit.append('memory.apply', ctx, { proposal: id, seq: done.entry.seq, key: done.entry.key, by: done.proposal.by, approvedBy: `person:${by}`, scope: done.entry.scope, ...(scope !== undefined ? { scopeChangedByApprover: true } : {}) })
    await this.tellOwner(done.proposal, `已由 ${by} 批准，已进入团队记忆（序号 ${done.entry.seq}，编号 ${done.entry.key}）`, ctx)
    await this.announce()
    return done
  }

  /** 管理员改一条已生效记忆的范围：等于一次 replace（正文、主题不变，产生新 seq）。 */
  async setScope(key: string, scope: unknown, by: string, ctx: Ctx, space = 'team'): Promise<TeamEntry> {
    await this.mustBeApprover(by, 'set-scope', ctx)
    let parsed: MemoryScope | null
    try {
      parsed = await this.checkScope(scope)
    } catch (error) {
      if (error instanceof ScopeError) throw new CollabError('BAD_SCOPE', error.message)
      throw error
    }
    const nowIso = this.now().toISOString()
    let before: MemoryScope | null = null
    const entry = await this.store.transaction(async tx => {
      const latest = await tx.teamMemory.latestEntry(space, key)
      if (!latest || latest.op === 'remove') throw new CollabError('KEY_NOT_FOUND', `${key} 不存在或已经被删除`)
      before = latest.scope
      const row: TeamProposalRow = { id: `TMP-${randomUUID().slice(0, 8)}`, space, op: 'replace', key, topic: latest.topic, text: latest.text, by: `person:${by}`, sourceKind: 'person', via: latest.via, localRef: null, idempotencyKey: null, requestHash: null, status: 'pending', reason: null, createdAt: nowIso, decidedBy: null, decidedAt: null, seq: null, scope: parsed }
      await tx.teamMemory.insertProposal(row)
      return this.applyIn(tx, row, `person:${by}`, by, nowIso, parsed)
    })
    void this.audit.append('admin.memory.scope', ctx, { admin: by, key, before, scope: parsed, seq: entry.seq })
    await this.announce()
    return entry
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

  /** 范围变了（bot 的仓库集合、仓库的「端」标签）：条目没变，但各 bot 该收到哪些变了。同一个 seq 再响一次，带 rescope，让客户端马上重拉并对一下 scopeEpoch。 */
  async rescope(): Promise<void> {
    for (const space of MEMORY_SPACES) this.events.emit('memory', { space, seq: await this.store.teamMemory.maxSeq(space), rescope: true })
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
