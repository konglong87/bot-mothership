import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse, Server } from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * 按方案 9.4 实现的「假母舰」（R1 的真接口出来前，测试用它）：
 *   GET  /v1/service/handoffs?role=&state=   领待办
 *   POST /v1/service/handoffs/:id/claim      认领（routed → in_progress，别人先领 = 409）
 *   POST /v1/service/handoffs/:id/transition 推进（in_progress → done|failed|blocked，带 reason 和 artifactRefs）
 *   POST /v1/service/artifacts               交产物（内联 JSON；类型要在令牌清单里；做最基本的格式校验）
 *   GET  /v1/service/artifacts               读产物（which=latest | version=）
 *   GET  /v1/service/push?role=              SSE 门铃
 * 另有一个极简「接力」：autoRoute 打开后，merge(merged) → 派 deploy，deploy(ok) → 派 test。
 */

export interface FakeHandoff {
  id: string
  project: string
  workItem: string
  round: number
  state: 'routed' | 'in_progress' | 'done' | 'failed' | 'blocked'
  artifactRefs: string[]
  assignee: { kind: 'service'; id: string; role: string }
  history: { to: string; reason: string; artifactRefs: string[] }[]
  [k: string]: unknown
}
export interface FakeArtifact {
  project: string
  workItem: string
  type: string
  version: number
  round?: number
  content: unknown
  author: string
  /** 作者类型（真母舰的 manifest.author.kind）；默认 service。 */
  authorKind?: 'bot' | 'service' | 'person'
  ref: string
  /** 交产物时带的 ref {repo, mrId, sourceSha}（真母舰要求 deploy / test 必须带）。 */
  mrRef?: { repo: string; mrId: string; sourceSha: string }
}

const TYPES_VERDICTS: Record<string, string[]> = { deploy: ['ok', 'failed'], test: ['pass', 'fail', 'human'] }
const MERGE_OUTCOMES = ['merged', 'conflict', 'blocked', 'rejected']

export interface FakeMothership {
  url: string
  handoffs: FakeHandoff[]
  artifacts: FakeArtifact[]
  /** 收到的请求：方法、路径、有没有带令牌。 */
  requests: { method: string; path: string; auth: string | undefined }[]
  autoRoute: boolean
  /** 启用了接力的仓库（relay.repos.<repo>.enabled）。没启用的仓库不会自动派下一棒。 */
  enabledRepos: Set<string>
  enableRepo(repo: string): void
  /** 让某个接口先失败 n 次（模拟母舰抖动）。key = `METHOD /path-prefix`。 */
  failNext: Map<string, number>
  /** 收到的心跳（POST /v1/service/heartbeat，契约 7.8）；noHeartbeat = true 时像 0.6.6 一样 404。 */
  heartbeats: Record<string, any>[]
  noHeartbeat: boolean
  /** GET /v1/service/review-pending（审核闸门发现待审工作项）的返回；noReviewPending = true 时像旧母舰一样 404。 */
  reviewPending: { workItem: string; project: string; sourceSha?: string; opinionRef?: string | null }[]
  noReviewPending: boolean
  /** 收到的附件（POST /v1/service/attachments，契约 7.9）；令牌 types 里要有 test。 */
  attachments: { id: string; workItem: string; name: string; contentType: string; bytes: number }[]
  addToken(token: string, name: string, roles: string[], types: string[]): void
  addHandoff(h: { role: string; workItem: string; project?: string; round?: number; artifactRefs?: string[]; extra?: Record<string, unknown> }): FakeHandoff
  putArtifact(a: { workItem: string; type: string; content: unknown; project?: string; author?: string; authorKind?: 'bot' | 'service' | 'person'; mrRef?: { repo: string; mrId: string; sourceSha: string } }): FakeArtifact
  latest(workItem: string, type: string): FakeArtifact | undefined
  close(): Promise<void>
}

