import { describe, expect, it } from 'vitest'
import { MIGRATION_1_0_SQL_L4, TASK_TRANSITIONS, canTaskTransition, reposFromRelaySettings } from '../../src/collab/tasks.ts'
import { ALL_B, REPOS, finishChild, newDb, rig, submitB } from './task-helpers.ts'

const codeOf = async (p: Promise<unknown>): Promise<string | undefined> => {
  try {
    await p
  } catch (error) {
    return (error as { code?: string }).code
  }
  return undefined
}

describe('迁移 SQL（MIGRATION_1_0_SQL_L4）', () => {
  it('在已有的全部迁移之后能跑；建出 tasks 和 task_events；种下 lead 角色', () => {
    const db = newDb()
    const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).map(c => c.name)
    expect(cols('tasks')).toEqual(['id', 'parent_id', 'title', 'template', 'lead_bot', 'state', 'repo', 'plan_json', 'brief_md', 'created_by', 'created_at', 'updated_at'])
    expect(cols('task_events')).toEqual(['id', 'task_id', 'kind', 'data_json', 'at', 'seen_by_lead'])
    expect(db.prepare("SELECT key, step FROM roles WHERE key = 'lead'").get()).toMatchObject({ key: 'lead', step: null })
  })
  it('state 只认六个值', () => {
    const db = newDb()
    const ins = (state: string) => db.prepare("INSERT INTO tasks (id, title, lead_bot, state, created_by, created_at, updated_at) VALUES ('T-9', 't', 'l', ?, 'p', 'x', 'x')").run(state)
    expect(() => ins('running')).not.toThrow()
    db.exec("DELETE FROM tasks")
    expect(() => ins('bogus')).toThrow()
  })
  it('重复跑不报错（INSERT OR IGNORE）', () => {
    const db = newDb()
    expect(() => db.exec(MIGRATION_1_0_SQL_L4.replace(/CREATE TABLE/g, 'CREATE TABLE IF NOT EXISTS').replace(/CREATE INDEX/g, 'CREATE INDEX IF NOT EXISTS'))).not.toThrow()
  })
})

