import { describe, expect, it } from 'vitest'
import { ChecklistError, DEFAULT_CHECKLIST, GATE_SAMPLES, activeChecklist, diffLines, evaluateSamples, initialChecklist, recordSampleRun, saveChecklist } from '../src/index.ts'

const now = new Date('2026-12-09T08:00:00Z')
const text = '只查矛盾和含糊。这是一份新版清单，字数够用了。'

describe('清单版本', () => {
  it('没有启用的版本就用内置的（版本 0）', () => expect(activeChecklist(initialChecklist())).toEqual({ revision: 0, text: DEFAULT_CHECKLIST }))

  it('保存新版本后还没启用，样本全对才启用；没全对继续用旧的', () => {
    let rec = saveChecklist(initialChecklist(), { revision: 0, text, reason: '先只查矛盾' }, now)
    expect(rec.revision).toBe(1)
    expect(activeChecklist(rec).revision).toBe(0)
    const failed = GATE_SAMPLES.map(s => ({ name: s.name, expect: s.expect, got: 'pass', ok: s.expect === 'pass' }))
    rec = recordSampleRun(rec, 1, failed, now)
    expect(rec.lastRun?.passed).toBe(false)
    expect(activeChecklist(rec).revision).toBe(0)
    rec = recordSampleRun(rec, 1, evaluateSamples({}).map(r => ({ ...r, ok: true })), now)
    expect(activeChecklist(rec)).toEqual({ revision: 1, text })
  })

  it('再保存一版，旧的启用版本继续有效，直到新的样本通过', () => {
    let rec = saveChecklist(initialChecklist(), { revision: 0, text, reason: '第一版' }, now)
    rec = recordSampleRun(rec, 1, [{ name: 'x', expect: 'pass', got: 'pass', ok: true }], now)
    rec = saveChecklist(rec, { revision: 1, text: `${text}加一句。`, reason: '第二版' }, now)
    expect(rec.revision).toBe(2)
    expect(activeChecklist(rec).revision).toBe(1)
    expect(rec.lastRun).toBeUndefined()
    expect(rec.history.map(h => h.revision)).toEqual([2, 1])
  })

  it('并发、太短、没理由都拒绝', () => {
    const rec = initialChecklist()
    expect(() => saveChecklist(rec, { revision: 5, text, reason: '理由' }, now)).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }))
    expect(() => saveChecklist(rec, { revision: 0, text: '太短', reason: '理由' }, now)).toThrow(ChecklistError)
    expect(() => saveChecklist(rec, { revision: 0, text, reason: '' }, now)).toThrow(expect.objectContaining({ code: 'REASON_REQUIRED' }))
    expect(() => recordSampleRun(rec, 3, [], now)).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }))
  })
})

describe('diffLines', () => {
  it('按行比较', () => {
    expect(diffLines('a\nb\nc', 'a\nx\nc\nd')).toEqual([
      { op: 'same', text: 'a' },
      { op: 'del', text: 'b' },
      { op: 'add', text: 'x' },
      { op: 'same', text: 'c' },
      { op: 'add', text: 'd' }
    ])
    expect(diffLines('same', 'same').every(l => l.op === 'same')).toBe(true)
  })
})
