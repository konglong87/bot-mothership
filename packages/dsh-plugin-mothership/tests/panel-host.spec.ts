import { createServer, request as httpRequest } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { PANEL_PREFIX, PANEL_ROUTES, PanelHost, fetchPublicInfo, panelRouteHandler } from '../src/panel.ts'
import type { PanelSource } from '../src/panel.ts'

function makeSource(over: Partial<PanelSource> = {}): PanelSource & { calls: Array<{ method: string; path: string; body?: unknown }> } {
  const calls: Array<{ method: string; path: string; body?: unknown }> = []
  return { localBotId: 'main', motherBotId: 'li-dev', online: true, calls, api: async (method, path, body) => (calls.push({ method, path, ...(body !== undefined ? { body } : {}) }), { status: 200, value: { ok: true, path } }), ...over }
}

describe('PanelHost：状态', () => {
  it('没接入 / 母舰太旧 / 不在线 / 可用', async () => {
    let src: PanelSource | undefined
    let features: string[] = []
    const host = new PanelHost({ source: () => src, features: async () => features })
    expect(await host.state()).toMatchObject({ available: false, reason: 'not-connected' })
    src = makeSource()
    expect(await host.state()).toMatchObject({ available: false, reason: 'unsupported' }) // features 里没有 panel
    features = ['panel']
    // features 缓存 60 秒：换一个新的 host 再看
    const host2 = new PanelHost({ source: () => src, features: async () => features })
    expect(await host2.state()).toEqual({ available: true, bot: 'li-dev', revs: {} })
    src = makeSource({ online: false })
    expect(await host2.state()).toMatchObject({ available: false, reason: 'offline' })
  })

  it('母舰推来的 view 事件记下最新 rev；坏的事件忽略', async () => {
    const host = new PanelHost({ source: () => makeSource(), features: async () => ['panel'] })
    host.onView({ id: 'tasks', rev: 'a.1' })
    host.onView({ id: 'tasks', rev: 'a.2' })
    host.onView({ id: '../x', rev: 'z' })
    host.onView({ id: 'members', rev: 5 })
    expect((await host.state()).revs).toEqual({ tasks: 'a.2' })
  })

  it('取不到 features（母舰连不上）= 不支持，不抛', async () => {
    const host = new PanelHost({ source: () => makeSource(), features: async () => Promise.reject(new Error('down')) })
    expect(await host.state()).toMatchObject({ available: false, reason: 'unsupported' })
  })
})

describe('PanelHost：品牌名', () => {
  it('state 带母舰公开信息里的团队名（品牌名）；没给取名字的办法、取不到、名字不像样都不带，也不抛', async () => {
    const withBrand = (brandName: () => Promise<string | undefined>) => new PanelHost({ source: () => makeSource(), features: async () => ['panel'], brandName })
    expect(await withBrand(async () => '星河协作台').state()).toEqual({ available: true, bot: 'li-dev', revs: {}, brand: '星河协作台' })
    expect(await new PanelHost({ source: () => makeSource({ online: false }), features: async () => ['panel'], brandName: async () => '星河协作台' }).state()).toMatchObject({ available: false, reason: 'offline', brand: '星河协作台' })
    expect((await withBrand(async () => undefined).state()) as object).not.toHaveProperty('brand')
    expect((await withBrand(async () => Promise.reject(new Error('down'))).state()) as object).not.toHaveProperty('brand')
    expect((await withBrand(async () => '   ').state()) as object).not.toHaveProperty('brand')
    expect(((await withBrand(async () => 'x'.repeat(300)).state()) as { brand: string }).brand).toHaveLength(40)
    expect((await new PanelHost({ source: () => makeSource(), features: async () => ['panel'] }).state()) as object).not.toHaveProperty('brand')
  })

  it('fetchPublicInfo：一次请求同时拿 features 和 name；格式不对给空', async () => {
    const ok = (body: unknown) => (async () => ({ ok: true, json: async () => body })) as unknown as typeof fetch
    expect(await fetchPublicInfo('http://mothership.test/', ok({ name: '星河协作台', features: ['panel', 7] }))).toEqual({ name: '星河协作台', features: ['panel'] })
    expect(await fetchPublicInfo('http://mothership.test', ok({ features: 'x' }))).toEqual({ features: [], failure: { reason: 'no-name' } })
    expect(await fetchPublicInfo('http://mothership.test', (async () => ({ ok: false, status: 503 })) as unknown as typeof fetch)).toEqual({ features: [], failure: { reason: 'http-503' } })
  })
})

