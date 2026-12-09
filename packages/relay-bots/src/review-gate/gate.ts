import { z } from 'zod'
import { ApiError } from '../client.ts'
import type { ServiceClient } from '../client.ts'
import type { HeartbeatStats } from '../heartbeat.ts'
import type { Log } from '../log.ts'

/**
 * 审核闸门（母舰 I1：「审核通过了吗」只能由受信的服务写）。
 * 审核员 bot 把意见写成一份 doc（{kind:'review-opinion', mr, sourceSha, verdict, findings, summary}），它自己写不了 review；
 * 闸门每轮看盯着的工作项：这份意见是不是审核员写的（母舰记的作者）、是不是针对当前提交、格式合不合格，都对了才用服务令牌写 review。
 * 全部是确定性代码，不问模型；意见里的文字只当数据、只抄进 review 的几个字段，不执行。
 * 影子模式：只写母舰，不发 MR 评论、不发钉钉。
 */
const TEXT_MAX = 2000
const FINDINGS_MAX = 50
const clip = (s: string): string => s.slice(0, TEXT_MAX)

const OpinionSchema = z.object({
  kind: z.literal('review-opinion'),
  mr: z.string().min(1).max(64),
  sourceSha: z.string().regex(/^[0-9a-f]{7,64}$/i),
  verdict: z.enum(['pass', 'changes', 'human']),
  findings: z
    .array(
      z.object({
        level: z.enum(['must', 'suggest']),
        file: z.string().max(300).optional(),
        line: z.number().int().min(1).max(10_000_000).optional(),
        text: z.string().trim().min(1).transform(clip)
      })
    )
    .max(FINDINGS_MAX),
  summary: z.string().transform(clip)
})

export interface ReviewContent {
  mr: string
  sourceSha: string
  verdict: 'pass' | 'changes' | 'human'
  findings: { level: 'must' | 'suggest'; file?: string; line?: number; text: string }[]
  summary: string
}

export type CheckResult = { ok: true; review: ReviewContent; notes: string[] } | { ok: false; reason: 'not_opinion' | 'stale' | 'wrong_mr' } | { ok: false; reason: 'bad_format'; detail: string }

const normMr = (mr: string): string => mr.trim().replace(/^!/, '')
/** 7 位以上的前缀互相包含就算同一个提交（母舰对 sourceSha 也只要求 7～64 位十六进制）。 */
export const sameSha = (a: string, b: string): boolean => {
  const x = a.toLowerCase()
  const y = b.toLowerCase()
  return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x))
}

/** 确定性检查（不碰网络）：意见 → 要写的 review 内容。`mr` 是母舰里这个工作项当前的 mr（ref.mrId、ref.sourceSha）。 */
export function checkOpinion(raw: unknown, mr: { mrId: string; sourceSha: string }): CheckResult {
  if (!raw || typeof raw !== 'object' || (raw as { kind?: unknown }).kind !== 'review-opinion') return { ok: false, reason: 'not_opinion' }
  const parsed = OpinionSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return { ok: false, reason: 'bad_format', detail: `${issue?.path.join('.') || '(根)'} ${issue?.message ?? ''}`.slice(0, 200) }
  }
  const o = parsed.data
  if (!sameSha(o.sourceSha, mr.sourceSha)) return { ok: false, reason: 'stale' }
  if (normMr(o.mr) !== normMr(mr.mrId)) return { ok: false, reason: 'wrong_mr' }
  const findings = o.findings.map(f => ({ level: f.level, ...(f.file ? { file: f.file } : {}), ...(f.line ? { line: f.line } : {}), text: f.text }))
  const notes: string[] = []
  let verdict = o.verdict
  let summary = o.summary
  if (verdict === 'pass' && findings.some(f => f.level === 'must')) {
    verdict = 'human'
    notes.push('pass_with_must')
    summary = `${summary.slice(0, TEXT_MAX - 100)}\n（闸门：审核员写了「通过」却带了「必须改」，自相矛盾，按「需人工」处理。）`
  }
  return { ok: true, review: { mr: mr.mrId, sourceSha: mr.sourceSha, verdict, findings, summary }, notes }
}

export type GateOutcome =
  | 'no_mr' | 'no_opinion' | 'not_opinion' | 'not_reviewer' | 'already_reviewed' | 'stale' | 'wrong_mr' | 'written' | 'rejected' | 'error'
export interface GateResult {
  workItem: string
  result: GateOutcome
  ref?: string
  verdict?: string
  code?: string
}

export interface GateOptions {
  client: ServiceClient
  project: string
  /** 向母舰要待审工作项（GET /v1/service/review-pending）：true 时每轮合并进要盯的清单；旧母舰（404）自动回退到只看 workItems，每 5 分钟再试。默认 true。 */
  discover?: boolean
  /** 每轮取一次要盯的工作项（手工清单，可以空；发现到的会加进来）。 */
  workItems: () => string[]
  /** 算「审核员」的 bot 名字（母舰记的作者）。 */
  reviewers: string[]
  log: Log
}

