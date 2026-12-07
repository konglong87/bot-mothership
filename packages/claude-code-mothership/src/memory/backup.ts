import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { MothershipClient } from '../client.ts'
import type { Log } from '../home.ts'
import type { BackupSource, MemoryConfig } from './config.ts'
import { redact } from './redact.ts'
import { readMemoryState, sha, updateMemoryState } from './state.ts'

/**
 * 个人记忆备份（默认关）和恢复。
 *  备份：扫配置里的记忆文件 → 本机脱敏 → 按内容指纹去重 → 切成 ≤ 8 KB 的行 → client.pushJournal（母舰按行 id 去重，只有这个 bot 自己能取回）。
 *  恢复：client.pullJournal 取回 → 重新拼成文件 → 只写空位置；同名文件已存在就另存 `.restored.md`，绝不覆盖。
 *  防回环：恢复写下的文件先登记指纹（state.memory.shas），下一轮备份扫到内容一样的就跳过。
 * 行格式（沿用母舰 journal 的行：id / op / scope / file / after，外加 kind 等字段）：
 *   { id: cc:<名字指纹>:<内容指纹>:<第几块>, op: 'add', scope: 'bot:<botId>', file: <备份里的名字>, actor: 'cc-memory', kind: 'cc-file', part, parts, sha, after: <这一块的正文> }
 */

const ACTOR = 'cc-memory'
const KIND = 'cc-file'
/** 母舰每行最多 8 KB（整行 JSON）。 */
const ROW_BYTES = 8 * 1024
const ROW_SLACK = 256

export interface ScannedFile {
  key: string
  path: string
}

function walk(root: string, rel: string, depth: number, maxDepth: number, out: Array<{ rel: string; path: string }>): void {
  let names: string[]
  try {
    names = readdirSync(join(root, rel))
  } catch {
    return
  }
  for (const name of names.sort()) {
    const r = rel ? `${rel}/${name}` : name
    const path = join(root, r)
    let st
    try {
      st = lstatSync(path) // 不跟符号链接：别把链出去的文件备份了
    } catch {
      continue
    }
    if (st.isSymbolicLink()) continue
    if (st.isDirectory()) {
      if (depth < maxDepth) walk(root, r, depth + 1, maxDepth, out)
    } else if (st.isFile()) out.push({ rel: r, path })
  }
}

/** 配置里的清单展开成具体文件（只有 .md）。 */
export function listBackupFiles(sources: BackupSource[]): ScannedFile[] {
  const out: ScannedFile[] = []
  for (const s of sources) {
    if (s.kind === 'file') {
      try {
        if (lstatSync(s.path).isFile()) out.push({ key: s.label, path: s.path })
      } catch {
        // 没有这个文件
      }
      continue
    }
    const found: Array<{ rel: string; path: string }> = []
    walk(s.path, '', 1, s.maxDepth ?? 4, found)
    for (const f of found) if (f.rel.endsWith('.md') && (!s.match || s.match(f.rel))) out.push({ key: `${s.label}/${f.rel}`, path: f.path })
  }
  return out
}

/** 把一段文字切成整行 JSON 不超过 8 KB 的块（按字符切，不会切开一个字）。 */
export function chunkText(text: string, headBytes: number): string[] {
  const budget = ROW_BYTES - headBytes - ROW_SLACK
  const chunks: string[] = []
  let cur = ''
  let used = 0
  for (const ch of text) {
    const code = ch.codePointAt(0)!
    const cost = code >= 0x20 && code < 0x7f && ch !== '"' && ch !== '\\' ? 1 : Buffer.byteLength(JSON.stringify(ch)) - 2
    if (used + cost > budget && cur) {
      chunks.push(cur)
      cur = ''
      used = 0
    }
    cur += ch
    used += cost
  }
  if (cur) chunks.push(cur)
  return chunks
}

