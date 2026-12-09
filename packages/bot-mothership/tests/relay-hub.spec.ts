import { describe, expect, it } from 'vitest'
import { api, bots, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

/** 0.7.0 契约 7.3～7.7：「需要人」的事件流、回写动作、提醒 / 升级、夜间规则、无人值守、证据和重复失败、申诉、已上线。 */
const REPO = 'Toy/relay-toy'
const WI = 'REQ-M001'
const SHA1 = 'a1b2c3d4e5f60718'
const SHA2 = 'f6e5d4c3b2a10987'
const MERGED = 'c0ffee1234567890'
const ref = (sha: string) => ({ repo: REPO, mrId: '!204', sourceSha: sha })
const PEOPLE = { merge: { owner: 'lilei', backup: 'wangwu' }, test: { owner: 'lilei', backup: 'wangwu' }, release: { owner: 'lilei', backup: 'wangwu' }, lead: 'zhao' }

async function setup(relay: Record<string, unknown> = {}) {
  const rig = await startRig({ config: { relay: { repos: { [REPO]: { enabled: true, people: PEOPLE, ...relay } } } }, relaySweepMs: 0 })
  const b = await bots(rig, [['dev-bot', 'dev', 'local', 'lilei'], ['rev-bot', 'review', 'hosted', 'wangwu']])
  const svc = {
    merge: (await rig.m.serviceTokens.create('merge-bot', ['merge'], ['merge'])).token,
    deploy: (await rig.m.serviceTokens.create('deploy-bot', ['deploy'], ['deploy'])).token,
    test: (await rig.m.serviceTokens.create('test-bot', ['test'], ['test'])).token
  }
  const bridge = (await rig.m.serviceTokens.create('dingtalk-bridge', [], undefined, ['bridge'])).token
  const admin = (await rig.m.adminTokens.create('lilei')).token
  return { rig, b, svc, bridge, admin }
}
type Ctx = Awaited<ReturnType<typeof setup>>

const putSvc = (rig: Rig, token: string, type: string, sha: string, content: Record<string, unknown>) => api(rig, 'POST', '/v1/service/artifacts', { token, body: { project: 'demo', workItem: WI, type, ref: ref(sha), content: JSON.stringify(content) } })
const mr = (c: Ctx, sha: string) => c.b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: WI, type: 'mr', content: `MR ${sha}`, ref: ref(sha) })
const review = (c: Ctx, sha: string, verdict = 'pass', findings: unknown[] = verdict === 'changes' ? [{ level: 'must', text: '要改' }] : []) => c.b['rev-bot']!.call('artifact_put', { project: 'demo', workItem: WI, type: 'review', ref: ref(sha), content: JSON.stringify({ mr: '!204', sourceSha: sha, verdict, findings, summary: verdict === 'pass' ? '没问题' : '要改' }) })
const merged = (c: Ctx, sha: string) => putSvc(c.rig, c.svc.merge, 'merge', sha, { outcome: 'merged', reason: '已合并', mr: '!204', by: 'merge-bot', targetBranch: 'dev-test', sourceSha: sha, mergedSha: MERGED })
const deployed = (c: Ctx, sha: string, over: Record<string, unknown> = {}) => putSvc(c.rig, c.svc.deploy, 'deploy', sha, { verdict: 'ok', env: 'test', version: MERGED, workItems: [WI], ...over })
const tested = (c: Ctx, sha: string, verdict: 'pass' | 'fail', over: Record<string, unknown> = {}) => putSvc(c.rig, c.svc.test, 'test', sha, { verdict, env: 'test', version: MERGED, sha, summary: verdict === 'pass' ? '都通过' : '保存没反应', verified: [], unverified: [], steps: [{ name: '点保存', ok: verdict === 'pass', detail: verdict === 'pass' ? undefined : '保存没反应', screenshot: 'shot-1.png' }], links: [], ...over })
const events = async (c: Ctx, query = 'after=0') => (await api(c.rig, 'GET', `/v1/service/relay-events?${query}`, { token: c.bridge })).body as { events: Array<Record<string, any>>; next: string; hasMore: boolean }
const act = (c: Ctx, body: Record<string, unknown>, person = 'lilei') => api(c.rig, 'POST', '/v1/service/relay-actions', { token: c.bridge, body: { onBehalfOf: { channel: 'dingtalk', actor: 'dt-001', person }, idempotencyKey: `k-${Math.random()}`, ...body } })
const card = async (c: Ctx) => ((await api(c.rig, 'GET', '/admin/v1/work-items', { token: c.admin })).body.items as Array<Record<string, any>>).find(i => i.workItem === WI)!
const toGate = async (c: Ctx, sha = SHA1) => {
  await mr(c, sha)
  await review(c, sha)
}
const gateId = async (c: Ctx) => ((await api(c.rig, 'GET', '/admin/v1/gates?state=pending', { token: c.admin })).body.gates as Array<{ id: string }>)[0]?.id
const toTesting = async (c: Ctx, sha = SHA1) => {
  await toGate(c, sha)
  await act(c, { action: 'confirm', target: { gate: await gateId(c) } })
  await merged(c, sha)
  await deployed(c, sha)
}

