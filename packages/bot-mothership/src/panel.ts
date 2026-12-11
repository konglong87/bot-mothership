import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { CollabError } from './collab/types.ts'
import type { Ctx, Handoff } from './collab/types.ts'
import type { WorkItemCard } from './collab/work-items.ts'
import type { Directory } from './directory.ts'
import { LEGACY_ROLES } from './model.ts'
import type { BotRow } from './model.ts'
import type { MothershipAudit } from './audit.ts'
import type { Registry } from './registry.ts'

/**
 * 右侧栏视图框架（1.0 L2）。母舰决定「有哪些视图、每个视图给什么」，插件只负责画：列表、看板、表单三种。
 * 新加一种列表只改母舰，不用升级插件。只给元数据（标题、状态、标签），不给任何正文。
 *
 *   GET  /v1/panel/views                              视图清单（按身份决定给哪些）
 *   GET  /v1/panel/views/:id?filter=mine|all&q=       { rev, columns?, items, actions? }
 *   GET  /v1/panel/detail?view=&item=                 一个条目的详情 { detail }（只有元数据）
 *   GET  /v1/panel/options?view=&action=&field=&item= combo 字段打开表单时现给的选项 { options }
 *   POST /v1/panel/actions                            { view, item?, action, input }：按 action 分发给注册过的处理函数
 *   POST /v1/me/activity                              { busy, kind: 'task' | 'private', handoffId? }：插件报「我现在忙不忙」
 *
 * 别的线用两个导出：registerPanelAction（登记按钮背后的动作）、bumpView（视图变了，通知在看的人刷新）。
 * 推送：每个 Panel 有 events（'view' 事件，载荷 { id, rev }），server 把它写成 /v1/push 的 `event: view`。
 */

// ---------- 对外的形状 ----------

export type PanelStatusKind = 'online' | 'offline' | 'busy' | 'waiting' | 'done' | 'failed' | 'todo'
export type PanelFieldType = 'text' | 'textarea' | 'url' | 'bots' | 'select' | 'checkbox' | 'combo'
export interface PanelField {
  id: string
  label: string
  type: PanelFieldType
  required?: boolean
  /** 输入框里的提示文字（老插件不认识就不显示）。 */
  placeholder?: string
  /** select 的选项；combo 的选项不在这里：打开表单时用 GET /v1/panel/options 现取（见 PanelActionMeta.options）。 */
  options?: PanelOption[]
}
/** combo 字段的一个选项：value 是填进输入框的值，label 是下拉里看到的字。 */
export interface PanelOption {
  value: string
  label: string
}
export interface FormSpec {
  fields: PanelField[]
}
export interface PanelActionButton {
  id: string
  label: string
  form?: FormSpec
  /** 点之前先弹一个确认框，写这句话（没有表单的按钮用，例如「撤回」）。 */
  confirm?: string
}
export interface PanelBadge {
  text: string
  tone?: 'info' | 'ok' | 'warn' | 'bad'
}
/** 成员条目上的结构化信息（1.1，只加不改）：新插件据此画卡片，老插件继续用 title / subtitle / status / badges。 */
export interface PanelMemberInfo {
  /** 主人的显示名。 */
  owner: string
  /** 角色的显示名。 */
  role: string
  clientKind: string
  hosted: boolean
  /** 是不是看这张卡片的人自己的 bot。 */
  self: boolean
  online: boolean
  lastSeenAt: string | null
  /** 手上正在做的交接（离线的不给）：工作项、步骤、开始时间。 */
  working?: { workItem: string; step: string; since: string | null }
}
/** 任务条目上的结构化信息（1.1，只加不改）。 */
export interface PanelTaskInfo {
  workItem: string
  /** 任务树里的任务才有：干净的标题（item.title 是给老插件看的，父任务后面带「（n / m 个子任务完成）」）。 */
  title?: string
  /** 阶段的显示名（接力里的合并部署带具体哪一步）。 */
  stage: string
  updatedAt: string
  /** 负责人（主人的显示名或 bot 编号）。 */
  assignee?: string
  /** 总管任务树的父任务：拆了几件、完成几件。 */
  progress?: { done: number; total: number }
  /** 这份计划在等「我」（任务的创建人）确认。 */
  planToConfirm?: boolean
}
export interface PanelItem {
  id: string
  title: string
  subtitle?: string
  avatar?: string
  column?: string
  status: { kind: PanelStatusKind; label: string; busy?: boolean }
  badges: PanelBadge[]
  link?: string
  /** 一句话原因（例如「等待领取」）；不含正文。 */
  note?: string
  member?: PanelMemberInfo
  task?: PanelTaskInfo
  actions: PanelActionButton[]
}
/** 点开一个条目看到的详情（GET /v1/panel/detail）：只有元数据，没有任何正文。 */
export interface PanelDetail {
  id: string
  title: string
  avatar?: string
  /** 标题下面的一行，例如「主人 · 角色 · 客户端类型」。 */
  meta?: string
  status?: { kind: PanelStatusKind; label: string; busy?: boolean }
  /** 简介 / 计划摘要。 */
  text?: string
  rows: Array<{ label: string; value: string }>
  /** 等我确认的计划的步骤（标题 · 角色）。 */
  steps?: Array<{ title: string; role: string }>
  actions: PanelActionButton[]
}
export type PanelViewKind = 'list' | 'board'
export interface PanelViewInfo {
  id: string
  title: string
  icon: string
  order: number
  kind: PanelViewKind
}
export interface PanelViewData {
  rev: string
  columns?: Array<{ id: string; title: string }>
  items: PanelItem[]
  /** 视图级的按钮（没有对应的条目，例如「新建任务」）。 */
  actions?: PanelActionButton[]
}

