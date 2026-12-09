import { oneLine, sameSha } from '../types.ts'

/** 测试环境 / 部署目标报告的版本：接受 `{"sha": …}`、`{"commit": …}`、`{"version": …}`（取第一个是 7～64 位十六进制的）。 */
export function versionFromBody(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined
  const o = body as Record<string, unknown>
  for (const k of ['sha', 'commit', 'version']) {
    const v = o[k]
    if (typeof v === 'string' && /^[0-9a-f]{7,64}$/i.test(v.trim())) return v.trim()
  }
  return undefined
}

export type VersionProbe = { ok: true; sha: string } | { ok: false; reason: string; sha?: string }

/** GET 一次版本接口，核对环境上跑的是不是 `expected`。 */
export async function probeVersion(url: string, expected: string, opts: { timeoutMs?: number; fetch?: typeof fetch; signal?: AbortSignal } = {}): Promise<VersionProbe> {
  let res: Response
  try {
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? 10_000)
    res = await (opts.fetch ?? fetch)(url, { signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout, redirect: 'manual' })
  } catch (error) {
    return { ok: false, reason: `连不上版本接口：${oneLine((error as Error).message, 100)}` }
  }
  const body = (await res.json().catch(() => undefined)) as unknown
  const sha = versionFromBody(body)
  if (!res.ok || !sha) return { ok: false, reason: `版本接口没有返回提交号（HTTP ${res.status}；要 {"sha"|"commit"|"version": "<提交号>"}）` }
  if (!sameSha(sha, expected)) return { ok: false, sha, reason: `环境上跑的是 ${sha.slice(0, 12)}，不是刚部署的 ${expected.slice(0, 12)}` }
  return { ok: true, sha }
}
