import { shaMatches } from './artifacts.ts'
import type { PutInput } from './artifacts.ts'
import type { Collab } from './collab.ts'
import type { RelayRepoConfig } from './config.ts'
import { RelayRepoSchema } from './config.ts'
import { GateStore } from './relay-gates.ts'
import type { Gate, GateKind } from './relay-gates.ts'
import { pickAssignee } from './router.ts'
import { CollabError, DeployContentSchema, MergeContentSchema, ReviewContentSchema, TERMINAL_STATES, TestContentSchema, formatRef } from './types.ts'
import type { Actor, Assignee, ArtifactType, Ctx, Handoff, Manifest, RelayInfo } from './types.ts'

/**
 * 接力引擎：bot 之间不直接喊话，交「产物」，由母舰按规则派下一棒。
 *
 *   mr → review →【关卡 merge】→ merge →【关卡 deploy】→ deploy → test → 通过：通知负责人，结束
 *                                                                       不通过：回开发（轮数可设，超了交给人）
 *
 * 只对启用了接力的仓库（relay.repos.<repo>.enabled）生效；没启用的仓库完全按原来的规则走。生产环境不在链里。
 * 状态都是现算的：工作项属于哪个仓库、当前提交（最新 mr 的 sha）、轮数（数产物）、谁占着环境（数进行中的交接），
 * 只有「关卡」是单独存的（relay-gates.ts）。引擎永远不抛异常给调用方（产物已经写好了）：出错写审计 relay.failed。
 */

/** 引擎和母舰之间的钩子，母舰启动时装上；单机用法可以不装。 */
export interface RelayHooks {
  /** 后台改过的仓库设置（优先于配置文件）；没装 = 只看配置文件。 */
  settings?: () => Promise<Record<string, RelayRepoConfig>>
  /** 给人发通知（母舰里是后台收件箱）；没装就只写审计。 */
  notify?: (person: string, text: string, workItem: string, ctx: Ctx) => Promise<void>
}

export type RelayStep = 'dev' | 'review' | 'merge' | 'deploy' | 'test'

export interface RelayResult {
  /** created = 开了交接；gate = 停在关卡等人（或自动放行后继续）；queued = 环境被占用，排队；human = 交给人；ended = 测试通过，工作项结束；stale = 针对旧提交，不处理；skipped = 什么都没做；failed = 引擎出错。 */
  result: 'created' | 'gate' | 'queued' | 'human' | 'ended' | 'stale' | 'skipped' | 'failed'
  step?: RelayStep
  handoffId?: string
  gateId?: string
  reason?: string
}

const ENGINE: Actor = { kind: 'bot', id: 'router' }
const SYSTEM_CTX: Ctx = { actor: ENGINE }
const pool = (role: 'merge' | 'deploy' | 'test'): Assignee => ({ kind: 'service', id: `role:${role}`, role })
const refOf = (m: Manifest): string => formatRef(m.workItem, m.type, m.version)
const bySha = (m: Manifest): string | undefined => m.ref?.sourceSha

// ---------- 设置 ----------

/** 某个仓库现在生效的接力设置：后台改的 > 配置文件；没有 = undefined（没启用）。 */
export async function relayRepo(c: Collab, repo: string): Promise<RelayRepoConfig | undefined> {
  const override = await c.relay.settings?.()
  const raw = override?.[repo] ?? c.config.relay.repos[repo]
  if (!raw) return undefined
  return RelayRepoSchema.parse(raw)
}

export async function relayRepos(c: Collab): Promise<Record<string, RelayRepoConfig>> {
  const out: Record<string, RelayRepoConfig> = {}
  for (const [repo, cfg] of Object.entries(c.config.relay.repos)) out[repo] = RelayRepoSchema.parse(cfg)
  for (const [repo, cfg] of Object.entries((await c.relay.settings?.()) ?? {})) out[repo] = RelayRepoSchema.parse(cfg)
  return out
}

// ---------- 工作项的接力状态（现算） ----------

interface State {
  project: string
  workItem: string
  repo: string
  cfg: RelayRepoConfig
  manifests: Manifest[]
  /** 最新的 mr 文件：当前提交以它为准。 */
  mr: Manifest
  sha: string
  mrId: string
  mrRef: string
}

/** 工作项属于哪个仓库：它第一份带仓库的文件（mr / review 等的 ref.repo，或 requirement / design / plan 的 repo）。 */
export function repoOfManifests(manifests: readonly Manifest[]): string | undefined {
  const first = [...manifests].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.version - b.version).find(m => m.ref?.repo || m.repo)
  return first?.ref?.repo ?? first?.repo
}

/** 这份刚确认的 requirement / design / plan 所在的仓库开了接力吗（工作项里任何一份带 repo 的文件都算，不用每份都写）。 */
export async function relayEnabledFor(c: Collab, m: Manifest): Promise<boolean> {
  const repo = m.repo ?? repoOfManifests(await c.store.manifestsOf(m.project, m.workItem))
  return !!repo && !!(await relayRepo(c, repo))?.enabled
}