// ---------- 动作登记（模块级：别的线 import 就能登记） ----------

export interface PanelActionContext {
  bot: BotRow
  actor: Ctx
  view: string
  item?: string
  input: Record<string, unknown>
  deps: PanelDeps
  /** 处理完要让哪些视图刷新（也可以直接调 bumpView）。 */
  bump: (viewId: string) => void
}
export type PanelActionResult = { ok: true; message?: string; data?: unknown; bump?: string[] } | { ok: false; code: string; message: string }
export type PanelActionHandler = (ctx: PanelActionContext) => Promise<PanelActionResult | void> | PanelActionResult | void

export interface PanelActionMeta {
  /** 出现在哪个视图（不给 = 只能调用、不出按钮）。 */
  view?: string
  /** item = 每一条目上的按钮；view = 视图顶部的按钮。默认 item。 */
  level?: 'item' | 'view'
  label?: string
  form?: FormSpec
  confirm?: string
  /** 条目上要不要显示这个按钮（不给 = 都显示）。 */
  when?: (item: PanelItem, ctx: { bot: BotRow; deps: PanelDeps }) => boolean | Promise<boolean>
  /** external 的 bot 也能点（默认不能）。 */
  external?: boolean
  /** combo 字段的选项：key 是字段 id；打开表单时插件问 GET /v1/panel/options，这里现算（最多 20 条）。 */
  options?: Record<string, (ctx: PanelOptionsContext) => Promise<PanelOption[]> | PanelOption[]>
}
export interface PanelOptionsContext {
  bot: BotRow
  view: string
  /** 按钮所在的条目（例如成员卡片的 bot 编号）；视图级按钮没有。 */
  item?: string
  deps: PanelDeps
}
const MAX_OPTIONS = 20

interface ActionEntry {
  handler: PanelActionHandler
  meta: PanelActionMeta
}
const actions = new Map<string, ActionEntry>()

/** 登记一个按钮动作。同一个 id 再登记会覆盖；返回取消登记的函数。 */
export function registerPanelAction(id: string, handler: PanelActionHandler, meta: PanelActionMeta = {}): () => void {
  const entry = { handler, meta }
  actions.set(id, entry)
  return () => {
    if (actions.get(id) === entry) actions.delete(id)
  }
}

const buttonOf = (id: string, entry: { meta: PanelActionMeta }): PanelActionButton => ({ id, label: entry.meta.label ?? id, ...(entry.meta.form ? { form: entry.meta.form } : {}), ...(entry.meta.confirm ? { confirm: entry.meta.confirm } : {}) })

const bus = new EventEmitter()
bus.setMaxListeners(0)

/** 视图变了：算出新的 rev，通过推送告诉在看的 bot。数据是现算的，这里只是把缓存作废、报个信。 */
export function bumpView(id: string): void {
  bus.emit('bump', id)
}

// ---------- 依赖和视图定义 ----------

export interface PanelDeps {
  registry: Registry
  directory: Directory
  audit: MothershipAudit
  /** 看板卡片（admin-api 的 boardCards，数据复用、不改它的输出）。 */
  boardCards: () => Promise<WorkItemCard[]>
  /** 还没结束的交接（collab.handoffs.list({ active: true })）。 */
  activeHandoffs: () => Promise<Handoff[]>
  /** 某个 bot 名下的全部交接（成员详情里「近 7 天」用；不给 = 只算 activeHandoffs 里的）。 */
  handoffsOf?: (botId: string) => Promise<Handoff[]>
  /** 某个 bot 负责的仓库（0.9.0 的 BotRepos 生效清单）；不给 = 「还没有」。 */
  reposOf?: (botId: string) => Promise<string[]>
  /** 工作项里这个 bot 读得到的最早一份带摘要的文件的摘要（面板建的任务，标题只写在那里）；没有 = undefined。 */
  summaryOf?: (workItem: string, botId: string) => Promise<string | undefined>
  /** 工作项如果是总管任务树里的任务，给出任务的信息（标题、进度、创建人、计划）；不是 = undefined。 */
  taskOf?: PanelTaskSource
  now?: () => Date
}

export interface PanelTaskRecord {
  id: string
  title: string
  parentId: string | null
  state: string
  /** `person:<主人>`。 */
  createdBy: string
  progress?: { done: number; total: number }
  plan?: { summary?: string; steps?: Array<{ title: string; role: string }> } | null
}
export type PanelTaskSource = (workItem: string) => Promise<PanelTaskRecord | undefined>

