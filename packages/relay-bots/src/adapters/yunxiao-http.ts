import { readFileSync, statSync } from 'node:fs'
import { oneLine } from '../types.ts'

/** 云效开放接口的统一出口（Codeup 代码管理和 Flow 流水线共用）：令牌放请求头，错误信息里抹掉令牌，不跟随重定向。 */
export const YUNXIAO_DEFAULT_BASE_URL = 'https://openapi-rdc.aliyuncs.com'

export class YunxiaoError extends Error {
  /** HTTP 状态码；网络错误 / 超时没有。 */
  readonly status: number | undefined
  /** 云效返回的错误码（errorCode / code），没有就空。 */
  readonly code: string | undefined
  constructor(message: string, status?: number, code?: string) {
    super(message)
    this.name = 'YunxiaoError'
    this.status = status
    this.code = code
  }
  /** 401 / 403：令牌无效或权限不够。 */
  get isAuth(): boolean {
    return this.status === 401 || this.status === 403
  }
  get isNotFound(): boolean {
    return this.status === 404
  }
  /** 值得重试的瞬时错误：网络、超时、429、5xx。 */
  get isTransient(): boolean {
    return this.status === undefined || this.status === 429 || this.status >= 500
  }
}

export interface YunxiaoClientOptions {
  /** 服务接入点，默认中心版 `https://openapi-rdc.aliyuncs.com`；Region 版写实例域名。非本机地址必须是 https。 */
  baseUrl?: string
  /** 个人访问令牌。用函数是为了不把令牌留在可被打印的对象字段里。 */
  token: () => string
  /** 单次请求超时，默认 30 秒。 */
  timeoutMs?: number
  /** 测试用：换掉 fetch。 */
  fetch?: typeof fetch
}

export interface YunxiaoRequest {
  query?: Record<string, string | number | undefined>
  body?: unknown
  signal?: AbortSignal | undefined
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

/** 云效开放接口的最小客户端。路径里的变量段由调用方自己 encodeURIComponent。 */
export class YunxiaoClient {
  private readonly base: string
  private readonly token: () => string
  private readonly timeoutMs: number
  private readonly doFetch: typeof fetch

  constructor(o: YunxiaoClientOptions) {
    const u = new URL(o.baseUrl ?? YUNXIAO_DEFAULT_BASE_URL)
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname))) throw new Error('云效接口地址必须是 https（只有本机地址可以用 http）')
    this.base = u.origin
    this.token = o.token
    this.timeoutMs = o.timeoutMs ?? 30_000
    this.doFetch = o.fetch ?? fetch
  }

  /** 发请求，返回解析后的 JSON（响应体可以是对象、数字、字符串）。非 2xx 抛 YunxiaoError。 */
  async request<T = unknown>(method: 'GET' | 'POST' | 'PUT', path: string, r: YunxiaoRequest = {}): Promise<T> {
    const url = new URL(this.base + path)
    for (const [k, v] of Object.entries(r.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v))
    const token = this.token()
    const timeout = AbortSignal.timeout(this.timeoutMs)
    const signal = r.signal ? AbortSignal.any([r.signal, timeout]) : timeout
    let res: Response
    try {
      res = await this.doFetch(url, {
        method,
        redirect: 'manual', // 带着令牌，不跟着跳到别的地方
        signal,
        headers: { 'x-yunxiao-token': token, accept: 'application/json', ...(r.body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(r.body !== undefined ? { body: JSON.stringify(r.body) } : {})
      })
    } catch (error) {
      if (r.signal?.aborted) throw error
      const timedOut = timeout.aborted
      throw new YunxiaoError(this.scrub(timedOut ? `请求云效超时（${Math.round(this.timeoutMs / 1000)} 秒）：${method} ${path}` : `连不上云效：${(error as Error).message}`, token))
    }
    const text = await res.text()
    if (res.status >= 300 && res.status < 400) throw new YunxiaoError(`云效返回了重定向（${res.status}），不跟随（检查接口地址）`, res.status)
    let parsed: unknown = undefined
    if (text.trim()) {
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = text
      }
    }
    if (!res.ok) {
      const o = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
      const code = typeof o.errorCode === 'string' ? o.errorCode : typeof o.code === 'string' ? o.code : undefined
      const msg = typeof o.errorMessage === 'string' ? o.errorMessage : typeof o.message === 'string' ? o.message : typeof parsed === 'string' ? parsed : ''
      throw new YunxiaoError(this.scrub(`云效返回 ${res.status}${code ? ` ${code}` : ''}${msg ? `：${oneLine(msg, 200)}` : ''}`, token), res.status, code)
    }
    return parsed as T
  }

  private scrub(s: string, token: string): string {
    return token.length >= 4 ? s.split(token).join('***') : s
  }
}

export const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(t)
      reject(signal!.reason)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })

/** GET 一类可重复的请求：瞬时错误最多重试 `retries` 次（间隔 `delayMs`）。POST 触发类请求不要用它。 */
export async function withRetry<T>(fn: () => Promise<T>, o: { retries?: number; delayMs?: number; signal?: AbortSignal | undefined } = {}): Promise<T> {
  const retries = o.retries ?? 2
  for (let i = 0; ; i++) {
    try {
      return await fn()
    } catch (error) {
      if (!(error instanceof YunxiaoError) || !error.isTransient || i >= retries) throw error
      await sleep((o.delayMs ?? 1000) * (i + 1), o.signal)
    }
  }
}

export interface TokenSource {
  /** 令牌文件（一行）。要求权限是 0600（组和其他人都不能读）。 */
  tokenFile?: string | undefined
  /** 环境变量名，默认 CODEUP_TOKEN。环境变量优先于文件。 */
  tokenEnv?: string | undefined
}

export class YunxiaoTokenError extends Error {}

/** 读令牌：只从环境变量或 0600 文件来；从不写进日志或产物。文件在每次调用时重新读（换令牌不用重启）。 */
export function readYunxiaoToken(src: TokenSource, resolveFile: (p: string) => string = p => p, env: NodeJS.ProcessEnv = process.env): string {
  const envName = src.tokenEnv ?? 'CODEUP_TOKEN'
  let t = env[envName]?.trim()
  if (!t && src.tokenFile) {
    const file = resolveFile(src.tokenFile)
    try {
      if (process.platform !== 'win32' && (statSync(file).mode & 0o077) !== 0) throw new YunxiaoTokenError(`令牌文件 ${file} 权限太宽：要 0600（chmod 600），组和其他人都不能读`)
      t = readFileSync(file, 'utf8').trim()
    } catch (error) {
      if (error instanceof YunxiaoTokenError) throw error
      throw new YunxiaoTokenError(`读不了云效令牌文件：${(error as NodeJS.ErrnoException).code ?? 'error'}`)
    }
  }
  if (!t) throw new YunxiaoTokenError(`没有云效令牌：设环境变量 ${envName}，或在配置里写 tokenFile（0600）`)
  return t
}
