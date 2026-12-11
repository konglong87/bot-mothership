import { BrandingSchema } from './branding.ts'
import type { Branding } from './branding.ts'
import { CollabError } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import type { MothershipStore } from './store/types.ts'

/**
 * 后台「设置 → 品牌名」：管理员在页面上改团队给产品起的名字（例如「XX AI 团队」），马上生效、不用重启。
 * 第一期只改 name；botTerm、logoUrl、color 仍在配置文件 `mothership.branding` 里配。
 * 存数据库（system_settings，键 branding，值 { name }），优先级高于配置文件；和配置一样 = 不存（恢复默认）。
 * `GET /v1/branding`、`GET /v1/public/info` 的 name、`/admin/branding.json` 都读合并后的结果（effective）。
 */
export const BRANDING_KEY = 'branding'
export const DEFAULT_BRAND_NAME = '母舰'

const bad = (message: string) => new CollabError('BAD_INPUT', message)
const NameSchema = BrandingSchema.shape.name!.unwrap()

export class BrandingSettings {
  /** 配置文件里的品牌（`mothership.branding`）。 */
  base: Branding = {}
  private readonly store: MothershipStore
  private readonly audit: MothershipAudit
  private readonly now: () => Date

  constructor(store: MothershipStore, audit: MothershipAudit, now: () => Date) {
    this.store = store
    this.audit = audit
    this.now = now
  }

  private async stored(): Promise<string | undefined> {
    const row = await this.store.systemSettings.get(BRANDING_KEY)
    const parsed = NameSchema.safeParse((row?.value as { name?: unknown } | undefined)?.name)
    return parsed.success ? parsed.data : undefined
  }

  /** 合并后的品牌：配置文件的底子，后台改过的名字盖在上面。 */
  async effective(): Promise<Branding> {
    const name = await this.stored()
    return name ? { ...this.base, name } : { ...this.base }
  }

  async view() {
    const row = await this.store.systemSettings.get(BRANDING_KEY)
    const value = (await this.effective()).name ?? DEFAULT_BRAND_NAME
    const def = this.base.name ?? DEFAULT_BRAND_NAME
    return {
      settings: [{ key: 'name', label: '团队名（品牌名）', value, default: def, overridden: value !== def }],
      note: '会显示在管理后台标题、成员侧栏的入口和面板标题上。后台马上用新名字；成员的 DS Bot 里约半分钟内跟着变（点面板的刷新马上变）。',
      updatedAt: row?.updatedAt ?? null,
      updatedBy: row?.updatedBy ?? null
    }
  }

  /** values：{ name: '星河协作台' | null }，null = 恢复默认。 */
  async update(admin: string, values: unknown, reason: string | undefined, ctx: Ctx) {
    if (values === null || typeof values !== 'object' || Array.isArray(values)) throw bad('values 要是对象：{ "name": "星河协作台" }（null = 恢复默认）')
    const entries = Object.entries(values as Record<string, unknown>)
    if (entries.length === 0) throw bad('没有要改的项')
    let next: string | null = null
    for (const [key, raw] of entries) {
      if (key !== 'name') throw bad(`不认识的设置项：${key}（现在只能改 name）`)
      if (raw === null) continue
      const parsed = NameSchema.safeParse(raw)
      if (!parsed.success) throw bad(`name：${parsed.error.issues[0]?.message ?? '不合法'}（1～40 个字，不含控制字符）`)
      next = parsed.data
    }
    return this.commit(admin, next, reason, ctx)
  }

  reset(admin: string, reason: string | undefined, ctx: Ctx) {
    return this.commit(admin, null, reason, ctx)
  }

  private async commit(admin: string, next: string | null, reason: string | undefined, ctx: Ctx) {
    const before = (await this.effective()).name ?? DEFAULT_BRAND_NAME
    const after = next ?? this.base.name ?? DEFAULT_BRAND_NAME
    const changed = before === after ? [] : ['name']
    if (changed.length > 0) {
      await this.store.transaction(async tx => {
        if (next === null || next === this.base.name) await tx.systemSettings.delete(BRANDING_KEY)
        else await tx.systemSettings.put({ key: BRANDING_KEY, value: { name: next }, updatedAt: this.now().toISOString(), updatedBy: admin })
      })
      void this.audit.append('admin.settings.updated', ctx, { admin, section: 'branding', before: { name: before }, after: { name: after }, ...(reason ? { reason } : {}) })
    }
    return { ...(await this.view()), changed }
  }
}
