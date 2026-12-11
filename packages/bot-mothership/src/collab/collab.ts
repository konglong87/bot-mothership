import { ArtifactStore } from './artifacts.ts'
import type { ListFilter, Selector } from './artifacts.ts'
import { AuditLog } from './audit.ts'
import type { CollabConfig } from './config.ts'
import { HandoffService } from './handoffs.ts'
import { relayAfterPut, relayEnabledFor, relayGuard } from './relay.ts'
import type { RelayHooks, RelayResult } from './relay.ts'
import { GateStore } from './relay-gates.ts'
import { ChecklistStore, ReqGateStore } from './req-gate-store.ts'
import { reqGateAfterPut, reqGateConfirmGuard } from './req-gate.ts'
import type { ReqGateResult } from './req-gate.ts'
import { testSpecReadable } from './test-spec-readable.ts'
import { AUTO_CLOSE_PREFIX } from './work-items.ts'
import { CollabError, HUMAN_DECIDED_TYPES, formatRef } from './types.ts'
import type { ArtifactType, Ctx, Handoff, HandoffState, Manifest } from './types.ts'

/** 内容副本读权限要问母舰的两件事（协作层自己不知道注册表和邮箱）；单机用法（没有母舰）不设，见 canReadSnapshot。 */
export interface SnapshotAccess {
  /** bot 的主人（人）；不存在返回 undefined。 */
  ownerOf(botId: string): Promise<string | undefined>
  /** 作者（bot）有没有发过一条带这个文件引用的消息给这个 bot。 */
  sentTo(authorBotId: string, recipientBotId: string, ref: string): Promise<boolean>
  /** bot 的信任等级（external 读不到团队可见的记忆快照）。没接 = 判断不了，canReadMemory 对别人的 bot 一律不给。 */
  trustOf?(botId: string): Promise<'hosted' | 'local' | 'external' | undefined>
}

export interface Collab {
  config: CollabConfig
  /** 母舰启动时装上；没有就是单机用法。 */
  access?: SnapshotAccess
  audit: AuditLog
  store: ArtifactStore
  handoffs: HandoffService
  /** 接力引擎：关卡存储 + 母舰装上的钩子（后台改的仓库设置、给人发通知）。 */
  relay: RelayHooks & { gates: GateStore }
  /** 需求门禁（collab/req-gate.ts）：检查记录、检查清单，和母舰装上的通知钩子（给人或 bot 发一条站内通知）。 */
  reqGate: { checks: ReqGateStore; checklist: ChecklistStore; /** 指示人是不是一个已存在的人（母舰装上；单机用法不查）。 */ personExists?: (id: string) => Promise<boolean>; notify?: (to: { kind: 'person' | 'bot'; id: string }, text: string, workItem: string, ctx: Ctx) => Promise<void> }
  now: () => Date
}

export function createCollab(config: CollabConfig, now: () => Date = () => new Date()): Collab {
  const audit = new AuditLog(config.auditPath, now)
  const store = new ArtifactStore(config.root, audit, now, config.serviceWriters, config.artifacts?.linkAllowlist ?? [])
  const c: Collab = { config, audit, store, handoffs: new HandoffService(store, audit, config, now), relay: { gates: new GateStore(store, now) }, reqGate: { checks: new ReqGateStore(store, now), checklist: new ChecklistStore(config.root, now) }, now }
  store.guard = (ctx, input) => relayGuard(c, ctx, input) // 接力仓库：拒绝针对旧提交的结论；没启用接力的仓库什么都不查
  store.reqGateOn = () => config.reqGate.enabled
  store.confirmGuard = (ctx, m) => reqGateConfirmGuard(c, ctx, m) // 需求门禁：带指示人的需求要先过关卡；没启用什么都不查
  return c
}

/**
 * 读权限：人都能读；已确认（含后来被取代）的所有人能读；资料（doc，带链接或内容副本）的 manifest 所有人能读；
 * 草稿只有作者本人、以及被交接授权的 bot（文件引用出现在派给它的交接里）能读。
 */
export async function canRead(c: Collab, ctx: Ctx, m: Manifest): Promise<boolean> {
  if (m.type === 'memory') return canReadMemory(c, ctx, m)
  if (ctx.actor.kind !== 'bot') return true // 人和服务身份（服务是受信的基础设施）都能读
  if (m.type === 'doc' && (m.link || m.snapshot)) return true // 资料（分享出来的文档）：manifest 大家都能看，内容副本的读取另有规则
  if (m.snapshot) return true // 带内容副本的文件：manifest（标题、摘要、来源链接、内容副本大小）大家都能看，内容副本的读取另有规则（canReadSnapshot）
  if (m.status !== 'draft') return true
  if (m.author.kind === ctx.actor.kind && m.author.id === ctx.actor.id) return true
  const granted = await c.handoffs.grantedRefs(m.project, m.workItem, ctx.actor.id)
  return granted.has(formatRef(m.workItem, m.type, m.version))
}

