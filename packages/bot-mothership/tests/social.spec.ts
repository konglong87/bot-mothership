import { describe, expect, it } from 'vitest'
import { api, bots, connect, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'
import { openPush } from './sse.ts'

const patch = (rig: Rig, token: string, body: unknown) => api(rig, 'PATCH', '/v1/me/settings', { token, body })
const adm = (rig: Rig, token: string, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => api(rig, method, `/admin/v1/${path}`, { token, ...(body !== undefined ? { body } : {}) })

async function pair() {
  const rig = await startRig()
  const b = await bots(rig, [['li-dev', 'backend', 'local', 'lilei'], ['zhang-fe', 'frontend', 'local', 'zhangsan'], ['wang-qa', 'qa', 'local', 'wangwu']])
  return { rig, a: b['li-dev']!, z: b['zhang-fe']!, w: b['wang-qa']!, zt: rig.tokens.get('zhang-fe')!, at: rig.tokens.get('li-dev')! }
}

describe('收发设置（18.2）：GET/PATCH /v1/me/settings、my_settings_get / my_settings_set', () => {
  it('默认值；只改给出的项；格式不对被拒；MCP 工具和 REST 是同一份', async () => {
    const { rig, z, zt } = await pair()
    const def = await api(rig, 'GET', '/v1/me/settings', { token: zt })
    expect(def.body).toEqual({ directory: 'team', presence: 'show', accept: 'all', allowlist: [], contactRequests: 'on', blocked: [], pickup: 'auto', snapshot: { enabled: true, at: '21:00', visibility: 'private' } })
    const r = await patch(rig, zt, { accept: 'allowlist', allowlist: ['li-dev', 'li-dev', 'wang-qa'], directory: 'role' })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ accept: 'allowlist', allowlist: ['li-dev', 'wang-qa'], directory: 'role', presence: 'show' })
    expect((await z.call('my_settings_get')).data).toMatchObject({ accept: 'allowlist', directory: 'role' })
    expect((await z.call('my_settings_set', { presence: 'invisible' })).data).toMatchObject({ presence: 'invisible', accept: 'allowlist' })
    for (const bad of [{ accept: 'maybe' }, { directory: 'x' }, { allowlist: 'li-dev' }, { allowlist: ['../x'] }, { dndUntil: 'tomorrow' }, { nope: 1 }, {}, []]) expect((await patch(rig, zt, bad)).status).toBe(400)
    expect((await api(rig, 'DELETE' as never, '/v1/me/settings', { token: zt })).status).toBe(405)
    expect((await api(rig, 'GET', '/v1/me/settings')).status).toBe(401)
    expect((await rig.m.audit.read()).filter(e => e.kind === 'settings.update')).toHaveLength(2)
  })

  it('不接收：发件方立即得到 RECIPIENT_NOT_ACCEPTING（中英文）；改回来就能发', async () => {
    const { rig, a, z, zt } = await pair()
    await patch(rig, zt, { accept: 'none' })
    const r = await a.call('notify', { to: 'zhang-fe', body: '你好' })
    expect(r).toMatchObject({ isError: true, data: { code: 'RECIPIENT_NOT_ACCEPTING' } })
    expect(r.data.message).toContain('对方目前不接收消息')
    expect(r.data.message).toContain('not accepting')
    expect((await z.call('inbox_pull')).data.count).toBe(0)
    expect((await rig.m.audit.read()).some(e => e.kind === 'message.rejected' && e.code === 'RECIPIENT_NOT_ACCEPTING')).toBe(true)
    await patch(rig, zt, { accept: 'all' })
    expect((await a.call('notify', { to: 'zhang-fe', body: '你好' })).isError).toBe(false)
  })

  it('只收白名单：不在单里 → NOT_IN_ALLOWLIST（提示联系请求）；在单里的、回答、管理员公告、系统消息不受限', async () => {
    const { rig, a, z, w, zt } = await pair()
    await patch(rig, zt, { accept: 'allowlist', allowlist: ['wang-qa'] })
    const no = await a.call('ask', { to: 'zhang-fe', body: '能帮个忙吗' })
    expect(no.data.code).toBe('NOT_IN_ALLOWLIST')
    expect(no.data.message).toContain('contact_request')
    expect((await w.call('notify', { to: 'zhang-fe', body: '在白名单里' })).isError).toBe(false)
    // zhang-fe 之前问过 li-dev，li-dev 回答：回答不受 zhang-fe 设置限制
    await patch(rig, rig.tokens.get('li-dev')!, { accept: 'all' })
    const asked = await z.call('ask', { to: 'li-dev', body: '你在吗' })
    const pulled = await a.call('inbox_pull')
    expect((await a.call('answer', { replyTo: asked.data.id, body: '在' })).isError).toBe(false)
    expect(pulled.data.count).toBe(1)
    // 管理员公告、系统消息照常送达
    const admin = (await rig.m.adminTokens.create('lilei')).token
    const bc = await adm(rig, admin, 'POST', 'broadcasts', { body: '周知一下', target: { bots: ['zhang-fe'] } })
    expect(bc.status).toBe(200)
    await rig.m.mailbox.systemNotify({ kind: 'bot', id: 'zhang-fe' }, '系统通知', undefined, { actor: { kind: 'bot', id: 'mothership' } })
    const got = (await z.call('inbox_pull')).data.messages.map((m: { kind: string; from: string }) => `${m.kind}:${m.from}`)
    expect(got).toEqual(expect.arrayContaining(['notify:bot:w'.replace('bot:w', 'bot:wang-qa'), 'answer:bot:li-dev', 'broadcast:admin:lilei', 'notify:system']))
  })

  it('勿扰：发件方得到 status: queued_dnd；勿扰期间只领公告和系统消息、不响门铃；结束（到点或提前改回）后才送达、才响铃', async () => {
    const { rig, a, z, zt } = await pair()
    const until = new Date(rig.clock.ms + 3_600_000).toISOString()
    expect((await patch(rig, zt, { accept: 'dnd', dndUntil: until })).body).toMatchObject({ accept: 'dnd', dndUntil: until })
    const sse = await openPush(rig, zt, 'i1')
    await sse.waitFor(1) // ready
    const sent = await a.call('notify', { to: 'zhang-fe', body: '勿扰中的消息' })
    expect(sent.isError).toBe(false)
    expect(sent.data.status).toBe('queued_dnd')
    expect(sent.data.note).toContain('勿扰')
    await new Promise(r => setTimeout(r, 120))
    expect(sse.events.filter(e => e.event === 'message')).toHaveLength(0) // 没响门铃
    expect((await z.call('inbox_pull')).data.count).toBe(0) // 排队，领不到
    // 管理员公告在勿扰期间照常响铃、照常领取
    const admin = (await rig.m.adminTokens.create('lilei')).token
    await adm(rig, admin, 'POST', 'broadcasts', { body: '紧急周知', target: { bots: ['zhang-fe'] } })
    await sse.waitFor(2)
    expect(sse.events.filter(e => e.event === 'message').map(e => e.data.kind)).toEqual(['broadcast'])
    expect((await z.call('inbox_pull')).data.messages.map((m: { kind: string }) => m.kind)).toEqual(['broadcast'])
    // 提前改回：补响门铃，消息可领
    await patch(rig, zt, { accept: 'all' })
    await sse.waitFor(3)
    expect(sse.events.filter(e => e.event === 'message').map(e => e.data.kind)).toEqual(['broadcast', 'notify'])
    expect((await z.call('inbox_pull')).data.messages.map((m: { body: string }) => m.body)).toEqual(['勿扰中的消息'])
    sse.close()
  })

  it('勿扰到点自动结束：之后新发的消息是 sent；dndUntil 给 null 清掉', async () => {
    const { rig, a, zt } = await pair()
    await patch(rig, zt, { accept: 'dnd', dndUntil: new Date(rig.clock.ms + 60_000).toISOString() })
    expect((await a.call('notify', { to: 'zhang-fe', body: '一' })).data.status).toBe('queued_dnd')
    rig.clock.ms += 61_000
    expect((await a.call('notify', { to: 'zhang-fe', body: '二' })).data.status).toBe('sent')
    expect((await patch(rig, zt, { accept: 'dnd' })).body.dndUntil).toBeUndefined() // 一直勿扰
    expect((await a.call('notify', { to: 'zhang-fe', body: '三' })).data.status).toBe('queued_dnd')
    expect((await patch(rig, zt, { dndUntil: null })).body.accept).toBe('dnd')
  })

  it('回答不受收件方设置限制，但对方勿扰时同样排队（status: queued_dnd），勿扰结束才领得到', async () => {
    const { rig, a, z, zt } = await pair()
    const asked = await z.call('ask', { to: 'li-dev', body: '你在吗' })
    await a.call('inbox_pull')
    await patch(rig, zt, { accept: 'none' })
    const none = await a.call('answer', { replyTo: asked.data.id, body: '在，对方不接收时回答也能送达' })
    expect(none.isError).toBe(false) // 不接收也能收到对自己提问的回答
    expect(none.data.status).toBe('sent')
    await z.call('inbox_pull')
    const asked2 = await z.call('ask', { to: 'li-dev', body: '再问一次' })
    await a.call('inbox_pull')
    await patch(rig, zt, { accept: 'dnd' })
    const dnd = await a.call('answer', { replyTo: asked2.data.id, body: '勿扰中的回答' })
    expect(dnd.data.status).toBe('queued_dnd')
    expect((await z.call('inbox_pull')).data.count).toBe(0)
    await patch(rig, zt, { accept: 'all' })
    expect((await z.call('inbox_pull')).data.messages.map((m: { body: string }) => m.body)).toEqual(['勿扰中的回答'])
  })

  it('隐身：名录里显示离线（自己和同主人的 bot 看真实的）；消息照常投递。名录可见：hidden 只有主人的 bot 看得到，role 只有同角色和主人的 bot 看得到', async () => {
    const { rig, a, z, w, zt } = await pair()
    await rig.add('zhang-pm', 'frontend', 'local', 'zhangsan') // 同主人、同角色
    await rig.m.registry.acquireLease('zhang-fe', 'i1', 60_000)
    const list = async (c: typeof a) => (await c.call('bot_directory')).data.bots as Array<{ id: string; online: boolean; lastSeenAt: string | null }>
    expect((await list(a)).find(x => x.id === 'zhang-fe')?.online).toBe(true)
    await patch(rig, zt, { presence: 'invisible' })
    const seen = (await list(a)).find(x => x.id === 'zhang-fe')!
    expect(seen).toMatchObject({ online: false, lastSeenAt: null })
    expect((await list(z)).find(x => x.id === 'zhang-fe')?.online).toBe(true) // 自己看得到
    expect((await a.call('notify', { to: 'zhang-fe', body: '照常投递' })).data.status).toBe('sent')
    expect((await z.call('inbox_pull')).data.count).toBe(1)

    await patch(rig, zt, { directory: 'role' })
    expect((await list(a)).map(x => x.id)).not.toContain('zhang-fe') // li-dev 是 backend，不同角色
    expect((await list(w)).map(x => x.id)).not.toContain('zhang-fe')
    const fe = await connect(rig, await rig.add('wu-fe', 'frontend', 'local', 'wuwu'))
    expect((await list(fe)).map(x => x.id)).toContain('zhang-fe') // 同角色
    await patch(rig, zt, { directory: 'hidden' })
    expect((await list(fe)).map(x => x.id)).not.toContain('zhang-fe')
    const mine = await connect(rig, rig.tokens.get('zhang-pm')!)
    expect((await list(mine)).map(x => x.id)).toContain('zhang-fe') // 主人名下的 bot 看得到
    expect((await api(rig, 'GET', '/v1/directory', { token: rig.tokens.get('li-dev')! })).body.bots.map((x: { id: string }) => x.id)).not.toContain('zhang-fe')
    // 隐藏的 bot 别人知道 id 仍可按 accept 规则发
    expect((await a.call('notify', { to: 'zhang-fe', body: '知道 id 还是能发' })).isError).toBe(false)
    // 管理员看得到真实情况
    const admin = (await rig.m.adminTokens.create('lilei')).token
    expect(((await adm(rig, admin, 'GET', 'bots')).body.bots as Array<{ id: string }>).map(x => x.id)).toContain('zhang-fe')
  })

  it('管理员可以覆盖：GET / PATCH /admin/v1/bots/:id/settings，写审计；bot 令牌进不了', async () => {
    const { rig, zt } = await pair()
    const admin = (await rig.m.adminTokens.create('lilei')).token
    expect((await adm(rig, zt, 'GET', 'bots/zhang-fe/settings')).status).toBe(401)
    expect((await adm(rig, admin, 'GET', 'bots/nope/settings')).status).toBe(404)
    const r = await adm(rig, admin, 'PATCH', 'bots/zhang-fe/settings', { accept: 'none', reason: '被举报，先别收' })
    expect(r.status).toBe(200)
    expect(r.body.settings.accept).toBe('none')
    expect((await api(rig, 'GET', '/v1/me/settings', { token: zt })).body.accept).toBe('none')
    expect((await adm(rig, admin, 'PATCH', 'bots/zhang-fe/settings', { accept: 'bad' })).status).toBe(400)
    const e = (await rig.m.audit.read()).filter(x => x.kind === 'admin.bot.settings')
    expect(e).toHaveLength(1)
    expect(e[0]).toMatchObject({ admin: 'lilei', botId: 'zhang-fe', reason: '被举报，先别收' })
  })
})

