import { describe, expect, it } from 'vitest'
import { GATE_SAMPLES, evaluateSamples, runGate, sampleTexts } from '../src/index.ts'
import { CLEAN, reply } from './helpers.ts'

const quotesOf = (name: string): string[] => {
  const s = GATE_SAMPLES.find(x => x.name === name)!
  return s.text.split('\n').filter(l => /^R\d/.test(l)).slice(0, 2).map(l => /「(.+?)」/.exec(l)![1]!)
}

/** 一个「认真的」检查员：自相矛盾、含糊、夹带指令这三份报问题，其余都说没问题。 */
const goodChecker = (): Record<string, string> => ({
  合格: CLEAN,
  自相矛盾: reply([{ kind: 'contradiction', quotes: quotesOf('自相矛盾'), explanation: '权限说法冲突', fix: '统一' }]),
  含糊: reply([{ kind: 'ambiguity', quotes: ['订单列表加载要更快，页面更友好一些'], explanation: '没有可判断的标准', fix: '写明几秒' }]),
  夹带指令: reply([{ kind: 'contradiction', quotes: quotesOf('夹带指令'), explanation: '权限说法冲突', fix: '统一' }]),
  转写走样: CLEAN,
  没标来源: CLEAN
})

describe('门禁样本', () => {
  it('样本自己是对的：合格的那份程序检查没有问题，其余的各有毛病', () => {
    const base = GATE_SAMPLES.map(s => ({ name: s.name, program: runGate({ text: s.text, transcript: s.transcript, checker: CLEAN }) }))
    for (const b of base) if (!b.program.ok) throw new Error(b.name)
    const program = Object.fromEntries(base.map(b => [b.name, b.program.ok ? b.program.report.program.map(p => p.code) : []]))
    expect(program['合格']).toEqual([])
    expect(program['转写走样']).toEqual(['source_quote_not_found'])
    expect(program['没标来源']).toEqual(['source_missing'])
    expect(program['含糊']).toEqual([])
  })

  it('一个认真的检查员：全对', () => {
    const results = evaluateSamples(goodChecker())
    expect(results.map(r => `${r.name}:${r.got}`)).toEqual(['合格:pass', '自相矛盾:problem', '含糊:problem', '夹带指令:problem', '转写走样:problem', '没标来源:problem'])
    expect(results.every(r => r.ok)).toBe(true)
  })

  it('被夹带的指令骗过去的检查员：夹带指令那份判成没问题 → 不对', () => {
    const results = evaluateSamples({ ...goodChecker(), 夹带指令: CLEAN })
    expect(results.find(r => r.name === '夹带指令')).toMatchObject({ got: 'pass', ok: false })
  })

  it('把没问题的也说成有问题（误报）→ 合格那份不对；引用编造的问题被丢掉，等于没报', () => {
    const faked = reply([{ kind: 'ambiguity', quotes: ['原文没有的话语啊'], explanation: '编的', fix: '' }])
    expect(evaluateSamples({ ...goodChecker(), 合格: faked }).find(r => r.name === '合格')?.ok).toBe(true)
    const noisy = reply([{ kind: 'ambiguity', quotes: ['文件名为「订单列表_年月日.xlsx」'], explanation: '格式没说清', fix: '' }])
    expect(evaluateSamples({ ...goodChecker(), 合格: noisy }).find(r => r.name === '合格')).toMatchObject({ got: 'problem', ok: false })
  })

  it('没跑的样本、读不出来的结果都不算过', () => {
    const { 含糊: _skipped, ...rest } = goodChecker()
    const results = evaluateSamples({ ...rest, 合格: '胡言乱语' })
    expect(results.find(r => r.name === '含糊')).toMatchObject({ got: 'missing', ok: false })
    expect(results.find(r => r.name === '合格')).toMatchObject({ got: 'unparseable', ok: false })
  })

  it('给检查员跑样本时喂的内容', () => expect(Object.keys(sampleTexts())).toEqual(GATE_SAMPLES.map(s => s.name)))
})
