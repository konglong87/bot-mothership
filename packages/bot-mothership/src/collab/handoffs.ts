import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { ArtifactStore } from './artifacts.ts'
import type { AuditLog } from './audit.ts'
import type { CollabConfig } from './config.ts'
import { readJson, withLock, writeFileAtomic } from './fs-util.ts'
import { parseReview, pickAssignee, route, sameMr } from './router.ts'
import type { PoolBot, Pools } from './router.ts'
import { assertTransition, isReassign } from './state-machine.ts'
import { CollabError, HANDOFF_STATES, HUMAN_DECIDED_TYPES, HandoffSchema, ROLES, TERMINAL_STATES, parseRef } from './types.ts'
import type { Actor, Assignee, Ctx, Handoff, HandoffRole, HandoffState, RelayInfo, RouteDecision, Role, Trigger } from './types.ts'

export interface CreateInput {
  workItem: string
  project?: string
  trigger: Trigger
  /** 模板触发：哪个文件触发了规则表。 */
  source?: string
  /** 即时触发：直接指派给谁。 */
  to?: { kind: 'bot' | 'person'; id: string }
  /** 随交接给下游的文件引用（只有引用，没有内容）。模板触发时 source 自动算一个。 */
  artifactRefs?: string[]
}

export interface HandoffFilter {
  workItem?: string
  project?: string
  state?: HandoffState
  assignee?: string
  active?: boolean
}

const ID_RE = /^HO-(.+)-([1-9][0-9]*)$/

/** 母舰装上：每个角色现在有哪些能派的候选 bot（注册表现读，已排除吊销 / 停用），以及它们在线与否、能不能派。协作层自己不知道注册表；单机用法不装，路由就按配置里 bots 名单的顺序挑。 */
export interface DispatchFacts {
  roster(): Promise<Partial<Record<Role, ReadonlyArray<Pick<PoolBot, 'id' | 'online' | 'hosted' | 'blocked'>>>>>
}

/** 这些状态的交接不算「手上的活」。 */
const NOT_LOAD: readonly HandoffState[] = ['done', 'cancelled', 'failed']

export class HandoffService {
  private readonly store: ArtifactStore
  private readonly audit: AuditLog
  private readonly config: CollabConfig
  private readonly now: () => Date
  /** 母舰启动时装上，见 DispatchFacts。 */
  dispatch?: DispatchFacts
  /**
   * 母舰装上：这个 id 是不是一个状态正常（没吊销、没停用、令牌没过期、不是 external）的 bot。
   * 即时指派时，bot 不在任何环节的名单里（例如 assistant、qa 这类没有环节的角色）也可以放行，承办方不带 role；不装 = 只认名单里的 bot（和以前一样）。
   */
  knownBot?: (id: string) => Promise<boolean>

  constructor(store: ArtifactStore, audit: AuditLog, config: CollabConfig, now: () => Date = () => new Date()) {
    this.store = store
    this.audit = audit
    this.config = config
    this.now = now
  }

  private dir(project: string, workItem: string): string {
    return join(this.store.workItemDir(project, workItem), 'handoffs')
  }

  /** 这个 bot 在哪个角色的名单里（即时指派时用来校验，并补上 role）。 */
  private roleOfBot(botId: string): Assignee['role'] {
    return ROLES.find(role => this.config.bots[role].includes(botId))
  }

