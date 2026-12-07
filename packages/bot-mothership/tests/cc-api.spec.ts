import { describe, expect, it } from 'vitest'
import { api, bots, connect, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const person = (id: string) => ({ actor: { kind: 'person' as const, id } })
const admin = async (rig: Rig) => (await rig.m.adminTokens.create('boss')).token
const adm = (rig: Rig, token: string, method: 'GET' | 'POST', path: string, body?: unknown) => api(rig, method, `/admin/v1/${path}`, { token, ...(body !== undefined ? { body } : {}) })

describe('GET /v1/inbox/summary：只看不领', () => {
  it('返回 { unread, items }，从新到旧；preview ≤ 80 字；不改消息状态（之后 inbox_pull 照样全领到）', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['li-dev', 'dev', 'local', 'lilei'], ['wang-dev', 'dev', 'local', 'wangwu']])
    const long = '这是一条很长的消息，'.repeat(20)
    await b['wang-dev']!.call('notify', { to: 'li-dev', body: '第一条' })
    rig.clock.ms += 1000
    await b['wang-dev']!.call('ask', { to: 'li-dev', body: long })
    rig.clock.ms += 1000
    await b['wang-dev']!.call('notify', { to: 'li-dev', body: '第三条\n带换行' })

    const r = await api(rig, 'GET', '/v1/inbox/summary', { token: rig.tokens.get('li-dev')! })
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect(r.body.unread).toBe(3)
    expect(r.body.items.map((i: any) => i.preview.slice(0, 3))).toEqual(['第三条', '这是一', '第一条'])
    expect(r.body.items[0]).toEqual({ id: expect.stringMatching(/^MSG-/), kind: 'notify', from: { id: 'wang-dev', displayName: 'wang-dev' }, preview: '第三条 带换行', createdAt: new Date(rig.clock.ms).toISOString(), wakeable: true })
    const ask = r.body.items[1]
    expect(ask.kind).toBe('ask')
    expect([...ask.preview]).toHaveLength(80)
    expect(ask.preview.endsWith('…')).toBe(true)
    expect(JSON.stringify(r.body)).not.toContain(long) // 没有全文

    // limit：只取最新的 n 条，unread 仍是总数
    const one = await api(rig, 'GET', '/v1/inbox/summary?limit=1', { token: rig.tokens.get('li-dev')! })
    expect(one.body.items).toHaveLength(1)
    expect(one.body.unread).toBe(3)

    // 只看不领：状态没变，之后 inbox_pull 全领到，领走以后摘要里没有了
    expect((await rig.m.store.messages.get(r.body.items[0].id))?.status).toBe('pending')
    expect((await b['li-dev']!.call('inbox_pull', {})).data.count).toBe(3)
    const after = await api(rig, 'GET', '/v1/inbox/summary', { token: rig.tokens.get('li-dev')! })
    expect(after.body).toEqual({ unread: 0, items: [] })
    const kinds = (await rig.m.audit.read()).filter(e => e.kind === 'message.deliver')
    expect(kinds).toHaveLength(3) // 只有 inbox_pull 写了投递审计，summary 没写
  })

  it('发件人显示名：bot 用显示名、管理员公告和系统消息有名字', async () => {
    const rig = await startRig()
    await rig.m.registry.register({ id: 'li-dev', owner: 'lilei', role: 'dev', trust: 'local' })
    await rig.m.registry.register({ id: 'wang-dev', owner: 'wangwu', role: 'dev', trust: 'local', displayName: '小王的开发助手' })
    rig.tokens.set('li-dev', (await rig.m.registry.rotateToken('li-dev', { graceMs: 0 }))!.token)
    await rig.m.mailbox.send({ kind: 'bot', id: 'wang-dev' }, { kind: 'notify', to: 'li-dev', body: 'hi' }, { actor: { kind: 'bot', id: 'wang-dev' } })
    await rig.m.mailbox.systemNotify({ kind: 'bot', id: 'li-dev' }, '系统通知', undefined, { actor: { kind: 'bot', id: 'mothership' } })
    const r = await api(rig, 'GET', '/v1/inbox/summary', { token: rig.tokens.get('li-dev')! })
    expect(r.body.items.map((i: any) => i.from)).toEqual([{ id: 'system', displayName: '母舰 / Mothership' }, { id: 'wang-dev', displayName: '小王的开发助手' }])
  })

  it('和 inbox_pull 同一套可见规则：勿扰中只看得到管理员公告和系统消息；处理中的不算；过期的不算', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['li-dev', 'dev', 'local', 'lilei'], ['wang-dev', 'dev', 'local', 'wangwu']])
    const tok = rig.tokens.get('li-dev')!
    await b['wang-dev']!.call('notify', { to: 'li-dev', body: '普通消息' })
    await rig.m.mailbox.systemNotify({ kind: 'bot', id: 'li-dev' }, '系统消息', undefined, { actor: { kind: 'bot', id: 'mothership' } })
    expect((await api(rig, 'GET', '/v1/inbox/summary', { token: tok })).body.unread).toBe(2)

    // 勿扰：普通消息先不算
    await rig.m.social.setSettings('li-dev', { accept: 'dnd' }, { actor: { kind: 'bot', id: 'li-dev' } })
    const dnd = await api(rig, 'GET', '/v1/inbox/summary', { token: tok })
    expect(dnd.body.items.map((i: any) => i.preview)).toEqual(['系统消息'])
    expect(dnd.body.unread).toBe(1)
    await rig.m.social.setSettings('li-dev', { accept: 'all' }, { actor: { kind: 'bot', id: 'li-dev' } })

    // 领走（处理中）的不算
    expect((await b['li-dev']!.call('inbox_pull', { limit: 1 })).data.count).toBe(1)
    expect((await api(rig, 'GET', '/v1/inbox/summary', { token: tok })).body.unread).toBe(1)
    // 处理超时没确认：回到可领取，摘要里又有
    rig.clock.ms += 120_000
    expect((await api(rig, 'GET', '/v1/inbox/summary', { token: tok })).body.unread).toBe(2)
    // 处理完（ack）的不再出现
    const pulled = await b['li-dev']!.call('inbox_pull', {})
    await b['li-dev']!.call('inbox_ack', { ids: pulled.data.messages.map((m: any) => m.id) })
    expect((await api(rig, 'GET', '/v1/inbox/summary', { token: tok })).body.unread).toBe(0)
    // 过期（超过保留期没人领）的标成 expired，不再出现
    await b['wang-dev']!.call('notify', { to: 'li-dev', body: '没人领的' })
    expect((await api(rig, 'GET', '/v1/inbox/summary', { token: tok })).body.unread).toBe(1)
    rig.clock.ms += 30 * 86_400_000
    await rig.m.mailbox.maintain({ actor: { kind: 'bot', id: 'mothership' } })
    expect((await api(rig, 'GET', '/v1/inbox/summary', { token: tok })).body.unread).toBe(0)
  })

  it('wakeable / workItem / handoffId：正常、手动接单、预算用完、勿扰四种情况（和门铃同一处判断）', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['li-dev', 'dev', 'local', 'lilei'], ['wang-dev', 'design', 'local', 'wangwu']])
    await rig.m.refreshRoles()
    const tok = rig.tokens.get('li-dev')!
    type Item = { kind: string; wakeable: boolean; workItem?: string; handoffId?: string; preview: string }
    const summary = async () => (await api(rig, 'GET', '/v1/inbox/summary', { token: tok })).body.items as Item[]
    const me = { actor: { kind: 'bot' as const, id: 'li-dev' } }
    const mothership = { actor: { kind: 'bot' as const, id: 'mothership' } }
    const d = await rig.m.collab.store.put({ actor: { kind: 'bot', id: 'x' } }, { project: 'proj', workItem: 'W-5', type: 'design', content: '# 设计' })
    await rig.m.collab.store.confirm(person('boss'), `W-5/design@v${d.version}`)
    const h = await rig.m.collab.handoffs.create(person('boss'), { workItem: 'W-5', trigger: 'template', source: `W-5/design@v${d.version}` })
    expect(h.assignee.id).toBe('li-dev') // 开发环节只有 li-dev
    await rig.m.dispatcher.scan(mothership)
    rig.clock.ms += 1000
    await b['wang-dev']!.call('notify', { to: 'li-dev', body: '普通通知', workItem: 'W-5' })

    // 1. 正常：交接和通知都会响门铃，带工作项；交接带交接编号
    let items = await summary()
    expect(items.map(i => [i.kind, i.wakeable])).toEqual([['notify', true], ['handoff', true]])
    expect(items[0]).toMatchObject({ workItem: 'W-5' })
    expect(items[0]).not.toHaveProperty('handoffId')
    expect(items[1]).toMatchObject({ workItem: 'W-5', handoffId: h.id })

    // 2. 手动接单：只有交接不响（通知照常），消息还在
    await rig.m.social.setSettings('li-dev', { pickup: 'manual' }, me)
    items = await summary()
    expect(items.map(i => [i.kind, i.wakeable])).toEqual([['notify', true], ['handoff', false]])
    await rig.m.social.setSettings('li-dev', { pickup: 'auto' }, me)

    // 3. 今天的唤醒预算用完（上限 1，已经被领取过 1 次）：什么都不响；系统消息不受限
    const admToken = await admin(rig)
    expect((await api(rig, 'PATCH', '/admin/v1/bots/li-dev/settings', { token: admToken, body: { wakeBudget: 1 } })).status).toBe(200)
    expect((await b['li-dev']!.call('inbox_pull', { limit: 1 })).data.count).toBe(1)
    rig.clock.ms += 120_000 // 领取超时，两条都回到可领取
    await rig.m.mailbox.systemNotify({ kind: 'bot', id: 'li-dev' }, '系统消息', undefined, mothership)
    items = await summary()
    expect(items.map(i => [i.kind, i.wakeable])).toEqual([['notify', true], ['notify', false], ['handoff', false]]) // 最新的是系统消息（照响），其余预算用完不响
    expect(items[0]!.preview).toBe('系统消息')
    expect(items[1]!.preview).toBe('普通通知')

    // 4. 勿扰：普通消息根本不出现，只剩系统消息（照响）；门铃的判断也是 dnd
    await rig.m.social.setSettings('li-dev', { accept: 'dnd' }, me)
    items = await summary()
    expect(items.map(i => [i.preview, i.wakeable])).toEqual([['系统消息', true]])
    const verdict = await rig.m.mailbox.bellVerdict('li-dev')
    expect(verdict('bot:wang-dev', 'notify')).toBe('dnd')
    expect(verdict('system', 'notify')).toBeUndefined()
  })

  it('被屏蔽的发件人：发送时就被拒绝，摘要里没有；屏蔽之前已经到的，也一并跟着 inbox_pull 的口径走', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['li-dev', 'dev', 'local', 'lilei'], ['wang-dev', 'dev', 'local', 'wangwu']])
    await b['li-dev']!.call('block_bot', { botId: 'wang-dev' })
    const sent = await b['wang-dev']!.call('notify', { to: 'li-dev', body: '你好' })
    expect(sent.isError).toBe(true)
    expect(sent.data.code).toBe('BLOCKED')
    expect((await api(rig, 'GET', '/v1/inbox/summary', { token: rig.tokens.get('li-dev')! })).body).toEqual({ unread: 0, items: [] })
  })

  it('被紧急停止的 bot：空（和 inbox_pull 一样什么都领不到）；没有令牌 401；limit 不合法 400；POST 405', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['li-dev', 'dev', 'local', 'lilei'], ['wang-dev', 'dev', 'local', 'wangwu']])
    const tok = rig.tokens.get('li-dev')!
    await b['wang-dev']!.call('notify', { to: 'li-dev', body: 'x' })
    expect((await api(rig, 'GET', '/v1/inbox/summary')).status).toBe(401)
    expect((await api(rig, 'GET', '/v1/inbox/summary?limit=0', { token: tok })).status).toBe(400)
    expect((await api(rig, 'GET', '/v1/inbox/summary?limit=abc', { token: tok })).status).toBe(400)
    expect((await api(rig, 'POST', '/v1/inbox/summary', { token: tok, body: {} })).status).toBe(405)
    expect((await api(rig, 'GET', '/v1/inbox/summary?limit=999', { token: tok })).status).toBe(200) // 超过上限按上限取
    await rig.m.kill.set('boss', { scope: 'bot', target: 'li-dev', on: true, reason: '测试' })
    expect((await api(rig, 'GET', '/v1/inbox/summary', { token: tok })).body).toEqual({ unread: 0, items: [], paused: true })
  })
})

