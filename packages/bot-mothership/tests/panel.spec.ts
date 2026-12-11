import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import type { Handoff } from '../src/collab/types.ts'
import type { WorkItemCard } from '../src/collab/work-items.ts'
import { Panel, bumpView, createPanel, registerPanelAction } from '../src/panel.ts'
import { startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'
import type { BotRole, Trust } from '../src/model.ts'

/** 一张看板卡片（只填测试关心的字段）。 */
const card = (over: Partial<WorkItemCard> & { workItem: string }): WorkItemCard =>
  ({
    project: 'p',
    title: over.workItem,
    stage: 'dev',
    status: { kind: 'active', label: '进行中', reason: '', since: null, action: null, waitingFor: null },
    assignee: null,
    participants: [],
    handoff: null,
    updatedAt: '2026-12-01T00:00:00.000Z',
    finishedAt: null,
    relay: null,
    source: null,
    kind: null,
    externalUrl: null,
    repo: null,
    ...over
  }) as unknown as WorkItemCard

const handoff = (over: Partial<Handoff> & { workItem: string; bot: string }): Handoff =>
  ({ id: `HO-${over.workItem}-1`, project: 'p', assignee: { kind: 'bot', id: over.bot, role: 'dev' }, state: 'in_progress', ...over }) as unknown as Handoff

interface Fixture {
  rig: Rig
  panel: Panel
  base: string
  calls: { cards: number; handoffs: number }
  data: { cards: WorkItemCard[]; handoffs: Handoff[] }
  get: (token: string, path: string) => Promise<{ status: number; body: any }>
  post: (token: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>
  add: (id: string, role: BotRole, trust: Trust, owner: string, displayName?: string) => Promise<string>
}

const closers: Array<() => Promise<void> | void> = []
afterEach(async () => {
  while (closers.length) await closers.pop()!()
})

/** 真的母舰（注册表、名录、审计）+ 一个只装着 panel 的小 HTTP 服务（不改 server.ts）。看板卡片和交接用假数据。 */
async function startPanel(): Promise<Fixture> {
  const rig = await startRig()
  const data = { cards: [] as WorkItemCard[], handoffs: [] as Handoff[] }
  const calls = { cards: 0, handoffs: 0 }
  const panel = createPanel({
    registry: rig.m.registry,
    directory: rig.m.directory,
    audit: rig.m.audit,
    boardCards: async () => (calls.cards++, data.cards),
    activeHandoffs: async () => (calls.handoffs++, data.handoffs),
    now: () => new Date(rig.clock.ms)
  })
  const http: Server = createServer((req, res) => {
    void (async () => {
      const auth = await rig.m.registry.authenticate(/^Bearer +(\S+)$/i.exec(req.headers.authorization ?? '')?.[1])
      if (!auth.ok) return void res.writeHead(401).end()
      await rig.m.registry.seen(auth.bot.id) // 和真的 server 一样：认证后记一次最后在线
      const handled = await panel.handle(req, res, new URL(req.url ?? '/', 'http://x'), auth.bot)
      if (!handled) res.writeHead(404).end()
    })().catch(() => res.writeHead(500).end())
  })
  await new Promise<void>(r => http.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
  closers.push(async () => {
    panel.close()
    await new Promise<void>(r => http.close(() => r()))
  })
  const call = async (method: string, token: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) : undefined }
  }
  return {
    rig,
    panel,
    base,
    calls,
    data,
    get: (t, p) => call('GET', t, p),
    post: (t, p, b) => call('POST', t, p, b ?? {}),
    add: async (id, role, trust, owner, displayName) => {
      const { token } = await rig.m.registry.register({ id, owner, role, trust, ...(displayName ? { displayName } : {}) })
      rig.tokens.set(id, token)
      return token
    }
  }
}

describe('右侧栏视图：视图清单', () => {
  it('GET /v1/panel/views 给出成员和任务两个视图，按 order 排，字段齐全', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    const r = await f.get(t, '/v1/panel/views')
    expect(r.status).toBe(200)
    expect(r.body.views).toEqual([
      { id: 'members', title: '成员', icon: 'users', order: 10, kind: 'list' },
      { id: 'tasks', title: '任务', icon: 'kanban', order: 20, kind: 'board' }
    ])
  })

  it('没有这个视图 = 404；filter 不对 = 400；方法不对 = 405', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    expect((await f.get(t, '/v1/panel/views/nope')).status).toBe(404)
    expect((await f.get(t, '/v1/panel/views/members?filter=x')).status).toBe(400)
    expect((await f.post(t, '/v1/panel/views')).status).toBe(405)
    expect((await f.get(t, '/v1/panel/actions')).status).toBe(405)
  })
})