  async create(ctx: Ctx, input: CreateInput): Promise<Handoff> {
    if (input.trigger === 'scheduled') throw new CollabError('NOT_IMPLEMENTED', '定时触发只留了接口，试点里还没有实现')
    const project = await this.store.requireProject(input.workItem, input.project)
    const now = this.now()

    let decision: RouteDecision
    let mr: string | undefined
    const refs: string[] = []

    if (input.trigger === 'template') {
      if (!input.source) throw new CollabError('BAD_INPUT', '模板触发需要 source（触发规则表的文件引用）')
      if (input.to) throw new CollabError('BAD_INPUT', '模板触发由规则表决定交给谁，不能同时指定 to')
      const decided = await this.decide(ctx, input.source, 'template', input.workItem)
      decision = decided.decision
      mr = decided.mr
      refs.push(input.source)
      if (!decision.target) throw new CollabError('NOT_ROUTABLE', decision.reason)
    } else {
      if (!input.to) throw new CollabError('BAD_INPUT', '即时触发需要 to（指派给谁）')
      const role = input.to.kind === 'bot' ? this.roleOfBot(input.to.id) : undefined
      if (input.to.kind === 'bot' && !role && !(await this.knownBot?.(input.to.id))) throw new CollabError('UNKNOWN_BOT', `${input.to.id} 不在任何角色的 bot 名单里`)
      const round = await this.store.currentRound(project, input.workItem)
      decision = {
        id: `RD-instant-${now.getTime().toString(36)}`,
        at: now.toISOString(),
        trigger: 'instant',
        workItem: input.workItem,
        ruleId: 'instant',
        target: { kind: input.to.kind, id: input.to.id, ...(role ? { role } : {}) },
        round,
        reason: `${ctx.actor.kind}:${ctx.actor.id} 直接指派给 ${input.to.kind}:${input.to.id}`
      }
      await this.audit.append('route.decision', ctx, { decision })
    }

    refs.push(...(input.artifactRefs ?? []))
    const artifactRefs = [...new Set(refs)]
    if (artifactRefs.length === 0) throw new CollabError('NO_REFS', '交接必须带至少一个文件引用（交接只传引用，不传内容）')
    const target = decision.target!
    await this.checkRefs(input.workItem, artifactRefs, target.kind === 'bot')

    const handoff = await withLock(join(this.dir(project, input.workItem), '.lock'), async () => {
      const existing = await this.listIn(project, input.workItem)
      if (input.trigger === 'template') {
        const dup = existing.find(h => !TERMINAL_STATES.includes(h.state) && h.assignee.id === target.id && h.routing[0]?.source === input.source)
        if (dup) throw new CollabError('DUPLICATE_HANDOFF', `${input.source} 已经有一个进行中的交接 ${dup.id}（${dup.state}）派给 ${target.id}`)
      }
      const n = existing.reduce((max, h) => Math.max(max, Number(ID_RE.exec(h.id)?.[2] ?? 0)), 0) + 1
      const at = now.toISOString()
      const h: Handoff = {
        id: `HO-${input.workItem}-${n}`,
        project,
        workItem: input.workItem,
        trigger: input.trigger,
        createdAt: at,
        createdBy: ctx.actor,
        assignee: target,
        round: decision.round,
        ...(mr ? { mr } : {}),
        artifactRefs,
        state: 'routed',
        history: [
          { from: null, to: 'new', by: ctx.actor, reason: input.trigger === 'template' ? `规则表触发：${input.source}` : '即时指派', at, artifactRefs },
          { from: 'new', to: 'routed', by: { kind: 'bot', id: 'router' }, reason: decision.reason.slice(0, 200), at, artifactRefs: [] }
        ],
        routing: [decision],
        updatedAt: at
      }
      await this.write(h)
      return h
    })
    await this.audit.append('handoff.create', ctx, { handoffId: handoff.id, trigger: handoff.trigger, assignee: handoff.assignee, round: handoff.round, artifactRefs })
    await this.audit.append('handoff.transition', ctx, { handoffId: handoff.id, from: 'new', to: 'routed', by: { kind: 'bot', id: 'router' }, reason: decision.reason, artifactRefs: [] })
    return handoff
  }

