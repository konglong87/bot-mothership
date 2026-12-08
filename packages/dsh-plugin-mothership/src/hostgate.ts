import type { IncomingMessage } from 'node:http'

/**
 * DSH 自己的「请求准入」检查（Host Connection 服务）：Host / Origin 围栏，再加浏览器登录。
 *   - 老一点的 DSH（0.2.1 / 0.2.2）：connection.requestRejection(request) → 403 / 401 / undefined（放行）
 *   - DSH 0.2.3 起：connection.admit(facts) → { rejection: 状态码 } | { peer }
 * 我们自己的检查（web.ts 里的 admit：本机、回环 Host、同源、JSON）照旧先做；这里再问一遍 DSH 自己，两道都过才放行。
 * DSH 没有这个服务（无界面的 profile、或更老的版本）时只剩我们自己的检查；检查本身出错一律当拒绝（不放行）。
 */

/**
 * 检查函数：要拒绝给状态码，放行给 undefined。`available()` 说 DSH 的准入检查现在有没有（没有 connection 服务、或两种接口都没有 = 没有）——
 * 「放行」和「没有检查」都是 undefined，只看返回值分不出来；web.ts 只有在检查**有、而且放行了**的时候，才接受回环以外的 Host（反向代理后面用）。
 * 没有 available 的函数（测试里直接传的）当作有。
 */
export type HostGate = ((request: IncomingMessage) => number | undefined) & { available?: () => boolean }

interface ConnectionLike {
  requestRejection?: unknown
  admit?: unknown
}

interface GateContext {
  get?: (name: string) => unknown
  inject?: (deps: string[], callback: (ctx: GateContext) => void | (() => void)) => unknown
}

/** `connection.admit` 读的请求：方法、头、socket、绝对网址（进来的 request.url 只有路径）。 */
export function admissionFacts(request: IncomingMessage): { method: string; headers: IncomingMessage['headers']; socket: IncomingMessage['socket']; url: string } {
  const host = request.headers.host ?? 'localhost'
  const scheme = (request.socket as { encrypted?: boolean } | undefined)?.encrypted === true ? 'https' : 'http'
  let url: string
  try {
    url = new URL(request.url ?? '/', `${scheme}://${host}`).href
  } catch {
    url = `${scheme}://localhost/`
  }
  return { method: request.method ?? 'GET', headers: request.headers, socket: request.socket, url }
}

/** 从一个 connection 服务得到检查函数；两种都没有就是 undefined。 */
export function gateFromConnection(connection: ConnectionLike | undefined): HostGate | undefined {
  if (!connection) return undefined
  const reject = connection.requestRejection
  if (typeof reject === 'function') return request => (reject as (r: unknown) => number | undefined).call(connection, request)
  const admit = connection.admit
  if (typeof admit === 'function') {
    return request => {
      const answer = (admit as (facts: unknown) => { rejection?: unknown } | undefined).call(connection, admissionFacts(request))
      return typeof answer?.rejection === 'number' ? answer.rejection : answer === undefined ? 403 : undefined
    }
  }
  return undefined
}

/**
 * 接上 DSH 的准入检查。返回 `check(request)`：要拒绝就给状态码，放行给 undefined；`dispose` 在插件停用时调用。
 * connection.admit 要靠 connection.authentication 验登录；cordis 按「读这个服务时所在的上下文」查依赖，
 * 所以要先 inject 声明这两个服务，再从声明后的上下文里读。DSH 没有它们时回调不会触发，退回从本插件的上下文直接读（老版本的 requestRejection 不需要声明）。
 */
export function connectHostGate(ctx: GateContext): { check: HostGate; dispose: () => void } {
  let scoped: GateContext | undefined
  let scope: unknown
  if (typeof ctx.inject === 'function') {
    try {
      scope = ctx.inject(['connection', 'connection.authentication'], c => {
        scoped = c
        return () => {
          if (scoped === c) scoped = undefined
        }
      })
    } catch {
      scope = undefined
    }
  }
  const check: HostGate = request => {
    try {
      const source = scoped ?? ctx
      const connection = typeof source.get === 'function' ? (source.get('connection') as ConnectionLike | undefined) : undefined
      const gate = gateFromConnection(connection)
      return gate ? gate(request) : undefined
    } catch {
      return 403
    }
  }
  check.available = (): boolean => {
    try {
      const source = scoped ?? ctx
      return gateFromConnection(typeof source.get === 'function' ? (source.get('connection') as ConnectionLike | undefined) : undefined) !== undefined
    } catch {
      return false
    }
  }
  const dispose = (): void => {
    scoped = undefined
    const s = scope as { dispose?: () => unknown } | undefined
    if (typeof s?.dispose === 'function') {
      try {
        void Promise.resolve(s.dispose()).catch(() => {})
      } catch {
        /* 停用时出错不影响别的 */
      }
    }
  }
  return { check, dispose }
}
