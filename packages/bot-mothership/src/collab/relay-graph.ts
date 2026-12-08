import { shaMatches } from './artifacts.ts'
import type { Gate } from './relay-gates.ts'
import { TERMINAL_STATES, formatRef } from './types.ts'
import type { Handoff, Manifest } from './types.ts'

/**
 * 接力实况图：把一个接力工作项现有的交接、关卡、文件清单（manifest）、环境锁，现算成「点和线」，给后台画图用。
 * `deriveRelayGraph()` 是纯函数：只读输入，不碰磁盘和 HTTP，不存新数据、不写审计、也不读文件正文（只用 manifest 和交接里的元数据）。
 * 读数据的事由调用方（admin-api）做。规格：方案 2026-12-08「接力链路实时状态图」。
 *
 * 一次「尝试」（run）= 开发的一个提交（mr）和它在链路上走的一遍；打回后开发推新提交就是新的一次。
 * 最新的一次画成主图，更早的放在 `earlier`（整条灰掉）；打回在主图里画成回到开发的弧线（`edges` 里 kind = bounce），所有轮次的都在。
 */

export const RELAY_NODE_IDS = ['dev', 'review', 'merge_gate', 'merge', 'deploy_gate', 'deploy', 'test', 'done'] as const
export type RelayNodeId = (typeof RELAY_NODE_IDS)[number]

/** not_reached 没到 · in_progress 进行中 · passed 通过 · failed 失败 · waiting_human 等人（关卡待确认 / 转人）· queued 排队等环境锁 */
export const RELAY_NODE_STATES = ['not_reached', 'in_progress', 'passed', 'failed', 'waiting_human', 'queued'] as const
export type RelayNodeState = (typeof RELAY_NODE_STATES)[number]

export type RelayLoop = 'review' | 'merge' | 'deploy' | 'test'

export interface RelayNodeAssignee {
  kind: 'bot' | 'person' | 'service' | 'system'
  id: string
  /** 给人看的名字：bot / 人用编号；服务用领取它的服务名，没人领取时是「合并服务」这样的环节名；自动放行的关卡是「自动」。 */
  label: string
}

export interface RelayNode {
  id: RelayNodeId
  kind: 'step' | 'gate' | 'end'
  state: RelayNodeState
  assignee: RelayNodeAssignee | null
  startedAt: string | null
  endedAt: string | null
  /** 用时（毫秒）：结束的 = 结束 − 开始；进行中 / 等人 / 排队 = 现在 − 开始；没开始或没结束就失败的 = null。 */
  durationMs: number | null
  /** 这一步相关的文件引用（只有引用，没有内容）。 */
  artifacts: string[]
  /** 关卡节点：关卡编号。 */
  gate: string | null
  /** 补充一句话：自动放行、被驳回、转人的原因……（来自交接 / 关卡里已有的文字）。 */
  note: string | null
}

export interface RelayEdge {
  from: RelayNodeId
  to: RelayNodeId
  kind: 'forward' | 'bounce'
  /** forward：done 走过了（实线）· active 正在进行（虚线流动）· pending 还没到。bounce 恒为 done。 */
  state: 'done' | 'active' | 'pending'
  /** bounce：这是该循环的第几次失败 / 上限（和母舰通知里的「第 N/M 轮」同一个数法），原因，发生时间，哪个循环，是不是到上限转人了。 */
  round?: number
  maxRounds?: number
  reason?: string
  at?: string
  loop?: RelayLoop
  human?: boolean
}

export interface RelayLock {
  env: string
  /** 现在占着这个环境的工作项（部署到测试结束都算占着）；空闲 = null。 */
  heldBy: string | null
  step: 'deploy' | 'test' | null
  since: string | null
  /** 这个工作项在排队时，排在第几个（从 1 起）；没排队 = null。 */
  queuePosition: number | null
}

export interface EnvLock {
  env: string
  heldBy: string | null
  step: 'deploy' | 'test' | null
  since: string | null
  queue: Array<{ workItem: string; since: string }>
}

export interface RelayRun {
  /** 这次尝试针对的开发提交；开发已被打回、还没交新提交时是 null。 */
  sha: string | null
  /** true = 已被更新的一次取代（整条灰掉）。 */
  superseded: boolean
  startedAt: string | null
  nodes: RelayNode[]
  edges: RelayEdge[]
}

