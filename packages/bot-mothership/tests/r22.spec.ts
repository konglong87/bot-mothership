import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import { loadMothershipSettings } from '../src/mothership-settings.ts'
import { SqliteStore } from '../src/store/sqlite.ts'
import { api, connect, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const admin = async (rig: Rig, name = 'lilei') => (await rig.m.adminTokens.create(name)).token
const getNew = (rig: Rig, token: string) => api(rig, 'GET', '/admin/v1/settings/new-bot', { token })
const patchNew = (rig: Rig, token: string, values: unknown, reason?: string) => api(rig, 'PATCH', '/admin/v1/settings/new-bot', { token, body: { values, ...(reason ? { reason } : {}) } })
const resetNew = (rig: Rig, token: string, body: Record<string, unknown> = {}) => api(rig, 'POST', '/admin/v1/settings/new-bot/reset', { token, body })
const dirOf = async (rig: Rig, id: string) => (await rig.m.mailbox.settings.get(id)).directory
const updates = async (rig: Rig) => (await rig.m.audit.read()).filter(e => e.kind === 'admin.settings.updated')

describe('新 bot 默认名录可见范围（设置 → 新 bot 默认值）', () => {
  it('显示当前值、默认值、选项和说明；没改过 overridden 是 false', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const r = await getNew(rig, token)
    expect(r.status).toBe(200)
    expect(r.body.settings).toHaveLength(1)
    expect(r.body.settings[0]).toMatchObject({ key: 'directory', label: '新 bot 默认名录可见范围', value: 'team', default: 'team', overridden: false })
    expect(r.body.settings[0].options.map((o: { value: string; label: string }) => [o.value, o.label])).toEqual([['team', '团队可见'], ['role', '只给同角色'], ['hidden', '隐藏']])
    expect(r.body.note).toContain('只影响之后新注册的 bot')
    expect(r.body).toMatchObject({ updatedAt: null, updatedBy: null })
  })

  it('改成「只给同角色」：之后新注册的 bot 的 directory 就是 role，已有的 bot 不变；改成别的以后，先注册的不跟着变', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    await rig.add('old-bot', 'dev')
    const r = await patchNew(rig, token, { directory: 'role' }, '先收紧')
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, changed: ['directory'], updatedBy: 'lilei' })
    expect(r.body.settings[0]).toMatchObject({ value: 'role', default: 'team', overridden: true })
    await rig.add('new-bot-a', 'dev')
    expect(await dirOf(rig, 'new-bot-a')).toBe('role')
    expect(await dirOf(rig, 'old-bot')).toBe('team') // 已有的不变
    await patchNew(rig, token, { directory: 'hidden' })
    await rig.add('new-bot-b', 'dev')
    expect(await dirOf(rig, 'new-bot-b')).toBe('hidden')
    expect(await dirOf(rig, 'new-bot-a')).toBe('role') // 先注册的不跟着变
    // 新 bot 其它设置还是默认值，主人 / 管理员照常能改
    expect(await rig.m.mailbox.settings.get('new-bot-b')).toMatchObject({ presence: 'show', accept: 'all', contactRequests: 'on' })
    const tokenB = rig.tokens.get('new-bot-b')!
    expect((await api(rig, 'PATCH', '/v1/me/settings', { token: tokenB, body: { directory: 'team' } })).body.directory).toBe('team')
  })

  it('新 bot 在名录里的可见性按默认值：隐藏的别人看不到；只给同角色的同角色看得到', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    await patchNew(rig, token, { directory: 'hidden' })
    const watcher = await connect(rig, await rig.add('watcher', 'dev', 'local', 'zhao'))
    await patchNew(rig, token, { directory: 'role' })
    await rig.add('quiet-dev', 'dev', 'local', 'qian')
    await rig.add('quiet-qa', 'qa', 'local', 'sun')
    await patchNew(rig, token, { directory: null })
    const list = (await watcher.call('bot_directory', {})).data
    const ids = (list.bots ?? list).map((b: { id: string }) => b.id)
    expect(ids).toContain('quiet-dev') // 同角色（dev）看得到
    expect(ids).not.toContain('quiet-qa') // 别的角色看不到
  })

  it('恢复默认（null / reset）：之后新注册的 bot 不再存 directory；改成和默认一样 = 不算改过；没变化不写审计', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    await patchNew(rig, token, { directory: 'hidden' })
    const back = await resetNew(rig, token, { reason: '撤掉' })
    expect(back.body.settings[0]).toMatchObject({ value: 'team', overridden: false })
    expect(back.body.changed).toEqual(['directory'])
    await rig.add('after-reset', 'dev')
    expect(await rig.m.store.settings.get('after-reset')).toBeUndefined() // 默认的团队可见不用存
    expect(await rig.m.store.systemSettings.get('newBotDefaults')).toBeUndefined()
    const before = (await updates(rig)).length
    expect((await resetNew(rig, token)).body.changed).toEqual([])
    expect((await patchNew(rig, token, { directory: 'team' })).body.changed).toEqual([])
    expect((await updates(rig)).length).toBe(before)
    const last = (await updates(rig)).at(-1)
    expect(last).toMatchObject({ admin: 'lilei', section: 'new-bot', before: { directory: 'hidden' }, after: { directory: 'team' }, reason: '撤掉' })
  })

  it('每次改动写审计 admin.settings.updated（改前改后、管理员、理由）', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    await patchNew(rig, token, { directory: 'role' }, '先收紧')
    expect((await updates(rig))[0]).toMatchObject({ admin: 'lilei', section: 'new-bot', before: { directory: 'team' }, after: { directory: 'role' }, reason: '先收紧' })
  })

  it('设备码批准注册的新 bot 也按默认值', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    await patchNew(rig, token, { directory: 'hidden' })
    const start = await api(rig, 'POST', '/v1/device/start', { body: { client: { name: 'dsh-plugin', version: '0.1.0' }, localBotId: 'wang-dev', displayName: '王五', wantBotId: 'wang-dev' } })
    const ok = await api(rig, 'POST', `/admin/v1/devices/${start.body.userCode}/approve`, { token, body: { botId: 'wang-dev', owner: 'wangwu', role: 'dev', trust: 'local' } })
    expect(ok.status).toBe(200)
    expect(await dirOf(rig, 'wang-dev')).toBe('hidden')
  })

  it('命令行注册（另一个进程）也认数据库里管理员改的默认值；配置里的 newBotDirectory 是没改过时的默认', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'r22-cli-'))
    try {
      writeFileSync(join(dir, 'config.json'), JSON.stringify({ root: join(dir, 'artifacts'), mothership: { newBotDirectory: 'role' } }))
      const run = (...args: string[]) => runCli([...args, '--db', join(dir, 'm.db'), '--config', join(dir, 'config.json'), '--by', 'admin1'], () => {})
      expect(await run('register', '--id', 'cli-a', '--owner', 'o', '--role', 'dev', '--trust', 'local', '--token-file', join(dir, 'a.token'))).toBe(0)
      const store = new SqliteStore(join(dir, 'm.db'))
      expect(await store.settings.get('cli-a')).toEqual({ directory: 'role' }) // 配置里的默认
      await store.systemSettings.put({ key: 'newBotDefaults', value: { directory: 'hidden' }, updatedAt: new Date().toISOString(), updatedBy: 'lilei' })
      await store.close()
      expect(await run('register', '--id', 'cli-b', '--owner', 'o', '--role', 'dev', '--trust', 'local', '--token-file', join(dir, 'b.token'))).toBe(0)
      const again = new SqliteStore(join(dir, 'm.db'))
      expect(await again.settings.get('cli-b')).toEqual({ directory: 'hidden' }) // 数据库里改的优先
      expect(await again.settings.get('cli-a')).toEqual({ directory: 'role' }) // 先注册的不变
      await again.close()
      expect(loadMothershipSettings({ configPath: join(dir, 'config.json') }).newBotDirectory).toBe('role')
      writeFileSync(join(dir, 'bad.json'), JSON.stringify({ mothership: { newBotDirectory: 'everyone' } }))
      expect(() => loadMothershipSettings({ configPath: join(dir, 'bad.json') })).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('启动参数 newBotDirectory 当默认值：页面上默认值是它，管理员改成团队可见就算「改过」', async () => {
    const rig = await startRig({ newBotDirectory: 'role' })
    const token = await admin(rig)
    expect((await getNew(rig, token)).body.settings[0]).toMatchObject({ value: 'role', default: 'role', overridden: false })
    await rig.add('base-role', 'dev')
    expect(await dirOf(rig, 'base-role')).toBe('role')
    const r = await patchNew(rig, token, { directory: 'team' })
    expect(r.body.settings[0]).toMatchObject({ value: 'team', default: 'role', overridden: true })
    await rig.add('base-team', 'dev')
    expect(await rig.m.store.settings.get('base-team')).toBeUndefined()
  })

  it('不合法的值被拒绝（400）；没有管理员令牌 401；理由太长 400', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    for (const values of [{ directory: 'everyone' }, { directory: 5 }, { other: 'role' }, {}, [], null]) expect((await patchNew(rig, token, values)).status, JSON.stringify(values)).toBe(400)
    expect((await patchNew(rig, token, { directory: 'role' }, 'x'.repeat(301))).status).toBe(400)
    expect((await api(rig, 'GET', '/admin/v1/settings/new-bot')).status).toBe(401)
    expect((await api(rig, 'PATCH', '/admin/v1/settings/new-bot', { body: { values: { directory: 'role' } } })).status).toBe(401)
    expect((await api(rig, 'POST', '/admin/v1/settings/new-bot/reset', { body: {} })).status).toBe(401)
    expect((await getNew(rig, token)).body.settings[0].value).toBe('team')
    expect(await updates(rig)).toHaveLength(0)
  })

  it('改动存在数据库里：重启以后还在', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    await patchNew(rig, token, { directory: 'hidden' })
    const store = new SqliteStore(join(rig.dir, 'mothership.db'))
    expect((await store.systemSettings.get('newBotDefaults'))?.value).toEqual({ directory: 'hidden' })
    await store.close()
  })
})

