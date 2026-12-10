import { z } from 'zod'
import { CollabError, SAFE_ID } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import type { ReportItemRow, ReportNodeRow } from './model.ts'
import type { MothershipStore } from './store/types.ts'

/**
 * 来源系统（自动修复、需求机器人、新团队）往母舰上报的「工作项 + 节点」（契约 7.2）。
 * 只是元数据：标题、类型、来源、链接、负责人、仓库，加一条条「到了哪个节点」；不收任何正文。
 * 看板上这些节点只在「还没有产物 / 交接」时决定卡片在哪一列；有产物或交接以它们为准，上报只进时间线（见 work-items.ts）。
 */

export const REPORT_STAGES = ['intake', 'clarify', 'locate', 'confirm', 'dev', 'verify', 'mr', 'done', 'dropped'] as const
export const REPORT_STATES = ['in_progress', 'waiting_human', 'done', 'failed'] as const
export type ReportStage = (typeof REPORT_STAGES)[number]
export type ReportState = (typeof REPORT_STATES)[number]
export const REPORT_KINDS = ['bug', 'requirement'] as const
export const REPORT_SOURCES = ['auto-fix', 'wish', 'team'] as const

/** 节点在看板上的叫法（时间线、卡片用）。 */
export const STAGE_LABEL: Record<ReportStage, string> = { intake: '接单', clarify: '澄清', locate: '定位', confirm: '待确认', dev: '开发', verify: '验证', mr: '提 MR', done: '完成', dropped: '放弃' }
export const STATE_LABEL: Record<ReportState, string> = { in_progress: '进行中', waiting_human: '等人', done: '完成', failed: '失败' }
export const SOURCE_LABEL: Record<string, string> = { 'auto-fix': '自动修复', wish: '需求机器人', team: '新团队' }

export const MAX_NODES_PER_ITEM = 200
const RATE_PER_MINUTE = 120
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/

const bad = (message: string) => new CollabError('BAD_INPUT', message)
const httpsUrl = (max: number) => z.string().max(max).refine(v => /^https:\/\/[^\s]+$/.test(v), '必须是 https 链接')
const SafeId = z.string().regex(SAFE_ID).max(64)

const ItemFields = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
  kind: z.enum(REPORT_KINDS).optional(),
  source: z.enum(REPORT_SOURCES).optional(),
  project: SafeId.optional(),
  repo: z.string().regex(REPO_RE).optional(),
  owner: SafeId.optional(),
  externalId: z.string().min(1).max(100).optional(),
  externalUrl: httpsUrl(500).optional(),
  adminUrl: httpsUrl(500).optional(),
  links: z.array(z.strictObject({ title: z.string().trim().min(1).max(100), url: httpsUrl(500) })).max(5).optional()
})
export type ItemInput = z.infer<typeof ItemFields>

const StatusBody = z.strictObject({
  stage: z.enum(REPORT_STAGES),
  state: z.enum(REPORT_STATES),
  note: z.string().max(200).optional(),
  at: z.string().datetime().optional(),
  round: z.number().int().min(1).max(99).optional(),
  item: ItemFields.optional()
})

const explain = (error: z.ZodError): string => error.issues.map(i => `${i.path.join('.') || '(根)'}：${i.message}`).join('；')

export class WorkItemReports {
  private readonly store: MothershipStore
  private readonly audit: MothershipAudit
  private readonly now: () => Date
  /** 找到这个工作项在产物里的 project（没有产物 = undefined）。 */
  private readonly projectOf: (workItem: string) => Promise<string | undefined>
  private readonly hits = new Map<string, number[]>()

  constructor(store: MothershipStore, audit: MothershipAudit, now: () => Date, projectOf: (workItem: string) => Promise<string | undefined>) {
    this.store = store
    this.audit = audit
    this.now = now
    this.projectOf = projectOf
  }

  /** 每令牌每分钟 120 次（超了 429）。 */
  private limit(service: string): void {
    const t = this.now().getTime()
    const recent = (this.hits.get(service) ?? []).filter(x => t - x < 60_000)
    if (recent.length >= RATE_PER_MINUTE) throw new CollabError('RATE_LIMITED', `上报太频繁：每分钟最多 ${RATE_PER_MINUTE} 次`)
    recent.push(t)
    this.hits.set(service, recent)
  }

  private checkId(id: string): void {
    if (!SAFE_ID.test(id) || id.length > 64) throw new CollabError('BAD_ID', `工作项编号不合法：${id}（字母、数字、点、下划线、连字符，≤ 64 个字符）`)
  }

  /** 建或补丁更新。返回 created。 */
  async putItem(service: string, id: string, raw: unknown, ctx: Ctx): Promise<{ workItem: string; created: boolean; reportedBy: string; row: ReportItemRow }> {
    this.checkId(id)
    this.limit(service)
    const parsed = ItemFields.safeParse(raw)
    if (!parsed.success) throw bad(explain(parsed.error))
    return this.apply(service, id, parsed.data, ctx)
  }

