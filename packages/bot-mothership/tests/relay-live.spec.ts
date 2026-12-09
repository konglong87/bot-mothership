import { describe, expect, it } from 'vitest'
import { api, bots, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const REPO = 'Toy/relay-toy'
const WI = 'REQ-M001'
const SHA1 = 'a1b2c3d4e5f60718'
const SHA2 = 'f6e5d4c3b2a10987'
const MERGED = 'c0ffee1234567890'
const ref = (sha: string) => ({ repo: REPO, mrId: '!204', sourceSha: sha })

/** 一个开了接力的母舰：开发 bot、审核 bot（hosted）、合并 / 部署 / 测试三个服务令牌、一个管理员。 */
async function setup(relay: Record<string, unknown> = {}) {
  const rig = await startRig({ config: { relay: { repos: { [REPO]: { enabled: true, ...relay } } } }, relaySweepMs: 0 })
  const b = await bots(rig, [['dev-bot', 'dev', 'local', 'lilei'], ['rev-bot', 'review', 'hosted', 'wangwu']])
  const svc = {
    merge: (await rig.m.serviceTokens.create('merge-bot', ['merge'], ['merge'])).token,
    deploy: (await rig.m.serviceTokens.create('deploy-bot', ['deploy'], ['deploy'])).token,
    test: (await rig.m.serviceTokens.create('test-bot', ['test'], ['test'])).token
  }
  const admin = (await rig.m.adminTokens.create('lilei')).token
  return { rig, b, svc, admin }
}
type Ctx = Awaited<ReturnType<typeof setup>>

const adm = (rig: Rig, token: string, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => api(rig, method, `/admin/v1/${path}`, { token, ...(body !== undefined ? { body } : {}) })
const putSvc = (rig: Rig, token: string, type: string, sha: string, content: Record<string, unknown>) => api(rig, 'POST', '/v1/service/artifacts', { token, body: { project: 'demo', workItem: WI, type, ref: ref(sha), content: JSON.stringify(content) } })
const queue = async (rig: Rig, token: string, role: string, state = 'routed') => (await api(rig, 'GET', `/v1/service/handoffs?role=${role}&state=${state}`, { token })).body.handoffs as Array<{ id: string; workItem: string; state: string; relay: Record<string, unknown>; assignee: Record<string, unknown> }>

const mr = (c: Ctx, sha: string) => c.b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: WI, type: 'mr', content: `MR ${sha}`, ref: ref(sha) })
const review = (c: Ctx, sha: string, verdict = 'pass') => c.b['rev-bot']!.call('artifact_put', { project: 'demo', workItem: WI, type: 'review', ref: ref(sha), content: JSON.stringify({ mr: '!204', sourceSha: sha, verdict, findings: verdict === 'changes' ? [{ level: 'must', text: '要改' }] : [], summary: verdict === 'pass' ? '没问题' : '要改' }) })
const merged = (c: Ctx, sha: string) => putSvc(c.rig, c.svc.merge, 'merge', sha, { outcome: 'merged', reason: '已合并', mr: '!204', by: 'merge-bot', targetBranch: 'dev-test', sourceSha: sha, mergedSha: MERGED })
const deployed = (c: Ctx, sha: string) => putSvc(c.rig, c.svc.deploy, 'deploy', sha, { verdict: 'ok', env: 'test', version: MERGED, workItems: [WI] })
const tested = (c: Ctx, sha: string, verdict: 'pass' | 'fail', summary = '结论') => putSvc(c.rig, c.svc.test, 'test', sha, { verdict, env: 'test', version: MERGED, sha, summary, verified: [], unverified: [], steps: [{ name: '点保存', ok: verdict === 'pass', detail: verdict === 'pass' ? undefined : summary, screenshot: 'a.png' }], links: [] })
const card = async (c: Ctx) => ((await adm(c.rig, c.admin, 'GET', 'work-items')).body.items as Array<Record<string, any>>).find(i => i.workItem === WI)!
const gateId = async (c: Ctx, state = 'pending') => ((await adm(c.rig, c.admin, 'GET', `gates?state=${state}`)).body.gates as Array<{ id: string }>)[0]?.id


const live = async (c: Ctx) => (await adm(c.rig, c.admin, 'GET', 'relay/live')).body
const day = 24 * 3_600_000