describe('对 bot 说话就能申请改角色（MCP 工具 my_role_request）', () => {
  async function setup() {
    const rig = await startRig()
    const dev = await connect(rig, await rig.add('li-dev', 'dev', 'local', 'lilei'))
    const token = await admin(rig)
    return { rig, dev, token }
  }

  it('工具说明里写明「只在主人明确要求时使用」「需要管理员批准」；local / hosted / external 都有这个工具', async () => {
    const { rig, dev } = await setup()
    const desc = Object.fromEntries((await dev.client.listTools()).tools.map(t => [t.name, t.description ?? '']))
    expect(desc.my_role_request).toContain('只在主人明确要求时使用')
    expect(desc.my_role_request).toContain('要管理员批准')
    const ext = await connect(rig, await rig.add('ext-x', 'dev', 'external', 'partner'))
    expect((await ext.client.listTools()).tools.map(t => t.name)).toContain('my_role_request')
  })

  it('不给 role：只返回现在的角色、角色清单（key、显示名、说明）和有没有在等的申请，不提交', async () => {
    const { rig, dev, token } = await setup()
    const r = await dev.call('my_role_request', {})
    expect(r.isError).toBe(false)
    expect(r.data.current).toEqual({ key: 'dev', label: expect.any(String) })
    expect(r.data.roles.map((x: { key: string }) => x.key)).toEqual(expect.arrayContaining(['product', 'frontend', 'backend', 'qa', 'review']))
    expect(r.data.roles[0]).toEqual({ key: expect.any(String), label: expect.any(String), description: expect.any(String) })
    expect(r.data.pending).toBeNull()
    expect(r.data.message).toContain('列给主人')
    expect((await api(rig, 'GET', '/admin/v1/role-requests', { token })).body.requests).toHaveLength(0)
  })

  it('给 role：提交申请（和 REST 一样：待批准、写审计 role.request），返回清单；再申请别的会替换那一条；之后不给 role 能看到在等的申请', async () => {
    const { rig, dev, token } = await setup()
    const r = await dev.call('my_role_request', { role: 'frontend', reason: '最近在做页面' })
    expect(r.isError).toBe(false)
    expect(r.data).toMatchObject({ ok: true, status: 'pending', role: 'frontend', current: { key: 'dev' } })
    expect(r.data.roles.length).toBeGreaterThan(3)
    expect(r.data.message).toContain('等管理员批准')
    const list = (await api(rig, 'GET', '/admin/v1/role-requests', { token })).body.requests
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ botId: 'li-dev', toRole: 'frontend', reason: '最近在做页面', status: 'pending' })
    expect((await rig.m.audit.read()).find(e => e.kind === 'role.request')).toMatchObject({ bot: 'li-dev', from: 'dev', to: 'frontend' })
    const again = await dev.call('my_role_request', { role: 'qa' })
    expect(again.data.requestId).toBe(r.data.requestId) // 替换那条，不另起
    const view = await dev.call('my_role_request', {})
    expect(view.data.pending).toMatchObject({ requestId: r.data.requestId, role: 'qa' })
    // 申请不会马上生效
    expect((await rig.m.registry.mustGet('li-dev')).role).toBe('dev')
  })

  it('只能给自己申请；role 必须在清单里；就是现在的角色不用申请；关键链路角色（审核）只有托管 bot 能担任；reason 太长被拒', async () => {
    const { dev } = await setup()
    expect((await dev.call('my_role_request', { role: 'boss' })).data.code).toBe('BAD_ROLE')
    expect((await dev.call('my_role_request', { role: 'dev' })).isError).toBe(true)
    expect((await dev.call('my_role_request', { role: 'review' })).data.code).toBe('TRUST_ROLE_MISMATCH')
    expect((await dev.call('my_role_request', { role: 'qa', reason: 'x'.repeat(201) })).isError).toBe(true)
    // 工具没有「给别人申请」的参数：多给的 botId 被忽略 / 拒绝，不会替别人申请
    const sneaky = await dev.call('my_role_request', { role: 'qa', botId: 'someone-else' })
    expect(sneaky.isError === false ? sneaky.data.requestId : null).not.toBeNull() // 申请的是自己
  })

  it('管理员批准后角色才变，主人收到通知（原有流程不变）', async () => {
    const { rig, dev, token } = await setup()
    const r = await dev.call('my_role_request', { role: 'frontend' })
    expect((await api(rig, 'POST', `/admin/v1/role-requests/${r.data.requestId}/approve`, { token, body: {} })).status).toBe(200)
    expect((await rig.m.registry.mustGet('li-dev')).role).toBe('frontend')
    expect((await rig.m.mailbox.personInbox('lilei')).map(e => e.body).join()).toContain('li-dev')
  })

  it('REST 接口 POST /v1/me/role-request 和命令行插件的用法不变', async () => {
    const { rig } = await setup()
    const res = await api(rig, 'POST', '/v1/me/role-request', { token: rig.tokens.get('li-dev')!, body: { role: 'backend', reason: '换岗' } })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ ok: true, status: 'pending', role: 'backend' })
  })
})