/** 工作项属于哪个仓库：取它第一份带 repo 的文件（通常是 mr）；仓库没启用接力 / 还没有 mr = undefined。 */
async function resolve(c: Collab, workItem: string, known?: { project: string; manifests: Manifest[] }): Promise<State | undefined> {
  const project = known?.project ?? (await c.store.findProject(workItem))
  if (!project) return undefined
  const manifests = known?.manifests ?? (await c.store.manifestsOf(project, workItem))
  const repo = repoOfManifests(manifests)
  if (!repo) return undefined
  const cfg = await relayRepo(c, repo)
  if (!cfg?.enabled) return undefined
  const mr = manifests.filter(m => m.type === 'mr' && m.ref).sort((a, b) => a.version - b.version).at(-1)
  if (!mr?.ref) return undefined
  return { project, workItem, repo, cfg, manifests, mr, sha: mr.ref.sourceSha, mrId: mr.ref.mrId, mrRef: refOf(mr) }
}

async function json<T>(c: Collab, m: Manifest, schema: { safeParse: (v: unknown) => { success: boolean; data?: unknown } }): Promise<T | undefined> {
  if (m.link) return undefined
  try {
    const r = schema.safeParse(JSON.parse(await c.store.content(m)))
    return r.success ? (r.data as T) : undefined
  } catch {
    return undefined
  }
}
type ReviewC = { verdict: 'pass' | 'changes' | 'human'; sourceSha: string; mr: string; summary: string }
type MergeC = { outcome: 'merged' | 'conflict' | 'blocked' | 'rejected'; reason: string; mergedSha?: string; sourceSha?: string; reviewRef?: string; targetBranch?: string }
type DeployC = { verdict: 'ok' | 'failed'; env: string; version: string; failureKind?: 'build' | 'infra' | 'unknown'; reason?: string }
type TestC = { verdict: 'pass' | 'fail' | 'human'; env: string; version: string; summary: string; steps: Array<{ name: string; ok: boolean; detail?: string }>; suspectUnrelated?: boolean }

const reviewOf = (c: Collab, m: Manifest) => json<ReviewC>(c, m, ReviewContentSchema)
const mergeOf = (c: Collab, m: Manifest) => json<MergeC>(c, m, MergeContentSchema)
const deployOf = (c: Collab, m: Manifest) => json<DeployC>(c, m, DeployContentSchema)
const testOf = (c: Collab, m: Manifest) => json<TestC>(c, m, TestContentSchema)

/** 文件针对的开发提交：ref.sourceSha，review 没带 ref 就看内容里的 sourceSha。 */
async function shaOf(c: Collab, m: Manifest): Promise<string | undefined> {
  if (bySha(m)) return bySha(m)
  if (m.type === 'review') return (await reviewOf(c, m))?.sourceSha
  if (m.type === 'merge') return (await mergeOf(c, m))?.sourceSha
  return undefined
}

/** 负责人：配置的 owners → 确认需求的人 → defaultPerson。 */
export function ownerOf(c: Collab, workItem: string, manifests: readonly Manifest[]): string {
  const configured = c.config.owners[workItem]
  if (configured) return configured
  const confirmer = manifests.filter(m => m.type === 'requirement' && m.confirmedBy).sort((a, b) => b.version - a.version)[0]?.confirmedBy
  return confirmer ?? c.config.defaultPerson
}

async function audit(c: Collab, ctx: Ctx, kind: string, data: Record<string, unknown>): Promise<void> {
  try {
    await c.audit.append(kind, ctx, data)
  } catch {
    // 审计写不进去不能让接力停下
  }
}

async function notifyOwner(c: Collab, ctx: Ctx, st: State, text: string): Promise<void> {
  const person = ownerOf(c, st.workItem, st.manifests)
  await audit(c, ctx, 'relay.notify', { workItem: st.workItem, to: person, text })
  try {
    await c.relay.notify?.(person, text, st.workItem, ctx)
  } catch (error) {
    await audit(c, ctx, 'relay.notify.failed', { workItem: st.workItem, to: person, reason: (error as Error).message })
  }
}

// ---------- 交接 ----------

const relayInfo = (st: State, step: RelayStep, extra: Partial<RelayInfo> = {}): RelayInfo => ({ step, repo: st.repo, sha: st.sha, mr: st.mrId, env: st.cfg.env, testBranch: st.cfg.testBranch, ...extra })

async function openHandoff(c: Collab, ctx: Ctx, st: State, p: { step: RelayStep; assignee: Assignee; refs: string[]; reason: string; ruleId: string; round?: number; queued?: boolean; relay?: Partial<RelayInfo> }): Promise<Handoff> {
  return c.handoffs.createRelay(ctx, { workItem: st.workItem, assignee: p.assignee, relay: relayInfo(st, p.step, p.relay), round: p.round ?? 1, refs: p.refs, reason: p.reason, ruleId: p.ruleId, ...(p.queued ? { queued: true } : {}) })
}

const activeHandoffs = async (c: Collab, workItem: string): Promise<Handoff[]> => (await c.handoffs.list({ workItem })).filter(h => !TERMINAL_STATES.includes(h.state) && h.state !== 'failed')

/** 这一棒的交接做完了（产物到了）：结案。 */
async function settle(c: Collab, ctx: Ctx, st: State, step: RelayStep, by: Manifest): Promise<void> {
  for (const h of await activeHandoffs(c, st.workItem)) {
    if (h.relay?.step !== step || !shaMatches(h.relay.sha, st.sha) || h.assignee.kind === 'person') continue
    await c.handoffs.force(ctx, h.id, 'done', `${refOf(by)} 已交，这一棒结案`, { artifactRefs: [refOf(by)] })
  }
}