describe('PanelHost：转给母舰', () => {
  it('视图清单、视图数据（filter 只认 mine / all，q 截断到 100 字）、按钮动作', async () => {
    const src = makeSource()
    const host = new PanelHost({ source: () => src, features: async () => ['panel'] })
    await host.views()
    await host.view('tasks', 'mine', 'abc')
    await host.view('members', 'whatever', '')
    await host.view('members', 'all', 'x'.repeat(300))
    await host.action({ view: 'tasks', action: 'task.new', input: { title: 'T' } })
    expect(src.calls[0]).toEqual({ method: 'GET', path: '/v1/panel/views' })
    expect(src.calls[1]).toEqual({ method: 'GET', path: '/v1/panel/views/tasks?filter=mine&q=abc' })
    expect(src.calls[2]).toEqual({ method: 'GET', path: '/v1/panel/views/members?filter=all' })
    expect(src.calls[3]!.path).toBe(`/v1/panel/views/members?filter=all&q=${'x'.repeat(100)}`)
    expect(src.calls[4]).toEqual({ method: 'POST', path: '/v1/panel/actions', body: { view: 'tasks', action: 'task.new', input: { title: 'T' } } })
  })

  it('任务视图可以按 bot 筛（bot=<编号>，不合法的不发给母舰）；详情走 GET /v1/panel/detail', async () => {
    const src = makeSource()
    const host = new PanelHost({ source: () => src, features: async () => ['panel'] })
    await host.view('tasks', 'all', '', 'zhang-dev')
    await host.view('tasks', 'all', '', '../x')
    await host.detail('members', 'zhang-dev')
    expect(src.calls[0]).toEqual({ method: 'GET', path: '/v1/panel/views/tasks?filter=all&bot=zhang-dev' })
    expect(src.calls[1]).toEqual({ method: 'GET', path: '/v1/panel/views/tasks?filter=all' })
    expect(src.calls[2]).toEqual({ method: 'GET', path: '/v1/panel/detail?view=members&item=zhang-dev' })
    expect((await host.detail('../x', 'a')).status).toBe(400)
    expect((await host.detail('members', 'x'.repeat(121))).status).toBe(400)
    expect(src.calls).toHaveLength(3)
  })

  it('combo 的选项：问母舰 GET /v1/panel/options；编号不合法 = 400（不发给母舰）', async () => {
    const src = makeSource()
    const host = new PanelHost({ source: () => src, features: async () => ['panel'] })
    await host.options('members', 'handoff.assign', 'workItem', 'li-dev')
    await host.options('members', 'handoff.assign', 'workItem', undefined)
    expect(src.calls[0]).toEqual({ method: 'GET', path: '/v1/panel/options?view=members&action=handoff.assign&field=workItem&item=li-dev' })
    expect(src.calls[1]).toEqual({ method: 'GET', path: '/v1/panel/options?view=members&action=handoff.assign&field=workItem' })
    for (const bad of [['../x', 'a.b', 'f', undefined], ['members', 'a b', 'f', undefined], ['members', 'a.b', 'f/g', undefined], ['members', 'a.b', 'f', 'x'.repeat(121)]] as const) expect((await host.options(bad[0], bad[1], bad[2], bad[3])).status).toBe(400)
    expect(src.calls).toHaveLength(2)
  })

  it('视图编号不合法 = 400（不发给母舰）；没接入 = 503；母舰连不上 = 502', async () => {
    const src = makeSource()
    const host = new PanelHost({ source: () => src, features: async () => ['panel'] })
    expect((await host.view('../etc', 'all', '')).status).toBe(400)
    expect(src.calls).toHaveLength(0)
    expect((await new PanelHost({ source: () => undefined, features: async () => [] }).views()).status).toBe(503)
    const down = new PanelHost({ source: () => makeSource({ api: async () => Promise.reject(new Error('x')) }), features: async () => [] })
    expect((await down.views()).status).toBe(502)
  })
})

