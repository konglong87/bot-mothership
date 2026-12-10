import { describe, expect, it } from 'vitest'
import { diffBlock, gateContent, reportBlock, workItemBlock } from '../public/js/views/req-gate.js'

const problem = { id: 'P-1a2b3c4d', kind: 'contradiction', quotes: ['只有管理员可以导出', '所有用户都可以导出'], explanation: '不能同时成立', fix: '统一权限' }
const report = {
  v: 1,
  contentHash: 'a'.repeat(64),
  checklistRevision: 2,
  createdAt: '2026-12-09T08:00:00.000Z',
  verdict: 'problems',
  program: [{ code: 'source_missing', items: ['R3'], text: 'R3 没有标来源：这条规则是谁说的？' }],
  problems: [problem],
  waived: [{ problem: { ...problem, id: 'P-99999999', kind: 'ambiguity', quotes: ['页面更友好'] }, waiver: { problemId: 'P-99999999', kind: 'ambiguity', quotes: ['页面更友好'], reason: '先不量化', by: 'product-bot', via: 'bot', at: '2026-12-09T08:10:00Z', humanQuote: '这个先不改了', humanQuoteVerified: false } }],
  flags: [{ kind: 'compliance', text: '涉及个人数据', quotes: ['导出手机号'] }],
  conflictCheck: { status: 'not_checked', note: '没有知识库' },
  checkerSummary: '有一处矛盾',
  dropped: 2,
  stats: { chars: 320, rules: 4, acceptance: 4, humanQuotes: 3, humanQuotesFound: 2, confirmedSuggestions: 1 }
}
const text = el => el.textContent.replace(/\s+/gu, ' ')

describe('需求门禁的页面片段', () => {
  it('报告：判定、来源统计、未核对、丢弃数、程序问题、检查员问题、重点看、人说过「不改」', () => {
    const t = text(reportBlock(report))
    for (const s of ['有问题要处理', '清单版本 2', '人的原话 3 条（对话里核对上 2）', '人确认过的建议 1 条', '和现有功能是否冲突：未核对（没有知识库）', '引用在原文里找不到，母舰已丢弃', 'R3 没有标来源', '前后矛盾', 'P-1a2b3c4d', '只有管理员可以导出', '建议：统一权限', '要重点看（1）', '涉及个人数据', '人说过「不改」（1）', '理由：先不量化', '产品 bot product-bot 转述', '对话里没核对上']) expect(t).toContain(s)
  })

  it('管理员代指示人记的「不改」：标出是谁替谁记的', () => {
    const proxy = { ...report, waived: [{ ...report.waived[0], waiver: { ...report.waived[0].waiver, via: 'person', by: 'root', onBehalfOf: 'alice' } }] }
    expect(text(reportBlock(proxy))).toContain('root 代 alice 记的')
  })

  it('报告：没问题、已核对；没有报告', () => {
    const clean = text(reportBlock({ ...report, verdict: 'clean', program: [], problems: [], waived: [], flags: [], dropped: 0, conflictCheck: { status: 'checked', note: '' } }))
    expect(clean).toContain('没有要处理的问题')
    expect(clean).toContain('已核对')
    expect(clean).not.toContain('丢弃')
    expect(text(reportBlock(null))).toContain('还没有检查报告')
  })

  it('差异：加的和删的分开标；一字不差；第一版', () => {
    const el = diffBlock([{ op: 'same', text: 'a' }, { op: 'del', text: 'b' }, { op: 'add', text: 'c' }])
    expect([...el.querySelectorAll('.rg-del')].map(x => x.textContent)).toEqual(['- b'])
    expect([...el.querySelectorAll('.rg-add')].map(x => x.textContent)).toEqual(['+ c'])
    expect(text(diffBlock([{ op: 'same', text: 'a' }]))).toContain('一字不差')
    expect(text(diffBlock(null))).toContain('第一版')
  })

  it('关卡内容：需求、指示人、对话记录、报告、差异、终稿全文', () => {
    const el = gateContent({ reqGate: { ref: 'REQ-1/requirement@v2', instructor: 'alice', transcript: { turns: 6, bytes: 900 }, report, previous: { ref: 'REQ-1/requirement@v1' }, diff: [{ op: 'add', text: '新一行' }], text: '终稿正文' } })
    const t = text(el)
    for (const s of ['REQ-1/requirement@v2', '指示人 alice', '对话记录 6 条', '检查报告', '和上一版（REQ-1/requirement@v1）的差异', '新一行', '终稿全文', '终稿正文']) expect(t).toContain(s)
    expect(text(gateContent({}))).toContain('没有可显示的内容')
  })

  it('工作项详情：检查记录一行、卡点说明、最新报告、关卡状态；没有就不显示', () => {
    expect(workItemBlock(null)).toBeNull()
    const t = text(workItemBlock({ checks: [{ version: 1, state: 'superseded', verdict: 'problems' }, { version: 2, state: 'no_checker', verdict: null }], latest: { state: 'no_checker', note: '现在没有能派的检查员', report: null }, gates: [{ id: 'GT-REQ-1-1', state: 'pending' }] }))
    for (const s of ['需求检查', 'v1 已作废（有问题） → v2 没有检查员', '现在没有能派的检查员', 'GT-REQ-1-1 待指示人确认']) expect(t).toContain(s)
  })

  it('#5 后台能记「不改」：最新报告有问题时，每个问题旁边有按钮，点了把这个问题交给处理函数；没问题、或没给处理函数就没有按钮', () => {
    const d = { checks: [{ version: 1, state: 'reported', verdict: 'problems' }], latest: { state: 'reported', note: null, report: { ...report, program: [], waived: [], flags: [] } }, gates: [] }
    const seen = []
    const el = workItemBlock(d, { onWaive: p => seen.push(p.id) })
    const buttons = [...el.querySelectorAll('button')].filter(b => b.textContent.includes('不改'))
    expect(buttons).toHaveLength(1)
    buttons[0].click()
    expect(seen).toEqual(['P-1a2b3c4d'])
    expect([...workItemBlock(d).querySelectorAll('button')]).toHaveLength(0)
    const clean = { ...d, latest: { ...d.latest, report: { ...d.latest.report, verdict: 'clean', problems: [] } } }
    expect([...workItemBlock(clean, { onWaive: () => {} }).querySelectorAll('button')]).toHaveLength(0)
  })

  it('#6 确认需求关卡的弹窗提示：不是指示人就要写至少 5 个字的理由，写清怎么联系上他的', async () => {
    const { approveGate } = await import('../public/js/views/gates.js')
    let opts
    await approveGate({ openDialog: async o => { opts = o; return null }, api: {}, toast() {}, refreshOverview() {} }, { id: 'GT-X-1', kind: 'requirement', instructor: 'alice', requirementRef: 'X/requirement@v1' })
    expect(opts.fields[0].hint).toContain('至少 5 个字')
    expect(opts.fields[0].hint).toContain('怎么联系上他')
    expect(opts.fields[0].hint).toContain('alice')
  })
})
