import { z } from 'zod'
import { HandoffSchema } from './types.ts'
import type { ArtifactRef, Handoff } from './types.ts'
import { sseEvents } from './sse.ts'

/** 母舰返回非 2xx。message 里不会有令牌。 */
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

export interface ServiceClientOptions {
  url: string
  token: string
  /** 单次请求超时（默认 30 秒）。 */
  requestTimeoutMs?: number
  fetch?: typeof fetch
}

export interface ArtifactRead {
  ref: string
  version: number
  /** 内容；json 格式已解析成对象。 */
  content: unknown
  /** 母舰记的作者（manifest.author）和 ref（mr 等文件带的 {repo, mrId, sourceSha}）；审核闸门要靠它们认人、认提交。 */
  author?: { kind: string; id: string }
  mrRef?: { repo: string; mrId: string; sourceSha: string }
}

const HandoffList = z.union([z.array(z.unknown()), z.looseObject({ handoffs: z.array(z.unknown()) }), z.looseObject({ items: z.array(z.unknown()) })])

/** 母舰服务身份的 REST 接口（方案 9.4）。令牌只放在 Authorization 头里，不进 URL、不进日志、不进错误信息。 */
export class ServiceClient {
  readonly url: string
  private readonly token: string
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch

  constructor(o: ServiceClientOptions) {
    this.url = o.url.replace(/\/+$/, '')
    this.token = o.token
    this.timeoutMs = o.requestTimeoutMs ?? 30_000
    this.fetchImpl = o.fetch ?? fetch
  }

  /** 把令牌从一段文字里抹掉（错误信息、失败原因要发给母舰或写日志前过一遍）。 */
  scrub(text: string): string {
    return this.token.length >= 4 ? text.split(this.token).join('***') : text
  }

