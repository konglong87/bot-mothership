import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** 测试里的小母舰：只实现 claude-code-mothership 用到的接口，并记录收到的请求。给 C1/C2/C5 共用。 */

export const tmp = (): string => mkdtempSync(join(tmpdir(), 'ccm-'))
export const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

export async function waitFor(fn: () => boolean | Promise<boolean>, what = '条件', ms = 5000): Promise<void> {
  const t0 = Date.now()
  for (;;) {
    if (await fn()) return
    if (Date.now() - t0 > ms) throw new Error(`等不到：${what}（${ms} ms）`)
    await sleep(15)
  }
}

export interface RecordedRequest {
  method: string
  path: string
  token?: string
  instance?: string
  idempotencyKey?: string
  body?: unknown
}

export interface FakeMothership {
  url: string
  requests: RecordedRequest[]
  /** 发一个令牌（测试里不走设备码时用）。 */
  issue: (botId: string, opts?: { expiresAt?: string | null }) => string
  /** 批准 / 拒绝设备码登录。 */
  approveDevice: (userCode: string, botId: string, opts?: { expiresAt?: string | null }) => void
  denyDevice: (userCode: string, reason?: string) => void
  deviceStarts: Array<Record<string, unknown>>
  pendingUserCodes: () => string[]
  /** 收件箱未读：null = 母舰没有 /v1/inbox/summary（404）。 */
  inbox: { unread: number; items: Array<Record<string, unknown>> } | null
  /** 母舰 /mcp 的 JSON-RPC 处理（测试塞进来）；不设 = 404。 */
  mcp?: (body: unknown, req: { token?: string; instance?: string }) => unknown
  leaseHolder: string | undefined
  /** 让下一个请求返回这个状态（一次性）。 */
  failNext: (status: number) => void
  refreshes: number
  close: () => Promise<void>
}