describe('事件流（7.3）', () => {
  it('bridge 令牌读事件；没有 bridge 能力 → 403；游标：0 / latest / next；types 过滤；limit + hasMore', async () => {
    const c = await setup()
    expect((await api(c.rig, 'GET', '/v1/service/relay-events', { token: c.svc.merge })).status).toBe(403)
    expect(await events(c)).toMatchObject({ events: [], next: '0', hasMore: false })
    await toGate(c)
    const all = await events(c)
    expect(all.events.map(e => e.type)).toEqual(['gate.pending'])
    const e = all.events[0]!
    expect(e).toMatchObject({ id: 'EV-1', repo: REPO, workItem: WI, urgency: 'normal', owner: 'lilei', backup: 'wangwu', lead: 'zhao', actions: ['confirm', 'reject'], recipients: [{ person: 'lilei', role: 'owner' }] })
    expect(e.gate).toMatchObject({ kind: 'merge', state: 'pending', sha: SHA1 })
    expect(e.mr).toEqual({ id: '!204' })
    expect(e.links.admin).toContain(`#work=${WI}`)
    expect(JSON.stringify(e)).not.toMatch(/mss_|msa_|mst_/)
    expect((await events(c, 'after=latest')).events).toEqual([])
    expect((await events(c, `after=${all.next}`)).events).toEqual([])
    await act(c, { action: 'confirm', target: { gate: e.gate.id } })
    const more = await events(c, `after=${all.next}`)
    expect(more.events.map(x => x.type)).toEqual(['gate.decided'])
    expect(more.events[0]!.detail).toMatchObject({ state: 'confirmed', by: 'lilei', via: 'dingtalk:dt-001' })
    expect((await events(c, 'after=0&types=gate.pending')).events.length).toBe(1)
    const one = await events(c, 'after=0&limit=1')
    expect(one).toMatchObject({ hasMore: true, next: '1' })
    expect((await api(c.rig, 'GET', '/v1/service/relay-events?after=abc', { token: c.bridge })).status).toBe(400)
  })
})

describe('回写动作（7.4）', () => {
  it('confirm：决定人记成 person，decidedVia 记钉钉 actor；同一 idempotencyKey 重复 → replayed，不重复执行；审计有 relay.action', async () => {
    const c = await setup()
    await toGate(c)
    const id = await gateId(c)
    const body = { action: 'confirm', target: { gate: id }, onBehalfOf: { channel: 'dingtalk', actor: 'dt-001', person: 'lilei' }, idempotencyKey: 'msg-1' }
    const a = await api(c.rig, 'POST', '/v1/service/relay-actions', { token: c.bridge, body })
    expect(a.status).toBe(200)
    expect(a.body).toMatchObject({ ok: true, action: 'confirm', replayed: false, result: { gate: { state: 'confirmed', decidedBy: 'lilei', decidedVia: { service: 'dingtalk-bridge', channel: 'dingtalk', actor: 'dt-001' } } } })
    const b = await api(c.rig, 'POST', '/v1/service/relay-actions', { token: c.bridge, body })
    expect(b.body.replayed).toBe(true)
    expect((await c.rig.m.audit.read()).filter(x => x.kind === 'relay.action')).toHaveLength(1)
  })

  it('权限：person 不是这个仓库的主人 / 备份人 / 负责人 → 403 NOT_PERMITTED；备份人和负责人可以', async () => {
    const c = await setup()
    await toGate(c)
    const id = await gateId(c)
    const no = await act(c, { action: 'confirm', target: { gate: id } }, 'stranger')
    expect(no.status).toBe(403)
    expect(no.body.code).toBe('NOT_PERMITTED')
    expect((await act(c, { action: 'confirm', target: { gate: id } }, 'wangwu')).status).toBe(200)
  })

  it('reject 必须带理由；默认退回开发（then: rework），理由是证据；then: human 停在转人', async () => {
    const c = await setup()
    await toGate(c)
    const id = await gateId(c)
    expect((await act(c, { action: 'reject', target: { gate: id } })).body.code).toBe('REASON_REQUIRED')
    const r = await act(c, { action: 'reject', target: { gate: id }, reason: '先别合并，接口还要改' })
    expect(r.body.result.next).toMatchObject({ result: 'created', step: 'dev' })
    const types = (await events(c)).events.map(e => e.type)
    expect(types).toContain('gate.decided')
    expect(types).toContain('rework.sent')
  })

  it('过期关卡：新提交到来后确认 → 409 GATE_SUPERSEDED（带原因）；再确认已决定的 → GATE_NOT_PENDING', async () => {
    const c = await setup()
    await toGate(c)
    const id = await gateId(c)
    await mr(c, SHA2)
    const stale = await act(c, { action: 'confirm', target: { gate: id } })
    expect(stale.status).toBe(409)
    expect(stale.body.code).toBe('GATE_SUPERSEDED')
    expect(stale.body.message).toContain('过期')
    expect((await events(c)).events.map(e => e.type)).toContain('gate.superseded')
    await review(c, SHA2)
    const id2 = await gateId(c)
    await act(c, { action: 'confirm', target: { gate: id2 } })
    expect((await act(c, { action: 'confirm', target: { gate: id2 } })).body.code).toBe('GATE_NOT_PENDING')
  })

  it('target 只给事件号也行；不认识的动作 400', async () => {
    const c = await setup()
    await toGate(c)
    const ev = (await events(c)).events[0]!
    expect((await act(c, { action: 'confirm', target: { event: ev.id } })).status).toBe(200)
    expect((await act(c, { action: 'nope' })).status).toBe(400)
  })

  it('retry：部署失败（infra）转人 → 钉钉回「重试」→ 重新开部署交接，不加轮数；没转人时拒绝', async () => {
    const c = await setup()
    await toGate(c)
    await act(c, { action: 'confirm', target: { gate: await gateId(c) } })
    await merged(c, SHA1)
    const hw = await act(c, { action: 'retry', target: { workItem: WI, step: 'deploy' } })
    expect(hw.status).toBe(409)
    await deployed(c, SHA1, { verdict: 'failed', failureKind: 'infra', reason: '流水线排队超时' })
    const evs = (await events(c)).events
    const failed = evs.find(e => e.type === 'deploy.failed')!
    expect(failed).toMatchObject({ urgency: 'urgent', actions: ['retry'] })
    expect(evs.some(e => e.type === 'human.required')).toBe(true)
    const r = await act(c, { action: 'retry', target: { workItem: WI, step: 'deploy' }, reason: '环境好了' })
    expect(r.status).toBe(200)
    expect(r.body.result.next).toMatchObject({ result: 'created', step: 'deploy' })
  })
})

