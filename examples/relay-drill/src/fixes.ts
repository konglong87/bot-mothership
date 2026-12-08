/**
 * The pre-written fix book of the drill dev bot: for each planted bug, the exact edit that fixes it.
 * A "wrong attempt" does not touch the buggy code — it only adds a comment line above it, so a wrong commit can never conflict with the right one.
 */
export interface Fix {
  bug: string
  file: string
  /** Exact text of the buggy line (must occur exactly once). */
  search: string
  /** What replaces it. */
  replace: string
  /** One-line description (used in commit messages). */
  title: string
}

export const FIX_BOOK: Readonly<Record<string, Fix>> = {
  'TOY-1': {
    bug: 'TOY-1',
    file: 'server.js',
    search: "if (Number.isNaN(value) || (value < 0 && value > 100)) return { error: 'value must be between 0 and 100' }",
    replace: "if (Number.isNaN(value) || value < 0 || value > 100) return { error: 'value must be between 0 and 100' }",
    title: 'reject readings outside 0..100'
  },
  'TOY-2': {
    bug: 'TOY-2',
    file: 'public/app.js',
    search: "  msg.textContent = res.ok ? 'Saved' : 'Error: ' + (await res.json()).error",
    replace: "  msg.textContent = res.ok ? 'Saved' : 'Error: ' + (await res.json()).error\n  if (res.ok) await loadList()",
    title: 'reload the list after saving'
  }
}

export type EditMode = 'right' | 'wrong'

export class FixError extends Error {}

/** Apply the right fix, or add the "not fixed yet" comment above the buggy line. `alreadyFixed` = the replacement is already there (a later attempt on the same branch). */
export function applyFix(text: string, fix: Fix, mode: EditMode, note: string): { text: string; changed: boolean } {
  if (mode === 'right' && text.includes(fix.replace)) return { text, changed: false }
  const at = text.indexOf(fix.search)
  if (at < 0) throw new FixError(`cannot find the code of ${fix.bug} in ${fix.file} (it was changed in a way the fix book does not know)`)
  if (text.indexOf(fix.search, at + 1) >= 0) throw new FixError(`the code of ${fix.bug} appears twice in ${fix.file}`)
  if (mode === 'right') return { text: text.slice(0, at) + fix.replace + text.slice(at + fix.search.length), changed: true }
  const lineStart = text.lastIndexOf('\n', at - 1) + 1
  const indent = /^[ \t]*/.exec(text.slice(lineStart, at))![0]
  return { text: text.slice(0, lineStart) + `${indent}// ${note}\n` + text.slice(lineStart), changed: true }
}