  /**
   * 挑 bot 要用的候选名单：每个角色里每个 bot 的在线、能不能派（母舰给），加上这里算出的手上的活和上次被派的时间。
   * 没装 DispatchFacts（单机用法）返回 undefined。
   */
  async pools(): Promise<Pools | undefined> {
    if (!this.dispatch) return undefined
    const roster = await this.dispatch.roster()
    const load = new Map<string, number>()
    const last = new Map<string, number>()
    for (const h of await this.list()) {
      if (h.assignee.kind === 'bot' && !NOT_LOAD.includes(h.state)) load.set(h.assignee.id, (load.get(h.assignee.id) ?? 0) + 1)
      for (const r of h.routing) {
        if (r.target?.kind !== 'bot') continue
        last.set(r.target.id, Math.max(last.get(r.target.id) ?? 0, Date.parse(r.at)))
      }
    }
    const out: Pools = {}
    for (const role of ROLES) out[role] = (roster[role] ?? []).map(b => ({ ...b, load: load.get(b.id) ?? 0, lastDispatchedAt: last.get(b.id) ?? 0 }))
    return out
  }

  /** 只算路由决策（并写进审计），不创建交接。 */
  async decide(ctx: Ctx, sourceRef: string, trigger: Trigger, workItem?: string): Promise<{ decision: RouteDecision; mr?: string }> {
    const out = await this.peek(sourceRef, trigger, workItem)
    await this.audit.append('route.decision', ctx, { decision: out.decision })
    return out
  }

  /** 和 decide 一样算路由决策，但不写审计（自动开棒先看一眼下一棒是谁，再决定要不要真的开）。 */
  async peek(sourceRef: string, trigger: Trigger, workItem?: string): Promise<{ decision: RouteDecision; mr?: string }> {
    const ref = parseRef(sourceRef)
    if (workItem && ref.workItem !== workItem) throw new CollabError('WORK_ITEM_MISMATCH', `${sourceRef} 不属于工作项 ${workItem}`)
    const source = await this.store.findByRef(sourceRef)
    let review: { verdict: 'pass' | 'changes' | 'human'; mr: string } | undefined
    let reviewRounds: number | undefined
    let mr: string | undefined
    if (source.type === 'review') {
      review = parseReview(await this.store.content(source))
      mr = review.mr
      const reviews = (await this.store.list({ project: source.project, workItem: source.workItem, type: 'review' })).filter(m => m.version <= source.version)
      let rounds = 0
      for (const m of reviews) if (sameMr(parseReview(await this.store.content(m)).mr, review.mr)) rounds += 1
      reviewRounds = rounds
    } else if (source.type === 'mr') {
      mr = source.ref?.mrId
    }
    const pools = await this.pools()
    const decision = route(this.config, { trigger, source, sourceRef, ...(review ? { review } : {}), ...(reviewRounds ? { reviewRounds } : {}), ...(pools ? { pools } : {}) }, this.now())
    return { decision, ...(mr ? { mr } : {}) }
  }

  async get(id: string): Promise<Handoff> {
    const m = ID_RE.exec(id)
    if (!m) throw new CollabError('BAD_ID', `交接编号格式应为 HO-<工作项>-<序号>，收到：${id}`)
    const project = await this.store.requireProject(m[1]!)
    const h = await readJson<unknown>(join(this.dir(project, m[1]!), `${id}.json`))
    if (!h) throw new CollabError('HANDOFF_NOT_FOUND', `找不到交接：${id}`)
    return HandoffSchema.parse(h)
  }

  async list(filter: HandoffFilter = {}): Promise<Handoff[]> {
    const manifests = await this.store.list({ ...(filter.workItem ? { workItem: filter.workItem } : {}), ...(filter.project ? { project: filter.project } : {}) })
    const keys = new Map<string, { project: string; workItem: string }>()
    for (const m of manifests) keys.set(`${m.project}/${m.workItem}`, { project: m.project, workItem: m.workItem })
    const out: Handoff[] = []
    for (const { project, workItem } of keys.values()) out.push(...(await this.listIn(project, workItem)))
    return out.filter(h => {
      if (filter.state && h.state !== filter.state) return false
      if (filter.assignee && h.assignee.id !== filter.assignee) return false
      if (filter.active !== undefined && TERMINAL_STATES.includes(h.state) === filter.active) return false
      return true
    })
  }

