import { CollabError } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import type { MothershipStore } from './store/types.ts'
import type { DiagBrand, DiagEvent, DiagKind, DiagnosticsRow } from './model.ts'

/**
 * 插件诊断（1.4.0）：插件把运行日志里的 warn / error 事件（和一份团队名状态）上传，母舰按 bot 只存最近一份，管理员在后台看。
 * 不含对话内容和令牌：插件上传前先脱敏，这里**再做一遍**（纵深防御）——令牌样式的整行丢弃，本机用户名换成 ~，行数、字节数、行长度都封顶。
 * 全局开关（后台「设置 → 插件诊断」，默认开）：关了接口照常返回 200，但不存。
 */
export const DIAG_MAX_EVENTS = 200
/** 存下的事件加起来最多这么多字节（超了丢最旧的）。 */
export const DIAG_MAX_BYTES = 64 * 1024
/** 一行事件序列化后最多这么多字符。 */
export const DIAG_MAX_LINE = 1000
/** 请求体最多这么多字节（超了 413）；比存下的上限宽一点，让插件多传的部分由这里裁而不是被拒。 */
export const DIAG_MAX_BODY = 256 * 1024
export const DIAG_RETENTION_DAYS = 30
const MAX_FIELDS = 14
const MAX_VALUE = 200

export const DIAG_SETTING_KEY = 'diagnosticsSettings'
/** 门铃里的 admin 事件 action：插件收到后上传一次 kind = tail。老版本插件不认识这个 action，会忽略。 */
export const DIAG_PULL_ACTION = 'diagnostics-pull'

export class DiagnosticsError extends Error {}

/** 令牌 / 密钥样式：命中就整行丢弃（宁可多丢）。前缀取自仓库里的令牌：mst_ bot、msa_ 管理员、mss_ 服务、msi_ 邀请码、dsb_ DS Bot。 */
const TOKEN_PATTERNS: RegExp[] = [
  /\bBearer\s+\S{8,}/i,
  /(?<![A-Za-z0-9])(?:mst|msa|mss|msi)_[A-Za-z0-9_-]{8,}/,
  /(?<![A-Za-z0-9])dsb_(?:live|test)_[A-Za-z0-9]{6,}/,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{35}/,
  /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]+@/i, // 网址里的 用户:密码@
  /(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)["']?\s*[:=]\s*["']?[^\s"',;]{4,}/i
]
const looksLikeToken = (s: string): boolean => TOKEN_PATTERNS.some(re => re.test(s))

/** 本机用户名：/Users/<名>、/home/<名>、C:\Users\<名> → ~。 */
export function scrubText(s: string): string {
  return s.replace(/\/Users\/[^/\s"']+/g, '~').replace(/\/home\/[^/\s"']+/g, '~').replace(/[A-Za-z]:\\Users\\[^\\\s"']+/g, '~')
}

const EV_RE = /^[A-Za-z0-9._:-]{1,60}$/
const KEY_RE = /^[A-Za-z0-9_]{1,30}$/
const BRAND_REASON_RE = /^(?:no-binding|timeout|network|http-\d{3}|bad-json|no-name)$/
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/
const bad = (message: string) => new DiagnosticsError(message)