export interface RelayGraph extends RelayRun {
  workItem: string
  title: string
  repo: string
  env: string
  owner: string
  /** 第几次尝试（= 开发交过几次 mr，打回后在等新提交的也算一次）；maxRounds = 仓库设置里端到端测试循环的上限，两个循环各自的上限看 limits。 */
  round: number
  maxRounds: number
  limits: { review: number; test: number }
  /** done 已验收 · waiting_human 等人（关卡 / 转人）· queued 排队等环境 · running 在跑。 */
  state: 'running' | 'waiting_human' | 'queued' | 'done'
  /** 转人的原因（有人待处理时）。 */
  human: { step: string; reason: string; since: string } | null
  lock: RelayLock
  finishedAt: string | null
  updatedAt: string
  /** 更早的几次尝试（从旧到新），每次自带点和线，整条灰。 */
  earlier: RelayRun[]
}

export interface RelayGraphInput {
  now: Date
  workItem: string
  repo: string
  /** 这个仓库的测试环境名。 */
  env: string
  /** 负责人（关卡等的是他）。 */
  owner: string
  /** 仓库设置里的轮数上限（review 已经换算过 maxReviewRounds）。 */
  rounds: { review: number; test: number }
  /** 这个工作项下所有文件的 manifest。 */
  manifests: readonly Manifest[]
  handoffs: readonly Handoff[]
  gates: readonly Gate[]
  /** 各环境的锁（调用方用 deriveEnvLocks 算好）；不给 = 只按这个工作项自己的交接算（排队时不知道在等谁）。 */
  locks?: readonly EnvLock[]
}

const MERGE_LOOP_MAX = 2 // 合并冲突 / 部署编译不过：自动退回开发 1 次，第 2 次转人
const LOOP_OF_RULE: Record<string, RelayLoop> = { 'relay-review-changes': 'review', 'relay-merge-conflict': 'merge', 'relay-deploy-build': 'deploy', 'relay-test-fail': 'test' }
const LOOP_NODE: Record<RelayLoop, RelayNodeId> = { review: 'review', merge: 'merge', deploy: 'deploy', test: 'test' }
const STEP_LABEL: Record<string, string> = { review: '审核', merge: '合并', deploy: '部署', test: '测试', dev: '开发' }
const KIND: Record<RelayNodeId, RelayNode['kind']> = { dev: 'step', review: 'step', merge_gate: 'gate', merge: 'step', deploy_gate: 'gate', deploy: 'step', test: 'step', done: 'end' }

const isOpen = (h: Handoff): boolean => !TERMINAL_STATES.includes(h.state) && h.state !== 'failed'
const handoffNo = (h: Handoff): number => Number(/-([0-9]+)$/.exec(h.id)?.[1] ?? 0)
const byNo = (a: Handoff, b: Handoff): number => handoffNo(a) - handoffNo(b)
const refOf = (m: Manifest): string => formatRef(m.workItem, m.type, m.version)
const clip = (text: string, n: number): string => (text.length > n ? `${text.slice(0, n - 1)}…` : text)
const maxIso = (...v: Array<string | null | undefined>): string => v.filter((x): x is string => !!x).sort().at(-1) ?? ''
/** 引擎写的原因里带「（第 1/3 轮）」，画图时轮数单独写在弧线上，这里去掉免得重复。 */
const stripRound = (text: string): string => text.replace(/（第 ?\d+ ?\/ ?\d+ ?轮）/, '')

// ---------- 环境锁 ----------

/** 各环境的锁：占着 = 派给服务、进行中的 deploy / test 交接（排队的 new 不算）；排队 = relay.queued 的 deploy，按创建时间。和 relay.ts 的 envHolders 同一口径。 */
export function deriveEnvLocks(handoffs: readonly Handoff[]): EnvLock[] {
  const locks = new Map<string, EnvLock>()
  const lock = (env: string): EnvLock => {
    const cur = locks.get(env) ?? { env, heldBy: null, step: null, since: null, queue: [] }
    locks.set(env, cur)
    return cur
  }
  for (const h of [...handoffs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))) {
    const r = h.relay
    if (!r?.env || (r.step !== 'deploy' && r.step !== 'test') || !isOpen(h)) continue
    if (h.state === 'new' && r.queued && r.step === 'deploy') lock(r.env).queue.push({ workItem: h.workItem, since: h.createdAt })
    else if (h.assignee.kind === 'service' && h.state !== 'new') {
      const l = lock(r.env)
      if (!l.heldBy) Object.assign(l, { heldBy: h.workItem, step: r.step, since: h.createdAt })
    }
  }
  return [...locks.values()].sort((a, b) => a.env.localeCompare(b.env))
}

