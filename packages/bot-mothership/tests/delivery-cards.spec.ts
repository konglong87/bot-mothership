import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkCardStatic } from '../src/delivery-card.ts'
import { api, bots, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

// 例子全部是假数据（acme / 123456 / example.com / alice、bob）
const REPO = 'acme/demo-app'
const card = (over: Record<string, unknown> = {}) => ({
  repo: REPO,
  testBranch: 'dev-test',
  env: 'acme-test',
  deploy: { kind: 'flow', pipelineId: '123456' },
  verify: { url: 'https://test.example.com/version' },
  test: { baseUrl: 'https://test.example.com', versionPath: '/version' },
  ...over
})
const ok = (id: string, level: 'block' | 'warn' | 'info' = 'block', text = `${id} 通过`) => ({ id, level, ok: true, text })
const no = (id: string, level: 'block' | 'warn' | 'info' = 'block', text = `${id} 没过`) => ({ id, level, ok: false, text })

async function setup(config: Record<string, unknown> = {}) {
  const rig = await startRig({ config: { relay: { repos: { [REPO]: { enabled: true, testBranch: 'old-test', env: 'old-env', people: { lead: 'bob' } } } }, ...config }, relaySweepMs: 0 })
  const admin = (await rig.m.adminTokens.create('alice')).token
  const bob = (await rig.m.adminTokens.create('bob')).token
  const svc = {
    merge: (await rig.m.serviceTokens.create('relay-merge', ['merge'], ['merge'])).token,
    deploy: (await rig.m.serviceTokens.create('relay-deploy', ['deploy'], ['deploy'])).token,
    test: (await rig.m.serviceTokens.create('relay-test', ['test'], ['test'])).token,
    other: (await rig.m.serviceTokens.create('reporter', [], undefined, ['report'])).token
  }
  return { rig, admin, bob, svc }
}
type S = Awaited<ReturnType<typeof setup>>
const adm = (s: S, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown, token = s.admin) => api(s.rig, method, `/admin/v1/${path}`, { token, ...(body !== undefined ? { body } : {}) })
const svcApi = (s: S, role: keyof S['svc'], method: 'GET' | 'POST', path: string, body?: unknown, headers?: Record<string, string>) => api(s.rig, method, `/v1/service/${path}`, { token: s.svc[role], ...(body !== undefined ? { body } : {}), ...(headers ? { headers } : {}) })
const auditKinds = (rig: Rig) => readFileSync(join(rig.dir, 'audit.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { kind: string } & Record<string, unknown>)

/** 三个服务都交「全部通过」（deploy 带 D8：流水线在主机已知清单里）。 */
async function passAll(s: S, rev: number, d8 = true) {
  expect((await svcApi(s, 'merge', 'POST', 'delivery-card-checks', { repo: REPO, rev, role: 'merge', items: [ok('M1'), ok('M2')] })).status).toBe(200)
  expect((await svcApi(s, 'deploy', 'POST', 'delivery-card-checks', { repo: REPO, rev, role: 'deploy', items: [ok('D1'), ok('D2'), (d8 ? ok : no)('D8', 'info')] })).status).toBe(200)
  return svcApi(s, 'test', 'POST', 'delivery-card-checks', { repo: REPO, rev, role: 'test', items: [ok('T1')] })
}
async function draftReady(s: S, content = card(), d8 = true) {
  const d = await adm(s, 'POST', 'delivery-cards/drafts', { repo: REPO, content })
  expect(d.status).toBe(200)
  await passAll(s, d.body.rev, d8)
  return d.body.rev as number
}

describe('交付卡：静态检查（S1–S4，不入库）', () => {
  it('合格的卡收下', () => expect(checkCardStatic(card()).problems).toEqual([]))
  it.each(['main', 'master', 'release', 'release/1.2', 'hotfix/x', 'prod', 'refs/heads/main', 'MASTER'])('正式分支 %s 当测试分支：拒收（S2）', b => {
    expect(checkCardStatic(card({ testBranch: b })).problems.map(p => p.id)).toContain('S2')
  })
  it.each(['prod', 'production', 'prod-a', 'acme-prod', 'live', 'online'])('像正式环境的环境名 %s：拒收（S3）', e => {
    expect(checkCardStatic(card({ env: e })).problems.map(p => p.id)).toContain('S3')
  })
  it('网址带用户名密码、指向元数据地址、不是 http(s)：拒收（S4）', () => {
    for (const url of ['https://u:p@test.example.com/version', 'http://100.100.100.200/latest', 'http://169.254.169.254/x', 'http://[::ffff:169.254.169.254]/x', 'http://[::ffff:100.100.100.200]/', 'http://[0:0:0:0:0:ffff:a9fe:a9fe]/', 'ftp://test.example.com/v']) expect(checkCardStatic(card({ verify: { url } })).problems.map(p => p.id)).toContain('S4')
    expect(checkCardStatic(card({ deploy: { kind: 'flow', pipelineId: '123456', sourceUrl: 'https://u:p@codeup.example.com/acme/demo-app.git' } })).problems.map(p => p.id)).toContain('S4')
  })
  it('像令牌的值、多余的字段（token、organizationId、baseUrl 接入点、命令行）：拒收（S1）', () => {
    expect(checkCardStatic(card({ note: 'mss_abcdefgh' })).problems.map(p => p.id)).toContain('S1')
    expect(checkCardStatic(card({ test: { baseUrl: 'https://test.example.com/?token=abc' } })).problems.map(p => p.id)).toContain('S1')
    for (const extra of [{ token: 'x' }, { organizationId: 'acme' }, { codeup: { baseUrl: 'https://evil.example.com' } }]) expect(checkCardStatic(card(extra)).problems.length).toBeGreaterThan(0)
    expect(checkCardStatic(card({ deploy: { kind: 'command', name: 'demo-deploy', command: 'rm -rf /' } })).problems.length).toBeGreaterThan(0)
  })
})

describe('交付卡：草稿 → 只读校验 → 负责人确认 → 生效（整机）', () => {
  it('顺向：草稿进 checking，三个服务各领各的任务、交结果 → ready → 负责人确认 → active；服务读到卡；接力引擎改用卡上的测试分支 / 环境', async () => {
    const s = await setup()
    const d = await adm(s, 'POST', 'delivery-cards/drafts', { repo: REPO, content: card(), reason: '接入新仓库' })
    expect(d.body).toMatchObject({ ok: true, rev: 1, status: 'checking' })
    for (const role of ['merge', 'deploy', 'test'] as const) {
      const jobs = await svcApi(s, role, 'GET', `delivery-card-checks?role=${role}`)
      expect(jobs.body.jobs).toEqual([{ repo: REPO, rev: 1, content: card() }])
    }
    expect((await passAll(s, 1)).body).toMatchObject({ ok: true, status: 'ready' })
    expect((await svcApi(s, 'merge', 'GET', 'delivery-card-checks?role=merge')).body.jobs).toEqual([])
    // 还没确认：服务读不到，接力引擎还是旧值
    expect((await svcApi(s, 'deploy', 'GET', 'delivery-cards')).body.cards).toEqual([])
    expect((await adm(s, 'GET', 'settings/relay')).body.repos[0]).toMatchObject({ testBranch: 'old-test', env: 'old-env', card: null })

    const c = await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: 1 }, s.bob) // bob 是接力设置里的 lead = 负责人
    expect(c.body).toMatchObject({ ok: true, rev: 1, retired: null })
    const got = await svcApi(s, 'deploy', 'GET', 'delivery-cards')
    expect(got.body.cards).toEqual([{ repo: REPO, rev: 1, content: card() }])
    const etag = got.headers.get('etag')!
    expect((await svcApi(s, 'deploy', 'GET', 'delivery-cards', undefined, { 'if-none-match': etag })).status).toBe(304)
    expect((await adm(s, 'GET', 'settings/relay')).body.repos[0]).toMatchObject({ testBranch: 'dev-test', env: 'acme-test', card: { rev: 1 } })
    const kinds = auditKinds(s.rig).map(e => e.kind)
    for (const k of ['card.draft', 'card.check', 'card.ready', 'card.confirm']) expect(kinds).toContain(k)
    // 通知：card.pending 进了事件流
    const ev = await s.rig.m.store.relayEvents.list(0, 50, ['card.pending'])
    expect(ev[0]?.body).toMatchObject({ repo: REPO, recipients: [{ person: 'bob' }] })

    // 第二版：etag 变；确认后上一版 retired
    const r2 = await draftReady(s, card({ test: { baseUrl: 'https://test2.example.com' } }))
    await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: r2 }, s.bob)
    expect((await svcApi(s, 'deploy', 'GET', 'delivery-cards', undefined, { 'if-none-match': etag })).status).toBe(200)
    const view = (await adm(s, 'GET', `delivery-cards/repo?repo=${encodeURIComponent(REPO)}`)).body
    expect(view.history.map((h: { rev: number; status: string }) => [h.rev, h.status])).toEqual([[2, 'active'], [1, 'retired']])
    expect(view.active.diff).toEqual([{ field: 'test.baseUrl', before: 'https://test.example.com', after: 'https://test2.example.com', highRisk: false }, { field: 'test.versionPath', before: '/version', after: null, highRisk: false }])
  })

  it('静态检查不过：整份拒收，附问题清单，不入库', async () => {
    const s = await setup()
    const r = await adm(s, 'POST', 'delivery-cards/drafts', { repo: REPO, content: card({ testBranch: 'main' }) })
    expect(r.status).toBe(400)
    expect(r.body).toMatchObject({ error: 'card_bad_content', problems: [{ id: 'S2', field: 'testBranch' }] })
    expect((await adm(s, 'GET', 'delivery-cards')).body.repos).toEqual([])
  })

  it('有挡路项没过 → failed，不能确认；重新校验后再过 → 能确认', async () => {
    const s = await setup()
    await adm(s, 'POST', 'delivery-cards/drafts', { repo: REPO, content: card() })
    await svcApi(s, 'merge', 'POST', 'delivery-card-checks', { repo: REPO, rev: 1, role: 'merge', items: [ok('M1')] })
    await svcApi(s, 'test', 'POST', 'delivery-card-checks', { repo: REPO, rev: 1, role: 'test', items: [ok('T1')] })
    const r = await svcApi(s, 'deploy', 'POST', 'delivery-card-checks', { repo: REPO, rev: 1, role: 'deploy', items: [no('D2', 'block', '流水线名字像正式环境'), ok('D8', 'info')] })
    expect(r.body.status).toBe('failed')
    const c = await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: 1 }, s.bob)
    expect(c.status).toBe(409)
    expect(c.body.error).toBe('card_not_ready')
    expect((await adm(s, 'POST', 'delivery-cards/recheck', { repo: REPO, rev: 1 })).body.status).toBe('checking')
    await passAll(s, 1)
    expect((await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: 1 }, s.bob)).body.ok).toBe(true)
  })

  it('某个服务超时没交（X1）：缺的检查记「未核对」，草稿 failed', async () => {
    const s = await setup()
    await adm(s, 'POST', 'delivery-cards/drafts', { repo: REPO, content: card() })
    await svcApi(s, 'merge', 'POST', 'delivery-card-checks', { repo: REPO, rev: 1, role: 'merge', items: [ok('M1')] })
    s.rig.clock.ms += 181_000
    await s.rig.m.deliveryCards.sweep()
    const v = (await adm(s, 'GET', `delivery-cards/rev?repo=${encodeURIComponent(REPO)}&rev=1`)).body
    expect(v.status).toBe('failed')
    expect(v.meta.checks.filter((c: { id: string }) => c.id === 'X1').map((c: { text: string }) => c.text.split(' ')[0])).toEqual(['relay-deploy', 'relay-test'])
  })

  it('并发：baseRev 过时的草稿被拒；同一个仓库新草稿让旧草稿 superseded；确认时生效版本变了 → 409', async () => {
    const s = await setup()
    const r1 = await draftReady(s)
    await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: r1 }, s.bob)
    // 两个人都在 r1 上起草：后一份让前一份 superseded
    const a = await adm(s, 'POST', 'delivery-cards/drafts', { repo: REPO, content: card({ note: 'A' }), baseRev: 1 })
    const b = await adm(s, 'POST', 'delivery-cards/drafts', { repo: REPO, content: card({ note: 'B' }), baseRev: 1 })
    expect([a.body.rev, b.body.rev]).toEqual([2, 3])
    expect((await adm(s, 'GET', `delivery-cards/rev?repo=${encodeURIComponent(REPO)}&rev=2`)).body.status).toBe('superseded')
    // baseRev 写错 = 冲突
    expect((await adm(s, 'POST', 'delivery-cards/drafts', { repo: REPO, content: card(), baseRev: 7 })).body.error).toBe('card_conflict')
    // r3 校验通过后，先有人回滚改了生效版本 → r3 的 baseRev 过时，确认被拒
    await passAll(s, 3)
    // 再造一个以前的版本才能回滚：直接确认 r3 前，用 rollback 需要 retired 版本，这里改用：确认 r3 后再起草 r4、确认、再回滚
    expect((await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: 3 }, s.bob)).body.ok).toBe(true)
    const r4 = await draftReady(s, card({ note: 'C' }))
    await adm(s, 'POST', 'delivery-cards/rollback', { repo: REPO, reason: '先回去' }, s.bob) // r4 草稿被作废（它的 baseRev 过时）
    expect((await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: r4 }, s.bob)).body.error).toBe('card_not_ready')
    // 同时确认两次：只有一次成功，只有一个生效版本
    const r6 = await draftReady(s, card({ note: 'D' }))
    const both = await Promise.all([adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: r6 }, s.bob), adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: r6 }, s.bob)])
    expect(both.map(r => r.status).sort()).toEqual([200, 409])
    expect((await s.rig.m.store.deliveryCards.listByStatus(['active'])).length).toBe(1)
  })
})

