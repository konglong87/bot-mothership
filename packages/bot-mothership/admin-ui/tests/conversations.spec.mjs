import { afterEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, lastAudit, pageText, startEnv, waitFor } from './helpers.mjs'

let env
afterEach(async () => {
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  for (let i = 0; i < 5 && dialog(); i++) (byText('button', '关闭', dialog()) ?? byText('button', '取消', dialog()))?.click()
  await env?.close()
  env = undefined
})

const open = async (fake = {}, view = 'conversations') => {
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  env = await startEnv({ fake })
  await env.login()
  await env.view(view)
}
const rows = () => $$('a.cv-row')
const rowOf = wi => rows().find(a => a.textContent.includes(wi))

describe('对话列表：一行一个对话', () => {
  it('标题带工作项编号和标题；有条数、最后时间、参与的 bot；点一行进详情', async () => {
    await open()
    const r = rowOf('REQ-0008')
    expect(r.textContent).toContain('SpO2 提醒阈值可配置')
    expect(r.textContent).toMatch(/\d+ 条/)
    expect(r.textContent).toContain('参与的 bot')
    expect(r.getAttribute('href')).toBe('#/conversation/w~REQ-0008')
    expect($('.cv-preview', r).textContent).toContain('字') // 要理由时只有「谁 · 种类 · N 字」，没有正文
    expect(pageText()).not.toContain('设计稿已出')
  })

  it('有死信或待处理的在前；筛选条上的数字对得上；「有死信或待处理」只留有问题的', async () => {
    await open()
    const flags = rows().map(a => a.dataset.problem === 'true')
    expect(flags).toEqual([...flags].sort((a, b) => Number(b) - Number(a)))
    const all = Number($('.board-chip[data-category=""] .board-chip-count').textContent)
    const bad = Number($('.board-chip[data-category="problem"] .board-chip-count').textContent)
    expect(all).toBe(rows().length)
    expect(bad).toBeGreaterThan(0)
    $('.board-chip[data-category="problem"]').click()
    expect(rows()).toHaveLength(bad)
    expect(rows().every(a => a.dataset.problem === 'true')).toBe(true)
  })

  it('按两个 bot 串：标题是「A ⇄ B」', async () => {
    await open()
    const g = $('select[name="group"]')
    g.value = 'pair'
    g.dispatchEvent(new Event('change'))
    $('.filter-bar button[type="submit"]').click()
    await waitFor(() => rows().some(a => a.dataset.id.startsWith('p~')))
    expect($('.cv-title-text', rows()[0]).textContent).toContain('⇄')
    expect(rows()[0].textContent).toContain('涉及的工作项')
  })

  it('免理由（测试期）：最前面几个对话的预览是最后一句的正文，写审计', async () => {
    await open({ viewReasonOptional: true })
    const r = rowOf('REQ-0008')
    const last = env.fake.state.messages.filter(m => m.workItem === 'REQ-0008').at(-1)
    await waitFor(() => $('.cv-preview', r).textContent.includes(last.body.slice(0, 8)))
    expect(lastAudit(env.fake, 'admin.body.viewed')).toMatchObject({ reason: '免理由（测试期）', reasonFree: true })
  })
})

describe('对话详情', () => {
  it('顶上有摘要；气泡按日期分隔', async () => {
    await open({}, 'conversations')
    rowOf('REQ-0009').click()
    await waitFor(() => $('.view-body[data-view="conversation"] .thread'))
    expect($('.cv-summary h2').textContent).toContain('REQ-0009')
    expect($$('.cv-day').length).toBeGreaterThan(0)
    expect($$('.bubble').length).toBeGreaterThan(1)
    expect($('.cv-stats').textContent).toMatch(/死信|没有死信/)
  })
})
