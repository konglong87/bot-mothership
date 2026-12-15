import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Connector } from './connect.ts'
import type { HostGate } from './hostgate.ts'

/**
 * 「接入母舰」页面的 Host 一半：几条小路由，浏览器那一半（client.js）来调。
 *
 *   GET  /plugins-config/mothership-connect/status    页面状态（不含任何令牌）
 *   POST /plugins-config/mothership-connect/info      {mothershipUrl?}             母舰公开信息里的角色清单（申请加入页用）
 *   POST /plugins-config/mothership-connect/connect   {invite, botId?, personName?, apiToken?}   用邀请链接接入（已经接入过 bot 时 = 再接入另一个 bot，botId 选还没接入的）
 *   POST /plugins-config/mothership-connect/apply     {mothershipUrl?, personName, role?, botId?, apiToken?}   申请加入（等管理员审核）
 *   POST /plugins-config/mothership-connect/cancel    {}                           放弃等待 / 重新申请
 *   POST /plugins-config/mothership-connect/disconnect {botId?}                    断开一个 bot（下次启动时清理；只有一个页面接入的 bot 时不用给 botId）
 *   POST /plugins-config/mothership-connect/finish    {botId?}                     接入时没写成的，再试一次
 *   GET  /plugins-config/mothership-connect/prompts   母舰的会话日志团队总开关（页面不显示上传过的内容）
 *   POST /plugins-config/mothership-connect/prompt-log {enabled}                   开 / 关「上传我对 bot 说的话」
 *   POST /plugins-config/mothership-connect/session-mcp {enabled}                  开 / 关「普通会话也能用母舰」
 *
 * 鉴权：先过 DSH 自己的准入检查（hostgate.ts：connection.requestRejection / admit，有就必须过）；再加下面我们自己的。
 * DSH 0.2.3 的 webServer 默认要求已登录（auth: required，桌面版靠私有 cookie、网页版靠启动令牌）；
 * 0.2.1-rc.3 的 webServer 没有这一层，所以这里自己再把关一遍，两个版本都一样严：
 *   只收本机连接；Host 必须是回环地址（防 DNS 重绑定）；有 Origin 就必须和 Host 同源（防别的网页偷偷提交）；
 *   POST 必须是 application/json（跨站的 JSON 请求要先预检，我们不放行）；请求体 ≤ 64 KB；
 *   所有回答 no-store，令牌从不出现在回答里。
 * 反向代理（网页版 DSH 放在 nginx 后面，--public-url / --trusted-host 指到对外域名）：回环以外的 Host 只在
 *   「DSH 自己的准入检查存在、并且放行了这个请求」时才收（也就是这个 Host 在 DSH 的受信任主机里、浏览器也登录了）；
 *   没有准入检查的 DSH 版本、或检查不放行（域名不受信任、没登录）一律照旧只收回环 Host。
 *   其余各条（本机连接、有 Origin 就必须和 Host 同源、Sec-Fetch-Site、POST 只收 JSON、64 KB、no-store、回答里没有令牌）在代理下一样严。
 * 桌面版转发请求时会去掉 Origin 和 Cookie 之外的头（Host 换成真实地址），所以「没有 Origin」要放行；
 * 它不走浏览器的 cookie，别的网页也碰不到它的私有凭据。
 */

export const ROUTE_PREFIX = '/plugins-config/mothership-connect'
export const ROUTES = ['status', 'info', 'connect', 'apply', 'cancel', 'disconnect', 'finish', 'prompts', 'prompt-log', 'session-mcp', 'auto-join'] as const
export type RouteName = (typeof ROUTES)[number]

const MAX_BODY = 64 * 1024

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

const isLoopbackAddress = (a: string | undefined): boolean => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1' || (a?.startsWith('127.') ?? false)

const isLoopbackHostname = (hostname: string): boolean => LOOPBACK_HOSTS.has(hostname) || hostname.endsWith('.localhost')

/** 这个请求是不是经过回环以外的地址（反向代理 / 对外域名）进来的：页面据此把「重开 App」换成「重启 DSH」。 */
export function isRemoteHost(req: Pick<IncomingMessage, 'headers'>): boolean {
  try {
    return !isLoopbackHostname(new URL(`http://${first(req.headers.host) ?? ''}`).hostname)
  } catch {
    return false
  }
}

