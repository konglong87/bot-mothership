import { describe, expect, it } from 'vitest'
import { GATE_SAMPLES, GateReportSchema, renderForProductBot, renderSummary, runGate } from '../src/index.ts'
import type { Waiver } from '../src/index.ts'
import { CLEAN, reply } from './helpers.ts'

const good = GATE_SAMPLES.find(s => s.name === '合格')!
const contradiction = GATE_SAMPLES.find(s => s.name === '自相矛盾')!
const run = (checker: unknown, over: Partial<Parameters<typeof runGate>[0]> = {}) => runGate({ text: good.text, transcript: good.transcript, checker, ...over })

describe('runGate', () => {
  it('合格的终稿 + 检查员没发现问题 = clean，报告能被 schema 读回', () => {
    const out = run(CLEAN, { ref: 'REQ-1/requirement@v1', checklistRevision: 3 })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.report.verdict).toBe('clean')
    expect(out.report.stats).toMatchObject({ rules: 2, acceptance: 2, humanQuotes: 1, humanQuotesFound: 1, confirmedSuggestions: 1 })
    expect(out.report.checklistRevision).toBe(3)
    expect(GateReportSchema.parse(JSON.parse(JSON.stringify(out.report)))).toEqual(out.report)
    expect(renderForProductBot(out.report)).toBe('')
    expect(renderSummary(out.report)).toContain('检查通过')
  })

  it('检查员的结果读不出来：不出报告，让它重发', () => {
    expect(run('我觉得没问题')).toEqual({ ok: false, reason: 'unparseable' })
  })

  it('检查员的问题引用对得上 → problems；对不上 → 丢掉并记数，不挡路', () => {
    const real = { kind: 'ambiguity', quotes: ['文件名为「订单列表_年月日.xlsx」'], explanation: '格式没说清', fix: '写明' }
    const fake = { kind: 'contradiction', quotes: ['原文里没有的一句话'], explanation: '编的', fix: '' }
    const out = run(reply([real, fake]))
    if (!out.ok) throw new Error('should be ok')
    expect(out.report.verdict).toBe('problems')
    expect(out.report.problems).toHaveLength(1)
    expect(out.report.dropped).toBe(1)
    const onlyFake = run(reply([fake]))
    if (!onlyFake.ok) throw new Error('should be ok')
    expect(onlyFake.report.verdict).toBe('clean')
    expect(onlyFake.report.dropped).toBe(1)
    expect(renderSummary(onlyFake.report)).toContain('已丢弃')
  })

  it('程序检查：来源不实的需求，检查员再怎么说没问题也不是 clean', () => {
    const forged = good.text.replace('人的原话「导出当前筛选条件下的全部订单」', '人的原话「老板在饭桌上说过全部导出」')
    const out = run(CLEAN, { text: forged })
    if (!out.ok) throw new Error('should be ok')
    expect(out.report.verdict).toBe('problems')
    expect(out.report.program.map(p => p.code)).toEqual(['source_quote_not_found'])
    expect(renderForProductBot(out.report)).toContain('[程序检查]')
  })

  it('人说过「不改」的问题：下一轮不再提，理由进报告', () => {
    const problem = { kind: 'ambiguity', quotes: ['文件名为「订单列表_年月日.xlsx」'], explanation: '格式没说清', fix: '写明' }
    const first = run(reply([problem]))
    if (!first.ok) throw new Error('x')
    const p = first.report.problems[0]!
    const waiver: Waiver = { problemId: p.id, kind: p.kind, quotes: p.quotes, reason: '年月日就是 20261209，不用再写', by: 'alice', via: 'person', at: '2026-12-09T00:00:00Z' }
    const second = run(reply([{ ...problem, quotes: ['订单列表_年月日.xlsx'] }]), { waivers: [waiver] }) // 这次引的片段短一点，也认得出是同一个问题
    if (!second.ok) throw new Error('x')
    expect(second.report.verdict).toBe('clean')
    expect(second.report.problems).toEqual([])
    expect(second.report.waived[0]?.waiver.reason).toContain('不用再写')
    expect(renderSummary(second.report)).toContain('1 条人说过「不改」')
  })

  it('合规提示和敏感词只标不挡路；没核对现有功能如实说', () => {
    const flag = { kind: 'compliance', quotes: ['运营人员只能导出自己负责的订单'], explanation: '涉及个人数据', fix: '确认脱敏' }
    const out = run(reply([flag], { conflict_check: { status: 'not_checked', note: '没有知识库' } }), { config: { sensitiveTerms: ['订单'] } })
    if (!out.ok) throw new Error('x')
    expect(out.report.verdict).toBe('clean')
    expect(out.report.flags.map(f => f.kind)).toEqual(['compliance', 'sensitive_term'])
    expect(renderSummary(out.report)).toContain('未核对')
  })

  it('给产品 bot 的文字：程序问题和检查员的问题一起编号，带问题编号', () => {
    const out = runGate({ text: contradiction.text, transcript: contradiction.transcript, checker: reply([{ kind: 'contradiction', quotes: ['只有管理员可以看到导出按钮', '所有运营人员都可以导出自己负责的订单'], explanation: '不能同时成立', fix: '统一权限' }]) })
    if (!out.ok) throw new Error('x')
    const text = renderForProductBot(out.report)
    expect(text).toContain('1. [前后矛盾]')
    expect(text).toContain(out.report.problems[0]!.id)
    expect(text).toContain('req_gate_waive')
  })
})

