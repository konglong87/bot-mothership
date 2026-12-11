// @vitest-environment jsdom
// 右侧栏标签页：加载真正发布的 client.js（打包产物），用假的 Host 一半（fetch）驱动，看界面。
import { readFileSync } from 'node:fs'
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
    calls.push({ name, query: Object.fromEntries(u.searchParams), method: init.method ?? 'GET', body })
    let reply
    if (name === 'state') reply = { status: 200, body: world.state }
    else if (name === 'views') reply = { status: 200, body: { views: VIEWS } }
    else if (name === 'view') reply = { status: 200, body: world[u.searchParams.get('id')] }
    else if (name === 'action') reply = world.action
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
function makeCtx({ native }) {
  const registered = {}
  const types = []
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
        return () => {
          registered[key] = undefined
        }
      },
    },
    inject: (deps, cb) => cb({ get: name => (name === 'sidebarRightTabs' && native ? { register: def => (types.push(def), () => {}) } : undefined) }),
  }
  const open = () => { for (const e of entries) if (e.active && !e.dispose) e.dispose = e.make() }
  return { ctx, registered, types, open }
}

/** 加载 client.js 并 apply；返回登记结果和面板组件（原生右侧栏的标签页，或退回方案的主页面）。 */
function loadTab({ lang = 'zh-CN', native = true } = {}) {
  Object.defineProperty(navigator, 'language', { value: lang, configurable: true })
  let definition
  window.__ModuleLoader__ = { load: def => (definition = def) }
  new Function(source)()
  const plugin = definition.factory(id => require_(id))
  const host = makeCtx({ native })
  plugin.apply(host.ctx)
  host.open()
  const Body = host.registered['sidebar.right.pane.tab|mothership:panel'] ?? host.registered['main|mothership-panel']
  return { registered: host.registered, types: host.types, Body }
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
  it('有原生右侧栏：登记标签页类型（「母舰」标题和 guide 入口）、主体、标题；左侧栏入口和主页面仍然在（DS Bot 界面里找不到右侧栏入口）；老的「接入母舰」页面照旧', () => {
    const { registered, types } = loadTab()
    expect(types).toHaveLength(1)
    expect(types[0]).toMatchObject({ id: 'mothership:panel', kind: 'mothership-panel', priority: 'extension' })
    expect(types[0].title()).toBe('母舰')
    expect(types[0].guide[0].title()).toBe('母舰')
    expect(keysOf(registered)).toEqual(['main|mothership-connect', 'main|mothership-panel', 'sidebar.panellist|mothership-connect', 'sidebar.panellist|mothership-panel', 'sidebar.right.pane.tab.title|mothership:panel', 'sidebar.right.pane.tab|mothership:panel'])
  })

  it('没有原生右侧栏（老宿主）：退回到侧栏入口 + 主页面，不登记标签页，也不报错', () => {
    const { registered, types } = loadTab({ native: false })
    expect(types).toEqual([])
    expect(keysOf(registered)).toEqual(['main|mothership-connect', 'main|mothership-panel', 'sidebar.panellist|mothership-connect', 'sidebar.panellist|mothership-panel'])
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
    expect($$('[role="tab"]').map(t => t.textContent)).toEqual(['成员', '任务'])
  })

  it('打包出来的 client.js 和源码一致（忘了重新打包会在这里报）', async () => {
    const { execFileSync } = await import('node:child_process')
    expect(() => execFileSync('node', ['scripts/build-client.mjs', '--check'], { cwd: join(import.meta.dirname, '..'), stdio: 'pipe' })).not.toThrow()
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
    expect($$('[role="tab"]').map(t => t.textContent)).toEqual(['成员', '任务'])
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
