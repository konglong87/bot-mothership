import { CollabError } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import type { BotRow, PromptFilter, PromptRecord } from './model.ts'
import type { MothershipStore } from './store/types.ts'

/**
 * 提示词记录：成员亲手对自己 bot 打的字（不含 AI 的回答、不含工具输出），由成员电脑上的插件脱敏、截断后上传，
 * 用来做每周总结。只有管理员能在后台看（看正文要写理由、每次写审计，审计里没有正文）；成员自己的插件页不显示上传过的内容（只有开关）。
 *
 * 管理员在后台「设置 → 提示词记录」能改两项：团队总开关（默认开，关了上传一律 403 prompt_log_disabled，已有的记录照旧保留到期限）和保留天数
 * （默认 90，到期自动删）。改动存在数据库（system_settings，键 promptLog，只存改过的），马上生效。
 */

export const PROMPT_SETTING_KEY = 'promptLog'
export const DEFAULT_RETENTION_DAYS = 90
export const MIN_RETENTION_DAYS = 1
export const MAX_RETENTION_DAYS = 3650
/** 每条正文最多这么多字（插件已经截断一次，这里再截一次）。 */
export const MAX_PROMPT_CHARS = 2000
/** 一次上传最多几条。 */
export const MAX_PROMPTS_PER_PUSH = 200
export const DEFAULT_MINE_LIMIT = 20
export const MAX_MINE_LIMIT = 100
const MAX_ADMIN_LIMIT = 200
const DEFAULT_ADMIN_LIMIT = 50
/** 清理最多每小时做一次。 */
const PURGE_EVERY_MS = 3_600_000
const DAY_MS = 86_400_000
const CONVERSATION_RE = /^[A-Za-z0-9._:@#-]{1,200}$/

export interface AppendResult {
  accepted: number
  duplicates: number
  /** 这一批里被拒的条数（正文是空的、seq 或时间不对、早于保留期）。 */
  rejected: number
}

const bad = (message: string) => new CollabError('BAD_INPUT', message)

const isoOrNull = (v: unknown): string | null => {
  if (typeof v !== 'string' || v.length > 40) return null
  const ms = Date.parse(v)
  return Number.isNaN(ms) ? null : new Date(ms).toISOString()
}

export interface PromptSettingsView {
  settings: Array<
    | { key: 'enabled'; label: string; type: 'boolean'; value: boolean; default: boolean; overridden: boolean }
    | { key: 'retentionDays'; label: string; type: 'number'; unit: string; min: number; max: number; value: number; default: number; overridden: boolean }
  >
  updatedAt: string | null
  updatedBy: string | null
}

type Overrides = { enabled?: boolean; retentionDays?: number }
const KEYS = ['enabled', 'retentionDays'] as const

/** 管理员后台列表 / 查看共用的筛选条件：owner（人的编号）、since（含）、until（不含）、limit（默认 50，最多 200）、offset。 */
export function parseAdminFilter(src: { get: (key: string) => string | null | undefined } | Record<string, unknown>): PromptFilter & { next?: never } {
  const read = (key: string): unknown => (typeof (src as { get?: unknown }).get === 'function' ? ((src as { get: (k: string) => string | null | undefined }).get(key) ?? undefined) : (src as Record<string, unknown>)[key])
  const f: PromptFilter = { limit: DEFAULT_ADMIN_LIMIT }
  const owner = read('owner')
  if (owner !== undefined && owner !== null && owner !== '') {
    if (typeof owner !== 'string' || owner.length > 100) throw bad('owner 要是人的编号')
    f.owner = owner
  }
  for (const key of ['since', 'until'] as const) {
    const v = read(key)
    if (v === undefined || v === null || v === '') continue
    const t = isoOrNull(v)
    if (!t) throw bad(`${key} 要是时间（ISO 格式，例如 2026-12-01T00:00:00Z）`)
    f[key] = t
  }
  const int = (key: string, min: number, max: number): number | undefined => {
    const v = read(key)
    if (v === undefined || v === null || v === '') return undefined
    const n = typeof v === 'number' ? v : /^\d+$/.test(String(v)) ? Number(v) : Number.NaN
    if (!Number.isInteger(n) || n < min || n > max) throw bad(`${key} 要是 ${min}～${max} 的整数`)
    return n
  }
  const limit = int('limit', 1, MAX_ADMIN_LIMIT)
  if (limit !== undefined) f.limit = limit
  const offset = int('offset', 0, 1_000_000)
  if (offset !== undefined) f.offset = offset
  const id = int('id', 1, Number.MAX_SAFE_INTEGER)
  if (id !== undefined) f.id = id
  const q = read('q')
  if (q !== undefined && q !== null && q !== '') {
    if (typeof q !== 'string' || [...q].length > 100) throw bad('关键词最多 100 个字')
    f.q = q
  }
  return f
}

export class PromptLog {
  private readonly store: MothershipStore
  private readonly audit: MothershipAudit
  private readonly now: () => Date
  private overrides: Overrides = {}
  private updatedAt: string | null = null
  private updatedBy: string | null = null
  private lastPurgeAt = Number.NEGATIVE_INFINITY

  constructor(store: MothershipStore, audit: MothershipAudit, now: () => Date) {
    this.store = store
    this.audit = audit
    this.now = now
  }

  // ---------- 设置 ----------

  /** 启动时调用：读库里改过的设置（不认识的键、不合法的值忽略）。 */
  async load(): Promise<void> {
    const row = await this.store.systemSettings.get(PROMPT_SETTING_KEY)
    this.overrides = {}
    const v = (row?.value ?? {}) as Record<string, unknown>
    if (typeof v.enabled === 'boolean') this.overrides.enabled = v.enabled
    if (Number.isInteger(v.retentionDays) && (v.retentionDays as number) >= MIN_RETENTION_DAYS && (v.retentionDays as number) <= MAX_RETENTION_DAYS) this.overrides.retentionDays = v.retentionDays as number
    this.updatedAt = row?.updatedAt ?? null
    this.updatedBy = row?.updatedBy ?? null
  }

  enabled(): boolean {
    return this.overrides.enabled ?? true
  }

  retentionDays(): number {
    return this.overrides.retentionDays ?? DEFAULT_RETENTION_DAYS
  }

  view(): PromptSettingsView {
    return {
      settings: [
        { key: 'enabled', label: '收集成员的提示词（团队总开关）', type: 'boolean', value: this.enabled(), default: true, overridden: this.overrides.enabled !== undefined },
        { key: 'retentionDays', label: '提示词保留天数', type: 'number', unit: '天', min: MIN_RETENTION_DAYS, max: MAX_RETENTION_DAYS, value: this.retentionDays(), default: DEFAULT_RETENTION_DAYS, overridden: this.overrides.retentionDays !== undefined }
      ],
      updatedAt: this.updatedAt,
      updatedBy: this.updatedBy
    }
  }

  /** 改一批：布尔 / 整数 = 设成这个值（和默认值一样就等于恢复默认）；null = 恢复默认。一次要么全改要么全不改。 */
  async update(admin: string, patch: unknown, reason: string | undefined, ctx: Ctx): Promise<PromptSettingsView & { changed: string[] }> {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw bad('values 要是对象：{ "enabled": false, "retentionDays": 30 }（null = 恢复默认）')
    const entries = Object.entries(patch as Record<string, unknown>)
    if (entries.length === 0) throw bad('没有要改的项')
    const next: Overrides = { ...this.overrides }
    for (const [key, raw] of entries) {
      if (!(KEYS as readonly string[]).includes(key)) throw bad(`不认识的设置项：${key}`)
      if (raw === null) {
        delete next[key as keyof Overrides]
      } else if (key === 'enabled') {
        if (typeof raw !== 'boolean') throw bad('enabled 要是 true 或 false')
        if (raw === true) delete next.enabled
        else next.enabled = false
      } else {
        if (typeof raw !== 'number' || !Number.isInteger(raw)) throw bad(`保留天数要是整数（${MIN_RETENTION_DAYS}～${MAX_RETENTION_DAYS} 天），收到：${JSON.stringify(raw)}`)
        if (raw < MIN_RETENTION_DAYS || raw > MAX_RETENTION_DAYS) throw bad(`保留天数要在 ${MIN_RETENTION_DAYS}～${MAX_RETENTION_DAYS} 天之间，收到：${raw}`)
        if (raw === DEFAULT_RETENTION_DAYS) delete next.retentionDays
        else next.retentionDays = raw
      }
    }
    return this.commit(admin, next, reason, ctx, entries.map(([k]) => k))
  }

  /** 恢复默认：不给 keys = 全部。 */
  async reset(admin: string, keys: string[] | undefined, reason: string | undefined, ctx: Ctx): Promise<PromptSettingsView & { changed: string[] }> {
    const list = keys ?? [...KEYS]
    for (const k of list) if (!(KEYS as readonly string[]).includes(k)) throw bad(`不认识的设置项：${k}`)
    const next: Overrides = { ...this.overrides }
    for (const k of list) delete next[k as keyof Overrides]
    return this.commit(admin, next, reason, ctx, list)
  }

  private async commit(admin: string, next: Overrides, reason: string | undefined, ctx: Ctx, touched: string[]) {
    const effective = (o: Overrides) => ({ enabled: o.enabled ?? true, retentionDays: o.retentionDays ?? DEFAULT_RETENTION_DAYS })
    const before = effective(this.overrides)
    const after = effective(next)
    const changed = [...new Set(touched)].filter(k => before[k as keyof typeof before] !== after[k as keyof typeof after])
    if (changed.length === 0) return { ...this.view(), changed }
    const at = this.now().toISOString()
    const empty = Object.keys(next).length === 0
    await this.store.transaction(async tx => {
      if (empty) await tx.systemSettings.delete(PROMPT_SETTING_KEY)
      else await tx.systemSettings.put({ key: PROMPT_SETTING_KEY, value: next, updatedAt: at, updatedBy: admin })
    })
    this.overrides = next
    this.updatedAt = empty ? null : at
    this.updatedBy = empty ? null : admin
    void this.audit.append('admin.settings.updated', ctx, { admin, section: 'prompt-log', before: Object.fromEntries(changed.map(k => [k, before[k as keyof typeof before]])), after: Object.fromEntries(changed.map(k => [k, after[k as keyof typeof after]])), ...(reason ? { reason } : {}) })
    return { ...this.view(), changed }
  }

  // ---------- 成员的 bot 上传 / 看自己的 ----------

  /**
   * 追加一批（插件调）。团队总开关关着 → PROMPT_LOG_DISABLED（403）。
   * 每条：seq 非负整数、at 是时间、正文非空；正文截断到 2000 字；早于保留期的不收（收了也马上会被清掉）。坏的条目算 rejected，不影响别的。
   * （bot, 对话, seq）重复算 duplicates，不覆盖，所以插件可以放心重试。审计只记条数，不带正文。
   */
  async append(bot: BotRow, body: unknown, ctx: Ctx, instance: string): Promise<AppendResult> {
    if (!this.enabled()) throw new CollabError('PROMPT_LOG_DISABLED', '管理员关闭了提示词记录（团队总开关），母舰不收这类上传')
    const b = body as { conversation?: unknown; items?: unknown } | null
    if (!b || typeof b !== 'object') throw bad('请求体要是对象：{ conversation, items: [{ seq, at, text }] }')
    if (typeof b.conversation !== 'string' || !CONVERSATION_RE.test(b.conversation)) throw bad('conversation 要是对话编号（1～200 个字母数字或 . _ : @ # -）')
    if (!Array.isArray(b.items) || b.items.length > MAX_PROMPTS_PER_PUSH) throw bad(`items 要是数组，一次最多 ${MAX_PROMPTS_PER_PUSH} 条`)
    const nowDate = this.now()
    const receivedAt = nowDate.toISOString()
    const oldest = new Date(nowDate.getTime() - this.retentionDays() * DAY_MS).toISOString()
    const result: AppendResult = { accepted: 0, duplicates: 0, rejected: 0 }
    await this.store.transaction(async tx => {
      for (const raw of b.items as unknown[]) {
        const item = raw as { seq?: unknown; at?: unknown; text?: unknown } | null
        const at = item ? isoOrNull(item.at) : null
        const text = item && typeof item.text === 'string' ? [...item.text.trim()].slice(0, MAX_PROMPT_CHARS).join('') : ''
        if (!item || typeof item.seq !== 'number' || !Number.isSafeInteger(item.seq) || item.seq < 0 || !at || !text || at < oldest) {
          result.rejected += 1
          continue
        }
        const inserted = await tx.prompts.insert({ botId: bot.id, owner: bot.owner, conversation: b.conversation as string, seq: item.seq, at: at > receivedAt ? receivedAt : at, receivedAt, text })
        if (inserted) result.accepted += 1
        else result.duplicates += 1
      }
    })
    void this.audit.append('prompts.append', ctx, { instance, conversation: b.conversation, ...result })
    return result
  }

  /** 成员看自己最近被上传了什么：只有这个 bot 的，新的在前。 */
  async mine(botId: string, limit: number): Promise<Array<{ conversation: string; seq: number; at: string; text: string }>> {
    return (await this.store.prompts.recentByBot(botId, limit)).map(r => ({ conversation: r.conversation, seq: r.seq, at: r.at, text: r.text }))
  }

  // ---------- 管理员 ----------

  /** 后台列表：只有元数据（没有正文，只有字数）；people 是这段时间里每个人的条数（不受 owner 筛选影响，页面上的「按人」下拉要用）。 */
  async adminList(filter: PromptFilter): Promise<{ rows: Array<Omit<PromptRecord, 'text' | 'receivedAt'> & { chars: number }>; people: Array<{ owner: string; count: number; lastAt: string }>; next: number | null }> {
    const { rows, next } = await this.page(filter)
    const range = { ...(filter.since ? { since: filter.since } : {}), ...(filter.until ? { until: filter.until } : {}) }
    return {
      rows: rows.map(({ text, receivedAt: _r, ...meta }) => ({ ...meta, chars: [...text].length })),
      people: await this.store.prompts.countByOwner(range),
      next
    }
  }

  /** 后台看正文：调用方先要求理由、查完写审计。 */
  async adminView(filter: PromptFilter): Promise<{ rows: Array<PromptRecord & { chars: number }>; next: number | null }> {
    const { rows, next } = await this.page(filter)
    return { rows: rows.map(r => ({ ...r, chars: [...r.text].length })), next }
  }

  private async page(filter: PromptFilter): Promise<{ rows: PromptRecord[]; next: number | null }> {
    const found = await this.store.prompts.search({ ...filter, limit: filter.limit + 1 })
    const rows = found.slice(0, filter.limit)
    return { rows, next: found.length > filter.limit ? (filter.offset ?? 0) + filter.limit : null }
  }

  // ---------- 定时清理 ----------

  /** 删掉早于保留期的，返回删了几条；删到了才写审计（只记条数）。 */
  async purge(): Promise<number> {
    const before = new Date(this.now().getTime() - this.retentionDays() * DAY_MS).toISOString()
    const deleted = await this.store.prompts.purgeBefore(before)
    if (deleted > 0) void this.audit.append('prompts.purged', { actor: { kind: 'bot', id: 'mothership' } }, { deleted, retentionDays: this.retentionDays(), before })
    return deleted
  }

  /** 后台定时调用：最多每小时清一次（按注入的时钟）。 */
  async maintain(): Promise<void> {
    const t = this.now().getTime()
    if (t - this.lastPurgeAt < PURGE_EVERY_MS) return
    this.lastPurgeAt = t
    await this.purge()
  }
}
