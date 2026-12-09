// 本文件由 packages/req-gate/src 同步而来（在 packages/req-gate 里运行 `pnpm sync`），不要直接改这里。
import { createHash } from 'node:crypto'

/** 去掉空白、全角半角统一后的文本：中文复制粘贴会多出或丢掉空格，核对引用时不能因此对不上。 */
export const squash = (text: string): string => text.normalize('NFKC').replace(/\s+/gu, '')

/** 计入字数的字符：所有非空白字符（按 Unicode 码点算）。 */
export const countChars = (text: string): number => [...text.replace(/\s+/gu, '')].length

/** 一段引用至少要有这么多个字才算数（太短的片段到处都能找到，等于没核对）。 */
export const QUOTE_MIN = 4

/**
 * 逐字引用核对：返回一个函数，问「这段引用是不是真的出现在原文里」。
 * 两边都先 squash；引用不足 min 个字一律算找不到。检查员的引用和「人的原话」都用它，是同一个做法。
 */
export function quoteFinder(text: string, min = QUOTE_MIN): (quote: string) => boolean {
  const haystack = squash(text)
  return quote => {
    const q = squash(quote)
    return [...q].length >= min && haystack.includes(q)
  }
}

export const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

/** 一个问题的编号：由类别和引用的原文算出，同一个问题每次检查得到同一个编号（人说过「不改」的就靠它认出来）。 */
export function problemId(kind: string, quotes: readonly string[]): string {
  return `P-${sha256(`${kind}\n${quotes.map(squash).sort().join('\n')}`).slice(0, 8)}`
}
