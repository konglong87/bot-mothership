import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { isMain } from './collab/is-main.ts'
import type { JournalRow } from './journal-store.ts'

/**
 * 记忆同步（单向）：DS Bot 的记忆是本机 Markdown 文件，另有 memory/journal.jsonl 记录每次改动前后的整行。
 * push：把 journal 里属于这个 bot 自己的新行推给母体（母体按收到顺序存进 SQLite）。
 * restore：从母体按顺序取回，通过 DS Bot 自己的本机 API（POST/PATCH/DELETE /v1/bots/:id/memory）回放到另一个 bot，
 *          这样条目格式、索引（MEMORY.md 的 [[topic]]）都由 DS Bot 自己维护，不直接写它的文件。
 * 推送只有持有租约的实例才能做（同一个 bot 同一时间一个写入方）。
 */

/** 解析 journal.jsonl；最后一行可能是写了一半的（DS Bot 自己也会处理这种情况），解析不了的行跳过。 */
export function parseJournal(text: string): JournalRow[] {
  const rows: JournalRow[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const row = JSON.parse(line) as JournalRow
      if (row && typeof row === 'object' && typeof row.id === 'string') rows.push(row)
    } catch {
      /* 写了一半的行 */
    }
  }
  return rows
}

/** 条目行是 `- 正文 [id: …; source: …; by: …; added: …]`：取出正文。 */
export const entryText = (line: string | undefined): string => (line ?? '').replace(/^\s*-\s*/, '').replace(/\s*\[[^\]]*\]\s*$/, '').trim()
export const topicOf = (file: string | undefined): string => (file ?? 'misc.md').replace(/\.md$/, '')

export interface PushOptions {
  mothershipUrl: string
  token: string
  instance: string
  /** DS Bot 的 journal.jsonl（共享的那份；私有 bot 另有自己目录下的一份，可以传多个）。 */
  journalPaths: string[]
  /** 只同步这个 DS Bot bot 自己的记忆（scope = bot:<id>）。 */
  dsBotId: string
  /** 记住推到哪一行了，下次只推新的。不给就每次从头推（母体按 row id 去重，所以也是对的）。 */
  statePath?: string
  batch?: number
  fetch?: typeof fetch
}

export interface PushResult {
  read: number
  pushed: number
  accepted: number
  duplicates: number
  rejected: Array<{ id: string; reason: string }>
}

const headers = (token: string, instance?: string) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(instance ? { 'x-bot-instance': instance } : {}) })

