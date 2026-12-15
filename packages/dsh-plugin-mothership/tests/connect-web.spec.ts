import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { join } from 'node:path'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '../src/index.ts'
import { PANEL_PREFIX } from '../src/panel.ts'
import { ROUTE_PREFIX, admit } from '../src/web.ts'
import { BOT, makeEnv, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

type Handler = (req: IncomingMessage, res: ServerResponse) => void

/** 一个假 DSH：webServer.register 把路由收起来，再用真的 http 服务器分发；ctx.inject 马上回调。 */
function fakeHost() {
  const routes = new Map<string, Handler>()
  const disposers: Array<() => void> = []
  const ctx: Record<string, unknown> = {
    webServer: { register: (r: { path: string; handler: Handler }) => (routes.set(r.path, r.handler), () => routes.delete(r.path)) },
    effect: (fn: () => () => void) => void disposers.push(fn()),
    inject: (_deps: string[], cb: (c: unknown) => void) => cb(ctx)
  }
  const server: Server = createServer((req, res) => {
    const h = routes.get(new URL(req.url ?? '/', 'http://x').pathname)
    if (h) h(req, res)
    else {
      res.writeHead(404)
      res.end()
    }
  })
  return { ctx, routes, server, disposers, listen: () => new Promise<number>(resolve => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))) }
}

/** 发请求，可以改 Host / Origin 等头（fetch 不让改 Host）。 */
function send(port: number, method: string, path: string, o: { headers?: Record<string, string>; body?: string | Buffer } = {}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...(o.headers ?? {}) } }, res => {
      const chunks: Buffer[] = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end(o.body)
  })
}

const JSON_HEADERS = { 'content-type': 'application/json' }

let env: Env | undefined
let host: ReturnType<typeof fakeHost> | undefined
afterEach(async () => {
  for (const d of host?.disposers ?? []) d()
  host?.server.closeAllConnections()
  host?.server.close()
  host = undefined
  await env?.close()
  env = undefined
})

describe('admit：请求能不能进来', () => {
  const ok = { socket: { remoteAddress: '127.0.0.1' } }
  const req = (headers: Record<string, string>, method = 'POST', remoteAddress = '127.0.0.1') => ({ method, headers: { host: '127.0.0.1:3911', 'content-type': 'application/json', ...headers }, socket: { remoteAddress } })

  it('本机、回环 Host、同源（或没有 Origin）、POST 是 JSON：放行', () => {
    expect(admit(req({}))).toEqual({ ok: true })
    expect(admit(req({ origin: 'http://127.0.0.1:3911' }))).toEqual({ ok: true })
    expect(admit(req({ host: 'localhost:3911', origin: 'http://localhost:3911', 'sec-fetch-site': 'same-origin' }))).toEqual({ ok: true })
    expect(admit(req({ host: '[::1]:3911' }, 'POST', '::1'))).toEqual({ ok: true })
    expect(admit(req({}, 'GET'))).toEqual({ ok: true })
    expect(admit({ ...ok, method: 'POST', headers: { host: '127.0.0.1:1', 'content-type': 'application/json; charset=utf-8' } })).toEqual({ ok: true })
  })

  it('别的网页的请求（Origin 不同源 / Sec-Fetch-Site 跨站）：拒绝', () => {
    expect(admit(req({ origin: 'https://evil.example' }))).toMatchObject({ ok: false, status: 403 })
    expect(admit(req({ origin: 'http://127.0.0.1:9999' }))).toMatchObject({ ok: false, status: 403 })
    expect(admit(req({ origin: 'null' }))).toMatchObject({ ok: false, status: 403 })
    expect(admit(req({ 'sec-fetch-site': 'cross-site' }))).toMatchObject({ ok: false, status: 403 })
    expect(admit(req({ 'sec-fetch-site': 'same-site' }))).toMatchObject({ ok: false, status: 403 })
  })

  it('DNS 重绑定（Host 是别的名字）、不是本机来的连接、没有 Host：拒绝', () => {
    expect(admit(req({ host: 'evil.example:3911' }))).toMatchObject({ ok: false, status: 403 })
    expect(admit(req({ host: '192.168.1.5:3911' }))).toMatchObject({ ok: false, status: 403 })
    expect(admit(req({}, 'POST', '192.168.1.9'))).toMatchObject({ ok: false, status: 403 })
    expect(admit({ method: 'POST', headers: { 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } })).toMatchObject({ ok: false })
  })

  it('POST 不是 JSON（跨站表单、text/plain 绕过预检）：415', () => {
    expect(admit(req({ 'content-type': 'text/plain' }))).toMatchObject({ ok: false, status: 415 })
    expect(admit(req({ 'content-type': 'application/x-www-form-urlencoded' }))).toMatchObject({ ok: false, status: 415 })
    expect(admit(req({ 'content-type': '' }))).toMatchObject({ ok: false, status: 415 })
  })
})