// ---------- 点和线 ----------

interface Run {
  sha: string | null
  mr: Manifest | undefined
  /** 本次尝试的时间窗：[from, until)。 */
  from: string
  until: string | null
}

const assigneeOf = (h: Handoff | undefined): RelayNodeAssignee | null => {
  if (!h) return null
  const a = h.assignee
  if (a.kind === 'service') {
    const claimed = [...h.history].reverse().find(t => t.to === 'in_progress' && t.by.kind === 'service')?.by.id
    const role = a.role ?? a.id.replace(/^role:/, '')
    const named = claimed ?? (a.id.startsWith('role:') ? undefined : a.id)
    return { kind: 'service', id: named ?? a.id, label: named ?? `${STEP_LABEL[role] ?? role}服务` }
  }
  return { kind: a.kind, id: a.id, label: a.id }
}

export function deriveRelayGraph(input: RelayGraphInput): RelayGraph | undefined {
  const { now, workItem } = input
  const manifests = [...input.manifests]
  const handoffs = input.handoffs.filter(h => h.relay).sort(byNo)

  // ---------- 尝试：每个不同 sha 的 mr 一次 ----------
  const runs: Run[] = []
  for (const m of manifests.filter(x => x.type === 'mr' && x.ref).sort((a, b) => a.version - b.version)) {
    if (runs.some(r => r.sha && shaMatches(r.sha, m.ref!.sourceSha))) continue // 同一提交重复交 mr
    runs.push({ sha: m.ref!.sourceSha, mr: m, from: m.createdAt, until: null })
  }
  if (!runs.length) return undefined
  for (let i = 0; i < runs.length - 1; i++) runs[i]!.until = runs[i + 1]!.from

  const limits = { review: input.rounds.review, test: input.rounds.test }
  const limitOf = (loop: RelayLoop): number => (loop === 'review' ? limits.review : loop === 'test' ? limits.test : MERGE_LOOP_MAX)
  const shaOf = (m: Manifest): string | undefined => m.ref?.sourceSha
  const inRun = (run: Run, m: Manifest): boolean => {
    const sha = shaOf(m)
    if (sha && run.sha) return shaMatches(sha, run.sha)
    return m.createdAt >= run.from && (!run.until || m.createdAt < run.until)
  }
  const forSha = (run: Run, h: Handoff): boolean => !!run.sha && !!h.relay && shaMatches(h.relay.sha, run.sha)

  // 打回：开发返工交接（relay.step = dev），规则号说明是哪个循环打回的；它的 relay.sha 是被打回的那次尝试的提交
  const reworks = handoffs.filter(h => h.relay!.step === 'dev')
  const loopOfRework = (h: Handoff): RelayLoop | undefined => LOOP_OF_RULE[h.routing[0]?.ruleId ?? '']
  const reworkCount: Record<RelayLoop, number> = { review: 0, merge: 0, deploy: 0, test: 0 }
  const bounceOf = new Map<string, { edge: RelayEdge; sha: string }>()
  for (const h of reworks) {
    const loop = loopOfRework(h)
    if (!loop) continue
    reworkCount[loop] += 1
    bounceOf.set(h.id, { sha: h.relay!.sha, edge: { from: LOOP_NODE[loop], to: 'dev', kind: 'bounce', state: 'done', round: reworkCount[loop], maxRounds: limitOf(loop), reason: clip(stripRound(h.routing[0]?.reason ?? h.history[1]?.reason ?? ''), 120), at: h.createdAt, loop } })
  }

  // 最新的一次之后，如果有还没结案的返工交接（打回了、新提交还没来）：多一次「开发中」的尝试
  const last = runs[runs.length - 1]!
  const openRework = reworks.filter(h => isOpen(h) && h.relay && last.sha && shaMatches(h.relay.sha, last.sha)).at(-1)

  const gateOf = (run: Run, kind: Gate['kind']): Gate | undefined => (run.sha ? input.gates.filter(g => g.kind === kind && shaMatches(g.sha, run.sha!)).sort((a, b) => Number(/-(\d+)$/.exec(a.id)?.[1] ?? 0) - Number(/-(\d+)$/.exec(b.id)?.[1] ?? 0)).at(-1) : undefined)
  const latestArtifact = (run: Run, type: Manifest['type']): Manifest | undefined => manifests.filter(m => m.type === type && inRun(run, m)).sort((a, b) => a.version - b.version).at(-1)
  const refs = (run: Run, type: Manifest['type']): string[] => manifests.filter(m => m.type === type && inRun(run, m)).sort((a, b) => a.version - b.version).map(refOf)

  function buildRun(run: Run, isLatest: boolean, virtual?: Handoff): RelayRun {
    const hs = handoffs.filter(h => forSha(run, h) && h.relay!.step !== 'dev')
    const work = (step: string): Handoff[] => hs.filter(h => h.relay!.step === step && h.assignee.kind !== 'person')
    const humans = (step: string): Handoff[] => hs.filter(h => h.relay!.step === step && h.assignee.kind === 'person')
    const myBounces = reworks.filter(h => bounceOf.get(h.id) && run.sha && shaMatches(bounceOf.get(h.id)!.sha, run.sha))
    const bounced = (loop: RelayLoop): boolean => myBounces.some(h => loopOfRework(h) === loop)
    const gM = gateOf(run, 'merge')
    const gD = gateOf(run, 'deploy')

    const make = (id: RelayNodeId, state: RelayNodeState, p: { start?: string | null; end?: string | null; assignee?: RelayNodeAssignee | null; artifacts?: string[]; gate?: string | null; note?: string | null } = {}): RelayNode => {
      const start = p.start ?? null
      const end = p.end ?? null
      const live = state === 'in_progress' || state === 'waiting_human' || state === 'queued'
      const dur = start === null || state === 'not_reached' ? null : end ? Math.max(0, Date.parse(end) - Date.parse(start)) : live ? Math.max(0, now.getTime() - Date.parse(start)) : null
      return { id, kind: KIND[id], state, assignee: p.assignee ?? null, startedAt: start, endedAt: end, durationMs: dur, artifacts: p.artifacts ?? [], gate: p.gate ?? null, note: p.note ? clip(p.note, 160) : null }
    }

    // 转人：这一次尝试里还开着的、派给人的接力交接（最新的一个）
    const humanOpen = [...hs].filter(h => h.assignee.kind === 'person' && isOpen(h)).sort(byNo).at(-1)
    const humanStep = humanOpen?.relay!.step
    const humanWhy = humanOpen ? (humanOpen.relay!.humanFor ?? humanOpen.routing[0]?.reason ?? '') : ''

    /** 一个环节（审核 / 合并 / 部署 / 测试）的状态。passedBy = 后面的环节已经开始（说明这一环通过了）。 */
    function step(id: 'review' | 'merge' | 'deploy' | 'test', passedBy: boolean, gateRejected: boolean): RelayNode {
      const loop = id as RelayLoop
      const w = work(id)
      const hu = humans(id)
      const art = latestArtifact(run, id)
      const start = (w[0] ?? hu[0])?.createdAt ?? null
      const done = w.filter(h => h.state === 'done').at(-1)
      const end = art?.createdAt ?? done?.updatedAt ?? null
      const common = { start, artifacts: refs(run, id), assignee: assigneeOf(w.at(-1) ?? hu.at(-1)) }
      if (passedBy) return make(id, 'passed', { ...common, end })
      if (bounced(loop)) return make(id, 'failed', { ...common, end })
      if (gateRejected) return make(id, 'not_reached')
      const humanHere = hu.length > 0
      if (humanHere) {
        // 做完了才转人（合并没合成 / 部署失败 / 测试连续不过）= 这一环失败；没做完就转人（超时、服务没能完成、关卡）= 等人
        const failedThenHuman = !!done && (id !== 'review' || reworkCount.review + 1 >= limits.review)
        if (failedThenHuman) return make(id, 'failed', { ...common, end, note: humanOpen?.relay?.step === id ? humanWhy : null })
        if (humanOpen?.relay?.step === id) return make(id, 'waiting_human', { ...common, start: hu.at(-1)!.createdAt, assignee: assigneeOf(hu.at(-1)), note: humanWhy })
        return make(id, 'failed', { ...common, end })
      }
      const open = w.filter(isOpen).at(-1)
      if (open) return make(id, open.state === 'new' && open.relay!.queued ? 'queued' : 'in_progress', { ...common, start: open.createdAt, assignee: assigneeOf(open), note: open.relay!.queued ? '排队等环境锁' : null })
      if (done) return make(id, 'passed', { ...common, end })
      return make(id, 'not_reached')
    }

    function gate(id: 'merge_gate' | 'deploy_gate', g: Gate | undefined): RelayNode {
      if (!g) return make(id, 'not_reached')
      const common = { start: g.createdAt, gate: g.id, artifacts: [g.reviewRef, g.mergeRef].filter((x): x is string => !!x) }
      if (g.state === 'pending') return make(id, 'waiting_human', { ...common, assignee: { kind: 'person', id: input.owner, label: input.owner }, note: '等你确认' })
      const who: RelayNodeAssignee = g.auto || g.decidedBy === 'auto' ? { kind: 'system', id: 'auto', label: '自动' } : { kind: 'person', id: g.decidedBy ?? input.owner, label: g.decidedBy ?? input.owner }
      if (g.state === 'confirmed') return make(id, 'passed', { ...common, end: g.decidedAt ?? null, assignee: who, note: g.auto ? '按设置自动放行' : '已确认' })
      if (g.state === 'rejected') return make(id, 'failed', { ...common, end: g.decidedAt ?? null, assignee: who, note: g.reason ? `被驳回：${g.reason}` : '被驳回' })
      return make(id, 'not_reached', { ...common, note: '针对旧提交，已作废' })
    }

    const dev: RelayNode = virtual
      ? make('dev', virtual.assignee.kind === 'person' ? 'waiting_human' : 'in_progress', { start: virtual.createdAt, assignee: assigneeOf(virtual), note: stripRound(virtual.routing[0]?.reason ?? ''), artifacts: [] })
      : (() => {
          const devHandoff = (isFirst: boolean): Handoff | undefined => {
            if (isFirst) return input.handoffs.filter(h => !h.relay && h.assignee.role === 'dev' && h.createdAt <= run.from).sort(byNo)[0] // 第一次：确认方案后派给开发的那个交接
            return reworks.filter(h => h.createdAt <= run.from && h.createdAt >= (runs[runs.indexOf(run) - 1]?.from ?? '')).at(-1) // 之后：打回开发的那个返工交接
          }
          const dh = devHandoff(runs.indexOf(run) === 0)
          const mr = run.mr!
          return make('dev', 'passed', { start: dh?.createdAt ?? null, end: mr.createdAt, assignee: { kind: mr.author.kind, id: mr.author.id, label: mr.author.id }, artifacts: [refOf(mr)] })
        })()

    const hasGateRejected = (g: Gate | undefined): boolean => g?.state === 'rejected'
    const review = virtual ? make('review', 'not_reached') : step('review', !!gM, false)
    const mergeGate = virtual ? make('merge_gate', 'not_reached') : gate('merge_gate', gM)
    const merge = virtual ? make('merge', 'not_reached') : step('merge', !!gD, hasGateRejected(gM))
    const deployGate = virtual ? make('deploy_gate', 'not_reached') : gate('deploy_gate', gD)
    const testStarted = work('test').length + humans('test').length > 0
    const deploy = virtual ? make('deploy', 'not_reached') : step('deploy', testStarted, hasGateRejected(gD))
    const test = virtual ? make('test', 'not_reached') : step('test', false, false)
    const done = make('done', test.state === 'passed' ? 'passed' : 'not_reached', test.state === 'passed' ? { start: test.endedAt, end: test.endedAt } : {})

    const nodes = [dev, review, mergeGate, merge, deployGate, deploy, test, done]

    // 转人且这一环已经失败（红）：开发点变黄，写「转人」（到上限、关卡被驳回、合并 / 部署失败）
    const edges: RelayEdge[] = []
    if (isLatest && humanOpen && !virtual) {
      const rejected = [mergeGate, deployGate].find(n => n.state === 'failed')
      const failedNode = rejected ?? nodes.find(n => n.id === humanStep && n.state === 'failed')
      if (failedNode) {
        nodes[0] = make('dev', 'waiting_human', { start: humanOpen.createdAt, assignee: { kind: 'person', id: humanOpen.assignee.id, label: humanOpen.assignee.id }, artifacts: dev.artifacts, note: `转人：${humanWhy}` })
        const loop = (['review', 'merge', 'deploy', 'test'] as const).find(l => LOOP_NODE[l] === failedNode.id)
        if (loop) edges.push({ from: failedNode.id, to: 'dev', kind: 'bounce', state: 'done', round: reworkCount[loop] + 1, maxRounds: limitOf(loop), reason: clip(stripRound(humanWhy), 120), at: humanOpen.createdAt, loop, human: true })
        else edges.push({ from: failedNode.id, to: 'dev', kind: 'bounce', state: 'done', reason: clip(stripRound(humanWhy), 120), at: humanOpen.createdAt, human: true }) // 关卡被驳回：不是循环，没有轮数
      }
    }
    // 其余失败（一般是被打回）：这一次尝试自己的打回弧线
    for (const h of myBounces) edges.unshift(bounceOf.get(h.id)!.edge)

    // 直线：从一点走到下一点
    const forward: RelayEdge[] = []
    for (let i = 0; i < nodes.length - 1; i++) {
      const a = nodes[i]!
      const b = nodes[i + 1]!
      const state: RelayEdge['state'] = b.state === 'passed' || b.state === 'failed' ? 'done' : a.state === 'passed' && (b.state === 'in_progress' || b.state === 'waiting_human' || b.state === 'queued') ? 'active' : 'pending'
      forward.push({ from: a.id, to: b.id, kind: 'forward', state })
    }

    // 更早的一次（已被取代）：还在进行 / 等人 / 排队的点没做完就被取代了，当作没到
    if (!isLatest) for (let i = 0; i < nodes.length; i++) if (['in_progress', 'waiting_human', 'queued'].includes(nodes[i]!.state)) nodes[i] = make(nodes[i]!.id, 'not_reached', { note: '被新提交取代' })

    return { sha: virtual ? null : run.sha, superseded: !isLatest, startedAt: dev.startedAt ?? run.from, nodes, edges: [...forward, ...edges.sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''))] }
  }

  const virtualRun: Run | undefined = openRework ? { sha: null, mr: undefined, from: openRework.createdAt, until: null } : undefined
  const built = runs.map((r, i) => buildRun(r, !virtualRun && i === runs.length - 1))
  const current = virtualRun ? buildRun(virtualRun, true, openRework) : built[built.length - 1]!
  const earlier = virtualRun ? built : built.slice(0, -1)

  // 主图里要看到所有轮次的打回弧线：更早几次的打回合并进来
  const allBounces = [...earlier.flatMap(r => r.edges.filter(e => e.kind === 'bounce')), ...current.edges.filter(e => e.kind === 'bounce')].sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''))
  const edges = [...current.edges.filter(e => e.kind === 'forward'), ...allBounces]

  const lockInfo = (input.locks ?? deriveEnvLocks(handoffs)).find(l => l.env === input.env)
  const queuePos = lockInfo ? lockInfo.queue.findIndex(q => q.workItem === workItem) : -1
  const lock: RelayLock = { env: input.env, heldBy: lockInfo?.heldBy ?? null, step: lockInfo?.step ?? null, since: lockInfo?.since ?? null, queuePosition: queuePos >= 0 ? queuePos + 1 : null }

  const doneNode = current.nodes.find(n => n.id === 'done')!
  const humanOpenNow = handoffs.filter(h => h.assignee.kind === 'person' && isOpen(h) && h.relay!.step !== 'dev' && last.sha && shaMatches(h.relay!.sha, last.sha)).sort(byNo).at(-1)
  const nodeStates = current.nodes.map(n => n.state)
  const state: RelayGraph['state'] = doneNode.state === 'passed' ? 'done' : nodeStates.includes('waiting_human') ? 'waiting_human' : nodeStates.includes('queued') ? 'queued' : 'running'
  const req = manifests.filter(m => m.type === 'requirement').sort((a, b) => b.version - a.version)[0]
  const firstLine = (req?.summary ?? '').split('\n').map(l => l.trim()).find(Boolean)
  const updatedAt = maxIso(...manifests.map(m => m.createdAt), ...manifests.map(m => m.confirmedAt), ...handoffs.map(h => h.updatedAt), ...input.gates.map(g => g.updatedAt))

  return {
    ...current,
    workItem,
    title: firstLine ? clip(firstLine, 80) : workItem,
    repo: input.repo,
    env: input.env,
    owner: input.owner,
    round: runs.length + (virtualRun ? 1 : 0),
    maxRounds: limits.test,
    limits,
    state,
    human: humanOpenNow ? { step: humanOpenNow.relay!.step, reason: clip(humanOpenNow.relay!.humanFor ?? humanOpenNow.routing[0]?.reason ?? '', 200), since: humanOpenNow.createdAt } : null,
    lock,
    finishedAt: state === 'done' ? doneNode.endedAt : null,
    updatedAt,
    edges,
    earlier
  }
}
