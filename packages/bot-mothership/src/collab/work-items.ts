import type { AuditEntry } from './audit.ts'
import type { ArtifactStore } from './artifacts.ts'
import { ReviewContentSchema, MergeContentSchema, formatRef } from './types.ts'
import type { ArtifactType, Handoff, HandoffState, Manifest } from './types.ts'
import type { Gate } from './relay-gates.ts'
import type { ReportItemRow, ReportNodeRow } from '../model.ts'
import { STAGE_LABEL, STATE_LABEL as REPORT_STATE_LABEL } from '../reports.ts'
import type { ReportStage, ReportState } from '../reports.ts'

/**
 * 任务看板的派生层：一个工作项一张卡，从现有的文件、交接、消息元数据、熔断、紧急停止、bot 在线信息实时算出来。
 * `deriveWorkItem()` 是纯函数：只读输入、算出结果，不碰数据库、磁盘和 HTTP；读数据的事由调用方（admin-api）做。
 * 规格见方案 3.1–3.3；接口形状见 admin-ui/API.md「工作项看板」。
 */

/**
 * 看板 9 列（0.7.0）。intake = 接单（来源系统上报的接单 / 澄清 / 定位 / 待确认，只有还没有产物和交接的工作项会在这一列）；
 * merge_deploy = 合并和部署（一列，卡片上标出具体哪一步）；done = 完成（接力仓库 = 测试环境已验收）；live = 已上线（人标的）。
 */
export const WORK_STAGES = ['intake', 'requirement', 'design', 'dev', 'review', 'merge_deploy', 'test', 'done', 'live'] as const
export type WorkStage = (typeof WORK_STAGES)[number]

export const WORK_STATUS_KINDS = ['active', 'waiting_human', 'clarifying', 'stuck', 'done', 'failed', 'cancelled'] as const
export type WorkStatusKind = (typeof WORK_STATUS_KINDS)[number]

/** 协作层的四个环节（和 model.ts 的 RouteStep 同一份）。 */
export type WorkStep = 'requirement' | 'design' | 'dev' | 'review'
const STEPS: readonly WorkStep[] = ['requirement', 'design', 'dev', 'review']

/** 确认时自动结案旧交接（collab.ts 的 closeProducerHandoffs）写进交接历史的理由前缀；带这个前缀的「人」的转换不算人工处理。 */
export const AUTO_CLOSE_PREFIX = '自动结案：'

/** bot 离线超过这么久算「卡住」（用 lastSeenAt 自己算，不用注册表 120 秒的在线窗口）。 */
export const OFFLINE_MS = 10 * 60_000
/** 交接消息超过这么久没被领取算「卡住」。 */
export const UNCLAIMED_MS = 5 * 60_000

export interface WorkItemBot {
  id: string
  owner: string
  /** 主人的显示名（没设过 = 编号）。 */
  ownerName: string
  /** 注册表里的角色 key（例如 backend）。 */
  role: string
  /** 客户端类型（ds-bot | claude-code | codex | other），卡片上标出来；不给 = 不显示。 */
  clientKind?: string
  /** 此刻是否在线（和 bot 名录同一口径，仅用于卡上显示）。持有租约的 bot 一定在线。 */
  online: boolean
  lastSeenAt: string | null
  /** 被紧急停止时的信息（调用方用 pausedIn 算好传入），没停是 null。 */
  paused: { scope: string; reason: string; by: string; at: string } | null
  /** 母舰按不按门铃的两道闸（手动接单、今天的唤醒预算）；调用方算好传入，不给 = 不判。 */
  wake?: { manual: boolean; overBudget: boolean; used: number; limit: number }
}

/** 一条消息的元数据（不含正文）。sender / recipient 是 `bot:x` / `person:x` / `system` / `admin:x` 这样的地址。 */
export interface WorkItemMessage {
  id: string
  sender: string
  recipient: string
  kind: string
  status: string
  attempts: number
  createdAt: string
  answeredAt: string | null
  deadAt: string | null
  /** handoff 消息对应的交接编号（调用方从幂等键里取）；其余消息没有。 */
  handoffId?: string
}

export type ReviewVerdict = 'pass' | 'changes' | 'human'
export type MergeOutcome = 'merged' | 'conflict' | 'blocked' | 'rejected'

/** 需求门禁给看板的事实。 */
export interface ReqGateCardFacts {
  gates: readonly Gate[]
  checks: ReadonlyArray<{ version: number; state: string; verdict: 'clean' | 'problems' | null }>
}

/** 接力仓库的工作项给看板的事实（relay.ts 的 relayFacts 的子集）。 */
export interface RelayCardFacts {
  env: string
  gates: readonly Gate[]
  /** 测试通过、工作项结束的时间；没结束 = null。 */
  endedAt: string | null
}

export interface DeriveInput {
  now: Date
  project: string
  workItem: string
  /** 这个工作项下所有文件的 manifest。 */
  manifests: readonly Manifest[]
  handoffs: readonly Handoff[]
  /** 这个工作项上的消息元数据。 */
  messages: readonly WorkItemMessage[]
  /** review 文件的结论：文件引用 → 结论（调用方读内容算好；至少给最新一份）。 */
  reviewVerdicts?: Readonly<Record<string, ReviewVerdict>>
  /** merge 文件的结果：文件引用 → 结果（所有 merge 文件）。 */
  mergeOutcomes?: Readonly<Record<string, MergeOutcome>>
  /** 接力：这个工作项的仓库启用了接力才给（调用方用 relayFacts 算好）；不给 = 按旧规则派生，看板和以前一样。 */
  relay?: RelayCardFacts
  /** 需求门禁（collab/req-gate.ts）：这个工作项的需求关卡和检查记录；给了才按「检查中 / 有问题 / 等指示人确认」派生带指示人的需求草稿的状态。 */
  reqGate?: ReqGateCardFacts
  /** 来源系统上报的工作项和节点（没有上报过 = 不给）。 */
  report?: { item: ReportItemRow; nodes: readonly ReportNodeRow[] }
  /** 负责人（等人处理时「等谁」；调用方用 ownerOf 算好）。 */
  owner?: string
  /** 人标的「已上线」（relay.live 设置里的）。 */
  live?: { at: string; by: string }
  /** 这个工作项上未重置的熔断。 */
  breakers?: ReadonlyArray<{ openedAt: string }>
  /** 涉及到的 bot（承办人、作者）；查不到的 bot 当作未知（不判离线、不判停止）。 */
  bots?: ReadonlyMap<string, WorkItemBot> | Readonly<Record<string, WorkItemBot>>
  /** 角色换环节（roles.stepOf 的同步版）；不给 = 角色本身就是环节（旧版写死的名字）。 */
  stepOf?: (role: string) => WorkStep | null
  /** 人的显示名；不给 = 编号。 */
  personName?: (id: string) => string
  offlineMs?: number
  unclaimedMs?: number
}