describe('计划状态机', () => {
  it('planning → awaiting_confirm → running → done / failed / cancelled；驳回回到 planning', () => {
    expect(TASK_TRANSITIONS.planning).toEqual(['awaiting_confirm', 'cancelled'])
    expect(TASK_TRANSITIONS.awaiting_confirm).toEqual(['running', 'planning', 'cancelled'])
    expect(TASK_TRANSITIONS.running).toEqual(['done', 'failed', 'cancelled'])
    for (const s of ['done', 'failed', 'cancelled'] as const) expect(TASK_TRANSITIONS[s]).toEqual([])
    expect(canTaskTransition('planning', 'running')).toBe(false)
    expect(canTaskTransition('done', 'running')).toBe(false)
  })

  it('建任务 = planning；交计划 = awaiting_confirm；确认 = running', async () => {
    const r = rig()
    const t = await r.svc.create({ title: 'T', lead: 'lead-1', createdBy: 'person:alice' })
    expect(t).toMatchObject({ id: 'T-0001', state: 'planning', leadBot: 'lead-1', parentId: null })
    const planned = await r.svc.submitPlan('lead-1', { taskId: t.id, template: 'b-feature', repos: ['group/api'], steps: ALL_B, summary: 's' })
    expect(planned.state).toBe('awaiting_confirm')
    const running = await r.svc.confirm(t.id, 'alice')
    expect(running.state).toBe('running')
  })

  it('编号递增：T-0001、T-0002', async () => {
    const r = rig()
    expect((await r.svc.create({ title: 'a', lead: 'l', createdBy: 'person:a' })).id).toBe('T-0001')
    expect((await r.svc.create({ title: 'b', lead: 'l', createdBy: 'person:a' })).id).toBe('T-0002')
  })

  it('没有交计划就确认：拒绝', async () => {
    const r = rig()
    const t = await r.svc.create({ title: 'T', lead: 'lead-1', createdBy: 'person:alice' })
    expect(await codeOf(r.svc.confirm(t.id, 'alice'))).toBe('ILLEGAL_TRANSITION')
  })

  it('驳回必须带理由；驳回后回到 planning，理由进事件，总管能重交', async () => {
    const r = rig()
    const t = await submitB(r)
    expect(await codeOf(r.svc.reject(t.id, 'alice', ''))).toBe('REASON_REQUIRED')
    expect(await codeOf(r.svc.reject(t.id, 'alice', '  '))).toBe('REASON_REQUIRED')
    const back = await r.svc.reject(t.id, 'alice', '漏了 app 仓库')
    expect(back.state).toBe('planning')
    const view = await r.svc.view('lead-1', t.id)
    expect(view.events.find(e => e.kind === 'plan_rejected')).toMatchObject({ data: { reason: '漏了 app 仓库', by: 'alice' } })
    const again = await r.svc.submitPlan('lead-1', { taskId: t.id, template: 'b-feature', repos: ['group/api', 'group/app'], steps: ALL_B, summary: '改了' })
    expect(again.state).toBe('awaiting_confirm')
  })

  it('等确认时总管可以改计划重交（还是 awaiting_confirm）', async () => {
    const r = rig()
    const t = await submitB(r)
    const again = await r.svc.submitPlan('lead-1', { taskId: t.id, template: 'b-feature', repos: ['group/app'], steps: ALL_B, summary: '换仓库' })
    expect(again.state).toBe('awaiting_confirm')
    expect(again.plan!.repos).toEqual(['group/app'])
  })

  it('计划不合格：状态不变（必需步骤缺了、仓库不认识）', async () => {
    const r = rig()
    const t = await r.svc.create({ title: 'T', lead: 'lead-1', createdBy: 'person:alice' })
    expect(await codeOf(r.svc.submitPlan('lead-1', { taskId: t.id, template: 'b-feature', repos: ['group/api'], steps: ALL_B.slice(1), summary: 's' }))).toBe('MISSING_REQUIRED')
    expect(await codeOf(r.svc.submitPlan('lead-1', { taskId: t.id, template: 'b-feature', repos: ['group/zzz'], steps: ALL_B, summary: 's' }))).toBe('UNKNOWN_REPO')
    expect(await codeOf(r.svc.submitPlan('lead-1', { taskId: t.id, template: 'nope', repos: ['group/api'], steps: ALL_B, summary: 's' }))).toBe('UNKNOWN_TEMPLATE')
    expect((await r.svc.get(t.id))!.state).toBe('planning')
  })

  it('别的总管不能动这个任务', async () => {
    const r = rig()
    const t = await r.svc.create({ title: 'T', lead: 'lead-1', createdBy: 'person:alice' })
    expect(await codeOf(r.svc.submitPlan('lead-2', { taskId: t.id, template: 'b-feature', repos: ['group/api'], steps: ALL_B, summary: 's' }))).toBe('NOT_YOUR_TASK')
    expect(await codeOf(r.svc.view('lead-2', t.id))).toBe('NOT_YOUR_TASK')
    expect(await codeOf(r.svc.updateBrief('lead-2', t.id, 'x'))).toBe('NOT_YOUR_TASK')
    expect(await codeOf(r.svc.close('lead-2', t.id, 'cancelled', 'x'))).toBe('NOT_YOUR_TASK')
  })

  it('close：planning/awaiting 只能取消；running 可 done（要全部做完）/ failed / cancelled', async () => {
    const r = rig()
    const t = await submitB(r)
    expect(await codeOf(r.svc.close('lead-1', t.id, 'done', 'x'))).toBe('ILLEGAL_TRANSITION')
    expect((await r.svc.close('lead-1', t.id, 'cancelled', '不做了')).state).toBe('cancelled')
    const t2 = await submitB(r)
    await r.svc.confirm(t2.id, 'alice')
    expect(await codeOf(r.svc.close('lead-1', t2.id, 'done', '做完了'))).toBe('NOT_ALL_DONE')
    expect((await r.svc.close('lead-1', t2.id, 'failed', '做不下去')).state).toBe('failed')
  })

  it('close 取消或失败时，把还没结束的子任务和交接一起取消', async () => {
    const r = rig()
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    const kids = await r.svc.children(t.id)
    expect(kids.filter(k => k.state === 'running')).toHaveLength(2) // cases、tech
    await r.svc.close('lead-1', t.id, 'cancelled', '不做了')
    for (const k of await r.svc.children(t.id)) expect(k.state).toBe('cancelled')
    const hs = await r.collab.handoffs.list({})
    expect(hs.length).toBeGreaterThan(0)
    expect(hs.every(h => h.state === 'cancelled')).toBe(true)
  })
})