describe('测试通过 → 已上线（7.4 mark_live）', () => {
  it('test.passed 事件让「安排上线」；mark_live 只有上线负责人能做；卡片进「已上线」列；重复标幂等；已上线前不能标', async () => {
    const c = await setup()
    await toTesting(c)
    expect((await act(c, { action: 'mark_live', target: { workItem: WI } })).body.code).toBe('NOT_AWAITING')
    await tested(c, SHA1, 'pass')
    const ev = (await events(c)).events.find(e => e.type === 'test.passed')!
    expect(ev).toMatchObject({ actions: ['mark_live'], detail: { env: 'test', version: MERGED } })
    expect((await card(c)).waitingOn).toEqual(['lilei'])
    expect((await act(c, { action: 'mark_live', target: { workItem: WI } }, 'stranger')).status).toBe(403)
    const ok = await act(c, { action: 'mark_live', target: { workItem: WI } })
    expect(ok.status).toBe(200)
    expect(ok.body.result.live.by).toBe('lilei')
    expect(await card(c)).toMatchObject({ stage: 'live', waitingOn: [], liveBy: 'lilei' })
    expect((await act(c, { action: 'mark_live', target: { workItem: WI } })).body.result.note).toContain('已经标过')
    expect((await events(c)).events.map(e => e.type)).toContain('live.marked')
    const pend = await api(c.rig, 'GET', '/v1/service/relay-pending?person=lilei', { token: c.bridge })
    expect(pend.body.items).toEqual([])
  })
})