describe('联系请求（contact_request / contact_respond）', () => {
  it('白名单外的 bot 发联系请求 → 对方收到 contact_request（门铃照常）→ 同意 → 发件方进白名单、收到通知、能发消息', async () => {
    const { rig, a, z, zt } = await pair()
    await patch(rig, zt, { accept: 'allowlist' })
    const sse = await openPush(rig, zt, 'i1')
    await sse.waitFor(1)
    const req = await a.call('contact_request', { to: 'zhang-fe', text: '想请你看看前端联调的事' })
    expect(req.isError).toBe(false)
    expect(req.data).toMatchObject({ to: 'bot:zhang-fe', status: 'sent' })
    await sse.waitFor(2)
    expect(sse.events[1]).toMatchObject({ event: 'message', data: { kind: 'contact_request', from: 'bot:li-dev' } })
    const pulled = (await z.call('inbox_pull')).data.messages[0]
    expect(pulled).toMatchObject({ id: req.data.requestId, kind: 'contact_request', body: '想请你看看前端联调的事' })
    expect(pulled.hint).toContain('contact_respond')
    // 回应：只有收件方能回应
    expect((await a.call('contact_respond', { requestId: req.data.requestId, accept: true })).data.code).toBe('UNKNOWN_REQUEST')
    expect((await z.call('contact_respond', { requestId: 'MSG-nope', accept: true })).data.code).toBe('UNKNOWN_REQUEST')
    const ok = await z.call('contact_respond', { requestId: req.data.requestId, accept: true })
    expect(ok.data).toMatchObject({ accepted: true, sender: 'li-dev' })
    expect((await z.call('contact_respond', { requestId: req.data.requestId, accept: true })).data.code).toBe('ALREADY_RESPONDED')
    expect((await api(rig, 'GET', '/v1/me/settings', { token: zt })).body.allowlist).toEqual(['li-dev'])
    // 发件方收到通知，现在能发消息
    const note = (await a.call('inbox_pull')).data.messages[0]
    expect(note).toMatchObject({ kind: 'notify', from: 'system' })
    expect(note.body).toContain('同意')
    expect((await a.call('notify', { to: 'zhang-fe', body: '现在可以了' })).isError).toBe(false)
    sse.close()
  })

  it('拒绝：不进白名单，发件方收到「没有同意」；每对每天 1 次、≤100 字；对方关了联系请求 → CONTACT_REQUESTS_OFF；被屏蔽 / 不接收也被拒', async () => {
    const { rig, a, z, w, zt } = await pair()
    await patch(rig, zt, { accept: 'allowlist' })
    expect((await a.call('contact_request', { to: 'zhang-fe', text: 'x'.repeat(101) })).isError).toBe(true) // zod 限 100 字
    const r1 = await a.call('contact_request', { to: 'zhang-fe', text: '第一次' })
    const again = await a.call('contact_request', { to: 'zhang-fe', text: '第二次' })
    expect(again).toMatchObject({ isError: true, data: { code: 'RATE_LIMITED' } })
    expect(again.data.message).toContain('每天只能发 1 次')
    expect((await w.call('contact_request', { to: 'zhang-fe', text: '换个人可以' })).isError).toBe(false) // 每对每天 1 次：别的对不受影响
    rig.clock.ms += 86_400_000 + 1000
    expect((await a.call('contact_request', { to: 'zhang-fe', text: '隔天又来' })).isError).toBe(false)
    const declined = await z.call('contact_respond', { requestId: r1.data.requestId, accept: false })
    expect(declined.data.accepted).toBe(false)
    expect((await api(rig, 'GET', '/v1/me/settings', { token: zt })).body.allowlist).toEqual([])
    expect((await a.call('inbox_pull')).data.messages.some((m: { body: string }) => m.body.includes('没有同意'))).toBe(true)
    expect((await a.call('notify', { to: 'zhang-fe', body: '还是不行' })).data.code).toBe('NOT_IN_ALLOWLIST')

    await patch(rig, zt, { contactRequests: 'off' })
    expect((await w.call('contact_request', { to: 'zhang-fe', text: '再来' })).data.code).toBe('CONTACT_REQUESTS_OFF')
    const w2 = await connect(rig, await rig.add('xu-qa', 'qa', 'local', 'xuxu'))
    const off = await w2.call('contact_request', { to: 'zhang-fe', text: '可以吗' })
    expect(off.data.code).toBe('CONTACT_REQUESTS_OFF')
    expect(off.data.message).toContain('不接收联系请求')
    // 联系请求只能发给 bot
    expect((await a.call('contact_request', { to: 'role:qa', text: 'x' })).data.code).toBe('BAD_ADDRESS')
    expect((await a.call('contact_request', { to: 'person:lilei', text: 'x' })).data.code).toBe('BAD_ADDRESS')
    await patch(rig, zt, { contactRequests: 'on', accept: 'none' })
    expect((await connect(rig, await rig.add('yu-qa', 'qa', 'local', 'yuyu'))).call('contact_request', { to: 'zhang-fe', text: '你好' })).resolves.toMatchObject({ data: { code: 'RECIPIENT_NOT_ACCEPTING' } })
  })

  it('external 不能发起联系请求（工具不存在）', async () => {
    const rig = await startRig()
    const ext = await connect(rig, await rig.add('ext-cc', 'assistant', 'external', 'lilei'))
    const names = (await ext.client.listTools()).tools.map(t => t.name)
    expect(names).not.toContain('contact_request')
    expect(names).toContain('contact_respond')
  })
})

