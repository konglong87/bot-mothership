import { describe, expect, it } from 'vitest'
import { BUILTIN_TEMPLATES } from '../../src/collab/templates.ts'
import { ALL_B, finishChild, rig } from './task-helpers.ts'
import type { Rig } from './task-helpers.ts'

const createForLeadStub = (r: Rig, input: { title: string; text: string; createdBy: string }) => r.svc.createForLead({ ...input, leads: [{ id: 'lead-1', online: true, hosted: true }] })

/**
 * 本机演练：把整条流程走一遍——
 * 总管交计划 → 人确认 → 两个仓库的开发子任务派出去 → 各交一个 mr 产物 → 父任务能看到进度。
 */
describe('本机演练：B 端需求，两个仓库', () => {
  it('总管交计划 → 人确认 → 按先后派活 → 两个仓库各交一个 mr → 进度和父任务完成', async () => {
    const r = rig()
    const lead = 'lead-1'

    // 1. 人把一件事交给总管（createForLead：响一次门铃，不等 30 秒）
    const t = await createForLeadStub(r, { title: '导出报表', text: '用户要能导出报表', createdBy: 'person:alice' })
    expect(r.notes.filter(n => n.to.id === lead && n.workItem === t.id)).toHaveLength(1)
    expect(r.notes[0]!.text).toContain('task_get')

    // 2. 总管交计划（涉及两个仓库）
    const planned = await r.svc.submitPlan(lead, { taskId: t.id, template: 'b-feature', repos: ['group/api', 'group/web'], steps: ALL_B, summary: '导出接口 + 页面按钮' })
    expect(planned.state).toBe('awaiting_confirm')
    expect(r.notes.some(n => n.to.kind === 'person' && n.to.id === 'alice' && n.text.includes('等你确认'))).toBe(true)
    expect(await r.collab.handoffs.list({})).toHaveLength(0) // 人确认之前什么都不派

    // 3. 人确认
    await r.svc.confirm(t.id, 'alice')
    expect((await r.svc.progress(t.id)).label).toBe('0 / 5 个子任务完成')

    // 4. 前三步按先后做完（测试用例自动放行；技术方案、方案评审要人确认）
    for (const id of ['T-0001.1', 'T-0001.2', 'T-0001.3']) {
      await finishChild(r, id)
      await r.svc.tick()
    }
    expect((await r.svc.progress(t.id)).done).toBe(3)

    // 5. 两个仓库的开发子任务派出去了，各带仓库，分给不同的 bot
    const dev = (await r.svc.children(t.id)).filter(k => k.title === '按仓库开发')
    expect(dev.map(k => [k.state, k.repo])).toEqual([['running', 'group/api'], ['running', 'group/web']])
    const handoffs = await Promise.all(dev.map(async k => (await r.collab.handoffs.list({ workItem: k.id }))[0]!))
    expect(new Set(handoffs.map(h => h.assignee.id)).size).toBe(2)
    expect(handoffs.every(h => h.state === 'routed')).toBe(true)

    // 6. 各交一个 mr 产物：父任务显示进度，两个都交了就完成
    await finishChild(r, dev[0]!.id)
    await r.svc.tick()
    expect((await r.svc.progress(t.id)).label).toBe('4 / 5 个子任务完成')
    expect((await r.svc.get(t.id))!.state).toBe('running')
    await finishChild(r, dev[1]!.id)
    await r.svc.tick()
    expect((await r.svc.progress(t.id)).label).toBe('5 / 5 个子任务完成')
    expect((await r.svc.get(t.id))!.state).toBe('done')

    // 7. mr 产物带着仓库：之后交给现有接力（模板不再管）
    const mrs = await r.collab.store.list({ project: 'tasks', type: 'mr' })
    expect(mrs.map(m => m.ref!.repo).sort()).toEqual(['group/api', 'group/web'])
    expect(mrs.every(m => m.workItem.startsWith('T-0001.'))).toBe(true)

    // 8. 看板：父任务和每个子任务都是工作项；父任务摘要里写着进度
    const items = new Set((await r.collab.store.list({ project: 'tasks' })).map(m => m.workItem))
    expect([...items].sort()).toEqual(['T-0001', 'T-0001.1', 'T-0001.2', 'T-0001.3', 'T-0001.4', 'T-0001.5'])
    const parentDoc = (await r.collab.store.list({ project: 'tasks', workItem: t.id, type: 'doc' })).at(-1)!
    expect(parentDoc.summary).toContain('5 / 5 个子任务完成')

    // 9. 总管读 task_get：只有没看过的事件，之后清空
    const v = await r.svc.view(lead, t.id)
    expect(v.events.filter(e => e.kind === 'child_done')).toHaveLength(5)
    expect(v.events.some(e => e.kind === 'all_done')).toBe(true)
    expect((await r.svc.view(lead, t.id)).events).toHaveLength(0)
  })

  it('子任务出问题：干活的 bot 问组长 → 门铃合并成一条 → 总管读过就不再响', async () => {
    const r = rig()
    const t = await createForLeadStub(r, { title: 'T', text: 'x', createdBy: 'person:alice' })
    await r.svc.submitPlan('lead-1', { taskId: t.id, template: 'b-feature', repos: ['group/api'], steps: ALL_B, summary: 's' })
    await r.svc.confirm(t.id, 'alice')
    r.advance(60)
    r.notes.length = 0
    const to = await r.svc.resolveAskTarget('T-0001.1', 'lead')
    expect(to).toBe('lead-1')
    await r.svc.recordAsk({ workItem: 'T-0001.1', from: 'dev-1', messageId: 'M-1' })
    r.advance(5)
    await r.svc.recordAsk({ workItem: 'T-0001.2', from: 'des-1', messageId: 'M-2' })
    r.advance(31)
    await r.svc.tick()
    expect(r.notes).toHaveLength(1)
    expect(r.notes[0]!.text).toContain('有人提问 ×2')
  })
})

describe('四个内置模板都能跑通', () => {
  for (const tpl of BUILTIN_TEMPLATES) {
    it(`${tpl.id}：必需步骤全选（可选步骤也选），两个仓库，一路做到父任务完成`, async () => {
      const r = rig()
      const t = await r.svc.create({ title: tpl.name, lead: 'lead-1', createdBy: 'person:alice' })
      await r.svc.submitPlan('lead-1', { taskId: t.id, template: tpl.id, repos: ['group/api', 'group/web'], steps: tpl.steps.map(s => ({ stepId: s.id, include: true })), summary: 's' })
      await r.svc.confirm(t.id, 'alice')
      const total = (await r.svc.progress(t.id)).total
      expect(total).toBe(tpl.steps.reduce((n, s) => n + (s.perRepo ? 2 : 1), 0))
      for (let round = 0; round < 12; round++) {
        const running = (await r.svc.children(t.id)).filter(k => k.state === 'running')
        if (running.length === 0) break
        for (const k of running) {
          const view = (await r.svc.detail(t.id)).children.find(c => c.id === k.id)!
          if (view.artifactRef === null) await finishChild(r, k.id)
        }
        await r.svc.tick()
      }
      const done = await r.svc.get(t.id)
      expect(done!.state).toBe('done')
      expect((await r.svc.progress(t.id)).done).toBe(total)
    })
  }
})
