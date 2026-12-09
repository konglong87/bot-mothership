// 本文件由 packages/req-gate/src 同步而来（在 packages/req-gate 里运行 `pnpm sync`），不要直接改这里。
export interface DiffLine {
  op: 'same' | 'add' | 'del'
  text: string
}

const MAX_LINES = 1500

/** 按行比较两版文字：最长公共子序列，给后台关卡里「和上一版的差异」用。太长的退化成整段删加。 */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split(/\r?\n/u)
  const b = after.split(/\r?\n/u)
  if (a.length > MAX_LINES || b.length > MAX_LINES) return [...a.map(text => ({ op: 'del' as const, text })), ...b.map(text => ({ op: 'add' as const, text }))]
  const n = a.length
  const m = b.length
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ op: 'same', text: a[i]! })
      i++
      j++
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push({ op: 'del', text: a[i++]! })
    else out.push({ op: 'add', text: b[j++]! })
  }
  while (i < n) out.push({ op: 'del', text: a[i++]! })
  while (j < m) out.push({ op: 'add', text: b[j++]! })
  return out
}
