import { CollabError } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import type { BotRow, PromptFilter, PromptRecord, PromptRole, PromptSegmentRow, PromptSessionRow } from './model.ts'
import type { MothershipStore } from './store/types.ts'

/**
 * 会话日志：成员亲手对自己 bot 打的字（role = user），加上 AI 对这些话的最终回复文字（role = assistant，精简版：不含思考过程、不含工具的输入输出，
 * 只有一行工具名），由成员电脑上的插件脱敏、截断后上传，用来做每周总结和按会话查问题。母舰不再做第二遍脱敏。
 * 只有管理员能在后台看（看正文要写理由、每次写审计，审计里没有正文）；成员自己的插件页不显示上传过的内容（只有开关）。
 * 每周总结只统计人打的字，AI 回复不算进去。
 *
 * 管理员在后台「设置 → 会话日志」能改四项：团队总开关（默认开，关了上传一律 403 prompt_log_disabled，已有的记录照旧保留到期限）、保留天数
 * （默认 90，到期自动删，只管人的话）、「保存 AI 回复」（默认开；关了 assistant 记录一律丢弃并在响应里数出来，不影响人的话）和 AI 回复保留天数（默认 30）。
 * 改动存在数据库（system_settings，键 promptLog，只存改过的），马上生效。
 */

export const PROMPT_SETTING_KEY = 'promptLog'
export const DEFAULT_RETENTION_DAYS = 90
export const MIN_RETENTION_DAYS = 1
export const MAX_RETENTION_DAYS = 3650
/** AI 回复默认保留 30 天（范围同上）。 */
export const DEFAULT_AI_RETENTION_DAYS = 30
/** 「一次聊天」切段间隔（分钟）：同一个会话里相邻两条记录间隔超过它，就算新的一次聊天。默认 30，范围 5～720。只影响后台怎么分组，不改已存的记录。 */
export const DEFAULT_SEGMENT_GAP_MINUTES = 30
export const MIN_SEGMENT_GAP_MINUTES = 5
export const MAX_SEGMENT_GAP_MINUTES = 720
/** 每条正文最多这么多字（插件已经截断一次，这里再截一次）。 */
export const MAX_PROMPT_CHARS = 2000
/** AI 回复每条最多这么多字。 */
export const MAX_REPLY_CHARS = 3000
/** 工具名那一行最多这么多字。 */
export const MAX_TOOLS_CHARS = 1000
/** 会话详情一页最多几条（默认 200）。 */
const MAX_SESSION_PAGE = 500
const DEFAULT_SESSION_PAGE = 200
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
  /** 这一批里被拒的条数（正文是空的、seq 或时间不对、role 不认识、早于保留期）。 */
  rejected: number
  /** 管理员关了「保存 AI 回复」：这一批里被丢掉的 assistant 记录条数（不算 rejected）。 */
  dropped: number
}

const bad = (message: string) => new CollabError('BAD_INPUT', message)

const isoOrNull = (v: unknown): string | null => {
  if (typeof v !== 'string' || v.length > 40) return null
  const ms = Date.parse(v)
  return Number.isNaN(ms) ? null : new Date(ms).toISOString()
}

export interface PromptSettingsView {
  settings: Array<
    | { key: 'enabled' | 'aiReplies'; label: string; type: 'boolean'; value: boolean; default: boolean; overridden: boolean }
    | { key: 'retentionDays' | 'aiRetentionDays' | 'segmentGapMinutes'; label: string; type: 'number'; unit: string; min: number; max: number; value: number; default: number; overridden: boolean }
  >
  updatedAt: string | null
  updatedBy: string | null
}

type Overrides = { enabled?: boolean; retentionDays?: number; aiReplies?: boolean; aiRetentionDays?: number; segmentGapMinutes?: number }
const KEYS = ['enabled', 'retentionDays', 'aiReplies', 'aiRetentionDays', 'segmentGapMinutes'] as const
const DEFAULTS = { enabled: true, retentionDays: DEFAULT_RETENTION_DAYS, aiReplies: true, aiRetentionDays: DEFAULT_AI_RETENTION_DAYS, segmentGapMinutes: DEFAULT_SEGMENT_GAP_MINUTES }
const INT_KEYS = ['retentionDays', 'aiRetentionDays', 'segmentGapMinutes'] as const
const INT_LABEL: Record<(typeof INT_KEYS)[number], string> = { retentionDays: '保留天数', aiRetentionDays: 'AI 回复保留天数', segmentGapMinutes: '聊天切段间隔' }
const INT_RANGE: Record<(typeof INT_KEYS)[number], { min: number; max: number; unit: string }> = {
  retentionDays: { min: MIN_RETENTION_DAYS, max: MAX_RETENTION_DAYS, unit: '天' },
  aiRetentionDays: { min: MIN_RETENTION_DAYS, max: MAX_RETENTION_DAYS, unit: '天' },
  segmentGapMinutes: { min: MIN_SEGMENT_GAP_MINUTES, max: MAX_SEGMENT_GAP_MINUTES, unit: '分钟' }
}

