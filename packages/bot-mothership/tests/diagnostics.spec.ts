import { describe, expect, it } from 'vitest'
import { DIAG_MAX_BYTES, DIAG_MAX_EVENTS, DIAG_MAX_LINE, DIAG_RETENTION_DAYS, DiagnosticsError, sanitizeReport, scrubText } from '../src/diagnostics.ts'
import { api, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'
import { openPush } from './sse.ts'

/** 令牌样例：任何一种出现在上传体里都是事故（样例是拼出来的假值，不是真令牌）。 */
const TOKENS = [
  'Bearer abcdefghijklmnop1234',
  'dsb_live_' + 'a1B2c3D4e5F6g7H8',
  'msi_' + 'a1B2c3D4e5F6g7H8',
  'mst_' + 'a1B2c3D4e5F6g7H8i9J0',
  'msa_' + 'a1B2c3D4e5F6g7H8i9J0',
  'mss_' + 'a1B2c3D4e5F6g7H8i9J0',
  'sk-' + 'a1B2c3D4e5F6g7H8i9J0k1L2',
  'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4',
  'eyJhbGciOiJI' + '.eyJzdWIiOiIx' + '.SflKxwRJSMeK',
  'password=hunter2hunter2',
  'https://alice:s3cretpass@example.com/x'
]

const ev = (over: Record<string, unknown> = {}) => ({ at: '2026-12-01T00:00:00.000Z', ev: 'health.failed', ...over })
const report = (over: Record<string, unknown> = {}) => ({ pluginVersion: '1.4.0', kind: 'snapshot', brand: { ok: true }, events: [ev()], ...over })

describe('diagnostics 脱敏和限量（服务端再做一遍）', () => {
  it('含令牌样式的整行丢弃，其余保留；字段名里藏令牌也丢', () => {
    for (const t of TOKENS) {
      const r = sanitizeReport(report({ events: [ev({ error: `x ${t} y` }), ev({ ev: 'ok.line' })] }))
      expect(r.report.events.map(e => e.ev), t).toEqual(['ok.line'])
      expect(r.dropped, t).toBe(1)
      expect(JSON.stringify(r.report)).not.toContain(t)
    }
    const hidden = sanitizeReport(report({ events: [ev({ [`k_${TOKENS[1]}`]: 1 })] }))
    expect(hidden.report.events).toEqual([])
    const inEv = sanitizeReport(report({ events: [{ at: '2026-12-01T00:00:00Z', ev: `dsb_live_a1B2c3D4e5F6g7H8` }] }))
    expect(inEv.report.events).toEqual([])
  })

  it('/Users/<名>、/home/<名>、C:\\Users\\<名> 换成 ~', () => {
    expect(scrubText('open /Users/alice/.dsh/mothership/x and /home/bob/y')).toBe('open ~/.dsh/mothership/x and ~/y')
    expect(scrubText('C:\\Users\\carol\\AppData\\x')).toBe('~\\AppData\\x')
    const r = sanitizeReport(report({ events: [ev({ stateDir: '/Users/alice/.dsh/mothership' })] }))
    expect(r.report.events[0]!.stateDir).toBe('~/.dsh/mothership')
  })

  it('每行长度封顶；值只留文字 / 数字 / 布尔；字段数封顶', () => {
    const r = sanitizeReport(report({ events: [ev({ big: 'x'.repeat(5000), nested: { a: 1 }, list: [1], n: 3, ok: false, ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, 'v'.repeat(100)])) })] }))
    const e = r.report.events[0]!
    expect(JSON.stringify(e).length).toBeLessThanOrEqual(DIAG_MAX_LINE)
    expect(e.at).toBe('2026-12-01T00:00:00.000Z')
    expect(e.ev).toBe('health.failed')
    expect(e.nested).toBeUndefined()
    expect(e.list).toBeUndefined()
  })

  it('最多 200 行（留最新的）、总共 64 KB（丢最旧的）', () => {
    const many = Array.from({ length: 450 }, (_, i) => ev({ n: i }))
    const r = sanitizeReport(report({ kind: 'tail', events: many }))
    expect(r.report.events).toHaveLength(DIAG_MAX_EVENTS)
    expect(r.report.events[0]!.n).toBe(250)
    expect(r.report.events.at(-1)!.n).toBe(449)
    const fat = Array.from({ length: 200 }, (_, i) => ev({ n: i, p1: 'p'.repeat(200), p2: 'p'.repeat(200), p3: 'p'.repeat(200), p4: 'p'.repeat(200) }))
    const r2 = sanitizeReport(report({ kind: 'tail', events: fat }))
    expect(JSON.stringify(r2.report.events).length).toBeLessThanOrEqual(DIAG_MAX_BYTES)
    expect(r2.report.events.at(-1)!.n).toBe(199)
    expect(r2.report.events.length).toBeLessThan(200)
  })

  it('校验：kind、brand、events 不合格 → 抛 DiagnosticsError；单行没有 at / ev 就丢这一行', () => {
    for (const bad of [null, [], { ...report(), kind: 'x' }, { ...report(), brand: null }, { ...report(), brand: { ok: 'yes' } }, { ...report(), brand: { ok: false, reason: 'weird' } }, { ...report(), events: 'no' }, { ...report(), pluginVersion: 'v'.repeat(80) }]) {
      expect(() => sanitizeReport(bad), JSON.stringify(bad)).toThrow(DiagnosticsError)
    }
    const r = sanitizeReport(report({ events: [{ ev: 'no-at' }, { at: 'x' }, 'str', null, ev()] }))
    expect(r.report.events).toHaveLength(1)
    expect(r.dropped).toBe(4)
    for (const reason of ['no-binding', 'timeout', 'network', 'http-503', 'bad-json', 'no-name']) expect(() => sanitizeReport(report({ brand: { ok: false, reason } }))).not.toThrow()
  })

  it('binding（插件的绑定状态）可选：合格的原样留下，不合格 400', () => {
    expect(sanitizeReport(report({ binding: 'lease-held' })).report.binding).toBe('lease-held')
    expect(sanitizeReport(report()).report.binding).toBeUndefined()
    for (const binding of ['Online', 'x'.repeat(40), 7, 'a b']) expect(() => sanitizeReport(report({ binding })), String(binding)).toThrow(DiagnosticsError)
  })

  it('warn / error 计数：用 level 字段，没有就按事件名判断', () => {
    const r = sanitizeReport(report({ events: [ev({ level: 'warn' }), ev({ level: 'error' }), ev({ level: 'info', ev: 'connected' }), ev({ ev: 'connect.failed' }), ev({ ev: 'connected' })] }))
    expect(r.report.counts).toEqual({ warn: 1, error: 2, total: 5 })
  })
})