describe('GET /admin/v1/relay/live 和 work-items/:id 的 relayGraph', () => {
  it('只有管理员令牌能看；bot、服务令牌、没带令牌都是 401', async () => {
    const c = await setup()
    expect((await api(c.rig, 'GET', '/admin/v1/relay/live')).status).toBe(401)
    expect((await api(c.rig, 'GET', '/admin/v1/relay/live', { token: c.rig.tokens.get('dev-bot')! })).status).toBe(401)
    expect((await api(c.rig, 'GET', '/admin/v1/relay/live', { token: c.svc.test })).status).toBe(401)
    expect((await adm(c.rig, c.admin, 'GET', 'relay/live')).status).toBe(200)
    expect((await api(c.rig, 'GET', `/admin/v1/work-items/${WI}`, { token: c.svc.test })).status).toBe(401)
  })

  it('没有接力工作项：空列表，环境锁照样列出启用了接力的仓库的环境（空闲）', async () => {
    const c = await setup()
    expect(await live(c)).toMatchObject({ items: [], locks: [{ env: 'test', heldBy: null, queue: [] }], summary: { active: 0, done24h: 0, waitingGates: 0, waitingHuman: 0, bouncesToday: 0 } })
  })

  it('跟着链路走：交 mr → 审核在跑；审核通过 → 关卡等人（计入等你确认的关卡）；测试不通过 → 打回算今天一次；测试通过 → 完成，留 24 小时', async () => {
    const c = await setup()
    const { rig, admin } = c
    await mr(c, SHA1)
    let l = await live(c)
    expect(l.items).toHaveLength(1)
    expect(l.items[0]).toMatchObject({ workItem: WI, repo: REPO, sha: SHA1, round: 1, maxRounds: 3, env: 'test', state: 'running' })
    expect(l.items[0].nodes.map((n: { id: string; state: string }) => `${n.id}:${n.state}`)).toEqual(['dev:passed', 'review:in_progress', 'merge_gate:not_reached', 'merge:not_reached', 'deploy_gate:not_reached', 'deploy:not_reached', 'test:not_reached', 'done:not_reached'])
    expect(l.summary).toMatchObject({ active: 1, waitingGates: 0 })

    await review(c, SHA1)
    l = await live(c)
    expect(l.summary).toMatchObject({ active: 1, waitingGates: 1 })
    expect(l.items[0]).toMatchObject({ state: 'waiting_human' })
    await adm(rig, admin, 'POST', `gates/GT-${WI}-1/approve`)
    await merged(c, SHA1)
    await deployed(c, SHA1)
    l = await live(c)
    expect(l.locks).toEqual([expect.objectContaining({ env: 'test', heldBy: WI, step: 'test' })])
    expect(l.items[0].lock).toMatchObject({ heldBy: WI })

    await tested(c, SHA1, 'fail', '登录页按钮没反应')
    l = await live(c)
    expect(l.summary).toMatchObject({ bouncesToday: 1 })
    expect(l.locks[0]).toMatchObject({ heldBy: null })
    expect(l.items[0].edges.filter((e: { kind: string }) => e.kind === 'bounce')).toEqual([expect.objectContaining({ from: 'test', to: 'dev', round: 1, maxRounds: 3 })])

    await mr(c, SHA2)
    await review(c, SHA2)
    await adm(rig, admin, 'POST', `gates/GT-${WI}-3/approve`)
    await merged(c, SHA2)
    await deployed(c, SHA2)
    await tested(c, SHA2, 'pass', '修好了')
    l = await live(c)
    expect(l.items[0]).toMatchObject({ state: 'done', round: 2 })
    expect(l.items[0].earlier).toHaveLength(1)
    expect(l.summary).toMatchObject({ active: 0, done24h: 1 })

    // 结束超过 24 小时：不再出现（时钟往后拨）
    rig.clock.ms += day + 60_000
    expect((await live(c)).items).toEqual([])
  })

  it('工作项详情带 relayGraph（含全部轮次）；没启用接力的仓库的工作项是 null；不带文件正文', async () => {
    const c = await setup()
    await mr(c, SHA1)
    await review(c, SHA1, 'changes')
    await mr(c, SHA2)
    const d = (await adm(c.rig, c.admin, 'GET', `work-items/${WI}`)).body
    expect(d.relayGraph).toMatchObject({ workItem: WI, sha: SHA2, round: 2, superseded: false })
    expect(d.relayGraph.earlier).toEqual([expect.objectContaining({ sha: SHA1, superseded: true })])
    expect(d.relayGraph.edges.filter((e: { kind: string }) => e.kind === 'bounce')).toHaveLength(1)
    expect(JSON.stringify(d.relayGraph)).not.toContain('findings')
    // 另一个仓库没启用接力
    await c.b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: 'REQ-M002', type: 'mr', content: 'MR', ref: { repo: 'Other/plain', mrId: '!1', sourceSha: SHA1 } })
    expect((await adm(c.rig, c.admin, 'GET', 'work-items/REQ-M002')).body.relayGraph).toBeNull()
    expect((await live(c)).items.map((i: { workItem: string }) => i.workItem)).toEqual([WI])
    expect((await adm(c.rig, c.admin, 'GET', 'work-items/REQ-NOPE')).status).toBe(404)
  })

  it('?only=graph：只返回实况图（详情弹窗每 3 秒取这个，不算卡片、不读审计）；没启用接力的是 null', async () => {
    const c = await setup()
    await mr(c, SHA1)
    const only = (await adm(c.rig, c.admin, 'GET', `work-items/${WI}?only=graph`)).body
    expect(Object.keys(only)).toEqual(['relayGraph'])
    const full = (await adm(c.rig, c.admin, 'GET', `work-items/${WI}`)).body
    expect(only.relayGraph).toEqual(full.relayGraph)
    expect(Object.keys(full)).toEqual(expect.arrayContaining(['item', 'timeline', 'gates', 'relayGraph']))
    await c.b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: 'REQ-M002', type: 'mr', content: 'MR', ref: { repo: 'Other/plain', mrId: '!1', sourceSha: SHA1 } })
    expect((await adm(c.rig, c.admin, 'GET', 'work-items/REQ-M002?only=graph')).body).toEqual({ relayGraph: null })
  })

  it('只读：不写审计、不存任何东西（读前后审计条数不变）', async () => {
    const c = await setup()
    await mr(c, SHA1)
    const count = async () => (await c.rig.m.audit.read()).filter(e => !e.kind.startsWith('message.')).length // 给审核 bot 的交接消息还在后台投递，那是它自己的审计
    const before = await count()
    await live(c)
    await adm(c.rig, c.admin, 'GET', `work-items/${WI}`)
    expect(await count()).toBe(before)
  })
})