export interface WorkItemStatus {
  kind: WorkStatusKind
  label: string
  reason: string
  since: string | null
  action: { type: 'confirm'; ref: string } | { type: 'gate'; ref: string; id: string; kind: 'merge' | 'deploy' | 'requirement' } | null
  /** 等人做什么（只有 waiting_human 有）：confirm = 确认草稿（有确认按钮）；merge = 下合并命令；route = 开下一棒的交接；gate = 确认接力关卡；human = 接力转人，等人处理。其余状态是 null。 */
  waitingFor: 'confirm' | 'merge' | 'route' | 'pickup' | 'gate' | 'human' | null
}

export interface WorkItemCard {
  workItem: string
  project: string
  title: string
  stage: WorkStage
  status: WorkItemStatus
  assignee: { kind: 'bot' | 'person' | 'service'; id: string; role: string | null; ownerName: string | null; online: boolean | null; clientKind?: string } | null
  participants: Array<{ id: string; kind: 'bot'; roles: WorkStep[] }>
  round: number
  artifacts: Record<'requirement' | 'design' | 'plan' | 'mr' | 'review' | 'merge' | 'deploy' | 'test', string | null>
  /** 接力仓库的工作项才有：现在在接力链路的哪一步（合并部署那一列里据此标出具体哪一步）。 */
  relay: { step: 'dev' | 'review' | 'merge_gate' | 'merge' | 'deploy_gate' | 'deploy' | 'test' | 'human' | 'done'; label: string; env: string; gate: string | null } | null
  handoff: { id: string; state: HandoffState } | null
  startedAt: string | null
  finishedAt: string | null
  updatedAt: string
  manual: boolean
  /** 0.7.0：来源系统上报带来的（没有上报过 = null / 空）。 */
  source: 'auto-fix' | 'wish' | 'team' | null
  kind: 'bug' | 'requirement' | null
  externalId: string | null
  externalUrl: string | null
  adminUrl: string | null
  repo: string | null
  /** 当前上报节点（时间线上最后一条）。 */
  reported: { stage: string; state: string; at: string; note: string | null; by: string } | null
  /** 现在等哪些人处理（等人的状态 → 负责人；接力测试通过后等人标「已上线」）。 */
  waitingOn: string[]
  liveAt: string | null
  liveBy: string | null
}

const TYPE_LABEL: Record<ArtifactType, string> = { requirement: '需求', design: '设计', plan: '方案', mr: 'MR', review: '审核结论', merge: '合并记录', deploy: '部署记录', test: '测试结论', doc: '资料' }
const HUMAN_TYPES = ['requirement', 'design', 'plan'] as const
const CARD_TYPES = ['requirement', 'design', 'plan', 'mr', 'review', 'merge', 'deploy', 'test'] as const
const STATE_LABEL: Record<HandoffState, string> = { new: '新建', routed: '已派发', in_progress: '进行中', needs_review: '待审核', in_review: '审核中', done: '已完成', blocked: '阻塞', failed: '失败', cancelled: '已取消' }
const STATUS_LABEL: Record<string, string> = { pending: '等待领取', claimed: '处理中', acked: '已确认', dead: '死信', expired: '已过期', withdrawn: '已撤回' }

const clip = (text: string, n: number): string => (text.length > n ? `${text.slice(0, n - 1)}…` : text)
const bare = (addr: string): string => addr.replace(/^(bot|person|admin|service):/, '')
const minutesSince = (iso: string, now: Date): number => Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 60_000))
const maxIso = (a: string | null, b: string | null): string | null => (a && b ? (a > b ? a : b) : (a ?? b))
const handoffNo = (h: Handoff): number => Number(/-([0-9]+)$/.exec(h.id)?.[1] ?? 0)
/** 文件状态在卡上的叫法：要人确认的类型，草稿叫「待确认」。 */
/** 机器产出的类型（母舰机器校验、不用人确认）：不叫「草稿」，叫「机器产物」（machine artifact）。 */
export const MACHINE_TYPES = ['mr', 'review', 'merge', 'deploy', 'test'] as const
const statusLabel = (m: Manifest): string => (m.status === 'confirmed' ? '已确认' : m.status === 'superseded' ? '已取代' : (HUMAN_TYPES as readonly string[]).includes(m.type) ? '待确认' : (MACHINE_TYPES as readonly string[]).includes(m.type) ? '机器产物' : '草稿')

const isStep = (v: string | undefined): v is WorkStep => !!v && (STEPS as readonly string[]).includes(v)
const STAGE_ORDER: Record<WorkStage, number> = { intake: 0, requirement: 1, design: 2, dev: 3, review: 4, merge_deploy: 5, test: 6, done: 7, live: 8 }
const STEP_STAGE: Record<WorkStep, WorkStage> = { requirement: 'requirement', design: 'design', dev: 'dev', review: 'review' }
/** merge 不在这里：旧流程里合并记录不改变阶段（合并成功直接算完成），接力的阶段由关卡和交接决定。 */
const TYPE_STAGE: Partial<Record<ArtifactType, WorkStage>> = { requirement: 'requirement', design: 'design', plan: 'dev', mr: 'dev', review: 'review', deploy: 'merge_deploy', test: 'test' }
const RELAY_STEP_STAGE = { dev: 'dev', review: 'review', merge: 'merge_deploy', deploy: 'merge_deploy', test: 'test' } as const
const RELAY_STEP_LABEL = { dev: '返工', review: '审核', merge: '合并', deploy: '部署', test: '测试' } as const

