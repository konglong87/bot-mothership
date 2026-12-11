import { DatabaseSync } from 'node:sqlite'
import { MIGRATIONS } from '../../src/store/sqlite.ts'
import { effectiveTemplates } from '../../src/collab/templates.ts'
import type { FlowTemplate } from '../../src/collab/templates.ts'
import { MIGRATION_1_0_SQL_L4, TaskService, TASK_PROJECT, staticRepos } from '../../src/collab/tasks.ts'
import type { Candidate, Task } from '../../src/collab/tasks.ts'
import { createCollab } from '../../src/collab/collab.ts'
import { bot, makeConfig, person } from './helpers.ts'

export interface Note {
  to: { kind: string; id: string }
  text: string
  workItem: string
}

export function newDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  for (const m of MIGRATIONS) db.exec(m.sql)
  db.exec(MIGRATION_1_0_SQL_L4)
  return db
}

export const REPOS = ['group/api', 'group/web', 'group/app']

/** 一套完整的本机演练环境：真的协作层（文件）+ 内存 SQLite + 可控时钟 + 记下所有通知。 */
export function rig(opts: { templates?: FlowTemplate[]; stuckMinutes?: number } = {}) {
  const clock = { ms: Date.parse('2026-12-11T00:00:00.000Z') }
  const collab = createCollab(makeConfig({ bots: { dev: ['dev-1', 'dev-2'], design: ['des-1'], review: ['rev-1'], requirement: [] } }), () => new Date(clock.ms))
  const notes: Note[] = []
  const cands: Record<string, Candidate[]> = {
    dev: [{ id: 'dev-1', online: true, hosted: false }, { id: 'dev-2', online: true, hosted: false }],
    design: [{ id: 'des-1', online: true, hosted: false }],
    review: [{ id: 'rev-1', online: true, hosted: true }]
  }
  const db = newDb()
  const svc = new TaskService({
    db,
    collab,
    now: () => new Date(clock.ms),
    candidates: async role => cands[role] ?? [],
    notify: async (to, text, workItem) => void notes.push({ to, text, workItem }),
    repos: staticRepos(REPOS),
    templates: async () => opts.templates ?? effectiveTemplates(undefined),
    ...(opts.stuckMinutes ? { stuckMinutes: opts.stuckMinutes } : {})
  })
  const advance = (sec: number) => void (clock.ms += sec * 1000)
  return { collab, clock, notes, cands, db, svc, advance }
}
export type Rig = ReturnType<typeof rig>

export const ALL_B = [{ stepId: 'cases', include: true }, { stepId: 'tech', include: true }, { stepId: 'eval', include: true }, { stepId: 'dev', include: true }]

/** 总管建任务并交 B 端需求的计划（两个仓库），返回等确认的任务。 */
export async function submitB(r: Rig, repos: string[] = ['group/api', 'group/web']): Promise<Task> {
  const t = await r.svc.create({ title: '导出报表', goal: '用户要能导出报表', lead: 'lead-1', createdBy: 'person:alice' })
  return r.svc.submitPlan('lead-1', { taskId: t.id, template: 'b-feature', repos, steps: ALL_B, summary: '按 B 端流程做' })
}

/** 代某个步骤的承办人把它做完（交这一步的产物；需要人确认的类型也确认；人工关卡也放行）。 */
export async function finishChild(r: Rig, childId: string, opts: { gate?: boolean } = {}): Promise<void> {
  const child = (await r.svc.get(childId))!
  const step = child.plan!.step!
  const handoffs = await r.collab.handoffs.list({ workItem: childId })
  const who = handoffs.at(-1)!.assignee.id
  const ctx = bot(who)
  const base = { project: TASK_PROJECT, workItem: childId }
  if (step.artifact === 'mr') {
    await r.collab.store.put(ctx, { ...base, type: 'mr', link: { url: `https://example.com/${childId}/mr/1` }, ref: { repo: step.repo ?? 'group/api', mrId: '1', sourceSha: 'abcdef1234' }, summary: 'MR' })
    return
  }
  const m = await r.collab.store.put(ctx, { ...base, type: step.artifact, content: `# ${step.title}\n完成`, summary: `${step.title}完成` })
  if (step.artifact === 'plan' || step.artifact === 'design' || step.artifact === 'requirement') {
    if (opts.gate !== false && step.gate === 'human') await r.collab.store.confirm(person('alice'), `${childId}/${step.artifact}@v${m.version}`)
  } else if (opts.gate !== false && step.gate === 'human') {
    await r.svc.confirmGate(childId, 'alice')
  }
}

export const childrenOf = async (r: Rig, parent: string) => r.svc.children(parent)

/** 代人确认计划：带上现在计划的 hash（人看到的那一版）。默认是创建人 alice。 */
export async function confirmPlan(r: Rig, taskId: string, by = 'alice', opts: { admin?: boolean } = {}): Promise<Task> {
  const t = (await r.svc.get(taskId))!
  return r.svc.confirm(taskId, by, t.plan?.hash ?? 'none', opts)
}
