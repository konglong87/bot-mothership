import { readFileSync } from 'node:fs'

let cached: string | undefined

/** 本包的版本号（读 package.json；src/ 和 lib/ 下都在上一层）。读不到就是 "unknown"。 */
export function packageVersion(): string {
  if (cached) return cached
  try {
    const v = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: unknown }).version
    cached = typeof v === 'string' ? v : 'unknown'
  } catch {
    cached = 'unknown'
  }
  return cached
}