export async function pushJournal(o: PushOptions): Promise<PushResult> {
  const doFetch = o.fetch ?? fetch
  const lease = await doFetch(`${o.mothershipUrl}/v1/lease`, { method: 'POST', headers: headers(o.token, o.instance), body: '{}' })
  if (!lease.ok) throw new Error(`拿不到租约（HTTP ${lease.status}）：${await lease.text()}`)

  const rows = o.journalPaths.flatMap(p => {
    try {
      return parseJournal(readFileSync(p, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }).filter(r => r.scope === `bot:${o.dsBotId}`)
  let after = -1
  if (o.statePath) {
    try {
      const last = (JSON.parse(readFileSync(o.statePath, 'utf8')) as { lastRowId?: string }).lastRowId
      after = rows.findIndex(r => r.id === last)
    } catch {
      /* 第一次 */
    }
  }
  const fresh = rows.slice(after + 1)
  const result: PushResult = { read: rows.length, pushed: fresh.length, accepted: 0, duplicates: 0, rejected: [] }
  const size = o.batch ?? 200
  for (let i = 0; i < fresh.length; i += size) {
    const res = await doFetch(`${o.mothershipUrl}/v1/sync/journal`, { method: 'POST', headers: headers(o.token, o.instance), body: JSON.stringify({ rows: fresh.slice(i, i + size) }) })
    if (!res.ok) throw new Error(`推送失败（HTTP ${res.status}）：${await res.text()}`)
    const body = (await res.json()) as { accepted: number; duplicates: number; rejected: Array<{ id: string; reason: string }> }
    result.accepted += body.accepted
    result.duplicates += body.duplicates
    result.rejected.push(...body.rejected)
    if (o.statePath) writeFileSync(o.statePath, `${JSON.stringify({ lastRowId: fresh[Math.min(i + size, fresh.length) - 1]!.id })}\n`, { mode: 0o600 })
  }
  return result
}

export async function fetchJournal(o: { mothershipUrl: string; token: string; since?: number; fetch?: typeof fetch }): Promise<Array<JournalRow & { seq: number }>> {
  const doFetch = o.fetch ?? fetch
  const rows: Array<JournalRow & { seq: number }> = []
  let since = o.since ?? 0
  for (;;) {
    const res = await doFetch(`${o.mothershipUrl}/v1/sync/journal?since=${since}`, { headers: headers(o.token) })
    if (!res.ok) throw new Error(`取回失败（HTTP ${res.status}）：${await res.text()}`)
    const page = (await res.json()) as { rows: Array<JournalRow & { seq: number }>; last: number }
    rows.push(...page.rows)
    if (page.rows.length === 0) return rows
    since = page.last
  }
}

export interface ReplayTarget {
  dsApiUrl: string
  /** 要带 memory:write（和 read）权限。 */
  dsToken: string
  botId: string
  fetch?: typeof fetch
}

export interface ReplayStats {
  added: number
  replaced: number
  removed: number
  /** replace 找不到旧条目时按新增处理 */
  replacedAsAdd: number
  /** remove 找不到旧条目 / move 等暂不回放的操作 */
  skipped: number
}

/** 按顺序回放：add → POST，replace → 找到旧条目再 PATCH，remove → 找到再 DELETE。条目靠「正文 + 主题」对上（回放后 DS Bot 会重新生成条目 id 和时间）。 */
export async function replayRows(rows: JournalRow[], target: ReplayTarget): Promise<ReplayStats> {
  const doFetch = target.fetch ?? fetch
  const base = `${target.dsApiUrl}/v1/bots/${encodeURIComponent(target.botId)}/memory`
  const h = headers(target.dsToken)
  const call = async (method: string, url: string, body?: unknown): Promise<any> => {
    const res = await doFetch(url, { method, headers: h, ...(body ? { body: JSON.stringify(body) } : {}) })
    if (!res.ok) throw new Error(`${method} ${url} → HTTP ${res.status}：${await res.text()}`)
    return res.json()
  }
  const find = async (text: string, topic: string): Promise<string | undefined> => {
    const { entries } = (await call('GET', `${base}?scope=own`)) as { entries: Array<{ id: string; topic?: string; text: string }> }
    return entries.find(e => e.text === text && (e.topic ?? '') === topic)?.id
  }
  const stats: ReplayStats = { added: 0, replaced: 0, removed: 0, replacedAsAdd: 0, skipped: 0 }
  for (const row of rows) {
    const topic = topicOf(row.file)
    if (row.op === 'add') {
      await call('POST', base, { text: entryText(row.after), topic, scope: 'own' })
      stats.added += 1
    } else if (row.op === 'replace') {
      const id = await find(entryText(row.before), topic)
      if (id) {
        await call('PATCH', `${base}/${id}`, { text: entryText(row.after), scope: 'own' })
        stats.replaced += 1
      } else {
        await call('POST', base, { text: entryText(row.after), topic, scope: 'own' })
        stats.replacedAsAdd += 1
      }
    } else if (row.op === 'remove') {
      const id = await find(entryText(row.before), topic)
      if (id) {
        await call('DELETE', `${base}/${id}`)
        stats.removed += 1
      } else stats.skipped += 1
    } else stats.skipped += 1
  }
  return stats
}

if (isMain(import.meta.url)) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      mothership: { type: 'string' },
      'token-file': { type: 'string' },
      instance: { type: 'string' },
      journal: { type: 'string', multiple: true },
      'ds-bot-id': { type: 'string' },
      state: { type: 'string' },
      'ds-api': { type: 'string' },
      'ds-token-file': { type: 'string' },
      'target-bot': { type: 'string' }
    }
  })
  const need = (v: string | undefined, name: string): string => {
    if (!v) {
      console.error(`缺少参数 --${name}`)
      process.exit(2)
    }
    return v
  }
  const token = readFileSync(need(values['token-file'], 'token-file'), 'utf8').trim()
  const mothershipUrl = need(values.mothership, 'mothership')
  const cmd = positionals[0]
  if (cmd === 'push') {
    const result = await pushJournal({ mothershipUrl, token, instance: need(values.instance, 'instance'), journalPaths: values.journal ?? [], dsBotId: need(values['ds-bot-id'], 'ds-bot-id'), ...(values.state ? { statePath: values.state } : {}) })
    console.log(JSON.stringify(result))
  } else if (cmd === 'restore') {
    const rows = await fetchJournal({ mothershipUrl, token })
    const dsToken = readFileSync(need(values['ds-token-file'], 'ds-token-file'), 'utf8').trim()
    console.log(JSON.stringify({ fetched: rows.length, ...(await replayRows(rows, { dsApiUrl: need(values['ds-api'], 'ds-api'), dsToken, botId: need(values['target-bot'], 'target-bot') })) }))
  } else {
    console.error('用法：sync.ts push|restore ...（见文件头注释）')
    process.exit(2)
  }
}