describe('交付卡：谁能做什么', () => {
  it('负责人以外的管理员确认 = 代确认：理由至少 5 个字，审计记替谁确认', async () => {
    const s = await setup()
    await draftReady(s)
    const r = await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: 1, reason: '好' })
    expect(r.status).toBe(400)
    expect(r.body.error).toBe('reason_required')
    expect((await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: 1, reason: '负责人在钉钉里说可以' })).body.ok).toBe(true)
    expect(auditKinds(s.rig).find(e => e.kind === 'card.confirm')).toMatchObject({ by: 'alice', onBehalfOf: 'bob' })
  })

  it('负责人看「当前生效版本」：草稿里把自己写成 owner 绕不过代确认；生效后 owner 才算数；改 owner 是高风险改动；owner 要是已有的人', async () => {
    const s = await setup()
    await s.rig.m.store.people.insert({ id: 'alice', displayName: 'alice', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' })
    await s.rig.m.store.people.insert({ id: 'bob', displayName: 'bob', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' })
    expect((await adm(s, 'POST', 'delivery-cards/drafts', { repo: REPO, content: card({ owner: 'nobody' }) })).body.problems[0]).toMatchObject({ field: 'owner' })
    const r1 = await draftReady(s, card({ owner: 'alice' }))
    // 接力设置的 lead 是 bob：alice 在草稿里写自己是 owner，确认时照样算代确认
    expect((await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: r1 })).body.error).toBe('reason_required')
    expect((await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: r1, reason: '负责人在钉钉里说可以' })).body.ok).toBe(true)
    expect((await adm(s, 'GET', `delivery-cards/repo?repo=${encodeURIComponent(REPO)}`)).body.owner).toBe('alice')
    // 生效后 alice 是负责人：她确认下一版算本人确认；bob 反而要写理由
    const r3 = await draftReady(s, card({ owner: 'alice', note: '改备注' }))
    expect((await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: r3 }, s.bob)).body.error).toBe('reason_required')
    expect((await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: r3 })).body.ok).toBe(true)
    // 把 owner 换成 bob：高风险改动，要现在的负责人 alice 确认（bob 自己确认 = 代确认）
    const r4 = (await adm(s, 'POST', 'delivery-cards/drafts', { repo: REPO, content: card({ owner: 'bob' }) })).body.rev
    await passAll(s, r4)
    expect((await adm(s, 'GET', `delivery-cards/rev?repo=${encodeURIComponent(REPO)}&rev=${r4}`)).body.meta.checks.find((c: { id: string }) => c.id === 'S7').text).toContain('owner：alice → bob')
    expect((await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: r4 }, s.bob)).body.error).toBe('reason_required')
  })

  it('服务令牌：没有 merge / deploy / test 角色读不了；只能交自己角色的结果；只能交 checking 的；交一次之后再交是重放，不改结果', async () => {
    const s = await setup()
    expect((await svcApi(s, 'other', 'GET', 'delivery-cards')).status).toBe(403)
    await adm(s, 'POST', 'delivery-cards/drafts', { repo: REPO, content: card() })
    expect((await svcApi(s, 'merge', 'GET', 'delivery-card-checks?role=deploy')).status).toBe(403)
    expect((await svcApi(s, 'merge', 'POST', 'delivery-card-checks', { repo: REPO, rev: 1, role: 'deploy', items: [ok('D1')] })).status).toBe(403)
    expect((await svcApi(s, 'merge', 'POST', 'delivery-card-checks', { repo: REPO, rev: 1, role: 'merge', items: [ok('M1')] })).status).toBe(200)
    expect((await svcApi(s, 'merge', 'POST', 'delivery-card-checks', { repo: REPO, rev: 1, role: 'merge', items: [no('M1')] })).body).toMatchObject({ replayed: true })
    // 交结果只能带校验项，带不进卡的内容
    expect((await svcApi(s, 'deploy', 'POST', 'delivery-card-checks', { repo: REPO, rev: 1, role: 'deploy', items: [{ ...ok('D1'), content: { testBranch: 'x' } }] })).status).toBe(400)
    await svcApi(s, 'deploy', 'POST', 'delivery-card-checks', { repo: REPO, rev: 1, role: 'deploy', items: [ok('D1'), ok('D8', 'info')] })
    await svcApi(s, 'test', 'POST', 'delivery-card-checks', { repo: REPO, rev: 1, role: 'test', items: [ok('T1')] })
    expect((await svcApi(s, 'test', 'POST', 'delivery-card-checks', { repo: REPO, rev: 1, role: 'test', items: [ok('T1')] })).status).toBe(409) // 已经 ready，不在等结果
    // 服务令牌进不了后台
    expect((await api(s.rig, 'POST', '/admin/v1/delivery-cards/confirm', { token: s.svc.deploy, body: { repo: REPO, rev: 1 } })).status).toBe(401)
    expect((await s.rig.m.store.deliveryCards.get(REPO, 1))!.content).toEqual(card())
  })

  it('有卡的仓库：后台 PATCH 接力设置改测试分支 / 环境 → 409 card_managed；改别的项不会把卡上的值写进管理员覆盖（卡停用后不残留）', async () => {
    const s = await setup()
    await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: await draftReady(s) }, s.bob)
    for (const settings of [{ testBranch: 'x-test' }, { env: 'x-env' }]) {
      const r = await adm(s, 'PATCH', 'settings/relay', { repo: REPO, settings })
      expect(r.status).toBe(409)
      expect(r.body.error).toBe('card_managed')
    }
    expect((await adm(s, 'PATCH', 'settings/relay', { repo: REPO, settings: { gates: { deploy: 'human' } } })).body.ok).toBe(true)
    const stored = (await s.rig.m.store.systemSettings.get('relay.repos'))!.value as Record<string, { testBranch: string; env: string; gates: { deploy: string } }>
    expect(stored[REPO]).toMatchObject({ testBranch: 'old-test', env: 'old-env', gates: { deploy: 'human' } })
    // 页面上看到的仍是卡上的值
    expect((await adm(s, 'GET', 'settings/relay')).body.repos[0]).toMatchObject({ testBranch: 'dev-test', env: 'acme-test', card: { rev: 1 } })
  })

  it('驳回要理由；驳回后不能确认', async () => {
    const s = await setup()
    await draftReady(s)
    expect((await adm(s, 'POST', 'delivery-cards/reject', { repo: REPO, rev: 1 })).body.error).toBe('reason_required')
    expect((await adm(s, 'POST', 'delivery-cards/reject', { repo: REPO, rev: 1, reason: '流水线不对' })).body.ok).toBe(true)
    expect((await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: 1 }, s.bob)).body.error).toBe('card_not_ready')
  })
})

