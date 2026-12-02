import { HttpFailure } from './types.ts'
import type { DsMemoryEntry } from './types.ts'

/**
 * DS Bot 本机 API（/v1/*）的客户端：插件碰 DS Bot 的唯一入口（另外还有 journal 文件和 Secrets 引用，见 journal.ts / secrets.ts）。
 * 用到的端点（都是 DS Bot 0.4.3 公开的）：
 *   GET  /v1/bots                          找 bot（id 或名字）
 *   POST /v1/bots/:id/messages             唤醒：mode=task 起独立任务；mode=chat 放进 bot 和主人的对话
 *   GET  /v1/runs  /  POST /v1/runs/:id/cancel   清理自己起的、卡住的任务
 *   GET/POST/PATCH/DELETE /v1/bots/:id/memory    个人记忆回放
 *   GET/POST/PATCH/DELETE /v1/team/memory        团队记忆
 * 令牌权限：read + message + memory:write（团队记忆写入走同一个 memory:write）。
 */

export interface DsBotClientOptions {
  /** 固定地址，或每次请求时现取（DS Bot 的端口要靠它的 api-endpoint.json 找时用）。 */
  apiUrl: string | (() => string)
  /** 每次请求都重新取（令牌文件换了不用重启）。 */
  apiToken: () => string
  fetch?: typeof fetch
}

export interface DsRun {
  runId: string
  mode: 'chat' | 'task'
  status: string
  createdAt: string
  target?: { id: string; name?: string }
}

export interface SendResult {
  run: DsRun
  http: number
}

const retryAfter = (res: Response): number | undefined => {
  const v = Number(res.headers.get('retry-after'))
  return Number.isFinite(v) && v > 0 ? v * 1000 : undefined
}

export class DsBotClient {
  private readonly baseOf: () => string
  private readonly doFetch: typeof fetch
  private readonly token: () => string

  constructor(opts: DsBotClientOptions) {
    const url = opts.apiUrl
    this.baseOf = typeof url === 'function' ? () => url().replace(/\/+$/, '') : () => url.replace(/\/+$/, '')
    this.token = opts.apiToken
    this.doFetch = opts.fetch ?? fetch
  }

