import { describe, expect, it } from 'vitest'
import { PanelHost, fetchPublicInfo } from '../src/panel.ts'
import type { BrandFailure, PanelSource } from '../src/panel.ts'

const src = (over: Partial<PanelSource> = {}): PanelSource => ({ localBotId: 'main', motherBotId: 'li-dev', online: true, api: async () => ({ status: 200, value: {} }), ...over })
const URL_ = 'https://mothership.example.com'

describe('fetchPublicInfo：失败要带出原因', () => {
  const res = (status: number, body: () => Promise<unknown>) => (async () => ({ ok: status >= 200 && status < 300, status, json: body })) as unknown as typeof fetch
  const rejecting = (error: unknown) => (async () => Promise.reject(error)) as unknown as typeof fetch

  it('成功：没有 failure', async () => {
    const r = await fetchPublicInfo(URL_, res(200, async () => ({ name: '星河', features: ['panel'] })))
    expect(r).toEqual({ name: '星河', features: ['panel'] })
  })

  it('非 2xx：http-<状态码>', async () => {
    expect(await fetchPublicInfo(URL_, res(503, async () => ({})))).toEqual({ features: [], failure: { reason: 'http-503' } })
    expect((await fetchPublicInfo(URL_, res(404, async () => ({})))).failure).toEqual({ reason: 'http-404' })
  })

  it('JSON 坏了 / 不是对象：bad-json', async () => {
    expect((await fetchPublicInfo(URL_, res(200, async () => Promise.reject(new SyntaxError('x'))))).failure).toEqual({ reason: 'bad-json' })
    expect((await fetchPublicInfo(URL_, res(200, async () => 'text'))).failure).toEqual({ reason: 'bad-json' })
    expect((await fetchPublicInfo(URL_, res(200, async () => null))).failure).toEqual({ reason: 'bad-json' })
  })

  it('没有 name（老母舰）：no-name，features 照常给', async () => {
    expect(await fetchPublicInfo(URL_, res(200, async () => ({ features: ['panel'] })))).toEqual({ features: ['panel'], failure: { reason: 'no-name' } })
    expect((await fetchPublicInfo(URL_, res(200, async () => ({ name: '', features: [] })))).failure).toEqual({ reason: 'no-name' })
  })

  it('超时：timeout；网络错：network 只带错误类别（不带完整信息和地址）', async () => {
    expect((await fetchPublicInfo(URL_, rejecting(new DOMException('The operation timed out', 'TimeoutError')))).failure).toEqual({ reason: 'timeout' })
    const refused = Object.assign(new TypeError('fetch failed: https://mothership.example.com/v1/public/info?token=abc'), { cause: { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 10.0.0.1:443' } })
    const r = await fetchPublicInfo(URL_, rejecting(refused))
    expect(r).toEqual({ features: [], failure: { reason: 'network', code: 'ECONNREFUSED' } })
    expect(JSON.stringify(r)).not.toContain('example.com')
    expect(JSON.stringify(r)).not.toContain('10.0.0.1')
    // 没有错误码：只给错误名（不带 message）
    expect((await fetchPublicInfo(URL_, rejecting(new TypeError('boom https://x')))).failure).toEqual({ reason: 'network', code: 'TypeError' })
    expect((await fetchPublicInfo(URL_, rejecting('weird'))).failure).toEqual({ reason: 'network', code: 'UNKNOWN' })
  })
})

describe('PanelHost：团队名取不到要记日志（同一原因只记一次）', () => {
  const setup = (results: Array<{ name?: string; failure?: BrandFailure } | Error>, over: { source?: () => PanelSource | undefined } = {}) => {
    const logs: Array<Record<string, unknown>> = []
    const clock = { ms: 1_000_000 }
    let i = 0
    const host = new PanelHost({
      source: over.source ?? (() => src()),
      features: async () => ['panel'],
      brandName: async () => {
        const r = results[Math.min(i, results.length - 1)]!
        i += 1
        if (r instanceof Error) throw r
        return r
      },
      log: e => logs.push(e),
      now: () => clock.ms
    })
    const later = () => (clock.ms += 20_000) // 超过 15 秒缓存
    return { host, logs, later }
  }

  it('没取到 → brand.fetch-failed（带 reason）；同一原因反复取不记第二条；原因变了才再记；恢复记 brand.recovered 一次', async () => {
    const { host, logs, later } = setup([{ failure: { reason: 'timeout' } }, { failure: { reason: 'timeout' } }, { failure: { reason: 'network', code: 'ECONNREFUSED' } }, { failure: { reason: 'network', code: 'ENOTFOUND' } }, { failure: { reason: 'http-503' } }, { name: '星河' }, { name: '星河' }])
    await host.state()
    expect(logs).toEqual([{ ev: 'brand.fetch-failed', reason: 'timeout' }])
    later()
    await host.state() // 还是 timeout
    expect(logs).toHaveLength(1)
    later()
    await host.state() // 变成 network
    later()
    await host.state() // 还是 network（错误码变了不算原因变了）
    later()
    await host.state() // http-503
    expect(logs.map(l => [l.ev, l.reason, l.code])).toEqual([['brand.fetch-failed', 'timeout', undefined], ['brand.fetch-failed', 'network', 'ECONNREFUSED'], ['brand.fetch-failed', 'http-503', undefined]])
    later()
    await host.state() // 恢复
    later()
    await host.state() // 一直好着：不再记
    expect(logs.at(-1)).toEqual({ ev: 'brand.recovered', from: 'http-503' })
    expect(logs.filter(l => l.ev === 'brand.recovered')).toHaveLength(1)
    expect(await host.brandStatus()).toEqual({ ok: true })
  })

  it('15 秒缓存之内不会重复取，也就不会重复记', async () => {
    const { host, logs } = setup([{ failure: { reason: 'bad-json' } }])
    await host.state()
    await host.state()
    await host.state()
    expect(logs).toHaveLength(1)
  })

  it('一开始就好：不记 recovered；名字清洗后是空的也算 no-name', async () => {
    const a = setup([{ name: '星河' }])
    await a.host.state()
    expect(a.logs).toEqual([])
    const b = setup([{ name: '   ' }])
    await b.host.state()
    expect(b.logs).toEqual([{ ev: 'brand.fetch-failed', reason: 'no-name' }])
  })

  it('没接入（state 在取名字之前就返回 not-connected）：记 no-binding，只记一次；接入后取到了 → recovered', async () => {
    let bound: PanelSource | undefined
    const { host, logs, later } = setup([{ name: '星河' }], { source: () => bound })
    expect(await host.state()).toMatchObject({ available: false, reason: 'not-connected' })
    await host.state()
    await host.state()
    expect(logs).toEqual([{ ev: 'brand.fetch-failed', reason: 'no-binding' }])
    expect(await host.brandStatus()).toEqual({ ok: false, reason: 'no-binding' })
    bound = src()
    later()
    await host.state()
    expect(logs.at(-1)).toEqual({ ev: 'brand.recovered', from: 'no-binding' })
  })

  it('dep 抛错也不抛出来：按 network 记；日志里没有令牌、完整地址', async () => {
    const { host, logs } = setup([Object.assign(new Error('GET https://mothership.example.com/v1/public/info failed, Bearer abcdefgh12345678'), { code: 'ECONNRESET' })])
    await expect(host.state()).resolves.toMatchObject({ available: true })
    expect(logs).toEqual([{ ev: 'brand.fetch-failed', reason: 'network', code: 'ECONNRESET' }])
    const text = JSON.stringify(logs)
    for (const bad of ['example.com', 'Bearer', 'abcdefgh', 'http']) expect(text).not.toContain(bad)
  })

  it('brandStatus()：没人开过面板也能主动取一次；没有取名字的办法 = 正常', async () => {
    const { host } = setup([{ failure: { reason: 'http-502' } }])
    expect(await host.brandStatus()).toEqual({ ok: false, reason: 'http-502' })
    expect(await new PanelHost({ source: () => src(), features: async () => [] }).brandStatus()).toEqual({ ok: true })
  })
})