describe('路由：围栏和「接入母舰」页面一样严', () => {
  let server: Server | undefined
  afterEach(() => {
    server?.closeAllConnections()
    server?.close()
  })

  async function start(src: PanelSource | undefined = makeSource()) {
    const host = new PanelHost({ source: () => src, features: async () => ['panel'] })
    const handlers = new Map(PANEL_ROUTES.map(n => [`${PANEL_PREFIX}/${n}`, panelRouteHandler(n, host)]))
    server = createServer((req, res) => {
      const h = handlers.get(new URL(req.url ?? '/', 'http://x').pathname)
      if (h) h(req, res)
      else res.writeHead(404).end()
    })
    await new Promise<void>(r => server!.listen(0, '127.0.0.1', r))
    const port = (server.address() as AddressInfo).port
    const send = (method: string, path: string, o: { headers?: Record<string, string>; body?: string } = {}) =>
      new Promise<{ status: number; text: string }>((resolve, reject) => {
        const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...(o.headers ?? {}) } }, res => {
          const chunks: Buffer[] = []
          res.on('data', c => chunks.push(c))
          res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }))
        })
        req.on('error', reject)
        req.end(o.body)
      })
    return { send, port }
  }

  it('GET state / views / view 正常；方法不对 405', async () => {
    const { send } = await start()
    expect(JSON.parse((await send('GET', `${PANEL_PREFIX}/state`)).text)).toEqual({ available: true, bot: 'li-dev', revs: {} })
    expect((await send('GET', `${PANEL_PREFIX}/views`)).status).toBe(200)
    expect(JSON.parse((await send('GET', `${PANEL_PREFIX}/view?id=tasks&filter=mine`)).text)).toEqual({ ok: true, path: '/v1/panel/views/tasks?filter=mine' })
    expect((await send('POST', `${PANEL_PREFIX}/state`, { headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(405)
    expect((await send('GET', `${PANEL_PREFIX}/action`)).status).toBe(405)
  })

  it('GET detail 走本机路由转给母舰；view 带 bot 也转', async () => {
    const src = makeSource()
    const { send } = await start(src)
    expect((await send('GET', `${PANEL_PREFIX}/detail?view=members&item=zhang`)).status).toBe(200)
    expect(src.calls.at(-1)).toMatchObject({ method: 'GET', path: '/v1/panel/detail?view=members&item=zhang' })
    await send('GET', `${PANEL_PREFIX}/view?id=tasks&filter=all&bot=zhang`)
    expect(src.calls.at(-1)).toMatchObject({ path: '/v1/panel/views/tasks?filter=all&bot=zhang' })
  })

  it('GET options 走本机路由转给母舰；方法不对 405', async () => {
    const src = makeSource()
    const { send } = await start(src)
    expect((await send('GET', `${PANEL_PREFIX}/options?view=members&action=handoff.assign&field=workItem&item=zhang`)).status).toBe(200)
    expect(src.calls.at(-1)).toMatchObject({ method: 'GET', path: '/v1/panel/options?view=members&action=handoff.assign&field=workItem&item=zhang' })
    expect((await send('POST', `${PANEL_PREFIX}/options`, { headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(405)
  })

  it('POST action：要 JSON；请求体不是对象 = 400；正常转给母舰', async () => {
    const src = makeSource()
    const { send } = await start(src)
    const json = { 'content-type': 'application/json' }
    expect((await send('POST', `${PANEL_PREFIX}/action`, { body: '{}' })).status).toBe(415)
    expect((await send('POST', `${PANEL_PREFIX}/action`, { headers: json, body: '[1]' })).status).toBe(400)
    expect((await send('POST', `${PANEL_PREFIX}/action`, { headers: json, body: JSON.stringify({ view: 'members', action: 'handoff.assign', item: 'zhang', input: { text: 'x' } }) })).status).toBe(200)
    expect(src.calls.at(-1)).toMatchObject({ method: 'POST', path: '/v1/panel/actions' })
  })

  it('不是回环 Host、别的网页（Origin 不同源）一律拒绝', async () => {
    const { send } = await start()
    expect((await send('GET', `${PANEL_PREFIX}/state`, { headers: { host: 'evil.example.com' } })).status).toBe(403)
    expect((await send('GET', `${PANEL_PREFIX}/state`, { headers: { origin: 'https://evil.example.com' } })).status).toBe(403)
    expect((await send('GET', `${PANEL_PREFIX}/state`, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403)
  })
})