/** 交接担任哪个环节：assignee.role 经 stepOf 换成环节；需要审核的状态一定属于审核环节。 */
function stepOfHandoff(h: Handoff, stepOf: ((role: string) => WorkStep | null) | undefined): WorkStep | null {
  const role = h.assignee.role
  if (!role) return null
  return stepOf ? stepOf(role) : isStep(role) ? role : null
}

/** 一个进行中的交接把卡片放在哪一列：开发环节提交审核后（needs_review / in_review）算测试审核；其余按它担任的环节。 */
function stageOfHandoff(h: Handoff, stepOf: ((role: string) => WorkStep | null) | undefined): WorkStage | undefined {
  if (h.relay) return RELAY_STEP_STAGE[h.relay.step] // 接力引擎开的交接：环节写在交接里
  const step = stepOfHandoff(h, stepOf)
  const inReview = h.state === 'needs_review' || h.state === 'in_review'
  if (step === 'dev' && inReview) return 'review'
  if (step) return STEP_STAGE[step]
  return inReview ? 'review' : undefined
}

const lookup = (bots: DeriveInput['bots'], id: string): WorkItemBot | undefined => (bots instanceof Map ? bots.get(id) : bots ? (bots as Record<string, WorkItemBot>)[id] : undefined)

/** 看板卡片：先按产物 / 交接 / 消息派生（现有规则），再叠上来源系统的上报（只在没有产物和交接时才决定列和状态）和「已上线」。 */
export function deriveWorkItem(raw: DeriveInput): WorkItemCard {
  // 需求门禁的检查交接（reqCheck）是门禁自己的事，不算任何一个环节的活，不进卡片的环节、状态和「谁在做」
  const input = raw.handoffs.some(h => h.reqCheck) ? { ...raw, handoffs: raw.handoffs.filter(h => !h.reqCheck) } : raw
  const report = input.report
  const hasWork = input.manifests.length > 0 || input.handoffs.length > 0
  const base = !hasWork && report ? deriveReported(input, report) : deriveCore(input)
  const item = report?.item
  const reportedNode = report?.nodes.length ? report.nodes[report.nodes.length - 1]! : undefined
  const repoOfFiles = input.manifests.find(m => m.repo)?.repo ?? input.manifests.find(m => m.ref)?.ref?.repo ?? null
  const live = input.live ?? (item?.liveAt ? { at: item.liveAt, by: item.liveBy ?? '' } : undefined)
  const awaitingLive = !!input.relay?.endedAt && !live
  const waiting = base.status.kind === 'waiting_human' || awaitingLive
  const card: WorkItemCard = {
    ...base,
    source: item?.source ?? null,
    kind: item?.kind ?? null,
    externalId: item?.externalId ?? null,
    externalUrl: item?.externalUrl ?? null,
    adminUrl: item?.adminUrl ?? null,
    repo: item?.repo ?? repoOfFiles,
    reported: reportedNode ? { stage: reportedNode.stage, state: reportedNode.state, at: reportedNode.at, note: reportedNode.note, by: reportedNode.by } : null,
    waitingOn: waiting && input.owner ? [input.owner] : [],
    liveAt: live?.at ?? null,
    liveBy: live?.by || null
  }
  if (item && hasWork && item.title && base.title === workItemOf(input)) card.title = clip(item.title, 80)
  if (live) {
    card.stage = 'live'
    card.status = { kind: 'done', label: '已上线', reason: `${live.by || '有人'} 标记已上线`, since: live.at, action: null, waitingFor: null }
    card.waitingOn = []
    card.finishedAt = live.at
    card.updatedAt = maxIso(card.updatedAt, live.at) ?? card.updatedAt
  }
  return card
}

const workItemOf = (input: DeriveInput): string => input.workItem

const REPORT_STAGE_COLUMN: Record<ReportStage, WorkStage> = { intake: 'intake', clarify: 'intake', locate: 'intake', confirm: 'intake', dev: 'dev', verify: 'dev', mr: 'dev', done: 'done', dropped: 'done' }

/** 只有上报、没有产物和交接的工作项：列和状态由当前上报节点（时间线最后一条）决定。接力仓库里 done 只代表来源系统这边结束，不算完成。 */
function deriveReported(input: DeriveInput, report: NonNullable<DeriveInput['report']>): WorkItemCard {
  const { item, nodes } = report
  const cur = nodes[nodes.length - 1]
  const relay = !!input.relay
  const stage: WorkStage = !cur ? 'intake' : cur.stage === 'done' && relay ? 'dev' : (REPORT_STAGE_COLUMN[cur.stage as ReportStage] ?? 'intake')
  const make = (kind: WorkStatusKind, label: string, reason: string, waitingFor: WorkItemStatus['waitingFor'] = null): WorkItemStatus => ({ kind, label: clip(label, 60), reason: clip(reason, 200), since: cur?.at ?? item.createdAt, action: null, waitingFor })
  const stageText = cur ? (STAGE_LABEL[cur.stage as ReportStage] ?? cur.stage) : '接单'
  const note = cur?.note ? `：${cur.note}` : ''
  let status: WorkItemStatus
  if (!cur) status = make('active', '已上报', `${SOURCE_NAME[item.source]}已上报，还没有节点`)
  else if (cur.stage === 'dropped') status = make('cancelled', '放弃', `${SOURCE_NAME[item.source]}放弃了这个工作项${note}`)
  else if (cur.stage === 'done') status = relay ? make('active', '来源系统已完成，等待 MR', `${SOURCE_NAME[item.source]}这边结束了，等它提 MR 后由接力接管${note}`) : make('done', '完成', `${SOURCE_NAME[item.source]}报告完成${note}`)
  else if (cur.state === 'waiting_human') status = make('waiting_human', `${stageText} · 等人`, `${SOURCE_NAME[item.source]}在「${stageText}」等人${note}`, 'human')
  else if (cur.state === 'failed') status = make('failed', `${stageText} · 失败`, `${SOURCE_NAME[item.source]}报告「${stageText}」失败${note}`)
  else status = make('active', `${stageText} · ${REPORT_STATE_LABEL[cur.state as ReportState] ?? cur.state}`, `${SOURCE_NAME[item.source]}报告：${stageText} ${REPORT_STATE_LABEL[cur.state as ReportState] ?? cur.state}${note}`)
  const ended = cur && (cur.stage === 'dropped' || (cur.stage === 'done' && !relay))
  return {
    workItem: input.workItem,
    project: item.project ?? `src-${item.source}`,
    title: clip(item.title, 80),
    stage,
    status,
    assignee: null,
    participants: [],
    round: cur?.round ?? 1,
    artifacts: Object.fromEntries(CARD_TYPES.map(t => [t, null])) as WorkItemCard['artifacts'],
    relay: null,
    handoff: null,
    startedAt: nodes[0]?.at ?? item.createdAt,
    finishedAt: ended ? cur!.at : null,
    updatedAt: maxIso(item.updatedAt, cur?.receivedAt ?? null) ?? item.updatedAt,
    manual: false,
    source: null,
    kind: null,
    externalId: null,
    externalUrl: null,
    adminUrl: null,
    repo: null,
    reported: null,
    waitingOn: [],
    liveAt: null,
    liveBy: null
  }
}