/** 环境锁：谁占着这个环境 = 有进行中的、派给服务的 deploy / test 交接（排队的 new 不算，转给人的也不算）。 */
async function envHolders(c: Collab, env: string): Promise<Handoff[]> {
  return (await c.handoffs.list({ active: true })).filter(h => h.relay && (h.relay.step === 'deploy' || h.relay.step === 'test') && h.relay.env === env && h.assignee.kind === 'service' && h.state !== 'new' && h.state !== 'failed')
}

/** 环境空闲了：放行排在最前面的 deploy（针对旧提交的直接取消）。 */
async function promote(c: Collab, ctx: Ctx, env: string): Promise<void> {
  const queued = (await c.handoffs.list({ active: true })).filter(h => h.state === 'new' && h.relay?.queued && h.relay.step === 'deploy' && h.relay.env === env).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  for (const h of queued) {
    const st = await resolve(c, h.workItem)
    if (!st || !shaMatches(st.sha, h.relay!.sha)) {
      await c.handoffs.force(ctx, h.id, 'cancelled', '排队期间提交已更新（或接力已关闭），取消')
      continue
    }
    if ((await envHolders(c, env)).some(x => x.workItem !== h.workItem)) return
    await c.handoffs.force(ctx, h.id, 'routed', `环境 ${env} 空闲，轮到它部署`, { relay: { queued: false } })
    await audit(c, ctx, 'relay.env.promote', { env, workItem: h.workItem, handoffId: h.id })
    return
  }
}

/** 交给人：开一个派给负责人的交接（带每轮的原因），并通知。 */
async function toHuman(c: Collab, ctx: Ctx, st: State, step: RelayStep, reason: string, refs: string[], detail?: string): Promise<RelayResult> {
  const person = ownerOf(c, st.workItem, st.manifests)
  const open = (await activeHandoffs(c, st.workItem)).find(h => h.assignee.kind === 'person' && h.relay?.step === step && shaMatches(h.relay.sha, st.sha) && h.relay.humanFor)
  let handoffId = open?.id
  if (!open) {
    const h = await openHandoff(c, ctx, st, { step, assignee: { kind: 'person', id: person }, refs: refs.length ? refs : [st.mrRef], reason: reason.slice(0, 200), ruleId: `relay-${step}-human`, relay: { humanFor: reason.slice(0, 200) } })
    handoffId = h.id
  }
  await audit(c, ctx, 'relay.human', { workItem: st.workItem, step, reason, handoffId })
  await notifyOwner(c, ctx, st, `${st.workItem} 的接力停在「${stepLabel(step)}」，需要你处理：${reason}${detail ? `\n${detail}` : ''}`)
  await promote(c, ctx, st.cfg.env)
  return { result: 'human', step, ...(handoffId ? { handoffId } : {}), reason }
}

const stepLabel = (s: RelayStep): string => ({ dev: '开发', review: '审核', merge: '合并', deploy: '部署', test: '测试' })[s]

/** 退回开发：原开发方是服务（自动修复）就派给它本人，是 bot 就派回同一个 bot（不可用再挑），是人就挑一个开发 bot。 */
async function toDev(c: Collab, ctx: Ctx, st: State, reason: string, refs: string[], ruleId: string): Promise<RelayResult> {
  const author = st.mr.author
  const pools = await c.handoffs.pools()
  let assignee: Assignee
  if (author.kind === 'service') assignee = { kind: 'service', id: author.id, role: 'dev' }
  else if (author.kind === 'bot' && (pools?.dev ? pools.dev.some(b => b.id === author.id && !b.blocked) : c.config.bots.dev.includes(author.id))) assignee = { kind: 'bot', id: author.id, role: 'dev' }
  else assignee = pickAssignee(c.config, 'dev', st.workItem, [], pools).assignee
  const round = st.manifests.filter(m => m.type === 'mr').length + 1
  const h = await openHandoff(c, ctx, st, { step: 'dev', assignee, refs: [st.mrRef, ...refs], reason: reason.slice(0, 200), ruleId, round })
  await audit(c, ctx, 'relay.rework', { workItem: st.workItem, handoffId: h.id, to: assignee, reason, round })
  await promote(c, ctx, st.cfg.env)
  return { result: 'created', step: 'dev', handoffId: h.id, reason }
}

// ---------- 作废：新提交到来 ----------

