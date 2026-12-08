import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { join } from 'node:path'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '../src/index.ts'
import { ROUTE_PREFIX, admit } from '../src/web.ts'
import { makeEnv, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

/**
 * 反向代理后面的网页版 DSH（--public-url / --trusted-host 指到 dsh.example.com）：
 * 回环以外的 Host 只在 DSH 自己的准入检查存在并放行时才收；其余各条照旧。
 */
const PROXIED = 'dsh.example.com'
const JSON_POST = { 'content-type': 'application/json' }

type Handler = (req: IncomingMessage, res: ServerResponse) => void

function fakeHost(connection: unknown) {
  const routes = new Map<string, Handler>()
  const disposers: Array<() => void> = []
  const ctx: Record<string, unknown> = {
    webServer: { register: (r: { path: string; handler: Handler }) => (routes.set(r.path, r.handler), () => routes.delete(r.path)) },
    effect: (fn: () => () => void) => void disposers.push(fn()),
    inject: (_deps: string[], cb: (c: unknown) => void) => cb(ctx),
    get: (name: string) => (name === 'connection' ? connection : undefined)
  }
  const server: Server = createServer((req, res) => {
    const h = routes.get(new URL(req.url ?? '/', 'http://x').pathname)
    if (h) h(req, res)
    else {
      res.writeHead(404)
      res.end()
    }
  })
  return { ctx, disposers, server, listen: () => new Promise<number>(resolve => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))) }
}

function send(port: number, method: string, path: string, o: { host?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { host: o.host ?? `127.0.0.1:${port}`, ...(o.headers ?? {}) } }, res => {
      const chunks: Buffer[] = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end(o.body)
  })
}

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

async function start(connection: unknown) {
  env = await makeEnv({ login: false })
  host = fakeHost(connection)
  apply(host.ctx, { stateDir: env.stateDir, dsBot: { home: env.dsHome, apiUrl: env.ds.url }, logFile: false })
  return host.listen()
}

/** 假的 DSH 准入检查（0.2.3 的 admit）：只有受信任的 Host、并且登录了（cookie）才放行；域名不受信任 403，没登录 401。 */
const dshAdmit = (trusted: string[]) => ({
  admit: (facts: { url: string; headers: Record<string, string | string[] | undefined> }) => {
    if (!trusted.includes(new URL(facts.url).hostname)) return { rejection: 403 }
    return facts.headers.cookie === 'dsh-session=ok' ? { peer: 'web' } : { rejection: 401 }
  }
})
const LOGGED_IN = { cookie: 'dsh-session=ok' }
const status = (port: number, o: Parameters<typeof send>[3] = {}) => send(port, 'GET', `${ROUTE_PREFIX}/status`, o)

describe('admit()：回环以外的 Host 要 DSH 放行', () => {
  const base = { method: 'GET', headers: { host: PROXIED, origin: `https://${PROXIED}` }, socket: { remoteAddress: '127.0.0.1' } }
  it('没有 DSH 放行：代理的 Host 拒绝（和以前一样）；DSH 放行了：收', () => {
    expect(admit(base)).toMatchObject({ ok: false, status: 403 })
    expect(admit(base, {})).toMatchObject({ ok: false, status: 403 })
    expect(admit(base, { dshAdmitted: false })).toMatchObject({ ok: false, status: 403 })
    expect(admit(base, { dshAdmitted: true })).toEqual({ ok: true })
  })

  it('DSH 放行了也不松的几条：Origin 不同源、跨站、不是本机来的连接、POST 不是 JSON、没有 Host', () => {
    const ok = { dshAdmitted: true }
    expect(admit({ ...base, headers: { host: PROXIED, origin: 'https://evil.example.com' } }, ok)).toMatchObject({ ok: false, status: 403 })
    expect(admit({ ...base, headers: { ...base.headers, 'sec-fetch-site': 'cross-site' } }, ok)).toMatchObject({ ok: false, status: 403 })
    expect(admit({ ...base, headers: { ...base.headers, 'sec-fetch-site': 'same-site' } }, ok)).toMatchObject({ ok: false, status: 403 })
    expect(admit({ ...base, headers: { ...base.headers, 'sec-fetch-site': 'same-origin' } }, ok)).toEqual({ ok: true })
    expect(admit({ ...base, socket: { remoteAddress: '203.0.113.9' } }, ok)).toMatchObject({ ok: false, status: 403 })
    expect(admit({ ...base, method: 'POST', headers: { ...base.headers, 'content-type': 'text/plain' } }, ok)).toMatchObject({ ok: false, status: 415 })
    expect(admit({ ...base, headers: { origin: `https://${PROXIED}` } }, ok)).toMatchObject({ ok: false, status: 403 })
  })

  it('回环的老情形照旧（有没有放行都一样）', () => {
    const loop = { method: 'GET', headers: { host: '127.0.0.1:8080' }, socket: { remoteAddress: '127.0.0.1' } }
    expect(admit(loop)).toEqual({ ok: true })
    expect(admit(loop, { dshAdmitted: true })).toEqual({ ok: true })
    expect(admit({ ...loop, headers: { host: 'localhost:8080', origin: 'http://localhost:8080' } })).toEqual({ ok: true })
  })
})

