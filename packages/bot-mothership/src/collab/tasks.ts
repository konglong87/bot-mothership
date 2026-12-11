import type { DatabaseSync } from 'node:sqlite'
import type { Collab } from './collab.ts'
import { pickAssignee } from './router.ts'
import type { PoolBot, Pools } from './router.ts'
import { buildPlan } from './templates.ts'
import type { FlowTemplate, PlanStep, PlanStepInput } from './templates.ts'
import { CollabError, HUMAN_DECIDED_TYPES, SAFE_ID, formatRef } from './types.ts'
import type { Ctx, Handoff, Manifest, Role } from './types.ts'

/**
 * 任务树（总管 bot 用）：父任务 = 一件事（一个需求、一个 Bug、一次调研），有组长（lead bot）；
 * 子任务 = 流程模板里的一步（perRepo 的按仓库各一个）。子任务的编号就是工作项编号（T-0001.1），
 * 它下面的说明文件、产物和交接都用这个编号，所以子任务自然出现在现有看板上；父任务也有自己的工作项，说明文件的摘要里写进度。
 *
 * 母舰不调模型：选模板、拆计划是总管 bot 的事；这里管任务树、关卡、派发、事件汇总。
 * 数据在 SQLite（tasks、task_events，迁移见 MIGRATION_1_0_SQL_L4）；说明文件、产物、交接走协作层（文件）。
 */

/** 任务的说明文件、产物和交接都放在这个项目下。 */
export const TASK_PROJECT = 'tasks'

/** 新角色 lead（总管）的种子：不参与协作路由（step 空），必须由托管（hosted）bot 担任（见 task-tools.ts 的 isLeadBot）。 */
export const MIGRATION_1_0_SQL_L4 = `
  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    parent_id TEXT,
    title TEXT NOT NULL,
    template TEXT,
    lead_bot TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('planning','awaiting_confirm','running','done','failed','cancelled')),
    repo TEXT,
    plan_json TEXT,
    brief_md TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_tasks_parent ON tasks (parent_id);
  CREATE INDEX idx_tasks_state ON tasks (state, updated_at);
  CREATE TABLE task_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    data_json TEXT NOT NULL DEFAULT '{}',
    at TEXT NOT NULL,
    seen_by_lead INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX idx_task_events_task ON task_events (task_id, seen_by_lead, id);
  INSERT OR IGNORE INTO roles (key, label, description, step) VALUES ('lead', '总管', '接人的需求、选流程模板、拆计划、汇总进度；必须是托管 bot，不参与协作路由', NULL);
`

// ---------- 状态机 ----------

export const TASK_STATES = ['planning', 'awaiting_confirm', 'running', 'done', 'failed', 'cancelled'] as const
export type TaskState = (typeof TASK_STATES)[number]

/** planning → awaiting_confirm → running → done | failed | cancelled；驳回计划回到 planning；任何没结束的都能取消。 */
export const TASK_TRANSITIONS: Record<TaskState, readonly TaskState[]> = {
  planning: ['awaiting_confirm', 'cancelled'],
  awaiting_confirm: ['running', 'planning', 'cancelled'],
  running: ['done', 'failed', 'cancelled'],
  done: [],
  failed: [],
  cancelled: []
}
export const canTaskTransition = (from: TaskState, to: TaskState): boolean => TASK_TRANSITIONS[from].includes(to)
const assertTransition = (from: TaskState, to: TaskState): void => {
  if (!canTaskTransition(from, to)) throw new CollabError('ILLEGAL_TRANSITION', `任务不能从 ${from} 转到 ${to}${TASK_TRANSITIONS[from].length ? `（可转：${TASK_TRANSITIONS[from].join('、')}）` : '（已是终态）'}`)
}

// ---------- 类型 ----------

/** 父任务的 plan_json 带 template / repos / summary / steps；子任务的带 step（它对应的展开步骤）、afterIds（要等的子任务编号）和运行时标记。 */
export interface TaskPlan {
  template?: string
  repos?: string[]
  summary?: string
  steps?: PlanStep[]
  step?: PlanStep
  afterIds?: string[]
  waitingGate?: boolean
  stuck?: boolean
}

