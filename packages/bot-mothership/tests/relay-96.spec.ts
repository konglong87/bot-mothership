import { describe, expect, it } from 'vitest'
import { routeAfterPut } from '../src/collab/collab.ts'
import { decideGate, relaySweep } from '../src/collab/relay.ts'
import { HandoffSchema, RELAY_ROLES } from '../src/collab/types.ts'
import { pickAssignee } from '../src/collab/router.ts'
import { bot, makeCollab, person } from './collab/helpers.ts'
import { MERGED, REPO, SHA1, SHA2, SHA3, approveGate, driveToTest, mrRef, open, putDeploy, putMerge, putMr, putReview, putTest, rig, step, svc } from './collab/relay-helpers.ts'
import { api, bots, startRig } from './helpers.ts'
import type { Rig as ServerRig } from './helpers.ts'

const A = 'REQ-R001'
const B = 'REQ-R002'
const WI = 'REQ-M001'

/** 9.6 ② 服务承办人交了本棒产物后 in_progress → done | failed（必须带 artifactRefs），bot 和人照旧 */
describe('9.6 ② 服务承办的交接：in_progress → done | failed 必须带 artifactRefs', () => {
  it('服务 done 不带 artifactRefs → NO_REFS；带了就行（failed 见 9.7 ④），不经过 needs_review / in_review', async () => {
    const { c } = rig()
    await putMr(c, A, SHA1)
    await putReview(c, A, SHA1, 'pass').then(r => approveGate(c, r.route!.gateId!))
    const ho = (await open(c, A, 'merge'))!
    await c.handoffs.claim(svc('merge-bot'), ho.id, ['merge'])
    await expect(c.handoffs.transition(svc('merge-bot'), ho.id, 'done', '合并完成')).rejects.toMatchObject({ code: 'NO_REFS' })
    const done = await c.handoffs.transition(svc('merge-bot'), ho.id, 'done', '合并完成', [`${A}/mr@v1`])
    expect(done.state).toBe('done')
    expect(done.history.map(t => t.to)).toEqual(['new', 'routed', 'in_progress', 'done'])
    const ho2 = (await rig().c.handoffs.list({})).length // 另一个协作层互不影响
    expect(ho2).toBe(0)
  })

  it('bot 和人承办的照旧：in_progress 不能直接 done', async () => {
    const c = makeCollab()
    await c.store.put(bot('requirement-bot'), { project: 'proj', workItem: A, type: 'plan', content: 'x' })
    await c.store.confirm(person('alice'), `${A}/plan@v1`)
    const h = await c.handoffs.create(person('alice'), { workItem: A, trigger: 'instant', to: { kind: 'bot', id: 'wish-dev' }, artifactRefs: [`${A}/plan@v1`] })
    await c.handoffs.transition(bot('wish-dev'), h.id, 'in_progress', '开始')
    await expect(c.handoffs.transition(bot('wish-dev'), h.id, 'done', '完成', [`${A}/plan@v1`])).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' })
    const p = await c.handoffs.create(person('alice'), { workItem: A, trigger: 'instant', to: { kind: 'person', id: 'alice' }, artifactRefs: [`${A}/plan@v1`] })
    await c.handoffs.transition(person('alice'), p.id, 'in_progress', '我来')
    await expect(c.handoffs.transition(person('alice'), p.id, 'done', '完成')).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' })
  })

  it('REST：服务 transition done 没带 artifactRefs → 400 NO_REFS', async () => {
    const rg = await relayRig()
    await rg.mr(SHA1)
    await rg.review(SHA1)
    await api(rg.rig, 'POST', `/admin/v1/gates/GT-${WI}-1/approve`, { token: rg.admin })
    const [h] = (await api(rg.rig, 'GET', '/v1/service/handoffs?role=merge', { token: rg.merge })).body.handoffs
    await api(rg.rig, 'POST', `/v1/service/handoffs/${h.id}/claim`, { token: rg.merge })
    const r = await api(rg.rig, 'POST', `/v1/service/handoffs/${h.id}/transition`, { token: rg.merge, body: { to: 'done', reason: 'x' } })
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('NO_REFS')
    expect((await api(rg.rig, 'POST', `/v1/service/handoffs/${h.id}/transition`, { token: rg.merge, body: { to: 'done', reason: 'x', artifactRefs: [`${WI}/mr@v1`] } })).body.state).toBe('done')
  })
})

