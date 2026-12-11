import { describe, expect, it, vi } from 'vitest'
import { api, connect, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'
import { HEARTBEAT_WINDOW_MS, ONLINE_WINDOW_MS, onlineOf } from '../src/registry.ts'
import type { BotRow } from '../src/model.ts'

/**
 * 在线状态：全站一套规则（registry.onlineOf）。
 * 成员插件只走长连接（/v1/push）、健康上报（/v1/health）这类接口，不调 MCP；这些也要让 lastSeenAt 和在线状态跟着动。
 */

const report = { plugin: '0.4.5', dsh: '0.2.2-rc.5', dsBot: '0.4.5', binding: 'bound', wakeups1h: 0, failures1h: 0 }
const adm = (rig: Rig, token: string, path: string) => api(rig, 'GET', `/admin/v1/${path}`, { token })
const adminView = async (rig: Rig, admin: string, id: string) => (await adm(rig, admin, 'bots')).body.bots.find((b: { id: string }) => b.id === id) as { online: boolean; lastSeenAt: string | null }
const dirEntry = async (rig: Rig, asker: string, id: string) => (await api(rig, 'GET', '/v1/directory', { token: asker })).body.bots.find((b: { id: string }) => b.id === id) as { online: boolean; lastSeenAt: string | null }

async function setup() {
  const rig = await startRig()
  const xz = await rig.add('xz-bot', 'product', 'local', 'xiaozi')
  const asker = await rig.add('asker', 'dev', 'local', 'lilei')
  const admin = (await rig.m.adminTokens.create('lilei')).token
  return { rig, xz, asker, admin }
}

const row = (over: Partial<BotRow> = {}): BotRow => ({ id: 'b', owner: 'o', role: 'dev', trust: 'local', status: 'active', createdAt: '2026-12-01T00:00:00.000Z', expiresAt: null, revokedAt: null, lastSeenAt: null, clientName: null, clientVersion: null, protocolVersion: null, displayName: null, description: null, disabledAt: null, avatar: null, clientKind: 'ds-bot', ...over })

describe('onlineOf（唯一的在线规则）', () => {
  const now = Date.parse('2026-12-10T12:00:00.000Z')
  const ago = (ms: number) => new Date(now - ms).toISOString()
  it('租约、2 分钟内的请求、6 分钟内的健康上报，任何一个就在线；都没有就离线', () => {
    expect(onlineOf(row(), { lease: true }, now)).toBe(true)
    expect(onlineOf(row({ lastSeenAt: ago(ONLINE_WINDOW_MS - 1) }), { lease: false }, now)).toBe(true)
    expect(onlineOf(row({ lastSeenAt: ago(ONLINE_WINDOW_MS) }), { lease: false }, now)).toBe(false)
    expect(onlineOf(row(), { lease: false, heartbeatAt: ago(HEARTBEAT_WINDOW_MS - 1) }, now)).toBe(true)
    expect(onlineOf(row(), { lease: false, heartbeatAt: ago(HEARTBEAT_WINDOW_MS) }, now)).toBe(false)
    expect(onlineOf(row(), { lease: false }, now)).toBe(false)
  })
  it('吊销、停用、令牌过期的 bot 一律离线，哪怕还持有租约', () => {
    expect(onlineOf(row({ status: 'revoked' }), { lease: true }, now)).toBe(false)
    expect(onlineOf(row({ disabledAt: ago(1000) }), { lease: true }, now)).toBe(false)
    expect(onlineOf(row({ expiresAt: ago(1000) }), { lease: true }, now)).toBe(false)
  })
})

describe('插件不调 MCP 也要有最后在线时间', () => {
  it('健康上报（插件的心跳）更新 lastSeenAt；之后在后台、名录、/v1/me 里是同一个答案', async () => {
    const { rig, xz, asker, admin } = await setup()
    expect((await adminView(rig, admin, 'xz-bot')).lastSeenAt).toBeNull()
    expect((await api(rig, 'POST', '/v1/health', { token: xz, body: report })).body).toEqual({ ok: true })
    const at = new Date(rig.clock.ms).toISOString()
    expect(await adminView(rig, admin, 'xz-bot')).toMatchObject({ online: true, lastSeenAt: at })
    expect(await dirEntry(rig, asker, 'xz-bot')).toMatchObject({ online: true, lastSeenAt: at })
    expect((await api(rig, 'GET', '/v1/me', { token: xz })).body.online).toBe(true)
  })

  it('长连接掉了、没有租约时：2 分钟后靠 6 分钟内的健康上报仍在线；再久没动静才离线，三处一致，最后在线时间还在', async () => {
    const { rig, xz, asker, admin } = await setup()
    await api(rig, 'POST', '/v1/health', { token: xz, body: report })
    const at = new Date(rig.clock.ms).toISOString()
    for (const [wait, online] of [[ONLINE_WINDOW_MS + 1000, true], [HEARTBEAT_WINDOW_MS + 1000, false]] as const) {
      rig.clock.ms = Date.parse(at) + wait
      const bot = (await rig.m.registry.get('xz-bot'))!
      const views = [(await adminView(rig, admin, 'xz-bot')).online, (await dirEntry(rig, asker, 'xz-bot')).online, await rig.m.registry.isOnline(bot)]
      expect(views, `${wait}ms`).toEqual([online, online, online])
    }
    expect((await adminView(rig, admin, 'xz-bot')).lastSeenAt).toBe(at)
  })

  it('长连接（/v1/push）开着：lastSeenAt 随心跳往前走，在线；关掉并释放租约后，2 分钟内还记得，过了就离线', async () => {
    const rig = await startRig({ heartbeatMs: 20 })
    const xz = await rig.add('xz-bot', 'product', 'local', 'xiaozi')
    const asker = await rig.add('asker', 'dev', 'local', 'lilei')
    const admin = (await rig.m.adminTokens.create('lilei')).token
    const ac = new AbortController()
    const res = await fetch(`${rig.url}/v1/push`, { headers: { authorization: `Bearer ${xz}`, 'x-bot-instance': 'mac-1' }, signal: ac.signal })
    expect(res.status).toBe(200)
    const pump = (async () => {
      const r = res.body!.getReader()
      for (;;) if ((await r.read().catch(() => ({ done: true }))).done) return
    })()
    const t0 = Date.now()
    while (!(await rig.m.registry.leaseOf('xz-bot')) && Date.now() - t0 < 3000) await new Promise(r => setTimeout(r, 10))
    expect(await adminView(rig, admin, 'xz-bot')).toMatchObject({ online: true, lastSeenAt: new Date(rig.clock.ms).toISOString() })
    rig.clock.ms += 30_000 // 假时钟往前走，心跳（20 毫秒一次）会再写一次
    const t1 = Date.now()
    while ((await adminView(rig, admin, 'xz-bot')).lastSeenAt !== new Date(rig.clock.ms).toISOString() && Date.now() - t1 < 3000) await new Promise(r => setTimeout(r, 10))
    expect((await adminView(rig, admin, 'xz-bot')).lastSeenAt).toBe(new Date(rig.clock.ms).toISOString())
    ac.abort()
    await pump
    const t2 = Date.now()
    while ((await rig.m.registry.leaseOf('xz-bot')) && Date.now() - t2 < 3000) await new Promise(r => setTimeout(r, 10))
    expect(await rig.m.registry.leaseOf('xz-bot')).toBeUndefined()
    expect((await dirEntry(rig, asker, 'xz-bot')).online).toBe(true) // 刚断，最后一次心跳还在 2 分钟内
    rig.clock.ms += ONLINE_WINDOW_MS + 1000
    expect(await dirEntry(rig, asker, 'xz-bot')).toMatchObject({ online: false })
    expect((await dirEntry(rig, asker, 'xz-bot')).lastSeenAt).not.toBeNull()
  })

  it('别的认证接口（收件箱状态、名录）也算「它在」；没带令牌、令牌不对的不算', async () => {
    const { rig, xz, admin } = await setup()
    expect((await api(rig, 'GET', '/v1/directory', { token: 'bad-token' })).status).toBe(401)
    expect((await adminView(rig, admin, 'xz-bot')).lastSeenAt).toBeNull()
    await api(rig, 'GET', '/v1/directory', { token: xz })
    expect((await adminView(rig, admin, 'xz-bot')).lastSeenAt).toBe(new Date(rig.clock.ms).toISOString())
  })

  it('同一个 bot 10 秒内的多次请求只写一次，过了 10 秒再写', async () => {
    const { rig, xz, admin } = await setup()
    await api(rig, 'GET', '/v1/directory', { token: xz })
    const first = new Date(rig.clock.ms).toISOString()
    rig.clock.ms += 5000
    await api(rig, 'GET', '/v1/directory', { token: xz })
    expect((await adminView(rig, admin, 'xz-bot')).lastSeenAt).toBe(first)
    rig.clock.ms += 6000
    await api(rig, 'GET', '/v1/directory', { token: xz })
    expect((await adminView(rig, admin, 'xz-bot')).lastSeenAt).toBe(new Date(rig.clock.ms).toISOString())
  })

  it('写 lastSeenAt 失败（库出错）只记日志，请求本身照常成功', async () => {
    const { rig, xz } = await setup()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const touch = vi.spyOn(rig.m.registry, 'touch').mockRejectedValue(new Error('disk full'))
    try {
      expect((await api(rig, 'GET', '/v1/directory', { token: xz })).status).toBe(200)
      expect((await api(rig, 'POST', '/v1/health', { token: xz, body: report })).body).toEqual({ ok: true })
      expect(touch).toHaveBeenCalled()
      expect(log.mock.calls.some(c => String(c[0]).includes('disk full'))).toBe(true)
    } finally {
      touch.mockRestore()
      log.mockRestore()
    }
  })

  it('/mcp 也一样：记最后在线时间失败（库忙、磁盘满）只记日志，MCP 的初始化和工具调用照常成功', async () => {
    const { rig, xz } = await setup()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const touch = vi.spyOn(rig.m.registry, 'touch').mockRejectedValue(new Error('database is locked'))
    try {
      const bot = await connect(rig, xz)
      expect((await bot.client.listTools()).tools.length).toBeGreaterThan(0)
      expect((await bot.call('bot_directory', {})).isError).toBe(false)
      expect(touch).toHaveBeenCalled()
      expect(log.mock.calls.some(c => String(c[0]).includes('database is locked'))).toBe(true)
    } finally {
      touch.mockRestore()
      log.mockRestore()
    }
  })
})
