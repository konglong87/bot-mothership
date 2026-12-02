import { CollabError } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import { DIRECTORY_MODES } from './model.ts'
import type { MothershipAudit } from './audit.ts'
import type { Registry } from './registry.ts'
import type { MothershipStore } from './store/types.ts'

/**
 * 后台「设置 → 新 bot 默认值」：新注册的 bot 一开始的设置。现在只有一项：名录可见范围（团队可见 / 只给同角色 / 隐藏）。
 * 存进数据库（system_settings，键 newBotDefaults），马上生效、可以恢复默认、写审计。
 * **只影响之后新注册的 bot**：注册那一刻按这个值写进那个 bot 自己的设置（Registry.register），已有的 bot 不变，它们的主人 / 管理员照常能改。
 * 配置文件 mothership.newBotDirectory 只是默认值。
 */
export const NEW_BOT_SETTING_KEY = 'newBotDefaults'

export const DIRECTORY_CHOICES = [
  { value: 'team', label: '团队可见' },
  { value: 'role', label: '只给同角色' },
  { value: 'hidden', label: '隐藏' }
] as const

const bad = (message: string) => new CollabError('BAD_INPUT', message)

export class NewBotDefaults {
  private readonly store: MothershipStore
  private readonly registry: Registry
  private readonly audit: MothershipAudit
  private readonly now: () => Date

  constructor(store: MothershipStore, registry: Registry, audit: MothershipAudit, now: () => Date) {
    this.store = store
    this.registry = registry
    this.audit = audit
    this.now = now
  }

  async view() {
    const row = await this.store.systemSettings.get(NEW_BOT_SETTING_KEY)
    const value = await this.registry.newBotDirectory()
    return {
      settings: [
        {
          key: 'directory',
          label: '新 bot 默认名录可见范围',
          options: DIRECTORY_CHOICES.map(c => ({ ...c })),
          value,
          default: this.registry.baseNewBotDirectory,
          overridden: value !== this.registry.baseNewBotDirectory
        }
      ],
      note: '只影响之后新注册的 bot；已有的 bot 不变（它们的主人和管理员还是能单独改）。',
      updatedAt: row?.updatedAt ?? null,
      updatedBy: row?.updatedBy ?? null
    }
  }

  /** 值：团队可见 / 只给同角色 / 隐藏 的代号，null = 恢复默认。 */
  async update(admin: string, patch: unknown, reason: string | undefined, ctx: Ctx) {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw bad('values 要是对象：{ "directory": "role" }（null = 恢复默认）')
    const entries = Object.entries(patch as Record<string, unknown>)
    if (entries.length === 0) throw bad('没有要改的项')
    let next: string | null | undefined
    for (const [key, raw] of entries) {
      if (key !== 'directory') throw bad(`不认识的设置项：${key}`)
      if (raw !== null && (typeof raw !== 'string' || !(DIRECTORY_MODES as readonly string[]).includes(raw))) throw bad(`directory 应为 ${DIRECTORY_MODES.join(' | ')}（或 null 恢复默认）`)
      next = raw as string | null
    }
    return this.commit(admin, next ?? null, reason, ctx)
  }

  async reset(admin: string, reason: string | undefined, ctx: Ctx) {
    return this.commit(admin, null, reason, ctx)
  }

  private async commit(admin: string, next: string | null, reason: string | undefined, ctx: Ctx) {
    const before = await this.registry.newBotDirectory()
    const after = next ?? this.registry.baseNewBotDirectory
    const changed = before === after ? [] : ['directory']
    if (changed.length > 0) {
      await this.store.transaction(async tx => {
        // 和默认值一样 = 不存（恢复默认）；不一样才存
        if (after === this.registry.baseNewBotDirectory) await tx.systemSettings.delete(NEW_BOT_SETTING_KEY)
        else await tx.systemSettings.put({ key: NEW_BOT_SETTING_KEY, value: { directory: after }, updatedAt: this.now().toISOString(), updatedBy: admin })
      })
      void this.audit.append('admin.settings.updated', ctx, { admin, section: 'new-bot', before: { directory: before }, after: { directory: after }, ...(reason ? { reason } : {}) })
    }
    return { ...(await this.view()), changed }
  }
}