/** 9.6 ⑤ 角色 merge/deploy/test；dev 可派给服务；服务交的产物触发路由；enabled 就自动路由，不依赖 autoRoute */
describe('9.6 ⑤ 角色、服务参与方、自动路由', () => {
  it('交接承办人的角色有 merge / deploy / test，kind 有 service', () => {
    expect(RELAY_ROLES).toEqual(['merge', 'deploy', 'test'])
    for (const role of ['merge', 'deploy', 'test', 'dev']) expect(HandoffSchema.shape.assignee.safeParse({ kind: 'service', id: 'x', role }).success).toBe(true)
    expect(HandoffSchema.shape.assignee.safeParse({ kind: 'service', id: 'x', role: 'boss' }).success).toBe(false)
  })

  it('pickAssignee：没有可派的 bot 时 dev 派给配置的服务（services.dev），有 bot 先派 bot，服务被排除后转人', () => {
    const noBots = makeCollab({ bots: { requirement: [], design: [], dev: [], review: [] }, services: { dev: ['auto-fix'] } }).config
    expect(pickAssignee(noBots, 'dev', A)).toMatchObject({ assignee: { kind: 'service', id: 'auto-fix', role: 'dev' }, fellBack: false })
    expect(pickAssignee(noBots, 'dev', A, ['auto-fix'])).toMatchObject({ assignee: { kind: 'person' }, fellBack: true })
    const withBots = makeCollab({ services: { dev: ['auto-fix'] } }).config
    expect(pickAssignee(withBots, 'dev', A).assignee).toMatchObject({ kind: 'bot', id: 'wish-dev' })
    // 带名单（母舰里）：候选 bot 全部不能派时也落到服务
    const pools = { dev: [{ id: 'wish-dev', online: true, hosted: false, blocked: 'paused' as const, load: 0, lastDispatchedAt: 0 }] }
    expect(pickAssignee(withBots, 'dev', A, [], pools).assignee).toMatchObject({ kind: 'service', id: 'auto-fix' })
    // 没配服务 = 旧行为（转人）
    expect(pickAssignee(makeCollab({ bots: { requirement: [], design: [], dev: [], review: [] } }).config, 'dev', A)).toMatchObject({ assignee: { kind: 'person' }, fellBack: true })
  })

  it('dev 返工派给服务：mr 的作者是服务，或 bot 不可用时落到配置的服务', async () => {
    const { c } = rig({ bots: { requirement: [], design: [], dev: [], review: ['review-bot'] }, services: { dev: ['auto-fix'] } })
    await putMr(c, A, SHA1, bot('someone-else')) // 作者是不在名单里的 bot → 挑 dev：没有 bot，落到服务
    expect((await putReview(c, A, SHA1, 'changes')).route).toMatchObject({ step: 'dev' })
    expect((await open(c, A, 'dev'))!.assignee).toEqual({ kind: 'service', id: 'auto-fix', role: 'dev' })
  })

  it('服务通过 POST /v1/service/artifacts 交的 mr 触发路由；仓库 enabled 不依赖 autoRoute（默认关）；没 enabled 的仓库不路由', async () => {
    const rg = await relayRig()
    expect(rg.rig.m.collab.config.autoRoute).toEqual({ onConfirm: false, onMachineArtifact: false })
    const r = await api(rg.rig, 'POST', '/v1/service/artifacts', { token: rg.autofix, body: { project: 'demo', workItem: WI, type: 'mr', content: 'MR', ref: mrRef(SHA1) } })
    expect(r.status).toBe(200)
    expect(r.body.route.relay).toMatchObject({ result: 'created', step: 'review' })
    const off = await api(rg.rig, 'POST', '/v1/service/artifacts', { token: rg.autofix, body: { project: 'demo', workItem: 'REQ-M002', type: 'mr', content: 'MR', ref: { repo: 'Other/repo', mrId: '!1', sourceSha: SHA1 } } })
    expect(off.body.route).toBeUndefined()
    expect(await rg.rig.m.collab.handoffs.list({ workItem: 'REQ-M002' })).toEqual([])
  })

  it('enabled 默认 false：旧行为不变（见「旧行为不变」两组测试），再确认一次默认值', () => {
    expect(makeCollab({ relay: { repos: { x: {} } } }).config.relay.repos.x!.enabled).toBe(false)
  })
})

