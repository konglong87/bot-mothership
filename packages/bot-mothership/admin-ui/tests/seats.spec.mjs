import { afterEach, describe, expect, it } from 'vitest'
import { $, $$, startEnv, waitFor } from './helpers.mjs'

const VIEW_KEY = 'mothership-admin-bots-view'

let env
afterEach(async () => {
  await env?.close()
  env = undefined
})

/** botsView 传 null：不预设，页面按真实默认走。seats：假接口多造 14 个 bot（共 21 个，各种状态）。 */
async function open({ seats = false, stored = null, ...rest } = {}) {
  env = await startEnv({ botsView: null, fake: { seats }, ...rest })
  if (stored) window.localStorage.setItem(VIEW_KEY, stored)
  await env.login()
  await env.view('bots')
}

const seat = id => $(`.seat[data-bot-id="${id}"]`)
const seats = () => $$('.seat')
const rowOf = label => $$('.seat-row').find(r => $('.seat-row-head', r).firstChild.textContent === label)
const rowIds = row => $$('.seat', row).map(s => s.dataset.botId)
const legend = () => $('.seat-counts').textContent.replace(/\s+/g, ' ').trim()
const card = () => $('.seat-card')
const select = (name, value) => {
  const el = $(`select[name="${name}"]`)
  el.value = value
  el.dispatchEvent(new Event('change', { bubbles: true }))
}
const search = () => $('.filter-bar button[type="submit"]').click()
const modeButton = key => $(`.view-switch button[data-mode="${key}"]`)
const fire = (el, type, extra = {}) => {
  const e = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(e, extra)
  el.dispatchEvent(e)
  return e
}

describe('名录：座位 / 列表切换', () => {
  it('默认是座位视图，没有表格；两个按钮的 aria-pressed 对得上', async () => {
    await open()
    expect($('.seat-grid')).toBeTruthy()
    expect($('table.data')).toBeNull()
    expect(seats()).toHaveLength(7)
    expect(modeButton('seats').getAttribute('aria-pressed')).toBe('true')
    expect(modeButton('list').getAttribute('aria-pressed')).toBe('false')
    expect($('.view-switch').getAttribute('role')).toBe('group')
  })

  it('切到列表：显示原来的详细表格；选择记在 localStorage；再进来还是列表；再切回座位也记住', async () => {
    await open()
    modeButton('list').click()
    expect($('table.data')).toBeTruthy()
    expect($('.seat-grid')).toBeNull()
    expect($$('tbody tr')).toHaveLength(7)
    expect(window.localStorage.getItem(VIEW_KEY)).toBe('list')
    expect(modeButton('list').getAttribute('aria-pressed')).toBe('true')
    // 离开再回来
    await env.view('overview')
    await env.view('bots')
    expect($('table.data')).toBeTruthy()
    modeButton('seats').click()
    expect($('.seat-grid')).toBeTruthy()
    expect(window.localStorage.getItem(VIEW_KEY)).toBe('seats')
  })

  it('localStorage 里是乱的值就用默认（座位）；读写都抛错也不影响使用', async () => {
    await open({ stored: 'nonsense' })
    expect($('.seat-grid')).toBeTruthy()
    await env.close()
    env = undefined
    const real = Object.getOwnPropertyDescriptor(window, 'localStorage')
    // 读写都抛错（隐私模式、被禁用）
    env = await startEnv({ botsView: null })
    const broken = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') }, removeItem() {}, clear() {} }
    Object.defineProperty(window, 'localStorage', { value: broken, configurable: true })
    try {
      await env.login()
      await env.view('bots')
      expect($('.seat-grid')).toBeTruthy()
      modeButton('list').click()
      expect($('table.data')).toBeTruthy() // 这一次页面里照样能切
    } finally {
      Object.defineProperty(window, 'localStorage', real ?? { value: undefined, configurable: true })
    }
  })
})

