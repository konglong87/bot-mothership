import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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

  it('分组小标题是文字，不是链接；窄屏的 CSS 里把它藏起来', () => {
    const titles = $$('nav.nav .nav-group-title')
    expect(titles.map(t => t.textContent)).toEqual(GROUP_TITLES)
    for (const t of titles) {
      expect(t.tagName).not.toBe('A')
      expect(t.closest('a')).toBeNull()
      expect(t.getAttribute('aria-hidden')).toBe('true') // 分组盒子自己带 aria-label，读屏不重复读
    }
    expect($$('nav.nav a')).toHaveLength(views.filter(v => !v.hidden).length) // 小标题没有混进链接里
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