/** 新 mr（新 sha）到来：针对旧提交的结论、关卡、交接统统作废。 */
async function invalidate(c: Collab, ctx: Ctx, st: State, newMr: Manifest): Promise<string[]> {
  const out: string[] = []
  for (const m of st.manifests) {
    if (!['review', 'merge', 'deploy', 'test'].includes(m.type) || m.status === 'superseded') continue
    const sha = await shaOf(c, m)
    if (sha && shaMatches(sha, st.sha)) continue
    await c.store.supersede(ctx, m, refOf(newMr), `开发提交已更新为 ${st.sha.slice(0, 8)}，针对旧提交的结论作废`)
    out.push(refOf(m))
  }
  for (const g of await c.relay.gates.listIn(st.project, st.workItem)) {
    if (g.state !== 'pending' || shaMatches(g.sha, st.sha)) continue
    await c.relay.gates.decide(g.id, { state: 'superseded', decidedBy: 'router', reason: `开发提交已更新为 ${st.sha.slice(0, 8)}，关卡作废` })
    await audit(c, ctx, 'relay.gate.superseded', { gateId: g.id, workItem: st.workItem, sha: g.sha, newSha: st.sha })
    out.push(g.id)
  }
  let released = false
  for (const h of await activeHandoffs(c, st.workItem)) {
    if (!h.relay || !['review', 'merge', 'deploy', 'test'].includes(h.relay.step) || shaMatches(h.relay.sha, st.sha) || h.assignee.kind === 'person') continue
    await c.handoffs.force(ctx, h.id, 'cancelled', `开发提交已更新为 ${st.sha.slice(0, 8)}，针对旧提交的交接作废`)
    out.push(h.id)
    if (h.relay.step === 'deploy' || h.relay.step === 'test') released = true
  }
  if (released) await promote(c, ctx, st.cfg.env)
  if (out.length) await audit(c, ctx, 'relay.invalidate', { workItem: st.workItem, newSha: st.sha, by: refOf(newMr), invalidated: out })
  return out
}

// ---------- 各棒 ----------

/** 开发交了 mr：作废旧提交的下游，结案开发的返工交接，交给审核。 */
async function onMr(c: Collab, ctx: Ctx, st: State, m: Manifest): Promise<RelayResult> {
  if (refOf(m) !== st.mrRef) return { result: 'skipped', reason: '不是当前最新的 mr' }
  await invalidate(c, ctx, st, m)
  for (const h of await activeHandoffs(c, st.workItem)) {
    if (h.relay?.step === 'dev' && h.assignee.kind !== 'person') await c.handoffs.force(ctx, h.id, 'done', `开发已交新的 ${refOf(m)}，返工结案`, { artifactRefs: [refOf(m)] })
  }
  const dup = (await c.handoffs.list({ workItem: st.workItem })).find(h => h.relay?.step === 'review' && shaMatches(h.relay.sha, st.sha) && h.state !== 'cancelled')
  if (dup) return { result: 'skipped', step: 'review', handoffId: dup.id, reason: `同一提交已经有审核交接 ${dup.id}` }
  const pools = await c.handoffs.pools()
  const picked = pickAssignee(c.config, 'review', st.workItem, [], pools)
  const rounds = (await reviewCount(c, st, () => true)) + 1
  const h = await openHandoff(c, ctx, st, { step: 'review', assignee: picked.assignee, refs: [st.mrRef], reason: picked.fellBack ? `MR 已产出，审核角色没有可派的 bot，转人工${picked.why ? `（${picked.why}）` : ''}` : `MR 已产出，交给审核（${picked.why ?? picked.assignee.id}）`, ruleId: picked.fellBack ? 'relay-mr-no-bot' : 'relay-mr', round: rounds })
  return { result: 'created', step: 'review', handoffId: h.id }
}

async function reviewCount(c: Collab, st: State, want: (v: ReviewC) => boolean): Promise<number> {
  let n = 0
  for (const m of st.manifests.filter(x => x.type === 'review')) {
    const v = await reviewOf(c, m)
    if (v && want(v)) n += 1
  }
  return n
}

async function onReview(c: Collab, ctx: Ctx, st: State, m: Manifest): Promise<RelayResult> {
  const v = await reviewOf(c, m)
  if (!v) return { result: 'failed', reason: 'review 内容读不出来' }
  await settle(c, ctx, st, 'review', m)
  if (v.verdict === 'pass') return openGate(c, ctx, st, 'merge', { reviewRef: refOf(m) })
  if (v.verdict === 'human') return toHuman(c, ctx, st, 'review', `审核认为需要人工处理：${v.summary}`, [refOf(m)])
  const limit = st.cfg.rounds.review ?? c.config.maxReviewRounds
  const n = await reviewCount(c, st, x => x.verdict === 'changes')
  if (n >= limit) return toHuman(c, ctx, st, 'review', `审核已要求修改 ${n} 轮（上限 ${limit} 轮），转人工`, [refOf(m)], await roundsDetail(c, st, 'review'))
  return toDev(c, ctx, st, `审核要求修改（第 ${n}/${limit} 轮），退回开发`, [refOf(m)], 'relay-review-changes')
}

/** 关卡：按仓库设置，要人确认就停下，auto 就记一条自动放行的记录继续。 */
async function openGate(c: Collab, ctx: Ctx, st: State, kind: GateKind, extra: { reviewRef?: string; mergeRef?: string; mergedSha?: string }): Promise<RelayResult> {
  const auto = (kind === 'merge' ? st.cfg.gates.merge : st.cfg.gates.deploy) === 'auto'
  const gate = await c.relay.gates.create({ project: st.project, workItem: st.workItem, kind, state: auto ? 'confirmed' : 'pending', auto, repo: st.repo, mr: st.mrId, sha: st.sha, ...extra, env: st.cfg.env, testBranch: st.cfg.testBranch, ...(auto ? { decidedBy: 'auto', decidedAt: c.now().toISOString() } : {}) })
  await audit(c, ctx, 'relay.gate.open', { gateId: gate.id, workItem: st.workItem, gateKind: kind, auto, sha: st.sha })
  if (!auto) {
    await notifyOwner(c, ctx, st, `${gate.id}：${st.workItem} 的 ${kind === 'merge' ? `审核已通过，等你确认合并到 ${st.cfg.testBranch}` : `已合并，等你确认部署到 ${st.cfg.env} 环境`}（MR ${st.mrId}，提交 ${st.sha.slice(0, 8)}）。在后台「待处理关卡」里确认或驳回。`)
    return { result: 'gate', gateId: gate.id, reason: '等人确认' }
  }
  const next = await afterGate(c, ctx, st, gate)
  return { ...next, gateId: gate.id }
}

