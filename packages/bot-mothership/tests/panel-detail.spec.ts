import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import type { Handoff } from '../src/collab/types.ts'
import type { WorkItemCard } from '../src/collab/work-items.ts'
import { createPanel, registerPanelAction } from '../src/panel.ts'
import type { PanelTaskSource } from '../src/panel.ts'
import type { BotRole, Trust } from '../src/model.ts'
import { startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const card = (over: Partial<WorkItemCard> & { workItem: string }): WorkItemCard =>
  ({ project: 'p', title: over.workItem, stage: 'dev', status: { kind: 'active', label: '进行中', reason: '', since: null, action: null, waitingFor: null }, assignee: null, participants: [], handoff: null, updatedAt: '2026-12-01T00:00:00.000Z', finishedAt: null, relay: null, source: null, kind: null, externalUrl: null, repo: null, ...over }) as unknown as WorkItemCard

const handoff = (over: Partial<Handoff> & { workItem: string; bot: string }): Handoff =>
  ({ id: `HO-${over.workItem}-1`, project: 'p', assignee: { kind: 'bot', id: over.bot, role: 'dev' }, state: 'in_progress', history: [], updatedAt: '2026-12-01T00:00:00.000Z', ...over }) as unknown as Handoff

const closers: Array<() => Promise<void> | void> = []
afterEach(async () => {
  while (closers.length) await closers.pop()!()
})

async function start() {
  const rig: Rig = await startRig()
  const data = { cards: [] as WorkItemCard[], active: [] as Handoff[], all: [] as Handoff[], repos: {} as Record<string, string[]>, tasks: {} as Record<string, Awaited<ReturnType<PanelTaskSource>>>, summaries: {} as Record<string, string> }
  const panel = createPanel({
    registry: rig.m.registry,
    directory: rig.m.directory,
    audit: rig.m.audit,
    boardCards: async () => data.cards,
    activeHandoffs: async () => data.active,
    handoffsOf: async id => data.all.filter(h => h.assignee.id === id),
    reposOf: async id => data.repos[id] ?? [],
    taskOf: async wi => data.tasks[wi],
    summaryOf: async wi => data.summaries[wi],
    now: () => new Date(rig.clock.ms)
  })
  const http: Server = createServer((req, res) => {
    void (async () => {
      const auth = await rig.m.registry.authenticate(/^Bearer +(\S+)$/i.exec(req.headers.authorization ?? '')?.[1])
      if (!auth.ok) return void res.writeHead(401).end()
      await rig.m.registry.seen(auth.bot.id)
      if (!(await panel.handle(req, res, new URL(req.url ?? '/', 'http://x'), auth.bot))) res.writeHead(404).end()
    })().catch(() => res.writeHead(500).end())
  })
  await new Promise<void>(r => http.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
  closers.push(async () => {
    panel.close()
    await new Promise<void>(r => http.close(() => r()))
  })
  const get = async (token: string, path: string, method = 'GET') => {
    const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}` } })
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) : undefined }
  }
  const add = async (id: string, role: BotRole, trust: Trust, owner: string, extra: { displayName?: string; description?: string } = {}) => {
    const { token } = await rig.m.registry.register({ id, owner, role, trust, ...(extra.displayName ? { displayName: extra.displayName } : {}), ...(extra.description ? { description: extra.description } : {}) })
    rig.tokens.set(id, token)
    return token
  }
  return { rig, data, get, add, panel }
}

describe('成员列表：新增的结构化信息（旧字段原样保留）', () => {
  it('每个成员带 member：主人、角色、客户端类型、托管、是不是自己、在不在线、最近在线；旧字段 title / subtitle / badges 都还在', async () => {
    const f = await start()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei', { displayName: '小李的开发' })
    await f.add('host-lead', 'lead', 'hosted', 'lilei', { displayName: '总管' })
    await f.add('wang-qa', 'assistant', 'local', 'wangwu')
    await f.rig.m.store.people.rename('lilei', '李雷', new Date(f.rig.clock.ms).toISOString())
    const r = await f.get(t, '/v1/panel/views/members')
    const by = Object.fromEntries(r.body.items.map((i: any) => [i.id, i]))
    expect(by['li-dev']).toMatchObject({ title: '小李的开发', member: { owner: '李雷', role: '开发', clientKind: 'ds-bot', hosted: false, self: true, online: true } })
    expect(by['host-lead'].member).toMatchObject({ owner: '李雷', role: '总管', hosted: true, self: false, online: false })
    expect(by['wang-qa'].member).toMatchObject({ owner: 'wangwu', hosted: false, self: false, online: false, lastSeenAt: null })
    expect(by['li-dev'].badges).toEqual([{ text: '开发' }])
  })

  it('忙的成员带 working：工作项、步骤、开始时间（交接进入 in_progress 的那一刻）；没在做的没有 working', async () => {
    const f = await start()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    await f.add('zhang-dev', 'dev', 'local', 'zhangsan')
    await f.rig.m.registry.acquireLease('zhang-dev', 'i', 45_000)
    f.data.active = [handoff({ workItem: 'REQ-12', bot: 'zhang-dev', history: [{ from: 'new', to: 'routed', at: '2026-12-01T01:00:00.000Z' }, { from: 'routed', to: 'in_progress', at: '2026-12-01T02:00:00.000Z' }] as never })]
    const by = Object.fromEntries((await f.get(t, '/v1/panel/views/members')).body.items.map((i: any) => [i.id, i]))
    expect(by['zhang-dev'].member.working).toEqual({ workItem: 'REQ-12', step: '开发', since: '2026-12-01T02:00:00.000Z' })
    expect(by['li-dev'].member.working).toBeUndefined()
    expect(by['zhang-dev'].subtitle).toBe('在做 REQ-12 · 开发') // 老插件看的旧副标题不变
  })
})

describe('任务列表：新增的结构化信息', () => {
  const creatorTask = (over: Record<string, unknown> = {}) => ({ id: 'TK-1', title: '登录改版', parentId: null, state: 'running', createdBy: 'person:lilei', progress: { done: 1, total: 3 }, plan: null, ...over }) as never

  it('每张卡片带 task：阶段、更新时间、负责人；任务树的父任务多一条进度，老字段 title 照旧带「（n / m 个子任务完成）」，task.title 是干净的标题', async () => {
    const f = await start()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    f.data.cards = [
      card({ workItem: 'TK-1', title: '登录改版（1 / 3 个子任务完成）', stage: 'dev', handoff: { id: 'HO-1', state: 'in_progress' }, assignee: { kind: 'bot', id: 'li-dev', role: 'dev', ownerName: '李雷', online: true }, updatedAt: '2026-12-02T03:04:05.000Z' }),
      card({ workItem: 'B-1', title: '修一下', stage: 'review' })
    ]
    f.data.tasks['TK-1'] = creatorTask()
    const by = Object.fromEntries((await f.get(t, '/v1/panel/views/tasks')).body.items.map((i: any) => [i.id, i]))
    expect(by['TK-1']).toMatchObject({ title: '登录改版（1 / 3 个子任务完成）', subtitle: 'TK-1 · 李雷', task: { workItem: 'TK-1', title: '登录改版', stage: '开发', updatedAt: '2026-12-02T03:04:05.000Z', assignee: '李雷', progress: { done: 1, total: 3 } } })
    expect(by['B-1'].task).toMatchObject({ workItem: 'B-1', stage: '审核' })
    expect(by['B-1'].task.progress).toBeUndefined()
  })

  it('等我确认的计划：只有任务的创建人看到 planToConfirm；别人没有', async () => {
    const f = await start()
    const mine = await f.add('li-dev', 'dev', 'local', 'lilei')
    const other = await f.add('wang-dev', 'dev', 'local', 'wangwu')
    f.data.cards = [card({ workItem: 'TK-2', title: '支付（0 / 0 个子任务完成）', status: { kind: 'waiting_human', label: '等你确认', reason: '', since: null, action: null, waitingFor: 'confirm' } as never })]
    f.data.tasks['TK-2'] = creatorTask({ id: 'TK-2', state: 'awaiting_confirm', progress: { done: 0, total: 0 } })
    expect((await f.get(mine, '/v1/panel/views/tasks?filter=all')).body.items[0].task.planToConfirm).toBe(true)
    expect((await f.get(other, '/v1/panel/views/tasks?filter=all')).body.items[0].task.planToConfirm).toBeUndefined()
  })

  it('bot=<编号>：只看和这个 bot 有关的任务（成员详情里的「他的任务」）；编号不合法 = 400', async () => {
    const f = await start()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    await f.add('zhang-dev', 'dev', 'local', 'zhangsan')
    f.data.cards = [
      card({ workItem: 'A-1', assignee: { kind: 'bot', id: 'zhang-dev', role: 'dev', ownerName: null, online: true } }),
      card({ workItem: 'A-2', participants: [{ id: 'zhang-dev', kind: 'bot', roles: [] }] }),
      card({ workItem: 'A-3', assignee: { kind: 'bot', id: 'li-dev', role: 'dev', ownerName: null, online: true } })
    ]
    expect((await f.get(t, '/v1/panel/views/tasks?filter=all&bot=zhang-dev')).body.items.map((i: any) => i.id).sort()).toEqual(['A-1', 'A-2'])
    expect((await f.get(t, '/v1/panel/views/tasks?filter=all')).body.items).toHaveLength(3)
    expect((await f.get(t, '/v1/panel/views/tasks?bot=../x')).status).toBe(400)
  })
})

describe('任务列表：面板建的任务用文件摘要当标题', () => {
  it('看板上标题就是编号、摘要读得到：标题换成摘要（编号留在副标题里，不再显示两遍）；读不到或没有摘要就还是编号', async () => {
    const f = await start()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    f.data.cards = [card({ workItem: 'TK-1', title: 'TK-1', assignee: { kind: 'bot', id: 'li-dev', role: 'dev', ownerName: '李雷', online: true } }), card({ workItem: 'TK-2', title: 'TK-2' }), card({ workItem: 'REQ-1', title: '真标题' })]
    f.data.summaries = { 'TK-1': '登录页验证码改造', 'REQ-1': '不该覆盖已有的标题' }
    const by = Object.fromEntries((await f.get(t, '/v1/panel/views/tasks?filter=all')).body.items.map((i: any) => [i.id, i]))
    expect(by['TK-1']).toMatchObject({ title: '登录页验证码改造', subtitle: 'TK-1 · 李雷' })
    expect(by['TK-2'].title).toBe('TK-2')
    expect(by['REQ-1'].title).toBe('真标题')
  })
})

describe('详情 GET /v1/panel/detail', () => {
  it('成员详情：头像、名字、「主人 · 角色 · 客户端类型」、状态、简介；四行表格（正在做 / 负责仓库 / 近 7 天 / 最近在线）', async () => {
    const f = await start()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    await f.add('zhang-dev', 'dev', 'local', 'zhangsan', { displayName: '张三的开发', description: '做后端' })
    await f.rig.m.registry.acquireLease('zhang-dev', 'i', 45_000)
    f.data.repos['zhang-dev'] = ['acme/api', 'acme/web']
    const now = f.rig.clock.ms
    f.data.active = [handoff({ workItem: 'REQ-12', bot: 'zhang-dev', history: [{ from: 'routed', to: 'in_progress', at: new Date(now - 8 * 60_000).toISOString() }] as never })]
    f.data.all = [
      ...f.data.active,
      handoff({ workItem: 'D-1', bot: 'zhang-dev', state: 'done', updatedAt: new Date(now - 2 * 86_400_000).toISOString() }),
      handoff({ workItem: 'D-2', bot: 'zhang-dev', state: 'done', updatedAt: new Date(now - 30 * 86_400_000).toISOString() }), // 太久了，不算
      handoff({ workItem: 'Q-1', bot: 'zhang-dev', state: 'routed' }),
      handoff({ workItem: 'Q-2', bot: 'zhang-dev', state: 'new' }),
      handoff({ workItem: 'X-1', bot: 'li-dev', state: 'done', updatedAt: new Date(now - 86_400_000).toISOString() })
    ]
    const r = await f.get(t, '/v1/panel/detail?view=members&item=zhang-dev')
    expect(r.status).toBe(200)
    expect(r.body.detail).toMatchObject({ id: 'zhang-dev', title: '张三的开发', meta: 'zhangsan · 开发 · DS Bot', status: { kind: 'busy', label: '忙' }, text: '做后端' })
    expect(r.body.detail.rows).toEqual([
      { label: '正在做', value: 'REQ-12 · 开发 · 8 分钟' },
      { label: '负责仓库', value: 'acme/api、acme/web' },
      { label: '近 7 天', value: '完成 1 件 · 排队 2 件' },
      { label: '最近在线', value: '现在在线' }
    ])
  })

  it('空闲、没有仓库、离线、托管的：「空闲」「还没有」「n 小时前 / 从未上线」「托管」', async () => {
    const f = await start()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    await f.add('host-lead', 'lead', 'hosted', 'lilei', { displayName: '总管' })
    await f.rig.m.registry.seen('host-lead')
    f.rig.clock.ms += 3 * 3_600_000
    const r = await f.get(t, '/v1/panel/detail?view=members&item=host-lead')
    expect(r.body.detail.meta).toBe('lilei · 总管 · 托管')
    expect(r.body.detail.rows).toEqual([
      { label: '正在做', value: '空闲' },
      { label: '负责仓库', value: '还没有' },
      { label: '近 7 天', value: '完成 0 件 · 排队 0 件' },
      { label: '最近在线', value: '3 小时前' }
    ])
    const never = await f.add('new-bot', 'dev', 'local', 'zhangsan')
    void never
    expect((await f.get(t, '/v1/panel/detail?view=members&item=new-bot')).body.detail.rows.at(-1)).toEqual({ label: '最近在线', value: '从未上线' })
  })

  it('详情带这个成员条目上的按钮（和列表一样按条件出现）；自己的详情没有发消息 / 交给他', async () => {
    const f = await start()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    await f.add('zhang-dev', 'dev', 'local', 'zhangsan')
    const off = registerPanelAction('test.detail-button', async () => ({ ok: true }), { view: 'members', label: '测试按钮', when: (item, { bot }) => item.id !== bot.id })
    closers.push(off)
    expect((await f.get(t, '/v1/panel/detail?view=members&item=zhang-dev')).body.detail.actions.map((a: any) => a.id)).toContain('test.detail-button')
    expect((await f.get(t, '/v1/panel/detail?view=members&item=li-dev')).body.detail.actions.map((a: any) => a.id)).not.toContain('test.detail-button')
  })

  it('看不见的 bot、不存在的条目 = 404；缺参数 = 400；方法不对 = 405；没有这个视图 = 404', async () => {
    const f = await start()
    const t = await f.add('li-dev', 'dev', 'local', 'lilei')
    const ext = await f.add('ext-bot', 'dev', 'external', 'partner')
    await f.add('zhang-dev', 'dev', 'local', 'zhangsan')
    expect((await f.get(t, '/v1/panel/detail?view=members&item=nobody')).status).toBe(404)
    expect((await f.get(ext, '/v1/panel/detail?view=members&item=zhang-dev')).status).toBe(404) // external 看不到内部成员
    expect((await f.get(t, '/v1/panel/detail?view=members')).status).toBe(400)
    expect((await f.get(t, '/v1/panel/detail?view=nope&item=x')).status).toBe(404)
    expect((await f.get(t, '/v1/panel/detail?view=members&item=zhang-dev', 'POST')).status).toBe(405)
  })

  it('任务详情：阶段、负责人、更新时间、进度；创建人在等确认时多一份计划步骤（标题 · 角色），别人看不到步骤', async () => {
    const f = await start()
    const mine = await f.add('li-dev', 'dev', 'local', 'lilei')
    const other = await f.add('wang-dev', 'dev', 'local', 'wangwu')
    f.data.cards = [card({ workItem: 'TK-2', title: '支付（0 / 0 个子任务完成）', stage: 'dev', assignee: { kind: 'bot', id: 'li-dev', role: 'dev', ownerName: '李雷', online: true }, updatedAt: '2026-12-02T03:04:05.000Z' })]
    f.data.tasks['TK-2'] = { id: 'TK-2', title: '支付', parentId: null, state: 'awaiting_confirm', createdBy: 'person:lilei', progress: { done: 0, total: 0 }, plan: { summary: '先做测试用例，再开发', steps: [{ title: '写测试用例', role: 'dev' }, { title: '技术方案', role: 'design' }] } } as never
    const a = await f.get(mine, '/v1/panel/detail?view=tasks&item=TK-2')
    expect(a.status).toBe(200)
    expect(a.body.detail).toMatchObject({ id: 'TK-2', title: '支付', meta: 'TK-2 · 开发' })
    expect(a.body.detail.rows.map((r: any) => r.label)).toEqual(['负责人', '最近更新'])
    expect(a.body.detail.steps).toEqual([{ title: '写测试用例', role: '开发' }, { title: '技术方案', role: '设计' }])
    expect(a.body.detail.text).toBe('先做测试用例，再开发')
    const b = await f.get(other, '/v1/panel/detail?view=tasks&item=TK-2')
    expect(b.body.detail.steps).toBeUndefined()
    expect(b.body.detail.text).toBeUndefined()
  })
})
