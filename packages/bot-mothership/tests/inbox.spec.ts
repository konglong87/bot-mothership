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
    expect(all.people).toEqual([{ person: 'lilei', unread: 2, total: 2 }, { person: 'wangwu', unread: 2, total: 2 }])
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