/** 清一行事件：undefined = 整行丢弃。 */
function cleanEvent(raw: unknown): DiagEvent | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  if (typeof r.at !== 'string' || !ISO_RE.test(r.at) || typeof r.ev !== 'string' || !EV_RE.test(r.ev)) return undefined
  if (looksLikeToken(r.ev)) return undefined
  const out: DiagEvent = { at: r.at, ev: r.ev }
  for (const [k, v] of Object.entries(r)) {
    if (k === 'at' || k === 'ev') continue
    if (looksLikeToken(k)) return undefined
    if (!KEY_RE.test(k) || (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean')) continue
    if (typeof v === 'number' && !Number.isFinite(v)) continue
    if (typeof v === 'string') {
      if (looksLikeToken(v)) return undefined
      out[k] = [...scrubText(v)].slice(0, MAX_VALUE).join('')
    } else out[k] = v
  }
  // 字段太多 / 一行太长：从最后面开始去字段，at 和 ev 一定留
  let keys = Object.keys(out).filter(k => k !== 'at' && k !== 'ev')
  while ((keys.length > MAX_FIELDS || JSON.stringify(out).length > DIAG_MAX_LINE) && keys.length > 0) delete out[keys.pop()!]
  return out
}

const levelOf = (e: DiagEvent): 'info' | 'warn' | 'error' => {
  if (e.level === 'warn' || e.level === 'error' || e.level === 'info') return e.level
  if (/error|fail|gave-up|exhausted/.test(e.ev)) return 'error'
  if (/revoked|denied|wrong|unreadable|rate-limited|unsupported/.test(e.ev)) return 'warn'
  return 'info'
}

export function countEvents(events: readonly DiagEvent[]): { warn: number; error: number; total: number } {
  let warn = 0
  let error = 0
  for (const e of events) {
    const l = levelOf(e)
    if (l === 'warn') warn += 1
    else if (l === 'error') error += 1
  }
  return { warn, error, total: events.length }
}

export interface SanitizedReport {
  pluginVersion: string | null
  kind: DiagKind
  brand: DiagBrand
  /** 插件的绑定状态（online / connecting / lease-held …），旧版插件不报。 */
  binding?: string
  events: DiagEvent[]
  counts: { warn: number; error: number; total: number }
}

/** 请求体 → 干净的一份；格式不对抛 DiagnosticsError（400），单行不合格或带令牌只丢这一行（dropped 计数）。 */
export function sanitizeReport(raw: unknown): { report: SanitizedReport; dropped: number } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('请求体要是 JSON 对象')
  const b = raw as Record<string, unknown>
  if (b.kind !== 'snapshot' && b.kind !== 'tail') throw bad('kind 要是 snapshot / tail')
  let pluginVersion: string | null = null
  if (b.pluginVersion !== undefined && b.pluginVersion !== null) {
    if (typeof b.pluginVersion !== 'string' || b.pluginVersion.length > 40 || !/^[A-Za-z0-9._+-]+$/.test(b.pluginVersion)) throw bad('pluginVersion 要是 40 个字以内的版本号')
    pluginVersion = b.pluginVersion
  }
  const br = b.brand as Record<string, unknown> | null | undefined
  if (!br || typeof br !== 'object' || typeof br.ok !== 'boolean') throw bad('brand 要是 { ok: true | false, reason? }')
  const brand: DiagBrand = { ok: br.ok }
  if (br.reason !== undefined && br.reason !== null) {
    if (typeof br.reason !== 'string' || !BRAND_REASON_RE.test(br.reason)) throw bad('brand.reason 要是 no-binding / timeout / network / http-<状态码> / bad-json / no-name')
    brand.reason = br.reason
  }
  let binding: string | undefined
  if (b.binding !== undefined && b.binding !== null) {
    if (typeof b.binding !== 'string' || !/^[a-z][a-z-]{0,23}$/.test(b.binding)) throw bad('binding 要是 24 个字符以内的状态名（小写字母和横线）')
    binding = b.binding
  }
  if (!Array.isArray(b.events)) throw bad('events 要是数组')
  const cleaned: DiagEvent[] = []
  let dropped = 0
  // 只看最后 DIAG_MAX_EVENTS 条（更早的当作超量直接不要，不算「丢弃」）
  for (const raw of b.events.slice(-DIAG_MAX_EVENTS)) {
    const e = cleanEvent(raw)
    if (e) cleaned.push(e)
    else dropped += 1
  }
  // 总字节：从最旧的开始丢
  let bytes = 2
  let keep = cleaned.length
  for (let i = cleaned.length - 1; i >= 0; i -= 1) {
    bytes += JSON.stringify(cleaned[i]).length + 1
    if (bytes > DIAG_MAX_BYTES) break
    keep = i
  }
  const events = cleaned.slice(keep)
  return { report: { pluginVersion, kind: b.kind, brand, ...(binding ? { binding } : {}), events, counts: countEvents(events) }, dropped }
}

const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined)

export class Diagnostics {
  private readonly store: MothershipStore
  private readonly audit: MothershipAudit
  private readonly now: () => Date

