import { CHECKER_GUIDE, buildCheckInput, buildSystemPrompt, diffLines, quoteFinder, renderForProductBot, renderSummary, runGate } from '../vendor/req-gate/index.ts'
import type { GateReport, Waiver } from '../vendor/req-gate/index.ts'
import { gateTextOf } from './artifacts.ts'
import { confirmAndRoute } from './collab.ts'
import type { AutoRouteResult, Collab } from './collab.ts'
import type { Check } from './req-gate-store.ts'
import type { Gate } from './relay-gates.ts'
import { pickAssignee } from './router.ts'
import { CollabError, formatRef } from './types.ts'
import type { Ctx, Manifest } from './types.ts'

/**
 * 需求门禁（简化版）：bot 写需求是在人的指导下写的，所以门禁只做两件事——
 *   1. 提交即检查：requirement 一提交，母舰强制派一个新开会话的检查员（req_review 角色，hosted bot）只看终稿，
 *      母舰用 req-gate 把它的结果核对成报告（引用对不上原文的丢掉；来源标注、模板、编号对应、范围由程序查）；
 *   2. 指示人确认：没有要处理的问题，才开 requirement 关卡，由指示人确认（永远不能自动放行）。
 * 有问题就交回写需求的 bot，它在和人的对话里逐条问人拍板（改，或「不改 + 理由」），再交新版本；不设轮数上限。
 * 没有指示人的需求（bot 自己生成的）不开关卡、直接转人。需求改一个字就是新版本：旧版本的检查、关卡、确认全部作废。
 * 关着（config.reqGate.enabled = false，默认）时这里的一切都不发生。
 */

export type ReqGateResult = {
  /** created = 派出了检查；human = 没有指示人，转人；blocked = 没法检查（没有检查员 / 没有可检查的正文）；skipped = 没启用。 */
  result: 'created' | 'human' | 'blocked' | 'skipped'
  reason?: string
  checkId?: string
  handoffId?: string
}

const refOf = (m: Manifest): string => formatRef(m.workItem, m.type, m.version)
/** 检查员交回的原文最多存这么多（和 req_check_submit 的上限一样），存全，重新核对时才不会因为截断读不出来。 */
const MAX_RAW = 60_000
const clip = (text: string, n = 900): string => (text.length > n ? `${text.slice(0, n - 1)}…` : text)

export const reqGateEnabled = (c: Collab): boolean => c.config.reqGate.enabled

async function audit(c: Collab, ctx: Ctx, kind: string, data: Record<string, unknown>): Promise<void> {
  try {
    await c.audit.append(kind, ctx, data)
  } catch {
    // 审计写不进去不能让门禁停下
  }
}

/** 给人或 bot 发一条通知；失败只记审计（通知不能影响门禁本身）。 */
async function tell(c: Collab, ctx: Ctx, to: { kind: 'person' | 'bot'; id: string }, text: string, workItem: string): Promise<void> {
  try {
    await c.reqGate.notify?.(to, clip(text), workItem, ctx)
  } catch (error) {
    await audit(c, ctx, 'reqgate.notify.failed', { workItem, to, reason: (error as Error).message })
  }
}

const ownerOfWorkItem = (c: Collab, workItem: string): string => c.config.owners[workItem] ?? c.config.defaultPerson

async function latestRequirement(c: Collab, project: string, workItem: string): Promise<Manifest | undefined> {
  return (await c.store.manifestsOf(project, workItem)).filter(m => m.type === 'requirement').at(-1)
}

// ---------- 提交即检查 ----------

/** 一份 requirement 写好之后调用：派检查。永远不抛异常（需求已经写好了）：出错写审计 reqgate.failed，需求保持草稿、不能确认，可以让管理员重新检查。 */
export async function reqGateAfterPut(c: Collab, ctx: Ctx, m: Manifest): Promise<ReqGateResult | undefined> {
  if (m.type !== 'requirement' || !reqGateEnabled(c)) return undefined
  try {
    if (!m.instructor) {
      const person = ownerOfWorkItem(c, m.workItem)
      await audit(c, ctx, 'reqgate.no_instructor', { workItem: m.workItem, ref: refOf(m) })
      await tell(c, ctx, { kind: 'person', id: person }, `${refOf(m)} 没有指示人（不是在人的指导下写的），需求门禁不检查，直接转给你：请自己读一遍再决定要不要确认。`, m.workItem)
      return { result: 'human', reason: '没有指示人：不开关卡，直接转人' }
    }
    await noteInstructorChange(c, ctx, m)
    await supersedeOlder(c, ctx, m)
    return await dispatchCheck(c, ctx, m)
  } catch (error) {
    const reason = (error as Error).message
    await audit(c, ctx, 'reqgate.failed', { workItem: m.workItem, ref: refOf(m), reason, ...(error instanceof CollabError ? { code: error.code } : {}) })
    return { result: 'blocked', reason }
  }
}

