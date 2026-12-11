import { z } from 'zod'
import { ArtifactTypeSchema, CollabError, SAFE_ID } from './types.ts'
import type { ArtifactType } from './types.ts'

/**
 * 流程模板：数据，不是代码。一个模板是一串步骤，每步 = 角色 + 产物类型 + 是否必需 + 关卡 + 是否按仓库拆 + 要等哪些步骤。
 * 内置的写在这里；后台改过的存在 system_settings 的 `tasks.templates`，按 id 覆盖内置。
 * 模板只管到「提 MR」：开发步骤交出 mr 产物以后交给现有接力，模板里不写测试分支、流水线、环境（那些读接力设置）。
 *
 * 角色（role）用协作层的环节名（requirement / design / dev / review）：交接只能派给这些环节里的 bot（见 collab/router.ts）。
 * 关卡（gate）：human = 这一步做完要有人确认，后面的步骤才放行；auto = 做完直接放行。
 */

const Id = z.string().regex(SAFE_ID)

export const TemplateStepSchema = z.object({
  id: Id.max(40),
  title: z.string().trim().min(1).max(60),
  role: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  artifact: ArtifactTypeSchema,
  required: z.boolean(),
  gate: z.enum(['human', 'auto']),
  perRepo: z.boolean().optional(),
  after: z.array(Id).optional()
})
export type TemplateStep = z.infer<typeof TemplateStepSchema>

export const FlowTemplateSchema = z.object({
  id: Id.max(40),
  name: z.string().trim().min(1).max(60),
  steps: z.array(TemplateStepSchema).min(1).max(20)
})
export type FlowTemplate = z.infer<typeof FlowTemplateSchema>

const bad = (message: string) => new CollabError('BAD_TEMPLATE', message)

/** 模板自洽：结构合法、步骤编号不重复、after 只指向前面的步骤、至少一个必需步骤。 */
export function validateTemplate(raw: unknown): FlowTemplate {
  const parsed = FlowTemplateSchema.safeParse(raw)
  if (!parsed.success) throw bad(`模板格式不对：${parsed.error.issues.map(i => `${i.path.join('.') || '(根)'}：${i.message}`).join('；')}`)
  const t = parsed.data
  const seen = new Set<string>()
  for (const s of t.steps) {
    for (const a of s.after ?? []) if (!seen.has(a)) throw bad(`步骤 ${s.id} 的 after 里的 ${a} 不存在，或不在它前面`)
    if (seen.has(s.id)) throw bad(`步骤编号重复：${s.id}`)
    seen.add(s.id)
  }
  if (!t.steps.some(s => s.required)) throw bad('模板至少要有一个必需步骤')
  return t
}

const step = (s: TemplateStep): TemplateStep => s

const CASES = step({ id: 'cases', title: '测试用例', role: 'dev', artifact: 'doc', required: true, gate: 'auto' })
const TECH = step({ id: 'tech', title: '技术方案', role: 'design', artifact: 'plan', required: true, gate: 'human' })
const UI = step({ id: 'ui', title: '界面审查', role: 'design', artifact: 'doc', required: true, gate: 'human', after: ['tech'] })
const EVAL_B = step({ id: 'eval', title: '方案评审', role: 'review', artifact: 'doc', required: true, gate: 'human', after: ['tech'] })
const EVAL_C = step({ id: 'eval', title: '方案评审', role: 'review', artifact: 'doc', required: true, gate: 'human', after: ['tech', 'ui'] })

export const BUILTIN_TEMPLATES: readonly FlowTemplate[] = [
  { id: 'b-feature', name: 'B 端需求', steps: [CASES, TECH, EVAL_B, step({ id: 'dev', title: '按仓库开发', role: 'dev', artifact: 'mr', required: true, gate: 'auto', perRepo: true, after: ['cases', 'tech', 'eval'] })] },
  { id: 'c-feature', name: 'C 端需求', steps: [CASES, TECH, UI, EVAL_C, step({ id: 'dev', title: '按仓库开发', role: 'dev', artifact: 'mr', required: true, gate: 'auto', perRepo: true, after: ['cases', 'tech', 'ui', 'eval'] })] },
  {
    id: 'bugfix',
    name: 'Bug 修复',
    steps: [step({ id: 'analysis', title: '定位分析', role: 'dev', artifact: 'doc', required: false, gate: 'auto' }), step({ id: 'fix', title: '按仓库修复', role: 'dev', artifact: 'mr', required: true, gate: 'auto', perRepo: true, after: ['analysis'] })]
  },
  {
    id: 'research',
    name: '调研评估',
    steps: [
      step({ id: 'collect', title: '资料收集', role: 'dev', artifact: 'doc', required: true, gate: 'auto' }),
      step({ id: 'analyze', title: '分析评估', role: 'design', artifact: 'doc', required: true, gate: 'auto', after: ['collect'] }),
      step({ id: 'conclude', title: '结论评审', role: 'review', artifact: 'doc', required: true, gate: 'human', after: ['analyze'] })
    ]
  }
]