  async transition(ctx: Ctx, id: string, to: HandoffState, reason: string, artifactRefs: string[] = []): Promise<Handoff> {
    if (!HANDOFF_STATES.includes(to)) throw new CollabError('BAD_STATE', `未知状态：${to}`)
    if (!reason.trim() || reason.length > 200) throw new CollabError('BAD_REASON', '理由必填，且不超过 200 字（交接只传引用，不传内容）')
    const current = await this.get(id)
    const deny = async (code: string, message: string): Promise<never> => {
      await this.audit.append('handoff.denied', ctx, { handoffId: id, from: current.state, to, reason: message })
      throw new CollabError(code, message)
    }

    try {
      assertTransition(current.state, to, current.assignee.kind === 'service')
    } catch (error) {
      return deny((error as CollabError).code, (error as Error).message)
    }
    const denial = this.authorize(ctx, current, to)
    if (denial) return deny('NOT_ALLOWED', denial)
    // 需求检查的交接：检查员（bot / 服务）只能开始、卡住或失败，结果要用 req_check_submit 交（母舰核对后才结案）；人（管理员）不受限
    if (current.reqCheck && ctx.actor.kind !== 'person' && !['in_progress', 'blocked', 'failed'].includes(to)) return deny('REQ_CHECK_SUBMIT', `需求检查的交接不能用 handoff_transition 转成 ${to}：用 req_check_get 领说明，检查完用 req_check_submit 交结果（只能转成 in_progress / blocked / failed）`)
    if (to === 'needs_review' && artifactRefs.length === 0) return deny('NO_REFS', '提交审核必须带上产出的文件引用')
    // 服务承办人交了本棒产物后直接 done（不走 needs_review / in_review），必须带上那份产物的引用；
    // failed / blocked 是「交不出产物」，只要理由，refs 可选（否则服务做不出产物时只能卡到超时）
    if (current.assignee.kind === 'service' && to === 'done' && artifactRefs.length === 0) return deny('NO_REFS', '服务承办的交接转到 done 必须带 artifactRefs（本棒交出的产物引用）')
    try {
      await this.checkRefs(current.workItem, artifactRefs, false)
    } catch (error) {
      return deny((error as CollabError).code, (error as Error).message)
    }

    let decision: RouteDecision | undefined
    const updated = await withLock(join(this.dir(current.project, current.workItem), '.lock'), async () => {
      const h = await this.get(id)
      if (h.state !== current.state) throw new CollabError('STATE_CHANGED', `${id} 刚被别人改成了 ${h.state}，请重新读取后再试`)
      const at = this.now().toISOString()
      let assignee = h.assignee
      const routing = [...h.routing]
      if (isReassign(h.state, to)) {
        const tried = [...new Set([h.assignee.id, ...h.routing.map(r => r.target?.id).filter((x): x is string => !!x)])]
        const role = (ROLES as readonly string[]).includes(h.assignee.role ?? '') ? (h.assignee.role as Role) : undefined // 接力的服务环节（merge / deploy / test）没有 bot 可挑，改派就是转人
        const pools = await this.pools()
        const picked = role
          ? pickAssignee(this.config, role, h.workItem, tried, pools)
          : { assignee: { kind: 'person' as const, id: this.config.owners[h.workItem] ?? this.config.defaultPerson }, fellBack: true }
        assignee = picked.assignee
        decision = {
          id: `RD-reassign-${Date.now().toString(36)}`,
          at,
          trigger: 'template',
          workItem: h.workItem,
          ruleId: picked.fellBack ? 'reassign-no-bot' : 'reassign',
          target: assignee,
          round: h.round,
          reason: picked.fellBack ? `${h.assignee.id} 未能完成，同角色没有其他可派的 bot${picked.why ? `（${picked.why}）` : ''}，转人工（${assignee.id}）` : picked.why ? `${h.assignee.id} 未能完成，改派：${picked.why}` : `${h.assignee.id} 未能完成，改派给同角色的 ${assignee.id}`
        }
        routing.push(decision)
      }
      const next: Handoff = {
        ...h,
        assignee,
        state: to,
        routing,
        updatedAt: at,
        history: [...h.history, { from: h.state, to, by: ctx.actor, reason, at, artifactRefs }]
      }
      await this.write(next)
      return next
    })
    if (decision) await this.audit.append('route.decision', ctx, { decision, handoffId: id })
    await this.audit.append('handoff.transition', ctx, { handoffId: id, from: current.state, to, reason, artifactRefs, ...(decision ? { reassignedTo: decision.target } : {}) })
    return updated
  }