export interface PanelViewContext {
  bot: BotRow
  filter: 'mine' | 'all'
  q: string
  /** 只要和这个 bot 有关的（任务视图；成员详情里的「他的任务」）。 */
  forBot?: string
  deps: PanelDeps
  panel: Panel
}
export interface PanelViewDef extends PanelViewInfo {
  /** 这个身份看不看得到这个视图（不给 = 都看得到）。 */
  visible?: (bot: BotRow) => boolean
  build: (ctx: PanelViewContext) => Promise<{ columns?: Array<{ id: string; title: string }>; items: PanelItem[] }>
  /** 条目详情（不给 = 这个视图没有详情）；按钮由 Panel 按条目上的按钮补上。 */
  detail?: (ctx: { bot: BotRow; item: PanelItem; deps: PanelDeps; panel: Panel }) => Promise<Omit<PanelDetail, 'actions'>>
}

const CACHE_MS = 3000
/** 插件报的「忙」超过这么久没刷新就不算了（插件崩了也不会一直转圈）。 */
const ACTIVITY_TTL_MS = 30 * 60_000
const WATCH_MS = 120_000
const ACTIVITY_LIMIT = { count: 10, windowMs: 10_000 }
const MAX_ITEMS = 300

const sha = (text: string) => createHash('sha1').update(text).digest('hex')

class PanelHttpError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

const sendJson = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(value))
}

async function readJsonBody(req: IncomingMessage, maxBytes = 32_768): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > maxBytes) throw new PanelHttpError(413, 'too_large', '请求体太大')
    chunks.push(chunk as Buffer)
  }
  let value: unknown
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch {
    throw new PanelHttpError(400, 'bad_json', '请求体不是合法的 JSON')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PanelHttpError(400, 'bad_input', '请求体应是一个 JSON 对象')
  return value as Record<string, unknown>
}

// ---------- 内置视图 ----------

const STAGE_TEXT: Record<string, string> = { intake: '接单', requirement: '需求', design: '设计', dev: '开发', review: '审核', merge_deploy: '合并部署', test: '测试', done: '完成', live: '已上线' }
const STEP_TEXT: Record<string, string> = { dev: '返工', review: '审核', merge: '合并', deploy: '部署', test: '测试' }
export const TASK_COLUMNS = [
  { id: 'todo', title: '待办' },
  { id: 'doing', title: '进行中' },
  { id: 'waiting', title: '等人' },
  { id: 'done', title: '完成' },
  { id: 'failed', title: '失败' }
] as const
const ENDED_VISIBLE_MS = 7 * 86_400_000

interface Activity {
  busy: true
  kind: 'task' | 'private'
  handoffId?: string
  at: number
}

/** 工作项卡片 → 看板的哪一列（现有 status 对过来：active 里还没人领的算待办，等人 / 澄清 / 卡住算等人）。 */
export function columnOf(card: WorkItemCard): (typeof TASK_COLUMNS)[number]['id'] | null {
  switch (card.status.kind) {
    case 'cancelled':
      return null
    case 'done':
      return 'done'
    case 'failed':
      return 'failed'
    case 'waiting_human':
    case 'clarifying':
    case 'stuck':
      return 'waiting'
    default: {
      const waitingForPickup = card.handoff ? card.handoff.state === 'new' || card.handoff.state === 'routed' : card.stage === 'intake'
      return waitingForPickup ? 'todo' : 'doing'
    }
  }
}

const COLUMN_STATUS: Record<string, PanelStatusKind> = { todo: 'todo', doing: 'busy', waiting: 'waiting', done: 'done', failed: 'failed' }

function taskItem(card: WorkItemCard, column: string, record?: PanelTaskRecord, viewer?: BotRow): PanelItem {
  const who = card.assignee ? (card.assignee.ownerName ?? card.assignee.id) : ''
  const stage = card.relay && card.stage === 'merge_deploy' ? `${STAGE_TEXT.merge_deploy} · ${STEP_TEXT[card.relay.step] ?? card.relay.label}` : (STAGE_TEXT[card.stage] ?? card.stage)
  const badges: PanelBadge[] = [{ text: stage, tone: 'info' }]
  if (card.kind) badges.push({ text: card.kind === 'bug' ? '缺陷' : '需求' })
  if (card.repo) badges.push({ text: card.repo })
  if (card.status.kind === 'stuck') badges.push({ text: '卡住', tone: 'bad' })
  const planToConfirm = !!record && !record.parentId && record.state === 'awaiting_confirm' && !!viewer && record.createdBy === `person:${viewer.owner}`
  const item: PanelItem = {
    id: card.workItem,
    title: card.title || card.workItem,
    subtitle: [card.workItem, who].filter(Boolean).join(' · '),
    column,
    status: { kind: COLUMN_STATUS[column] ?? 'todo', label: card.status.label, ...(column === 'doing' ? { busy: true } : {}) },
    badges,
    task: { workItem: card.workItem, stage, updatedAt: card.updatedAt, ...(record ? { title: record.title } : {}), ...(who ? { assignee: who } : {}), ...(record && !record.parentId && record.progress ? { progress: record.progress } : {}), ...(planToConfirm ? { planToConfirm: true } : {}) },
    actions: []
  }
  if (card.status.reason) item.note = card.status.reason
  if (card.externalUrl) item.link = card.externalUrl
  return item
}