/** 关卡过了：开下一棒（merge 关卡 → 合并；deploy 关卡 → 部署）。 */
async function afterGate(c: Collab, ctx: Ctx, st: State, gate: Gate): Promise<RelayResult> {
  if (gate.kind === 'merge') {
    const h = await openHandoff(c, ctx, st, { step: 'merge', assignee: pool('merge'), refs: [st.mrRef, ...(gate.reviewRef ? [gate.reviewRef] : [])], reason: `${gate.id} ${gate.auto ? '按设置自动放行' : '已确认'}，交给合并（合并到 ${st.cfg.testBranch}）`, ruleId: 'relay-merge-gate' })
    return { result: 'created', step: 'merge', handoffId: h.id }
  }
  const refs = [st.mrRef, ...(gate.mergeRef ? [gate.mergeRef] : [])]
  const busy = (await envHolders(c, st.cfg.env)).find(h => h.workItem !== st.workItem)
  const version = gate.mergedSha ?? st.sha
  const h = await openHandoff(c, ctx, st, { step: 'deploy', assignee: pool('deploy'), refs, reason: busy ? `${gate.id} ${gate.auto ? '按设置自动放行' : '已确认'}，但环境 ${st.cfg.env} 正被 ${busy.workItem} 占用，排队` : `${gate.id} ${gate.auto ? '按设置自动放行' : '已确认'}，交给部署（${st.cfg.env}，版本 ${version.slice(0, 8)}）`, ruleId: 'relay-deploy-gate', queued: !!busy })
  if (busy) {
    await audit(c, ctx, 'relay.env.queued', { env: st.cfg.env, workItem: st.workItem, handoffId: h.id, heldBy: busy.workItem })
    return { result: 'queued', step: 'deploy', handoffId: h.id, reason: `环境 ${st.cfg.env} 被 ${busy.workItem} 占用` }
  }
  return { result: 'created', step: 'deploy', handoffId: h.id }
}

async function onMerge(c: Collab, ctx: Ctx, st: State, m: Manifest): Promise<RelayResult> {
  const v = await mergeOf(c, m)
  if (!v) return { result: 'failed', reason: 'merge 内容读不出来' }
  await settle(c, ctx, st, 'merge', m)
  if (v.outcome === 'merged') {
    if (!v.mergedSha) return toHuman(c, ctx, st, 'merge', '合并记录里没有合并后的提交（mergedSha），没法部署', [refOf(m)])
    return openGate(c, ctx, st, 'deploy', { mergeRef: refOf(m), mergedSha: v.mergedSha })
  }
  if (v.outcome === 'conflict') {
    const n = (await Promise.all(st.manifests.filter(x => x.type === 'merge').map(x => mergeOf(c, x)))).filter(x => x?.outcome === 'conflict').length
    if (n >= 2) return toHuman(c, ctx, st, 'merge', `合并冲突第 ${n} 次（只自动退回开发 1 次），转人工：${v.reason}`, [refOf(m)])
    return toDev(c, ctx, st, `合并有冲突，退回开发：${v.reason}`, [refOf(m)], 'relay-merge-conflict')
  }
  return toHuman(c, ctx, st, 'merge', `合并没有完成（${v.outcome}）：${v.reason}`, [refOf(m)])
}

async function onDeploy(c: Collab, ctx: Ctx, st: State, m: Manifest): Promise<RelayResult> {
  const v = await deployOf(c, m)
  if (!v) return { result: 'failed', reason: 'deploy 内容读不出来' }
  if (v.verdict === 'ok') {
    // 先开测试的交接、再给部署结案：环境锁一直在这个工作项手里，不会被排队的别人插进来
    const refs = [st.mrRef, refOf(m)]
    const merge = st.manifests.filter(x => x.type === 'merge' && x.status !== 'superseded').at(-1)
    if (merge) refs.push(refOf(merge))
    const h = await openHandoff(c, ctx, st, { step: 'test', assignee: pool('test'), refs, reason: `已部署到 ${v.env}（版本 ${v.version.slice(0, 8)}），交给端到端测试`, ruleId: 'relay-deploy-ok', relay: { env: v.env } })
    await settle(c, ctx, st, 'deploy', m)
    return { result: 'created', step: 'test', handoffId: h.id }
  }
  await settle(c, ctx, st, 'deploy', m)
  // 失败：占着的环境放掉
  let res: RelayResult
  if (v.failureKind === 'build') {
    const n = (await Promise.all(st.manifests.filter(x => x.type === 'deploy').map(x => deployOf(c, x)))).filter(x => x?.verdict === 'failed' && x.failureKind === 'build').length
    res = n >= 2 ? await toHuman(c, ctx, st, 'deploy', `部署因本次代码编译不过失败第 ${n} 次（只自动退回开发 1 次），转人工：${v.reason ?? ''}`, [refOf(m)]) : await toDev(c, ctx, st, `部署失败，日志显示是本次代码编译不过，退回开发${v.reason ? `：${v.reason}` : ''}`, [refOf(m)], 'relay-deploy-build')
  } else res = await toHuman(c, ctx, st, 'deploy', `部署失败（${v.failureKind ?? 'unknown'}）：${v.reason ?? '见部署产物里的日志链接'}`, [refOf(m)])
  await promote(c, ctx, v.env)
  return res
}

