/** Artifact contents of the relay flow (plan section 9.2). Every artifact carries workItem, repo and sha, except `review` (plan 9.6: the mothership's own review format) and `merge` (9.5). */

export type ReviewVerdict = 'pass' | 'changes' | 'human'

/** One finding of a review (the mothership's ReviewContentSchema). */
export interface ReviewItem {
  level: 'must' | 'suggest'
  file?: string
  line?: number
  text: string
}

export interface MrContent {
  workItem: string
  repo: string
  sha: string
  mr: string
  url: string
  sourceBranch: string
  /** Drill extras (not in 9.2): why this MR was (re)made. */
  reworkOf?: string
  reason?: string
}

/** The mothership's existing review format (plan 9.6): `{ mr, sourceSha, verdict, findings[], summary }`. */
export interface ReviewContent {
  mr: string
  sourceSha: string
  verdict: ReviewVerdict
  findings: ReviewItem[]
  summary: string
}

/** The plan the drill uses to open a work item (rule plan-confirmed → dev). */
export interface PlanContent {
  workItem: string
  repo: string
  /** Which planted bug to fix: TOY-1 or TOY-2. */
  bug: string
  title: string
  baseBranch: string
}

export interface ParsedRef {
  workItem: string
  type: string
  version: number
}

/** `TOY-1.a.k3f9/review@v2` → parts. */
export function parseRef(ref: string): ParsedRef | undefined {
  const m = /^([^/\s@]+)\/([a-z]+)@v(\d+)$/.exec(ref)
  return m ? { workItem: m[1]!, type: m[2]!, version: Number(m[3]) } : undefined
}

export function formatRef(workItem: string, type: string, version: number): string {
  return `${workItem}/${type}@v${version}`
}

export const sameSha = (a: string, b: string): boolean => {
  const x = a.toLowerCase()
  const y = b.toLowerCase()
  return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x))
}

export const oneLine = (s: string, n = 200): string => s.replace(/\s+/g, ' ').trim().slice(0, n)
