import { describe, expect, it } from 'vitest'
import { TaskService, staticRepos } from '../../src/collab/tasks.ts'
import { effectiveTemplates } from '../../src/collab/templates.ts'
import { LEAD_GUIDE } from '../../src/task-guide.ts'
import { person } from './helpers.ts'
import { ALL_B, REPOS, confirmPlan, finishChild, rig, submitB } from './task-helpers.ts'
import type { Rig } from './task-helpers.ts'

const codeOf = async (p: Promise<unknown>): Promise<string | undefined> => {
  try {
    await p
  } catch (error) {
    return (error as { code?: string }).code
  }
  return undefined
}
const kindsOf = async (r: Rig, id: string) => (r.db.prepare('SELECT kind FROM task_events WHERE task_id = ? ORDER BY id').all(id) as Array<{ kind: string }>).map(e => e.kind)
const running = async (r: Rig, id: string) => (await r.svc.children(id)).filter(k => k.state === 'running')
const lastHandoff = async (r: Rig, child: string) => (await r.collab.handoffs.list({ workItem: child })).at(-1)!

describe('1 子任务完成后，它的交接一起结案（不再背着负载）', () => {
  it('子任务 done 时对应交接转 done；整个任务做完后没有任何没结束的交接', async () => {
    const r = rig()
    const t = await submitB(r, ['group/api'])
    await confirmPlan(r, t.id)
    await finishChild(r, 'T-0001.1')
    await r.svc.tick()
    expect((await lastHandoff(r, 'T-0001.1')).state).toBe('done')
    for (let i = 0; i < 6; i++) {
      for (const k of await running(r, t.id)) await finishChild(r, k.id)
      await r.svc.tick()
    }
    expect((await r.svc.get(t.id))!.state).toBe('done')
    const open = (await r.collab.handoffs.list({})).filter(h => !['done', 'cancelled'].includes(h.state))
    expect(open).toEqual([])
  })
})

describe('2 交接被外面取消：写事件并响门铃', () => {
  it('子任务变 cancelled，写 child_cancelled，30 秒后给总管一次门铃', async () => {
    const r = rig()
    const t = await submitB(r, ['group/api'])
    await confirmPlan(r, t.id)
    const h = await lastHandoff(r, 'T-0001.1')
    await r.collab.handoffs.transition(person('admin'), h.id, 'cancelled', '不要了')
    r.notes.length = 0
    await r.svc.tick()
    expect((await r.svc.get('T-0001.1'))!.state).toBe('cancelled')
    expect(await kindsOf(r, t.id)).toContain('child_cancelled')
    r.advance(31)
    await r.svc.tick()
    expect(r.notes.filter(n => n.to.id === 'lead-1')).toHaveLength(1)
    expect(r.notes[0]!.text).toContain('子任务被取消')
  })
})

