import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { JournalRow } from './types.ts'

/**
 * DS Bot 的记忆日志（公开的本机文件，见 DS Bot README「Data and backups」）：
 *   <ds-bot 数据目录>/memory/journal.jsonl                  所有非私有改动（所有 bot、群、团队混在一起）
 *   <ds-bot 数据目录>/memory/bots/<botId>/journal.jsonl     私有 bot 自己的那份
 * 每行 JSON：{time, id, op, scope, file, actor, actorName, before?, after?}，before/after 是条目的整行。
 * 我们只读，不写。按字节游标增量读：只吃到最后一个换行为止（最后一行可能是写了一半的）。
 */

/** 条目行是 `- 正文 [id: …; source: …; by: …; added: …]`：取出正文。 */
export const entryText = (line: string | undefined): string => (line ?? '').replace(/^\s*-\s*/, '').replace(/\s*\[[^\]]*\]\s*$/, '').trim()
/** 文件名取主题。没有主题的条目 DS Bot 写在 MEMORY.md（索引文件）里：这种返回 undefined，不能当成一个叫 MEMORY 的主题。 */
export const topicOf = (file: string | undefined): string | undefined => (!file || file === 'MEMORY.md' ? undefined : file.replace(/\.md$/, ''))

export function parseJournal(text: string): JournalRow[] {
  const rows: JournalRow[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const row = JSON.parse(line) as JournalRow
      if (row && typeof row === 'object' && typeof row.id === 'string' && typeof row.scope === 'string') rows.push(row)
    } catch {
      /* 坏行跳过 */
    }
  }
  return rows
}

export const sharedJournalPath = (dsHome: string): string => join(dsHome, 'memory', 'journal.jsonl')
export const privateJournalPath = (dsHome: string, dsBotId: string): string => join(dsHome, 'memory', 'bots', dsBotId, 'journal.jsonl')

export const journalSize = (path: string): number => {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}

export interface JournalChunk {
  rows: JournalRow[]
  /** 下次从这个字节开始读。 */
  next: number
  /** 读完时文件的大小；next < size 说明还有（没一次读完或最后一行没写完）。 */
  size: number
}

const CHUNK_BYTES = 4 * 1024 * 1024

export function readJournalSince(path: string, offset: number): JournalChunk {
  if (!existsSync(path)) return { rows: [], next: offset, size: 0 }
  const size = statSync(path).size
  let start = offset
  if (size < start) start = 0 // 文件变短：被轮转了，从头来（母体按行 id 去重，重复推送是对的）
  if (size === start) return { rows: [], next: start, size }
  const length = Math.min(size - start, CHUNK_BYTES)
  const buf = Buffer.alloc(length)
  const fd = openSync(path, 'r')
  try {
    readSync(fd, buf, 0, length, start)
  } finally {
    closeSync(fd)
  }
  const lastNewline = buf.lastIndexOf(0x0a)
  if (lastNewline < 0) return { rows: [], next: start, size } // 一整行都还没写完
  return { rows: parseJournal(buf.subarray(0, lastNewline + 1).toString('utf8')), next: start + lastNewline + 1, size }
}