export interface Task {
  id: string
  parentId: string | null
  title: string
  template: string | null
  leadBot: string
  state: TaskState
  repo: string | null
  plan: TaskPlan | null
  brief: string
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface TaskEvent {
  id: number
  taskId: string
  kind: string
  data: Record<string, unknown>
  at: string
  seen: boolean
}

export const EVENT_LABEL: Record<string, string> = {
  child_done: '子任务完成',
  child_failed: '子任务失败',
  child_stuck: '子任务卡住',
  gate_waiting: '等人确认',
  ask: '有人提问',
  plan_rejected: '计划被驳回',
  all_done: '全部完成',
  new_task: '新任务',
  dispatch_failed: '派发失败'
}

/** 一个角色里的候选 bot（母舰按注册表现读：在线、是否托管、能不能自动派）。 */
export type Candidate = Pick<PoolBot, 'id' | 'online' | 'hosted'> & Partial<Pick<PoolBot, 'blocked'>>

/** 挑仓库：用团队记忆范围给仓库加的「端」标签（backend / web / app）挑；标签还没有的时候，先返回接力设置里开了接力的仓库。 */
export interface RepoCatalog {
  reposForTags(tags: readonly string[]): Promise<string[]>
}
export const staticRepos = (repos: readonly string[]): RepoCatalog => ({ reposForTags: async () => [...repos] })
/** 接力设置（RelaySettings.view()）里开了接力的仓库；标签先忽略。 */
export function reposFromRelaySettings(settings: { view(): Promise<{ repos: ReadonlyArray<{ repo: string; enabled: boolean }> }> }): RepoCatalog {
  return { reposForTags: async () => (await settings.view()).repos.filter(r => r.enabled).map(r => r.repo) }
}

export interface TaskDeps {
  /** 母舰的 SQLite 连接（同一个文件）。 */
  db: DatabaseSync
  collab: Collab
  now: () => Date
  /** 某个角色现在能派的 bot（注册表现读）；负载和轮流由这里算。 */
  candidates(role: string): Promise<Candidate[]>
  /** 给 bot 或人发一条站内通知（单向，不能引发新工作）。 */
  notify(to: { kind: 'bot' | 'person'; id: string }, text: string, workItem: string): Promise<void>
  repos: RepoCatalog
  /** 现在生效的模板（内置 + 后台覆盖）。 */
  templates(): Promise<FlowTemplate[]>
  /** 交接派出去这么久没动静算「卡住」（分钟，默认 30）。 */
  stuckMinutes?: number
}

export const BELL_WINDOW_MS = 30_000
export const BRIEF_MAX_BYTES = 8192
const ROUTER: Ctx = { actor: { kind: 'bot', id: 'router' } }

interface TaskRow {
  id: string
  parent_id: string | null
  title: string
  template: string | null
  lead_bot: string
  state: string
  repo: string | null
  plan_json: string | null
  brief_md: string
  created_by: string
  created_at: string
  updated_at: string
}
const taskOf = (r: TaskRow): Task => ({ id: r.id, parentId: r.parent_id, title: r.title, template: r.template, leadBot: r.lead_bot, state: r.state as TaskState, repo: r.repo, plan: r.plan_json ? (JSON.parse(r.plan_json) as TaskPlan) : null, brief: r.brief_md, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at })
interface EventRow {
  id: number
  task_id: string
  kind: string
  data_json: string
  at: string
  seen_by_lead: number
}
const eventOf = (r: EventRow): TaskEvent => ({ id: r.id, taskId: r.task_id, kind: r.kind, data: JSON.parse(r.data_json) as Record<string, unknown>, at: r.at, seen: r.seen_by_lead === 1 })

const bad = (code: string, message: string) => new CollabError(code, message)
const ACTIVE_HANDOFF = ['new', 'routed', 'in_progress', 'needs_review', 'in_review', 'blocked'] as const
const isHuman = (t: string) => (HUMAN_DECIDED_TYPES as readonly string[]).includes(t)

export interface ChildView {
  id: string
  title: string
  state: TaskState
  repo: string | null
  stepKey: string | null
  role: string | null
  artifact: string | null
  gate: 'human' | 'auto' | null
  waitingGate: boolean
  stuck: boolean
  after: string[]
  handoff: { id: string; state: string; assignee: string } | null
  artifactRef: string | null
}

export class TaskService {
  private readonly d: TaskDeps
  private chain: Promise<unknown> = Promise.resolve()
  /** 门铃：每个任务已经响到哪个事件（重启后没看过的事件会再响一次，无妨）。 */
  private readonly rung = new Map<string, number>()

  constructor(deps: TaskDeps) {
    this.d = deps
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(work, work)
    this.chain = run.catch(() => undefined)
    return run
  }

  private iso(): string {
    return this.d.now().toISOString()
  }

  // ---------- 读 ----------

  async get(id: string): Promise<Task | undefined> {
    const r = this.d.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined
    return r ? taskOf(r) : undefined
  }

  private async must(id: string): Promise<Task> {
    const t = await this.get(id)
    if (!t) throw bad('TASK_NOT_FOUND', `找不到任务：${id}`)
    return t
  }

  private async own(lead: string, id: string): Promise<Task> {
    const t = await this.must(id)
    if (t.parentId) throw bad('NOT_A_PARENT', `${id} 是子任务，请用它的父任务编号 ${t.parentId}`)
    if (t.leadBot !== lead) throw bad('NOT_YOUR_TASK', `任务 ${id} 的组长是 ${t.leadBot}，不是你`)
    return t
  }