  /** bot 只能推进派给自己的交接；审核环节必须由「别人」来做；人不受限。 */
  private authorize(ctx: Ctx, h: Handoff, to: HandoffState): string | undefined {
    if (ctx.actor.kind === 'person') return undefined
    if (ctx.actor.kind === 'service') {
      // 服务参与方只能推进「已经领取、派给自己」的交接（领取走 claim，不走这里）
      return h.assignee.kind === 'service' && h.assignee.id === ctx.actor.id ? undefined : `服务 ${ctx.actor.id} 不是这个交接的承办方（当前派给 ${h.assignee.kind}:${h.assignee.id}）`
    }
    const id = ctx.actor.id
    const isAssignee = h.assignee.kind === 'bot' && h.assignee.id === id
    const isCreator = h.createdBy.kind === 'bot' && h.createdBy.id === id
    const isReviewBot = this.config.bots.review.includes(id)
    const reviewStage = h.state === 'needs_review' || h.state === 'in_review'
    if ((h.state === 'needs_review' && to === 'in_review') || (h.state === 'in_review' && to === 'done')) {
      if (isAssignee) return '不能审自己的工作：审核环节要由别的 bot 或人来做'
      if (!isReviewBot) return `${id} 不是 review 角色的 bot，不能做审核环节的转换`
      return undefined
    }
    if (reviewStage && (to === 'blocked' || to === 'failed')) return isAssignee || isReviewBot ? undefined : `${id} 不是这个交接的承办方或审核方`
    if (to === 'cancelled' || isReassign(h.state, to)) return isAssignee || isCreator ? undefined : `${id} 不是这个交接的承办方或发起方`
    if (h.state === 'new') return isCreator ? undefined : `${id} 不是这个交接的发起方`
    return isAssignee ? undefined : `${id} 不是这个交接的承办方（当前派给 ${h.assignee.kind}:${h.assignee.id}）`
  }

  /** 引用都要存在、属于同一工作项；交给 bot 的 requirement / design / plan 必须已确认。 */
  private async checkRefs(workItem: string, refs: readonly string[], forBot: boolean): Promise<void> {
    for (const text of refs) {
      const ref = parseRef(text)
      if (ref.workItem !== workItem) throw new CollabError('WORK_ITEM_MISMATCH', `${text} 不属于工作项 ${workItem}`)
      const m = await this.store.findByRef(text)
      if (forBot && HUMAN_DECIDED_TYPES.includes(m.type) && m.status !== 'confirmed') {
        throw new CollabError('NOT_CONFIRMED', `${text} 还没有被人确认（${m.status}），不能交给 bot`)
      }
    }
  }

  // ---------- 接力引擎用的 ----------