const SOURCE_NAME: Record<string, string> = { 'auto-fix': '自动修复', wish: '许愿机', team: '新团队' }

function deriveCore(input: DeriveInput): WorkItemCard {
  const { now, workItem, project, manifests, messages } = input
  const offlineMs = input.offlineMs ?? OFFLINE_MS
  const unclaimedMs = input.unclaimedMs ?? UNCLAIMED_MS
  const reviewVerdicts = input.reviewVerdicts ?? {}
  const mergeOutcomes = input.mergeOutcomes ?? {}
  const personName = input.personName ?? ((id: string) => id)
  const handoffs = [...input.handoffs].sort((a, b) => handoffNo(a) - handoffNo(b))
  const refOf = (m: Manifest) => formatRef(m.workItem, m.type, m.version)

  // ---------- 文件：每类取最新版本 ----------
  const latest = new Map<ArtifactType, Manifest>()
  for (const m of manifests) {
    const cur = latest.get(m.type)
    if (!cur || m.version > cur.version) latest.set(m.type, m)
  }
  const relay = input.relay
  const mergedMerge = manifests.filter(m => m.type === 'merge' && mergeOutcomes[refOf(m)] === 'merged').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
  // 旧流程合并成功就是完成；接力仓库合并只是中间一步，要测试通过才算完成
  const isMerged = relay ? !!relay.endedAt : !!mergedMerge
  const pendingGate = relay?.gates.filter(g => g.state === 'pending').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]

  // ---------- 交接 ----------
  // 「进行中」= 还没结束也没失败（blocked 算在内）；failed 在状态机里不是终态（可以改派），但在看板上单独算「失败」。
  const open = handoffs.filter(h => h.state !== 'done' && h.state !== 'cancelled' && h.state !== 'failed')
  const latestHandoff = handoffs[handoffs.length - 1]
  const focus = open[open.length - 1] ?? latestHandoff
  const manual = handoffs.some(h => h.history.some(t => t.from !== null && t.by.kind === 'person' && !t.reason.startsWith(AUTO_CLOSE_PREFIX)))

  // ---------- 阶段：以当前还在进行的工作为准 ----------
  // 等人确认的草稿（最新的 requirement / design / plan 是 draft）和「审核已通过、等人下合并命令」，状态规则 3、4 同一份判断，阶段也跟着它们走。
  const drafts = HUMAN_TYPES.map(t => latest.get(t)).filter((m): m is Manifest => !!m && m.status === 'draft').sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const latestReview = latest.get('review')
  const latestMr = latest.get('mr')
  const awaitingMerge = !relay && !!(latestReview && reviewVerdicts[refOf(latestReview)] === 'pass' && !isMerged && !(latestMr && latestMr.createdAt > latestReview.createdAt))
  let stage: WorkStage = 'requirement'
  if (isMerged) stage = 'done'
  else if (drafts[0]) stage = TYPE_STAGE[drafts[0].type] ?? stage
  else if (awaitingMerge) stage = 'review'
  else if (pendingGate) stage = 'merge_deploy'
  else {
    // 最新的、还没结束的交接所在的环节（旧的产出方交接停在 needs_review 不再把卡片抬到审核列）；没有进行中的工作就按文件和交接留下的最靠后环节
    const live = [...open].reverse().map(h => stageOfHandoff(h, input.stepOf)).find(s => !!s)
    if (live) stage = live
    else {
      const bump = (s: WorkStage | undefined) => {
        if (s && STAGE_ORDER[s] > STAGE_ORDER[stage]) stage = s
      }
      for (const m of manifests) bump(TYPE_STAGE[m.type])
      for (const h of handoffs) {
        const step = stepOfHandoff(h, input.stepOf)
        if (step) bump(STEP_STAGE[step])
      }
    }
  }

  // ---------- 参与者 ----------
  const roles = new Map<string, Set<WorkStep>>()
  const join = (id: string, step: WorkStep | null) => {
    const set = roles.get(id) ?? new Set<WorkStep>()
    if (step) set.add(step)
    roles.set(id, set)
  }
  for (const m of manifests) {
    if (m.author.kind !== 'bot') continue
    const s = TYPE_STAGE[m.type]
    join(m.author.id, s && s !== 'done' && isStep(s) ? s : null)
  }
  for (const h of handoffs) if (h.assignee.kind === 'bot') join(h.assignee.id, stepOfHandoff(h, input.stepOf))
  const participants = [...roles.entries()].map(([id, set]) => ({ id, kind: 'bot' as const, roles: STEPS.filter(s => set.has(s)) }))

  // ---------- 承办人 ----------
  const assigneeBot = (h: Handoff | undefined) => (h && h.assignee.kind === 'bot' ? lookup(input.bots, h.assignee.id) : undefined)
  const assignee: WorkItemCard['assignee'] = focus
    ? focus.assignee.kind === 'bot'
      ? (() => {
          const b = assigneeBot(focus)
          return { kind: 'bot' as const, id: focus.assignee.id, role: b?.role ?? focus.assignee.role ?? null, ownerName: b?.ownerName ?? null, online: b ? b.online : null, ...(b?.clientKind ? { clientKind: b.clientKind } : {}) }
        })()
      : focus.assignee.kind === 'service'
        ? { kind: 'service' as const, id: focus.assignee.id.startsWith('role:') ? `${focus.assignee.role ?? focus.assignee.id.slice(5)} 服务` : focus.assignee.id, role: focus.assignee.role ?? null, ownerName: null, online: null }
        : { kind: 'person' as const, id: focus.assignee.id, role: focus.assignee.role ?? null, ownerName: personName(focus.assignee.id), online: null }
    : null
  const assigneeName = focus ? (focus.assignee.kind === 'bot' ? focus.assignee.id : focus.assignee.kind === 'service' ? assignee!.id : personName(focus.assignee.id)) : ''

  // ---------- 时间 ----------
  let startedAt: string | null = null
  let updatedAt = ''
  const touch = (iso: string | undefined | null) => {
    if (!iso) return
    if (!startedAt || iso < startedAt) startedAt = iso
  }
  for (const m of manifests) {
    touch(m.createdAt)
    updatedAt = maxIso(updatedAt || null, m.createdAt) ?? updatedAt
    if (m.confirmedAt) updatedAt = maxIso(updatedAt, m.confirmedAt) ?? updatedAt
  }
  for (const h of handoffs) {
    touch(h.createdAt)
    updatedAt = maxIso(updatedAt || null, h.updatedAt) ?? updatedAt
  }

  const artifacts = Object.fromEntries(CARD_TYPES.map(t => [t, latest.get(t) ? `${refOf(latest.get(t)!)}(${statusLabel(latest.get(t)!)})` : null])) as WorkItemCard['artifacts']

  // ---------- 标题 ----------
  const req = latest.get('requirement')
  const firstLine = (req?.summary ?? '').split('\n').map(l => l.trim()).find(Boolean)
  const title = firstLine ? clip(firstLine, 80) : workItem

  const status = deriveStatus()
  const relayCard = relay ? deriveRelayCard() : null

  return {
    workItem,
    project,
    title,
    stage,
    status,
    assignee,
    participants,
    round: manifests.reduce((n, m) => Math.max(n, m.round), handoffs.reduce((n, h) => Math.max(n, h.round), 1)),
    artifacts,
    relay: relayCard,
    handoff: focus ? { id: focus.id, state: focus.state } : null,
    startedAt,
    finishedAt: relay ? relay.endedAt : (mergedMerge?.createdAt ?? null),
    updatedAt,
    manual,
    source: null,
    kind: null,
    externalId: null,
    externalUrl: null,
    adminUrl: null,
    repo: null,
    reported: null,
    waitingOn: [],
    liveAt: null,
    liveBy: null
  }

  /** 接力仓库的工作项：现在在链路的哪一步（合并部署那一列里标出具体哪一步）。 */
  function deriveRelayCard(): NonNullable<WorkItemCard['relay']> {
    const env = relay!.env
    const make = (step: NonNullable<WorkItemCard['relay']>['step'], label: string, gate: string | null = null) => ({ step, label, env, gate })
    if (relay!.endedAt) return make('done', '测试环境已验收')
    if (pendingGate) return pendingGate.kind === 'merge' ? make('merge_gate', '合并关卡待确认', pendingGate.id) : make('deploy_gate', '部署关卡待确认', pendingGate.id)
    const h = focus && open.includes(focus) ? focus : undefined
    if (!h?.relay) return make('dev', '等待下一棒')
    if (h.assignee.kind === 'person' && h.relay.humanFor) return make('human', `转人处理（${RELAY_STEP_LABEL[h.relay.step]}）`)
    if (h.relay.queued) return make('deploy', `部署 · 排队等 ${env} 环境`)
    const label = h.relay.step === 'dev' ? '退回开发返工' : `${RELAY_STEP_LABEL[h.relay.step]}中`
    return make(h.relay.step, label)
  }

  /** 状态：按方案 3.3 的优先级表，第一个命中的算。 */
  function deriveStatus(): WorkItemStatus {
    const make = (kind: WorkStatusKind, label: string, reason: string, since: string | null, action: WorkItemStatus['action'] = null, waitingFor: WorkItemStatus['waitingFor'] = null): WorkItemStatus => ({ kind, label: clip(label, 60), reason: clip(reason, 200), since, action, waitingFor })

    // 1. 承办 bot 被紧急停止
    for (const h of open) {
      const b = assigneeBot(h)
      if (b?.paused) {
        const scope = b.paused.scope === 'global' ? '全局' : b.paused.scope === 'owner' ? '按人' : '按 bot '
        return make('stuck', `被紧急停止：${clip(b.paused.reason, 30)}`, `${b.id} 被${scope}紧急停止（${b.paused.by}）：${b.paused.reason}`, b.paused.at)
      }
    }
    // 2. 未重置的熔断
    if (input.breakers && input.breakers.length) {
      const since = input.breakers.map(b => b.openedAt).sort()[0]!
      return make('stuck', 'bot 间往来被熔断', `这个工作项上两个 bot 来回消息过多，母舰已暂停它们的往来，要管理员在熔断页重置后才能继续（${input.breakers.length} 处）`, since)
    }
    // 3. 最新的 requirement / design / plan 是草稿
    if (drafts[0]) {
      const m = drafts[0]
      const who = m.author.kind === 'bot' ? m.author.id : personName(m.author.id)
      const rg = m.type === 'requirement' && m.instructor ? input.reqGate : undefined
      if (rg) {
        // 带指示人的需求：先检查，没问题才有关卡等指示人；检查没完、有问题时人还不用确认
        const gate = rg.gates.filter(g => g.kind === 'requirement' && g.state === 'pending' && g.requirementRef === refOf(m)).at(-1)
        if (gate) return make('waiting_human', `需求关卡 ${gate.id} 待确认`, `需求检查已通过，等指示人 ${gate.instructor ?? m.instructor} 确认`, gate.createdAt, { type: 'gate', ref: gate.id, id: gate.id, kind: 'requirement' }, 'gate')
        const check = rg.checks.filter(k => k.version === m.version && k.state !== 'superseded').at(-1)
        if (!check || check.state === 'dispatched') return make('active', '需求检查中', `${who} 提交了需求 v${m.version}，检查员正在检查（检查完才能确认）`, m.createdAt)
        if (check.state === 'reported') return make('clarifying', check.verdict === 'clean' ? '需求关卡被驳回' : '需求检查有问题', check.verdict === 'clean' ? `指示人 ${m.instructor} 驳回了关卡，等产品 bot 按他的意思改后交新版本` : `需求 v${m.version} 的检查有问题，产品 bot 在和指示人 ${m.instructor} 逐条确认，改好会交新版本`, m.createdAt)
        return make('stuck', '需求检查没法进行', `需求 v${m.version} 的检查${check.state === 'no_checker' ? '没有检查员可派' : '没有可检查的正文'}，处理后在后台「重新检查」`, m.createdAt)
      }
      return make('waiting_human', `${TYPE_LABEL[m.type]} v${m.version} 待确认`, `${who} 提交了${TYPE_LABEL[m.type]} v${m.version}，等人确认，确认后交给下一环节`, m.createdAt, { type: 'confirm', ref: refOf(m) }, 'confirm')
    }
    // 3b. 接力：关卡等人确认
    if (pendingGate) {
      if (pendingGate.kind === 'requirement') return make('waiting_human', `需求关卡 ${pendingGate.id} 待确认`, `需求检查已通过，等指示人 ${pendingGate.instructor ?? ''} 确认`, pendingGate.createdAt, { type: 'gate', ref: pendingGate.id, id: pendingGate.id, kind: pendingGate.kind }, 'gate')
      return make('waiting_human', `${pendingGate.kind === 'merge' ? '合并' : '部署'}关卡 ${pendingGate.id} 待确认`, `${pendingGate.kind === 'merge' ? `审核已通过，等人确认合并到 ${pendingGate.testBranch ?? '测试分支'}` : `已合并，等人确认部署到 ${pendingGate.env ?? '测试'} 环境`}（提交 ${pendingGate.sha.slice(0, 8)}）`, pendingGate.createdAt, { type: 'gate', ref: pendingGate.id, id: pendingGate.id, kind: pendingGate.kind }, 'gate')
    }
    // 3c. 接力：转人处理（超过轮数、驳回、合并不了……）
    const humanHandoff = [...open].reverse().find(h => h.relay?.humanFor && h.assignee.kind === 'person')
    if (humanHandoff) return make('waiting_human', `等人处理：${clip(humanHandoff.relay!.humanFor!, 40)}`, `接力停在「${RELAY_STEP_LABEL[humanHandoff.relay!.step]}」：${humanHandoff.relay!.humanFor}`, humanHandoff.updatedAt, null, 'human')
    // 4. 最新 review 通过且还没有合并
    if (awaitingMerge && latestReview) {
      return make('waiting_human', '审核已通过，等人下合并命令', `${refOf(latestReview)} 的结论是通过，合并命令只能由人下`, latestReview.createdAt, null, 'merge')
    }
    // 5. 发给这个工作项的 ask 还没被回答
    const asks = messages.filter(m => m.kind === 'ask' && !m.answeredAt && ['pending', 'claimed', 'acked'].includes(m.status)).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    if (asks[0]) {
      const a = asks[0]
      const mins = minutesSince(a.createdAt, now)
      return make('clarifying', `${bare(a.sender)} 问了 ${bare(a.recipient)}，已等 ${mins} 分钟`, `${bare(a.sender)} 向 ${bare(a.recipient)} 提了问题还没得到回答，已等 ${mins} 分钟；问询到期没回答会转给提问 bot 的主人`, a.createdAt)
    }
    // 5b. 接力：服务参与方的交接久久没人领取
    for (const h of open) {
      if (h.assignee.kind !== 'service' || h.state !== 'routed') continue
      if (now.getTime() - Date.parse(h.updatedAt) > unclaimedMs) return make('stuck', `${RELAY_STEP_LABEL[h.relay?.step ?? 'merge']}服务没有领取`, `交接 ${h.id} 已派给${h.relay ? RELAY_STEP_LABEL[h.relay.step] : ''}服务 ${minutesSince(h.updatedAt, now)} 分钟，还没有服务领取（服务没在线？）`, h.updatedAt)
    }
    // 6. 进行中的交接阻塞（blocked）。failed 不在这里：看第 12 条
    const blocked = open.filter(h => h.state === 'blocked')
    if (blocked.length) {
      const h = blocked[blocked.length - 1]!
      const last = h.history[h.history.length - 1]
      return make('stuck', `交接 ${h.id} 阻塞`, last?.reason ?? '交接阻塞', last?.at ?? h.updatedAt)
    }
    // 7. 死信消息
    const dead = messages.filter(m => m.status === 'dead').sort((a, b) => (b.deadAt ?? b.createdAt).localeCompare(a.deadAt ?? a.createdAt))
    if (dead[0]) return make('stuck', '消息投递失败', `${bare(dead[0].sender)} → ${bare(dead[0].recipient)} 的 ${dead[0].kind} 消息投递失败，可在死信页重投`, dead[0].deadAt ?? dead[0].createdAt)
    // 8. 消息没被领取，或承办 bot 离线
    for (const h of open) {
      if (h.assignee.kind !== 'bot') continue
      if (h.state === 'routed') {
        const msg = messages.find(m => m.kind === 'handoff' && m.handoffId === h.id && m.status === 'pending')
        const wake = lookup(input.bots, h.assignee.id)?.wake
        if (msg && wake?.manual) return make('waiting_human', '等主人手动接单', `${h.assignee.id} 设成了手动接单，母舰没有唤醒它；交接 ${h.id} 留在它的收件箱里，等主人（${lookup(input.bots, h.assignee.id)!.ownerName}）决定要不要让它接`, msg.createdAt, null, 'pickup')
        if (msg && wake?.overBudget) return make('stuck', '超出今日唤醒预算', `${h.assignee.id} 今天已被唤醒 ${wake.used} 次，达到上限 ${wake.limit}，母舰今天不再按门铃；交接 ${h.id} 的消息留着，明天自动恢复（管理员也可以调高它的上限）`, msg.createdAt)
        if (msg && now.getTime() - Date.parse(msg.createdAt) > unclaimedMs) {
          return make('stuck', `${h.assignee.id} 没有领取交接消息`, `交接 ${h.id} 的消息已发出 ${minutesSince(msg.createdAt, now)} 分钟，${h.assignee.id} 还没领取`, msg.createdAt)
        }
      }
      if (h.state === 'routed' || h.state === 'in_progress') {
        const b = lookup(input.bots, h.assignee.id)
        if (b && !b.online) {
          const gone = b.lastSeenAt ? now.getTime() - Date.parse(b.lastSeenAt) : Infinity
          if (gone > offlineMs) {
            return make('stuck', `${b.id} 离线`, b.lastSeenAt ? `${b.id} 已离线 ${minutesSince(b.lastSeenAt, now)} 分钟（交接 ${h.id}）` : `${b.id} 还没连上过母舰（交接 ${h.id}）`, b.lastSeenAt ?? h.updatedAt)
          }
        }
      }
    }
    // 9. 有进行中的交接
    if (focus?.relay?.queued && open.includes(focus)) return make('active', `部署 · 排队等 ${relay?.env ?? '测试'} 环境`, `交接 ${focus.id} 在排队：测试环境同一时间只部署测试一个工作项，轮到它会自动开始`, focus.updatedAt)
    if (focus && open.length) return make('active', `${assigneeName} · ${STATE_LABEL[focus.state]}`, `交接 ${focus.id}（第 ${focus.round} 轮）派给 ${focus.assignee.kind}:${focus.assignee.id}，当前 ${STATE_LABEL[focus.state]}`, focus.updatedAt)
    // 10. 已合并（接力仓库：测试通过才算完成）
    if (relay?.endedAt) return make('done', '测试环境已验收', '端到端测试通过，负责人已收到通知；上线由人按现有流程做', relay.endedAt)
    if (!relay && mergedMerge) return make('done', '已合并', `${refOf(mergedMerge)} 记录了合并`, mergedMerge.createdAt)
    // 11. 最新交接已取消
    if (latestHandoff?.state === 'cancelled') {
      const last = latestHandoff.history[latestHandoff.history.length - 1]
      return make('cancelled', '已取消', last?.reason ?? '交接已取消', last?.at ?? latestHandoff.updatedAt)
    }
    // 12. 最新交接失败（没有后续交接）
    if (latestHandoff?.state === 'failed') {
      const last = latestHandoff.history[latestHandoff.history.length - 1]
      return make('failed', '失败', last?.reason ?? '交接失败', last?.at ?? latestHandoff.updatedAt)
    }
    // 没有进行中的交接、也没有结束状态：已确认 / 已提交的文件还没交给下一环节（自动开棒关着，或规则表没有可派的）
    return make('waiting_human', '等人开下一棒', '没有进行中的交接，已确认的文件还没交给下一环节，要人开交接（配置 autoRoute 打开后母舰会自动开）', updatedAt || null, null, 'route')
  }
}