async function roundsDetail(c: Collab, st: State, kind: 'test' | 'review'): Promise<string> {
  const lines: string[] = []
  for (const m of st.manifests.filter(x => x.type === kind)) {
    if (kind === 'test') {
      const v = await testOf(c, m)
      if (v && v.verdict !== 'pass') lines.push(`第 ${lines.length + 1} 轮（${refOf(m)}，${v.verdict}）：${v.summary}${v.steps.filter(s => !s.ok).length ? `；失败步骤：${v.steps.filter(s => !s.ok).map(s => `${s.name}${s.detail ? `（${s.detail}）` : ''}`).join('、')}` : ''}`)
    } else {
      const v = await reviewOf(c, m)
      if (v && v.verdict === 'changes') lines.push(`第 ${lines.length + 1} 轮（${refOf(m)}）：${v.summary}`)
    }
  }
  return lines.join('\n')
}

async function onTest(c: Collab, ctx: Ctx, st: State, m: Manifest): Promise<RelayResult> {
  const v = await testOf(c, m)
  if (!v) return { result: 'failed', reason: 'test 内容读不出来' }
  await settle(c, ctx, st, 'test', m)
  let res: RelayResult
  if (v.verdict === 'pass') {
    await audit(c, ctx, 'relay.done', { workItem: st.workItem, sha: st.sha, ref: refOf(m), env: v.env })
    await notifyOwner(c, ctx, st, `测试环境已验收：${st.workItem}（MR ${st.mrId}，提交 ${st.sha.slice(0, 8)}）在 ${v.env} 环境通过端到端测试。${v.summary ? `\n${v.summary}` : ''}\n上线由人按现有流程做。`)
    res = { result: 'ended', step: 'test', reason: '测试环境已验收' }
  } else {
    const n = (await Promise.all(st.manifests.filter(x => x.type === 'test').map(x => testOf(c, x)))).filter(x => x && x.verdict !== 'pass').length
    const limit = st.cfg.rounds.test
    if (n >= limit) res = await toHuman(c, ctx, st, 'test', `端到端测试已不通过 ${n} 轮（上限 ${limit} 轮），停止自动循环，转人工`, [refOf(m)], await roundsDetail(c, st, 'test'))
    else res = await toDev(c, ctx, st, `端到端测试${v.verdict === 'human' ? '要人看' : '不通过'}（第 ${n}/${limit} 轮）：${v.summary}`.slice(0, 200), [refOf(m)], 'relay-test-fail')
  }
  await promote(c, ctx, v.env)
  return res
}

// ---------- 入口 ----------

/**
 * 一份接力产物（mr / review / merge / deploy / test）写好之后调用：按规则开下一棒。
 * 这个工作项的仓库没启用接力 = 返回 undefined（调用方走原来的规则）。永远不抛异常。
 */
export async function relayAfterPut(c: Collab, ctx: Ctx, m: Manifest): Promise<RelayResult | undefined> {
  if (!['mr', 'review', 'merge', 'deploy', 'test'].includes(m.type)) return undefined
  let st: State | undefined
  try {
    st = await resolve(c, m.workItem)
    if (!st) return undefined
    const sha = await shaOf(c, m)
    if (m.type !== 'mr' && sha && !shaMatches(sha, st.sha)) {
      await audit(c, ctx, 'relay.stale', { workItem: st.workItem, ref: refOf(m), sha, currentSha: st.sha })
      return { result: 'stale', reason: `${refOf(m)} 针对旧提交 ${sha.slice(0, 8)}，当前是 ${st.sha.slice(0, 8)}` }
    }
    const handlers = { mr: onMr, review: onReview, merge: onMerge, deploy: onDeploy, test: onTest } as const
    const result = await handlers[m.type as keyof typeof handlers](c, ctx, st, m)
    await audit(c, ctx, 'relay.route', { workItem: st.workItem, ref: refOf(m), ...result })
    return result
  } catch (error) {
    const reason = (error as Error).message
    await audit(c, ctx, 'relay.failed', { workItem: m.workItem, ref: refOf(m), reason, ...(error instanceof CollabError ? { code: error.code } : {}) })
    return { result: 'failed', reason }
  }
}

/**
 * 写入前的检查（装在 ArtifactStore.guard 上）：接力仓库的工作项里，针对旧提交的 review / merge / deploy / test 直接拒绝（STALE_SHA）；
 * merge 成功的记录还必须有已确认（或自动放行）的 merge 关卡，和一份针对当前提交、没被作废的审核通过结论。
 */