/**
 * 指示人变了（后来的版本写了另一个指示人）：写审计，并通知原来的指示人——换指示人不能悄悄发生。
 * 选的做法：允许换，但留痕、通知原指示人（不是「只有管理员能改」）；新指示人要是母舰里已有的人（写入时已查）。
 */
async function noteInstructorChange(c: Collab, ctx: Ctx, m: Manifest): Promise<void> {
  const before = (await c.store.manifestsOf(m.project, m.workItem)).filter(x => x.type === 'requirement' && x.version < m.version && x.instructor).at(-1)?.instructor
  if (!before || before === m.instructor) return
  await audit(c, ctx, 'reqgate.instructor.changed', { workItem: m.workItem, ref: refOf(m), from: before, to: m.instructor, by: `${ctx.actor.kind}:${ctx.actor.id}` })
  await tell(c, ctx, { kind: 'person', id: before }, `${refOf(m)} 的指示人从你换成了 ${m.instructor}（由 ${ctx.actor.kind}:${ctx.actor.id} 提交）。如果不是你的意思，你已经不是这份需求的指示人了，可能没有后台权限，请联系管理员处理；关卡会发给新的指示人。`, m.workItem)
}

/** 新版本到了：旧版本的检查、待确认的关卡作废，已确认的旧版本也作废（需求改了，旧的确认不再算）。 */
async function supersedeOlder(c: Collab, ctx: Ctx, m: Manifest): Promise<void> {
  const why = `需求已更新到 v${m.version}`
  for (const check of await c.reqGate.checks.listIn(m.project, m.workItem)) {
    if (check.version >= m.version || check.state === 'superseded') continue
    // 和开关卡用同一把锁：正在开关卡的那次检查先开完（下面会把它作废），开关卡的在锁里再读一次状态，看到已作废就不开
    await c.reqGate.checks.withGateLock(m.project, m.workItem, check.id, () => c.reqGate.checks.update(check.id, { state: 'superseded', note: why }))
    if (check.handoffId) {
      try {
        await c.handoffs.force(ctx, check.handoffId, 'cancelled', `${why}，这次检查作废`)
      } catch (error) {
        await audit(c, ctx, 'reqgate.supersede.failed', { checkId: check.id, handoffId: check.handoffId, reason: (error as Error).message })
      }
    }
  }
  for (const gate of await c.relay.gates.listIn(m.project, m.workItem)) {
    if (gate.kind !== 'requirement' || gate.state !== 'pending') continue
    await c.relay.gates.decide(gate.id, { state: 'superseded', decidedBy: 'router', reason: why })
    await audit(c, ctx, 'reqgate.gate.superseded', { gateId: gate.id, workItem: m.workItem, reason: why })
  }
  for (const old of (await c.store.manifestsOf(m.project, m.workItem)).filter(x => x.type === 'requirement' && x.version < m.version && x.status === 'confirmed')) {
    await c.store.supersede(ctx, old, refOf(m), `${why}，旧版本的确认作废`)
  }
}