describe('座位格：分排、计数、状态', () => {
  it('按角色清单的顺序分排，排头是角色名和人数；列表和座位里是同一批 bot', async () => {
    await open()
    expect($$('.seat-row-head').map(h => h.textContent.replace(/\s+/g, ' ').trim())).toEqual(['产品 1 人', 'UI 设计 1 人', '前端 1 人', '后端 2 人', '审核 1 人', '个人助手 1 人'])
    expect(rowIds(rowOf('后端'))).toEqual(['li-dev', 'old-test'])
    expect(rowIds(rowOf('审核'))).toEqual(['review-1'])
  })

  it('顶上的图例和计数：在线 · 离线 · 停止 · 隔离 · 停用（有吊销才多一项），再加有待批准的事的 bot 数', async () => {
    await open()
    expect(legend()).toBe('✓ 在线 3 · ○ 离线 2 · ■ 停止 0 · ⚠ 隔离 0 · ⊘ 停用 1 · ✕ 吊销 1')
    expect($('.seat-key-pending').textContent).toContain('有待批准的事')
    expect($('.seat-key-pending b').textContent).toBe('2') // li-dev（设备码、记忆提议）、zhang-design（改角色、记忆提议）
    expect($$('.seat-dot[data-pending]').map(d => d.closest('.seat').dataset.botId).sort()).toEqual(['li-dev', 'zhang-design'])
  })

  it('21 个 bot、各种状态：状态、图标、读屏标签都对，一个 bot 只算一种状态', async () => {
    await open({ seats: true })
    expect(seats()).toHaveLength(21)
    const want = {
      'li-dev': ['online', '✓', '在线'],
      'wang-req': ['offline', '○', '离线'],
      'zheng-be': ['killed', '■', '紧急停止'],
      'ma-be': ['quarantine', '⚠', '自动隔离'],
      'he-ui': ['disabled', '⊘', '已停用'],
      'old-test': ['revoked', '✕', '已吊销']
    }
    for (const [id, [state, icon, label]] of Object.entries(want)) {
      const s = seat(id)
      expect(s.dataset.state, id).toBe(state)
      expect(s.classList.contains(`seat-${state}`), id).toBe(true)
      expect($('.seat-mark', s).textContent, id).toBe(icon)
      expect(s.getAttribute('aria-label'), id).toContain(label)
    }
    // 图例里每一项的数字加起来 = bot 总数
    const sum = $$('.seat-counts b').reduce((n, b) => n + Number(b.textContent), 0)
    expect(sum).toBe(21)
    expect(legend()).toBe('✓ 在线 11 · ○ 离线 5 · ■ 停止 1 · ⚠ 隔离 1 · ⊘ 停用 2 · ✕ 吊销 1')
    // 5 个角色 + 没有角色的放最后一排「未分角色」
    const heads = $$('.seat-row-head').map(h => h.firstChild.textContent)
    expect(heads.at(-1)).toBe('未分角色')
    expect(rowIds(rowOf('未分角色'))).toEqual(['liang-x'])
    expect(new Set(heads).size).toBe(heads.length)
  })

  it('有待批准的事：黄点 + 读屏标签里写明是什么；没有的没有黄点', async () => {
    await open({ seats: true })
    const pending = $$('.seat-dot[data-pending]').map(d => d.closest('.seat').dataset.botId).sort()
    expect(pending).toEqual(['hu-qa', 'li-dev', 'liu-fe', 'sun-be', 'zhang-design'])
    expect(seat('hu-qa').getAttribute('aria-label')).toContain('有待批准：设备码 1')
    expect(seat('liu-fe').getAttribute('aria-label')).toContain('有待批准：改角色申请 1')
    expect(seat('sun-be').getAttribute('aria-label')).toContain('有待批准：记忆提议 1')
    expect(seat('li-dev').getAttribute('aria-label')).toMatch(/设备码 1.*记忆提议 2/)
    expect(seat('wu-be').getAttribute('aria-label')).not.toContain('待批准')
    expect($('.seat-dot', seat('wu-be'))).toBeNull()
    // 颜色不是唯一信号：图标和黄点里的「!」都标了 aria-hidden（文字信息在 aria-label 里）
    expect($('.seat-mark', seat('li-dev')).getAttribute('aria-hidden')).toBe('true')
  })

  it('头像：data:image 的显示图片，没有头像显示显示名的首字', async () => {
    await open()
    expect($('img.seat-img', seat('li-dev')).getAttribute('src')).toMatch(/^data:image\//)
    expect($('.seat-letter', seat('zhang-design')).textContent).toBe('张')
    expect($('img', seat('zhang-design'))).toBeNull()
  })

  it('显示名里的 HTML 标签只当文字，不会变成真的标签', async () => {
    await open()
    env.fake.state.bots.find(b => b.id === 'li-dev').displayName = '<img src=x onerror=alert(1)>'
    $('.filter-bar button.btn:not(.primary)').click() // 刷新
    await waitFor(() => seat('li-dev')?.getAttribute('aria-label')?.startsWith('<img'))
    expect($$('img[src="x"]')).toHaveLength(0)
  })
})

describe('座位格：悬停信息、点击、键盘、触屏', () => {
  it('鼠标放上去：昵称、id、主人、角色、在线时长、健康；移开就收起', async () => {
    await open()
    expect(card().hidden).toBe(true)
    const s = seat('li-dev')
    fire(s, 'pointerover')
    expect(card().hidden).toBe(false)
    expect(s.getAttribute('aria-describedby')).toBe(card().id)
    const text = card().textContent
    expect(text).toContain('李雷的开发 bot')
    expect(text).toContain('li-dev')
    expect(text).toContain('lilei')
    expect(text).toContain('后端 · 本地')
    expect(text).toMatch(/在线 · 已连接 \d+ 小时/)
    expect(text).toContain('插件 0.1.0')
    expect(text).toContain('唤醒 5')
    expect(text).toContain('失败 0')
    expect(text).toContain('设备码 1 · 记忆提议 2')
    expect($('a', card())).toBeNull() // 鼠标不需要「进入详情」：直接点座位
    fire(s, 'pointerout', { relatedTarget: document.body })
    expect(card().hidden).toBe(true)
    expect(s.hasAttribute('aria-describedby')).toBe(false)
  })

  it('离线的显示最后在线、失败数；停用、吊销、紧急停止、自动隔离各有一句话', async () => {
    await open({ seats: true })
    const tip = id => {
      fire(seat(id), 'pointerover')
      return card().textContent
    }
    expect(tip('wang-req')).toMatch(/离线 · 最后在线 3 小时前/)
    expect(tip('wang-req')).toContain('绑定异常')
    expect(tip('zhang-design')).toContain('失败 3')
    expect(tip('review-1')).toContain('没有上报')
    expect(tip('he-ui')).toMatch(/已停用 · 最后在线/)
    expect(tip('old-test')).toContain('已吊销')
    expect(tip('zheng-be')).toContain('已紧急停止：行为异常，先停一下')
    expect(tip('ma-be')).toContain('系统自动隔离：5 分钟内发了 40 条消息，疑似刷屏')
  })

  it('点座位进已有的 bot 详情页', async () => {
    await open()
    seat('li-dev').click()
    await waitFor(() => $('.view-body[data-view="bot"]') && !$('.loading', $('.view-body[data-view="bot"]')))
    expect(location.hash).toBe('#/bot/li-dev')
    expect($('h1.view-title').textContent).toContain('li-dev')
  })

  it('键盘：座位都是带链接的 <a>，Tab 能依次走到；聚焦显示信息，Esc 收起，回车 = 点击进详情', async () => {
    await open()
    for (const s of seats()) {
      expect(s.tagName).toBe('A')
      expect(s.getAttribute('href')).toMatch(/^#\/bot\//)
      expect(s.getAttribute('tabindex')).toBeNull()
    }
    const s = seat('zhang-design')
    s.focus()
    expect(card().hidden).toBe(false)
    expect(card().textContent).toContain('张三的设计 bot')
    fire(s, 'keydown', { key: 'Escape' })
    expect(card().hidden).toBe(true)
    s.blur()
  })

  it('触屏：第一次轻点只显示信息（带「进入详情」），再点同一个才进详情；点别的座位换卡片', async () => {
    await open()
    const a = seat('li-dev')
    fire(a, 'pointerdown', { pointerType: 'touch' })
    const first = a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(first).toBe(false) // 默认动作（跳转）被拦了
    expect(location.hash).not.toBe('#/bot/li-dev')
    expect(card().hidden).toBe(false)
    expect(card().textContent).toContain('li-dev')
    const go = $('a.seat-card-go', card())
    expect(go.getAttribute('href')).toBe('#/bot/li-dev')
    // 点另一个座位：换成它的卡片，还是不跳
    const b = seat('wang-req')
    fire(b, 'pointerdown', { pointerType: 'touch' })
    expect(b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(false)
    expect(card().textContent).toContain('wang-req')
    // 再点同一个：放行，进详情
    fire(b, 'pointerdown', { pointerType: 'touch' })
    expect(b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(true)
    // 点座位以外的地方收起卡片
    fire(document.body, 'pointerdown', { pointerType: 'touch' })
    expect(card().hidden).toBe(true)
  })
})

describe('座位格：筛选和自动刷新', () => {
  it('筛选（主人、角色、信任等级、状态）在两种视图里都生效，而且是重新向接口查', async () => {
    await open()
    select('role', 'review')
    search()
    await waitFor(() => seats().length === 1)
    expect(seat('review-1')).toBeTruthy()
    expect(env.fake.requests.at(-1).path).toContain('role=review')
    expect(legend()).toBe('✓ 在线 1 · ○ 离线 0 · ■ 停止 0 · ⚠ 隔离 0 · ⊘ 停用 0')
    // 切到列表：同一个筛选，同一批 bot
    modeButton('list').click()
    expect($$('tbody tr')).toHaveLength(1)
    expect($('tbody code').textContent).toBe('review-1')
    // 在列表里改筛选，再切回座位
    select('role', '')
    select('status', 'revoked')
    search()
    await waitFor(() => $$('tbody tr').length === 1 && $('tbody code').textContent === 'old-test')
    modeButton('seats').click()
    expect(seats().map(s => s.dataset.botId)).toEqual(['old-test'])
    select('status', '')
    $('input[name="owner"]').value = 'zhangsan'
    search()
    await waitFor(() => seats().length === 1 && seat('zhang-design'))
    expect(env.fake.requests.at(-1).path).toContain('owner=zhangsan')
  })

  it('没有符合条件的 bot：两种视图都显示同样的空状态和引导', async () => {
    await open()
    $('input[name="owner"]').value = '没有这个人'
    search()
    await waitFor(() => $('.empty'))
    expect($('.empty').textContent).toContain('没有符合条件的 bot')
    expect($('.empty-hint').textContent).toContain('待批准')
    expect(seats()).toHaveLength(0)
    expect($('.seat-legend')).toBeNull()
    modeButton('list').click()
    expect($('.empty').textContent).toContain('没有符合条件的 bot')
  })

  it('自动刷新照旧：接口数据变了，座位跟着变；键盘正聚焦在某个座位上，刷新后焦点还在', async () => {
    await open({ app: { pollMs: 80 } })
    expect(seat('wang-req').dataset.state).toBe('offline')
    const s = seat('li-dev')
    s.focus()
    const before = env.fake.requests.filter(r => r.path.includes('/bots')).length
    const wang = env.fake.state.bots.find(b => b.id === 'wang-req')
    wang.lease = { instance: 'x', acquiredAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() }
    await waitFor(() => seat('wang-req')?.dataset.state === 'online')
    expect(env.fake.requests.filter(r => r.path.includes('/bots')).length).toBeGreaterThan(before)
    await waitFor(() => document.activeElement === seat('li-dev') && document.activeElement !== s)
  })
})