export const relatedTo = (card: WorkItemCard, botId: string): boolean => (card.assignee?.kind === 'bot' && card.assignee.id === botId) || card.participants.some(p => p.id === botId)

const matches = (item: PanelItem, q: string): boolean => !q || [item.id, item.title, item.subtitle ?? '', ...item.badges.map(b => b.text)].some(v => v.toLowerCase().includes(q))

const MINUTE = 60_000
/** 一段时间的叫法：8 分钟 / 2 小时 5 分钟 / 3 天。 */
export function spanText(ms: number): string {
  const min = Math.floor(ms / MINUTE)
  if (min < 1) return '不到 1 分钟'
  if (min < 60) return `${min} 分钟`
  const hours = Math.floor(min / 60)
  if (hours < 24) return min % 60 ? `${hours} 小时 ${min % 60} 分钟` : `${hours} 小时`
  return `${Math.floor(hours / 24)} 天`
}
/** 「多久以前」：刚刚 / 8 分钟前 / 3 小时前 / 2 天前。 */
export function agoText(ms: number): string {
  const min = Math.floor(ms / MINUTE)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  if (min < 1440) return `${Math.floor(min / 60)} 小时前`
  return `${Math.floor(min / 1440)} 天前`
}
const CLIENT_LABEL: Record<string, string> = { 'ds-bot': 'DS Bot', 'claude-code': 'Claude Code', codex: 'Codex' }
const WEEK_MS = 7 * 86_400_000

function safeAvatar(avatar: string | null): string | undefined {
  if (!avatar) return undefined
  if (/^https:\/\//.test(avatar)) return avatar
  return avatar.startsWith('data:image/') && avatar.length <= 4000 ? avatar : undefined
}

const membersView = (activities: Map<string, Activity>): PanelViewDef => ({
  id: 'members',
  title: '成员',
  icon: 'users',
  order: 10,
  kind: 'list',
  async build({ bot, filter, q, deps, panel }) {
    const { bots } = await deps.directory.list(bot)
    const roleLabels = new Map((await deps.registry.roles.list()).map(r => [r.key, r.label]))
    const handoffs = await panel.cachedHandoffs()
    const nowMs = (deps.now ?? (() => new Date()))().getTime()
    const items: PanelItem[] = []
    for (const b of bots) {
      if (filter === 'mine' && b.owner !== bot.owner) continue
      const act = activities.get(b.id)
      const live = act && nowMs - act.at <= ACTIVITY_TTL_MS && b.online ? act : undefined
      const working = b.online ? handoffs.find(h => h.assignee.kind === 'bot' && h.assignee.id === b.id && h.state === 'in_progress') : undefined
      const private_ = live?.kind === 'private' && !working
      const subtitle = working
        ? `在做 ${working.workItem} · ${working.relay ? (STEP_TEXT[working.relay.step] ?? working.relay.step) : (roleLabels.get(working.assignee.role ?? '') ?? LEGACY_ROLES[working.assignee.role ?? ''] ?? working.assignee.role ?? '任务')}`
        : private_
          ? undefined
          : live && live.kind === 'task'
            ? '在忙'
            : b.ownerName
      const busy = !!working || !!live
      const since = working ? ([...(working.history ?? [])].reverse().find(t => t.to === 'in_progress')?.at ?? null) : null
      const item: PanelItem = {
        id: b.id,
        title: b.displayName,
        ...(subtitle ? { subtitle } : {}),
        ...(safeAvatar(b.avatar) ? { avatar: safeAvatar(b.avatar)! } : {}),
        status: busy ? { kind: 'busy', label: private_ ? '忙（私事）' : '忙', busy: true } : b.online ? { kind: 'online', label: '在线' } : { kind: 'offline', label: '离线' },
        badges: [{ text: b.role.label }, ...(b.clientKind !== 'ds-bot' ? [{ text: b.clientKind }] : [])],
        member: {
          owner: b.ownerName,
          role: b.role.label,
          clientKind: b.clientKind,
          hosted: b.trust === 'hosted',
          self: b.id === bot.id,
          online: b.online,
          lastSeenAt: b.lastSeenAt,
          ...(working ? { working: { workItem: working.workItem, step: working.relay ? (STEP_TEXT[working.relay.step] ?? working.relay.step) : (roleLabels.get(working.assignee.role ?? '') ?? LEGACY_ROLES[working.assignee.role ?? ''] ?? working.assignee.role ?? '任务'), since } } : {})
        },
        actions: []
      }
      if (!matches(item, q) && !b.ownerName.toLowerCase().includes(q)) continue
      items.push(item)
    }
    const rank = (i: PanelItem) => (i.status.kind === 'busy' ? 0 : i.status.kind === 'online' ? 1 : 2)
    items.sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title))
    return { items: items.slice(0, MAX_ITEMS) }
  },
  async detail({ bot, item, deps }) {
    const m = item.member!
    const entry = await deps.directory.get(bot, item.id)
    const nowMs = (deps.now ?? (() => new Date()))().getTime()
    const working = m.working
      ? `${m.working.workItem} · ${m.working.step}${m.working.since ? ` · ${spanText(nowMs - Date.parse(m.working.since))}` : ''}`
      : item.status.kind === 'busy'
        ? item.status.label === '忙（私事）'
          ? '忙（私事）'
          : '在忙'
        : '空闲'
    const repos = (await deps.reposOf?.(item.id)) ?? []
    const mine = (await (deps.handoffsOf ? deps.handoffsOf(item.id) : Promise.resolve((await panelHandoffs(deps)).filter(h => h.assignee.id === item.id)))).filter(h => h.assignee.kind === 'bot' && h.assignee.id === item.id)
    const done = mine.filter(h => h.state === 'done' && nowMs - Date.parse(h.updatedAt) <= WEEK_MS).length
    const queued = mine.filter(h => h.state === 'new' || h.state === 'routed').length
    const seen = m.online ? '现在在线' : m.lastSeenAt ? agoText(nowMs - Date.parse(m.lastSeenAt)) : '从未上线'
    const kind = m.hosted ? '托管' : (CLIENT_LABEL[m.clientKind] ?? m.clientKind)
    return {
      id: item.id,
      title: item.title,
      ...(item.avatar ? { avatar: item.avatar } : {}),
      meta: `${m.owner} · ${m.role} · ${kind}`,
      status: item.status,
      ...(entry?.description ? { text: entry.description } : {}),
      rows: [
        { label: '正在做', value: working },
        { label: '负责仓库', value: repos.length ? repos.join('、') : '还没有' },
        { label: '近 7 天', value: `完成 ${done} 件 · 排队 ${queued} 件` },
        { label: '最近在线', value: seen }
      ]
    }
  }
})

