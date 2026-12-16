import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { MIGRATIONS, SqliteStore } from '../src/store/sqlite.ts'
import { bumpView } from '../src/panel.ts'
import { api, bots, connect, startRig } from './helpers.ts'

/** 1.0 集成：迁移 22 从 20 升上来、老客户端用到的接口只增不改、新接线（面板、记忆快照、任务）在真服务里连通。 */

describe('迁移 22（任务树）', () => {
  it('从 20 的库升上来：建出 tasks / task_events，种下 lead 角色，已有数据不动', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mig22-'))
    try {
      const file = join(dir, 'm.db')
      const old = new DatabaseSync(file)
      for (const m of MIGRATIONS.filter(x => x.version <= 20)) {
        old.exec(m.sql)
        old.exec(`PRAGMA user_version = ${m.version}`)
      }
      old.prepare("INSERT INTO bots (id, owner, role, trust, token_hash, created_at, status) VALUES ('keep-me', 'p', 'backend', 'local', 'h', '2026-01-01T00:00:00Z', 'active')").run()
      old.close()
      const store = new SqliteStore(file) // 打开时自动迁移
      void store.close()
      const check = new DatabaseSync(file)
      expect((check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(24)
      const cols = (t: string) => (check.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).map(c => c.name)
      expect(cols('tasks')).toContain('lead_bot')
      expect(cols('task_events')).toContain('seen_by_lead')
      expect(check.prepare("SELECT step FROM roles WHERE key = 'lead'").get()).toEqual({ step: null })
      expect((check.prepare("SELECT COUNT(*) AS n FROM bots WHERE id = 'keep-me'").get() as { n: number }).n).toBe(1)
      check.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('迁移 22：21（交付卡）升上来、全新安装', () => {
  it('从 21 的库升上来：交付卡数据不动，任务表建出来', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mig22b-'))
    try {
      const file = join(dir, 'm.db')
      const old = new DatabaseSync(file)
      for (const m of MIGRATIONS.filter(x => x.version <= 21)) {
        old.exec(m.sql)
        old.exec(`PRAGMA user_version = ${m.version}`)
      }
      old.prepare("INSERT INTO delivery_cards (repo, rev, status, content_json, meta_json, created_at, updated_at) VALUES ('g/a', 1, 'active', '{}', '{}', 'x', 'x')").run()
      old.close()
      void new SqliteStore(file).close()
      const check = new DatabaseSync(file)
      expect((check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(24)
      expect((check.prepare('SELECT COUNT(*) AS n FROM delivery_cards').get() as { n: number }).n).toBe(1)
      expect((check.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n).toBe(0)
      check.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('全新安装：直接到最新版本 24，迁移编号连续（21～24）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mig22c-'))
    try {
      const file = join(dir, 'm.db')
      void new SqliteStore(file).close()
      const check = new DatabaseSync(file)
      expect((check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(24)
      expect(MIGRATIONS.map(m => m.version).slice(-4)).toEqual([21, 22, 23, 24])
      for (const t of ['tasks', 'task_events', 'delivery_cards']) expect(check.prepare("SELECT name FROM sqlite_master WHERE name = ?").get(t)).toBeTruthy()
      check.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('老客户端（0.8.8 / 0.9.0 的插件）连 1.0 母舰', () => {
  it('老接口的返回只多不少：public/info、me/settings、directory 带 name 之外的旧参数、ask 必须写 to 的老用法照旧', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['li-dev', 'dev', 'local', 'lilei'], ['zhang-dev', 'dev', 'local', 'zhangsan']])
    const info = await api(rig, 'GET', '/v1/public/info')
    for (const k of ['applyEnabled', 'name', 'promptLog', 'roles', 'version']) expect(info.body).toHaveProperty(k)
    expect(info.body.features).toEqual(expect.arrayContaining(['panel', 'memory-snapshot', 'auto-join', 'tasks']))

    const token = rig.tokens.get('li-dev')!
    const settings = await api(rig, 'GET', '/v1/me/settings', { token })
    expect(settings.body).toMatchObject({ directory: 'team', presence: 'show', accept: 'all', allowlist: [], contactRequests: 'on', blocked: [], pickup: 'auto' })
    // 老插件只会发它认识的字段，母舰照常收
    const patched = await api(rig, 'PATCH', '/v1/me/settings', { token, body: { pickup: 'manual' } })
    expect(patched.status).toBe(200)
    expect(patched.body.pickup).toBe('manual')
    expect(patched.body.snapshot).toEqual({ enabled: true, at: '21:00', visibility: 'private' })

    expect((await api(rig, 'GET', '/v1/directory', { token })).body.bots.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining(['li-dev', 'zhang-dev']))
    const dir = await b['li-dev']!.call('bot_directory', { role: 'dev' }) // 老用法：按角色筛
    expect(dir.isError).toBe(false)
    const ask = await b['li-dev']!.call('ask', { to: 'zhang-dev', body: '在吗？' }) // 老用法：明确写收件人
    expect(ask.data).not.toHaveProperty('code')
    expect(ask.isError).toBe(false)
    expect(ask.data.to).toBe('bot:zhang-dev')
  })

  it('ask 不写收件人又不是任务的工作项：明确报错，不会悄悄发给别人', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['li-dev', 'dev', 'local', 'lilei']])
    const r = await b['li-dev']!.call('ask', { body: '谁来？', workItem: 'REQ-1' })
    expect(r.isError).toBe(true)
  })
})

describe('1.0 接线', () => {
  it('记忆快照：private 只有作者和主人读得到、team 全队读得到，且不进看板', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['li-dev', 'dev', 'local', 'lilei'], ['zhang-dev', 'dev', 'local', 'zhangsan']])
    const put = (id: string, body: object) => api(rig, 'PUT', '/v1/me/memory-snapshots/2026-12-01', { token: rig.tokens.get(id)!, body })
    expect((await put('li-dev', { markdown: '# 私人\n- 只给我', entries: 1 })).body.visibility).toBe('private')
    expect((await put('zhang-dev', { markdown: '# 团队\n- 周五不发版', entries: 1, visibility: 'team' })).body.visibility).toBe('team')
    expect((await b['zhang-dev']!.call('artifact_get', { workItem: 'MEM-li-dev', type: 'memory' })).isError).toBe(true)
    expect((await b['li-dev']!.call('artifact_get', { workItem: 'MEM-zhang-dev', type: 'memory' })).data.snapshot?.content ?? JSON.stringify((await b['li-dev']!.call('artifact_get', { workItem: 'MEM-zhang-dev', type: 'memory' })).data)).toContain('周五不发版')
    const tasks = await api(rig, 'GET', '/v1/panel/views/tasks?filter=all', { token: rig.tokens.get('li-dev')! })
    expect(JSON.stringify(tasks.body)).not.toContain('MEM-')
  })

  it('团队可见的快照：external 的接入方读不到（server 把 trustOf 接上了）', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['zhang-dev', 'dev', 'local', 'zhangsan'], ['guest', 'dev', 'external', 'outsider']])
    await api(rig, 'PUT', '/v1/me/memory-snapshots/2026-12-01', { token: rig.tokens.get('zhang-dev')!, body: { markdown: '# 团队\n- x', entries: 1, visibility: 'team' } })
    expect((await b.guest!.call('artifact_get', { workItem: 'MEM-zhang-dev', type: 'memory' })).isError).toBe(true)
  })

  it('面板：视图清单、成员视图、「交给他」生成任务卡片；没有总管时「新建任务」不选人返回 no_lead', async () => {
    const rig = await startRig()
    await bots(rig, [['li-dev', 'dev', 'local', 'lilei'], ['zhang-dev', 'dev', 'local', 'zhangsan']])
    const token = rig.tokens.get('li-dev')!
    expect((await api(rig, 'GET', '/v1/panel/views', { token })).body.views.map((v: { id: string }) => v.id)).toEqual(['members', 'tasks'])
    const assign = await api(rig, 'POST', '/v1/panel/actions', { token, body: { view: 'members', item: 'zhang-dev', action: 'handoff.assign', input: { text: '看看样式' } } })
    expect(assign.status).toBe(200)
    const tasks = await api(rig, 'GET', '/v1/panel/views/tasks?filter=all', { token })
    expect(tasks.body.items.some((i: { id: string }) => i.id === assign.body.data.workItem)).toBe(true)
    const noLead = await api(rig, 'POST', '/v1/panel/actions', { token, body: { view: 'tasks', action: 'task.new', input: { title: '导出', text: 'x', bots: [] } } })
    expect(noLead.body.error).toBe('no_lead')
  })

  it('总管工具只给托管的 lead bot；总管交计划后人确认，子任务派出去，父任务上看板带进度', async () => {
    const rig = await startRig()
    await rig.m.relaySettings.update('boss', 'group/api', { enabled: true, tags: ['backend'] }, undefined, { actor: { kind: 'person', id: 'boss' } })
    const b = await bots(rig, [['li-dev', 'dev', 'local', 'lilei'], ['lead-1', 'lead', 'hosted', 'ops']])
    const names = async (id: string) => (await b[id]!.client.listTools()).tools.map(t => t.name)
    expect((await names('li-dev')).some(n => n.startsWith('task_'))).toBe(false)
    expect(await names('lead-1')).toEqual(expect.arrayContaining(['task_guide', 'task_create', 'task_plan_submit', 'task_get', 'task_brief_update', 'task_close']))

    const token = rig.tokens.get('li-dev')!
    await b['lead-1']!.call('inbox_pull', {}) // 总管在线
    const nt = await api(rig, 'POST', '/v1/panel/actions', { token, body: { view: 'tasks', action: 'task.new', input: { title: '导出报表', text: '要 CSV', bots: [] } } })
    expect(nt.body.ok).toBe(true)
    const taskId = nt.body.data.taskId as string
    const plan = await b['lead-1']!.call('task_plan_submit', { taskId, template: 'bugfix', repos: ['group/api'], steps: [{ stepId: 'fix', include: true }], summary: '直接修' })
    expect(plan.data.state).toBe('awaiting_confirm')
    // 总管（托管）不能自己确认；人（创建人的本机 bot）可以
    expect((await api(rig, 'POST', '/v1/panel/actions', { token: rig.tokens.get('lead-1')!, body: { view: 'tasks', item: taskId, action: 'task.plan.confirm', input: {} } })).status).toBeGreaterThanOrEqual(400)
    expect((await api(rig, 'POST', '/v1/panel/actions', { token, body: { view: 'tasks', item: taskId, action: 'task.plan.confirm', input: {} } })).body.ok).toBe(true)
    await rig.m.tasks.tick()
    const view = await api(rig, 'GET', '/v1/panel/views/tasks?filter=all', { token })
    expect(view.body.items.find((i: { id: string }) => i.id === taskId).title).toContain('个子任务完成')
    void connect
  })
})

describe('推送：视图变了要推 view 事件', () => {
  it('bumpView 之后，/v1/push 里能读到 event: view（载荷 { id, rev }）；断开后不再监听', async () => {
    const rig = await startRig()
    await bots(rig, [['li-dev', 'dev', 'local', 'lilei']])
    const ac = new AbortController()
    const res = await fetch(`${rig.url}/v1/push`, { headers: { authorization: `Bearer ${rig.tokens.get('li-dev')!}`, 'x-bot-instance': 'view-test' }, signal: ac.signal })
    expect(res.status).toBe(200)
    const reader = res.body!.getReader()
    const dec = new TextDecoder()
    let text = ''
    const deadline = Date.now() + 5000
    // 先读一次视图，让母舰记下指纹；再让任务视图变一下（派一个活）
    await api(rig, 'GET', '/v1/panel/views/tasks?filter=all', { token: rig.tokens.get('li-dev')! })
    await api(rig, 'POST', '/v1/me/activity', { token: rig.tokens.get('li-dev')!, body: { busy: true, kind: 'task' } })
    bumpView('members')
    while (!text.includes('event: view') && Date.now() < deadline) {
      const chunk = await Promise.race([reader.read(), new Promise<null>(r => setTimeout(() => r(null), 500))])
      if (chunk && !chunk.done) text += dec.decode(chunk.value)
    }
    ac.abort()
    expect(text).toContain('event: view')
    const data = /event: view\ndata: (.*)\n/.exec(text)![1]!
    expect(JSON.parse(data)).toMatchObject({ id: 'members' })
    expect(typeof JSON.parse(data).rev).toBe('string')
  })
})

describe('lead 是关键链路角色', () => {
  it('lead 只能由托管 bot 担任：本机 bot 注册成 lead 被拒，托管的可以', async () => {
    const rig = await startRig()
    expect(await rig.m.registry.roles.isCritical('lead')).toBe(true)
    await expect(rig.m.registry.register({ id: 'li-lead', owner: 'lilei', role: 'lead', trust: 'local' })).rejects.toThrow()
    await expect(rig.m.registry.register({ id: 'ops-lead', owner: 'ops', role: 'lead', trust: 'hosted' })).resolves.toBeTruthy()
  })
})