/** 会话编号 / bot 编号这类标识：和上传时的 conversation 同一套字符。 */
export const isSessionId = (v: unknown): v is string => typeof v === 'string' && CONVERSATION_RE.test(v)

/** 管理员后台列表 / 查看共用的筛选条件：owner（人的编号）、bot、role（user | assistant）、session（会话编号）、since（含）、until（不含）、limit（默认 50，最多 200）、offset。 */
export function parseAdminFilter(src: { get: (key: string) => string | null | undefined } | Record<string, unknown>): PromptFilter & { next?: never } {
  const read = (key: string): unknown => (typeof (src as { get?: unknown }).get === 'function' ? ((src as { get: (k: string) => string | null | undefined }).get(key) ?? undefined) : (src as Record<string, unknown>)[key])
  const f: PromptFilter = { limit: DEFAULT_ADMIN_LIMIT }
  const owner = read('owner')
  if (owner !== undefined && owner !== null && owner !== '') {
    if (typeof owner !== 'string' || owner.length > 100) throw bad('owner 要是人的编号')
    f.owner = owner
  }
  const bot = read('bot')
  if (bot !== undefined && bot !== null && bot !== '') {
    if (typeof bot !== 'string' || bot.length > 100) throw bad('bot 要是 bot 的编号')
    f.bot = bot
  }
  const role = read('role')
  if (role !== undefined && role !== null && role !== '') {
    if (role !== 'user' && role !== 'assistant') throw bad('role 要是 user（人的话）或 assistant（AI 的回复）')
    f.role = role
  }
  const session = read('session')
  if (session !== undefined && session !== null && session !== '') {
    if (!isSessionId(session)) throw bad('session 要是会话编号')
    f.session = session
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
    if (typeof v.aiReplies === 'boolean') this.overrides.aiReplies = v.aiReplies
    for (const k of INT_KEYS) if (Number.isInteger(v[k]) && (v[k] as number) >= INT_RANGE[k].min && (v[k] as number) <= INT_RANGE[k].max) this.overrides[k] = v[k] as number
    this.updatedAt = row?.updatedAt ?? null
    this.updatedBy = row?.updatedBy ?? null
  }

  enabled(): boolean {
    return this.overrides.enabled ?? true
  }

  retentionDays(): number {
    return this.overrides.retentionDays ?? DEFAULT_RETENTION_DAYS
  }

  /** 「保存 AI 回复」：关了之后 assistant 记录一律丢弃。 */
  aiRepliesEnabled(): boolean {
    return this.overrides.aiReplies ?? true
  }

  aiRetentionDays(): number {
    return this.overrides.aiRetentionDays ?? DEFAULT_AI_RETENTION_DAYS
  }

  /** 「一次聊天」切段间隔（分钟），马上生效。 */
  segmentGapMinutes(): number {
    return this.overrides.segmentGapMinutes ?? DEFAULT_SEGMENT_GAP_MINUTES
  }

  private gapMs(): number {
    return this.segmentGapMinutes() * 60_000
  }

  view(): PromptSettingsView {
    return {
      settings: [
        { key: 'enabled', label: '收集成员的会话日志（团队总开关）', type: 'boolean', value: this.enabled(), default: true, overridden: this.overrides.enabled !== undefined },
        { key: 'retentionDays', label: '会话日志保留天数（成员打的字）', type: 'number', unit: '天', min: MIN_RETENTION_DAYS, max: MAX_RETENTION_DAYS, value: this.retentionDays(), default: DEFAULT_RETENTION_DAYS, overridden: this.overrides.retentionDays !== undefined },
        { key: 'aiReplies', label: '保存 AI 的回复（精简版：已脱敏，不含思考过程和工具输出）', type: 'boolean', value: this.aiRepliesEnabled(), default: true, overridden: this.overrides.aiReplies !== undefined },
        { key: 'aiRetentionDays', label: 'AI 回复保留天数', type: 'number', unit: '天', min: MIN_RETENTION_DAYS, max: MAX_RETENTION_DAYS, value: this.aiRetentionDays(), default: DEFAULT_AI_RETENTION_DAYS, overridden: this.overrides.aiRetentionDays !== undefined },
        { key: 'segmentGapMinutes', label: '聊天切段间隔（分钟）：间隔超过这个时间，就算新的一次聊天；只影响后台怎么分组，不改已存的记录', type: 'number', unit: '分钟', min: MIN_SEGMENT_GAP_MINUTES, max: MAX_SEGMENT_GAP_MINUTES, value: this.segmentGapMinutes(), default: DEFAULT_SEGMENT_GAP_MINUTES, overridden: this.overrides.segmentGapMinutes !== undefined }
      ],
      updatedAt: this.updatedAt,
      updatedBy: this.updatedBy
    }
  }

  /** 改一批：布尔 / 整数 = 设成这个值（和默认值一样就等于恢复默认）；null = 恢复默认。一次要么全改要么全不改。 */
  async update(admin: string, patch: unknown, reason: string | undefined, ctx: Ctx): Promise<PromptSettingsView & { changed: string[] }> {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw bad('values 要是对象：{ "enabled": false, "retentionDays": 30, "aiReplies": false, "aiRetentionDays": 7, "segmentGapMinutes": 45 }（null = 恢复默认）')
    const entries = Object.entries(patch as Record<string, unknown>)
    if (entries.length === 0) throw bad('没有要改的项')
    const next: Overrides = { ...this.overrides }
    for (const [key, raw] of entries) {
      if (!(KEYS as readonly string[]).includes(key)) throw bad(`不认识的设置项：${key}`)
      if (raw === null) {
        delete next[key as keyof Overrides]
      } else if (key === 'enabled' || key === 'aiReplies') {
        if (typeof raw !== 'boolean') throw bad(`${key} 要是 true 或 false`)
        if (raw === true) delete next[key]
        else next[key] = false
      } else {
        const k = key as (typeof INT_KEYS)[number]
        const range = INT_RANGE[k]
        if (typeof raw !== 'number' || !Number.isInteger(raw)) throw bad(`${INT_LABEL[k]}要是整数（${range.min}～${range.max} ${range.unit}），收到：${JSON.stringify(raw)}`)
        if (raw < range.min || raw > range.max) throw bad(`${INT_LABEL[k]}要在 ${range.min}～${range.max} ${range.unit}之间，收到：${raw}`)
        if (raw === DEFAULTS[k]) delete next[k]
        else next[k] = raw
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
    const effective = (o: Overrides) => ({ enabled: o.enabled ?? DEFAULTS.enabled, retentionDays: o.retentionDays ?? DEFAULTS.retentionDays, aiReplies: o.aiReplies ?? DEFAULTS.aiReplies, aiRetentionDays: o.aiRetentionDays ?? DEFAULTS.aiRetentionDays, segmentGapMinutes: o.segmentGapMinutes ?? DEFAULTS.segmentGapMinutes })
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
   * 每条：seq 非负整数、at 是时间、正文非空；role 缺省 = user（老插件没有这个字段），只认 user / assistant。
   * 人的话正文截断到 2000 字，AI 回复截断到 3000 字（母舰不再脱敏，插件在本机已经脱过了），工具名行最多 1000 字；早于该角色保留期的不收（收了也马上会被清掉）。
   * 管理员关了「保存 AI 回复」：assistant 条目一律丢弃，数在 dropped 里，人的话不受影响。坏的条目算 rejected，不影响别的。
   * （bot, 对话, seq, role）重复算 duplicates，不覆盖，所以插件可以放心重试。审计只记条数，不带正文。
   * sessionId（DS Bot 自己的会话编号）可选：老插件不带，这些记录按 conversation 聚合。
   */
  async append(bot: BotRow, body: unknown, ctx: Ctx, instance: string): Promise<AppendResult> {
    if (!this.enabled()) throw new CollabError('PROMPT_LOG_DISABLED', '管理员关闭了会话日志（团队总开关），母舰不收这类上传')
    const b = body as { conversation?: unknown; sessionId?: unknown; items?: unknown } | null
    if (!b || typeof b !== 'object') throw bad('请求体要是对象：{ conversation, sessionId?, items: [{ seq, at, text, role?, tools? }] }')
    if (typeof b.conversation !== 'string' || !CONVERSATION_RE.test(b.conversation)) throw bad('conversation 要是对话编号（1～200 个字母数字或 . _ : @ # -）')
    if (b.sessionId !== undefined && b.sessionId !== null && !isSessionId(b.sessionId)) throw bad('sessionId 要是会话编号（1～200 个字母数字或 . _ : @ # -）')
    if (!Array.isArray(b.items) || b.items.length > MAX_PROMPTS_PER_PUSH) throw bad(`items 要是数组，一次最多 ${MAX_PROMPTS_PER_PUSH} 条`)
    const sessionId = typeof b.sessionId === 'string' ? b.sessionId : null
    const nowDate = this.now()
    const receivedAt = nowDate.toISOString()
    const cutoff = (days: number) => new Date(nowDate.getTime() - days * DAY_MS).toISOString()
    const oldest: Record<PromptRole, string> = { user: cutoff(this.retentionDays()), assistant: cutoff(this.aiRetentionDays()) }
    const aiOn = this.aiRepliesEnabled()
    const result: AppendResult = { accepted: 0, duplicates: 0, rejected: 0, dropped: 0 }
    await this.store.transaction(async tx => {
      for (const raw of b.items as unknown[]) {
        const item = raw as { seq?: unknown; at?: unknown; text?: unknown; role?: unknown; tools?: unknown } | null
        const role = item?.role === undefined || item?.role === null ? 'user' : item.role === 'user' || item.role === 'assistant' ? item.role : undefined
        if (!item || !role) {
          result.rejected += 1
          continue
        }
        if (role === 'assistant' && !aiOn) {
          result.dropped += 1
          continue
        }
        const at = isoOrNull(item.at)
        const text = typeof item.text === 'string' ? [...item.text.trim()].slice(0, role === 'assistant' ? MAX_REPLY_CHARS : MAX_PROMPT_CHARS).join('') : ''
        if (typeof item.seq !== 'number' || !Number.isSafeInteger(item.seq) || item.seq < 0 || !at || !text || at < oldest[role]) {
          result.rejected += 1
          continue
        }
        const tools = role === 'assistant' && typeof item.tools === 'string' && item.tools.trim() ? [...item.tools.trim()].slice(0, MAX_TOOLS_CHARS).join('') : null
        const inserted = await tx.prompts.insert({ botId: bot.id, owner: bot.owner, conversation: b.conversation as string, seq: item.seq, at: at > receivedAt ? receivedAt : at, receivedAt, text, role, sessionId, tools })
        if (inserted) result.accepted += 1
        else result.duplicates += 1
      }
    })
    void this.audit.append('prompts.append', ctx, { instance, conversation: b.conversation, ...result })
    return result
  }

  /** 成员看自己最近被上传了什么：只有这个 bot 的，新的在前。role 不给 = 只有人的话（老的行为）；all = 连 AI 回复一起。 */
  async mine(botId: string, limit: number, role: PromptRole | 'all' = 'user'): Promise<Array<{ conversation: string; seq: number; at: string; text: string; role: PromptRole; tools?: string }>> {
    return (await this.store.prompts.recentByBot(botId, limit, role === 'all' ? undefined : role)).map(r => ({ conversation: r.conversation, seq: r.seq, at: r.at, text: r.text, role: r.role, ...(r.tools ? { tools: r.tools } : {}) }))
  }

  // ---------- 管理员 ----------

  /** 后台列表：只有元数据（没有正文，只有字数）；people 是这段时间里每个人的条数（不受 owner 筛选影响，页面上的「按人」下拉要用）。 */
  async adminList(filter: PromptFilter): Promise<{ rows: Array<Omit<PromptRecord, 'text' | 'receivedAt' | 'tools'> & { chars: number }>; people: Array<{ owner: string; count: number; lastAt: string }>; next: number | null }> {
    const { rows, next } = await this.page(filter)
    const range = { ...(filter.since ? { since: filter.since } : {}), ...(filter.until ? { until: filter.until } : {}) }
    return {
      rows: rows.map(({ text, receivedAt: _r, tools: _t, ...meta }) => ({ ...meta, chars: [...text].length })),
      people: await this.store.prompts.countByOwner(range),
      next
    }
  }

  /** 后台看正文：调用方先要求理由、查完写审计。 */
  async adminView(filter: PromptFilter): Promise<{ rows: Array<PromptRecord & { chars: number }>; next: number | null }> {
    const { rows, next } = await this.page(filter)
    return { rows: rows.map(r => ({ ...r, chars: [...r.text].length })), next }
  }

  /** 平铺列表默认只看人打的字（和以前一样）；指定了 role 就按它；指定了某个会话就两种都看。 */
  private async page(filter: PromptFilter): Promise<{ rows: PromptRecord[]; next: number | null }> {
    const role = filter.role ?? (filter.session ? undefined : 'user')
    const found = await this.store.prompts.search({ ...filter, ...(role ? { role } : {}), limit: filter.limit + 1 })
    const rows = found.slice(0, filter.limit)
    return { rows, next: found.length > filter.limit ? (filter.offset ?? 0) + filter.limit : null }
  }

  // ---------- 按会话聚合（管理员） ----------

  /** 会话列表：每个会话一行（成员、bot、第一条 / 最后一条时间、人的话和 AI 回复各几条），不含正文。有 q（正文关键词）时调用方要先要理由、写审计。 */
  async adminSessions(filter: Omit<PromptFilter, 'id' | 'role' | 'session'>): Promise<{ sessions: PromptSessionRow[]; next: number | null }> {
    const found = await this.store.prompts.sessions({ ...filter, limit: filter.limit + 1 })
    return { sessions: found.slice(0, filter.limit), next: found.length > filter.limit ? (filter.offset ?? 0) + filter.limit : null }
  }

  /**
   * 一个会话的全部记录（含正文），按时间从旧到新，每条带 segmentId（属于哪一次聊天）；segments = 整个会话每一次聊天的摘要（segmentId、起止时间、条数），给后台「按日期跳转」用。
   * 调用方先要求理由、查完写审计。
   */
  async adminSession(sessionId: string, opts: { bot?: string; limit?: number; offset?: number }): Promise<{ rows: Array<PromptRecord & { chars: number; segmentId: string }>; segments: Array<{ segmentId: string; firstAt: string; lastAt: string; count: number }>; next: number | null }> {
    const limit = opts.limit ?? DEFAULT_SESSION_PAGE
    const gapMs = this.gapMs()
    const bot = opts.bot ? { bot: opts.bot } : {}
    const found = await this.store.prompts.bySession(sessionId, { ...bot, limit: limit + 1, gapMs, ...(opts.offset ? { offset: opts.offset } : {}) })
    const segments = found.length > 0 ? (await this.store.prompts.sessionSegments(sessionId, { ...bot, gapMs })).map(({ botId: _b, ...seg }) => seg) : []
    return { rows: found.slice(0, limit).map(r => ({ ...r, chars: [...r.text].length })), segments, next: found.length > limit ? (opts.offset ?? 0) + limit : null }
  }

  /** 「一次聊天」列表（不含正文）：有 q（正文关键词）时调用方要先要理由、写审计。 */
  async adminSegments(filter: Omit<PromptFilter, 'id' | 'role' | 'session'>): Promise<{ segments: PromptSegmentRow[]; next: number | null }> {
    const found = await this.store.prompts.segments({ ...filter, limit: filter.limit + 1, gapMs: this.gapMs() })
    return { segments: found.slice(0, filter.limit), next: found.length > filter.limit ? (filter.offset ?? 0) + filter.limit : null }
  }

  /** 一次聊天里的记录（含正文）。segmentId 不合规 / 不存在 / 间隔改过以后这一段变了 = undefined（调用方回 404）。调用方先要求理由、查完写审计。 */
  async adminSegment(segmentId: string, opts: { limit?: number; offset?: number }): Promise<{ sessionId: string; botId: string; rows: Array<PromptRecord & { chars: number }>; next: number | null } | undefined> {
    const m = /^(.+)#(\d{1,15})$/.exec(segmentId)
    if (!m || !isSessionId(m[1])) return undefined
    const limit = opts.limit ?? DEFAULT_SESSION_PAGE
    const found = await this.store.prompts.bySegment(m[1], Number(m[2]), { limit: limit + 1, gapMs: this.gapMs(), ...(opts.offset ? { offset: opts.offset } : {}) })
    if (!found) return undefined
    return { sessionId: m[1], botId: found.botId, rows: found.rows.slice(0, limit).map(r => ({ ...r, chars: [...r.text].length })), next: found.rows.length > limit ? (opts.offset ?? 0) + limit : null }
  }

  // ---------- 定时清理 ----------

  /** 按角色分别删掉早于保留期的（人的话 90 天、AI 回复 30 天，都可在后台改），返回一共删了几条；删到了才写审计（只记条数）。 */
  async purge(): Promise<number> {
    const now = this.now().getTime()
    const userBefore = new Date(now - this.retentionDays() * DAY_MS).toISOString()
    const aiBefore = new Date(now - this.aiRetentionDays() * DAY_MS).toISOString()
    const users = await this.store.prompts.purgeBefore(userBefore, 'user')
    const replies = await this.store.prompts.purgeBefore(aiBefore, 'assistant')
    const deleted = users + replies
    if (deleted > 0) void this.audit.append('prompts.purged', { actor: { kind: 'bot', id: 'mothership' } }, { deleted, deletedUser: users, deletedAssistant: replies, retentionDays: this.retentionDays(), aiRetentionDays: this.aiRetentionDays(), before: userBefore, aiBefore })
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