/** 回环 Host 受信任、但没登录：DSH 说 401。 */
async function start2() {
  for (const d of host!.disposers) d()
  host!.server.closeAllConnections()
  host!.server.close()
  await env!.close()
  return start(dshAdmit(['127.0.0.1']))
}

describe('路由：经代理的 Host', () => {
  it('DSH 有准入检查、Host 受信任、浏览器登录了：状态能读，remote = true，回答里没有令牌', async () => {
    const port = await start(dshAdmit([PROXIED]))
    const r = await status(port, { host: PROXIED, headers: { ...LOGGED_IN, origin: `https://${PROXIED}`, 'sec-fetch-site': 'same-origin' } })
    expect(r.status).toBe(200)
    const body = JSON.parse(r.text) as Record<string, unknown>
    expect(body).toMatchObject({ mode: 'pending', remote: true })
    expect(r.text).not.toMatch(/mss_|token":"/)
  })

  it('Host 不在 DSH 的受信任主机里：403（就算登录了）；没登录：401 —— 都读不到状态', async () => {
    const port = await start(dshAdmit([PROXIED]))
    const untrusted = await status(port, { host: 'evil.example.com', headers: LOGGED_IN })
    expect(untrusted.status).toBe(403)
    expect(untrusted.text).not.toContain('mode')
    const anon = await status(port, { host: PROXIED })
    expect(anon.status).toBe(401) // 用 DSH 的说法回答：要先登录
    expect(JSON.parse(anon.text).message).toContain('登录')
    expect(anon.text).not.toContain('mode')
  })

  it('DSH 没有准入检查（老版本 / 没有 connection 服务）：代理的 Host 一律拒绝，只收回环', async () => {
    const port = await start(undefined)
    expect((await status(port, { host: PROXIED, headers: LOGGED_IN })).status).toBe(403)
    expect((await status(port)).status).toBe(200)
    expect(JSON.parse((await status(port)).text)).toMatchObject({ remote: false })
  })

  it('connection 服务在、但两种检查接口都没有：也当没有检查，代理的 Host 拒绝', async () => {
    const port = await start({})
    expect((await status(port, { host: PROXIED, headers: LOGGED_IN })).status).toBe(403)
    expect((await status(port)).status).toBe(200)
  })

  it('DSH 的检查抛错：拒绝，不放行', async () => {
    const port = await start({ admit: () => { throw new Error('boom') } })
    expect((await status(port, { host: PROXIED, headers: LOGGED_IN })).status).toBe(403)
  })

  it('老 DSH 的 requestRejection 也算「有检查」：放行（undefined）时代理的 Host 能进', async () => {
    const port = await start({ requestRejection: (req: IncomingMessage) => (req.headers.host === PROXIED ? undefined : 403) })
    expect((await status(port, { host: PROXIED })).status).toBe(200)
    expect((await status(port, { host: 'evil.example.com' })).status).toBe(403)
  })

  it('放行了也照样挡：别的网页（Origin 不同源）、跨站、POST 不是 JSON、过大的请求体', async () => {
    const port = await start(dshAdmit([PROXIED]))
    const hdr = { ...LOGGED_IN }
    expect((await status(port, { host: PROXIED, headers: { ...hdr, origin: 'https://evil.example.com' } })).status).toBe(403)
    expect((await status(port, { host: PROXIED, headers: { ...hdr, 'sec-fetch-site': 'cross-site' } })).status).toBe(403)
    expect((await send(port, 'POST', `${ROUTE_PREFIX}/cancel`, { host: PROXIED, headers: { ...hdr, 'content-type': 'text/plain' }, body: '{}' })).status).toBe(415)
    const big = await send(port, 'POST', `${ROUTE_PREFIX}/info`, { host: PROXIED, headers: { ...hdr, ...JSON_POST }, body: JSON.stringify({ x: 'a'.repeat(70 * 1024) }) }).catch(() => ({ status: 0 }))
    expect([0, 400, 413]).toContain(big.status)
    // 正常的 JSON POST 能过（取消：没有待审核也不报错）
    expect((await send(port, 'POST', `${ROUTE_PREFIX}/cancel`, { host: PROXIED, headers: { ...hdr, ...JSON_POST }, body: '{}' })).status).toBe(200)
  })

  it('回环的老情形：没有 DSH 检查照常 200；DSH 检查拒绝仍然拒绝', async () => {
    const port = await start(dshAdmit([PROXIED]))
    expect((await status(port)).status).toBe(403) // 回环 Host 不在 DSH 的受信任列表里，DSH 说不行 → 仍然拒绝
    expect((await status(port, { headers: LOGGED_IN })).status).toBe(403)
    const login = await start2()
    expect((await status(login)).status).toBe(401)
    expect(JSON.parse((await status(login)).text).message).toContain('登录')
  })
})