/** 9.6 ⑥ 演练用的接口形状 */
describe('9.6 ⑥ 接口：gates、relay/repos/:repo、工作项详情带关卡', () => {
  it('GET /admin/v1/gates?workItem=&state=：每项 { id, workItem, kind, state, sha }，状态名 pending|confirmed|superseded|rejected', async () => {
    const rg = await relayRig()
    await rg.mr(SHA1)
    await rg.review(SHA1)
    const pending = (await api(rg.rig, 'GET', `/admin/v1/gates?workItem=${WI}&state=pending`, { token: rg.admin })).body.gates
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ id: `GT-${WI}-1`, workItem: WI, kind: 'merge', state: 'pending', sha: SHA1 })
    await api(rg.rig, 'POST', `/admin/v1/gates/GT-${WI}-1/approve`, { token: rg.admin })
    const all = (await api(rg.rig, 'GET', `/admin/v1/gates?workItem=${WI}`, { token: rg.admin })).body.gates
    expect(all[0]).toMatchObject({ id: `GT-${WI}-1`, state: 'confirmed' })
    expect((await api(rg.rig, 'GET', `/admin/v1/gates?workItem=${WI}&state=approved`, { token: rg.admin })).status).toBe(400)
    expect((await api(rg.rig, 'GET', '/admin/v1/gates?workItem=NOPE&state=pending', { token: rg.admin })).body.gates).toEqual([])
    await rg.mr(SHA2)
    await rg.review(SHA2)
    await rg.mr(SHA3)
    expect((await api(rg.rig, 'GET', `/admin/v1/gates?workItem=${WI}&state=superseded`, { token: rg.admin })).body.gates.map((g: { sha: string }) => g.sha)).toEqual([SHA2])
  })

  it('GET/PUT /admin/v1/relay/repos/:repo：读写 { enabled, testBranch, env, gates, rounds, routedTimeoutSec? }（仓库名带斜杠，写斜杠或 %2F 都行）', async () => {
    const rg = await relayRig()
    const g = (p: string) => api(rg.rig, 'GET', `/admin/v1/relay/repos/${p}`, { token: rg.admin })
    expect((await g('Toy/relay-toy')).body).toMatchObject({ repo: 'Toy/relay-toy', enabled: true, testBranch: 'dev-test', env: 'test', gates: { merge: 'human', deploy: 'auto' }, rounds: { test: 3 }, source: 'config' })
    expect((await g('Toy%2Frelay-toy')).body.repo).toBe('Toy/relay-toy')
    expect((await g('Never/seen')).body).toMatchObject({ repo: 'Never/seen', enabled: false, source: 'default' })
    const put = await api(rg.rig, 'PUT', '/admin/v1/relay/repos/Toy/relay-toy', { token: rg.admin, body: { enabled: true, testBranch: 'dev-x', env: 'staging', gates: { merge: 'auto', deploy: 'human' }, rounds: { review: 2, test: 2 }, routedTimeoutSec: 90, reason: '演练' } })
    expect(put.status).toBe(200)
    expect(put.body.repo).toMatchObject({ testBranch: 'dev-x', env: 'staging', gates: { merge: 'auto', deploy: 'human' }, rounds: { review: 2, test: 2 }, routedTimeoutSec: 90, source: 'admin' })
    expect((await g('Toy/relay-toy')).body).toMatchObject({ testBranch: 'dev-x', routedTimeoutSec: 90 })
    expect((await rg.rig.m.audit.read()).find(e => e.kind === 'admin.relay.update')).toMatchObject({ repo: 'Toy/relay-toy', reason: '演练' })
    // 新仓库、不合法、没登录
    expect((await api(rg.rig, 'PUT', '/admin/v1/relay/repos/group%2Fexample-app', { token: rg.admin, body: { enabled: true } })).body.repo).toMatchObject({ repo: 'group/example-app', enabled: true })
    expect((await api(rg.rig, 'PUT', '/admin/v1/relay/repos/Toy/relay-toy', { token: rg.admin, body: { env: 'prod' } })).status).toBe(400)
    expect((await api(rg.rig, 'PUT', '/admin/v1/relay/repos/Toy/relay-toy', { token: rg.admin, body: { routedTimeoutSec: 0 } })).status).toBe(400)
    expect((await api(rg.rig, 'PUT', '/admin/v1/relay/repos/Toy/relay-toy', { token: rg.admin, body: { routedTimeoutSec: null } })).body.repo.routedTimeoutSec).toBeUndefined()
    expect((await api(rg.rig, 'GET', '/admin/v1/relay/repos/Toy/relay-toy')).status).toBe(401)
  })

  it('routedTimeoutSec：仓库单独设了秒数，就按它超时（不用全局 30 分钟）', async () => {
    const { c, advance } = rig({}, { routedTimeoutSec: 60 })
    await putMr(c, A, SHA1)
    advance(30_000)
    expect(await relaySweep(c)).toBe(0)
    advance(40_000)
    expect(await relaySweep(c)).toBe(1) // 70 秒 > 60 秒
    expect(await open(c, A, 'review')).toMatchObject({ assignee: { kind: 'person' } })
  })

  it('工作项详情带当前关卡：gate（待确认的那个，没有 = null）和 gates（全部）', async () => {
    const rg = await relayRig()
    await rg.mr(SHA1)
    await rg.review(SHA1)
    const d1 = (await api(rg.rig, 'GET', `/admin/v1/work-items/${WI}`, { token: rg.admin })).body
    expect(d1.gate).toMatchObject({ id: `GT-${WI}-1`, kind: 'merge', state: 'pending', sha: SHA1 })
    expect(d1.gates).toHaveLength(1)
    await api(rg.rig, 'POST', `/admin/v1/gates/GT-${WI}-1/approve`, { token: rg.admin })
    const d2 = (await api(rg.rig, 'GET', `/admin/v1/work-items/${WI}`, { token: rg.admin })).body
    expect(d2.gate).toBeNull()
    expect(d2.gates[0].state).toBe('confirmed')
  })
})