// ---------- 读内容里的结论（调用方在 deriveWorkItem 之前做） ----------

/** 读最新 review 的结论和所有 merge 的结果；内容读不出来 / 格式不对就当没有（卡片上不判这一项）。 */
export async function readContentFacts(store: Pick<ArtifactStore, 'content'>, manifests: readonly Manifest[]): Promise<{ reviewVerdicts: Record<string, ReviewVerdict>; mergeOutcomes: Record<string, MergeOutcome> }> {
  const reviewVerdicts: Record<string, ReviewVerdict> = {}
  const mergeOutcomes: Record<string, MergeOutcome> = {}
  const latestReview = manifests.filter(m => m.type === 'review' && !m.link).sort((a, b) => b.version - a.version)[0]
  if (latestReview) {
    try {
      const parsed = ReviewContentSchema.safeParse(JSON.parse(await store.content(latestReview)))
      if (parsed.success) reviewVerdicts[formatRef(latestReview.workItem, 'review', latestReview.version)] = parsed.data.verdict
    } catch {
      // 读不出来就不判
    }
  }
  for (const m of manifests) {
    if (m.type !== 'merge' || m.link) continue
    try {
      const parsed = MergeContentSchema.safeParse(JSON.parse(await store.content(m)))
      if (parsed.success) mergeOutcomes[formatRef(m.workItem, 'merge', m.version)] = parsed.data.outcome
    } catch {
      // 同上
    }
  }
  return { reviewVerdicts, mergeOutcomes }
}