describe('POST /v1/me/wakes：唤醒结果上报', () => {
  it('校验、写审计 wake.reported；未知字段忽略；5 种事件都收', async () => {
    const rig = await startRig()
    await bots(rig, [['li-dev', 'dev', 'local', 'lilei']])
    const tok = rig.tokens.get('li-dev')!
    for (const event of ['started', 'done', 'failed', 'waiting_approval', 'idle']) {
      const r = await api(rig, 'POST', '/v1/me/wakes', { token: tok, body: { event, detail: `详情 ${event}`, future: 'x' } })
      expect(r.status).toBe(200)
      expect(r.body).toEqual({ ok: true, workItems: [] })
    }
    const logged = (await rig.m.audit.read()).filter(e => e.kind === 'wake.reported')
    expect(logged.map(e => e.event)).toEqual(['started', 'done', 'failed', 'waiting_approval', 'idle'])
    expect(logged[0]).toMatchObject({ actor: { kind: 'bot', id: 'li-dev' }, detail: '详情 started', clientKind: 'ds-bot' })
    expect(logged[0]).not.toHaveProperty('future')

    const bad = (body: unknown) => api(rig, 'POST', '/v1/me/wakes', { token: tok, body })
    expect((await bad({})).status).toBe(400)
    expect((await bad({ event: 'exploded' })).status).toBe(400)
    expect((await bad({ event: 'done', messageIds: 'MSG-1' })).status).toBe(400)
    expect((await bad({ event: 'done', messageIds: Array.from({ length: 21 }, (_, i) => `MSG-${i}`) })).status).toBe(400)
    expect((await bad({ event: 'done', detail: 'x'.repeat(501) })).status).toBe(400)
    expect((await bad({ event: 'done', detail: '带\u0007控制字符' })).status).toBe(400)
    expect((await bad([])).status).toBe(400)
    expect((await api(rig, 'POST', '/v1/me/wakes', { token: tok, rawBody: '{oops' })).status).toBe(400)
    expect((await api(rig, 'GET', '/v1/me/wakes', { token: tok })).status).toBe(405)
    expect((await api(rig, 'POST', '/v1/me/wakes', { body: { event: 'idle' } })).status).toBe(401)
    expect((await rig.m.audit.read()).filter(e => e.kind === 'wake.reported')).toHaveLength(5) // 校验没过的不写
  })

  it('限流：每个 bot 每分钟 30 次，第 31 次 429；过一分钟恢复；别的 bot 不受影响', async () => {
    const rig = await startRig()
    await bots(rig, [['li-dev', 'dev', 'local', 'lilei'], ['wang-dev', 'dev', 'local', 'wangwu']])
    const post = (id: string) => api(rig, 'POST', '/v1/me/wakes', { token: rig.tokens.get(id)!, body: { event: 'idle' } })
    for (let i = 0; i < 30; i += 1) expect((await post('li-dev')).status).toBe(200)
    const over = await post('li-dev')
    expect(over.status).toBe(429)
    expect(over.body.error).toBe('rate_limited')
    expect((await post('wang-dev')).status).toBe(200)
    rig.clock.ms += 61_000
    expect((await post('li-dev')).status).toBe(200)
    expect((await rig.m.audit.read()).filter(e => e.kind === 'wake.reported' && (e.actor as { id: string }).id === 'li-dev')).toHaveLength(31) // 被限流的不写
  })

  it('按 messageIds / handoffId 关联工作项（只认发给自己 / 派给自己的）；后台工作项时间线显示这些事件', async () => {
    const rig = await startRig()
    await bots(rig, [['li-dev', 'dev', 'local', 'lilei'], ['wang-dev', 'dev', 'local', 'wangwu']])
    await rig.m.refreshRoles()
    const wi = 'W-1'
    const d = await rig.m.collab.store.put({ actor: { kind: 'bot', id: 'x' } }, { project: 'proj', workItem: wi, type: 'design', content: '# 设计' })
    await rig.m.collab.store.confirm(person('boss'), `${wi}/design@v${d.version}`)
    const h = await rig.m.collab.handoffs.create(person('boss'), { workItem: wi, trigger: 'template', source: `${wi}/design@v${d.version}` })
    expect(h.assignee.kind).toBe('bot')
    const assignee = h.assignee.id
    const other = assignee === 'li-dev' ? 'wang-dev' : 'li-dev'
    await rig.m.dispatcher.scan({ actor: { kind: 'bot', id: 'mothership' } })
    const msg = (await rig.m.mailbox.claimable(assignee))[0]!
    expect(msg.workItem).toBe(wi)

    const ok = await api(rig, 'POST', '/v1/me/wakes', { token: rig.tokens.get(assignee)!, body: { event: 'started', messageIds: [msg.id], handoffId: h.id } })
    expect(ok.body).toEqual({ ok: true, workItems: [wi] })
    await api(rig, 'POST', '/v1/me/wakes', { token: rig.tokens.get(assignee)!, body: { event: 'waiting_approval', handoffId: h.id, detail: '要确认设计' } })
    // 别人的消息 / 别人的交接：照记，但不关联到工作项
    const foreign = await api(rig, 'POST', '/v1/me/wakes', { token: rig.tokens.get(other)!, body: { event: 'done', messageIds: [msg.id], handoffId: h.id } })
    expect(foreign.body).toEqual({ ok: true, workItems: [] })
    // 编号不存在：照记
    expect((await api(rig, 'POST', '/v1/me/wakes', { token: rig.tokens.get(assignee)!, body: { event: 'failed', handoffId: 'HO-NOPE-1', messageIds: ['MSG-nope'] } })).body.workItems).toEqual([])

    const token = await admin(rig)
    const detail = await adm(rig, token, 'GET', `work-items/${wi}`)
    expect(detail.status).toBe(200)
    const wakes = detail.body.timeline.filter((e: any) => e.kind === 'wake.reported')
    expect(wakes.map((e: any) => e.summary)).toEqual(['开始处理', '等待批准：要确认设计'])
    expect(wakes[0]).toMatchObject({ actor: { kind: 'bot', id: assignee }, ref: h.id })
  })
})

