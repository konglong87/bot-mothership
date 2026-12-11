import { describe, expect, it } from 'vitest'
import { BUILTIN_TEMPLATES, buildPlan, effectiveTemplates, validateTemplate } from '../../src/collab/templates.ts'
import type { FlowTemplate } from '../../src/collab/templates.ts'

const tpl = (id: string): FlowTemplate => BUILTIN_TEMPLATES.find(t => t.id === id)!
const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn()
  } catch (error) {
    return (error as { code?: string }).code
  }
  return undefined
}

describe('内置流程模板', () => {
  it('四个内置模板：b-feature / c-feature / bugfix / research，各自通过校验', () => {
    expect(BUILTIN_TEMPLATES.map(t => t.id)).toEqual(['b-feature', 'c-feature', 'bugfix', 'research'])
    for (const t of BUILTIN_TEMPLATES) expect(() => validateTemplate(t), t.id).not.toThrow()
  })

  it('B 端需求：测试用例 → 技术方案 → 方案评审 → 按仓库开发（perRepo），开发交出 mr 之后模板不再管', () => {
    const t = tpl('b-feature')
    expect(t.steps.map(s => s.id)).toEqual(['cases', 'tech', 'eval', 'dev'])
    expect(t.steps.map(s => s.title)).toEqual(['测试用例', '技术方案', '方案评审', '按仓库开发'])
    const dev = t.steps.find(s => s.id === 'dev')!
    expect(dev).toMatchObject({ perRepo: true, artifact: 'mr', required: true })
    expect(t.steps.filter(s => s.perRepo).map(s => s.id)).toEqual(['dev'])
    expect(t.steps.at(-1)!.artifact).toBe('mr')
  })

  it('C 端需求比 B 端多一步界面审查，且开发要等它', () => {
    const b = tpl('b-feature').steps.map(s => s.id)
    const c = tpl('c-feature')
    expect(c.steps.map(s => s.id)).toEqual(['cases', 'tech', 'ui', 'eval', 'dev'])
    expect(c.steps.map(s => s.id).filter(id => !b.includes(id))).toEqual(['ui'])
    expect(c.steps.find(s => s.id === 'dev')!.after).toContain('ui')
  })

  it('研究评估只出分析，不开发：没有 mr，也没有按仓库拆', () => {
    const t = tpl('research')
    expect(t.steps.some(s => s.artifact === 'mr' || s.perRepo)).toBe(false)
  })

  it('模板里不写测试分支、流水线、环境（这些读接力设置）', () => {
    const text = JSON.stringify(BUILTIN_TEMPLATES)
    for (const word of ['testBranch', 'pipeline', '"env"', '流水线']) expect(text).not.toContain(word)
  })
})

describe('validateTemplate：模板本身要自洽', () => {
  const ok = (): FlowTemplate => ({ id: 'x', name: 'X', steps: [{ id: 'a', title: 'A', role: 'dev', artifact: 'doc', required: true, gate: 'auto' }, { id: 'b', title: 'B', role: 'dev', artifact: 'mr', required: true, gate: 'auto', after: ['a'] }] })

  it('步骤编号不能重复', () => {
    const t = ok()
    t.steps[1]!.id = 'a'
    expect(codeOf(() => validateTemplate(t))).toBe('BAD_TEMPLATE')
  })
  it('after 只能指向前面的步骤（不能指向不存在的，也不能指向后面的）', () => {
    const missing = ok()
    missing.steps[1]!.after = ['zzz']
    expect(codeOf(() => validateTemplate(missing))).toBe('BAD_TEMPLATE')
    const forward = ok()
    forward.steps[0]!.after = ['b']
    expect(codeOf(() => validateTemplate(forward))).toBe('BAD_TEMPLATE')
  })
  it('至少有一个必需步骤；编号要安全；步骤要有标题', () => {
    const none = ok()
    for (const s of none.steps) s.required = false
    expect(codeOf(() => validateTemplate(none))).toBe('BAD_TEMPLATE')
    const unsafe = ok()
    unsafe.id = '../x'
    expect(codeOf(() => validateTemplate(unsafe))).toBe('BAD_TEMPLATE')
    const noTitle = ok()
    noTitle.steps[0]!.title = ''
    expect(codeOf(() => validateTemplate(noTitle))).toBe('BAD_TEMPLATE')
  })
})

