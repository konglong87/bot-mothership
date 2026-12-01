import { describe, expect, it } from 'vitest'
import { DEFAULT_RULES, route } from '../../src/collab/router.ts'
import { bot, makeCollab, makeConfig, person, putConfirmed, reviewJson } from './helpers.ts'
import type { Collab } from '../../src/collab/collab.ts'

const NOW = new Date('2026-12-01T00:00:00Z')

async function decideFor(c: Collab, ref: string) {
  return (await c.handoffs.decide(person('alice'), ref, 'template')).decision
}

async function putMr(c: Collab, sha = 'abcdef1234567') {
  const m = await c.store.put(bot('wish-dev'), { project: 'proj', workItem: 'REQ-P001', type: 'mr', content: '# MR', ref: { repo: 'r', mrId: 'mr-1', sourceSha: sha } })
  return `REQ-P001/mr@v${m.version}`
}

async function putReview(c: Collab, verdict: string, mr = 'mr-1') {
  const m = await c.store.put(bot('review-bot'), {
    project: 'proj',
    workItem: 'REQ-P001',
    type: 'review',
    content: reviewJson({ verdict, mr, findings: verdict === 'changes' ? [{ level: 'must', text: '问题' }] : [] })
  })
  return `REQ-P001/review@v${m.version}`
}

describe('规则表（默认规则）', () => {
  it('规则表是数据：7 条，id 唯一', () => {
    expect(DEFAULT_RULES).toHaveLength(7)
    expect(new Set(DEFAULT_RULES.map(r => r.id)).size).toBe(7)
  })

  it('requirement 确认 → design（figma-bot）', async () => {
    const c = makeCollab()
    const ref = await putConfirmed(c, 'REQ-P001', 'requirement')
    const d = await decideFor(c, ref)
    expect(d).toMatchObject({ ruleId: 'requirement-confirmed', target: { kind: 'bot', id: 'figma-bot', role: 'design' }, source: ref, trigger: 'template' })
    expect(d.reason).toContain('需求已确认')
  })

  it('design 确认 → dev；plan 确认 → dev', async () => {
    const c = makeCollab()
    expect(await decideFor(c, await putConfirmed(c, 'REQ-P001', 'design'))).toMatchObject({ ruleId: 'design-confirmed', target: { id: 'wish-dev', role: 'dev' } })
    expect(await decideFor(c, await putConfirmed(c, 'REQ-P001', 'plan'))).toMatchObject({ ruleId: 'plan-confirmed', target: { id: 'wish-dev', role: 'dev' } })
  })

  it('未确认的 requirement / design / plan 不路由，并说明原因', async () => {
    const c = makeCollab()
    for (const type of ['requirement', 'design', 'plan'] as const) {
      const m = await c.store.put(bot('requirement-bot'), { project: 'proj', workItem: 'REQ-P001', type, content: 'x' })
      const d = await decideFor(c, `REQ-P001/${type}@v${m.version}`)
      expect(d).toMatchObject({ target: null, ruleId: 'none' })
      expect(d.reason).toContain('还没有被人确认')
    }
  })

  it('被取代（superseded）的版本也不路由', async () => {
    const c = makeCollab()
    const v1 = await putConfirmed(c, 'REQ-P001', 'requirement')
    await putConfirmed(c, 'REQ-P001', 'requirement')
    expect((await decideFor(c, v1)).target).toBeNull()
  })

  it('mr 产出 → review（review-bot），草稿也路由', async () => {
    const c = makeCollab()
    expect(await decideFor(c, await putMr(c))).toMatchObject({ ruleId: 'mr-produced', target: { kind: 'bot', id: 'review-bot', role: 'review' } })
  })

  it('review=changes → 回 dev，轮次 +1', async () => {
    const c = makeCollab()
    expect(await decideFor(c, await putReview(c, 'changes'))).toMatchObject({ ruleId: 'review-changes', target: { kind: 'bot', role: 'dev' }, round: 2 })
  })

  it('review=pass → 等人下合并命令（转负责人，标记 awaiting）', async () => {
    const c = makeCollab()
    expect(await decideFor(c, await putReview(c, 'pass'))).toMatchObject({ ruleId: 'review-pass', target: { kind: 'person', id: 'alice' }, awaiting: 'merge_command' })
  })

  it('review=human → person', async () => {
    const c = makeCollab()
    expect(await decideFor(c, await putReview(c, 'human'))).toMatchObject({ ruleId: 'review-human', target: { kind: 'person', id: 'alice' } })
  })

  it('merge 产物没有下游规则', async () => {
    const c = makeCollab()
    const m = await c.store.put(person('alice'), { project: 'proj', workItem: 'REQ-P001', type: 'merge', content: JSON.stringify({ outcome: 'merged', reason: 'ok', mr: 'mr-1', by: 'alice' }) })
    expect(await decideFor(c, `REQ-P001/merge@v${m.version}`)).toMatchObject({ target: null, ruleId: 'none' })
  })
})

