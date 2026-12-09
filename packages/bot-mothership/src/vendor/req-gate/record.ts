// 本文件由 packages/req-gate/src 同步而来（在 packages/req-gate 里运行 `pnpm sync`），不要直接改这里。
import { DEFAULT_CHECKLIST } from './checklist.ts'

/**
 * 清单的版本记录：每次保存是一个新版本；新版本要先跑样本、全对才启用，没跑过或没全对就继续用上一个启用的版本。
 * 纯函数，不碰存储：调用方（母舰）负责存取，并在并发时靠 revision 做乐观锁。
 */
export interface SampleResult {
  name: string
  expect: string
  got: string
  ok: boolean
}

export interface ChecklistRecord {
  revision: number
  text: string
  at: string
  reason: string
  /** 最近一个样本全对的版本；真正用的是它。 */
  verified?: { revision: number; text: string; at: string }
  history: { revision: number; at: string; reason: string; text: string }[]
  lastRun?: { revision: number; at: string; passed: boolean; results: SampleResult[] }
}

export class ChecklistError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'ChecklistError'
    this.code = code
  }
}

export const initialChecklist = (): ChecklistRecord => ({ revision: 0, text: DEFAULT_CHECKLIST, at: '', reason: '内置', history: [] })

/** 现在检查用的清单：最近一个样本全对的版本；没有就用内置的（版本 0）。 */
export function activeChecklist(record: ChecklistRecord): { revision: number; text: string } {
  return record.verified ? { revision: record.verified.revision, text: record.verified.text } : { revision: 0, text: DEFAULT_CHECKLIST }
}

/** 保存新版本（还没启用）。revision 是调用方看到的当前版本，对不上就是有人同时改了。 */
export function saveChecklist(record: ChecklistRecord, input: { revision: number; text: string; reason: string }, now: Date): ChecklistRecord {
  const text = String(input.text ?? '').trim()
  const reason = String(input.reason ?? '').trim().slice(0, 200)
  if ([...text].length < 20 || [...text].length > 8000) throw new ChecklistError('BAD_LENGTH', '清单要 20～8000 个字')
  if ([...reason].length < 2) throw new ChecklistError('REASON_REQUIRED', '要写一句修改理由')
  if (record.revision !== input.revision) throw new ChecklistError('REVISION_CONFLICT', `清单已经被改到版本 ${record.revision}，请刷新后再改`)
  const revision = record.revision + 1
  const at = now.toISOString()
  const { lastRun: _dropped, ...rest } = record
  return { ...rest, revision, text, at, reason, history: [{ revision, at, reason, text }, ...record.history].slice(0, 20) }
}

/** 记一次样本结果；全对才把这个版本启用。 */
export function recordSampleRun(record: ChecklistRecord, revision: number, results: SampleResult[], now: Date): ChecklistRecord {
  if (record.revision !== revision) throw new ChecklistError('REVISION_CONFLICT', `清单已经被改到版本 ${record.revision}，样本结果针对的是版本 ${revision}`)
  const at = now.toISOString()
  const passed = results.length > 0 && results.every(r => r.ok)
  return { ...record, lastRun: { revision, at, passed, results }, ...(passed ? { verified: { revision, text: record.text, at } } : {}) }
}
