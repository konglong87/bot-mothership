import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { startBridge } from '../src/bridge.ts'
import type { Bridge } from '../src/bridge.ts'
import { bots, startRig } from './helpers.ts'

interface Wake {
  path: string
  key: string | undefined
  auth: string | undefined
  body: { text: string; mode: string; wait: number }
}

const stoppers: Array<() => Promise<unknown> | void> = []
afterEach(async () => {
  while (stoppers.length) await stoppers.pop()!()
})

/** 假的 DS Bot 本机 API：记下每次唤醒。 */
async function fakeDsBot(): Promise<{ url: string; wakes: Wake[]; server: Server }> {
  const wakes: Wake[] = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', c => (raw += c))
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      if (req.method === 'GET' && req.url === '/v1/bots') return void res.end(JSON.stringify({ bots: [{ id: 'bot-xyz', name: '审核员' }] }))
      wakes.push({ path: req.url ?? '', key: req.headers['idempotency-key'] as string | undefined, auth: req.headers.authorization, body: JSON.parse(raw) })
      res.end(JSON.stringify({ runId: `run_${wakes.length}`, status: 'completed' }))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  stoppers.push(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) }))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, wakes, server }
}

const until = async (cond: () => boolean, ms = 4000) => {
  const end = Date.now() + ms
  while (!cond() && Date.now() < end) await new Promise(r => setTimeout(r, 15))
  if (!cond()) throw new Error('等待超时')
}

