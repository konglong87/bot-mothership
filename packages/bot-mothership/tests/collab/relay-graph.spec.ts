import { describe, expect, it } from 'vitest'
import { decideGate, relayGraphFacts } from '../../src/collab/relay.ts'
import { deriveEnvLocks, deriveRelayGraph } from '../../src/collab/relay-graph.ts'
import type { RelayGraph, RelayNodeId } from '../../src/collab/relay-graph.ts'
import { person } from './helpers.ts'
import { REPO, SHA1, SHA2, SHA3, approveGate, driveToTest, putDeploy, putMerge, putMr, putReview, putTest, rig } from './relay-helpers.ts'
import type { Rig } from './relay-helpers.ts'

const A = 'REQ-R001'
const B = 'REQ-R002'
const NOW = new Date('2026-12-07T02:00:00.000Z') // 比 rig 的时钟（从 2026-12-07T00:00 起、每次读 +1 秒）晚得多

/** 用演练里同样的数据形状（真引擎写出来的交接、关卡、文件清单）现算一张图。 */
async function graphOf(r: Rig, wi: string, now = NOW): Promise<RelayGraph> {
  const manifests = await r.c.store.manifestsOf('proj', wi)
  const facts = (await relayGraphFacts(r.c, wi, { project: 'proj', manifests }))!
  const handoffs = await r.c.handoffs.listIn('proj', wi)
  const locks = deriveEnvLocks(await r.c.handoffs.list({ active: true }))
  return deriveRelayGraph({ now, workItem: wi, manifests, handoffs, locks, ...facts })!
}
const states = (g: RelayGraph): Record<RelayNodeId, string> => Object.fromEntries(g.nodes.map(n => [n.id, n.state])) as Record<RelayNodeId, string>
const fwd = (g: RelayGraph) => g.edges.filter(e => e.kind === 'forward').map(e => e.state)
const bounces = (g: RelayGraph) => g.edges.filter(e => e.kind === 'bounce')
const node = (g: RelayGraph, id: RelayNodeId) => g.nodes.find(n => n.id === id)!