/** 内置模板 + 后台覆盖（同 id 整份替换，新 id 追加；不合法的忽略；不是数组当没有）。 */
export function effectiveTemplates(overrides: unknown): FlowTemplate[] {
  const out = BUILTIN_TEMPLATES.map(t => ({ ...t }))
  if (!Array.isArray(overrides)) return out
  for (const raw of overrides) {
    let t: FlowTemplate
    try {
      t = validateTemplate(raw)
    } catch {
      continue
    }
    const i = out.findIndex(x => x.id === t.id)
    if (i >= 0) out[i] = t
    else out.push(t)
  }
  return out
}

// ---------- 计划 ----------

/** 总管交的计划里的一个步骤。gate 一般不用写；写了就必须和模板一样（关卡不能被去掉）。 */
export interface PlanStepInput {
  stepId: string
  include: boolean
  gate?: 'human' | 'auto'
  assignee?: string
}

/** 展开后的计划步骤（perRepo 的按仓库各一个）。key = 步骤编号，或 `步骤编号@仓库`；after 里是别的步骤的 key。 */
export interface PlanStep {
  key: string
  stepId: string
  title: string
  role: string
  artifact: ArtifactType
  gate: 'human' | 'auto'
  repo?: string
  after: string[]
  assignee?: string
}

export interface BuildPlanInput {
  repos: readonly string[]
  steps: readonly PlanStepInput[]
  /** 母舰认得的仓库（挑仓库的清单）；给了就要求 repos 都在里面。 */
  knownRepos?: readonly string[]
}

/**
 * 按模板检查总管交的计划并展开：
 * 必需步骤都在（缺了、include=false 都拒绝），关卡没有被改（gate 写了就必须一样），perRepo 的步骤按仓库展开，after 只留被选中的步骤。
 * 可选步骤不写 = 不做。展开后的顺序就是模板顺序（同一步骤里按仓库给的顺序）。
 */
export function buildPlan(template: FlowTemplate, input: BuildPlanInput): PlanStep[] {
  const byId = new Map(template.steps.map(s => [s.id, s]))
  const given = new Map<string, PlanStepInput>()
  for (const s of input.steps) {
    if (!byId.has(s.stepId)) throw new CollabError('UNKNOWN_STEP', `模板 ${template.id} 里没有步骤 ${s.stepId}（有：${template.steps.map(x => x.id).join('、')}）`)
    if (given.has(s.stepId)) throw new CollabError('DUPLICATE_STEP', `步骤 ${s.stepId} 写了两次`)
    given.set(s.stepId, s)
  }
  for (const s of template.steps) {
    const g = given.get(s.id)
    if (s.required && !g?.include) throw new CollabError('MISSING_REQUIRED', `「${s.title}」（${s.id}）是必需步骤，不能去掉`)
    if (g?.gate !== undefined && g.gate !== s.gate) throw new CollabError('GATE_LOCKED', `「${s.title}」（${s.id}）的关卡是 ${s.gate}，计划里不能改成 ${g.gate}`)
  }
  const chosen = template.steps.filter(s => given.get(s.id)?.include)
  const repos = [...new Set(input.repos)]
  if (chosen.some(s => s.perRepo)) {
    if (repos.length === 0) throw new CollabError('NO_REPOS', '有按仓库拆的步骤，repos 至少要写一个仓库')
    const unknown = input.knownRepos ? repos.filter(r => !input.knownRepos!.includes(r)) : []
    if (unknown.length) throw new CollabError('UNKNOWN_REPO', `母舰不认识这些仓库：${unknown.join('、')}。只能选开了接力的仓库（可选：${(input.knownRepos ?? []).join('、') || '现在一个都没有，请管理员先在「接力设置」里启用仓库'}）`)
  }
  const keysOf = (stepId: string, repo?: string): string[] => {
    const s = byId.get(stepId)!
    if (!given.get(stepId)?.include) return []
    if (!s.perRepo) return [stepId]
    return repo && repos.includes(repo) ? [`${stepId}@${repo}`] : repos.map(r => `${stepId}@${r}`)
  }
  const out: PlanStep[] = []
  for (const s of chosen) {
    const assignee = given.get(s.id)?.assignee
    for (const repo of s.perRepo ? repos : [undefined]) {
      const after = (s.after ?? []).flatMap(a => keysOf(a, s.perRepo ? repo : undefined))
      out.push({ key: repo ? `${s.id}@${repo}` : s.id, stepId: s.id, title: s.title, role: s.role, artifact: s.artifact, gate: s.gate, ...(repo ? { repo } : {}), after, ...(assignee ? { assignee } : {}) })
    }
  }
  return out
}