  /**
   * 接力引擎开交接：承办方（bot / 人 / 服务）和规则理由都由引擎决定，不走规则表。
   * queued = 排在环境锁后面：状态停在 new，调度器和服务都不会看到它，轮到它时 promote 把它转成 routed。
   */
  async createRelay(ctx: Ctx, input: { workItem: string; assignee: Assignee; relay: RelayInfo; round: number; refs: string[]; reason: string; ruleId: string; queued?: boolean; awaiting?: RouteDecision['awaiting'] }): Promise<Handoff> {
    const project = await this.store.requireProject(input.workItem)
    const refs = [...new Set(input.refs)]
    if (refs.length === 0) throw new CollabError('NO_REFS', '交接必须带至少一个文件引用')
    await this.checkRefs(input.workItem, refs, input.assignee.kind === 'bot')
    const at = this.now().toISOString()
    const decision: RouteDecision = { id: `RD-relay-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, at, trigger: 'template', workItem: input.workItem, source: refs[0]!, ruleId: input.ruleId, target: input.assignee, round: input.round, ...(input.awaiting ? { awaiting: input.awaiting } : {}), reason: input.reason }
    const state: HandoffState = input.queued ? 'new' : 'routed'
    const handoff = await withLock(join(this.dir(project, input.workItem), '.lock'), async () => {
      const existing = await this.listIn(project, input.workItem)
      const n = existing.reduce((max, h) => Math.max(max, Number(ID_RE.exec(h.id)?.[2] ?? 0)), 0) + 1
      const router: Actor = { kind: 'bot', id: 'router' }
      const h: Handoff = {
        id: `HO-${input.workItem}-${n}`,
        project,
        workItem: input.workItem,
        trigger: 'template',
        createdAt: at,
        createdBy: router,
        assignee: input.assignee,
        round: input.round,
        ...(input.relay.mr ? { mr: input.relay.mr } : {}),
        artifactRefs: refs,
        state,
        relay: { ...input.relay, ...(input.queued ? { queued: true } : {}) },
        history: [
          { from: null, to: 'new', by: router, reason: `接力：${input.ruleId}`, at, artifactRefs: refs },
          ...(input.queued ? [] : [{ from: 'new' as const, to: 'routed' as const, by: router, reason: input.reason.slice(0, 200), at, artifactRefs: [] }])
        ],
        routing: [decision],
        updatedAt: at
      }
      await this.write(h)
      return h
    })
    await this.audit.append('route.decision', ctx, { decision, handoffId: handoff.id })
    await this.audit.append('handoff.create', ctx, { handoffId: handoff.id, trigger: handoff.trigger, assignee: handoff.assignee, round: handoff.round, artifactRefs: refs, relay: handoff.relay })
    await this.audit.append('handoff.transition', ctx, { handoffId: handoff.id, from: 'new', to: handoff.state, by: { kind: 'bot', id: 'router' }, reason: input.reason, artifactRefs: [] })
    return handoff
  }

  /**
   * 需求门禁开检查交接：承办人是 req_review 角色的 hosted bot，带那份需求（草稿）的引用。
   * 草稿本来不能交给 bot（checkRefs），这里是唯一的例外：检查员要看的就是还没确认的终稿；它读得到是因为引用出现在交接里（grantedRefs）。
   */
  async createCheck(ctx: Ctx, input: { workItem: string; assignee: Assignee; ref: string; checkId: string; contentHash: string; round: number; reason: string }): Promise<Handoff> {
    const project = await this.store.requireProject(input.workItem)
    const ref = parseRef(input.ref)
    if (ref.workItem !== input.workItem || ref.type !== 'requirement') throw new CollabError('BAD_REF', `${input.ref} 不是工作项 ${input.workItem} 的需求`)
    await this.store.findByRef(input.ref)
    const at = this.now().toISOString()
    const decision: RouteDecision = { id: `RD-reqgate-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, at, trigger: 'template', workItem: input.workItem, source: input.ref, ruleId: 'req-gate-check', target: input.assignee, round: input.round, reason: input.reason }
    const handoff = await withLock(join(this.dir(project, input.workItem), '.lock'), async () => {
      const existing = await this.listIn(project, input.workItem)
      const n = existing.reduce((max, h) => Math.max(max, Number(ID_RE.exec(h.id)?.[2] ?? 0)), 0) + 1
      const router: Actor = { kind: 'bot', id: 'router' }
      const h: Handoff = {
        id: `HO-${input.workItem}-${n}`,
        project,
        workItem: input.workItem,
        trigger: 'template',
        createdAt: at,
        createdBy: router,
        assignee: input.assignee,
        round: input.round,
        artifactRefs: [input.ref],
        state: 'routed',
        reqCheck: { checkId: input.checkId, ref: input.ref, contentHash: input.contentHash },
        history: [
          { from: null, to: 'new', by: router, reason: '需求门禁：提交即检查', at, artifactRefs: [input.ref] },
          { from: 'new', to: 'routed', by: router, reason: input.reason.slice(0, 200), at, artifactRefs: [] }
        ],
        routing: [decision],
        updatedAt: at
      }
      await this.write(h)
      return h
    })
    await this.audit.append('route.decision', ctx, { decision, handoffId: handoff.id })
    await this.audit.append('handoff.create', ctx, { handoffId: handoff.id, trigger: handoff.trigger, assignee: handoff.assignee, round: handoff.round, artifactRefs: [input.ref], reqCheck: handoff.reqCheck })
    await this.audit.append('handoff.transition', ctx, { handoffId: handoff.id, from: 'new', to: 'routed', by: { kind: 'bot', id: 'router' }, reason: input.reason, artifactRefs: [] })
    return handoff
  }

