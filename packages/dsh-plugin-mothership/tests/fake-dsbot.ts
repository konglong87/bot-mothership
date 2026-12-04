import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { apiSent, appendBatch, header, sessionPath, writeSession } from './session-fixture.ts'

/**
 * 假 DS Bot 本机 API（0.4.3 的公开面；retireTask: true = 0.4.5 的行为，mode=task 返回 410 bot/unsupported）：bots、messages（task / chat、幂等键、payload 指纹冲突 409）、runs、个人记忆、团队记忆。
 * 和真的一样：API 写记忆会在 <home>/memory/journal.jsonl 里留下一行（actor 是 user），条目 id 按（范围、主题、正文）算，改正文 id 就变。
 * humanWrite() 模拟人或 bot 直接在 DS Bot 里写记忆（同样写 journal）。
 */

export interface SentMessage {
  botId: string
  text: string
  mode: string
  title?: string
  wait?: number
  idempotencyKey?: string
  replayed: boolean
}

interface Entry {
  scope: string
  topic: string | null
  text: string
}

export interface FakeDsBot {
  url: string
  token: string
  home: string
  sent: SentMessage[]
  runs: Array<{ runId: string; mode: string; status: string; createdAt: string; target: { id: string } }>
  cancelled: string[]
  /** 个人记忆 / 团队记忆（当前内容）。 */
  memory: (botId: string) => Array<{ topic: string | null; text: string }>
  teamMemory: () => Array<{ topic: string | null; text: string }>
  /** 人（actor=user）或 bot（actor=bot id）直接写记忆：改内容并写 journal。scope: 'team' 或 'bot:<id>'。 */
  humanWrite: (w: { scope: string; op: 'add' | 'replace' | 'remove'; text: string; before?: string; topic?: string; actor?: string; actorName?: string }) => void
  /** 接下来 n 次 messages 返回这个状态码（可带 retry-after 秒数）。 */
  failMessages: (status: number, times?: number, retryAfterSec?: number) => void
  failMemoryWrites: (status: number, times?: number) => void
  journalPath: string
  /** 成员在 DS Bot 里改了 bot 的名字 / 角色说明（GET /v1/bots 立刻跟着变）。 */
  renameBot: (id: string, name: string, role?: string) => void
  close: () => Promise<void>
}

const entryId = (scope: string, topic: string | null, text: string) => `mem_${createHash('sha256').update(`${scope}\0${topic ?? ''}\0${text}`).digest('hex').slice(0, 16)}`