describe('打回的证据、重复失败（7.5）', () => {
  it('测试失败没有证据：不派给开发，退回测试 bot（evidence.missing）；第 2 次仍没有 → 转人', async () => {
    const c = await setup()
    await toTesting(c)
    const bare = { steps: [{ name: '点保存', ok: false }] }
    const r1 = await tested(c, SHA1, 'fail', bare)
    expect(r1.body.route.relay).toMatchObject({ result: 'created', step: 'test' })
    expect((await events(c)).events.filter(e => e.type === 'evidence.missing')).toHaveLength(1)
    const r2 = await tested(c, SHA1, 'fail', bare)
    expect(r2.body.route.relay).toMatchObject({ result: 'human' })
    expect((await events(c)).events.find(e => e.type === 'human.required')!.detail.cause).toBe('evidence_missing')
  })

  it('审核 changes 没有具体意见 → 退回审核；有意见才打回开发', async () => {
    const c = await setup()
    await mr(c, SHA1)
    const r = await review(c, SHA1, 'changes', [])
    expect(r.data.route?.relay ?? r.data).toBeDefined()
    expect((await events(c)).events.some(e => e.type === 'evidence.missing' && e.detail.loop === 'review')).toBe(true)
  })

  it('同一个测试失败连续两次 → 不再打回，转人（repeat.failure，紧急）', async () => {
    const c = await setup()
    await toTesting(c)
    expect((await tested(c, SHA1, 'fail')).body.route.relay).toMatchObject({ result: 'created', step: 'dev' })
    await mr(c, SHA2)
    await review(c, SHA2)
    await act(c, { action: 'confirm', target: { gate: await gateId(c) } })
    await merged(c, SHA2)
    await deployed(c, SHA2)
    const second = await tested(c, SHA2, 'fail')
    expect(second.body.route.relay).toMatchObject({ result: 'human' })
    const rep = (await events(c)).events.find(e => e.type === 'repeat.failure')!
    expect(rep).toMatchObject({ urgency: 'urgent', detail: { loop: 'test' } })
  })

  it('第 3 轮测试失败 → rounds.exceeded（带每轮原因，紧急）', async () => {
    const c = await setup({ rounds: { test: 2 } })
    await toTesting(c)
    await tested(c, SHA1, 'fail', { steps: [{ name: '点保存 A', ok: false, detail: '一', screenshot: 'shot-1.png' }], summary: '一' })
    await mr(c, SHA2)
    await review(c, SHA2)
    await act(c, { action: 'confirm', target: { gate: await gateId(c) } })
    await merged(c, SHA2)
    await deployed(c, SHA2)
    await tested(c, SHA2, 'fail', { steps: [{ name: '点保存 B', ok: false, detail: '二', screenshot: 'shot-1.png' }], summary: '二' })
    const ex = (await events(c)).events.find(e => e.type === 'rounds.exceeded')!
    expect(ex).toMatchObject({ urgency: 'urgent', detail: { loop: 'test', limit: 2 } })
    expect(ex.detail.rounds.length).toBeGreaterThanOrEqual(1)
  })
})

describe('申诉（7.4.1）', () => {
  it('测试失败后申诉：返工交接暂停，发 appeal.pending；裁决 test_stands 继续返工；not_a_bug 结案', async () => {
    const c = await setup()
    await toTesting(c)
    await tested(c, SHA1, 'fail')
    const fileIt = await act(c, { action: 'appeal', target: { workItem: WI }, kind: 'test_wrong', reason: '测试规格写错了，保存按钮本来就没反应' })
    expect(fileIt.status).toBe(200)
    const hs = (await api(c.rig, 'GET', '/admin/v1/handoffs', { token: c.admin })).body
    expect(JSON.stringify(hs)).toContain('blocked')
    const ev = (await events(c)).events.find(e => e.type === 'appeal.pending')!
    expect(ev).toMatchObject({ actions: ['appeal_rule'], detail: { kind: 'test_wrong' } })
    expect((await act(c, { action: 'appeal_rule', target: { workItem: WI }, ruling: 'test_stands' })).body.code).toBe('REASON_REQUIRED')
    const rule = await act(c, { action: 'appeal_rule', target: { workItem: WI }, ruling: 'test_stands', reason: '测试没错' })
    expect(rule.status).toBe(200)
    expect((await events(c)).events.map(e => e.type)).toContain('appeal.decided')
    expect((await act(c, { action: 'appeal_rule', target: { workItem: WI }, ruling: 'not_a_bug', reason: 'x' })).body.code).toBe('NOT_AWAITING')
  })

  it('来源系统（report 令牌）只能申诉自己上报的工作项；bridge 之外的令牌做别的动作 403', async () => {
    const c = await setup()
    const src = (await c.rig.m.serviceTokens.create('auto-fix', ['mr'], ['dev'], ['report'])).token
    await api(c.rig, 'PUT', `/v1/service/work-items/${WI}`, { token: src, body: { title: 'x', kind: 'bug', source: 'auto-fix', repo: REPO } })
    await toTesting(c)
    await tested(c, SHA1, 'fail')
    const bad = await api(c.rig, 'POST', '/v1/service/relay-actions', { token: src, body: { action: 'confirm', target: { gate: 'GT-X-1' } } })
    expect(bad.status).toBe(403)
    const ok = await api(c.rig, 'POST', '/v1/service/relay-actions', { token: src, body: { action: 'appeal', target: { workItem: WI }, kind: 'not_a_bug', reason: '页面本来就这样设计' } })
    expect(ok.status).toBe(200)
    expect((await events(c)).events.map(e => e.type)).toContain('appeal.pending')
  })
})

