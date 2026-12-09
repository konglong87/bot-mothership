import { CollabError } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import type { MothershipStore } from './store/types.ts'

/**
 * 后台「设置 → 查看正文」：管理员看消息正文、文件内容、提示词记录正文时要不要填理由。
 * 测试期默认**不用填**（排查问题要快）：不填理由也能看，审计照写，理由记成「免理由（测试期）」；填了就照样记下来。
 * 正式用的时候在后台关掉，就回到「必须写理由（至少 2 个字）」。存数据库（system_settings，键 viewSettings），马上生效、可以恢复默认、写审计。
 * 配置文件 mothership.viewReasonOptional 只是默认值（不填 = true）。
 */
export const VIEW_SETTING_KEY = 'viewSettings'
/** 免理由查看时写进审计的理由。 */
export const FREE_REASON = '免理由（测试期）'

const bad = (message: string) => new CollabError('BAD_INPUT', message)

export class ViewSettings {
  /** 配置文件里的默认值。 */
  base = true
  private readonly store: MothershipStore
  private readonly audit: MothershipAudit
  private readonly now: () => Date

  constructor(store: MothershipStore, audit: MothershipAudit, now: () => Date) {
    this.store = store
    this.audit = audit
    this.now = now
  }

  /** 现在看正文要不要理由：false = 要。 */
  async reasonOptional(): Promise<boolean> {
    const row = await this.store.systemSettings.get(VIEW_SETTING_KEY)
    const v = (row?.value as { reasonOptional?: unknown } | undefined)?.reasonOptional
    return typeof v === 'boolean' ? v : this.base
  }

  async view() {
    const row = await this.store.systemSettings.get(VIEW_SETTING_KEY)
    const value = await this.reasonOptional()
    return {
      settings: [{ key: 'reasonOptional', label: '测试期：管理员看正文免填理由', value, default: this.base, overridden: value !== this.base }],
      note: `打开后：看消息正文、文件内容、提示词记录正文不用填理由，审计照写（理由记成「${FREE_REASON}」，填了就记填的）。正式使用前请关掉。`,
      updatedAt: row?.updatedAt ?? null,
      updatedBy: row?.updatedBy ?? null
    }
  }

  /** 值：{ reasonOptional: true | false | null }，null = 恢复默认。 */
  async update(admin: string, patch: unknown, reason: string | undefined, ctx: Ctx) {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw bad('values 要是对象：{ "reasonOptional": true }（null = 恢复默认）')
    const entries = Object.entries(patch as Record<string, unknown>)
    if (entries.length === 0) throw bad('没有要改的项')
    let next: boolean | null = null
    for (const [key, raw] of entries) {
      if (key !== 'reasonOptional') throw bad(`不认识的设置项：${key}`)
      if (raw !== null && typeof raw !== 'boolean') throw bad('reasonOptional 应为 true | false（或 null 恢复默认）')
      next = raw
    }
    return this.commit(admin, next, reason, ctx)
  }

  async reset(admin: string, reason: string | undefined, ctx: Ctx) {
    return this.commit(admin, null, reason, ctx)
  }

  private async commit(admin: string, next: boolean | null, reason: string | undefined, ctx: Ctx) {
    const before = await this.reasonOptional()
    const after = next ?? this.base
    const changed = before === after ? [] : ['reasonOptional']
    if (changed.length > 0) {
      await this.store.transaction(async tx => {
        // 和默认值一样 = 不存（恢复默认）；不一样才存
        if (after === this.base) await tx.systemSettings.delete(VIEW_SETTING_KEY)
        else await tx.systemSettings.put({ key: VIEW_SETTING_KEY, value: { reasonOptional: after }, updatedAt: this.now().toISOString(), updatedBy: admin })
      })
      void this.audit.append('admin.settings.updated', ctx, { admin, section: 'viewing', before: { reasonOptional: before }, after: { reasonOptional: after }, ...(reason ? { reason } : {}) })
    }
    return { ...(await this.view()), changed }
  }
}