export async function startFakeDsBot(opts: { home: string; bots?: Array<{ id: string; name: string; role?: string; isMain?: boolean }>; token?: string; runStatus?: string; version?: string; retireTask?: boolean; /** 给了就像真 DS Bot 一样：chat 模式的消息会在 <sessionsDir>/…/<bot id>/session.v4.jsonl.zstd 里记成一行 user/message（rpcId = api:…）。 */ sessionsDir?: string }): Promise<FakeDsBot> {
  const token = opts.token ?? 'fake-ds-bot-api-token'
  const bots = opts.bots ?? [{ id: 'bot-1', name: '审核员' }]
  const journalPath = join(opts.home, 'memory', 'journal.jsonl')
  mkdirSync(dirname(journalPath), { recursive: true })
  const mem = new Map<string, Entry[]>() // scope → entries
  const idemRuns = new Map<string, { fingerprint: string; run: FakeDsBot['runs'][number] }>()
  const sent: SentMessage[] = []
  const runs: FakeDsBot['runs'] = []
  const cancelled: string[] = []
  const messageFailures: Array<{ status: number; left: number; retryAfter?: number }> = []
  const writeFailures: Array<{ status: number; left: number }> = []
  let counter = 0

  const scopeKey = (kind: 'bot' | 'team', botId?: string) => (kind === 'team' ? 'team' : `bot:${botId}`)
  const list = (scope: string) => mem.get(scope) ?? mem.set(scope, []).get(scope)!
  const line = (e: Entry, by: string) => `- ${e.text} [id: ${createHash('sha256').update(e.text).digest('hex').slice(0, 4)}; source: fake; by: ${by}; added: 2026-12-01]`
  const fileOf = (e: { topic: string | null }) => `${e.topic ?? 'MEMORY'}.md` // 和真的 DS Bot 一样：没有主题的条目写在 MEMORY.md 里
  const journal = (row: { scope: string; op: string; entry: Entry; before?: Entry; actor?: string; actorName?: string }) => {
    appendFileSync(journalPath, `${JSON.stringify({ time: new Date().toISOString(), id: `jr-${++counter}-${Math.random().toString(36).slice(2, 8)}`, op: row.op, scope: row.scope, file: fileOf(row.entry), actor: row.actor ?? 'user', actorName: row.actorName ?? row.actor ?? 'user', ...(row.before ? { before: line(row.before, row.actor ?? 'user') } : {}), ...(row.op !== 'remove' ? { after: line(row.entry, row.actor ?? 'user') } : { before: line(row.entry, row.actor ?? 'user') }) })}\n`)
  }
  const apply = (w: Parameters<FakeDsBot['humanWrite']>[0], viaApi: boolean) => {
    const entries = list(w.scope)
    const topic = w.topic ?? null
    const actor = viaApi ? 'user' : (w.actor ?? 'user')
    if (w.op === 'add') {
      const e = { scope: w.scope, topic, text: w.text }
      entries.push(e)
      journal({ scope: w.scope, op: 'add', entry: e, actor, actorName: w.actorName ?? actor })
    } else if (w.op === 'replace') {
      const i = entries.findIndex(x => x.text === w.before)
      const old = i >= 0 ? entries[i]! : { scope: w.scope, topic, text: w.before ?? '' }
      const e = { scope: w.scope, topic: old.topic, text: w.text }
      if (i >= 0) entries[i] = e
      else entries.push(e)
      journal({ scope: w.scope, op: 'replace', entry: e, before: old, actor, actorName: w.actorName ?? actor })
    } else {
      const i = entries.findIndex(x => x.text === w.text)
      if (i < 0) return
      const [old] = entries.splice(i, 1)
      journal({ scope: w.scope, op: 'remove', entry: old!, actor, actorName: w.actorName ?? actor })
    }
  }

  const json = (res: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers })
    res.end(JSON.stringify(value))
  }
  const err = (res: ServerResponse, status: number, code: string, message: string, headers: Record<string, string> = {}) => json(res, status, { error: { code, message, details: {} } }, headers)
  const body = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const text = Buffer.concat(chunks).toString('utf8')
    return text ? (JSON.parse(text) as Record<string, unknown>) : {}
  }
  const view = (scope: string) => list(scope).map(e => ({ id: entryId(e.scope, e.topic, e.text), scope: e.scope, topic: e.topic, text: e.text, pinned: false }))
  const writeFailure = () => {
    const f = writeFailures.find(x => x.left > 0)
    if (f) f.left -= 1
    return f
  }

  const server = createServer((req, res) => {
    void (async () => {
      try {
        if (req.headers.authorization !== `Bearer ${token}`) return err(res, 401, 'api/unauthorized', 'bad token')
        const url = new URL(req.url ?? '/', 'http://fake')
        const seg = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
        const method = req.method ?? 'GET'
        if (seg[1] === 'health') return json(res, 200, { ok: true, ...(opts.version ? { version: opts.version } : {}) })
        if (seg[1] === 'bots' && seg.length === 2 && method === 'GET') return json(res, 200, { bots: bots.map(b => ({ ...b, role: b.role ?? '' })) })
        if (seg[1] === 'bots' && seg[3] === 'messages' && method === 'POST') {
          const b = await body(req)
          const f = messageFailures.find(x => x.left > 0)
          if (f) {
            f.left -= 1
            return err(res, f.status, 'api/injected', 'injected failure', f.retryAfter ? { 'retry-after': String(f.retryAfter) } : {})
          }
          const botId = seg[2]!
          if (!bots.some(x => x.id === botId)) return err(res, 404, 'bot/not-found', 'no such bot')
          if (b.mode === 'task' && opts.retireTask) return err(res, 410, 'bot/unsupported', 'External API mode="task" was retired because per-Bot background task sessions were removed (#2808). Use mode="chat" instead.')
          const mode = b.mode === 'task' ? 'task' : 'chat'
          const key = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined
          const fingerprint = JSON.stringify([botId, mode, b.text, b.title ?? null])
          const prior = key ? idemRuns.get(key) : undefined
          if (prior) {
            if (prior.fingerprint !== fingerprint) return err(res, 409, 'api/idempotency-conflict', 'Idempotency-Key was already used with a different request payload')
            sent.push({ botId, text: String(b.text), mode, ...(b.title ? { title: String(b.title) } : {}), ...(b.wait ? { wait: Number(b.wait) } : {}), ...(key ? { idempotencyKey: key } : {}), replayed: true })
            return json(res, 200, prior.run)
          }
          const run = { runId: `run_${++counter}`, mode, status: Number(b.wait ?? 0) > 0 ? (opts.runStatus ?? 'completed') : 'running', createdAt: new Date().toISOString(), target: { id: botId } }
          runs.push(run)
          if (key) idemRuns.set(key, { fingerprint, run })
          sent.push({ botId, text: String(b.text), mode, ...(b.title ? { title: String(b.title) } : {}), ...(b.wait ? { wait: Number(b.wait) } : {}), ...(key ? { idempotencyKey: key } : {}), replayed: false })
          if (opts.sessionsDir && mode === 'chat') {
            const path = sessionPath(opts.sessionsDir, botId)
            if (!existsSync(path)) writeSession(opts.sessionsDir, botId, [[header(botId)]])
            appendBatch(path, [apiSent(900_000 + counter, String(b.text), run.runId)])
          }
          return json(res, run.status === 'completed' ? 200 : 202, run)
        }
        if (seg[1] === 'runs' && seg.length === 2 && method === 'GET') {
          const target = url.searchParams.get('targetId')
          return json(res, 200, { runs: runs.filter(r => !target || r.target.id === target).slice().reverse() })
        }
        if (seg[1] === 'runs' && seg[3] === 'cancel' && method === 'POST') {
          const run = runs.find(r => r.runId === seg[2])
          if (!run) return err(res, 404, 'run/not-found', 'no such run')
          run.status = 'stopped'
          cancelled.push(run.runId)
          return json(res, 200, run)
        }
        // 个人记忆：/v1/bots/:id/memory[/:entryId]
        if (seg[1] === 'bots' && seg[3] === 'memory') {
          const scope = scopeKey('bot', seg[2])
          if (method === 'GET') return json(res, 200, { entries: view(scope) })
          const f = writeFailure()
          if (f) return err(res, f.status, 'api/injected', 'injected failure')
          const b = await body(req)
          if (method === 'POST') {
            apply({ scope, op: 'add', text: String(b.text), ...(b.topic ? { topic: String(b.topic) } : {}) }, true)
            return json(res, 201, { entry: view(scope).at(-1), entries: view(scope) })
          }
          const target = list(scope).find(e => entryId(e.scope, e.topic, e.text) === seg[4])
          if (!target) return err(res, 404, 'memory/not-found', 'Memory entry not found')
          if (method === 'PATCH') {
            apply({ scope, op: 'replace', before: target.text, text: String(b.text), ...(target.topic ? { topic: target.topic } : {}) }, true)
            return json(res, 200, { entry: view(scope).find(e => e.text === b.text) ?? null })
          }
          if (method === 'DELETE') {
            apply({ scope, op: 'remove', text: target.text, ...(target.topic ? { topic: target.topic } : {}) }, true)
            return json(res, 200, { deleted: true, id: seg[4] })
          }
        }
        // 团队记忆：/v1/team/memory[/:entryId]
        if (seg[1] === 'team' && seg[2] === 'memory') {
          if (method === 'GET') return json(res, 200, { entries: view('team') })
          const f = writeFailure()
          if (f) return err(res, f.status, 'api/injected', 'injected failure')
          const b = await body(req)
          if (method === 'POST') {
            if (String(b.text ?? '').length > 2000) return err(res, 400, 'memory/too-long', 'text too long')
            apply({ scope: 'team', op: 'add', text: String(b.text), ...(b.topic ? { topic: String(b.topic) } : {}) }, true)
            return json(res, 201, { entry: view('team').find(e => e.text === b.text) ?? null, entries: view('team') })
          }
          const target = list('team').find(e => entryId(e.scope, e.topic, e.text) === seg[3])
          if (!target) return err(res, 404, 'memory/not-found', 'Memory entry not found')
          if (method === 'PATCH') {
            apply({ scope: 'team', op: 'replace', before: target.text, text: String(b.text), ...(target.topic ? { topic: target.topic } : {}) }, true)
            return json(res, 200, { entry: view('team').find(e => e.text === b.text) ?? null })
          }
          if (method === 'DELETE') {
            apply({ scope: 'team', op: 'remove', text: target.text, ...(target.topic ? { topic: target.topic } : {}) }, true)
            return json(res, 200, { deleted: true, id: seg[3] })
          }
        }
        err(res, 404, 'api/not-found', 'not found')
      } catch (error) {
        if (!res.headersSent) err(res, 500, 'api/internal', (error as Error).message)
        else res.end()
      }
    })()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port

  return {
    url: `http://127.0.0.1:${port}`,
    token,
    home: opts.home,
    sent,
    runs,
    cancelled,
    memory: botId => list(scopeKey('bot', botId)).map(e => ({ topic: e.topic, text: e.text })),
    teamMemory: () => list('team').map(e => ({ topic: e.topic, text: e.text })),
    humanWrite: w => apply(w, false),
    failMessages: (status, times = 1, retryAfterSec) => void messageFailures.push({ status, left: times, ...(retryAfterSec ? { retryAfter: retryAfterSec } : {}) }),
    failMemoryWrites: (status, times = 1) => void writeFailures.push({ status, left: times }),
    journalPath,
    renameBot: (id, name, role) => {
      const b = bots.find(x => x.id === id)
      if (b) Object.assign(b, { name }, role !== undefined ? { role } : {})
    },
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  }
}
