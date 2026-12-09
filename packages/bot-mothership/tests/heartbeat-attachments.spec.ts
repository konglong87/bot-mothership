import { describe, expect, it } from 'vitest'
import { Heartbeats } from '../src/heartbeats.ts'
import { api, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

/** 0.7.0 契约 7.8（服务心跳）和 7.9（测试截图附件）。 */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-png-body')])
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('fake-jpeg')])
const REPO = 'Toy/relay-toy'
const beat = (over: Record<string, unknown> = {}) => ({ instance: 'merge-1', role: 'merge', version: '0.7.0', state: 'ok', startedAt: '2026-12-01T00:00:00.000Z', repos: [REPO], stats: { handled: 3, failed: 0 }, ...over })
const upload = (rig: Rig, token: string, workItem: string, bytes: Buffer, type = 'image/png', name = 'step1.png') =>
  fetch(`${rig.url}/v1/service/attachments?workItem=${workItem}&name=${name}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': type }, body: new Uint8Array(bytes) })

describe('服务心跳（7.8）', () => {
  it('任何服务令牌都能报；返回间隔；后台列出每个实例，离线的排最前；超过 90 秒算离线', async () => {
    const rig = await startRig({ relaySweepMs: 0 })
    const merge = (await rig.m.serviceTokens.create('merge-bot', ['merge'], ['merge'])).token
    const test = (await rig.m.serviceTokens.create('test-bot', ['test'], ['test'])).token
    const admin = (await rig.m.adminTokens.create('lilei')).token
    const r = await api(rig, 'POST', '/v1/service/heartbeat', { token: merge, body: beat() })
    expect(r.body).toEqual({ ok: true, nextInSec: 30, staleAfterSec: 90 })
    await api(rig, 'POST', '/v1/service/heartbeat', { token: test, body: beat({ instance: 'test-1', role: 'test', note: 'Flow 令牌快到期' }) })
    let list = (await api(rig, 'GET', '/admin/v1/services/health', { token: admin })).body.instances as Array<Record<string, any>>
    expect(list.map(x => [x.service, x.instance, x.online])).toEqual([['merge-bot', 'merge-1', true], ['test-bot', 'test-1', true]])
    expect(list[1]).toMatchObject({ role: 'test', note: 'Flow 令牌快到期', version: '0.7.0' })
    rig.clock.ms += 100_000
    await api(rig, 'POST', '/v1/service/heartbeat', { token: test, body: beat({ instance: 'test-1', role: 'test' }) })
    list = (await api(rig, 'GET', '/admin/v1/services/health', { token: admin })).body.instances
    expect(list.map(x => [x.service, x.online])).toEqual([['merge-bot', false], ['test-bot', true]])
  })

  it('严格校验：未知字段、坏状态 → 400；没令牌 401', async () => {
    const rig = await startRig({ relaySweepMs: 0 })
    const merge = (await rig.m.serviceTokens.create('merge-bot', ['merge'])).token
    expect((await api(rig, 'POST', '/v1/service/heartbeat', { token: merge, body: beat({ token: 'x' }) })).status).toBe(400)
    expect((await api(rig, 'POST', '/v1/service/heartbeat', { token: merge, body: beat({ state: 'sleeping' }) })).status).toBe(400)
    expect((await api(rig, 'POST', '/v1/service/heartbeat', { body: beat() })).status).toBe(401)
  })

  it('离线超过 5 分钟发一条 service.offline（紧急），恢复后发 service.recovered；不重复发', async () => {
    const rig = await startRig({ relaySweepMs: 0 })
    const merge = (await rig.m.serviceTokens.create('merge-bot', ['merge'])).token
    const bridge = (await rig.m.serviceTokens.create('dingtalk-bridge', [], undefined, ['bridge'])).token
    await api(rig, 'POST', '/v1/service/heartbeat', { token: merge, body: beat() })
    const tr = () => rig.m.heartbeats.transitions()
    expect(tr()).toEqual({ offline: [], recovered: [] })
    rig.clock.ms += 301_000
    const t1 = tr()
    expect(t1.offline.map(x => x.instance)).toEqual(['merge-1'])
    await rig.m.relayHub.serviceEvent('service.offline', t1.offline[0]!)
    rig.m.heartbeats.mark('merge-bot', 'merge-1', true)
    expect(tr().offline).toEqual([])
    await api(rig, 'POST', '/v1/service/heartbeat', { token: merge, body: beat() })
    expect(tr().recovered.map(x => x.instance)).toEqual(['merge-1'])
    const evs = (await api(rig, 'GET', '/v1/service/relay-events?after=0', { token: bridge })).body.events as Array<Record<string, any>>
    expect(evs[0]).toMatchObject({ type: 'service.offline', urgency: 'urgent', repo: null, recipients: [{ person: 'lead', role: 'lead' }] })
  })
})

describe('母舰重启后的心跳（7.14 审核意见）', () => {
  it('重启后（新的内存）还没收到心跳的已知实例不算离线；收到过又断了的才算，且只通知一次', () => {
    let ms = Date.parse('2026-12-01T00:00:00.000Z')
    const before = new Heartbeats(() => new Date(ms))
    before.report('merge-bot', beat())
    // 「重启」：新实例，没有任何记录；过多久都不会冒出离线
    const after = new Heartbeats(() => new Date(ms))
    ms += 3_600_000
    expect(after.list()).toEqual([])
    expect(after.transitions()).toEqual({ offline: [], recovered: [] })
    after.report('merge-bot', beat())
    ms += 301_000
    expect(after.transitions().offline.map(x => x.instance)).toEqual(['merge-1'])
    after.mark('merge-bot', 'merge-1', true)
    expect(after.transitions().offline).toEqual([])
  })
})

describe('测试截图附件（7.9）', () => {
  it('report 令牌或能写 test 的令牌上传；返回 id；同一工作项相同图片得到同一个 id；文件 0600，不进数据库', async () => {
    const rig = await startRig({ relaySweepMs: 0 })
    const test = (await rig.m.serviceTokens.create('test-bot', ['test'], ['test'])).token
    const none = (await rig.m.serviceTokens.create('merge-bot', ['merge'])).token
    const r = await upload(rig, test, 'BUG-1', PNG)
    expect(r.status).toBe(200)
    const body = (await r.json()) as Record<string, any>
    expect(body).toMatchObject({ bytes: PNG.length, contentType: 'image/png', workItem: 'BUG-1' })
    expect(body.id).toMatch(/^att_[0-9a-f]{16}$/)
    expect(((await (await upload(rig, test, 'BUG-1', PNG)).json()) as { id: string }).id).toBe(body.id)
    expect(((await (await upload(rig, test, 'BUG-2', PNG)).json()) as { id: string }).id).not.toBe(body.id)
    expect((await upload(rig, none, 'BUG-1', PNG)).status).toBe(403)
    const { statSync, readdirSync } = await import('node:fs')
    const dir = `${rig.dir}/attachments`
    const png = readdirSync(dir).find(n => n.endsWith('.png'))!
    expect(statSync(`${dir}/${png}`).mode & 0o777).toBe(0o600)
  })

  it('限制：只认 png / jpeg / webp；SVG 和声明与文件头不符被拒；单个 ≤ 2 MiB；坏编号 400', async () => {
    const rig = await startRig({ relaySweepMs: 0 })
    const test = (await rig.m.serviceTokens.create('test-bot', ['test'], ['test'])).token
    expect((await upload(rig, test, 'BUG-1', Buffer.from('<svg/>'), 'image/svg+xml')).status).toBe(400)
    expect((await upload(rig, test, 'BUG-1', JPG, 'image/png')).status).toBe(400)
    expect((await upload(rig, test, 'BUG-1', JPG, 'image/jpeg')).status).toBe(200)
    expect((await upload(rig, test, 'BUG-1', Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]))).status).toBe(413)
    expect((await upload(rig, test, '.bad', PNG)).status).toBe(400)
    expect((await upload(rig, test, 'BUG-1', Buffer.alloc(0))).status).toBe(400)
  })

  it('读：管理员读到真实类型和安全响应头；bridge、上传方、上报方能读；别的服务 404', async () => {
    const rig = await startRig({ relaySweepMs: 0 })
    const test = (await rig.m.serviceTokens.create('test-bot', ['test'], ['test'])).token
    const bridge = (await rig.m.serviceTokens.create('dingtalk-bridge', [], undefined, ['bridge'])).token
    const other = (await rig.m.serviceTokens.create('merge-bot', ['merge'])).token
    const admin = (await rig.m.adminTokens.create('lilei')).token
    const { id } = (await (await upload(rig, test, 'BUG-1', PNG)).json()) as { id: string }
    const a = await fetch(`${rig.url}/admin/v1/attachments/${id}`, { headers: { authorization: `Bearer ${admin}` } })
    expect(a.status).toBe(200)
    expect(a.headers.get('content-type')).toBe('image/png')
    expect(a.headers.get('x-content-type-options')).toBe('nosniff')
    expect(a.headers.get('content-security-policy')).toBe('sandbox')
    expect(Buffer.from(await a.arrayBuffer()).equals(PNG)).toBe(true)
    expect((await fetch(`${rig.url}/admin/v1/attachments/${id}`)).status).toBe(401)
    const svc = (token: string) => fetch(`${rig.url}/v1/service/attachments/${id}`, { headers: { authorization: `Bearer ${token}` } })
    expect((await svc(bridge)).status).toBe(200)
    expect((await svc(test)).status).toBe(200)
    expect((await svc(other)).status).toBe(404)
  })

  it('测试产物里 att:<id> 要存在且属于这个工作项；别的写法照旧；详情里列出附件', async () => {
    const rig = await startRig({ config: { relay: { repos: { [REPO]: { enabled: true } } } }, relaySweepMs: 0 })
    const test = (await rig.m.serviceTokens.create('test-bot', ['test'], ['test'])).token
    const admin = (await rig.m.adminTokens.create('lilei')).token
    const ref = { repo: REPO, mrId: '!1', sourceSha: 'a1b2c3d4e5f60718' }
    const put = (screenshot: string, wi = 'REQ-A1') => api(rig, 'POST', '/v1/service/artifacts', { token: test, body: { project: 'demo', workItem: wi, type: 'test', ref, content: JSON.stringify({ verdict: 'pass', env: 'test', version: 'c0ffee1234567890', sha: ref.sourceSha, summary: 'ok', verified: [], unverified: [], steps: [{ name: 's', ok: true, screenshot }], links: [] }) } })
    const bad = await put('att:att_0000000000000000')
    expect(bad.status).toBe(400)
    expect(bad.body.code).toBe('BAD_ATTACHMENT')
    const { id } = (await (await upload(rig, test, 'REQ-A1', PNG)).json()) as { id: string }
    expect((await put(`att:${id}`, 'REQ-A2')).body.code).toBe('BAD_ATTACHMENT')
    expect((await put(`att:${id}`)).status).toBe(200)
    expect((await put('https://example.com/a.png', 'REQ-A3')).status).toBe(200)
    // links：字符串或 {url} 两种写法都认，也都校验
    const withLinks = (links: unknown[], wi = 'REQ-A1') => api(rig, 'POST', '/v1/service/artifacts', { token: test, body: { project: 'demo', workItem: wi, type: 'test', ref, content: JSON.stringify({ verdict: 'pass', env: 'test', version: 'c0ffee1234567890', sha: ref.sourceSha, summary: 'ok', verified: [], unverified: [], steps: [], links }) } })
    expect((await withLinks([`att:${id}`])).status).toBe(200)
    expect((await withLinks([{ url: `att:${id}` }])).status).toBe(200)
    expect((await withLinks(['att:att_0000000000000000'])).body.code).toBe('BAD_ATTACHMENT')
    expect((await withLinks([{ url: 'att:att_0000000000000000' }])).body.code).toBe('BAD_ATTACHMENT')
    const detail = (await api(rig, 'GET', '/admin/v1/work-items/REQ-A1', { token: admin })).body
    expect(detail.attachments).toEqual([expect.objectContaining({ id, contentType: 'image/png' })])
  })
})