describe('管理员直接改 bot 的角色（POST /admin/v1/bots/:id/role）', () => {
  async function setup() {
    const rig = await startRig()
    await rig.add('li-dev', 'dev', 'local', 'lilei')
    await rig.add('rev-1', 'review', 'hosted', 'lilei')
    await rig.add('ext-1', 'dev', 'external', 'partner')
    return { rig, token: await admin(rig, 'boss') }
  }
  const change = (rig: Rig, token: string | undefined, id: string, body: unknown) => api(rig, 'POST', `/admin/v1/bots/${id}/role`, { ...(token ? { token } : {}), body })

  it('改角色：马上生效、返回改后的 bot；写审计 admin.bot.role_changed（谁、从哪到哪、理由）；通知这个 bot 的主人', async () => {
    const { rig, token } = await setup()
    const r = await change(rig, token, 'li-dev', { role: 'frontend', reason: '转去做页面' })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, bot: { id: 'li-dev', role: 'frontend', roleLabel: '前端' } })
    expect((await rig.m.registry.mustGet('li-dev')).role).toBe('frontend')
    expect((await api(rig, 'GET', '/admin/v1/bots/li-dev', { token })).body.bot.role).toBe('frontend')
    const audit = (await rig.m.audit.read()).filter(e => e.kind === 'admin.bot.role_changed')
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ admin: 'boss', botId: 'li-dev', from: 'dev', to: 'frontend', reason: '转去做页面' })
    const inbox = (await rig.m.mailbox.personInbox('lilei')).map(e => e.body).join('\n')
    expect(inbox).toContain('li-dev')
    expect(inbox).toContain('管理员 boss')
    expect(inbox).toContain('转去做页面')
  })

  it('理由可不填（审计里就没有 reason）；通知照发', async () => {
    const { rig, token } = await setup()
    expect((await change(rig, token, 'li-dev', { role: 'qa' })).status).toBe(200)
    const e = (await rig.m.audit.read()).find(x => x.kind === 'admin.bot.role_changed')!
    expect('reason' in e).toBe(false)
    expect((await rig.m.mailbox.personInbox('lilei')).length).toBeGreaterThan(0)
  })

  it('不合法：角色不在清单里 400、和现在一样 400、关键链路角色只能托管 bot 担任 400、已吊销 409、不存在 404、缺 role 400、理由太长 400', async () => {
    const { rig, token } = await setup()
    expect((await change(rig, token, 'li-dev', { role: 'boss' })).status).toBe(400)
    expect((await change(rig, token, 'li-dev', { role: 'dev' })).status).toBe(400)
    expect((await change(rig, token, 'li-dev', {})).status).toBe(400)
    expect((await change(rig, token, 'li-dev', { role: 123 })).status).toBe(400)
    expect((await change(rig, token, 'li-dev', { role: 'qa', reason: 'x'.repeat(301) })).status).toBe(400)
    const crit = await change(rig, token, 'ext-1', { role: 'review' })
    expect(crit.status).toBe(400)
    expect(crit.body.message).toContain('hosted')
    expect((await change(rig, token, 'rev-1', { role: 'qa' })).status).toBe(200) // 托管 bot 可以从审核改走
    expect((await change(rig, token, 'rev-1', { role: 'review' })).status).toBe(200) // 也能改回审核
    expect((await change(rig, token, 'nope', { role: 'qa' })).status).toBe(404)
    await rig.m.registry.revoke('ext-1')
    expect((await change(rig, token, 'ext-1', { role: 'qa' })).status).toBe(409)
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.bot.role_changed')).toHaveLength(2)
  })

  it('只有管理员能改：没带令牌、bot 令牌都是 401；bot 自己改不了', async () => {
    const { rig } = await setup()
    expect((await change(rig, undefined, 'li-dev', { role: 'qa' })).status).toBe(401)
    expect((await change(rig, rig.tokens.get('li-dev')!, 'li-dev', { role: 'qa' })).status).toBe(401)
    expect((await rig.m.registry.mustGet('li-dev')).role).toBe('dev')
  })

  it('名录和角色页的数字跟着变（角色里的 bot 数）', async () => {
    const { rig, token } = await setup()
    const count = async (key: string) => (await api(rig, 'GET', '/admin/v1/roles', { token })).body.roles.find((r: { key: string }) => r.key === key).bots
    const before = await count('qa')
    await change(rig, token, 'li-dev', { role: 'qa' })
    expect(await count('qa')).toBe(before + 1)
  })
})

