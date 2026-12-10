import { describe, expect, it } from 'vitest'
import type { DispatchFacts } from '../../src/collab/handoffs.ts'
import { pickAssignee, route } from '../../src/collab/router.ts'
import type { PoolBot, Pools } from '../../src/collab/router.ts'
import type { Manifest } from '../../src/collab/types.ts'
import { bot, makeCollab, makeConfig, person, putConfirmed } from './helpers.ts'

const NOW = new Date('2026-12-01T00:00:00.000Z')
const pb = (id: string, over: Partial<PoolBot> = {}): PoolBot => ({ id, online: true, hosted: false, load: 0, lastDispatchedAt: 0, ...over })
const config = makeConfig({ bots: { dev: ['stale-config-bot'] } })
const pick = (dev: PoolBot[], exclude: string[] = [], role: 'dev' | 'review' = 'dev') => pickAssignee(config, role, 'REQ-P001', exclude, { [role]: dev } as Pools)

describe('同角色多个 bot：挑选规则（纯函数）', () => {
  it('在线的优先：离线的哪怕活更少、更久没被派，也排在在线的后面', () => {
    const r = pick([pb('off', { online: false, load: 0 }), pb('on', { load: 5, lastDispatchedAt: 999 })])
    expect(r.assignee).toMatchObject({ kind: 'bot', id: 'on', role: 'dev' })
    expect(r.fellBack).toBe(false)
  })

  it('在线的里面，手上活最少的优先（活数按调用方给的 load）', () => {
    expect(pick([pb('a', { load: 2 }), pb('b', { load: 1 }), pb('c', { load: 3 })]).assignee.id).toBe('b')
  })

  it('活一样多，最久没被派过的优先（轮流）；从来没被派过的（0）最先', () => {
    expect(pick([pb('a', { lastDispatchedAt: 300 }), pb('b', { lastDispatchedAt: 100 }), pb('c', { lastDispatchedAt: 200 })]).assignee.id).toBe('b')
    expect(pick([pb('a', { lastDispatchedAt: 300 }), pb('b', { lastDispatchedAt: 100 }), pb('fresh')]).assignee.id).toBe('fresh')
  })

  it('活数比轮流重要：活少的即使刚被派过也先挑', () => {
    expect(pick([pb('busy', { load: 2, lastDispatchedAt: 1 }), pb('free', { load: 0, lastDispatchedAt: 900 })]).assignee.id).toBe('free')
  })

  it('完全一样时按名单顺序（稳定）', () => {
    expect(pick([pb('first'), pb('second')]).assignee.id).toBe('first')
  })

  it('理由写清楚：在线，手上几件，候选几个', () => {
    const r = pick([pb('a', { load: 1 }), pb('b', { load: 1, lastDispatchedAt: 5 }), pb('c', { load: 4 })])
    expect(r.assignee.id).toBe('a')
    expect(r.why).toBe('派给 a：在线，手上 1 件，候选 3 个')
  })

  it('一个在线的都没有：在离线的里面照样按活数、轮流挑，理由写「派给离线的」', () => {
    const r = pick([pb('x', { online: false, load: 3 }), pb('y', { online: false, load: 1 }), pb('z', { online: false, load: 1, lastDispatchedAt: 7 })])
    expect(r.assignee).toMatchObject({ kind: 'bot', id: 'y' })
    expect(r.fellBack).toBe(false)
    expect(r.why).toContain('派给离线的 y')
    expect(r.why).toContain('手上 1 件')
    expect(r.why).toContain('候选 3 个')
  })

  it('不能派的先排除：被停止或隔离、手动接单、预算用完的都不参与，哪怕它们最闲', () => {
    const r = pick([pb('paused', { blocked: 'paused' }), pb('manual', { blocked: 'manual' }), pb('budget', { blocked: 'budget' }), pb('ok', { load: 9 })])
    expect(r.assignee.id).toBe('ok')
    expect(r.why).toContain('候选 1 个')
  })

  it('exclude 里的不再考虑（改派时放已经失败过的）', () => {
    expect(pick([pb('a'), pb('b', { load: 1 })], ['a']).assignee.id).toBe('b')
  })

  it('一个能派的都没有：转人（负责人，没有就用默认人），理由写出每个候选为什么不能派', () => {
    const r = pick([pb('p', { blocked: 'paused' }), pb('m', { blocked: 'manual' }), pb('b', { blocked: 'budget' })])
    expect(r.fellBack).toBe(true)
    expect(r.assignee).toMatchObject({ kind: 'person', id: 'alice', role: 'dev' })
    expect(r.why).toContain('p（被紧急停止或隔离）')
    expect(r.why).toContain('m（手动接单）')
    expect(r.why).toContain('b（今日唤醒预算用完）')
  })

  it('这个角色里一个 bot 都没有：转人', () => {
    expect(pick([]).fellBack).toBe(true)
  })

  it('审核只能由 hosted 的 bot 担任：不是 hosted 的在线 bot 不参与；都不是 hosted 就转人', () => {
    expect(pick([pb('local-rev', { hosted: false }), pb('hosted-rev', { hosted: true, online: false, load: 3 })], [], 'review').assignee.id).toBe('hosted-rev')
    const none = pick([pb('local-rev', { hosted: false })], [], 'review')
    expect(none.fellBack).toBe(true)
    expect(none.assignee.kind).toBe('person')
    expect(none.why).toContain('不是 hosted')
    // 其他角色不受 hosted 限制
    expect(pick([pb('local-dev', { hosted: false })]).assignee.id).toBe('local-dev')
  })

  it('没有候选名单（单机用法 / 命令行）：和以前一样，按配置里 bots 名单的顺序挑，不看在线和负载', () => {
    const r = pickAssignee(config, 'dev', 'REQ-P001', [])
    expect(r.assignee).toMatchObject({ kind: 'bot', id: 'stale-config-bot' })
    expect(r.why).toBeUndefined()
    expect(pickAssignee(config, 'dev', 'REQ-P001', ['stale-config-bot']).fellBack).toBe(true)
  })
})