describe('apply()：路由和待接入状态', () => {
  it('配置里什么都没写：不报错，插件待命；页面路由注册上了；卸载时路由撤掉', async () => {
    env = await makeEnv({ login: false })
    host = fakeHost()
    apply(host.ctx, { stateDir: env.stateDir, dsBot: { home: env.dsHome, apiUrl: env.ds.url }, logFile: false })
    expect([...host.routes.keys()].filter(k => k.startsWith(`${ROUTE_PREFIX}/`)).sort()).toEqual(['apply', 'auto-join', 'cancel', 'connect', 'disconnect', 'finish', 'info', 'prompt-log', 'prompts', 'session-mcp', 'status'].map(n => `${ROUTE_PREFIX}/${n}`))
    expect([...host.routes.keys()].filter(k => k.startsWith(`${PANEL_PREFIX}/`)).sort()).toEqual(['action', 'detail', 'options', 'state', 'view', 'views'].map(n => `${PANEL_PREFIX}/${n}`)) // 右侧栏的几条路由
    const port = await host.listen()
    const r = await send(port, 'GET', `${ROUTE_PREFIX}/status`)
    expect(r.status).toBe(200)
    expect(JSON.parse(r.text)).toMatchObject({ mode: 'pending', bindings: [], needsApiToken: true, disconnecting: false })
    expect(r.headers['cache-control']).toBe('no-store')
    expect(env.ms.pushConnections(BOT.mother)).toBe(0)
    for (const d of host.disposers) d()
    expect(host.routes.size).toBe(0)
  })

  it('没有 webServer（无界面的 profile）也能启动，不报错', async () => {
    env = await makeEnv({ login: false })
    expect(() => apply({}, { stateDir: env!.stateDir, dsBot: { home: env!.dsHome, apiUrl: env!.ds.url }, logFile: false })).not.toThrow()
  })
})

describe('路由：整条接入流程（假 DSH + 假母舰 + 假 DS Bot）', () => {
  it('status → connect（不用填 DS Bot 令牌）→ 重开 App（插件启动时补齐）→ 运行时连上母舰、status 显示在线', async () => {
    env = await makeEnv({ login: false, extraBots: [{ id: 'bot-main', name: '主助手', role: '我的主 bot', isMain: true }] })
    env.ms.addInvite('msi_abcdef123456', { botId: 'zhang-san-bot', owner: 'zhang', ownerName: '张三' })
    // ds-bot 0.4.3 装在 DS Bot 数据目录旁边的 profile 里（插件靠它认版本，才会自动建令牌）
    mkdirSync(join(env.dsHome, '..', 'profiles', 'desktop', 'node_modules', 'ds-bot'), { recursive: true })
    writeFileSync(join(env.dsHome, '..', 'profiles', 'desktop', 'node_modules', 'ds-bot', 'package.json'), JSON.stringify({ name: 'ds-bot', version: '0.4.3' }))
    host = fakeHost()
    const config = { stateDir: env.stateDir, dsBot: { home: env.dsHome, apiUrl: env.ds.url }, logFile: false, push: { backoffInitialMs: 20, backoffMaxMs: 100 }, memory: { team: false } }
    apply(host.ctx, config)
    const port = await host.listen()
    const post = (name: string, body: unknown) => send(port, 'POST', `${ROUTE_PREFIX}/${name}`, { headers: JSON_HEADERS, body: JSON.stringify(body) }).then(r => ({ ...r, json: JSON.parse(r.text) }))
    const status = async () => JSON.parse((await send(port, 'GET', `${ROUTE_PREFIX}/status`)).text)

    const st0 = await status()
    expect(st0.bots.find((b: { isMain: boolean }) => b.isMain).id).toBe('bot-main')

    const r = await post('connect', { invite: `${env.ms.url}/join/msi_abcdef123456`, botId: 'bot-main' })
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ ok: true, status: { mode: 'connected', bindings: [{ motherBotId: 'zhang-san-bot', ownerName: '张三', capability: 'pending-restart' }] } })
    expect(r.text).not.toMatch(/mst_fake_/)
    expect(env.ms.pushConnections('zhang-san-bot')).toBe(0) // 本机 API 令牌还没建：先不连

    // 重开 App：插件重新启动，DS Bot 还没拿 state.lock —— 补齐能力和本机 API 令牌，运行时连上母舰
    for (const d of host.disposers) d()
    host.disposers.length = 0
    apply(host.ctx, config)
    await waitFor(() => env!.ms.pushConnections('zhang-san-bot') === 1, '重开后插件连上母舰')
    await waitFor(async () => (await status()).bindings[0].phase === 'online', '状态变成在线')
    expect((await status()).bindings[0]).toMatchObject({ capability: 'ready' })
  })

  it('跨站请求、非 JSON、坏请求体、过大请求体、不对的方法：都被挡，且回答里没有细节', async () => {
    env = await makeEnv({ login: false })
    host = fakeHost()
    apply(host.ctx, { stateDir: env.stateDir, dsBot: { home: env.dsHome, apiUrl: env.ds.url }, logFile: false })
    const port = await host.listen()
    const url = `${ROUTE_PREFIX}/connect`
    expect((await send(port, 'POST', url, { headers: { ...JSON_HEADERS, origin: 'https://evil.example' }, body: '{}' })).status).toBe(403)
    expect((await send(port, 'POST', url, { headers: { ...JSON_HEADERS, host: 'evil.example' }, body: '{}' })).status).toBe(403)
    expect((await send(port, 'POST', url, { headers: { 'content-type': 'text/plain' }, body: '{}' })).status).toBe(415)
    expect((await send(port, 'POST', url, { headers: JSON_HEADERS, body: '{bad' })).status).toBe(400)
    expect((await send(port, 'POST', url, { headers: JSON_HEADERS, body: '[1]' })).status).toBe(400)
    expect((await send(port, 'POST', url, { headers: JSON_HEADERS, body: JSON.stringify({ invite: 'x'.repeat(100_000) }) }).catch(() => ({ status: 400 }))).status).toBe(400)
    expect((await send(port, 'GET', url)).status).toBe(405)
    expect((await send(port, 'POST', `${ROUTE_PREFIX}/status`, { headers: JSON_HEADERS, body: '{}' })).status).toBe(405)
    const ok = await send(port, 'POST', url, { headers: JSON_HEADERS, body: JSON.stringify({ invite: 'hello' }) })
    expect(JSON.parse(ok.text)).toMatchObject({ ok: false, message: expect.stringContaining('邀请链接') })
    expect(ok.headers['x-content-type-options']).toBe('nosniff')
  })
})