describe('交付卡：新流水线要人逐个确认（方案 §5.3.1，禁用清单没填也生效）', () => {
  it('D8 说不在主机已知清单里：光点确认被拒；敲错编号被拒；敲对了才生效，服务读到 pipelineAck；同一条流水线的下一版不用再敲', async () => {
    const s = await setup()
    await draftReady(s, card(), false)
    const view = (await adm(s, 'GET', `delivery-cards/rev?repo=${encodeURIComponent(REPO)}&rev=1`)).body
    expect(view.needsPipelineAck).toBe(true)
    expect((await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: 1 }, s.bob)).body.error).toBe('pipeline_ack_required')
    expect((await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: 1, ackPipelineId: '123457' }, s.bob)).body.error).toBe('pipeline_ack_required')
    expect((await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: 1, ackPipelineId: '123456' }, s.bob)).body.ok).toBe(true)
    const got = (await svcApi(s, 'deploy', 'GET', 'delivery-cards')).body.cards[0]
    expect(got.pipelineAck).toMatchObject({ pipelineId: '123456', by: 'bob' })
    expect(auditKinds(s.rig).map(e => e.kind)).toContain('card.pipeline_ack')
    // 下一版还是 123456：沿用逐个确认
    const r2 = await draftReady(s, card({ note: '改备注' }), false)
    expect((await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: r2 }, s.bob)).body.ok).toBe(true)
    expect((await svcApi(s, 'deploy', 'GET', 'delivery-cards')).body.cards[0].pipelineAck.pipelineId).toBe('123456')
    // 换成 123457：要重新敲；高风险改动（S7）标出来
    const r3 = (await adm(s, 'POST', 'delivery-cards/drafts', { repo: REPO, content: card({ deploy: { kind: 'flow', pipelineId: '123457' } }) })).body.rev
    await passAll(s, r3, false)
    const v3 = (await adm(s, 'GET', `delivery-cards/rev?repo=${encodeURIComponent(REPO)}&rev=${r3}`)).body
    expect(v3.meta.checks.find((c: { id: string }) => c.id === 'S7').text).toContain('deploy.pipelineId：123456 → 123457')
    expect(v3.diff.find((d: { field: string }) => d.field === 'deploy.pipelineId').highRisk).toBe(true)
    expect((await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: r3 }, s.bob)).body.error).toBe('pipeline_ack_required')
  })

  it('改 Codeup 仓库 ID：算高风险改动（S7）', async () => {
    const s = await setup()
    await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: await draftReady(s, card({ codeup: { repositoryId: '1001', projectId: 2001 } })) }, s.bob)
    const r2 = (await adm(s, 'POST', 'delivery-cards/drafts', { repo: REPO, content: card({ codeup: { repositoryId: '4242', projectId: 777 } }) })).body.rev
    const v = (await adm(s, 'GET', `delivery-cards/rev?repo=${encodeURIComponent(REPO)}&rev=${r2}`)).body
    expect(v.meta.checks.find((c: { id: string }) => c.id === 'S7').text).toMatch(/codeup\.projectId.*codeup\.repositoryId|codeup\.repositoryId.*codeup\.projectId/)
    expect(v.diff.filter((d: { highRisk: boolean }) => d.highRisk).map((d: { field: string }) => d.field)).toEqual(['codeup.projectId', 'codeup.repositoryId'])
  })

  it('D8 说在主机已知清单里：不用敲', async () => {
    const s = await setup()
    await draftReady(s)
    expect((await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: 1 }, s.bob)).body.ok).toBe(true)
  })
})