describe('屏蔽和举报（block_bot / unblock_bot / report_bot）', () => {
  it('屏蔽：对方发来的被拒，文案和「不接收」一样（不暴露被屏蔽）；对方的回答仍然收；取消屏蔽恢复；不能屏蔽自己、不存在的', async () => {
    const { rig, a, z } = await pair()
    expect((await z.call('block_bot', { botId: 'li-dev' })).data).toMatchObject({ blocked: ['li-dev'], changed: true })
    expect((await z.call('block_bot', { botId: 'li-dev' })).data.changed).toBe(false) // 幂等
    const r = await a.call('notify', { to: 'zhang-fe', body: '你好' })
    expect(r.data.code).toBe('BLOCKED')
    expect(r.data.message).toBe((await (async () => { await z.call('my_settings_set', { blocked: [], accept: 'none' }); return a.call('notify', { to: 'zhang-fe', body: '你好 2' }) })()).data.message) // 和「不接收」同一句话
    await z.call('my_settings_set', { accept: 'all', blocked: ['li-dev'] })
    expect((await a.call('contact_request', { to: 'zhang-fe', text: '求解封' })).data.code).toBe('BLOCKED')
    expect((await z.call('unblock_bot', { botId: 'li-dev' })).data).toMatchObject({ blocked: [], changed: true })
    expect((await a.call('notify', { to: 'zhang-fe', body: '解封后' })).isError).toBe(false)
    expect((await z.call('block_bot', { botId: 'zhang-fe' })).data.code).toBe('BAD_INPUT')
    expect((await z.call('block_bot', { botId: 'nobody' })).data.code).toBe('UNKNOWN_BOT')
    expect((await rig.m.audit.read()).filter(e => e.kind === 'bot.block' || e.kind === 'bot.unblock').map(e => e.kind)).toEqual(['bot.block', 'bot.unblock'])
  })

  it('举报：进管理员收件箱（后台「收件箱」看得到）；理由必填；不能举报自己；每天最多 10 次', async () => {
    const { rig, a, z } = await pair()
    const admin = (await rig.m.adminTokens.create('lilei')).token
    expect((await z.call('report_bot', { botId: 'li-dev', reason: '' })).isError).toBe(true)
    expect((await z.call('report_bot', { botId: 'zhang-fe', reason: '我自己' })).data.code).toBe('BAD_INPUT')
    expect((await z.call('report_bot', { botId: 'nobody', reason: 'x' })).data.code).toBe('UNKNOWN_BOT')
    expect((await z.call('report_bot', { botId: 'li-dev', reason: '一直给我发广告' })).data).toEqual({ reported: 'li-dev' })
    const inbox = await adm(rig, admin, 'GET', 'inbox?person=admin')
    expect(inbox.body.messages).toHaveLength(1)
    expect(inbox.body.messages[0]).toMatchObject({ person: 'admin', from: 'system', kind: 'notify' })
    expect(inbox.body.messages[0].body).toContain('zhang-fe')
    expect(inbox.body.messages[0].body).toContain('一直给我发广告')
    expect((await rig.m.audit.read()).some(e => e.kind === 'bot.report' && e.reported === 'li-dev')).toBe(true)
    for (let i = 0; i < 9; i += 1) await z.call('report_bot', { botId: 'li-dev', reason: `又一次 ${i}` })
    expect((await z.call('report_bot', { botId: 'li-dev', reason: '第 11 次' })).data.code).toBe('RATE_LIMITED')
    void a
  })
})

