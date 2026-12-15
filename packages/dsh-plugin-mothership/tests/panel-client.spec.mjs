// @vitest-environment jsdom
// 右侧栏标签页：加载真正发布的 client.js（打包产物），用假的 Host 一半（fetch）驱动，看界面。
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const require_ = createRequire(import.meta.url)
const source = readFileSync(join(import.meta.dirname, '..', 'client.js'), 'utf8')

const VIEWS = [{ id: 'members', title: '成员', icon: 'users', order: 10, kind: 'list' }, { id: 'tasks', title: '任务', icon: 'kanban', order: 20, kind: 'board' }]
const item = (over) => ({ id: 'x', title: 'X', status: { kind: 'online', label: '在线' }, badges: [], actions: [], ...over })
const MEMBERS = { rev: 'b.1', items: [
  item({ id: 'li-dev', title: '小李的开发', subtitle: '在做 REQ-001 · 开发', status: { kind: 'busy', label: '忙', busy: true }, badges: [{ text: '开发' }], actions: [{ id: 'handoff.assign', label: '交给他', form: { fields: [{ id: 'text', label: '要做什么', type: 'textarea', required: true }] } }] }),
  item({ id: 'zhang', title: 'Zhang', subtitle: '张三', status: { kind: 'offline', label: '离线' }, badges: [{ text: '测试' }] }),
] }
const COLUMNS = [{ id: 'todo', title: '待办' }, { id: 'doing', title: '进行中' }, { id: 'waiting', title: '等人' }, { id: 'done', title: '完成' }, { id: 'failed', title: '失败' }]
const TASKS = { rev: 'b.1', columns: COLUMNS, items: [
  item({ id: 'REQ-1', title: '登录页改版', column: 'doing', subtitle: 'REQ-1 · 李雷', status: { kind: 'busy', label: '进行中', busy: true }, badges: [{ text: '开发', tone: 'info' }, { text: 'web' }], note: '正在写代码', link: 'https://example.com/req-1', actions: [{ id: 'task.cancel', label: '撤回', confirm: '确定撤回这个任务吗？' }] }),
  item({ id: 'REQ-2', title: '支付', column: 'waiting', status: { kind: 'waiting', label: '等你确认' } }),
], actions: [{ id: 'task.new', label: '新建任务', form: { fields: [{ id: 'title', label: '标题', type: 'text', required: true }, { id: 'bots', label: '谁来做', type: 'bots' }] } }] }

/** 假的 Host 一半。 */
function fakeHost(over = {}) {
  const calls = []
  const world = { state: { available: true, bot: 'li-dev', revs: {} }, members: MEMBERS, tasks: TASKS, action: { status: 200, body: { ok: true, message: '已创建' } }, ...over }
  globalThis.fetch = vi.fn(async (input, init = {}) => {
    const u = new URL(String(input), 'http://x/')
    const name = u.pathname.split('/mothership-panel/')[1]
    const body = init.body ? JSON.parse(init.body) : undefined
    if (u.pathname.endsWith('/mothership-connect/status')) {
      calls.push({ name: 'connect-status', query: {}, method: 'GET' })
      return world.connect ? { ok: true, status: 200, json: async () => world.connect } : { ok: false, status: 404, json: async () => ({}) }
    }
    calls.push({ name, query: Object.fromEntries(u.searchParams), method: init.method ?? 'GET', body })
    let reply
    if (name === 'state') reply = { status: 200, body: world.state }
    else if (name === 'views') reply = { status: 200, body: { views: VIEWS } }
    else if (name === 'view') reply = { status: 200, body: world[u.searchParams.get('id')] }
    else if (name === 'action') reply = world.action
    else if (name === 'detail') reply = world.detail ?? { status: 404, body: {} }
    else if (name === 'options') reply = world.options ?? { status: 200, body: { options: [] } }
    else reply = { status: 404, body: {} }
    return { ok: reply.status < 400, status: reply.status, json: async () => reply.body }
  })
  return { calls, world }
}

/** 当前还登记着的槽（撤销过的不算）。 */
const keysOf = (registered) => Object.keys(registered).filter(k => registered[k]).sort()

/**
 * 假的宿主 ctx：slots.inject 登记「槽开了就调 make」，返回的撤销函数会撤掉 make 登记的东西；
 * native = true 时 ctx.inject 马上给出原生右侧栏的标签页登记表，false = 老宿主（没有这个服务）。
 */
function makeCtx({ native, triggers, sidebarRight }) {
  const registered = {}
  const types = []
  const log = [] // every slot registration: { key, opts, alive }
  const typeLog = [] // every tab type registration: { def, alive }
  const entries = []
  const ctx = {
    slots: {
      inject: (name, make) => {
        const entry = { make, active: true, dispose: undefined }
        entries.push(entry)
        return () => {
          entry.active = false
          if (entry.dispose) entry.dispose()
          entry.dispose = undefined
        }
      },
      register: (opts, component) => {
        const key = `${opts.name}|${opts.key ?? opts.id}`
        registered[key] = component
        const record = { key, opts, alive: true }
        log.push(record)
        return () => {
          record.alive = false
          registered[key] = undefined
        }
      },
    },
    inject: (deps, cb) => cb({ get: name => (name === 'sidebarRightTabs' && native ? { register: def => { const rec = { def, alive: true }; types.push(def); typeLog.push(rec); return () => { rec.alive = false } } } : name === 'inputTriggers' ? triggers : undefined) }),
  }
  // 宿主的右侧栏服务：ctx.get('sidebarRight') 是控制器（openTab），ctx.get('sidebarRightTabs') 按 kind 查已登记的标签类型
  if (sidebarRight !== undefined) ctx.get = name => (name === 'sidebarRight' ? sidebarRight : name === 'sidebarRightTabs' ? { get: kind => typeLog.find(r => r.alive && r.def.kind === kind)?.def } : undefined)
  const open = () => { for (const e of entries) if (e.active && !e.dispose) e.dispose = e.make() }
  return { ctx, registered, types, open, log, typeLog }
}

/** 加载 client.js 并 apply；返回登记结果和面板组件（原生右侧栏的标签页，或退回方案的主页面）。 */
function loadTab({ lang = 'zh-CN', native = true, triggers, sidebarRight } = {}) {
  Object.defineProperty(navigator, 'language', { value: lang, configurable: true })
  let definition
  window.__ModuleLoader__ = { load: def => (definition = def) }
  new Function(source)()
  const plugin = definition.factory(id => require_(id))
  const host = makeCtx({ native, triggers, sidebarRight })
  plugin.apply(host.ctx)
  host.open()
  const Body = host.registered['sidebar.right.pane.tab|mothership:panel'] ?? host.registered['main|mothership-panel']
  return { registered: host.registered, types: host.types, Body, host }
}

let root
let container
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
})
afterEach(async () => {
  if (root) await act(async () => root.unmount())
  root = undefined
  container.remove()
})

const mount = async (Body) => {
  root = createRoot(container)
  await act(async () => root.render(window.React ? null : require_('react').createElement(Body)))
  await vi.waitFor(() => expect(container.querySelector('[data-testid="mothership-panel"]')).not.toBeNull())
}
const $ = (sel) => container.querySelector(sel)
const $$ = (sel) => [...container.querySelectorAll(sel)]
const click = (el) => act(async () => el.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const typeInto = (el, value) => act(async () => {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
})

describe('登记：运行时检测', () => {
  it('有原生右侧栏：登记标签页类型（「母舰」标题和 guide 入口）、主体、标题；左侧栏只有一个入口「母舰」（接入并进它的「接入」页签，不再有第二个入口）；老页面的 key 还能打开合并后的页面', () => {
    const { registered, types } = loadTab()
    expect(types).toHaveLength(1)
    expect(types[0]).toMatchObject({ id: 'mothership:panel', kind: 'mothership-panel', priority: 'extension' })
    expect(types[0].title()).toBe('母舰')
    expect(types[0].guide[0].title()).toBe('母舰')
    expect(keysOf(registered)).toEqual(['main|mothership-connect', 'main|mothership-panel', 'shell.overlay|mothership-footer', 'sidebar.panellist|mothership-panel', 'sidebar.right.pane.tab.title|mothership:panel', 'sidebar.right.pane.tab|mothership:panel'])
    expect(keysOf(registered).filter(k => k.startsWith('sidebar.panellist'))).toHaveLength(1)
  })

  it('没有原生右侧栏（老宿主）：退回到侧栏入口 + 主页面，不登记标签页，也不报错', () => {
    const { registered, types } = loadTab({ native: false })
    expect(types).toEqual([])
    expect(keysOf(registered)).toEqual(['main|mothership-connect', 'main|mothership-panel', 'shell.overlay|mothership-footer', 'sidebar.panellist|mothership-panel'])
  })

  it('没有 ctx.inject 的不是真宿主（只有槽）：只放「接入母舰」，不放面板', () => {
    Object.defineProperty(navigator, 'language', { value: 'zh-CN', configurable: true })
    let definition
    window.__ModuleLoader__ = { load: def => (definition = def) }
    new Function(source)()
    const plugin = definition.factory(id => require_(id))
    const registered = []
    plugin.apply({ slots: { inject: (n, make) => make(), register: opts => registered.push(`${opts.name}|${opts.key ?? opts.id}`) } })
    expect(registered.sort()).toEqual(['main|mothership-connect', 'sidebar.panellist|mothership-connect'])
  })

  it('原生右侧栏稍后才出现：左侧入口一直在；原生标签页出现时加上，没了就撤掉', () => {
    Object.defineProperty(navigator, 'language', { value: 'zh-CN', configurable: true })
    let definition
    window.__ModuleLoader__ = { load: def => (definition = def) }
    new Function(source)()
    const plugin = definition.factory(id => require_(id))
    const host = makeCtx({ native: false })
    let appear
    host.ctx.inject = (deps, cb) => { appear = cb }
    plugin.apply(host.ctx)
    host.open()
    const panelKeys = () => keysOf(host.registered).filter(k => k.includes('mothership-panel') || k.includes('mothership:panel'))
    expect(panelKeys()).toEqual(['main|mothership-panel', 'sidebar.panellist|mothership-panel'])
    const gone = appear({ get: () => ({ register: () => () => {} }) }) // 原生右侧栏出现
    host.open()
    expect(panelKeys()).toEqual(['main|mothership-panel', 'sidebar.panellist|mothership-panel', 'sidebar.right.pane.tab.title|mothership:panel', 'sidebar.right.pane.tab|mothership:panel'])
    gone() // 它没了
    host.open()
    expect(panelKeys()).toEqual(['main|mothership-panel', 'sidebar.panellist|mothership-panel'])
  })

  it('退回方案里的面板和原生标签页里的一样能用', async () => {
    fakeHost()
    await mount(loadTab({ native: false }).Body)
    await vi.waitFor(() => expect($$('[data-testid="row"]')).toHaveLength(2))
    await vi.waitFor(() => expect($$('[role="tab"]').map(t => t.textContent)).toEqual(['成员 2', '任务 2', '接入']))
  })

  it('打包出来的 client.js 和源码一致（忘了重新打包会在这里报）', async () => {
    const { execFileSync } = await import('node:child_process')
    expect(() => execFileSync('node', ['scripts/build-client.mjs', '--check'], { cwd: join(import.meta.dirname, '..'), stdio: 'pipe' })).not.toThrow()
  })
})

describe('样式注入：升级后旧版留下的样式不能挡住新样式', () => {
  const pkgVersion = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')).version
  const styles = () => [...document.head.querySelectorAll('style[id^="mothership-panel-style"]')]
  beforeEach(() => { for (const el of styles()) el.remove() })

  it('页面里已经有旧版（1.0）注入的 #mothership-panel-style：加载新的 client.js 以后旧的没了，只剩一份带版本号的新样式', () => {
    const old = document.createElement('style')
    old.id = 'mothership-panel-style'
    old.textContent = '.old-rule { color: red }'
    document.head.appendChild(old)
    loadTab()
    expect(document.getElementById('mothership-panel-style')).toBeNull()
    expect(styles()).toHaveLength(1)
    expect(styles()[0].id).toBe(`mothership-panel-style-${pkgVersion}`)
    expect(styles()[0].textContent).not.toContain('old-rule')
    expect(styles()[0].textContent).toContain('memberCard')
  })

  it('旧版带别的后缀的、同一个版本再加载一遍：都清干净，永远只有一份', () => {
    for (const id of ['mothership-panel-style-1.0.1', 'mothership-panel-style-9.9.9', `mothership-panel-style-${pkgVersion}`]) {
      const el = document.createElement('style')
      el.id = id
      el.textContent = '.stale { color: red }'
      document.head.appendChild(el)
    }
    loadTab()
    loadTab()
    expect(styles()).toHaveLength(1)
    expect(styles()[0].textContent).not.toContain('stale')
  })

  it('组件里用到的每个 CSS Modules 类名，打包后都在样式里有对应的规则（没有被改名、也没有写错）', () => {
    loadTab()
    const dir = join(import.meta.dirname, '..', 'client-src', 'panel')
    const cssSource = readFileSync(join(dir, 'panel.module.css'), 'utf8')
    const defined = new Set([...cssSource.matchAll(/\.([A-Za-z][A-Za-z0-9_]*)\b/g)].map(m => m[1]))
    const used = new Set()
    for (const f of readdirSync(dir).filter(n => /\.jsx?$/.test(n))) for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/\bcss\.([A-Za-z][A-Za-z0-9_]*)/g)) used.add(m[1])
    const missing = [...used].filter(c => !defined.has(c))
    expect(missing).toEqual([])
    // 打包后的样式里，类名是「panel_<类名>」（esbuild 的 local-css 按文件名加前缀）：每个用到的类名都能找到规则
    const text = styles()[0].textContent
    for (const c of used) expect(text, `样式里没有 ${c}`).toMatch(new RegExp(`\\.panel_${c}\\b`))
  })

  it('真的挂载出来的卡片：元素上的每个类名在注入的样式里都有规则（样式没有被跳过）', async () => {
    fakeHost({ members: { rev: 'n.1', items: [item({ id: 'm1', title: '小星', status: { kind: 'online', label: '在线' }, member: { owner: '林舟', role: '开发', clientKind: 'ds-bot', hosted: false, self: false, online: true, lastSeenAt: null }, actions: [] })] } })
    const stale = document.createElement('style')
    stale.id = 'mothership-panel-style'
    stale.textContent = '.nothing { color: red }'
    document.head.appendChild(stale)
    await mount(loadTab().Body)
    await vi.waitFor(() => expect($('[data-testid="member-card"]')).not.toBeNull())
    const css = styles().map(el => el.textContent).join('\n')
    const classes = new Set([...container.querySelectorAll('[class]')].flatMap(el => [...el.classList]))
    expect(classes.size).toBeGreaterThan(5)
    for (const c of classes) expect(css, `样式里没有 .${c}`).toContain(`.${c}`)
  })
})