describe('交付卡：回滚', () => {
  it('一键回到上一版：复制成新版本直接生效（带上旧版的逐个确认），然后补做校验；补校验没过只标红、发紧急通知', async () => {
    const s = await setup()
    await draftReady(s, card(), false)
    await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: 1, ackPipelineId: '123456' }, s.bob)
    const r2 = await draftReady(s, card({ env: 'acme-test2' }))
    await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: r2 }, s.bob)
    expect((await adm(s, 'POST', 'delivery-cards/rollback', { repo: REPO }, s.bob)).body.error).toBe('reason_required')
    const rb = await adm(s, 'POST', 'delivery-cards/rollback', { repo: REPO, reason: '新环境不通' }, s.bob)
    expect(rb.body).toMatchObject({ ok: true, rev: 3, from: 1 })
    const cards = (await svcApi(s, 'deploy', 'GET', 'delivery-cards')).body.cards
    expect(cards).toEqual([{ repo: REPO, rev: 3, content: card(), pipelineAck: expect.objectContaining({ pipelineId: '123456' }) }])
    expect((await svcApi(s, 'deploy', 'GET', 'delivery-card-checks?role=deploy')).body.jobs.map((j: { rev: number }) => j.rev)).toEqual([3])
    await svcApi(s, 'merge', 'POST', 'delivery-card-checks', { repo: REPO, rev: 3, role: 'merge', items: [ok('M1')] })
    await svcApi(s, 'test', 'POST', 'delivery-card-checks', { repo: REPO, rev: 3, role: 'test', items: [no('T1', 'block', '测试地址打不开')] })
    expect((await svcApi(s, 'deploy', 'POST', 'delivery-card-checks', { repo: REPO, rev: 3, role: 'deploy', items: [ok('D1')] })).body.status).toBe('active')
    const v = (await adm(s, 'GET', `delivery-cards/repo?repo=${encodeURIComponent(REPO)}`)).body
    expect(v.active).toMatchObject({ rev: 3, meta: { postCheckFailed: true, via: 'rollback', rolledBackFrom: 1 } })
    expect((await s.rig.m.store.relayEvents.list(0, 50, ['card.post_check_failed']))[0]).toMatchObject({ urgency: 'urgent' })
    expect(auditKinds(s.rig).map(e => e.kind)).toContain('card.rollback')
  })

  it('回滚时把没走完的草稿作废，并写 card.superseded 审计', async () => {
    const s = await setup()
    await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: await draftReady(s) }, s.bob)
    await adm(s, 'POST', 'delivery-cards/confirm', { repo: REPO, rev: await draftReady(s, card({ note: 'B' })) }, s.bob)
    const open = (await adm(s, 'POST', 'delivery-cards/drafts', { repo: REPO, content: card({ note: 'C' }) })).body.rev
    await adm(s, 'POST', 'delivery-cards/rollback', { repo: REPO, reason: '先回去' }, s.bob)
    expect((await s.rig.m.store.deliveryCards.get(REPO, open))!.status).toBe('superseded')
    expect(auditKinds(s.rig).find(e => e.kind === 'card.superseded' && e.rev === open)).toMatchObject({ via: 'rollback' })
  })
})

