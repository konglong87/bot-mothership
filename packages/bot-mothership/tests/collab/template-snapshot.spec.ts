import { describe, expect, it } from 'vitest'
import { BUILTIN_TEMPLATES, canonicalTemplate, effectiveTemplates } from '../../src/collab/templates.ts'
import type { FlowTemplate } from '../../src/collab/templates.ts'
import { ALL_B, REPOS, confirmPlan, finishChild, rig, submitB } from './task-helpers.ts'

/** 可以改的模板清单：rig 每次都读这个数组，改它就等于「管理员在后台改了模板」。 */
const live = (): FlowTemplate[] => effectiveTemplates(undefined)
const idx = (list: FlowTemplate[], id: string) => list.findIndex(t => t.id === id)
const codeOf = async (p: Promise<unknown>): Promise<string | undefined> => {
  try {
    await p
  } catch (error) {
    return (error as { code?: string }).code
  }
  return undefined
}

describe('快照：总管交计划时，把当时的模板完整存进计划', () => {
  it('plan.snapshot = 当时模板的完整内容（不带启用 / 修改人）；不算进计划 hash', async () => {
    const list = live()
    const r = rig({ templates: list })
    const t = await submitB(r)
    const b = BUILTIN_TEMPLATES.find(x => x.id === 'b-feature')!
    expect(t.plan!.snapshot).toEqual(JSON.parse(canonicalTemplate(b)))
    expect(t.plan!.snapshot).not.toHaveProperty('enabled')
    // 同一份计划，hash 和有没有快照无关（人确认的是计划本身）
    const again = await r.svc.submitPlan('lead-1', { taskId: t.id, template: 'b-feature', repos: ['group/api', 'group/web'], steps: ALL_B, summary: '按 B 端流程做' })
    expect(again.plan!.hash).toBe(t.plan!.hash)
  })

  it('交计划以后改模板（改名、改关卡、多一步）：确认和派发都还是按旧计划走', async () => {
    const list = live()
    const r = rig({ templates: list })
    const t = await submitB(r)
    const i = idx(list, 'b-feature')
    const old = list[i]!
    list[i] = {
      ...old,
      steps: [
        ...old.steps.map(s => (s.id === 'tech' ? { ...s, title: '改过的技术方案', gate: 'auto' as const } : s)),
        { id: 'extra', title: '新加的一步', role: 'review', artifact: 'doc', required: true, gate: 'human' }
      ]
    }
    const running = await confirmPlan(r, t.id)
    expect(running.state).toBe('running')
    const kids = await r.svc.children(t.id)
    // 旧模板：测试用例、技术方案、方案评审、按仓库开发 × 2 = 5 个子任务；没有「新加的一步」
    expect(kids.map(k => k.title)).toEqual(['测试用例', '技术方案', '方案评审', '按仓库开发', '按仓库开发'])
    expect(kids.find(k => k.title === '技术方案')!.plan!.step!.gate).toBe('human') // 关卡还是旧的 human
    expect(running.plan!.snapshot!.steps.find(s => s.id === 'tech')!.title).toBe('技术方案')
    // 一路做完也按旧的走：旧模板里的人工关卡照样要人放行
    await finishChild(r, 'T-0001.1')
    await finishChild(r, 'T-0001.2')
    await r.svc.tick()
    await finishChild(r, 'T-0001.3')
    await r.svc.tick()
    expect((await r.svc.get('T-0001.4'))!.state).toBe('running')
  })

  it('交计划以后停用或删掉模板：这份计划照样能确认、照样派发', async () => {
    const list = live()
    const r = rig({ templates: list })
    const first = await submitB(r)
    const i = idx(list, 'b-feature')
    list[i] = { ...list[i]!, enabled: false }
    expect((await confirmPlan(r, first.id)).state).toBe('running')
    expect((await r.svc.children(first.id)).length).toBe(5)

    // 第二个任务：交了计划，模板被整个删掉（自建模板才能删，这里直接换成另一份清单模拟）
    const second = await r.svc.create({ title: '另一件事', lead: 'lead-1', createdBy: 'person:alice' })
    list[i] = { ...list[i]!, enabled: true }
    await r.svc.submitPlan('lead-1', { taskId: second.id, template: 'b-feature', repos: ['group/api'], steps: ALL_B, summary: 's' })
    list.splice(i, 1)
    expect((await confirmPlan(r, second.id)).state).toBe('running')
    expect((await r.svc.children(second.id)).map(k => k.title)).toEqual(['测试用例', '技术方案', '方案评审', '按仓库开发'])
  })

  it('改模板只影响新提交的计划：重新交计划用的是新模板', async () => {
    const list = live()
    const r = rig({ templates: list })
    const t = await submitB(r)
    const i = idx(list, 'b-feature')
    list[i] = { ...list[i]!, steps: list[i]!.steps.map(s => (s.id === 'cases' ? { ...s, title: '用例（新叫法）' } : s)) }
    const resubmitted = await r.svc.submitPlan('lead-1', { taskId: t.id, template: 'b-feature', repos: ['group/api'], steps: ALL_B, summary: '重交' })
    expect(resubmitted.plan!.steps!.find(s => s.stepId === 'cases')!.title).toBe('用例（新叫法）')
    expect(resubmitted.plan!.snapshot!.steps.find(s => s.id === 'cases')!.title).toBe('用例（新叫法）')
  })
})

describe('停用的模板', () => {
  it('停用后总管交计划选它 → TEMPLATE_DISABLED；task_get（view）的模板清单里不列出来；其他模板照常', async () => {
    const list = live()
    const r = rig({ templates: list })
    const t = await r.svc.create({ title: 'T', lead: 'lead-1', createdBy: 'person:alice' })
    list[idx(list, 'research')] = { ...list[idx(list, 'research')]!, enabled: false }
    expect(await codeOf(r.svc.submitPlan('lead-1', { taskId: t.id, template: 'research', repos: [], steps: [{ stepId: 'collect', include: true }, { stepId: 'analyze', include: true }, { stepId: 'conclude', include: true }], summary: 's' }))).toBe('TEMPLATE_DISABLED')
    const view = await r.svc.view('lead-1', t.id)
    expect(view.templates!.map(x => x.id)).toEqual(['b-feature', 'c-feature', 'bugfix'])
    expect((await r.svc.submitPlan('lead-1', { taskId: t.id, template: 'bugfix', repos: [REPOS[0]!], steps: [{ stepId: 'fix', include: true }], summary: 's' })).state).toBe('awaiting_confirm')
  })

  it('已经在跑的任务不受停用影响：子任务照常推进到完成', async () => {
    const list = live()
    const r = rig({ templates: list })
    const t = await submitB(r, ['group/api'])
    await confirmPlan(r, t.id)
    list[idx(list, 'b-feature')] = { ...list[idx(list, 'b-feature')]!, enabled: false }
    await finishChild(r, 'T-0001.1')
    await finishChild(r, 'T-0001.2')
    await r.svc.tick()
    await finishChild(r, 'T-0001.3')
    await r.svc.tick()
    await finishChild(r, 'T-0001.4')
    await r.svc.tick()
    expect((await r.svc.get(t.id))!.state).toBe('done')
  })
})