describe('无人值守（7.6 / 7.7）', () => {
  it('presence 动作只能改自己；主人开了无人值守 + 6 个条件都满足 → 合并关卡自动放行，事后发 gate.auto_released', async () => {
    const c = await setup()
    expect((await act(c, { action: 'presence', unattended: true })).status).toBe(200)
    await toGate(c)
    const evs = (await events(c)).events
    expect(evs.map(e => e.type)).toEqual(['gate.auto_released'])
    expect(evs[0]!.detail.checks.every((x: { ok: boolean }) => x.ok)).toBe(true)
    const gates = (await api(c.rig, 'GET', '/admin/v1/gates', { token: c.admin })).body.gates as Array<Record<string, any>>
    expect(gates[0]).toMatchObject({ state: 'confirmed', auto: true, decidedBy: 'auto:unattended', autoRule: 'unattended' })
    expect(await card(c)).toMatchObject({ relay: { step: 'merge' } })
    expect((await c.rig.m.audit.read()).some(e => e.kind === 'relay.gate.auto')).toBe(true)
  })

  it('条件不满足（目标分支是正式分支）→ 不放行，事件发给备份人，写明哪条没过；仓库关掉自动放行同理', async () => {
    const c = await setup({ testBranch: 'main' })
    await act(c, { action: 'presence', unattended: true })
    await toGate(c)
    const e1 = (await events(c)).events
    expect(e1.map(e => e.type)).toEqual(['gate.pending'])
    expect(e1[0]!.recipients).toEqual([{ person: 'wangwu', role: 'backup', why: expect.stringContaining('无人值守') }])
    expect(e1[0]!.detail.conditionsFailed).toEqual(['test_branch_only'])
    const c2 = await setup({ unattended: { autoRelease: false } })
    await act(c2, { action: 'presence', unattended: true })
    await toGate(c2)
    const e2 = (await events(c2)).events
    expect(e2.map(e => e.type)).toEqual(['gate.pending'])
    expect(e2[0]!.recipients[0]).toMatchObject({ person: 'wangwu', role: 'backup' })
  })

  it('主人和备份人都无人值守 → 直接找仓库负责人；关掉无人值守恢复找主人', async () => {
    const c = await setup({ unattended: { autoRelease: false } })
    await act(c, { action: 'presence', unattended: true }, 'lilei')
    await act(c, { action: 'presence', unattended: true }, 'wangwu')
    await toGate(c)
    expect((await events(c)).events[0]!.recipients[0]).toMatchObject({ person: 'zhao', role: 'lead' })
    await act(c, { action: 'presence', unattended: false }, 'lilei')
    await mr(c, SHA2)
    await review(c, SHA2)
    const last = (await events(c)).events.filter(e => e.type === 'gate.pending').at(-1)!
    expect(last.recipients[0]).toMatchObject({ person: 'lilei', role: 'owner' })
  })
})

describe('提醒和升级（7.6）', () => {
  it('没人处理：30 分钟后提醒，之后每 60 分钟一次，最多 3 次；再等 120 分钟升级给备份人，再升给负责人；处理掉就不再提醒', async () => {
    const c = await setup()
    await toGate(c)
    const hub = c.rig.m.relayHub
    const types = async () => (await events(c)).events.map(e => e.type)
    await hub.sweep()
    expect(await types()).toEqual(['gate.pending'])
    c.rig.clock.ms += 31 * 60_000
    await hub.sweep()
    c.rig.clock.ms += 61 * 60_000
    await hub.sweep()
    c.rig.clock.ms += 61 * 60_000
    await hub.sweep()
    expect((await types()).filter(t => t === 'reminder')).toHaveLength(3)
    c.rig.clock.ms += 121 * 60_000
    await hub.sweep()
    const esc = (await events(c)).events.filter(e => e.type === 'escalation')
    expect(esc[0]).toMatchObject({ detail: { from: 'owner', to: 'backup', reason: 'no_reply' }, recipients: [{ person: 'wangwu', role: 'backup' }], of: 'EV-1' })
    for (let i = 0; i < 3; i += 1) {
      c.rig.clock.ms += 61 * 60_000
      await hub.sweep()
    }
    c.rig.clock.ms += 121 * 60_000
    await hub.sweep()
    const esc2 = (await events(c)).events.filter(e => e.type === 'escalation')
    expect(esc2[1]).toMatchObject({ detail: { to: 'lead' }, urgency: 'urgent', recipients: [{ person: 'zhao', role: 'lead' }] })
    // 处理掉以后不再有新的提醒
    await act(c, { action: 'confirm', target: { gate: await gateId(c) } }, 'zhao')
    const before = (await events(c)).events.length
    c.rig.clock.ms += 300 * 60_000
    await hub.sweep()
    expect((await events(c)).events.length).toBe(before)
  })

  it('reminders 可以每仓库调；设置值不合法被拒', async () => {
    const c = await setup({ reminders: { firstAfterMin: 5, repeatEveryMin: 10, maxPerLevel: 1, escalateAfterMin: 20 } })
    await toGate(c)
    c.rig.clock.ms += 6 * 60_000
    await c.rig.m.relayHub.sweep()
    expect((await events(c)).events.filter(e => e.type === 'reminder')).toHaveLength(1)
    const bad = await api(c.rig, 'PATCH', '/admin/v1/settings/relay', { token: c.admin, body: { repo: REPO, settings: { reminders: { firstAfterMin: 0 } } } })
    expect(bad.status).toBe(400)
    const good = await api(c.rig, 'PATCH', '/admin/v1/settings/relay', { token: c.admin, body: { repo: REPO, settings: { people: { lead: 'zhang' } } } })
    expect(good.status).toBe(200)
  })
})

