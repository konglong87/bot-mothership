/**
 * A tiny stand-in for the real mothership (R1 is not finished): an HTTP server that speaks the service channel (9.4) and the admin calls
 * the drill uses, with the rule table of 9.3 behind it. It exists to test the drill kit; it is NOT a model of the real engine's internals.
 */
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { parseRef } from '../../src/contracts.ts'
import type { ArtifactManifest, Gate, Handoff, RelayRepoSettings } from '../../src/mothership.ts'

export const FAKE_ADMIN_TOKEN = 'msa_fake'
export const FAKE_TOKENS = { dev: 'mss_fake_dev', review: 'mss_fake_review', merge: 'mss_fake_merge', deploy: 'mss_fake_deploy', test: 'mss_fake_test' } as const

interface FArtifact extends ArtifactManifest {
  content: Record<string, unknown>
}
interface FHandoff extends Handoff {
  role: string
}
interface FGate extends Gate {
  action: () => void
}

const DEFAULTS: RelayRepoSettings = { enabled: true, testBranch: 'dev-test', env: 'test', gates: { merge: 'human', deploy: 'auto' }, rounds: { review: 3, test: 3 } }

/** The mothership's ReviewContentSchema (plus the ref consistency rule): returns what is wrong, or undefined. */
export function reviewProblem(c: Record<string, unknown>, ref: unknown): string | undefined {
  if (typeof c.mr !== 'string' || !c.mr) return 'review.mr is required'
  if (typeof c.sourceSha !== 'string' || !/^[0-9a-f]{7,64}$/i.test(c.sourceSha)) return 'review.sourceSha must be 7-64 hex characters'
  if (!['pass', 'changes', 'human'].includes(String(c.verdict))) return 'review.verdict must be pass | changes | human'
  if (typeof c.summary !== 'string') return 'review.summary is required'
  if (!Array.isArray(c.findings)) return 'review.findings must be an array'
  for (const f of c.findings as Array<Record<string, unknown>>) if (!['must', 'suggest'].includes(String(f.level)) || typeof f.text !== 'string' || !f.text) return 'each finding needs level (must | suggest) and text'
  if (ref) {
    const r = ref as { mrId?: string; sourceSha?: string }
    const norm = (s: string): string => s.trim().replace(/^!/, '')
    if (norm(String(r.mrId)) !== norm(c.mr) || String(r.sourceSha).toLowerCase() !== c.sourceSha.toLowerCase()) return 'review ref (mrId, sourceSha) does not match the content mr / sourceSha'
  }
  return undefined
}

export class FakeMothership {
  readonly artifacts: FArtifact[] = []
  readonly handoffs: FHandoff[] = []
  readonly gates: FGate[] = []
  readonly inbox: Array<{ workItem: string; text: string; at: string }> = []
  readonly done = new Set<string>()
  settings: RelayRepoSettings = structuredClone(DEFAULTS)
  /** Deliberate misbehaviour, to prove the scenarios catch it. */
  quirks: { noSupersede?: boolean; staleGateAccepted?: boolean; noEnvLock?: boolean; ignoreGateSettings?: boolean; noTimeout?: boolean } = {}
  /** Gate confirmations that were refused (stale) — for assertions. */
  refused: string[] = []
  private readonly counters = new Map<string, number>()
  private server: Server | undefined
  private clock = Date.now()
  url = ''

  private now(): string {
    this.clock = Math.max(this.clock + 1, Date.now())
    return new Date(this.clock).toISOString()
  }

  private count(key: string): number {
    const n = (this.counters.get(key) ?? 0) + 1
    this.counters.set(key, n)
    return n
  }

  async start(): Promise<string> {
    this.server = createServer((req, res) => void this.dispatch(req, res))
    await new Promise<void>(r => this.server!.listen(0, '127.0.0.1', r))
    const addr = this.server.address()
    this.url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
    return this.url
  }

  async stop(): Promise<void> {
    for (const t of this.timers) clearTimeout(t)
    this.server?.closeAllConnections()
    await new Promise<void>(r => (this.server ? this.server.close(() => r()) : r()))
  }

  resetSettings(): void {
    this.settings = structuredClone(DEFAULTS)
  }

  // ---------- engine (9.3) ----------

  private readonly timers = new Set<NodeJS.Timeout>()