// ---------- 时间线 ----------

export interface TimelineEntry {
  at: string
  kind: string
  actor: { kind: 'bot' | 'person' | 'service' | 'system'; id: string }
  summary: string
  ref?: string
}

/** 接力引擎写的审计：时间线上的说法（relay.notify 的正文是给人的通知，relay.route 是每次路由的结果，都带 workItem）。 */
const RELAY_TEXT: Record<string, string> = {
  'relay.gate.open': '接力：开关卡',
  'relay.gate.approve': '接力：关卡已确认',
  'relay.gate.reject': '接力：关卡被驳回，转人',
  'relay.gate.superseded': '接力：关卡因新提交作废',
  'relay.invalidate': '接力：新提交到来，旧提交的结论、关卡、交接作废',
  'relay.stale.denied': '接力：拒绝针对旧提交的结论',
  'relay.rework': '接力：退回开发',
  'relay.human': '接力：转人',
  'relay.done': '接力：测试环境已验收，工作项结束',
  'relay.env.queued': '接力：测试环境被占用，部署排队',
  'relay.env.promote': '接力：轮到排队的部署',
  'relay.timeout': '接力：环节超时',
  'relay.failed': '接力：引擎出错'
}

const TIMELINE_AUDIT = new Set([...Object.keys(RELAY_TEXT), 'artifact.put', 'artifact.confirm', 'artifact.supersede', 'handoff.create', 'handoff.transition', 'route.decision', 'breaker.open', 'route.auto', 'route.auto.skipped', 'route.auto.failed', 'route.auto.closed', 'route.auto.close.failed', 'wake.reported'])