const setup = async () => {
  const rig = await startRig()
  const dev = await rig.add('li-dev', 'dev', 'local', 'lilei')
  const other = await rig.add('zhang-design', 'design', 'local', 'zhangsan')
  const admin = (await rig.m.adminTokens.create('lilei')).token
  return { rig, dev, other, admin }
}
const adm = (rig: Rig, token: string | undefined, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => api(rig, method, `/admin/v1/${path}`, { ...(token ? { token } : {}), ...(body !== undefined ? { body } : {}) })

describe('POST /v1/diagnostics（bot 令牌）', () => {
  it('无令牌 401；GET 405；坏请求 400；成功存下、返回 enabled', async () => {
    const { rig, dev, admin } = await setup()
    expect((await api(rig, 'POST', '/v1/diagnostics', { body: report() })).status).toBe(401)
    expect((await api(rig, 'GET', '/v1/diagnostics', { token: dev })).status).toBe(405)
    expect((await api(rig, 'POST', '/v1/diagnostics', { token: dev, body: { ...report(), kind: 'weird' } })).status).toBe(400)
    expect((await api(rig, 'POST', '/v1/diagnostics', { token: dev, rawBody: '{oops' })).status).toBe(400)
    expect((await api(rig, 'POST', '/v1/diagnostics', { token: dev, body: report({ events: [ev({ pad: 'p'.repeat(300_000) })] }) })).status).toBe(413)
    const ok = await api(rig, 'POST', '/v1/diagnostics', { token: dev, body: report() })
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ ok: true, enabled: true, stored: 1 })
    const detail = await adm(rig, admin, 'GET', 'bots/li-dev/diagnostics')
    expect(detail.body.report).toMatchObject({ pluginVersion: '1.4.0', kind: 'snapshot', brand: { ok: true } })
  })

  it('令牌样例不出现在存下的数据里（接口返回、后台列表、详情都不含）', async () => {
    const { rig, dev, admin } = await setup()
    const events = TOKENS.map((t, i) => ev({ n: i, error: `leak ${t}` })).concat(ev({ ev: 'safe.line', n: 99 }))
    const res = await api(rig, 'POST', '/v1/diagnostics', { token: dev, body: report({ events }) })
    expect(res.body).toMatchObject({ stored: 1, dropped: TOKENS.length })
    const all = JSON.stringify([(await adm(rig, admin, 'GET', 'diagnostics')).body, (await adm(rig, admin, 'GET', 'bots/li-dev/diagnostics')).body])
    for (const t of TOKENS) expect(all).not.toContain(t)
    expect(all).toContain('safe.line')
  })

  it('每个 bot 只存最近一份：覆盖，不累加（计数也不累加）', async () => {
    const { rig, dev, admin } = await setup()
    await api(rig, 'POST', '/v1/diagnostics', { token: dev, body: report({ events: [ev({ level: 'warn' }), ev({ level: 'warn' }), ev({ level: 'error' })] }) })
    rig.clock.ms += 60_000
    await api(rig, 'POST', '/v1/diagnostics', { token: dev, body: report({ kind: 'tail', events: [ev({ level: 'warn' })] }) })
    const d = (await adm(rig, admin, 'GET', 'bots/li-dev/diagnostics')).body.report
    expect(d.kind).toBe('tail')
    expect(d.events).toHaveLength(1)
    expect(d.counts).toEqual({ warn: 1, error: 0, total: 1 })
    expect(d.reportedAt).toBe(new Date(rig.clock.ms).toISOString())
    expect((await adm(rig, admin, 'GET', 'diagnostics')).body.bots).toHaveLength(1)
  })

  it('全局开关关了：返回 { ok: true, enabled: false }，不存数据；打开后恢复', async () => {
    const { rig, dev, admin } = await setup()
    expect((await adm(rig, admin, 'GET', 'settings/diagnostics')).body.settings[0]).toMatchObject({ key: 'enabled', value: true, default: true, overridden: false })
    const off = await adm(rig, admin, 'PATCH', 'settings/diagnostics', { values: { enabled: false }, reason: '排查' })
    expect(off.status).toBe(200)
    expect(off.body.settings[0]).toMatchObject({ value: false, overridden: true })
    const r = await api(rig, 'POST', '/v1/diagnostics', { token: dev, body: report() })
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ ok: true, enabled: false })
    expect((await adm(rig, admin, 'GET', 'diagnostics')).body).toMatchObject({ enabled: false, bots: [] })
    // 关着时拉取日志也不行
    expect((await adm(rig, admin, 'POST', 'bots/li-dev/diagnostics/pull', {})).status).toBe(409)
    await adm(rig, admin, 'POST', 'settings/diagnostics/reset', {})
    expect((await api(rig, 'POST', '/v1/diagnostics', { token: dev, body: report() })).body).toMatchObject({ ok: true, enabled: true })
    expect((await adm(rig, admin, 'GET', 'diagnostics')).body.bots).toHaveLength(1)
    const bad = await adm(rig, admin, 'PATCH', 'settings/diagnostics', { values: { enabled: 'maybe' } })
    expect(bad.status).toBe(400)
  })

  it('保留 30 天：过期的看不到，下次上报时清掉', async () => {
    const { rig, dev, admin } = await setup()
    await api(rig, 'POST', '/v1/diagnostics', { token: dev, body: report() })
    rig.clock.ms += (DIAG_RETENTION_DAYS * 86_400 + 60) * 1000
    expect((await adm(rig, admin, 'GET', 'diagnostics')).body.bots).toEqual([])
    expect((await adm(rig, admin, 'GET', 'bots/li-dev/diagnostics')).body.report).toBeNull()
    await api(rig, 'POST', '/v1/diagnostics', { token: dev, body: report() })
    expect((await adm(rig, admin, 'GET', 'diagnostics')).body.bots).toHaveLength(1)
  })
})