describe('buildPlan：总管交的计划要按模板检查', () => {
  const b = tpl('b-feature')
  const all = () => b.steps.map(s => ({ stepId: s.id, include: true }))
  type S = { stepId: string; include: boolean; gate?: 'human' | 'auto'; assignee?: string }
  const build = (steps: S[], repos: string[] = ['group/api', 'group/web']) => buildPlan(b, { repos, steps, knownRepos: ['group/api', 'group/web', 'group/app'] })

  it('必需步骤不能去掉：缺了或 include=false 都拒绝', () => {
    expect(codeOf(() => build(all().filter(s => s.stepId !== 'tech')))).toBe('MISSING_REQUIRED')
    expect(codeOf(() => build(all().map(s => (s.stepId === 'eval' ? { ...s, include: false } : s))))).toBe('MISSING_REQUIRED')
  })

  it('关卡不能去掉：计划里写了不一样的关卡就拒绝；写一样的没事', () => {
    const gateOfEval = b.steps.find(s => s.id === 'eval')!.gate
    const other = gateOfEval === 'human' ? 'auto' : 'human'
    expect(codeOf(() => build(all().map(s => (s.stepId === 'eval' ? { ...s, gate: other } : s))))).toBe('GATE_LOCKED')
    expect(() => build(b.steps.map(s => ({ stepId: s.id, include: true, gate: s.gate })))).not.toThrow()
  })

  it('方案评审带人工关卡（能不能做由人拍板）', () => {
    expect(b.steps.find(s => s.id === 'eval')!.gate).toBe('human')
    expect(b.steps.find(s => s.id === 'tech')!.gate).toBe('human')
  })

  it('认不得的步骤、重复的步骤拒绝', () => {
    expect(codeOf(() => build([...all(), { stepId: 'nope', include: true }]))).toBe('UNKNOWN_STEP')
    expect(codeOf(() => build([...all(), { stepId: 'tech', include: true }]))).toBe('DUPLICATE_STEP')
  })

  it('perRepo 按仓库展开：两个仓库就有两个开发步骤，各带 repo', () => {
    const plan = build(all())
    const dev = plan.filter(s => s.stepId === 'dev')
    expect(dev.map(s => s.key)).toEqual(['dev@group/api', 'dev@group/web'])
    expect(dev.map(s => s.repo)).toEqual(['group/api', 'group/web'])
    expect(plan.filter(s => s.stepId !== 'dev').every(s => s.repo === undefined)).toBe(true)
    expect(plan).toHaveLength(5)
  })

  it('用到 perRepo 却没给仓库、或仓库不在清单里：拒绝；重复的仓库去重', () => {
    expect(codeOf(() => build(all(), []))).toBe('NO_REPOS')
    expect(codeOf(() => build(all(), ['group/unknown']))).toBe('UNKNOWN_REPO')
    expect(build(all(), ['group/api', 'group/api']).filter(s => s.stepId === 'dev')).toHaveLength(1)
  })

  it('after 的顺序：开发要等前面三步；展开后的顺序和模板顺序一致', () => {
    const plan = build(all())
    const byKey = Object.fromEntries(plan.map(s => [s.key, s]))
    expect(byKey.cases!.after).toEqual([])
    expect(byKey.tech!.after).toEqual([])
    expect(byKey.eval!.after).toEqual(['tech'])
    expect(byKey['dev@group/api']!.after).toEqual(['cases', 'tech', 'eval'])
    expect(byKey['dev@group/web']!.after).toEqual(['cases', 'tech', 'eval'])
    expect(plan.map(s => s.stepId)).toEqual(['cases', 'tech', 'eval', 'dev', 'dev'])
  })

  it('可选步骤：不写 = 不做；写了 include=true 才做；被去掉的步骤不会留在别人的 after 里', () => {
    const c = tpl('bugfix')
    const without = buildPlan(c, { repos: ['group/api'], steps: [{ stepId: 'fix', include: true }], knownRepos: ['group/api'] })
    expect(without.map(s => s.key)).toEqual(['fix@group/api'])
    expect(without[0]!.after).toEqual([])
    const withAnalysis = buildPlan(c, { repos: ['group/api'], steps: [{ stepId: 'analysis', include: true }, { stepId: 'fix', include: true }], knownRepos: ['group/api'] })
    expect(withAnalysis.map(s => s.key)).toEqual(['analysis', 'fix@group/api'])
    expect(withAnalysis[1]!.after).toEqual(['analysis'])
  })

  it('指定承办 bot：原样带到展开后的步骤', () => {
    const plan = build(all().map(s => (s.stepId === 'cases' ? { ...s, assignee: 'dev-1' } : s)))
    expect(plan[0]!.assignee).toBe('dev-1')
  })

  it('每个展开步骤都带标题、角色、产物类型、关卡', () => {
    const dev = build(all()).find(s => s.stepId === 'dev')!
    expect(dev).toMatchObject({ title: '按仓库开发', role: 'dev', artifact: 'mr', gate: 'auto' })
  })
})

describe('effectiveTemplates：后台改过的覆盖同 id 的内置模板', () => {
  it('没有覆盖就是内置四个', () => {
    expect(effectiveTemplates(undefined).map(t => t.id)).toEqual(['b-feature', 'c-feature', 'bugfix', 'research'])
  })
  it('同 id 整份覆盖；新 id 追加；不合法的忽略', () => {
    const mine = { id: 'bugfix', name: '我的修复', steps: [{ id: 'only', title: '只修', role: 'dev', artifact: 'mr', required: true, gate: 'auto' }] }
    const extra = { id: 'extra', name: '额外', steps: [{ id: 'a', title: 'A', role: 'design', artifact: 'doc', required: true, gate: 'human' }] }
    const broken = { id: 'broken', name: '坏的', steps: [] }
    const list = effectiveTemplates([mine, extra, broken, 'nonsense'])
    expect(list.map(t => t.id)).toEqual(['b-feature', 'c-feature', 'bugfix', 'research', 'extra'])
    expect(list.find(t => t.id === 'bugfix')!.name).toBe('我的修复')
  })
  it('覆盖值不是数组就当没有', () => {
    expect(effectiveTemplates({ not: 'array' } as never)).toHaveLength(4)
  })
})
