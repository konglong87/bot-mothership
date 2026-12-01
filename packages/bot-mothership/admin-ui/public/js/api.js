/** 管理接口客户端：带令牌，统一把失败变成给人看的中文错误。 */

export class ApiError extends Error {
  /** status 为 0 表示根本没连上；code 是接口的 error 代号。 */
  constructor(status, code, message) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

const FALLBACK = {
  400: '请求有问题',
  401: '管理员令牌不对，或者已经失效',
  403: '这个操作你没有权限',
  404: '没有找到',
  409: '现在的状态不允许这个操作（可能刚被别人处理过，请刷新）',
  413: '请求太大',
  429: '操作太频繁，请稍后再试',
  500: '母体出错了',
  502: '母体暂时连不上',
  503: '母体暂时不可用'
}

/**
 * @param {{ base: string, getToken: () => string | null, onUnauthorized?: () => void, fetchImpl?: typeof fetch, timeoutMs?: number }} options
 *   base 是 `/admin/v1/` 的完整地址（以 / 结尾）。
 */
export function createApi({ base, getToken, onUnauthorized, fetchImpl, timeoutMs = 15000 }) {
  async function request(method, path, { body } = {}) {
    const url = new URL(path.replace(/^\//, ''), base)
    const headers = { Accept: 'application/json' }
    const token = getToken()
    if (token) headers.Authorization = `Bearer ${token}`
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let res
    try {
      res = await (fetchImpl ?? fetch)(url.href, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal, cache: 'no-store' })
    } catch (error) {
      if (error?.name === 'AbortError') throw new ApiError(0, 'timeout', '母体半天没有回应（超时），请稍后再试')
      throw new ApiError(0, 'network', '连不上母体：网络断了，或者母体没有启动')
    } finally {
      clearTimeout(timer)
    }
    let payload = null
    const text = await res.text().catch(() => '')
    if (text) {
      try {
        payload = JSON.parse(text)
      } catch {
        payload = null
      }
    }
    if (res.ok) {
      if (payload === null) throw new ApiError(res.status, 'bad_response', '母体返回了看不懂的内容')
      return payload
    }
    const message = typeof payload?.message === 'string' && payload.message ? payload.message : `${FALLBACK[res.status] ?? '出错了'}（HTTP ${res.status}）`
    if (res.status === 401) onUnauthorized?.()
    throw new ApiError(res.status, typeof payload?.error === 'string' ? payload.error : 'http_error', message)
  }
  return {
    get: path => request('GET', path),
    post: (path, body = {}) => request('POST', path, { body }),
    patch: (path, body = {}) => request('PATCH', path, { body }),
    delete: path => request('DELETE', path)
  }
}
