import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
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
const review = (c: Ctx, sha: string, verdict = 'pass') => c.b['rev-bot']!.call('artifact_put', { project: 'demo', workItem: WI, type: 'review', ref: ref(sha), content: JSON.stringify({ mr: '!204', sourceSha: sha, verdict, findings: [], summary: verdict === 'pass' ? '没问题' : '要改' }) })
const merged = (c: Ctx, sha: string) => putSvc(c.rig, c.svc.merge, 'merge', sha, { outcome: 'merged', reason: '已合并', mr: '!204', by: 'merge-bot', targetBranch: 'dev-test', sourceSha: sha, mergedSha: MERGED })
const deployed = (c: Ctx, sha: string) => putSvc(c.rig, c.svc.deploy, 'deploy', sha, { verdict: 'ok', env: 'test', version: MERGED, workItems: [WI] })
const tested = (c: Ctx, sha: string, verdict: 'pass' | 'fail', summary = '结论') => putSvc(c.rig, c.svc.test, 'test', sha, { verdict, env: 'test', version: MERGED, sha, summary, verified: [], unverified: [], steps: [{ name: '点保存', ok: verdict === 'pass', detail: verdict === 'pass' ? undefined : summary, screenshot: 'a.png' }], links: [] })
const card = async (c: Ctx) => ((await adm(c.rig, c.admin, 'GET', 'work-items')).body.items as Array<Record<string, any>>).find(i => i.workItem === WI)!
const gateId = async (c: Ctx, state = 'pending') => ((await adm(c.rig, c.admin, 'GET', `gates?state=${state}`)).body.gates as Array<{ id: string }>)[0]?.id

describe('服务令牌：--roles', () => {
  it('不给 roles 等于 types；单独给就单独存；不认识的角色拒绝', async () => {
    const rig = await startRig()
    const a = await rig.m.serviceTokens.create('svc-a', ['merge'])
    expect(a.service.roles).toEqual(['merge'])
    const b = await rig.m.serviceTokens.create('svc-b', ['merge', 'deploy'], ['deploy'])
    expect((await rig.m.serviceTokens.authenticate(b.token))?.roles).toEqual(['deploy'])
    expect((await rig.m.serviceTokens.list()).map(s => [s.name, s.roles])).toEqual([['svc-a', ['merge']], ['svc-b', ['deploy']]])
    await expect(rig.m.serviceTokens.create('svc-c', ['merge'], ['boss'])).rejects.toMatchObject({ code: 'BAD_ROLE' })
    await expect(rig.m.serviceTokens.create('svc-d', ['merge'], [])).rejects.toMatchObject({ code: 'USAGE' })
  })

  it('命令行：service token create --roles；list 显示能领的交接', async () => {
    const rig = await startRig()
    const cfg = join(rig.dir, 'cli.json')
    writeFileSync(cfg, JSON.stringify({ root: join(rig.dir, 'artifacts') }))
    const run = async (...args: string[]) => {
      const out: string[] = []
      const code = await runCli([...args, '--db', join(rig.dir, 'mothership.db'), '--config', cfg, '--by', 'lilei'], l => out.push(l))
      return { code, text: out.join('\n') }
    }
    const created = await run('service', 'token', 'create', '--name', 'merge-bot', '--types', 'merge', '--roles', 'merge', '--token-file', join(rig.dir, 'm.token'))
    expect(created.code).toBe(0)
    expect(created.text).toContain('能领交接：merge')
    expect((await run('service', 'token', 'create', '--name', 'x', '--types', 'merge', '--roles', 'nope')).code).toBe(1)
    expect((await run('service', 'token', 'list')).text).toContain('能领交接：merge')
    expect((await rig.m.audit.read()).find(e => e.kind === 'service.token.create')).toMatchObject({ service: 'merge-bot', roles: ['merge'] })
  })
})

