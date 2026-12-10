import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, byText, startEnv, waitFor } from './helpers.mjs'

let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
  await env.view('board')
  await waitFor(() => $$('.board-card').length > 0)
})
afterEach(() => env.close())

const cards = () => $$('.board-card')
const col = stage => $(`.board-col[data-stage="${stage}"]`)
const chip = k => $(`.board-chip[data-status="${k}"]`)
const pillOf = id => $(`#${id}`).closest('.bt-pill')
const set = (id, value) => {
  const el = $(`#${id}`)
  el.value = value
  el.dispatchEvent(new Event('change', { bubbles: true }))
}
const check = (id, on) => {
  const el = $(`#${id}`)
  el.checked = on
  el.dispatchEvent(new Event('change', { bubbles: true }))
}
const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
const KIND_RANK = { waiting_human: 0, stuck: 1, active: 2, clarifying: 3, done: 4, failed: 5, cancelled: 6 }

describe('看板：横向流水线', () => {
  it('9 个阶段固定顺序，列头带序号 1～9 和阶段名；有卡的列是正常列，没卡的列收成细条（is-empty）但名字和 0 还在', () => {
    const cols = $$('.board-col')
    expect(cols.map(c => $('.bc-col-no', c).textContent)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9'])
    expect(cols.map(c => $('.bc-col-name', c).textContent)).toEqual(['接单', '需求', '设计', '开发', '审核', '合并部署', '测试', '完成', '已上线'])
    for (const c of cols) expect(c.classList.contains('is-empty')).toBe($$('.board-card', c).length === 0)
    expect(col('intake').classList.contains('is-empty')).toBe(true)
    expect($('.board-count', col('intake')).textContent).toBe('0')
    expect(col('design').classList.contains('is-empty')).toBe(false)
    expect($('.board-col-head', col('design'))).toBeTruthy() // 列头（吸顶靠样式）
  })

  it('列内排序：等人 → 卡住 → 进行中 → 等澄清 → 完成 → 失败 → 已取消（已取消默认不显示，打开后排最后）', () => {
    check('board-cancelled', true)
    for (const c of $$('.board-col')) {
      const ranks = $$('.board-card', c).map(card => KIND_RANK[card.dataset.kind])
      expect(ranks, c.dataset.stage).toEqual([...ranks].sort((a, b) => a - b))
    }
    const need = $$('.board-card', col('requirement')).map(c => c.dataset.kind)
    expect(need.at(-1)).toBe('cancelled')
    expect(need[0]).toBe('waiting_human')
  })

  it('已取消默认不显示：「显示已取消」开关（在「视图」里）和状态按钮「已取消」都能让它们出来；「已取消」按钮上的数字始终是真实数量', () => {
    expect(cards().some(c => c.dataset.kind === 'cancelled')).toBe(false)
    expect(chip('cancelled').textContent).toContain('1')
    expect(chip('').textContent).not.toBe(chip('cancelled').textContent)
    check('board-cancelled', true)
    expect(cards().some(c => c.dataset.kind === 'cancelled')).toBe(true)
    expect($('.bt-view .bt-count').textContent).toBe('1') // 「视图」按钮上显示选中了几个
    expect($('.bt-view').classList.contains('on')).toBe(true)
    check('board-cancelled', false)
    expect(cards().some(c => c.dataset.kind === 'cancelled')).toBe(false)
    chip('cancelled').click()
    expect(cards().map(c => c.dataset.kind)).toEqual(['cancelled'])
    chip('').click()
    expect(cards().some(c => c.dataset.kind === 'cancelled')).toBe(false)
  })

  it('状态按钮有颜色点（样式靠 data-status）；卡片有状态类（色条）和右上角的状态标签', () => {
    expect($$('.board-chip').map(c => c.dataset.status)).toEqual(['', 'active', 'waiting_human', 'clarifying', 'stuck', 'done', 'failed', 'cancelled'])
    const c = cards()[0]
    expect(c.className).toMatch(/kind-/)
    expect($('.bc-status .badge', c)).toBeTruthy()
  })
})

describe('看板：筛选卡片', () => {
  it('筛选是胶囊：标题写在胶囊里；选了值的胶囊变选中态，点 × 清掉', () => {
    const pill = pillOf('board-source')
    expect($('.bt-pill-title', pill).textContent).toBe('来源')
    expect(pill.classList.contains('active')).toBe(false)
    set('board-source', 'wish')
    expect(pill.classList.contains('active')).toBe(true)
    $('.bt-pill-x', pill).click()
    expect($('#board-source').value).toBe('')
    expect(pill.classList.contains('active')).toBe(false)
  })

  it('已筛的反馈：有筛选时出现一行「显示 N / M 个」加每个条件的小标签和「清除全部」，没筛选时不占地方；点标签清掉那一项', () => {
    expect($('.bt-active').hidden).toBe(true)
    set('board-source', 'wish')
    const bar = $('.bt-active')
    expect(bar.hidden).toBe(false)
    expect(bar.textContent).toMatch(/显示 \d+ \/ \d+ 个/)
    expect($$('.bt-tag', bar).map(t => t.textContent.replace(/\s+/g, ' ').trim())).toEqual(['来源 = 需求机器人 ×'])
    set('board-type', 'bug')
    expect($$('.bt-tag', bar).map(t => t.textContent.replace(/\s+/g, ' ').trim())).toEqual(['来源 = 需求机器人 ×', '类型 = Bug ×'])
    $$('.bt-tag', bar)[0].click()
    expect($('#board-source').value).toBe('')
    expect($$('.bt-tag', $('.bt-active')).map(t => t.textContent.replace(/\s+/g, ' ').trim())).toEqual(['类型 = Bug ×'])
    set('board-source', 'wish')
    $('input[name="q"]').value = '导出'
    $('input[name="q"]').dispatchEvent(new Event('input', { bubbles: true }))
    byText('.bt-clear-all', '清除全部').click()
    expect($('.bt-active').hidden).toBe(true)
    expect($('#board-type').value).toBe('')
    expect($('input[name="q"]').value).toBe('')
    expect(chip('').getAttribute('aria-pressed')).toBe('true')
  })

  it('点状态按钮（等人 / 进行中……）不再出现「显示 N / M 个 + 状态 = …」那一行：只有按钮自己的选中高亮；点「全部」恢复，同样没有提示条', () => {
    const all = cards().length
    chip('waiting_human').click()
    expect($('.bt-active').hidden).toBe(true)
    expect($('.bt-active').textContent).toBe('')
    expect($$('.bt-tag')).toHaveLength(0)
    expect(chip('waiting_human').getAttribute('aria-pressed')).toBe('true')
    expect(cards().length).toBeLessThan(all)
    chip('').click()
    expect($('.bt-active').hidden).toBe(true)
    expect(chip('').getAttribute('aria-pressed')).toBe('true')
    expect(chip('waiting_human').getAttribute('aria-pressed')).toBe('false')
    expect(cards().length).toBe(all)
    // 状态和别的筛选一起用：提示条只列别的筛选，不列状态
    chip('active').click()
    set('board-type', 'bug')
    expect($$('.bt-tag').map(t => t.textContent.replace(/\s+/g, ' ').trim())).toEqual(['类型 = Bug ×'])
    expect($('.bt-filter-toggle .bt-count').textContent).toBe('1')
  })

  it('搜索：有字时出现 ×，点 × 清空并回到搜索框；在搜索框里按 Esc 也清空；在页面上按 / 聚焦搜索（正在输入的地方不抢）', () => {
    const q = $('input[name="q"]')
    expect($('.bt-search-x').hidden).toBe(true)
    q.value = 'req-0013'
    q.dispatchEvent(new Event('input', { bubbles: true }))
    expect($('.bt-search-x').hidden).toBe(false)
    expect(cards().length).toBe(1)
    $('.bt-search-x').click()
    expect(q.value).toBe('')
    expect(cards().length).toBeGreaterThan(5)
    expect(document.activeElement).toBe(q)
    q.value = 'abc'
    q.dispatchEvent(new Event('input', { bubbles: true }))
    key(q, 'Escape')
    expect(q.value).toBe('')
    q.blur()
    key(document.body, '/')
    expect(document.activeElement).toBe(q)
    const other = $('#board-source')
    other.focus()
    const ev = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true })
    other.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false) // 在输入控件里按 / 不抢
  })

  it('「我的待办」：「等我处理」是开关胶囊（选中显示对勾）；只有一个人时不显示「我是」下拉', () => {
    const toggle = $('.bt-toggle')
    expect(toggle.textContent).toBe('等我处理')
    expect(toggle.classList.contains('active')).toBe(false)
    check('board-mine', true)
    expect(toggle.classList.contains('active')).toBe(true)
    expect($('.bt-active').textContent).toContain('只看 = 等我处理')
    expect(pillOf('board-me').hidden).toBe(true) // 看板数据里等的人不到两个：不用再选「我是」
  })

  it('「视图」小弹层：点开显示两个开关；Esc 或点外面关闭；含更早已结束的会重新读接口', async () => {
    const btn = $('.bt-view')
    const pop = $('.bt-pop')
    expect(pop.hidden).toBe(true)
    btn.click()
    expect(pop.hidden).toBe(false)
    expect(btn.getAttribute('aria-expanded')).toBe('true')
    expect($$('.bt-opt', pop).map(o => o.textContent)).toEqual(['显示已取消', '含更早已结束的'])
    key(document.body, 'Escape')
    expect(pop.hidden).toBe(true)
    expect(document.activeElement).toBe(btn)
    btn.click()
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(pop.hidden).toBe(true)
    const before = env.fake.requests.filter(r => r.path.includes('/work-items?')).length
    check('board-old', true)
    await waitFor(() => env.fake.requests.filter(r => r.path.includes('/work-items?')).length > before)
    expect(env.fake.requests.filter(r => r.path.includes('/work-items?')).at(-1).path).toContain('finished=1')
    expect($('.bt-view .bt-count').textContent).toBe('1')
  })

  it('刷新是图标按钮（文字只给读屏）：点一下重新读；悬停提示写几秒前更新', async () => {
    const btn = $('.bt-refresh')
    expect(btn.textContent).toBe('刷新')
    expect($('svg', btn)).toBeTruthy()
    const before = env.fake.requests.filter(r => r.path.includes('/work-items?')).length
    btn.click()
    await waitFor(() => env.fake.requests.filter(r => r.path.includes('/work-items?')).length > before)
    btn.dispatchEvent(new Event('pointerenter'))
    expect(btn.title).toMatch(/^刷新（\d+ 秒前更新）$/)
  })

  it('窄屏：「筛选（n）」按钮收放筛选，n 是选了几个条件（搜索和状态不算）', () => {
    const toggle = $('.bt-filter-toggle')
    const bar = $('.board-bar')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    toggle.click()
    expect(bar.classList.contains('bt-open')).toBe(true)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect($('.bt-count', toggle).hidden).toBe(true)
    set('board-source', 'wish')
    set('board-type', 'bug')
    expect($('.bt-count', toggle).textContent).toBe('2')
    toggle.click()
    expect(bar.classList.contains('bt-open')).toBe(false)
  })

  it('换页以后「/」的监听自己拆掉，不会在别的页面抢焦点', async () => {
    await env.view('overview')
    const input = document.createElement('input')
    document.body.append(input)
    input.blur()
    const ev = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true })
    document.body.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false)
    input.remove()
  })
})