const panelHandoffs = (deps: PanelDeps): Promise<Handoff[]> => deps.activeHandoffs()

const tasksView: PanelViewDef = {
  id: 'tasks',
  title: '任务',
  icon: 'kanban',
  order: 20,
  kind: 'board',
  async build({ bot, filter, q, forBot, deps, panel }) {
    // external 的 bot 只看得到和自己有关的
    const onlyMine = filter === 'mine' || bot.trust === 'external'
    const nowMs = (deps.now ?? (() => new Date()))().getTime()
    const items: PanelItem[] = []
    for (const card of await panel.cachedCards()) {
      const column = columnOf(card)
      if (!column) continue
      if (column === 'done' && card.finishedAt && nowMs - Date.parse(card.finishedAt) > ENDED_VISIBLE_MS) continue
      if (onlyMine && !relatedTo(card, bot.id)) continue
      if (forBot && !relatedTo(card, forBot)) continue
      const item = taskItem(card, column, await deps.taskOf?.(card.workItem), bot)
      // 面板建的任务：看板上的标题就是编号，标题只写在文件摘要里——读得到就用摘要当标题（编号已经在副标题里了）
      if (item.title === card.workItem && deps.summaryOf) {
        const summary = await deps.summaryOf(card.workItem, bot.id)
        if (summary) item.title = [...summary.replace(/\s+/g, ' ').trim()].slice(0, 80).join('')
      }
      if (matches(item, q)) items.push(item)
    }
    return { columns: TASK_COLUMNS.map(c => ({ ...c })), items: items.slice(0, MAX_ITEMS) }
  },
  async detail({ item, deps }) {
    const info = item.task!
    const nowMs = (deps.now ?? (() => new Date()))().getTime()
    const rows: PanelDetail['rows'] = []
    if (info.assignee) rows.push({ label: '负责人', value: info.assignee })
    if (info.progress && info.progress.total > 0) rows.push({ label: '进度', value: `拆了 ${info.progress.total} 件 · 完成 ${info.progress.done}/${info.progress.total}` })
    rows.push({ label: '最近更新', value: agoText(nowMs - Date.parse(info.updatedAt)) })
    const detail: Omit<PanelDetail, 'actions'> = { id: item.id, title: info.title ?? item.title, meta: `${info.workItem} · ${info.stage}`, status: item.status, rows }
    // 等我确认的计划：给创建人看步骤（标题 · 角色）；别人不给
    if (info.planToConfirm) {
      const record = await deps.taskOf?.(item.id)
      const labels = new Map((await deps.registry.roles.list()).map(r => [r.key, r.label]))
      if (record?.plan?.summary) detail.text = record.plan.summary
      if (record?.plan?.steps?.length) detail.steps = record.plan.steps.map(st => ({ title: st.title, role: labels.get(st.role) ?? LEGACY_ROLES[st.role] ?? st.role }))
    }
    return detail
  }
}

// ---------- 实例 ----------

export class Panel {
  readonly deps: PanelDeps
  /** 'view' 事件：{ id, rev }。server 把它写给每个在线 bot 的 /v1/push。 */
  readonly events = new EventEmitter()
  private readonly views = new Map<string, PanelViewDef>()
  private readonly activities = new Map<string, Activity>()
  private readonly activityHits = new Map<string, number[]>()
  private readonly boot = Date.now().toString(36)
  private readonly seq = new Map<string, number>()
  private readonly fingerprints = new Map<string, string>()
  private readonly watched = new Map<string, number>()
  /** options / detail 的短缓存（按 bot + 参数）：每打开一次表单 / 详情不要把整个看板重算一遍；bump 会清掉。 */
  private readonly short = new Map<string, { at: number; value: unknown }>()
  private cards: { at: number; value: WorkItemCard[] } | undefined
  private handoffs: { at: number; value: Handoff[] } | undefined
  private timer: NodeJS.Timeout | undefined
  private readonly onBump = (id: string) => void this.bump(id)