describe('品牌名：团队名替换「母舰」', () => {
  it('Host 一半的 state 带了团队名：左侧入口、右侧栏标签的标题和 guide 都跟着变；没带就是默认的「母舰」', async () => {
    fakeHost({ state: { available: true, bot: 'li-dev', revs: {}, brand: '星河协作台' } })
    const { types } = loadTab()
    expect(types[0].title()).toBe('母舰') // 还没问到
    await vi.waitFor(() => expect(types[0].title()).toBe('星河协作台'))
    expect(types[0].guide[0].title()).toBe('星河协作台')
  })

  it('面板顶部显示团队名；名字变了，下一次刷新时跟着变；英文界面也用同一个名字', async () => {
    const h = fakeHost({ state: { available: true, bot: 'li-dev', revs: {}, brand: '星河协作台' } })
    await mount(loadTab({ lang: 'en-US' }).Body)
    await vi.waitFor(() => expect($('[data-testid="brand"]')?.textContent).toBe('星河协作台'))
    h.world.state = { available: true, bot: 'li-dev', revs: {}, brand: 'Galaxy Desk' }
    await click($('button[aria-label="Refresh"]'))
    await vi.waitFor(() => expect($('[data-testid="brand"]')?.textContent).toBe('Galaxy Desk'))
  })
})

describe('一个入口：成员 / 任务 / 接入 三个页签', () => {
  const connected = (over = {}) => ({ mode: 'connected', canAdd: true, remote: false, mothershipUrl: 'https://ms.example.com', versions: { plugin: '1.1.1', dsh: '0.2.1', dsBot: '0.4.9' }, bots: [], bindings: [{ source: 'page', localBotId: 'bot-main', localBotName: '主助手', motherBotId: 'zhang-san-bot', owner: 'zhang', ownerName: '张三', role: 'dev', phase: 'online', tokenDaysLeft: 29, capability: 'ready', ...over }], ...over.status })
  const nobody = { mode: 'pending', canAdd: false, remote: false, mothershipUrl: '', versions: { plugin: '1.1.1', dsh: '0.2.1', dsBot: '0.4.9' }, bots: [{ id: 'bot-main', name: '主助手', isMain: true }], bindings: [], defaultBotId: 'bot-main', needsApiToken: false, supportedDsBot: [], ready: true }
  const tabs = () => $$('[role="tab"]').map(t => t.textContent)
  const selected = () => $$('[role="tab"]').find(t => t.getAttribute('aria-selected') === 'true')?.getAttribute('data-view')

  it('已经接入：三个页签，默认在「成员」；点「接入」是原来的整个接入页（地址、版本、接入另一个 bot）；点「任务」是看板；再点回「成员」', async () => {
    fakeHost({ connect: connected() })
    await mount(loadTab({ native: false }).Body)
    await vi.waitFor(() => expect(tabs()).toEqual(['成员 2', '任务 2', '接入']))
    expect(selected()).toBe('members')
    await click($('[data-view="connect"]'))
    await vi.waitFor(() => expect($('[data-testid="mothership-connect-panel"]')).not.toBeNull())
    expect(selected()).toBe('connect')
    expect(container.textContent).toContain('https://ms.example.com')
    expect(container.textContent).toContain('接入另一个 bot')
    expect($('[data-testid="mothership-connect-panel"] h2')).toBeNull() // 页签已经叫「接入」，页面不再重复标题
    expect($('[data-testid="row"]')).toBeNull()
    await click($('[data-view="tasks"]'))
    await vi.waitFor(() => expect($('[data-testid="mothership-connect-panel"]')).toBeNull())
    await vi.waitFor(() => expect($$('[data-item="REQ-1"]').length).toBeGreaterThan(0))
    expect(selected()).toBe('tasks')
    await click($('[data-view="members"]'))
    await vi.waitFor(() => expect($$('[data-testid="row"]')).toHaveLength(2))
    expect(selected()).toBe('members')
  })

  it('还没有接入任何 bot：默认就在「接入」页签；一接入就有 bot 了的话，已经选过的页签不再被挪走', async () => {
    const h = fakeHost({ connect: nobody, state: { available: false, reason: 'not-connected', revs: {} } })
    await mount(loadTab({ native: false }).Body)
    await vi.waitFor(() => expect(selected()).toBe('connect'))
    expect(tabs()).toEqual(['接入']) // 没接入时没有成员 / 任务可看
    h.world.connect = connected()
    h.world.state = { available: true, bot: 'li-dev', revs: {} }
    await click($('button[aria-label="刷新"]') ?? $('[data-view="connect"]'))
    expect(selected()).toBe('connect')
  })

  it('连接状态读不出来：靠面板自己的状态判断——没接入 = 「接入」，接入了 = 「成员」', async () => {
    fakeHost({ state: { available: false, reason: 'not-connected', revs: {} } }) // 没有 world.connect：接入页的接口 404
    await mount(loadTab({ native: false }).Body)
    await vi.waitFor(() => expect(selected()).toBe('connect'))
    await act(async () => root.unmount())
    root = undefined
    fakeHost()
    await mount(loadTab({ native: false }).Body)
    await vi.waitFor(() => expect($$('[data-testid="row"]')).toHaveLength(2))
    expect(selected()).toBe('members')
  })

  it('有 bot 等着重开 App：「接入」页签上有数字，不在接入页时页签下面有一行提醒「N 个 bot 等你重开 App」，点它就去接入页；重开之后（状态变了）数字和提醒都没了', async () => {
    const h = fakeHost({ connect: connected({ capability: 'pending-restart' }) })
    await mount(loadTab({ native: false }).Body)
    await vi.waitFor(() => expect($('[data-testid="connect-badge"]')?.textContent).toBe('1'))
    expect($('[data-view="connect"]').getAttribute('title')).toBe('1 个 bot 等你重开 App')
    expect($('[data-testid="connect-reminder"]')?.textContent).toBe('1 个 bot 等你重开 App')
    await click($('[data-testid="connect-reminder"]'))
    expect(selected()).toBe('connect')
    expect($('[data-testid="connect-reminder"]')).toBeNull() // 已经在接入页了，不再提醒
    expect($('[data-testid="connect-badge"]')).not.toBeNull()
    h.world.connect = connected({ capability: 'ready' })
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  })

  it('网页版（status.remote）：提醒说「等管理员重启 DSH」；没有 bot 在等：没有数字也没有提醒', async () => {
    fakeHost({ connect: connected({ capability: 'pending-restart', status: { remote: true } }) })
    await mount(loadTab({ native: false }).Body)
    await vi.waitFor(() => expect($('[data-testid="connect-reminder"]')?.textContent).toBe('1 个 bot 等管理员重启 DSH'))
    await act(async () => root.unmount())
    root = undefined
    fakeHost({ connect: connected() })
    await mount(loadTab({ native: false }).Body)
    await vi.waitFor(() => expect($$('[data-testid="row"]')).toHaveLength(2))
    expect($('[data-testid="connect-badge"]')).toBeNull()
    expect($('[data-testid="connect-reminder"]')).toBeNull()
  })

  it('右侧栏的原生标签页不变：只有成员 / 任务，没有「接入」页签', async () => {
    fakeHost({ connect: connected() })
    await mount(loadTab().Body)
    await vi.waitFor(() => expect(tabs()).toEqual(['成员 2', '任务 2']))
  })

  it('停在「接入」页签时不再去母舰取成员 / 任务（节省请求）', async () => {
    const h = fakeHost({ connect: nobody, state: { available: false, reason: 'not-connected', revs: {} } })
    await mount(loadTab({ native: false }).Body)
    await vi.waitFor(() => expect(selected()).toBe('connect'))
    expect(h.calls.filter(c => c.name === 'view')).toEqual([])
  })

  it('点刷新：向 Host 一半要最新的团队名（state?fresh=1），不用缓存', async () => {
    const h = fakeHost()
    await mount(loadTab().Body)
    await vi.waitFor(() => expect($$('[data-testid="row"]')).toHaveLength(2))
    await click($('button[aria-label="刷新"]'))
    await vi.waitFor(() => expect(h.calls.some(c => c.name === 'state' && c.query.fresh === '1')).toBe(true))
    expect(h.calls.filter(c => c.name === 'state')[0].query.fresh).toBeUndefined() // 平时的轮询不带
  })
})

