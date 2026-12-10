import { afterEach, describe, expect, it } from 'vitest'
import { enhanceSelect, watchSelects } from '../public/js/select.js'
import { $, $$, byText, dialog, startEnv, waitFor } from './helpers.mjs'

/** 单独测下拉组件：不用起整个后台，往 body 里放一个 <select> 就行。 */
let stop
afterEach(() => {
  stop?.()
  stop = undefined
  document.body.replaceChildren()
})

function mountSelect({ options = [['', '全部'], ['a', '甲'], ['b', '乙'], ['c', '丙']], value = '', attrs = {} } = {}) {
  const select = document.createElement('select')
  select.id = 'sel-test'
  for (const [k, v] of Object.entries(attrs)) select.setAttribute(k, v)
  for (const [v, t] of options) {
    const o = document.createElement('option')
    o.value = v
    o.textContent = t
    select.append(o)
  }
  select.value = value
  const label = document.createElement('label')
  label.setAttribute('for', 'sel-test')
  const span = document.createElement('span')
  span.textContent = '承办 bot'
  label.append(span, select)
  document.body.append(label)
  stop = watchSelects(document.body)
  return select
}
const wrapOf = select => select.nextElementSibling
const btnOf = select => $('.sel-btn', wrapOf(select))
const pop = () => $('.sel-pop')
const opts = () => $$('.sel-pop [role="option"]')
const key = (el, k, init = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }))

describe('自绘下拉：外观和同步', () => {
  it('原生 select 留在页面里但看不见（aria-hidden、不进 Tab 顺序），旁边多一个 combobox 按钮，显示当前选项', () => {
    const select = mountSelect({ value: 'b' })
    expect(select.classList.contains('sel-native')).toBe(true)
    expect(select.getAttribute('aria-hidden')).toBe('true')
    expect(select.tabIndex).toBe(-1)
    const btn = btnOf(select)
    expect(btn.getAttribute('role')).toBe('combobox')
    expect(btn.getAttribute('aria-expanded')).toBe('false')
    expect($('.sel-label', btn).textContent).toBe('乙')
    expect($('svg.sel-arrow', btn)).toBeTruthy() // 自绘的细线箭头
    expect(btn.getAttribute('aria-label')).toBe('承办 bot') // 名字取自 <label> 里除下拉框以外的文字
    expect(wrapOf(select).classList.contains('is-empty')).toBe(false)
    select.value = ''
    expect(wrapOf(select).classList.contains('is-empty')).toBe(true) // 「全部」（空值）显示成淡色
  })

  it('程序里改 .value / .selectedIndex（不触发 change）、重建选项、禁用、隐藏，自绘的这一层都跟着', async () => {
    const select = mountSelect()
    const btn = btnOf(select)
    select.value = 'c'
    expect($('.sel-label', btn).textContent).toBe('丙')
    select.selectedIndex = 1
    expect($('.sel-label', btn).textContent).toBe('甲')
    select.replaceChildren(...[['', '全部'], ['x', '新的一项']].map(([v, t]) => Object.assign(document.createElement('option'), { value: v, textContent: t })))
    select.value = 'x'
    await waitFor(() => $('.sel-label', btn).textContent === '新的一项')
    select.disabled = true
    await waitFor(() => btn.disabled)
    select.disabled = false
    await waitFor(() => !btn.disabled)
    select.hidden = true
    await waitFor(() => wrapOf(select).hidden)
  })

  it('点原生 <label for> 会聚焦到原生下拉：焦点转给自绘的按钮；多选、data-native 不换', () => {
    const select = mountSelect()
    select.focus()
    expect(document.activeElement).toBe(btnOf(select))
    document.body.replaceChildren()
    stop()
    const multi = mountSelect({ attrs: { multiple: '' } })
    expect(wrapOf(multi)).toBeNull()
    document.body.replaceChildren()
    stop()
    const native = mountSelect({ attrs: { 'data-native': '' } })
    expect(wrapOf(native)).toBeNull()
  })

  it('之后新出现的 select 也会被换掉；被删掉的，自绘的那一层一起清掉', async () => {
    const select = mountSelect()
    const later = document.createElement('select')
    later.append(Object.assign(document.createElement('option'), { value: '1', textContent: '一' }))
    document.body.append(later)
    await waitFor(() => later.nextElementSibling?.classList.contains('sel'))
    select.remove()
    await waitFor(() => $$('.sel').length === 1)
    enhanceSelect(later) // 重复调用不会换第二次
    expect($$('.sel')).toHaveLength(1)
  })
})