describe('桥接：推送门铃 → 通过 DS Bot 本机 API 唤醒', () => {
  it('收到消息就用 mode=task 唤醒对应的 bot，带令牌和幂等键；唤醒文本里没有消息正文', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev']])
    const token = await rig.add('rev-1', 'review', 'hosted')
    const ds = await fakeDsBot()
    const events: Array<Record<string, unknown>> = []
    const bridge: Bridge = startBridge({ mothershipUrl: rig.url, mothershipToken: token, botId: 'rev-1', dsApiUrl: ds.url, dsApiToken: 'ds-token', dsBot: '审核员', instance: 'bridge-test', log: e => events.push(e) })
    stoppers.push(() => bridge.stop())
    await until(() => events.some(e => e.ev === 'ready'))
    expect((await rig.m.registry.leaseOf('rev-1'))!.instance).toBe('bridge-test')

    await b['dev-a']!.call('ask', { to: 'rev-1', body: '这里是不该出现在唤醒文本里的正文', workItem: 'REQ-M001' })
    await until(() => ds.wakes.length === 1)
    await bridge.idle()
    const wake = ds.wakes[0]!
    expect(wake).toMatchObject({ path: '/v1/bots/bot-xyz/messages', auth: 'Bearer ds-token', body: { mode: 'task' } })
    expect(wake.body.text).toContain('[MOTHERSHIP_WAKE]')
    expect(wake.body.text).toContain('bot=rev-1')
    expect(wake.body.text).not.toContain('不该出现')
    expect(wake.key).toMatch(/^mothership-wake-rev-1-MSG-.*-1$/)
    expect(events.find(e => e.ev === 'bell')).toMatchObject({ kind: 'ask', from: 'bot:dev-a' })
    expect(events.find(e => e.ev === 'wake')).toMatchObject({ ok: true, status: 'completed' })
  })

  it('一阵连发的消息合并成很少几次唤醒（每次唤醒都是一个新会话，要花模型调用）', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev']])
    const token = await rig.add('rev-1', 'review', 'hosted')
    const ds = await fakeDsBot()
    const events: Array<Record<string, unknown>> = []
    const bridge = startBridge({ mothershipUrl: rig.url, mothershipToken: token, botId: 'rev-1', dsApiUrl: ds.url, dsApiToken: 't', dsBot: 'bot-xyz', log: e => events.push(e) })
    stoppers.push(() => bridge.stop())
    await until(() => events.some(e => e.ev === 'ready'))
    for (let i = 0; i < 5; i += 1) await b['dev-a']!.call('notify', { to: 'rev-1', body: `第 ${i} 条` })
    await until(() => events.filter(e => e.ev === 'bell').length === 5)
    await bridge.idle()
    expect(ds.wakes.length).toBeGreaterThanOrEqual(1)
    expect(ds.wakes.length).toBeLessThan(5)
    const covered = events.filter(e => e.ev === 'wake').flatMap(e => e.messages as string[])
    expect(new Set(covered).size).toBe(5) // 每条消息都被某次唤醒覆盖到
  })

  it('同一个 bot 的第二个桥接实例：拿不到租约，不会重复唤醒', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev']])
    const token = await rig.add('rev-1', 'review', 'hosted')
    const ds = await fakeDsBot()
    const first: Array<Record<string, unknown>> = []
    const second: Array<Record<string, unknown>> = []
    const mk = (instance: string, log: Array<Record<string, unknown>>) => {
      const bridge = startBridge({ mothershipUrl: rig.url, mothershipToken: token, botId: 'rev-1', dsApiUrl: ds.url, dsApiToken: 't', dsBot: 'bot-xyz', instance, log: e => log.push(e) })
      stoppers.push(() => bridge.stop())
      return bridge
    }
    mk('laptop-1', first)
    await until(() => first.some(e => e.ev === 'ready'))
    mk('laptop-2', second)
    await until(() => second.some(e => e.ev === 'lease.held'))
    expect(second.find(e => e.ev === 'lease.held')).toMatchObject({ heldBy: 'laptop-1' })
    await b['dev-a']!.call('notify', { to: 'rev-1', body: '只该唤醒一次' })
    await until(() => ds.wakes.length === 1)
    await new Promise(r => setTimeout(r, 150))
    expect(ds.wakes).toHaveLength(1)
    expect(second.some(e => e.ev === 'bell')).toBe(false)
  })

  it('唤醒了但 bot 一直没来领取：母舰重发门铃，桥接再唤醒一次（幂等键不同，不会被当成重复请求）', async () => {
    const rig = await startRig({ limits: { ringBaseMs: 120 } })
    const b = await bots(rig, [['dev-a', 'dev']])
    const token = await rig.add('rev-1', 'review', 'hosted')
    const ds = await fakeDsBot() // 假 DS Bot 只记下唤醒，不会真的去领取消息
    const events: Array<Record<string, unknown>> = []
    const bridge = startBridge({ mothershipUrl: rig.url, mothershipToken: token, botId: 'rev-1', dsApiUrl: ds.url, dsApiToken: 't', dsBot: 'bot-xyz', log: e => events.push(e) })
    stoppers.push(() => bridge.stop())
    await until(() => events.some(e => e.ev === 'ready'))
    await b['dev-a']!.call('notify', { to: 'rev-1', body: '没人领取' })
    await until(() => ds.wakes.length === 1)
    rig.clock.ms += 200 // 母舰的时钟是测试里可控的：过了重发间隔，后台维护就会重发门铃
    await until(() => ds.wakes.length >= 2, 6000)
    expect(ds.wakes[0]!.key).not.toBe(ds.wakes[1]!.key)
    expect(ds.wakes[0]!.key).toMatch(/-1$/)
    expect(ds.wakes[1]!.key).toMatch(/-2$/)
  })

  it('令牌被吊销：桥接收到 401 就停下，不再重试', async () => {
    const rig = await startRig({ heartbeatMs: 30 })
    const token = await rig.add('rev-1', 'review', 'hosted')
    const ds = await fakeDsBot()
    const events: Array<Record<string, unknown>> = []
    const bridge = startBridge({ mothershipUrl: rig.url, mothershipToken: token, botId: 'rev-1', dsApiUrl: ds.url, dsApiToken: 't', dsBot: 'bot-xyz', log: e => events.push(e) })
    stoppers.push(() => bridge.stop())
    await until(() => events.some(e => e.ev === 'ready'))
    await rig.m.registry.revoke('rev-1')
    await until(() => events.some(e => e.ev === 'disconnected'))
    await until(() => events.some(e => e.ev === 'auth.failed'), 6000)
  })
})
