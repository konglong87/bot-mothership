import { afterEach, describe, expect, it } from 'vitest'
import { $, $$, startEnv, waitFor } from './helpers.mjs'

const VIEW_KEY = 'mothership-admin-bots-view'
const LAYOUT_KEY = 'mothership-admin-bots-layout'

let env
afterEach(async () => {
  await env?.close()
  env = undefined
})

/**
 * botsView 传 null：不预设，页面按真实默认走。seats：假接口多造 14 个 bot（共 21 个，各种状态）。
 * layout：座位的排列，默认 'grouped'（按职能，前面这批测试看的是分排）；传 null 就不预设（真实默认是平铺）。
 */
async function open({ seats = false, stored = null, layout = 'grouped', ...rest } = {}) {
  env = await startEnv({ botsView: null, fake: { seats }, ...rest })
  if (stored) window.localStorage.setItem(VIEW_KEY, stored)
  if (layout) window.localStorage.setItem(LAYOUT_KEY, layout)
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
const modeButton = key => $(`.view-switch[aria-label="名录显示方式"] button[data-mode="${key}"]`)
const layoutButton = key => $(`.view-switch[aria-label="座位排列方式"] button[data-mode="${key}"]`)
const seatIds = () => seats().map(s => s.dataset.botId)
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
    expect(legend()).toBe('● 在线 3 · ○ 离线 2 · ■ 停止 0 · ⚠ 隔离 0 · ⊘ 停用 1 · ✕ 吊销 1')
    expect($('.seat-key-pending').textContent).toContain('有待批准的事')
    expect($('.seat-key-pending b').textContent).toBe('2') // li-dev（设备码、记忆提议）、zhang-design（改角色、记忆提议）
    expect($$('.seat-dot[data-pending]').map(d => d.closest('.seat').dataset.botId).sort()).toEqual(['li-dev', 'zhang-design'])
  })

  it('21 个 bot、各种状态：状态、图标、读屏标签都对，一个 bot 只算一种状态', async () => {
    await open({ seats: true })
    expect(seats()).toHaveLength(21)
    const want = {
      'li-dev': ['online', '', '在线'], // 在线：绿色心跳点，没有字
      'wang-req': ['offline', null, '离线'], // 离线：没有标记
      'zheng-be': ['killed', '■', '紧急停止'],
      'ma-be': ['quarantine', '⚠', '自动隔离'],
      'he-ui': ['disabled', '⊘', '已停用'],
      'old-test': ['revoked', '✕', '已吊销']
    }
    for (const [id, [state, icon, label]] of Object.entries(want)) {
      const s = seat(id)
      expect(s.dataset.state, id).toBe(state)
      expect(s.classList.contains(`seat-${state}`), id).toBe(true)
      const mark = $('.seat-mark', s)
      if (icon === null) expect(mark, id).toBeNull()
      else expect(mark.textContent, id).toBe(icon)
      expect(s.getAttribute('aria-label'), id).toContain(label)
    }
    // 图例里每一项的数字加起来 = bot 总数
    const sum = $$('.seat-counts b').reduce((n, b) => n + Number(b.textContent), 0)
    expect(sum).toBe(21)
    expect(legend()).toBe('● 在线 11 · ○ 离线 5 · ■ 停止 1 · ⚠ 隔离 1 · ⊘ 停用 2 · ✕ 吊销 1')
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

  it('悬停卡片：bot 工具就绪不多说；没就绪才说（等重开 App / 原因）', async () => {
    await open()
    const tip = async () => {
      const s = seat('li-dev')
      fire(s, 'pointerover')
      const t = card().textContent
      fire(s, 'pointerout', { relatedTarget: document.body })
      return t
    }
    expect(await tip()).not.toContain('bot 工具')
    env.fake.state.bots.find(b => b.id === 'li-dev').health.capability = 'ready'
    await env.view('bots')
    expect(await tip()).not.toContain('bot 工具')
    env.fake.state.bots.find(b => b.id === 'li-dev').health.capability = 'pending-restart'
    await env.view('bots')
    expect(await tip()).toContain('bot 工具未就绪：等主人重开 App')
    Object.assign(env.fake.state.bots.find(b => b.id === 'li-dev').health, { capability: 'error', capabilityNote: '令牌缺失' })
    await env.view('bots')
    expect(await tip()).toContain('bot 工具未就绪：令牌缺失')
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
    expect(legend()).toBe('● 在线 1 · ○ 离线 0 · ■ 停止 0 · ⚠ 隔离 0 · ⊘ 停用 0')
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
    await waitFor(() => $('.results .empty'))
    expect($('.results .empty').textContent).toContain('没有符合条件的 bot')
    expect($('.results .empty-hint').textContent).toContain('待批准')
    expect(seats()).toHaveLength(0)
    expect($('.seat-legend')).toBeNull()
    modeButton('list').click()
    expect($('.results .empty').textContent).toContain('没有符合条件的 bot')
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

describe('平铺视图（默认）：银幕 + 一整片座位', () => {
  const byJoin = bots => [...bots].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).map(b => b.id)

  it('默认平铺：没有按角色的排头，顶上有银幕；「平铺 / 按职能」两个按钮在「座位 / 列表」旁边，列表视图里它隐藏', async () => {
    await open({ layout: null })
    expect($('.seat-grid').classList.contains('seat-layout-flat')).toBe(true)
    expect($$('.seat-row-head')).toHaveLength(0)
    expect($$('.seat-row')).toHaveLength(1) // 所有座位连成一整片
    expect(seats()).toHaveLength(7)
    expect(layoutButton('flat').getAttribute('aria-pressed')).toBe('true')
    expect(layoutButton('grouped').getAttribute('aria-pressed')).toBe('false')
    expect(layoutButton('flat').closest('.view-switch').hidden).toBe(false)
    modeButton('list').click()
    expect(layoutButton('flat').closest('.view-switch').hidden).toBe(true)
    expect($('table.data')).toBeTruthy()
    modeButton('seats').click()
    expect($('.seat-layout-flat')).toBeTruthy()
  })

  it('平铺 / 按职能的选择单独记在 localStorage（和座位 / 列表互不影响），再进来还在；按职能还是原来按角色分排的样子', async () => {
    await open({ layout: null })
    layoutButton('grouped').click()
    expect(window.localStorage.getItem(LAYOUT_KEY)).toBe('grouped')
    expect(window.localStorage.getItem(VIEW_KEY)).toBeNull()
    expect($$('.seat-row-head').map(h => h.textContent.replace(/\s+/g, ' ').trim())).toEqual(['产品 1 人', 'UI 设计 1 人', '前端 1 人', '后端 2 人', '审核 1 人', '个人助手 1 人'])
    expect($('.seat-screen')).toBeNull()
    await env.view('overview')
    await env.view('bots')
    expect($('.seat-layout-grouped')).toBeTruthy()
    expect(layoutButton('grouped').getAttribute('aria-pressed')).toBe('true')
    modeButton('list').click()
    expect(window.localStorage.getItem(VIEW_KEY)).toBe('list')
    expect(window.localStorage.getItem(LAYOUT_KEY)).toBe('grouped')
    modeButton('seats').click()
    layoutButton('flat').click()
    expect(window.localStorage.getItem(LAYOUT_KEY)).toBe('flat')
    expect($('.seat-layout-flat')).toBeTruthy()
  })

  it('localStorage 里是乱的值就用默认（平铺）', async () => {
    await open({ layout: null })
    await env.close()
    env = undefined
    env = await startEnv({ botsView: null })
    window.localStorage.setItem(LAYOUT_KEY, '乱写')
    await env.login()
    await env.view('bots')
    expect($('.seat-layout-flat')).toBeTruthy()
  })

  it('顺序按加入母舰的先后（注册时间，最早的在前排靠左），同一个 bot 位置固定，不随状态变', async () => {
    await open({ layout: null, seats: true })
    const expected = byJoin(env.fake.state.bots)
    expect(seatIds()).toEqual(expected)
    expect(seatIds()[0]).toBe('liang-x') // 最早注册的
    expect(seatIds()).not.toEqual(env.fake.state.bots.map(b => b.id)) // 不是接口返回的顺序
    // 状态变了（离线 → 在线、在线 → 停用），位置不动
    const wang = env.fake.state.bots.find(b => b.id === 'wang-req')
    wang.lease = { instance: 'x', acquiredAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() }
    env.fake.state.bots.find(b => b.id === 'chen-fe').status = 'disabled'
    $('.filter-bar button.btn:not(.primary)').click() // 刷新
    await waitFor(() => seat('wang-req')?.dataset.state === 'online' && seat('chen-fe')?.dataset.state === 'disabled')
    expect(seatIds()).toEqual(expected)
  })

  it('同一时刻注册的按 id 排，顺序是确定的', async () => {
    await open({ layout: null })
    const t = new Date().toISOString()
    for (const b of env.fake.state.bots) b.createdAt = t
    $('.filter-bar button.btn:not(.primary)').click()
    await waitFor(() => seatIds().join() === [...env.fake.state.bots.map(b => b.id)].sort().join())
  })

  it('银幕：母舰 · 在线 N / 共 M；状态变了跟着变', async () => {
    await open({ layout: null })
    expect($('.seat-screen').textContent).toBe('母舰 · 在线 3 / 共 7')
    await env.close()
    env = undefined
    await open({ layout: null, seats: true })
    expect($('.seat-screen').textContent).toBe('母舰 · 在线 11 / 共 21')
    // 紧急停止的不算在线
    const wang = env.fake.state.bots.find(b => b.id === 'wang-req')
    wang.lease = { instance: 'x', acquiredAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() }
    env.fake.state.kill.bots.push({ target: 'chen-fe', reason: '测试', by: 'lilei', at: new Date().toISOString() })
    $('.filter-bar button.btn:not(.primary)').click()
    await waitFor(() => $('.seat-screen').textContent === '母舰 · 在线 11 / 共 21') // +1（wang-req 上线）-1（chen-fe 被停）
    expect(seat('chen-fe').dataset.state).toBe('killed')
    expect(seat('wang-req').dataset.state).toBe('online')
  })

  it('颜色、图标、黄点、图例和计数和按职能一样', async () => {
    await open({ layout: null, seats: true })
    expect(legend()).toBe('● 在线 11 · ○ 离线 5 · ■ 停止 1 · ⚠ 隔离 1 · ⊘ 停用 2 · ✕ 吊销 1')
    expect(seat('zheng-be').dataset.state).toBe('killed')
    expect($('.seat-mark', seat('ma-be')).textContent).toBe('⚠')
    expect($$('.seat-dot[data-pending]').map(d => d.closest('.seat').dataset.botId).sort()).toEqual(['hu-qa', 'li-dev', 'liu-fe', 'sun-be', 'zhang-design'])
    fire(seat('zheng-be'), 'pointerover')
    expect(card().textContent).toContain('已紧急停止：行为异常，先停一下')
  })

  it('筛选：不符合的座位变淡但留在原位（不移位、不重新排），不能聚焦；符合的照常；清掉筛选就恢复', async () => {
    await open({ layout: null, seats: true })
    const before = seatIds()
    const requestsBefore = env.fake.requests.length
    select('role', 'review')
    search()
    expect(seatIds()).toEqual(before) // 位置一个都没动，一个都没少
    const lit = seats().filter(s => !s.classList.contains('seat-dim')).map(s => s.dataset.botId).sort()
    expect(lit).toEqual(['gao-rv', 'luo-rv', 'review-1'])
    expect($$('.seat-dim')).toHaveLength(18)
    for (const s of $$('.seat-dim')) {
      expect(s.getAttribute('tabindex')).toBe('-1')
      expect(s.getAttribute('aria-hidden')).toBe('true')
    }
    for (const id of lit) expect(seat(id).getAttribute('tabindex')).toBeNull()
    // 图例的计数跟着筛选走；银幕还是整个母舰
    expect(legend()).toBe('● 在线 2 · ○ 离线 1 · ■ 停止 0 · ⚠ 隔离 0 · ⊘ 停用 0')
    expect($('.seat-screen').textContent).toBe('母舰 · 在线 11 / 共 21')
    // 平铺不用再向接口查（手上有全部 bot）
    expect(env.fake.requests.length).toBe(requestsBefore)
    // 主人和状态也一样
    select('role', '')
    $('input[name="owner"]').value = 'zhang'
    select('status', 'disabled')
    search()
    expect(seats().filter(s => !s.classList.contains('seat-dim')).map(s => s.dataset.botId).sort()).toEqual(['he-ui', 'li-assistant'].filter(id => env.fake.state.bots.find(b => b.id === id).owner === 'zhang'))
    $('input[name="owner"]').value = ''
    select('status', '')
    search()
    expect($$('.seat-dim')).toHaveLength(0)
    expect(seatIds()).toEqual(before)
  })

  it('没有任何 bot 符合筛选：座位全部变淡，上面给出空状态说明，不会把座位清空', async () => {
    await open({ layout: null })
    $('input[name="owner"]').value = '没有这个人'
    search()
    expect($('.results .empty').textContent).toContain('没有符合条件的 bot')
    expect($$('.seat-dim')).toHaveLength(7)
    expect(seats()).toHaveLength(7)
    expect(legend()).toContain('在线 0')
  })

  it('接口里一个 bot 都没有：显示空状态（没有银幕、没有座位）', async () => {
    await open({ layout: null })
    env.fake.state.bots.length = 0
    $('.filter-bar button.btn:not(.primary)').click()
    await waitFor(() => $('.results .empty'))
    expect(seats()).toHaveLength(0)
    expect($('.seat-screen')).toBeNull()
  })

  it('从平铺切到按职能：筛选照现在的方式，由接口筛；切回平铺又是全部 bot 加变淡', async () => {
    await open({ layout: null, seats: true })
    select('role', 'review')
    search()
    layoutButton('grouped').click()
    await waitFor(() => $('.seat-layout-grouped') && seats().length === 3)
    expect(env.fake.requests.at(-1).path).toContain('role=review')
    expect($$('.seat-dim')).toHaveLength(0)
    layoutButton('flat').click()
    await waitFor(() => seats().length === 21)
    expect($$('.seat-dim')).toHaveLength(18)
    expect(env.fake.requests.at(-1).path).not.toContain('role=')
  })

  it('键盘：变淡的座位 Tab 不到，符合的座位是带链接的 <a>，聚焦显示卡片', async () => {
    await open({ layout: null, seats: true })
    select('role', 'review')
    search()
    const tabbable = seats().filter(s => s.tabIndex >= 0)
    expect(tabbable.map(s => s.dataset.botId).sort()).toEqual(['gao-rv', 'luo-rv', 'review-1'])
    tabbable[0].focus()
    expect(card().hidden).toBe(false)
    fire(tabbable[0], 'keydown', { key: 'Escape' })
    expect(card().hidden).toBe(true)
  })

  it('自动刷新照旧：平铺里数据变了座位跟着变，筛选的变淡状态保留', async () => {
    await open({ layout: null, app: { pollMs: 80 } })
    select('role', 'review')
    search()
    env.fake.state.bots.find(b => b.id === 'wang-req').lease = { instance: 'x', acquiredAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() }
    await waitFor(() => seat('wang-req')?.dataset.state === 'online')
    expect(seat('wang-req').classList.contains('seat-dim')).toBe(true)
    expect(seat('review-1').classList.contains('seat-dim')).toBe(false)
  })
})
