// 本文件由 packages/req-gate/src 同步而来（在 packages/req-gate 里运行 `pnpm sync`），不要直接改这里。
import { z } from 'zod'
import { QUOTE_MIN, quoteFinder } from './text.ts'

/** 写需求时的对话记录：只有「人」说的话能当「人的原话」的出处。 */
export const TranscriptSchema = z
  .array(z.object({ speaker: z.enum(['human', 'bot']), text: z.string().min(1).max(20000) }))
  .min(1)
  .max(2000)
export type TranscriptTurn = z.infer<typeof TranscriptSchema>[number]

/** 一条规则的来源：人的原话（带引用），或人确认过的建议。 */
export type ItemSource = { kind: 'human_quote'; quote: string } | { kind: 'human_quote_empty' } | { kind: 'confirmed_suggestion' } | { kind: 'unknown'; raw: string }

export interface DocItem {
  /** R1 / A1：规则和验收标准各自从 1 编号。 */
  id: string
  type: 'rule' | 'acceptance'
  /** 去掉来源 / 对应标注后的正文。 */
  text: string
  /** 在终稿里的行号（从 1 起）。 */
  line: number
  source?: ItemSource
  /** 验收标准对应的规则编号。 */
  covers: string[]
}

/**
 * 条目写法（产品 bot 的澄清 Skill 里要求照这样写）：
 *   R1. 规则正文。〔来源：人的原话「原话片段」〕   或   〔来源：人确认过的建议〕
 *   A1. 验收正文。〔对应：R1、R2〕
 * 括号可以是 〔〕 【】 [] () （）；全角半角、列表符号（- * •）、加粗都能认。
 */
const ITEM_LINE = /^\s*(?:[-*•]\s*)?(?:\*\*)?\[?([RA])\s*(\d{1,3})\]?(?:\*\*)?\s*[.:)、]\s*(.*)$/iu
const SOURCE_MARK = /[〔[【(]\s*来源\s*[:：]\s*([\s\S]*?)\s*[〕\]】)]\s*$/u
const COVER_MARK = /[〔[【(]\s*对应\s*[:：]\s*([^〕\]】)]*?)\s*[〕\]】)]\s*$/u
const QUOTE_IN = /[「“"『]([\s\S]+?)[」”"』]/u

function parseSource(raw: string): ItemSource {
  const s = raw.trim()
  if (/^(?:人的原话|原话)/u.test(s)) {
    const rest = s.replace(/^(?:人的原话|原话)\s*[:：]?\s*/u, '')
    const quote = (QUOTE_IN.exec(rest)?.[1] ?? rest).trim()
    return quote ? { kind: 'human_quote', quote } : { kind: 'human_quote_empty' }
  }
  // 只认完整写法；单写「建议」「建议（bot 加的）」都不算（bot 自己的建议没有人确认过）
  if (/^(?:人确认过的建议|人确认的建议|确认过的建议)[。.\s]*$/u.test(s)) return { kind: 'confirmed_suggestion' }
  return { kind: 'unknown', raw: s.slice(0, 80) }
}

/** 从终稿里读出规则和验收标准。一条条目可以有缩进的后续行；标注写在最后一行末尾。 */
export function parseItems(text: string): DocItem[] {
  const lines = text.normalize('NFKC').split(/\r?\n/u)
  const raw: { id: string; type: DocItem['type']; line: number; body: string }[] = []
  lines.forEach((line, index) => {
    const m = ITEM_LINE.exec(line)
    if (m) {
      const type = m[1]!.toUpperCase() === 'R' ? 'rule' : 'acceptance'
      raw.push({ id: `${m[1]!.toUpperCase()}${Number(m[2])}`, type, line: index + 1, body: m[3] ?? '' })
    } else if (raw.length && /^(?:\s{2,}|\t)\S/u.test(line)) raw.at(-1)!.body += `\n${line.trim()}`
  })
  return raw.map(r => {
    let body = r.body.trim()
    const item: DocItem = { id: r.id, type: r.type, text: '', line: r.line, covers: [] }
    const cover = COVER_MARK.exec(body)
    if (cover) {
      item.covers = [...new Set((cover[1] ?? '').split(/[、,，;；\s]+/u).map(x => x.trim().toUpperCase().replace(/^R0*(\d+)$/u, 'R$1')).filter(Boolean))]
      body = body.slice(0, cover.index).trim()
    }
    const source = SOURCE_MARK.exec(body)
    if (source) {
      item.source = parseSource(source[1] ?? '')
      body = body.slice(0, source.index).trim()
    }
    item.text = body
    return item
  })
}

export interface SourceIssue {
  code: 'no_transcript' | 'source_missing' | 'source_unknown' | 'source_no_quote' | 'source_quote_short' | 'source_quote_not_found'
  items: string[]
  text: string
}

/**
 * 来源标注检查：每条规则都要标来源；标「人的原话」的，原话必须真的出现在对话里「人」说的话中（和核对检查员引用同一个函数）。
 * 没有对话记录时，标了「人的原话」的核对不了，报一个 no_transcript（要求对话记录时）。
 */
export function checkSources(items: readonly DocItem[], transcript: readonly TranscriptTurn[] | undefined, opts: { requireTranscript?: boolean; quoteMin?: number } = {}): SourceIssue[] {
  const min = opts.quoteMin ?? QUOTE_MIN
  const humanTurns = (transcript ?? []).filter(t => t.speaker === 'human')
  const finders = humanTurns.map(t => quoteFinder(t.text, min))
  const issues: SourceIssue[] = []
  const rules = items.filter(i => i.type === 'rule')
  if (opts.requireTranscript !== false && humanTurns.length === 0 && rules.some(r => r.source?.kind === 'human_quote')) {
    issues.push({ code: 'no_transcript', items: rules.filter(r => r.source?.kind === 'human_quote').map(r => r.id), text: '终稿里有标「人的原话」的规则，但没有附上对话记录，没法核对原话是不是真的出现过。请提交时附上完整的对话记录。' })
  }
  for (const rule of rules) {
    const s = rule.source
    if (!s) issues.push({ code: 'source_missing', items: [rule.id], text: `${rule.id} 没有标来源：这条规则是谁说的？请标「来源：人的原话「…」」或「来源：人确认过的建议」。` })
    else if (s.kind === 'unknown') issues.push({ code: 'source_unknown', items: [rule.id], text: `${rule.id} 的来源「${s.raw}」不认识：只能是「人的原话」或「人确认过的建议」。` })
    else if (s.kind === 'human_quote_empty') issues.push({ code: 'source_no_quote', items: [rule.id], text: `${rule.id} 标了「人的原话」，但没有附上原话。` })
    else if (s.kind === 'human_quote') {
      const quote = s.quote
      if ([...quote.replace(/\s+/gu, '')].length < min) issues.push({ code: 'source_quote_short', items: [rule.id], text: `${rule.id} 附的原话「${quote}」太短（至少 ${min} 个字），没法证明是人说的。` })
      else if (humanTurns.length && !finders.some(f => f(quote))) issues.push({ code: 'source_quote_not_found', items: [rule.id], text: `${rule.id} 标的「人的原话」在对话记录里找不到：「${quote}」。是转写走样，还是这条其实是 bot 自己补的？` })
    }
  }
  return issues
}
