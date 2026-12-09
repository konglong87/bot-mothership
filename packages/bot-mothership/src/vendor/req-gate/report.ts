// 本文件由 packages/req-gate/src 同步而来（在 packages/req-gate 里运行 `pnpm sync`），不要直接改这里。
import { z } from 'zod'
import { parseCheckResult, PROBLEM_KINDS } from './checklist.ts'
import { checkLinks, checkScope, checkSections, DEFAULT_SECTIONS } from './structure.ts'
import { checkSources, parseItems } from './source.ts'
import type { TranscriptTurn } from './source.ts'
import { QUOTE_MIN, countChars, quoteFinder, sha256, squash } from './text.ts'
import { VerifiedProblemSchema, verifyCheckResult } from './verify.ts'
import type { VerifiedProblem } from './verify.ts'

/** 后台可改的设置。公司特有的内容（哪些词算敏感、要哪些段落）都在这里，不写在代码里。 */
export const GateConfigSchema = z.object({
  /** 终稿字数上限（非空白字符）。 */
  maxChars: z.number().int().min(100).default(4000),
  /** 规则条数上限。 */
  maxItems: z.number().int().min(1).default(25),
  /** 引用至少几个字。 */
  quoteMin: z.number().int().min(2).default(QUOTE_MIN),
  /** 标了「人的原话」就必须附对话记录。 */
  requireTranscript: z.boolean().default(true),
  /** 必须有的段落；不给 = DEFAULT_SECTIONS。 */
  sections: z.array(z.object({ key: z.string().min(1), label: z.string().min(1), aliases: z.array(z.string()).default([]) })).optional(),
  /** 出现就在报告里高亮的词（例如隐私、敏感数据相关）；只标出来，不挡路。 */
  sensitiveTerms: z.array(z.string().min(1).max(40)).max(100).default([])
})
export type GateConfig = z.input<typeof GateConfigSchema>

/** 人对某个问题说「不改」：理由写进报告，下一轮不再提。 */
export const WaiverSchema = z.object({
  problemId: z.string(),
  kind: z.enum(PROBLEM_KINDS),
  quotes: z.array(z.string()),
  reason: z.string().min(1).max(300),
  /** 谁记的：人自己，或产品 bot 转述人的话。 */
  by: z.string(),
  via: z.enum(['person', 'bot']),
  at: z.string(),
  /** bot 转述时附的人的原话，以及它在对话记录里有没有找到。 */
  humanQuote: z.string().optional(),
  humanQuoteVerified: z.boolean().optional()
})
export type Waiver = z.infer<typeof WaiverSchema>

export const ProgramIssueSchema = z.object({ code: z.string(), items: z.array(z.string()), text: z.string(), detail: z.string().optional() })
export type ProgramIssue = z.infer<typeof ProgramIssueSchema>

export const GateReportSchema = z.object({
  v: z.literal(1),
  ref: z.string().optional(),
  contentHash: z.string(),
  checklistRevision: z.number().int().min(0),
  createdAt: z.string(),
  /** clean = 没有要处理的问题，可以交给指示人确认；problems = 要回到人和产品 bot 的对话里处理。 */
  verdict: z.enum(['clean', 'problems']),
  /** 程序检查的问题：来源、模板、编号对应、范围。 */
  program: z.array(ProgramIssueSchema),
  /** 检查员的问题（引用已核对、人说过「不改」的已除去）。 */
  problems: z.array(VerifiedProblemSchema),
  /** 人说过「不改」的问题：理由在这里，人确认时看得到。 */
  waived: z.array(z.object({ problem: VerifiedProblemSchema, waiver: WaiverSchema })),
  /** 只标不挡路的：合规提示、敏感词。 */
  flags: z.array(z.object({ kind: z.enum(['compliance', 'sensitive_term']), text: z.string(), quotes: z.array(z.string()) })),
  conflictCheck: z.object({ status: z.enum(['checked', 'not_checked']), note: z.string() }),
  checkerSummary: z.string(),
  /** 检查员报了但引用对不上原文、被丢掉的问题数。 */
  dropped: z.number().int().min(0),
  stats: z.object({ chars: z.number().int(), rules: z.number().int(), acceptance: z.number().int(), humanQuotes: z.number().int(), humanQuotesFound: z.number().int(), confirmedSuggestions: z.number().int() })
})
export type GateReport = z.infer<typeof GateReportSchema>

