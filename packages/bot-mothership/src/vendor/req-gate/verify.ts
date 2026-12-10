// 本文件由 packages/req-gate/src 同步而来（在 packages/req-gate 里运行 `pnpm sync`），不要直接改这里。
import { z } from 'zod'
import { PROBLEM_KINDS } from './checklist.ts'
import type { CheckResult } from './checklist.ts'
import { QUOTE_MIN, problemId, quoteFinder } from './text.ts'

export const VerifiedProblemSchema = z.object({
  id: z.string(),
  kind: z.enum(PROBLEM_KINDS),
  quotes: z.array(z.string()).min(1).max(2),
  explanation: z.string(),
  fix: z.string()
})
export type VerifiedProblem = z.infer<typeof VerifiedProblemSchema>

export interface VerifiedCheck {
  /** 引用都核对上了、要处理的问题（合规提示除外；没有截断）。 */
  problems: VerifiedProblem[]
  /** 合规提示：只标出来，不挡路，人确认时高亮。 */
  flags: VerifiedProblem[]
  /** 因为引用在原文里找不到而丢掉的问题数。 */
  dropped: number
  conflictCheck: { status: 'checked' | 'not_checked'; note: string }
  summary: string
}

/** 一份报告最多列出的问题数；多出来的不会消失，见 report.ts 的 too_many_problems。 */
export const MAX_PROBLEMS = 12

/**
 * 逐字引用核对：一个问题的每段引用都要在原文里找到（去空白、全半角统一，每段至少 4 个字），有一段找不到整个问题就丢掉，记下丢了几个。
 * 防的是检查员（或夹在原文里的指令）编出不存在的问题。
 */
export function verifyCheckResult(result: CheckResult, text: string, opts: { quoteMin?: number } = {}): VerifiedCheck {
  const found = quoteFinder(text, opts.quoteMin ?? QUOTE_MIN)
  const kept: VerifiedProblem[] = []
  for (const p of result.problems) {
    if (!p.quotes.every(found)) continue
    const id = problemId(p.kind, p.quotes)
    if (kept.some(k => k.id === id)) continue
    kept.push({ id, kind: p.kind, quotes: p.quotes, explanation: p.explanation, fix: p.fix })
  }
  // 这里不截断：人说过「不改」的要先去掉，再由 runGate 截断（先截断会让被截掉的问题悄悄消失）
  const problems = kept.filter(p => p.kind !== 'compliance')
  const flags = kept.filter(p => p.kind === 'compliance')
  return { problems, flags, dropped: result.problems.length - kept.length, conflictCheck: { status: result.conflict_check.status, note: result.conflict_check.note }, summary: result.summary }
}