describe('成员视图', () => {
  it('来自名录：在线 / 离线、显示名、角色、主人；忙的排最前', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei', '小李的开发')
    await f.add('zhang-dev', 'dev', 'local', 'zhangsan', 'Zhang Dev')
    await f.add('wang-qa', 'assistant', 'local', 'wangwu')
    await f.rig.m.registry.acquireLease('zhang-dev', 'inst-1', 45_000) // zhang-dev 在线
    const r = await f.get(t, '/v1/panel/views/members')
    expect(r.status).toBe(200)
    expect(r.body.rev).toMatch(/\./)
    expect(r.body.columns).toBeUndefined()
    const by = Object.fromEntries(r.body.items.map((i: any) => [i.id, i]))
    expect(by['li-dev']).toMatchObject({ title: '小李的开发', subtitle: 'lilei', status: { kind: 'online', label: '在线' }, badges: [{ text: '开发' }], actions: [] }) // 发请求的自己也算在线
    expect(by['zhang-dev']).toMatchObject({ title: 'Zhang Dev', status: { kind: 'online' } })
    expect(by['wang-qa']).toMatchObject({ status: { kind: 'offline', label: '离线' } })
    expect(r.body.items.at(-1).id).toBe('wang-qa') // 离线的排最后
  })

  it('手上有进行中的交接 = 忙，副标题「在做 <工作项> · <步骤>」，转圈', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    await f.rig.m.registry.acquireLease('li-dev', 'i', 45_000)
    f.data.handoffs = [handoff({ workItem: 'REQ-001', bot: 'li-dev' }), handoff({ workItem: 'REQ-002', bot: 'li-dev', state: 'done' })]
    const r = await f.get(t, '/v1/panel/views/members')
    expect(r.body.items.find((i: any) => i.id === 'li-dev')).toMatchObject({ status: { kind: 'busy', label: '忙', busy: true }, subtitle: '在做 REQ-001 · 开发' })
  })

  it('离线的 bot 不显示忙（交接还挂着也一样）', async () => {
    const f = await startPanel()
    const t = await f.add('me', 'dev', 'local', 'lilei')
    await f.add('off-dev', 'dev', 'local', 'zhangsan')
    f.data.handoffs = [handoff({ workItem: 'REQ-001', bot: 'off-dev' })]
    const r = await f.get(t, '/v1/panel/views/members')
    expect(r.body.items.find((i: any) => i.id === 'off-dev').status.kind).toBe('offline')
  })

  it('filter=mine 只看同一个主人的 bot；q 按名字、主人、角色找', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    await f.add('li-asst', 'assistant', 'local', 'lilei')
    await f.add('zhang-dev', 'dev', 'local', 'zhangsan', 'Zhang Dev')
    const ids = async (q: string) => ((await f.get(t, `/v1/panel/views/members${q}`)).body.items as Array<{ id: string }>).map(i => i.id).sort()
    expect(await ids('?filter=mine')).toEqual(['li-asst', 'li-dev'])
    expect(await ids('?filter=all')).toEqual(['li-asst', 'li-dev', 'zhang-dev'])
    expect(await ids('?q=zhang')).toEqual(['zhang-dev'])
    expect(await ids('?q=' + encodeURIComponent('个人助手'))).toEqual(['li-asst'])
  })

  it('external 的 bot 只看得到自己和托管 bot', async () => {
    const f = await startPanel()
    const ext = await f.add('guest', 'dev', 'external', 'outsider')
    await f.add('li-dev', 'dev', 'local', 'lilei')
    await f.add('hosted-1', 'review', 'hosted', 'lilei')
    const ids = ((await f.get(ext, '/v1/panel/views/members')).body.items as Array<{ id: string }>).map(i => i.id).sort()
    expect(ids).toEqual(['guest', 'hosted-1'])
  })
})