/** 9.6 ⑦ 第 N 次失败转人 */
describe('9.6 ⑦ 轮数口径：第 N 次失败转人', () => {
  it('rounds.test = 3：开发返工 2 次，第 3 次测试失败转人；rounds.test = 2：返工 1 次，第 2 次转人', async () => {
    for (const [limit, shas] of [[3, [SHA1, SHA2, SHA3]], [2, [SHA1, SHA2]]] as const) {
      const r = rig({}, { rounds: { test: limit } })
      const results: string[] = []
      for (const sha of shas) {
        await driveToTest(r.c, A, sha)
        results.push((await putTest(r.c, A, sha, 'fail', `第 ${results.length + 1} 次`)).route!.result)
      }
      expect(results).toEqual([...Array(limit - 1).fill('created'), 'human'])
      expect((await step(r.c, A, 'dev')).filter(h => h.assignee.kind !== 'person')).toHaveLength(limit - 1) // 返工次数 = N-1
    }
  })

  it('和审核循环一致：maxReviewRounds = 3 → 第 3 次要求修改转人，返工 2 次', async () => {
    const { c } = rig()
    const out: string[] = []
    for (const sha of [SHA1, SHA2, SHA3]) {
      await putMr(c, A, sha)
      out.push((await putReview(c, A, sha, 'changes')).route!.result)
    }
    expect(out).toEqual(['created', 'created', 'human'])
  })
})