/**
 * 记忆快照（memory）的读权限，看 visibility：
 *   team     全队成员的 bot（external 接入方除外）和成员本人（服务身份不读）；
 *   private  （默认）作者本人、作者的主人。别人的 bot、同一主人的其他 bot 都不行。管理员走后台「看内容」（要理由、记审计），不在这里。
 * 没有母舰的单机用法（没有 access）：人能读，bot 只有作者本人。
 */
export async function canReadMemory(c: Collab, ctx: Ctx, m: Manifest): Promise<boolean> {
  const { actor } = ctx
  if (m.author.kind === actor.kind && m.author.id === actor.id) return true
  if (actor.kind === 'service') return false
  if (m.visibility === 'team') {
    if (actor.kind === 'person') return true
    if (!c.access) return false // 没有母舰（单机）：bot 只能读自己的
    const trust = await c.access.trustOf?.(actor.id)
    return trust !== undefined && trust !== 'external' // external 的接入方不在「全队」里；判断不了（没接 trustOf、bot 不存在）也不给
  }
  if (actor.kind === 'person') return !c.access || (m.author.kind === 'bot' && (await c.access.ownerOf(m.author.id)) === actor.id)
  return false
}

/**
 * 内容副本的读权限：作者、作者的主人、被交接授权的 bot、作者发过带这个引用的消息给它的 bot。
 * 草稿 / 已确认都一样（内容副本是来源文档的副本，不因为确认就对全队公开）。管理员走后台（要理由，记审计），不在这里。
 * 没有母舰的单机用法：人和服务身份都能读；bot 仍然只有作者和被交接授权的。
 */
export async function canReadSnapshot(c: Collab, ctx: Ctx, m: Manifest): Promise<boolean> {
  if (!m.snapshot) return false
  const { actor } = ctx
  if (m.author.kind === actor.kind && m.author.id === actor.id) return true
  const ref = formatRef(m.workItem, m.type, m.version)
  if (actor.kind === 'bot') {
    if ((await c.handoffs.grantedRefs(m.project, m.workItem, actor.id)).has(ref)) return true
    return m.author.kind === 'bot' && c.access ? c.access.sentTo(m.author.id, actor.id, ref) : false
  }
  if (!c.access) return true
  if (actor.kind === 'person') return m.author.kind === 'bot' && (await c.access.ownerOf(m.author.id)) === actor.id
  return false
}

export interface SnapshotView {
  format: 'markdown'
  bytes: number
  sha256: string
  capturedAt: string
  sourceTitle?: string
  /** false = 你没有读内容副本的权限（只能看到标题、摘要、来源链接）。 */
  available: boolean
  content?: string
  note?: string
}

export async function readArtifact(
  c: Collab,
  ctx: Ctx,
  workItem: string,
  type: ArtifactType,
  selector: Selector,
  project?: string
): Promise<{ manifest: Manifest; content: string; readable?: string; snapshot?: SnapshotView }> {
  const manifest = await c.store.find(workItem, type, selector, project)
  if (!(await canRead(c, ctx, manifest))) {
    throw new CollabError('NOT_VISIBLE', `${formatRef(workItem, type, manifest.version)} 是未确认的草稿，只有作者或被交接授权的 bot 能读`)
  }
  const content = await c.store.content(manifest)
  // 测试规格（存的是 JSON）：旁边多给一份给人看的文字，bot 念这个；原内容原样不动
  const readable = manifest.type === 'doc' && !manifest.link ? testSpecReadable(content) : undefined
  const extra = readable !== undefined ? { readable } : {}
  if (!manifest.snapshot) return { manifest, content, ...extra }
  const meta = { format: manifest.snapshot.format, bytes: manifest.snapshot.bytes, sha256: manifest.snapshot.sha256, capturedAt: manifest.snapshot.capturedAt, ...(manifest.snapshot.sourceTitle ? { sourceTitle: manifest.snapshot.sourceTitle } : {}) }
  if (!(await canReadSnapshot(c, ctx, manifest))) {
    return { manifest, content, ...extra, snapshot: { ...meta, available: false, note: '内容副本只有作者、作者的主人、被交接或被消息引用到这份文件的 bot 能读；你能看到标题、摘要和来源链接。 / The snapshot body is only readable by the author, the author\'s owner, and bots the artifact was handed off or sent to.' } }
  }
  return { manifest, content, ...extra, snapshot: { ...meta, available: true, content: (await c.store.snapshotContent(manifest))! } }
}

