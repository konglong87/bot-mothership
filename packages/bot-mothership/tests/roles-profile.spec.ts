import { describe, expect, it } from 'vitest'
import type { Ctx } from '../src/collab/types.ts'
import { api, connect, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const admin: Ctx = { actor: { kind: 'person', id: 'admin1' } }
// 1x1 的 png（解码后很小）
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const start = (rig: Rig, over: Record<string, unknown> = {}) => api(rig, 'POST', '/v1/device/start', { body: { client: { name: 'dsh-plugin', version: '0.1.0' }, localBotId: 'local-dev', profile: { displayName: '小李的前端助手' }, ...over } })
const adm = (rig: Rig, token: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown) => api(rig, method, `/admin/v1/${path}`, { token, ...(body !== undefined ? { body } : {}) })

async function setup() {
  const rig = await startRig()
  const token = (await rig.m.adminTokens.create('lilei')).token
  return { rig, token }
}

describe('角色清单（18.4）', () => {
  it('默认 7 个：产品、UI 设计、前端、后端、测试、审核、个人助手；bot 令牌能读（GET /v1/roles），没令牌 401', async () => {
    const { rig } = await setup()
    const bot = await rig.add('li-fe', 'frontend')
    const r = await api(rig, 'GET', '/v1/roles', { token: bot })
    expect(r.status).toBe(200)
    expect(r.body.roles.map((x: { key: string }) => x.key)).toEqual(['product', 'ui-design', 'frontend', 'backend', 'qa', 'review', 'assistant', 'lead'])
    expect(r.body.roles[0]).toEqual({ key: 'product', label: '产品', description: '写需求、定优先级' })
    expect((await api(rig, 'GET', '/v1/roles')).status).toBe(401)
    expect((await api(rig, 'POST', '/v1/roles', { token: bot, body: {} })).status).toBe(405)
  })

  it('管理员增删改：key 要合规、不能重复、不能占用旧版名；改 label / description / step；还有 bot 在用不让删；bot 令牌进不了', async () => {
    const { rig, token } = await setup()
    const bot = await rig.add('li-fe', 'frontend')
    expect((await adm(rig, bot, 'GET', 'roles')).status).toBe(401)
    const made = await adm(rig, token, 'POST', 'roles', { key: 'data-analyst', label: '数据分析', description: '看数据、出报表' })
    expect(made.status).toBe(200)
    expect(made.body.role).toEqual({ key: 'data-analyst', label: '数据分析', description: '看数据、出报表', step: null })
    expect((await adm(rig, token, 'POST', 'roles', { key: 'data-analyst', label: 'x' })).status).toBe(409)
    expect((await adm(rig, token, 'POST', 'roles', { key: 'Bad Key', label: 'x' })).status).toBe(400)
    expect((await adm(rig, token, 'POST', 'roles', { key: 'dev', label: 'x' })).status).toBe(409) // 旧版保留名
    expect((await adm(rig, token, 'POST', 'roles', { key: 'ok-key', label: '' })).status).toBe(400)
    expect((await adm(rig, token, 'POST', 'roles', { key: 'ok-key', label: 'x', step: 'boss' })).status).toBe(400)

    const patched = await adm(rig, token, 'PATCH', 'roles/data-analyst', { label: '数据', step: 'dev' })
    expect(patched.body.role).toMatchObject({ label: '数据', step: 'dev', description: '看数据、出报表' })
    expect((await adm(rig, token, 'PATCH', 'roles/nope', { label: 'x' })).status).toBe(404)

    const list = await adm(rig, token, 'GET', 'roles')
    expect(list.body.roles.find((r: { key: string }) => r.key === 'frontend').bots).toBe(1)

    // 有 bot 在用：删不掉
    const busy = await adm(rig, token, 'DELETE', 'roles/frontend')
    expect(busy.status).toBe(409)
    expect(busy.body.message).toContain('li-fe')
    expect((await adm(rig, token, 'DELETE', 'roles/data-analyst')).status).toBe(200)
    expect((await adm(rig, token, 'DELETE', 'roles/data-analyst')).status).toBe(404)
    const audit = (await rig.m.audit.read()).map(e => e.kind)
    expect(audit).toEqual(expect.arrayContaining(['admin.role.create', 'admin.role.update', 'admin.role.delete']))
  })

  it('注册只认清单里的 key（和旧版的 requirement / design / dev）；担任审核环节的角色只能是 hosted', async () => {
    const { rig, token } = await setup()
    await expect(rig.m.registry.register({ id: 'x-bot', owner: 'lilei', role: 'boss', trust: 'local' })).rejects.toMatchObject({ code: 'BAD_ROLE' })
    await rig.m.registry.register({ id: 'a-bot', owner: 'lilei', role: 'backend', trust: 'local' })
    await rig.m.registry.register({ id: 'legacy-bot', owner: 'lilei', role: 'dev', trust: 'local' })
    await expect(rig.m.registry.register({ id: 'r-bot', owner: 'lilei', role: 'review', trust: 'local' })).rejects.toMatchObject({ code: 'TRUST_ROLE_MISMATCH' })
    // 自定义角色标明担任审核环节，同样只能 hosted
    await adm(rig, token, 'POST', 'roles', { key: 'security-review', label: '安全审核', step: 'review' })
    await expect(rig.m.registry.register({ id: 's-bot', owner: 'lilei', role: 'security-review', trust: 'external' })).rejects.toMatchObject({ code: 'TRUST_ROLE_MISMATCH' })
    await rig.m.registry.register({ id: 's-bot', owner: 'lilei', role: 'security-review', trust: 'hosted' })
  })

  it('按角色交接读清单：role:<key> 寻址；清单里标了环节的角色担任路由里的设计 / 开发；旧写法 role:dev 也能找到前端', async () => {
    const { rig } = await setup()
    await rig.add('li-fe', 'frontend')
    await rig.add('wang-ui', 'ui-design')
    const sender = await connect(rig, await rig.add('zhang-pm', 'product', 'local', 'zhangsan'))
    // role:<清单 key>
    const a = await sender.call('notify', { to: 'role:frontend', body: '看一下 A' })
    expect(a.isError).toBe(false)
    expect(a.data.to).toBe('bot:li-fe')
    // 旧写法：role:design → 担任设计环节的角色（ui-design）
    expect((await sender.call('notify', { to: 'role:design', body: '看一下 B' })).data.to).toBe('bot:wang-ui')
    expect((await sender.call('notify', { to: 'role:dev', body: '看一下 C' })).data.to).toBe('bot:li-fe')
    // 不在清单里、个人助手都不能按角色寻址
    expect((await sender.call('notify', { to: 'role:boss', body: 'x1' })).data.code).toBe('BAD_ADDRESS')
    expect((await sender.call('notify', { to: 'role:assistant', body: 'x2' })).data.code).toBe('BAD_ADDRESS')
    expect((await sender.call('notify', { to: 'role:qa', body: 'x3' })).data.code).toBe('NO_RECIPIENT') // 在清单里但现在没有 bot

    // 协作层路由：需求确认 → 设计环节 → ui-design 的 bot；设计确认 → 开发环节 → frontend 的 bot
    const ctx: Ctx = { actor: { kind: 'person', id: 'lilei' } }
    const put = async (type: 'requirement' | 'design') => {
      const m = await rig.m.collab.store.put({ actor: { kind: 'bot', id: 'zhang-pm' } }, { project: 'proj', workItem: 'REQ-R001', type, content: `# ${type}` })
      await rig.m.collab.store.confirm(ctx, `REQ-R001/${type}@v${m.version}`)
      return `REQ-R001/${type}@v${m.version}`
    }
    await rig.m.refreshRoles()
    expect((await rig.m.collab.handoffs.decide(ctx, await put('requirement'), 'template')).decision.target).toMatchObject({ kind: 'bot', id: 'wang-ui' })
    expect((await rig.m.collab.handoffs.decide(ctx, await put('design'), 'template')).decision.target).toMatchObject({ kind: 'bot', id: 'li-fe' })
  })
})

describe('接入资料（18.4）：start 带 profile，批准时管理员可改角色', () => {
  it('profile 里的昵称、头像、简介、角色进请求；批准时没指定角色就用申请里的，bot 带上头像；名录显示 avatar 和 role{key,label}', async () => {
    const { rig, token } = await setup()
    const s = await start(rig, { profile: { displayName: '小李的前端助手', avatar: TINY_PNG, description: '写页面', role: 'frontend' }, wantBotId: 'li-fe' })
    expect(s.status).toBe(200)
    const list = await adm(rig, token, 'GET', 'devices')
    expect(list.body.devices[0]).toMatchObject({ displayName: '小李的前端助手', avatar: TINY_PNG, description: '写页面', role: 'frontend' })
    const ok = await adm(rig, token, 'POST', `devices/${s.body.userCode}/approve`, { botId: 'li-fe', owner: 'lilei' }) // 没指定角色
    expect(ok.status).toBe(200)
    expect(await rig.m.registry.get('li-fe')).toMatchObject({ role: 'frontend', displayName: '小李的前端助手', avatar: TINY_PNG, description: '写页面' })
    const got = await api(rig, 'POST', '/v1/device/token', { body: { deviceCode: s.body.deviceCode } })
    const dir = await api(rig, 'GET', '/v1/directory', { token: got.body.token })
    expect(dir.body.bots[0]).toMatchObject({ id: 'li-fe', displayName: '小李的前端助手', avatar: TINY_PNG, description: '写页面', role: { key: 'frontend', label: '前端' } })
    // MCP 工具 bot_directory 同样
    const c = await connect(rig, got.body.token)
    expect((await c.call('bot_directory', { role: 'frontend' })).data.bots[0].role).toEqual({ key: 'frontend', label: '前端' })
    expect((await c.call('bot_directory', { role: 'nope' })).data.code).toBe('BAD_INPUT')
  })

  it('管理员批准时改角色：以管理员选的为准；审计里记下申请的和批准的', async () => {
    const { rig, token } = await setup()
    const s = await start(rig, { profile: { displayName: '小李', role: 'frontend' } })
    expect((await adm(rig, token, 'POST', `devices/${s.body.userCode}/approve`, { botId: 'li-x', owner: 'lilei', role: 'backend' })).status).toBe(200)
    expect((await rig.m.registry.get('li-x'))?.role).toBe('backend')
    const a = (await rig.m.audit.read()).find(e => e.kind === 'admin.device.approve') as unknown as { role: string; requestedRole: string }
    expect(a).toMatchObject({ role: 'backend', requestedRole: 'frontend' })
  })

  it('申请里没带角色、批准时也没选 → 报错；老写法（顶层 displayName / description）照常能用', async () => {
    const { rig, token } = await setup()
    const old = await api(rig, 'POST', '/v1/device/start', { body: { client: { name: 'p' }, localBotId: 'a', displayName: '老写法', description: '说明' } })
    expect(old.status).toBe(200)
    const none = await adm(rig, token, 'POST', `devices/${old.body.userCode}/approve`, { botId: 'old-bot', owner: 'lilei' })
    expect(none.status).toBe(400)
    expect(none.body.message).toContain('角色')
    expect((await adm(rig, token, 'POST', `devices/${old.body.userCode}/approve`, { botId: 'old-bot', owner: 'lilei', role: 'qa' })).status).toBe(200)
    expect(await rig.m.registry.get('old-bot')).toMatchObject({ displayName: '老写法', description: '说明', role: 'qa', avatar: null })
  })

  it('资料格式：头像只认 https 或 ≤64 KB 的 png/jpeg/webp data 链接；角色要在清单里；文字不许控制字符；profile 优先于顶层', async () => {
    const { rig } = await setup()
    const bad = async (profile: Record<string, unknown>) => (await start(rig, { profile: { displayName: 'x', ...profile } })).status
    expect(await bad({ avatar: 'http://example.com/a.png' })).toBe(400)
    expect(await bad({ avatar: 'https://user:pw@example.com/a.png' })).toBe(400)
    expect(await bad({ avatar: 'javascript:alert(1)' })).toBe(400)
    expect(await bad({ avatar: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' })).toBe(400)
    expect(await bad({ avatar: `data:image/png;base64,${'A'.repeat(90_000)}` })).toBe(400) // 解码后 ≈ 67 KB
    expect(await bad({ avatar: 'data:image/png;base64,@@@' })).toBe(400)
    expect(await bad({ role: 'boss' })).toBe(400)
    expect(await bad({ description: 'a\nb' })).toBe(400)
    expect(await bad({ avatar: 'https://example.com/a.png' })).toBe(200)
    expect(await bad({ avatar: `data:image/webp;base64,${'A'.repeat(80_000)}` })).toBe(200) // 解码后 ≈ 60 KB
    expect((await start(rig, { profile: undefined, displayName: undefined })).status).toBe(400) // 一个名字都没有
    const both = await start(rig, { displayName: '顶层', profile: { displayName: '资料里的' } })
    expect((await rig.m.deviceLogin.list()).find(v => v.request.userCode === both.body.userCode)?.request.displayName).toBe('资料里的')
  })
})

describe('成员改资料（PATCH /v1/me/profile）和改角色申请（POST /v1/me/role-request）', () => {
  it('改昵称、头像、简介直接生效并写审计；给 null 清掉；字段不对被拒', async () => {
    const { rig } = await setup()
    const t = await rig.add('li-fe', 'frontend')
    const patch = (body: unknown) => api(rig, 'PATCH', '/v1/me/profile', { token: t, body })
    const r = await patch({ displayName: '新名字', avatar: TINY_PNG, description: '新简介' })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, displayName: '新名字', avatar: TINY_PNG, description: '新简介' })
    expect(await rig.m.registry.get('li-fe')).toMatchObject({ displayName: '新名字', avatar: TINY_PNG, description: '新简介' })
    expect((await patch({ avatar: null, description: '' })).status).toBe(200)
    expect(await rig.m.registry.get('li-fe')).toMatchObject({ displayName: '新名字', avatar: null, description: null })
    expect((await patch({})).status).toBe(400)
    expect((await patch({ role: 'backend' })).status).toBe(400) // 角色不能直接改
    expect((await patch({ displayName: 'a\u001b[2J' })).status).toBe(400)
    expect((await patch({ avatar: 'http://img.example.com/a.png' })).status).toBe(400)
    expect((await patch([])).status).toBe(400)
    expect((await api(rig, 'GET', '/v1/me/profile', { token: t })).status).toBe(405)
    expect((await api(rig, 'PATCH', '/v1/me/profile', { body: {} })).status).toBe(401)
    const e = (await rig.m.audit.read()).filter(x => x.kind === 'profile.update')
    expect(e).toHaveLength(2)
    expect(e[0]).toMatchObject({ actor: { kind: 'bot', id: 'li-fe' }, bot: 'li-fe', fields: ['displayName', 'description', 'avatar'] })
    const me = await api(rig, 'GET', '/v1/me', { token: t })
    expect(me.body).toMatchObject({ displayName: '新名字', avatar: null, role: 'frontend' })
  })

  it('改角色：提交申请 → 后台「待批准」能看到 → 批准后生效并通知主人；拒绝要写理由；同一个 bot 只留最新一条', async () => {
    const { rig, token } = await setup()
    const t = await rig.add('li-fe', 'frontend', 'local', 'lilei')
    const req = (body: unknown) => api(rig, 'POST', '/v1/me/role-request', { token: t, body })
    expect((await req({ role: 'boss' })).status).toBe(400)
    expect((await req({ role: 'frontend' })).status).toBe(400) // 就是现在的角色
    expect((await req({})).status).toBe(400)
    const r1 = await req({ role: 'backend', reason: '最近在写接口' })
    expect(r1.status).toBe(200)
    expect(r1.body).toMatchObject({ ok: true, status: 'pending', role: 'backend' })
    const r2 = await req({ role: 'qa' }) // 改主意：替换那条，不另起
    expect(r2.body.requestId).toBe(r1.body.requestId)

    const list = await adm(rig, token, 'GET', 'role-requests')
    expect(list.body.requests).toHaveLength(1)
    expect(list.body.requests[0]).toMatchObject({ botId: 'li-fe', owner: 'lilei', fromRole: 'frontend', toRole: 'qa', toRoleLabel: '测试', status: 'pending' })
    expect((await adm(rig, token, 'GET', 'overview')).body.pending.roleRequests).toBe(1)
    expect((await adm(rig, token, 'GET', 'role-requests?status=bad')).status).toBe(400)

    expect((await adm(rig, token, 'POST', `role-requests/${r1.body.requestId}/reject`, {})).status).toBe(400) // 拒绝要写理由
    const rej = await adm(rig, token, 'POST', `role-requests/${r1.body.requestId}/reject`, { reason: '先不换' })
    expect(rej.status).toBe(200)
    expect((await rig.m.registry.get('li-fe'))?.role).toBe('frontend') // 没变
    expect((await adm(rig, token, 'POST', `role-requests/${r1.body.requestId}/approve`, {})).status).toBe(409) // 处理过了

    const r3 = await req({ role: 'backend' })
    expect(r3.body.requestId).not.toBe(r1.body.requestId)
    const ok = await adm(rig, token, 'POST', `role-requests/${r3.body.requestId}/approve`, {})
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ botId: 'li-fe', role: 'backend' })
    expect((await rig.m.registry.get('li-fe'))?.role).toBe('backend')
    expect((await adm(rig, token, 'GET', 'overview')).body.pending.roleRequests).toBe(0)
    expect((await adm(rig, token, 'GET', 'role-requests?status=all')).body.requests).toHaveLength(2)
    // 通知了主人（两次：拒绝、批准）
    const mail = await rig.m.mailbox.personInbox('lilei')
    expect(mail.map(m => m.body).join('\n')).toContain('li-fe')
    expect(mail.some(m => m.body.includes('改为 backend'))).toBe(true)
    expect(mail.some(m => m.body.includes('没有批准：先不换'))).toBe(true)
    expect((await rig.m.audit.read()).map(e => e.kind)).toEqual(expect.arrayContaining(['role.request', 'role.approve', 'role.reject']))
  })

  it('关键链路角色（审核）external / local 的 bot 不能申请；申请的角色后来从清单里删了，批准时被拒', async () => {
    const { rig, token } = await setup()
    const t = await rig.add('li-fe', 'frontend')
    expect((await api(rig, 'POST', '/v1/me/role-request', { token: t, body: { role: 'review' } })).status).toBe(400)
    await adm(rig, token, 'POST', 'roles', { key: 'temp-role', label: '临时' })
    const r = await api(rig, 'POST', '/v1/me/role-request', { token: t, body: { role: 'temp-role' } })
    await adm(rig, token, 'DELETE', 'roles/temp-role') // 删角色会把挂着的申请标成拒绝
    const late = await adm(rig, token, 'POST', `role-requests/${r.body.requestId}/approve`, {})
    expect(late.status).toBe(409)
  })
})
