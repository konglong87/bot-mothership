import { z } from 'zod'
import type { Collab } from './collab/collab.ts'
import { MAX_CONTENT_BYTES } from './collab/artifacts.ts'
import { CollabError } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import type { BotRow } from './model.ts'
import type { MothershipStore } from './store/types.ts'

/**
 * 每日记忆快照：插件每天（默认 21:00）把 bot 的个人记忆整理成一份 Markdown 交上来，存成 memory 产物。
 *   project = memory，workItem = MEM-<bot id>，每天一份（同一天重复交，旧的标成 superseded，只留最新一份）；
 *   summary = 「2026-12-11 · 3 条」；manifest.visibility = private（默认）| team。
 * 读权限在 collab.ts 的 canReadMemory；memory 不进看板和工作项列表（admin-api.ts 的 boardCards 把它排除）。
 * 母舰不调模型：整理由 ds-bot 自己做，这里只收、存、按可见范围给人看。
 *
 * 接线（server.ts，由集成加）：
 *   PUT /v1/me/memory-snapshots/:date  → handleMemorySnapshotRequest
 *   GET / PATCH /v1/me/settings        → 带上 snapshot（splitSettingsPatch 把它从请求体里拿出来）
 */

export const MEMORY_PROJECT = 'memory'
export const memoryWorkItem = (botId: string): string => `MEM-${botId}`

export type SnapshotVisibility = 'private' | 'team'

export interface SnapshotSettings {
  enabled: boolean
  /** 每天几点交（HH:MM，插件所在电脑的本地时间）。 */
  at: string
  visibility: SnapshotVisibility
}

export const DEFAULT_SNAPSHOT_SETTINGS: SnapshotSettings = { enabled: true, at: '21:00', visibility: 'private' }

const SETTINGS_KEY = (botId: string) => `memory.snapshot.${botId}`
const DATE = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 86_400_000
/** 日期只收最近 7 天（到明天为止）；每个 bot 24 小时内最多交 20 次；快照只留最近 30 天。 */
const MAX_AGE_DAYS = 7
const MAX_PUTS_PER_DAY = 20
const KEEP_DAYS = 30

const bad = (message: string) => new CollabError('BAD_INPUT', message)

const PutSchema = z.object({
  markdown: z.string().refine(v => v.trim() !== '', '要给 markdown（快照正文，不能是空的）'),
  entries: z.number().int().min(0).max(1_000_000),
  visibility: z.enum(['private', 'team']).optional()
})

const SettingsPatchSchema = z
  .object({
    enabled: z.boolean(),
    at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'at 要写成 HH:MM（24 小时制，例如 21:00）'),
    visibility: z.enum(['private', 'team'])
  })
  .partial()
  .strict()

/** 是一个真实存在的日期（2026-02-30 不行）。 */
function validDate(date: string): boolean {
  if (!DATE.test(date)) return false
  const t = Date.parse(`${date}T00:00:00Z`)
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === date
}

export interface SnapshotInfo {
  date: string
  entries: number
  version: number
  ref: string
  visibility: SnapshotVisibility
  createdAt: string
}

export interface PutResult extends SnapshotInfo {
  replaced: boolean
}

const parseSummary = (summary: string | undefined): { date: string; entries: number } | undefined => {
  const m = /^(\d{4}-\d{2}-\d{2}) · (\d+) 条$/.exec(summary ?? '')
  return m ? { date: m[1]!, entries: Number(m[2]) } : undefined
}

export class MemorySnapshots {
  private readonly collab: Collab
  private readonly store: MothershipStore
  private readonly audit: MothershipAudit
  private readonly now: () => Date

  constructor(deps: { collab: Collab; store: MothershipStore; audit: MothershipAudit; now: () => Date }) {
    this.collab = deps.collab
    this.store = deps.store
    this.audit = deps.audit
    this.now = deps.now
  }

  // ---------- 设置（每个 bot 一份，存 system_settings，不用迁移） ----------

  async settings(botId: string): Promise<SnapshotSettings> {
    const row = await this.store.systemSettings.get(SETTINGS_KEY(botId))
    const parsed = SettingsPatchSchema.safeParse(row?.value ?? {})
    return { ...DEFAULT_SNAPSHOT_SETTINGS, ...(parsed.success ? parsed.data : {}) }
  }

  /** 只改给了的项（enabled / at / visibility）；别的键一律 BAD_INPUT。 */
  async patchSettings(botId: string, patch: unknown, ctx: Ctx): Promise<SnapshotSettings> {
    const parsed = SettingsPatchSchema.safeParse(patch)
    if (!parsed.success) throw bad(`snapshot 设置不合法：${parsed.error.issues.map(i => `${i.path.join('.') || '请求体'}：${i.message}`).join('；')}`)
    const before = await this.settings(botId)
    const after = { ...before, ...parsed.data }
    const changed = (Object.keys(after) as Array<keyof SnapshotSettings>).filter(k => after[k] !== before[k])
    if (changed.length > 0) {
      await this.store.systemSettings.put({ key: SETTINGS_KEY(botId), value: after, updatedAt: this.now().toISOString(), updatedBy: ctx.actor.id })
      void this.audit.append('memory.snapshot.settings', ctx, { bot: botId, fields: changed, enabled: after.enabled, at: after.at, visibility: after.visibility })
    }
    return after
  }

  // ---------- 交快照 ----------

