/**
 * REST clients for the mothership, written to plan section 9.
 *  - ServiceClient: the service channel of 9.4 (service token `mss_…`).
 *  - AdminClient: the admin interface the drill uses to open work items, press the human gates and read results (admin token `msa_…`).
 * Admin calls that section 9 does not spell out (gates list, relay settings) are marked ASSUMED; they live in this one file so a change on the mothership side is a one-place fix.
 */
import { formatRef, parseRef } from './contracts.ts'
import type { ParsedRef } from './contracts.ts'

export class ApiError extends Error {
  readonly status: number
  readonly code: string | undefined
  constructor(status: number, code: string | undefined, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

class Http {
  private readonly base: string
  private readonly token: string
  private readonly fetchImpl: typeof fetch
  constructor(url: string, token: string, fetchImpl: typeof fetch = fetch) {
    this.base = url.replace(/\/+$/, '')
    this.token = token
    this.fetchImpl = fetchImpl
  }

  async call<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(this.base + path, {
      method,
      headers: { authorization: `Bearer ${this.token}`, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000)
    })
    const text = await res.text()
    let json: unknown
    try {
      json = text ? JSON.parse(text) : undefined
    } catch {
      json = undefined
    }
    if (!res.ok) {
      const j = (json && typeof json === 'object' ? json : {}) as { code?: unknown; error?: unknown; message?: unknown }
      const code = typeof j.code === 'string' ? j.code : typeof j.error === 'string' ? j.error : undefined
      throw new ApiError(res.status, code, `${method} ${path.split('?')[0]} -> ${res.status}${code ? ` ${code}` : ''}${typeof j.message === 'string' ? `: ${j.message}` : ''}`)
    }
    return json as T
  }
}

// ---------- shapes the drill reads (only the fields it needs; the mothership may send more) ----------

export interface HandoffTransition {
  from: string | null
  to: string
  by: { kind: string; id: string }
  reason: string
  at: string
  artifactRefs: string[]
}

export interface Handoff {
  id: string
  project: string
  workItem: string
  round: number
  state: string
  assignee: { kind: 'bot' | 'person' | 'service'; id: string; role?: string }
  artifactRefs: string[]
  history: HandoffTransition[]
  createdAt: string
  updatedAt: string
}

export interface ArtifactManifest {
  id?: string
  project: string
  workItem: string
  type: string
  version: number
  status: string
  createdAt: string
  author?: { kind: string; id: string }
  summary?: string
}

export interface Gate {
  id: string
  workItem: string
  /** merge | deploy (the human gates of 9.3). */
  kind: string
  state: string
  sha?: string
  /** The mothership keeps a record (state confirmed, auto true) for a gate it released by itself; that is not a human gate. */
  auto?: boolean
  createdAt?: string
}

/** One message in a person's admin inbox. */
export interface InboxMessage {
  id: string
  person: string
  from: string
  kind: string
  workItem?: string | null
  body: string
  createdAt: string
  read: boolean
}

export interface RelayRepoSettings {
  /** 9.5: relay.repos.<repo>.enabled, default false on the mothership; the drill sets it true. */
  enabled: boolean
  testBranch: string
  env: string
  gates: { merge: 'human' | 'auto'; deploy: 'auto' | 'human' }
  rounds: { review: number; test: number }
  /** Not in section 9: how long a routed handoff may wait before the mothership reroutes it / hands it to a person (scenario I). */
  routedTimeoutSec?: number
}

// ---------- service channel (9.4) ----------

export class ServiceClient {
  private readonly http: Http
  constructor(url: string, token: string, fetchImpl?: typeof fetch) {
    this.http = new Http(url, token, fetchImpl)
  }

  async listHandoffs(role: string, state = 'routed'): Promise<Handoff[]> {
    const r = await this.http.call<{ handoffs?: Handoff[] } | Handoff[]>('GET', `/v1/service/handoffs?role=${encodeURIComponent(role)}&state=${encodeURIComponent(state)}`)
    return Array.isArray(r) ? r : (r.handoffs ?? [])
  }