  /**
   * 接力引擎直接改状态（不走状态机和授权）：产物到了就给那一棒的交接结案、新提交到了就取消旧提交的交接、轮到排队的交接就放行、超时就改派。
   * 只有引擎调用；每次都写审计。已经在目标状态、或已经是终态的交接原样返回。
   */
  async force(ctx: Ctx, id: string, to: HandoffState, reason: string, opts: { artifactRefs?: string[]; assignee?: Assignee; relay?: Partial<RelayInfo> & { queued?: boolean } } = {}): Promise<Handoff> {
    const current = await this.get(id)
    const same = (state: HandoffState) => state === to && !opts.assignee // 改派（换承办方）同状态也要写
    if (same(current.state) || TERMINAL_STATES.includes(current.state)) return current
    const at = this.now().toISOString()
    const refs = opts.artifactRefs ?? []
    const updated = await withLock(join(this.dir(current.project, current.workItem), '.lock'), async () => {
      const h = await this.get(id)
      if (same(h.state) || TERMINAL_STATES.includes(h.state)) return h
      const by: Actor = { kind: 'bot', id: 'router' }
      const relay = opts.relay && h.relay ? { ...h.relay, ...opts.relay } : h.relay
      if (relay && opts.relay?.queued === false) delete relay.queued
      const next: Handoff = { ...h, state: to, ...(opts.assignee ? { assignee: opts.assignee } : {}), ...(relay ? { relay } : {}), updatedAt: at, history: [...h.history, { from: h.state, to, by, reason: reason.slice(0, 200), at, artifactRefs: refs }] }
      await this.write(next)
      return next
    })
    await this.audit.append('handoff.transition', ctx, { handoffId: id, from: current.state, to, reason, artifactRefs: refs, system: true })
    return updated
  }

