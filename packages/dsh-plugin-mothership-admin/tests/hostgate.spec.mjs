import { describe, expect, it } from 'vitest'
import { apply, connectHostGate, gateFromConnection } from '../index.js'

const req = { method: 'GET', url: '/plugins-config/mothership-admin.json', headers: { host: '127.0.0.1:9' }, socket: {} }

const mount = (connection) => {
  const routes = []
  const injected = []
  const ctx = {
    webServer: { register: r => (routes.push(r), () => {}) },
    effect: fn => fn(),
    inject: (deps, cb) => (injected.push(deps), cb(ctx)),
    get: name => (name === 'connection' ? connection : undefined)
  }
  apply(ctx, { adminUrl: 'http://x/admin/' })
  return { handler: routes[0].handler, injected }
}
const call = (handler) => {
  const out = { status: 0, body: undefined }
  handler(req, { writeHead: s => { out.status = s }, end: b => { out.body = b } })
  return out
}

describe('DSH 准入检查（Host 那一半的路由）', () => {
  it('requestRejection（DSH 0.2.1 / 0.2.2）：给 401 就 401、不带内容；放行才 200', () => {
    let answer = 401
    const { handler } = mount({ requestRejection: () => answer })
    const r = call(handler)
    expect(r.status).toBe(401)
    expect(r.body).toBe(JSON.stringify({ ok: false }))
    answer = undefined
    expect(call(handler).status).toBe(200)
  })

  it('admit（DSH 0.2.3 起）：{ rejection } 拒绝，{ peer } 放行，没回答 = 403；读到的是绝对网址', () => {
    let answer = { rejection: 403 }
    let seen
    const { handler } = mount({ admit: facts => ((seen = facts), answer) })
    expect(call(handler).status).toBe(403)
    expect(seen.url).toBe('http://127.0.0.1:9/plugins-config/mothership-admin.json')
    answer = { peer: 'desktop' }
    expect(call(handler).status).toBe(200)
    answer = undefined
    expect(call(handler).status).toBe(403)
  })

  it('检查抛错 → 403；DSH 没有这个服务 → 照常 200', () => {
    expect(call(mount({ requestRejection: () => { throw new Error('boom') } }).handler).status).toBe(403)
    expect(call(mount(undefined).handler).status).toBe(200)
  })

  it('声明了 connection 和 connection.authentication；没有 inject/get 的上下文也不报错', () => {
    expect(mount(undefined).injected).toEqual([['connection', 'connection.authentication']])
    expect(connectHostGate({}).check(req)).toBeUndefined()
    expect(gateFromConnection({})).toBeUndefined()
  })
})
