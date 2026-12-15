import { shaMatches } from './artifacts.ts'
import type { PutInput } from './artifacts.ts'
import type { Collab } from './collab.ts'
import type { RelayRepoConfig } from './config.ts'
import { RelayRepoSchema } from './config.ts'
import { createHash } from 'node:crypto'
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
  /** 「需要人」的事件（0.7.0，给钉钉桥拉的事件流）；母舰装上，单机用法不装。 */
  emit?: (event: RelayEmit, ctx: Ctx) => Promise<void>
  /** 这个人开了「无人值守」吗（0.7.0，契约 7.7）；没装 = 都没开。 */
  presence?: (person: string) => Promise<boolean>
  /** 这个工作项有没有挂着的申诉（申诉中不自动放行、不新开返工）。 */
  appealPending?: (workItem: string) => Promise<boolean>
  /** 仓库交付卡（0.9.1）：生效卡上的测试分支和测试环境，盖过接力设置里的这两项；没装 = 只看接力设置。 */
  cards?: () => Promise<Record<string, { testBranch: string; env: string }>>
}

/** 引擎发出的一个「需要人」的事件（还没有补全负责人、链接、收件人；母舰的事件服务补）。契约 7.3。 */
export interface RelayEmit {
  type: string
  workItem: string
  repo: string
  /** 这件事归哪个角色：merge = 合并人，test = 测试负责人，release = 上线负责人。 */
  role: 'merge' | 'test' | 'release'
  text: string
  round?: number
  detail?: Record<string, unknown>
  gate?: { id: string; kind: GateKind; sha: string; targetBranch?: string; state: string }
  mr?: { id: string }
  actions?: string[]
  /** 紧急（夜间也发）；不给按类型默认。 */
  urgent?: boolean
  of?: string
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
  const card = (await c.relay.cards?.())?.[repo]
  return RelayRepoSchema.parse(card ? { ...(raw as object), testBranch: card.testBranch, env: card.env } : raw)
}