describe('活动上报 POST /v1/me/activity', () => {
  it('报「忙（私事）」：显示忙（私事）、没有副标题（不泄露内容）；报不忙了就恢复', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    const viewer = await f.add('viewer', 'dev', 'local', 'chen')
    await f.rig.m.registry.acquireLease('li-dev', 'i', 45_000)
    expect((await f.post(t, '/v1/me/activity', { busy: true, kind: 'private' })).body).toEqual({ ok: true })
    let item = (await f.get(viewer, '/v1/panel/views/members')).body.items.find((i: any) => i.id === 'li-dev')
    expect(item.status).toEqual({ kind: 'busy', label: '忙（私事）', busy: true })
    expect(item.subtitle).toBeUndefined()
    await f.post(t, '/v1/me/activity', { busy: false, kind: 'private' })
    item = (await f.get(viewer, '/v1/panel/views/members')).body.items.find((i: any) => i.id === 'li-dev')
    expect(item.status.kind).toBe('online')
  })

  it('报「忙（任务）」：忙；超过 30 分钟没刷新就不算了', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    await f.rig.m.registry.acquireLease('li-dev', 'i', 45_000)
    await f.post(t, '/v1/me/activity', { busy: true, kind: 'task', handoffId: 'HO-REQ-1-1' })
    const status = async () => (await f.get(t, '/v1/panel/views/members')).body.items.find((i: any) => i.id === 'li-dev').status.kind
    expect(await status()).toBe('busy')
    f.rig.clock.ms += 31 * 60_000
    await f.rig.m.registry.acquireLease('li-dev', 'i', 45_000)
    expect(await status()).toBe('online')
  })

  it('请求不合法 = 400；报得太勤 = 429', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    expect((await f.post(t, '/v1/me/activity', { busy: 'yes', kind: 'task' })).status).toBe(400)
    expect((await f.post(t, '/v1/me/activity', { busy: true, kind: 'chat' })).status).toBe(400)
    expect((await f.post(t, '/v1/me/activity', { busy: true, kind: 'task', handoffId: 5 })).status).toBe(400)
    let last = 200
    for (let i = 0; i < 12; i++) last = (await f.post(t, '/v1/me/activity', { busy: i % 2 === 0, kind: 'task' })).status
    expect(last).toBe(429)
  })

  it('写审计，但只有 busy 和 kind，没有别的内容', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    await f.post(t, '/v1/me/activity', { busy: true, kind: 'private', handoffId: 'HO-SECRET-1' })
    await f.rig.m.audit.flush()
    const entries = (await f.rig.m.audit.read()) as unknown as Array<Record<string, unknown>>
    const { at: _at, ...e } = entries.find(x => x.kind === 'panel.activity')!
    expect(e).toEqual({ kind: 'panel.activity', actor: { kind: 'bot', id: 'li-dev' }, busy: true, activityKind: 'private' })
  })
})