async function dispatchCheck(c: Collab, ctx: Ctx, m: Manifest): Promise<ReqGateResult> {
  const ref = refOf(m)
  const instructor = m.instructor!
  const text = await gateTextOf(c.store, m)
  const checklist = await c.reqGate.checklist.active()
  const base = { project: m.project, workItem: m.workItem, ref, version: m.version, contentHash: m.contentHash ?? '0'.repeat(64), instructor, checklistRevision: checklist.revision, checklistText: checklist.text, dispatchedAt: c.now().toISOString() }
  const stop = async (state: 'unreadable' | 'no_checker', note: string): Promise<ReqGateResult> => {
    const check = await c.reqGate.checks.create({ ...base, state, note })
    await audit(c, ctx, 'reqgate.blocked', { workItem: m.workItem, ref, checkId: check.id, state, reason: note })
    const text = `${ref} 的需求检查没法进行：${note}`
    await tell(c, ctx, { kind: 'person', id: instructor }, `${text} 在这之前这份需求不能确认。`, m.workItem)
    if (m.author.kind === 'bot') await tell(c, ctx, { kind: 'bot', id: m.author.id }, text, m.workItem)
    return { result: 'blocked', reason: note, checkId: check.id }
  }
  if (!text?.trim() || !m.contentHash) return stop('unreadable', '没有可检查的正文：需求只有链接、没有内容副本。请把需求正文内联（content），或附上 Markdown 内容副本（snapshot）后重新提交。')
  const { assignee, fellBack, why } = pickAssignee(c.config, 'req_review', m.workItem, [], await c.handoffs.pools())
  if (fellBack || assignee.kind !== 'bot') return stop('no_checker', `现在没有能派的需求检查员（req_review 角色的 hosted bot）${why ? `：${why}` : ''}。设好检查员后，由管理员在后台「重新检查」。`)
  const check = await c.reqGate.checks.create({ ...base, state: 'dispatched', checker: assignee.id })
  const handoff = await c.handoffs.createCheck(ctx, { workItem: m.workItem, assignee, ref, checkId: check.id, contentHash: check.contentHash, round: m.round, reason: `需求门禁：${ref} 提交即检查（${why ?? `派给 ${assignee.id}`}）` })
  await c.reqGate.checks.update(check.id, { handoffId: handoff.id })
  await audit(c, ctx, 'reqgate.dispatched', { workItem: m.workItem, ref, checkId: check.id, handoffId: handoff.id, checker: assignee.id, checklistRevision: checklist.revision })
  return { result: 'created', checkId: check.id, handoffId: handoff.id }
}

/** 管理员在后台点「重新检查」：针对这个工作项现在最新的需求版本，重新派一次（上一次没派出去、检查员卡住或换了检查员时用）。 */
export async function recheckRequirement(c: Collab, ctx: Ctx, workItem: string): Promise<ReqGateResult> {
  if (ctx.actor.kind !== 'person') throw new CollabError('NOT_ALLOWED', '只有人能重新检查')
  if (!reqGateEnabled(c)) throw new CollabError('REQ_GATE_OFF', '需求门禁没有启用（config.reqGate.enabled）')
  const project = await c.store.requireProject(workItem)
  const m = await latestRequirement(c, project, workItem)
  if (!m) throw new CollabError('ARTIFACT_NOT_FOUND', `${workItem} 还没有需求`)
  if (!m.instructor) throw new CollabError('NO_INSTRUCTOR', `${refOf(m)} 没有指示人，不走需求门禁`)
  if (m.status !== 'draft') throw new CollabError('NOT_DRAFT', `${refOf(m)} 当前是 ${m.status}，只有草稿需要检查`)
  for (const check of (await c.reqGate.checks.listIn(project, workItem)).filter(x => x.version === m.version && x.state !== 'superseded')) {
    await c.reqGate.checks.update(check.id, { state: 'superseded', note: `${ctx.actor.id} 重新检查` })
    if (check.handoffId) await c.handoffs.force(ctx, check.handoffId, 'cancelled', `${ctx.actor.id} 重新检查，这次作废`).catch(() => undefined)
  }
  for (const gate of await c.relay.gates.listIn(project, workItem)) if (gate.kind === 'requirement' && gate.state === 'pending') await c.relay.gates.decide(gate.id, { state: 'superseded', decidedBy: 'router', reason: '重新检查' })
  await audit(c, ctx, 'reqgate.recheck', { workItem, ref: refOf(m) })
  return dispatchCheck(c, ctx, m)
}

// ---------- 检查员：领说明、交结果 ----------

async function checkOfHandoff(c: Collab, ctx: Ctx, handoffId: string): Promise<{ check: Check; manifest: Manifest }> {
  if (ctx.actor.kind !== 'bot') throw new CollabError('NOT_ALLOWED', '只有被派到这次检查的 bot 能领说明、交结果')
  const h = await c.handoffs.get(handoffId)
  if (!h.reqCheck) throw new CollabError('NOT_A_CHECK', `${handoffId} 不是需求检查的交接`)
  if (h.assignee.kind !== 'bot' || h.assignee.id !== ctx.actor.id) throw new CollabError('NOT_ALLOWED', `${handoffId} 派给了 ${h.assignee.kind}:${h.assignee.id}，不是你`)
  const check = await c.reqGate.checks.get(h.reqCheck.checkId)
  const manifest = await c.store.findByRef(check.ref)
  return { check, manifest }
}