  private async call(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
    const timeout = AbortSignal.timeout(this.timeoutMs)
    const res = await this.fetchImpl(this.url + path, {
      method,
      headers: { authorization: `Bearer ${this.token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), accept: 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    })
    const text = await res.text()
    let json: unknown
    try {
      json = text ? JSON.parse(text) : undefined
    } catch {
      json = undefined
    }
    if (!res.ok) {
      const j = (json && typeof json === 'object' ? json : {}) as { code?: unknown; message?: unknown; error?: unknown }
      const code = typeof j.code === 'string' ? j.code : typeof j.error === 'string' ? j.error : undefined
      const msg = typeof j.message === 'string' ? j.message : text.slice(0, 200)
      throw new ApiError(res.status, code, `${method} ${path.split('?')[0]} -> ${res.status}${code ? ` ${code}` : ''}${msg ? `: ${msg}` : ''}`)
    }
    return json
  }

  /** 领待办：role 的 routed 交接，旧的在前。 */
  async listHandoffs(role: string, state = 'routed'): Promise<Handoff[]> {
    const json = await this.call('GET', `/v1/service/handoffs?role=${encodeURIComponent(role)}&state=${encodeURIComponent(state)}`)
    const list = HandoffList.parse(json)
    const raw: unknown[] = Array.isArray(list) ? list : 'handoffs' in list ? (list.handoffs as unknown[]) : ((list as { items: unknown[] }).items)
    return raw.map(h => HandoffSchema.parse(h))
  }

  /** 认领。别人先领了（409）返回 undefined。 */
  async claim(id: string): Promise<Handoff | undefined> {
    try {
      const json = await this.call('POST', `/v1/service/handoffs/${encodeURIComponent(id)}/claim`, {})
      const r = HandoffSchema.safeParse((json as { handoff?: unknown } | undefined)?.handoff ?? json)
      return r.success ? r.data : undefined
    } catch (error) {
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) return undefined
      throw error
    }
  }

  async transition(id: string, to: string, reason: string, artifactRefs: string[] = []): Promise<void> {
    await this.call('POST', `/v1/service/handoffs/${encodeURIComponent(id)}/transition`, { to, reason: reason.slice(0, 200), artifactRefs })
  }

  /** 交产物（内联 JSON）。返回 ref，例如 `REQ-1/merge@v1`。 */
  async putArtifact(p: { project: string; workItem: string; type: string; content: Record<string, unknown>; round?: number; ref: ArtifactRef }): Promise<string> {
    const json = (await this.call('POST', '/v1/service/artifacts', {
      project: p.project,
      workItem: p.workItem,
      type: p.type,
      format: 'json',
      content: JSON.stringify(p.content),
      ...(p.round ? { round: p.round } : {}),
      ref: p.ref
    })) as { ref?: unknown } | undefined
    if (!json || typeof json.ref !== 'string') throw new ApiError(502, 'BAD_RESPONSE', 'artifact put returned no ref')
    return json.ref
  }

  async getArtifact(workItem: string, type: string, sel: { latest: true } | { version: number }, project?: string): Promise<ArtifactRead | undefined> {
    const q = new URLSearchParams({ workItem, type })
    if ('version' in sel) q.set('version', String(sel.version))
    else q.set('which', 'latest')
    if (project) q.set('project', project)
    try {
      const json = (await this.call('GET', `/v1/service/artifacts?${q}`)) as { ref?: string; manifest?: { version?: number; author?: { kind?: unknown; id?: unknown }; ref?: { repo?: unknown; mrId?: unknown; sourceSha?: unknown } }; content?: unknown }
      let content = json.content
      if (typeof content === 'string') {
        try {
          content = JSON.parse(content)
        } catch {
          // 非 JSON（md）原样给
        }
      }
      const a = json.manifest?.author, r = json.manifest?.ref
      return {
        ref: json.ref ?? `${workItem}/${type}@v${json.manifest?.version ?? 0}`,
        version: json.manifest?.version ?? 0,
        content,
        ...(typeof a?.kind === 'string' && typeof a.id === 'string' ? { author: { kind: a.kind, id: a.id } } : {}),
        ...(typeof r?.repo === 'string' && typeof r.mrId === 'string' && typeof r.sourceSha === 'string' ? { mrRef: { repo: r.repo, mrId: r.mrId, sourceSha: r.sourceSha } } : {})
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return undefined
      throw error
    }
  }

  /**
   * 审核闸门发现待审工作项（GET /v1/service/review-pending，0.7.0）：令牌 types 里要有 review。
   * 旧母舰没有这个接口（404），由调用方回退。无正文，最多 100 条。
   */
  async listReviewPending(): Promise<Array<{ workItem: string; project: string; sourceSha?: string; opinionRef?: string | null }>> {
    const json = (await this.call('GET', '/v1/service/review-pending')) as { items?: unknown } | undefined
    const items = Array.isArray(json?.items) ? json!.items : []
    const out: Array<{ workItem: string; project: string; sourceSha?: string; opinionRef?: string | null }> = []
    for (const it of items) {
      const o = it as { workItem?: unknown; project?: unknown; sourceSha?: unknown; opinionRef?: unknown }
      if (typeof o.workItem === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(o.workItem) && typeof o.project === 'string' && o.project) out.push({ workItem: o.workItem, project: o.project, ...(typeof o.sourceSha === 'string' ? { sourceSha: o.sourceSha } : {}), ...(typeof o.opinionRef === 'string' || o.opinionRef === null ? { opinionRef: o.opinionRef } : {}) })
    }
    return out
  }

  /** 心跳（契约 7.8）。母舰是旧版（没有这个接口）会抛 404 的 ApiError，由调用方决定怎么处理。 */
  async heartbeat(body: object): Promise<{ nextInSec?: number; staleAfterSec?: number }> {
    const json = (await this.call('POST', '/v1/service/heartbeat', body)) as { nextInSec?: unknown; staleAfterSec?: unknown } | undefined
    return { ...(typeof json?.nextInSec === 'number' ? { nextInSec: json.nextInSec } : {}), ...(typeof json?.staleAfterSec === 'number' ? { staleAfterSec: json.staleAfterSec } : {}) }
  }

  /**
   * 上传一张测试截图（契约 7.9）：请求体是图片原始字节。返回附件 id（写进测试产物时用 `att:<id>`）。
   * 令牌要有 report 能力或 types 里有 test；图片 ≤ 2 MiB，只认 png / jpeg / webp。
   */
  async putAttachment(p: { workItem: string; name: string; bytes: Uint8Array; contentType: 'image/png' | 'image/jpeg' | 'image/webp' }): Promise<string> {
    const q = new URLSearchParams({ workItem: p.workItem, name: p.name })
    const timeout = AbortSignal.timeout(this.timeoutMs)
    const res = await this.fetchImpl(`${this.url}/v1/service/attachments?${q}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': p.contentType, accept: 'application/json' },
      body: p.bytes,
      signal: timeout
    })
    const text = await res.text()
    let json: { id?: unknown; code?: unknown; message?: unknown } = {}
    try {
      json = text ? (JSON.parse(text) as typeof json) : {}
    } catch {
      // 非 JSON
    }
    if (!res.ok) throw new ApiError(res.status, typeof json.code === 'string' ? json.code : undefined, `POST /v1/service/attachments -> ${res.status}${typeof json.code === 'string' ? ` ${json.code}` : ''}${typeof json.message === 'string' ? `: ${json.message}` : ''}`)
    if (typeof json.id !== 'string' || !/^att_[A-Za-z0-9_-]+$/.test(json.id)) throw new ApiError(502, 'BAD_RESPONSE', 'attachment put returned no id')
    return json.id
  }

  /**
   * 仓库交付卡（母舰 0.9.1）：读生效的卡。带上次的 ETag，没变 = same（304，没有正文）；母舰是旧版（404）= unsupported。
   * 返回的卡只是「原始数据」，调用方自己按卡的格式再校验一遍。
   */
  async getCards(etag?: string): Promise<{ status: 'same' } | { status: 'unsupported' } | { status: 'ok'; etag: string; cards: unknown[] }> {
    const res = await this.fetchImpl(`${this.url}/v1/service/delivery-cards`, {
      headers: { authorization: `Bearer ${this.token}`, accept: 'application/json', ...(etag ? { 'if-none-match': etag } : {}) },
      signal: AbortSignal.timeout(this.timeoutMs)
    })
    if (res.status === 304) return { status: 'same' }
    if (res.status === 404) return { status: 'unsupported' }
    const text = await res.text()
    if (!res.ok) throw new ApiError(res.status, undefined, `GET /v1/service/delivery-cards -> ${res.status}`)
    const json = JSON.parse(text) as { etag?: unknown; cards?: unknown }
    if (!Array.isArray(json.cards)) throw new ApiError(502, 'BAD_RESPONSE', 'delivery-cards returned no cards')
    return { status: 'ok', etag: res.headers.get('etag') ?? (typeof json.etag === 'string' ? json.etag : ''), cards: json.cards }
  }

  /** 母舰支持哪些服务接口（GET /v1/service/info 的 features）。 */
  async serviceFeatures(): Promise<string[]> {
    const json = (await this.call('GET', '/v1/service/info')) as { features?: unknown } | undefined
    return Array.isArray(json?.features) ? json!.features.filter((f): f is string => typeof f === 'string') : []
  }

  /** 交付卡：领本角色的只读校验任务。 */
  async cardCheckJobs(role: string): Promise<Array<{ repo: string; rev: number; content: unknown }>> {
    const json = (await this.call('GET', `/v1/service/delivery-card-checks?role=${encodeURIComponent(role)}`)) as { jobs?: unknown } | undefined
    const jobs = Array.isArray(json?.jobs) ? json!.jobs : []
    return jobs.filter((j): j is { repo: string; rev: number; content: unknown } => !!j && typeof (j as { repo?: unknown }).repo === 'string' && Number.isInteger((j as { rev?: unknown }).rev))
  }

  /** 交付卡：交校验结果（只是检查项，改不了卡）。 */
  async submitCardChecks(body: { repo: string; rev: number; role: string; items: Array<{ id: string; level: 'block' | 'warn' | 'info'; ok: boolean; text: string }> }): Promise<void> {
    await this.call('POST', '/v1/service/delivery-card-checks', body)
  }

  /** 门铃（SSE，可选）。每来一个 `message` 事件产出一次；调用方用 signal 停。 */
  async *bell(role: string, signal: AbortSignal): AsyncGenerator<void> {
    const res = await this.fetchImpl(`${this.url}/v1/service/push?role=${encodeURIComponent(role)}`, {
      headers: { authorization: `Bearer ${this.token}`, accept: 'text/event-stream' },
      signal
    })
    if (!res.ok || !res.body) throw new ApiError(res.status, undefined, `GET /v1/service/push -> ${res.status}`)
    for await (const e of sseEvents(res.body)) if (e.event === 'message') yield
  }
}