export interface GateInput {
  /** 需求终稿。 */
  text: string
  /** 写这份需求时的对话记录（没有就核对不了「人的原话」）。 */
  transcript?: readonly TranscriptTurn[]
  /** 检查员交回的结果：它最后一条消息的原文，或已经解析好的对象。 */
  checker: unknown
  config?: GateConfig
  waivers?: readonly Waiver[]
  checklistRevision?: number
  ref?: string
  now?: Date
}

export type GateOutcome = { ok: true; report: GateReport } | { ok: false; reason: 'unparseable' }

/** 两个问题是不是同一个：编号相同，或者类别相同且引用的原文有包含关系（检查员这次引的片段可能比上次长一点短一点）。 */
export function sameIssue(p: Pick<VerifiedProblem, 'id' | 'kind' | 'quotes'>, w: Pick<Waiver, 'problemId' | 'kind' | 'quotes'>): boolean {
  if (p.id === w.problemId) return true
  if (p.kind !== w.kind) return false
  return p.quotes.some(a => w.quotes.some(b => squash(a).includes(squash(b)) || squash(b).includes(squash(a))))
}

/**
 * 母舰收到检查员的结果后做的全部事：解析（容错）→ 逐字引用核对 → 程序检查（来源 / 模板 / 编号 / 范围）→ 去掉人说过「不改」的 → 出报告。
 * 检查员的结果读不出来返回 { ok:false }，由调用方让检查员重发。
 */
export function runGate(input: GateInput): GateOutcome {
  const result = parseCheckResult(input.checker)
  if (!result) return { ok: false, reason: 'unparseable' }
  const config = GateConfigSchema.parse(input.config ?? {})
  const verified = verifyCheckResult(result, input.text, { quoteMin: config.quoteMin })
  const items = parseItems(input.text)
  const program = [
    ...checkScope(input.text, items, { maxChars: config.maxChars, maxItems: config.maxItems }),
    ...checkSections(input.text, config.sections ?? DEFAULT_SECTIONS),
    ...checkLinks(items),
    ...checkSources(items, input.transcript, { requireTranscript: config.requireTranscript, quoteMin: config.quoteMin })
  ]
  const waived: GateReport['waived'] = []
  const problems: VerifiedProblem[] = []
  for (const p of verified.problems) {
    const w = (input.waivers ?? []).find(x => sameIssue(p, x))
    if (w) waived.push({ problem: p, waiver: w })
    else problems.push(p)
  }
  const flags: GateReport['flags'] = verified.flags.map(f => ({ kind: 'compliance' as const, text: `${f.explanation}${f.fix ? `（${f.fix}）` : ''}`, quotes: f.quotes }))
  const hay = squash(input.text)
  for (const term of config.sensitiveTerms) {
    if (!hay.includes(squash(term))) continue
    const line = input.text.split(/\r?\n/u).find(l => squash(l).includes(squash(term)))
    flags.push({ kind: 'sensitive_term', text: `出现「${term}」，涉及的内容请确认时重点看。`, quotes: line ? [line.trim().slice(0, 120)] : [] })
  }
  const humanTurns = (input.transcript ?? []).filter(t => t.speaker === 'human').map(t => quoteFinder(t.text, config.quoteMin))
  const rules = items.filter(i => i.type === 'rule')
  const humanQuotes = rules.filter(r => r.source?.kind === 'human_quote')
  const report: GateReport = {
    v: 1,
    ...(input.ref ? { ref: input.ref } : {}),
    contentHash: sha256(input.text),
    checklistRevision: input.checklistRevision ?? 0,
    createdAt: (input.now ?? new Date()).toISOString(),
    verdict: program.length === 0 && problems.length === 0 ? 'clean' : 'problems',
    program,
    problems,
    waived,
    flags,
    conflictCheck: verified.conflictCheck,
    checkerSummary: verified.summary,
    dropped: verified.dropped,
    stats: {
      chars: countChars(input.text),
      rules: rules.length,
      acceptance: items.length - rules.length,
      humanQuotes: humanQuotes.length,
      humanQuotesFound: humanQuotes.filter(r => {
        const s = r.source
        return s?.kind === 'human_quote' && humanTurns.some(f => f(s.quote))
      }).length,
      confirmedSuggestions: rules.filter(r => r.source?.kind === 'confirmed_suggestion').length
    }
  }
  return { ok: true, report }
}
