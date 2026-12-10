import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { ArtifactStore } from './artifacts.ts'
import { readJson, withLock, writeFileAtomic } from './fs-util.ts'
import { CollabError, SAFE_ID } from './types.ts'

/**
 * requirement 关卡（需求门禁）：需求检查没问题后由「指示人」确认，永远不能自动放行（GateStore.decide 里拒绝任何自动放行，无人值守规则也排除它）。
 * 它没有 MR：mr = ''，sha = 需求内容哈希（需求改一个字，针对旧内容的关卡就变成 superseded）；repo 是需求的仓库（没有 = ''）。
 *
 * 接力链路里「等人拍板」的关卡：编号 GT-<工作项>-<序号>。merge 关卡在审核通过之后、合并之前；deploy 关卡在合并之后、部署测试环境之前。
 * 设成 auto 的关卡也会留一条记录（state = confirmed、auto = true、decidedBy = auto），看板和审计能看出「这里本来有个关卡，按设置自动放行了」。
 * 每个关卡绑定一个开发提交（sha）：新提交到来后，针对旧提交的 pending 关卡变成 superseded，不能再确认。
 */
export const GATE_KINDS = ['merge', 'deploy', 'requirement'] as const
export const GATE_STATES = ['pending', 'confirmed', 'rejected', 'superseded'] as const

export const GateSchema = z.object({
  id: z.string(),
  project: z.string(),
  workItem: z.string(),
  kind: z.enum(GATE_KINDS),
  state: z.enum(GATE_STATES),
  /** true = 按仓库设置自动放行，没有人点过。 */
  auto: z.boolean(),
  repo: z.string(),
  mr: z.string(),
  /** 关卡针对的开发提交。 */
  sha: z.string(),
  /** merge 关卡依据的审核结论；deploy 关卡依据的合并记录。 */
  reviewRef: z.string().optional(),
  mergeRef: z.string().optional(),
  mergedSha: z.string().optional(),
  env: z.string().optional(),
  testBranch: z.string().optional(),
  createdAt: z.string(),
  decidedAt: z.string().optional(),
  decidedBy: z.string().optional(),
  /** 0.7.0：经哪个服务、哪个渠道、哪个外部用户代为确认（例如钉钉桥）。 */
  decidedVia: z.object({ service: z.string(), channel: z.string(), actor: z.string() }).optional(),
  /** 0.7.0：自动放行的规则（例如 unattended = 主人无人值守）。 */
  autoRule: z.string().optional(),
  /** requirement 关卡：对应的需求文件引用、检查记录编号、指示人。 */
  requirementRef: z.string().optional(),
  checkId: z.string().optional(),
  instructor: z.string().optional(),
  /** 驳回理由 / 作废原因。 */
  reason: z.string().optional(),
  updatedAt: z.string()
})
export type Gate = z.infer<typeof GateSchema>
export type GateKind = (typeof GATE_KINDS)[number]
export type GateState = (typeof GATE_STATES)[number]

const ID_RE = /^GT-(.+)-([1-9][0-9]*)$/

export function parseGateId(id: string): { workItem: string; n: number } {
  const m = ID_RE.exec(id)
  if (!m || !SAFE_ID.test(m[1]!)) throw new CollabError('BAD_ID', `关卡编号格式应为 GT-<工作项>-<序号>，收到：${id}`)
  return { workItem: m[1]!, n: Number(m[2]) }
}

export class GateStore {
  private readonly store: ArtifactStore
  private readonly now: () => Date

  constructor(store: ArtifactStore, now: () => Date = () => new Date()) {
    this.store = store
    this.now = now
  }

  private dir(project: string, workItem: string): string {
    return join(this.store.workItemDir(project, workItem), 'gates')
  }