export async function startFakeMothership(): Promise<FakeMothership> {
  const tokens = new Map<string, { botId: string; expiresAt: string | null; revoked: boolean }>()
  const devices = new Map<string, { deviceCode: string; userCode: string; status: 'pending' | 'approved' | 'denied' | 'delivered'; botId?: string; reason?: string; expiresAt?: string | null; token?: string }>()
  let failure: number | undefined
  let counter = 0

  const fake: FakeMothership = {
    url: '',
    requests: [],
    issue(botId, opts = {}) {
      const token = `tok_${(counter += 1)}_${botId}`
      tokens.set(token, { botId, expiresAt: opts.expiresAt ?? null, revoked: false })
      return token
    },
    approveDevice(userCode, botId, opts = {}) {
      const d = [...devices.values()].find(x => x.userCode === userCode)
      if (!d) throw new Error(`没有登录码 ${userCode}`)
      d.status = 'approved'
      d.botId = botId
      d.expiresAt = opts.expiresAt ?? null
      d.token = fake.issue(botId, opts)
    },
    denyDevice(userCode, reason) {
      const d = [...devices.values()].find(x => x.userCode === userCode)
      if (!d) throw new Error(`没有登录码 ${userCode}`)
      d.status = 'denied'
      if (reason) d.reason = reason
    },
    deviceStarts: [],
    pendingUserCodes: () => [...devices.values()].filter(d => d.status === 'pending').map(d => d.userCode),
    inbox: { unread: 0, items: [] },
    leaseHolder: undefined,
    failNext: status => {
      failure = status
    },
    refreshes: 0,
    close: async () => {}
  }

  const readBody = (req: IncomingMessage): Promise<string> =>
    new Promise(resolve => {
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c as Buffer))
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    })
  const json = (res: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers })
    res.end(JSON.stringify(value))
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const text = await readBody(req)
    let parsed: unknown
    try {
      parsed = text ? JSON.parse(text) : undefined
    } catch {
      parsed = text
    }
    const auth = req.headers.authorization
    const token = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : undefined
    const instance = typeof req.headers['x-bot-instance'] === 'string' ? req.headers['x-bot-instance'] : undefined
    const key = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined
    fake.requests.push({ method: req.method ?? 'GET', path: url.pathname + url.search, ...(token ? { token } : {}), ...(instance ? { instance } : {}), ...(key ? { idempotencyKey: key } : {}), ...(parsed !== undefined ? { body: parsed } : {}) })

    if (failure !== undefined) {
      const f = failure
      failure = undefined
      return json(res, f, { message: `fake failure ${f}` })
    }

    // 不要令牌的
    if (url.pathname === '/v1/device/start' && req.method === 'POST') {
      const b = parsed as Record<string, unknown>
      fake.deviceStarts.push(b)
      const n = (counter += 1)
      const d = { deviceCode: `dvc_${n}`, userCode: `ABCD-${String(1000 + n)}`, status: 'pending' as const }
      devices.set(d.deviceCode, d)
      return json(res, 200, { deviceCode: d.deviceCode, userCode: d.userCode, expiresIn: 600, interval: 1 })
    }
    if (url.pathname === '/v1/device/token' && req.method === 'POST') {
      const d = devices.get((parsed as { deviceCode?: string })?.deviceCode ?? '')
      if (!d) return json(res, 410, { error: 'expired' })
      if (d.status === 'pending') return json(res, 428, { error: 'authorization_pending' })
      if (d.status === 'denied') return json(res, 403, { error: 'denied', ...(d.reason ? { reason: d.reason } : {}) })
      if (d.status === 'delivered') return json(res, 410, { error: 'already_delivered' })
      d.status = 'delivered'
      return json(res, 200, { token: d.token, botId: d.botId, owner: 'tester', role: 'dev', trust: 'external', expiresAt: d.expiresAt ?? null })
    }
    if (url.pathname === '/v1/roles') return json(res, 200, { roles: [{ key: 'dev', label: '开发' }, { key: 'qa', label: '测试' }] })

    // 要令牌的
    const info = token ? tokens.get(token) : undefined
    if (!info || info.revoked) return json(res, 401, { error: 'unauthorized' })

    if (url.pathname === '/v1/me') return json(res, 200, { id: info.botId, owner: 'tester', role: 'dev', trust: 'external', expiresAt: info.expiresAt })
    if (url.pathname === '/v1/inbox/summary') {
      if (!fake.inbox) return json(res, 404, { error: 'not_found' })
      return json(res, 200, fake.inbox)
    }
    if (url.pathname === '/v1/token/refresh' && req.method === 'POST') {
      fake.refreshes += 1
      info.revoked = true
      const next = fake.issue(info.botId, { expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString() })
      return json(res, 200, { token: next, expiresAt: tokens.get(next)!.expiresAt })
    }
    if (url.pathname === '/v1/lease') {
      if (req.method === 'POST') {
        if (fake.leaseHolder && fake.leaseHolder !== instance) return json(res, 409, { code: 'LEASE_HELD', heldBy: fake.leaseHolder })
        fake.leaseHolder = instance
        return json(res, 200, { ok: true, renewed: true, ttlMs: 90_000 })
      }
      if (req.method === 'DELETE') {
        const released = fake.leaseHolder === instance
        if (released) fake.leaseHolder = undefined
        return json(res, 200, { ok: true, released })
      }
    }
    if (url.pathname === '/v1/health' || url.pathname === '/v1/me/wakes') return json(res, 200, { ok: true })
    if (url.pathname === '/v1/memory/team') return json(res, 200, { entries: [], next: Number(url.searchParams.get('after') ?? 0) })
    if (url.pathname === '/v1/memory/team/proposals') return json(res, 200, req.method === 'POST' ? { proposalId: 'P-1', status: 'pending' } : { proposals: [] })
    if (url.pathname === '/mcp') {
      if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' })
      if (!fake.mcp) return json(res, 404, { error: 'not_found' })
      const out = fake.mcp(parsed, { token, instance })
      if (out === undefined || (parsed && typeof parsed === 'object' && !('id' in parsed))) {
        res.writeHead(202)
        return res.end()
      }
      return json(res, 200, out)
    }
    json(res, 404, { error: 'not_found' })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  fake.close = () =>
    new Promise<void>(resolve => {
      server.closeAllConnections?.()
      server.close(() => resolve())
    })
  return fake
}

/** 一个最小的母舰 /mcp：initialize、tools/list、tools/call（工具由测试给）。 */
export function fakeMcp(tools: Array<{ name: string; description?: string; inputSchema?: unknown }>, call: (name: string, args: Record<string, unknown>) => string): NonNullable<FakeMothership['mcp']> {
  return body => {
    const m = body as { id?: number; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } }
    if (m.method === 'initialize') return { jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fake-mothership', version: '0' } } }
    if (m.method === 'tools/list') return { jsonrpc: '2.0', id: m.id, result: { tools: tools.map(t => ({ description: '', inputSchema: { type: 'object', properties: {} }, ...t })) } }
    if (m.method === 'tools/call') return { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: call(m.params!.name!, m.params!.arguments ?? {}) }] } }
    return undefined
  }
}
