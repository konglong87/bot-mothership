import { ARTIFACT_TYPES, CollabError, SAFE_ID } from './types.ts'
import type { ArtifactType } from './types.ts'

/**
 * 流程模板：数据，不是代码。一个模板是一串步骤，每步 = 角色 + 产物类型 + 是否必需 + 关卡 + 是否按仓库拆 + 要等哪些步骤。
 * 内置的写在这里；后台改过的存在 system_settings 的 `tasks.templates`，按 id 覆盖内置（编辑、启用 / 停用、恢复见 template-settings.ts）。
 * 模板只管到「提 MR」：开发步骤交出 mr 产物以后交给现有接力，模板里不写测试分支、流水线、环境（那些读接力设置）。
 *
 * 角色（role）用协作层的环节名（requirement / design / dev / review）：交接只能派给这些环节里的 bot（见 collab/router.ts）。
 * 关卡（gate）：human = 这一步做完要有人确认，后面的步骤才放行；auto = 做完直接放行。
 */

/** 模板里能选的角色 = 协作层的环节名（后台编辑页的下拉就是这份）。 */
export const TEMPLATE_ROLES = ['requirement', 'design', 'dev', 'review'] as const
export const TEMPLATE_ID = /^[a-z0-9-]{2,40}$/
export const TEMPLATE_LIMITS = { nameMax: 40, descriptionMax: 200, stepsMax: 20, stepIdMax: 40, titleMax: 40 } as const

export interface TemplateStep {
  id: string
  title: string
  role: string
  artifact: ArtifactType
  required: boolean
  gate: 'human' | 'auto'
  perRepo?: boolean
  after?: string[]
}

export interface FlowTemplate {
  id: string
  name: string
  description?: string
  steps: TemplateStep[]
  /** 只在后台停用过时才有（false）；没有 = 启用。停用后总管交计划时选不到它，已经在跑的任务照常跑。 */
  enabled?: boolean
  updatedAt?: string
  updatedBy?: string
}

/** 哪里不合法：path 是 `name` / `id` / `description` / `steps` / `steps.2.after`（数字是步骤的序号，从 0 数）这样的位置，message 是给人看的话。 */
export interface TemplateProblem {
  path: string
  message: string
}

/** 模板不合法：message 是第一条问题，problems 是全部问题（后台接口原样返回，编辑页按位置标红）。 */
export class TemplateInvalid extends CollabError {
  readonly problems: TemplateProblem[]
  constructor(problems: TemplateProblem[]) {
    super('BAD_TEMPLATE', `模板不合法：${problems.map(p => `${p.path || '(整体)'}：${p.message}`).join('；')}`)
    this.problems = problems
  }
}

// 控制字符和不可见字符去掉；零宽连接符（U+200D，emoji 组合要用）留着；不换行空格换成普通空格
const INVISIBLE = /(?!\u200d)[\p{Cc}\p{Cf}\u2028\u2029]/gu
const clean = (v: unknown): string => (typeof v === 'string' ? v.replace(/\u00a0/g, ' ').replace(INVISIBLE, '').trim() : '')
const len = (s: string): number => [...s].length

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/**
 * 检查一份模板并整理成标准样子（文字去掉不可见字符、没用的字段不要），一次把所有问题都找出来。
 * 规则：编号小写字母 / 数字 / 连字符 2～40 个字符；名称 1～40 字；步骤 1～20 个，编号不重复；
 * 角色在 TEMPLATE_ROLES 里、产物是合法类型、关卡只能是 human / auto；after 只能指向排在前面的步骤（所以不会有循环）；
 * 至少一个必需步骤；按仓库拆的步骤产物必须是 mr（MR 交出去以后由接力接手）。
 */
