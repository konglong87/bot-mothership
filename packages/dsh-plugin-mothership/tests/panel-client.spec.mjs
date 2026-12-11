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
    else reply = { status: 404, body: {} }
    return { ok: reply.status < 400, status: reply.status, json: async () => reply.body }
  })
  return { calls, world }
}

/** 加载 client.js，用带原生右侧栏的假 ctx 起来，返回登记的标签页主体组件。 */
function loadTab({ lang = 'zh-CN' } = {}) {
  Object.defineProperty(navigator, 'language', { value: lang, configurable: true })
  let definition
  window.__ModuleLoader__ = { load: def => (definition = def) }
  new Function(source)()
  const plugin = definition.factory(id => require_(id))
  const makers = []
  const registered = {}
  const types = []
  const ctx = {
    slots: { inject: (name, make) => (makers.push(make), () => {}), register: (opts, component) => ((registered[`${opts.name}|${opts.key ?? opts.id}`] = component), () => {}) },
    inject: (deps, cb) => cb({ get: name => (name === 'sidebarRightTabs' ? { register: def => (types.push(def), () => {}) } : undefined) }),
  }
  plugin.apply(ctx)
  for (const make of makers) make()
  return { registered, types, Body: registered['sidebar.right.pane.tab|mothership:panel'] }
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

describe('登记', () => {
  it('在原生右侧栏登记一个标签页类型（带「母舰」标题和 guide 入口）、主体、标题；老的「接入母舰」页面照旧', () => {
    const { registered, types } = loadTab()
    expect(types).toHaveLength(1)
    expect(types[0]).toMatchObject({ id: 'mothership:panel', kind: 'mothership-panel', priority: 'extension' })
    expect(types[0].title()).toBe('母舰')
    expect(types[0].guide[0].title()).toBe('母舰')
    expect(Object.keys(registered).sort()).toEqual(['main|mothership-connect', 'sidebar.panellist|mothership-connect', 'sidebar.right.pane.tab.title|mothership:panel', 'sidebar.right.pane.tab|mothership:panel'])
  })

  it('没有原生右侧栏（老 DSH）：不登记标签页，也不报错', () => {
    Object.defineProperty(navigator, 'language', { value: 'zh-CN', configurable: true })
    let definition
    window.__ModuleLoader__ = { load: def => (definition = def) }
    new Function(source)()
    const plugin = definition.factory(id => require_(id))
    const registered = []
    plugin.apply({ slots: { inject: (n, make) => make(), register: opts => registered.push(`${opts.name}|${opts.key ?? opts.id}`) }, inject: (deps, cb) => cb({ get: () => undefined }) })
    expect(registered.sort()).toEqual(['main|mothership-connect', 'sidebar.panellist|mothership-connect'])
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

  it('英文界面', async () => {
    fakeHost()
    const { Body, types } = loadTab({ lang: 'en-US' })
    await mount(Body)
    await vi.waitFor(() => expect($('[data-testid="mothership-panel"]')).not.toBeNull())
    expect(types[0].title()).toBe('Mothership')
    expect($('[data-filter="mine"]').textContent).toBe('Mine')
  })
})