describe('任务视图', () => {
  it('五列；卡片状态对到列；阶段是标签；取消的不显示', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    const st = (kind: string, label = kind) => ({ kind, label, reason: '', since: null, action: null, waitingFor: null }) as any
    f.data.cards = [
      card({ workItem: 'A-1', stage: 'intake' }),
      card({ workItem: 'A-2', stage: 'dev', handoff: { id: 'HO-A-2-1', state: 'routed' } }),
      card({ workItem: 'B-1', stage: 'dev', handoff: { id: 'HO-B-1-1', state: 'in_progress' }, assignee: { kind: 'bot', id: 'li-dev', role: 'dev', ownerName: '李雷', online: true } }),
      card({ workItem: 'C-1', status: st('waiting_human', '等你确认') }),
      card({ workItem: 'C-2', status: st('clarifying') }),
      card({ workItem: 'C-3', status: st('stuck', '卡住') }),
      card({ workItem: 'D-1', stage: 'done', status: st('done', '完成') }),
      card({ workItem: 'F-1', status: st('failed', '失败') }),
      card({ workItem: 'X-1', status: st('cancelled') })
    ]
    const r = await f.get(t, '/v1/panel/views/tasks')
    expect(r.body.columns).toEqual([
      { id: 'todo', title: '待办' },
      { id: 'doing', title: '进行中' },
      { id: 'waiting', title: '等人' },
      { id: 'done', title: '完成' },
      { id: 'failed', title: '失败' }
    ])
    const col = Object.fromEntries(r.body.items.map((i: any) => [i.id, i.column]))
    expect(col).toEqual({ 'A-1': 'todo', 'A-2': 'todo', 'B-1': 'doing', 'C-1': 'waiting', 'C-2': 'waiting', 'C-3': 'waiting', 'D-1': 'done', 'F-1': 'failed' })
    const b1 = r.body.items.find((i: any) => i.id === 'B-1')
    expect(b1).toMatchObject({ subtitle: 'B-1 · 李雷', status: { kind: 'busy', busy: true }, badges: [{ text: '开发' }], actions: [] })
    expect(r.body.items.find((i: any) => i.id === 'C-3').badges).toContainEqual({ text: '卡住', tone: 'bad' })
  })

  it('完成超过 7 天的不再显示；合并部署那一列的标签带具体哪一步', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    const done = { kind: 'done', label: '完成', reason: '', since: null, action: null, waitingFor: null } as any
    f.data.cards = [
      card({ workItem: 'OLD', status: done, finishedAt: new Date(f.rig.clock.ms - 8 * 86_400_000).toISOString() }),
      card({ workItem: 'NEW', status: done, finishedAt: new Date(f.rig.clock.ms - 86_400_000).toISOString() }),
      card({ workItem: 'MD', stage: 'merge_deploy', relay: { step: 'deploy', label: '部署', env: 'test', gate: null }, handoff: { id: 'HO-MD-1', state: 'in_progress' } as any })
    ]
    const items = (await f.get(t, '/v1/panel/views/tasks')).body.items as any[]
    expect(items.map(i => i.id).sort()).toEqual(['MD', 'NEW'])
    expect(items.find(i => i.id === 'MD').badges[0].text).toBe('合并部署 · 部署')
  })

  it('filter=mine 只看和这个 bot 有关的；q 搜索；external 只看自己有关的', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    const ext = await f.add('guest', 'dev', 'external', 'outsider')
    f.data.cards = [
      card({ workItem: 'M-1', title: '登录页改版', assignee: { kind: 'bot', id: 'li-dev', role: 'dev', ownerName: null, online: true } }),
      card({ workItem: 'M-2', title: '支付', participants: [{ id: 'li-dev', kind: 'bot', roles: ['dev'] }] }),
      card({ workItem: 'O-1', title: '别人的活', assignee: { kind: 'bot', id: 'zhang-dev', role: 'dev', ownerName: null, online: true } }),
      card({ workItem: 'G-1', title: '外部的', assignee: { kind: 'bot', id: 'guest', role: 'dev', ownerName: null, online: true } })
    ]
    const ids = async (token: string, q = '') => ((await f.get(token, `/v1/panel/views/tasks${q}`)).body.items as Array<{ id: string }>).map(i => i.id).sort()
    expect(await ids(t, '?filter=mine')).toEqual(['M-1', 'M-2'])
    expect(await ids(t, '?filter=all')).toEqual(['G-1', 'M-1', 'M-2', 'O-1'])
    expect(await ids(t, '?q=' + encodeURIComponent('登录'))).toEqual(['M-1'])
    expect(await ids(ext, '?filter=all')).toEqual(['G-1'])
  })

  it('只给元数据：条目里没有正文字段', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    f.data.cards = [card({ workItem: 'M-1', externalUrl: 'https://example.com/x' })]
    const item = (await f.get(t, '/v1/panel/views/tasks')).body.items[0]
    expect(Object.keys(item).sort()).toEqual(['actions', 'badges', 'column', 'id', 'link', 'status', 'subtitle', 'task', 'title'])
    expect(Object.keys(item.task).sort()).toEqual(['stage', 'updatedAt', 'workItem']) // 结构化信息也只有编号、阶段、时间（有负责人才多一项）
    expect(item.link).toBe('https://example.com/x')
  })
})

