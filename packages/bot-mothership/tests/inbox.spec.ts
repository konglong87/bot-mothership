import { describe, expect, it } from 'vitest'
import { api, bots, startRig } from './helpers.ts'

const setup = async () => {
  const rig = await startRig({ memoryApprovers: ['lilei'] })
  const b = await bots(rig, [['li-dev', 'dev', 'local', 'lilei'], ['wang-dev', 'dev', 'local', 'wangwu']])
  const admin = (await rig.m.adminTokens.create('boss')).token
  const adm = (method: 'GET' | 'POST', path: string, body?: unknown) => api(rig, method, `/admin/v1/${path}`, { token: admin, ...(body !== undefined ? { body } : {}) })
  return { rig, b, adm }
}

describe('管理员收件箱：发给「人」的消息', () => {
  it('看全部、按人筛选、只看未读；标记已读（按 id、或某个人全部）；写审计', async () => {
    const { rig, b, adm } = await setup()
    await b['li-dev']!.call('notify', { to: 'person:lilei', body: '给李雷的通知' })
    await b['li-dev']!.call('notify', { to: 'person:wangwu', body: '给王五的通知' })
    await b['wang-dev']!.call('notify', { to: 'person:wangwu', body: '王五的另一条' })
    await rig.m.mailbox.systemNotify({ kind: 'person', id: 'lilei' }, '熔断：来回太多', undefined, { actor: { kind: 'bot', id: 'mothership' } })
    await b['li-dev']!.call('notify', { to: 'wang-dev', body: '这条是发给 bot 的，不在人的收件箱里' })

    const all = (await adm('GET', 'inbox')).body
    expect(all.messages).toHaveLength(4)
    expect(all.unread).toBe(4)
    expect(all.people).toEqual([{ person: 'lilei', personName: 'lilei', unread: 2, total: 2 }, { person: 'wangwu', personName: 'wangwu', unread: 2, total: 2 }])
    expect(all.messages.map((m: any) => m.body)).not.toContain('这条是发给 bot 的，不在人的收件箱里')
    expect(all.messages[0]).toMatchObject({ person: expect.any(String), from: expect.any(String), kind: 'notify', read: false, readAt: null })

    const li = (await adm('GET', 'inbox?person=lilei')).body
    expect(li.messages.map((m: any) => m.body).sort()).toEqual(['熔断：来回太多', '给李雷的通知'].sort())
    expect(li.messages.find((m: any) => m.body.startsWith('熔断')).from).toBe('system')

    const one = li.messages.find((m: any) => m.body === '给李雷的通知')
    expect((await adm('POST', 'inbox/read', { ids: [one.id] })).body).toEqual({ ok: true, marked: 1 })
    expect((await adm('POST', 'inbox/read', { ids: [one.id] })).body.marked).toBe(0) // 重复标记没有副作用
    expect((await adm('GET', 'inbox?person=lilei&unread=1')).body.messages.map((m: any) => m.body)).toEqual(['熔断：来回太多'])
    expect((await adm('GET', 'inbox?person=lilei')).body.messages.find((m: any) => m.id === one.id)).toMatchObject({ read: true, readAt: expect.any(String) })

    expect((await adm('POST', 'inbox/read', { person: 'wangwu' })).body.marked).toBe(2)
    const rest = (await adm('GET', 'inbox?unread=1')).body
    expect(rest.messages).toHaveLength(1)
    expect(rest.unread).toBe(1)
    expect((await adm('GET', 'overview')).body.inbox).toEqual({ unread: 1 })

    expect((await adm('POST', 'inbox/read', {})).status).toBe(400)
    expect((await adm('POST', 'inbox/read', { ids: [] })).status).toBe(400)
    // 给 bot 的消息不能借这个接口标记
    const botMsg = (await rig.m.store.messages.search({ limit: 50 })).find(m => m.recipient === 'bot:wang-dev')!
    expect((await adm('POST', 'inbox/read', { ids: [botMsg.id] })).body.marked).toBe(0)
    expect((await rig.m.store.messages.get(botMsg.id))?.status).toBe('pending')

    const kinds = (await rig.m.audit.read()).map(e => e.kind)
    expect(kinds).toContain('admin.inbox.viewed')
    expect(kinds).toContain('admin.inbox.read')
  })

  it('没有管理员令牌看不了', async () => {
    const { rig } = await setup()
    expect((await api(rig, 'GET', '/admin/v1/inbox')).status).toBe(401)
  })
})

describe('GET /v1/inbox/status：门铃对应的消息还要不要提醒', () => {
  it('pending = 要；被领取处理中 / 已确认 = 不要；领取超时没确认又变回要；别人的、不存在的 id 不出现', async () => {
    const { rig, b } = await setup()
    const status = async (token: string, ids: string[]) => (await api(rig, 'GET', `/v1/inbox/status?ids=${ids.join(',')}`, { token }))
    const sent = await b['li-dev']!.call('notify', { to: 'wang-dev', body: '一条通知' })
    const id = sent.data.id as string
    const wang = rig.tokens.get('wang-dev')!
    expect((await status(wang, [id, 'nope-1'])).body.messages).toEqual([{ id, status: 'pending', open: true }])
    expect((await status(rig.tokens.get('li-dev')!, [id])).body.messages).toEqual([]) // 发件人看不到别人收件箱里的状态

    await b['wang-dev']!.call('inbox_pull', { visibilitySeconds: 30 })
    expect((await status(wang, [id])).body.messages).toEqual([{ id, status: 'claimed', open: false }]) // 已经被领取处理了：不用再提醒
    rig.clock.ms += 31_000
    expect((await status(wang, [id])).body.messages[0]).toMatchObject({ status: 'claimed', open: true }) // 领取超时没确认

    await b['wang-dev']!.call('inbox_pull', {})
    await b['wang-dev']!.call('inbox_ack', { ids: [id] })
    expect((await status(wang, [id])).body.messages).toEqual([{ id, status: 'acked', open: false }])
  })

  it('参数不合规 400；没令牌 401', async () => {
    const { rig } = await setup()
    expect((await api(rig, 'GET', '/v1/inbox/status', { token: rig.tokens.get('li-dev')! })).status).toBe(400)
    expect((await api(rig, 'GET', `/v1/inbox/status?ids=${Array.from({ length: 51 }, (_, i) => `m${i}`).join(',')}`, { token: rig.tokens.get('li-dev')! })).status).toBe(400)
    expect((await api(rig, 'GET', '/v1/inbox/status?ids=a')).status).toBe(401)
  })
})