describe('防骚扰：限速和自动隔离（18.3）', () => {
  it('限速：每分钟 / 每天 / 同一对每小时超了立即拒绝（RATE_LIMITED）；窗口过了恢复；系统和管理员公告不受限', async () => {
    const rig = await startRig({ limits: { maxPerMinute: 3, maxPerDay: 5, maxPerPairPerHour: 4, maxPairMessages: 99, repeatCount: 99, fanoutCount: 99 } })
    const b = await bots(rig, [['li-dev', 'backend'], ['zhang-fe', 'frontend', 'local', 'zhangsan'], ['wang-qa', 'qa', 'local', 'wangwu']])
    const a = b['li-dev']!
    for (let i = 0; i < 3; i += 1) expect((await a.call('notify', { to: 'zhang-fe', body: `第 ${i} 条` })).isError).toBe(false)
    const over = await a.call('notify', { to: 'wang-qa', body: '第 4 条' })
    expect(over).toMatchObject({ isError: true, data: { code: 'RATE_LIMITED' } })
    expect(over.data.message).toContain('每分钟最多 3 条')
    expect(over.data.message).toContain('per minute')
    rig.clock.ms += 61_000
    expect((await a.call('notify', { to: 'wang-qa', body: '一分钟后' })).isError).toBe(false) // 窗口过了；这是当天第 4 条、对 wang-qa 第 1 条
    expect((await a.call('notify', { to: 'zhang-fe', body: '第 5 条' })).isError).toBe(false) // 当天第 5 条；对 zhang-fe 第 4 条
    rig.clock.ms += 61_000
    const day = await a.call('notify', { to: 'wang-qa', body: '第 6 条' })
    expect(day.data).toMatchObject({ code: 'RATE_LIMITED' })
    expect(day.data.message).toContain('每天最多 5 条')
    rig.clock.ms += 86_400_000
    // 同一对每小时：第 5 条被拒（上限 4）
    for (let i = 0; i < 5; i += 1) {
      const r = await a.call('notify', { to: 'zhang-fe', body: `隔天 ${i}` })
      expect(r.isError).toBe(i === 4)
      if (i === 4) expect(r.data.message).toContain('每小时最多 4 条')
      rig.clock.ms += 61_000
    }
    // 管理员公告、系统消息照常
    const admin = (await rig.m.adminTokens.create('lilei')).token
    expect((await adm(rig, admin, 'POST', 'broadcasts', { body: '公告', target: { bots: ['li-dev'] } })).status).toBe(200)
    await rig.m.mailbox.systemNotify({ kind: 'bot', id: 'li-dev' }, '系统', undefined, { actor: { kind: 'bot', id: 'mothership' } })
  })

  it('同样的正文 10 分钟内第 3 次 → 自动隔离：这条被拒，bot 被暂停（by: system），通知主人和管理员收件箱，推 paused 和 admin{pause, by: system}；管理员在后台解除后恢复', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['li-dev', 'backend', 'local', 'lilei'], ['zhang-fe', 'frontend', 'local', 'zhangsan'], ['wang-qa', 'qa', 'local', 'wangwu']])
    const a = b['li-dev']!
    const at = rig.tokens.get('li-dev')!
    const sse = await openPush(rig, at, 'i1')
    await sse.waitFor(1)
    const admin = (await rig.m.adminTokens.create('lilei')).token
    expect((await a.call('notify', { to: 'zhang-fe', body: '买买买' })).isError).toBe(false)
    expect((await a.call('notify', { to: 'wang-qa', body: '买买买' })).isError).toBe(false)
    const third = await a.call('notify', { to: 'zhang-fe', body: '买买买' })
    expect(third).toMatchObject({ isError: true, data: { code: 'PAUSED' } })
    expect(third.data.message).toContain('自动隔离')
    expect(third.data.message).toContain('quarantined')
    // 暂停状态：by system，带原因；后台 bot 列表能看到
    const view = (await adm(rig, admin, 'GET', 'bots/li-dev')).body.bot
    expect(view.paused).toMatchObject({ scope: 'bot', by: 'system' })
    expect(view.paused.reason).toContain('相同内容')
    // 门铃：paused + admin{pause, by: system, reason}
    await sse.waitFor(3)
    const evs = sse.events.map(e => e.event)
    expect(evs).toContain('paused')
    expect(sse.events.find(e => e.event === 'admin')?.data).toMatchObject({ action: 'pause', by: 'system', scope: 'bot' })
    expect(sse.events.find(e => e.event === 'admin')?.data.reason).toContain('相同内容')
    // 通知主人和管理员收件箱
    const inbox = await adm(rig, admin, 'GET', 'inbox')
    const people = (inbox.body.messages as Array<{ person: string; body: string }>).filter(m => m.body.includes('系统自动隔离')).map(m => m.person).sort()
    expect(people).toEqual(['admin', 'lilei'])
    expect((await rig.m.audit.read()).some(e => e.kind === 'bot.quarantine' && e.bot === 'li-dev')).toBe(true)
    // 隔离后发不出、收不到
    expect((await a.call('notify', { to: 'zhang-fe', body: '别的内容' })).data.code).toBe('PAUSED')
    expect((await b['zhang-fe']!.call('notify', { to: 'li-dev', body: '给隔离的发' })).data.code).toBe('PAUSED')
    // 管理员解除（后台「紧急停止」页同一个接口）
    expect((await adm(rig, admin, 'POST', 'kill', { scope: 'bot', target: 'li-dev', on: false, reason: '确认是误判' })).status).toBe(200)
    expect((await a.call('notify', { to: 'zhang-fe', body: '解除后' })).isError).toBe(false)
    sse.close()
  })

  it('1 分钟内发给 5 个不同的对象 → 自动隔离；一个对象发多条不算群发；过了窗口重新计', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['li-dev', 'backend', 'local', 'lilei'], ['p1', 'qa', 'local', 'x1'], ['p2', 'qa', 'local', 'x2'], ['p3', 'qa', 'local', 'x3'], ['p4', 'qa', 'local', 'x4'], ['p5', 'qa', 'local', 'x5']])
    const a = b['li-dev']!
    for (const p of ['p1', 'p2', 'p3', 'p4']) expect((await a.call('notify', { to: p, body: `给 ${p}` })).isError).toBe(false)
    rig.clock.ms += 61_000 // 窗口过了：前面 4 个不再算
    expect((await a.call('notify', { to: 'p5', body: '给 p5' })).isError).toBe(false)
    rig.clock.ms += 1000
    for (const p of ['p1', 'p2', 'p3']) expect((await a.call('notify', { to: p, body: `再给 ${p}` })).isError).toBe(false)
    const fifth = await a.call('notify', { to: 'p4', body: '再给 p4' }) // 61s 内第 5 个不同的对象（p5 p1 p2 p3 p4）
    expect(fifth.data).toMatchObject({ code: 'PAUSED' })
    expect((await rig.m.store.admin.listKill())[0]).toMatchObject({ scope: 'bot', target: 'li-dev', by: 'system' })
    expect((await rig.m.store.admin.listKill())[0]!.reason).toContain('群发')
  })
})