describe('夜间规则（7.6）', () => {
  it('夜里的非紧急事件不进事件流，早上发一条 digest.morning；紧急的照发', async () => {
    const c = await setup()
    // 时钟 2026-12-01 00:00 UTC；夜间设成 UTC 23:00 → 02:00
    await api(c.rig, 'PATCH', '/admin/v1/settings/relay-global', { token: c.admin, body: { quiet: { from: '23:00', to: '02:00', tz: 'UTC' } } })
    await toGate(c)
    expect((await events(c)).events).toEqual([])
    c.rig.clock.ms += 3 * 3_600_000
    await c.rig.m.relayHub.sweep()
    const evs = (await events(c)).events
    expect(evs.map(e => e.type)).toEqual(['digest.morning'])
    expect(evs[0]!.detail.items[0]).toMatchObject({ type: 'gate.pending', workItem: WI, gateId: expect.stringMatching(/^GT-/) })
  })

  it('夜间设置不合法 → 400；GET 能读回', async () => {
    const c = await setup()
    expect((await api(c.rig, 'PATCH', '/admin/v1/settings/relay-global', { token: c.admin, body: { quiet: { from: '25:00' } } })).status).toBe(400)
    expect((await api(c.rig, 'GET', '/admin/v1/settings/relay-global', { token: c.admin })).body.quiet).toMatchObject({ from: '22:00', to: '08:00', tz: 'Asia/Shanghai' })
  })
})

describe('等某人处理的列表（7.3）', () => {
  it('relay-pending：只列这个人有权处理且还在等的；处理掉就没了', async () => {
    const c = await setup()
    await toGate(c)
    const p = await api(c.rig, 'GET', '/v1/service/relay-pending?person=lilei', { token: c.bridge })
    expect(p.body.items).toEqual([expect.objectContaining({ workItem: WI, what: 'gate', gateId: expect.stringMatching(/^GT-/) })])
    expect((await api(c.rig, 'GET', '/v1/service/relay-pending?person=stranger', { token: c.bridge })).body.items).toEqual([])
    await act(c, { action: 'confirm', target: { gate: await gateId(c) } })
    expect((await api(c.rig, 'GET', '/v1/service/relay-pending?person=lilei', { token: c.bridge })).body.items).toEqual([])
  })
})

describe('全局负责人 relay.global.lead（7.14-1）', () => {
  it('不设 = defaultPerson；PATCH 设置 / 清除；服务离线事件和没配 people 的仓库的最后一级都用它', async () => {
    const c = await setup({ people: undefined })
    const get = async () => (await api(c.rig, 'GET', '/admin/v1/settings/relay-global', { token: c.admin })).body
    expect((await get()).lead).toBe('lead')
    expect((await api(c.rig, 'PATCH', '/admin/v1/settings/relay-global', { token: c.admin, body: { lead: 'bad id!' } })).status).toBe(400)
    expect((await api(c.rig, 'PATCH', '/admin/v1/settings/relay-global', { token: c.admin, body: { lead: 'boss' } })).body.lead).toBe('boss')
    await toGate(c)
    const ev = (await events(c)).events[0]!
    expect(ev).toMatchObject({ owner: 'lilei', backup: 'lilei', lead: 'boss' })
    await c.rig.m.relayHub.serviceEvent('service.offline', { service: 'merge-bot', instance: 'm1', role: 'merge', lastBeatAt: '2026-12-01T00:00:00.000Z' })
    const off = (await events(c)).events.find(e => e.type === 'service.offline')!
    expect(off.recipients).toEqual([expect.objectContaining({ person: 'boss', role: 'lead' })])
    expect((await api(c.rig, 'PATCH', '/admin/v1/settings/relay-global', { token: c.admin, body: { lead: null } })).body.lead).toBe('lead')
  })

  it('仓库配了 people 就以 people 为准，不受全局负责人影响', async () => {
    const c = await setup()
    await api(c.rig, 'PATCH', '/admin/v1/settings/relay-global', { token: c.admin, body: { lead: 'boss' } })
    await toGate(c)
    expect((await events(c)).events[0]).toMatchObject({ lead: 'zhao' })
  })
})