describe('route：理由写进路由决策', () => {
  const source = { id: 'W/design', project: 'p', workItem: 'W-9', type: 'design', version: 1, round: 1, status: 'confirmed', format: 'md', author: { kind: 'bot', id: 'x' }, createdAt: '', sha256: '0'.repeat(64) } as Manifest
  const dev = (id: string, over: Partial<PoolBot> = {}) => pb(id, over)

  it('选中在线的：reason 里有派给谁、为什么', () => {
    const d = route(config, { trigger: 'template', source, sourceRef: 'W-9/design@v1', pools: { dev: [dev('a', { load: 2 }), dev('b', { load: 1 }), dev('c', { load: 1, lastDispatchedAt: 4 })] } }, NOW)
    expect(d.target).toMatchObject({ kind: 'bot', id: 'b', role: 'dev' })
    expect(d.ruleId).toBe('design-confirmed')
    expect(d.reason).toBe('设计已确认，交给开发（派给 b：在线，手上 1 件，候选 3 个）')
  })

  it('全离线：照样派出去，理由写「派给离线的」', () => {
    const d = route(config, { trigger: 'template', source, sourceRef: 'W-9/design@v1', pools: { dev: [dev('a', { online: false })] } }, NOW)
    expect(d.target).toMatchObject({ kind: 'bot', id: 'a' })
    expect(d.ruleId).toBe('design-confirmed')
    expect(d.reason).toContain('派给离线的 a')
  })

  it('全都不能派：转人，ruleId 带 -no-bot，理由里写每个候选的原因', () => {
    const d = route(config, { trigger: 'template', source, sourceRef: 'W-9/design@v1', pools: { dev: [dev('a', { blocked: 'manual' }), dev('b', { blocked: 'budget' })] } }, NOW)
    expect(d.ruleId).toBe('design-confirmed-no-bot')
    expect(d.target).toMatchObject({ kind: 'person', id: 'lead', role: 'dev' })
    expect(d.reason).toContain('a（手动接单）')
    expect(d.reason).toContain('b（今日唤醒预算用完）')
    expect(d.reason).toContain('转人工')
  })
})