  constructor(deps: PanelDeps) {
    this.deps = deps
    this.events.setMaxListeners(0)
    this.registerView(membersView(this.activities))
    this.registerView(tasksView)
    bus.on('bump', this.onBump)
  }

  registerView(def: PanelViewDef): void {
    this.views.set(def.id, def)
  }

  private now(): Date {
    return (this.deps.now ?? (() => new Date()))()
  }

  rev(id: string): string {
    return `${this.boot}.${this.seq.get(id) ?? 0}`
  }

  /** 数据的缓存（同一份看板卡片 3 秒内只算一次）；bump 会作废它。 */
  async cachedCards(): Promise<WorkItemCard[]> {
    const t = this.now().getTime()
    if (!this.cards || t - this.cards.at >= CACHE_MS) this.cards = { at: t, value: await this.deps.boardCards() }
    return this.cards.value
  }
  async cachedHandoffs(): Promise<Handoff[]> {
    const t = this.now().getTime()
    if (!this.handoffs || t - this.handoffs.at >= CACHE_MS) this.handoffs = { at: t, value: await this.deps.activeHandoffs() }
    return this.handoffs.value
  }

  private async memo<T>(key: string, compute: () => Promise<T>): Promise<T> {
    const t = this.now().getTime()
    const hit = this.short.get(key)
    if (hit && t - hit.at < CACHE_MS) return hit.value as T
    const value = await compute()
    if (this.short.size >= 200) for (const [k, v] of this.short) if (t - v.at >= CACHE_MS) this.short.delete(k)
    this.short.set(key, { at: t, value })
    return value
  }

  /** 视图变了：作废缓存、rev 加一、推 view 事件。 */
  async bump(id: string): Promise<void> {
    if (!this.views.has(id)) return
    this.short.clear()
    this.cards = undefined
    this.handoffs = undefined
    this.seq.set(id, (this.seq.get(id) ?? 0) + 1)
    this.fingerprints.delete(id)
    this.events.emit('view', { id, rev: this.rev(id) })
  }

  /**
   * 数据自己变了（上线 / 下线、交接换了手……不一定有人调 bumpView）：对最近有人看过的视图算一个指纹，变了就 bump。
   * 用「看全部」的身份算，不带任何个人信息。定时器每几秒调一次；测试直接调它。
   */
  async tick(): Promise<void> {
    const t = this.now().getTime()
    for (const [id, seenAt] of [...this.watched]) {
      if (t - seenAt > WATCH_MS) {
        this.watched.delete(id)
        this.fingerprints.delete(id)
        continue
      }
      const def = this.views.get(id)
      if (!def) continue
      this.cards = undefined
      this.handoffs = undefined
      const data = await def.build({ bot: WATCHER, filter: 'all', q: '', deps: this.deps, panel: this })
      const print = sha(JSON.stringify(data))
      const prev = this.fingerprints.get(id)
      this.fingerprints.set(id, print)
      if (prev !== undefined && prev !== print) await this.bump(id)
    }
  }