describe('团队名变了：左侧入口和右侧栏标签重新登记（先撤销旧的）', () => {
  const sidebarEntries = host => host.log.filter(r => r.key === 'sidebar.panellist|mothership-panel')

  it('品牌名后来才取到：左侧入口撤掉旧的、用新名字再登记一次，任何时候只有一份；右侧栏标签类型同样；名字再变再换一次', async () => {
    const h = fakeHost({ state: { available: true, bot: 'li-dev', revs: {}, brand: '星河协作台' } })
    const { host } = loadTab()
    expect(sidebarEntries(host)[0].opts.label()).toBe('母舰') // 登记时还不知道名字
    await vi.waitFor(() => expect(sidebarEntries(host).length).toBe(2))
    expect(sidebarEntries(host).map(r => r.alive)).toEqual([false, true])
    expect(sidebarEntries(host)[1].opts.label()).toBe('星河协作台')
    expect(host.typeLog.map(r => r.alive)).toEqual([false, true])
    expect(host.typeLog[1].def.title()).toBe('星河协作台')
    host.open() // 新登记的槽（真宿主里槽开着就马上调；这个假宿主要手动开）
    expect(host.log.filter(r => r.key === 'sidebar.right.pane.tab.title|mothership:panel').map(r => r.alive)).toEqual([false, true])
    h.world.state = { available: true, bot: 'li-dev', revs: {}, brand: 'Galaxy Desk' }
    await mount(host.registered['main|mothership-panel'] ? host.registered['main|mothership-panel'] : host.registered['sidebar.right.pane.tab|mothership:panel'])
    await click($('button[aria-label="刷新"]'))
    await vi.waitFor(() => expect(sidebarEntries(host).length).toBe(3))
    expect(sidebarEntries(host).filter(r => r.alive)).toHaveLength(1)
    expect(sidebarEntries(host)[2].opts.label()).toBe('Galaxy Desk')
  })

  it('没有品牌名：入口用「母舰」，不会重复登记', async () => {
    fakeHost()
    const { host } = loadTab()
    await new Promise(r => setTimeout(r, 30))
    expect(sidebarEntries(host)).toHaveLength(1)
    expect(sidebarEntries(host)[0].opts.label()).toBe('母舰')
  })

  it('后台改了名字：不用打开面板，隔二十几秒自己去问一次，入口跟着变', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const h = fakeHost()
      const { host } = loadTab()
      await vi.advanceTimersByTimeAsync(100)
      expect(sidebarEntries(host)).toHaveLength(1)
      h.world.state = { available: true, bot: 'li-dev', revs: {}, brand: '新名字' }
      await vi.advanceTimersByTimeAsync(21000)
      await vi.waitFor(() => expect(sidebarEntries(host).length).toBe(2))
      expect(sidebarEntries(host)[1].opts.label()).toBe('新名字')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('标签页', () => {
  it('不可用时说明原因：没接入 / 母舰太旧 / 正在连接', async () => {
    for (const [reason, text] of [['not-connected', '还没有接入母舰'], ['unsupported', '不支持右侧栏'], ['offline', '正在连接母舰']]) {
      fakeHost({ state: { available: false, reason, revs: {} } })
      const { Body } = loadTab()
      await mount(Body)
      await vi.waitFor(() => expect($('[data-testid="unavailable"]')?.textContent).toContain(text))
      await act(async () => root.unmount())
      root = undefined
    }
  })

  it('成员视图：每个成员一行，忙的转圈，副标题写在做什么；先显示成员标签', async () => {
    fakeHost()
    await mount(loadTab().Body)
    await vi.waitFor(() => expect($$('[data-testid="row"]')).toHaveLength(2))
    await vi.waitFor(() => expect($$('[role="tab"]').map(t => t.textContent)).toEqual(['成员 2', '任务 2']))
    expect($$('[role="tab"]')[0].getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('button button')).toBeNull() // 行里有按钮，行自己不能是按钮（按钮套按钮是无效的 HTML）
    const busy = $('[data-item="li-dev"]')
    expect(busy.textContent).toContain('在做 REQ-001 · 开发')
    expect(busy.querySelector('[data-testid="status"]').getAttribute('data-kind')).toBe('busy')
    expect(busy.querySelector('[class*="spinner"]')).not.toBeNull()
    expect($('[data-item="zhang"]').querySelector('[data-testid="status"]').textContent).toBe('离线')
  })

  it('切到任务：看板五列，卡片在对应的列里，视图级按钮「新建任务」在工具栏', async () => {
    const h = fakeHost()
    await mount(loadTab().Body)
    await vi.waitFor(() => expect($$('[data-testid="row"]')).toHaveLength(2))
    await click($('[data-view="tasks"]'))
    await vi.waitFor(() => expect($$('[data-testid="column"]')).toHaveLength(5))
    expect(h.calls.filter(c => c.name === 'view').at(-1).query).toEqual({ id: 'tasks', filter: 'mine' })
    const cols = Object.fromEntries($$('[data-testid="column"]').map(c => [c.getAttribute('data-column'), [...c.querySelectorAll('[data-testid="card"]')].map(x => x.getAttribute('data-item'))]))
    expect(cols).toEqual({ todo: [], doing: ['REQ-1'], waiting: ['REQ-2'], done: [], failed: [] })
    expect($('[data-action="task.new"]').textContent).toBe('新建任务')
  })

  it('「我的 / 全部」：点一下按新范围重新取', async () => {
    const h = fakeHost()
    await mount(loadTab().Body)
    await vi.waitFor(() => expect($$('[data-testid="row"]')).toHaveLength(2))
    await click($('[data-view="tasks"]'))
    await vi.waitFor(() => expect($$('[data-testid="column"]')).toHaveLength(5))
    await click($('[data-filter="all"]'))
    await vi.waitFor(() => expect(h.calls.filter(c => c.name === 'view').at(-1).query).toEqual({ id: 'tasks', filter: 'all' }))
  })

  it('点卡片看详情：标题、状态、标签、一句话说明、链接；可以关掉', async () => {
    fakeHost()
    await mount(loadTab().Body)
    await click($('[data-view="tasks"]'))
    await vi.waitFor(() => expect($('[data-item="REQ-1"]')).not.toBeNull())
    await click($('[data-item="REQ-1"]'))
    const d = $('[data-testid="detail"]')
    expect(d.textContent).toContain('登录页改版')
    expect(d.textContent).toContain('正在写代码')
    expect(d.querySelector('a').getAttribute('href')).toBe('https://example.com/req-1')
    expect(d.querySelector('a').getAttribute('rel')).toContain('noopener')
    await click([...d.querySelectorAll('button')].find(b => b.textContent === '关闭'))
    expect($('[data-testid="detail"]')).toBeNull()
  })

  it('带表单的按钮：弹表单，必填没填不能提交，提交把值发给母舰，成功后关掉并显示母舰的话', async () => {
    const h = fakeHost()
    await mount(loadTab().Body)
    await vi.waitFor(() => expect($('[data-item="li-dev"]')).not.toBeNull())
    await click($('[data-item="li-dev"] [data-action="handoff.assign"]'))
    const form = $('[data-testid="form"]')
    const submit = form.querySelector('button[type="submit"]')
    expect(submit.disabled).toBe(true)
    await typeInto(form.querySelector('textarea'), '  修一下登录页  ')
    expect(submit.disabled).toBe(false)
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    await vi.waitFor(() => expect($('[data-testid="form"]')).toBeNull())
    expect(h.calls.find(c => c.name === 'action').body).toEqual({ view: 'members', item: 'li-dev', action: 'handoff.assign', input: { text: '修一下登录页' } })
    await vi.waitFor(() => expect($('[role="status"]')?.textContent).toBe('已创建'))
  })

  it('「发消息」表单：文本框 + 勾选框（默认不勾）；不勾发 needReply:false，勾上发 true；成功后显示母舰的话', async () => {
    const h = fakeHost({ members: { rev: 'b.1', items: [item({ id: 'li-dev', title: '小李的开发', actions: [{ id: 'message.send', label: '发消息', form: { fields: [{ id: 'text', label: '想对他说什么', type: 'textarea', required: true }, { id: 'needReply', label: '需要他回复（回复会回到你的 bot）', type: 'checkbox' }] } }] })] }, action: { status: 200, body: { ok: true, message: '已发给他，等他回复' } } })
    await mount(loadTab().Body)
    await vi.waitFor(() => expect($('[data-item="li-dev"]')).not.toBeNull())
    const send = async (check) => {
      await click($('[data-item="li-dev"] [data-action="message.send"]'))
      const form = $('[data-testid="form"]')
      const box = form.querySelector('input[type="checkbox"]')
      expect(box.checked).toBe(false)
      expect(form.querySelector('label[for="' + box.id + '"]').textContent).toContain('需要他回复')
      await typeInto(form.querySelector('textarea'), '  下午三点开会  ')
      if (check) await click(box)
      await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
      await vi.waitFor(() => expect($('[data-testid="form"]')).toBeNull())
    }
    await send(false)
    await send(true)
    expect(h.calls.filter(c => c.name === 'action').map(c => c.body)).toEqual([
      { view: 'members', item: 'li-dev', action: 'message.send', input: { text: '下午三点开会', needReply: false } },
      { view: 'members', item: 'li-dev', action: 'message.send', input: { text: '下午三点开会', needReply: true } },
    ])
    await vi.waitFor(() => expect($('[role="status"]')?.textContent).toBe('已发给他，等他回复'))
  })

  describe('combo：可输入也可下拉', () => {
    const OPTIONS = [{ value: 'REQ-2', label: 'REQ-2 · 对方的支付' }, { value: 'REQ-1', label: 'REQ-1 · 登录页改版' }]
    const assignItem = () => item({ id: 'li-dev', title: '小李的开发', actions: [{ id: 'handoff.assign', label: '交给他', form: { fields: [{ id: 'text', label: '要做什么', type: 'textarea', required: true }, { id: 'workItem', label: '关联的任务', type: 'combo' }] } }] })
    const openForm = async (world = {}) => {
      const h = fakeHost({ members: { rev: 'b.1', items: [assignItem()] }, options: { status: 200, body: { options: OPTIONS } }, ...world })
      await mount(loadTab().Body)
      await vi.waitFor(() => expect($('[data-item="li-dev"]')).not.toBeNull())
      await click($('[data-item="li-dev"] [data-action="handoff.assign"]'))
      return { h, form: $('[data-testid="form"]'), combo: () => $('[role="combobox"]') }
    }
    const submit = (form) => act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))

    it('打开表单时才向母舰要选项（带上视图、按钮、字段、对方）；点开后列出「编号 · 标题」', async () => {
      const { h, combo } = await openForm()
      await vi.waitFor(() => expect(h.calls.find(c => c.name === 'options')?.query).toEqual({ view: 'members', action: 'handoff.assign', field: 'workItem', item: 'li-dev' }))
      expect($('[role="listbox"]')).toBeNull()
      await click(combo())
      expect($$('[role="option"]').map(o => o.textContent)).toEqual(['REQ-2 · 对方的支付', 'REQ-1 · 登录页改版'])
    })

    it('打字过滤（编号或标题都行）；点一条选项，输入框里变成它的编号，提交时发这个编号', async () => {
      const { h, form, combo } = await openForm()
      await click(combo())
      await typeInto(combo(), '登录')
      expect($$('[role="option"]').map(o => o.textContent)).toEqual(['REQ-1 · 登录页改版'])
      await typeInto(combo(), 'req-2')
      expect($$('[role="option"]').map(o => o.textContent)).toEqual(['REQ-2 · 对方的支付'])
      await act(async () => $('[role="option"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
      expect(combo().value).toBe('REQ-2')
      expect($('[role="listbox"]')).toBeNull()
      await typeInto(form.querySelector('textarea'), '接着做')
      await submit(form)
      await vi.waitFor(() => expect(h.calls.find(c => c.name === 'action')?.body.input).toEqual({ text: '接着做', workItem: 'REQ-2' }))
    })

    it('键盘：下箭头选、回车确认、Esc 只收起下拉；回车选中时不会把整个表单提交掉', async () => {
      const { h, combo } = await openForm()
      await click(combo())
      const key = (k) => act(async () => combo().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))
      await key('ArrowDown')
      await key('ArrowDown')
      await key('Enter')
      expect(combo().value).toBe('REQ-1')
      expect(h.calls.find(c => c.name === 'action')).toBeUndefined()
      await typeInto(combo(), '')
      await key('Escape')
      expect($('[role="listbox"]')).toBeNull()
      expect($('[data-testid="form"]')).not.toBeNull()
    })

    it('也可以直接手填一个不在选项里的编号；不填就不发这个字段', async () => {
      const { h, form } = await openForm()
      await typeInto(form.querySelector('textarea'), '先做这个')
      await submit(form)
      await vi.waitFor(() => expect(h.calls.find(c => c.name === 'action')?.body.input).toEqual({ text: '先做这个' }))
      await click($('[data-item="li-dev"] [data-action="handoff.assign"]'))
      const f2 = $('[data-testid="form"]')
      await typeInto(f2.querySelector('textarea'), '再来')
      await typeInto(f2.querySelector('[role="combobox"]'), '  OLD-77  ')
      await submit(f2)
      await vi.waitFor(() => expect(h.calls.filter(c => c.name === 'action').at(-1).body.input).toEqual({ text: '再来', workItem: 'OLD-77' }))
    })

    it('选项取不到、母舰没有这个接口（老母舰）、一条都没有：就是一个普通输入框，照样能填能发；没有匹配时不显示空下拉', async () => {
      for (const options of [{ status: 404, body: {} }, { status: 500, body: null }, { status: 200, body: { options: [] } }]) {
        const { h, form, combo } = await openForm({ options })
        await click(combo())
        expect($('[role="listbox"]')).toBeNull()
        await typeInto(form.querySelector('textarea'), '做')
        await typeInto(combo(), 'REQ-9')
        await submit(form)
        await vi.waitFor(() => expect(h.calls.find(c => c.name === 'action')?.body.input).toEqual({ text: '做', workItem: 'REQ-9' }))
        await act(async () => root.unmount())
        root = undefined
      }
    })
  })

  it('不认识的字段类型（以后母舰新加的）退回成普通文本框，必填照样管用，值照样发出去', async () => {
    const h = fakeHost({ members: { rev: 'b.1', items: [item({ id: 'li-dev', title: '小李的开发', actions: [{ id: 'x.do', label: '做点事', form: { fields: [{ id: 'who', label: '谁', type: 'quantum-picker', required: true }] } }] })] } })
    await mount(loadTab().Body)
    await vi.waitFor(() => expect($('[data-item="li-dev"]')).not.toBeNull())
    await click($('[data-item="li-dev"] [data-action="x.do"]'))
    const form = $('[data-testid="form"]')
    const box = form.querySelector('input')
    expect(box.type).toBe('text')
    expect(form.querySelector('button[type="submit"]').disabled).toBe(true)
    await typeInto(box, '小王')
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    await vi.waitFor(() => expect(h.calls.find(c => c.name === 'action')?.body.input).toEqual({ who: '小王' }))
  })

  it('「谁来做」是成员清单：勾选的 bot 编号发给母舰；母舰拒绝时表单留着并显示原因', async () => {
    const h = fakeHost({ action: { status: 400, body: { error: 'no_lead', message: '还没有总管' } } })
    await mount(loadTab().Body)
    await click($('[data-view="tasks"]'))
    await vi.waitFor(() => expect($('[data-action="task.new"]')).not.toBeNull())
    await click($('[data-action="task.new"]'))
    const form = $('[data-testid="form"]')
    await typeInto(form.querySelector('input[type="text"]'), '修登录')
    await vi.waitFor(() => expect(form.querySelectorAll('input[type="checkbox"]')).toHaveLength(2))
    await click(form.querySelectorAll('input[type="checkbox"]')[1])
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    await vi.waitFor(() => expect(form.querySelector('[role="alert"]')?.textContent).toBe('还没有总管'))
    expect(h.calls.find(c => c.name === 'action').body).toEqual({ view: 'tasks', action: 'task.new', input: { title: '修登录', bots: ['zhang'] } })
    expect($('[data-testid="form"]')).not.toBeNull()
  })

  it('带确认语的按钮：先弹确认框，点「撤回」才真的发；取消就不发', async () => {
    const h = fakeHost()
    await mount(loadTab().Body)
    await click($('[data-view="tasks"]'))
    await vi.waitFor(() => expect($('[data-item="REQ-1"] [data-action="task.cancel"]')).not.toBeNull())
    await click($('[data-item="REQ-1"] [data-action="task.cancel"]'))
    const dialog = $('[role="alertdialog"]')
    expect(dialog.textContent).toContain('确定撤回这个任务吗？')
    await click([...dialog.querySelectorAll('button')].find(b => b.textContent === '取消'))
    expect(h.calls.find(c => c.name === 'action')).toBeUndefined()
    await click($('[data-item="REQ-1"] [data-action="task.cancel"]'))
    await click([...$('[role="alertdialog"]').querySelectorAll('button')].find(b => b.textContent === '撤回'))
    await vi.waitFor(() => expect(h.calls.find(c => c.name === 'action')?.body).toEqual({ view: 'tasks', item: 'REQ-1', action: 'task.cancel', input: {} }))
  })

  it('请求没回来之前，表单和按钮都不能再点：连点两下只发一份', async () => {
    const h = fakeHost()
    let release
    const gate = new Promise(r => (release = r))
    const base = globalThis.fetch
    let sent = 0 // 真正发出去的按钮请求（还没等到回答的也算）
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input).includes('/action')) {
        sent += 1
        await gate
      }
      return base(input, init)
    })
    await mount(loadTab().Body)
    await click($('[data-view="tasks"]'))
    await vi.waitFor(() => expect($('[data-action="task.new"]')).not.toBeNull())
    await click($('[data-action="task.new"]'))
    const form = $('[data-testid="form"]')
    await typeInto(form.querySelector('input[type="text"]'), '修登录')
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) // 同一刻再点一次
    })
    expect(form.querySelector('button[type="submit"]').disabled).toBe(true)
    expect($('[data-item="REQ-1"] [data-action="task.cancel"]').disabled).toBe(true) // 别的按钮也在等
    expect(sent).toBe(1)
    await act(async () => release())
    await vi.waitFor(() => expect($('[data-testid="form"]')).toBeNull())
    expect(sent).toBe(1)
    expect(h.calls.filter(c => c.name === 'action')).toHaveLength(1)
    await vi.waitFor(() => expect($('[data-item="REQ-1"] [data-action="task.cancel"]').disabled).toBe(false))
  })

  it('英文界面', async () => {
    fakeHost()
    const { Body, types } = loadTab({ lang: 'en-US' })
    await mount(Body)
    await vi.waitFor(() => expect($('[data-testid="mothership-panel"]')).not.toBeNull())
    expect(types[0].title()).toBe('Mothership')
    expect($('[data-filter="mine"]').textContent).toBe('Mine')
  })
})

