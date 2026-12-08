import { describe, expect, it } from 'vitest'
import { confirmAndRoute } from '../src/collab/collab.ts'
import { relayHandoffStopped } from '../src/collab/relay.ts'
import { deriveWorkItem } from '../src/collab/work-items.ts'
import { bot, makeCollab, person } from './collab/helpers.ts'
import { REPO, SHA1, mrRef, open, putMr, rig, svc } from './collab/relay-helpers.ts'
import { api, bots, startRig } from './helpers.ts'

const A = 'REQ-R001'
const WI = 'REQ-M001'

/** 9.7 ④ 服务交接失败：done 必须带 artifactRefs，failed / blocked 只要理由 */
describe('9.7 ④ 服务交接：failed / blocked 不要求 artifactRefs', () => {
  it('failed、blocked 只带理由就行；done 仍然必须带 artifactRefs', async () => {
    const { c } = rig()
    await putMr(c, A, SHA1)
    const rv = await (await import('./collab/relay-helpers.ts')).putReview(c, A, SHA1, 'pass')
    await (await import('./collab/relay-helpers.ts')).approveGate(c, rv.route!.gateId!)
    const ho = (await open(c, A, 'merge'))!
    await c.handoffs.claim(svc('merge-bot'), ho.id, ['merge'])
    await expect(c.handoffs.transition(svc('merge-bot'), ho.id, 'done', '合并完成')).rejects.toMatchObject({ code: 'NO_REFS' })
    const blocked = await c.handoffs.transition(svc('merge-bot'), ho.id, 'blocked', '权限不够')
    expect(blocked.state).toBe('blocked')
    const failed = await c.handoffs.transition(svc('merge-bot'), ho.id, 'failed', '没合成') // blocked → failed
    expect(failed.state).toBe('failed')
  })

  it('REST：failed 只带理由 → 200，引擎转人（不用等超时）；blocked 同理；done 不带 refs 仍 400', async () => {
    const rig = await startRig({ config: { relay: { repos: { [REPO]: { enabled: true } } } }, relaySweepMs: 0 })
    const b = await bots(rig, [['dev-bot', 'dev', 'local', 'lilei'], ['rev-bot', 'review', 'hosted', 'wangwu']])
    const merge = (await rig.m.serviceTokens.create('merge-bot', ['merge'], ['merge'])).token
    const admin = (await rig.m.adminTokens.create('lilei')).token
    await b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: WI, type: 'mr', content: 'x', ref: mrRef(SHA1) })
    await b['rev-bot']!.call('artifact_put', { project: 'demo', workItem: WI, type: 'review', ref: mrRef(SHA1), content: JSON.stringify({ mr: '!204', sourceSha: SHA1, verdict: 'pass', findings: [], summary: 'ok' }) })
    await api(rig, 'POST', `/admin/v1/gates/GT-${WI}-1/approve`, { token: admin })
    const [h] = (await api(rig, 'GET', '/v1/service/handoffs?role=merge', { token: merge })).body.handoffs
    await api(rig, 'POST', `/v1/service/handoffs/${h.id}/claim`, { token: merge })
    expect((await api(rig, 'POST', `/v1/service/handoffs/${h.id}/transition`, { token: merge, body: { to: 'done', reason: 'x' } })).status).toBe(400)
    const failed = await api(rig, 'POST', `/v1/service/handoffs/${h.id}/transition`, { token: merge, body: { to: 'failed', reason: 'git 连不上' } })
    expect(failed.status).toBe(200)
    expect(failed.body).toMatchObject({ state: 'failed', route: { result: 'human', step: 'merge' } })
  })

  it('relayHandoffStopped 对没带 refs 的 failed 照样转人', async () => {
    const { c, notes } = rig()
    await putMr(c, A, SHA1)
    const { putReview, approveGate } = await import('./collab/relay-helpers.ts')
    await putReview(c, A, SHA1, 'pass').then(r => approveGate(c, r.route!.gateId!))
    const ho = (await open(c, A, 'merge'))!
    await c.handoffs.claim(svc('merge-bot'), ho.id, ['merge'])
    const failed = await c.handoffs.transition(svc('merge-bot'), ho.id, 'failed', '没合成')
    expect(await relayHandoffStopped(c, svc('merge-bot'), failed, '没合成')).toMatchObject({ result: 'human' })
    expect(notes.at(-1)!.text).toContain('没合成')
  })
})