/** opts.cards = false：不套交付卡（只看配置文件 + 后台改过的设置）。后台保存接力设置时用它，免得把卡上的值写进管理员覆盖里。 */
export async function relayRepos(c: Collab, opts: { cards?: boolean } = {}): Promise<Record<string, RelayRepoConfig>> {
  const out: Record<string, RelayRepoConfig> = {}
  for (const [repo, cfg] of Object.entries(c.config.relay.repos)) out[repo] = RelayRepoSchema.parse(cfg)
  for (const [repo, cfg] of Object.entries((await c.relay.settings?.()) ?? {})) out[repo] = RelayRepoSchema.parse(cfg)
  if (opts.cards === false) return out
  // 有生效的交付卡：测试分支和测试环境以卡为准（母舰和 relay-bots 读同一张卡，不会对不上）
  for (const [repo, card] of Object.entries((await c.relay.cards?.()) ?? {})) if (out[repo]) out[repo] = RelayRepoSchema.parse({ ...out[repo], testBranch: card.testBranch, env: card.env })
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
type ReviewC = { verdict: 'pass' | 'changes' | 'human'; sourceSha: string; mr: string; summary: string; findings: Array<{ level: string; file?: string; line?: number; text: string }> }
type MergeC = { outcome: 'merged' | 'conflict' | 'blocked' | 'rejected'; reason: string; mergedSha?: string; sourceSha?: string; reviewRef?: string; targetBranch?: string }
type DeployC = { verdict: 'ok' | 'failed'; env: string; version: string; failureKind?: 'build' | 'infra' | 'unknown'; reason?: string; pipelineUrl?: string }
type TestC = { verdict: 'pass' | 'fail' | 'human'; env: string; version: string; summary: string; steps: Array<{ name: string; ok: boolean; detail?: string; screenshot?: string }>; links?: unknown[]; suspectUnrelated?: boolean }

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

async function emit(c: Collab, ctx: Ctx, st: State, type: string, p: Omit<RelayEmit, 'type' | 'workItem' | 'repo' | 'mr'>): Promise<void> {
  if (!c.relay.emit) return
  try {
    await c.relay.emit({ type, workItem: st.workItem, repo: st.repo, mr: { id: st.mrId }, ...p }, ctx)
  } catch (error) {
    await audit(c, ctx, 'relay.emit.failed', { workItem: st.workItem, eventType: type, reason: (error as Error).message })
  }
}

/** 把 roundsDetail 的「第 N 轮（…）：…」行拆成 [{ round, reason }]。 */
const roundList = (detail?: string): Array<{ round: number; reason: string }> =>
  (detail ?? '')
    .split('\n')
    .map(l => /^第 ([0-9]+) 轮[^：]*：(.*)$/.exec(l))
    .filter((m): m is RegExpExecArray => !!m)
    .slice(-10)
    .map(m => ({ round: Number(m[1]), reason: m[2]!.slice(0, 200) }))

export type RelayRole = 'merge' | 'test' | 'release'

/** 一个角色现在的主人 / 备份人 / 仓库负责人：仓库设置里写了就用，没写 = ownerOf() 找的那个人（三个都是他）。 */
export function rolePeople(c: Collab, cfg: RelayRepoConfig, workItem: string, manifests: readonly Manifest[], role: RelayRole, globalLead?: string): { owner: string; backup: string; lead: string } {
  const fallback = ownerOf(c, workItem, manifests)
  const entry = cfg.people?.[role]
  const owner = entry?.owner ?? fallback
  // 仓库没配 people：备份人 = 主人（和 0.6.6 一样），最后一级 = 全局负责人（relay.global.lead，默认 defaultPerson）
  const lead = cfg.people?.lead ?? (cfg.people ? entry?.backup ?? owner : (globalLead ?? owner))
  return { owner, backup: entry?.backup ?? cfg.people?.lead ?? owner, lead }
}

const norm = (t: string | undefined): string => (t ?? '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 80)
const hash8 = (t: string): string => createHash('sha256').update(t).digest('hex').slice(0, 8)

/** 失败指纹（契约 7.5）：同一循环里两次连续失败指纹相同 = 同一个失败。 */
export function testFingerprint(v: TestC): string {
  const f = v.steps.find(x => !x.ok)
  return `t:${f ? `${f.name}|${norm(f.detail ?? v.summary)}` : norm(v.summary)}`
}
export function reviewFingerprint(v: ReviewContentLike): string {
  const must = v.findings.filter(x => x.level === 'must').map(x => `${x.file ?? ''}|${norm(x.text)}`).sort()
  return `r:${hash8(must.join('\n'))}`
}
type ReviewContentLike = { findings: Array<{ level: string; file?: string; text: string }> }

/** 打回要有证据（契约 7.5）：测试 = 有失败步骤和说明，并且有截图或日志链接；审核 = 至少一条有文字的 must。 */
export const testHasEvidence = (v: TestC): boolean => v.steps.some(x => !x.ok && !!x.detail?.trim()) && (v.steps.some(x => !x.ok && !!x.screenshot) || (v.links?.length ?? 0) > 0)
export const reviewHasEvidence = (v: ReviewContentLike): boolean => v.findings.some(x => x.level === 'must' && !!x.text.trim())

interface Check {
  name: string
  ok: boolean
  detail?: string
}

/** 无人值守自动放行的 6 个条件（契约 7.7）。 */
async function unattendedChecks(c: Collab, st: State, kind: GateKind, owner: string): Promise<{ ok: boolean; checks: Check[] }> {
  const checks: Check[] = []
  const add = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, ...(detail ? { detail } : {}) })
  const reviews = st.manifests.filter(m => m.type === 'review' && m.status !== 'superseded')
  let passBy: Manifest | undefined
  for (const m of reviews) {
    const v = await reviewOf(c, m)
    if (v?.verdict === 'pass' && shaMatches(v.sourceSha, st.sha)) passBy = m
  }
  const other = !!passBy && (passBy.author.kind === 'bot' || passBy.author.kind === 'service') && !(passBy.author.kind === st.mr.author.kind && passBy.author.id === st.mr.author.id) && passBy.author.id !== owner
  add('review_by_other', other, passBy ? `审核结论作者 ${passBy.author.kind}:${passBy.author.id}` : '没有针对当前提交的审核通过结论')
  const merges = await Promise.all(st.manifests.filter(m => m.type === 'merge').map(m => mergeOf(c, m)))
  add('no_conflict', !merges.some(x => x?.outcome === 'conflict' && !!x.sourceSha && shaMatches(x.sourceSha, st.sha)))
  const reviewN = await reviewCount(c, st, x => x.verdict === 'changes')
  const testN = (await Promise.all(st.manifests.filter(m => m.type === 'test').map(m => testOf(c, m)))).filter(x => x && x.verdict !== 'pass').length
  const rlimit = st.cfg.rounds.review ?? c.config.maxReviewRounds
  add('rounds_left', reviewN < rlimit && testN < st.cfg.rounds.test, `审核 ${reviewN}/${rlimit}，测试 ${testN}/${st.cfg.rounds.test}`)
  add('no_repeat_failure', !(await hasRepeatFailure(c, st)))
  add('no_appeal', !(await c.relay.appealPending?.(st.workItem)))
  add('test_branch_only', !/^(master|main|prod|production|release.*|hotfix.*)$/i.test(st.cfg.testBranch), `测试分支 ${st.cfg.testBranch}`)
  void kind
  return { ok: checks.every(x => x.ok), checks }
}