  async children(parentId: string): Promise<Task[]> {
    return (this.d.db.prepare('SELECT * FROM tasks WHERE parent_id = ? ORDER BY rowid').all(parentId) as unknown as TaskRow[]).map(taskOf)
  }

  /** 父任务列表（新的在前）。 */
  async list(filter: { state?: TaskState; lead?: string } = {}): Promise<Task[]> {
    const where = ['parent_id IS NULL']
    const args: string[] = []
    if (filter.state) (where.push('state = ?'), args.push(filter.state))
    if (filter.lead) (where.push('lead_bot = ?'), args.push(filter.lead))
    return (this.d.db.prepare(`SELECT * FROM tasks WHERE ${where.join(' AND ')} ORDER BY rowid DESC`).all(...args) as unknown as TaskRow[]).map(taskOf)
  }

  async progress(parentId: string): Promise<{ done: number; total: number; label: string }> {
    const kids = await this.children(parentId)
    const done = kids.filter(k => k.state === 'done').length
    return { done, total: kids.length, label: `${done} / ${kids.length} 个子任务完成` }
  }

  /** 干活的 bot 发的 ask 默认交给组长：子任务（或父任务）的组长；不是任务就没有。 */
  async leadFor(workItem: string): Promise<string | undefined> {
    return (await this.get(workItem))?.leadBot
  }

  /** ask 的收件人：不写、或写 lead / role:lead = 这个工作项的组长；点名问别人不拦。 */
  async resolveAskTarget(workItem: string, to: string | undefined): Promise<string> {
    if (to !== undefined && to !== 'lead' && to !== 'role:lead') return to
    const lead = await this.leadFor(workItem)
    if (!lead) throw bad('NO_LEAD', `工作项 ${workItem} 不属于任何任务，没有组长可问`)
    return lead
  }

  // ---------- 事件 ----------

  private addEvent(taskId: string, kind: string, data: Record<string, unknown> = {}, seen = false): void {
    this.d.db.prepare('INSERT INTO task_events (task_id, kind, data_json, at, seen_by_lead) VALUES (?, ?, ?, ?, ?)').run(taskId, kind, JSON.stringify(data), this.iso(), seen ? 1 : 0)
  }

  private events(taskId: string, onlyUnseen: boolean, limit = 200): TaskEvent[] {
    const rows = this.d.db.prepare(`SELECT * FROM task_events WHERE task_id = ? ${onlyUnseen ? 'AND seen_by_lead = 0' : ''} ORDER BY id DESC LIMIT ?`).all(taskId, limit) as unknown as EventRow[]
    return rows.map(eventOf).reverse()
  }

  /** 工作项（子任务或父任务）上有人问问题：记一条事件，让组长的门铃带上它。只记谁问的、哪个子任务、消息编号，不记正文。 */
  async recordAsk(input: { workItem: string; from: string; messageId: string }): Promise<boolean> {
    const t = await this.get(input.workItem)
    if (!t) return false
    this.addEvent(t.parentId ?? t.id, 'ask', { child: t.id, from: input.from, messageId: input.messageId })
    return true
  }

  /** 门铃：同一个任务 30 秒内的事件合成一条 notify 给组长；总管读过（task_get）的、已经响过的不再响。 */
  private async flushBells(): Promise<number> {
    let bells = 0
    const ids = (this.d.db.prepare('SELECT DISTINCT task_id FROM task_events WHERE seen_by_lead = 0').all() as Array<{ task_id: string }>).map(r => r.task_id)
    for (const id of ids) {
      const task = await this.get(id)
      if (!task) continue
      const after = this.rung.get(id) ?? 0
      const fresh = this.events(id, true).filter(e => e.id > after)
      if (fresh.length === 0) continue
      if (this.d.now().getTime() - Date.parse(fresh[0]!.at) < BELL_WINDOW_MS) continue
      const counts = new Map<string, number>()
      for (const e of fresh) counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1)
      const parts = [...counts].map(([k, n]) => `${EVENT_LABEL[k] ?? k}${n > 1 ? ` ×${n}` : ''}`).join('、')
      this.rung.set(id, fresh.at(-1)!.id)
      await this.d.notify({ kind: 'bot', id: task.leadBot }, `任务 ${id}「${task.title}」有 ${fresh.length} 条新事件（${parts}）。请先用 task_get（taskId = ${id}）读简报和新事件，再处理。`, id)
      bells += 1
    }
    return bells
  }

  // ---------- 总管的操作 ----------