export async function startFakeMothership(): Promise<FakeMothership> {
  const tokens = new Map<string, { name: string; roles: string[]; types: string[] }>()
  const handoffs: FakeHandoff[] = []
  const artifacts: FakeArtifact[] = []
  const requests: FakeMothership['requests'] = []
  const sse: { role: string; res: ServerResponse }[] = []
  const failNext = new Map<string, number>()
  let seq = 0

  const json = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  const readBody = (req: IncomingMessage): Promise<unknown> =>
    new Promise(resolve => {
      let s = ''
      req.on('data', c => (s += c))
      req.on('end', () => {
        try {
          resolve(s ? JSON.parse(s) : {})
        } catch {
          resolve(undefined)
        }
      })
    })

  const self: FakeMothership = {
    url: '',
    handoffs,
    artifacts,
    requests,
    autoRoute: false,
    enabledRepos: new Set<string>(),
    enableRepo: repo => void self.enabledRepos.add(repo),
    failNext,
    heartbeats: [],
    noHeartbeat: false,
    reviewPending: [],
    noReviewPending: false,
    attachments: [],
    addToken: (token, name, roles, types) => void tokens.set(token, { name, roles, types }),
    addHandoff(h) {
      const handoff: FakeHandoff = {
        id: `ho-${++seq}`,
        project: h.project ?? 'demo',
        workItem: h.workItem,
        round: h.round ?? 1,
        state: 'routed',
        artifactRefs: h.artifactRefs ?? [],
        assignee: { kind: 'service', id: `service:${h.role}`, role: h.role },
        history: [],
        ...(h.extra ?? {})
      }
      handoffs.push(handoff)
      for (const c of sse) if (c.role === h.role) c.res.write(`event: message\ndata: ${JSON.stringify({ id: handoff.id })}\n\n`)
      return handoff
    },
    putArtifact(a) {
      const version = artifacts.filter(x => x.workItem === a.workItem && x.type === a.type).length + 1
      const art: FakeArtifact = { project: a.project ?? 'demo', workItem: a.workItem, type: a.type, version, content: a.content, author: a.author ?? 'test-setup', ...(a.authorKind ? { authorKind: a.authorKind } : {}), ...(a.mrRef ? { mrRef: a.mrRef } : {}), ref: `${a.workItem}/${a.type}@v${version}` }
      artifacts.push(art)
      return art
    },
    latest: (workItem, type) => artifacts.filter(x => x.workItem === workItem && x.type === type).at(-1),
    close: () =>
      new Promise(resolve => {
        for (const c of sse) c.res.end()
        server.closeAllConnections()
        server.close(() => resolve())
      })
  }

  function route(art: FakeArtifact): void {
    if (!self.autoRoute || typeof art.content !== 'object' || art.content === null) return
    // 工作项属于哪个仓库：取它第一份带 repo 的产物（通常是 mr）
    const repo = artifacts.filter(a => a.workItem === art.workItem).map(a => (a.content as { repo?: string }).repo).find(Boolean)
    if (!repo || !self.enabledRepos.has(repo)) return
    const c = art.content as { verdict?: string; outcome?: string }
    if (art.type === 'merge' && c.outcome === 'merged') self.addHandoff({ role: 'deploy', workItem: art.workItem, project: art.project, artifactRefs: [art.ref] })
    if (art.type === 'deploy' && c.verdict === 'ok') self.addHandoff({ role: 'test', workItem: art.workItem, project: art.project, artifactRefs: [art.ref] })
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://fake')
    const method = req.method ?? 'GET'
    requests.push({ method, path: url.pathname + url.search, auth: req.headers.authorization })
    const m = /^Bearer (mss_\S+)$/.exec(req.headers.authorization ?? '')
    const who = m ? tokens.get(m[1]!) : undefined
    if (!who) return json(res, 401, { error: 'unauthorized' })
    const key = [...failNext.keys()].find(k => `${method} ${url.pathname}`.startsWith(k))
    if (key && (failNext.get(key) ?? 0) > 0) {
      failNext.set(key, failNext.get(key)! - 1)
      return json(res, 503, { error: 'unavailable', message: 'try later' })
    }

    if (method === 'GET' && url.pathname === '/v1/service/review-pending') {
      if (self.noReviewPending) return json(res, 404, { error: 'not_found' })
      if (!who.types.includes('review')) return json(res, 403, { error: 'forbidden', code: 'TYPE_NOT_ALLOWED' })
      return json(res, 200, { items: self.reviewPending })
    }
    if (method === 'POST' && url.pathname === '/v1/service/heartbeat') {
      if (self.noHeartbeat) return json(res, 404, { error: 'not_found' })
      const b = (await readBody(req)) as Record<string, any> | undefined
      if (!b || typeof b.instance !== 'string' || typeof b.role !== 'string' || typeof b.version !== 'string' || !['ok', 'degraded', 'draining'].includes(b.state)) return json(res, 400, { error: 'bad_request', code: 'BAD_INPUT' })
      self.heartbeats.push({ ...b, _service: who.name })
      return json(res, 200, { ok: true, nextInSec: 30, staleAfterSec: 90 })
    }
    if (method === 'POST' && url.pathname === '/v1/service/attachments') {
      if (!who.types.includes('test')) return json(res, 403, { error: 'forbidden', code: 'CAP_REQUIRED' })
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const bytes = Buffer.concat(chunks)
      const ct = String(req.headers['content-type'] ?? '')
      const isPng = bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
      const isJpg = bytes[0] === 0xff && bytes[1] === 0xd8
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(ct)) return json(res, 400, { error: 'bad_request', code: 'BAD_CONTENT' })
      if ((ct === 'image/png' && !isPng) || (ct === 'image/jpeg' && !isJpg)) return json(res, 400, { error: 'bad_request', code: 'BAD_CONTENT', message: '文件头和声明的类型不符' })
      if (bytes.length > 2 * 1024 * 1024) return json(res, 413, { error: 'too_large', code: 'TOO_LARGE' })
      const id = `att_${String(++seq).padStart(4, '0')}`
      self.attachments.push({ id, workItem: url.searchParams.get('workItem') ?? '', name: url.searchParams.get('name') ?? '', contentType: ct, bytes: bytes.length })
      return json(res, 200, { id, bytes: bytes.length, contentType: ct, workItem: url.searchParams.get('workItem') })
    }
    if (method === 'GET' && url.pathname === '/v1/service/handoffs') {
      const role = url.searchParams.get('role') ?? ''
      if (!who.roles.includes(role)) return json(res, 403, { error: 'forbidden', code: 'ROLE_NOT_ALLOWED' })
      const state = url.searchParams.get('state') ?? 'routed'
      return json(res, 200, { handoffs: handoffs.filter(h => h.assignee.role === role && h.state === state) })
    }
    const hm = /^\/v1\/service\/handoffs\/([^/]+)\/(claim|transition)$/.exec(url.pathname)
    if (method === 'POST' && hm) {
      const h = handoffs.find(x => x.id === decodeURIComponent(hm[1]!))
      if (!h) return json(res, 404, { error: 'not_found', code: 'HANDOFF_NOT_FOUND' })
      if (!who.roles.includes(h.assignee.role)) return json(res, 403, { error: 'forbidden', code: 'ROLE_NOT_ALLOWED' })
      const body = (await readBody(req)) as { to?: string; reason?: string; artifactRefs?: string[] } | undefined
      if (hm[2] === 'claim') {
        if (h.state !== 'routed') return json(res, 409, { error: 'conflict', code: 'BAD_TRANSITION', message: `state is ${h.state}` })
        h.state = 'in_progress'
        h.history.push({ to: 'in_progress', reason: `claimed by ${who.name}`, artifactRefs: [] })
        return json(res, 200, { handoff: h })
      }
      if (!body || !body.to || !body.reason) return json(res, 400, { error: 'bad_request', code: 'BAD_INPUT' })
      if (h.state !== 'in_progress' || !['done', 'failed', 'blocked'].includes(body.to)) return json(res, 409, { error: 'conflict', code: 'BAD_TRANSITION', message: `${h.state} -> ${body.to}` })
      for (const r of body.artifactRefs ?? []) if (!artifacts.some(a => a.ref === r)) return json(res, 400, { error: 'bad_request', code: 'BAD_REF', message: r })
      h.state = body.to as FakeHandoff['state']
      h.history.push({ to: body.to, reason: body.reason, artifactRefs: body.artifactRefs ?? [] })
      return json(res, 200, { handoff: h })
    }
    if (url.pathname === '/v1/service/artifacts' && method === 'POST') {
      const b = (await readBody(req)) as { project?: string; workItem?: string; type?: string; content?: string; format?: string; round?: number; ref?: { repo?: unknown; mrId?: unknown; sourceSha?: unknown } } | undefined
      if (!b || !b.project || !b.workItem || !b.type || typeof b.content !== 'string') return json(res, 400, { error: 'bad_request', code: 'BAD_INPUT' })
      if (!who.types.includes(b.type)) return json(res, 403, { error: 'forbidden', code: 'TYPE_NOT_ALLOWED' })
      let content: Record<string, unknown>
      try {
        content = JSON.parse(b.content) as Record<string, unknown>
      } catch {
        return json(res, 400, { error: 'bad_request', code: 'BAD_CONTENT', message: 'not json' })
      }
      if (b.type === 'merge' && (!MERGE_OUTCOMES.includes(String(content.outcome)) || typeof content.reason !== 'string' || !content.reason || typeof content.mr !== 'string' || content.by !== who.name || 'verdict' in content)) return json(res, 400, { error: 'bad_request', code: 'BAD_CONTENT', message: 'merge needs outcome, reason, mr, by (= service name), and no verdict' })
      // 和真母舰一样：deploy / test 必须带 ref {repo, mrId, sourceSha}；merge 可以带，带了就要和内容里的 sourceSha 一致；ref 的 sourceSha 是 7～64 位十六进制
      if ((b.type === 'deploy' || b.type === 'test') && !b.ref) return json(res, 400, { error: 'bad_request', code: 'BAD_CONTENT', message: `${b.type} 文件必须带 ref：{repo, mrId, sourceSha}` })
      if (b.ref && (typeof b.ref.repo !== 'string' || !b.ref.repo || typeof b.ref.mrId !== 'string' || !b.ref.mrId || typeof b.ref.sourceSha !== 'string' || !/^[0-9a-f]{7,64}$/i.test(b.ref.sourceSha))) return json(res, 400, { error: 'bad_request', code: 'BAD_INPUT', message: 'ref needs repo, mrId, sourceSha (7-64 hex)' })
      if (b.type === 'merge' && b.ref && typeof content.sourceSha === 'string' && !(b.ref.sourceSha as string).toLowerCase().startsWith(content.sourceSha.toLowerCase()) && !content.sourceSha.toLowerCase().startsWith((b.ref.sourceSha as string).toLowerCase())) return json(res, 400, { error: 'bad_request', code: 'BAD_CONTENT', message: 'merge 的 ref.sourceSha 和内容里的 sourceSha 不一致' })
      // 和真母舰一样：review 要有 mr、sourceSha、verdict、findings、summary；带 ref 就必须和内容里的 mr、sourceSha 一致
      if (b.type === 'review') {
        const c = content as { mr?: unknown; sourceSha?: unknown; verdict?: unknown; findings?: unknown; summary?: unknown }
        const bad = typeof c.mr !== 'string' || typeof c.sourceSha !== 'string' || !/^[0-9a-f]{7,64}$/i.test(c.sourceSha) || !['pass', 'changes', 'human'].includes(String(c.verdict)) || !Array.isArray(c.findings) || typeof c.summary !== 'string'
        if (bad) return json(res, 400, { error: 'bad_request', code: 'BAD_CONTENT', message: 'review 内容格式不对' })
        if (b.ref && (String(b.ref.mrId).replace(/^!/, '') !== (c.mr as string).replace(/^!/, '') || String(b.ref.sourceSha).toLowerCase() !== (c.sourceSha as string).toLowerCase())) return json(res, 400, { error: 'bad_request', code: 'BAD_CONTENT', message: 'review 的 ref 和内容里的 mr、sourceSha 不一致' })
        const current = artifacts.filter(a => a.workItem === b.workItem && a.type === 'mr').at(-1)?.mrRef
        if (current && String(current.sourceSha).toLowerCase() !== (c.sourceSha as string).toLowerCase()) return json(res, 409, { error: 'conflict', code: 'STALE_SHA', message: '不是当前提交' })
      }
      const verdicts = TYPES_VERDICTS[b.type]
      if (verdicts && (!verdicts.includes(String(content.verdict)) || typeof content.workItem !== 'string' || typeof content.repo !== 'string' || typeof content.sha !== 'string')) return json(res, 400, { error: 'bad_request', code: 'BAD_CONTENT', message: 'bad verdict / missing workItem, repo, sha' })
      const art = self.putArtifact({ project: b.project, workItem: b.workItem, type: b.type, content, author: who.name })
      if (b.round) art.round = b.round
      if (b.ref) art.mrRef = b.ref as NonNullable<FakeArtifact['mrRef']>
      route(art)
      return json(res, 200, { ref: art.ref, manifest: { id: `${art.workItem}/${art.type}`, type: art.type, version: art.version, workItem: art.workItem } })
    }
    if (url.pathname === '/v1/service/artifacts' && method === 'GET') {
      const wi = url.searchParams.get('workItem')
      const type = url.searchParams.get('type')
      const list = artifacts.filter(a => a.workItem === wi && a.type === type)
      const v = url.searchParams.get('version')
      const art = v ? list.find(a => a.version === Number(v)) : list.at(-1)
      if (!art) return json(res, 404, { error: 'not_found', code: 'ARTIFACT_NOT_FOUND' })
      return json(res, 200, { ref: art.ref, manifest: { version: art.version, type: art.type, workItem: art.workItem, author: { kind: art.authorKind ?? 'service', id: art.author }, ...(art.mrRef ? { ref: art.mrRef } : {}) }, content: typeof art.content === 'string' ? art.content : JSON.stringify(art.content) })
    }
    if (url.pathname === '/v1/service/push' && method === 'GET') {
      const role = url.searchParams.get('role') ?? ''
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.write('event: ready\ndata: {}\n\n')
      const c = { role, res }
      sse.push(c)
      res.on('close', () => void sse.splice(sse.indexOf(c), 1))
      return
    }
    json(res, 404, { error: 'not_found' })
  }

  const server: Server = createServer((req, res) => {
    handle(req, res).catch(error => json(res, 500, { error: String(error) }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  self.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return self
}
