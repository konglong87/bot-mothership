import { afterEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, startEnv, type, waitFor } from './helpers.mjs'

let env
afterEach(async () => {
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  while (dialog()) byText('button', '关闭', dialog())?.click()
  await env?.close()
  env = undefined
})

const open = async (fake = { relay: true }) => {
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  env = await startEnv({ fake })
  await env.login()
  await env.view('handoffs')
}
const group = wi => $(`article.ho-group[data-work-item="${wi}"]`)
const order = () => $$('article.ho-group').map(a => a.dataset.workItem)
const chip = key => $(`.board-chip[data-category="${key}"]`)
const count = key => Number($('.board-chip-count', chip(key)).textContent)
const reload = async () => {
  const n = env.fake.requests.filter(r => r.path.startsWith('/admin/v1/handoffs')).length
  byText('button', '刷新').click()
  await waitFor(() => env.fake.requests.filter(r => r.path.startsWith('/admin/v1/handoffs')).length > n)
  await new Promise(r => setTimeout(r, 80))
}

describe('交接页：按任务分组（接力示例）', () => {
  it('分类和排序：要处理在前，进行中在中，已完成在后；筛选条上的数字对得上', async () => {
    await open()
    const rank = ['attention', 'running', 'done']
    const cats = $$('article.ho-group').map(a => a.dataset.category)
    expect(cats).toEqual([...cats].sort((a, b) => rank.indexOf(a) - rank.indexOf(b)))
    expect(count('')).toBe(order().length)
    expect(count('attention') + count('running') + count('done')).toBe(count(''))
    expect(group('REQ-0034').dataset.category).toBe('attention') // 转人
    expect(group('REQ-0030').dataset.category).toBe('attention') // 等合并关卡
    expect(group('REQ-0031').dataset.category).toBe('running')
    expect(group('REQ-0033').dataset.category).toBe('running')
    expect(group('REQ-0032').dataset.category).toBe('done')
    expect(order().indexOf('REQ-0034')).toBeLessThan(order().indexOf('REQ-0031'))
    expect(order().indexOf('REQ-0031')).toBeLessThan(order().indexOf('REQ-0032'))
  })

  it('默认：没完成的展开，完成的折起；点箭头能展开，刷新后不被冲掉', async () => {
    await open()
    expect(group('REQ-0031').dataset.open).toBe('true')
    expect(group('REQ-0032').dataset.open).toBe('false')
    expect($('.ho-body', group('REQ-0032'))).toBeNull()
    $('.ho-toggle', group('REQ-0032')).click()
    expect(group('REQ-0032').dataset.open).toBe('true')
    expect($$('li.ho-row', group('REQ-0032'))).toHaveLength(3)
    $('.ho-toggle', group('REQ-0031')).click()
    expect(group('REQ-0031').dataset.open).toBe('false')
    await reload()
    expect(group('REQ-0032').dataset.open).toBe('true')
    expect(group('REQ-0031').dataset.open).toBe('false')
  })

  it('接力的任务：组头有小链路图；组内按开发提交分段，每段一个「第 N 次提交 · sha」', async () => {
    await open()
    expect($('.ho-graph .rg-svg', group('REQ-0031'))).toBeTruthy()
    expect($$('.ho-seg-title', group('REQ-0031')).map(t => t.textContent)).toEqual(['第 1 次提交 · 01234567', '第 2 次提交 · f6e5d4c3'])
    expect($$('.ho-seg', group('REQ-0031'))[1].textContent).toContain('修好扫码按钮')
    expect($$('.ho-seg-title', group('REQ-0034'))).toHaveLength(3)
    expect($$('.ho-seg-title', group('REQ-0030'))).toHaveLength(0) // 只有一段，不写段头
    expect(group('REQ-0031').textContent).toContain('第 2 轮')
  })

  it('一行一个交接：步骤、承办、状态、原因；排队和转人写清楚', async () => {
    await open()
    const r5 = $('li[data-handoff="HO-REQ-0031-5"]')
    expect(r5.textContent).toContain('测试')
    expect(r5.textContent).toContain('进行中')
    expect($('.ho-dot', r5).className).toContain('running')
    const q = $('li[data-handoff="HO-REQ-0033-3"]')
    expect(q.textContent).toContain('排在 test 环境后面')
    expect($('.ho-dot', q).className).toContain('queued')
    const human = $('li[data-handoff="HO-REQ-0034-12"]')
    expect(human.textContent).toContain('测试（转人）')
    expect(human.textContent).toContain('停止自动循环')
    expect($('li[data-handoff="HO-REQ-0031-3"] .ho-dot').className).toContain('bad')
    expect($('li[data-handoff="HO-REQ-0030-1"] .ho-refs a').getAttribute('href')).toBe('#/artifacts/REQ-0030')
  })

  it('点任务编号打开工作项详情', async () => {
    await open()
    $('.ho-open-detail', group('REQ-0031')).click()
    await waitFor(() => dialog() && $('.rg-block', dialog()))
    expect(dialog().textContent).toContain('REQ-0031')
  })

  it('筛选：按类别、搜索（编号、标题、交接编号）、按承办 bot；数字跟着搜索走', async () => {
    await open()
    chip('attention').click()
    expect(order().every(wi => group(wi).dataset.category === 'attention')).toBe(true)
    expect(chip('attention').getAttribute('aria-pressed')).toBe('true')
    chip('').click()
    type($('#ho-q'), '扫码')
    expect(order()).toEqual(['REQ-0031'])
    expect(count('')).toBe(1)
    expect(count('running')).toBe(1)
    expect(count('attention')).toBe(0)
    type($('#ho-q'), 'ho-req-0034-12')
    expect(order()).toEqual(['REQ-0034'])
    type($('#ho-q'), '')
    const bot = $('#ho-bot')
    expect([...bot.options].map(o => o.value)).toContain('deploy-bot')
    bot.value = 'deploy-bot'
    bot.dispatchEvent(new Event('change', { bubbles: true }))
    expect(order()).toEqual(['REQ-0033'])
  })

  it('没有符合条件的任务：写一句话', async () => {
    await open()
    type($('#ho-q'), 'zzz-不存在')
    expect($('.empty')?.textContent ?? '').toContain('没有符合条件的任务')
  })

  it('没有任何交接：空状态', async () => {
    await open({})
    env.fake.state.handoffs.length = 0
    await reload()
    expect($('.empty')?.textContent ?? '').toContain('还没有交接')
  })

  it('任务多于 30 个：先画 30 个，按钮展开其余', async () => {
    await open({})
    const base = env.fake.state.handoffs[0]
    for (let i = 0; i < 40; i++) env.fake.state.handoffs.push({ ...base, id: `H-9${String(i).padStart(3, '0')}`, workItem: `REQ-9${String(i).padStart(3, '0')}`, updatedAt: new Date(Date.now() - i * 60_000).toISOString(), history: [...base.history] })
    await reload()
    expect($$('article.ho-group')).toHaveLength(30)
    const more = byText('button', '展开其余 13 个任务')
    expect(more).toBeTruthy()
    more.click()
    expect($$('article.ho-group')).toHaveLength(43)
  })

  it('没有接力的示例：没有小图，其余照常', async () => {
    await open({})
    expect($$('article.ho-group').length).toBeGreaterThan(0)
    expect($('.ho-graph')).toBeNull()
  })
})