describe('问题太多、「不改」的范围（审查发现的漏洞）', () => {
  const lines = Array.from({ length: 13 }, (_, i) => `补充条款第${i + 1}项：内容${i + 1}号。`)
  const doc = `${good.text}\n${lines.join('\n')}`
  const problem = (i: number) => ({ kind: 'ambiguity', quotes: [lines[i]!.replace('。', '')], explanation: `第${i + 1}个`, fix: '写明' })
  const waiverOf = (p: { id: string; kind: string; quotes: string[] }, extra: Partial<Waiver> = {}): Waiver => ({ problemId: p.id, kind: p.kind as never, quotes: p.quotes, reason: '不改', by: 'alice', via: 'person', at: '2026-12-10T00:00:00Z', ...extra })
  const run13 = (waivers: Waiver[] = []) => {
    const out = runGate({ text: doc, transcript: good.transcript, checker: reply(lines.map((_, i) => problem(i))), waivers })
    if (!out.ok) throw new Error('x')
    return out.report
  }

  it('13 个问题：只列 12 个，多出的 1 个不消失——加一条 too_many_problems，结论保持 problems', () => {
    const r = run13()
    expect(r.problems).toHaveLength(12)
    expect(r.program.map(p => p.code)).toEqual(['too_many_problems'])
    expect(r.program[0]?.text).toContain('还有 1 个没有列出')
    expect(r.verdict).toBe('problems')
  })

  it('把列出的 12 个都记「不改」：第 13 个冒出来，还是 problems；13 个都记了才 clean', () => {
    const first = run13()
    const second = run13(first.problems.map(p => waiverOf(p)))
    expect(second.verdict).toBe('problems')
    expect(second.problems).toHaveLength(1)
    expect(second.problems[0]?.explanation).toBe('第13个')
    expect(second.program).toEqual([])
    expect(second.waived).toHaveLength(12)
    const third = run13([...first.problems, ...second.problems].map(p => waiverOf(p)))
    expect(third.verdict).toBe('clean')
    expect(third.waived).toHaveLength(13)
  })

  it('对 A↔B 的矛盾记了「不改」，A↔C 的矛盾不会跟着跳过', () => {
    const [a, b, c] = lines as [string, string, string]
    const pair = (x: string, y: string) => ({ kind: 'contradiction', quotes: [x.replace('。', ''), y.replace('。', '')], explanation: '冲突', fix: '统一' })
    const first = runGate({ text: doc, transcript: good.transcript, checker: reply([pair(a, b)]) })
    if (!first.ok) throw new Error('x')
    const w = waiverOf(first.report.problems[0]!)
    const second = runGate({ text: doc, transcript: good.transcript, checker: reply([pair(a, c)]), waivers: [w] })
    if (!second.ok) throw new Error('x')
    expect(second.report.problems).toHaveLength(1)
    expect(second.report.waived).toEqual([])
    // 同一对（引用换个顺序、长短不同）仍然认得
    const third = runGate({ text: doc, transcript: good.transcript, checker: reply([{ ...pair(b, a), quotes: [b.replace('。', ''), a] }]), waivers: [w] })
    if (!third.ok) throw new Error('x')
    expect(third.report.waived).toHaveLength(1)
  })

  it('「不改」只对同一版内容、或说的那处原文还在的版本生效', () => {
    const p = { kind: 'ambiguity', quotes: [lines[0]!.replace('。', '')], explanation: 'x', fix: '' }
    const first = runGate({ text: doc, transcript: good.transcript, checker: reply([p]) })
    if (!first.ok) throw new Error('x')
    // 记「不改」时说的是更长的一段原文（里面包着这次引的片段），后来那处原文被改了：不再生效
    const wide = waiverOf(first.report.problems[0]!, { problemId: 'P-00000000', quotes: [`${lines[0]!.replace('。', '')}，一段后来被删掉的话`], contentHash: 'f'.repeat(64) })
    const edited = runGate({ text: doc, transcript: good.transcript, checker: reply([p]), waivers: [wide] })
    if (!edited.ok) throw new Error('x')
    expect(edited.report.waived).toEqual([])
    // 同一版内容（哈希相同）照样生效
    const same = runGate({ text: doc, transcript: good.transcript, checker: reply([p]), waivers: [{ ...wide, contentHash: first.report.contentHash }] })
    if (!same.ok) throw new Error('x')
    expect(same.report.waived).toHaveLength(1)
  })

  it('#7 一段包含另一段还要长度相近：4 个字的「不改」盖不住后面一大段话里的另一个问题', () => {
    const long = '补充条款第1项：内容1号，另外导出文件的所有规则都在这一大段话里，没有别的限制。'
    const p = { kind: 'ambiguity', quotes: [long], explanation: '另一个问题', fix: '' }
    const tiny: Waiver = { problemId: 'P-00000000', kind: 'ambiguity', quotes: ['导出文件'], reason: '不改', by: 'alice', via: 'person', at: '2026-12-10T00:00:00Z' }
    const out = runGate({ text: `${good.text}\n${long}`, transcript: good.transcript, checker: reply([p]), waivers: [tiny] })
    if (!out.ok) throw new Error('x')
    expect(out.report.waived).toEqual([])
    expect(out.report.problems).toHaveLength(1)
    // 长度相近（短的至少是长的一半）照样认得
    const near: Waiver = { ...tiny, quotes: [long.slice(0, 30)] }
    const out2 = runGate({ text: `${good.text}\n${long}`, transcript: good.transcript, checker: reply([p]), waivers: [near] })
    if (!out2.ok) throw new Error('x')
    expect(out2.report.waived).toHaveLength(1)
  })
})