describe('同一个 MR 最多 3 轮', () => {
  it('第 1、2 轮 changes 回 dev（round 2、3），第 3 轮 changes 转 person', async () => {
    const c = makeCollab()
    const r1 = await decideFor(c, await putReview(c, 'changes'))
    const r2 = await decideFor(c, await putReview(c, 'changes'))
    const r3 = await decideFor(c, await putReview(c, 'changes'))
    expect([r1.target?.kind, r1.round]).toEqual(['bot', 2])
    expect([r2.target?.kind, r2.round]).toEqual(['bot', 3])
    expect(r3).toMatchObject({ ruleId: 'review-changes-overflow', target: { kind: 'person', id: 'alice' } })
    expect(r3.reason).toContain('已审 3 轮')
  })

  it('只数同一个 MR：别的 MR 的 review 不占轮次；MR 编号写 !1 或 1 算同一个', async () => {
    const c = makeCollab()
    await putReview(c, 'changes', 'mr-2')
    await putReview(c, 'changes', 'mr-2')
    expect((await decideFor(c, await putReview(c, 'changes', 'mr-1'))).target?.kind).toBe('bot')
    await putReview(c, 'changes', '!7')
    await putReview(c, 'changes', '7')
    expect((await decideFor(c, await putReview(c, 'changes', '7'))).target?.kind).toBe('person')
  })

  it('旧 review 按当时的轮次算（不受后来的 review 影响）', async () => {
    const c = makeCollab()
    const first = await putReview(c, 'changes')
    await putReview(c, 'changes')
    await putReview(c, 'changes')
    expect((await decideFor(c, first)).target?.kind).toBe('bot')
  })

  it('上限可配置', async () => {
    const c = makeCollab({ maxReviewRounds: 1 })
    expect((await decideFor(c, await putReview(c, 'changes'))).ruleId).toBe('review-changes-overflow')
  })

  it('通过 handoff_create(template) 落地：第 3 轮 changes 的交接直接派给人', async () => {
    const c = makeCollab()
    await putReview(c, 'changes')
    await putReview(c, 'changes')
    const third = await putReview(c, 'changes')
    const h = await c.handoffs.create(person('alice'), { workItem: 'REQ-P001', trigger: 'template', source: third })
    expect(h.assignee).toMatchObject({ kind: 'person', id: 'alice' })
    expect(h.mr).toBe('mr-1')
  })
})

describe('选 bot 与转人', () => {
  it('按配置顺序挑 bot；角色里没有 bot 就转 person（负责人，没有负责人用默认人）', () => {
    const source = { id: 'W/requirement', project: 'p', workItem: 'W-9', type: 'requirement', version: 1, round: 1, status: 'confirmed', format: 'md', author: { kind: 'bot', id: 'x' }, createdAt: '', sha256: '0'.repeat(64) } as const
    const none = makeConfig({ bots: { design: [] } })
    expect(route(none, { trigger: 'template', source, sourceRef: 'W-9/requirement@v1' }, NOW)).toMatchObject({ ruleId: 'requirement-confirmed-no-bot', target: { kind: 'person', id: 'lead', role: 'design' } })
    const two = makeConfig({ bots: { design: ['d1', 'd2'] } })
    expect(route(two, { trigger: 'template', source, sourceRef: 'W-9/requirement@v1' }, NOW).target?.id).toBe('d1')
    expect(route(two, { trigger: 'template', source, sourceRef: 'W-9/requirement@v1', exclude: ['d1'] }, NOW).target?.id).toBe('d2')
    expect(route(two, { trigger: 'template', source, sourceRef: 'W-9/requirement@v1', exclude: ['d1', 'd2'] }, NOW).target).toMatchObject({ kind: 'person' })
  })

  it('每次路由决策都写进审计，带理由和调用方身份', async () => {
    const c = makeCollab()
    const ref = await putConfirmed(c, 'REQ-P001', 'requirement')
    await c.handoffs.decide({ actor: { kind: 'bot', id: 'requirement-bot' }, client: { name: 'ds-bot' } }, ref, 'template')
    const entry = (await c.audit.read()).filter(e => e.kind === 'route.decision').at(-1)!
    expect(entry).toMatchObject({ actor: { kind: 'bot', id: 'requirement-bot' }, client: { name: 'ds-bot' } })
    expect(entry.decision).toMatchObject({ ruleId: 'requirement-confirmed', source: ref })
    expect((entry.decision as { reason: string }).reason).toBeTruthy()
  })
})