/** 9.6 ⑧ 环境锁：从部署开始一直持到测试交接结束 */
describe('9.6 ⑧ 环境锁持有到测试结束', () => {
  const toDeployDone = async (c: ReturnType<typeof rig>['c'], wi: string) => {
    await putMr(c, wi, SHA1)
    await putReview(c, wi, SHA1, 'pass').then(r => approveGate(c, r.route!.gateId!))
    await putMerge(c, wi, SHA1, 'merged')
  }

  it('部署完成、测试进行中：别的工作项的部署仍然排队；测试通过后放行', async () => {
    const { c } = rig()
    await toDeployDone(c, A)
    await putDeploy(c, A, SHA1, 'ok') // A 开始测试（部署交接已结案，锁仍在 A 手里）
    const t = (await open(c, A, 'test'))!
    await c.handoffs.claim(svc('test-bot'), t.id, ['test'])
    await toDeployDone(c, B)
    const dB = (await open(c, B, 'deploy'))!
    expect(dB.state).toBe('new')
    expect(await step(c, A, 'deploy').then(l => l.every(h => h.state === 'done'))).toBe(true)
    await putTest(c, A, SHA1, 'pass')
    expect((await c.handoffs.get(dB.id)).state).toBe('routed')
  })

  it('测试不通过、测试要人看、转人，都释放环境锁；部署失败也释放', async () => {
    for (const verdict of ['fail', 'human'] as const) {
      const { c } = rig()
      await toDeployDone(c, A)
      await putDeploy(c, A, SHA1, 'ok')
      await toDeployDone(c, B)
      const dB = (await open(c, B, 'deploy'))!
      expect(dB.state).toBe('new')
      await putTest(c, A, SHA1, verdict)
      expect((await c.handoffs.get(dB.id)).state, verdict).toBe('routed')
    }
    const { c } = rig()
    await toDeployDone(c, A)
    await putDeploy(c, A, SHA1, 'ok')
    await toDeployDone(c, B)
    const dB = (await open(c, B, 'deploy'))!
    await c.handoffs.claim(svc('test-bot'), (await open(c, A, 'test'))!.id, ['test'])
    const { relayHandoffStopped } = await import('../src/collab/relay.ts')
    const failed = await c.handoffs.transition(svc('test-bot'), (await open(c, A, 'test'))!.id, 'failed', '浏览器起不来', [`${A}/mr@v1`])
    await relayHandoffStopped(c, svc('test-bot'), failed, '浏览器起不来') // 转人 → 释放
    expect((await c.handoffs.get(dB.id)).state).toBe('routed')
  })

  it('测试途中新提交作废：A 的测试交接取消，锁释放，排队的放行', async () => {
    const { c } = rig()
    await toDeployDone(c, A)
    await putDeploy(c, A, SHA1, 'ok')
    await toDeployDone(c, B)
    const dB = (await open(c, B, 'deploy'))!
    await putMr(c, A, SHA2)
    expect((await c.handoffs.get(dB.id)).state).toBe('routed')
  })
})

// ---------- 整机 ----------
async function relayRig() {
  const rig = await startRig({ config: { relay: { repos: { [REPO]: { enabled: true } } } }, relaySweepMs: 0 })
  const b = await bots(rig, [['dev-bot', 'dev', 'local', 'lilei'], ['rev-bot', 'review', 'hosted', 'wangwu']])
  const merge = (await rig.m.serviceTokens.create('merge-bot', ['merge'], ['merge'])).token
  const autofix = (await rig.m.serviceTokens.create('auto-fix', ['mr'], ['dev'])).token
  const admin = (await rig.m.adminTokens.create('lilei')).token
  return {
    rig: rig as ServerRig,
    admin,
    merge,
    autofix,
    mr: (sha: string) => b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: WI, type: 'mr', content: `MR ${sha}`, ref: mrRef(sha) }),
    review: (sha: string) => b['rev-bot']!.call('artifact_put', { project: 'demo', workItem: WI, type: 'review', ref: mrRef(sha), content: JSON.stringify({ mr: '!204', sourceSha: sha, verdict: 'pass', findings: [], summary: 'ok' }) })
  }
}
void MERGED
void decideGate
void routeAfterPut
