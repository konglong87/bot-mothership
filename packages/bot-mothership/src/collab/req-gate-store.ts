import { mkdir, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { ChecklistError, GATE_SAMPLES, GateReportSchema, WaiverSchema, activeChecklist, evaluateSamples, initialChecklist, recordSampleRun, saveChecklist } from '../vendor/req-gate/index.ts'
import type { ChecklistRecord, GateConfig, SampleResult, Waiver } from '../vendor/req-gate/index.ts'
import type { ArtifactStore } from './artifacts.ts'
import { readJson, withLock, writeFileAtomic } from './fs-util.ts'
import { CollabError, SAFE_ID } from './types.ts'

/**
 * 需求检查的记录，存在工作项目录的 reqgate 子目录下（不碰 round- 开头的目录，产物的扫描看不到它）：
 *   reqgate 目录下 checks 子目录里的 CK-<工作项>-<序号>.json   一次检查：派给谁、检查员交回的原文、母舰核对出的报告
 *   reqgate 目录下的 waivers.json                               人说过「不改」的问题和理由
 */
export const CHECK_STATES = ['dispatched', 'reported', 'superseded', 'no_checker', 'unreadable'] as const
export type CheckState = (typeof CHECK_STATES)[number]

export const CheckSchema = z.object({
  id: z.string(),
  project: z.string(),
  workItem: z.string(),
  /** 检查的是哪份需求的哪一版、内容哈希多少。 */
  ref: z.string(),
  version: z.number().int().min(1),
  contentHash: z.string().length(64),
  instructor: z.string(),
  /** dispatched = 已派给检查员，等结果；reported = 结果已核对出报告；superseded = 需求有了新版本，这次检查作废；no_checker = 没有能派的检查员；unreadable = 没有可检查的正文。 */
  state: z.enum(CHECK_STATES),
  handoffId: z.string().optional(),
  checker: z.string().optional(),
  /** 派出时用的清单版本和正文（之后清单再改，这次检查仍按派出时的算）。 */
  checklistRevision: z.number().int().min(0),
  checklistText: z.string(),
  dispatchedAt: z.string(),
  reportedAt: z.string().optional(),
  /** 检查员交回的原文（截断到 20 KB）：人说「不改」之后重新核对要用它，不用再让检查员跑一遍。 */
  checkerRaw: z.string().optional(),
  report: GateReportSchema.optional(),
  gateId: z.string().optional(),
  note: z.string().optional(),
  updatedAt: z.string()
})
export type Check = z.infer<typeof CheckSchema>

const ID_RE = /^CK-(.+)-([1-9][0-9]*)$/

export class ReqGateStore {
  private readonly store: ArtifactStore
  private readonly now: () => Date

  constructor(store: ArtifactStore, now: () => Date = () => new Date()) {
    this.store = store
    this.now = now
  }

  private dir(project: string, workItem: string): string {
    return join(this.store.workItemDir(project, workItem), 'reqgate')
  }

  async listIn(project: string, workItem: string): Promise<Check[]> {
    const dir = join(this.dir(project, workItem), 'checks')
    let names: string[]
    try {
      names = (await readdir(dir)).filter(n => /^CK-.+\.json$/.test(n))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const out: Check[] = []
    for (const name of names) out.push(CheckSchema.parse(await readJson(join(dir, name))))
    return out.sort((a, b) => Number(ID_RE.exec(a.id)?.[2]) - Number(ID_RE.exec(b.id)?.[2]))
  }

  async get(id: string): Promise<Check> {
    const m = ID_RE.exec(id)
    if (!m || !SAFE_ID.test(m[1]!)) throw new CollabError('BAD_ID', `检查编号格式应为 CK-<工作项>-<序号>，收到：${id}`)
    const project = await this.store.findProject(m[1]!)
    if (!project) throw new CollabError('CHECK_NOT_FOUND', `找不到检查：${id}`)
    const raw = await readJson<unknown>(join(this.dir(project, m[1]!), 'checks', `${id}.json`))
    if (!raw) throw new CollabError('CHECK_NOT_FOUND', `找不到检查：${id}`)
    return CheckSchema.parse(raw)
  }

  async create(input: Omit<Check, 'id' | 'updatedAt'>): Promise<Check> {
    const dir = join(this.dir(input.project, input.workItem), 'checks')
    await mkdir(dir, { recursive: true })
    return withLock(join(dir, '.lock'), async () => {
      const n = (await this.listIn(input.project, input.workItem)).reduce((max, c) => Math.max(max, Number(ID_RE.exec(c.id)?.[2] ?? 0)), 0) + 1
      const check: Check = { ...input, id: `CK-${input.workItem}-${n}`, updatedAt: this.now().toISOString() }
      await writeFileAtomic(join(dir, `${check.id}.json`), `${JSON.stringify(check, null, 2)}\n`)
      return check
    })
  }

  async update(id: string, patch: Partial<Omit<Check, 'id' | 'project' | 'workItem'>>): Promise<Check> {
    const cur = await this.get(id)
    const dir = join(this.dir(cur.project, cur.workItem), 'checks')
    return withLock(join(dir, '.lock'), async () => {
      const next: Check = { ...(await this.get(id)), ...patch, updatedAt: this.now().toISOString() }
      await writeFileAtomic(join(dir, `${id}.json`), `${JSON.stringify(next, null, 2)}\n`)
      return next
    })
  }

  /** 比较后写入：检查现在是 expect 状态才改（并发时只有一个调用者改得成），否则返回 undefined。 */
  async updateIf(id: string, expect: CheckState, patch: Partial<Omit<Check, 'id' | 'project' | 'workItem'>>): Promise<Check | undefined> {
    const cur = await this.get(id)
    const dir = join(this.dir(cur.project, cur.workItem), 'checks')
    return withLock(join(dir, '.lock'), async () => {
      const latest = await this.get(id)
      if (latest.state !== expect) return undefined
      const next: Check = { ...latest, ...patch, updatedAt: this.now().toISOString() }
      await writeFileAtomic(join(dir, `${id}.json`), `${JSON.stringify(next, null, 2)}\n`)
      return next
    })
  }

  /** 开关卡用的锁（每次检查一把）：在锁里「先查有没有、没有才开」，并发的两个调用不会开出两个关卡。 */
  async withGateLock<T>(project: string, workItem: string, checkId: string, fn: () => Promise<T>): Promise<T> {
    const dir = join(this.dir(project, workItem), 'checks')
    await mkdir(dir, { recursive: true })
    return withLock(join(dir, `.gate-${checkId}.lock`), fn)
  }

  async waivers(project: string, workItem: string): Promise<Waiver[]> {
    const raw = await readJson<unknown>(join(this.dir(project, workItem), 'waivers.json'))
    return raw ? z.array(WaiverSchema).parse(raw) : []
  }

  /** 记一条「不改」；同一个问题再记，换成新的理由。 */
  async addWaiver(project: string, workItem: string, waiver: Waiver): Promise<Waiver[]> {
    const dir = this.dir(project, workItem)
    await mkdir(dir, { recursive: true })
    return withLock(join(dir, '.waivers.lock'), async () => {
      const all = [...(await this.waivers(project, workItem)).filter(w => w.problemId !== waiver.problemId), waiver]
      await writeFileAtomic(join(dir, 'waivers.json'), `${JSON.stringify(all, null, 2)}\n`)
      return all
    })
  }
}

/**
 * 检查清单的存取：一个 JSON 文件（和审计日志、产物目录同在数据目录里），后台改清单时走它。
 * 版本、样本全对才启用的规则在 req-gate 包里（record.ts），这里只管存和并发。
 */
export class ChecklistStore {
  private readonly path: string
  private readonly now: () => Date

  constructor(root: string, now: () => Date = () => new Date()) {
    this.path = join(dirname(root), 'req-gate', 'checklist.json')
    this.now = now
  }

  async get(): Promise<ChecklistRecord> {
    return (await readJson<ChecklistRecord>(this.path)) ?? initialChecklist()
  }

  async active(): Promise<{ revision: number; text: string }> {
    return activeChecklist(await this.get())
  }

  private async write(record: ChecklistRecord): Promise<ChecklistRecord> {
    await mkdir(dirname(this.path), { recursive: true })
    await writeFileAtomic(this.path, `${JSON.stringify(record, null, 2)}\n`)
    return record
  }

  private async mutate(fn: (cur: ChecklistRecord) => ChecklistRecord): Promise<ChecklistRecord> {
    await mkdir(dirname(this.path), { recursive: true })
    return withLock(`${this.path}.lock`, async () => {
      try {
        return await this.write(fn(await this.get()))
      } catch (error) {
        if (error instanceof ChecklistError) throw new CollabError(error.code, error.message)
        throw error
      }
    })
  }

  save(input: { revision: number; text: string; reason: string }): Promise<ChecklistRecord> {
    return this.mutate(cur => saveChecklist(cur, input, this.now()))
  }

  /** 核对一次样本跑出来的结果（样本名 → 检查员交回的原文）；全对才启用这个版本。 */
  async sampleRun(revision: number, outputs: Record<string, unknown>, gate?: GateConfig): Promise<{ record: ChecklistRecord; results: SampleResult[] }> {
    const results = evaluateSamples(outputs, gate)
    return { record: await this.mutate(cur => recordSampleRun(cur, revision, results, this.now())), results }
  }

  samples(): { name: string; text: string; expect: string }[] {
    return GATE_SAMPLES.map(s => ({ name: s.name, text: s.text, expect: s.expect }))
  }
}