describe('3 失败的子任务能恢复，总管 / 人能重试', () => {
  it('交接 failed → 子任务 failed；交接被改派回 routed → 子任务回到 running（child_resumed）；交了产物就 done', async () => {
    const r = rig()
    const t = await submitB(r, ['group/api'])
    await confirmPlan(r, t.id)
    const h = await lastHandoff(r, 'T-0001.1')
    await r.collab.handoffs.transition({ actor: { kind: 'bot', id: h.assignee.id } }, h.id, 'failed', '做不下去')
    await r.svc.tick()
    expect((await r.svc.get('T-0001.1'))!.state).toBe('failed')
    await r.collab.handoffs.transition(person('admin'), h.id, 'routed', '改派')
    await r.svc.tick()
    expect((await r.svc.get('T-0001.1'))!.state).toBe('running')
    expect(await kindsOf(r, t.id)).toContain('child_resumed')
    await finishChild(r, 'T-0001.1')
    await r.svc.tick()
    expect((await r.svc.get('T-0001.1'))!.state).toBe('done')
  })

  it('recordAsk：只有任务的参与者（子任务承办人、创建人）发的 ask 才记成事件，局外人的不记', async () => {
    const r = rig()
    const t = await submitB(r, ['group/api'])
    await confirmPlan(r, t.id)
    const h = await lastHandoff(r, 'T-0001.1')
    const worker = h.assignee.id
    expect(await r.svc.recordAsk({ workItem: 'T-0001.1', from: 'rando-bot', messageId: 'MSG-1' })).toBe(false)
    expect(await r.svc.recordAsk({ workItem: 'T-0001.1', from: worker, messageId: 'MSG-2' })).toBe(true)
    expect(await r.svc.recordAsk({ workItem: t.id, from: 'alice', messageId: 'MSG-3' })).toBe(true) // 创建人（person:alice）
    expect((await kindsOf(r, t.id)).filter(k => k === 'ask')).toHaveLength(2)
  })

  it('失败 → 重试 → 新交接再被取消：旧的 failed 交接还在，也要写 child_cancelled', async () => {
    const r = rig()
    const t = await submitB(r, ['group/api'])
    await confirmPlan(r, t.id)
    const h = await lastHandoff(r, 'T-0001.1')
    await r.collab.handoffs.transition({ actor: { kind: 'bot', id: h.assignee.id } }, h.id, 'failed', '做不下去')
    await r.svc.tick()
    await r.svc.retryChild('lead-1', t.id, 'T-0001.1')
    const hs = await r.collab.handoffs.list({ workItem: 'T-0001.1' })
    const fresh = hs.find(x => !['done', 'cancelled', 'failed'].includes(x.state))!
    await r.collab.handoffs.transition(person('admin'), fresh.id, 'cancelled', '不要了')
    await r.svc.tick()
    expect((await r.svc.get('T-0001.1'))!.state).toBe('cancelled')
    expect((await kindsOf(r, t.id)).filter(k => k === 'child_cancelled')).toHaveLength(1)
  })

  it('重试：失败的子任务重新派（新说明版本 + 新交接）；只有 failed / cancelled 能重试；别的总管不行', async () => {
    const r = rig()
    const t = await submitB(r, ['group/api'])
    await confirmPlan(r, t.id)
    const h = await lastHandoff(r, 'T-0001.1')
    await r.collab.handoffs.transition({ actor: { kind: 'bot', id: h.assignee.id } }, h.id, 'failed', '做不下去')
    await r.svc.tick()
    expect(await codeOf(r.svc.retryChild('lead-2', t.id, 'T-0001.1'))).toBe('NOT_YOUR_TASK')
    expect(await codeOf(r.svc.retryChild('lead-1', t.id, 'T-0001.2'))).toBe('NOT_RETRYABLE') // 还在跑
    const k = await r.svc.retryChild('lead-1', t.id, 'T-0001.1')
    expect(k.state).toBe('running')
    const hs = await r.collab.handoffs.list({ workItem: 'T-0001.1' })
    expect(hs).toHaveLength(2)
    expect(hs.filter(x => !['done', 'cancelled', 'failed'].includes(x.state))).toHaveLength(1)
    expect((await r.collab.store.list({ project: 'tasks', workItem: 'T-0001.1', type: 'doc' })).length).toBe(2)
    await finishChild(r, 'T-0001.1')
    await r.svc.tick()
    expect((await r.svc.get('T-0001.1'))!.state).toBe('done')
  })

  it('人（后台 / 右侧栏）也能重试；取消的子任务也行', async () => {
    const r = rig()
    const t = await submitB(r, ['group/api'])
    await confirmPlan(r, t.id)
    const h = await lastHandoff(r, 'T-0001.1')
    await r.collab.handoffs.transition(person('admin'), h.id, 'cancelled', 'x')
    await r.svc.tick()
    expect((await r.svc.get('T-0001.1'))!.state).toBe('cancelled')
    expect((await r.svc.retryChildBy(t.id, 'T-0001.1', 'alice')).state).toBe('running')
  })
})