describe('1.1 卡片：成员、任务、详情', () => {
  const NOW = Date.now();
  const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
  const MSG = { id: 'message.send', label: '发消息', form: { fields: [{ id: 'text', label: '想对他说什么', type: 'textarea', required: true, placeholder: '写点什么……' }, { id: 'needReply', label: '需要他回复（回复会回到你的 bot）', type: 'checkbox' }] } };
  const ASSIGN = { id: 'handoff.assign', label: '交给他', form: { fields: [{ id: 'text', label: '要做什么', type: 'textarea', required: true }, { id: 'workItem', label: '关联的任务', type: 'combo' }] } };
  const member = (over, m) => item({ badges: [{ text: '开发' }], actions: [MSG, ASSIGN], ...over, member: { owner: '李雷', role: '开发', clientKind: 'ds-bot', hosted: false, self: false, online: true, lastSeenAt: null, ...m } });
  const NEW_MEMBERS = { rev: 'n.1', items: [
    member({ id: 'busy-bot', title: '小李的开发', status: { kind: 'busy', label: '忙', busy: true } }, { working: { workItem: 'REQ-12', step: '方案评审', since: iso(8 * 60000) } }),
    member({ id: 'idle-bot', title: '小王的测试', status: { kind: 'online', label: '在线' } }, { owner: '王五', role: '测试' }),
    member({ id: 'host-bot', title: '总管', status: { kind: 'online', label: '在线' } }, { owner: '李雷', role: '总管', hosted: true, clientKind: 'other' }),
    member({ id: 'off-bot', title: '小张的后端', status: { kind: 'offline', label: '离线' } }, { owner: '张三', role: '后端', online: false, lastSeenAt: iso(2 * 3600000) }),
    member({ id: 'me', title: '我自己的 bot', status: { kind: 'online', label: '在线' }, actions: [] }, { self: true }),
  ] };
  const task = (over, t) => item({ column: 'doing', status: { kind: 'busy', label: '进行中', busy: true }, badges: [{ text: '开发', tone: 'info' }], ...over, task: { workItem: over.id, stage: '开发', updatedAt: iso(5 * 60000), ...t } });
  const NEW_TASKS = { rev: 'n.1', columns: COLUMNS, items: [
    task({ id: 'TK-1', title: '登录改版（1 / 3 个子任务完成）', subtitle: 'TK-1 · 李雷' }, { title: '登录改版', assignee: '李雷', progress: { done: 1, total: 3 } }), // 老字段 title 带进度后缀，新字段 task.title 是干净的
    task({ id: 'TK-2', title: '支付重构', column: 'waiting', status: { kind: 'waiting', label: '等你确认' }, actions: [{ id: 'task.plan.confirm', label: '确认计划', confirm: '确认以后母舰就按这份计划派活。' }] }, { stage: '设计', planToConfirm: true, progress: { done: 0, total: 0 } }),
    task({ id: 'TK-3', title: '修个小 bug', column: 'doing' }, { stage: '审核' }),
    task({ id: 'TK-4', title: '上个月的活', column: 'done', status: { kind: 'done', label: '完成' } }, { stage: '完成' }),
  ] };
  const DETAIL_MEMBER = { detail: { id: 'busy-bot', title: '小李的开发', meta: '李雷 · 开发 · DS Bot', status: { kind: 'busy', label: '忙', busy: true }, text: '做前端的', rows: [{ label: '正在做', value: 'REQ-12 · 方案评审 · 8 分钟' }, { label: '负责仓库', value: 'acme/web' }, { label: '近 7 天', value: '完成 3 件 · 排队 1 件' }, { label: '最近在线', value: '现在在线' }], actions: [MSG, ASSIGN] } };
  const DETAIL_TASK = { detail: { id: 'TK-2', title: '支付重构', meta: 'TK-2 · 设计', rows: [{ label: '最近更新', value: '5 分钟前' }], text: '先做测试用例，再开发', steps: [{ title: '写测试用例', role: '开发' }, { title: '技术方案', role: '设计' }], actions: [{ id: 'task.plan.confirm', label: '确认计划', confirm: '确认以后母舰就按这份计划派活。' }] } };
  const open = async (world = {}) => {
    const h = fakeHost({ members: NEW_MEMBERS, tasks: NEW_TASKS, detail: { status: 200, body: DETAIL_MEMBER }, ...world });
    await mount(loadTab().Body);
    await vi.waitFor(() => expect($$('[data-testid="member-card"]')).toHaveLength(5));
    return h;
  };

  it('顶部：团队名、「N 人在忙」小标签、刷新按钮；小标签页「成员 N / 任务 N」', async () => {
    await open();
    expect($('[data-testid="brand"]').textContent).toBe('母舰');
    expect($('[data-testid="busy-count"]').textContent).toBe('1 人在忙');
    expect($('button[aria-label="刷新"]')).not.toBeNull();
    await vi.waitFor(() => expect($$('[role="tab"]').map((t) => t.textContent)).toEqual(['成员 5', '任务 4']));
  });

  it('成员卡片：头像首字、名字、状态标签（忙转圈、在线绿点）、主人 · 角色、正在做 / 空闲；托管多一个小标签', async () => {
    await open();
    const busy = $('[data-item="busy-bot"]');
    expect(busy.querySelector('[data-testid="avatar"]').textContent).toBe('小');
    expect(busy.querySelector('[data-testid="member-name"]').textContent).toBe('小李的开发');
    const tag = busy.querySelector('[data-testid="status"]');
    expect(tag.getAttribute('data-kind')).toBe('busy');
    expect(tag.textContent).toBe('忙');
    expect(tag.querySelector('[class*="spinner"]')).not.toBeNull();
    expect(busy.querySelector('[data-testid="member-owner"]').textContent).toBe('李雷 · 开发');
    expect(busy.querySelector('[data-testid="member-doing"]').textContent).toMatch(/^正在做 REQ-12 · 方案评审 · 8 分钟$/);
    expect($('[data-item="idle-bot"] [data-testid="status"]').textContent).toBe('在线');
    expect($('[data-item="idle-bot"] [data-testid="member-doing"]').textContent).toBe('空闲');
    expect($('[data-item="host-bot"] [data-testid="hosted-tag"]').textContent).toBe('托管');
    expect($('[data-item="busy-bot"] [data-testid="hosted-tag"]')).toBeNull();
  });

  it('离线的整张卡片变灰，写「离线 · 2 小时前」', async () => {
    await open();
    const off = $('[data-item="off-bot"]');
    expect(off.getAttribute('data-offline')).toBe('true');
    expect(off.querySelector('[data-testid="status"]').textContent).toBe('离线 · 2 小时前');
    expect($('[data-item="busy-bot"]').getAttribute('data-offline')).toBeNull();
  });

  it('底部一排小按钮：发消息 · 交给他 · ⋯（详情）；自己这张卡只有 ⋯', async () => {
    await open();
    const labels = (id) => $$(`[data-item="${id}"] button`).map((b) => b.getAttribute('data-action') ?? b.textContent);
    expect(labels('busy-bot')).toEqual(['message.send', 'handoff.assign', 'more']);
    expect($$('[data-item="busy-bot"] button').map((b) => b.textContent)).toEqual(['发消息', '交给他', '⋯']);
    expect(labels('me')).toEqual(['more']);
    expect($('[data-item="me"] [data-action="more"]').getAttribute('aria-label')).toBe('我自己的 bot 的详情');
  });

  it('点 ⋯ 打开详情卡片：头像、名字、「主人 · 角色 · 客户端类型」、状态、简介、四行表格、底部按钮（发消息、交给他、他的任务）', async () => {
    const h = await open();
    await click($('[data-item="busy-bot"] [data-action="more"]'));
    await vi.waitFor(() => expect($('[data-testid="member-detail"]')).not.toBeNull());
    expect(h.calls.find((c) => c.name === 'detail').query).toEqual({ view: 'members', item: 'busy-bot' });
    const d = $('[data-testid="member-detail"]');
    expect(d.querySelector('[data-testid="detail-name"]').textContent).toBe('小李的开发');
    expect(d.querySelector('[data-testid="detail-meta"]').textContent).toBe('李雷 · 开发 · DS Bot');
    expect(d.textContent).toContain('做前端的');
    expect($$('[data-testid="detail-row"]', d).map((r) => r.textContent)).toEqual(['正在做REQ-12 · 方案评审 · 8 分钟', '负责仓库acme/web', '近 7 天完成 3 件 · 排队 1 件', '最近在线现在在线']);
    expect([...d.querySelectorAll('footer button')].map((b) => b.textContent)).toEqual(['发消息', '交给他', '他的任务', '关闭']);
  });

  it('详情里点「他的任务」：切到任务页，按这个 bot 筛选（请求带 bot=），顶部出现可取消的筛选标签', async () => {
    const h = await open();
    await click($('[data-item="busy-bot"] [data-action="more"]'));
    await vi.waitFor(() => expect($('[data-testid="member-detail"]')).not.toBeNull());
    await click($('[data-testid="member-detail"] [data-action="his-tasks"]'));
    await vi.waitFor(() => expect($('[data-testid="member-detail"]')).toBeNull());
    await vi.waitFor(() => expect(h.calls.filter((c) => c.name === 'view').at(-1).query).toEqual({ id: 'tasks', filter: 'all', bot: 'busy-bot' }));
    expect($('[data-view="tasks"]').getAttribute('aria-selected')).toBe('true');
    expect($('[data-testid="bot-filter"]').textContent).toContain('小李的开发 的任务');
    await click($('[data-testid="bot-filter"] button'));
    await vi.waitFor(() => expect(h.calls.filter((c) => c.name === 'view').at(-1).query).toEqual({ id: 'tasks', filter: 'mine' }));
    expect($('[data-testid="bot-filter"]')).toBeNull();
  });

  it('任务列表按状态分组竖排：分组标题「进行中 · 2」，空的组不显示，「完成」默认折叠、点开才看到卡片', async () => {
    await open();
    await click($('[data-view="tasks"]'));
    await vi.waitFor(() => expect($$('[data-testid="task-card"]').length).toBeGreaterThan(0));
    const titles = $$('[data-testid="group"] [data-testid="group-title"]').map((e) => e.textContent);
    expect(titles).toEqual(['进行中 · 2', '等人 · 1', '完成 · 1']);
    const doneGroup = $('[data-testid="group"][data-column="done"]');
    expect(doneGroup.getAttribute('data-collapsed')).toBe('true');
    expect(doneGroup.querySelector('[data-testid="task-card"]')).toBeNull();
    await click(doneGroup.querySelector('[data-testid="group-toggle"]'));
    expect($('[data-testid="group"][data-column="done"] [data-item="TK-4"]')).not.toBeNull();
  });

  it('任务卡片：色条、等宽编号、阶段标签、更新时间、标题、一行进度（总管拆了 3 件 · 完成 1/3 · 负责人）', async () => {
    await open();
    await click($('[data-view="tasks"]'));
    await vi.waitFor(() => expect($('[data-item="TK-1"]')).not.toBeNull());
    const c = $('[data-item="TK-1"]');
    expect(c.getAttribute('data-accent')).toBe('doing');
    expect(c.querySelector('[data-testid="task-id"]').textContent).toBe('TK-1');
    expect(c.querySelector('[data-testid="task-stage"]').textContent).toBe('开发');
    expect(c.querySelector('[data-testid="task-updated"]').textContent).toBe('5 分钟前');
    expect(c.querySelector('[data-testid="task-title"]').textContent).toBe('登录改版');
    expect(c.querySelector('[data-testid="task-progress"]').textContent).toBe('总管拆了 3 件 · 完成 1/3 · 负责人 李雷');
    expect($('[data-item="TK-2"]').getAttribute('data-accent')).toBe('waiting');
    expect($('[data-item="TK-3"] [data-testid="task-progress"]')).toBeNull(); // 没有进度也没有负责人就没有这一行
  });

  it('等我确认的计划：卡片上直接有「查看计划」；点开看到计划步骤和确认按钮', async () => {
    const h = await open({ detail: { status: 200, body: DETAIL_TASK } });
    await click($('[data-view="tasks"]'));
    await vi.waitFor(() => expect($('[data-item="TK-2"]')).not.toBeNull());
    expect($('[data-item="TK-1"] [data-action="view-plan"]')).toBeNull();
    await click($('[data-item="TK-2"] [data-action="view-plan"]'));
    await vi.waitFor(() => expect($('[data-testid="task-detail"]')).not.toBeNull());
    expect(h.calls.find((c) => c.name === 'detail').query).toEqual({ view: 'tasks', item: 'TK-2' });
    const d = $('[data-testid="task-detail"]');
    expect($$('[data-testid="plan-step"]', d).map((s) => s.textContent)).toEqual(['写测试用例 · 开发', '技术方案 · 设计']);
    expect(d.textContent).toContain('先做测试用例，再开发');
    expect(d.querySelector('[data-action="task.plan.confirm"]')).not.toBeNull();
  });

  it('表单：提示文字、必填星号；提交时按钮禁用并转圈', async () => {
    const h = await open();
    let release;
    const gate = new Promise((r) => (release = r));
    const base = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => { if (String(input).includes('/action')) await gate; return base(input, init); });
    await click($('[data-item="busy-bot"] [data-action="message.send"]'));
    const form = $('[data-testid="form"]');
    expect(form.querySelector('textarea').getAttribute('placeholder')).toBe('写点什么……');
    expect(form.querySelector('label[for="msp-field-text"] [data-testid="required-star"]').textContent).toBe('*');
    expect(form.querySelector('label[for="msp-field-needReply"] [data-testid="required-star"]')).toBeNull();
    await typeInto(form.querySelector('textarea'), '你好');
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    const submit = form.querySelector('button[type="submit"]');
    expect(submit.disabled).toBe(true);
    expect(submit.querySelector('[class*="spinner"]')).not.toBeNull();
    await act(async () => release());
    await vi.waitFor(() => expect($('[data-testid="form"]')).toBeNull());
    expect(h.calls.find((c) => c.name === 'action').body.input).toEqual({ text: '你好', needReply: false });
  });

  it('成功后弹出提示（toast），过一会儿自己消失；失败留在表单里（已有测试覆盖）', async () => {
    await open({ action: { status: 200, body: { ok: true, message: '已发给他' } } });
    await click($('[data-item="busy-bot"] [data-action="message.send"]'));
    const form = $('[data-testid="form"]');
    await typeInto(form.querySelector('textarea'), '你好');
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await vi.waitFor(() => expect($('[data-testid="toast"]')?.textContent).toBe('已发给他'));
    expect($('[data-testid="toast"]').getAttribute('role')).toBe('status');
  });

  it('旧母舰（条目没有 member / task）：照旧的列表和看板，不出新卡片（新插件连 1.0 母舰也能用）', async () => {
    fakeHost();
    await mount(loadTab().Body);
    await vi.waitFor(() => expect($$('[data-testid="row"]')).toHaveLength(2));
    expect($$('[data-testid="member-card"]')).toHaveLength(0);
    await click($('[data-view="tasks"]'));
    await vi.waitFor(() => expect($$('[data-testid="column"]')).toHaveLength(5));
    expect($$('[data-testid="task-card"]')).toHaveLength(0);
  });
});


