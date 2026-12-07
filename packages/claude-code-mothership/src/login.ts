import { hostname } from 'node:os'
import { randomBytes } from 'node:crypto'
import { writeCredentials } from './credentials.ts'
import type { Credentials } from './credentials.ts'
import { HttpFailure } from './client.ts'
import { PLUGIN_VERSION } from './version.ts'
import { cliName } from './identity.ts'

/**
 * 设备码登录（和 DS Bot 插件同一套流程）：打印一个短码，管理员在母舰后台（或命令行）批准，这里轮询拿到令牌，
 * 令牌只返回这一次，直接写进 credentials.json（0600）——不经过人的手，也不打印。
 * 登录时带 clientKind: 'claude-code'，母舰名录里就显示这是 Claude Code。
 */

export class LoginError extends Error {
  readonly reason: 'denied' | 'expired' | 'aborted'
  constructor(reason: 'denied' | 'expired' | 'aborted', message: string) {
    super(message)
    this.name = 'LoginError'
    this.reason = reason
  }
}

export interface RoleInfo {
  key: string
  label: string
  description?: string
}

export interface LoginOptions {
  /** 母舰地址（不带 /mcp）。 */
  url: string
  /** 名录里的显示名（必填）。 */
  displayName: string
  role?: string
  description?: string
  /** 想要的母舰 bot id（管理员批准时可以改）。 */
  wantBotId?: string
  /** 母舰只收 [A-Za-z0-9._-]{1,64}；默认 `claude-code-<本机名>`。 */
  localBotId?: string
  /** 客户端类型（名录里显示什么）：默认 'claude-code'；Codex 包传 'codex'。 */
  clientKind?: string
  /** 登录请求里的客户端名；默认 'claude-code-mothership'。 */
  clientName?: string
  print: (line: string) => void
  fetch?: typeof fetch
  /** 测试里换成立刻返回的。 */
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  signal?: AbortSignal
  /** 默认把凭据写进 credentials.json；测试可以换。 */
  save?: (c: Credentials) => void
}

const base = (url: string): string => url.replace(/\/+$/, '').replace(/\/mcp$/, '')

export const newInstance = (): string => `${hostname().replace(/[^A-Za-z0-9._-]/g, '').slice(0, 30) || 'host'}-${randomBytes(4).toString('hex')}`

export const defaultLocalBotId = (): string => `claude-code-${hostname().replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40) || 'host'}`

async function body(res: Response): Promise<unknown> {
  const text = await res.text().catch(() => '')
  try {
    return text ? JSON.parse(text) : undefined
  } catch {
    return text
  }
}

/** 团队的角色清单（login --role 用它校验、列出可选项）；母舰没有这个接口或不通 = 空。 */
export async function fetchRoles(url: string, doFetch: typeof fetch = fetch): Promise<RoleInfo[]> {
  try {
    const res = await doFetch(`${base(url)}/v1/roles`, { signal: AbortSignal.timeout(5000) })
    if (!res.ok) return []
    const r = (await body(res)) as RoleInfo[] | { roles?: RoleInfo[] } | undefined
    const list = Array.isArray(r) ? r : (r?.roles ?? [])
    return list.filter(x => x && typeof x.key === 'string' && x.key).map(x => ({ key: x.key, label: typeof x.label === 'string' && x.label ? x.label : x.key, ...(typeof x.description === 'string' ? { description: x.description } : {}) }))
  } catch {
    return []
  }
}

type TokenResult =
  | { kind: 'pending' }
  | { kind: 'denied'; reason?: string }
  | { kind: 'expired'; delivered?: boolean }
  | { kind: 'rate-limited'; retryAfterMs?: number }
  | { kind: 'approved'; token: string; botId: string; expiresAt: string | null }