export function checkTemplate(raw: unknown): { template?: FlowTemplate; problems: TemplateProblem[] } {
  const problems: TemplateProblem[] = []
  const add = (path: string, message: string) => void problems.push({ path, message })
  if (!isObject(raw)) return { problems: [{ path: '', message: '模板要是一个对象' }] }

  const id = typeof raw.id === 'string' ? raw.id : ''
  if (!TEMPLATE_ID.test(id)) add('id', '编号只能用小写字母、数字和连字符（-），2 到 40 个字符')
  const name = clean(raw.name)
  if (len(name) < 1) add('name', '名称不能为空')
  else if (len(name) > TEMPLATE_LIMITS.nameMax) add('name', `名称最多 ${TEMPLATE_LIMITS.nameMax} 个字`)
  const description = raw.description === undefined || raw.description === null ? '' : clean(raw.description)
  if (raw.description !== undefined && raw.description !== null && typeof raw.description !== 'string') add('description', '说明要是文字')
  else if (len(description) > TEMPLATE_LIMITS.descriptionMax) add('description', `说明最多 ${TEMPLATE_LIMITS.descriptionMax} 个字`)

  const steps: TemplateStep[] = []
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) add('steps', '至少要有一个步骤')
  else if (raw.steps.length > TEMPLATE_LIMITS.stepsMax) add('steps', `步骤最多 ${TEMPLATE_LIMITS.stepsMax} 个，现在有 ${raw.steps.length} 个`)
  else {
    const seen = new Set<string>()
    raw.steps.forEach((r: unknown, i: number) => {
      const at = (f: string) => `steps.${i}.${f}`
      if (!isObject(r)) return add(`steps.${i}`, '步骤要是一个对象')
      const sid = typeof r.id === 'string' ? r.id : ''
      if (!SAFE_ID.test(sid) || len(sid) > TEMPLATE_LIMITS.stepIdMax) add(at('id'), `步骤编号只能用字母、数字、点、下划线、连字符，以字母或数字开头，最多 ${TEMPLATE_LIMITS.stepIdMax} 个字符`)
      else if (seen.has(sid)) add(at('id'), `步骤编号重复：${sid}`)
      const title = clean(r.title)
      if (len(title) < 1) add(at('title'), '步骤名称不能为空')
      else if (len(title) > TEMPLATE_LIMITS.titleMax) add(at('title'), `步骤名称最多 ${TEMPLATE_LIMITS.titleMax} 个字`)
      const role = typeof r.role === 'string' ? r.role : ''
      if (!(TEMPLATE_ROLES as readonly string[]).includes(role)) add(at('role'), `角色要从这几个里选：${TEMPLATE_ROLES.join('、')}`)
      const artifact = typeof r.artifact === 'string' ? r.artifact : ''
      if (!(ARTIFACT_TYPES as readonly string[]).includes(artifact)) add(at('artifact'), `产物类型不对（可选：${ARTIFACT_TYPES.join('、')}）`)
      if (typeof r.required !== 'boolean') add(at('required'), '「必需」要写 true 或 false')
      if (r.gate !== 'human' && r.gate !== 'auto') add(at('gate'), '关卡只能是 human（人工确认）或 auto（自动）')
      if (r.perRepo !== undefined && typeof r.perRepo !== 'boolean') add(at('perRepo'), '「按仓库拆」要写 true 或 false')
      if (r.perRepo === true && artifact !== 'mr') add(at('artifact'), '按仓库拆的步骤，产物必须是 MR（MR 交出去以后由接力接手）')
      let after: string[] = []
      if (r.after !== undefined) {
        if (!Array.isArray(r.after) || r.after.some(a => typeof a !== 'string')) add(at('after'), '「要等」要是一串步骤编号')
        else {
          after = [...new Set(r.after as string[])]
          for (const a of after) if (!seen.has(a)) add(at('after'), `要等的步骤 ${a} 不存在，或不在这一步前面（只能等排在前面的步骤）`)
        }
      }
      seen.add(sid)
      steps.push({ id: sid, title, role, artifact: artifact as ArtifactType, required: r.required === true, gate: r.gate === 'human' ? 'human' : 'auto', ...(r.perRepo === true ? { perRepo: true } : {}), ...(after.length ? { after } : {}) })
    })
    if (!steps.some(s => s.required)) add('steps', '模板至少要有一个必需步骤')
  }
  if (problems.length) return { problems }
  return { template: { id, name, ...(description ? { description } : {}), steps }, problems }
}

/** 模板自洽：不合法就抛 BAD_TEMPLATE（带全部问题清单），合法返回整理过的模板。 */
export function validateTemplate(raw: unknown): FlowTemplate {
  const r = checkTemplate(raw)
  if (!r.template) throw new TemplateInvalid(r.problems)
  return r.template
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

const BUILTIN_IDS = new Set(BUILTIN_TEMPLATES.map(t => t.id))
export const isBuiltinTemplate = (id: string): boolean => BUILTIN_IDS.has(id)
export const builtinTemplate = (id: string): FlowTemplate | undefined => BUILTIN_TEMPLATES.find(t => t.id === id)

/** 模板内容的标准写法（不带启用 / 修改人这些附加信息），用来比较「改没改过」和算摘要。 */
export const canonicalTemplate = (t: FlowTemplate): string => JSON.stringify(checkTemplate({ id: t.id, name: t.name, description: t.description, steps: t.steps }).template ?? null)

/** 计划里存的快照：当时模板的完整内容，不带启用 / 修改人。 */
export const snapshotOf = (t: FlowTemplate): FlowTemplate => JSON.parse(canonicalTemplate(t)) as FlowTemplate

const metaOf = (raw: Record<string, unknown>): Pick<FlowTemplate, 'enabled' | 'updatedAt' | 'updatedBy'> => ({
  ...(raw.enabled === false ? { enabled: false as const } : {}),
  ...(typeof raw.updatedAt === 'string' ? { updatedAt: raw.updatedAt } : {}),
  ...(typeof raw.updatedBy === 'string' ? { updatedBy: raw.updatedBy } : {})
})

/**
 * 内置模板 + 后台覆盖（system_settings 的 tasks.templates，一个数组）：
 * 带完整步骤的行 = 整份替换同 id 的内置、或者是新建的自建模板；只有 id（没有 steps）的行只给内置模板记「停用 / 谁什么时候改的」；
 * 不合法的行忽略（用内置的）；不是数组当没有。
 */
export function effectiveTemplates(overrides: unknown): FlowTemplate[] {
  const out: FlowTemplate[] = BUILTIN_TEMPLATES.map(t => ({ ...t }))
  if (!Array.isArray(overrides)) return out
  for (const raw of overrides) {
    if (!isObject(raw)) continue
    const i = out.findIndex(x => x.id === raw.id)
    if (raw.steps === undefined) {
      if (i >= 0 && BUILTIN_IDS.has(out[i]!.id)) out[i] = { ...out[i]!, ...metaOf(raw) }
      continue
    }
    let t: FlowTemplate
    try {
      t = { ...validateTemplate(raw), ...metaOf(raw) }
    } catch {
      continue
    }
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
