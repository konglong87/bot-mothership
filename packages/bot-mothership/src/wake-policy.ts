import { CollabError } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import type { BotSettings, Kind } from './model.ts'
import { WAKE_BUDGET_MAX, WAKE_BUDGET_MIN, parseWakeBudget } from './settings.ts'
import type { BotSettingsService } from './settings.ts'
import type { MothershipStore } from './store/types.ts'

/**
 * 母舰什么时候给 bot 按门铃（唤醒它）：两道闸，都在母舰这边判断，不用改插件——旧插件收不到门铃就不会被唤醒。
 *  1. 自动接单档位：手动（pickup = manual）的 bot，交接（handoff）不按门铃，消息留在收件箱，另外通知主人。
 *  2. 每天唤醒预算：每个 bot 每天最多被唤醒 N 次（默认 30），超了当天不再按门铃，消息照样留着，第二天自动恢复。
 * 「唤醒」的口径和后台总览的「今天唤醒」一样：发给 bot 的消息被领取的次数。预算按服务器本地时间的自然日算。
 * 管理员公告和系统消息不受这两道闸限制（和勿扰一样）；bot 自己去读收件箱（inbox_pull）也不受限，限的只是母舰主动按门铃。
 */
export const DEFAULT_DAILY_WAKE_BUDGET = 30
export const WAKE_SETTING_KEY = 'wakeBudget'

/** 服务器本地时间今天 0 点（ISO）。和后台总览的「今天」同一个算法。 */
export const startOfToday = (d: Date): string => new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString()

/** manual = 主人设了手动接单（只拦交接）；budget = 今天的唤醒预算用完。 */
export type BellBlock = 'manual' | 'budget'

const bad = (message: string) => new CollabError('BAD_INPUT', message)

export class WakePolicy {
  private readonly store: MothershipStore
  private readonly settings: BotSettingsService
  private readonly audit: MothershipAudit
  private readonly now: () => Date
  private globalBudget = DEFAULT_DAILY_WAKE_BUDGET

  constructor(store: MothershipStore, settings: BotSettingsService, audit: MothershipAudit, now: () => Date = () => new Date()) {
    this.store = store
    this.settings = settings
    this.audit = audit
    this.now = now
  }

  /** 母舰启动时把管理员改过的全局默认读进来。 */
  async load(): Promise<void> {
    const row = await this.store.systemSettings.get(WAKE_SETTING_KEY)
    const v = (row?.value as { dailyDefault?: unknown } | undefined)?.dailyDefault
    this.globalBudget = typeof v === 'number' && Number.isInteger(v) && v >= WAKE_BUDGET_MIN && v <= WAKE_BUDGET_MAX ? v : DEFAULT_DAILY_WAKE_BUDGET
  }

  /** 全局默认的每天唤醒上限。 */
  get dailyDefault(): number {
    return this.globalBudget
  }

  /** 这个 bot 的上限：它自己的（管理员单独设的）→ 全局默认。 */
  budgetOf(s: Pick<BotSettings, 'wakeBudget'>): number {
    return s.wakeBudget ?? this.globalBudget
  }

  /** 今天已经被唤醒了几次。 */
  async usedToday(botId: string): Promise<number> {
    return (await this.store.messages.wakeupCounts(startOfToday(this.now()), `bot:${botId}`)).get(`bot:${botId}`) ?? 0
  }

  /** 所有 bot 今天被唤醒的次数（一次查完）。 */
  async usedTodayAll(): Promise<Map<string, number>> {
    return new Map([...(await this.store.messages.wakeupCounts(startOfToday(this.now()))).entries()].map(([k, n]) => [k.replace(/^bot:/, ''), n]))
  }

  /** 这个 bot 现在按门铃的判断（一次查好设置和今天的次数，再按消息类型问）：给定消息类型，能按返回 undefined，不能返回原因。调用方先排除管理员公告和系统消息。 */
  async verdict(botId: string): Promise<(kind: Kind) => BellBlock | undefined> {
    const s = await this.settings.get(botId)
    const over = (await this.usedToday(botId)) >= this.budgetOf(s)
    return kind => (kind === 'handoff' && s.pickup === 'manual' ? 'manual' : over ? 'budget' : undefined)
  }

  /** 这类消息现在能不能给这个 bot 按门铃；不能返回原因。 */
  async block(botId: string, kind: Kind): Promise<BellBlock | undefined> {
    return (await this.verdict(botId))(kind)
  }

  // ---------- 后台「设置」页：全局默认 ----------

  async view() {
    const row = await this.store.systemSettings.get(WAKE_SETTING_KEY)
    return {
      settings: [
        {
          key: 'dailyDefault',
          label: '每个 bot 每天最多被唤醒几次（全局默认）',
          unit: '次',
          min: WAKE_BUDGET_MIN,
          max: WAKE_BUDGET_MAX,
          value: this.globalBudget,
          default: DEFAULT_DAILY_WAKE_BUDGET,
          overridden: this.globalBudget !== DEFAULT_DAILY_WAKE_BUDGET
        }
      ],
      note: '超出后当天不再给这个 bot 按门铃，消息照样留在收件箱，第二天自动恢复。单个 bot 的上限可以在它的详情页单独改（优先于这里）。',
      updatedAt: row?.updatedAt ?? null,
      updatedBy: row?.updatedBy ?? null
    }
  }

  /** values：{ dailyDefault: 整数 }，null = 恢复默认。 */
  async update(admin: string, values: unknown, reason: string | undefined, ctx: Ctx) {
    if (values === null || typeof values !== 'object' || Array.isArray(values)) throw bad('values 要是对象：{ "dailyDefault": 30 }（null = 恢复默认）')
    const entries = Object.entries(values as Record<string, unknown>)
    if (entries.length === 0) throw bad('没有要改的项')
    let next: number | null = null
    for (const [key, raw] of entries) {
      if (key !== 'dailyDefault') throw bad(`不认识的设置项：${key}`)
      next = raw === null ? null : parseWakeBudget(raw, 'dailyDefault')
    }
    return this.commit(admin, next, reason, ctx)
  }

  reset(admin: string, reason: string | undefined, ctx: Ctx) {
    return this.commit(admin, null, reason, ctx)
  }

  private async commit(admin: string, next: number | null, reason: string | undefined, ctx: Ctx) {
    const before = this.globalBudget
    const after = next ?? DEFAULT_DAILY_WAKE_BUDGET
    const changed = before === after ? [] : ['dailyDefault']
    if (changed.length > 0) {
      await this.store.transaction(async tx => {
        if (after === DEFAULT_DAILY_WAKE_BUDGET) await tx.systemSettings.delete(WAKE_SETTING_KEY)
        else await tx.systemSettings.put({ key: WAKE_SETTING_KEY, value: { dailyDefault: after }, updatedAt: this.now().toISOString(), updatedBy: admin })
      })
      this.globalBudget = after
      void this.audit.append('admin.settings.updated', ctx, { admin, section: 'wake-budget', before: { dailyDefault: before }, after: { dailyDefault: after }, ...(reason ? { reason } : {}) })
    }
    return { ...(await this.view()), changed }
  }
}