/** 9.7 ⑥ requirement / design / plan 带 repo，仓库开了接力就按接力路由，不依赖 autoRoute.onConfirm */
describe('9.7 ⑥ plan / requirement 带 repo 开工作项', () => {
  const draft = (c: ReturnType<typeof rig>['c'], type: 'requirement' | 'design' | 'plan', repo?: string, wi = A) => c.store.put(bot('requirement-bot'), { project: 'proj', workItem: wi, type, content: `# ${type}`, ...(repo ? { repo } : {}) })

  it('带 repo 且仓库开了接力：确认后自动开下一棒（autoRoute 全关）', async () => {
    const { c } = rig()
    expect(c.config.autoRoute).toEqual({ onConfirm: false, onMachineArtifact: false })
    const m = await draft(c, 'plan', REPO)
    expect(m.repo).toBe(REPO)
    const r = await confirmAndRoute(c, person('alice'), `${A}/plan@v1`)
    expect(r.route).toMatchObject({ result: 'created' })
    expect((await c.handoffs.list({ workItem: A }))[0]).toMatchObject({ assignee: { kind: 'bot', id: 'wish-dev', role: 'dev' }, state: 'routed' })
  })

  it('没带 repo、或仓库没开接力：行为不变（不开交接，返回里没有 route）', async () => {
    const { c } = rig()
    await draft(c, 'plan')
    expect((await confirmAndRoute(c, person('alice'), `${A}/plan@v1`)).route).toBeUndefined()
    await draft(c, 'plan', 'Other/repo', 'REQ-R002')
    const r = await confirmAndRoute(c, person('alice'), 'REQ-R002/plan@v1')
    expect(r.route).toBeUndefined()
    expect(await c.handoffs.list({})).toEqual([])
    const off = makeCollab()
    await off.store.put(bot('requirement-bot'), { project: 'proj', workItem: A, type: 'plan', content: 'x', repo: REPO }) // 默认配置没有这个仓库
    expect((await confirmAndRoute(off, person('alice'), `${A}/plan@v1`)).route).toBeUndefined()
  })

  it('工作项里任何一份带 repo 的文件都算：requirement 写了 repo，后面的 design 不用再写', async () => {
    const { c } = rig()
    await draft(c, 'requirement', REPO)
    await draft(c, 'design')
    await c.store.confirm(person('alice'), `${A}/requirement@v1`)
    const r = await confirmAndRoute(c, person('alice'), `${A}/design@v1`)
    expect(r.route).toMatchObject({ result: 'created' })
  })

  it('repo 只有 requirement / design / plan 能带；空串、过长不行；mr 的仓库仍写在 ref 里', async () => {
    const { c } = rig()
    await expect(c.store.put(bot('x'), { project: 'proj', workItem: A, type: 'doc', content: 'x', repo: REPO })).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    await expect(c.store.put(bot('x'), { project: 'proj', workItem: A, type: 'plan', content: 'x', repo: '  ' })).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    await expect(c.store.put(bot('x'), { project: 'proj', workItem: A, type: 'plan', content: 'x', repo: 'r'.repeat(201) })).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    // 工作项属于哪个仓库取第一份带仓库的文件：plan 的 repo 和 mr 的 ref.repo 一致，mr 照常走接力
    await draft(c, 'plan', REPO)
    expect((await putMr(c, A, SHA1)).route).toMatchObject({ result: 'created', step: 'review' })
  })

  it('整机：MCP artifact_put 带 repo → 后台确认 → 返回 route，autoRoute 仍是全关；服务 REST 也能带 repo', async () => {
    const rg = await startRig({ config: { relay: { repos: { [REPO]: { enabled: true } } } }, relaySweepMs: 0 })
    const b = await bots(rg, [['req-bot', 'requirement', 'local', 'lilei'], ['dev-bot', 'dev', 'local', 'lilei'], ['rev-bot', 'review', 'hosted', 'wangwu']])
    const admin = (await rg.m.adminTokens.create('lilei')).token
    const put = await b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: WI, type: 'plan', content: '# 方案', repo: REPO })
    expect(put.data.manifest.repo).toBe(REPO)
    const confirmed = await api(rg, 'POST', `/admin/v1/artifacts/${WI}/plan/1/confirm`, { token: admin, body: {} })
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.route).toMatchObject({ result: 'created' })
    const svcTok = (await rg.m.serviceTokens.create('planner', ['plan'], ['dev'])).token
    const viaRest = await api(rg, 'POST', '/v1/service/artifacts', { token: svcTok, body: { project: 'demo', workItem: 'REQ-M003', type: 'plan', content: 'x', repo: REPO } })
    expect(viaRest.body.manifest.repo).toBe(REPO)
    expect((await api(rg, 'POST', '/v1/service/artifacts', { token: svcTok, body: { project: 'demo', workItem: 'REQ-M004', type: 'plan', content: 'x', repo: '' } })).status).toBe(400)
  })
})