/** 检查员领说明：返回这次检查的系统提示词（清单 + 写死的规则）和要检查的终稿（当数据）。看不到对话记录。 */
export async function checkBrief(c: Collab, ctx: Ctx, handoffId: string): Promise<{ handoffId: string; checkId: string; ref: string; checklistRevision: number; instructions: string; input: string; submit: string; procedure: string }> {
  const { check, manifest } = await checkOfHandoff(c, ctx, handoffId)
  if (check.state !== 'dispatched') throw new CollabError('CHECK_NOT_ACTIVE', `这次检查已经是 ${check.state}（${check.note ?? '不用再做了'}）`)
  const text = await gateTextOf(c.store, manifest)
  if (!text) throw new CollabError('CHECK_NOT_ACTIVE', '没有可检查的正文')
  return { handoffId, checkId: check.id, ref: check.ref, checklistRevision: check.checklistRevision, instructions: buildSystemPrompt(check.checklistText), input: buildCheckInput(text), submit: '按 instructions 的格式得出结果后，把你最后输出的那段 JSON 原文交给 req_check_submit。', procedure: CHECKER_GUIDE }
}

export interface SubmitResult {
  checkId: string
  verdict: 'clean' | 'problems'
  summary: string
  report: GateReport
  gateId?: string
}

/** 检查员交结果：母舰解析、逐字核对、程序检查，出报告；没问题开 requirement 关卡，有问题交回写需求的 bot。 */
export async function submitCheck(c: Collab, ctx: Ctx, handoffId: string, result: unknown): Promise<SubmitResult> {
  const { check, manifest } = await checkOfHandoff(c, ctx, handoffId)
  if (check.state === 'superseded') throw new CollabError('CHECK_SUPERSEDED', `这份需求已经有了新版本（${check.note ?? ''}），这次检查作废，不用再交`)
  if (check.state !== 'dispatched') throw new CollabError('CHECK_NOT_ACTIVE', `这次检查已经是 ${check.state}，不能再交结果`)
  const latest = await latestRequirement(c, check.project, check.workItem)
  if (!latest || latest.version !== check.version) {
    await c.reqGate.checks.update(check.id, { state: 'superseded', note: `需求已更新到 v${latest?.version ?? '?'}` })
    await c.handoffs.force(ctx, handoffId, 'cancelled', '需求已有新版本，这次检查作废').catch(() => undefined)
    throw new CollabError('CHECK_SUPERSEDED', `需求已经更新到 v${latest?.version ?? '?'}，这次检查（v${check.version}）作废`)
  }
  const text = await gateTextOf(c.store, manifest)
  if (!text || manifest.contentHash !== check.contentHash) throw new CollabError('CHECK_NOT_ACTIVE', '需求正文和派出检查时不一致，请让管理员重新检查')
  const report = await buildReport(c, check, manifest, text, result)
  if (!report) throw new CollabError('BAD_RESULT', '你交回的结果读不出来。请只输出 instructions 里规定的那一个 JSON 对象（放在 ```json 代码块里），再交一次。')
  const raw = typeof result === 'string' ? result : JSON.stringify(result)
  // 比较后写入：两个调用同时交，只有第一个写得进去
  if (!(await c.reqGate.checks.updateIf(check.id, 'dispatched', { state: 'reported', reportedAt: c.now().toISOString(), checkerRaw: raw.slice(0, MAX_RAW), report }))) throw new CollabError('CHECK_NOT_ACTIVE', '这次检查刚被交过结果了，不能再交')
  await c.handoffs.force(ctx, handoffId, 'done', `检查完成：${report.verdict === 'clean' ? '没有要处理的问题' : '有问题'}`, { artifactRefs: [check.ref] }).catch(error => audit(c, ctx, 'reqgate.handoff.close.failed', { handoffId, reason: (error as Error).message }))
  await audit(c, ctx, 'reqgate.reported', { workItem: check.workItem, ref: check.ref, checkId: check.id, verdict: report.verdict, program: report.program.length, problems: report.problems.length, waived: report.waived.length, dropped: report.dropped, checker: ctx.actor.id })
  const gateId = await afterReport(c, ctx, { ...check, state: 'reported', report }, manifest, report)
  return { checkId: check.id, verdict: report.verdict, summary: renderSummary(report), report, ...(gateId ? { gateId } : {}) }
}

