import { createServer, request as httpRequest } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { connectHostGate, gateFromConnection } from '../src/hostgate.ts'
import { apply } from '../src/index.ts'
import { ROUTE_PREFIX } from '../src/web.ts'
import { makeEnv } from './helpers.ts'
import type { Env } from './helpers.ts'

type Handler = (req: IncomingMessage, res: ServerResponse) => void

/** 假 DSH：webServer 收路由；ctx.get('connection') 给指定的 connection 服务；ctx.inject 马上回调。 */
function fakeHost(connection: unknown) {
  const routes = new Map<string, Handler>()
  const disposers: Array<() => void> = []
  const injected: string[][] = []
  const ctx: Record<string, unknown> = {
    webServer: { register: (r: { path: string; handler: Handler }) => (routes.set(r.path, r.handler), () => routes.delete(r.path)) },
    effect: (fn: () => () => void) => void disposers.push(fn()),
    inject: (deps: string[], cb: (c: unknown) => void) => {
      injected.push(deps)
      cb(ctx)
    },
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
  return { ctx, injected, disposers, server, listen: () => new Promise<number>(resolve => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))) }
}

function get(port: number, path: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: 'GET', path, headers: { host: `127.0.0.1:${port}` } }, res => {
      const chunks: Buffer[] = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end()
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

describe('gateFromConnection：两种 DSH 的检查', () => {
  it('requestRejection（DSH 0.2.1 / 0.2.2）：返回它给的状态码；放行给 undefined', () => {
    const calls: number[] = []
    const gate = gateFromConnection({ requestRejection: () => (calls.push(1), 401) })!
    expect(gate({ headers: {} } as IncomingMessage)).toBe(401)
    expect(gateFromConnection({ requestRejection: () => undefined })!({ headers: {} } as IncomingMessage)).toBeUndefined()
  })

  it('admit（DSH 0.2.3 起）：{ rejection } 给状态码，{ peer } 放行，什么都不给 = 403；admit 读到的是绝对网址', () => {
    let seen: { url?: string; method?: string } = {}
    const mk = (answer: unknown) => gateFromConnection({ admit: (facts: { url: string; method: string }) => ((seen = facts), answer) })!
    const req = { url: '/plugins-config/x', method: 'GET', headers: { host: '127.0.0.1:9' }, socket: {} } as unknown as IncomingMessage
    expect(mk({ rejection: 401 })(req)).toBe(401)
    expect(mk({ peer: 'local' })(req)).toBeUndefined()
    expect(mk(undefined)(req)).toBe(403)
    expect(seen).toMatchObject({ url: 'http://127.0.0.1:9/plugins-config/x', method: 'GET' })
  })

  it('两种都没有（或没有 connection）：没有检查', () => {
    expect(gateFromConnection({})).toBeUndefined()
    expect(gateFromConnection(undefined)).toBeUndefined()
  })
})

describe('connectHostGate：出错一律拒绝', () => {
  it('检查函数抛错 → 403；读 connection 抛错 → 403；没有 get → 放行（只剩我们自己的检查）', () => {
    const req = { headers: {} } as IncomingMessage
    expect(connectHostGate({ get: () => ({ requestRejection: () => { throw new Error('boom') } }) }).check(req)).toBe(403)
    expect(connectHostGate({ get: () => { throw new Error('no inject') } }).check(req)).toBe(403)
    expect(connectHostGate({}).check(req)).toBeUndefined()
  })

  it('声明了 connection 和 connection.authentication（admit 要靠它验登录）', () => {
    const declared: string[][] = []
    connectHostGate({ inject: deps => void declared.push(deps) })
    expect(declared).toEqual([['connection', 'connection.authentication']])
  })
})

describe('路由 + DSH 准入检查', () => {
  it('DSH 说 401 → 所有路由 401，回答没有细节；放行才正常', async () => {
    let answer: number | undefined = 401
    const port = await start({ requestRejection: () => answer })
    const r = await get(port, `${ROUTE_PREFIX}/status`)
    expect(r.status).toBe(401)
    expect(JSON.parse(r.text)).toEqual({ ok: false, message: '需要先登录 DSH：请重新打开 DSH 的网址。' })
    answer = undefined
    expect((await get(port, `${ROUTE_PREFIX}/status`)).status).toBe(200)
  })

  it('DSH 0.2.3 的 admit：{ rejection: 403 } 拒绝；{ peer } 放行', async () => {
    let answer: unknown = { rejection: 403 }
    const port = await start({ admit: () => answer })
    expect((await get(port, `${ROUTE_PREFIX}/status`)).status).toBe(403)
    answer = { peer: 'desktop' }
    expect((await get(port, `${ROUTE_PREFIX}/status`)).status).toBe(200)
  })

  it('DSH 的检查抛错 → 403（不放行）；DSH 没有这个服务 → 只靠我们自己的检查，照常 200', async () => {
    const port1 = await start({
      requestRejection: () => {
        throw new Error('boom')
      }
    })
    expect((await get(port1, `${ROUTE_PREFIX}/status`)).status).toBe(403)
    for (const d of host!.disposers) d()
    host!.server.closeAllConnections()
    host!.server.close()
    await env!.close()
    const port2 = await start(undefined)
    expect((await get(port2, `${ROUTE_PREFIX}/status`)).status).toBe(200)
  })

  it('我们自己的检查仍然先挡：跨站请求即使 DSH 放行也是 403', async () => {
    const port = await start({ requestRejection: () => undefined })
    const r = await new Promise<number>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, method: 'GET', path: `${ROUTE_PREFIX}/status`, headers: { host: `127.0.0.1:${port}`, origin: 'https://evil.example' } }, res => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })
      req.on('error', reject)
      req.end()
    })
    expect(r).toBe(403)
  })
})