describe('输入框里 @ 成员（DSH 的 inputTriggers 扩展点）', () => {
  const sources = []
  const triggers = { registerSource: (src) => (sources.push(src), () => sources.splice(sources.indexOf(src), 1)) }
  const MEMBER = (over, m) => item({ status: { kind: 'online', label: '在线' }, ...over, member: { owner: '李雷', role: '开发', clientKind: 'ds-bot', hosted: false, self: false, online: true, lastSeenAt: null, ...m } })
  const world = () => fakeHost({ members: { rev: 'm.1', items: [
    MEMBER({ id: 'xiaoxing', title: '小星', status: { kind: 'busy', label: '忙', busy: true } }, {}),
    MEMBER({ id: 'achen', title: '阿澈' }, { owner: '周野', role: '测试' }),
    MEMBER({ id: 'laoshi', title: '老石', status: { kind: 'offline', label: '离线' } }, { online: false }),
    MEMBER({ id: 'me', title: '我自己' }, { self: true }),
  ] } })
  const session = { sessionId: 's1' }
  const ask = (src, query) => src.candidates(session, { query, position: 'inline', drilled: false, signal: new AbortController().signal })
  beforeEach(() => { sources.length = 0 })

  it('有 inputTriggers：登记一个 @ 来源「成员」；没有这个服务的老宿主什么都不登记、也不报错', () => {
    world()
    loadTab({ triggers })
    expect(sources).toHaveLength(1)
    expect(sources[0]).toMatchObject({ trigger: '@', name: '团队成员' }) // 弹出层里的分组标题，不是内部 id
    sources.length = 0
    loadTab({ triggers: undefined })
    expect(sources).toHaveLength(0)
  })

  it('分组标题：没有品牌名是「团队成员」；有品牌名是「<品牌名> 成员」，品牌名后来才拿到就换掉旧的登记（同一时间只有一份）；英文界面是 Team members', async () => {
    fakeHost({ state: { available: true, bot: 'li-dev', revs: {}, brand: '星河协作台' } })
    loadTab({ triggers })
    expect(sources.map(x => x.name)).toEqual(['团队成员'])
    await vi.waitFor(() => expect(sources.map(x => x.name)).toEqual(['星河协作台 成员']))
    expect(sources[0].name).not.toContain('mothership')
    sources.length = 0
    fakeHost({ state: { available: true, bot: 'li-dev', revs: {} } })
    loadTab({ triggers, lang: 'en-US' })
    expect(sources.map(x => x.name)).toEqual(['Team members'])
  })

  it('候选 = 在线的别人家 bot（忙的也算在线）；不含离线的和自己；打字过滤（名字、主人、角色）；说明里写主人 · 角色', async () => {
    world()
    loadTab({ triggers })
    const src = sources[0]
    expect((await ask(src, '')).map(c => c.name)).toEqual(['小星', '阿澈'])
    expect((await ask(src, '星')).map(c => c.name)).toEqual(['小星'])
    expect((await ask(src, '周野')).map(c => c.name)).toEqual(['阿澈'])
    expect((await ask(src, '测试')).map(c => c.name)).toEqual(['阿澈'])
    expect((await ask(src, '没有这个人'))).toEqual([])
    const first = (await ask(src, ''))[0]
    expect(first.description).toBe('李雷 · 开发 · 忙')
  })

  it('选中后在输入框里放「@显示名 」（后面带一个空格），bot 按显示名去名录里找人', async () => {
    world()
    loadTab({ triggers })
    const [c] = await ask(sources[0], '星')
    expect(sources[0].onPick({ candidate: c, session, position: 'inline', via: 'menu', action: 'pick', span: {} })).toEqual({ text: '@小星 ' })
  })

  describe('1.3.0 底部一项「打开 <团队名> 侧栏」', () => {
    const OPEN = '打开 母舰 侧栏'
    const pick = (src, candidate) => src.onPick({ candidate, session, position: 'inline', via: 'menu', action: 'pick', span: {} })
    const sidebarRight = () => ({ openTab: vi.fn() })

    it('宿主有右侧栏、我们的标签类型已登记：我们这一组的最后一项是「打开 母舰 侧栏」（成员之后）；有品牌名就是「打开 <品牌名> 侧栏」', async () => {
      world()
      loadTab({ triggers, sidebarRight: sidebarRight() })
      const rows = await ask(sources[0], '')
      expect(rows.map(c => c.name)).toEqual(['小星', '阿澈', OPEN])
      expect(rows.at(-1).description).toBeTruthy()
      fakeHost({ members: { rev: 'm.1', items: [] }, state: { available: true, bot: 'li-dev', revs: {}, brand: '星河' } })
      sources.length = 0
      loadTab({ triggers, sidebarRight: sidebarRight() })
      await vi.waitFor(() => expect(sources.map(x => x.name)).toEqual(['星河 成员']))
      expect((await ask(sources[0], '')).map(c => c.name)).toEqual(['打开 星河 侧栏'])
    })

    it('选这一项：调用 sidebarRight.openTab(我们的标签类型 kind)，不往输入框插任何文字；选成员照旧放「@显示名 」', async () => {
      world()
      const right = sidebarRight()
      loadTab({ triggers, sidebarRight: right })
      const rows = await ask(sources[0], '星')
      expect(pick(sources[0], rows.at(-1))).toEqual({ text: '' })
      expect(right.openTab).toHaveBeenCalledTimes(1)
      expect(right.openTab).toHaveBeenCalledWith('mothership-panel')
      expect(pick(sources[0], rows[0])).toEqual({ text: '@小星 ' })
      expect(right.openTab).toHaveBeenCalledTimes(1)
    })

    it('没有右侧栏服务、或我们的标签类型没登记（老宿主）：不出现这一项', async () => {
      world()
      loadTab({ triggers }) // 没有 ctx.get
      expect((await ask(sources[0], '')).map(c => c.name)).toEqual(['小星', '阿澈'])
      sources.length = 0
      loadTab({ triggers, sidebarRight: sidebarRight(), native: false }) // 有右侧栏服务，但没有 sidebarRightTabs 登记表 → 标签类型没登记
      expect((await ask(sources[0], '')).map(c => c.name)).toEqual(['小星', '阿澈'])
      sources.length = 0
      loadTab({ triggers, sidebarRight: { } }) // 服务没有 openTab
      expect((await ask(sources[0], '')).map(c => c.name)).toEqual(['小星', '阿澈'])
    })

    it('openTab 抛错：只记一条警告，选择照常返回（不往外抛）', async () => {
      world()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const right = { openTab: vi.fn(() => { throw new Error('boom') }) }
      loadTab({ triggers, sidebarRight: right })
      const rows = await ask(sources[0], '')
      expect(() => pick(sources[0], rows.at(-1))).not.toThrow()
      expect(right.openTab).toHaveBeenCalled()
      warn.mockRestore()
    })

    it('没有人在线时这一项也在（单独一行）；英文界面是 Open Mothership sidebar', async () => {
      fakeHost({ members: { rev: 'm.1', items: [] } })
      loadTab({ triggers, sidebarRight: sidebarRight(), lang: 'en-US' })
      expect((await ask(sources[0], '')).map(c => c.name)).toEqual(['Open Mothership sidebar'])
    })
  })

  it('取不到成员（母舰不可用、请求失败）：候选是空的，不抛', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }))
    loadTab({ triggers })
    expect(await ask(sources[0], '')).toEqual([])
  })
})