  /** false = somebody else got it first. */
  async claim(id: string): Promise<boolean> {
    try {
      await this.http.call('POST', `/v1/service/handoffs/${encodeURIComponent(id)}/claim`, {})
      return true
    } catch (error) {
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) return false
      throw error
    }
  }

  async transition(id: string, to: string, reason: string, artifactRefs: string[] = []): Promise<void> {
    await this.http.call('POST', `/v1/service/handoffs/${encodeURIComponent(id)}/transition`, { to, reason: reason.slice(0, 200), artifactRefs })
  }

  /** Hand in an artifact (JSON content, inline). `ref` is the MrRef the existing artifact store wants on mr / review files; `repo` (plan / requirement / design only, plan 9.7) names the repository so the work item starts the relay without the global autoRoute switch. */
  async putArtifact(p: { project: string; workItem: string; type: string; content: object; round?: number; ref?: { repo: string; mrId: string; sourceSha: string }; repo?: string }): Promise<string> {
    const r = await this.http.call<{ ref?: string }>('POST', '/v1/service/artifacts', {
      project: p.project,
      workItem: p.workItem,
      type: p.type,
      format: 'json',
      content: JSON.stringify(p.content),
      ...(p.round ? { round: p.round } : {}),
      ...(p.ref ? { ref: p.ref } : {}),
      ...(p.repo ? { repo: p.repo } : {})
    })
    if (!r?.ref) throw new ApiError(502, 'BAD_RESPONSE', 'artifact put returned no ref')
    return r.ref
  }

  async getArtifact<T = Record<string, unknown>>(ref: string | ParsedRef, project?: string): Promise<{ ref: string; content: T }> {
    const p = typeof ref === 'string' ? parseRef(ref) : ref
    if (!p) throw new Error(`bad artifact ref: ${String(ref)}`)
    const q = new URLSearchParams({ workItem: p.workItem, type: p.type, version: String(p.version) })
    if (project) q.set('project', project)
    const r = await this.http.call<{ ref: string; content: unknown }>('GET', `/v1/service/artifacts?${q}`)
    return { ref: r.ref ?? formatRef(p.workItem, p.type, p.version), content: (typeof r.content === 'string' ? JSON.parse(r.content) : r.content) as T }
  }

  async latestArtifact<T = Record<string, unknown>>(workItem: string, type: string, project?: string): Promise<{ ref: string; content: T } | undefined> {
    const q = new URLSearchParams({ workItem, type, which: 'latest' })
    if (project) q.set('project', project)
    try {
      const r = await this.http.call<{ ref: string; content: unknown }>('GET', `/v1/service/artifacts?${q}`)
      return { ref: r.ref, content: (typeof r.content === 'string' ? JSON.parse(r.content) : r.content) as T }
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return undefined
      throw error
    }
  }
}

// ---------- admin interface ----------

export interface WorkItemView {
  item: { workItem?: string; status?: { kind?: string; label?: string; reason?: string }; stage?: string; [k: string]: unknown }
  timeline?: Array<{ at: string; kind: string; actor?: string; summary: string; ref?: string }>
}

export class AdminClient {
  private readonly http: Http
  constructor(url: string, token: string, fetchImpl?: typeof fetch) {
    this.http = new Http(url, token, fetchImpl)
  }

  /** Existing: GET /admin/v1/work-items/:id (card + timeline). R1 adds the new columns / status kinds. */
  async workItem(id: string): Promise<WorkItemView | undefined> {
    try {
      return await this.http.call<WorkItemView>('GET', `/admin/v1/work-items/${encodeURIComponent(id)}`)
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return undefined
      throw error
    }
  }

