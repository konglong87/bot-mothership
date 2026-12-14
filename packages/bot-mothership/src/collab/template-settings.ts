import { createHash } from 'node:crypto'
import type { MothershipAudit } from '../audit.ts'
import type { MothershipStore, Tx } from '../store/types.ts'
import { ARTIFACT_TYPES, CollabError } from './types.ts'
import type { Ctx } from './types.ts'
import { TEMPLATE_LIMITS, TEMPLATE_ROLES, TemplateInvalid, builtinTemplate, canonicalTemplate, checkTemplate, effectiveTemplates, isBuiltinTemplate } from './templates.ts'
import type { FlowTemplate } from './templates.ts'

/**
 * 后台「流程模板」的编辑：新建、保存、启用 / 停用、恢复内置、删除自建。
 * 存 system_settings 的 `tasks.templates`（一个数组，不加迁移）：
 *   · 带完整步骤的行 = 整份替换同 id 的内置模板（「已修改」），或是自建模板；
 *   · 只有 id 的行（没有 steps）= 内置模板没改内容，只记停用 / 谁什么时候动过（恢复内置、改回和内置一样时也留这样一行）。
 * 每份模板自己带 updatedAt / updatedBy：保存要带 baseUpdatedAt（编辑页打开时看到的），对不上说明别人刚改过，返回 409，不覆盖。
 * 每次改动写审计（admin.settings.updated，section = task-templates），记改前改后的摘要（名称、步骤数、是否启用、内容指纹）和理由，不记步骤正文。
 */
export const TEMPLATES_KEY = 'tasks.templates'

const bad = (message: string) => new CollabError('BAD_INPUT', message)
const notFound = (id: string) => new CollabError('TEMPLATE_NOT_FOUND', `没有流程模板 ${id}`)
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

export interface TemplateView extends Omit<FlowTemplate, 'enabled' | 'updatedAt' | 'updatedBy'> {
  /** 内置（b-feature 等四个）：能改、能恢复，不能删。 */
  builtin: boolean
  /** 内置模板的内容被改过（和内置的不一样）。自建模板永远是 false。 */
  modified: boolean
  enabled: boolean
  /** 用这个模板提过计划的任务数（父任务）。 */
  usedBy: number
  updatedAt: string | null
  updatedBy: string | null
}

export interface TemplateSettingsDeps {
  store: MothershipStore
  audit: MothershipAudit
  now: () => Date
  /** 每个模板被多少个任务用过（TaskService.templateUsage）。 */
  usage: () => Promise<Record<string, number>>
}

type Row = Record<string, unknown>
const rowsOf = (value: unknown): unknown[] => (Array.isArray(value) ? [...value] : [])
const rowId = (r: unknown): unknown => (isObject(r) ? r.id : undefined)

/** 审计里的摘要：名称、步骤数、启用、内容指纹；不含步骤标题、说明这些正文。 */
const summary = (t: FlowTemplate) => ({ name: t.name, steps: t.steps.length, enabled: t.enabled !== false, digest: createHash('sha256').update(canonicalTemplate(t)).digest('hex').slice(0, 12) })

export class TemplateSettings {
  private readonly d: TemplateSettingsDeps
  constructor(deps: TemplateSettingsDeps) {
    this.d = deps
  }

  private async rows(tx: Pick<Tx, 'systemSettings'> = this.d.store): Promise<unknown[]> {
    return rowsOf((await tx.systemSettings.get(TEMPLATES_KEY))?.value)
  }

  /** 现在生效的模板（内置 + 后台覆盖；停用的也在里面，用的人自己看 enabled）。 */
  async effective(): Promise<FlowTemplate[]> {
    return effectiveTemplates(await this.rows())
  }

  private view(t: FlowTemplate, usage: Record<string, number>): TemplateView {
    const builtin = isBuiltinTemplate(t.id)
    const orig = builtinTemplate(t.id)
    return {
      ...t,
      enabled: t.enabled !== false,
      builtin,
      modified: builtin && !!orig && canonicalTemplate(t) !== canonicalTemplate(orig),
      usedBy: usage[t.id] ?? 0,
      updatedAt: t.updatedAt ?? null,
      updatedBy: t.updatedBy ?? null
    }
  }

  async list() {
    const usage = await this.d.usage()
    return { templates: (await this.effective()).map(t => this.view(t, usage)), roles: [...TEMPLATE_ROLES], artifacts: [...ARTIFACT_TYPES], limits: TEMPLATE_LIMITS }
  }

  private async one(id: string) {
    const t = (await this.effective()).find(x => x.id === id)
    if (!t) throw notFound(id)
    return this.view(t, await this.d.usage())
  }