async function buildReport(c: Collab, check: Check, manifest: Manifest, text: string, checker: unknown): Promise<GateReport | undefined> {
  const out = runGate({ text, transcript: await c.store.transcriptOf(manifest), checker, config: c.config.reqGate.gate, waivers: await c.reqGate.checks.waivers(check.project, check.workItem), checklistRevision: check.checklistRevision, ref: check.ref, now: c.now() })
  return out.ok ? out.report : undefined
}

/** 报告出来之后：没问题开关卡（等指示人）；有问题交回写需求的 bot，并告诉指示人。 */
async function afterReport(c: Collab, ctx: Ctx, check: Check, manifest: Manifest, report: GateReport): Promise<string | undefined> {
  if (report.verdict === 'clean') return openGate(c, ctx, check, manifest, report)
  const problemText = renderForProductBot(report)
  if (manifest.author.kind === 'bot') await tell(c, ctx, { kind: 'bot', id: manifest.author.id }, `${check.ref} 的需求检查有问题，请带回和 ${check.instructor} 的对话里处理（怎么处理见 req_gate_guide）：\n${problemText}`, check.workItem)
  await tell(c, ctx, { kind: 'person', id: check.instructor }, `${check.ref} 的需求检查有问题（${renderSummary(report)}）已交回产品 bot，它会在和你的对话里逐条问你「改还是不改」。完整报告在后台工作项 ${check.workItem} 里。`, check.workItem)
  return undefined
}

/** 锁里做：这次检查只要开过任何需求关卡（包括已驳回的）就不再开；没开过才开。调用者必须已经拿着这次检查的 withGateLock。 */
async function createGateLocked(c: Collab, check: Check, manifest: Manifest): Promise<Gate | undefined> {
  // 锁里再读一次检查状态：新版本到达的瞬间这次检查可能刚被作废，不能给旧版本开出待确认的关卡
  if ((await c.reqGate.checks.get(check.id)).state === 'superseded') return undefined
  if ((await c.relay.gates.listIn(check.project, check.workItem)).some(g => g.kind === 'requirement' && g.checkId === check.id)) return undefined
  const g = await c.relay.gates.create({ project: check.project, workItem: check.workItem, kind: 'requirement', state: 'pending', auto: false, repo: manifest.repo ?? '', mr: '', sha: check.contentHash, requirementRef: check.ref, checkId: check.id, instructor: check.instructor })
  await c.reqGate.checks.update(check.id, { gateId: g.id })
  return g
}

/** 关卡开了之后的审计和通知（锁外做）。 */
async function announceGate(c: Collab, ctx: Ctx, check: Check, gate: Gate, report: GateReport): Promise<void> {
  await audit(c, ctx, 'reqgate.gate.open', { gateId: gate.id, workItem: check.workItem, ref: check.ref, checkId: check.id })
  await tell(c, ctx, { kind: 'person', id: check.instructor }, `${gate.id}：${check.ref} 检查完了，${renderSummary(report)}等你确认（后台「待处理关卡」里能看到终稿、检查报告和和上一版的差异）。`, check.workItem)
}

async function openGate(c: Collab, ctx: Ctx, check: Check, manifest: Manifest, report: GateReport): Promise<string | undefined> {
  // 并发的两个调用也只会开出一个关卡（锁里「先查有没有、没有才开」）
  const gate = await c.reqGate.checks.withGateLock(check.project, check.workItem, check.id, () => createGateLocked(c, check, manifest))
  if (!gate) return undefined
  await announceGate(c, ctx, check, gate, report)
  return gate.id
}

// ---------- 人说「不改」 ----------

/**
 * 记一条「不改 + 理由」：下一轮检查不再提这条，理由写进报告。
 * 人自己可以直接记；产品 bot 转述人的话时必须附上人的原话（humanQuote），母舰在对话记录里核对，核对没核对上报告里都会标出来，人确认时看得到。
 * 记完用已有的检查结果重新核对一遍：要是除此之外没有别的问题了，不用再提交新版本，关卡直接打开。
 */