  private openHandoff(workItem: string, role: string, refs: string[], person = false): FHandoff {
    const n = this.handoffs.filter(h => h.workItem === workItem).length + 1
    const at = this.now()
    const h: FHandoff = {
      id: `HO-${workItem}-${n}`,
      project: 'toy',
      workItem,
      round: this.handoffs.filter(x => x.workItem === workItem && x.role === role).length + 1,
      state: 'routed',
      role,
      assignee: person ? { kind: 'person', id: 'owner', role } : { kind: 'service', id: `drill-${role}`, role },
      artifactRefs: refs,
      history: [{ from: null, to: 'routed', by: { kind: 'service', id: 'mothership' }, reason: 'routed', at, artifactRefs: refs }],
      createdAt: at,
      updatedAt: at
    }
    this.handoffs.push(h)
    const timeout = this.settings.routedTimeoutSec
    if (!person && timeout && !this.quirks.noTimeout) {
      const t = setTimeout(() => {
        this.timers.delete(t)
        if (h.state === 'routed') {
          this.setState(h, 'failed', 'nobody claimed it in time')
          this.toHuman(workItem, `${role} did not answer in time`, refs)
        }
      }, timeout * 1000)
      this.timers.add(t)
    }
    return h
  }

  private setState(h: FHandoff, to: string, reason: string, refs: string[] = [], by = 'mothership'): void {
    const at = this.now()
    h.history.push({ from: h.state, to, by: { kind: 'service', id: by }, reason, at, artifactRefs: refs })
    h.state = to
    h.updatedAt = at
  }

  private toHuman(workItem: string, text: string, refs: string[]): void {
    this.openHandoff(workItem, 'human', refs, true)
    this.inbox.push({ workItem, text, at: this.now() })
  }

  private current(workItem: string): FArtifact | undefined {
    return [...this.artifacts].reverse().find(a => a.workItem === workItem && a.type === 'mr')
  }

  private supersedeOld(workItem: string, sha: string): void {
    if (this.quirks.noSupersede) return
    for (const a of this.artifacts) {
      if (a.workItem !== workItem || a.status === 'superseded') continue
      if (a.type === 'mr' && a.content.sha !== sha) a.status = 'superseded'
      if (['review', 'merge', 'deploy', 'test'].includes(a.type)) a.status = 'superseded'
    }
    for (const g of this.gates) if (g.workItem === workItem && g.state === 'pending') g.state = 'superseded'
    for (const h of this.handoffs) if (h.workItem === workItem && h.state === 'routed' && ['review', 'merge', 'deploy', 'test'].includes(h.role)) this.setState(h, 'cancelled', 'superseded by a new commit')
  }

  private gate(workItem: string, kind: 'merge' | 'deploy', sha: string, mode: 'human' | 'auto', action: () => void): void {
    if (mode === 'auto' && !this.quirks.ignoreGateSettings) {
      // like the real mothership: a record of the gate it released by itself (confirmed, auto)
      this.gates.push({ id: `GT-${workItem}-${this.count(`gate:${workItem}`)}`, workItem, kind, state: 'confirmed', sha, auto: true, createdAt: this.now(), action: () => undefined })
      return action()
    }
    const g: FGate = { id: `GT-${workItem}-${this.count(`gate:${workItem}`)}`, workItem, kind, state: 'pending', sha, createdAt: this.now(), action }
    this.gates.push(g)
    this.inbox.push({ workItem, text: `${kind} needs your confirmation`, at: this.now() })
  }

  private onArtifact(a: FArtifact): void {
    const wi = a.workItem
    const ref = `${wi}/${a.type}@v${a.version}`
    const c = a.content as Record<string, string | boolean | string[] | undefined>
    const rounds = this.settings.rounds
    const backToDev = (key: string, limit: number, why: string): void => {
      if (this.count(`${wi}:${key}`) >= limit) this.toHuman(wi, `${why}: round limit (${limit}) reached`, [ref])
      else this.openHandoff(wi, 'dev', [`${wi}/mr@v${this.current(wi)?.version ?? 1}`, ref]) // like the real mothership: [mr, the conclusion that sent it back]
    }
    if (a.type === 'mr') {
      this.supersedeOld(wi, String(c.sha))
      this.openHandoff(wi, 'review', [ref])
      return
    }
    const cur = this.current(wi)
    if (a.type === 'review') {
      if (!cur || c.sourceSha !== cur.content.sha) return void (a.status = 'superseded')
      if (c.verdict === 'pass') this.gate(wi, 'merge', String(c.sourceSha), this.settings.gates.merge, () => this.openHandoff(wi, 'merge', [ref]))
      else if (c.verdict === 'changes') backToDev('review', rounds.review, 'review asked for changes')
      else this.toHuman(wi, 'review needs a person', [ref])
      return
    }
    if (a.type === 'merge') {
      if (!cur || c.sourceSha !== cur.content.sha) return void (a.status = 'superseded')
      if (c.outcome === 'merged') this.gate(wi, 'deploy', String(c.sourceSha), this.settings.gates.deploy, () => this.openHandoff(wi, 'deploy', [ref]))
      else if (c.outcome === 'conflict') backToDev('mergeConflict', 2, 'merge conflict')
      else this.toHuman(wi, 'merge blocked', [ref])
      return
    }
    const merge = [...this.artifacts].reverse().find(m => m.workItem === wi && m.type === 'merge' && m.status !== 'superseded')
    if (!merge || merge.content.mergedSha !== c.version) return void (a.status = 'superseded')
    if (a.type === 'deploy') {
      if (c.verdict === 'ok') this.openHandoff(wi, 'test', [ref])
      else if (c.failureKind === 'build') backToDev('deploy', 2, 'build failed')
      else this.toHuman(wi, 'deploy failed', [ref])
      return
    }
    if (a.type === 'test') {
      if (c.verdict === 'pass' && !c.suspectUnrelated) {
        this.done.add(wi)
        this.inbox.push({ workItem: wi, text: '测试环境已验收 (test environment accepted)', at: this.now() })
      } else backToDev('test', rounds.test, 'test did not pass')
    }
  }