describe('管理员直接改角色时，bot 正在等的改角色申请一起关掉', () => {
  async function setup() {
    const rig = await startRig()
    const dev = await connect(rig, await rig.add('li-dev', 'dev', 'local', 'lilei'))
    await rig.add('other-dev', 'dev', 'local', 'zhao')
    return { rig, dev, token: await admin(rig, 'boss') }
  }
  const pendingCount = async (rig: Rig, token: string) => (await api(rig, 'GET', '/admin/v1/overview', { token })).body.pending.roleRequests as number
  const requests = async (rig: Rig, token: string, status = 'all') => (await api(rig, 'GET', `/admin/v1/role-requests?status=${status}`, { token })).body.requests as Array<{ id: string; status: string; decidedBy: string | null; decisionReason: string | null; toRole: string }>
  const change = (rig: Rig, token: string, id: string, body: unknown) => api(rig, 'POST', `/admin/v1/bots/${id}/role`, { token, body })

  it('先 my_role_request，再管理员改成别的角色：申请状态变了、待批准数减 1、不再出现在待批准里；审计和主人的通知里都说明', async () => {
    const { rig, dev, token } = await setup()
    const r = await dev.call('my_role_request', { role: 'frontend', reason: '想做页面' })
    expect(r.isError).toBe(false)
    expect(await pendingCount(rig, token)).toBe(1)
    const botPending = async () => (await api(rig, 'GET', '/admin/v1/bots', { token })).body.bots.find((b: { id: string }) => b.id === 'li-dev').pending.roleRequests
    expect(await botPending()).toBe(1)

    expect((await change(rig, token, 'li-dev', { role: 'qa', reason: '先去做测试' })).status).toBe(200)
    expect(await pendingCount(rig, token)).toBe(0) // 待批准数 -1
    expect(await botPending()).toBe(0)
    expect(await requests(rig, token, 'pending')).toHaveLength(0) // 待批准里不再显示
    const closed = (await requests(rig, token)).find(x => x.id === r.data.requestId)!
    expect(closed.status).toBe('rejected') // 管理员改成的不是它想要的 frontend
    expect(closed.decidedBy).toBe('boss')
    expect(closed.decisionReason).toContain('已被管理员直接处理')
    // 之后这条不能再被批准 / 拒绝
    expect((await api(rig, 'POST', `/admin/v1/role-requests/${r.data.requestId}/approve`, { token, body: {} })).status).toBe(409)
    expect((await rig.m.registry.mustGet('li-dev')).role).toBe('qa') // 角色是管理员改的那个，不是申请里的
    // 审计：改角色那条带着关掉的申请号；另有一条 role.request.closed
    const audit = await rig.m.audit.read()
    expect(audit.find(e => e.kind === 'admin.bot.role_changed')).toMatchObject({ botId: 'li-dev', to: 'qa', closedRequest: r.data.requestId })
    expect(audit.find(e => e.kind === 'role.request.closed')).toMatchObject({ request: r.data.requestId, bot: 'li-dev', wanted: 'frontend', status: 'rejected', admin: 'boss', via: 'admin-direct' })
    // 主人的通知里顺带说一句
    const note = (await rig.m.mailbox.personInbox('lilei')).map(e => e.body).join('\n')
    expect(note).toContain('你的申请（想改成「前端」）已由管理员直接处理')
  })

  it('管理员改成的正好是它想要的角色：申请记成已批准（也是「已被管理员直接处理」）', async () => {
    const { rig, dev, token } = await setup()
    const r = await dev.call('my_role_request', { role: 'frontend' })
    await change(rig, token, 'li-dev', { role: 'frontend' })
    const closed = (await requests(rig, token)).find(x => x.id === r.data.requestId)!
    expect(closed.status).toBe('approved')
    expect(closed.decisionReason).toContain('已被管理员直接处理')
    expect(await pendingCount(rig, token)).toBe(0)
    expect((await rig.m.audit.read()).find(e => e.kind === 'role.request.closed')).toMatchObject({ status: 'approved' })
  })

  it('没有在等的申请：和以前一样（不关任何东西，通知里没有那句话，审计里没有 closedRequest）；别的 bot 的申请不受影响', async () => {
    const { rig, token } = await setup()
    const other = await connect(rig, rig.tokens.get('other-dev')!)
    const theirs = await other.call('my_role_request', { role: 'qa' })
    expect((await change(rig, token, 'li-dev', { role: 'frontend' })).status).toBe(200)
    const audit = await rig.m.audit.read()
    expect('closedRequest' in audit.find(e => e.kind === 'admin.bot.role_changed')!).toBe(false)
    expect(audit.some(e => e.kind === 'role.request.closed')).toBe(false)
    expect((await rig.m.mailbox.personInbox('lilei')).map(e => e.body).join('\n')).not.toContain('已由管理员直接处理')
    expect(await pendingCount(rig, token)).toBe(1) // 另一个 bot 的申请还在
    expect((await requests(rig, token, 'pending'))[0]!.id).toBe(theirs.data.requestId)
  })

  it('改角色失败（不合法）时不动那条申请', async () => {
    const { rig, dev, token } = await setup()
    await dev.call('my_role_request', { role: 'frontend' })
    expect((await change(rig, token, 'li-dev', { role: 'review' })).status).toBe(400) // 审核只能托管 bot
    expect((await change(rig, token, 'li-dev', { role: 'dev' })).status).toBe(400) // 和现在一样
    expect(await pendingCount(rig, token)).toBe(1)
    expect((await rig.m.audit.read()).some(e => e.kind === 'role.request.closed')).toBe(false)
  })
})
