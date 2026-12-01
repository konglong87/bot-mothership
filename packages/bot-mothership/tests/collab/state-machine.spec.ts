import { describe, expect, it } from 'vitest'
import { TRANSITIONS, assertTransition, canTransition, isReassign } from '../../src/collab/state-machine.ts'
import { HANDOFF_STATES } from '../../src/collab/types.ts'
import type { HandoffState } from '../../src/collab/types.ts'
import { bot, makeCollab, person } from './helpers.ts'
import type { Collab } from '../../src/collab/collab.ts'

describe('状态机转换表', () => {
  const legal: Array<[HandoffState, HandoffState]> = [
    ['new', 'routed'], ['new', 'cancelled'], ['new', 'failed'],
    ['routed', 'in_progress'], ['routed', 'blocked'], ['routed', 'failed'], ['routed', 'cancelled'],
    ['in_progress', 'needs_review'], ['in_progress', 'blocked'], ['in_progress', 'failed'], ['in_progress', 'cancelled'],
    ['needs_review', 'in_review'], ['needs_review', 'blocked'], ['needs_review', 'failed'], ['needs_review', 'cancelled'],
    ['in_review', 'done'], ['in_review', 'blocked'], ['in_review', 'failed'], ['in_review', 'cancelled'],
    ['blocked', 'in_progress'], ['blocked', 'routed'], ['blocked', 'failed'], ['blocked', 'cancelled'],
    ['failed', 'routed'], ['failed', 'cancelled']
  ]
  const key = (a: string, b: string) => `${a}>${b}`
  const legalSet = new Set(legal.map(([a, b]) => key(a, b)))

  it('9 × 9 = 81 对里，只有列出的合法转换能通过，其余全部拒绝', () => {
    let checked = 0
    for (const from of HANDOFF_STATES) {
      for (const to of HANDOFF_STATES) {
        checked += 1
        const expected = legalSet.has(key(from, to))
        expect(canTransition(from, to), key(from, to)).toBe(expected)
        if (expected) expect(() => assertTransition(from, to)).not.toThrow()
        else expect(() => assertTransition(from, to), key(from, to)).toThrowError(expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }))
      }
    }
    expect(checked).toBe(81)
    expect(Object.values(TRANSITIONS).flat()).toHaveLength(legal.length)
  })

  it('主线是 new → routed → in_progress → needs_review → in_review → done；done 和 cancelled 是终态', () => {
    const chain: HandoffState[] = ['new', 'routed', 'in_progress', 'needs_review', 'in_review', 'done']
    for (let i = 0; i < chain.length - 1; i += 1) expect(canTransition(chain[i]!, chain[i + 1]!)).toBe(true)
    expect(TRANSITIONS.done).toEqual([])
    expect(TRANSITIONS.cancelled).toEqual([])
  })

  it('没有回退边（审核要求修改走新交接，不拉回旧交接）', () => {
    expect(canTransition('in_review', 'in_progress')).toBe(false)
    expect(canTransition('needs_review', 'in_progress')).toBe(false)
    expect(canTransition('done', 'in_progress')).toBe(false)
  })

  it('blocked / failed 回到 routed 才算改派', () => {
    expect(isReassign('failed', 'routed')).toBe(true)
    expect(isReassign('blocked', 'routed')).toBe(true)
    expect(isReassign('new', 'routed')).toBe(false)
  })
})

async function setup(): Promise<{ c: Collab; id: string; mrRef: string }> {
  const c = makeCollab()
  const mr = await c.store.put(bot('wish-dev'), { project: 'proj', workItem: 'REQ-P001', type: 'mr', content: '# MR', ref: { repo: 'r', mrId: 'mr-1', sourceSha: 'abcdef1' } })
  const mrRef = `REQ-P001/mr@v${mr.version}`
  // 派给 wish-dev 的开发交接（即时指派，输入是 MR 草稿以外的东西也行；这里直接用这个 mr 当引用）
  const h = await c.handoffs.create(person('alice'), { workItem: 'REQ-P001', trigger: 'instant', to: { kind: 'bot', id: 'wish-dev' }, artifactRefs: [mrRef] })
  return { c, id: h.id, mrRef }
}