  async put(bot: BotRow, date: string, input: unknown): Promise<PutResult> {
    if (!validDate(date)) throw bad('日期要写成 YYYY-MM-DD，而且是真实存在的日期')
    const nowMs = this.now().getTime()
    const dateMs = Date.parse(`${date}T00:00:00Z`)
    if (dateMs > nowMs + DAY_MS) throw bad('日期不能晚于明天')
    if (dateMs < Date.parse(`${new Date(nowMs).toISOString().slice(0, 10)}T00:00:00Z`) - MAX_AGE_DAYS * DAY_MS) throw bad(`日期只收最近 ${MAX_AGE_DAYS} 天的`)
    const parsed = PutSchema.safeParse(input)
    if (!parsed.success) throw bad(`请求体要是 { markdown, entries, visibility? }：${parsed.error.issues.map(i => `${i.path.join('.') || '请求体'}：${i.message}`).join('；')}`)
    const { markdown, entries } = parsed.data
    if ((await this.store.limits.hit(`memory.snapshot:${bot.id}`, DAY_MS, nowMs)) > MAX_PUTS_PER_DAY) throw new CollabError('RATE_LIMITED', `每个 bot 每天最多交 ${MAX_PUTS_PER_DAY} 次快照`)
    const visibility = parsed.data.visibility ?? (await this.settings(bot.id)).visibility
    const ctx: Ctx = { actor: { kind: 'bot', id: bot.id } }
    const workItem = memoryWorkItem(bot.id)
    const m = await this.collab.store.put(ctx, { project: MEMORY_PROJECT, workItem, type: 'memory', content: markdown, format: 'md', summary: `${date} · ${entries} 条`, visibility, memoryDate: date })
    const ref = `${workItem}/memory@v${m.version}`
    // 同一天只留最新一份：这一天以前交的都标成 superseded
    let replaced = false
    for (const old of await this.collab.store.list({ workItem, type: 'memory' })) {
      if (old.version >= m.version || old.status === 'superseded' || parseSummary(old.summary)?.date !== date) continue
      await this.collab.store.supersede(ctx, old, ref, `同一天（${date}）有了新的快照`)
      replaced = true
    }
    // 只留最近 30 天：日期更早的版本（包括被同一天新快照取代的）删掉
    const cutoff = new Date(nowMs - KEEP_DAYS * DAY_MS).toISOString().slice(0, 10)
    for (const old of await this.collab.store.list({ workItem, type: 'memory' })) {
      const d = parseSummary(old.summary)?.date
      if (d !== undefined && d < cutoff) await this.collab.store.pruneMemory(ctx, old, `超过 ${KEEP_DAYS} 天`)
    }
    void this.audit.append('memory.snapshot.put', ctx, { bot: bot.id, date, entries, visibility, ref, bytes: Buffer.byteLength(markdown, 'utf8'), replaced })
    return { date, entries, version: m.version, ref, visibility, createdAt: m.createdAt, replaced }
  }

  /** 这个 bot 每天最新的一份（新的在前）。只有元数据，没有正文；谁能看到由调用方按读权限筛。 */
  async list(botId: string): Promise<SnapshotInfo[]> {
    const out: SnapshotInfo[] = []
    for (const m of await this.collab.store.list({ workItem: memoryWorkItem(botId), type: 'memory' })) {
      const s = parseSummary(m.summary)
      if (m.status === 'superseded' || !s) continue
      out.push({ date: s.date, entries: s.entries, version: m.version, ref: `${m.workItem}/memory@v${m.version}`, visibility: m.visibility ?? 'private', createdAt: m.createdAt })
    }
    return out.sort((a, b) => b.date.localeCompare(a.date))
  }
}

// ---------- HTTP 处理（server.ts 接线：只要把 /v1/me/memory-snapshots/* 交给它） ----------

export interface SnapshotRouteRequest {
  method: string
  path: string
  bot: BotRow
  body: unknown
}

const ROUTE = /^\/v1\/me\/memory-snapshots\/([^/]+)$/

/** 不是这个路径返回 undefined（让别的路由接着处理）。错误都折成 { status, body }，不抛。 */
export async function handleMemorySnapshotRequest(deps: { snapshots: MemorySnapshots }, req: SnapshotRouteRequest): Promise<{ status: number; body: Record<string, unknown> } | undefined> {
  const m = ROUTE.exec(req.path)
  if (!m) return undefined
  if (req.method !== 'PUT') return { status: 405, body: { error: 'method_not_allowed', allow: 'PUT' } }
  try {
    let date: string
    try {
      date = decodeURIComponent(m[1]!)
    } catch {
      return { status: 400, body: { error: 'bad_request', code: 'BAD_INPUT', message: '日期要写成 YYYY-MM-DD' } }
    }
    const r = await deps.snapshots.put(req.bot, date, req.body)
    return { status: 200, body: { ok: true, ...r } }
  } catch (error) {
    if (!(error instanceof CollabError)) throw error
    if (error.code === 'RATE_LIMITED') return { status: 429, body: { error: 'rate_limited', code: error.code, message: error.message } }
    if (error.code === 'CONTENT_TOO_LARGE') return { status: 413, body: { error: 'payload_too_large', code: error.code, message: `快照正文最多 ${MAX_CONTENT_BYTES / 1024} KB` } }
    return { status: 400, body: { error: 'bad_request', code: error.code, message: error.message } }
  }
}

/** PATCH /v1/me/settings 的请求体里可能带 snapshot：拿出来单独处理，剩下的交给原来的设置处理（它不认识 snapshot）。 */
export function splitSettingsPatch(body: unknown): { snapshot?: unknown; rest: unknown } {
  if (body === null || typeof body !== 'object' || Array.isArray(body) || !('snapshot' in body)) return { rest: body }
  const { snapshot, ...rest } = body as Record<string, unknown>
  return { snapshot, rest }
}