  /** 新建或保存。body = 整个模板 + reason? + baseUpdatedAt（编辑页打开时看到的 updatedAt；新建、或内置模板还没人动过就是 null）+ create?（新建 / 复制写 true：编号已经存在就 409 TEMPLATE_EXISTS，不会当成一次编辑把它覆盖掉）。 */
  async save(admin: string, id: string, body: Record<string, unknown>, ctx: Ctx) {
    if (body.id !== undefined && body.id !== id) throw new TemplateInvalid([{ path: 'id', message: '编号和请求地址里的编号不一样' }])
    const checked = checkTemplate({ ...body, id })
    if (!checked.template) throw new TemplateInvalid(checked.problems)
    const next = checked.template
    const reason = reasonOf(body.reason)
    const base = body.baseUpdatedAt
    if (body.create !== undefined && typeof body.create !== 'boolean') throw bad('create 要写 true 或 false')
    const create = body.create === true
    if (base !== undefined && base !== null && typeof base !== 'string') throw bad('baseUpdatedAt 要是文字或 null')
    const at = this.d.now().toISOString()

    const out = await this.d.store.transaction(async tx => {
      const rows = await this.rows(tx)
      const cur = effectiveTemplates(rows).find(t => t.id === id)
      // 新建 / 复制：编号已经被占用（内置模板没改过时 updatedAt 也是 null，不能靠 baseUpdatedAt 认出来）
      if (create && cur) throw new CollabError('TEMPLATE_EXISTS', `编号 ${id} 已经被占用（${isBuiltinTemplate(id) ? '内置模板' : '已有的模板'}「${cur.name}」），请换一个编号；要改它请去编辑`)
      if (cur) {
        if (base === undefined || (base ?? null) !== (cur.updatedAt ?? null)) throw new CollabError('TEMPLATE_CONFLICT', '别人刚改过这份模板，请刷新页面再改（你这次的修改没有保存）')
      } else if (base !== undefined && base !== null) throw new CollabError('TEMPLATE_CONFLICT', '这份模板刚被别人删掉了，请刷新页面')
      if (cur && canonicalTemplate(cur) === canonicalTemplate(next)) return { changed: false, created: false, before: cur, after: cur }
      const orig = builtinTemplate(id)
      const keep = cur?.enabled === false ? { enabled: false } : {}
      const meta = { updatedAt: at, updatedBy: admin }
      // 改回和内置一样：只留一行「只有 id」的记录（保留停用状态和修改人）
      const row: Row = orig && canonicalTemplate(orig) === canonicalTemplate(next) ? { id, ...keep, ...meta } : { ...next, ...keep, ...meta }
      const nextRows = replaceRow(rows, id, row)
      await tx.systemSettings.put({ key: TEMPLATES_KEY, value: nextRows, updatedAt: at, updatedBy: admin })
      return { changed: true, created: !cur, before: cur, after: effectiveTemplates(nextRows).find(t => t.id === id) }
    })
    if (out.changed) this.record(admin, ctx, out.created ? 'create' : 'save', id, reason, out.before, out.after)
    return { ok: true as const, changed: out.changed, created: out.created, template: await this.one(id) }
  }

  async setEnabled(admin: string, id: string, enabled: boolean, ctx: Ctx, reason?: string) {
    const at = this.d.now().toISOString()
    const out = await this.d.store.transaction(async tx => {
      const rows = await this.rows(tx)
      const cur = effectiveTemplates(rows).find(t => t.id === id)
      if (!cur) throw notFound(id)
      if ((cur.enabled !== false) === enabled) return { changed: false, before: cur, after: cur }
      const existing = rows.find(r => rowId(r) === id)
      const base: Row = isObject(existing) ? { ...existing } : { id }
      delete base.enabled
      const nextRows = replaceRow(rows, id, { ...base, ...(enabled ? {} : { enabled: false }), updatedAt: at, updatedBy: admin })
      await tx.systemSettings.put({ key: TEMPLATES_KEY, value: nextRows, updatedAt: at, updatedBy: admin })
      return { changed: true, before: cur, after: effectiveTemplates(nextRows).find(t => t.id === id) }
    })
    if (out.changed) this.record(admin, ctx, enabled ? 'enable' : 'disable', id, reason, out.before, out.after)
    return { ok: true as const, changed: out.changed, template: await this.one(id) }
  }