  start(intervalMs = 5000): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick().catch(() => {}), intervalMs)
    this.timer.unref()
  }

  close(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    bus.off('bump', this.onBump)
    this.events.removeAllListeners()
  }

  listViews(bot: BotRow): PanelViewInfo[] {
    return [...this.views.values()]
      .filter(v => !v.visible || v.visible(bot))
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      .map(({ id, title, icon, order, kind }) => ({ id, title, icon, order, kind }))
  }

  private async buttons(def: PanelViewDef, bot: BotRow): Promise<{ item: Array<[string, ActionEntry]>; view: PanelActionButton[] }> {
    const item: Array<[string, ActionEntry]> = []
    const view: PanelActionButton[] = []
    for (const [id, entry] of actions) {
      if (entry.meta.view !== def.id) continue
      if (bot.trust === 'external' && !entry.meta.external) continue
      if ((entry.meta.level ?? 'item') === 'view') view.push(buttonOf(id, entry))
      else item.push([id, entry])
    }
    return { item, view }
  }

  async viewData(id: string, bot: BotRow, filter: 'mine' | 'all', q: string, forBot?: string): Promise<PanelViewData> {
    const def = this.views.get(id)
    if (!def || (def.visible && !def.visible(bot))) throw new PanelHttpError(404, 'not_found', `没有这个视图：${id}`)
    this.watched.set(id, this.now().getTime())
    const data = await def.build({ bot, filter, q, ...(forBot ? { forBot } : {}), deps: this.deps, panel: this })
    const buttons = await this.buttons(def, bot)
    for (const item of data.items) {
      for (const [actionId, entry] of buttons.item) {
        if (entry.meta.when && !(await entry.meta.when(item, { bot, deps: this.deps }))) continue
        item.actions.push(buttonOf(actionId, entry))
      }
    }
    return { rev: this.rev(id), ...(data.columns ? { columns: data.columns } : {}), items: data.items, ...(buttons.view.length ? { actions: buttons.view } : {}) }
  }

  /** 一个条目的详情（GET /v1/panel/detail?view=&item=）：条目必须在这个人看得到的列表里。 */
  detail(bot: BotRow, query: URLSearchParams): Promise<PanelDetail> {
    return this.memo(`detail|${bot.id}|${[...query].sort().join('&')}`, () => this.computeDetail(bot, query))
  }

  private async computeDetail(bot: BotRow, query: URLSearchParams): Promise<PanelDetail> {
    const view = query.get('view')
    const itemId = query.get('item')
    if (!view || !itemId) throw new PanelHttpError(400, 'bad_input', '要给 view 和 item')
    const def = this.views.get(view)
    if (!def || (def.visible && !def.visible(bot))) throw new PanelHttpError(404, 'not_found', `没有这个视图：${view}`)
    if (!def.detail) throw new PanelHttpError(404, 'not_found', `${view} 没有详情`)
    const data = await this.viewData(view, bot, 'all', '')
    const item = data.items.find(i => i.id === itemId)
    if (!item) throw new PanelHttpError(404, 'not_found', `找不到 ${itemId}（或你看不到）`)
    const detail = await def.detail({ bot, item, deps: this.deps, panel: this })
    return { ...detail, actions: item.actions }
  }

  /** combo 字段现取的选项：GET /v1/panel/options?view=&action=&field=[&item=]。和动作一样，external 默认不能用。 */
  options(bot: BotRow, query: URLSearchParams): Promise<PanelOption[]> {
    return this.memo(`options|${bot.id}|${[...query].sort().join('&')}`, () => this.computeOptions(bot, query))
  }

  private async computeOptions(bot: BotRow, query: URLSearchParams): Promise<PanelOption[]> {
    const view = query.get('view')
    const action = query.get('action')
    const field = query.get('field')
    const item = query.get('item') ?? undefined
    if (!view || !action || !field) throw new PanelHttpError(400, 'bad_input', '要给 view、action、field')
    if (item !== undefined && item.length > 120) throw new PanelHttpError(400, 'bad_input', 'item 太长')
    // item 是对方 bot：必须是这个人看得到的（隐藏的、不存在的一律 400，不拿它去查别人的任务）
    if (view === 'members' && item !== undefined && !(await this.deps.directory.get(bot, item))) throw new PanelHttpError(400, 'unknown_bot', `找不到 ${item}（或你看不到他）`)
    const entry = actions.get(action)
    const provider = entry?.meta.options?.[field]
    if (!entry || !provider) throw new PanelHttpError(404, 'unknown_options', `${action} 没有 ${field} 的选项`)
    if (bot.trust === 'external' && !entry.meta.external) throw new PanelHttpError(403, 'forbidden', '这个身份不能用这个动作')
    const list = await provider({ bot, view, ...(item ? { item } : {}), deps: this.deps })
    return list.slice(0, MAX_OPTIONS)
  }

  /** 插件报「我忙 / 我不忙了」。 */
  async reportActivity(bot: BotRow, body: Record<string, unknown>): Promise<{ ok: true }> {
    if (typeof body.busy !== 'boolean') throw new PanelHttpError(400, 'bad_input', 'busy 应为 true / false')
    const kind = body.kind === undefined && !body.busy ? 'task' : body.kind
    if (kind !== 'task' && kind !== 'private') throw new PanelHttpError(400, 'bad_input', "kind 应为 'task' 或 'private'")
    if (body.handoffId !== undefined && (typeof body.handoffId !== 'string' || body.handoffId.length > 120)) throw new PanelHttpError(400, 'bad_input', 'handoffId 应为字符串')
    const t = this.now().getTime()
    const hits = (this.activityHits.get(bot.id) ?? []).filter(x => t - x < ACTIVITY_LIMIT.windowMs)
    if (hits.length >= ACTIVITY_LIMIT.count) throw new PanelHttpError(429, 'rate_limited', '报得太勤了：状态变化时才报，最多每 10 秒一次')
    hits.push(t)
    this.activityHits.set(bot.id, hits)
    const before = this.activities.get(bot.id)
    if (body.busy) this.activities.set(bot.id, { busy: true, kind, at: t, ...(typeof body.handoffId === 'string' ? { handoffId: body.handoffId } : {}) })
    else this.activities.delete(bot.id)
    void this.deps.audit.append('panel.activity', { actor: { kind: 'bot', id: bot.id } }, { busy: body.busy, activityKind: kind })
    if (!!before !== body.busy || before?.kind !== kind) await this.bump('members')
    return { ok: true }
  }

  async runAction(bot: BotRow, body: Record<string, unknown>): Promise<PanelActionResult & { ok: true }> {
    const { view, item, action, input } = body
    if (typeof action !== 'string' || !action) throw new PanelHttpError(400, 'bad_input', '要给 action')
    if (typeof view !== 'string' || !view) throw new PanelHttpError(400, 'bad_input', '要给 view')
    if (item !== undefined && (typeof item !== 'string' || item.length > 120)) throw new PanelHttpError(400, 'bad_input', 'item 应为字符串')
    if (input !== undefined && (!input || typeof input !== 'object' || Array.isArray(input))) throw new PanelHttpError(400, 'bad_input', 'input 应为对象')
    const entry = actions.get(action)
    if (!entry) throw new PanelHttpError(404, 'unknown_action', `没有这个动作：${action}`)
    if (bot.trust === 'external' && !entry.meta.external) throw new PanelHttpError(403, 'forbidden', '这个身份不能用这个动作')
    const actor: Ctx = { actor: { kind: 'bot', id: bot.id } }
    const bumps = new Set<string>([view])
    let result: PanelActionResult | void
    try {
      result = await entry.handler({ bot, actor, view, ...(typeof item === 'string' ? { item } : {}), input: (input as Record<string, unknown> | undefined) ?? {}, deps: this.deps, bump: id => bumps.add(id) })
    } catch (error) {
      void this.deps.audit.append('panel.action', actor, { action, view, ...(typeof item === 'string' ? { item } : {}), ok: false, code: error instanceof CollabError ? error.code : 'error' })
      throw error
    }
    const res: PanelActionResult = result ?? { ok: true }
    void this.deps.audit.append('panel.action', actor, { action, view, ...(typeof item === 'string' ? { item } : {}), ok: res.ok, ...(res.ok ? {} : { code: res.code }) })
    if (!res.ok) throw new PanelHttpError(400, res.code, res.message)
    for (const id of res.bump ?? []) bumps.add(id)
    for (const id of bumps) await this.bump(id)
    return res
  }

  /** 处理 /v1/panel/* 和 /v1/me/activity；不是这些路径返回 false（交给 server 的下一条）。bot 已经认证过。 */
  async handle(req: IncomingMessage, res: ServerResponse, url: URL, bot: BotRow): Promise<boolean> {
    const path = url.pathname
    const m = /^\/v1\/panel\/views\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})$/.exec(path)
    if (path !== '/v1/panel/views' && !m && path !== '/v1/panel/actions' && path !== '/v1/panel/options' && path !== '/v1/panel/detail' && path !== '/v1/me/activity') return false
    try {
      if (path === '/v1/panel/views') {
        if (req.method !== 'GET') throw new PanelHttpError(405, 'method_not_allowed', '只支持 GET')
        sendJson(res, 200, { views: this.listViews(bot) })
      } else if (m) {
        if (req.method !== 'GET') throw new PanelHttpError(405, 'method_not_allowed', '只支持 GET')
        const filter = url.searchParams.get('filter') ?? 'all'
        if (filter !== 'mine' && filter !== 'all') throw new PanelHttpError(400, 'bad_input', "filter 应为 'mine' 或 'all'")
        const q = (url.searchParams.get('q') ?? '').trim().toLowerCase()
        if (q.length > 100) throw new PanelHttpError(400, 'bad_input', 'q 最多 100 个字符')
        const forBot = url.searchParams.get('bot') ?? undefined
        if (forBot !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(forBot)) throw new PanelHttpError(400, 'bad_input', 'bot 应为 bot 编号')
        sendJson(res, 200, await this.viewData(m[1]!, bot, filter, q, forBot))
      } else if (path === '/v1/panel/detail') {
        if (req.method !== 'GET') throw new PanelHttpError(405, 'method_not_allowed', '只支持 GET')
        sendJson(res, 200, { detail: await this.detail(bot, url.searchParams) })
      } else if (path === '/v1/panel/options') {
        if (req.method !== 'GET') throw new PanelHttpError(405, 'method_not_allowed', '只支持 GET')
        sendJson(res, 200, { options: await this.options(bot, url.searchParams) })
      } else if (path === '/v1/panel/actions') {
        if (req.method !== 'POST') throw new PanelHttpError(405, 'method_not_allowed', '只支持 POST')
        const r = await this.runAction(bot, await readJsonBody(req))
        sendJson(res, 200, r)
      } else {
        if (req.method !== 'POST') throw new PanelHttpError(405, 'method_not_allowed', '只支持 POST')
        sendJson(res, 200, await this.reportActivity(bot, await readJsonBody(req, 2048)))
      }
    } catch (error) {
      if (error instanceof PanelHttpError) sendJson(res, error.status, { error: error.code, message: error.message })
      else if (error instanceof CollabError) sendJson(res, error.code === 'FORBIDDEN' ? 403 : 400, { error: error.code, message: error.message })
      else throw error
    }
    return true
  }
}

/** 定时器用的「看全部」身份：不属于任何人，只用来算指纹。 */
const WATCHER = { id: '-', owner: '-', role: '-', trust: 'hosted', status: 'active', createdAt: '', expiresAt: null, revokedAt: null, lastSeenAt: null, clientName: null, clientVersion: null, protocolVersion: null, displayName: null, description: null, avatar: null, disabledAt: null, clientKind: 'other' } as BotRow

export function createPanel(deps: PanelDeps): Panel {
  return new Panel(deps)
}