/** 最近两次失败（同一循环）指纹相同吗。 */
async function hasRepeatFailure(c: Collab, st: State): Promise<boolean> {
  const tests = (await Promise.all(st.manifests.filter(m => m.type === 'test').sort((a, b) => a.version - b.version).map(m => testOf(c, m)))).filter((x): x is TestC => !!x && x.verdict !== 'pass')
  if (tests.length >= 2 && testFingerprint(tests[tests.length - 1]!) === testFingerprint(tests[tests.length - 2]!)) return true
  const reviews = (await Promise.all(st.manifests.filter(m => m.type === 'review').sort((a, b) => a.version - b.version).map(m => reviewOf(c, m)))).filter((x): x is ReviewC => !!x && x.verdict === 'changes')
  return reviews.length >= 2 && reviewFingerprint(reviews[reviews.length - 1] as unknown as ReviewContentLike) === reviewFingerprint(reviews[reviews.length - 2] as unknown as ReviewContentLike)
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
async function toHuman(c: Collab, ctx: Ctx, st: State, step: RelayStep, reason: string, refs: string[], detail?: string, cause = 'other'): Promise<RelayResult> {
  const person = ownerOf(c, st.workItem, st.manifests)
  const open = (await activeHandoffs(c, st.workItem)).find(h => h.assignee.kind === 'person' && h.relay?.step === step && shaMatches(h.relay.sha, st.sha) && h.relay.humanFor)
  let handoffId = open?.id
  if (!open) {
    const h = await openHandoff(c, ctx, st, { step, assignee: { kind: 'person', id: person }, refs: refs.length ? refs : [st.mrRef], reason: reason.slice(0, 200), ruleId: `relay-${step}-human`, relay: { humanFor: reason.slice(0, 200) } })
    handoffId = h.id
  }
  await audit(c, ctx, 'relay.human', { workItem: st.workItem, step, reason, handoffId })
  const limitCause = cause === 'review_changes_limit' || cause === 'test_fail_limit'
  await emit(c, ctx, st, limitCause ? 'rounds.exceeded' : 'human.required', {
    role: step === 'test' ? 'test' : 'merge',
    text: `${st.workItem} 的接力停在「${stepLabel(step)}」，需要你处理：${reason}`.slice(0, 300),
    detail: limitCause ? { loop: cause === 'test_fail_limit' ? 'test' : 'review', round: roundList(detail).length || undefined, limit: st.cfg.rounds[cause === 'test_fail_limit' ? 'test' : 'review'] ?? c.config.maxReviewRounds, lastReason: reason.slice(0, 200), rounds: roundList(detail) } : { step, cause, reason: reason.slice(0, 200), rounds: roundList(detail) },
    actions: limitCause ? ['retry', 'reject'] : ['retry', 'reject', 'appeal'],
    ...(limitCause || cause === 'no_bot' || cause === 'budget' ? { urgent: true } : {})
  })
  await notifyOwner(c, ctx, st, `${st.workItem} 的接力停在「${stepLabel(step)}」，需要你处理：${reason}${detail ? `\n${detail}` : ''}`)
  await promote(c, ctx, st.cfg.env)
  return { result: 'human', step, ...(handoffId ? { handoffId } : {}), reason }
}

const stepLabel = (s: RelayStep): string => ({ dev: '开发', review: '审核', merge: '合并', deploy: '部署', test: '测试' })[s]

/** 退回开发时带的证据（契约 7.5-2）：按结论产物填；人驳回（或合并 / 部署这类不是测试、审核的退回）= loop human + 原因。截图 / 日志是附件 id（att: 前缀去掉）。 */
async function buildEvidence(c: Collab, st: State, ref: string, reason: string, devRound: number, humanReason?: string): Promise<NonNullable<RelayInfo['evidence']>> {
  const m = st.manifests.find(x => refOf(x) === ref)
  const att = (v: unknown): string | undefined => (typeof v === 'string' && v ? (v.startsWith('att:') ? v.slice(4) : v) : undefined)
  if (!humanReason && m?.type === 'test') {
    const v = await testOf(c, m)
    if (v) {
      const failed = v.steps.filter(x => !x.ok)
      const firstLink = (v.links ?? []).map(l => (typeof l === 'string' ? l : (l as { url?: string } | null)?.url)).find(l => !!l)
      const n = (await Promise.all(st.manifests.filter(x => x.type === 'test').map(x => testOf(c, x)))).filter(x => x && x.verdict !== 'pass').length
      return { loop: 'test', ref, round: Math.max(1, n), limit: st.cfg.rounds.test, summary: v.summary.slice(0, 300), failedSteps: failed.slice(0, 10).map((x, i) => ({ name: x.name, ...(x.detail ? { detail: x.detail.slice(0, 300) } : {}), ...(att(x.screenshot) ? { screenshot: att(x.screenshot)! } : {}), ...(i === 0 && att(firstLink) ? { log: att(firstLink)! } : {}) })) }
    }
  }
  if (!humanReason && m?.type === 'review') {
    const v = await reviewOf(c, m)
    if (v) {
      const n = await reviewCount(c, st, x => x.verdict === 'changes')
      return { loop: 'review', ref, round: Math.max(1, n), limit: st.cfg.rounds.review ?? c.config.maxReviewRounds, summary: v.summary.slice(0, 300), findings: v.findings.slice(0, 30).map(f => ({ level: f.level, ...(f.file ? { file: f.file } : {}), ...((f as { line?: number }).line ? { line: (f as { line: number }).line } : {}), text: f.text.slice(0, 300) })) }
    }
  }
  return { loop: 'human', ref, round: devRound, humanReason: (humanReason ?? reason).slice(0, 300) }
}

/** 退回开发：原开发方是服务（自动修复）就派给它本人，是 bot 就派回同一个 bot（不可用再挑），是人就挑一个开发 bot。 */
async function toDev(c: Collab, ctx: Ctx, st: State, reason: string, refs: string[], ruleId: string, humanReason?: string): Promise<RelayResult> {
  const author = st.mr.author
  const pools = await c.handoffs.pools()
  let assignee: Assignee
  if (author.kind === 'service') assignee = { kind: 'service', id: author.id, role: 'dev' }
  else if (author.kind === 'bot' && (pools?.dev ? pools.dev.some(b => b.id === author.id && !b.blocked) : c.config.bots.dev.includes(author.id))) assignee = { kind: 'bot', id: author.id, role: 'dev' }
  else assignee = pickAssignee(c.config, 'dev', st.workItem, [], pools).assignee
  const round = st.manifests.filter(m => m.type === 'mr').length + 1
  const evidence = await buildEvidence(c, st, refs[refs.length - 1] ?? st.mrRef, reason, round, humanReason)
  const h = await openHandoff(c, ctx, st, { step: 'dev', assignee, refs: [st.mrRef, ...refs], reason: reason.slice(0, 200), ruleId, round, relay: { evidence } })
  await audit(c, ctx, 'relay.rework', { workItem: st.workItem, handoffId: h.id, to: assignee, reason, round })
  await emit(c, ctx, st, 'rework.sent', { role: 'merge', text: `${st.workItem} 已退回开发（第 ${round} 轮）：${reason}`.slice(0, 300), round, detail: { round, toSource: assignee.id, reason: reason.slice(0, 200), evidenceRef: refs[refs.length - 1] ?? st.mrRef }, actions: [] })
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
    if (g.kind === 'requirement' || g.state !== 'pending' || shaMatches(g.sha, st.sha)) continue // 需求关卡绑的是需求内容，不是开发提交，新提交不动它
    await c.relay.gates.decide(g.id, { state: 'superseded', decidedBy: 'router', reason: `开发提交已更新为 ${st.sha.slice(0, 8)}，关卡作废` })
    await audit(c, ctx, 'relay.gate.superseded', { gateId: g.id, workItem: st.workItem, sha: g.sha, newSha: st.sha })
    await emit(c, ctx, st, 'gate.superseded', { role: 'merge', text: `${g.id} 作废：开发提交已更新为 ${st.sha.slice(0, 8)}`, gate: { id: g.id, kind: g.kind, sha: g.sha, ...(g.testBranch ? { targetBranch: g.testBranch } : {}), state: 'superseded' }, detail: { reason: `开发提交已更新为 ${st.sha.slice(0, 8)}，关卡作废`, newSha: st.sha }, actions: [] })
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
  if (v.verdict === 'human') return toHuman(c, ctx, st, 'review', `审核认为需要人工处理：${v.summary}`, [refOf(m)], undefined, 'review_human')
  const limit = st.cfg.rounds.review ?? c.config.maxReviewRounds
  const n = await reviewCount(c, st, x => x.verdict === 'changes')
  if (!reviewHasEvidence(v)) {
    const k = (await Promise.all(st.manifests.filter(x => x.type === 'review' && x.version < m.version && x.status !== 'superseded').map(x => reviewOf(c, x)))).filter(x => x && x.verdict === 'changes' && !reviewHasEvidence(x)).length + 1
    await emit(c, ctx, st, 'evidence.missing', { role: 'merge', text: `${st.workItem} 的审核要求修改但没有具体意见，已退回审核方（第 ${k} 次）`, detail: { loop: 'review', times: k }, actions: [] })
    if (k >= 2) return toHuman(c, ctx, st, 'review', '审核连续两次要求修改但没有具体意见，转人工', [refOf(m)], undefined, 'evidence_missing')
    const picked = pickAssignee(c.config, 'review', st.workItem, [], await c.handoffs.pools())
    await openHandoff(c, ctx, st, { step: 'review', assignee: picked.assignee, refs: [st.mrRef], reason: `审核要求修改但没有具体意见，退回重做（第 ${k} 次）`, ruleId: 'relay-review-no-evidence', round: n + 1 })
    return { result: 'created', step: 'review', reason: '没有证据，退回审核' }
  }
  const prevReview = (await Promise.all(st.manifests.filter(x => x.type === 'review' && x.version < m.version).sort((a, b) => a.version - b.version).map(x => reviewOf(c, x)))).filter((x): x is ReviewC => !!x).at(-1)
  if (prevReview?.verdict === 'changes' && reviewFingerprint(prevReview) === reviewFingerprint(v)) {
    await emit(c, ctx, st, 'repeat.failure', { role: 'merge', text: `${st.workItem} 审核连续两次提出同样的问题，停止打回，转人`, detail: { loop: 'review', fingerprint: hash8(reviewFingerprint(v)), reason: v.summary.slice(0, 200) }, actions: ['retry', 'appeal'], urgent: true })
    return toHuman(c, ctx, st, 'review', `审核连续两次提出同样的问题（${v.summary.slice(0, 100)}），转人工`, [refOf(m)], await roundsDetail(c, st, 'review'), 'repeat_failure')
  }
  if (n >= limit) return toHuman(c, ctx, st, 'review', `审核已要求修改 ${n} 轮（上限 ${limit} 轮），转人工`, [refOf(m)], await roundsDetail(c, st, 'review'), 'review_changes_limit')
  return toDev(c, ctx, st, `审核要求修改（第 ${n}/${limit} 轮），退回开发`, [refOf(m)], 'relay-review-changes')
}

/** 关卡：按仓库设置，要人确认就停下，auto 就记一条自动放行的记录继续。 */
async function openGate(c: Collab, ctx: Ctx, st: State, kind: GateKind, extra: { reviewRef?: string; mergeRef?: string; mergedSha?: string }): Promise<RelayResult> {
  const auto = (kind === 'merge' ? st.cfg.gates.merge : st.cfg.gates.deploy) === 'auto'
  const gate = await c.relay.gates.create({ project: st.project, workItem: st.workItem, kind, state: auto ? 'confirmed' : 'pending', auto, repo: st.repo, mr: st.mrId, sha: st.sha, ...extra, env: st.cfg.env, testBranch: st.cfg.testBranch, ...(auto ? { decidedBy: 'auto', decidedAt: c.now().toISOString() } : {}) })
  await audit(c, ctx, 'relay.gate.open', { gateId: gate.id, workItem: st.workItem, gateKind: kind, auto, sha: st.sha })
  let conditionsFailed: string[] = []
  let ownerUnattended = false
  if (!auto && st.cfg.unattended?.autoRelease !== false && c.relay.presence) {
    const owner = rolePeople(c, st.cfg, st.workItem, st.manifests, 'merge').owner
    if (await c.relay.presence(owner)) {
      ownerUnattended = true
      const chk = await unattendedChecks(c, st, kind, owner)
      if (chk.ok) {
        const decided = await c.relay.gates.decide(gate.id, { state: 'confirmed', decidedBy: 'auto:unattended', autoRule: 'unattended' })
        await audit(c, ctx, 'relay.gate.auto', { gateId: gate.id, workItem: st.workItem, gateKind: kind, rule: 'unattended', owner, checks: chk.checks })
        await emit(c, ctx, st, 'gate.auto_released', { role: 'merge', text: `${gate.id} 已按「无人值守」自动放行（${kind === 'merge' ? `合并到 ${st.cfg.testBranch}` : `部署到 ${st.cfg.env}`}）`, gate: { id: gate.id, kind, sha: st.sha, targetBranch: st.cfg.testBranch, state: 'confirmed' }, detail: { rule: 'unattended', checks: chk.checks }, actions: [] })
        const next = await afterGate(c, ctx, st, decided)
        return { ...next, gateId: gate.id }
      }
      conditionsFailed = chk.checks.filter(x => !x.ok).map(x => x.name)
    }
  }
  if (!auto) {
    await notifyOwner(c, ctx, st, `${gate.id}：${st.workItem} 的 ${kind === 'merge' ? `审核已通过，等你确认合并到 ${st.cfg.testBranch}` : `已合并，等你确认部署到 ${st.cfg.env} 环境`}（MR ${st.mrId}，提交 ${st.sha.slice(0, 8)}）。在后台「待处理关卡」里确认或驳回。`)
    await emit(c, ctx, st, 'gate.pending', { role: 'merge', text: `${gate.id}：${kind === 'merge' ? `审核已通过，等你确认合并到 ${st.cfg.testBranch}` : `已合并，等你确认部署到 ${st.cfg.env}`}`, gate: { id: gate.id, kind, sha: st.sha, targetBranch: st.cfg.testBranch, state: 'pending' }, detail: { ...(extra.reviewRef ? { reviewRef: extra.reviewRef } : {}), ...(extra.mergeRef ? { mergeRef: extra.mergeRef } : {}), conditionsFailed, ...(ownerUnattended ? { ownerUnattended: true } : {}) }, actions: ['confirm', 'reject'] })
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
    await emit(c, ctx, st, 'merge.conflict', { role: 'merge', text: `${st.workItem} 合并有冲突：${v.reason}`.slice(0, 300), detail: { files: [], reason: v.reason.slice(0, 200), targetBranch: v.targetBranch ?? st.cfg.testBranch }, actions: ['retry'] })
    const n = (await Promise.all(st.manifests.filter(x => x.type === 'merge').map(x => mergeOf(c, x)))).filter(x => x?.outcome === 'conflict').length
    if (n >= 2) return toHuman(c, ctx, st, 'merge', `合并冲突第 ${n} 次（只自动退回开发 1 次），转人工：${v.reason}`, [refOf(m)], undefined, 'repeat_conflict')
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
  await emit(c, ctx, st, 'deploy.failed', { role: 'merge', text: `${st.workItem} 部署到 ${v.env} 失败（${v.failureKind ?? 'unknown'}）：${v.reason ?? ''}`.slice(0, 300), detail: { failureKind: v.failureKind ?? 'unknown', reason: (v.reason ?? '').slice(0, 200), env: v.env, ...(v.pipelineUrl ? { pipelineUrl: v.pipelineUrl } : {}) }, actions: ['retry'], ...(v.failureKind === 'infra' ? { urgent: true } : {}) })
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
    await emit(c, ctx, st, 'test.passed', { role: 'release', text: `测试环境已验收：${st.workItem} 在 ${v.env} 通过端到端测试，可以安排上线`, detail: { env: v.env, version: v.version, summary: (v.summary ?? '').slice(0, 300), screenshots: v.steps.map(x => x.screenshot).filter((x): x is string => !!x && x.startsWith('att:')).map(x => x.slice(4)).slice(0, 3) }, actions: ['mark_live'] })
    await notifyOwner(c, ctx, st, `测试环境已验收：${st.workItem}（MR ${st.mrId}，提交 ${st.sha.slice(0, 8)}）在 ${v.env} 环境通过端到端测试。${v.summary ? `\n${v.summary}` : ''}\n上线由人按现有流程做。`)
    res = { result: 'ended', step: 'test', reason: '测试环境已验收' }
  } else {
    const n = (await Promise.all(st.manifests.filter(x => x.type === 'test').map(x => testOf(c, x)))).filter(x => x && x.verdict !== 'pass').length
    const limit = st.cfg.rounds.test
    await emit(c, ctx, st, 'test.failed', { role: 'test', text: `${st.workItem} 端到端测试不通过（第 ${n}/${limit} 轮）：${v.summary}`.slice(0, 300), round: n, detail: { failedSteps: v.steps.filter(x => !x.ok).slice(0, 5).map(x => ({ name: x.name, detail: (x.detail ?? '').slice(0, 200), ...(x.screenshot?.startsWith('att:') ? { screenshot: x.screenshot.slice(4) } : {}) })), rounds: n, limit, willRework: n < limit }, actions: ['appeal'] })
    const prevFail = (await Promise.all(st.manifests.filter(x => x.type === 'test' && x.version < m.version).sort((a, b) => a.version - b.version).map(x => testOf(c, x)))).filter((x): x is TestC => !!x).at(-1)
    if (!testHasEvidence(v)) {
      const k = (await Promise.all(st.manifests.filter(x => x.type === 'test' && x.version < m.version && x.status !== 'superseded').map(x => testOf(c, x)))).filter(x => x && x.verdict !== 'pass' && !testHasEvidence(x)).length + 1
      await emit(c, ctx, st, 'evidence.missing', { role: 'test', text: `${st.workItem} 的测试失败没有证据（失败步骤、截图或日志），已退回测试 bot 补（第 ${k} 次）`, detail: { loop: 'test', times: k }, actions: [] })
      if (k >= 2) return toHuman(c, ctx, st, 'test', '测试失败连续两次没有证据（失败步骤 + 截图或日志），转人工', [refOf(m)], undefined, 'evidence_missing')
      await openHandoff(c, ctx, st, { step: 'test', assignee: pool('test'), refs: [st.mrRef, refOf(m)], reason: `测试失败没有证据，退回测试 bot 补证据（第 ${k} 次）`, ruleId: 'relay-test-no-evidence', relay: { env: v.env } })
      return { result: 'created', step: 'test', reason: '没有证据，退回测试' }
    }
    if (prevFail && prevFail.verdict !== 'pass' && testFingerprint(prevFail) === testFingerprint(v)) {
      await emit(c, ctx, st, 'repeat.failure', { role: 'test', text: `${st.workItem} 同一个测试失败连续出现两次，停止打回，转人`, detail: { loop: 'test', fingerprint: hash8(testFingerprint(v)), reason: v.summary.slice(0, 200) }, actions: ['retry', 'appeal'], urgent: true })
      res = await toHuman(c, ctx, st, 'test', `同一个测试失败连续出现两次（${v.summary.slice(0, 100)}），转人工`, [refOf(m)], await roundsDetail(c, st, 'test'), 'repeat_failure')
    } else if (n >= limit) res = await toHuman(c, ctx, st, 'test', `端到端测试已不通过 ${n} 轮（上限 ${limit} 轮），停止自动循环，转人工`, [refOf(m)], await roundsDetail(c, st, 'test'), 'test_fail_limit')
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
  // 服务迟到：这一棒派给服务的交接全都被取消了（超时 / 被人取消），人已经接手或重派，迟到的结果不再推进链路
  if (ctx.actor.kind === 'service' && (input.type === 'merge' || input.type === 'deploy' || input.type === 'test')) {
    const mine = (await c.handoffs.list({ workItem: st.workItem })).filter(h => h.relay?.step === input.type && h.assignee.kind === 'service' && shaMatches(h.relay.sha, st.sha))
    if (mine.length > 0 && mine.every(h => h.state === 'cancelled')) {
      await audit(c, ctx, 'relay.late.denied', { workItem: st.workItem, type: input.type, sha: st.sha, handoffIds: mine.map(h => h.id), via: 'artifact' })
      throw new CollabError('HANDOFF_CANCELLED', lateMessage(input.type, mine.map(h => h.id)))
    }
  }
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

export async function decideGate(c: Collab, ctx: Ctx, id: string, decision: 'approve' | 'reject', reason?: string, opts?: { via?: string; decidedVia?: { service: string; channel: string; actor: string }; then?: 'human' | 'rework' }): Promise<{ gate: Gate; next?: RelayResult }> {
  if (ctx.actor.kind !== 'person') {
    await audit(c, ctx, 'relay.gate.denied', { gateId: id, reason: '只有人能确认关卡' })
    throw new CollabError('GATE_DENIED', `只有人能确认或驳回关卡，${ctx.actor.kind}:${ctx.actor.id} 不行`)
  }
  if (decision === 'reject' && !reason?.trim()) throw new CollabError('REASON_REQUIRED', '驳回关卡必须写理由')
  const gate = await c.relay.gates.get(id)
  if (gate.kind === 'requirement') throw new CollabError('GATE_DENIED', `${id} 是需求关卡：只能由指示人本人在后台确认（需求门禁），不走接力的关卡通道（桥、无人值守都不行）`)
  if (gate.state === 'superseded') throw new CollabError('STALE_SHA', `${id} 针对的提交 ${gate.sha.slice(0, 8)} 已经被新提交取代，结论作废，不能确认（${gate.reason ?? ''}）`.trim())
  const st = await resolve(c, gate.workItem)
  if (gate.state === 'pending' && (!st || !shaMatches(st.sha, gate.sha))) {
    await c.relay.gates.decide(id, { state: 'superseded', decidedBy: 'router', reason: '开发提交已更新' })
    throw new CollabError('STALE_SHA', `${id} 针对的提交 ${gate.sha.slice(0, 8)} 已经不是当前提交${st ? ` ${st.sha.slice(0, 8)}` : ''}，不能确认`)
  }
  const decided = await c.relay.gates.decide(id, { state: decision === 'approve' ? 'confirmed' : 'rejected', decidedBy: ctx.actor.id, ...(opts?.decidedVia ? { decidedVia: opts.decidedVia } : {}), ...(reason?.trim() ? { reason: reason.trim() } : {}) })
  await audit(c, ctx, decision === 'approve' ? 'relay.gate.approve' : 'relay.gate.reject', { gateId: id, workItem: gate.workItem, gateKind: gate.kind, sha: gate.sha, ...(reason?.trim() ? { reason: reason.trim() } : {}) })
  const s = st!
  await emit(c, ctx, s, 'gate.decided', { role: 'merge', text: `${id} ${decision === 'approve' ? '已确认' : `被驳回：${reason!.trim()}`}`.slice(0, 300), gate: { id, kind: gate.kind, sha: gate.sha, ...(gate.testBranch ? { targetBranch: gate.testBranch } : {}), state: decided.state }, detail: { state: decided.state, by: ctx.actor.id, via: opts?.via ?? 'admin', ...(reason?.trim() ? { reason: reason.trim() } : {}) }, actions: [] })
  try {
    if (decision === 'approve') return { gate: decided, next: await afterGate(c, ctx, s, decided) }
    if (opts?.then === 'rework') return { gate: decided, next: await toDev(c, ctx, s, `${id} 被人驳回，退回开发：${reason!.trim()}`.slice(0, 200), [decided.reviewRef ?? decided.mergeRef ?? s.mrRef], 'relay-gate-reject', reason!.trim()) }
    return { gate: decided, next: await toHuman(c, ctx, s, gate.kind, `${id} 被驳回：${reason!.trim()}`, [decided.reviewRef ?? decided.mergeRef ?? s.mrRef], undefined, 'rejected') }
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
    // blocked 是「暂停」，仍算占着环境锁；这一棒已经转给人了，原交接结案成 failed（做不下去，和服务自己标 failed 一样），锁随之放开
    if ((await c.handoffs.get(h.id)).state === 'blocked') await c.handoffs.force(ctx, h.id, 'failed', `${reason}（已转人，原交接结案）`.slice(0, 200))
    const res = await toHuman(c, ctx, st, h.relay.step, `${h.assignee.kind}:${h.assignee.id} 没能完成「${stepLabel(h.relay.step)}」：${reason}`, [st.mrRef], undefined, 'service_failed')
    if (h.relay.step === 'deploy' || h.relay.step === 'test') await promote(c, ctx, h.relay.env ?? st.cfg.env)
    return res
  } catch (error) {
    await audit(c, ctx, 'relay.failed', { workItem: h.workItem, handoffId: h.id, reason: (error as Error).message })
    return { result: 'failed', reason: (error as Error).message }
  }
}

// ---------- 重试 / 申诉（0.7.0） ----------

/**
 * 人在转人处理之后选「重试」：针对同一个提交重新开这一棒的交接，不增加轮数。
 * requireHuman = true（默认）要求这一棒现在确实停在「转人」；申诉裁决「测试作废」时用 false（重测）。
 */
export async function relayRetry(c: Collab, ctx: Ctx, workItem: string, step: RelayStep, opts: { reason?: string; requireHuman?: boolean } = {}): Promise<RelayResult> {
  const st = await resolve(c, workItem)
  if (!st) throw new CollabError('NOT_AWAITING', `${workItem} 不在接力里（仓库没启用接力，或还没有 mr）`)
  const human = (await activeHandoffs(c, workItem)).find(h => h.assignee.kind === 'person' && h.relay?.step === step && shaMatches(h.relay.sha, st.sha) && h.relay.humanFor)
  if (!human && opts.requireHuman !== false) throw new CollabError('NOT_AWAITING', `${workItem} 的「${stepLabel(step)}」现在没有停在转人处理，不能重试`)
  if (human) await c.handoffs.force(ctx, human.id, 'cancelled', `人选择重试${opts.reason ? `：${opts.reason}` : ''}`.slice(0, 200))
  const why = `人选择重试「${stepLabel(step)}」${opts.reason ? `：${opts.reason}` : ''}`.slice(0, 200)
  await audit(c, ctx, 'relay.retry', { workItem, step, reason: opts.reason ?? '' })
  if (step === 'merge' || step === 'deploy') {
    const gate = (await c.relay.gates.listIn(st.project, workItem)).filter(g => g.kind === step && g.state === 'confirmed' && shaMatches(g.sha, st.sha)).at(-1)
    if (!gate) throw new CollabError('NOT_AWAITING', `${workItem} 没有针对当前提交已确认的${step === 'merge' ? '合并' : '部署'}关卡，没法重试`)
    return afterGate(c, ctx, st, gate)
  }
  if (step === 'review') {
    const picked = pickAssignee(c.config, 'review', workItem, [], await c.handoffs.pools())
    const h = await openHandoff(c, ctx, st, { step: 'review', assignee: picked.assignee, refs: [st.mrRef], reason: why, ruleId: 'relay-retry-review', round: (await reviewCount(c, st, () => true)) + 1 })
    return { result: 'created', step, handoffId: h.id }
  }
  if (step === 'test') {
    const deploy = st.manifests.filter(x => x.type === 'deploy' && x.status !== 'superseded').at(-1)
    const busy = (await envHolders(c, st.cfg.env)).find(h => h.workItem !== workItem)
    const h = await openHandoff(c, ctx, st, { step: 'test', assignee: pool('test'), refs: [st.mrRef, ...(deploy ? [refOf(deploy)] : [])], reason: why, ruleId: 'relay-retry-test', relay: { env: st.cfg.env }, ...(busy ? { queued: true } : {}) })
    return { result: busy ? 'queued' : 'created', step, handoffId: h.id }
  }
  throw new CollabError('BAD_INPUT', `${step} 不能重试（可以重试 merge / deploy / test / review）`)
}

/** 申诉：这个工作项上开着的、派给服务或 bot 的开发返工交接。 */
export async function openReworkHandoffs(c: Collab, workItem: string): Promise<Handoff[]> {
  return (await activeHandoffs(c, workItem)).filter(h => h.relay?.step === 'dev' && h.assignee.kind !== 'person')
}

/** 对外暴露：工作项的接力状态（仓库、提交、配置、文件），给事件服务和动作用；不属于接力返回 undefined。 */
export async function relayState(c: Collab, workItem: string): Promise<{ project: string; repo: string; cfg: RelayRepoConfig; manifests: Manifest[]; sha: string; mrId: string } | undefined> {
  const st = await resolve(c, workItem)
  return st ? { project: st.project, repo: st.repo, cfg: st.cfg, manifests: st.manifests, sha: st.sha, mrId: st.mrId } : undefined
}

/** 人取消了一个接力交接（后台「取消」/ 命令行 handoff move）：占着测试环境的部署 / 测试交接取消后，环境锁放掉，排队的部署轮到下一个。不开新交接、不转人。 */
export async function relayAfterCancel(c: Collab, ctx: Ctx, h: Handoff): Promise<void> {
  if (!h.relay || (h.relay.step !== 'deploy' && h.relay.step !== 'test')) return
  try {
    await promote(c, ctx, h.relay.env ?? '')
  } catch (error) {
    await audit(c, ctx, 'relay.failed', { workItem: h.workItem, handoffId: h.id, reason: (error as Error).message })
  }
}

/**
 * 一个接力环节的交接被推进了（REST 服务通道、MCP、命令行共用，行为一致）：failed / blocked → 没有产物可路由，转人并通知；
 * cancelled → 放掉环境锁、拉起排队的。不属于接力的交接什么都不做。
 */
export async function relayAfterTransition(c: Collab, ctx: Ctx, h: Handoff, to: string, reason: string): Promise<RelayResult | undefined> {
  if (!h.relay) return undefined
  if (to === 'failed' || to === 'blocked') return relayHandoffStopped(c, ctx, h, reason)
  if (to === 'cancelled') await relayAfterCancel(c, ctx, h)
  return undefined
}

/** 服务想推进一个已经被取消的接力交接（超时 / 被人取消之后才交上来）：拒绝，写审计，链路不动。 */
export async function relayGuardLate(c: Collab, ctx: Ctx, h: Handoff): Promise<void> {
  if (!h.relay || h.state !== 'cancelled' || h.assignee.kind !== 'service') return
  await audit(c, ctx, 'relay.late.denied', { workItem: h.workItem, handoffId: h.id, step: h.relay.step, via: 'transition' })
  throw new CollabError('HANDOFF_CANCELLED', lateMessage(h.relay.step, [h.id]))
}

const lateMessage = (step: string, ids: string[]): string => `「${stepLabel(step as RelayStep)}」的交接 ${ids.join('、')} 已经被取消（超时或被人取消），这份迟到的结果不再接收，链路不会因它推进；要重做请让负责人在后台点「重试」`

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
          await emit(c, ctx, st, 'handoff.timeout', { role: h.relay.step === 'test' ? 'test' : 'merge', text: `${st.workItem} 的「${stepLabel(h.relay.step)}」${minutes}没有动静，已改派给 ${picked.assignee.id}`, detail: { step: h.relay.step, from: h.assignee.id, action: 'reassign', to: picked.assignee.id, waitedSec: waited, limitSec: Math.round(limitMs / 1000) }, actions: [] })
          n += 1
          continue
        }
      }
      await c.handoffs.force(ctx, h.id, 'cancelled', `${h.assignee.id} ${minutes}没有处理，超时取消，转人`)
      await audit(c, ctx, 'relay.timeout', { workItem: h.workItem, handoffId: h.id, action: 'human', from: h.assignee.id })
      await emit(c, ctx, st, 'handoff.timeout', { role: h.relay.step === 'test' ? 'test' : 'merge', text: `${st.workItem} 的「${stepLabel(h.relay.step)}」${minutes}没有人处理，已转人`, detail: { step: h.relay.step, from: h.assignee.id, action: 'human', waitedSec: waited, limitSec: Math.round(limitMs / 1000) }, actions: ['retry'] })
      await toHuman(c, ctx, st, h.relay.step, `${h.assignee.kind === 'service' ? `${stepLabel(h.relay.step)}服务` : h.assignee.id} ${minutes}没有处理（上限 ${limitText}），交给人`, [st.mrRef], undefined, 'timeout')
      n += 1
    } catch (error) {
      await audit(c, ctx, 'relay.failed', { workItem: h.workItem, handoffId: h.id, reason: (error as Error).message })
    }
  }
  // 兜底：别的进程（命令行）放掉了环境锁却没人放行排队的 → 每个有排队部署的环境试一次（promote 自己判断锁有没有放开）
  try {
    const queuedEnvs = new Set((await c.handoffs.list({ active: true })).filter(h => h.state === 'new' && h.relay?.queued && h.relay.step === 'deploy' && h.relay.env).map(h => h.relay!.env!))
    for (const env of queuedEnvs) await promote(c, ctx, env)
  } catch (error) {
    await audit(c, ctx, 'relay.failed', { reason: (error as Error).message })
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