describe('场景 A（整机）：顺向一次通过，负责人收件箱有「测试环境已验收」', () => {
  it('bot 走 MCP、服务走 REST、人在后台点关卡；看板卡片一路换列', async () => {
    const c = await setup()
    const { rig, svc, admin } = c
    // 开发交 mr → 审核 bot 收到交接
    expect((await mr(c, SHA1)).data.route.relay).toMatchObject({ result: 'created', step: 'review' })
    expect((await card(c))).toMatchObject({ stage: 'review', relay: { step: 'review' } })
    // 审核通过 → 合并关卡等人
    const rv = await review(c, SHA1)
    expect(rv.data.route.relay).toMatchObject({ result: 'gate', gateId: `GT-${WI}-1` })
    expect(await card(c)).toMatchObject({ stage: 'merge_deploy', status: { kind: 'waiting_human', waitingFor: 'gate', action: { type: 'gate', id: `GT-${WI}-1`, kind: 'merge' } }, relay: { step: 'merge_gate', gate: `GT-${WI}-1` } })
    expect((await adm(rig, admin, 'GET', 'overview')).body.pending.gates).toBe(1)
    const pending = await adm(rig, admin, 'GET', 'gates?state=pending')
    expect(pending.body.gates).toHaveLength(1)
    expect(pending.body.gates[0]).toMatchObject({ id: `GT-${WI}-1`, kind: 'merge', state: 'pending', repo: REPO, sha: SHA1 })
    expect(await queue(rig, svc.merge, 'merge')).toEqual([]) // 关卡没过，合并服务看不到活
    // 人确认
    const ok = await adm(rig, admin, 'POST', `gates/GT-${WI}-1/approve`)
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ ok: true, gate: { state: 'confirmed', decidedBy: 'lilei' }, next: { result: 'created', step: 'merge' } })
    expect((await adm(rig, admin, 'GET', 'gates?state=pending')).body.gates).toEqual([])
    // 合并服务领活
    const [mh] = await queue(rig, svc.merge, 'merge')
    expect(mh).toMatchObject({ workItem: WI, state: 'routed', assignee: { kind: 'service', role: 'merge' }, relay: { step: 'merge', testBranch: 'dev-test', sha: SHA1 } })
    const claim = await api(rig, 'POST', `/v1/service/handoffs/${mh!.id}/claim`, { token: svc.merge })
    expect(claim.status).toBe(200)
    expect(claim.body).toMatchObject({ state: 'in_progress', assignee: { kind: 'service', id: 'merge-bot' } })
    expect((await merged(c, SHA1)).body.route.relay).toMatchObject({ result: 'created', step: 'deploy' })
    // 交完产物之后再汇报 done：幂等
    const again = await api(rig, 'POST', `/v1/service/handoffs/${mh!.id}/transition`, { token: svc.merge, body: { to: 'done', reason: '合并完成' } })
    expect(again.status).toBe(200)
    expect(again.body.state).toBe('done')
    // 部署、测试
    const [dh] = await queue(rig, svc.deploy, 'deploy')
    await api(rig, 'POST', `/v1/service/handoffs/${dh!.id}/claim`, { token: svc.deploy })
    expect((await deployed(c, SHA1)).body.route.relay).toMatchObject({ result: 'created', step: 'test' })
    expect(await card(c)).toMatchObject({ stage: 'test', relay: { step: 'test' } })
    const [th] = await queue(rig, svc.test, 'test')
    await api(rig, 'POST', `/v1/service/handoffs/${th!.id}/claim`, { token: svc.test })
    const done = await tested(c, SHA1, 'pass', '保存后库存数值正确')
    expect(done.body.route.relay).toMatchObject({ result: 'ended' })
    // 结束：卡片在完成列，负责人收件箱有一条
    expect(await card(c)).toMatchObject({ stage: 'done', status: { kind: 'done' }, relay: { step: 'done' } })
    const inbox = await adm(rig, admin, 'GET', 'inbox?person=lilei')
    const notice = inbox.body.messages.find((m: { body: string }) => m.body.includes('测试环境已验收'))
    expect(notice).toMatchObject({ person: 'lilei', workItem: WI })
    expect((await adm(rig, admin, 'GET', 'work-items')).body.counts.byStage).toMatchObject({ done: 1, review: 0, merge_deploy: 0, test: 0 })
    // 时间线里看得到接力的每一步
    const timeline = (await adm(rig, admin, 'GET', `work-items/${WI}`)).body.timeline.map((e: { summary: string }) => e.summary).join('\n')
    expect(timeline).toContain('接力：开关卡')
    expect(timeline).toContain('接力：关卡已确认')
    expect(timeline).toContain('测试环境已验收')
  })
})