export async function waiveProblem(c: Collab, ctx: Ctx, input: { workItem: string; problemId: string; reason: string; humanQuote?: string }): Promise<{ waiver: Waiver; verdict?: 'clean' | 'problems'; gateId?: string }> {
  const reason = input.reason.trim()
  if ([...reason].length < 2 || [...reason].length > 300) throw new CollabError('REASON_REQUIRED', '「不改」要写一句理由（2～300 字）')
  if (ctx.actor.kind === 'service') throw new CollabError('NOT_ALLOWED', '只有人，或产品 bot 转述人的话，能记「不改」')
  const project = await c.store.requireProject(input.workItem)
  const m = await latestRequirement(c, project, input.workItem)
  if (!m || !m.instructor) throw new CollabError('NO_INSTRUCTOR', `${input.workItem} 没有走需求门禁的需求`)
  if (ctx.actor.kind === 'bot' && !(m.author.kind === 'bot' && m.author.id === ctx.actor.id)) throw new CollabError('NOT_ALLOWED', `只有写这份需求的 bot（${m.author.id}）能转述「不改」`)
  const check = (await c.reqGate.checks.listIn(project, input.workItem)).filter(x => x.version === m.version && x.report).at(-1)
  const problem = check?.report?.problems.find(p => p.id === input.problemId) ?? check?.report?.waived.find(w => w.problem.id === input.problemId)?.problem
  if (!check || !problem) throw new CollabError('PROBLEM_NOT_FOUND', `最新一次检查（${formatRef(m.workItem, 'requirement', m.version)}）的报告里没有问题 ${input.problemId}（只能对检查员报的问题说「不改」；程序检查的问题要改文档）`)
  let humanQuote: string | undefined
  let humanQuoteVerified: boolean | undefined
  if (ctx.actor.kind === 'bot') {
    humanQuote = input.humanQuote?.trim()
    if (!humanQuote || [...humanQuote].length < c.config.reqGate.gate.quoteMin) throw new CollabError('HUMAN_QUOTE_REQUIRED', '你转述人的「不改」，要附上人的原话（humanQuote，至少 4 个字）')
    const turns = (await c.store.transcriptOf(m))?.filter(t => t.speaker === 'human') ?? []
    humanQuoteVerified = turns.some(t => quoteFinder(t.text, c.config.reqGate.gate.quoteMin)(humanQuote!))
  }
  const waiver: Waiver = { problemId: problem.id, kind: problem.kind, quotes: problem.quotes, reason, by: ctx.actor.id, via: ctx.actor.kind === 'bot' ? 'bot' : 'person', at: c.now().toISOString(), contentHash: check.contentHash, ...(ctx.actor.kind === 'person' && ctx.actor.id !== m.instructor ? { onBehalfOf: m.instructor } : {}), ...(humanQuote ? { humanQuote } : {}), ...(humanQuoteVerified !== undefined ? { humanQuoteVerified } : {}) }
  await c.reqGate.checks.addWaiver(project, input.workItem, waiver)
  await audit(c, ctx, 'reqgate.waive', { workItem: input.workItem, problemId: problem.id, reason, via: waiver.via, by: ctx.actor.id, ...(waiver.onBehalfOf ? { onBehalfOf: waiver.onBehalfOf } : {}), ...(humanQuoteVerified !== undefined ? { humanQuoteVerified } : {}) })
  const out = await reevaluate(c, ctx, check, m)
  return { waiver, ...(out ? { verdict: out.verdict, ...(out.gateId ? { gateId: out.gateId } : {}) } : {}) }
}