describe('交接的服务级转换', () => {
  it('创建后是 routed，历史里有 null→new 和 new→routed，且只带引用', async () => {
    const { c, id } = await setup()
    const h = await c.handoffs.get(id)
    expect(h.state).toBe('routed')
    expect(h.history.map(t => [t.from, t.to])).toEqual([[null, 'new'], ['new', 'routed']])
    expect(h.history[0]).toMatchObject({ by: { kind: 'person', id: 'alice' }, artifactRefs: ['REQ-P001/mr@v1'] })
    expect(h.routing[0]).toMatchObject({ trigger: 'instant', ruleId: 'instant', target: { kind: 'bot', id: 'wish-dev', role: 'dev' } })
  })

  it('走完整条主线，每次转换记录 from/to/by/reason/at/artifactRefs', async () => {
    const { c, id, mrRef } = await setup()
    await c.handoffs.transition(bot('wish-dev'), id, 'in_progress', '开工')
    await c.handoffs.transition(bot('wish-dev'), id, 'needs_review', '做完了', [mrRef])
    await c.handoffs.transition(bot('review-bot'), id, 'in_review', '开始审')
    const done = await c.handoffs.transition(bot('review-bot'), id, 'done', '通过')
    expect(done.state).toBe('done')
    const last = done.history.at(-1)!
    expect(last).toMatchObject({ from: 'in_review', to: 'done', by: { kind: 'bot', id: 'review-bot' }, reason: '通过', artifactRefs: [] })
    expect(last.at).toBeTruthy()
    expect(done.history[3]).toMatchObject({ from: 'in_progress', to: 'needs_review', artifactRefs: [mrRef] })
    const transitions = (await c.audit.read()).filter(e => e.kind === 'handoff.transition')
    expect(transitions.map(e => `${e.from}>${e.to}`)).toEqual(['new>routed', 'routed>in_progress', 'in_progress>needs_review', 'needs_review>in_review', 'in_review>done'])
  })

  it('非法转换被拒绝，状态不变，并写进审计', async () => {
    const { c, id } = await setup()
    await expect(c.handoffs.transition(bot('wish-dev'), id, 'done', '想直接完成')).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' })
    await expect(c.handoffs.transition(bot('wish-dev'), id, 'needs_review', '跳步', ['REQ-P001/mr@v1'])).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' })
    expect((await c.handoffs.get(id)).state).toBe('routed')
    const denied = (await c.audit.read()).filter(e => e.kind === 'handoff.denied')
    expect(denied).toHaveLength(2)
    expect(denied[0]).toMatchObject({ actor: { id: 'wish-dev' }, from: 'routed', to: 'done' })
  })

  it('终态不能再转换', async () => {
    const { c, id } = await setup()
    await c.handoffs.transition(person('alice'), id, 'cancelled', '不做了')
    for (const to of HANDOFF_STATES) await expect(c.handoffs.transition(person('alice'), id, to, 'x', ['REQ-P001/mr@v1'])).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' })
  })

  it('提交审核必须带产物引用；引用必须存在且属于同一工作项', async () => {
    const { c, id } = await setup()
    await c.handoffs.transition(bot('wish-dev'), id, 'in_progress', '开工')
    await expect(c.handoffs.transition(bot('wish-dev'), id, 'needs_review', '做完了')).rejects.toMatchObject({ code: 'NO_REFS' })
    await expect(c.handoffs.transition(bot('wish-dev'), id, 'needs_review', '做完了', ['REQ-P001/mr@v9'])).rejects.toMatchObject({ code: 'ARTIFACT_NOT_FOUND' })
    await expect(c.handoffs.transition(bot('wish-dev'), id, 'needs_review', '做完了', ['REQ-P002/mr@v1'])).rejects.toMatchObject({ code: 'WORK_ITEM_MISMATCH' })
  })

  it('理由必填、不超过 200 字（交接不带正文）', async () => {
    const { c, id } = await setup()
    await expect(c.handoffs.transition(bot('wish-dev'), id, 'in_progress', ' ')).rejects.toMatchObject({ code: 'BAD_REASON' })
    await expect(c.handoffs.transition(bot('wish-dev'), id, 'in_progress', 'x'.repeat(201))).rejects.toMatchObject({ code: 'BAD_REASON' })
  })

  it('权限：bot 只能推进派给自己的交接；审核环节必须由别人（review 角色的 bot 或人）来做', async () => {
    const { c, id, mrRef } = await setup()
    await expect(c.handoffs.transition(bot('autofix'), id, 'in_progress', '抢活')).rejects.toMatchObject({ code: 'NOT_ALLOWED' })
    await c.handoffs.transition(bot('wish-dev'), id, 'in_progress', '开工')
    await c.handoffs.transition(bot('wish-dev'), id, 'needs_review', '做完了', [mrRef])
    await expect(c.handoffs.transition(bot('wish-dev'), id, 'in_review', '自己审自己')).rejects.toMatchObject({ code: 'NOT_ALLOWED' })
    await expect(c.handoffs.transition(bot('autofix'), id, 'in_review', '非审核角色')).rejects.toMatchObject({ code: 'NOT_ALLOWED' })
    await c.handoffs.transition(person('bob'), id, 'in_review', '人来审')
    await expect(c.handoffs.transition(bot('wish-dev'), id, 'done', '自己关')).rejects.toMatchObject({ code: 'NOT_ALLOWED' })
    expect((await c.handoffs.transition(bot('review-bot'), id, 'done', '通过')).state).toBe('done')
  })

  it('改派：failed → routed 换同角色的另一个 bot，没有可派的就转人', async () => {
    const { c, id } = await setup() // dev 角色：wish-dev、autofix
    await c.handoffs.transition(bot('wish-dev'), id, 'in_progress', '开工')
    await c.handoffs.transition(bot('wish-dev'), id, 'failed', '跑不下去')
    const re = await c.handoffs.transition(bot('wish-dev'), id, 'routed', '请改派')
    expect(re.assignee).toMatchObject({ kind: 'bot', id: 'autofix', role: 'dev' })
    expect(re.routing.at(-1)).toMatchObject({ ruleId: 'reassign', target: { id: 'autofix' } })
    expect(re.routing.at(-1)!.reason).toContain('改派给同角色的 autofix')

    await c.handoffs.transition(bot('autofix'), id, 'in_progress', '接手')
    await c.handoffs.transition(bot('autofix'), id, 'blocked', '缺权限')
    const toPerson = await c.handoffs.transition(person('bob'), id, 'routed', '再改派')
    expect(toPerson.assignee).toMatchObject({ kind: 'person', id: 'alice', role: 'dev' }) // REQ-P001 的负责人
    expect(toPerson.routing.at(-1)).toMatchObject({ ruleId: 'reassign-no-bot' })
    const decisions = (await c.audit.read()).filter(e => e.kind === 'route.decision')
    expect(decisions.map(e => (e.decision as { ruleId: string }).ruleId)).toEqual(['instant', 'reassign', 'reassign-no-bot'])
  })

  it('已经换过的 bot 不会被改派回来', async () => {
    const c = makeCollab({ bots: { dev: ['a', 'b', 'c'] } })
    const mr = await c.store.put(bot('a'), { project: 'proj', workItem: 'W-1', type: 'mr', content: 'x', ref: { repo: 'r', mrId: '1', sourceSha: 'abcdef1' } })
    const h = await c.handoffs.create(bot('a'), { workItem: 'W-1', trigger: 'instant', to: { kind: 'bot', id: 'a' }, artifactRefs: [`W-1/mr@v${mr.version}`] })
    await c.handoffs.transition(person('p'), h.id, 'failed', 'a 失败')
    expect((await c.handoffs.transition(person('p'), h.id, 'routed', '改派')).assignee.id).toBe('b')
    await c.handoffs.transition(person('p'), h.id, 'failed', 'b 失败')
    expect((await c.handoffs.transition(person('p'), h.id, 'routed', '改派')).assignee.id).toBe('c')
  })

  it('handoff 列表可按承办方和是否进行中过滤', async () => {
    const { c, id } = await setup()
    expect((await c.handoffs.list({ assignee: 'wish-dev', active: true })).map(h => h.id)).toEqual([id])
    await c.handoffs.transition(person('alice'), id, 'cancelled', '撤销')
    expect(await c.handoffs.list({ active: true })).toEqual([])
    expect((await c.handoffs.list({ state: 'cancelled' })).map(h => h.id)).toEqual([id])
  })

  it('即时指派：未知 bot 被拒绝；定时触发只留接口', async () => {
    const { c, mrRef } = await setup()
    await expect(c.handoffs.create(person('alice'), { workItem: 'REQ-P001', trigger: 'instant', to: { kind: 'bot', id: 'ghost' }, artifactRefs: [mrRef] })).rejects.toMatchObject({ code: 'UNKNOWN_BOT' })
    await expect(c.handoffs.create(person('alice'), { workItem: 'REQ-P001', trigger: 'scheduled', artifactRefs: [mrRef] })).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' })
    await expect(c.handoffs.create(person('alice'), { workItem: 'REQ-P001', trigger: 'instant', to: { kind: 'person', id: 'bob' } })).rejects.toMatchObject({ code: 'NO_REFS' })
  })
})