describe('场景 C（整机）：测试打回 → 回到开发 bot 的交接 → 新提交 → 旧结论作废', () => {
  it('开发 bot 收到返工交接；新 mr 一来旧的审核 / 合并 / 部署 / 测试都作废', async () => {
    const c = await setup({ gates: { merge: 'auto', deploy: 'auto' } })
    const { rig, b } = c
    await mr(c, SHA1)
    expect((await review(c, SHA1)).data.route.relay).toMatchObject({ result: 'created', step: 'merge' }) // 合并关卡设成 auto
    await merged(c, SHA1)
    await deployed(c, SHA1)
    expect((await tested(c, SHA1, 'fail', '保存后库存数值仍显示旧值')).body.route.relay).toMatchObject({ result: 'created', step: 'dev' })
    expect((await card(c))).toMatchObject({ stage: 'dev', relay: { step: 'dev' } })
    const mine = await b['dev-bot']!.call('handoff_get', { assignee: 'dev-bot', active: true })
    const rework = mine.data.handoffs.find((h: { relay?: { step: string } }) => h.relay?.step === 'dev')
    expect(rework.artifactRefs).toContain(`${WI}/test@v1`)
    // 邮箱里也有这条交接消息（调度器照常发）
    await vi_waitFor(async () => expect((await rig.m.store.messages.search({ limit: 200 })).some(m => m.kind === 'handoff' && m.recipient === 'bot:dev-bot' && m.body.includes(rework.id))).toBe(true))
    // 新提交
    expect((await mr(c, SHA2)).data.route.relay).toMatchObject({ result: 'created', step: 'review' })
    for (const t of ['review', 'merge', 'deploy', 'test']) {
      const m = await rig.m.collab.store.find(WI, t as never, { version: 1 })
      expect(m, t).toMatchObject({ status: 'superseded', supersededByRef: `${WI}/mr@v2` })
    }
    // 旧提交的迟到结论被拒（409）
    expect((await tested(c, SHA1, 'pass')).status).toBe(409)
    expect((await tested(c, SHA1, 'pass')).body.code).toBe('STALE_SHA')
    expect((await review(c, SHA1)).isError).toBe(true)
  })
})

async function vi_waitFor(fn: () => Promise<void>, ms = 3000): Promise<void> {
  const end = Date.now() + ms
  for (;;) {
    try {
      return await fn()
    } catch (error) {
      if (Date.now() > end) throw error
      await new Promise(r => setTimeout(r, 25))
    }
  }
}