describe('确认后按步骤先后派活（复用 pickAssignee）', () => {
  it('确认后只派没有 after 的步骤；子任务编号 = 工作项编号 T-0001.n', async () => {
    const r = rig()
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    const kids = await r.svc.children(t.id)
    expect(kids.map(k => k.id)).toEqual(['T-0001.1', 'T-0001.2', 'T-0001.3', 'T-0001.4', 'T-0001.5'])
    expect(kids.map(k => k.state)).toEqual(['running', 'running', 'planning', 'planning', 'planning'])
    expect(kids.map(k => k.title)).toEqual(['测试用例', '技术方案', '方案评审', '按仓库开发', '按仓库开发'])
    expect(kids.map(k => k.repo)).toEqual([null, null, null, 'group/api', 'group/web'])
    expect(kids.every(k => k.parentId === t.id && k.leadBot === 'lead-1')).toBe(true)
    const hs = await r.collab.handoffs.list({})
    expect(hs.map(h => [h.workItem, h.assignee.id, h.state]).sort()).toEqual([['T-0001.1', 'dev-1', 'routed'], ['T-0001.2', 'des-1', 'routed']])
  })

  it('一个步骤要等它 after 里的步骤都完成；人工关卡没放行之前不往下派', async () => {
    const r = rig()
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    await finishChild(r, 'T-0001.1') // 测试用例（auto）
    await r.svc.tick()
    expect((await r.svc.get('T-0001.1'))!.state).toBe('done')
    expect((await r.svc.get('T-0001.3'))!.state).toBe('planning') // 方案评审还在等技术方案
    await finishChild(r, 'T-0001.2', { gate: false }) // 技术方案交了，但人还没确认
    await r.svc.tick()
    const tech = (await r.svc.get('T-0001.2'))!
    expect(tech.state).toBe('running')
    expect(tech.plan!.waitingGate).toBe(true)
    expect((await r.svc.get('T-0001.3'))!.state).toBe('planning')
    await r.collab.store.confirm({ actor: { kind: 'person', id: 'alice' } }, 'T-0001.2/plan@v1') // 人确认
    await r.svc.tick()
    expect((await r.svc.get('T-0001.2'))!.state).toBe('done')
    expect((await r.svc.get('T-0001.3'))!.state).toBe('running') // 方案评审派出去了
    expect((await r.collab.handoffs.list({ workItem: 'T-0001.3' }))[0]!.assignee.id).toBe('rev-1')
  })

  it('doc 产物的人工关卡：用 confirmGate 放行', async () => {
    const r = rig()
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    await finishChild(r, 'T-0001.1')
    await finishChild(r, 'T-0001.2')
    await r.svc.tick()
    await finishChild(r, 'T-0001.3', { gate: false })
    await r.svc.tick()
    expect((await r.svc.get('T-0001.3'))!.state).toBe('running')
    expect((await r.svc.get('T-0001.4'))!.state).toBe('planning')
    await r.svc.confirmGate('T-0001.3', 'alice')
    await r.svc.tick()
    expect((await r.svc.get('T-0001.3'))!.state).toBe('done')
    expect((await r.svc.get('T-0001.4'))!.state).toBe('running')
    expect((await r.svc.get('T-0001.5'))!.state).toBe('running')
  })

  it('confirmGate 只对人工关卡、等关卡中的子任务有效', async () => {
    const r = rig()
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    expect(await codeOf(r.svc.confirmGate('T-0001.1', 'alice'))).toBe('NO_GATE') // auto 关卡
    expect(await codeOf(r.svc.confirmGate('T-0001.3', 'alice'))).toBe('NO_GATE') // 还没派
  })

  it('指派用 pickAssignee：在线的优先、活少的优先；两个仓库的开发分给两个 bot', async () => {
    const r = rig()
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    for (const id of ['T-0001.1', 'T-0001.2', 'T-0001.3']) {
      await finishChild(r, id)
      await r.svc.tick()
    }
    const devs = await Promise.all(['T-0001.4', 'T-0001.5'].map(async id => (await r.collab.handoffs.list({ workItem: id }))[0]!.assignee.id))
    expect(new Set(devs).size).toBe(2)
  })

  it('没有任何 bot 能接：转人（负责人），不卡死', async () => {
    const r = rig()
    r.cands.design = []
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    const h = (await r.collab.handoffs.list({ workItem: 'T-0001.2' }))[0]!
    expect(h.assignee.kind).toBe('person')
  })

  it('计划里指定了承办 bot：按它派；不是这个角色的候选就拒绝', async () => {
    const r = rig()
    const t = await r.svc.create({ title: 'T', lead: 'lead-1', createdBy: 'person:alice' })
    await r.svc.submitPlan('lead-1', { taskId: t.id, template: 'b-feature', repos: ['group/api'], steps: ALL_B.map(s => (s.stepId === 'cases' ? { ...s, assignee: 'dev-2' } : s)), summary: 's' })
    await r.svc.confirm(t.id, 'alice')
    expect((await r.collab.handoffs.list({ workItem: 'T-0001.1' }))[0]!.assignee.id).toBe('dev-2')
    const t2 = await r.svc.create({ title: 'T2', lead: 'lead-1', createdBy: 'person:alice' })
    expect(await codeOf(r.svc.submitPlan('lead-1', { taskId: t2.id, template: 'b-feature', repos: ['group/api'], steps: ALL_B.map(s => (s.stepId === 'cases' ? { ...s, assignee: 'nobody' } : s)), summary: 's' }))).toBe('BAD_ASSIGNEE')
  })

  it('子任务交接带上说明文件：写了目标、上游产物、遇到问题先问组长', async () => {
    const r = rig()
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    const h = (await r.collab.handoffs.list({ workItem: 'T-0001.1' }))[0]!
    expect(h.artifactRefs).toEqual(['T-0001.1/doc@v1'])
    expect(h.createdBy).toEqual({ kind: 'bot', id: 'router' })
    const brief = await r.collab.store.content(await r.collab.store.findByRef('T-0001.1/doc@v1'))
    expect(brief).toContain('测试用例')
    expect(brief).toContain('用户要能导出报表')
    expect(brief).toContain('lead-1')
    expect(brief).toContain('ask')
  })
})