export function buildRows(o: { botId: string; key: string; content: string; now: Date }): Array<Record<string, unknown>> {
  const contentSha = sha(o.content)
  const base = { time: o.now.toISOString(), op: 'add', scope: `bot:${o.botId}`, file: o.key, actor: ACTOR, kind: KIND, sha: contentSha }
  const head = Buffer.byteLength(JSON.stringify({ ...base, id: 'x'.repeat(60), part: 999, parts: 999, after: '' }))
  const chunks = chunkText(o.content, head)
  return chunks.map((after, i) => ({ id: `cc:${sha(o.key)}:${contentSha}:${i}`, ...base, part: i, parts: chunks.length, after }))
}

export interface BackupResult {
  /** 'off' = 备份没开，什么都没做。 */
  skipped?: 'off'
  scanned: number
  uploaded: number
  unchanged: number
  /** 超过大小上限、没传的文件名。 */
  tooLarge: string[]
  /** 母舰拒收的行（密钥形状等）。 */
  rejected: Array<{ id: string; reason: string }>
}

export async function backupOnce(o: { client: MothershipClient; config: MemoryConfig; log?: Log; now?: () => Date }): Promise<BackupResult> {
  const result: BackupResult = { scanned: 0, uploaded: 0, unchanged: 0, tooLarge: [], rejected: [] }
  if (!readMemoryState().backup) return { ...result, skipped: 'off' }
  const files = listBackupFiles(o.config.backupSources())
  result.scanned = files.length
  for (const f of files) {
    let raw: Buffer
    try {
      raw = readFileSync(f.path)
    } catch {
      continue
    }
    if (raw.length > o.config.maxFileBytes) {
      result.tooLarge.push(f.key)
      continue
    }
    const content = redact(raw.toString('utf8'))
    if (!content.trim()) continue
    const fp = sha(content)
    if (readMemoryState().shas[f.key] === fp) {
      result.unchanged += 1
      continue
    }
    const rows = buildRows({ botId: o.client.botId, key: f.key, content, now: (o.now ?? (() => new Date()))() })
    const body = (await o.client.pushJournal(rows)) as { rejected?: unknown } | undefined
    if (Array.isArray(body?.rejected)) result.rejected.push(...(body.rejected as Array<{ id: string; reason: string }>))
    await updateMemoryState(s => {
      s.shas[f.key] = fp // 被拒收的也记下：不然每 5 分钟重传一次；改了内容指纹就变，会重新传
    })
    result.uploaded += 1
  }
  if (result.tooLarge.length > 0) o.log?.({ ev: 'memory.backup.too-large', files: result.tooLarge, limit: o.config.maxFileBytes })
  if (result.rejected.length > 0) o.log?.({ ev: 'memory.backup.rejected', count: result.rejected.length, reasons: [...new Set(result.rejected.map(r => r.reason))] })
  if (result.uploaded > 0) o.log?.({ ev: 'memory.backup.push', uploaded: result.uploaded })
  return result
}

// ---------------------------------------------------------------- 恢复

export interface RestoreResult {
  /** 写到了原来的位置（那里本来是空的）。 */
  restored: string[]
  /** 原位置已有不同的文件：另存成 .restored.md。 */
  savedAsCopy: string[]
  /** 原位置已有一模一样的内容：不用写。 */
  same: string[]
  /** 备份里的名字不在这台电脑的配置清单里（或路径不安全）：没写。 */
  skipped: string[]
}

interface JournalFileRow {
  seq: number
  file: string
  part: number
  parts: number
  sha: string
  after: string
}

function asFileRow(raw: unknown): JournalFileRow | null {
  const r = raw as Record<string, unknown> | null
  if (!r || typeof r !== 'object' || r.kind !== KIND || r.actor !== ACTOR) return null
  if (typeof r.file !== 'string' || typeof r.after !== 'string' || typeof r.sha !== 'string') return null
  if (typeof r.part !== 'number' || typeof r.parts !== 'number' || typeof r.seq !== 'number') return null
  return { seq: r.seq, file: r.file, part: r.part, parts: r.parts, sha: r.sha, after: r.after }
}