  async listIn(project: string, workItem: string): Promise<Gate[]> {
    const dir = this.dir(project, workItem)
    let names: string[]
    try {
      names = (await readdir(dir)).filter(n => /^GT-.+\.json$/.test(n))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const out: Gate[] = []
    for (const name of names) out.push(GateSchema.parse(await readJson(join(dir, name))))
    return out.sort((a, b) => Number(ID_RE.exec(a.id)?.[2]) - Number(ID_RE.exec(b.id)?.[2]))
  }

  async get(id: string): Promise<Gate> {
    const { workItem } = parseGateId(id)
    const project = await this.store.findProject(workItem)
    if (!project) throw new CollabError('GATE_NOT_FOUND', `找不到关卡：${id}`)
    const raw = await readJson<unknown>(join(this.dir(project, workItem), `${id}.json`))
    if (!raw) throw new CollabError('GATE_NOT_FOUND', `找不到关卡：${id}`)
    return GateSchema.parse(raw)
  }

  /** 列关卡：不给 workItem 就扫所有工作项（和交接列表一样的做法）。 */
  async list(filter: { state?: GateState; workItem?: string; kind?: GateKind } = {}): Promise<Gate[]> {
    const manifests = await this.store.list(filter.workItem ? { workItem: filter.workItem } : {})
    const keys = new Map<string, { project: string; workItem: string }>()
    for (const m of manifests) keys.set(`${m.project}/${m.workItem}`, { project: m.project, workItem: m.workItem })
    const out: Gate[] = []
    for (const { project, workItem } of keys.values()) out.push(...(await this.listIn(project, workItem)))
    return out.filter(g => (!filter.state || g.state === filter.state) && (!filter.kind || g.kind === filter.kind)).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  }

  async create(input: Omit<Gate, 'id' | 'createdAt' | 'updatedAt'>): Promise<Gate> {
    const dir = this.dir(input.project, input.workItem)
    await mkdir(dir, { recursive: true })
    return withLock(join(dir, '.lock'), async () => {
      const n = (await this.listIn(input.project, input.workItem)).reduce((max, g) => Math.max(max, Number(ID_RE.exec(g.id)?.[2] ?? 0)), 0) + 1
      const at = this.now().toISOString()
      const gate: Gate = { ...input, id: `GT-${input.workItem}-${n}`, createdAt: at, updatedAt: at }
      await writeFileAtomic(join(dir, `${gate.id}.json`), `${JSON.stringify(gate, null, 2)}\n`)
      return gate
    })
  }

  /** pending → confirmed / rejected / superseded；不是 pending 就报 GATE_NOT_PENDING（两个人同时点，只有一个成功）。 */
  async decide(id: string, patch: { state: Exclude<GateState, 'pending'>; decidedBy: string; decidedVia?: Gate['decidedVia']; autoRule?: string; reason?: string }): Promise<Gate> {
    const { workItem } = parseGateId(id)
    const project = await this.store.requireProject(workItem)
    const dir = this.dir(project, workItem)
    return withLock(join(dir, '.lock'), async () => {
      const cur = await this.get(id)
      if (cur.kind === 'requirement' && patch.state === 'confirmed' && (patch.autoRule || patch.decidedBy === 'auto' || patch.decidedBy.startsWith('auto:') || patch.decidedBy === 'router')) {
        throw new CollabError('GATE_NO_AUTO', `${id} 是需求关卡：必须由指示人确认，不能自动放行`)
      }
      if (cur.state !== 'pending') throw new CollabError('GATE_NOT_PENDING', `${id} 当前是 ${cur.state}，只有待确认（pending）的关卡能确认或驳回`)
      const at = this.now().toISOString()
      const next: Gate = { ...cur, state: patch.state, decidedBy: patch.decidedBy, decidedAt: at, updatedAt: at, ...(patch.decidedVia ? { decidedVia: patch.decidedVia } : {}), ...(patch.autoRule ? { autoRule: patch.autoRule, auto: true } : {}), ...(patch.reason ? { reason: patch.reason } : {}) }
      await writeFileAtomic(join(dir, `${id}.json`), `${JSON.stringify(next, null, 2)}\n`)
      return next
    })
  }
}