describe('服务令牌的权限', () => {
  it('只看得到自己角色的交接；不能领、不能推进别的角色的；领取后别的服务也不能动', async () => {
    const c = await setup()
    const { rig, svc } = c
    await mr(c, SHA1)
    await review(c, SHA1)
    await adm(rig, c.admin, 'POST', `gates/GT-${WI}-1/approve`)
    const [mh] = await queue(rig, svc.merge, 'merge')
    expect(await queue(rig, svc.deploy, 'merge')).toEqual([]) // 部署服务看不到合并的活
    expect(await queue(rig, svc.test, 'merge', 'routed')).toEqual([])
    expect((await api(rig, 'GET', `/v1/service/handoffs/${mh!.id}`, { token: svc.deploy })).status).toBe(404) // 看不到的当作不存在
    expect((await api(rig, 'POST', `/v1/service/handoffs/${mh!.id}/claim`, { token: svc.deploy })).status).toBe(404)
    expect((await api(rig, 'POST', `/v1/service/handoffs/${mh!.id}/transition`, { token: svc.deploy, body: { to: 'in_progress', reason: 'x' } })).status).toBe(404)
    // 同角色的另一个服务：领取之前能看到（同一个池子），领取之后只有领它的能动
    const other = (await rig.m.serviceTokens.create('merge-bot-2', ['merge'], ['merge'])).token
    expect((await queue(rig, other, 'merge')).map(h => h.id)).toEqual([mh!.id])
    expect((await api(rig, 'POST', `/v1/service/handoffs/${mh!.id}/claim`, { token: svc.merge })).status).toBe(200)
    expect((await queue(rig, other, 'merge', 'in_progress'))).toEqual([])
    expect((await api(rig, 'POST', `/v1/service/handoffs/${mh!.id}/claim`, { token: other })).status).toBe(404)
    expect((await api(rig, 'POST', `/v1/service/handoffs/${mh!.id}/transition`, { token: other, body: { to: 'done', reason: 'x' } })).status).toBe(404)
    // 令牌的 roles 里没有 merge：看不到也领不了，哪怕 types 里有
    const typesOnly = (await rig.m.serviceTokens.create('types-only', ['merge'], ['deploy'])).token
    expect(await queue(rig, typesOnly, 'merge')).toEqual([])
    expect((await api(rig, 'POST', `/v1/service/handoffs/${mh!.id}/claim`, { token: typesOnly })).status).toBe(404)
  })

  it('令牌的 types 没有的类型写不了；bot 令牌 / 管理员令牌用不了服务通道，服务令牌点不了关卡', async () => {
    const c = await setup()
    const { rig, svc, admin } = c
    await mr(c, SHA1)
    expect((await putSvc(rig, svc.merge, 'test', SHA1, { verdict: 'pass', env: 'test', version: 'x', summary: 'x' })).status).toBe(403)
    expect((await api(rig, 'GET', '/v1/service/handoffs?role=merge', { token: rig.tokens.get('dev-bot')! })).status).toBe(401)
    expect((await api(rig, 'GET', '/v1/service/handoffs?role=merge', { token: admin })).status).toBe(401)
    expect((await api(rig, 'GET', '/v1/service/handoffs?role=merge')).status).toBe(401)
    await review(c, SHA1)
    expect((await api(rig, 'POST', `/admin/v1/gates/GT-${WI}-1/approve`, { token: svc.merge })).status).toBe(401)
    expect((await api(rig, 'POST', `/admin/v1/gates/GT-${WI}-1/approve`, { token: rig.tokens.get('dev-bot')! })).status).toBe(401)
    expect((await adm(rig, admin, 'GET', `gates/GT-${WI}-1`)).body.state).toBe('pending')
  })

  it('bot 不能写 merge / deploy / test（MCP 工具里没有这些类型）；review 通过 MCP 仍可写', async () => {
    const c = await setup()
    await mr(c, SHA1)
    for (const type of ['merge', 'deploy', 'test']) {
      const r = await c.b['rev-bot']!.call('artifact_put', { project: 'demo', workItem: WI, type, content: '{}', ref: ref(SHA1) })
      expect(r.isError, type).toBe(true)
    }
  })

  it('服务把交接标成 failed：转人，返回里带 route；不是自己的交接 404', async () => {
    const c = await setup()
    const { rig, svc } = c
    await mr(c, SHA1)
    await review(c, SHA1)
    await adm(rig, c.admin, 'POST', `gates/GT-${WI}-1/approve`)
    const [mh] = await queue(rig, svc.merge, 'merge')
    await api(rig, 'POST', `/v1/service/handoffs/${mh!.id}/claim`, { token: svc.merge })
    const bad = await api(rig, 'POST', `/v1/service/handoffs/${mh!.id}/transition`, { token: svc.merge, body: { to: 'weird', reason: 'x' } })
    expect(bad.status).toBe(400)
    const failed = await api(rig, 'POST', `/v1/service/handoffs/${mh!.id}/transition`, { token: svc.merge, body: { to: 'failed', reason: 'git 连不上', artifactRefs: [`${WI}/mr@v1`] } })
    expect(failed.status).toBe(200)
    expect(failed.body).toMatchObject({ state: 'failed', route: { result: 'human', step: 'merge' } }) // 服务通道里 route 就是引擎的结果
    expect(await card(c)).toMatchObject({ status: { kind: 'waiting_human', waitingFor: 'human' }, relay: { step: 'human' } })
  })
})