export async function listArtifacts(c: Collab, ctx: Ctx, filter: ListFilter): Promise<Manifest[]> {
  const all = await c.store.list(filter)
  const out: Manifest[] = []
  for (const m of all) if (await canRead(c, ctx, m)) out.push(m)
  return out
}

// ---------- 自动开棒（任务看板） ----------

export interface AutoRouteResult {
  /** created = 开了交接；skipped = 跳过（同环节已有进行中的交接、重复、没有下游）；failed = 开棒出错。 */
  result: 'created' | 'skipped' | 'failed'
  handoffId?: string
  reason?: string
  /** 接力仓库：引擎怎么处理的（开了哪一棒、停在哪个关卡、转人……）。 */
  relay?: RelayResult
  /** 需求门禁启用时，requirement 提交后的处理：派了检查 / 没有指示人转人 / 没法检查。 */
  reqGate?: ReqGateResult
}

/** 「同环节进行中」：这一环节的活还在做、还没提交审核（提交审核之后，审核要求修改的返工要能开新交接）。 */
const WORKING_STATES: readonly HandoffState[] = ['new', 'routed', 'in_progress', 'blocked']

/**
 * 按规则表给 sourceRef 自动开下一棒的交接（等于替人调一次 handoff_create(trigger=template)）。永远不抛异常：
 * 失败只写审计 route.auto.failed，调用方（确认、提交文件）自己的结果不受影响。
 * 同一工作项已经有进行中的同环节交接时跳过（例如 design 和 plan 都确认了，不给开发 bot 派两单），写 route.auto.skipped。
 * 其余防重沿用交接自己的（同一文件同一承办人只允许一个进行中的交接）；规则表没有可派 bot 时由路由转人，这里不额外处理。
 */
export async function autoRoute(c: Collab, ctx: Ctx, sourceRef: string, via: 'confirm' | 'artifact_put'): Promise<AutoRouteResult> {
  const [workItem] = sourceRef.split('/') as [string]
  const log = async (kind: 'route.auto' | 'route.auto.skipped' | 'route.auto.failed', data: Record<string, unknown>) => {
    try {
      await c.audit.append(kind, ctx, { workItem, ref: sourceRef, via, ...data })
    } catch {
      // 审计写不进去不能影响确认 / 提交本身
    }
  }
  const skipped = async (reason: string): Promise<AutoRouteResult> => {
    await log('route.auto.skipped', { reason })
    return { result: 'skipped', reason }
  }
  try {
    const { decision } = await c.handoffs.peek(sourceRef, 'template', workItem)
    if (!decision.target) return await skipped(decision.reason)
    const step = decision.target.role
    if (step) {
      const busy = (await c.handoffs.list({ workItem })).find(h => WORKING_STATES.includes(h.state) && h.assignee.role === step)
      if (busy) return await skipped(`同一工作项已有进行中的 ${step} 环节交接 ${busy.id}（${busy.state}），不再重复开`)
    }
    const h = await c.handoffs.create(ctx, { workItem, trigger: 'template', source: sourceRef })
    await log('route.auto', { handoffId: h.id, assignee: h.assignee, round: h.round })
    return { result: 'created', handoffId: h.id }
  } catch (error) {
    if (error instanceof CollabError && (error.code === 'DUPLICATE_HANDOFF' || error.code === 'NOT_ROUTABLE')) return skipped(error.message)
    const reason = (error as Error).message
    await log('route.auto.failed', { reason, ...(error instanceof CollabError ? { code: error.code } : {}) })
    return { result: 'failed', reason }
  }
}

/** 产出方已经提交、在等审核的交接状态：人确认了它的产出，这一棒就做完了。 */
const SUBMITTED_STATES: readonly HandoffState[] = ['needs_review', 'in_review']

/**
 * 人确认 requirement / design / plan 之后，把同一工作项上「产出方」的旧交接结案：停在 needs_review / in_review、
 * 引用了这份被确认文件（提交审核时带的产出里有它，或随交接给的文件里有它）的交接，用确认人的身份推进到 done。
 * 状态机里产出方只能走到 needs_review，没人去做最后两步，交接会一直留在 bot 的 handoff_get(active) 里。
 * 永远不抛异常：结案失败只写审计 route.auto.close.failed，确认本身不受影响。
 */
