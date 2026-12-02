import { CollabError } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { Limits, Mailbox } from './mailbox.ts'
import type { MothershipAudit } from './audit.ts'
import type { MothershipStore } from './store/types.ts'

/**
 * 后台「设置 → 限流与熔断」：管理员能改的几个数。改动存进数据库（`system_settings`，键 `limits`，只存改过的），
 * 马上生效（原地改 mailbox.limits，下一条消息就按新的算），不用改配置文件、不用重启；配置文件 / 启动参数里的值只是默认值。
 * 对外用「分钟」「秒」这些人看得懂的单位，对内是 Limits 里的毫秒。
 */
export interface Tunable {
  key: string
  group: 'breaker' | 'rate' | 'quarantine'
  label: string
  unit: string
  min: number
  max: number
  field: keyof Limits
  /** 对外的数 × scale = Limits 里的数。 */
  scale: number
}

export const TUNABLES: readonly Tunable[] = [
  { key: 'breaker.windowMinutes', group: 'breaker', label: '熔断窗口', unit: '分钟', min: 1, max: 1440, field: 'pairWindowMs', scale: 60_000 },
  { key: 'breaker.maxMessages', group: 'breaker', label: '窗口内最多互发', unit: '条', min: 2, max: 1000, field: 'maxPairMessages', scale: 1 },
  { key: 'rate.perMinute', group: 'rate', label: '每个 bot 每分钟最多发', unit: '条', min: 1, max: 1000, field: 'maxPerMinute', scale: 1 },
  { key: 'rate.perDay', group: 'rate', label: '每个 bot 每天最多发', unit: '条', min: 1, max: 100_000, field: 'maxPerDay', scale: 1 },
  { key: 'quarantine.repeatCount', group: 'quarantine', label: '重复正文：达到几条就隔离', unit: '条', min: 2, max: 100, field: 'repeatCount', scale: 1 },
  { key: 'quarantine.repeatWindowMinutes', group: 'quarantine', label: '重复正文：统计多长时间内的', unit: '分钟', min: 1, max: 1440, field: 'repeatWindowMs', scale: 60_000 },
  { key: 'quarantine.fanoutCount', group: 'quarantine', label: '群发：发给几个不同对象就隔离', unit: '个', min: 2, max: 100, field: 'fanoutCount', scale: 1 },
  { key: 'quarantine.fanoutWindowSeconds', group: 'quarantine', label: '群发：统计多长时间内的', unit: '秒', min: 5, max: 3600, field: 'fanoutWindowMs', scale: 1000 }
]
const BY_KEY = new Map(TUNABLES.map(t => [t.key, t]))
const SETTING_KEY = 'limits'

export interface TunableView {
  key: string
  group: Tunable['group']
  label: string
  unit: string
  min: number
  max: number
  /** 现在生效的值。 */
  value: number
  /** 默认值（配置文件给的，没给就是内置的）。 */
  default: number
  /** 管理员改过（和默认值不一样地存在库里）。 */
  overridden: boolean
}

const bad = (message: string) => new CollabError('BAD_INPUT', message)

export class LimitSettings {
  private readonly store: MothershipStore
  private readonly mailbox: Mailbox
  private readonly audit: MothershipAudit
  private readonly now: () => Date
  /** 库里存的覆盖值：键 → 对外单位的数。 */
  private overrides: Record<string, number> = {}
  private updatedAt: string | null = null
  private updatedBy: string | null = null

  constructor(store: MothershipStore, mailbox: Mailbox, audit: MothershipAudit, now: () => Date) {
    this.store = store
    this.mailbox = mailbox
    this.audit = audit
    this.now = now
  }

  /** 启动时调用：把库里存的覆盖值套到 mailbox.limits 上（库里的键不认识 / 值不合法的忽略）。 */
  async load(): Promise<void> {
    const row = await this.store.systemSettings.get(SETTING_KEY)
    this.overrides = {}
    if (row && row.value && typeof row.value === 'object') {
      for (const [k, v] of Object.entries(row.value as Record<string, unknown>)) {
        const t = BY_KEY.get(k)
        if (t && Number.isInteger(v) && (v as number) >= t.min && (v as number) <= t.max) this.overrides[k] = v as number
      }
    }
    this.updatedAt = row?.updatedAt ?? null
    this.updatedBy = row?.updatedBy ?? null
    this.apply()
  }

