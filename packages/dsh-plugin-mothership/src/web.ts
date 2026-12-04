import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Connector } from './connect.ts'
import type { HostGate } from './hostgate.ts'

/**
 * 「接入母舰」页面的 Host 一半：几条小路由，浏览器那一半（client.js）来调。
 *
 *   GET  /plugins-config/mothership-connect/status    页面状态（不含任何令牌）
 *   POST /plugins-config/mothership-connect/info      {mothershipUrl?}             母舰公开信息里的角色清单（申请加入页用）
 *   POST /plugins-config/mothership-connect/connect   {invite, botId?, personName?, apiToken?}   用邀请链接接入
 *   POST /plugins-config/mothership-connect/apply     {mothershipUrl?, personName, role?, botId?, apiToken?}   申请加入（等管理员审核）
 *   POST /plugins-config/mothership-connect/cancel    {}                           放弃等待 / 重新申请
 *   POST /plugins-config/mothership-connect/disconnect {}                          断开母舰（下次启动时清理）
 *   POST /plugins-config/mothership-connect/finish    {}                           接入时没写成的，再试一次
 *   GET  /plugins-config/mothership-connect/prompts   最近被上传的提示词（最近 20 条）和母舰的团队总开关（只返回自己的）
 *   POST /plugins-config/mothership-connect/prompt-log {enabled}                   开 / 关「上传我对 bot 说的话」
 *
 * 鉴权：先过 DSH 自己的准入检查（hostgate.ts：connection.requestRejection / admit，有就必须过）；再加下面我们自己的。
 * DSH 0.2.3 的 webServer 默认要求已登录（auth: required，桌面版靠私有 cookie、网页版靠启动令牌）；
 * 0.2.1-rc.3 的 webServer 没有这一层，所以这里自己再把关一遍，两个版本都一样严：
 *   只收本机连接；Host 必须是回环地址（防 DNS 重绑定）；有 Origin 就必须和 Host 同源（防别的网页偷偷提交）；
 *   POST 必须是 application/json（跨站的 JSON 请求要先预检，我们不放行）；请求体 ≤ 64 KB；
 *   所有回答 no-store，令牌从不出现在回答里。
 * 桌面版转发请求时会去掉 Origin 和 Cookie 之外的头（Host 换成真实地址），所以「没有 Origin」要放行；
 * 它不走浏览器的 cookie，别的网页也碰不到它的私有凭据。
 */

export const ROUTE_PREFIX = '/plugins-config/mothership-connect'
export const ROUTES = ['status', 'info', 'connect', 'apply', 'cancel', 'disconnect', 'finish', 'prompts', 'prompt-log'] as const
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
export function routeHandler(name: RouteName, connector: Connector, hostGate?: HostGate): (req: IncomingMessage, res: ServerResponse) => void {
  const method = name === 'status' || name === 'prompts' ? 'GET' : 'POST'
  return (req, res) => {
    void (async () => {
      const verdict = admit(req)
      if (!verdict.ok) return send(res, verdict.status, { ok: false, message: verdict.message })
      // 再问 DSH 自己的准入检查（Host / Origin 围栏 + 浏览器登录）；没有这个检查就只靠上面我们自己的
      const rejection = hostGate ? hostGate(req) : undefined
      if (rejection !== undefined) return send(res, rejection, { ok: false, message: rejection === 401 ? '需要先登录 DSH：请重新打开 DSH 的网址。' : '这个请求来自不受信任的地址，已拒绝。' })
      if (req.method !== method && !(method === 'GET' && req.method === 'HEAD')) return send(res, 405, { ok: false, message: '不支持这种请求。' }, { allow: method })
      try {
        if (name === 'status') return send(res, 200, connector.status())
        if (name === 'prompts') return send(res, 200, await connector.promptLog())
        const body = await readJson(req)
        if (!body.ok) return send(res, 400, { ok: false, message: '请求内容不对。' })
        if (name === 'info') return send(res, 200, await connector.info(body.value))
        if (name === 'connect') return send(res, 200, await connector.connect(body.value))
        if (name === 'apply') return send(res, 200, await connector.apply(body.value))
        if (name === 'cancel') return send(res, 200, connector.cancel())
        if (name === 'disconnect') return send(res, 200, connector.disconnect())
        if (name === 'prompt-log') return send(res, 200, connector.setPromptLog(body.value))
        return send(res, 200, await connector.finish())
      } catch {
        // 内部出错：不把细节（可能带路径）给页面
        return send(res, 500, { ok: false, message: '插件出错了，请稍后再试；如果一直这样，请把日志发给管理员。' })
      }
    })()
  }
}