describe('bot 问人也走事件流（7.14-7 ask.pending / answer）', () => {
  it('托管 bot 用 ask 问某个人 → ask.pending；被问的人用 answer 回答 → 提问的 bot 照常收到回复；别人不能代答，重复回答 409', async () => {
    const c = await setup()
    const sent = await c.b['dev-bot']!.call('ask', { to: 'person:lilei', body: '测试步骤我写好了，请确认：1. 打开页面 2. 点保存', workItem: WI })
    expect(sent.isError).toBe(false)
    const askId = sent.data.id as string
    const ev = (await events(c)).events.find(e => e.type === 'ask.pending')!
    expect(ev).toMatchObject({ urgency: 'normal', repo: null, workItem: WI, actions: ['answer'], recipients: [{ person: 'lilei', role: 'owner' }], detail: { askId, from: 'bot:dev-bot', to: 'lilei' } })
    expect(ev.detail.question).toContain('测试步骤')
    expect((await api(c.rig, 'GET', '/v1/service/relay-pending?person=lilei', { token: c.bridge })).body.items).toEqual([expect.objectContaining({ what: 'ask', askId, event: ev.id })])
    expect((await act(c, { action: 'answer', target: { ask: askId } })).body.code).toBe('REASON_REQUIRED')
    const other = await act(c, { action: 'answer', target: { ask: askId }, text: '通过' }, 'wangwu')
    expect(other.status).toBe(403)
    expect(other.body.code).toBe('NOT_PERMITTED')
    const ok = await act(c, { action: 'answer', target: { ask: askId }, text: '确认，可以按这个跑' })
    expect(ok.status).toBe(200)
    expect(ok.body.result.answer).toMatchObject({ replyTo: askId, to: 'bot:dev-bot' })
    const pulled = await c.b['dev-bot']!.call('inbox_pull')
    expect(JSON.stringify(pulled.data)).toContain('确认，可以按这个跑')
    expect((await act(c, { action: 'answer', target: { ask: askId }, text: '再说一次' })).body.code).toBe('ALREADY_ANSWERED')
    expect((await api(c.rig, 'GET', '/v1/service/relay-pending?person=lilei', { token: c.bridge })).body.items).toEqual([])
  })

  it('没人回答：按 7.6 提醒（只提醒被问的人，不升级）；回答以后不再提醒；问 bot 不发事件', async () => {
    const c = await setup()
    await c.b['dev-bot']!.call('ask', { to: 'rev-bot', body: '你看一下' })
    const sent = await c.b['dev-bot']!.call('ask', { to: 'person:lilei', body: '请确认' })
    c.rig.clock.ms += 31 * 60_000
    await c.rig.m.relayHub.sweep()
    const evs = (await events(c)).events
    expect(evs.filter(e => e.type === 'ask.pending')).toHaveLength(1)
    const rem = evs.find(e => e.type === 'reminder')!
    expect(rem).toMatchObject({ actions: ['answer'], repo: null, recipients: [{ person: 'lilei' }] })
    await act(c, { action: 'answer', target: { ask: sent.data.id }, text: 'ok' })
    const n = (await events(c)).events.length
    c.rig.clock.ms += 300 * 60_000
    await c.rig.m.relayHub.sweep()
    expect((await events(c)).events.length).toBe(n)
  })
})

describe('审核闸门发现待审工作项（7.14-8 review-pending）', () => {
  it('当前提交有审核交接、还没有 review 结论的才列出；写了 review 就消失；新提交换成新 sha；opinionRef 是最新的 doc', async () => {
    const c = await setup()
    const gate = (await c.rig.m.serviceTokens.create('review-gate', ['review'])).token
    const list = async () => (await api(c.rig, 'GET', '/v1/service/review-pending', { token: gate })).body.items as Array<Record<string, any>>
    expect(await list()).toEqual([])
    await mr(c, SHA1)
    const first = await list()
    expect(first).toEqual([{ workItem: WI, project: 'demo', repo: REPO, mrRef: `${WI}/mr@v1`, sourceSha: SHA1, handoffId: expect.stringMatching(/^HO-/), opinionRef: null }])
    await c.b['rev-bot']!.call('artifact_put', { project: 'demo', workItem: WI, type: 'doc', content: '审核员意见：没问题' })
    expect((await list())[0]!.opinionRef).toBe(`${WI}/doc@v1`)
    await review(c, SHA1)
    expect(await list()).toEqual([])
    await mr(c, SHA2)
    const second = await list()
    expect(second).toHaveLength(1)
    expect(second[0]).toMatchObject({ sourceSha: SHA2, mrRef: `${WI}/mr@v2` })
  })

  it('只给能写 review 的令牌；没有 review 权限 403；没启用接力的工作项不出现；不含正文', async () => {
    const c = await setup()
    await mr(c, SHA1)
    expect((await api(c.rig, 'GET', '/v1/service/review-pending', { token: c.svc.merge })).status).toBe(403)
    expect((await api(c.rig, 'GET', '/v1/service/review-pending', { token: c.bridge })).status).toBe(403)
    expect((await api(c.rig, 'GET', '/v1/service/review-pending')).status).toBe(401)
    const gate = (await c.rig.m.serviceTokens.create('review-gate', ['review'])).token
    const r = await api(c.rig, 'GET', '/v1/service/review-pending', { token: gate })
    expect(JSON.stringify(r.body)).not.toContain('MR a1b2')
    expect((await api(c.rig, 'GET', '/v1/service/info', { token: gate })).body.features).toContain('review-pending')
  })
})

