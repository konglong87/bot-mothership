import { describe, expect, it, vi } from 'vitest'
import { ApiError, createApi } from '../public/js/api.js'

const BASE = 'http://127.0.0.1:1/admin/v1/'
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function make(fetchImpl, extra = {}) {
  return createApi({ base: BASE, getToken: () => 'tok-123', fetchImpl, ...extra })
}

describe('接口客户端', () => {
  it('GET 带 Bearer 令牌，地址拼在 /admin/v1/ 下，不带正文', async () => {
    const f = vi.fn(async () => json(200, { ok: 1 }))
    expect(await make(f).get('/bots?owner=a')).toEqual({ ok: 1 })
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('http://127.0.0.1:1/admin/v1/bots?owner=a')
    expect(init.method).toBe('GET')
    expect(init.headers.Authorization).toBe('Bearer tok-123')
    expect(init.body).toBeUndefined()
  })

  it('POST 把对象当 JSON 发出去，并带 Content-Type', async () => {
    const f = vi.fn(async () => json(200, { ok: true }))
    await make(f).post('kill', { scope: 'global', on: true, reason: '测试' })
    const [, init] = f.mock.calls[0]
    expect(init.method).toBe('POST')
    expect(init.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(init.body)).toEqual({ scope: 'global', on: true, reason: '测试' })
  })

  it('没有令牌时不带 Authorization', async () => {
    const f = vi.fn(async () => json(200, {}))
    await createApi({ base: BASE, getToken: () => null, fetchImpl: f }).get('overview')
    expect(f.mock.calls[0][1].headers.Authorization).toBeUndefined()
  })

  it('401：通知外壳「登录失效」，错误里是接口给的中文说明', async () => {
    const onUnauthorized = vi.fn()
    const api = make(async () => json(401, { error: 'unauthorized', message: '管理员令牌不对' }), { onUnauthorized })
    const err = await api.get('overview').catch(e => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(401)
    expect(err.code).toBe('unauthorized')
    expect(err.message).toBe('管理员令牌不对')
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })

  it('403 / 400 / 409：显示接口的 message；没有 message 就用带 HTTP 状态的默认说明', async () => {
    const e403 = await make(async () => json(403, { error: 'not_approver', message: '你不在审批人名单里' })).post('x').catch(e => e)
    expect(e403.code).toBe('not_approver')
    expect(e403.message).toBe('你不在审批人名单里')
    const e409 = await make(async () => json(409, {})).post('x').catch(e => e)
    expect(e409.status).toBe(409)
    expect(e409.message).toContain('HTTP 409')
  })

  it('非 401 的错误不会触发「登录失效」', async () => {
    const onUnauthorized = vi.fn()
    await make(async () => json(500, { error: 'internal_error', message: '母舰出错了' }), { onUnauthorized }).get('x').catch(() => {})
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  it('连不上：状态 0，给一句看得懂的话', async () => {
    const err = await make(async () => {
      throw new TypeError('fetch failed')
    }).get('overview').catch(e => e)
    expect(err.status).toBe(0)
    expect(err.code).toBe('network')
    expect(err.message).toContain('连不上母舰')
  })

  it('返回的不是 JSON（比如网关的 502 页面）：不崩，给默认说明', async () => {
    const err = await make(async () => new Response('<html>Bad Gateway</html>', { status: 502 })).get('overview').catch(e => e)
    expect(err.status).toBe(502)
    expect(err.message).toContain('HTTP 502')
    const ok = await make(async () => new Response('<html>hi</html>', { status: 200 })).get('overview').catch(e => e)
    expect(ok.code).toBe('bad_response')
  })

  it('超时：中止请求并说清楚', async () => {
    const f = (_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
    const err = await make(f, { timeoutMs: 20 }).get('overview').catch(e => e)
    expect(err.code).toBe('timeout')
    expect(err.message).toContain('超时')
  })
})