describe('管理员读（仅管理员）', () => {
  it('列表：每个 bot 最近一次时间、插件版本、团队名状态、warn / error 计数；详情含事件', async () => {
    const { rig, dev, other, admin } = await setup()
    await api(rig, 'POST', '/v1/diagnostics', { token: dev, body: report({ brand: { ok: false, reason: 'timeout' }, events: [ev({ level: 'warn', ev: 'brand.fetch-failed', reason: 'timeout' }), ev({ level: 'error' })] }) })
    await api(rig, 'POST', '/v1/diagnostics', { token: other, body: report({ pluginVersion: '1.3.9' }) })
    const list = (await adm(rig, admin, 'GET', 'diagnostics')).body
    expect(list.enabled).toBe(true)
    const row = list.bots.find((b: { botId: string }) => b.botId === 'li-dev')
    expect(row).toMatchObject({ botId: 'li-dev', owner: 'lilei', pluginVersion: '1.4.0', brand: { ok: false, reason: 'timeout' }, counts: { warn: 1, error: 1 }, kind: 'snapshot' })
    expect(row.reportedAt).toBe(new Date(rig.clock.ms).toISOString())
    expect(row.events).toBeUndefined() // 列表不带事件，详情才带
    const detail = (await adm(rig, admin, 'GET', 'bots/li-dev/diagnostics')).body
    expect(detail.report.events).toHaveLength(2)
    expect(detail.report.events[0]).toMatchObject({ ev: 'brand.fetch-failed', reason: 'timeout' })
    expect((await adm(rig, admin, 'GET', 'bots/nope/diagnostics')).status).toBe(404)
    // 没上报过的 bot：report 是 null
    const none = await rig.add('wang-dev', 'dev', 'local', 'wang')
    expect((await adm(rig, admin, 'GET', 'bots/wang-dev/diagnostics')).body.report).toBeNull()
    void none
  })

  it('bot 令牌、没带令牌都进不去；设置和拉取同样只有管理员', async () => {
    const { rig, dev, admin } = await setup()
    await api(rig, 'POST', '/v1/diagnostics', { token: dev, body: report() })
    for (const [m, p] of [['GET', 'diagnostics'], ['GET', 'bots/li-dev/diagnostics'], ['POST', 'bots/li-dev/diagnostics/pull'], ['GET', 'settings/diagnostics'], ['PATCH', 'settings/diagnostics']] as const) {
      expect((await adm(rig, dev, m, p, m === 'GET' ? undefined : {})).status, `bot ${m} ${p}`).toBe(401)
      expect((await adm(rig, undefined, m, p, m === 'GET' ? undefined : {})).status, `anon ${m} ${p}`).toBe(401)
    }
    expect((await api(rig, 'GET', '/admin/v1/diagnostics', { token: admin })).status).toBe(200)
  })

  it('拉取日志：给这个 bot 的推送通道响一声门铃（admin 事件，action = diagnostics-pull）；没连着也不报错但说明没送到', async () => {
    const { rig, dev, admin } = await setup()
    const offline = await adm(rig, admin, 'POST', 'bots/li-dev/diagnostics/pull', {})
    expect(offline.status).toBe(200)
    expect(offline.body).toMatchObject({ ok: true, delivered: false })
    const sse = await openPush(rig, dev, 'inst-1')
    await sse.waitFor(1)
    const r = await adm(rig, admin, 'POST', 'bots/li-dev/diagnostics/pull', {})
    expect(r.body).toMatchObject({ ok: true, delivered: true })
    await sse.waitFor(2)
    expect(sse.events.find(e => e.event === 'admin')?.data).toMatchObject({ action: 'diagnostics-pull', by: 'lilei' })
    sse.close()
    expect((await adm(rig, admin, 'POST', 'bots/nope/diagnostics/pull', {})).status).toBe(404)
  })
})