  private apply(): void {
    for (const t of TUNABLES) {
      const o = this.overrides[t.key]
      ;(this.mailbox.limits as unknown as Record<string, number>)[t.field] = o === undefined ? (this.mailbox.baseLimits[t.field] as number) : o * t.scale
    }
  }

  private valueOf = (t: Tunable): number => (this.mailbox.limits[t.field] as number) / t.scale
  private defaultOf = (t: Tunable): number => (this.mailbox.baseLimits[t.field] as number) / t.scale

  view(): { settings: TunableView[]; updatedAt: string | null; updatedBy: string | null } {
    return {
      settings: TUNABLES.map(t => ({ key: t.key, group: t.group, label: t.label, unit: t.unit, min: t.min, max: t.max, value: this.valueOf(t), default: this.defaultOf(t), overridden: this.overrides[t.key] !== undefined })),
      updatedAt: this.updatedAt,
      updatedBy: this.updatedBy
    }
  }

  /**
   * 改一批值：数字 = 设成这个值（和默认值一样就等于恢复默认，不再算「改过」）；null = 恢复默认。
   * 一次要么全改要么全不改（任何一项不合法就整批拒绝）。返回改后的视图和这次真正变了的键。
   */
  async update(admin: string, patch: unknown, reason: string | undefined, ctx: Ctx): Promise<ReturnType<LimitSettings['view']> & { changed: string[] }> {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw bad('values 要是对象：{ "breaker.maxMessages": 30, "rate.perDay": null }（null = 恢复默认）')
    const entries = Object.entries(patch as Record<string, unknown>)
    if (entries.length === 0) throw bad('没有要改的项')
    const next = { ...this.overrides }
    for (const [key, raw] of entries) {
      const t = BY_KEY.get(key)
      if (!t) throw bad(`不认识的设置项：${key}`)
      if (raw === null) {
        delete next[key]
        continue
      }
      if (typeof raw !== 'number' || !Number.isInteger(raw)) throw bad(`${t.label}要是整数（${t.min}～${t.max} ${t.unit}），收到：${JSON.stringify(raw)}`)
      if (raw < t.min || raw > t.max) throw bad(`${t.label}要在 ${t.min}～${t.max} ${t.unit}之间，收到：${raw}`)
      if (raw === this.defaultOf(t)) delete next[key] // 和默认值一样：不存
      else next[key] = raw
    }
    return this.commit(admin, next, reason, ctx, entries.map(([k]) => k))
  }

  /** 恢复默认：不给 keys = 全部。 */
  async reset(admin: string, keys: string[] | undefined, reason: string | undefined, ctx: Ctx): Promise<ReturnType<LimitSettings['view']> & { changed: string[] }> {
    const list = keys ?? TUNABLES.map(t => t.key)
    for (const k of list) if (!BY_KEY.has(k)) throw bad(`不认识的设置项：${k}`)
    const next = { ...this.overrides }
    for (const k of list) delete next[k]
    return this.commit(admin, next, reason, ctx, list)
  }

  private async commit(admin: string, next: Record<string, number>, reason: string | undefined, ctx: Ctx, touched: string[]) {
    const keys = [...new Set(touched)]
    const effective = (o: Record<string, number>, t: Tunable) => o[t.key] ?? this.defaultOf(t)
    const changed = keys.filter(k => {
      const t = BY_KEY.get(k)!
      return effective(this.overrides, t) !== effective(next, t)
    })
    if (changed.length === 0) return { ...this.view(), changed }
    const at = this.now().toISOString()
    const before = Object.fromEntries(changed.map(k => [k, effective(this.overrides, BY_KEY.get(k)!)]))
    const after = Object.fromEntries(changed.map(k => [k, effective(next, BY_KEY.get(k)!)]))
    await this.store.transaction(async tx => {
      if (Object.keys(next).length === 0) await tx.systemSettings.delete(SETTING_KEY)
      else await tx.systemSettings.put({ key: SETTING_KEY, value: next, updatedAt: at, updatedBy: admin })
    })
    this.overrides = next
    this.updatedAt = Object.keys(next).length ? at : null
    this.updatedBy = Object.keys(next).length ? admin : null
    this.apply()
    void this.audit.append('admin.settings.updated', ctx, { admin, section: 'limits', before, after, ...(reason ? { reason } : {}) })
    return { ...this.view(), changed }
  }
}