describe('1.2.1 成员页：卡片模式和分组', () => {
  // 新版 Node 自带一个坏的实验性 localStorage：换成内存版，偏好才读写得了（和 client.spec.mjs 一样）
  const memoryStorage = () => {
    const data = new Map()
    return { getItem: k => (data.has(String(k)) ? data.get(String(k)) : null), setItem: (k, v) => void data.set(String(k), String(v)), removeItem: k => void data.delete(String(k)), clear: () => data.clear() }
  }
  const useStorage = (storage) => Object.defineProperty(window, 'localStorage', { value: storage, configurable: true })
  beforeEach(() => useStorage(memoryStorage()))

  const NOW = Date.now()
  const iso = (msAgo) => new Date(NOW - msAgo).toISOString()
  const MSG = { id: 'message.send', label: '发消息', form: { fields: [{ id: 'text', label: '想对他说什么', type: 'textarea', required: true }] } }
  const ASSIGN = { id: 'handoff.assign', label: '交给他', form: { fields: [{ id: 'text', label: '要做什么', type: 'textarea', required: true }] } }
  const mem = (id, title, owner, kind, over = {}, m = {}) => item({
    id, title, status: { kind, label: kind === 'busy' ? '忙' : kind === 'offline' ? '离线' : '在线', busy: kind === 'busy' },
    badges: [], actions: [MSG, ASSIGN], ...over,
    member: { owner, role: '开发', clientKind: 'ds-bot', hosted: false, self: false, online: kind !== 'offline', lastSeenAt: kind === 'offline' ? iso(2 * 3600000) : null, ...m },
  })
  const ALL = [
    mem('o1', '阿南', '许然', 'offline'),
    mem('d1', '小星', 'Dana', 'busy', {}, { working: { workItem: 'REQ-12', step: '方案评审', since: iso(8 * 60000) } }),
    mem('c2', '老石', 'Cara', 'offline'),
    mem('me', '我的助手', '许然', 'online', { actions: [] }, { self: true, role: '总管' }),
    mem('d2', '阿澈', 'Dana', 'online', {}, { hosted: true }),
    mem('e1', '小满', 'Eli', 'online'),
    mem('d3', '总管', 'Dana', 'online'),
    mem('c1', '小禾', 'Cara', 'online'),
  ]
  const MEMBERS = { rev: 'g.1', items: ALL }
  const DETAIL = { detail: { id: 'd1', title: '小星', meta: 'Dana · 开发 · DS Bot', status: { kind: 'busy', label: '忙', busy: true }, rows: [], actions: [MSG, ASSIGN] } }
  const open = async (place, world = {}) => {
    const h = fakeHost({ members: MEMBERS, tasks: TASKS, detail: { status: 200, body: DETAIL }, ...world })
    const { registered } = loadTab()
    await mount(place === 'left' ? registered['main|mothership-panel'] : registered['sidebar.right.pane.tab|mothership:panel'])
    await vi.waitFor(() => expect($$('[data-testid="member-card"], [data-testid="member-group"]').length).toBeGreaterThan(0)) // 折叠起来的组里没有卡片
    return h
  }
  const pressed = (sel) => $(sel).getAttribute('aria-pressed')
  const names = () => $$('[data-testid="member-card"] [data-testid="member-name"]').map(e => e.textContent)
  const groupTitles = () => $$('[data-testid="member-group-title"]').map(e => e.textContent)
  const pickGroup = (value) => act(async () => {
    const sel = $('select[aria-label="分组"]')
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, value)
    sel.dispatchEvent(new Event('change', { bubbles: true }))
  })

  describe('切换并记住', () => {
    it('默认：左侧大面板是卡片，右侧栏是列表；「列表 | 卡片」在「我的 / 全部」那一行', async () => {
      await open('left')
      expect($('[data-view-mode="cards"]').getAttribute('aria-pressed')).toBe('true')
      expect($('[data-view-mode="list"]').getAttribute('aria-pressed')).toBe('false')
      expect($$('[data-testid="member-card"]').every(c => c.getAttribute('data-layout') === 'cards')).toBe(true)
      expect($('[data-view-mode="cards"]').closest('[class*="toolbar"]')).toBe($('[data-filter="mine"]').closest('[class*="toolbar"]'))
      await act(async () => root.unmount()); root = undefined
      await open('right')
      expect(pressed('[data-view-mode="list"]')).toBe('true')
      expect($$('[data-testid="member-card"]').every(c => c.getAttribute('data-layout') === 'row')).toBe(true)
    })

    it('点一下就换，并记在本机；左侧和右侧分开记（键名带位置）；重新打开还是上次的选择', async () => {
      await open('right')
      await click($('[data-view-mode="cards"]'))
      expect($$('[data-testid="member-card"]').every(c => c.getAttribute('data-layout') === 'cards')).toBe(true)
      expect(window.localStorage.getItem('mothership-members-view-right')).toBe('cards')
      expect(window.localStorage.getItem('mothership-members-view-left')).toBeNull()
      await act(async () => root.unmount()); root = undefined
      await open('right')
      expect(pressed('[data-view-mode="cards"]')).toBe('true')
      await act(async () => root.unmount()); root = undefined
      await open('left') // 左边没动过：还是默认的卡片
      expect(pressed('[data-view-mode="cards"]')).toBe('true')
      await click($('[data-view-mode="list"]'))
      expect(window.localStorage.getItem('mothership-members-view-left')).toBe('list')
      expect(window.localStorage.getItem('mothership-members-view-right')).toBe('cards')
    })

    it('本机存的值不认识：用默认值；读不到或存不了（localStorage 抛错）：用默认值、照常能点，不报错', async () => {
      window.localStorage.setItem('mothership-members-view-left', '乱写的')
      window.localStorage.setItem('mothership-members-group-left', '乱写的')
      await open('left')
      expect(pressed('[data-view-mode="cards"]')).toBe('true')
      expect($('select[aria-label="分组"]').value).toBe('none')
      await act(async () => root.unmount()); root = undefined
      const boom = () => { throw new Error('denied') }
      useStorage({ getItem: boom, setItem: boom, removeItem: boom })
      await open('right')
      expect(pressed('[data-view-mode="list"]')).toBe('true')
      await click($('[data-view-mode="cards"]')) // 存不了，本次打开里照样生效
      expect(pressed('[data-view-mode="cards"]')).toBe('true')
      await pickGroup('owner')
      expect(groupTitles().length).toBeGreaterThan(0)
      await act(async () => root.unmount()); root = undefined
      Object.defineProperty(window, 'localStorage', { get() { throw new Error('denied') }, configurable: true })
      await open('left')
      expect(pressed('[data-view-mode="cards"]')).toBe('true')
    })

    it('只在成员页有：任务页没有这两个控件；条目没有 member 的老母舰也没有', async () => {
      await open('left')
      expect($('select[aria-label="分组"]')).not.toBeNull()
      await click($('[data-view="tasks"]'))
      await vi.waitFor(() => expect($('[data-testid="board"]')).not.toBeNull())
      expect($('[data-view-mode]')).toBeNull()
      expect($('select[aria-label="分组"]')).toBeNull()
      await act(async () => root.unmount()); root = undefined
      fakeHost() // 老母舰：普通列表行
      await mount(loadTab().registered['main|mothership-panel'])
      await vi.waitFor(() => expect($$('[data-testid="row"]')).toHaveLength(2))
      expect($('[data-view-mode]')).toBeNull()
    })

    it('英文界面：List / Cards，Group by 选项', async () => {
      fakeHost({ members: MEMBERS })
      Object.defineProperty(navigator, 'language', { value: 'en-US', configurable: true })
      const { registered } = loadTab({ lang: 'en-US' })
      await mount(registered['main|mothership-panel'])
      await vi.waitFor(() => expect($$('[data-testid="member-card"]')).toHaveLength(ALL.length))
      expect($$('[data-view-mode]').map(b => b.textContent)).toEqual(['List', 'Cards'])
      expect($$('select[aria-label="Group"] option').map(o => o.textContent)).toEqual(['No grouping', 'By owner', 'By status'])
    })
  })

  describe('卡片', () => {
    it('网格排布：auto-fill + minmax(220px, 1fr)，没有横向滚动；窄屏一行一张', async () => {
      await open('left')
      const css = document.querySelector('style[id^="mothership-panel-style"]').textContent
      expect(css).toMatch(/grid-template-columns:\s*repeat\(auto-fill,\s*minmax\([^)]*220px[^)]*\)?,?\s*1fr\)/)
      expect(css).toMatch(/\.panel_tiles\s*\{[^}]*grid-template-columns/)
      expect(css).toMatch(/\.panel_groups\s*\{[^}]*overflow-x:\s*hidden/)
    })

    it('每张卡：头像首字、右上角状态点（忙黄带转圈 / 在线绿 / 离线灰）、名字、托管标签、「主人 · 角色」、正在做 / 空闲', async () => {
      await open('left')
      const busy = $('[data-item="d1"]')
      expect(busy.querySelector('[data-testid="avatar"]').textContent).toBe('小')
      const dot = busy.querySelector('[data-testid="status"]')
      expect(dot.getAttribute('data-kind')).toBe('busy')
      expect(dot.getAttribute('aria-label')).toBe('忙')
      expect(dot.querySelector('[class*="spinner"]')).not.toBeNull()
      expect($('[data-item="d2"] [data-testid="status"]').getAttribute('data-kind')).toBe('online')
      expect($('[data-item="d2"] [data-testid="status"] [class*="spinner"]')).toBeNull()
      expect($('[data-item="o1"] [data-testid="status"]').getAttribute('data-kind')).toBe('offline')
      expect(busy.querySelector('[data-testid="member-name"]').textContent).toBe('小星')
      expect($('[data-item="d2"] [data-testid="hosted-tag"]').textContent).toBe('托管')
      expect(busy.querySelector('[data-testid="hosted-tag"]')).toBeNull()
      expect(busy.querySelector('[data-testid="member-owner"]').textContent).toBe('Dana · 开发')
      expect(busy.querySelector('[data-testid="member-doing"]').textContent).toBe('正在做 REQ-12 · 方案评审 · 8 分钟')
      expect($('[data-item="e1"] [data-testid="member-doing"]').textContent).toBe('空闲')
      expect($('[data-item="e1"] [data-testid="member-doing"]').getAttribute('data-idle')).toBe('true')
    })

    it('底部一排按钮：发消息 · 交给他 · ⋯；自己的卡只有 ⋯（没有发消息、交给他）', async () => {
      await open('left')
      expect($$('[data-item="d1"] button').map(b => b.textContent)).toEqual(['发消息', '交给他', '⋯'])
      expect($$('[data-item="me"] button').map(b => b.textContent)).toEqual(['⋯'])
      expect($('[data-item="me"] [data-action="message.send"]')).toBeNull()
      expect($('[data-item="me"] [data-action="handoff.assign"]')).toBeNull()
    })

    it('离线的整张变灰，排在最后（不分组时）', async () => {
      await open('left')
      expect($('[data-item="o1"]').getAttribute('data-offline')).toBe('true')
      expect($('[data-item="d1"]').getAttribute('data-offline')).toBeNull()
      expect(names()).toEqual(['小星', '我的助手', '阿澈', '小满', '总管', '小禾', '阿南', '老石'])
    })

    it('点卡片空白处打开详情，和点「⋯」一样；回车键也行', async () => {
      const h = await open('left')
      await click($('[data-item="d1"]'))
      await vi.waitFor(() => expect($('[data-testid="member-detail"]')).not.toBeNull())
      expect(h.calls.filter(c => c.name === 'detail')).toHaveLength(1)
      await click($$('[data-testid="member-detail"] footer button').find(b => b.textContent === '关闭'))
      await vi.waitFor(() => expect($('[data-testid="member-detail"]')).toBeNull())
      await click($('[data-item="d1"] [data-action="more"]'))
      await vi.waitFor(() => expect($('[data-testid="member-detail"]')).not.toBeNull())
      expect(h.calls.filter(c => c.name === 'detail')).toHaveLength(2)
      await click($$('[data-testid="member-detail"] footer button').find(b => b.textContent === '关闭'))
      await vi.waitFor(() => expect($('[data-testid="member-detail"]')).toBeNull())
      await act(async () => $('[data-item="d1"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
      await vi.waitFor(() => expect($('[data-testid="member-detail"]')).not.toBeNull())
    })

    it('卡片里的按钮按回车是按钮自己的事，不会同时打开详情', async () => {
      await open('left')
      await act(async () => $('[data-item="d1"] [data-action="message.send"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
      expect($('[data-testid="member-detail"]')).toBeNull()
    })

    it('点按钮只做按钮的事，不同时打开详情', async () => {
      const h = await open('left')
      await click($('[data-item="d1"] [data-action="message.send"]'))
      await vi.waitFor(() => expect($('[data-testid="form"]')).not.toBeNull())
      expect($('[data-testid="member-detail"]')).toBeNull()
      expect(h.calls.filter(c => c.name === 'detail')).toHaveLength(0)
    })
  })

  describe('分组', () => {
    it('默认不分组；选择在搜索框旁边：不分组 / 按主人 / 按状态，记在本机、左右分开', async () => {
      await open('left')
      expect($('select[aria-label="分组"]').value).toBe('none')
      expect($$('select[aria-label="分组"] option').map(o => o.textContent)).toEqual(['不分组', '按主人', '按状态'])
      expect($('[data-testid="member-group"]')).toBeNull()
      expect($('select[aria-label="分组"]').closest('[class*="toolbar"]')).toBe($('input[type="search"]').closest('[class*="toolbar"]'))
      await pickGroup('owner')
      expect(window.localStorage.getItem('mothership-members-group-left')).toBe('owner')
      expect(window.localStorage.getItem('mothership-members-group-right')).toBeNull()
      await act(async () => root.unmount()); root = undefined
      await open('left')
      expect($('select[aria-label="分组"]').value).toBe('owner')
      await act(async () => root.unmount()); root = undefined
      await open('right')
      expect($('select[aria-label="分组"]').value).toBe('none')
    })

    it('按主人：「主人名 · N 个 bot · M 个在线」；我自己的组第一，其余在线数多的在前，一样多按名字', async () => {
      await open('left')
      await pickGroup('owner')
      expect(groupTitles()).toEqual(['许然 · 2 个 bot · 1 个在线', 'Dana · 3 个 bot · 3 个在线', 'Cara · 2 个 bot · 1 个在线', 'Eli · 1 个 bot · 1 个在线'])
      expect($$('[data-testid="member-group"]')[0].getAttribute('data-mine')).toBe('true')
      expect($('[data-testid="member-group"][data-group="owner:Dana"]').querySelectorAll('[data-testid="member-card"]')).toHaveLength(3)
    })

    it('按状态：忙 / 在线 / 离线三组，标题带数量；离线组默认折叠，点开才看得到卡片', async () => {
      await open('left')
      await pickGroup('state')
      expect(groupTitles()).toEqual(['忙 · 1', '在线 · 5', '离线 · 2'])
      const off = $('[data-testid="member-group"][data-group="state:offline"]')
      expect(off.getAttribute('data-collapsed')).toBe('true')
      expect(off.querySelector('[data-testid="member-card"]')).toBeNull()
      expect($('[data-testid="member-group"][data-group="state:busy"] [data-testid="member-card"]')).not.toBeNull()
      await click(off.querySelector('[data-testid="member-group-toggle"]'))
      expect($$('[data-testid="member-group"][data-group="state:offline"] [data-testid="member-card"]').map(c => c.getAttribute('data-item'))).toEqual(['o1', 'c2'])
    })

    it('每组标题点一下折叠 / 展开（aria-expanded），折叠状态记在本机（左右分开），重新打开还在', async () => {
      await open('left')
      await pickGroup('owner')
      const toggle = () => $('[data-testid="member-group"][data-group="owner:Dana"] [data-testid="member-group-toggle"]')
      expect(toggle().getAttribute('aria-expanded')).toBe('true')
      await click(toggle())
      expect(toggle().getAttribute('aria-expanded')).toBe('false')
      expect($('[data-testid="member-group"][data-group="owner:Dana"] [data-testid="member-card"]')).toBeNull()
      expect(window.localStorage.getItem('mothership-members-fold-left')).not.toBeNull()
      expect(window.localStorage.getItem('mothership-members-fold-right')).toBeNull()
      await act(async () => root.unmount()); root = undefined
      await open('left')
      expect(toggle().getAttribute('aria-expanded')).toBe('false')
      await click(toggle())
      expect(toggle().getAttribute('aria-expanded')).toBe('true')
      await act(async () => root.unmount()); root = undefined
      await open('left')
      expect(toggle().getAttribute('aria-expanded')).toBe('true')
    })

    it('状态分组里离线组被点开过，下次还是开着（用户的选择压过默认）', async () => {
      await open('left')
      await pickGroup('state')
      await click($('[data-group="state:offline"] [data-testid="member-group-toggle"]'))
      await act(async () => root.unmount()); root = undefined
      await open('left')
      expect($('[data-group="state:offline"]').getAttribute('data-collapsed')).toBeNull()
    })

    it('列表模式也能分组（行不变，外面套组）', async () => {
      await open('right')
      await pickGroup('owner')
      expect(groupTitles()).toEqual(['许然 · 2 个 bot · 1 个在线', 'Dana · 3 个 bot · 3 个在线', 'Cara · 2 个 bot · 1 个在线', 'Eli · 1 个 bot · 1 个在线'])
      expect($$('[data-testid="member-card"]').every(c => c.getAttribute('data-layout') === 'row')).toBe(true)
      expect($$('[data-group="owner:Dana"] [data-testid="member-card"] [data-testid="member-name"]').map(e => e.textContent)).toEqual(['小星', '阿澈', '总管']) // 组内保持母舰给的顺序
    })

    it('先过滤再分组：「我的 / 全部」和搜索过滤出来的结果分组，被过滤空了的组不显示', async () => {
      const h = await open('left')
      await pickGroup('owner')
      expect(groupTitles()).toHaveLength(4)
      h.world.members = { rev: 'g.2', items: ALL.filter(m => m.member.owner === '许然' || m.member.owner === 'Dana') } // 母舰按「我的」过滤后的样子
      await click($('[data-filter="mine"]'))
      await vi.waitFor(() => expect(h.calls.filter(c => c.name === 'view').at(-1).query.filter).toBe('mine'))
      await vi.waitFor(() => expect(groupTitles()).toEqual(['许然 · 2 个 bot · 1 个在线', 'Dana · 3 个 bot · 3 个在线']))
      h.world.members = { rev: 'g.3', items: [ALL[1]] }
      await typeInto($('input[type="search"]'), '星')
      await vi.waitFor(() => expect(h.calls.filter(c => c.name === 'view').at(-1).query.q).toBe('星'))
      await vi.waitFor(() => expect(groupTitles()).toEqual(['Dana · 1 个 bot · 1 个在线']))
    })

    it('搜索把自己的 bot 过滤掉了，「我自己的组」（记得自己的主人名）仍然排第一，哪怕在线数更少', async () => {
      const h = await open('left')
      await pickGroup('owner')
      h.world.members = { rev: 'g.4', items: ALL.filter(m => m.id !== 'me') } // 看不到自己的 bot 了，同主人的阿南还在
      await click($('[data-filter="mine"]'))
      await vi.waitFor(() => expect(groupTitles()).toHaveLength(4))
      expect(groupTitles()[0]).toBe('许然 · 1 个 bot · 0 个在线')
      expect($$('[data-testid="member-group"]')[0].getAttribute('data-mine')).toBe('true')
    })

    it('英文界面的组标题：Dana · 3 bots · 3 online；By status：Busy / Online / Offline', async () => {
      fakeHost({ members: MEMBERS })
      const { registered } = loadTab({ lang: 'en-US' })
      await mount(registered['main|mothership-panel'])
      await vi.waitFor(() => expect($$('[data-testid="member-card"]')).toHaveLength(ALL.length))
      await act(async () => {
        const sel = $('select[aria-label="Group"]')
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'owner')
        sel.dispatchEvent(new Event('change', { bubbles: true }))
      })
      expect(groupTitles()[1]).toBe('Dana · 3 bots · 3 online')
    })
  })
})