describe('接力实况图：顺向一次通过（演练 A）', () => {
  it('每走一棒，点的颜色和直线跟着变；走完全绿、没有打回', async () => {
    const r = rig()
    const { c } = r
    const sha = SHA1
    // 刚交 mr：审核在进行，开发已完成，通向审核的那一段在动（虚线流动）
    await putMr(c, A, sha)
    let g = await graphOf(r, A)
    expect(g.nodes.map(n => n.id)).toEqual(['dev', 'review', 'merge_gate', 'merge', 'deploy_gate', 'deploy', 'test', 'done'])
    expect(states(g)).toEqual({ dev: 'passed', review: 'in_progress', merge_gate: 'not_reached', merge: 'not_reached', deploy_gate: 'not_reached', deploy: 'not_reached', test: 'not_reached', done: 'not_reached' })
    expect(fwd(g)).toEqual(['active', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending'])
    expect(node(g, 'dev').assignee).toEqual({ kind: 'bot', id: 'wish-dev', label: 'wish-dev' })
    expect(node(g, 'dev').artifacts).toEqual([`${A}/mr@v1`])
    expect(node(g, 'review')).toMatchObject({ assignee: { kind: 'bot', id: 'review-bot' }, state: 'in_progress' })
    expect(node(g, 'review').durationMs).toBeGreaterThan(0) // 进行中：现在 − 开始
    expect(g).toMatchObject({ round: 1, maxRounds: 3, limits: { review: 3, test: 3 }, state: 'running', repo: REPO, env: 'test', owner: 'alice', earlier: [] })

    // 审核通过：合并关卡停下等负责人（黄）
    await putReview(c, A, sha, 'pass')
    g = await graphOf(r, A)
    expect(states(g)).toMatchObject({ review: 'passed', merge_gate: 'waiting_human', merge: 'not_reached' })
    expect(node(g, 'merge_gate')).toMatchObject({ gate: `GT-${A}-1`, assignee: { kind: 'person', id: 'alice' }, note: '等你确认', artifacts: [`${A}/review@v1`] })
    expect(node(g, 'review').artifacts).toEqual([`${A}/review@v1`])
    expect(g.state).toBe('waiting_human')
    expect(fwd(g).slice(0, 3)).toEqual(['done', 'active', 'pending']) // 通向合并关卡的一段在动：等人

    // 确认关卡 → 合并；合并 → 部署关卡自动放行 → 部署
    await approveGate(c, `GT-${A}-1`)
    g = await graphOf(r, A)
    expect(states(g)).toMatchObject({ merge_gate: 'passed', merge: 'in_progress' })
    expect(node(g, 'merge_gate')).toMatchObject({ assignee: { kind: 'person', id: 'alice' }, note: '已确认' })
    expect(node(g, 'merge').assignee).toMatchObject({ kind: 'service', label: '合并服务' }) // 还没有服务领取
    await putMerge(c, A, sha, 'merged')
    g = await graphOf(r, A)
    expect(states(g)).toMatchObject({ merge: 'passed', deploy_gate: 'passed', deploy: 'in_progress' })
    expect(node(g, 'deploy_gate')).toMatchObject({ assignee: { kind: 'system', id: 'auto', label: '自动' }, note: '按设置自动放行' })

    // 部署 → 测试 → 通过
    await putDeploy(c, A, sha, 'ok')
    g = await graphOf(r, A)
    expect(states(g)).toMatchObject({ deploy: 'passed', test: 'in_progress', done: 'not_reached' })
    expect(g.lock).toEqual({ env: 'test', heldBy: A, step: 'test', since: expect.any(String), queuePosition: null })
    await putTest(c, A, sha, 'pass', '一切正常')
    g = await graphOf(r, A)
    expect(states(g)).toEqual({ dev: 'passed', review: 'passed', merge_gate: 'passed', merge: 'passed', deploy_gate: 'passed', deploy: 'passed', test: 'passed', done: 'passed' })
    expect(fwd(g)).toEqual(Array(7).fill('done'))
    expect(bounces(g)).toEqual([])
    expect(g).toMatchObject({ state: 'done', round: 1, human: null, finishedAt: node(g, 'test').endedAt })
    expect(g.lock.heldBy).toBeNull() // 测试结束，环境锁放掉
    for (const n of g.nodes.filter(n => n.id !== 'dev')) expect(n.durationMs, n.id).not.toBeNull()
  })

  it('纯函数：同样的输入给同样的输出，不改输入，不带文件正文', async () => {
    const r = rig()
    await driveToTest(r.c, A, SHA1)
    await putTest(r.c, A, SHA1, 'fail', '保存后库存数值仍显示旧值')
    const manifests = await r.c.store.manifestsOf('proj', A)
    const handoffs = await r.c.handoffs.listIn('proj', A)
    const gates = await r.c.relay.gates.listIn('proj', A)
    const facts = (await relayGraphFacts(r.c, A, { project: 'proj', manifests }))!
    const before = JSON.stringify({ manifests, handoffs, gates })
    const g1 = deriveRelayGraph({ now: NOW, workItem: A, manifests, handoffs, ...facts })!
    const g2 = deriveRelayGraph({ now: NOW, workItem: A, manifests, handoffs, ...facts })!
    expect(g2).toEqual(g1)
    expect(JSON.stringify({ manifests, handoffs, gates })).toBe(before)
    expect(JSON.stringify(g1)).not.toContain('shot-1.png') // 测试步骤里的截图、详情都在文件正文里，图里没有
    expect(JSON.stringify(g1)).not.toContain('点保存')
    expect(deriveRelayGraph({ now: NOW, workItem: A, manifests: [], handoffs: [], ...facts })).toBeUndefined() // 还没有 mr
  })
})

describe('接力实况图：审核打回（演练 B）', () => {
  it('审核要修改：审核点红、弧线回开发带「第 1 / 3 轮」和原因；开发在返工；新提交一到，旧的一次整条灰掉', async () => {
    const r = rig()
    const { c } = r
    await putMr(c, A, SHA1)
    await putReview(c, A, SHA1, 'changes', '边界没处理')
    let g = await graphOf(r, A)
    // 开发返工中：当前一次是「等新提交」，开发点蓝；上一次整条灰
    expect(g.sha).toBeNull()
    expect(g.round).toBe(2)
    expect(states(g)).toEqual({ dev: 'in_progress', review: 'not_reached', merge_gate: 'not_reached', merge: 'not_reached', deploy_gate: 'not_reached', deploy: 'not_reached', test: 'not_reached', done: 'not_reached' })
    expect(node(g, 'dev').assignee).toMatchObject({ kind: 'bot', id: 'wish-dev' })
    expect(g.earlier).toHaveLength(1)
    expect(g.earlier[0]).toMatchObject({ sha: SHA1, superseded: true })
    expect(g.earlier[0]!.nodes.find(n => n.id === 'review')).toMatchObject({ state: 'failed' })
    expect(bounces(g)).toEqual([expect.objectContaining({ from: 'review', to: 'dev', round: 1, maxRounds: 3, loop: 'review', reason: '审核要求修改，退回开发', at: expect.any(String) })])
    expect(bounces(g)[0]!.human).toBeUndefined()

    // 新提交：审核重新开始，弧线还在
    await putMr(c, A, SHA2)
    g = await graphOf(r, A)
    expect(g.sha).toBe(SHA2)
    expect(g.round).toBe(2)
    expect(states(g)).toMatchObject({ dev: 'passed', review: 'in_progress' })
    expect(node(g, 'dev').artifacts).toEqual([`${A}/mr@v2`])
    expect(bounces(g)).toHaveLength(1)
    expect(g.earlier).toHaveLength(1)
    expect(g.earlier[0]!.superseded).toBe(true)
  })

  it('审核认为要人看：审核点黄（等人），开发不变；到上限（第 3 次要求修改）：审核点红、开发点黄写「转人」', async () => {
    const r = rig()
    await putMr(r.c, A, SHA1)
    await putReview(r.c, A, SHA1, 'human', '涉及权限')
    let g = await graphOf(r, A)
    expect(states(g)).toMatchObject({ dev: 'passed', review: 'waiting_human' })
    expect(node(g, 'review').assignee).toMatchObject({ kind: 'person', id: 'alice' })
    expect(node(g, 'review').note).toContain('涉及权限')
    expect(bounces(g)).toEqual([])
    expect(g.human).toMatchObject({ step: 'review' })

    const r2 = rig()
    await putMr(r2.c, B, SHA1)
    await putReview(r2.c, B, SHA1, 'changes', '一')
    await putMr(r2.c, B, SHA2)
    await putReview(r2.c, B, SHA2, 'changes', '二')
    await putMr(r2.c, B, SHA3)
    await putReview(r2.c, B, SHA3, 'changes', '三')
    g = await graphOf(r2, B)
    expect(states(g)).toMatchObject({ dev: 'waiting_human', review: 'failed' })
    expect(node(g, 'dev').note).toContain('转人')
    expect(bounces(g).map(e => [e.round, e.maxRounds, !!e.human])).toEqual([[1, 3, false], [2, 3, false], [3, 3, true]])
  })
})

describe('接力实况图：测试打回（演练 C）', () => {
  it('测试不通过：测试点红、弧线带原因；开发返工；新提交后重新走到底，弧线留着、旧的一次灰', async () => {
    const r = rig()
    const { c } = r
    await driveToTest(c, A, SHA1)
    await putTest(c, A, SHA1, 'fail', '登录页按钮没反应')
    let g = await graphOf(r, A)
    expect(states(g).dev).toBe('in_progress')
    expect(g.earlier[0]!.nodes.map(n => n.state)).toEqual(['passed', 'passed', 'passed', 'passed', 'passed', 'passed', 'failed', 'not_reached'])
    expect(g.earlier[0]!.edges.filter(e => e.kind === 'bounce')).toHaveLength(1)
    const [b] = bounces(g)
    expect(b).toMatchObject({ from: 'test', to: 'dev', round: 1, maxRounds: 3, loop: 'test' })
    expect(b!.reason).toContain('登录页按钮没反应')
    expect(b!.reason).not.toContain('第 1/3 轮') // 轮数写在弧线上，原因里不重复
    expect(g.lock.heldBy).toBeNull() // 打回放掉环境锁

    await putMr(c, A, SHA2)
    await putReview(c, A, SHA2, 'pass').then(x => approveGate(c, x.route!.gateId!))
    await putMerge(c, A, SHA2, 'merged')
    await putDeploy(c, A, SHA2, 'ok')
    g = await graphOf(r, A)
    expect(g.round).toBe(2)
    expect(states(g)).toMatchObject({ dev: 'passed', review: 'passed', deploy: 'passed', test: 'in_progress' })
    expect(bounces(g)).toHaveLength(1)
    expect(g.earlier[0]).toMatchObject({ sha: SHA1, superseded: true })
    await putTest(c, A, SHA2, 'pass', '修好了')
    g = await graphOf(r, A)
    expect(g).toMatchObject({ state: 'done', round: 2 })
    expect(bounces(g)).toHaveLength(1) // 打回了一次，图上一直看得到
  })

  it('合并冲突退回开发：弧线从「合并」点回开发，上限按 2（只自动退回 1 次）', async () => {
    const r = rig()
    await putMr(r.c, A, SHA1)
    await putReview(r.c, A, SHA1, 'pass').then(x => approveGate(r.c, x.route!.gateId!))
    await putMerge(r.c, A, SHA1, 'conflict', { reason: '和 dev-test 上的改动冲突' })
    const g = await graphOf(r, A)
    expect(g.earlier[0]!.nodes.find(n => n.id === 'merge')!.state).toBe('failed')
    expect(bounces(g)).toEqual([expect.objectContaining({ from: 'merge', loop: 'merge', round: 1, maxRounds: 2 })])
    expect(bounces(g)[0]!.reason).toContain('冲突')
  })
})

describe('接力实况图：三轮后转人（演练 D）', () => {
  it('第 3 次测试不通过：测试点红、开发点黄写「转人」、第三条弧线标「转人」；三条弧线都在', async () => {
    const r = rig()
    for (const [sha, why] of [[SHA1, '第一轮：保存无效'], [SHA2, '第二轮：保存后刷新丢失'], [SHA3, '第三轮：保存报 500']] as const) {
      await driveToTest(r.c, A, sha)
      await putTest(r.c, A, sha, 'fail', why)
    }
    const g = await graphOf(r, A)
    expect(g.round).toBe(3)
    expect(g.state).toBe('waiting_human')
    expect(states(g)).toMatchObject({ dev: 'waiting_human', review: 'passed', test: 'failed', done: 'not_reached' })
    expect(node(g, 'dev')).toMatchObject({ assignee: { kind: 'person', id: 'alice' }, note: expect.stringContaining('转人') })
    expect(g.human).toMatchObject({ step: 'test', reason: expect.stringContaining('上限 3 轮') })
    const bs = bounces(g)
    expect(bs.map(e => [e.round, e.maxRounds, e.loop, !!e.human])).toEqual([[1, 3, 'test', false], [2, 3, 'test', false], [3, 3, 'test', true]])
    expect(bs[0]!.reason).toContain('第一轮：保存无效')
    expect(g.earlier).toHaveLength(2)
    expect(g.earlier.every(x => x.superseded)).toBe(true)
  })

  it('仓库设置里轮数改成 2：用设置里的上限，第 2 次就转人', async () => {
    const r = rig({}, { rounds: { test: 2 } })
    for (const sha of [SHA1, SHA2]) {
      await driveToTest(r.c, A, sha)
      await putTest(r.c, A, sha, 'fail', '不行')
    }
    const g = await graphOf(r, A)
    expect(g).toMatchObject({ maxRounds: 2, limits: { test: 2 } })
    expect(bounces(g).map(e => [e.round, e.maxRounds, !!e.human])).toEqual([[1, 2, false], [2, 2, true]])
    expect(states(g).dev).toBe('waiting_human')
  })
})

describe('接力实况图：新提交取代旧提交（演练 E）', () => {
  it('合并关卡在等的时候又推了新提交：旧的一次整条灰（关卡作废，不是打回），新的一次接着画', async () => {
    const r = rig()
    await putMr(r.c, A, SHA1)
    await putReview(r.c, A, SHA1, 'pass')
    expect(states(await graphOf(r, A)).merge_gate).toBe('waiting_human')
    await putMr(r.c, A, SHA2)
    const g = await graphOf(r, A)
    expect(g.earlier).toHaveLength(1)
    const old = g.earlier[0]!
    expect(old).toMatchObject({ sha: SHA1, superseded: true })
    expect(old.nodes.find(n => n.id === 'merge_gate')).toMatchObject({ state: 'not_reached', note: expect.stringContaining('作废'), gate: `GT-${A}-1` })
    expect(old.nodes.find(n => n.id === 'review')!.state).toBe('passed')
    expect(old.edges.filter(e => e.kind === 'bounce')).toEqual([]) // 没有打回
    expect(bounces(g)).toEqual([])
    expect(g).toMatchObject({ sha: SHA2, round: 2, state: 'running', human: null })
    expect(states(g)).toMatchObject({ dev: 'passed', review: 'in_progress', merge_gate: 'not_reached' })
    // 同一个提交重复交 mr 不算新的一次
    await putMr(r.c, A, SHA2)
    expect((await graphOf(r, A)).round).toBe(2)
  })
})

describe('接力实况图：排队等环境锁（演练 F）', () => {
  it('第二个工作项到部署时环境被占：部署点紫（排队），写明谁占着、排第几；前一个测试完自动放行', async () => {
    const r = rig()
    await driveToTest(r.c, A, SHA1) // A 的测试在占着环境
    await putMr(r.c, B, SHA1)
    await putReview(r.c, B, SHA1, 'pass').then(x => approveGate(r.c, x.route!.gateId!))
    await putMerge(r.c, B, SHA1, 'merged')
    const gb = await graphOf(r, B)
    expect(states(gb)).toMatchObject({ merge: 'passed', deploy_gate: 'passed', deploy: 'queued' })
    expect(node(gb, 'deploy').note).toContain('排队')
    expect(gb.state).toBe('queued')
    expect(gb.lock).toMatchObject({ env: 'test', heldBy: A, step: 'test', queuePosition: 1 })
    expect(fwd(gb)[4]).toBe('active') // 部署关卡 → 部署：停在这一段，排着队
    expect(fwd(gb)[5]).toBe('pending')
    const ga = await graphOf(r, A)
    expect(ga.lock).toMatchObject({ heldBy: A, queuePosition: null })
    // A 测试通过，锁放给 B
    await putTest(r.c, A, SHA1, 'pass', '过')
    const gb2 = await graphOf(r, B)
    expect(states(gb2).deploy).toBe('in_progress')
    expect(gb2.lock).toMatchObject({ heldBy: B, step: 'deploy', queuePosition: null })
  })

  it('deriveEnvLocks：占着的和排队的；不给 locks 时只按自己的交接算', async () => {
    const r = rig()
    await driveToTest(r.c, A, SHA1)
    await putMr(r.c, B, SHA1)
    await putReview(r.c, B, SHA1, 'pass').then(x => approveGate(r.c, x.route!.gateId!))
    await putMerge(r.c, B, SHA1, 'merged')
    expect(deriveEnvLocks(await r.c.handoffs.list({ active: true }))).toEqual([{ env: 'test', heldBy: A, step: 'test', since: expect.any(String), queue: [{ workItem: B, since: expect.any(String) }] }])
    expect(deriveEnvLocks([])).toEqual([])
    const manifests = await r.c.store.manifestsOf('proj', B)
    const facts = (await relayGraphFacts(r.c, B, { project: 'proj', manifests }))!
    const alone = deriveRelayGraph({ now: NOW, workItem: B, manifests, handoffs: await r.c.handoffs.listIn('proj', B), ...facts })!
    expect(alone.lock).toMatchObject({ heldBy: null, queuePosition: 1 }) // 排着队但不知道在等谁
  })
})

describe('接力实况图：关卡被驳回（演练 H）', () => {
  it('驳回部署关卡：关卡点红写理由、开发点黄「转人」；部署和测试没到；弧线是关卡回开发，没有轮数', async () => {
    const r = rig({}, { gates: { merge: 'auto', deploy: 'human' } })
    await putMr(r.c, A, SHA1)
    await putReview(r.c, A, SHA1, 'pass') // merge 自动放行
    await putMerge(r.c, A, SHA1, 'merged')
    let g = await graphOf(r, A)
    expect(states(g)).toMatchObject({ merge_gate: 'passed', merge: 'passed', deploy_gate: 'waiting_human', deploy: 'not_reached' })
    expect(node(g, 'merge_gate').note).toBe('按设置自动放行')
    await decideGate(r.c, person('alice'), `GT-${A}-2`, 'reject', '这个版本不要上测试环境')
    g = await graphOf(r, A)
    expect(states(g)).toMatchObject({ merge: 'passed', deploy_gate: 'failed', deploy: 'not_reached', test: 'not_reached', dev: 'waiting_human' })
    expect(node(g, 'deploy_gate').note).toBe('被驳回：这个版本不要上测试环境')
    expect(node(g, 'dev').note).toContain('转人')
    expect(g.state).toBe('waiting_human')
    expect(bounces(g)).toEqual([expect.objectContaining({ from: 'deploy_gate', to: 'dev', human: true })])
    expect(bounces(g)[0]!.round).toBeUndefined()
    expect(g.human).toMatchObject({ step: 'deploy', reason: expect.stringContaining('被驳回') })
  })

  it('驳回合并关卡：关卡点红，合并没到', async () => {
    const r = rig()
    await putMr(r.c, A, SHA1)
    const rv = await putReview(r.c, A, SHA1, 'pass')
    await decideGate(r.c, person('alice'), rv.route!.gateId!, 'reject', '先别合')
    const g = await graphOf(r, A)
    expect(states(g)).toMatchObject({ review: 'passed', merge_gate: 'failed', merge: 'not_reached', dev: 'waiting_human' })
    expect(bounces(g)).toEqual([expect.objectContaining({ from: 'merge_gate', human: true })])
  })
})

describe('接力实况图：其他转人 / 失败', () => {
  it('部署失败（非编译）转人：部署点红、开发点黄；编译不过先退回开发：弧线从「部署」点回', async () => {
    const r = rig()
    await putMr(r.c, A, SHA1)
    await putReview(r.c, A, SHA1, 'pass').then(x => approveGate(r.c, x.route!.gateId!))
    await putMerge(r.c, A, SHA1, 'merged')
    await putDeploy(r.c, A, SHA1, 'failed', { failureKind: 'infra', reason: '端口被占' })
    let g = await graphOf(r, A)
    expect(states(g)).toMatchObject({ deploy: 'failed', test: 'not_reached', dev: 'waiting_human' })
    expect(bounces(g)[0]).toMatchObject({ from: 'deploy', human: true })

    const r2 = rig()
    await putMr(r2.c, B, SHA1)
    await putReview(r2.c, B, SHA1, 'pass').then(x => approveGate(r2.c, x.route!.gateId!))
    await putMerge(r2.c, B, SHA1, 'merged')
    await putDeploy(r2.c, B, SHA1, 'failed', { failureKind: 'build', reason: '编译不过' })
    g = await graphOf(r2, B)
    expect(bounces(g)).toEqual([expect.objectContaining({ from: 'deploy', loop: 'deploy', round: 1, maxRounds: 2 })])
    expect(states(g).dev).toBe('in_progress')
  })

  it('服务没领取、超时转人：当前环节点黄（等人），不是红', async () => {
    const r = rig({}, { routedTimeoutSec: 5 })
    await putMr(r.c, A, SHA1)
    await putReview(r.c, A, SHA1, 'pass').then(x => approveGate(r.c, x.route!.gateId!))
    r.advance(10_000)
    const { relaySweep } = await import('../../src/collab/relay.ts')
    await relaySweep(r.c)
    const g = await graphOf(r, A)
    expect(states(g)).toMatchObject({ merge_gate: 'passed', merge: 'waiting_human', dev: 'passed' })
    expect(g.human).toMatchObject({ step: 'merge' })
  })
})