describe('设备码登录 clientKind', () => {
  const start = (rig: Rig, over: Record<string, unknown> = {}) => api(rig, 'POST', '/v1/device/start', { body: { client: { name: 'claude-code-mothership', version: '0.1.0' }, localBotId: 'cc-1', displayName: '小李的 Claude Code', ...over } })
  const login = async (rig: Rig, over: Record<string, unknown> = {}, bot = { botId: 'li-cc', owner: 'lilei' }) => {
    const s = await start(rig, over)
    expect(s.status).toBe(200)
    await rig.m.deviceLogin.approve(s.body.userCode, { ...bot, role: 'dev', trust: 'local', by: 'boss' }, person('boss'))
    const t = await api(rig, 'POST', '/v1/device/token', { body: { deviceCode: s.body.deviceCode } })
    expect(t.status).toBe(200)
    return t.body as { token: string; botId: string }
  }

  it('缺省 ds-bot（老插件不受影响）；claude-code / other 存进 bot 记录；名录、后台 bot 列表、待批准列表、看板都显示', async () => {
    const rig = await startRig()
    const old = await login(rig, {}, { botId: 'old-plugin', owner: 'zhangsan' })
    const cc = await login(rig, { clientKind: 'claude-code' })
    const other = await login(rig, { clientKind: 'other' }, { botId: 'other-1', owner: 'wangwu' })
    await login(rig, { clientKind: 'codex' }, { botId: 'codex-1', owner: 'zhaoliu' })
    expect(await rig.m.registry.get('codex-1')).toMatchObject({ clientKind: 'codex' })
    expect(await rig.m.registry.get('old-plugin')).toMatchObject({ clientKind: 'ds-bot' })
    expect(await rig.m.registry.get('li-cc')).toMatchObject({ clientKind: 'claude-code' })
    expect(await rig.m.registry.get('other-1')).toMatchObject({ clientKind: 'other' })

    const dir = (await api(rig, 'GET', '/v1/directory', { token: cc.token })).body.bots as Array<{ id: string; clientKind: string }>
    expect(Object.fromEntries(dir.map(b => [b.id, b.clientKind]))).toEqual({ 'old-plugin': 'ds-bot', 'li-cc': 'claude-code', 'other-1': 'other', 'codex-1': 'codex' })
    expect((await api(rig, 'GET', '/v1/directory', { token: old.token })).body.bots.find((b: any) => b.id === 'li-cc').clientKind).toBe('claude-code')

    const token = await admin(rig)
    const list = (await adm(rig, token, 'GET', 'bots')).body.bots as Array<{ id: string; clientKind: string }>
    expect(Object.fromEntries(list.map(b => [b.id, b.clientKind]))).toEqual({ 'old-plugin': 'ds-bot', 'li-cc': 'claude-code', 'other-1': 'other', 'codex-1': 'codex' })
    expect((await adm(rig, token, 'GET', 'bots/li-cc')).body.bot.clientKind).toBe('claude-code')

    // 待批准列表（批准前就能看出来是 Claude Code 来的）
    const s = await start(rig, { clientKind: 'claude-code', localBotId: 'cc-2' })
    const pending = (await adm(rig, token, 'GET', 'devices')).body.devices.find((x: any) => x.userCode === s.body.userCode)
    expect(pending.clientKind).toBe('claude-code')
    // 审计里有
    expect((await rig.m.audit.read()).filter(e => e.kind === 'device.start').map(e => e.clientKind)).toEqual(['ds-bot', 'claude-code', 'other', 'codex', 'claude-code'])
  })

  it('不合法的值 400；同一个 bot 换客户端重新登录，以最新自报的为准', async () => {
    const rig = await startRig()
    expect((await start(rig, { clientKind: 'vscode' })).status).toBe(400)
    expect((await start(rig, { clientKind: 7 })).status).toBe(400)
    await login(rig, { clientKind: 'claude-code' })
    expect((await rig.m.registry.get('li-cc'))?.clientKind).toBe('claude-code')
    const again = await login(rig, { clientKind: 'ds-bot' }) // 同一个 bot 重新用 DS Bot 登录：令牌换新，类型跟着变
    expect((await rig.m.registry.get('li-cc'))?.clientKind).toBe('ds-bot')
    expect((await api(rig, 'GET', '/v1/me', { token: again.token })).status).toBe(200)
  })

  it('看板工作项卡片上的 bot 带 clientKind', async () => {
    const rig = await startRig()
    await login(rig, { clientKind: 'claude-code' })
    await rig.m.refreshRoles()
    const d = await rig.m.collab.store.put({ actor: { kind: 'bot', id: 'x' } }, { project: 'proj', workItem: 'W-9', type: 'design', content: '# 设计' })
    await rig.m.collab.store.confirm(person('boss'), `W-9/design@v${d.version}`)
    await rig.m.collab.handoffs.create(person('boss'), { workItem: 'W-9', trigger: 'template', source: `W-9/design@v${d.version}` })
    const token = await admin(rig)
    const card = (await adm(rig, token, 'GET', 'work-items/W-9')).body.item
    expect(card.assignee).toMatchObject({ id: 'li-cc', clientKind: 'claude-code' })
  })
})