describe('交接服务：候选名单加上手上的活和上次被派的时间', () => {
  /** 假的注册表事实：每个角色的候选和它们的在线、能不能派。 */
  const roster = (dev: Array<Pick<PoolBot, 'id' | 'online' | 'hosted' | 'blocked'>>, review: Array<Pick<PoolBot, 'id' | 'online' | 'hosted' | 'blocked'>> = []): DispatchFacts => ({ roster: async () => ({ dev, review, design: [], requirement: [] }) })
  const ok = (id: string, over: Partial<PoolBot> = {}) => ({ id, online: true, hosted: false, ...over })

  const designConfirmed = async (c: ReturnType<typeof makeCollab>, wi: string) => {
    const ref = await putConfirmed(c, wi, 'design')
    return c.handoffs.create(person('alice'), { workItem: wi, trigger: 'template', source: ref })
  }

  it('手上的活 = 派给它、还没结束的交接；done / cancelled / failed 不算', async () => {
    const c = makeCollab()
    c.handoffs.dispatch = roster([ok('a'), ok('b')])
    const h1 = await designConfirmed(c, 'W-1')
    expect(h1.assignee.id).toBe('a') // 都没活、都没被派过：按名单顺序
    const h2 = await designConfirmed(c, 'W-2')
    expect(h2.assignee.id).toBe('b') // a 手上有 1 件
    expect((await c.handoffs.pools())!.dev!.map(p => [p.id, p.load])).toEqual([['a', 1], ['b', 1]])

    await c.handoffs.transition(person('alice'), h1.id, 'cancelled', '不做了')
    expect((await c.handoffs.pools())!.dev!.find(p => p.id === 'a')!.load).toBe(0) // 取消了不算
    const h3 = await designConfirmed(c, 'W-3')
    expect(h3.assignee.id).toBe('a') // a 现在 0 件，b 有 1 件
  })

  it('failed 的交接不算手上的活', async () => {
    const c = makeCollab()
    c.handoffs.dispatch = roster([ok('a'), ok('b')])
    const h1 = await designConfirmed(c, 'W-1')
    expect(h1.assignee.id).toBe('a')
    await c.handoffs.transition(bot('a'), h1.id, 'in_progress', '开始')
    await c.handoffs.transition(bot('a'), h1.id, 'failed', '做不下去')
    expect((await c.handoffs.pools())!.dev!.find(p => p.id === 'a')!.load).toBe(0) // 失败的不算手上的活
  })

  it('轮流：活数一样多时，连续派给不同的 bot，不会老是第一个', async () => {
    const c = makeCollab()
    c.handoffs.dispatch = roster([ok('a'), ok('b'), ok('c')])
    const picked: string[] = []
    for (const wi of ['W-1', 'W-2', 'W-3']) {
      const h = await designConfirmed(c, wi)
      picked.push(h.assignee.id)
      await c.handoffs.transition(person('alice'), h.id, 'cancelled', '做完了先清掉') // 活清零，只剩「最近被派的时间」在起作用
    }
    expect(picked).toEqual(['a', 'b', 'c'])
    const fourth = await designConfirmed(c, 'W-4')
    expect(fourth.assignee.id).toBe('a') // 转了一圈，a 又是最久没被派过的
  })

  it('不在线的 bot 不会被挑，除非一个在线的都没有；路由理由和审计里写清楚', async () => {
    const c = makeCollab()
    c.handoffs.dispatch = roster([ok('off', { online: false }), ok('on')])
    const h = await designConfirmed(c, 'W-1')
    expect(h.assignee.id).toBe('on')
    expect(h.routing[0]!.reason).toContain('派给 on：在线，手上 0 件，候选 2 个')

    c.handoffs.dispatch = roster([ok('off', { online: false })])
    const h2 = await designConfirmed(c, 'W-2')
    expect(h2.assignee).toMatchObject({ kind: 'bot', id: 'off' })
    expect(h2.routing[0]!.reason).toContain('派给离线的 off')
    const audits = (await c.audit.read()).filter(e => e.kind === 'route.decision').map(e => (e.decision as { reason: string }).reason)
    expect(audits.some(r => r.includes('派给 on：在线，手上 0 件，候选 2 个'))).toBe(true)
    expect(audits.some(r => r.includes('派给离线的 off'))).toBe(true)
  })

  it('一个能派的都没有：转人', async () => {
    const c = makeCollab()
    c.handoffs.dispatch = roster([ok('a', { blocked: 'paused' }), ok('b', { blocked: 'manual' })])
    const h = await designConfirmed(c, 'W-1')
    expect(h.assignee).toMatchObject({ kind: 'person', id: 'lead', role: 'dev' })
    expect(h.routing[0]).toMatchObject({ ruleId: 'design-confirmed-no-bot' })
    expect(h.routing[0]!.reason).toContain('a（被紧急停止或隔离）')
  })

  it('审核环节只派 hosted 的 bot（mr 产出后）', async () => {
    const c = makeCollab()
    c.handoffs.dispatch = roster([], [ok('local-rev', { hosted: false }), ok('hosted-rev', { hosted: true, online: false })])
    const mr = await c.store.put(bot('a'), { project: 'proj', workItem: 'W-1', type: 'mr', content: '# MR', ref: { repo: 'r', mrId: 'mr-1', sourceSha: 'abcdef1234567' } })
    const h = await c.handoffs.create(person('alice'), { workItem: 'W-1', trigger: 'template', source: `W-1/mr@v${mr.version}` })
    expect(h.assignee).toMatchObject({ kind: 'bot', id: 'hosted-rev', role: 'review' })
  })

  it('改派（failed 后同角色换一个）也按同样的规则挑，并且跳过已经失败过的', async () => {
    const c = makeCollab()
    c.handoffs.dispatch = roster([ok('a'), ok('b', { online: false }), ok('c', { load: 0 })])
    const h = await designConfirmed(c, 'W-1')
    expect(h.assignee.id).toBe('a')
    await c.handoffs.transition(bot('a'), h.id, 'in_progress', '开始')
    await c.handoffs.transition(bot('a'), h.id, 'failed', '跑不下去')
    const re = await c.handoffs.transition(bot('a'), h.id, 'routed', '请改派')
    expect(re.assignee.id).toBe('c') // a 失败过要跳过；剩下 c 在线、b 离线
    expect(re.routing.at(-1)!.reason).toContain('派给 c：在线')
  })
})