describe('整条接入流程：全部经代理的网址', () => {
  it('status → connect（邀请）→ 页面说要重启 DSH（remote）→ 重启（插件启动时补齐能力）→ 运行时连上母舰、状态在线；整个过程没有令牌出现在回答里', async () => {
    env = await makeEnv({ login: false, extraBots: [{ id: 'bot-main', name: '主助手', role: '我的主 bot', isMain: true }] })
    env.ms.addInvite('msi_abcdef123456', { botId: 'zhang-san-bot', owner: 'zhang', ownerName: '张三' })
    mkdirSync(join(env.dsHome, '..', 'profiles', 'desktop', 'node_modules', 'ds-bot'), { recursive: true })
    writeFileSync(join(env.dsHome, '..', 'profiles', 'desktop', 'node_modules', 'ds-bot', 'package.json'), JSON.stringify({ name: 'ds-bot', version: '0.4.3' }))
    host = fakeHost(dshAdmit([PROXIED]))
    const config = { stateDir: env.stateDir, dsBot: { home: env.dsHome, apiUrl: env.ds.url }, logFile: false, push: { backoffInitialMs: 20, backoffMaxMs: 100 }, memory: { team: false } }
    apply(host.ctx, config)
    const port = await host.listen()
    const via = { host: PROXIED, headers: { ...LOGGED_IN, origin: `https://${PROXIED}`, 'sec-fetch-site': 'same-origin' } }
    const get = async () => JSON.parse((await status(port, via)).text)
    const post = (name: string, body: unknown) => send(port, 'POST', `${ROUTE_PREFIX}/${name}`, { host: via.host, headers: { ...via.headers, ...JSON_POST }, body: JSON.stringify(body) })

    expect(await get()).toMatchObject({ mode: 'pending', remote: true })
    const r = await post('connect', { invite: `${env.ms.url}/join/msi_abcdef123456`, botId: 'bot-main' })
    expect(r.status).toBe(200)
    expect(JSON.parse(r.text)).toMatchObject({ ok: true, status: { mode: 'connected', remote: true, bindings: [{ capability: 'pending-restart' }] } })
    expect(r.text).not.toMatch(/mst_fake_/)
    expect(await get()).toMatchObject({ remote: true, bindings: [{ capability: 'pending-restart' }] })
    // 没登录的浏览器打同一个网址：读不到
    expect((await status(port, { host: PROXIED, headers: { origin: `https://${PROXIED}` } })).status).toBe(401)

    // 重启 DSH：插件重新启动，DS Bot 还没拿 state.lock —— 补齐能力和本机 API 令牌，运行时连上母舰
    for (const d of host.disposers) d()
    host.disposers.length = 0
    apply(host.ctx, config)
    await waitFor(() => env!.ms.pushConnections('zhang-san-bot') === 1, '重启后插件连上母舰')
    await waitFor(async () => (await get()).bindings[0].phase === 'online', '状态变成在线')
    expect((await get()).bindings[0]).toMatchObject({ capability: 'ready' })
  })
})