describe('退回开发的交接带证据 relay.evidence（7.5-2）', () => {
  const devHandoff = async (c: Ctx) => (await c.rig.m.collab.handoffs.list({ workItem: WI })).filter(h => h.relay?.step === 'dev').at(-1)!

  it('测试不过：来源系统（服务）用 GET /v1/service/handoffs/:id 读到失败步骤、截图 / 日志附件 id、轮数和上限', async () => {
    const c = await setup()
    const src = (await c.rig.m.serviceTokens.create('auto-fix', ['mr'], ['dev'], ['report'])).token
    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('x')])
    const up = async (name: string) => ((await (await fetch(`${c.rig.url}/v1/service/attachments?workItem=${WI}&name=${name}`, { method: 'POST', headers: { authorization: `Bearer ${c.svc.test}`, 'content-type': 'image/png' }, body: new Uint8Array(Buffer.concat([PNG, Buffer.from(name)])) })).json()) as { id: string }).id
    const shot = await up('s.png')
    const log = await up('log.png')
    await api(c.rig, 'POST', '/v1/service/artifacts', { token: src, body: { project: 'demo', workItem: WI, type: 'mr', content: 'MR', ref: ref(SHA1) } })
    await review(c, SHA1)
    await act(c, { action: 'confirm', target: { gate: await gateId(c) } })
    await merged(c, SHA1)
    await deployed(c, SHA1)
    await tested(c, SHA1, 'fail', { steps: [{ name: '点保存', ok: false, detail: '保存没反应', screenshot: `att:${shot}` }, { name: '打开页面', ok: true }], links: [`att:${log}`], summary: '保存按钮点了没有反应' })
    const h = await devHandoff(c)
    expect(h.assignee).toMatchObject({ kind: 'service', id: 'auto-fix' })
    const got = await api(c.rig, 'GET', `/v1/service/handoffs/${h.id}`, { token: src })
    expect(got.status).toBe(200)
    expect(got.body.relay.evidence).toEqual({ loop: 'test', ref: `${WI}/test@v1`, round: 1, limit: 3, summary: '保存按钮点了没有反应', failedSteps: [{ name: '点保存', detail: '保存没反应', screenshot: shot, log }] })
    const list = await api(c.rig, 'GET', '/v1/service/handoffs?role=dev&state=routed', { token: src })
    expect(list.body.handoffs[0].relay.evidence.loop).toBe('test')
  })

  it('审核要求修改：evidence.loop = review，带 findings（文件 / 行 / 文字）、轮数和上限', async () => {
    const c = await setup()
    await mr(c, SHA1)
    await review(c, SHA1, 'changes', [{ level: 'must', file: 'src/a.ts', line: 12, text: '空指针' }, { level: 'suggest', text: '加注释' }])
    const h = await devHandoff(c)
    expect(h.relay!.evidence).toEqual({ loop: 'review', ref: `${WI}/review@v1`, round: 1, limit: 3, summary: '要改', findings: [{ level: 'must', file: 'src/a.ts', line: 12, text: '空指针' }, { level: 'suggest', text: '加注释' }] })
  })

  it('人驳回关卡 then: rework：evidence.loop = human，带 humanReason；合并冲突这类也是 human + 原因', async () => {
    const c = await setup()
    await toGate(c)
    await act(c, { action: 'reject', target: { gate: await gateId(c) }, reason: '接口还要改' })
    const h = await devHandoff(c)
    expect(h.relay!.evidence).toMatchObject({ loop: 'human', humanReason: '接口还要改', round: 2 })
    const c2 = await setup()
    await toGate(c2)
    await act(c2, { action: 'confirm', target: { gate: await gateId(c2) } })
    await putSvc(c2.rig, c2.svc.merge, 'merge', SHA1, { outcome: 'conflict', reason: '文件 a.ts 冲突', mr: '!204', by: 'merge-bot', targetBranch: 'dev-test', sourceSha: SHA1 })
    expect((await devHandoff(c2)).relay!.evidence).toMatchObject({ loop: 'human', humanReason: expect.stringContaining('冲突') })
  })
})