  private async call<T>(what: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; value: T }> {
    const res = await this.doFetch(`${this.baseOf()}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.token()}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    })
    const text = await res.text().catch(() => '')
    let value: unknown
    try {
      value = text ? JSON.parse(text) : undefined
    } catch {
      value = text
    }
    if (!res.ok) {
      const err = (value as { error?: { message?: string } } | undefined)?.error
      throw new HttpFailure(what, res.status, err ?? value, retryAfter(res))
    }
    return { status: res.status, value: value as T }
  }

  async health(): Promise<boolean> {
    return (await this.info()).ok
  }

  /** 本机 API 通不通，以及它自报的版本（0.4.3 的 /v1/health 带不带 version 不确定，没有就是 null）。 */
  async info(): Promise<{ ok: boolean; version: string | null }> {
    try {
      const { value } = await this.call<unknown>('health', 'GET', '/v1/health')
      const v = value && typeof value === 'object' ? (value as { version?: unknown }).version : undefined
      return { ok: true, version: typeof v === 'string' && v.length <= 60 ? v : null }
    } catch {
      return { ok: false, version: null }
    }
  }

  /**
   * 本机 API 起来了没有：up = 通了；unauthorized = 通了但令牌不被认（401 / 403，等也没用，别当成「还没起来」）；down = 连不上（还没起来、API 没打开）。
   */
  async reachable(): Promise<'up' | 'unauthorized' | 'down'> {
    try {
      await this.call<unknown>('health', 'GET', '/v1/health')
      return 'up'
    } catch (error) {
      if (error instanceof HttpFailure) return error.status === 401 || error.status === 403 ? 'unauthorized' : 'up'
      return 'down'
    }
  }

  /** DS Bot 里所有的 bot（「接入母舰」页面让成员选；isMain = 主 bot，默认选它）。出错（401、连不上）照常抛。 */
  async listBots(): Promise<Array<{ id: string; name: string; role: string; isMain: boolean }>> {
    const { value } = await this.call<{ bots: Array<{ id: string; name: string; role?: string; isMain?: boolean }> }>('bots', 'GET', '/v1/bots')
    return value.bots.map(b => ({ id: b.id, name: b.name, role: b.role ?? '', isMain: b.isMain === true }))
  }

  /** 按 id 或名字找 bot，返回 DS Bot 里的 bot id。 */
  async resolveBot(idOrName: string): Promise<{ id: string; name: string; role: string }> {
    const { value } = await this.call<{ bots: Array<{ id: string; name: string; role?: string }> }>('bots', 'GET', '/v1/bots')
    const hit = value.bots.find(b => b.id === idOrName) ?? value.bots.find(b => b.name === idOrName)
    if (!hit) throw new Error(`DS Bot 里没有 bot：${idOrName}（有：${value.bots.map(b => b.name).join('、') || '无'}）`)
    return { id: hit.id, name: hit.name, role: hit.role ?? '' }
  }

  /** 唤醒/通知。同一个幂等键 + 同一段文字 = DS Bot 返回第一次的结果（不会重复起任务）。 */
  async send(botId: string, input: { text: string; mode: 'chat' | 'task'; title?: string; waitSeconds?: number }, idempotencyKey: string): Promise<SendResult> {
    const { status, value } = await this.call<DsRun>('send', 'POST', `/v1/bots/${encodeURIComponent(botId)}/messages`, { text: input.text, mode: input.mode, ...(input.title ? { title: input.title } : {}), ...(input.waitSeconds ? { wait: input.waitSeconds } : {}) }, { 'idempotency-key': idempotencyKey })
    return { run: value, http: status }
  }

  async listRuns(botId: string, limit = 200): Promise<DsRun[]> {
    const { value } = await this.call<{ runs: DsRun[] }>('runs', 'GET', `/v1/runs?targetId=${encodeURIComponent(botId)}&limit=${limit}`)
    return value.runs
  }

  async cancelRun(runId: string): Promise<void> {
    await this.call('cancel', 'POST', `/v1/runs/${encodeURIComponent(runId)}/cancel`, {})
  }

  // ---- 个人记忆（scope=own）----
  async botMemory(botId: string): Promise<DsMemoryEntry[]> {
    const { value } = await this.call<{ entries: DsMemoryEntry[] }>('memory', 'GET', `/v1/bots/${encodeURIComponent(botId)}/memory?scope=own`)
    return value.entries
  }

  async botMemoryAdd(botId: string, text: string, topic?: string): Promise<void> {
    await this.call('memory.add', 'POST', `/v1/bots/${encodeURIComponent(botId)}/memory`, { text, ...(topic ? { topic } : {}), scope: 'own' })
  }

  async botMemoryEdit(botId: string, entryId: string, text: string): Promise<void> {
    await this.call('memory.edit', 'PATCH', `/v1/bots/${encodeURIComponent(botId)}/memory/${encodeURIComponent(entryId)}`, { text, scope: 'own' })
  }

  async botMemoryDelete(botId: string, entryId: string): Promise<void> {
    await this.call('memory.delete', 'DELETE', `/v1/bots/${encodeURIComponent(botId)}/memory/${encodeURIComponent(entryId)}`)
  }

  // ---- 团队记忆 ----
  async teamMemory(): Promise<DsMemoryEntry[]> {
    const { value } = await this.call<{ entries: DsMemoryEntry[] }>('team.memory', 'GET', '/v1/team/memory')
    return value.entries
  }

  async teamMemoryAdd(text: string, topic?: string | null): Promise<DsMemoryEntry | null> {
    const { value } = await this.call<{ entry: DsMemoryEntry | null }>('team.add', 'POST', '/v1/team/memory', { text, ...(topic ? { topic } : {}) })
    return value.entry
  }

  async teamMemoryEdit(entryId: string, text: string): Promise<void> {
    await this.call('team.edit', 'PATCH', `/v1/team/memory/${encodeURIComponent(entryId)}`, { text })
  }

  async teamMemoryDelete(entryId: string): Promise<void> {
    await this.call('team.delete', 'DELETE', `/v1/team/memory/${encodeURIComponent(entryId)}`)
  }
}