  // ---------- HTTP ----------

  private async dispatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x')
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    let body: Record<string, unknown> = {}
    if (req.method === 'POST' || req.method === 'PUT') {
      let raw = ''
      for await (const chunk of req) raw += chunk
      body = raw ? JSON.parse(raw) : {}
    }
    try {
      if (url.pathname.startsWith('/v1/service/')) {
        const role = Object.entries(FAKE_TOKENS).find(([, t]) => t === token)?.[0]
        if (!role) return send(401, { error: 'unauthorized' })
        return this.service(role, req.method ?? 'GET', url, body, send)
      }
      if (url.pathname.startsWith('/admin/v1/')) {
        if (token !== FAKE_ADMIN_TOKEN) return send(401, { error: 'unauthorized' })
        return this.admin(req.method ?? 'GET', url, body, send)
      }
      send(404, { error: 'not found' })
    } catch (error) {
      send(500, { error: 'internal', message: (error as Error).message })
    }
  }

  private service(role: string, method: string, url: URL, body: Record<string, unknown>, send: (s: number, b: unknown) => void): void {
    const p = url.pathname
    if (p === '/v1/service/handoffs' && method === 'GET') {
      const r = url.searchParams.get('role')
      if (r !== role) return send(403, { error: 'forbidden', message: 'token is not for this role' })
      return send(200, { handoffs: this.handoffs.filter(h => h.role === r && h.state === (url.searchParams.get('state') ?? 'routed')) })
    }
    const m = /^\/v1\/service\/handoffs\/([^/]+)\/(claim|transition)$/.exec(p)
    if (m && method === 'POST') {
      const h = this.handoffs.find(x => x.id === decodeURIComponent(m[1]!))
      if (!h) return send(404, { error: 'not_found' })
      if (h.role !== role) return send(403, { error: 'forbidden' })
      if (m[2] === 'claim') {
        if (h.state !== 'routed') return send(409, { error: 'conflict', code: 'ILLEGAL_TRANSITION' })
        // environment lock: one deploy at a time (9.3)
        if (h.role === 'deploy' && !this.quirks.noEnvLock && this.handoffs.some(x => x.role === 'deploy' && x.state === 'in_progress')) return send(409, { error: 'conflict', code: 'ENV_BUSY' })
        this.setState(h, 'in_progress', 'claimed', [], `drill-${role}`)
        return send(200, { handoff: h })
      }
      if (h.state !== 'in_progress') return send(409, { error: 'conflict', code: 'ILLEGAL_TRANSITION' })
      this.setState(h, String(body.to), String(body.reason ?? ''), (body.artifactRefs as string[]) ?? [], `drill-${role}`)
      return send(200, { handoff: h })
    }
    if (p === '/v1/service/artifacts' && method === 'POST') {
      const type = String(body.type)
      const content = JSON.parse(String(body.content)) as Record<string, unknown>
      const wi = String(body.workItem)
      const problem = type === 'review' ? reviewProblem(content, body.ref) : type === 'mr' && !body.ref ? 'mr artifacts need ref: {repo, mrId, sourceSha}' : undefined
      if (problem) return send(400, { error: 'bad_request', code: 'BAD_CONTENT', message: problem })
      const version = this.artifacts.filter(a => a.workItem === wi && a.type === type).length + 1
      const a: FArtifact = { project: String(body.project), workItem: wi, type, version, status: type === 'plan' ? 'draft' : 'confirmed', createdAt: this.now(), author: { kind: 'service', id: `drill-${role}` }, content }
      this.artifacts.push(a)
      if (type !== 'plan') this.onArtifact(a)
      return send(200, { ref: `${wi}/${type}@v${version}`, manifest: { ...a, content: undefined } })
    }
    if (p === '/v1/service/artifacts' && method === 'GET') {
      const q = url.searchParams
      const list = this.artifacts.filter(a => a.workItem === q.get('workItem') && a.type === q.get('type'))
      const a = q.get('version') ? list.find(x => x.version === Number(q.get('version'))) : list[list.length - 1]
      if (!a) return send(404, { error: 'not_found' })
      return send(200, { ref: `${a.workItem}/${a.type}@v${a.version}`, manifest: { ...a, content: undefined }, content: JSON.stringify(a.content) })
    }
    send(404, { error: 'not found' })
  }

  private card(wi: string): { item: Record<string, unknown> } | undefined {
    const known = this.artifacts.some(a => a.workItem === wi)
    if (!known) return undefined
    const open = this.handoffs.find(h => h.workItem === wi && h.role === 'human' && h.state === 'routed')
    const pending = this.gates.some(g => g.workItem === wi && g.state === 'pending')
    const kind = this.done.has(wi) ? 'done' : open || pending ? 'waiting_human' : 'active'
    return { item: { workItem: wi, status: { kind, label: kind }, stage: this.done.has(wi) ? 'done' : 'dev' } }
  }

  private admin(method: string, url: URL, body: Record<string, unknown>, send: (s: number, b: unknown) => void): void {
    const p = url.pathname.slice('/admin/v1'.length)
    const q = url.searchParams
    let m: RegExpExecArray | null
    if ((m = /^\/work-items\/([^/]+)$/.exec(p))) {
      const c = this.card(decodeURIComponent(m[1]!))
      return c ? send(200, { ...c, timeline: [] }) : send(404, { error: 'not_found' })
    }
    if (p === '/handoffs') return send(200, { handoffs: this.handoffs.filter(h => !q.get('workItem') || h.workItem === q.get('workItem')) })
    if (p === '/artifacts' && method === 'GET') {
      return send(200, { artifacts: this.artifacts.filter(a => (!q.get('workItem') || a.workItem === q.get('workItem')) && (!q.get('type') || a.type === q.get('type'))).map(a => ({ ...a, content: undefined })) })
    }
    if ((m = /^\/artifacts\/([^/]+)\/([a-z]+)\/(\d+)\/(content|confirm)$/.exec(p)) && method === 'POST') {
      const a = this.artifacts.find(x => x.workItem === decodeURIComponent(m![1]!) && x.type === m![2] && x.version === Number(m![3]))
      if (!a) return send(404, { error: 'not_found' })
      if (m[4] === 'content') return send(200, { ref: `${a.workItem}/${a.type}@v${a.version}`, format: 'json', content: JSON.stringify(a.content) })
      if (a.type !== 'plan') return send(400, { error: 'bad_request' })
      a.status = 'confirmed'
      this.openHandoff(a.workItem, 'dev', [`${a.workItem}/plan@v${a.version}`])
      return send(200, { ok: true })
    }
    if (p === '/gates' && method === 'GET') return send(200, { gates: this.gates.filter(g => (!q.get('workItem') || g.workItem === q.get('workItem')) && (!q.get('state') || g.state === q.get('state'))).map(g => ({ ...g, action: undefined })) })
    if ((m = /^\/gates\/([^/]+)\/(confirm|reject)$/.exec(p)) && method === 'POST') {
      const g = this.gates.find(x => x.id === decodeURIComponent(m![1]!))
      if (!g) return send(404, { error: 'not_found' })
      if (g.state === 'superseded' && this.quirks.staleGateAccepted) {
        g.action()
        return send(200, { ok: true })
      }
      if (g.state !== 'pending') {
        this.refused.push(g.id)
        return send(409, { error: 'conflict', code: 'GATE_STALE', message: `gate is ${g.state}: the verdict was for an older commit` })
      }
      if (m[2] === 'reject') {
        if (!String(body.reason ?? '').trim()) return send(400, { error: 'bad_request', code: 'REASON_REQUIRED', message: 'rejecting needs a reason' })
        g.state = 'rejected'
        this.toHuman(g.workItem, `${g.kind} rejected`, [])
      } else {
        g.state = 'confirmed'
        g.action()
      }
      return send(200, { ok: true })
    }
    if ((m = /^\/relay\/repos\/([^/]+)$/.exec(p))) {
      if (method === 'GET') return send(200, this.settings)
      this.settings = body as unknown as RelayRepoSettings
      return send(200, { ok: true })
    }
    if (p === '/inbox') return send(200, { messages: this.inbox.map((m, i) => ({ id: `MSG-${i + 1}`, person: 'owner', from: 'mothership', kind: 'notice', workItem: m.workItem, body: m.text, createdAt: m.at, read: false })), unread: this.inbox.length, people: [] })
    send(404, { error: 'not found' })
  }
}

export const refParts = parseRef