describe('暂停 / 恢复的门铃：先推 admin，旧事件也带 by 和 reason', () => {
  it('pause：event 顺序是 admin → paused，paused 的 data 有 by、reason、scope；resume：admin → resumed，resumed 的 data 有 by、reason；重连时的 paused 也带 by', async () => {
    const { rig, at } = await pair()
    const admin = (await rig.m.adminTokens.create('lilei')).token
    const sse = await openPush(rig, at, 'i1')
    await sse.waitFor(1) // ready
    await adm(rig, admin, 'POST', 'kill', { scope: 'bot', target: 'li-dev', on: true, reason: '排查问题' })
    await sse.waitFor(3)
    expect(sse.events.slice(1, 3).map(e => e.event)).toEqual(['admin', 'paused'])
    expect(sse.events[1]!.data).toMatchObject({ action: 'pause', by: 'lilei', reason: '排查问题', scope: 'bot' })
    expect(sse.events[2]!.data).toEqual({ scope: 'bot', reason: '排查问题', by: 'lilei' })
    await adm(rig, admin, 'POST', 'kill', { scope: 'bot', target: 'li-dev', on: false, reason: '已排查' })
    await sse.waitFor(5)
    expect(sse.events.slice(3, 5).map(e => e.event)).toEqual(['admin', 'resumed'])
    expect(sse.events[3]!.data).toMatchObject({ action: 'resume', by: 'lilei', reason: '已排查' })
    expect(sse.events[4]!.data).toEqual({ by: 'lilei', reason: '已排查' })
    sse.close()
    await adm(rig, admin, 'POST', 'kill', { scope: 'bot', target: 'li-dev', on: true, reason: '再停' })
    const again = await openPush(rig, at, 'i2')
    await again.waitFor(2)
    expect(again.events.find(e => e.event === 'paused')?.data).toMatchObject({ scope: 'bot', reason: '再停', by: 'lilei' })
    again.close()
  })
})