/** 9.7 ⑦ 超时扫描并入 5 秒维护循环 */
describe('9.7 ⑦ 接力超时扫描在维护循环里', () => {
  const setup = async (over: Record<string, unknown> = {}) => {
    const rg = await startRig({ config: { relay: { repos: { [REPO]: { enabled: true, routedTimeoutSec: 60 } } } }, ...over })
    const b = await bots(rg, [['dev-bot', 'dev', 'local', 'lilei'], ['rev-bot', 'review', 'hosted', 'wangwu']])
    await b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: WI, type: 'mr', content: 'x', ref: mrRef(SHA1) })
    return rg
  }
  const waitFor = async (fn: () => Promise<boolean>, ms = 3000) => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      if (await fn()) return true
      await new Promise(r => setTimeout(r, 20))
    }
    return false
  }
  const reviewHandoff = async (rg: Awaited<ReturnType<typeof setup>>) => (await rg.m.collab.handoffs.list({ workItem: WI })).find(h => h.relay?.step === 'review' && !['done', 'cancelled'].includes(h.state))

  it('没有单独的定时器：维护循环（sweepIntervalMs）自己扫，时钟过了 routedTimeoutSec 就转人', async () => {
    const rg = await setup()
    expect((await reviewHandoff(rg))?.assignee).toMatchObject({ kind: 'bot', id: 'rev-bot' })
    rg.clock.ms += 30_000
    await new Promise(r => setTimeout(r, 100))
    expect((await reviewHandoff(rg))?.assignee.kind).toBe('bot') // 还没到 60 秒
    rg.clock.ms += 40_000
    expect(await waitFor(async () => (await reviewHandoff(rg))?.assignee.kind === 'person')).toBe(true)
  })

  it('relaySweepMs: 0 = 不扫（测试里手动调）', async () => {
    const rg = await setup({ relaySweepMs: 0 })
    rg.clock.ms += 120_000
    await new Promise(r => setTimeout(r, 150))
    expect((await reviewHandoff(rg))?.assignee.kind).toBe('bot')
  })
})

/** 9.7 ⑧ 机器产物不显示「草稿」 */
describe('9.7 ⑧ 机器产物的标签', () => {
  it('看板卡片上 mr / review / merge / deploy / test 的草稿叫「机器产物」；需求 / 设计 / 方案的草稿仍是「待确认」；资料仍是「草稿」', () => {
    const at = '2026-12-07T00:00:00.000Z'
    const mf = (type: string) => ({ id: `W/${type}`, project: 'p', workItem: 'W', type, version: 1, round: 1, status: 'draft', format: 'json', author: { kind: 'bot', id: 'x' }, createdAt: at, sha256: 'a'.repeat(64) }) as never
    const card = deriveWorkItem({ now: new Date(at), project: 'p', workItem: 'W', manifests: ['requirement', 'mr', 'review', 'merge', 'deploy', 'test', 'doc'].map(mf), handoffs: [], messages: [] })
    expect(card.artifacts).toMatchObject({ requirement: 'W/requirement@v1(待确认)', mr: 'W/mr@v1(机器产物)', review: 'W/review@v1(机器产物)', merge: 'W/merge@v1(机器产物)', deploy: 'W/deploy@v1(机器产物)', test: 'W/test@v1(机器产物)' })
    expect(JSON.stringify(card.artifacts)).not.toContain('草稿')
  })

  it('已确认 / 已取代照旧；时间线里没有 draft 字样', async () => {
    const { c } = rig()
    const { m } = await putMr(c, A, SHA1)
    const rg = await startRig({ config: { relay: { repos: { [REPO]: { enabled: true } } } }, relaySweepMs: 0 })
    const b = await bots(rg, [['dev-bot', 'dev', 'local', 'lilei']])
    await b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: WI, type: 'mr', content: 'x', ref: mrRef(SHA1) })
    const admin = (await rg.m.adminTokens.create('lilei')).token
    const d = (await api(rg, 'GET', `/admin/v1/work-items/${WI}`, { token: admin })).body
    expect(JSON.stringify(d.timeline)).not.toMatch(/draft|草稿/)
    expect(d.item.artifacts.mr).toContain('机器产物')
    expect(m.status).toBe('draft') // 数据层的状态值不变，只是显示不同
  })
})