describe('4 所有写入都走注入的 exclusive', () => {
  it('每条 INSERT / UPDATE / DELETE 都在 exclusive 里执行；确认时建子任务和改状态在同一个 exclusive 里', async () => {
    const r = rig()
    let depth = 0
    const batches: string[][] = []
    const exclusive = async <T>(fn: () => Promise<T>): Promise<T> => {
      depth += 1
      batches.push([])
      try {
        return await fn()
      } finally {
        depth -= 1
      }
    }
    const violations: string[] = []
    const orig = r.db.prepare.bind(r.db)
    ;(r.db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
      if (/^\s*(INSERT|UPDATE|DELETE)/i.test(sql)) {
        if (depth === 0) violations.push(sql)
        else batches.at(-1)!.push(sql.trim().split(/\s+/).slice(0, 3).join(' '))
      }
      return orig(sql)
    }
    const svc = new TaskService({ db: r.db, collab: r.collab, now: () => new Date(r.clock.ms), candidates: async role => r.cands[role] ?? [], notify: async () => undefined, repos: staticRepos(REPOS), templates: async () => effectiveTemplates(undefined), exclusive })
    const t = await svc.create({ title: 'T', lead: 'lead-1', createdBy: 'person:alice' })
    await svc.submitPlan('lead-1', { taskId: t.id, template: 'b-feature', repos: ['group/api'], steps: ALL_B, summary: 's' })
    batches.length = 0
    await svc.confirm(t.id, 'alice', (await svc.get(t.id))!.plan!.hash!)
    await svc.updateBrief('lead-1', t.id, 'x')
    await svc.view('lead-1', t.id)
    await svc.tick()
    await svc.close('lead-1', t.id, 'cancelled', 'x')
    expect(violations).toEqual([])
    const confirmBatch = batches.find(b => b.some(s => s.startsWith('INSERT INTO tasks')))!
    // 建子任务的 INSERT（一条预处理语句跑 4 次）和改父任务状态的 UPDATE 在同一个 exclusive 批次里
    expect(r.db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE parent_id = ?').get(t.id)).toEqual({ n: 4 })
    expect(confirmBatch.some(s => s.startsWith('UPDATE tasks SET'))).toBe(true)
  })
})

describe('5 确认的是人看到的那一版计划', () => {
  it('总管在人看计划时又交了一版：用旧 hash 确认被拒绝（PLAN_CHANGED），用新的才行', async () => {
    const r = rig()
    const t = await submitB(r, ['group/api'])
    const oldHash = (await r.svc.get(t.id))!.plan!.hash!
    await r.svc.submitPlan('lead-1', { taskId: t.id, template: 'b-feature', repos: ['group/api', 'group/app'], steps: ALL_B, summary: '改了仓库' })
    const newHash = (await r.svc.get(t.id))!.plan!.hash!
    expect(newHash).not.toBe(oldHash)
    expect(await codeOf(r.svc.confirm(t.id, 'alice', oldHash))).toBe('PLAN_CHANGED')
    expect((await r.svc.get(t.id))!.state).toBe('awaiting_confirm')
    expect((await r.svc.confirm(t.id, 'alice', newHash)).state).toBe('running')
  })
  it('hash 只看计划内容：同样的计划重交，hash 不变', async () => {
    const r = rig()
    const t = await submitB(r, ['group/api'])
    const h1 = (await r.svc.get(t.id))!.plan!.hash
    await r.svc.submitPlan('lead-1', { taskId: t.id, template: 'b-feature', repos: ['group/api'], steps: ALL_B, summary: '按 B 端流程做' })
    expect((await r.svc.get(t.id))!.plan!.hash).toBe(h1)
  })
})

describe('6 门铃已响的位置存在库里，重启不再重复响', () => {
  it('新建一个服务实例（模拟重启）后再扫，不再为响过的事件响铃；没响过的照常响', async () => {
    const r = rig()
    const t = await submitB(r, ['group/api'])
    await confirmPlan(r, t.id)
    await r.svc.recordAsk({ workItem: 'T-0001.1', from: 'dev-1', messageId: 'M-1' })
    r.advance(31)
    await r.svc.tick()
    const bells = () => r.notes.filter(n => n.to.id === 'lead-1').length
    expect(bells()).toBe(1)
    expect((r.db.prepare('SELECT COUNT(*) AS n FROM task_events WHERE rung_at IS NOT NULL').get() as { n: number }).n).toBeGreaterThan(0)
    const again = () => new TaskService({ db: r.db, collab: r.collab, now: () => new Date(r.clock.ms), candidates: async role => r.cands[role] ?? [], notify: async (to, text, w) => void r.notes.push({ to, text, workItem: w }), repos: staticRepos(REPOS), templates: async () => effectiveTemplates(undefined) })
    await again().tick()
    expect(bells()).toBe(1)
    await r.svc.recordAsk({ workItem: 'T-0001.2', from: 'des-1', messageId: 'M-2' })
    r.advance(31)
    await again().tick()
    expect(bells()).toBe(2)
  })
  it('响铃失败（notify 抛错）：不标成已响，下次扫再试', async () => {
    const r = rig()
    let fail = true
    const svc = new TaskService({ db: r.db, collab: r.collab, now: () => new Date(r.clock.ms), candidates: async () => [], notify: async (to, text, w) => { if (fail) throw new Error('down'); r.notes.push({ to, text, workItem: w }) }, repos: staticRepos(REPOS), templates: async () => effectiveTemplates(undefined) })
    const t = await svc.create({ title: 'T', lead: 'lead-1', createdBy: 'person:alice' })
    await svc.recordAsk({ workItem: t.id, from: 'alice', messageId: 'M' })
    r.advance(31)
    await svc.tick().catch(() => undefined)
    expect(r.notes).toHaveLength(0)
    fail = false
    await svc.tick()
    expect(r.notes).toHaveLength(1)
  })
})

describe('7 事件清理', () => {
  it('已结束任务的事件超过 30 天删掉；没结束的任务、不到 30 天的不删；响铃后的结束任务不再被扫', async () => {
    const r = rig()
    const t1 = await r.svc.create({ title: 'done', lead: 'lead-1', createdBy: 'person:alice' })
    const t2 = await r.svc.create({ title: 'live', lead: 'lead-1', createdBy: 'person:alice' })
    for (const t of [t1, t2]) await r.svc.recordAsk({ workItem: t.id, from: 'alice', messageId: 'M' })
    await r.svc.close('lead-1', t1.id, 'cancelled', '不做了')
    r.advance(31)
    await r.svc.tick()
    r.advance(31 * 86400)
    const res = await r.svc.tick()
    const left = (id: string) => (r.db.prepare('SELECT COUNT(*) AS n FROM task_events WHERE task_id = ?').get(id) as { n: number }).n
    expect(res.purged).toBeGreaterThan(0)
    expect(left(t1.id)).toBe(0)
    expect(left(t2.id)).toBeGreaterThan(0) // 没结束的任务，事件留着
  })
  it('不到 30 天的不删', async () => {
    const r = rig()
    const t = await r.svc.create({ title: 'done', lead: 'lead-1', createdBy: 'person:alice' })
    await r.svc.recordAsk({ workItem: t.id, from: 'alice', messageId: 'M' })
    await r.svc.close('lead-1', t.id, 'cancelled', '不做了')
    r.advance(29 * 86400)
    expect((await r.svc.tick()).purged).toBe(0)
  })
})

describe('8 task_get 只标实际返回的事件为已看，并告诉还剩多少', () => {
  it('250 条未读：先返回 200，remaining 50；再读返回 50，remaining 0', async () => {
    const r = rig()
    const t = await r.svc.create({ title: 'x', lead: 'lead-1', createdBy: 'person:a' })
    for (let i = 0; i < 250; i++) await r.svc.recordAsk({ workItem: t.id, from: 'a', messageId: `m${i}` })
    const v1 = await r.svc.view('lead-1', t.id)
    expect(v1.events).toHaveLength(200)
    expect(v1.remaining).toBe(50)
    expect(v1.events[0]!.data.messageId).toBe('m0') // 先给最老的
    const v2 = await r.svc.view('lead-1', t.id)
    expect(v2.events).toHaveLength(50)
    expect(v2.remaining).toBe(0)
    expect(v2.events[0]!.data.messageId).toBe('m200')
  })
})

describe('9 确认、驳回只给创建人或管理员', () => {
  it('别人 FORBIDDEN；创建人和管理员可以；总管自己建的任务（创建人是 bot）只有管理员能确认', async () => {
    const r = rig()
    const t = await submitB(r, ['group/api'])
    expect(await codeOf(r.svc.reject(t.id, 'bob', '不行'))).toBe('FORBIDDEN')
    expect(await codeOf(confirmPlan(r, t.id, 'bob'))).toBe('FORBIDDEN')
    expect((await r.svc.get(t.id))!.state).toBe('awaiting_confirm')
    const botMade = await r.svc.create({ title: 'bot', lead: 'lead-1', createdBy: 'bot:lead-1' })
    await r.svc.submitPlan('lead-1', { taskId: botMade.id, template: 'b-feature', repos: ['group/api'], steps: ALL_B, summary: 's' })
    expect(await codeOf(confirmPlan(r, botMade.id, 'alice'))).toBe('FORBIDDEN')
    expect((await confirmPlan(r, botMade.id, 'root', { admin: true })).state).toBe('running')
    expect((await r.svc.reject(t.id, 'alice', '换仓库')).state).toBe('planning')
  })
})

describe('10 createForLead：总管要在线；审计写真正的人', () => {
  it('没有在线的托管总管：no_lead；离线的、没托管的、被挡住的都不算', async () => {
    const r = rig()
    const mk = (leads: Array<{ id: string; online: boolean; hosted: boolean; blocked?: 'paused' }>) => r.svc.createForLead({ title: 'T', text: 'x', createdBy: 'person:alice', leads })
    expect(await codeOf(mk([{ id: 'l1', online: false, hosted: true }]))).toBe('no_lead')
    expect(await codeOf(mk([{ id: 'l2', online: true, hosted: false }]))).toBe('no_lead')
    expect(await codeOf(mk([{ id: 'l3', online: true, hosted: true, blocked: 'paused' }]))).toBe('no_lead')
    expect(await codeOf(mk([]))).toBe('no_lead')
    expect((await mk([{ id: 'l1', online: false, hosted: true }, { id: 'l4', online: true, hosted: true }])).leadBot).toBe('l4')
  })
  it('审计里的操作人是真正的人，不是总管', async () => {
    const r = rig()
    await r.svc.createForLead({ title: 'T', text: 'x', createdBy: 'person:alice', leads: [{ id: 'lead-1', online: true, hosted: true }] })
    const entry = (await r.collab.audit.read()).filter(e => e.kind === 'task.create').at(-1)!
    expect(entry.actor).toEqual({ kind: 'person', id: 'alice' })
  })
})

describe('11 派活和正常派活一致', () => {
  it('计划里点名的 bot 派出前被暂停了：换成别的候选，不派给它', async () => {
    const r = rig()
    const t = await r.svc.create({ title: 'T', lead: 'lead-1', createdBy: 'person:alice' })
    await r.svc.submitPlan('lead-1', { taskId: t.id, template: 'b-feature', repos: ['group/api'], steps: ALL_B.map(s => (s.stepId === 'cases' ? { ...s, assignee: 'dev-2' } : s)), summary: 's' })
    r.cands.dev = [{ id: 'dev-1', online: true, hosted: false }, { id: 'dev-2', online: true, hosted: false, blocked: 'paused' }]
    await confirmPlan(r, t.id)
    expect((await lastHandoff(r, 'T-0001.1')).assignee.id).toBe('dev-1')
  })
  it('一次放行多个子任务只列一遍全部交接（不是每个子任务列一遍）', async () => {
    const r = rig()
    const t = await submitB(r, ['group/api', 'group/web'])
    const orig = r.collab.handoffs.list.bind(r.collab.handoffs)
    let full = 0
    r.collab.handoffs.list = (async (filter: Parameters<typeof orig>[0] = {}) => {
      if (!filter.workItem) full += 1
      return orig(filter)
    }) as typeof orig
    await confirmPlan(r, t.id) // 同时派 cases 和 tech 两个
    expect(full).toBeLessThanOrEqual(1)
  })
})

describe('12 创建人不能由总管随便填', () => {
  it('create 不再接受总管给的「谁交给我的」：tool 层已忽略（见 task-tools.spec）；服务层 createdBy 由面板动作 / 消息带来', async () => {
    const r = rig()
    const t = await r.svc.createForLead({ title: 'T', text: 'x', createdBy: 'person:alice', leads: [{ id: 'lead-1', online: true, hosted: true }] })
    expect(t.createdBy).toBe('person:alice')
  })
})

describe('13 perRepo 要用开了接力的仓库', () => {
  it('不认识的仓库：错误信息说清楚「只能选开了接力的仓库」；指引里也写了', async () => {
    const r = rig()
    const t = await r.svc.create({ title: 'T', lead: 'lead-1', createdBy: 'person:alice' })
    const err = await r.svc.submitPlan('lead-1', { taskId: t.id, template: 'b-feature', repos: ['group/none'], steps: ALL_B, summary: 's' }).catch(e => e as Error)
    expect((err as { code?: string }).code).toBe('UNKNOWN_REPO')
    expect((err as Error).message).toContain('接力')
    expect(LEAD_GUIDE).toContain('UNKNOWN_REPO')
    expect(LEAD_GUIDE).toContain('接力')
  })
})
