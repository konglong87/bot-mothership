import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Connector } from './connect.ts'

/**
 * 「接入母舰」页面的 Host 一半：几条小路由，浏览器那一半（client.js）来调。
 *
 *   GET  /plugins-config/mothership-connect/status    页面状态（不含任何令牌）
 *   POST /plugins-config/mothership-connect/check     {apiToken?}                  用 DS Bot 的 API 令牌列出本机 bot
 *   POST /plugins-config/mothership-connect/connect   {invite, apiToken?, botId}   接入
 *   POST /plugins-config/mothership-connect/finish    {}                           接入时没挂上能力的，再试一次
 *
 * 鉴权：DSH 0.2.3 的 webServer 默认要求已登录（auth: required，桌面版靠私有 cookie、网页版靠启动令牌）；
 * 0.2.1-rc.3 的 webServer 没有这一层，所以这里自己再把关一遍，两个版本都一样严：
 *   只收本机连接；Host 必须是回环地址（防 DNS 重绑定）；有 Origin 就必须和 Host 同源（防别的网页偷偷提交）；
 *   POST 必须是 application/json（跨站的 JSON 请求要先预检，我们不放行）；请求体 ≤ 64 KB；
 *   所有回答 no-store，令牌从不出现在回答里。
 * 桌面版转发请求时会去掉 Origin 和 Cookie 之外的头（Host 换成真实地址），所以「没有 Origin」要放行；
 * 它不走浏览器的 cookie，别的网页也碰不到它的私有凭据。
 */

export const ROUTE_PREFIX = '/plugins-config/mothership-connect'
export const ROUTES = ['status', 'check', 'connect', 'finish'] as const
export type RouteName = (typeof ROUTES)[number]

const MAX_BODY = 64 * 1024

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

const isLoopbackAddress = (a: string | undefined): boolean => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1' || (a?.startsWith('127.') ?? false)

const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v)

export type Admission = { ok: true } | { ok: false; status: number; message: string }

/** 请求能不能进来（不看路径和方法）。导出是为了单独测。 */
export function admit(req: Pick<IncomingMessage, 'headers' | 'method'> & { socket?: { remoteAddress?: string | undefined } }): Admission {
  if (!isLoopbackAddress(req.socket?.remoteAddress)) return { ok: false, status: 403, message: '这个页面只能在本机使用。' }
  const host = first(req.headers.host)
  if (!host) return { ok: false, status: 403, message: '请求不完整。' }
  let hostname: string
  try {
    hostname = new URL(`http://${host}`).hostname
  } catch {
    return { ok: false, status: 403, message: '请求不完整。' }
  }
  if (!LOOPBACK_HOSTS.has(hostname) && !hostname.endsWith('.localhost')) return { ok: false, status: 403, message: '这个页面只能通过本机地址打开。' }
  const origin = first(req.headers.origin)
  if (origin !== undefined) {
    let same = false
    try {
      same = new URL(origin).host === host
    } catch {
      same = false
    }
    if (!same) return { ok: false, status: 403, message: '请求来源不对。' }
  }
  const site = first(req.headers['sec-fetch-site'])
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return { ok: false, status: 403, message: '请求来源不对。' }
  if (req.method === 'POST') {
    const type = first(req.headers['content-type'])?.split(';')[0]?.trim().toLowerCase()
    if (type !== 'application/json') return { ok: false, status: 415, message: '请求格式不对。' }
  }
  return { ok: true }
}

const send = (res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra })
  res.end(JSON.stringify(body))
}

function readJson(req: IncomingMessage): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false }> {
  return new Promise(resolve => {
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    const end = (r: { ok: true; value: Record<string, unknown> } | { ok: false }) => {
      if (!done) {
        done = true
        resolve(r)
      }
    }
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        end({ ok: false })
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      try {
        const v: unknown = chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString('utf8'))
        end(typeof v === 'object' && v !== null && !Array.isArray(v) ? { ok: true, value: v as Record<string, unknown> } : { ok: false })
      } catch {
        end({ ok: false })
      }
    })
    req.on('error', () => end({ ok: false }))
  })
}

/** 一条路由的处理函数（注册到 webServer 上用）。 */
export function routeHandler(name: RouteName, connector: Connector): (req: IncomingMessage, res: ServerResponse) => void {
  const method = name === 'status' ? 'GET' : 'POST'
  return (req, res) => {
    void (async () => {
      const verdict = admit(req)
      if (!verdict.ok) return send(res, verdict.status, { ok: false, message: verdict.message })
      if (req.method !== method && !(method === 'GET' && req.method === 'HEAD')) return send(res, 405, { ok: false, message: '不支持这种请求。' }, { allow: method })
      try {
        if (name === 'status') return send(res, 200, connector.status())
        const body = await readJson(req)
        if (!body.ok) return send(res, 400, { ok: false, message: '请求内容不对。' })
        if (name === 'check') return send(res, 200, await connector.check(body.value))
        if (name === 'connect') return send(res, 200, await connector.connect(body.value))
        return send(res, 200, await connector.finish())
      } catch {
        // 内部出错：不把细节（可能带路径）给页面
        return send(res, 500, { ok: false, message: '插件出错了，请稍后再试；如果一直这样，请把日志发给管理员。' })
      }
    })()
  }
}
