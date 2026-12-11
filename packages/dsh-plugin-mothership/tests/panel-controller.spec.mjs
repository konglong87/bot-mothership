import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createController } from '../client-src/panel/controller.js'

const VIEWS = [{ id: 'members', title: '成员', icon: 'users', order: 10, kind: 'list' }, { id: 'tasks', title: '任务', icon: 'kanban', order: 20, kind: 'board' }]

/** 假的 Host 一半：state 的 revs 和每个视图的数据都可以在测试里改；记下每次请求。 */
function fakeCall() {
  const world = { available: true, reason: '', revs: {}, data: { members: { rev: 'b.0', items: [{ id: 'a' }] }, tasks: { rev: 'b.0', columns: [], items: [] } }, actionOk: true }
  const calls = []
  const call = async (name, opts = {}) => {
    calls.push({ name, ...opts })
    if (name === 'state') return { status: 200, body: world.available ? { available: true, bot: 'x', revs: world.revs } : { available: false, reason: world.reason, revs: {} } }
    if (name === 'views') return { status: 200, body: { views: VIEWS } }
    if (name === 'view') return { status: 200, body: world.data[opts.query.id] }
    if (name === 'action') return world.actionOk ? { status: 200, body: { ok: true, message: '好了' } } : { status: 400, body: { error: 'no_lead', message: '还没有总管' } }
    return { status: 404, body: null }
  }
  const count = (name) => calls.filter(c => c.name === name).length
  return { world, calls, call, count }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('面板的数据层', () => {
  it('不可用：没接入 / 不在线 / 母舰太旧，只问 state，不取视图', async () => {
    const f = fakeCall()
    f.world.available = false
    f.world.reason = 'unsupported'
    const c = createController({ call: f.call })
    await c.sync()
    expect(c.getState()).toMatchObject({ phase: 'unavailable', reason: 'unsupported' })
    expect(f.count('views')).toBe(0)
    expect(f.count('view')).toBe(0)
  })

  it('可用：取视图清单，打开第一个视图，取它的数据', async () => {
    const f = fakeCall()
    const c = createController({ call: f.call })
    await c.sync()
    expect(c.getState()).toMatchObject({ phase: 'ready', active: 'members', views: VIEWS })
    expect(c.getState().data).toMatchObject({ id: 'members', rev: 'b.0' })
    expect(f.calls.find(x => x.name === 'view').query).toEqual({ id: 'members', filter: 'all', q: '' })
  })

  it('任务视图默认只看「我的」；切换范围、搜索都会重新取', async () => {
    const f = fakeCall()
    const c = createController({ call: f.call })
    await c.sync()
    c.select('tasks')
    await vi.advanceTimersByTimeAsync(0)
    expect(f.calls.at(-1).query).toEqual({ id: 'tasks', filter: 'mine', q: '' })
    c.setFilter('all')
    await vi.advanceTimersByTimeAsync(0)
    expect(f.calls.at(-1).query).toEqual({ id: 'tasks', filter: 'all', q: '' })
    c.setQuery('登录')
    await vi.advanceTimersByTimeAsync(0)
    expect(f.calls.at(-1).query).toEqual({ id: 'tasks', filter: 'all', q: '登录' })
  })

  it('母舰推来新的 rev：下一次轮询才重新取这个视图；rev 没变就不取', async () => {
    const f = fakeCall()
    const c = createController({ call: f.call, pollMs: 3000, slowMs: 60_000 })
    c.start()
    await vi.advanceTimersByTimeAsync(0)
    const before = f.count('view')
    await vi.advanceTimersByTimeAsync(3000)
    expect(f.count('view')).toBe(before) // state 里没有新的 rev
    f.world.revs = { members: 'b.1' }
    f.world.data.members = { rev: 'b.1', items: [{ id: 'a' }, { id: 'b' }] }
    await vi.advanceTimersByTimeAsync(3000)
    expect(f.count('view')).toBe(before + 1)
    expect(c.getState().data.items).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(3000)
    expect(f.count('view')).toBe(before + 1) // 已经是最新的
    c.stop()
  })

  it('看不见的时候不取（页面不可见 / 标签页不在前面），重新看见时马上取一次', async () => {
    const f = fakeCall()
    let visible = true
    const c = createController({ call: f.call, isVisible: () => visible, pollMs: 3000 })
    c.start()
    await vi.advanceTimersByTimeAsync(0)
    f.calls.length = 0
    visible = false
    await vi.advanceTimersByTimeAsync(9000)
    expect(f.calls).toEqual([])
    visible = true
    c.setVisible(false)
    await vi.advanceTimersByTimeAsync(6000)
    expect(f.calls).toEqual([]) // 标签页不在前面
    c.setVisible(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.count('state')).toBeGreaterThan(0)
    c.stop()
  })

  it('一直没有推送：每 30 秒兜底刷新一次（打开着的视图；别的标签页只更新它们的数字）', async () => {
    const f = fakeCall()
    const c = createController({ call: f.call, pollMs: 3000, slowMs: 30_000 })
    c.start()
    await vi.advanceTimersByTimeAsync(0)
    const opened = () => f.calls.filter(x => x.name === 'view' && x.query.id === 'members').length
    const before = opened()
    await vi.advanceTimersByTimeAsync(27_000)
    expect(opened()).toBe(before)
    await vi.advanceTimersByTimeAsync(6000)
    expect(opened()).toBe(before + 1)
    c.stop()
  })

  it('没打开的标签页也要有数字：读一次它的数据只取个数（不动打开着的内容）；母舰说它变了再读', async () => {
    const f = fakeCall()
    f.world.data.tasks = { rev: 'b.0', columns: [], items: [{ id: 't1', status: { kind: 'busy' } }, { id: 't2', status: { kind: 'todo' } }] }
    const c = createController({ call: f.call })
    await c.sync()
    expect(c.getState().counts).toEqual({ members: { n: 1, busy: 0, id: 'members' }, tasks: { n: 2, busy: 1, id: 'tasks' } })
    expect(c.getState().data.id).toBe('members')
    const reads = () => f.calls.filter(x => x.name === 'view' && x.query.id === 'tasks').length
    await c.sync()
    expect(reads()).toBe(1) // 没变就不再读
    f.world.revs = { tasks: 'b.1' }
    await c.sync()
    expect(reads()).toBe(2)
  })

  it('「他的任务」：切到任务标签并按这个 bot 筛选（请求带 bot，范围是全部）；取消筛选回到原来的；换标签页也取消', async () => {
    const f = fakeCall()
    const c = createController({ call: f.call })
    await c.sync()
    c.showTasksOf('zhang', '张三的开发')
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getState()).toMatchObject({ active: 'tasks', botFilter: { id: 'zhang', name: '张三的开发' } })
    expect(f.calls.filter(x => x.name === 'view').at(-1).query).toEqual({ id: 'tasks', filter: 'all', q: '', bot: 'zhang' })
    c.clearBotFilter()
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getState().botFilter).toBeNull()
    expect(f.calls.filter(x => x.name === 'view').at(-1).query).toMatchObject({ id: 'tasks', filter: 'mine' })
    c.showTasksOf('zhang', '张三的开发')
    c.select('members')
    expect(c.getState().botFilter).toBeNull()
  })

  it('按钮：成功后带上母舰的话并刷新当前视图；失败给出母舰的说明', async () => {
    const f = fakeCall()
    const c = createController({ call: f.call })
    await c.sync()
    const views = f.count('view')
    expect(await c.act({ view: 'members', item: 'zhang', action: 'handoff.assign', input: { text: 'x' } })).toEqual({ ok: true, message: '好了' })
    expect(f.calls.find(x => x.name === 'action').body).toEqual({ view: 'members', item: 'zhang', action: 'handoff.assign', input: { text: 'x' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getState().note).toBe('好了')
    expect(f.count('view')).toBe(views + 1)
    f.world.actionOk = false
    expect(await c.act({ view: 'tasks', action: 'task.new', input: {} })).toEqual({ ok: false, message: '还没有总管' })
  })

  it('成员清单（给「谁来做」用）：10 秒内只取一次', async () => {
    const f = fakeCall()
    const c = createController({ call: f.call })
    await c.sync()
    const before = f.count('view')
    await c.members()
    await c.members()
    expect(f.count('view')).toBe(before + 1)
    await vi.advanceTimersByTimeAsync(11_000)
    await c.members()
    expect(f.count('view')).toBe(before + 2)
  })
})