  /** 总管建一个任务（planning）。goal 会写进简报的开头。 */
  async create(input: { title: string; goal?: string; template?: string; lead: string; createdBy: string }): Promise<Task> {
    return this.serial(async () => {
      const title = input.title.trim()
      if (!title || [...title].length > 120) throw bad('BAD_INPUT', 'title 要是 1～120 个字')
      if (!SAFE_ID.test(input.lead)) throw bad('BAD_INPUT', 'lead 要是 bot 的编号')
      const n = Number((this.d.db.prepare("SELECT MAX(CAST(SUBSTR(id, 3) AS INTEGER)) AS n FROM tasks WHERE parent_id IS NULL").get() as { n: number | null }).n ?? 0) + 1
      const id = `T-${String(n).padStart(4, '0')}`
      const at = this.iso()
      const brief = input.goal?.trim() ? `# 目标\n${input.goal.trim()}\n` : ''
      if (Buffer.byteLength(brief, 'utf8') > BRIEF_MAX_BYTES) throw bad('BRIEF_TOO_LARGE', `目标太长（简报最多 ${BRIEF_MAX_BYTES / 1024} KB）`)
      this.d.db.prepare('INSERT INTO tasks (id, parent_id, title, template, lead_bot, state, repo, plan_json, brief_md, created_by, created_at, updated_at) VALUES (?, NULL, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)').run(id, title, input.template ?? null, input.lead, 'planning', brief, input.createdBy, at, at)
      await this.syncParentDoc(id)
      await this.audit('task.create', { actor: { kind: 'bot', id: input.lead } }, { taskId: id, createdBy: input.createdBy })
      return (await this.get(id))!
    })
  }