describe('子任务上看板，父任务显示进度', () => {
  it('子任务和父任务都有自己的工作项（有说明文件），所以会出现在现有看板上', async () => {
    const r = rig()
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    const items = (await r.collab.store.list({ project: 'tasks' })).map(m => m.workItem)
    expect(new Set(items)).toEqual(new Set(['T-0001', 'T-0001.1', 'T-0001.2']))
  })

  it('父任务进度：n / m 个子任务完成，随子任务完成变化；写进父任务说明文件的摘要', async () => {
    const r = rig()
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    expect(await r.svc.progress(t.id)).toEqual({ done: 0, total: 5, label: '0 / 5 个子任务完成' })
    await finishChild(r, 'T-0001.1')
    await r.svc.tick()
    expect(await r.svc.progress(t.id)).toEqual({ done: 1, total: 5, label: '1 / 5 个子任务完成' })
    const parentDoc = (await r.collab.store.list({ project: 'tasks', workItem: t.id, type: 'doc' })).at(-1)!
    expect(parentDoc.summary).toContain('1 / 5 个子任务完成')
    expect(parentDoc.summary).toContain('导出报表')
  })

  it('没有变化就不重复写摘要（不刷版本）', async () => {
    const r = rig()
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    const n = async () => (await r.collab.store.list({ project: 'tasks', workItem: t.id, type: 'doc' })).length
    const before = await n()
    await r.svc.tick()
    await r.svc.tick()
    expect(await n()).toBe(before)
  })

  it('全部子任务做完：父任务自动 done，并给总管一个事件', async () => {
    const r = rig()
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    for (const id of ['T-0001.1', 'T-0001.2', 'T-0001.3', 'T-0001.4', 'T-0001.5']) {
      await finishChild(r, id)
      await r.svc.tick()
    }
    expect((await r.svc.get(t.id))!.state).toBe('done')
    expect((await r.svc.view('lead-1', t.id)).events.some(e => e.kind === 'all_done')).toBe(true)
  })
})

