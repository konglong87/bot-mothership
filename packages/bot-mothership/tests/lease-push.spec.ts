import { describe, expect, it } from 'vitest'
import { bots, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'
import { openPush } from './sse.ts'

const lease = (rig: Rig, token: string, instance: string, method: 'POST' | 'DELETE' = 'POST') =>
  fetch(`${rig.url}/v1/lease`, { method, headers: { authorization: `Bearer ${token}`, 'x-bot-instance': instance, 'content-type': 'application/json' }, ...(method === 'POST' ? { body: '{}' } : {}) })

describe('租约：同一个 bot 同一时间只有一个常驻实例', () => {
  it('第二个实例被拒绝（409 LEASE_HELD），原实例可以续租；到期后新实例可以拿', async () => {
    const rig = await startRig()
    const token = await rig.add('dev-a', 'dev')
    const first = await lease(rig, token, 'laptop-1')
    expect(first.status).toBe(200)
    expect(await first.json()).toMatchObject({ ok: true, renewed: false })

    const second = await lease(rig, token, 'laptop-2')
    expect(second.status).toBe(409)
    expect(await second.json()).toMatchObject({ code: 'LEASE_HELD', heldBy: 'laptop-1' })
    expect((await rig.m.registry.leaseOf('dev-a'))!.instance).toBe('laptop-1') // 没有被顶掉

    expect(await (await lease(rig, token, 'laptop-1')).json()).toMatchObject({ renewed: true })
    rig.clock.ms += 30_000
    expect((await lease(rig, token, 'laptop-1')).status).toBe(200) // 续租把期限往后推
    rig.clock.ms += 40_000
    expect((await lease(rig, token, 'laptop-2')).status).toBe(409) // 离上次续租才 40 秒，还没到期
    rig.clock.ms += 10_000
    expect((await lease(rig, token, 'laptop-2')).status).toBe(200) // 超过 45 秒没续，到期了

    const kinds = (await rig.m.audit.read()).filter(e => e.kind.startsWith('lease.')).map(e => `${e.kind}:${e.instance}`)
    expect(kinds).toEqual(['lease.acquire:laptop-1', 'lease.denied:laptop-2', 'lease.denied:laptop-2', 'lease.acquire:laptop-2'])
  })

  it('只有自己能释放；人在命令行里可以强制释放', async () => {
    const rig = await startRig()
    const token = await rig.add('dev-a', 'dev')
    await lease(rig, token, 'laptop-1')
    expect(await (await lease(rig, token, 'laptop-2', 'DELETE')).json()).toMatchObject({ released: false })
    expect(await rig.m.registry.leaseOf('dev-a')).toBeDefined()
    expect(await (await lease(rig, token, 'laptop-1', 'DELETE')).json()).toMatchObject({ released: true })
    await lease(rig, token, 'laptop-1')
    expect(await rig.m.registry.releaseLease('dev-a')).toBe(true) // 命令行：lease release
    expect((await lease(rig, token, 'laptop-3')).status).toBe(200)
  })

  it('吊销 bot 会释放租约', async () => {
    const rig = await startRig()
    const token = await rig.add('dev-a', 'dev')
    await lease(rig, token, 'laptop-1')
    await rig.m.registry.revoke('dev-a')
    expect(await rig.m.registry.leaseOf('dev-a')).toBeUndefined()
  })

  it('不同的 bot 互不影响', async () => {
    const rig = await startRig()
    const a = await rig.add('dev-a', 'dev')
    const b = await rig.add('dev-b', 'dev')
    expect((await lease(rig, a, 'same-instance-name')).status).toBe(200)
    expect((await lease(rig, b, 'same-instance-name')).status).toBe(200)
  })
})

describe('推送通道（SSE）：新消息来了就推「门铃」，不带正文', () => {
  it('连上就有 ready；之后有消息就推；正文不在推送里，要用 inbox_pull 读', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['rev-1', 'review', 'hosted']])
    const sse = await openPush(rig, rig.tokens.get('rev-1')!, 'ds-bot-1')
    expect(sse.status).toBe(200)
    await sse.waitFor(1)
    expect(sse.events[0]).toMatchObject({ event: 'ready', data: { bot: 'rev-1', instance: 'ds-bot-1' } })
    expect((await rig.m.registry.leaseOf('rev-1'))!.instance).toBe('ds-bot-1')

    const sent = await b['dev-a']!.call('ask', { to: 'rev-1', body: '秘密正文 123', workItem: 'REQ-M001' })
    await sse.waitFor(2)
    expect(sse.events[1]).toMatchObject({ event: 'message', id: sent.data.id, data: { id: sent.data.id, kind: 'ask', from: 'bot:dev-a', workItem: 'REQ-M001', hop: 1 } })
    expect(JSON.stringify(sse.events)).not.toContain('秘密正文')
    expect((await b['rev-1']!.call('inbox_pull')).data.messages[0].body).toBe('秘密正文 123')
    sse.close()
  })

  it('离线期间积压的消息：重新连上时补推', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['rev-1', 'review', 'hosted']])
    await b['dev-a']!.call('notify', { to: 'rev-1', body: '一' })
    await b['dev-a']!.call('notify', { to: 'rev-1', body: '二' })
    const sse = await openPush(rig, rig.tokens.get('rev-1')!, 'ds-bot-1')
    await sse.waitFor(3)
    expect(sse.events.map(e => e.event)).toEqual(['ready', 'message', 'message'])
    sse.close()
  })

  it('同一个 bot 的第二个实例连推送通道 → 409，原连接不受影响；原连接断开后释放租约，新实例可以连', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['rev-1', 'review', 'hosted']])
    const token = rig.tokens.get('rev-1')!
    const first = await openPush(rig, token, 'laptop-1')
    await first.waitFor(1)
    const second = await openPush(rig, token, 'laptop-2')
    expect(second.status).toBe(409)
    expect(second.body).toMatchObject({ code: 'LEASE_HELD', heldBy: 'laptop-1' })

    await b['dev-a']!.call('notify', { to: 'rev-1', body: '给第一个实例' })
    await first.waitFor(2)
    expect(first.events[1]!.event).toBe('message')

    first.close()
    await first.closed
    for (let i = 0; i < 50 && await rig.m.registry.leaseOf('rev-1'); i += 1) await new Promise(r => setTimeout(r, 20))
    expect(await rig.m.registry.leaseOf('rev-1')).toBeUndefined()
    const third = await openPush(rig, token, 'laptop-2')
    expect(third.status).toBe(200)
    third.close()
  })

  it('同一个实例重连：旧连接被服务器关掉，新连接接上', async () => {
    const rig = await startRig()
    const token = await rig.add('rev-1', 'review', 'hosted')
    const first = await openPush(rig, token, 'ds-bot-1')
    await first.waitFor(1)
    const again = await openPush(rig, token, 'ds-bot-1')
    expect(again.status).toBe(200)
    await first.closed // 旧的被关
    await again.waitFor(1)
    again.close()
  })

  it('令牌被吊销：推送连接在下一次心跳时断开', async () => {
    const rig = await startRig({ heartbeatMs: 30 })
    const token = await rig.add('rev-1', 'review', 'hosted')
    const sse = await openPush(rig, token, 'ds-bot-1')
    await sse.waitFor(1)
    await rig.m.registry.revoke('rev-1')
    await Promise.race([sse.closed, new Promise((_, reject) => setTimeout(() => reject(new Error('推送连接没有断开')), 3000))])
    expect((await openPush(rig, token, 'ds-bot-1')).status).toBe(401)
  })

  it('没带 X-Bot-Instance → 400；没有令牌 → 401', async () => {
    const rig = await startRig()
    const token = await rig.add('rev-1', 'review', 'hosted')
    expect((await fetch(`${rig.url}/v1/push`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(400)
    expect((await fetch(`${rig.url}/v1/push`, { headers: { 'x-bot-instance': 'x' } })).status).toBe(401)
  })
})