  /** Existing: GET /admin/v1/handoffs?workItem= */
  async handoffs(workItem: string): Promise<Handoff[]> {
    const r = await this.http.call<{ handoffs: Handoff[] }>('GET', `/admin/v1/handoffs?workItem=${encodeURIComponent(workItem)}`)
    return [...r.handoffs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id, 'en', { numeric: true }))
  }

  /** Existing: GET /admin/v1/artifacts?workItem=&type= (manifests only; `status` shows superseded). */
  async artifacts(workItem: string, type?: string): Promise<ArtifactManifest[]> {
    const q = new URLSearchParams({ workItem, limit: '500' })
    if (type) q.set('type', type)
    const r = await this.http.call<{ artifacts: ArtifactManifest[] }>('GET', `/admin/v1/artifacts?${q}`)
    return [...r.artifacts].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.version - b.version)
  }

  /** Existing: POST /admin/v1/artifacts/:workItem/:type/:version/content (needs a reason, audited). */
  async artifactContent<T = Record<string, unknown>>(workItem: string, type: string, version: number, reason = 'relay drill assertion'): Promise<T> {
    const r = await this.http.call<{ content: string }>('POST', `/admin/v1/artifacts/${encodeURIComponent(workItem)}/${type}/${version}/content`, { reason })
    return JSON.parse(r.content) as T
  }

  /** Existing: confirm a draft plan / requirement / design. The drill uses it to open a work item. */
  async confirmArtifact(workItem: string, type: string, version: number, reason = 'relay drill: open work item'): Promise<void> {
    await this.http.call('POST', `/admin/v1/artifacts/${encodeURIComponent(workItem)}/${type}/${version}/confirm`, { reason })
  }

  /** ASSUMED (9.4 names only confirm|reject): GET /admin/v1/gates?workItem=&state= → { gates }. */
  /** Human gates only: records of gates the mothership released by itself (`auto: true`) are left out unless `includeAuto`. */
  async gates(filter: { workItem?: string; state?: string } = {}, opts: { includeAuto?: boolean } = {}): Promise<Gate[]> {
    const q = new URLSearchParams()
    if (filter.workItem) q.set('workItem', filter.workItem)
    if (filter.state) q.set('state', filter.state)
    const r = await this.http.call<{ gates: Gate[] }>('GET', `/admin/v1/gates${q.size ? `?${q}` : ''}`)
    return opts.includeAuto ? r.gates : r.gates.filter(g => !g.auto)
  }

  /** 9.4: POST /admin/v1/gates/:id/confirm — "the human presses OK". */
  async confirmGate(id: string, reason = 'relay drill: confirmed by the simulated owner'): Promise<void> {
    await this.http.call('POST', `/admin/v1/gates/${encodeURIComponent(id)}/confirm`, { reason })
  }

  async rejectGate(id: string, reason = 'relay drill: rejected by the simulated owner'): Promise<void> {
    await this.http.call('POST', `/admin/v1/gates/${encodeURIComponent(id)}/reject`, { reason })
  }

  /** ASSUMED (9.3 says "relay.repos.<repo>, editable on the Relay settings page, audited"): GET /admin/v1/relay/repos/:repo */
  async relayRepo(repo: string): Promise<RelayRepoSettings> {
    return this.http.call<RelayRepoSettings>('GET', `/admin/v1/relay/repos/${encodeURIComponent(repo)}`)
  }

  /** ASSUMED: PUT /admin/v1/relay/repos/:repo with the full settings object. */
  async setRelayRepo(repo: string, settings: RelayRepoSettings): Promise<void> {
    await this.http.call('PUT', `/admin/v1/relay/repos/${encodeURIComponent(repo)}`, settings)
  }

  /** Existing: GET /admin/v1/inbox?person= → { messages: [{ id, person, from, kind, workItem, body, createdAt, read }] } — notices to people ("tell the owner"). */
  async inbox(person?: string): Promise<InboxMessage[]> {
    const r = await this.http.call<{ messages?: InboxMessage[] }>('GET', `/admin/v1/inbox${person ? `?person=${encodeURIComponent(person)}` : ''}`)
    return r.messages ?? []
  }
}