describe('rev、缓存、推送', () => {
  it('没变化时 rev 不变；bumpView 之后 rev 变，并推 view 事件 { id, rev }', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    const pushed: Array<{ id: string; rev: string }> = []
    f.panel.events.on('view', e => pushed.push(e))
    const r1 = (await f.get(t, '/v1/panel/views/tasks')).body.rev
    expect((await f.get(t, '/v1/panel/views/tasks')).body.rev).toBe(r1)
    bumpView('tasks')
    await new Promise(r => setTimeout(r, 10))
    const r2 = (await f.get(t, '/v1/panel/views/tasks')).body.rev
    expect(r2).not.toBe(r1)
    expect(pushed).toEqual([{ id: 'tasks', rev: r2 }])
    bumpView('no-such-view') // 不认识的视图：不推
    await new Promise(r => setTimeout(r, 10))
    expect(pushed).toHaveLength(1)
  })

  it('同一份数据 3 秒内只算一次，过了 3 秒或 bump 之后重新算', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    await f.get(t, '/v1/panel/views/tasks')
    await f.get(t, '/v1/panel/views/tasks?filter=mine')
    expect(f.calls.cards).toBe(1)
    f.rig.clock.ms += 3001
    await f.get(t, '/v1/panel/views/tasks')
    expect(f.calls.cards).toBe(2)
    await f.panel.bump('tasks')
    await f.get(t, '/v1/panel/views/tasks')
    expect(f.calls.cards).toBe(3)
  })

  it('数据自己变了（没人调 bumpView）：tick 发现指纹变了就推；没人看的视图不算', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    const pushed: string[] = []
    f.panel.events.on('view', (e: { id: string }) => pushed.push(e.id))
    await f.panel.tick() // 还没有人看过：什么也不做
    await f.get(t, '/v1/panel/views/tasks') // 看过一次 = 开始被关注
    await f.panel.tick() // 第一次只记指纹
    expect(pushed).toEqual([])
    f.data.cards = [card({ workItem: 'NEW-1' })]
    f.rig.clock.ms += 4000
    await f.panel.tick()
    expect(pushed).toEqual(['tasks'])
    await f.panel.tick() // 没变就不再推
    expect(pushed).toEqual(['tasks'])
    f.rig.clock.ms += 121_000 // 2 分钟没人看：不再关注
    await f.panel.tick()
    f.data.cards = []
    f.rig.clock.ms += 4000
    await f.panel.tick()
    expect(pushed).toEqual(['tasks'])
  })

  it('活动上报会 bump 成员视图', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    const pushed: string[] = []
    f.panel.events.on('view', (e: { id: string }) => pushed.push(e.id))
    await f.post(t, '/v1/me/activity', { busy: true, kind: 'task' })
    expect(pushed).toEqual(['members'])
    await f.post(t, '/v1/me/activity', { busy: true, kind: 'task' }) // 状态没变：不再推
    expect(pushed).toEqual(['members'])
  })
})