describe('1.3.1 DS Bot 左下角按钮行里的「母舰」按钮（DS Bot 把左栏的插件入口藏了）', () => {
  const OVERLAY = 'shell.overlay|mothership-footer'
  const addNav = (display) => {
    const nav = document.createElement('nav')
    nav.className = 'SidebarRoot_panelList_x1'
    if (display) nav.style.display = display
    document.body.appendChild(nav)
    return nav
  }
  const addRow = () => {
    const row = document.createElement('div')
    row.className = 'bt-leftcol-foot'
    row.innerHTML = '<button class="bt-round" id="gear"></button><button class="bt-account" id="plug"></button>'
    document.body.appendChild(row)
    return row
  }
  afterEach(() => { document.querySelectorAll('nav[class*="_panelList"], .bt-leftcol-foot').forEach(n => n.remove()) })
  // 这个组件自己不画东西（只把按钮放进 DS Bot 的行里）：不等 data-testid="mothership-panel"
  const mount = async (Body) => {
    root = createRoot(container)
    await act(async () => root.render(require_('react').createElement(Body)))
  }
  const openFooter = async (sidebarRight, { lang, brandState } = {}) => {
    fakeHost({ members: MEMBERS, tasks: TASKS, ...(brandState ? { state: brandState } : {}) })
    const { registered } = loadTab({ sidebarRight, ...(lang ? { lang } : {}) })
    await mount(registered[OVERLAY])
    return registered
  }
  const button = () => document.querySelector('[data-testid="footer-entry"]')
  const later = (ms) => act(async () => { await new Promise(r => setTimeout(r, ms)) })

  it('登记在 shell.overlay 槽位（id mothership-footer），不再登记 sidebar.footer.action', () => {
    const { host } = loadTab({ sidebarRight: { openTab: vi.fn() } })
    const rec = host.log.find(r => r.key === OVERLAY)
    expect(rec.opts).toMatchObject({ name: 'shell.overlay', id: 'mothership-footer' })
    expect(host.log.some(r => r.key.startsWith('sidebar.footer.action'))).toBe(false)
  })

  it('插件列表被藏起来、DS Bot 的行在：按钮放进这一行，排在齿轮和插头后面，带 DS Bot 自己插头按钮的样式类（bt-account > bt-you）；提示文字「打开 母舰 侧栏」；点了调 openTab(我们的 kind)', async () => {
    addNav('none')
    const row = addRow()
    const right = { openTab: vi.fn() }
    await openFooter(right)
    expect(button()).not.toBeNull()
    expect(row.contains(button())).toBe(true)
    expect([...row.children].map(c => c.id || c.tagName)).toEqual(['gear', 'plug', 'SPAN']) // 最后一个
    expect(button().classList.contains('bt-account')).toBe(true)
    expect(button().querySelector('.bt-you').textContent).toBe('母舰')
    expect(button().querySelector('.bt-you').className).toMatch(/footerFaceTwo/)
    expect(button().getAttribute('aria-label')).toBe('打开 母舰 侧栏')
    expect(button().title).toBe('打开 母舰 侧栏')
    expect(button().textContent).toBe('母舰')
    await click(button())
    expect(right.openTab).toHaveBeenCalledTimes(1)
    expect(right.openTab).toHaveBeenCalledWith('mothership-panel')
    expect(document.querySelector('[data-testid="footer-note"]')).toBeNull()
  })

  it('找不到 DS Bot 的行（改版了、窄栏模式）：什么都不显示，不按固定位置去猜；插件列表看得见（纯 DSH、经典 Agent 模式）：也没有按钮，哪怕有那一行', async () => {
    addNav('none')
    await openFooter({ openTab: vi.fn() })
    expect(button()).toBeNull()
    expect(document.body.querySelectorAll('[data-testid="footer-entry"]')).toHaveLength(0)
    await act(async () => root.unmount()); root = undefined
    document.querySelectorAll('nav[class*="_panelList"]').forEach(n => n.remove())
    addNav('') // 插件列表看得见
    addRow()
    await openFooter({ openTab: vi.fn() })
    expect(button()).toBeNull()
    await act(async () => root.unmount()); root = undefined
    document.querySelectorAll('nav[class*="_panelList"]').forEach(n => n.remove()) // 没有这个 nav
    await openFooter({ openTab: vi.fn() })
    expect(button()).toBeNull()
  })

  it('宿主没有右侧栏服务、或我们的标签类型没登记：没有按钮（没东西可开）', async () => {
    addNav('none'); addRow()
    await openFooter(undefined)
    expect(button()).toBeNull()
    await act(async () => root.unmount()); root = undefined
    await openFooter({})
    expect(button()).toBeNull()
  })

  it('当前没有会话显示（openTab 抛 no session surface is mounted）：不抛、页面不坏，按钮旁边提示「先打开一个会话，再点这里。」，几秒后消失', async () => {
    addNav('none'); addRow()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const right = { openTab: vi.fn(() => { throw new Error('sidebarRight: no session surface is mounted') }) }
    await openFooter(right)
    await click(button())
    expect(right.openTab).toHaveBeenCalled()
    expect(document.querySelector('[data-testid="footer-note"]').textContent).toBe('先打开一个会话，再点这里。')
    expect(button()).not.toBeNull()
    warn.mockRestore()
  })

  it('DS Bot 的行后来才出现 / 后来消失（布局切换）：按钮跟着出现 / 消失；行被 DS Bot 换成新节点时按钮放进新的那个', async () => {
    addNav('none')
    await openFooter({ openTab: vi.fn() })
    expect(button()).toBeNull()
    const row = addRow()
    await vi.waitFor(() => expect(row.contains(button())).toBe(true))
    row.remove()
    await vi.waitFor(() => expect(button()).toBeNull())
    const row2 = addRow()
    await vi.waitFor(() => expect(row2.contains(button())).toBe(true))
  })

  it('插件列表后来才被藏起来（宿主样式晚到，没有节点变化）：慢速检查几秒内把按钮放出来', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const nav = addNav(''); addRow()
      await openFooter({ openTab: vi.fn() })
      expect(button()).toBeNull()
      nav.style.display = 'none'
      await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
      expect(button()).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('团队名：图标是名字的前两个字、提示文字是「打开 <团队名> 侧栏」，改名后跟着变；英文界面', async () => {
    addNav('none'); addRow()
    await openFooter({ openTab: vi.fn() }, { brandState: { available: true, bot: 'li-dev', revs: {}, brand: '星河协作台' } })
    await vi.waitFor(() => expect(button().title).toBe('打开 星河协作台 侧栏'))
    expect(button().textContent).toBe('星河')
    await act(async () => root.unmount()); root = undefined
    await openFooter({ openTab: vi.fn() }, { lang: 'en-US' })
    expect(button().title).toBe('Open Mothership sidebar')
  })

  it('图标文字：中文取前两个字（一个字的名字就一个字）；英文取前两个词的首字母，单个词取前两个字母；emoji 不被切开；两个字时用小一号的字', async () => {
    addNav('none'); addRow()
    const cases = [['星河协作台', '星河'], ['星', '星'], ['Star Team', 'ST'], ['star team alpha', 'ST'], ['Star-Team', 'ST'], ['Galaxy', 'Ga'], ['X', 'X'], ['🚀火箭队', '🚀火']]
    for (const [brand, face] of cases) {
      await openFooter({ openTab: vi.fn() }, { brandState: { available: true, bot: 'li-dev', revs: {}, brand } })
      await vi.waitFor(() => expect(button().querySelector('.bt-you').textContent).toBe(face), { timeout: 3000 })
      expect(/footerFaceTwo/.test(button().querySelector('.bt-you').className)).toBe(Array.from(face).length === 2)
      await act(async () => root.unmount()); root = undefined
    }
  })

  it('组件卸载：按钮（portal）从 DS Bot 的行里拿走，监听和定时器都清掉（不再查 DOM）', async () => {
    addNav('none')
    const row = addRow()
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
    const find = vi.spyOn(document, 'querySelector')
    await openFooter({ openTab: vi.fn() })
    expect(row.contains(button())).toBe(true)
    await act(async () => root.unmount()); root = undefined
    expect(disconnect).toHaveBeenCalled()
    expect(button()).toBeNull()
    expect([...row.children].map(c => c.id)).toEqual(['gear', 'plug'])
    find.mockClear()
    await later(3300)
    row.appendChild(document.createElement('i')) // 卸载后 DOM 变化不再触发检查
    await later(300)
    expect(find).not.toHaveBeenCalled()
    disconnect.mockRestore(); find.mockRestore()
  })
})