describe('后台：关卡接口', () => {
  it('驳回必须写理由；驳回后转人；确认已作废的关卡 409；不存在 404；confirm 是 approve 的别名', async () => {
    const c = await setup()
    const { rig, admin } = c
    await mr(c, SHA1)
    await review(c, SHA1)
    expect((await adm(rig, admin, 'POST', `gates/GT-${WI}-1/reject`)).status).toBe(400)
    expect((await adm(rig, admin, 'POST', `gates/GT-${WI}-1/reject`, { reason: '   ' })).status).toBe(400)
    expect((await adm(rig, admin, 'GET', 'gates/GT-NOPE-1')).status).toBe(404)
    expect((await adm(rig, admin, 'POST', 'gates/not-a-gate/approve')).status).toBe(400)
    const r = await adm(rig, admin, 'POST', `gates/GT-${WI}-1/reject`, { reason: '这周不合并' })
    expect(r.body).toMatchObject({ ok: true, gate: { state: 'rejected', reason: '这周不合并' }, next: { result: 'human' } })
    expect((await adm(rig, admin, 'POST', `gates/GT-${WI}-1/approve`)).status).toBe(409)
    // 新提交 → 新关卡；旧关卡作废
    await mr(c, SHA2)
    await review(c, SHA2)
    const g2 = await gateId(c)
    expect(g2).toBe(`GT-${WI}-2`)
    await mr(c, 'ffff000011112222')
    const stale = await adm(rig, admin, 'POST', `gates/${g2}/confirm`)
    expect(stale.status).toBe(409)
    expect(stale.body.error).toBe('stale_sha')
    expect((await adm(rig, admin, 'GET', 'gates?state=superseded')).body.gates.map((g: { id: string }) => g.id)).toEqual([g2])
    expect((await adm(rig, admin, 'GET', 'gates?state=nope')).status).toBe(400)
    // 审计
    const kinds = (await rig.m.audit.read()).map(e => e.kind)
    expect(kinds).toEqual(expect.arrayContaining(['admin.gate.reject', 'relay.gate.reject', 'relay.gate.superseded']))
  })

  it('confirm 别名能确认', async () => {
    const c = await setup()
    await mr(c, SHA1)
    await review(c, SHA1)
    expect((await adm(c.rig, c.admin, 'POST', `gates/GT-${WI}-1/confirm`)).body).toMatchObject({ ok: true, gate: { state: 'confirmed' } })
  })
})

