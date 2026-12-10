import { describe, expect, it } from 'vitest'
import { checkSources, parseItems } from '../src/index.ts'
import type { TranscriptTurn } from '../src/index.ts'

const doc = [
  'R1. 点击导出下载 xlsx。〔来源：人的原话「导出当前筛选条件下的全部订单」〕',
  'R2. 文件名带日期。（来源：人确认过的建议）',
  'R3. 空结果提示。',
  '- **R4.** 超过一万行分文件。[来源：人的原话「超过一万行要分文件」]',
  'A1. 能下载。〔对应：R1、r2〕',
  'A2. 有提示。',
  '  第二行缩进的续写。〔对应：R3〕'
].join('\n')

const talk: TranscriptTurn[] = [
  { speaker: 'human', text: '我想让订单列表能导出，导出当前筛选条件下的全部订单' },
  { speaker: 'bot', text: '超过一万行要分文件吗？' },
  { speaker: 'human', text: '好' }
]

describe('parseItems', () => {
  const items = parseItems(doc)
  it('读出规则、验收标准、来源和对应', () => {
    expect(items.map(i => i.id)).toEqual(['R1', 'R2', 'R3', 'R4', 'A1', 'A2'])
    expect(items[0]?.source).toEqual({ kind: 'human_quote', quote: '导出当前筛选条件下的全部订单' })
    expect(items[0]?.text).toBe('点击导出下载 xlsx。')
    expect(items[1]?.source).toEqual({ kind: 'confirmed_suggestion' })
    expect(items[2]?.source).toBeUndefined()
    expect(items[3]?.source).toEqual({ kind: 'human_quote', quote: '超过一万行要分文件' })
    expect(items[4]?.covers).toEqual(['R1', 'R2'])
  })
  it('缩进的续写行并进上一条，标注写在末尾', () => {
    expect(items[5]?.text).toContain('第二行缩进的续写')
    expect(items[5]?.covers).toEqual(['R3'])
  })
})

describe('来源写法：只认完整的「人确认过的建议」', () => {
  const src = (raw: string) => parseItems(`R1. x。〔来源：${raw}〕`)[0]?.source
  it('三种完整写法认', () => {
    for (const ok of ['人确认过的建议', '人确认的建议', '确认过的建议', '人确认过的建议。']) expect(src(ok)).toEqual({ kind: 'confirmed_suggestion' })
  })
  it('单写「建议」、「建议（bot 加的）」、「人建议」、「bot 的建议」都是不认识的来源', () => {
    for (const bad of ['建议', '建议（bot 加的）', '人建议', 'bot 的建议', '人确认过的建议之外的补充', '确认建议']) expect(src(bad)).toMatchObject({ kind: 'unknown' })
  })
})

describe('checkSources', () => {
  const items = parseItems(doc)
  it('没来源、来源在对话里「人」说的话里找不到，都报；bot 说的不算人的原话', () => {
    const issues = checkSources(items, talk)
    expect(issues.map(i => `${i.code}:${i.items.join()}`)).toEqual(['source_missing:R3', 'source_quote_not_found:R4'])
  })

  it('没有对话记录就核对不了', () => {
    expect(checkSources(items, undefined).map(i => i.code)).toContain('no_transcript')
    expect(checkSources(items, undefined, { requireTranscript: false }).map(i => i.code)).not.toContain('no_transcript')
  })

  it('不认识的来源、没附原话、原话太短', () => {
    const odd = parseItems(['R1. a。〔来源：老板说的〕', 'R2. b。〔来源：人的原话〕', 'R3. c。〔来源：人的原话「好」〕'].join('\n'))
    expect(checkSources(odd, talk).map(i => i.code)).toEqual(['source_unknown', 'source_no_quote', 'source_quote_short'])
  })

  it('全对的文档没有问题', () => {
    const ok = parseItems('R1. x。〔来源：人的原话「导出当前筛选条件下的全部订单」〕\nR2. y。〔来源：人确认过的建议〕')
    expect(checkSources(ok, talk)).toEqual([])
  })
})