describe('交接的三种触发', () => {
  it('模板：规则表决定；没有下游时拒绝创建', async () => {
    const c = makeCollab()
    const ref = await putConfirmed(c, 'REQ-P001', 'requirement')
    const h = await c.handoffs.create(person('alice'), { workItem: 'REQ-P001', trigger: 'template', source: ref })
    expect(h).toMatchObject({ trigger: 'template', state: 'routed', assignee: { id: 'figma-bot' }, artifactRefs: [ref] })
    const draft = await c.store.put(bot('requirement-bot'), { project: 'proj', workItem: 'REQ-P001', type: 'design', content: 'x' })
    await expect(c.handoffs.create(person('alice'), { workItem: 'REQ-P001', trigger: 'template', source: `REQ-P001/design@v${draft.version}` })).rejects.toMatchObject({ code: 'NOT_ROUTABLE' })
  })

  it('模板：同一个产物不重复开交接', async () => {
    const c = makeCollab()
    const ref = await putConfirmed(c, 'REQ-P001', 'requirement')
    await c.handoffs.create(person('alice'), { workItem: 'REQ-P001', trigger: 'template', source: ref })
    await expect(c.handoffs.create(person('alice'), { workItem: 'REQ-P001', trigger: 'template', source: ref })).rejects.toMatchObject({ code: 'DUPLICATE_HANDOFF' })
  })

  it('即时：人或 bot 直接指派，交给 bot 的 requirement 必须已确认', async () => {
    const c = makeCollab()
    const draft = await c.store.put(bot('requirement-bot'), { project: 'proj', workItem: 'REQ-P001', type: 'requirement', content: 'x' })
    const draftRef = `REQ-P001/requirement@v${draft.version}`
    await expect(c.handoffs.create(person('alice'), { workItem: 'REQ-P001', trigger: 'instant', to: { kind: 'bot', id: 'figma-bot' }, artifactRefs: [draftRef] })).rejects.toMatchObject({ code: 'NOT_CONFIRMED' })
    // 交给人可以看草稿
    const toPerson = await c.handoffs.create(bot('requirement-bot'), { workItem: 'REQ-P001', trigger: 'instant', to: { kind: 'person', id: 'alice' }, artifactRefs: [draftRef] })
    expect(toPerson.assignee).toMatchObject({ kind: 'person', id: 'alice' })
    await c.store.confirm(person('alice'), draftRef)
    const toBot = await c.handoffs.create(person('alice'), { workItem: 'REQ-P001', trigger: 'instant', to: { kind: 'bot', id: 'figma-bot' }, artifactRefs: [draftRef] })
    expect(toBot.routing[0]).toMatchObject({ trigger: 'instant', ruleId: 'instant' })
  })

  it('模板触发不能同时指定 to，缺 source 报错', async () => {
    const c = makeCollab()
    const ref = await putConfirmed(c, 'REQ-P001', 'requirement')
    await expect(c.handoffs.create(person('alice'), { workItem: 'REQ-P001', trigger: 'template' })).rejects.toMatchObject({ code: 'BAD_INPUT' })
    await expect(c.handoffs.create(person('alice'), { workItem: 'REQ-P001', trigger: 'template', source: ref, to: { kind: 'person', id: 'x' } })).rejects.toMatchObject({ code: 'BAD_INPUT' })
  })
})
