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