export function createReviewGate(opts: GateOptions): { tick(): Promise<GateResult[]>; loop(signal: AbortSignal, pollMs: number): Promise<void>; stats(): HeartbeatStats } {
  const { client, project, log } = opts
  const stats: HeartbeatStats = { handled: 0, failed: 0, consecutiveFailures: 0 }
  /** 母舰明确拒绝过的（400 / 409）：同一份意见不重试。 */
  const refused = new Set<string>()
  /** 日志只在结果变化时写，不每 15 秒刷一行。 */
  const last = new Map<string, string>()
  const note = (r: GateResult): void => {
    const key = `${r.result}|${r.ref ?? ''}|${r.code ?? ''}`
    if (last.get(r.workItem) === key) return
    last.set(r.workItem, key)
    if (r.result !== 'no_mr' && r.result !== 'no_opinion') log({ event: 'gate.review', ...r })
  }

  async function one(workItem: string, project: string): Promise<GateResult> {
    const mr = await client.getArtifact(workItem, 'mr', { latest: true }, project)
    if (!mr?.mrRef) return { workItem, result: 'no_mr' }
    const doc = await client.getArtifact(workItem, 'doc', { latest: true }, project)
    if (!doc) return { workItem, result: 'no_opinion' }
    const parsed = (() => {
      const c = doc.content
      if (typeof c !== 'string') return c
      try {
        return JSON.parse(c) as unknown
      } catch {
        return undefined
      }
    })()
    if (!parsed || typeof parsed !== 'object' || (parsed as { kind?: unknown }).kind !== 'review-opinion') return { workItem, result: 'not_opinion', ref: doc.ref }
    // 谁写的以母舰记的作者为准，不信意见里的自称
    if (doc.author?.kind !== 'bot' || !opts.reviewers.includes(doc.author.id)) return { workItem, result: 'not_reviewer', ref: doc.ref }
    const key = `${doc.ref}|${mr.mrRef.sourceSha}`
    if (refused.has(key)) return { workItem, result: 'rejected', ref: doc.ref, code: 'refused_before' }
    const checked = checkOpinion(parsed, mr.mrRef)
    if (!checked.ok && checked.reason !== 'bad_format') return { workItem, result: checked.reason, ref: doc.ref }
    // 当前提交已经有 review 了（上一轮写的，或重启之后）：不再写
    const existing = await client.getArtifact(workItem, 'review', { latest: true }, project)
    const existingSha = (existing?.content as { sourceSha?: unknown } | undefined)?.sourceSha
    if (typeof existingSha === 'string' && sameSha(existingSha, mr.mrRef.sourceSha)) return { workItem, result: 'already_reviewed', ref: existing!.ref }
    // 审核员的意见格式不合格：写一份「需人工」，让接力转人，而不是等到超时
    const review: ReviewContent = checked.ok
      ? checked.review
      : { mr: mr.mrRef.mrId, sourceSha: mr.mrRef.sourceSha, verdict: 'human', findings: [], summary: `审核员的意见格式不合格（${(checked as { detail: string }).detail}），请人工审核。` }
    try {
      const ref = await client.putArtifact({ project, workItem, type: 'review', content: review as unknown as Record<string, unknown>, ref: mr.mrRef })
      return { workItem, result: 'written', ref, verdict: review.verdict }
    } catch (error) {
      if (error instanceof ApiError && (error.status === 400 || error.status === 409)) {
        refused.add(key)
        return { workItem, result: 'rejected', ref: doc.ref, code: error.code ?? `http_${error.status}` }
      }
      throw error
    }
  }

  let discoverOff = false
  let discoverRetryAt = 0
  let discoverFailing = false
  async function discovered(): Promise<Array<{ workItem: string; project: string }>> {
    if (opts.discover === false) return []
    if (discoverOff && Date.now() < discoverRetryAt) return []
    try {
      const items = await client.listReviewPending()
      if (discoverOff || discoverFailing) log({ event: 'gate.discover.ok', recovered: true })
      discoverOff = false
      discoverFailing = false
      return items
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.code === 'TYPE_NOT_ALLOWED')) {
        // 旧母舰没有接口（404）或令牌没有 review 类型：只看手工清单，5 分钟后再试
        if (!discoverOff) log({ event: 'gate.discover.unsupported', status: error.status, code: error.code })
        discoverOff = true
        discoverRetryAt = Date.now() + 5 * 60_000
      } else if (!discoverFailing) {
        log({ event: 'gate.discover.failed', error: error instanceof ApiError ? (error.code ?? `http_${error.status}`) : 'network' })
        discoverFailing = true
      }
      return []
    }
  }

  async function tick(): Promise<GateResult[]> {
    const out: GateResult[] = []
    // 手工清单（用配置里的 project）+ 母舰发现的（用各自的 project）；同一个工作项只看一次
    const todo = new Map<string, string>()
    for (const w of opts.workItems()) todo.set(w, project)
    for (const d of await discovered()) if (!todo.has(d.workItem)) todo.set(d.workItem, d.project)
    for (const [workItem, proj] of todo) {
      let r: GateResult
      try {
        r = await one(workItem, proj)
      } catch (error) {
        // 母舰暂时不可用、令牌不对等：下一轮再试，不标记已处理
        r = { workItem, result: 'error', code: error instanceof ApiError ? (error.code ?? `http_${error.status}`) : 'network' }
      }
      note(r)
      out.push(r)
      if (r.result === 'written') {
        stats.handled++
        stats.lastHandoffAt = new Date().toISOString()
      }
    }
    // 一轮里有出错的算一次失败（母舰不可用、令牌不对）；整轮没错就清零，心跳据此判 degraded
    if (out.some(r => r.result === 'error')) {
      stats.failed++
      stats.consecutiveFailures++
    } else stats.consecutiveFailures = 0
    return out
  }

  async function loop(signal: AbortSignal, pollMs: number): Promise<void> {
    while (!signal.aborted) {
      await tick()
      await new Promise<void>(resolve => {
        const timer = setTimeout(done, pollMs)
        function done(): void {
          clearTimeout(timer)
          signal.removeEventListener('abort', done)
          resolve()
        }
        signal.addEventListener('abort', done, { once: true })
      })
    }
  }

  return { tick, loop, stats: () => ({ ...stats }) }
}