describe('派给服务时也写出为什么跳过 bot（0.7.3）', () => {
  const withService = makeConfig({ bots: { dev: [] }, services: { review: ['sbx-review'] } })
  const pickReview = (pool: PoolBot[]) => pickAssignee(withService, 'review', 'REQ-P001', [], { review: pool } as Pools)

  it('候选都被拦（停止 / 手动接单 / 预算 / 不是 hosted）：派给服务，理由里写出每个候选被拦的原因', () => {
    const r = pickReview([pb('bb01', { hosted: true, blocked: 'manual' }), pb('bb02', { hosted: true, blocked: 'paused' }), pb('bb03', { hosted: true, blocked: 'budget' }), pb('bb04', { hosted: false })])
    expect(r.assignee).toMatchObject({ kind: 'service', id: 'sbx-review', role: 'review' })
    expect(r.fellBack).toBe(false)
    expect(r.why).toBe('没有可派的 bot（候选都不能派：bb01（手动接单）、bb02（被紧急停止或隔离）、bb03（今日唤醒预算用完）、bb04（不是 hosted，不能审核）），派给服务 sbx-review')
  })

  it('根本没有候选：理由和以前一样；没配服务：转人，理由还是写候选', () => {
    expect(pickReview([]).why).toBe('没有可派的 bot，派给服务 sbx-review')
    const noService = pickAssignee(makeConfig({ bots: { review: [] } }), 'review', 'REQ-P001', [], { review: [pb('bb01', { hosted: true, blocked: 'manual' })] } as Pools)
    expect(noService.fellBack).toBe(true)
    expect(noService.why).toBe('候选都不能派：bb01（手动接单）')
  })
})