async function closeProducerHandoffs(c: Collab, ctx: Ctx, manifest: Manifest, ref: string): Promise<void> {
  const base = { workItem: manifest.workItem, ref, via: 'confirm' }
  const note = async (kind: 'route.auto.closed' | 'route.auto.close.failed', data: Record<string, unknown>) => {
    try {
      await c.audit.append(kind, ctx, { ...base, ...data })
    } catch {
      // 审计写不进去不能影响确认本身
    }
  }
  let handoffs: Handoff[]
  try {
    handoffs = (await c.handoffs.list({ workItem: manifest.workItem })).filter(h => SUBMITTED_STATES.includes(h.state) && (h.artifactRefs.includes(ref) || h.history.some(t => t.artifactRefs.includes(ref))))
  } catch (error) {
    await note('route.auto.close.failed', { reason: (error as Error).message })
    return
  }
  for (const h of handoffs) {
    try {
      const from = h.state
      const reason = `${AUTO_CLOSE_PREFIX}${ref} 已由 ${ctx.actor.id} 确认，产出方的交接结案`
      if (from === 'needs_review') await c.handoffs.transition(ctx, h.id, 'in_review', reason)
      await c.handoffs.transition(ctx, h.id, 'done', reason)
      await note('route.auto.closed', { handoffId: h.id, from })
    } catch (error) {
      await note('route.auto.close.failed', { handoffId: h.id, reason: (error as Error).message })
    }
  }
}

/**
 * 确认 + （配置 autoRoute.onConfirm 打开时）给产出方的旧交接结案 + 自动开下一棒。后台确认接口和命令行 `artifact confirm` 都走它。
 * 确认本身出错照常抛；确认成功后结案、开棒的任何问题都只记审计，不影响返回。关着 onConfirm 时和直接调 store.confirm 完全一样（不带 route，不结案）。
 */
export async function confirmAndRoute(c: Collab, ctx: Ctx, ref: string): Promise<{ manifest: Manifest; route?: AutoRouteResult }> {
  const manifest = await c.store.confirm(ctx, ref)
  if (!HUMAN_DECIDED_TYPES.includes(manifest.type)) return { manifest }
  // 全局 autoRoute.onConfirm 打开，或者这个工作项的仓库开了接力（文件带 repo），确认后自动开下一棒；都没有就和以前完全一样
  if (!c.config.autoRoute.onConfirm && !(await relayEnabledFor(c, manifest))) return { manifest }
  await closeProducerHandoffs(c, ctx, manifest, ref)
  return { manifest, route: await autoRoute(c, ctx, ref, 'confirm') }
}

/**
 * 文件写好之后自动路由。接力仓库（relay.repos.<repo>.enabled）的 mr / review / merge / deploy / test 交给接力引擎，不看 autoRoute 的开关；
 * 其余情况和以前一样：配置 autoRoute.onMachineArtifact 打开、bot 提交 mr / review 时按规则表自动开棒，不满足返回 undefined（什么都不做）。
 * legacy = false 表示调用方本来就不能创建交接（external 没有 handoff_create），只走接力，不走规则表。
 */
export async function routeAfterPut(c: Collab, ctx: Ctx, m: Manifest, opts: { legacy?: boolean } = {}): Promise<AutoRouteResult | undefined> {
  if (m.type === 'requirement') {
    const gate = await reqGateAfterPut(c, ctx, m) // 需求门禁（启用时）：提交即检查；没启用返回 undefined，和以前一样
    if (gate) return { result: gate.result === 'created' ? 'created' : 'skipped', ...(gate.handoffId ? { handoffId: gate.handoffId } : {}), ...(gate.reason ? { reason: gate.reason } : {}), reqGate: gate }
  }
  const relay = await relayAfterPut(c, ctx, m)
  if (relay) return { result: relay.result === 'failed' ? 'failed' : relay.result === 'skipped' || relay.result === 'stale' ? 'skipped' : 'created', ...(relay.handoffId ? { handoffId: relay.handoffId } : {}), ...(relay.reason ? { reason: relay.reason } : {}), relay }
  if (opts.legacy === false || !c.config.autoRoute.onMachineArtifact || (m.type !== 'mr' && m.type !== 'review')) return undefined
  return autoRoute(c, ctx, formatRef(m.workItem, m.type, m.version), 'artifact_put')
}
