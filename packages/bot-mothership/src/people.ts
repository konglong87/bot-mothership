import { CollabError } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import type { MothershipStore, PersonRow, Tx } from './store/types.ts'

/**
 * 「人」：bot 的主人。编号（id）就是 bot 上的 owner 字符串，唯一标识、不会变；显示名是给人看的（后台各处显示「显示名（编号）」，
 * 两者相同只显示一个）。bot 注册（命令行 register、设备码批准）时如果这个人还不存在，自动建一条，显示名默认等于编号；
 * 管理员可以在批准时填、也可以之后改（PATCH /admin/v1/people/:id，写审计 admin.person.renamed）。
 */
export const MAX_PERSON_NAME = 32

/** 显示名：去掉首尾空格，1～32 个字符（按字符数，汉字算 1 个），不能有控制字符。 */
export function parsePersonName(raw: unknown): string {
  if (typeof raw !== 'string') throw new CollabError('BAD_INPUT', '显示名要是文字')
  const name = raw.trim()
  const n = [...name].length
  if (n < 1 || n > MAX_PERSON_NAME) throw new CollabError('BAD_INPUT', `显示名要 1～${MAX_PERSON_NAME} 个字（去掉首尾空格后），现在是 ${n} 个`)
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) throw new CollabError('BAD_INPUT', '显示名里不能有控制字符')
  return name
}

/** 「显示名（编号）」；两者相同只显示一个。 */
export const personLabel = (id: string, name?: string | null): string => (name && name !== id ? `${name}（${id}）` : id)

export class People {
  private readonly store: MothershipStore
  private readonly audit: MothershipAudit
  private readonly now: () => Date

  constructor(store: MothershipStore, audit: MothershipAudit, now: () => Date) {
    this.store = store
    this.audit = audit
    this.now = now
  }

  /** 编号 → 显示名（没有这个人就没有这一项）。 */
  async names(): Promise<Map<string, string>> {
    return new Map((await this.store.people.list()).map(p => [p.id, p.displayName]))
  }

  async list(): Promise<PersonRow[]> {
    return this.store.people.list()
  }

  /**
   * 确保这个人存在（注册 bot 时调用，可以在事务里）：不存在就建，显示名 = displayName ?? 编号。
   * 已经存在、又给了新的显示名且和现在的不一样：改名。返回 { person, renamedFrom }（renamedFrom 有值 = 这次改了名）。
   */
  async ensure(id: string, displayName: string | undefined, tx?: Tx): Promise<{ person: PersonRow; created: boolean; renamedFrom: string | null }> {
    const repo = (tx ?? this.store).people
    const name = displayName === undefined ? undefined : parsePersonName(displayName)
    const at = this.now().toISOString()
    const cur = await repo.get(id)
    if (!cur) {
      const person: PersonRow = { id, displayName: name ?? id, createdAt: at, updatedAt: at }
      await repo.insert(person)
      return { person, created: true, renamedFrom: null }
    }
    if (name !== undefined && name !== cur.displayName) {
      await repo.rename(id, name, at)
      return { person: { ...cur, displayName: name, updatedAt: at }, created: false, renamedFrom: cur.displayName }
    }
    return { person: cur, created: false, renamedFrom: null }
  }

  /** 管理员改显示名：写审计 admin.person.renamed（改前改后、管理员）。 */
  async rename(id: string, displayName: unknown, admin: string, ctx: Ctx): Promise<{ person: PersonRow; changed: boolean }> {
    const name = parsePersonName(displayName)
    const result = await this.store.transaction(async tx => {
      const cur = await tx.people.get(id)
      if (!cur) throw new CollabError('UNKNOWN_PERSON', `没有这个人：${id}`)
      if (cur.displayName === name) return { person: cur, changed: false, before: cur.displayName }
      const at = this.now().toISOString()
      await tx.people.rename(id, name, at)
      return { person: { ...cur, displayName: name, updatedAt: at }, changed: true, before: cur.displayName }
    })
    if (result.changed) void this.audit.append('admin.person.renamed', ctx, { admin, person: id, before: result.before, after: name })
    return { person: result.person, changed: result.changed }
  }
}