describe('按钮动作 POST /v1/panel/actions', () => {
  it('没登记的动作 = 404；缺字段 = 400', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    expect((await f.post(t, '/v1/panel/actions', { view: 'members', action: 'nope.nothing', input: {} })).status).toBe(404)
    expect((await f.post(t, '/v1/panel/actions', { view: 'members', input: {} })).status).toBe(400)
    expect((await f.post(t, '/v1/panel/actions', { action: 'x' })).status).toBe(400)
    expect((await f.post(t, '/v1/panel/actions', { view: 'members', action: 'x', input: [] })).status).toBe(400)
  })

  it('登记的动作被调用，拿到身份、视图、条目、输入；成功后刷新这个视图和它声明的视图；审计里没有输入正文', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    let seen: any
    const off = registerPanelAction('test.echo', async ctx => {
      seen = { bot: ctx.bot.id, view: ctx.view, item: ctx.item, input: ctx.input }
      return { ok: true, message: '好了', bump: ['tasks'] }
    })
    const pushed: string[] = []
    f.panel.events.on('view', (e: { id: string }) => pushed.push(e.id))
    const r = await f.post(t, '/v1/panel/actions', { view: 'members', item: 'zhang-dev', action: 'test.echo', input: { text: '机密正文' } })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, message: '好了' })
    expect(seen).toEqual({ bot: 'li-dev', view: 'members', item: 'zhang-dev', input: { text: '机密正文' } })
    expect(pushed.sort()).toEqual(['members', 'tasks'])
    await f.rig.m.audit.flush()
    const log = JSON.stringify(await f.rig.m.audit.read())
    expect(log).toContain('panel.action')
    expect(log).not.toContain('机密正文')
    off()
    expect((await f.post(t, '/v1/panel/actions', { view: 'members', action: 'test.echo', input: {} })).status).toBe(404) // 取消登记后没了
  })

  it('处理函数返回 ok:false 或抛 CollabError = 400，带 code 和 message', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    const off1 = registerPanelAction('test.no', () => ({ ok: false, code: 'no_lead', message: '还没有总管' }))
    const off2 = registerPanelAction('test.boom', async () => {
      const { CollabError } = await import('../src/collab/types.ts')
      throw new CollabError('BAD_INPUT', '字段不对')
    })
    expect((await f.post(t, '/v1/panel/actions', { view: 'tasks', action: 'test.no' })).body).toEqual({ error: 'no_lead', message: '还没有总管' })
    const r = await f.post(t, '/v1/panel/actions', { view: 'tasks', action: 'test.boom' })
    expect(r.status).toBe(400)
    expect(r.body).toEqual({ error: 'BAD_INPUT', message: '字段不对' })
    off1()
    off2()
  })

  it('external 默认不能用动作，声明了 external 的才行', async () => {
    const f = await startPanel()
    const ext = await f.add('guest', 'dev', 'external', 'outsider')
    const off1 = registerPanelAction('test.in', () => undefined)
    const off2 = registerPanelAction('test.out', () => undefined, { external: true })
    expect((await f.post(ext, '/v1/panel/actions', { view: 'members', action: 'test.in' })).status).toBe(403)
    expect((await f.post(ext, '/v1/panel/actions', { view: 'members', action: 'test.out' })).status).toBe(200)
    off1()
    off2()
  })

  it('登记时带 meta：条目上出现按钮（可按条件显示），视图级按钮出现在 actions 里；external 看不到默认的按钮', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    const ext = await f.add('guest', 'dev', 'external', 'outsider')
    await f.add('zhang-dev', 'dev', 'local', 'zhangsan')
    const form = { fields: [{ id: 'text', label: '要做什么', type: 'textarea' as const, required: true }] }
    const offs = [
      registerPanelAction('test.assign', () => undefined, { view: 'members', label: '交给他', form, when: item => item.id !== 'li-dev' }),
      registerPanelAction('test.undo', () => undefined, { view: 'members', label: '撤回', confirm: '确定撤回吗？', when: item => item.id === 'li-dev' }),
      registerPanelAction('test.new', () => undefined, { view: 'tasks', level: 'view', label: '新建任务', form: { fields: [{ id: 'title', label: '标题', type: 'text' }, { id: 'bots', label: '谁来做', type: 'bots' }] } })
    ]
    const members = (await f.get(t, '/v1/panel/views/members')).body
    expect(members.items.find((i: any) => i.id === 'zhang-dev').actions.filter((a: any) => a.id.startsWith('test.'))).toEqual([{ id: 'test.assign', label: '交给他', form }])
    expect(members.items.find((i: any) => i.id === 'li-dev').actions.filter((a: any) => a.id.startsWith('test.'))).toEqual([{ id: 'test.undo', label: '撤回', confirm: '确定撤回吗？' }]) // 带确认语的按钮
    expect(members.actions).toBeUndefined()
    const tasks = (await f.get(t, '/v1/panel/views/tasks')).body
    expect(tasks.actions.filter((a: any) => a.id.startsWith('test.'))).toEqual([{ id: 'test.new', label: '新建任务', form: { fields: [{ id: 'title', label: '标题', type: 'text' }, { id: 'bots', label: '谁来做', type: 'bots' }] } }])
    expect((await f.get(ext, '/v1/panel/views/tasks')).body.actions).toBeUndefined()
    offs.forEach(o => o())
  })
})

