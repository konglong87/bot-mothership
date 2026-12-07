import { mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { MothershipClient } from '../client.ts'
import { HttpFailure } from '../client.ts'
import { atomicWriteFileSync } from '../home.ts'
import type { Log } from '../home.ts'
import { teamDir } from './config.ts'
import type { MemoryConfig } from './config.ts'
import { readMemoryState, sha, textFp, updateMemoryState } from './state.ts'
import type { MemoryState } from './state.ts'

/**
 * 团队记忆 母舰 → 本机：按游标增量拉 `/v1/memory/team`，一条一个 md 文件写进 `<home>/team-memory/`，另有 `INDEX.md`（只放标题）和 `proposals.md`（本机提议的结果）。
 * 不碰用户自己的 CLAUDE.md / AGENTS.md。
 */

const PAGE = 200
const INDEX_FILE = 'INDEX.md'
const PROPOSALS_FILE = 'proposals.md'
const RESERVED = new Set([INDEX_FILE, PROPOSALS_FILE])

interface TeamEntry {
  seq: number
  op: 'add' | 'replace' | 'remove'
  key: string
  topic?: string | null
  text?: string
  by?: string
  approvedBy?: string
  at?: string
  proposalId?: string
}

function parseEntry(raw: unknown): TeamEntry | null {
  const o = raw as Record<string, unknown> | null
  if (!o || typeof o !== 'object') return null
  if (typeof o.seq !== 'number' || typeof o.key !== 'string' || !o.key) return null
  if (o.op !== 'add' && o.op !== 'replace' && o.op !== 'remove') return null
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
  return { seq: o.seq, op: o.op, key: o.key, ...(typeof o.topic === 'string' && o.topic ? { topic: o.topic } : {}), ...(str(o.text) ? { text: str(o.text)! } : {}), ...(str(o.by) ? { by: str(o.by)! } : {}), ...(str(o.approvedBy) ? { approvedBy: str(o.approvedBy)! } : {}), ...(str(o.at) ? { at: str(o.at)! } : {}), ...(str(o.proposalId) ? { proposalId: str(o.proposalId)! } : {}) }
}

/** 母舰的 key 变成安全的文件名：只留 [A-Za-z0-9._-]；改过的再加一段指纹，免得两个 key 撞名。 */
export function entryFileName(key: string): string {
  const safe = key.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_').slice(0, 80)
  return `${safe === key && !RESERVED.has(`${safe}.md`) ? safe : `${safe}-${sha(key).slice(0, 8)}`}.md`
}

const frontmatterValue = (v: string): string => v.replace(/[\r\n]+/g, ' ').trim()

function renderEntry(e: TeamEntry): string {
  const head = ['---', `key: ${frontmatterValue(e.key)}`, `seq: ${e.seq}`]
  if (e.topic) head.push(`topic: ${frontmatterValue(e.topic)}`)
  if (e.by) head.push(`by: ${frontmatterValue(e.by)}`)
  if (e.approvedBy) head.push(`approvedBy: ${frontmatterValue(e.approvedBy)}`)
  if (e.at) head.push(`at: ${frontmatterValue(e.at)}`)
  head.push('---', '')
  return `${head.join('\n')}${e.text ?? ''}\n`
}

export interface LocalEntry {
  file: string
  key: string
  seq: number
  topic?: string
  text: string
}

export function parseEntryFile(file: string, content: string): LocalEntry | null {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(content)
  if (!m) return null
  const meta = new Map<string, string>()
  for (const line of m[1]!.split('\n')) {
    const i = line.indexOf(':')
    if (i > 0) meta.set(line.slice(0, i).trim(), line.slice(i + 1).trim())
  }
  const key = meta.get('key')
  if (!key) return null
  const topic = meta.get('topic')
  return { file, key, seq: Number(meta.get('seq') ?? 0) || 0, ...(topic ? { topic } : {}), text: m[2]!.replace(/\n$/, '') }
}

/** 读本机团队记忆目录里所有条目（坏文件跳过）。 */
export function readLocalEntries(home: string): LocalEntry[] {
  const dir = teamDir(home)
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const out: LocalEntry[] = []
  for (const name of names) {
    if (!name.endsWith('.md') || RESERVED.has(name)) continue
    try {
      const e = parseEntryFile(name, readFileSync(join(dir, name), 'utf8'))
      if (e) out.push(e)
    } catch {
      // 读不了就跳过
    }
  }
  return out.sort((a, b) => a.seq - b.seq || a.key.localeCompare(b.key))
}

/** 标题：正文第一行（去掉 markdown 记号），最多 50 字；有主题就加在前面。 */
export function entryTitle(e: { topic?: string; text: string }): string {
  const first = e.text.split('\n').map(l => l.replace(/^[\s>#*\-]+/, '').trim()).find(Boolean) ?? '（空）'
  const chars = Array.from(first.replace(/[[\]]/g, ' ').replace(/\s+/g, ' '))
  const title = chars.length > 50 ? `${chars.slice(0, 49).join('')}…` : chars.join('')
  return e.topic ? `【${e.topic.replace(/[[\]]/g, ' ')}】${title}` : title
}

function writeIndex(home: string, entries: LocalEntry[]): void {
  const lines = ['# 团队记忆目录', '', `共 ${entries.length} 条（只列标题；要用哪条就读它的文件，文件和本目录同级）。`, '']
  for (const e of entries) lines.push(`- [${entryTitle(e)}](${e.file})`)
  atomicWriteFileSync(join(teamDir(home), INDEX_FILE), `${lines.join('\n')}\n`, 0o600)
}

/**
 * 给 SessionStart hook 用：团队记忆目录的前 maxBytes 字节（默认 2 KB）。超出就在整行处截断，并说明还有多少条没列。没有团队记忆返回 ''。
 * home 传 ccHome()（Codex 包传它自己的目录）。
 */
export function teamMemoryIndex(home: string, maxBytes = 2048): string {
  let text: string
  try {
    text = readFileSync(join(teamDir(home), INDEX_FILE), 'utf8')
  } catch {
    return ''
  }
  if (Buffer.byteLength(text) <= maxBytes) return text
  const lines = text.split('\n')
  const items = lines.filter(l => l.startsWith('- ['))
  const footer = (shown: number): string => `\n… 还有 ${items.length - shown} 条没列出，完整目录见 ${join(teamDir(home), INDEX_FILE)}\n`
  const kept: string[] = []
  let shown = 0
  let bytes = Buffer.byteLength(footer(items.length))
  for (const line of lines) {
    const add = Buffer.byteLength(line) + 1
    if (bytes + add > maxBytes) break
    kept.push(line)
    bytes += add
    if (line.startsWith('- [')) shown += 1
  }
  if (shown === 0 && kept.length === 0) return Array.from(text).slice(0, Math.max(0, Math.floor(maxBytes / 3))).join('')
  return `${kept.join('\n')}${footer(shown)}`
}

export interface PullResult {
  applied: number
  removed: number
  cursor: number
}

/** 拉一轮：循环取页直到取完；每页写完文件就推进游标（中途断了下次接着来）。 */
export async function pullTeamMemory(o: { client: MothershipClient; config: MemoryConfig; log?: Log }): Promise<PullResult> {
  const home = o.config.home()
  const dir = teamDir(home)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  let state = readMemoryState()
  const result: PullResult = { applied: 0, removed: 0, cursor: state.cursor }
  for (;;) {
    const before = state.cursor
    const page = await o.client.teamMemory(state.cursor, PAGE)
    const entries = page.entries.map(parseEntry).filter((e): e is TeamEntry => e !== null).sort((a, b) => a.seq - b.seq)
    for (const e of entries) {
      const path = join(dir, entryFileName(e.key))
      if (e.op === 'remove') {
        try {
          unlinkSync(path)
          result.removed += 1
        } catch {
          // 本来就没有
        }
        continue
      }
      if (!e.text) continue
      atomicWriteFileSync(path, renderEntry(e), 0o600)
      result.applied += 1
    }
    const next = Math.max(page.next, entries.at(-1)?.seq ?? 0)
    state = await updateMemoryState(s => {
      for (const e of entries) {
        // 本机提议的条目被下发 = 已生效：按提议编号对上，没有就按正文指纹对
        if (e.op === 'remove' || !e.text) continue
        const fp = textFp(e.text)
        const id = e.proposalId && s.proposals[e.proposalId] ? e.proposalId : Object.keys(s.proposals).find(k => s.proposals[k]!.fp === fp && s.proposals[k]!.status === 'pending')
        if (id) s.proposals[id] = { ...s.proposals[id]!, status: 'applied', ...(e.approvedBy ? { decidedBy: e.approvedBy } : {}) }
      }
      s.cursor = Math.max(s.cursor, next)
    })
    result.cursor = state.cursor
    if (page.entries.length < PAGE || state.cursor <= before) break
  }
  writeIndex(home, readLocalEntries(home))
  if (result.applied + result.removed > 0) o.log?.({ ev: 'memory.team.pull', applied: result.applied, removed: result.removed, cursor: result.cursor })
  return result
}

// ---------------------------------------------------------------- 提议的结果

const STATUS_ZH: Record<string, string> = { pending: '待批准', applied: '已生效', rejected: '已拒绝' }
const PROPOSALS_KEEP = 100

/** 向母舰查待批准的提议结果，更新登记簿，再把 proposals.md 重写一遍。没有提议就什么都不做。 */
export async function refreshProposals(o: { client: MothershipClient; config: MemoryConfig; log?: Log }): Promise<void> {
  const state = readMemoryState()
  const ids = Object.entries(state.proposals).filter(([, r]) => r.status === 'pending').map(([id]) => id).slice(0, 50)
  if (ids.length > 0) {
    let got: unknown
    try {
      got = await o.client.teamMemoryProposals(ids)
    } catch (error) {
      if (!(error instanceof HttpFailure && (error.status === 404 || error.status === 403))) throw error
    }
    const list = (got as { proposals?: unknown } | undefined)?.proposals
    if (Array.isArray(list)) {
      await updateMemoryState(s => {
        for (const p of list as Array<Record<string, unknown>>) {
          const id = typeof p?.proposalId === 'string' ? p.proposalId : undefined
          const rec = id ? s.proposals[id] : undefined
          if (!id || !rec) continue
          if (p.status === 'applied' || p.status === 'rejected') {
            s.proposals[id] = { ...rec, status: p.status, ...(typeof p.reason === 'string' && p.reason ? { reason: p.reason } : {}), ...(typeof p.decidedBy === 'string' && p.decidedBy ? { decidedBy: p.decidedBy } : {}) }
          }
        }
      })
    }
  }
  writeProposalsFile(o.config.home(), readMemoryState())
}

export function writeProposalsFile(home: string, state: MemoryState): void {
  const recs = Object.entries(state.proposals)
  if (recs.length === 0) return
  const lines = ['# 本机提议的团队记忆和结果', '', '状态：待批准 = 等管理员；已生效 = 已进团队记忆；已拒绝 = 看理由，需要的话改好再提。', '']
  for (const [id, r] of recs.sort((a, b) => b[1].at.localeCompare(a[1].at)).slice(0, PROPOSALS_KEEP)) {
    const who = r.source === 'person' ? '人写' : '模型提议'
    const extra = [r.reason ? `理由：${r.reason}` : '', r.decidedBy ? `处理人：${r.decidedBy}` : ''].filter(Boolean).join('；')
    lines.push(`- **${STATUS_ZH[r.status] ?? r.status}** ${r.at.slice(0, 16).replace('T', ' ')} ${who} ${id}${r.topic ? ` 【${r.topic}】` : ''}：${r.text.replace(/\s+/g, ' ')}${extra ? `（${extra}）` : ''}`)
  }
  mkdirSync(teamDir(home), { recursive: true, mode: 0o700 })
  atomicWriteFileSync(join(teamDir(home), PROPOSALS_FILE), `${lines.join('\n')}\n`, 0o600)
}