/** 用存着的检查员原文、现在的「不改」清单重新核对一遍报告；变成没有要处理的问题就开关卡。 */
async function reevaluate(c: Collab, ctx: Ctx, check0: Check, manifest: Manifest): Promise<{ verdict: 'clean' | 'problems'; gateId?: string } | undefined> {
  if (check0.state !== 'reported' || !check0.checkerRaw) return undefined
  const text = await gateTextOf(c.store, manifest)
  if (!text) return undefined
  // 「重新算报告 → 写报告 → 开关卡」整个在这次检查的锁里做，并在锁里重读检查记录和「不改」清单：
  // 并发的两次重算排队，较早那次算出的旧报告不会盖掉后面算出的新报告（不会出现关卡开着、报告却还写着「有问题」）
  const done = await c.reqGate.checks.withGateLock(check0.project, check0.workItem, check0.id, async () => {
    const check = await c.reqGate.checks.get(check0.id)
    if (check.state !== 'reported' || !check.checkerRaw) return undefined
    const report = await buildReport(c, check, manifest, text, check.checkerRaw)
    if (!report) {
      await audit(c, ctx, 'reqgate.reevaluate.failed', { workItem: check.workItem, checkId: check.id, reason: '存下的检查员原文读不出来' })
      return undefined
    }
    await c.reqGate.checks.update(check.id, { report })
    return { check, report, gate: report.verdict === 'clean' ? await createGateLocked(c, check, manifest) : undefined }
  })
  if (!done) return undefined
  if (done.gate) await announceGate(c, ctx, done.check, done.gate, done.report)
  return { verdict: done.report.verdict, ...(done.gate ? { gateId: done.gate.id } : {}) }
}

// ---------- 确认 ----------

/** 装在 store.confirm 上：带指示人的 requirement 必须有针对这份内容、已由指示人确认的关卡，否则不能确认。没启用、没有指示人的需求不受影响。 */
export async function reqGateConfirmGuard(c: Collab, ctx: Ctx, m: Manifest): Promise<void> {
  if (!reqGateEnabled(c) || m.type !== 'requirement' || !m.instructor || !m.contentHash) return // 没有内容哈希 = 门禁关着时写的草稿，不管
  const gates = await c.relay.gates.listIn(m.project, m.workItem)
  if (gates.some(g => g.kind === 'requirement' && g.state === 'confirmed' && g.requirementRef === refOf(m) && g.sha === m.contentHash)) return
  await audit(c, ctx, 'artifact.confirm.denied', { ref: refOf(m), reason: 'req_gate_required' })
  throw new CollabError('REQ_GATE_REQUIRED', `${refOf(m)} 要先过需求门禁：检查没问题、由指示人 ${m.instructor} 在「待处理关卡」里确认后，才能确认这份需求（不能直接确认）。`)
}

/** 指示人确认或驳回 requirement 关卡。确认 = 关卡 confirmed + 需求变成 confirmed（走现有路由去设计 / 开发）。 */
export async function decideRequirementGate(c: Collab, ctx: Ctx, id: string, decision: 'approve' | 'reject', reason?: string, opts?: { via?: { service: string; channel: string; actor: string } }): Promise<{ gate: Gate; manifest?: Manifest; route?: AutoRouteResult }> {
  if (ctx.actor.kind !== 'person' || opts?.via) {
    await audit(c, ctx, 'relay.gate.denied', { gateId: id, reason: '需求关卡只能由指示人本人确认（不能由 bot、服务或桥代为确认）' })
    throw new CollabError('GATE_DENIED', `需求关卡只能由指示人本人（人）确认或驳回，${ctx.actor.kind}:${ctx.actor.id} 不行`)
  }
  if (decision === 'reject' && !reason?.trim()) throw new CollabError('REASON_REQUIRED', '驳回关卡必须写理由')
  const gate = await c.relay.gates.get(id)
  if (gate.kind !== 'requirement') throw new CollabError('BAD_INPUT', `${id} 不是需求关卡`)
  if (gate.state === 'superseded') throw new CollabError('STALE_SHA', `${id} 针对的需求内容已经被新版本取代，作废了，不能确认（${gate.reason ?? ''}）`.trim())
  const project = gate.project
  const m = await latestRequirement(c, project, gate.workItem)
  if (gate.state === 'pending' && (!m || refOf(m) !== gate.requirementRef || m.contentHash !== gate.sha)) {
    await c.relay.gates.decide(id, { state: 'superseded', decidedBy: 'router', reason: '需求已更新' })
    throw new CollabError('STALE_SHA', `${id} 针对的是 ${gate.requirementRef}，但需求现在是 ${m ? refOf(m) : '没有'}，旧内容的关卡作废了`)
  }
  const instructorOk = gate.instructor === ctx.actor.id
  const note = reason?.trim()
  if (!instructorOk && [...(note ?? '')].length < 5) throw new CollabError('REASON_REQUIRED', `这个关卡的指示人是 ${gate.instructor}；你不是他，代他${decision === 'approve' ? '确认' : '驳回'}必须写明理由：至少 5 个字，并写清楚是怎么联系上指示人的（电话、会议、当面……），会记进审计和关卡`)
  const decided = await c.relay.gates.decide(id, { state: decision === 'approve' ? 'confirmed' : 'rejected', decidedBy: ctx.actor.id, ...(instructorOk ? (note ? { reason: note } : {}) : { reason: `代指示人 ${gate.instructor}：${note}` }) })
  await audit(c, ctx, decision === 'approve' ? 'reqgate.gate.approve' : 'reqgate.gate.reject', { gateId: id, workItem: gate.workItem, ref: gate.requirementRef, ...(note ? { reason: note } : {}), ...(instructorOk ? {} : { onBehalfOf: gate.instructor }) })
  if (decision === 'reject') {
    if (m?.author.kind === 'bot') await tell(c, ctx, { kind: 'bot', id: m.author.id }, `${gate.requirementRef} 被指示人 ${gate.instructor} 驳回：${note}。请和 ${gate.instructor} 在对话里改，改好交新版本。`, gate.workItem)
    return { gate: decided }
  }
  const { manifest, route } = await confirmAndRoute(c, ctx, gate.requirementRef!)
  return { gate: decided, manifest, ...(route ? { route } : {}) }
}

