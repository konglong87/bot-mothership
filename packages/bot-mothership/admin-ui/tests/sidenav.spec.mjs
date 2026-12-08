import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NAV_ICONS } from '../public/js/icons.js'
import { NAV_GROUPS, navGroups, views } from '../public/js/views/index.js'
import { $, $$, startEnv, waitFor } from './helpers.mjs'

let env
beforeEach(async () => {
  env = await startEnv({ fake: { branding: { name: '星河协作台', logoUrl: 'data:image/png;base64,iVBORw0KGgo=' } } })
  await env.login()
})
afterEach(() => env.close())

const GROUP_TITLES = ['总览', '协作', '成员', '运营', '安全与系统']
const linkIds = () => $$('nav.nav a').map(a => a.dataset.view)

describe('侧栏导航：分组', () => {
  it('可见页面全在导航里，按分组表的顺序一组一组排；hidden 的页面不进导航', () => {
    const visible = views.filter(v => !v.hidden).map(v => v.id)
    expect(linkIds()).toEqual(NAV_GROUPS.flatMap(g => g.ids))
    expect([...linkIds()].sort()).toEqual([...visible].sort())
    for (const id of views.filter(v => v.hidden).map(v => v.id)) expect($(`nav.nav a[data-view="${id}"]`)).toBeNull()

    // 每一组的链接就在它自己的分组盒子里
    const boxes = $$('nav.nav .nav-group')
    expect(boxes.map(b => b.getAttribute('aria-label'))).toEqual(GROUP_TITLES)
    expect(boxes.map(b => $$('a', b).map(a => a.dataset.view))).toEqual(NAV_GROUPS.map(g => g.ids))
  })

  it('分组小标题是按钮（点一下折叠这一组），不是链接；窄屏的 CSS 里把它藏起来', () => {
    const titles = $$('nav.nav .nav-group-title')
    expect(titles.map(t => t.textContent)).toEqual(GROUP_TITLES)
    for (const t of titles) {
      expect(t.tagName).toBe('BUTTON')
      expect(t.closest('a')).toBeNull()
      expect(t.getAttribute('aria-expanded')).toBe('true')
    }
    expect($$('nav.nav a')).toHaveLength(views.filter(v => !v.hidden).length) // 小标题没有混进链接里
  })

  it('每个条目：名字是第一个子节点（图标和徽标排在它后面，靠 CSS 挪到左边）；图标是对读屏隐藏的 SVG；每个页面都登记了图标', () => {
    for (const a of $$('nav.nav a')) {
      expect(a.firstChild.nodeType).toBe(3)
      const icon = $('svg.nav-icon', a)
      expect(icon, a.dataset.view).not.toBeNull()
      expect(icon.getAttribute('aria-hidden')).toBe('true')
      expect(icon.querySelectorAll('path, rect, circle').length).toBeGreaterThan(0)
      expect(icon.textContent).toBe('')
      expect(NAV_ICONS[a.dataset.view], `${a.dataset.view} 没有登记图标`).toBeTruthy()
    }
  })

  it('折叠分组：点小标题藏起这一组，再点展开；折叠的记在本机浏览器里，重新进来还是折叠的；存坏了不影响', async () => {
    const group = title => $$('nav.nav .nav-group').find(g => $('.nav-group-title', g).textContent === title)
    const title = $('.nav-group-title', group('运营'))
    title.click()
    expect(group('运营').classList.contains('folded')).toBe(true)
    expect(title.getAttribute('aria-expanded')).toBe('false')
    expect(JSON.parse(window.localStorage.getItem('mothership-admin-nav-folded'))).toEqual(['运营'])
    expect(group('协作').classList.contains('folded')).toBe(false) // 别的组不动
    title.click()
    expect(group('运营').classList.contains('folded')).toBe(false)
    expect(JSON.parse(window.localStorage.getItem('mothership-admin-nav-folded'))).toEqual([])
    // 重新进来：折叠的还是折叠的（记录里混进的不是字符串的会被忽略）
    await env.close()
    env = await startEnv({ fake: {} }) // startEnv 会清本机存储，所以存储要在它之后、登录之前写
    window.localStorage.setItem('mothership-admin-nav-folded', JSON.stringify(['成员', 42]))
    await env.login()
    expect(group('成员').classList.contains('folded')).toBe(true)
    expect($('.nav-group-title', group('成员')).getAttribute('aria-expanded')).toBe('false')
    expect(group('总览').classList.contains('folded')).toBe(false)
    await env.close()
    env = await startEnv({ fake: {} })
    window.localStorage.setItem('mothership-admin-nav-folded', '{坏的')
    await env.login()
    expect($$('nav.nav .nav-group.folded')).toHaveLength(0)
  })

  it('品牌：没有 logo 时是首字方块（不叫 brand-logo），有 logo 时用 logo', async () => {
    expect($('.brand img.brand-logo')).not.toBeNull()
    expect($('.brand .brand-mark')).toBeNull()
    await env.close()
    env = await startEnv({ fake: {} })
    await env.login()
    expect($('.brand .brand-mark').textContent).toBe('母')
    expect($('.brand .brand-mark').getAttribute('aria-hidden')).toBe('true')
    expect($('.brand-logo')).toBeNull()
  })

  it('分组表里的 id 都对得上真实页面（没写错、没重复），没登记的可见页面落到最后的「其他」组', () => {
    const ids = NAV_GROUPS.flatMap(g => g.ids)
    const known = new Set(views.map(v => v.id))
    expect(ids.filter(id => !known.has(id))).toEqual([])
    expect(new Set(ids).size).toBe(ids.length)

    expect(navGroups().map(g => g.title)).toEqual(GROUP_TITLES) // 现在每个可见页面都登记了，没有「其他」组
    const extra = { id: 'newpage', title: '新页面', mount() {} }
    const hiddenExtra = { id: 'newdetail', title: '新详情', hidden: true, mount() {} }
    const groups = navGroups([...views, extra, hiddenExtra])
    expect(groups.map(g => g.title)).toEqual([...GROUP_TITLES, '其他'])
    expect(groups.at(-1).views).toEqual([extra]) // 没登记的 hidden 页面照旧不进导航
    expect(groups.slice(0, -1).map(g => g.views.map(v => v.id))).toEqual(NAV_GROUPS.map(g => g.ids))
    expect(navGroups([views.find(v => v.id === 'kill')]).map(g => g.title)).toEqual(['安全与系统']) // 空组不出现
  })
})