describe('交付卡：导入', () => {
  it('批量导入：合格的建草稿，不合格的逐个报问题', async () => {
    const s = await setup()
    const r = await adm(s, 'POST', 'delivery-cards/import', { cards: [card(), card({ repo: 'acme/shop-web', testBranch: 'master' })] })
    expect(r.body.results).toEqual([{ repo: REPO, ok: true, rev: 1 }, expect.objectContaining({ repo: 'acme/shop-web', ok: false, problems: [expect.objectContaining({ id: 'S2' })] })])
  })
})

describe('交付卡：交付助手（MCP，第二期）', () => {
  const human = 'acme/demo-app 测试分支 dev-test，环境叫 acme-test，流水线用 123456，测试地址 https://test.example.com，部署完看 https://test.example.com/version'
  const sources = { testBranch: '测试分支 dev-test', env: '环境叫 acme-test', 'deploy.pipelineId': '流水线用 123456', 'test.baseUrl': '测试地址 https://test.example.com', 'verify.url': '部署完看 https://test.example.com/version', 'test.versionPath': 'https://test.example.com/version' }

  async function withBots(mcp = true) {
    const s = await setup({ deliveryCards: { mcp } })
    const b = await bots(s.rig, [['helper-bot', 'dev', 'hosted', 'alice'], ['outside-bot', 'dev', 'external', 'bob']])
    return { ...s, b }
  }

  it('没打开：没有交付卡工具', async () => {
    const s = await withBots(false)
    expect((await s.b['helper-bot']!.client.listTools()).tools.map(t => t.name)).not.toContain('delivery_card_draft')
  })

  it('打开：hosted 有三个工具，external 没有（直接调用被拒）；任何等级都没有确认 / 回滚工具；MCP 说明里下发提示', async () => {
    const s = await withBots()
    const names = (await s.b['helper-bot']!.client.listTools()).tools.map(t => t.name)
    expect(names).toEqual(expect.arrayContaining(['delivery_card_guide', 'delivery_card_get', 'delivery_card_draft']))
    expect(names.filter(n => /card_(confirm|rollback|reject)/.test(n))).toEqual([])
    expect(s.b['helper-bot']!.client.getInstructions()).toContain('delivery_card_guide')
    expect((await s.b['outside-bot']!.client.listTools()).tools.map(t => t.name).filter(n => n.startsWith('delivery_card'))).toEqual([])
    expect((await s.b['outside-bot']!.call('delivery_card_draft', { repo: REPO, content: card(), instructor: 'alice', humanText: human, sources })).isError).toBe(true)
    expect((await s.b['helper-bot']!.call('delivery_card_guide')).data.guide).toContain('ASK_HUMAN')
  })

  it('关键字段没附原话 / 原话找不到 / 值不在原话里 / 没问过要不要核对版本：ASK_HUMAN，草稿不提交', async () => {
    const s = await withBots()
    const call = (over: Record<string, unknown>) => s.b['helper-bot']!.call('delivery_card_draft', { repo: REPO, content: card(), instructor: 'alice', humanText: human, sources, ...over })
    const noSource = await call({ sources: { ...sources, env: undefined } })
    expect(noSource.data).toMatchObject({ error: 'ASK_HUMAN', questions: [expect.objectContaining({ field: 'env' })] })
    expect((await call({ sources: { ...sources, env: '环境叫 acme-prod-x' } })).data.questions[0].field).toBe('env')
    expect((await call({ content: card({ env: 'acme-test9' }) })).data.questions[0].question).toContain('可能理解错了')
    expect((await call({ content: card({ owner: 'alice' }) })).data.questions[0].field).toBe('owner') // 负责人也要人说过，bot 不能自己填
    const { verify: _v, ...noVerify } = card()
    const { 'verify.url': _u, ...noVerifySources } = sources
    expect((await call({ content: noVerify, sources: noVerifySources })).data.questions[0].field).toBe('verify')
    expect((await s.rig.m.store.deliveryCards.repos())).toEqual([])
  })

  it('都对得上：建出草稿（via mcp，记作者、指示人、原话），之后 delivery_card_get 看得到校验结果；bot 交的草稿照样要人确认', async () => {
    const s = await withBots()
    const r = await s.b['helper-bot']!.call('delivery_card_draft', { repo: REPO, content: card(), instructor: 'alice', humanText: human, sources })
    expect(r.data).toMatchObject({ repo: REPO, rev: 1, status: 'checking' })
    const row = await s.rig.m.store.deliveryCards.get(REPO, 1)
    expect(row!.meta).toMatchObject({ via: 'mcp', author: { kind: 'bot', id: 'helper-bot' }, instructor: 'alice', sources: { testBranch: '测试分支 dev-test' } })
    await passAll(s, 1)
    expect((await s.b['helper-bot']!.call('delivery_card_get', { repo: REPO })).data).toMatchObject({ active: null, draft: { rev: 1, status: 'ready' } })
    expect((await svcApi(s, 'deploy', 'GET', 'delivery-cards')).body.cards).toEqual([])
  })

  it('instructor 不是已有的人：拒绝', async () => {
    const s = await withBots()
    expect((await s.b['helper-bot']!.call('delivery_card_draft', { repo: REPO, content: card(), instructor: 'nobody', humanText: human, sources })).isError).toBe(true)
  })
})