  /** 恢复内置：内容回到内置的写法（启用 / 停用状态不动）。自建模板不能恢复。 */
  async restore(admin: string, id: string, ctx: Ctx, reason?: string) {
    const orig = builtinTemplate(id)
    if (!orig) {
      if (!(await this.effective()).some(t => t.id === id)) throw notFound(id)
      throw new CollabError('TEMPLATE_CUSTOM', `${id} 是自建模板，没有可以恢复的内置版本；不要了可以删除`)
    }
    const at = this.d.now().toISOString()
    const out = await this.d.store.transaction(async tx => {
      const rows = await this.rows(tx)
      const cur = effectiveTemplates(rows).find(t => t.id === id)!
      if (canonicalTemplate(cur) === canonicalTemplate(orig)) return { changed: false, before: cur, after: cur }
      const nextRows = replaceRow(rows, id, { id, ...(cur.enabled === false ? { enabled: false } : {}), updatedAt: at, updatedBy: admin })
      await tx.systemSettings.put({ key: TEMPLATES_KEY, value: nextRows, updatedAt: at, updatedBy: admin })
      return { changed: true, before: cur, after: effectiveTemplates(nextRows).find(t => t.id === id) }
    })
    if (out.changed) this.record(admin, ctx, 'restore', id, reason, out.before, out.after)
    return { ok: true as const, changed: out.changed, template: await this.one(id) }
  }

  /** 删除自建模板（有任务正在用也能删：计划里存了模板的快照）。内置模板不能删。 */
  async remove(admin: string, id: string, ctx: Ctx, reason?: string) {
    if (isBuiltinTemplate(id)) throw new CollabError('TEMPLATE_BUILTIN', `${id} 是内置模板，不能删除（改乱了可以「恢复内置」，不想用可以停用）`)
    const at = this.d.now().toISOString()
    const before = await this.d.store.transaction(async tx => {
      const rows = await this.rows(tx)
      const cur = effectiveTemplates(rows).find(t => t.id === id)
      if (!cur) throw notFound(id)
      const left = rows.filter(r => rowId(r) !== id)
      if (left.length === 0) await tx.systemSettings.delete(TEMPLATES_KEY)
      else await tx.systemSettings.put({ key: TEMPLATES_KEY, value: left, updatedAt: at, updatedBy: admin })
      return cur
    })
    this.record(admin, ctx, 'delete', id, reason, before, undefined)
    return { ok: true as const, removed: id }
  }

  private record(admin: string, ctx: Ctx, action: string, id: string, reason: string | undefined, before: FlowTemplate | undefined, after: FlowTemplate | undefined): void {
    void this.d.audit.append('admin.settings.updated', ctx, { admin, section: 'task-templates', action, id, before: before ? summary(before) : null, after: after ? summary(after) : null, ...(reason ? { reason } : {}) })
  }
}

function replaceRow(rows: unknown[], id: string, row: Row): unknown[] {
  const i = rows.findIndex(r => rowId(r) === id)
  if (i < 0) return [...rows, row]
  const out = [...rows]
  out[i] = row
  return out
}

function reasonOf(v: unknown): string | undefined {
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'string') throw bad('reason 要是文字')
  const t = v.trim()
  if ([...t].length > 300) throw bad('理由最多 300 个字')
  return t || undefined
}

/**
 * 后台接口（seg = /admin/v1 之后的路径分段；不认识返回 undefined，让别的路由继续）：
 *   GET    /task-templates                 全部模板（含 builtin / modified / enabled / usedBy / updatedAt / updatedBy）和可选的角色、产物
 *   PUT    /task-templates/:id             新建或保存：整个模板 + reason? + baseUpdatedAt（对不上 409）+ create?（新建 / 复制写 true，编号已存在 → 409 TEMPLATE_EXISTS）
 *   POST   /task-templates/:id/enable      启用
 *   POST   /task-templates/:id/disable     停用
 *   POST   /task-templates/:id/restore     恢复内置（只给内置模板）
 *   DELETE /task-templates/:id             删除（只给自建模板）
 */
export async function adminTemplatesRoute(settings: TemplateSettings, method: string, seg: string[], body: Record<string, unknown>, admin: string, ctx: Ctx): Promise<unknown | undefined> {
  if (seg[0] !== 'task-templates') return undefined
  if (seg.length === 1 && method === 'GET') return settings.list()
  const id = seg[1]
  if (!id) return undefined
  if (seg.length === 2 && method === 'PUT') return settings.save(admin, id, body, ctx)
  if (seg.length === 2 && method === 'DELETE') return settings.remove(admin, id, ctx, reasonOf(body.reason))
  if (seg.length === 3 && method === 'POST') {
    if (seg[2] === 'enable') return settings.setEnabled(admin, id, true, ctx, reasonOf(body.reason))
    if (seg[2] === 'disable') return settings.setEnabled(admin, id, false, ctx, reasonOf(body.reason))
    if (seg[2] === 'restore') return settings.restore(admin, id, ctx, reasonOf(body.reason))
  }
  return undefined
}