export async function relayGuard(c: Collab, ctx: Ctx, input: PutInput): Promise<void> {
  if (!['review', 'merge', 'deploy', 'test'].includes(input.type) || input.content === undefined) return
  const st = await resolve(c, input.workItem)
  if (!st) return
  let content: Record<string, unknown> = {}
  try {
    content = JSON.parse(input.content) as Record<string, unknown>
  } catch {
    return // 内容格式的错误由 validateContent 报
  }
  const sha = input.ref?.sourceSha ?? (typeof content.sourceSha === 'string' ? content.sourceSha : undefined)
  const stale = async (message: string): Promise<never> => {
    await audit(c, ctx, 'relay.stale.denied', { workItem: st.workItem, type: input.type, sha, currentSha: st.sha, reason: message })
    throw new CollabError('STALE_SHA', message)
  }
  if (sha && !shaMatches(sha, st.sha)) await stale(`${input.type} 针对的提交是 ${sha.slice(0, 8)}，但工作项 ${st.workItem} 当前的提交是 ${st.sha.slice(0, 8)}（有了新提交，旧提交的结论作废），请针对当前提交重做`)
  if (input.type !== 'merge' || content.outcome !== 'merged') return
  const reviewRef = typeof content.reviewRef === 'string' ? content.reviewRef : undefined
  const reviews = st.manifests.filter(m => m.type === 'review')
  const target = reviewRef ? reviews.find(m => refOf(m) === reviewRef) : undefined
  if (reviewRef && !target) throw new CollabError('NO_REVIEW', `reviewRef ${reviewRef} 不是这个工作项的审核结论`)
  const candidates = target ? [target] : reviews.filter(m => m.status !== 'superseded')
  let pass: Manifest | undefined
  for (const m of candidates) {
    const v = await reviewOf(c, m)
    if (v?.verdict === 'pass' && shaMatches(v.sourceSha, st.sha)) pass = m
  }
  if (!pass || pass.status === 'superseded') await stale(reviewRef ? `reviewRef ${reviewRef} 的结论已经作废或针对旧提交，不能依据它合并` : `没有针对当前提交 ${st.sha.slice(0, 8)} 的审核通过结论，不能合并`)
  const gates = await c.relay.gates.listIn(st.project, st.workItem)
  if (!gates.some(g => g.kind === 'merge' && g.state === 'confirmed' && shaMatches(g.sha, st.sha))) throw new CollabError('NO_GATE', `没有针对当前提交 ${st.sha.slice(0, 8)} 已确认的合并关卡（先在「待处理关卡」里确认，或把该仓库的合并关卡设成 auto）`)
}

// ---------- 关卡：确认 / 驳回 ----------

export async function decideGate(c: Collab, ctx: Ctx, id: string, decision: 'approve' | 'reject', reason?: string): Promise<{ gate: Gate; next?: RelayResult }> {
  if (ctx.actor.kind !== 'person') {
    await audit(c, ctx, 'relay.gate.denied', { gateId: id, reason: '只有人能确认关卡' })
    throw new CollabError('GATE_DENIED', `只有人能确认或驳回关卡，${ctx.actor.kind}:${ctx.actor.id} 不行`)
  }
  if (decision === 'reject' && !reason?.trim()) throw new CollabError('REASON_REQUIRED', '驳回关卡必须写理由')
  const gate = await c.relay.gates.get(id)
  if (gate.state === 'superseded') throw new CollabError('STALE_SHA', `${id} 针对的提交 ${gate.sha.slice(0, 8)} 已经被新提交取代，结论作废，不能确认（${gate.reason ?? ''}）`.trim())
  const st = await resolve(c, gate.workItem)
  if (gate.state === 'pending' && (!st || !shaMatches(st.sha, gate.sha))) {
    await c.relay.gates.decide(id, { state: 'superseded', decidedBy: 'router', reason: '开发提交已更新' })
    throw new CollabError('STALE_SHA', `${id} 针对的提交 ${gate.sha.slice(0, 8)} 已经不是当前提交${st ? ` ${st.sha.slice(0, 8)}` : ''}，不能确认`)
  }
  const decided = await c.relay.gates.decide(id, { state: decision === 'approve' ? 'confirmed' : 'rejected', decidedBy: ctx.actor.id, ...(reason?.trim() ? { reason: reason.trim() } : {}) })
  await audit(c, ctx, decision === 'approve' ? 'relay.gate.approve' : 'relay.gate.reject', { gateId: id, workItem: gate.workItem, gateKind: gate.kind, sha: gate.sha, ...(reason?.trim() ? { reason: reason.trim() } : {}) })
  const s = st!
  try {
    if (decision === 'approve') return { gate: decided, next: await afterGate(c, ctx, s, decided) }
    return { gate: decided, next: await toHuman(c, ctx, s, gate.kind, `${id} 被驳回：${reason!.trim()}`, [decided.reviewRef ?? decided.mergeRef ?? s.mrRef]) }
  } catch (error) {
    await audit(c, ctx, 'relay.failed', { workItem: gate.workItem, gateId: id, reason: (error as Error).message })
    return { gate: decided, next: { result: 'failed', reason: (error as Error).message } }
  }
}

/** 有人（或服务）把接力环节的交接标成失败 / 阻塞：没有产物可以路由，转人。 */
export async function relayHandoffStopped(c: Collab, ctx: Ctx, h: Handoff, reason: string): Promise<RelayResult | undefined> {
  if (!h.relay || h.assignee.kind === 'person') return undefined
  try {
    const st = await resolve(c, h.workItem)
    if (!st || !shaMatches(st.sha, h.relay.sha)) return undefined
    const res = await toHuman(c, ctx, st, h.relay.step, `${h.assignee.kind}:${h.assignee.id} 没能完成「${stepLabel(h.relay.step)}」：${reason}`, [st.mrRef])
    if (h.relay.step === 'deploy' || h.relay.step === 'test') await promote(c, ctx, h.relay.env ?? st.cfg.env)
    return res
  } catch (error) {
    await audit(c, ctx, 'relay.failed', { workItem: h.workItem, handoffId: h.id, reason: (error as Error).message })
    return { result: 'failed', reason: (error as Error).message }
  }
}

