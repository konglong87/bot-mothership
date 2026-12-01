import type { DsBotClient } from './dsbot.ts'
import { entryText, privateJournalPath, readJournalSince, sharedJournalPath, topicOf } from './journal.ts'
import type { MothershipClient } from './mothership.ts'
import { fingerprint } from './store.ts'
import type { PluginStore } from './store.ts'
import type { JournalRow, Log } from './types.ts'

/**
 * 个人记忆（bot 自己的）：备份到母体，只有自己能取回，不共享。
 *   push    持有租约的实例把 journal 里 scope = bot:<自己> 的新增行推到 /v1/sync/journal（按字节游标增量；母体按行 id 去重）
 *   restore 新电脑上从母体取回，通过 DS Bot 本机 API 回放（条目格式和索引由 DS Bot 自己维护，不直接写它的文件）
 * 防回环：restore 回放写进 DS Bot 的记忆，journal 里会留下新行；回放前先登记指纹，push 扫到就跳过，不会再推回母体。
 */

const personalFp = (row: JournalRow): string => fingerprint('personal', row.op, entryText(row.op === 'remove' ? row.before : row.after))

export interface PushDeps {
  store: PluginStore
  /** 状态文件的键（本机 bot 的配置名）。 */
  stateKey: string
  /** DS Bot 内部 bot id（journal 里 scope = bot:<它>）。 */
  dsBotId: string
  dsHome: string
  mothership: MothershipClient
  getToken: () => string
  instance: string
  log?: Log
  batch?: number
}

export interface PushResult {
  read: number
  pushed: number
  accepted: number
  duplicates: number
  rejected: Array<{ id: string; reason: string }>
  echoesSkipped: number
}

export async function pushPersonal(d: PushDeps): Promise<PushResult> {
  const log = d.log ?? (() => {})
  const size = d.batch ?? 200
  const state = d.store.loadState(d.stateKey)
  const echoes = d.store.echoLoad(d.stateKey)
  const result: PushResult = { read: 0, pushed: 0, accepted: 0, duplicates: 0, rejected: [], echoesSkipped: 0 }
  const scope = `bot:${d.dsBotId}`
  for (const path of [sharedJournalPath(d.dsHome), privateJournalPath(d.dsHome, d.dsBotId)]) {
    for (;;) {
      const from = state.personalCursors[path] ?? 0
      const chunk = readJournalSince(path, from)
      const mine = chunk.rows.filter(r => r.scope === scope)
      result.read += mine.length
      const consumed: string[] = []
      const fresh = mine.filter(row => {
        const fp = personalFp(row)
        const left = echoes.get(fp) ?? 0
        if (left > 0) {
          echoes.set(fp, left - 1)
          consumed.push(fp)
          return false
        }
        return true
      })
      result.echoesSkipped += consumed.length
      for (let i = 0; i < fresh.length; i += size) {
        const body = await d.mothership.syncPush(d.getToken(), d.instance, fresh.slice(i, i + size))
        result.pushed += Math.min(size, fresh.length - i)
        result.accepted += body.accepted
        result.duplicates += body.duplicates
        result.rejected.push(...body.rejected)
      }
      state.personalCursors[path] = chunk.next
      d.store.saveState(d.stateKey, state)
      d.store.echoConsume(d.stateKey, consumed)
      if (chunk.next === from || chunk.next >= chunk.size) break // 没进展（最后一行没写完）或读完了
    }
  }
  if (result.pushed > 0 || result.rejected.length > 0) log({ ev: 'memory.personal.push', ...result, rejected: result.rejected.length })
  return result
}

// ---------------------------------------------------------------- restore

export interface ReplayStats {
  added: number
  replaced: number
  removed: number
  /** replace 找不到旧条目时按新增处理 */
  replacedAsAdd: number
  /** 本机已经有同样的条目（重复回放）/ remove 找不到 / move、archive 暂不回放 */
  skipped: number
}

/** 取回母体里这个 bot 的全部 journal 行（按序号）。 */
export async function fetchAll(mothership: MothershipClient, token: string): Promise<Array<JournalRow & { seq: number }>> {
  const rows: Array<JournalRow & { seq: number }> = []
  let since = 0
  for (;;) {
    const page = await mothership.syncFetch(token, since)
    if (page.rows.length === 0) return rows
    rows.push(...page.rows)
    since = page.last
  }
}

/**
 * 按顺序回放：add → POST，replace → 找到旧条目再 PATCH，remove → 找到再 DELETE。
 * 条目靠「正文 + 主题」对上（回放后 DS Bot 会重新生成条目 id 和时间）。
 * 只该回放到空的 bot 上：整段历史重放不是幂等的（先 add 再 replace 的条目，第二次回放会把旧版本又加回来），CLI 默认拒绝非空的目标。
 * 每次写之前登记防回环指纹。
 */
export async function replayRows(rows: JournalRow[], o: { ds: DsBotClient; botId: string; store?: PluginStore; stateKey?: string }): Promise<ReplayStats> {
  const stats: ReplayStats = { added: 0, replaced: 0, removed: 0, replacedAsAdd: 0, skipped: 0 }
  let entries = await o.ds.botMemory(o.botId)
  const find = (text: string, topic: string | undefined) => entries.find(e => e.text === text && (e.topic ?? '') === (topic ?? ''))
  const refresh = async () => {
    entries = await o.ds.botMemory(o.botId)
  }
  const echo = async <T>(row: JournalRow, write: () => Promise<T>): Promise<T> => {
    const fp = personalFp(row)
    o.store?.echoAdd(o.stateKey!, fp)
    try {
      return await write()
    } catch (error) {
      o.store?.echoUndo(o.stateKey!, fp)
      throw error
    }
  }
  for (const row of rows) {
    const topic = topicOf(row.file)
    const after = entryText(row.after)
    const before = entryText(row.before)
    if (row.op === 'add') {
      if (find(after, topic)) stats.skipped += 1
      else {
        await echo(row, () => o.ds.botMemoryAdd(o.botId, after, topic))
        stats.added += 1
        await refresh()
      }
    } else if (row.op === 'replace') {
      const old = find(before, topic)
      if (find(after, topic)) stats.skipped += 1
      else if (old) {
        await echo(row, () => o.ds.botMemoryEdit(o.botId, old.id, after))
        stats.replaced += 1
        await refresh()
      } else {
        await echo({ ...row, op: 'add' }, () => o.ds.botMemoryAdd(o.botId, after, topic))
        stats.replacedAsAdd += 1
        await refresh()
      }
    } else if (row.op === 'remove') {
      const old = find(before, topic)
      if (old) {
        await echo(row, () => o.ds.botMemoryDelete(o.botId, old.id))
        stats.removed += 1
        await refresh()
      } else stats.skipped += 1
    } else stats.skipped += 1
  }
  return stats
}