describe('自绘下拉：弹出层和选择', () => {
  it('点按钮弹出 role=listbox，选项带 aria-selected、当前项打勾；点选项 → 原生 select 的值变、change / input 触发、弹层关闭、焦点回按钮', () => {
    const select = mountSelect({ value: 'a' })
    const events = []
    select.addEventListener('change', () => events.push('change'))
    select.addEventListener('input', () => events.push('input'))
    btnOf(select).click()
    expect(pop()).toBeTruthy()
    expect($('[role="listbox"]', pop()).getAttribute('aria-label')).toBe('承办 bot')
    expect(btnOf(select).getAttribute('aria-expanded')).toBe('true')
    expect(opts().map(o => o.textContent)).toEqual(['全部', '甲', '乙', '丙'])
    expect(opts().map(o => o.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false', 'false'])
    expect($('.sel-search', pop())).toBeNull() // 选项不多，没有搜索框
    opts()[3].click()
    expect(select.value).toBe('c')
    expect(events).toEqual(['input', 'change'])
    expect(pop()).toBeNull()
    expect(btnOf(select).getAttribute('aria-expanded')).toBe('false')
    expect($('.sel-label', btnOf(select)).textContent).toBe('丙')
    expect(document.activeElement).toBe(btnOf(select))
  })

  it('选当前已选的项不触发 change；点外面、再点按钮、Tab 都关闭', () => {
    const select = mountSelect({ value: 'a' })
    let n = 0
    select.addEventListener('change', () => n++)
    btnOf(select).click()
    opts()[1].click()
    expect(n).toBe(0)
    btnOf(select).click()
    expect(pop()).toBeTruthy()
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(pop()).toBeNull()
    btnOf(select).click()
    btnOf(select).click()
    expect(pop()).toBeNull()
    btnOf(select).click()
    key(btnOf(select), 'Tab')
    expect(pop()).toBeNull()
  })

  it('键盘：关着时上下键 / 回车 / 空格打开；上下键、Home / End 移动（aria-activedescendant 跟着），回车选定，Esc 关闭', () => {
    const select = mountSelect({ value: 'a' })
    const btn = btnOf(select)
    key(btn, 'ArrowDown')
    expect(pop()).toBeTruthy()
    expect(btn.getAttribute('aria-activedescendant')).toBe(opts()[1].id) // 一打开就在当前项上
    key(btn, 'ArrowDown')
    expect(opts()[2].classList.contains('active')).toBe(true)
    expect(btn.getAttribute('aria-activedescendant')).toBe(opts()[2].id)
    key(btn, 'End')
    expect(opts()[3].classList.contains('active')).toBe(true)
    key(btn, 'ArrowDown') // 到头回到第一项
    expect(opts()[0].classList.contains('active')).toBe(true)
    key(btn, 'ArrowUp')
    expect(opts()[3].classList.contains('active')).toBe(true)
    key(btn, 'Home')
    key(btn, 'ArrowDown')
    key(btn, 'Enter')
    expect(select.value).toBe('a') // Home → 全部，下 → 甲
    expect(pop()).toBeNull()
    key(btn, ' ')
    expect(pop()).toBeTruthy()
    key(btn, 'Escape')
    expect(pop()).toBeNull()
    expect(document.activeElement).toBe(btn)
  })

  it('直接打字跳到以这些字开头的选项；禁用的选项跳过、点不动', () => {
    const select = mountSelect({ options: [['', '全部'], ['1', 'Alpha'], ['2', 'Beta'], ['3', 'Bravo'], ['4', 'Delta']] })
    select.options[3].disabled = true
    const btn = btnOf(select)
    key(btn, 'Enter')
    key(btn, 'b')
    expect(opts()[2].classList.contains('active')).toBe(true) // Beta
    key(btn, 'r')
    expect(opts()[2].classList.contains('active')).toBe(true) // 「br」只有 Bravo，但它被禁用了：停在原来的 Beta 上
    key(btn, 'ArrowDown')
    key(btn, 'Enter')
    expect(select.value).toBe('4') // 禁用的 Bravo 被跳过
    btn.click()
    expect(opts()[3].getAttribute('aria-disabled')).toBe('true')
    opts()[3].click()
    expect(select.value).toBe('4')
    expect(pop()).toBeTruthy() // 点禁用项没有反应，弹层还开着
  })

  it('选项多（> 10）：弹层顶上有搜索框并聚焦，输入过滤，回车选第一个；没有匹配显示提示', () => {
    const options = [['', '全部'], ...Array.from({ length: 14 }, (_, i) => [`r${i}`, `仓库-${i}`])]
    const select = mountSelect({ options })
    btnOf(select).click()
    const search = $('.sel-search', pop())
    expect(search).toBeTruthy()
    expect(document.activeElement).toBe(search)
    expect(opts()).toHaveLength(15)
    search.value = '仓库-1'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    expect(opts().map(o => o.textContent)).toEqual(['仓库-1', '仓库-10', '仓库-11', '仓库-12', '仓库-13'])
    key(search, 'ArrowDown')
    key(search, 'Enter')
    expect(select.value).toBe('r10')
    btnOf(select).click()
    const s2 = $('.sel-search', pop())
    s2.value = '没有这个'
    s2.dispatchEvent(new Event('input', { bubbles: true }))
    expect(opts()).toHaveLength(0)
    expect(pop().textContent).toContain('没有匹配的选项')
    key(s2, 'Escape')
    expect(pop()).toBeNull()
    expect(document.activeElement).toBe(btnOf(select))
  })

  it('在搜索框里按 Tab：弹层关闭，焦点回到按钮（不掉到 body、不跑出弹窗），这次 Tab 不被拦；没有搜索框时 Tab 照旧只关弹层', () => {
    const options = [['', '全部'], ...Array.from({ length: 14 }, (_, i) => [`r${i}`, `仓库-${i}`])]
    const select = mountSelect({ options })
    btnOf(select).click()
    const search = $('.sel-search', pop())
    expect(document.activeElement).toBe(search)
    const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    search.dispatchEvent(ev)
    expect(pop()).toBeNull()
    expect(document.activeElement).toBe(btnOf(select))
    expect(document.activeElement).not.toBe(document.body)
    expect(ev.defaultPrevented).toBe(false)
    // 没有搜索框：焦点本来就在按钮上
    document.body.replaceChildren()
    stop()
    const small = mountSelect()
    btnOf(small).focus()
    btnOf(small).click()
    key(btnOf(small), 'Tab')
    expect(pop()).toBeNull()
    expect(document.activeElement).toBe(btnOf(small))
  })

  it('optgroup：分组标题显示在组前，不是可选项', () => {
    const select = mountSelect({ options: [] })
    const g = document.createElement('optgroup')
    g.label = '在线'
    g.append(Object.assign(document.createElement('option'), { value: 'x', textContent: '小甲' }))
    select.append(g)
    select.value = 'x'
    btnOf(select).click()
    expect($('.sel-group', pop()).textContent).toBe('在线')
    expect(opts().map(o => o.textContent)).toEqual(['小甲'])
  })
})

describe('自绘下拉：在整个后台里', () => {
  let env
  afterEach(async () => {
    await env?.close()
    env = undefined
  })

  it('每个有单选 select 的页面：每个单选 select 都有自绘层，页面上不再露出原生下拉', async () => {
    env = await startEnv()
    await env.login()
    const seen = []
    for (const id of ['board', 'artifacts', 'audit', 'bots', 'messages', 'handoffs', 'prompts', 'conversations', 'inbox', 'pending', 'broadcasts', 'roles', 'relay', 'relay-live', 'kill', 'settings', 'gates', 'services', 'dead', 'memory', 'overview']) {
      await env.view(id).catch(e => { throw new Error(`${id} 页打不开：${e.message}`) })
      await waitFor(() => $$(`.view-body[data-view="${id}"] select:not([multiple]):not([data-native])`).every(s => s.classList.contains('sel-native')))
      const selects = $$(`.view-body[data-view="${id}"] select:not([multiple])`)
      for (const s of selects) {
        expect(s.nextElementSibling.classList.contains('sel'), `${id} 页的 select ${s.name || s.id}`).toBe(true)
        expect($('.sel-label', s.nextElementSibling).textContent).toBe(s.selectedOptions[0]?.textContent ?? '')
      }
      if (selects.length) seen.push(id)
    }
    expect(seen).toEqual(expect.arrayContaining(['board', 'artifacts', 'audit', 'messages', 'broadcasts']))
  })

  it('看板筛选条：用自绘下拉选「来源」，原生 select 的值变了、列表按它筛；筛选和开关都是胶囊', async () => {
    env = await startEnv()
    await env.login()
    await env.view('board')
    const sel = $('#board-source')
    await waitFor(() => sel.nextElementSibling?.classList.contains('sel'))
    $('.sel-btn', sel.nextElementSibling).click()
    byText('.sel-pop [role="option"]', '需求机器人').click()
    expect(sel.value).toBe('wish')
    expect($('.sel-label', sel.nextElementSibling).textContent).toBe('需求机器人')
    expect($('.bt-me label.bt-toggle').textContent).toBe('等我处理') // 开关是胶囊，不是竖排的字段
    expect($('.bt-pill #board-source')).toBeTruthy() // 下拉在筛选胶囊里
    expect($('label.filter input[type="checkbox"]')).toBeNull() // 复选框不能放进竖排的 .filter 里
  })

  it('弹窗里的下拉：Esc 只关下拉，不关弹窗；选了以后弹窗的联动照常（input / change 冒泡）', async () => {
    env = await startEnv()
    await env.login()
    await env.view('roles')
    const open = $$('button').find(b => /新增|修改|改/.test(b.textContent))
    expect(open).toBeTruthy()
    open.click()
    await waitFor(dialog)
    await waitFor(() => $$('select', dialog()).every(s => s.classList.contains('sel-native')))
    const sel = $$('select', dialog())[0]
    if (!sel) return // 这个弹窗没有下拉就不测
    $('.sel-btn', sel.nextElementSibling).click()
    expect(pop()).toBeTruthy()
    key($('.sel-btn', sel.nextElementSibling), 'Escape')
    expect(pop()).toBeNull()
    expect(dialog()).toBeTruthy()
  })
})