  /**
   * 服务参与方领取：routed → in_progress。承办方是「环节」（role:merge）的，领取后改成领取它的服务名；
   * 已经派给某个具体服务的（自动修复的返工）只有它自己能领。roles = 服务令牌的角色清单。
   */
  async claim(ctx: Ctx, id: string, roles: readonly string[]): Promise<Handoff> {
    if (ctx.actor.kind !== 'service') throw new CollabError('NOT_ALLOWED', '只有服务身份能用 claim')
    const current = await this.get(id)
    const deny = async (code: string, message: string): Promise<never> => {
      await this.audit.append('handoff.denied', ctx, { handoffId: id, from: current.state, to: 'in_progress', reason: message })
      throw new CollabError(code, message)
    }
    if (current.assignee.kind !== 'service') return deny('NOT_ALLOWED', `${id} 不是派给服务的交接（派给 ${current.assignee.kind}:${current.assignee.id}）`)
    const pool = `role:${current.assignee.role ?? ''}`
    if (current.assignee.id === pool) {
      if (!current.assignee.role || !roles.includes(current.assignee.role)) return deny('NOT_ALLOWED', `服务 ${ctx.actor.id} 的令牌没有 ${current.assignee.role ?? '?'} 角色，不能领这个交接（它的角色：${roles.join('、') || '无'}）`)
    } else if (current.assignee.id !== ctx.actor.id) return deny('NOT_ALLOWED', `${id} 派给了服务 ${current.assignee.id}，不是 ${ctx.actor.id}`)
    if (current.state !== 'routed') return deny('ILLEGAL_TRANSITION', `不能从 ${current.state} 领取（只有 routed 能领）`)
    const at = this.now().toISOString()
    const updated = await withLock(join(this.dir(current.project, current.workItem), '.lock'), async () => {
      const h = await this.get(id)
      if (h.state !== 'routed') throw new CollabError('STATE_CHANGED', `${id} 刚被别人改成了 ${h.state}，请重新读取后再试`)
      const next: Handoff = { ...h, assignee: { ...h.assignee, id: ctx.actor.id }, state: 'in_progress', updatedAt: at, history: [...h.history, { from: 'routed', to: 'in_progress', by: ctx.actor, reason: '服务领取', at, artifactRefs: [] }] }
      await this.write(next)
      return next
    })
    await this.audit.append('handoff.transition', ctx, { handoffId: id, from: 'routed', to: 'in_progress', reason: '服务领取', artifactRefs: [] })
    return updated
  }

  /** 服务参与方能看到的待办：派给「它有的角色」的环节（还没人领的），或者已经派给它自己的。 */
  async listForService(serviceName: string, roles: readonly string[], filter: { role?: string; state?: HandoffState } = {}): Promise<Handoff[]> {
    return (await this.list({ active: true })).filter(h => {
      if (h.assignee.kind !== 'service') return false
      if (filter.state && h.state !== filter.state) return false
      const role = h.assignee.role
      if (filter.role && role !== filter.role) return false
      return h.assignee.id === serviceName || (h.assignee.id === `role:${role}` && !!role && roles.includes(role))
    })
  }

  /** 一个工作项下的所有交接（按序号升序）；看板按工作项读时用它，不用再扫所有工作项。 */
  async listIn(project: string, workItem: string): Promise<Handoff[]> {
    const dir = this.dir(project, workItem)
    let names: string[]
    try {
      names = (await readdir(dir)).filter(n => /^HO-.+\.json$/.test(n))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const out: Handoff[] = []
    for (const name of names) out.push(HandoffSchema.parse(await readJson(join(dir, name))))
    return out.sort((a, b) => Number(ID_RE.exec(a.id)?.[2]) - Number(ID_RE.exec(b.id)?.[2]))
  }

  /** 某个 bot 因交接而被授权读取的文件引用（它名下交接里出现过的引用）。 */
  async grantedRefs(project: string, workItem: string, botId: string): Promise<Set<string>> {
    const out = new Set<string>()
    for (const h of await this.listIn(project, workItem)) {
      if (h.assignee.id !== botId) continue
      for (const r of h.artifactRefs) out.add(r)
      for (const t of h.history) for (const r of t.artifactRefs) out.add(r)
    }
    return out
  }

  private async write(h: Handoff): Promise<void> {
    await mkdir(this.dir(h.project, h.workItem), { recursive: true })
    await writeFileAtomic(join(this.dir(h.project, h.workItem), `${h.id}.json`), `${JSON.stringify(h, null, 2)}\n`)
  }
}