// ---------- 超时 ----------

/**
 * 扫一遍接力环节的交接：超过 relay.timeoutMinutes 没人领取 / 没做完的，bot 改派给同角色的别的 bot（没有就转人），服务直接转人。
 * 排队的（new）不算；已经派给人的不管。返回处理了几个。
 */
export async function relaySweep(c: Collab, ctx: Ctx = SYSTEM_CTX): Promise<number> {
  const now = c.now().getTime()
  let n = 0
  for (const h of await c.handoffs.list({ active: true })) {
    if (!h.relay || h.assignee.kind === 'person' || (h.state !== 'routed' && h.state !== 'in_progress')) continue
    try {
      const st = await resolve(c, h.workItem)
      if (!st || !shaMatches(st.sha, h.relay.sha)) continue
      const limitMs = st.cfg.routedTimeoutSec ? st.cfg.routedTimeoutSec * 1000 : c.config.relay.timeoutMinutes * 60_000 // 仓库单独设了秒数就用它
      if (now - Date.parse(h.updatedAt) < limitMs) continue
      const waited = Math.round((now - Date.parse(h.updatedAt)) / 1000)
      const minutes = waited >= 120 ? `${Math.round(waited / 60)} 分钟` : `${waited} 秒`
      const limitText = st.cfg.routedTimeoutSec ? `${st.cfg.routedTimeoutSec} 秒` : `${c.config.relay.timeoutMinutes} 分钟`
      if (h.assignee.kind === 'bot' && h.assignee.role) {
        const tried = [...new Set(h.routing.map(r => r.target?.id).filter((x): x is string => !!x))]
        const picked = pickAssignee(c.config, h.assignee.role as 'dev' | 'review', h.workItem, tried, await c.handoffs.pools())
        if (!picked.fellBack) {
          await c.handoffs.force(ctx, h.id, 'routed', `${h.assignee.id} ${minutes}没有动静，改派给 ${picked.assignee.id}`, { assignee: picked.assignee })
          await audit(c, ctx, 'relay.timeout', { workItem: h.workItem, handoffId: h.id, action: 'reassign', from: h.assignee.id, to: picked.assignee.id })
          n += 1
          continue
        }
      }
      await c.handoffs.force(ctx, h.id, 'cancelled', `${h.assignee.id} ${minutes}没有处理，超时取消，转人`)
      await audit(c, ctx, 'relay.timeout', { workItem: h.workItem, handoffId: h.id, action: 'human', from: h.assignee.id })
      await toHuman(c, ctx, st, h.relay.step, `${h.assignee.kind === 'service' ? `${stepLabel(h.relay.step)}服务` : h.assignee.id} ${minutes}没有处理（上限 ${limitText}），交给人`, [st.mrRef])
      n += 1
    } catch (error) {
      await audit(c, ctx, 'relay.failed', { workItem: h.workItem, handoffId: h.id, reason: (error as Error).message })
    }
  }
  return n
}

// ---------- 给看板 / 后台用的事实 ----------

export interface RelayFacts {
  enabled: boolean
  repo: string
  sha: string
  env: string
  testBranch: string
  gates: Gate[]
  /** 测试通过、工作项结束的时间（针对当前提交、没被作废的 test 通过结论）；没结束 = null。 */
  endedAt: string | null
}

export async function relayFacts(c: Collab, workItem: string): Promise<RelayFacts | undefined> {
  const st = await resolve(c, workItem)
  if (!st) return undefined
  let endedAt: string | null = null
  for (const m of st.manifests.filter(x => x.type === 'test' && x.status !== 'superseded')) {
    const v = await testOf(c, m)
    const sha = bySha(m)
    if (v?.verdict === 'pass' && sha && shaMatches(sha, st.sha) && (!endedAt || m.createdAt > endedAt)) endedAt = m.createdAt
  }
  return { enabled: true, repo: st.repo, sha: st.sha, env: st.cfg.env, testBranch: st.cfg.testBranch, gates: await c.relay.gates.listIn(st.project, st.workItem), endedAt }
}

/**
 * 画接力实况图要的事实（后台 admin-api 用，deriveRelayGraph 的输入）：仓库、测试环境、负责人、两个循环的轮数上限、关卡。
 * 只读，不读文件正文；调用方已经读过这个工作项的 manifest 时传进来（known），省得再扫一遍磁盘。仓库没启用接力 = undefined。
 */
export async function relayGraphFacts(c: Collab, workItem: string, known?: { project: string; manifests: Manifest[] }): Promise<{ repo: string; env: string; owner: string; rounds: { review: number; test: number }; gates: Gate[] } | undefined> {
  const st = await resolve(c, workItem, known)
  if (!st) return undefined
  return { repo: st.repo, env: st.cfg.env, owner: ownerOf(c, workItem, st.manifests), rounds: { review: st.cfg.rounds.review ?? c.config.maxReviewRounds, test: st.cfg.rounds.test }, gates: await c.relay.gates.listIn(st.project, workItem) }
}

export type { ArtifactType }
export { GateStore }
