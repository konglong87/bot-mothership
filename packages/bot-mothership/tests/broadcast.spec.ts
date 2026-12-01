import { describe, expect, it } from 'vitest'
import { api, bots, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'
import { openPush } from './sse.ts'

const setup = async () => {
  const rig = await startRig({ memoryApprovers: ['lilei'] })
  const b = await bots(rig, [['li-dev', 'dev', 'local', 'lilei'], ['li-design', 'design', 'local', 'lilei'], ['wang-dev', 'dev', 'local', 'wangwu'], ['rev-1', 'review', 'hosted', 'lead']])
  const admin = (await rig.m.adminTokens.create('boss')).token
  const adm = (method: 'GET' | 'POST', path: string, body?: unknown) => api(rig, method, `/admin/v1/${path}`, { token: admin, ...(body !== undefined ? { body } : {}) })
  return { rig, b, admin, adm }
}
type Adm = Awaited<ReturnType<typeof setup>>['adm']
const detail = async (adm: Adm, id: string) => (await adm('GET', `broadcasts/${id}`)).body
const statusOf = (d: any, bot: string) => d.recipients.find((r: any) => r.botId === bot)?.status

describe('周知：发出', () => {
  it('发给全部：每个 bot 一条 broadcast，发件人 admin:<名字>，不计跳数；bot 用 inbox_pull 读，带标题和重要程度', async () => {
    const { rig, b, adm } = await setup()
    const sent = await adm('POST', 'broadcasts', { title: '周五发版', body: '今晚 8 点发版，请提前保存工作', target: { all: true }, requireAck: true, priority: 'important' })
    expect(sent.status).toBe(200)
    expect(sent.body).toMatchObject({ recipients: 4, queued: 4, skipped: 0 })
    expect(sent.body.broadcastId).toMatch(/^BC-/)

    const pulled = await b['li-dev']!.call('inbox_pull', {})
    expect(pulled.data.count).toBe(1)
    expect(pulled.data.messages[0]).toMatchObject({ kind: 'broadcast', from: 'admin:boss', title: '周五发版', priority: 'important', requireAck: true, body: '今晚 8 点发版，请提前保存工作', hop: 0, untrusted: true })
    // 不进来回熔断、不占来回次数
    expect(await rig.m.mailbox.openBreakers()).toHaveLength(0)
    expect((await rig.m.store.messages.listByBroadcast(sent.body.broadcastId)).every(m => m.pairKey === null && m.hop === 0)).toBe(true)
    expect((await rig.m.audit.read()).some(e => e.kind === 'admin.broadcast.send' && (e as any).admin === 'boss')).toBe(true)
    expect((await rig.m.audit.read()).some(e => e.kind === 'admin.broadcast.deliver' && (e as any).botId === 'li-dev')).toBe(true)
  })

  it('按角色 / 主人 / 指定 bot；预览先告诉你发给谁；不合法的对象和正文被拒绝', async () => {
    const { adm } = await setup()
    expect((await adm('POST', 'broadcasts/preview', { target: { roles: ['dev'] } })).body).toMatchObject({ count: 2, willSkip: 0 })
    expect((await adm('POST', 'broadcasts/preview', { target: { owners: ['lilei'] } })).body.recipients.map((r: any) => r.id)).toEqual(['li-design', 'li-dev'])
    const one = await adm('POST', 'broadcasts', { body: '只给你', target: { bots: ['wang-dev'] } })
    expect(one.body).toMatchObject({ recipients: 1 })

    for (const bad of [
      { body: '', target: { all: true } },
      { body: 'x'.repeat(1001), target: { all: true } },
      { body: '好', target: { all: true, roles: ['dev'] } },
      { body: '好', target: { roles: [] } },
      { body: '好', target: { roles: ['boss'] } },
      { body: '好', target: { bots: ['不存在'] } },
      { body: '好', target: { all: true }, priority: 'urgent' },
      { body: '好', target: { all: true }, requireAck: 'yes' },
      { body: '好', title: '题'.repeat(61), target: { all: true } },
      { body: '好' }
    ]) {
      const r = await adm('POST', 'broadcasts', bad)
      expect(r.status, JSON.stringify(bad)).toBe(400)
    }
    expect((await adm('GET', 'broadcasts')).body.broadcasts).toHaveLength(1) // 被拒绝的都没有发出
    expect((await adm('POST', 'broadcasts', { body: '好', target: { owners: ['没这个人'] } })).status).toBe(400)
  })

  it('不能发给已吊销、已停用的 bot；全部 = 只发给可用的', async () => {
    const { rig, adm } = await setup()
    await rig.m.registry.setDisabled('wang-dev', true)
    await rig.m.registry.revoke('rev-1')
    expect((await adm('POST', 'broadcasts', { body: '好', target: { bots: ['wang-dev'] } })).status).toBe(400)
    const all = await adm('POST', 'broadcasts', { body: '好', target: { all: true } })
    expect(all.body.recipients).toBe(2)
  })

  it('门铃照常推（kind: broadcast），推的不带正文', async () => {
    const { rig, adm } = await setup()
    const token = rig.tokens.get('li-dev')!
    const push = await openPush(rig, token, 'inst-1')
    await push.waitFor(1) // ready
    await adm('POST', 'broadcasts', { title: '门铃', body: '这是正文', target: { bots: ['li-dev'] }, priority: 'important', requireAck: true })
    await push.waitFor(2)
    const bell = push.events.find(e => e.event === 'message')!
    expect(bell.data).toMatchObject({ kind: 'broadcast', from: 'admin:boss', title: '门铃', priority: 'important', requireAck: true })
    expect(JSON.stringify(bell.data)).not.toContain('这是正文')
    push.close()
  })
})

describe('周知：状态、已读、重发', () => {
  it('排队 → 已送达 → 已读（要求确认的要插件 ack；不要求的领取就算送达，ack 一下补已读）', async () => {
    const { rig, b, adm } = await setup()
    const need = (await adm('POST', 'broadcasts', { body: '要确认', target: { bots: ['li-dev', 'wang-dev'] }, requireAck: true })).body.broadcastId as string
    const loose = (await adm('POST', 'broadcasts', { body: '不用确认', target: { bots: ['li-dev'] } })).body.broadcastId as string

    let d = await detail(adm, need)
    expect(d.stats).toMatchObject({ recipients: 2, delivered: 0, read: 0, undelivered: 2 })
    expect(statusOf(d, 'li-dev')).toBe('queued')

    const pulled = await b['li-dev']!.call('inbox_pull', {})
    expect(pulled.data.count).toBe(2)
    const needMsg = pulled.data.messages.find((m: any) => m.body === '要确认')
    const looseMsg = pulled.data.messages.find((m: any) => m.body === '不用确认')
    d = await detail(adm, need)
    expect(statusOf(d, 'li-dev')).toBe('delivered')
    expect(d.stats).toMatchObject({ delivered: 1, read: 0, undelivered: 1 })
    // 不要求确认的：领取了就算送达，不会超时重投
    expect(looseMsg.requireAck).toBe(false)
    expect(statusOf(await detail(adm, loose), 'li-dev')).toBe('delivered')
    rig.clock.ms += 5 * 60_000
    await rig.m.mailbox.maintain({ actor: { kind: 'bot', id: 'mothership' } })
    expect((await b['li-dev']!.call('inbox_pull', {})).data.messages.map((m: any) => m.body)).toEqual(['要确认']) // 只有没确认的会再投

    await b['li-dev']!.call('inbox_ack', { ids: [needMsg.id, looseMsg.id] })
    d = await detail(adm, need)
    expect(statusOf(d, 'li-dev')).toBe('read')
    expect(d.stats).toMatchObject({ delivered: 1, read: 1, undelivered: 1 })
    expect(statusOf(await detail(adm, loose), 'li-dev')).toBe('read')
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.broadcast.read')).toHaveLength(2)

    const list = (await adm('GET', 'broadcasts')).body.broadcasts
    expect(list[0]).toMatchObject({ id: loose, bodyChars: 4, stats: { recipients: 1, read: 1 } })
    expect(list.find((x: any) => x.id === need).stats).toMatchObject({ recipients: 2, delivered: 1, read: 1, undelivered: 1 })
  })

  it('被紧急停止的 bot 这次不发（跳过，没有消息）；恢复后重发只补发没送达的', async () => {
    const { rig, b, adm } = await setup()
    await rig.m.kill.set('boss', { scope: 'bot', target: 'wang-dev', on: true, reason: '调查中' })
    expect((await adm('POST', 'broadcasts/preview', { target: { all: true } })).body).toMatchObject({ count: 4, willSkip: 1 })
    const sent = await adm('POST', 'broadcasts', { body: '周知', target: { all: true }, requireAck: true })
    expect(sent.body).toMatchObject({ recipients: 4, queued: 3, skipped: 1 })
    const id = sent.body.broadcastId as string
    let d = await detail(adm, id)
    expect(statusOf(d, 'wang-dev')).toBe('skipped')
    expect(d.recipients.find((r: any) => r.botId === 'wang-dev')).toMatchObject({ skippedReason: 'paused', messageId: null })
    expect(d.stats).toMatchObject({ undelivered: 4 })

    await b['li-dev']!.call('inbox_pull', {}) // 一个已送达
    // 还在停着：重发补不了它
    let r = await adm('POST', `broadcasts/${id}/resend`)
    expect(r.body).toMatchObject({ ok: true, stillPaused: 1, resent: 2 }) // li-design、rev-1 还排着队，重新响铃；li-dev 已送达不动
    await rig.m.kill.set('boss', { scope: 'bot', target: 'wang-dev', on: false, reason: '解除' })
    r = await adm('POST', `broadcasts/${id}/resend`)
    expect(r.body).toMatchObject({ stillPaused: 0, resent: 3 })
    d = await detail(adm, id)
    expect(statusOf(d, 'wang-dev')).toBe('queued')
    expect(statusOf(d, 'li-dev')).toBe('delivered')
    expect((await b['wang-dev']!.call('inbox_pull', {})).data.messages[0]).toMatchObject({ kind: 'broadcast', body: '周知' })
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.broadcast.resend')).toHaveLength(2)
  })

  it('过期和死信的重发会放回队列；没有这次广播 → 404；看板读得到', async () => {
    const { rig, adm } = await setup()
    const id = (await adm('POST', 'broadcasts', { body: '没人领', target: { bots: ['li-dev'] } })).body.broadcastId as string
    rig.clock.ms += 8 * 86_400_000
    await rig.m.mailbox.maintain({ actor: { kind: 'bot', id: 'mothership' } })
    expect(statusOf(await detail(adm, id), 'li-dev')).toBe('expired')
    // 过期不会给「发件人」（admin:boss）发系统通知
    expect((await rig.m.store.messages.search({ limit: 100 })).filter(m => m.recipient === 'bot:boss')).toHaveLength(0)
    expect((await adm('POST', `broadcasts/${id}/resend`)).body).toMatchObject({ resent: 1 })
    expect(statusOf(await detail(adm, id), 'li-dev')).toBe('queued')
    expect((await adm('GET', 'broadcasts/BC-nope')).status).toBe(404)
    expect((await adm('POST', 'broadcasts/BC-nope/resend')).status).toBe(404)
  })
})

describe('管理员操作的门铃（event: admin）', () => {
  it('暂停 / 恢复 / 停用 / 启用都推一条 admin 事件给那个 bot，带理由和管理员名字；别的 bot 收不到', async () => {
    const { rig, adm } = await setup()
    const push = await openPush(rig, rig.tokens.get('li-dev')!, 'inst-1')
    const other = await openPush(rig, rig.tokens.get('wang-dev')!, 'inst-2')
    await push.waitFor(1)
    await other.waitFor(1)
    const admins = () => push.events.filter(e => e.event === 'admin').map(e => e.data)

    await adm('POST', 'kill', { scope: 'bot', target: 'li-dev', on: true, reason: '排查问题' })
    await push.waitFor(3)
    await adm('POST', 'kill', { scope: 'bot', target: 'li-dev', on: false, reason: '问题解决' })
    await push.waitFor(5)
    expect(admins()).toEqual([
      { action: 'pause', reason: '排查问题', by: 'boss', scope: 'bot' },
      { action: 'resume', reason: '问题解决', by: 'boss', scope: 'bot' }
    ])
    await adm('POST', 'bots/li-dev/disable', { reason: '换设备' })
    await push.waitFor(6)
    expect(admins()[2]).toEqual({ action: 'disable', reason: '换设备', by: 'boss' })
    await adm('POST', 'bots/li-dev/enable', {})
    // 停用时连接会被心跳关掉；启用事件只有连着才收得到，这里不要求
    expect(other.events.filter(e => e.event === 'admin')).toHaveLength(0)
    push.close()
    other.close()
  })
})
