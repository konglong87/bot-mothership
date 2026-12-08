import type { StepOutcome } from './driver.ts'
import type { ApiStep } from './test-spec.ts'
import { oneLine } from '../types.ts'

const UNREACHABLE = /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|fetch failed|UND_ERR_CONNECT_TIMEOUT|aborted due to timeout/i

export function resolveUrl(baseUrl: string, path: string): string {
  return new URL(path, baseUrl.endsWith('/') ? baseUrl : baseUrl + '/').href
}

/** 连不上的错误（fetch 的 cause 里才有 ECONNREFUSED 之类）。 */
export const looksUnreachable = (error: unknown): boolean => {
  const e = error as { message?: string; cause?: { code?: string; message?: string } }
  return UNREACHABLE.test(`${e.message ?? ''} ${e.cause?.code ?? ''} ${e.cause?.message ?? ''}`)
}

/** 跑一个 api 步骤：对环境基础地址发一次 HTTP 请求，核对状态码（不写 = < 400）和响应体里的文字。 */
export async function runApiStep(step: ApiStep, baseUrl: string, timeoutMs: number, doFetch: typeof fetch = fetch): Promise<StepOutcome> {
  const { method, path, json, headers } = step.request
  try {
    const res = await doFetch(resolveUrl(baseUrl, path), {
      method: method.toUpperCase(),
      headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs)
    })
    const body = await res.text()
    const want = step.expect.status
    if (want !== undefined ? res.status !== want : res.status >= 400) return { ok: false, detail: `HTTP ${res.status}，期望${want !== undefined ? ` ${want}` : ' < 400'}（${method.toUpperCase()} ${path}）${body ? `；响应：${oneLine(body, 120)}` : ''}` }
    if (step.expect.bodyContains !== undefined && !body.includes(step.expect.bodyContains)) return { ok: false, detail: `响应里没有「${oneLine(step.expect.bodyContains, 80)}」；响应：${oneLine(body, 160)}` }
    return { ok: true, detail: `HTTP ${res.status}` }
  } catch (error) {
    const msg = (error as Error).message
    return { ok: false, detail: oneLine(`${msg}${(error as { cause?: { code?: string } }).cause?.code ? ` (${(error as { cause: { code: string } }).cause.code})` : ''}`, 200), ...(looksUnreachable(error) ? { unreachable: true } : {}) }
  }
}
