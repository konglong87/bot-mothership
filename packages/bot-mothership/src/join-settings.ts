import { CollabError } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import type { MothershipStore } from './store/types.ts'

/**
 * 后台「设置 → 新 bot 自动接入」：同一个成员名下新建的 bot 申请加入时，要不要自动批准。
 *   join.sameOwnerPolicy  'auto'（默认，自动批准）| 'manual'（照常等管理员批）
 *   join.sameOwnerMax     这个成员名下最多几个 bot（默认 10，超过就等管理员批）
 * 两项各存一行 system_settings（键名就是上面这两个，值是裸的字符串 / 数字）；和默认值一样 = 不存。
 * 设备码登录（device-login.ts）每次申请现读，所以改了马上生效。
 */
export const JOIN_POLICY_KEY = 'join.sameOwnerPolicy'
export const JOIN_MAX_KEY = 'join.sameOwnerMax'

export type SameOwnerPolicy = 'auto' | 'manual'
export interface JoinSettingsValues {
  sameOwnerPolicy: SameOwnerPolicy
  sameOwnerMax: number
}
export const DEFAULT_JOIN_SETTINGS: JoinSettingsValues = { sameOwnerPolicy: 'auto', sameOwnerMax: 10 }
const MAX_LIMIT = 1000

const bad = (message: string) => new CollabError('BAD_INPUT', message)
const isPolicy = (v: unknown): v is SameOwnerPolicy => v === 'auto' || v === 'manual'
const isMax = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_LIMIT

/** 现在的设置（数据库里没有或不合法的项用默认值）。 */
export async function readJoinSettings(store: Pick<MothershipStore, 'systemSettings'>): Promise<JoinSettingsValues> {
  const [policy, max] = await Promise.all([store.systemSettings.get(JOIN_POLICY_KEY), store.systemSettings.get(JOIN_MAX_KEY)])
  return { sameOwnerPolicy: isPolicy(policy?.value) ? policy.value : DEFAULT_JOIN_SETTINGS.sameOwnerPolicy, sameOwnerMax: isMax(max?.value) ? max.value : DEFAULT_JOIN_SETTINGS.sameOwnerMax }
}

export class JoinSettings {
  private readonly store: MothershipStore
  private readonly audit: MothershipAudit
  private readonly now: () => Date

  constructor(store: MothershipStore, audit: MothershipAudit, now: () => Date) {
    this.store = store
    this.audit = audit
    this.now = now
  }

  async view() {
    const cur = await readJoinSettings(this.store)
    const [p, m] = await Promise.all([this.store.systemSettings.get(JOIN_POLICY_KEY), this.store.systemSettings.get(JOIN_MAX_KEY)])
    const updated = [p, m].filter((r): r is NonNullable<typeof r> => !!r).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
    return {
      settings: [
        { key: 'sameOwnerPolicy', label: '同一个人的新 bot', value: cur.sameOwnerPolicy, default: DEFAULT_JOIN_SETTINGS.sameOwnerPolicy, overridden: cur.sameOwnerPolicy !== DEFAULT_JOIN_SETTINGS.sameOwnerPolicy },
        { key: 'sameOwnerMax', label: '每人最多几个 bot', value: cur.sameOwnerMax, default: DEFAULT_JOIN_SETTINGS.sameOwnerMax, overridden: cur.sameOwnerMax !== DEFAULT_JOIN_SETTINGS.sameOwnerMax }
      ],
      note: '自动：成员的新 bot 用已接入的 bot 的令牌申请、而且主人对得上时，直接批准（审计记 join.auto_approved）。人工：一律等管理员批准。超过上限的也等管理员批准。',
      updatedAt: updated?.updatedAt ?? null,
      updatedBy: updated?.updatedBy ?? null
    }
  }

  /** 全部恢复默认（POST settings/join/reset）。 */
  reset(admin: string, reason: string | undefined, ctx: Ctx) {
    return this.update(admin, { sameOwnerPolicy: null, sameOwnerMax: null }, reason, ctx)
  }

  /** values：{ sameOwnerPolicy?: 'auto' | 'manual' | null, sameOwnerMax?: 1～1000 | null }，null = 恢复默认；至少给一项。 */
  async update(admin: string, values: unknown, reason: string | undefined, ctx: Ctx) {
    if (values === null || typeof values !== 'object' || Array.isArray(values)) throw bad('values 要是对象：{ "sameOwnerPolicy": "manual", "sameOwnerMax": 10 }（null = 恢复默认）')
    const entries = Object.entries(values as Record<string, unknown>)
    if (entries.length === 0) throw bad('没有要改的项')
    const next: Partial<Record<keyof JoinSettingsValues, unknown>> = {}
    for (const [key, raw] of entries) {
      if (key === 'sameOwnerPolicy') {
        if (raw !== null && !isPolicy(raw)) throw bad('sameOwnerPolicy 应为 auto | manual（或 null 恢复默认）')
      } else if (key === 'sameOwnerMax') {
        if (raw !== null && !isMax(raw)) throw bad(`sameOwnerMax 应为 1～${MAX_LIMIT} 的整数（或 null 恢复默认）`)
      } else throw bad(`不认识的设置项：${key}`)
      next[key] = raw
    }
    const before = await readJoinSettings(this.store)
    const after: JoinSettingsValues = { sameOwnerPolicy: (next.sameOwnerPolicy === undefined ? before.sameOwnerPolicy : (next.sameOwnerPolicy ?? DEFAULT_JOIN_SETTINGS.sameOwnerPolicy)) as SameOwnerPolicy, sameOwnerMax: (next.sameOwnerMax === undefined ? before.sameOwnerMax : (next.sameOwnerMax ?? DEFAULT_JOIN_SETTINGS.sameOwnerMax)) as number }
    const changed = (Object.keys(after) as Array<keyof JoinSettingsValues>).filter(k => after[k] !== before[k])
    if (changed.length > 0) {
      const at = this.now().toISOString()
      await this.store.transaction(async tx => {
        for (const [key, name] of [['sameOwnerPolicy', JOIN_POLICY_KEY], ['sameOwnerMax', JOIN_MAX_KEY]] as const) {
          if (!changed.includes(key)) continue
          if (after[key] === DEFAULT_JOIN_SETTINGS[key]) await tx.systemSettings.delete(name) // 和默认值一样 = 不存
          else await tx.systemSettings.put({ key: name, value: after[key], updatedAt: at, updatedBy: admin })
        }
      })
      void this.audit.append('admin.settings.updated', ctx, { admin, section: 'join', before, after, ...(reason ? { reason } : {}) })
    }
    return { ...(await this.view()), changed }
  }
}