describe('后台：接力设置', () => {
  it('读（配置文件里的仓库标 config）、改（马上生效、存库、写审计）、恢复默认；生产环境名不让填', async () => {
    const c = await setup()
    const { rig, admin } = c
    const view = await adm(rig, admin, 'GET', 'settings/relay')
    expect(view.body.repos).toEqual([expect.objectContaining({ repo: REPO, enabled: true, source: 'config', testBranch: 'dev-test', env: 'test', gates: { merge: 'human', deploy: 'auto' }, rounds: { test: 3 } })])
    expect(view.body.timeoutMinutes).toBe(30)
    // 改：合并改自动 + 测试轮数 2
    const upd = await adm(rig, admin, 'PATCH', 'settings/relay', { repo: REPO, settings: { gates: { merge: 'auto' }, rounds: { test: 2 } }, reason: '先放开合并' })
    expect(upd.status).toBe(200)
    expect(upd.body.repo).toMatchObject({ source: 'admin', gates: { merge: 'auto', deploy: 'auto' }, rounds: { test: 2 }, enabled: true })
    await mr(c, SHA1)
    expect((await review(c, SHA1)).data.route.relay).toMatchObject({ result: 'created', step: 'merge' }) // 改了马上生效：合并不再等人
    expect((await rig.m.audit.read()).find(e => e.kind === 'admin.relay.update')).toMatchObject({ admin: 'lilei', repo: REPO, reason: '先放开合并', after: { gates: { merge: 'auto' } } })
    // 重启后还在（存的库）
    const stored = await rig.m.store.systemSettings.get('relay.repos')
    expect(stored?.value).toMatchObject({ [REPO]: { gates: { merge: 'auto' }, rounds: { test: 2 } } })
    expect(stored?.updatedBy).toBe('lilei')
    // 新仓库默认不启用
    const added = await adm(rig, admin, 'PATCH', 'settings/relay', { repo: 'group/example-app', settings: { testBranch: 'dev-x' } })
    expect(added.body.repo).toMatchObject({ enabled: false, testBranch: 'dev-x', source: 'admin' })
    // 不合法
    for (const body of [{ repo: REPO, settings: { env: 'prod' } }, { repo: REPO, settings: { env: 'production' } }, { repo: REPO, settings: { gates: { merge: 'maybe' } } }, { repo: REPO, settings: { rounds: { test: 0 } } }, { repo: REPO, settings: { nope: 1 } }, { repo: '../x', settings: {} }, { settings: {} }]) {
      expect((await adm(rig, admin, 'PATCH', 'settings/relay', body)).status, JSON.stringify(body)).toBe(400)
    }
    // 恢复默认
    expect((await adm(rig, admin, 'POST', 'settings/relay/reset', { repo: 'group/example-app' })).status).toBe(200)
    expect((await adm(rig, admin, 'POST', 'settings/relay/reset', { repo: 'group/example-app' })).status).toBe(404)
    expect((await adm(rig, admin, 'POST', 'settings/relay/reset', { repo: REPO })).body.repos[0]).toMatchObject({ source: 'config', gates: { merge: 'human' } })
  })

  it('未登录 / bot 令牌进不了', async () => {
    const c = await setup()
    expect((await api(c.rig, 'GET', '/admin/v1/settings/relay')).status).toBe(401)
    expect((await api(c.rig, 'GET', '/admin/v1/gates', { token: c.rig.tokens.get('dev-bot')! })).status).toBe(401)
  })
})

describe('旧行为不变（整机）', () => {
  it('没启用接力的仓库：mr / review 走原来的路径，没有 gates、没有 relay 审计；看板 9 列的键都在', async () => {
    const rig = await startRig({ relaySweepMs: 0 })
    const b = await bots(rig, [['dev-bot', 'dev', 'local', 'lilei'], ['rev-bot', 'review', 'hosted', 'wangwu']])
    const admin = (await rig.m.adminTokens.create('lilei')).token
    const m = await b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: WI, type: 'mr', content: 'x', ref: ref(SHA1) })
    expect(m.data.route).toBeUndefined() // autoRoute 默认关
    expect((await adm(rig, admin, 'GET', 'gates')).body).toEqual({ gates: [] })
    expect((await rig.m.audit.read()).filter(e => e.kind.startsWith('relay.'))).toEqual([])
    const wi = await adm(rig, admin, 'GET', 'work-items')
    expect(Object.keys(wi.body.counts.byStage)).toEqual(['intake', 'requirement', 'design', 'dev', 'review', 'merge_deploy', 'test', 'done', 'live'])
    expect(wi.body.items[0].relay).toBeNull()
    expect((await adm(rig, admin, 'GET', 'settings/relay')).body.repos).toEqual([])
  })
})