  /** 总管交计划：按模板检查并展开；通过后等人确认。 */
  async submitPlan(lead: string, input: { taskId: string; template: string; repos: string[]; steps: PlanStepInput[]; summary: string }): Promise<Task> {
    return this.serial(async () => {
      const t = await this.own(lead, input.taskId)
      if (t.state !== 'planning' && t.state !== 'awaiting_confirm') assertTransition(t.state, 'awaiting_confirm')
      const template = (await this.d.templates()).find(x => x.id === input.template)
      if (!template) throw bad('UNKNOWN_TEMPLATE', `没有流程模板 ${input.template}`)
      const steps = buildPlan(template, { repos: input.repos, steps: input.steps, knownRepos: await this.d.repos.reposForTags([]) })
      for (const s of steps) if (s.assignee && !(await this.d.candidates(s.role)).some(c => c.id === s.assignee)) throw bad('BAD_ASSIGNEE', `${s.assignee} 不是「${s.title}」（角色 ${s.role}）现在能派的 bot`)
      const plan: TaskPlan = { template: template.id, repos: [...new Set(input.repos)], summary: input.summary.slice(0, 1000), steps }
      this.d.db.prepare('UPDATE tasks SET plan_json = ?, template = ?, state = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(plan), template.id, 'awaiting_confirm', this.iso(), t.id)
      await this.audit('task.plan.submit', { actor: { kind: 'bot', id: lead } }, { taskId: t.id, template: template.id, steps: steps.length })
      const person = t.createdBy.startsWith('person:') ? t.createdBy.slice(7) : undefined
      if (person) await this.d.notify({ kind: 'person', id: person }, `任务 ${t.id}「${t.title}」的计划等你确认：${template.name}，${steps.length} 个步骤。在后台「任务」页或右侧栏确认或驳回（驳回要写理由）。`, t.id).catch(() => undefined)
      return (await this.get(t.id))!
    })
  }

  async updateBrief(lead: string, id: string, brief: string): Promise<Task> {
    return this.serial(async () => {
      const t = await this.own(lead, id)
      if (Buffer.byteLength(brief, 'utf8') > BRIEF_MAX_BYTES) throw bad('BRIEF_TOO_LARGE', `简报最多 ${BRIEF_MAX_BYTES / 1024} KB（按字节算），收到 ${Buffer.byteLength(brief, 'utf8')} 字节；请精简：只留目标、拆成了什么、现在的状态、没解决的问题`)
      this.d.db.prepare('UPDATE tasks SET brief_md = ?, updated_at = ? WHERE id = ?').run(brief, this.iso(), t.id)
      await this.audit('task.brief.update', { actor: { kind: 'bot', id: lead } }, { taskId: t.id, bytes: Buffer.byteLength(brief, 'utf8') })
      return (await this.get(t.id))!
    })
  }

  /** task_get：任务、子任务、简报、还没看过的事件（读过就标成已看）、可选仓库。 */
  async view(lead: string, id: string): Promise<{ task: Task; children: ChildView[]; progress: { done: number; total: number; label: string }; events: Array<Pick<TaskEvent, 'id' | 'kind' | 'data' | 'at'>>; repos: string[]; templates?: Array<{ id: string; name: string; steps: Array<{ id: string; title: string; role: string; required: boolean; gate: string; perRepo: boolean }> }> }> {
    return this.serial(async () => {
      const task = await this.own(lead, id)
      const unseen = this.events(id, true)
      if (unseen.length) this.d.db.prepare('UPDATE task_events SET seen_by_lead = 1 WHERE task_id = ? AND seen_by_lead = 0').run(id)
      const planning = task.state === 'planning' || task.state === 'awaiting_confirm'
      return {
        task,
        children: await this.childViews(id),
        progress: await this.progress(id),
        events: unseen.map(e => ({ id: e.id, kind: e.kind, data: e.data, at: e.at })),
        repos: await this.d.repos.reposForTags([]),
        ...(planning ? { templates: (await this.d.templates()).map(t => ({ id: t.id, name: t.name, steps: t.steps.map(s => ({ id: s.id, title: s.title, role: s.role, required: s.required, gate: s.gate, perRepo: !!s.perRepo })) })) } : {})
      }
    })
  }

  /** 后台详情：任务、子任务（带交接状态）、全部事件。 */
  async detail(id: string): Promise<{ task: Task; children: ChildView[]; progress: { done: number; total: number; label: string }; events: TaskEvent[] }> {
    const task = await this.must(id)
    return { task, children: await this.childViews(id), progress: await this.progress(id), events: this.events(id, false, 100) }
  }

  private async childViews(parentId: string): Promise<ChildView[]> {
    const out: ChildView[] = []
    for (const k of await this.children(parentId)) {
      const handoff = (await this.d.collab.handoffs.list({ workItem: k.id })).at(-1)
      const m = k.plan?.step ? await this.workerArtifact(k) : undefined
      out.push({
        id: k.id,
        title: k.title,
        state: k.state,
        repo: k.repo,
        stepKey: k.plan?.step?.key ?? null,
        role: k.plan?.step?.role ?? null,
        artifact: k.plan?.step?.artifact ?? null,
        gate: k.plan?.step?.gate ?? null,
        waitingGate: !!k.plan?.waitingGate,
        stuck: !!k.plan?.stuck,
        after: k.plan?.afterIds ?? [],
        handoff: handoff ? { id: handoff.id, state: handoff.state, assignee: `${handoff.assignee.kind}:${handoff.assignee.id}` } : null,
        artifactRef: m ? formatRef(m.workItem, m.type, m.version) : null
      })
    }
    return out
  }

  /** 结束任务。done 要求全部子任务做完；failed / cancelled 把还没结束的子任务和交接一起取消。 */
  async close(lead: string, id: string, outcome: 'done' | 'failed' | 'cancelled', reason: string): Promise<Task> {
    return this.serial(async () => {
      const t = await this.own(lead, id)
      return this.finish(t, outcome, reason, { actor: { kind: 'bot', id: lead } })
    })
  }

  private async finish(t: Task, outcome: 'done' | 'failed' | 'cancelled', reason: string, ctx: Ctx): Promise<Task> {
    if (!reason.trim()) throw bad('REASON_REQUIRED', '要写理由')
    assertTransition(t.state, outcome)
    const kids = await this.children(t.id)
    if (outcome === 'done' && kids.some(k => k.state !== 'done')) throw bad('NOT_ALL_DONE', `还有 ${kids.filter(k => k.state !== 'done').length} 个子任务没做完，不能标成 done；做不下去就用 failed 或 cancelled`)
    if (outcome !== 'done') {
      for (const k of kids) {
        if (k.state === 'done' || k.state === 'failed' || k.state === 'cancelled') continue
        for (const h of await this.d.collab.handoffs.list({ workItem: k.id })) if ((ACTIVE_HANDOFF as readonly string[]).includes(h.state)) await this.d.collab.handoffs.transition(ROUTER, h.id, 'cancelled', `任务 ${t.id} ${outcome === 'failed' ? '失败' : '已取消'}`.slice(0, 200)).catch(() => undefined)
        this.d.db.prepare('UPDATE tasks SET state = ?, updated_at = ? WHERE id = ?').run('cancelled', this.iso(), k.id)
      }
    }
    this.d.db.prepare('UPDATE tasks SET state = ?, updated_at = ? WHERE id = ?').run(outcome, this.iso(), t.id)
    await this.audit('task.close', ctx, { taskId: t.id, outcome, reason: reason.slice(0, 200) })
    await this.syncParentDoc(t.id)
    return (await this.get(t.id))!
  }

  // ---------- 人的操作（后台和右侧栏） ----------

  /** 人确认计划：建全部子任务，按先后派没有依赖的步骤。 */
  async confirm(id: string, by: string): Promise<Task> {
    return this.serial(async () => {
      const t = await this.must(id)
      assertTransition(t.state, 'running')
      if (!t.plan?.steps?.length) throw bad('NO_PLAN', '任务还没有计划')
      const at = this.iso()
      const idOf = new Map<string, string>()
      t.plan.steps.forEach((s, i) => idOf.set(s.key, `${t.id}.${i + 1}`))
      const ins = this.d.db.prepare('INSERT INTO tasks (id, parent_id, title, template, lead_bot, state, repo, plan_json, brief_md, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      for (const s of t.plan.steps) {
        const cp: TaskPlan = { step: s, afterIds: s.after.map(k => idOf.get(k)!) }
        ins.run(idOf.get(s.key)!, t.id, s.title, s.key, t.leadBot, 'planning', s.repo ?? null, JSON.stringify(cp), '', `person:${by}`, at, at)
      }
      this.d.db.prepare('UPDATE tasks SET state = ?, updated_at = ? WHERE id = ?').run('running', at, t.id)
      await this.audit('task.plan.confirm', { actor: { kind: 'person', id: by } }, { taskId: t.id, children: t.plan.steps.length })
      await this.advance(t.id)
      return (await this.get(id))!
    })
  }

  /** 人驳回计划：必须带理由；回到 planning，理由进事件，总管收到门铃后改了重交。 */
  async reject(id: string, by: string, reason: string): Promise<Task> {
    return this.serial(async () => {
      if (!reason?.trim()) throw bad('REASON_REQUIRED', '驳回要写理由')
      const t = await this.must(id)
      assertTransition(t.state, 'planning')
      this.d.db.prepare('UPDATE tasks SET state = ?, updated_at = ? WHERE id = ?').run('planning', this.iso(), id)
      this.addEvent(id, 'plan_rejected', { reason: reason.trim().slice(0, 500), by })
      await this.audit('task.plan.reject', { actor: { kind: 'person', id: by } }, { taskId: id })
      return (await this.get(id))!
    })
  }

  /** 人放行一个人工关卡（产物不是要人确认的类型时用；plan / design 直接确认那份文件就行）。 */
  async confirmGate(childId: string, by: string): Promise<void> {
    return this.serial(async () => {
      const k = await this.must(childId)
      const step = k.plan?.step
      if (!k.parentId || !step || k.state !== 'running' || step.gate !== 'human' || isHuman(step.artifact) || !(await this.workerArtifact(k))) throw bad('NO_GATE', `${childId} 现在没有等人放行的关卡（要是人工关卡、产物类型不用确认、且承办人已经交了产物）`)
      this.addEvent(k.parentId, 'gate_confirmed', { child: childId, by }, true)
      await this.audit('task.gate.confirm', { actor: { kind: 'person', id: by } }, { taskId: k.parentId, child: childId })
      await this.advance(k.parentId)
    })
  }

  // ---------- 推进 ----------

  /** 扫一遍：判断子任务做完 / 失败 / 卡住，放行后面的步骤，更新进度，按门铃规矩通知组长。母舰定时调用（几秒到一分钟一次）。 */
  async tick(): Promise<{ dispatched: string[]; bells: number }> {
    return this.serial(async () => {
      const dispatched: string[] = []
      for (const t of await this.list({ state: 'running' })) dispatched.push(...(await this.advance(t.id)))
      return { dispatched, bells: await this.flushBells() }
    })
  }

  private async workerArtifact(k: Task): Promise<Manifest | undefined> {
    const step = k.plan?.step
    if (!step) return undefined
    const all = await this.d.collab.store.list({ project: TASK_PROJECT, workItem: k.id, type: step.artifact })
    return all.filter(m => m.author.id !== ROUTER.actor.id && (step.artifact !== 'mr' || m.ref)).at(-1)
  }

  private async advance(parentId: string): Promise<string[]> {
    const parent = await this.must(parentId)
    if (parent.state !== 'running') return []
    // 1. 判断在跑的子任务
    for (const k of await this.children(parentId)) if (k.state === 'running') await this.evaluate(parent, k)
    // 2. 放行：after 里的步骤都完成了，才派
    const kids = await this.children(parentId)
    const dispatched: string[] = []
    for (const k of kids) {
      if (k.state !== 'planning') continue
      if (!(k.plan?.afterIds ?? []).every(a => kids.find(x => x.id === a)?.state === 'done')) continue
      try {
        await this.dispatch(parent, k, kids)
        dispatched.push(k.id)
      } catch (error) {
        this.d.db.prepare('UPDATE tasks SET state = ?, updated_at = ? WHERE id = ?').run('failed', this.iso(), k.id)
        this.addEvent(parentId, 'dispatch_failed', { child: k.id, code: (error as { code?: string }).code ?? 'ERROR' })
      }
    }
    // 3. 全部做完 = 父任务完成
    const after = await this.children(parentId)
    if (after.length > 0 && after.every(k => k.state === 'done')) {
      this.d.db.prepare('UPDATE tasks SET state = ?, updated_at = ? WHERE id = ?').run('done', this.iso(), parentId)
      this.addEvent(parentId, 'all_done', { children: after.length })
      await this.audit('task.done', ROUTER, { taskId: parentId })
    }
    await this.syncParentDoc(parentId)
    return dispatched
  }

  private async evaluate(parent: Task, k: Task): Promise<void> {
    const step = k.plan!.step!
    const set = (patch: Partial<TaskPlan>, state?: TaskState) => this.d.db.prepare('UPDATE tasks SET plan_json = ?, state = ?, updated_at = ? WHERE id = ?').run(JSON.stringify({ ...k.plan, ...patch }), state ?? k.state, this.iso(), k.id)
    const m = await this.workerArtifact(k)
    if (m) {
      const confirmedByGate = isHuman(step.artifact) ? m.status === 'confirmed' : this.gateConfirmed(parent.id, k.id)
      if (step.gate === 'auto' || confirmedByGate) {
        set({ waitingGate: false, stuck: false }, 'done')
        this.addEvent(parent.id, 'child_done', { child: k.id, ref: formatRef(m.workItem, m.type, m.version) })
      } else if (!k.plan!.waitingGate) {
        set({ waitingGate: true })
        this.addEvent(parent.id, 'gate_waiting', { child: k.id, ref: formatRef(m.workItem, m.type, m.version) })
      }
      return
    }
    const hs = await this.d.collab.handoffs.list({ workItem: k.id })
    const last = hs.at(-1)
    if (!last) return
    if (last.state === 'failed') {
      set({ stuck: false }, 'failed')
      this.addEvent(parent.id, 'child_failed', { child: k.id, handoff: last.id })
      return
    }
    if (hs.every(h => h.state === 'cancelled')) {
      set({ stuck: false }, 'cancelled')
      return
    }
    const idle = this.d.now().getTime() - Date.parse(last.updatedAt)
    const limit = (this.d.stuckMinutes ?? 30) * 60_000
    if (idle >= limit && !k.plan!.stuck) {
      set({ stuck: true })
      this.addEvent(parent.id, 'child_stuck', { child: k.id, handoff: last.id, minutes: Math.floor(idle / 60_000) })
    } else if (idle < limit && k.plan!.stuck) set({ stuck: false })
  }

  private gateConfirmed(parentId: string, childId: string): boolean {
    return (this.d.db.prepare("SELECT 1 FROM task_events WHERE task_id = ? AND kind = 'gate_confirmed' AND data_json LIKE ?").get(parentId, `%"child":"${childId}"%`) as unknown) !== undefined
  }

  /** 派一个子任务：写说明文件（子任务编号就是工作项编号）→ 按角色和在线挑承办人（pickAssignee）→ 开交接。 */
  private async dispatch(parent: Task, k: Task, siblings: Task[]): Promise<void> {
    const step = k.plan!.step!
    const upstream: string[] = []
    for (const a of k.plan!.afterIds ?? []) {
      const up = siblings.find(x => x.id === a)!
      const m = await this.workerArtifact(up)
      if (m) upstream.push(`- ${up.title}${up.repo ? `（${up.repo}）` : ''}：${formatRef(m.workItem, m.type, m.version)}${m.summary ? `（${m.summary.slice(0, 80)}）` : ''}`)
    }
    const goal = parent.brief.slice(0, 2000)
    const body = [
      `# ${step.title}${k.repo ? `（${k.repo}）` : ''}`,
      `属于任务 ${parent.id}「${parent.title}」，流程模板 ${parent.template ?? ''}。`,
      goal ? `\n## 任务背景\n${goal}` : '',
      `\n## 你要交的东西\n${deliverable(step, k.id)}`,
      upstream.length ? `\n## 上游产物（用 artifact_get 读）\n${upstream.join('\n')}` : '',
      `\n## 遇到问题\n先用 ask 问组长 ${parent.leadBot}（workItem 填 ${k.id}）；组长拿不准，会自己去问人。不要自己猜，也不要绕过组长直接找别人。`
    ].filter(Boolean).join('\n')
    const doc = await this.d.collab.store.put(ROUTER, { project: TASK_PROJECT, workItem: k.id, type: 'doc', content: body, summary: `${step.title}${k.repo ? `（${k.repo}）` : ''}` })
    const who = await this.pick(step, k.id)
    await this.d.collab.handoffs.create(ROUTER, { workItem: k.id, project: TASK_PROJECT, trigger: 'instant', to: { kind: who.kind, id: who.id }, artifactRefs: [formatRef(k.id, 'doc', doc.version)] })
    this.d.db.prepare('UPDATE tasks SET state = ?, updated_at = ? WHERE id = ?').run('running', this.iso(), k.id)
    await this.audit('task.dispatch', ROUTER, { taskId: parent.id, child: k.id, assignee: `${who.kind}:${who.id}` })
  }

  /** 挑承办人：计划里点了名的按它；否则按角色里在线、活少、轮流的规则（pickAssignee）；没有能派的转人。 */
  private async pick(step: PlanStep, workItem: string): Promise<{ kind: 'bot' | 'person'; id: string }> {
    if (step.assignee) return { kind: 'bot', id: step.assignee }
    const cands = await this.d.candidates(step.role)
    const load = new Map<string, number>()
    const last = new Map<string, number>()
    for (const h of await this.d.collab.handoffs.list({})) {
      if (h.assignee.kind === 'bot' && (ACTIVE_HANDOFF as readonly string[]).includes(h.state)) load.set(h.assignee.id, (load.get(h.assignee.id) ?? 0) + 1)
      for (const r of h.routing) if (r.target?.kind === 'bot') last.set(r.target.id, Math.max(last.get(r.target.id) ?? 0, Date.parse(r.at)))
    }
    const pools = { [step.role]: cands.map(c => ({ ...c, load: load.get(c.id) ?? 0, lastDispatchedAt: last.get(c.id) ?? 0 })) } as Pools
    const r = pickAssignee({ ...this.d.collab.config, services: {} }, step.role as Role, workItem, [], pools)
    return { kind: r.assignee.kind === 'person' ? 'person' : 'bot', id: r.assignee.id }
  }

  /** 父任务也有自己的工作项（上看板）：说明文件的摘要写「标题｜n / m 个子任务完成」；没变化就不写新版本。 */
  private async syncParentDoc(parentId: string): Promise<void> {
    const t = await this.must(parentId)
    const p = await this.progress(parentId)
    const stateLabel = t.state === 'planning' ? '拆计划中' : t.state === 'awaiting_confirm' ? '等人确认计划' : t.state === 'running' ? p.label : t.state === 'done' ? `已完成（${p.label}）` : t.state === 'failed' ? '失败' : '已取消'
    const summary = `${t.title}｜${stateLabel}`.slice(0, 500)
    const docs = await this.d.collab.store.list({ project: TASK_PROJECT, workItem: parentId, type: 'doc' })
    if (docs.at(-1)?.summary === summary) return
    await this.d.collab.store.put(ROUTER, { project: TASK_PROJECT, workItem: parentId, type: 'doc', content: `# ${t.title}\n\n${stateLabel}\n${t.plan?.summary ? `\n${t.plan.summary}\n` : ''}`, summary })
  }

  private async audit(kind: string, ctx: Ctx, data: Record<string, unknown>): Promise<void> {
    await this.d.collab.audit.append(kind, ctx, data)
  }

  // ---------- 给 L3 的入口 ----------

  /** 人（右侧栏「新建任务」、@ 总管）交一件事给总管：挑一个托管的组长 bot 建任务，响一次门铃（不等 30 秒）。 */
  async createForLead(input: { title: string; text: string; link?: string; createdBy: string; leads: Array<Candidate> }): Promise<Task> {
    const lead = [...input.leads].filter(l => l.hosted && !l.blocked).sort((a, b) => Number(b.online) - Number(a.online))[0]
    if (!lead) throw bad('no_lead', '还没有在线的总管 bot（角色 lead、托管）')
    const goal = `${input.text.trim()}${input.link ? `\n\n来源链接：${input.link}` : ''}`
    const t = await this.create({ title: input.title, goal, lead: lead.id, createdBy: input.createdBy })
    return this.serial(async () => {
      this.addEvent(t.id, 'new_task', { by: input.createdBy })
      this.rung.set(t.id, 0)
      const e = this.events(t.id, true).at(-1)!
      this.rung.set(t.id, e.id)
      await this.d.notify({ kind: 'bot', id: lead.id }, `你有一个新任务 ${t.id}「${t.title}」。请先用 task_get（taskId = ${t.id}）读目标，选流程模板、拆计划，用 task_plan_submit 交给人确认。`, t.id)
      return (await this.get(t.id))!
    })
  }
}

/** 子任务说明里「要交什么」那一段（按产物类型）。 */
function deliverable(step: PlanStep, childId: string): string {
  const where = `用 artifact_put（project = ${TASK_PROJECT}，workItem = ${childId}）`
  switch (step.artifact) {
    case 'mr':
      return `开发完提 MR，${where}交一份 type = mr 的文件，带 ref（{repo, mrId, sourceSha}）。交了以后由现有接力（审核 → 合并 → 部署 → 测试）接手，你只管把 MR 提出来。`
    case 'plan':
      return `${where}交一份 type = plan 的方案（草稿，由人确认后才算数）。${step.gate === 'human' ? '这一步有人工关卡：人确认之前，后面的步骤不会开始。' : ''}`
    case 'design':
      return `${where}交一份 type = design 的设计（草稿，由人确认后才算数）。`
    default:
      return `${where}交一份 type = ${step.artifact} 的文件（内容大就给链接）。${step.gate === 'human' ? '这一步有人工关卡：人放行之前，后面的步骤不会开始。' : ''}`
  }
}