/** 客户端上报的唤醒结果（POST /v1/me/wakes）在时间线上的说法。 */
const WAKE_LABEL: Record<string, string> = { started: '开始处理', done: '处理完成', failed: '处理失败', waiting_approval: '等待批准', idle: '没有可做的事' }

function actorOfAddr(addr: string): TimelineEntry['actor'] {
  const m = /^(bot|person|service):(.+)$/.exec(addr)
  if (m) return { kind: m[1] as 'bot' | 'person' | 'service', id: m[2]! }
  const admin = /^admin:(.+)$/.exec(addr)
  if (admin) return { kind: 'person', id: admin[1]! }
  return { kind: 'system', id: 'system' }
}

function refParts(ref: unknown): { type: ArtifactType; version: number } | undefined {
  const m = /\/([a-z]+)@v([0-9]+)$/.exec(String(ref ?? ''))
  return m ? { type: m[1] as ArtifactType, version: Number(m[2]) } : undefined
}
const refText = (ref: unknown): string => {
  const p = refParts(ref)
  return p ? `${TYPE_LABEL[p.type] ?? p.type} v${p.version}` : String(ref ?? '')
}
const addrText = (a: unknown): string => {
  const t = a as { kind?: string; id?: string } | null | undefined
  return t && t.kind && t.id ? `${t.kind}:${t.id}` : '?'
}