describe('MCP 工具 team_memory_propose', () => {
  it('一律按 bot 写的提议：进待批准，返回提议编号；批准后才生效；同一个令牌能查到结果', async () => {
    const rig = await startRig({ memoryApprovers: ['boss'] })
    const b = await bots(rig, [['li-dev', 'dev', 'local', 'lilei']])
    const r = await b['li-dev']!.call('team_memory_propose', { text: '提交前先跑 pnpm test', topic: '流程' })
    expect(r.isError).toBe(false)
    expect(r.data).toMatchObject({ proposalId: expect.stringMatching(/^TMP-/), status: 'pending' })
    expect((await api(rig, 'GET', '/v1/memory/team', { token: rig.tokens.get('li-dev')! })).body.entries).toEqual([]) // 还没生效

    const row = await rig.m.store.teamMemory.getProposal(r.data.proposalId)
    expect(row).toMatchObject({ op: 'add', by: 'bot:li-dev', sourceKind: 'bot', via: 'li-dev', topic: '流程', text: '提交前先跑 pnpm test', status: 'pending' })

    const token = await admin(rig)
    const list = (await adm(rig, token, 'GET', 'memory/proposals')).body.proposals
    expect(list.map((p: any) => p.proposalId ?? p.id)).toContain(r.data.proposalId)
    expect((await adm(rig, token, 'POST', `memory/proposals/${r.data.proposalId}/approve`, { note: '好' })).body.proposal.status).toBe('applied')
    const entries = (await api(rig, 'GET', '/v1/memory/team', { token: rig.tokens.get('li-dev')! })).body.entries
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ text: '提交前先跑 pnpm test', topic: '流程', by: 'bot:li-dev' })
    const status = await api(rig, 'GET', `/v1/memory/team/proposals?ids=${r.data.proposalId}`, { token: rig.tokens.get('li-dev')! })
    expect(status.body.proposals[0]).toMatchObject({ proposalId: r.data.proposalId, status: 'applied' })
    expect((await rig.m.audit.read()).filter(e => e.kind === 'memory.propose')).toHaveLength(1)
  })

  it('复用团队记忆的规则：像密钥的、太长的、主题太长的被拒绝（不进待批准）；不能冒充「人」；external 看不到这个工具', async () => {
    const rig = await startRig({ memoryApprovers: ['boss'] })
    const b = await bots(rig, [['li-dev', 'dev', 'local', 'lilei'], ['ext-cc', 'dev', 'external', 'partner']])
    const secret = await b['li-dev']!.call('team_memory_propose', { text: '线上密钥 sk' + '-abcdefghijklmnopqrstuvwxyz0123456789ABCD' })
    expect(secret.isError).toBe(false)
    expect(secret.data).toMatchObject({ status: 'rejected', reason: 'LOOKS_SECRET' })
    expect((await rig.m.store.teamMemory.getProposal(secret.data.proposalId))?.text).toBeNull() // 被拒绝的不存正文
    expect((await b['li-dev']!.call('team_memory_propose', { text: '长'.repeat(501) })).data).toMatchObject({ status: 'rejected', reason: 'TEXT_TOO_LONG' })
    expect((await b['li-dev']!.call('team_memory_propose', { text: '好', topic: '题'.repeat(61) })).data).toMatchObject({ status: 'rejected', reason: 'TOPIC_TOO_LONG' })
    expect((await b['li-dev']!.call('team_memory_propose', { text: '' })).isError).toBe(true)
    expect((await b['li-dev']!.call('team_memory_propose', { text: '好', source: { kind: 'person', id: 'lilei' } })).data).toMatchObject({ status: 'pending' }) // 多余的 source 参数被忽略：仍是 bot 写的
    expect((await rig.m.store.teamMemory.listProposals(['pending'], 10)).every(p => p.sourceKind === 'bot')).toBe(true)
    expect((await rig.m.store.teamMemory.listProposals(['applied'], 10))).toHaveLength(0)

    const names = (await b['ext-cc']!.client.listTools()).tools.map(t => t.name)
    expect(names).not.toContain('team_memory_propose')
    expect((await b['ext-cc']!.call('team_memory_propose', { text: '好' })).isError).toBe(true)
    // 每天提议数的上限同样适用
    const rig2 = await startRig({ teamMemory: { maxProposalsPerDay: 2 } })
    const c = await connect(rig2, await rig2.add('li-dev', 'dev', 'local', 'lilei'))
    await c.call('team_memory_propose', { text: 'a' })
    await c.call('team_memory_propose', { text: 'b' })
    expect((await c.call('team_memory_propose', { text: 'c' })).isError).toBe(true)
  })
})
