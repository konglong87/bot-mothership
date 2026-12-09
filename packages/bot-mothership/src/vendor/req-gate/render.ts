// 本文件由 packages/req-gate/src 同步而来（在 packages/req-gate 里运行 `pnpm sync`），不要直接改这里。
import { KIND_LABEL } from './checklist.ts'
import type { GateReport } from './report.ts'

/**
 * 给产品 bot 的文字：把检查里要处理的问题列出来，让它在和人的对话里逐条问人拍板。
 * 只列要处理的；人说过「不改」的不在其中。没有要处理的问题返回空串。
 */
export function renderForProductBot(report: GateReport): string {
  if (report.verdict === 'clean') return ''
  const lines: string[] = ['需求检查发现下面这些问题。请在和指示人的对话里逐条说清楚：每条给出原文、为什么是问题、建议怎么改，让人对每条说「改（怎么改）」或「不改（一句理由）」，也可以「全部按建议」。人说不改的，用 req_gate_waive 记下，下一轮检查不会再提。']
  let n = 0
  for (const p of report.program) lines.push(`${++n}. [程序检查] ${p.text}`)
  for (const p of report.problems) lines.push(`${++n}. [${KIND_LABEL[p.kind]}] ${p.quotes.map(q => `「${q}」`).join(' 与 ')}\n   为什么：${p.explanation}${p.fix ? `\n   建议：${p.fix}` : ''}\n   编号：${p.id}`)
  return lines.join('\n')
}

/** 给指示人看的一句话摘要。 */
export function renderSummary(report: GateReport): string {
  const parts = [report.verdict === 'clean' ? '检查通过，没有要处理的问题' : `有 ${report.program.length + report.problems.length} 个问题要处理`]
  if (report.waived.length) parts.push(`${report.waived.length} 条人说过「不改」`)
  if (report.flags.length) parts.push(`${report.flags.length} 处要重点看`)
  if (report.conflictCheck.status === 'not_checked') parts.push('和现有功能是否冲突：未核对')
  if (report.dropped) parts.push(`检查员有 ${report.dropped} 个问题引用对不上原文，已丢弃`)
  return `${parts.join('；')}。`
}