// ---------- 后台看的 ----------

const summaryOf = (k: Check) => ({ id: k.id, ref: k.ref, version: k.version, state: k.state, instructor: k.instructor, checker: k.checker ?? null, handoffId: k.handoffId ?? null, checklistRevision: k.checklistRevision, dispatchedAt: k.dispatchedAt, reportedAt: k.reportedAt ?? null, verdict: k.report?.verdict ?? null, gateId: k.gateId ?? null, note: k.note ?? null })

/** 看板卡片用：这个工作项的需求关卡和各版本的检查结果。 */
export async function reqGateCardFacts(c: Collab, project: string, workItem: string): Promise<{ gates: Gate[]; checks: Array<{ version: number; state: string; verdict: 'clean' | 'problems' | null }> }> {
  return {
    gates: (await c.relay.gates.listIn(project, workItem)).filter(g => g.kind === 'requirement'),
    checks: (await c.reqGate.checks.listIn(project, workItem)).map(k => ({ version: k.version, state: k.state, verdict: k.report?.verdict ?? null }))
  }
}

/** 工作项详情里的「需求检查」：检查记录、最新的报告、人说过「不改」的、需求关卡。没有任何检查记录返回 undefined。 */
export async function reqGateView(c: Collab, project: string, workItem: string): Promise<Record<string, unknown> | undefined> {
  const checks = await c.reqGate.checks.listIn(project, workItem)
  const gates = (await c.relay.gates.listIn(project, workItem)).filter(g => g.kind === 'requirement')
  if (!checks.length && !gates.length) return undefined
  const latest = checks.filter(k => k.state !== 'superseded').at(-1) ?? checks.at(-1)
  return { enabled: reqGateEnabled(c), checks: checks.map(summaryOf), latest: latest ? { ...summaryOf(latest), report: latest.report ?? null } : null, waivers: await c.reqGate.checks.waivers(project, workItem), gates }
}

/** 关卡详情：终稿、检查报告、和上一版的差异。 */
export async function reqGateGateView(c: Collab, gate: Gate): Promise<Record<string, unknown> | undefined> {
  if (gate.kind !== 'requirement' || !gate.requirementRef) return undefined
  const m = await c.store.findByRef(gate.requirementRef)
  const text = (await gateTextOf(c.store, m)) ?? ''
  const prev = (await c.store.manifestsOf(m.project, m.workItem)).filter(x => x.type === 'requirement' && x.version < m.version).at(-1)
  const prevText = prev ? ((await gateTextOf(c.store, prev)) ?? '') : undefined
  const check = gate.checkId ? await c.reqGate.checks.get(gate.checkId).catch(() => undefined) : undefined
  return {
    ref: gate.requirementRef,
    instructor: gate.instructor ?? m.instructor ?? null,
    text,
    previous: prev ? { ref: refOf(prev), text: prevText } : null,
    diff: prevText === undefined ? null : diffLines(prevText, text),
    transcript: m.transcript ? { turns: m.transcript.turns, bytes: m.transcript.bytes } : null,
    check: check ? summaryOf(check) : null,
    report: check?.report ?? null,
    waivers: await c.reqGate.checks.waivers(m.project, m.workItem)
  }
}