describe('侧栏导航：当前页和外壳结构', () => {
  it('当前页只有一个 aria-current="page"，跟着页面走；从名录点进的 bot 详情算在「bot 名录」上', async () => {
    const current = () => $$('nav.nav a[aria-current="page"]').map(a => a.dataset.view)
    expect(current()).toEqual(['overview'])
    await env.view('board')
    expect(current()).toEqual(['board'])
    expect($('a[data-view="board"]').classList.contains('active')).toBe(true)
    expect($('a[data-view="board"]').closest('.nav-group').getAttribute('aria-label')).toBe('协作')
    location.hash = '#/bot/li-dev'
    await waitFor(() => $('.view-body[data-view="bot"]'))
    expect(current()).toEqual(['bots'])
    await env.view('settings')
    expect(current()).toEqual(['settings'])
  })

  it('.topbar 里仍同时有品牌和管理员信息（宽屏靠 CSS 摊到侧栏顶和底），它和导航在同一个侧栏里', () => {
    const bar = $('.topbar')
    expect($('.brand strong', bar).textContent).toBe('星河协作台')
    expect($('.brand img.brand-logo', bar)).not.toBeNull()
    expect($('.brand .local-note', bar).textContent).toBe('只在本机')
    expect($('.who .admin-name', bar).textContent).toContain('管理员：demo-admin')
    expect($('.who .updated', bar).textContent).toMatch(/^已更新于 \d\d:\d\d:\d\d$/)
    expect($$('.who button', bar).map(b => b.textContent)).toEqual(['退出'])
    expect(bar.textContent).toContain('星河协作台')
    expect(bar.textContent).toContain('管理员：demo-admin')

    const sidebar = $('.sidebar')
    expect(sidebar.contains(bar) && sidebar.contains($('nav.nav'))).toBe(true)
    expect($('.content').contains($('main#view'))).toBe(true)
    expect(sidebar.contains($('main#view'))).toBe(false)
  })

  it('紧急停止横幅在侧栏和内容的上方（整行），「需要处理」状态条在内容区顶部', async () => {
    env.fake.state.kill.global = { reason: '演练', by: 'x', at: new Date().toISOString() }
    await env.app.ctx.refreshOverview()
    await waitFor(() => $('.kill-banner') && $('.status-bar'))
    const layout = $('.layout')
    const banner = $('.kill-banner')
    expect(layout.contains(banner)).toBe(false)
    expect(banner.compareDocumentPosition(layout) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const bar = $('.status-bar')
    expect($('.content').contains(bar) && !$('.sidebar').contains(bar)).toBe(true)
    expect(bar.compareDocumentPosition($('main#view')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect($$('nav.nav a[data-view="kill"] .nav-badge.bad')[0].textContent).toBe('!')
  })
})