const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v)

export type Admission = { ok: true } | { ok: false; status: number; message: string }

/** 请求能不能进来（不看路径和方法）。导出是为了单独测。 */
export function admit(req: Pick<IncomingMessage, 'headers' | 'method'> & { socket?: { remoteAddress?: string | undefined } }, opts: { dshAdmitted?: boolean } = {}): Admission {
  if (!isLoopbackAddress(req.socket?.remoteAddress)) return { ok: false, status: 403, message: '这个页面只能在本机使用。' }
  const host = first(req.headers.host)
  if (!host) return { ok: false, status: 403, message: '请求不完整。' }
  let hostname: string
  try {
    hostname = new URL(`http://${host}`).hostname
  } catch {
    return { ok: false, status: 403, message: '请求不完整。' }
  }
  if (!isLoopbackHostname(hostname) && opts.dshAdmitted !== true) return { ok: false, status: 403, message: '这个页面只能通过本机地址打开。' }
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

/** 回答里带着的 status（connect / apply / finish 等返回的）也标上 remote，页面拿它直接换状态时文案不会跳回「重开 App」。 */
function withRemote<T>(body: T, req: Pick<IncomingMessage, 'headers'>): T {
  const st = (body as { status?: unknown } | null)?.status
  return st !== null && typeof st === 'object' && !Array.isArray(st) ? { ...body, status: { ...st, remote: isRemoteHost(req) } } : body
}

export const send = (res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra })
  res.end(JSON.stringify(body))
}

export function readJson(req: IncomingMessage): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false }> {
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
      // 先问 DSH 自己的准入检查（Host / Origin 围栏 + 浏览器登录）：检查存在并放行，才允许回环以外的 Host（反向代理后面）；其余情况照旧只收回环
      const gated = hostGate !== undefined && (hostGate.available?.() ?? true)
      const rejection = gated ? hostGate(req) : undefined
      const refuse = (code: number) => send(res, code, { ok: false, message: code === 401 ? '需要先登录 DSH：请重新打开 DSH 的网址。' : '这个请求来自不受信任的地址，已拒绝。' })
      // 经代理的 Host 被 DSH 拒绝（没登录 401 / 域名不受信任 403）：直接用 DSH 的说法回答，比「只能本机打开」有用
      if (gated && rejection !== undefined && isRemoteHost(req)) return refuse(rejection)
      const verdict = admit(req, { dshAdmitted: gated && rejection === undefined })
      if (!verdict.ok) return send(res, verdict.status, { ok: false, message: verdict.message })
      if (rejection !== undefined) return refuse(rejection)
      if (req.method !== method && !(method === 'GET' && req.method === 'HEAD')) return send(res, 405, { ok: false, message: '不支持这种请求。' }, { allow: method })
      try {
        if (name === 'status') return send(res, 200, { ...connector.status(), remote: isRemoteHost(req) })
        if (name === 'prompts') return send(res, 200, await connector.promptLog())
        const body = await readJson(req)
        if (!body.ok) return send(res, 400, { ok: false, message: '请求内容不对。' })
        if (name === 'info') return send(res, 200, await connector.info(body.value))
        if (name === 'connect') return send(res, 200, withRemote(await connector.connect(body.value), req))
        if (name === 'apply') return send(res, 200, withRemote(await connector.apply(body.value), req))
        if (name === 'cancel') return send(res, 200, withRemote(connector.cancel(), req))
        if (name === 'disconnect') return send(res, 200, withRemote(connector.disconnect(body.value), req))
        if (name === 'prompt-log') return send(res, 200, connector.setPromptLog(body.value))
        if (name === 'session-mcp') return send(res, 200, connector.setSessionMcp(body.value))
        if (name === 'auto-join') return send(res, 200, connector.setAutoJoin(body.value))
        return send(res, 200, withRemote(await connector.finish(body.value), req))
      } catch {
        // 内部出错：不把细节（可能带路径）给页面
        return send(res, 500, { ok: false, message: '插件出错了，请稍后再试；如果一直这样，请把日志发给管理员。' })
      }
    })()
  }
}