describe('经代理再接入另一个 bot', () => {
  it('同样要 DSH 放行：放行了第二个 bot 能接入（两个各自的能力名），没登录 / 域名不受信任 / 没有准入检查都接入不了', async () => {
    env = await makeEnv({ login: false, extraBots: [{ id: 'bot-main', name: '主助手', role: '我的主 bot', isMain: true }] })
    env.ms.addInvite('msi_abcdef123456', { botId: 'zhang-san-bot', owner: 'zhang', ownerName: '张三' })
    env.ms.addInvite('msi_second0000001', { botId: 'li-si-bot', owner: 'li', ownerName: '李四' })
    mkdirSync(join(env.dsHome, '..', 'profiles', 'desktop', 'node_modules', 'ds-bot'), { recursive: true })
    writeFileSync(join(env.dsHome, '..', 'profiles', 'desktop', 'node_modules', 'ds-bot', 'package.json'), JSON.stringify({ name: 'ds-bot', version: '0.4.3' }))
    host = fakeHost(dshAdmit([PROXIED]))
    apply(host.ctx, { stateDir: env.stateDir, dsBot: { home: env.dsHome, apiUrl: env.ds.url }, logFile: false, push: { backoffInitialMs: 20, backoffMaxMs: 100 }, memory: { team: false } })
    const port = await host.listen()
    const via = { host: PROXIED, headers: { ...LOGGED_IN, origin: `https://${PROXIED}`, 'sec-fetch-site': 'same-origin' } }
    const post = (name: string, body: unknown, o: Parameters<typeof send>[3] = via) => send(port, 'POST', `${ROUTE_PREFIX}/${name}`, { host: o.host ?? via.host, headers: { ...(o.headers ?? via.headers), ...JSON_POST }, body: JSON.stringify(body) })
    const get = async () => JSON.parse((await status(port, via)).text)
    expect(JSON.parse((await post('connect', { invite: `${env.ms.url}/join/msi_abcdef123456`, botId: 'bot-main' })).text)).toMatchObject({ ok: true })

    // 没登录 / 域名不受信任：读不到、接入不了，第二个 bot 没动
    expect((await post('connect', { invite: `${env.ms.url}/join/msi_second0000001`, botId: 'bot-1' }, { host: PROXIED, headers: { origin: `https://${PROXIED}` } })).status).toBe(401)
    expect((await post('connect', { invite: `${env.ms.url}/join/msi_second0000001`, botId: 'bot-1' }, { host: 'evil.example.com', headers: { ...LOGGED_IN, origin: 'https://evil.example.com' } })).status).toBe(403)
    expect(env.ms.redeemed).toHaveLength(1)
    expect(env.store.listConnections().map(c => c.localBotId)).toEqual(['bot-main'])
    expect((await get()).canAdd).toBe(true)

    // 放行了：接入第二个 bot
    const second = JSON.parse((await post('connect', { invite: `${env.ms.url}/join/msi_second0000001`, botId: 'bot-1' })).text)
    expect(second).toMatchObject({ ok: true, status: { remote: true, bindings: [{ localBotId: 'bot-main' }, { localBotId: 'bot-1' }] } })
    expect(env.store.listConnections().map(c => [c.localBotId, c.capability]).sort()).toEqual([['bot-1', 'ms-li-si-bot'], ['bot-main', 'mothership']])
    expect(JSON.stringify(second)).not.toMatch(/mst_fake_/)
    // 断开第二个：只动它；要指明是哪个
    expect(JSON.parse((await post('disconnect', {})).text)).toMatchObject({ ok: false })
    expect(JSON.parse((await post('disconnect', { botId: 'bot-1' })).text)).toMatchObject({ ok: true, status: { bindings: [{ localBotId: 'bot-main' }] } })
  })

  it('DSH 没有准入检查（老版本）：经代理的 Host 一律拒绝，接入不了', async () => {
    env = await makeEnv({ login: false })
    host = fakeHost(undefined)
    apply(host.ctx, { stateDir: env.stateDir, dsBot: { home: env.dsHome, apiUrl: env.ds.url }, logFile: false })
    const port = await host.listen()
    const r = await send(port, 'POST', `${ROUTE_PREFIX}/connect`, { host: PROXIED, headers: { ...JSON_POST, ...LOGGED_IN, origin: `https://${PROXIED}` }, body: JSON.stringify({ invite: `${env.ms.url}/join/msi_abcdef123456` }) })
    expect(r.status).toBe(403)
    expect(env.ms.redeemed).toEqual([])
  })
})