describe('交接页：取消交接（0.7.3）', () => {
  it('没结束的交接有取消按钮，已结束的没有；要写理由，取消后状态变已取消', async () => {
    await open()
    const open0 = env.fake.state.handoffs.find(h => !['done', 'cancelled'].includes(h.state))
    const done = env.fake.state.handoffs.find(h => h.state === 'done')
    const cancelBtns = () => $$('button').filter(b => b.textContent === '取消…')
    await waitFor(() => cancelBtns().length > 0)
    expect(done).toBeDefined()
    const target = cancelBtns().find(b => b.title.includes(open0.id))
    expect(target).toBeDefined()
    expect(cancelBtns().some(b => b.title.includes(done.id))).toBe(false)
    target.click()
    await waitFor(() => $$('.overlay .dialog').length >= 1)
    const submit = () => $('button[type="submit"]', $$('.overlay .dialog').at(-1))
    submit().click()
    await new Promise(r => setTimeout(r, 50))
    expect(env.fake.state.handoffs.find(h => h.id === open0.id).state).not.toBe('cancelled')
    type($('textarea, input[type="text"]', $$('.overlay .dialog').at(-1)), '派错了，取消')
    submit().click()
    await waitFor(() => env.fake.state.handoffs.find(h => h.id === open0.id).state === 'cancelled')
    expect(env.fake.state.handoffs.find(h => h.id === open0.id).history.at(-1).reason).toContain('派错了，取消')
  })
})