describe('options / detail 的 3 秒短缓存（按 bot + 参数）', () => {
  it('同一个 bot 同样的参数 3 秒内只算一次；换参数、换 bot、过了 3 秒或视图 bump 之后重算', async () => {
    const f = await startPanel()
    const t1 = await f.add('li-dev', 'dev', 'local', 'lilei')
    const t2 = await f.add('zhang-dev', 'dev', 'local', 'zhangsan')
    let runs = 0
    const off = registerPanelAction('test.cached', async () => ({ ok: true }), { view: 'members', label: '缓存测试', options: { who: async () => (runs++, [{ value: 'a', label: 'A' }]) } })
    const get = (t: string, item: string) => f.get(t, `/v1/panel/options?view=members&action=test.cached&field=who&item=${item}`)
    try {
      expect((await get(t1, 'zhang-dev')).body.options).toEqual([{ value: 'a', label: 'A' }])
      await get(t1, 'zhang-dev')
      expect(runs).toBe(1)
      await get(t1, 'li-dev') // 换参数
      await get(t2, 'li-dev') // 换 bot
      expect(runs).toBe(3)
      f.rig.clock.ms += 3500
      await get(t1, 'zhang-dev')
      expect(runs).toBe(4)
      await f.post(t1, '/v1/panel/actions', { view: 'members', action: 'test.cached', item: 'zhang-dev', input: {} }) // 动作成功会 bump 视图
      await get(t1, 'zhang-dev')
      expect(runs).toBe(5)
    } finally {
      off()
    }
  })

  it('detail 也一样：同一个人同一个条目 3 秒内不重算整个列表', async () => {
    const f = await startPanel()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    await f.add('zhang-dev', 'dev', 'local', 'zhangsan')
    await f.get(t, '/v1/panel/detail?view=members&item=zhang-dev')
    const before = f.calls.handoffs
    await f.get(t, '/v1/panel/detail?view=members&item=zhang-dev')
    expect(f.calls.handoffs).toBe(before)
    f.rig.clock.ms += 3500
    await f.get(t, '/v1/panel/detail?view=members&item=zhang-dev')
    expect(f.calls.handoffs).toBeGreaterThan(before)
  })
})