describe('事件和门铃', () => {
  it('子任务完成 / 失败 / 卡住 / 有人问问题，都写一条事件', async () => {
    const r = rig({ stuckMinutes: 30 })
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    await finishChild(r, 'T-0001.1')
    const h2 = (await r.collab.handoffs.list({ workItem: 'T-0001.2' }))[0]!
    await r.collab.handoffs.transition({ actor: { kind: 'bot', id: 'des-1' } }, h2.id, 'in_progress', '开始')
    await r.collab.handoffs.transition({ actor: { kind: 'bot', id: 'des-1' } }, h2.id, 'failed', '做不下去')
    await r.svc.recordAsk({ workItem: 'T-0001.1', from: 'dev-1', messageId: 'M-1' })
    await r.svc.tick()
    const kinds = (await r.svc.view('lead-1', t.id)).events.map(e => e.kind)
    expect(kinds).toEqual(expect.arrayContaining(['child_done', 'child_failed', 'ask']))
  })

  it('卡住：交接派出去太久没动静，写一条 child_stuck（只写一次）', async () => {
    const r = rig({ stuckMinutes: 30 })
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    await r.svc.tick()
    expect((await r.svc.view('lead-1', t.id)).events.filter(e => e.kind === 'child_stuck')).toHaveLength(0)
    r.advance(31 * 60)
    await r.svc.tick()
    await r.svc.tick()
    const stuck = (await r.svc.view('lead-1', t.id)).events.filter(e => e.kind === 'child_stuck')
    expect(stuck).toHaveLength(2) // 测试用例和技术方案各一条
  })

  it('同一个任务 30 秒内的事件合并成一次门铃（notify，workItem = 父任务编号）', async () => {
    const r = rig()
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    r.notes.length = 0
    await r.svc.recordAsk({ workItem: 'T-0001.1', from: 'dev-1', messageId: 'M-1' })
    r.advance(10)
    await r.svc.recordAsk({ workItem: 'T-0001.2', from: 'des-1', messageId: 'M-2' })
    r.advance(10)
    await r.svc.tick()
    expect(r.notes).toHaveLength(0) // 还没过 30 秒，不响
    r.advance(15)
    await r.svc.tick()
    expect(r.notes).toHaveLength(1)
    expect(r.notes[0]).toMatchObject({ to: { kind: 'bot', id: 'lead-1' }, workItem: t.id })
    expect(r.notes[0]!.text).toContain('2 条')
    expect(r.notes[0]!.text).toContain('task_get')
    await r.svc.tick()
    expect(r.notes).toHaveLength(1) // 同样的事件不会再响
  })

  it('响过之后又来新事件：隔 30 秒再响一次；总管读过（task_get）的事件不再响', async () => {
    const r = rig()
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    r.advance(40)
    await r.svc.tick()
    r.notes.length = 0
    await r.svc.recordAsk({ workItem: 'T-0001.1', from: 'dev-1', messageId: 'M-3' })
    r.advance(31)
    await r.svc.tick()
    expect(r.notes).toHaveLength(1)
    await r.svc.recordAsk({ workItem: 'T-0001.1', from: 'dev-1', messageId: 'M-4' })
    await r.svc.view('lead-1', t.id) // 总管读了
    r.advance(31)
    await r.svc.tick()
    expect(r.notes).toHaveLength(1)
  })

  it('task_get 读过的事件标成已看；下次只返回没看过的', async () => {
    const r = rig()
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    await r.svc.recordAsk({ workItem: 'T-0001.1', from: 'dev-1', messageId: 'M-1' })
    expect((await r.svc.view('lead-1', t.id)).events.length).toBeGreaterThan(0)
    expect((await r.svc.view('lead-1', t.id)).events).toHaveLength(0)
  })

  it('事件不带正文：ask 只记谁问的、哪个子任务、消息编号', async () => {
    const r = rig()
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    await r.svc.recordAsk({ workItem: 'T-0001.1', from: 'dev-1', messageId: 'M-1' })
    const e = (await r.svc.view('lead-1', t.id)).events.find(x => x.kind === 'ask')!
    expect(e.data).toEqual({ child: 'T-0001.1', from: 'dev-1', messageId: 'M-1' })
  })
})