  constructor(store: MothershipStore, audit: MothershipAudit, now: () => Date) {
    this.store = store
    this.audit = audit
    this.now = now
  }

  /** 全局开关：默认开。 */
  async enabled(): Promise<boolean> {
    const row = await this.store.systemSettings.get(DIAG_SETTING_KEY)
    return bool((row?.value as { enabled?: unknown } | undefined)?.enabled) ?? true
  }

  private cutoff(): string {
    return new Date(this.now().getTime() - DIAG_RETENTION_DAYS * 86_400_000).toISOString()
  }

  /** 存一份（覆盖这个 bot 上一份）；顺手清掉过期的。开关关着就不存，返回 undefined。 */
  async put(botId: string, report: SanitizedReport): Promise<DiagnosticsRow | undefined> {
    if (!(await this.enabled())) return undefined
    const row: DiagnosticsRow = { botId, reportedAt: this.now().toISOString(), ...report }
    await this.store.admin.putDiagnostics(row)
    await this.store.admin.purgeDiagnostics(this.cutoff())
    return row
  }

  async get(botId: string): Promise<DiagnosticsRow | null> {
    const row = await this.store.admin.getDiagnostics(botId)
    return row && row.reportedAt >= this.cutoff() ? row : null
  }

  async list(): Promise<DiagnosticsRow[]> {
    const cutoff = this.cutoff()
    return (await this.store.admin.listDiagnostics()).filter(r => r.reportedAt >= cutoff).sort((a, b) => b.reportedAt.localeCompare(a.reportedAt))
  }

  async view() {
    const row = await this.store.systemSettings.get(DIAG_SETTING_KEY)
    const value = await this.enabled()
    return {
      settings: [{ key: 'enabled', label: '插件诊断：接收成员插件上传的运行日志', value, default: true, overridden: value !== true }],
      note: `打开后：成员的插件会上传运行日志里的 warn / error 事件（不含对话内容和令牌，本机用户名已换成 ~），每个 bot 只留最近一份，保留 ${DIAG_RETENTION_DAYS} 天，只有管理员能看。关闭后母舰拒收（插件不会报错），已有的记录保留到期限为止。`,
      updatedAt: row?.updatedAt ?? null,
      updatedBy: row?.updatedBy ?? null
    }
  }

  /** 值：{ enabled: true | false | null }，null = 恢复默认（开）。 */
  async update(admin: string, patch: unknown, reason: string | undefined, ctx: Ctx) {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw new CollabError('BAD_INPUT', 'values 要是对象：{ "enabled": false }（null = 恢复默认）')
    const entries = Object.entries(patch as Record<string, unknown>)
    if (entries.length === 0) throw new CollabError('BAD_INPUT', '没有要改的项')
    let next: boolean | null = null
    for (const [key, raw] of entries) {
      if (key !== 'enabled') throw new CollabError('BAD_INPUT', `不认识的设置项：${key}`)
      if (raw !== null && typeof raw !== 'boolean') throw new CollabError('BAD_INPUT', 'enabled 应为 true | false（或 null 恢复默认）')
      next = raw
    }
    return this.commit(admin, next, reason, ctx)
  }

  async reset(admin: string, reason: string | undefined, ctx: Ctx) {
    return this.commit(admin, null, reason, ctx)
  }

  private async commit(admin: string, next: boolean | null, reason: string | undefined, ctx: Ctx) {
    const before = await this.enabled()
    const after = next ?? true
    const changed = before === after ? [] : ['enabled']
    if (changed.length > 0) {
      await this.store.transaction(async tx => {
        if (after) await tx.systemSettings.delete(DIAG_SETTING_KEY) // 和默认值一样 = 不存
        else await tx.systemSettings.put({ key: DIAG_SETTING_KEY, value: { enabled: false }, updatedAt: this.now().toISOString(), updatedBy: admin })
      })
      void this.audit.append('admin.settings.updated', ctx, { admin, section: 'diagnostics', before: { enabled: before }, after: { enabled: after }, ...(reason ? { reason } : {}) })
    }
    return { ...(await this.view()), changed }
  }
}
