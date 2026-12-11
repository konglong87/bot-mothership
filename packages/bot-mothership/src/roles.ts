import { CollabError } from './collab/types.ts'
import { LEGACY_ROLES, ROUTE_STEPS } from './model.ts'
import type { RoleRow, RouteStep } from './model.ts'
import { StoreConflictError } from './store/types.ts'
import type { MothershipStore, Tx } from './store/types.ts'

/** 角色 key：小写字母开头，字母数字和连字符，最长 32（和路径、名录筛选、`role:<key>` 寻址都兼容）。 */
export const ROLE_KEY = /^[a-z][a-z0-9-]{0,31}$/

const noControl = (s: string): boolean => !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(s)

/**
 * 角色清单：管理员在后台维护（默认 product / ui-design / frontend / backend / qa / review / assistant，可改可加）。
 * 角色只影响三件事：名录里怎么分组和显示、`role:<key>` 寻址、协作层路由里「谁担任设计 / 开发 / 审核」（清单项的 step）。不做权限矩阵。
 * 旧版本写死的 requirement / design / dev 仍然认（已有 bot 和老插件不用改），不出现在清单里。
 */
export class Roles {
  private readonly store: MothershipStore

  constructor(store: MothershipStore) {
    this.store = store
  }

  list(): Promise<RoleRow[]> {
    return this.store.roles.list()
  }

  /** 清单里的，或者旧版写死的（旧版的环节和 key 同名）。在事务里调用要传 tx（SQLite 单连接，事务里不能再用外面的仓库）。 */
  async get(key: string, tx?: Tx): Promise<RoleRow | undefined> {
    const row = await (tx ?? this.store).roles.get(key)
    if (row) return row
    return key in LEGACY_ROLES ? { key, label: LEGACY_ROLES[key]!, description: '旧版角色（兼容）', step: key as RouteStep } : undefined
  }

  async has(key: string, tx?: Tx): Promise<boolean> {
    return !!(await this.get(key, tx))
  }

  async mustGet(key: string, tx?: Tx): Promise<RoleRow> {
    const row = await this.get(key, tx)
    if (!row) throw new CollabError('BAD_ROLE', `角色「${key}」不在角色清单里（现有：${(await (tx ?? this.store).roles.list()).map(r => r.key).join(' | ')}）`)
    return row
  }

  /** 这个角色担任协作层的哪个环节（没有 = 不参与路由）。 */
  async stepOf(key: string, tx?: Tx): Promise<RouteStep | null> {
    return (await this.get(key, tx))?.step ?? null
  }

  /** 关键链路角色（审核、需求检查、总管）只能由托管 bot 担任：key 是 review / req_review / lead，或清单里标明担任这两个环节。 */
  async isCritical(key: string, tx?: Tx): Promise<boolean> {
    const step = await this.stepOf(key, tx)
    return key === 'review' || key === 'req_review' || key === 'lead' || step === 'review' || step === 'req_review'
  }

  /** 担任某个环节的所有角色 key（清单里标了这个环节的，加上同名的旧版角色）。 */
  async keysForStep(step: RouteStep): Promise<string[]> {
    return [...new Set([...(await this.list()).filter(r => r.step === step).map(r => r.key), step])]
  }

  private parse(input: { key?: unknown; label?: unknown; description?: unknown; step?: unknown }, create: boolean): { key: string; label?: string; description?: string; step?: RouteStep | null } {
    const out: { key: string; label?: string; description?: string; step?: RouteStep | null } = { key: '' }
    if (create) {
      if (typeof input.key !== 'string' || !ROLE_KEY.test(input.key)) throw new CollabError('BAD_INPUT', 'key 要是小写字母开头、只含小写字母 / 数字 / 连字符、最长 32 的英文标识，例如 data-analyst')
      out.key = input.key
    }
    if (input.label !== undefined || create) {
      const label = typeof input.label === 'string' ? input.label.trim() : ''
      if (!label || [...label].length > 30 || !noControl(label)) throw new CollabError('BAD_INPUT', 'label（显示名）要是 1～30 个字')
      out.label = label
    }
    if (input.description !== undefined) {
      const d = typeof input.description === 'string' ? input.description.trim() : ''
      if ([...d].length > 200 || !noControl(d)) throw new CollabError('BAD_INPUT', 'description 最多 200 个字')
      out.description = d
    }
    if (input.step !== undefined) {
      if (input.step !== null && !(ROUTE_STEPS as readonly unknown[]).includes(input.step)) throw new CollabError('BAD_INPUT', `step 要是 ${ROUTE_STEPS.join(' | ')} 或 null（不参与路由）`)
      out.step = input.step as RouteStep | null
    }
    return out
  }

  async add(input: { key?: unknown; label?: unknown; description?: unknown; step?: unknown }): Promise<RoleRow> {
    const p = this.parse(input, true)
    if (p.key in LEGACY_ROLES) throw new CollabError('ROLE_EXISTS', `${p.key} 是旧版保留的角色名，请换一个 key`)
    const row: RoleRow = { key: p.key, label: p.label!, description: p.description ?? '', step: p.step ?? null }
    try {
      await this.store.roles.insert(row)
    } catch (error) {
      if (error instanceof StoreConflictError) throw new CollabError('ROLE_EXISTS', `角色 ${p.key} 已经在清单里了`)
      throw error
    }
    return row
  }

  async update(key: string, input: { label?: unknown; description?: unknown; step?: unknown }): Promise<RoleRow> {
    const p = this.parse(input, false)
    const { key: _k, ...patch } = p
    if (!(await this.store.roles.update(key, patch))) throw new CollabError('NOT_FOUND', `清单里没有角色：${key}`)
    return (await this.store.roles.get(key))!
  }

  /** 删除：还有 bot 在用（或有人申请改成它）就不让删，先把它们改到别的角色。 */
  async remove(key: string): Promise<void> {
    if (!(await this.store.roles.get(key))) throw new CollabError('NOT_FOUND', `清单里没有角色：${key}`)
    const users = (await this.store.bots.list()).filter(b => b.status === 'active' && b.role === key)
    if (users.length) throw new CollabError('ROLE_IN_USE', `还有 ${users.length} 个 bot 是「${key}」（${users.slice(0, 5).map(b => b.id).join('、')}…）：先把它们改到别的角色再删`)
    for (const r of await this.store.roleRequests.list(['pending'], 500)) {
      if (r.role === key) await this.store.roleRequests.update(r.id, { status: 'rejected', decidedBy: 'system', decidedAt: new Date().toISOString(), decisionReason: `角色 ${key} 已从清单里删除` })
    }
    await this.store.roles.delete(key)
  }
}