  private async apply(service: string, id: string, input: ItemInput, ctx: Ctx): Promise<{ workItem: string; created: boolean; reportedBy: string; row: ReportItemRow }> {
    const cur = await this.store.reports.getItem(id)
    const at = this.now().toISOString()
    if (input.project) {
      const artifactProject = await this.projectOf(id)
      if (artifactProject && artifactProject !== input.project) throw new CollabError('PROJECT_MISMATCH', `${id} 的产物在项目 ${artifactProject} 里，上报的 project 是 ${input.project}`)
    }
    if (!cur) {
      if (!input.title || !input.kind || !input.source) throw bad('第一次上报要给 title、kind、source')
      const row: ReportItemRow = {
        workItem: id,
        title: input.title,
        kind: input.kind,
        source: input.source,
        project: input.project ?? null,
        repo: input.repo ?? null,
        owner: input.owner ?? null,
        externalId: input.externalId ?? null,
        externalUrl: input.externalUrl ?? null,
        adminUrl: input.adminUrl ?? null,
        links: input.links ?? [],
        reportedBy: service,
        createdAt: at,
        updatedAt: at,
        liveAt: null,
        liveBy: null
      }
      await this.store.reports.putItem(row)
      await this.audit.append('work-item.report', ctx, { workItem: id, created: true, itemKind: row.kind, source: row.source, repo: row.repo })
      return { workItem: id, created: true, reportedBy: service, row }
    }
    if (cur.reportedBy !== service) throw new CollabError('NOT_OWNER', `${id} 是 ${cur.reportedBy} 上报的，${service} 不能改它`)
    if (input.kind && input.kind !== cur.kind) throw new CollabError('KIND_LOCKED', `${id} 的类型已经是 ${cur.kind}，不能改成 ${input.kind}`)
    if (input.source && input.source !== cur.source) throw new CollabError('SOURCE_LOCKED', `${id} 的来源已经是 ${cur.source}，不能改成 ${input.source}`)
    const row: ReportItemRow = {
      ...cur,
      title: input.title ?? cur.title,
      project: input.project ?? cur.project,
      repo: input.repo ?? cur.repo,
      owner: input.owner ?? cur.owner,
      externalId: input.externalId ?? cur.externalId,
      externalUrl: input.externalUrl ?? cur.externalUrl,
      adminUrl: input.adminUrl ?? cur.adminUrl,
      links: input.links ?? cur.links,
      updatedAt: at
    }
    const changed = (Object.keys(row) as Array<keyof ReportItemRow>).filter(k => k !== 'updatedAt' && JSON.stringify(row[k]) !== JSON.stringify(cur[k]))
    if (changed.length > 0) {
      await this.store.reports.putItem(row)
      await this.audit.append('work-item.report', ctx, { workItem: id, created: false, changed })
    }
    return { workItem: id, created: false, reportedBy: cur.reportedBy, row }
  }

  /** 报一个节点；同一键只记一次。 */
  async addStatus(service: string, id: string, raw: unknown, ctx: Ctx): Promise<{ recorded: boolean; duplicate?: true; seq: number; created?: boolean }> {
    this.checkId(id)
    this.limit(service)
    const parsed = StatusBody.safeParse(raw)
    if (!parsed.success) throw bad(explain(parsed.error))
    const b = parsed.data
    if ((b.stage === 'done' || b.stage === 'dropped') && b.state !== 'done') throw bad(`stage ${b.stage} 只能配 state done`)
    const receivedAt = this.now().toISOString()
    if (b.at && Date.parse(b.at) > Date.parse(receivedAt) + 5 * 60_000) throw bad('at 不能比收到的时间晚 5 分钟以上')
    let created = false
    const existing = await this.store.reports.getItem(id)
    if (b.item || !existing) {
      if (!b.item && !existing) throw new CollabError('WORK_ITEM_NOT_FOUND', `${id} 还没有上报过：先 PUT /v1/service/work-items/${id}，或者在 status 里带 item`)
      created = (await this.apply(service, id, b.item!, ctx)).created
    } else if (existing.reportedBy !== service) {
      throw new CollabError('NOT_OWNER', `${id} 是 ${existing.reportedBy} 上报的，${service} 不能改它`)
    }
    if ((await this.store.reports.countNodes(id)) >= MAX_NODES_PER_ITEM) {
      const dup = (await this.store.reports.listNodes(id)).find(n => n.stage === b.stage && n.state === b.state && n.round === (b.round ?? 1))
      if (dup) return { recorded: false, duplicate: true, seq: dup.seq }
      throw new CollabError('TOO_MANY_NODES', `${id} 已经有 ${MAX_NODES_PER_ITEM} 个节点，不再收`)
    }
    const r = await this.store.reports.addNode({ workItem: id, stage: b.stage, state: b.state, round: b.round ?? 1, note: b.note ?? null, at: b.at ?? receivedAt, receivedAt, by: service })
    if (!r.recorded) return { recorded: false, duplicate: true, seq: r.seq }
    const item = await this.store.reports.getItem(id)
    if (item) await this.store.reports.putItem({ ...item, updatedAt: receivedAt }) // 看板按 updatedAt 排序
    return { recorded: true, seq: r.seq, ...(created ? { created } : {}) }
  }

  getItem(id: string): Promise<ReportItemRow | undefined> {
    return this.store.reports.getItem(id)
  }

  listNodes(id: string): Promise<ReportNodeRow[]> {
    return this.store.reports.listNodes(id)
  }
}