/**
 * 时间线：审计里和这个工作项有关的事 + 这个工作项的消息元数据，从旧到新。
 * 只有元数据（类型、版本、状态、收发双方、交接转换理由、规则表给的理由），没有文件或消息的正文。
 */
export function buildTimeline(input: { workItem: string; handoffIds: ReadonlySet<string>; audit: readonly AuditEntry[]; messages: readonly WorkItemMessage[]; report?: { item: ReportItemRow; nodes: readonly ReportNodeRow[] } }): TimelineEntry[] {
  const { workItem, handoffIds } = input
  const out: TimelineEntry[] = []
  const prefix = `${workItem}/`
  for (const e of input.audit) {
    if (!TIMELINE_AUDIT.has(e.kind)) continue
    const actor = { kind: e.actor.kind, id: e.actor.id }
    const add = (summary: string, ref?: string) => out.push({ at: e.at, kind: e.kind, actor, summary: clip(summary, 200), ...(ref ? { ref } : {}) })
    switch (e.kind) {
      case 'artifact.put':
        if (String(e.ref ?? '').startsWith(prefix)) add(`提交了${refText(e.ref)}`, String(e.ref))
        break
      case 'artifact.confirm':
        if (String(e.ref ?? '').startsWith(prefix)) add(`确认了${refText(e.ref)}`, String(e.ref))
        break
      case 'artifact.supersede':
        if (String(e.ref ?? '').startsWith(prefix)) add(`${refText(e.ref)} 被 ${refText(e.supersededBy ?? e.supersededByRef)} 取代${typeof e.reason === 'string' && e.reason ? `（${e.reason}）` : ''}`, String(e.ref))
        break
      case 'handoff.create':
        if (handoffIds.has(String(e.handoffId))) add(`创建交接，派给 ${addrText(e.assignee)}（第 ${String(e.round ?? 1)} 轮）`, String(e.handoffId))
        break
      case 'handoff.transition':
        if (handoffIds.has(String(e.handoffId))) add(`${String(e.from ?? '新建')} → ${String(e.to)}：${String(e.reason ?? '')}`, String(e.handoffId))
        break
      case 'route.decision': {
        const d = e.decision as { workItem?: string; reason?: string; source?: string } | undefined
        if (d?.workItem === workItem) add(String(d.reason ?? '路由决策'), d.source)
        break
      }
      case 'wake.reported': {
        const items = Array.isArray(e.workItems) ? e.workItems : e.workItem ? [e.workItem] : []
        if (items.includes(workItem)) add(`${WAKE_LABEL[String(e.event)] ?? String(e.event)}${typeof e.detail === 'string' && e.detail ? `：${e.detail}` : ''}`, typeof e.handoffId === 'string' ? e.handoffId : undefined)
        break
      }
      case 'breaker.open':
        if (e.workItem === workItem) add(`熔断：${String(e.pairKey ?? '')} 在这个工作项上互发了 ${String(e.messages ?? '?')} 条消息`)
        break
      default:
        if (e.workItem === workItem && RELAY_TEXT[e.kind]) {
          const ref = typeof e.gateId === 'string' ? e.gateId : typeof e.handoffId === 'string' ? e.handoffId : undefined
          const why = typeof e.reason === 'string' && e.reason ? e.reason : Array.isArray(e.invalidated) ? `${e.invalidated.length} 项` : ''
          add(`${RELAY_TEXT[e.kind]}${why ? `（${why}）` : ''}`, ref)
        } else if (e.workItem === workItem) {
          const ref = (e.kind === 'route.auto' || e.kind === 'route.auto.closed') && typeof e.handoffId === 'string' ? e.handoffId : typeof e.ref === 'string' ? e.ref : undefined // 开成了：点到新交接；跳过 / 失败：点到触发它的文件
          const text = ({ 'route.auto': '自动开交接', 'route.auto.skipped': '自动开交接：跳过', 'route.auto.closed': '确认后自动结案产出方的交接', 'route.auto.close.failed': '确认后结案产出方的交接：失败' } as Record<string, string>)[e.kind] ?? '自动开交接：失败'
          add(`${text}${typeof e.reason === 'string' && e.reason ? `（${e.reason}）` : ''}`, ref)
        }
    }
  }
  if (input.report) {
    const src = SOURCE_NAME[input.report.item.source] ?? input.report.item.source
    for (const n of input.report.nodes) {
      const stage = STAGE_LABEL[n.stage as ReportStage] ?? n.stage
      const state = REPORT_STATE_LABEL[n.state as ReportState] ?? n.state
      out.push({ at: n.at, kind: 'report', actor: { kind: 'service', id: n.by }, summary: clip(`${src} · ${stage} · ${state}${n.round > 1 ? `（第 ${n.round} 轮）` : ''}${n.note ? ` · ${n.note}` : ''}`, 200) })
    }
    if (input.report.item.liveAt) out.push({ at: input.report.item.liveAt, kind: 'live', actor: { kind: 'person', id: input.report.item.liveBy ?? 'unknown' }, summary: '标记已上线' })
  }
  for (const m of input.messages) {
    if (m.kind === 'broadcast') continue
    out.push({ at: m.createdAt, kind: 'message', actor: actorOfAddr(m.sender), summary: `${m.kind} 消息 ${bare(m.sender)} → ${bare(m.recipient)}（${STATUS_LABEL[m.status] ?? m.status}，领取 ${m.attempts} 次）`, ref: m.id })
    if (m.status === 'dead' && m.deadAt) out.push({ at: m.deadAt, kind: 'message', actor: { kind: 'system', id: 'system' }, summary: `${m.kind} 消息 ${bare(m.sender)} → ${bare(m.recipient)} 投递失败（死信）`, ref: m.id })
  }
  return out.sort((a, b) => a.at.localeCompare(b.at))
}