async function deviceToken(doFetch: typeof fetch, url: string, deviceCode: string): Promise<TokenResult> {
  const res = await doFetch(`${url}/v1/device/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deviceCode }), signal: AbortSignal.timeout(15_000) })
  if (res.status === 428) return { kind: 'pending' }
  if (res.status === 403) {
    const b = (await body(res)) as { reason?: unknown } | undefined
    return { kind: 'denied', ...(typeof b?.reason === 'string' && b.reason.trim() ? { reason: b.reason.trim().slice(0, 200) } : {}) }
  }
  if (res.status === 410) {
    const b = (await body(res)) as { error?: unknown } | undefined
    return b?.error === 'already_delivered' ? { kind: 'expired', delivered: true } : { kind: 'expired' }
  }
  if (res.status === 429) {
    const v = Number(res.headers.get('retry-after'))
    return { kind: 'rate-limited', ...(Number.isFinite(v) && v > 0 ? { retryAfterMs: v * 1000 } : {}) }
  }
  if (!res.ok) throw new HttpFailure('device/token', res.status, await body(res))
  const b = (await body(res)) as { token?: unknown; botId?: unknown; expiresAt?: unknown } | undefined
  if (!b || typeof b.token !== 'string' || typeof b.botId !== 'string') throw new HttpFailure('device/token', 502, '母舰的回答里没有令牌')
  return { kind: 'approved', token: b.token, botId: b.botId, expiresAt: typeof b.expiresAt === 'string' ? b.expiresAt : null }
}

export async function deviceLogin(o: LoginOptions): Promise<Credentials> {
  const doFetch = o.fetch ?? fetch
  const now = o.now ?? Date.now
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
  const url = base(o.url)
  const localBotId = o.localBotId ?? defaultLocalBotId()

  const startRes = await doFetch(`${url}/v1/device/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client: { name: o.clientName ?? 'claude-code-mothership', version: PLUGIN_VERSION },
      clientKind: o.clientKind ?? 'claude-code',
      localBotId,
      ...(o.wantBotId ? { wantBotId: o.wantBotId } : {}),
      profile: { displayName: o.displayName, ...(o.description ? { description: o.description } : {}), ...(o.role ? { role: o.role } : {}) }
    }),
    signal: AbortSignal.timeout(15_000)
  })
  if (!startRes.ok) throw new HttpFailure('device/start', startRes.status, await body(startRes))
  const start = (await body(startRes)) as { deviceCode?: string; userCode?: string; expiresIn?: number; interval?: number } | undefined
  if (!start || typeof start.deviceCode !== 'string' || typeof start.userCode !== 'string') throw new HttpFailure('device/start', 502, '母舰的回答里没有设备码')
  const interval = Math.max(typeof start.interval === 'number' && start.interval > 0 ? start.interval : 5, 1)
  const expiresIn = typeof start.expiresIn === 'number' && start.expiresIn > 0 ? start.expiresIn : 600

  o.print(`登录码：${start.userCode}（${Math.round(expiresIn / 60)} 分钟内有效）`)
  o.print('请让母舰管理员在母舰后台批准这个登录码（或在母舰所在的机器上运行：')
  o.print(`  device approve ${start.userCode} --bot ${o.wantBotId ?? '<母舰 bot id>'} --owner <主人> --role <角色>）`)
  o.print('等待批准……（Ctrl-C 取消）')

  const deadline = now() + expiresIn * 1000 + 5000
  for (;;) {
    if (o.signal?.aborted) throw new LoginError('aborted', '已取消')
    if (now() > deadline) throw new LoginError('expired', `登录码已过期，重新运行 ${cliName()} login 拿一个新的`)
    await sleep(interval * 1000)
    const r = await deviceToken(doFetch, url, start.deviceCode)
    if (r.kind === 'pending') continue
    if (r.kind === 'rate-limited') {
      await sleep(Math.max(r.retryAfterMs ?? 0, interval * 2000)) // 被限速：多等一会儿，不要越催越被限
      continue
    }
    if (r.kind === 'denied') throw new LoginError('denied', `管理员拒绝了这次登录${r.reason ? `：${r.reason}` : ''}`)
    if (r.kind === 'expired') throw new LoginError('expired', `登录码已过期，或者令牌已经被领走过（令牌只返回一次）：重新运行 ${cliName()} login 拿一个新的`)
    const cred: Credentials = { url, botId: r.botId, token: r.token, instance: newInstance(), ...(r.expiresAt ? { expiresAt: r.expiresAt } : {}) }
    ;(o.save ?? writeCredentials)(cred)
    return cred
  }
}