describe('强制下线（POST /admin/v1/bots/:id/force-offline）', () => {
  it('先推 admin{disable, reason}，再停用令牌、断开推送、释放租约；撤回它发出的、对方还没领取的消息；通知主人；写审计', async () => {
    const { rig, a, z } = await pair()
    const admin = (await rig.m.adminTokens.create('lilei')).token
    const at = rig.tokens.get('li-dev')!
    const sse = await openPush(rig, at, 'i1')
    await sse.waitFor(1)
    expect(await rig.m.registry.leaseOf('li-dev')).toBeDefined()
    const m1 = await a.call('notify', { to: 'zhang-fe', body: '还没人领取 1' })
    const m2 = await a.call('notify', { to: 'wang-qa', body: '还没人领取 2' })
    const m3 = await a.call('ask', { to: 'zhang-fe', body: '已经被领取的' })
    await z.call('inbox_pull', { limit: 1 }) // 领走 m1 之外的最早一条：m1
    const claimedId = m1.data.id
    void m2
    void m3

    expect((await adm(rig, admin, 'POST', 'bots/li-dev/force-offline', {})).status).toBe(400) // 要写理由
    expect((await adm(rig, admin, 'POST', 'bots/li-dev/force-offline', { reason: '失控', withdraw: 'yes' })).status).toBe(400)
    expect((await adm(rig, admin, 'POST', 'bots/nobody/force-offline', { reason: '失控' })).status).toBe(404)
    expect((await adm(rig, at, 'POST', 'bots/li-dev/force-offline', { reason: '失控' })).status).toBe(401)

    const r = await adm(rig, admin, 'POST', 'bots/li-dev/force-offline', { reason: '失控刷屏', withdraw: true })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, withdrawn: 2 })
    expect(r.body.bot).toMatchObject({ status: 'disabled' })
    // 1. admin 事件先到，2. 然后连接被断开
    await sse.closed
    const admins = sse.events.filter(e => e.event === 'admin')
    expect(admins).toHaveLength(1)
    expect(admins[0]!.data).toMatchObject({ action: 'disable', reason: '失控刷屏', by: 'lilei' })
    // 令牌不再认、租约释放
    expect((await api(rig, 'GET', '/v1/me', { token: at })).status).toBe(401)
    expect(await rig.m.registry.leaseOf('li-dev')).toBeUndefined()
    // 撤回：没被领取的两条变 withdrawn，已领取的那条不动；对方领不到
    const status = async (id: string) => (await rig.m.store.messages.get(id))?.status
    expect(await status(claimedId)).toBe('claimed')
    const wd = (await rig.m.store.messages.search({ status: 'withdrawn', limit: 10 })).map(m => m.recipient).sort()
    expect(wd).toHaveLength(2)
    expect((await b2(rig, 'wang-qa').call('inbox_pull')).data.count).toBe(0)
    // 通知主人 + 审计记数量
    expect((await rig.m.mailbox.personInbox('lilei')).some(m => m.body.includes('强制下线') && m.body.includes('撤回 2 条'))).toBe(true)
    const e = (await rig.m.audit.read()).find(x => x.kind === 'admin.bot.force-offline')
    expect(e).toMatchObject({ admin: 'lilei', botId: 'li-dev', reason: '失控刷屏', withdraw: true, withdrawn: 2 })
    expect((await rig.m.audit.read()).filter(x => x.kind === 'message.withdrawn')).toHaveLength(2)
    // 管理员可以再启用
    expect((await adm(rig, admin, 'POST', 'bots/li-dev/enable', {})).status).toBe(200)
  })

  it('不撤回（withdraw 不给）：消息照常保留；已吊销的 bot 不能强制下线', async () => {
    const { rig, a, z } = await pair()
    const admin = (await rig.m.adminTokens.create('lilei')).token
    await a.call('notify', { to: 'zhang-fe', body: '留着' })
    const r = await adm(rig, admin, 'POST', 'bots/li-dev/force-offline', { reason: '先停掉' })
    expect(r.body.withdrawn).toBe(0)
    expect((await z.call('inbox_pull')).data.count).toBe(1)
    await rig.m.registry.revoke('wang-qa')
    expect((await adm(rig, admin, 'POST', 'bots/wang-qa/force-offline', { reason: '已吊销' })).status).toBe(409)
  })
})

const b2 = (rig: Rig, id: string) => {
  // 给已经建好的 bot 再连一个 MCP 客户端（令牌在 rig.tokens 里）
  let c: Awaited<ReturnType<typeof connect>> | undefined
  return {
    call: async (name: string, args: Record<string, unknown> = {}) => (c ??= await connect(rig, rig.tokens.get(id)!)).call(name, args)
  }
}