/** 每个名字取「最新的、块齐全、指纹对得上」的那一版。 */
export function latestVersions(rawRows: unknown[]): Map<string, { content: string; sha: string }> {
  const sets = new Map<string, { key: string; sha: string; parts: Map<number, string>; total: number; seq: number }>()
  for (const raw of rawRows) {
    const r = asFileRow(raw)
    if (!r) continue
    const id = `${r.file}\n${r.sha}`
    const s = sets.get(id) ?? { key: r.file, sha: r.sha, parts: new Map(), total: r.parts, seq: 0 }
    s.parts.set(r.part, r.after)
    s.seq = Math.max(s.seq, r.seq)
    sets.set(id, s)
  }
  const best = new Map<string, { content: string; sha: string; seq: number }>()
  for (const s of sets.values()) {
    if (s.parts.size !== s.total) continue
    const content = Array.from({ length: s.total }, (_, i) => s.parts.get(i) ?? '').join('')
    if (sha(content) !== s.sha) continue // 拼出来对不上指纹：不要
    const cur = best.get(s.key)
    if (!cur || s.seq > cur.seq) best.set(s.key, { content, sha: s.sha, seq: s.seq })
  }
  return new Map([...best].map(([k, v]) => [k, { content: v.content, sha: v.sha }]))
}

/** 备份里的名字 → 这台电脑上的路径；不在清单里、带 .. 或绝对路径、不是 .md 都返回 null。 */
export function resolveRestorePath(key: string, sources: BackupSource[]): { path: string; label: string; rel: string } | null {
  for (const s of sources) {
    if (s.kind === 'file') {
      if (key === s.label) return { path: s.path, label: s.label, rel: '' }
      continue
    }
    if (!key.startsWith(`${s.label}/`)) continue
    const rel = key.slice(s.label.length + 1)
    const parts = rel.split('/')
    if (!rel || parts.some(p => !p || p === '.' || p === '..' || p.includes('\0') || p.includes('\\')) || !rel.endsWith('.md')) return null
    if (s.match && !s.match(rel)) return null
    return { path: join(s.path, ...parts), label: s.label, rel }
  }
  return null
}

const copyName = (path: string, n: number): string => path.replace(/\.md$/, '') + (n === 1 ? '.restored.md' : `.restored-${n}.md`)

export async function restoreMemory(o: { client: MothershipClient; config: MemoryConfig; log?: Log }): Promise<RestoreResult> {
  const rows: unknown[] = []
  let since = 0
  for (;;) {
    const page = (await o.client.pullJournal(since)) as { rows?: unknown[]; last?: number } | undefined
    if (!page || !Array.isArray(page.rows) || page.rows.length === 0) break
    rows.push(...page.rows)
    if (typeof page.last !== 'number' || page.last <= since) break
    since = page.last
  }
  const sources = o.config.backupSources()
  const result: RestoreResult = { restored: [], savedAsCopy: [], same: [], skipped: [] }
  for (const [key, v] of latestVersions(rows)) {
    const target = resolveRestorePath(key, sources)
    if (!target) {
      result.skipped.push(key)
      continue
    }
    let dest = target.path
    let destKey = key
    if (existsSync(dest)) {
      let existing = ''
      try {
        existing = readFileSync(dest, 'utf8')
      } catch {
        // 读不了就当作不一样，另存
      }
      if (existing === v.content) {
        result.same.push(key)
        continue
      }
      let n = 1
      while (existsSync(copyName(target.path, n))) {
        let other = ''
        try {
          other = readFileSync(copyName(target.path, n), 'utf8')
        } catch {
          // 同上
        }
        if (other === v.content) break
        n += 1
      }
      dest = copyName(target.path, n)
      destKey = key.replace(/\.md$/, '') + (n === 1 ? '.restored.md' : `.restored-${n}.md`)
      if (existsSync(dest)) {
        result.same.push(destKey)
        continue
      }
    }
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, v.content, { flag: 'wx', mode: 0o600 })
    await updateMemoryState(s => {
      s.shas[destKey] = sha(redact(v.content)) // 防回环：下一轮备份扫到它，内容一样就跳过
    })
    ;(dest === target.path ? result.restored : result.savedAsCopy).push(destKey)
  }
  o.log?.({ ev: 'memory.restore', restored: result.restored.length, copies: result.savedAsCopy.length, same: result.same.length, skipped: result.skipped.length })
  return result
}