describe('干活的 bot 有问题默认问组长', () => {
  it('leadFor(子任务) = 父任务的 lead_bot；resolveAsk 把 lead / role:lead 换成组长', async () => {
    const r = rig()
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    expect(await r.svc.leadFor('T-0001.1')).toBe('lead-1')
    expect(await r.svc.leadFor(t.id)).toBe('lead-1')
    expect(await r.svc.leadFor('REQ-9')).toBeUndefined()
    expect(await r.svc.resolveAskTarget('T-0001.1', 'lead')).toBe('lead-1')
    expect(await r.svc.resolveAskTarget('T-0001.1', 'role:lead')).toBe('lead-1')
    expect(await r.svc.resolveAskTarget('T-0001.1', 'dev-2')).toBe('dev-2') // 点名问别人，不拦
    expect(await r.svc.resolveAskTarget('T-0001.1', undefined)).toBe('lead-1') // 没写收件人 = 默认组长
    expect(await codeOf(r.svc.resolveAskTarget('REQ-9', 'lead'))).toBe('NO_LEAD')
  })
})

describe('简报', () => {
  it('不超过 8 KB（按字节）：恰好 8192 字节可以，多一个字节拒绝', async () => {
    const r = rig()
    const t = await r.svc.create({ title: 'T', lead: 'lead-1', createdBy: 'person:alice' })
    await r.svc.updateBrief('lead-1', t.id, 'a'.repeat(8192))
    expect(await codeOf(r.svc.updateBrief('lead-1', t.id, 'a'.repeat(8193)))).toBe('BRIEF_TOO_LARGE')
    expect(await codeOf(r.svc.updateBrief('lead-1', t.id, '中'.repeat(2731)))).toBe('BRIEF_TOO_LARGE') // 2731 × 3 字节 = 8193
    expect((await r.svc.get(t.id))!.brief).toHaveLength(8192)
  })
  it('简报写进任务；task_get 返回简报、子任务、没看过的事件', async () => {
    const r = rig()
    const t = await submitB(r)
    await r.svc.confirm(t.id, 'alice')
    await r.svc.updateBrief('lead-1', t.id, '# 目标\n导出报表')
    const v = await r.svc.view('lead-1', t.id)
    expect(v.task.brief).toContain('导出报表')
    expect(v.children).toHaveLength(5)
    expect(v.children[0]).toMatchObject({ id: 'T-0001.1', state: 'running', title: '测试用例' })
    expect(v.progress.label).toBe('0 / 5 个子任务完成')
  })
})

describe('挑仓库', () => {
  it('reposFromRelaySettings：用接力设置里开了接力的仓库代替「端」标签（标签先忽略）', async () => {
    const cat = reposFromRelaySettings({ view: async () => ({ repos: [{ repo: 'group/api', enabled: true }, { repo: 'group/off', enabled: false }, { repo: 'group/web', enabled: true }] }) })
    expect(await cat.reposForTags([])).toEqual(['group/api', 'group/web'])
    expect(await cat.reposForTags(['backend'])).toEqual(['group/api', 'group/web'])
  })
  it('任务的可选仓库来自 reposForTags', async () => {
    const r = rig()
    const t = await r.svc.create({ title: 'T', lead: 'lead-1', createdBy: 'person:alice' })
    expect((await r.svc.view('lead-1', t.id)).repos).toEqual(REPOS)
  })
})
