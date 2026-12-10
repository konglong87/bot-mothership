import { describe, expect, it } from 'vitest'
import { autoRoute, routeAfterPut } from '../../src/collab/collab.ts'
import { decideGate, relayFacts, relaySweep } from '../../src/collab/relay.ts'
import { bot, makeCollab, person } from './helpers.ts'
import { MERGED, REPO, SHA1, SHA2, SHA3, approveGate, driveToTest, handoffsOf, open, putDeploy, putMerge, putMr, putReview, putTest, rig, step, svc } from './relay-helpers.ts'

const A = 'REQ-R001'
const B = 'REQ-R002'

const statesOf = async (c: Parameters<typeof handoffsOf>[0], wi: string) => (await handoffsOf(c, wi)).map(h => `${h.relay?.step ?? '-'}:${h.assignee.kind}:${h.state}`)

describe('场景 A：顺向一次通过', () => {
  it('mr → 审核 → 合并关卡（等人）→ 合并 → 部署（自动）→ 测试 → 通过：通知负责人并结束', async () => {
    const { c, notes } = rig()
    // 1 开发交 mr → 派审核
    const mr = await putMr(c, A, SHA1)
    expect(mr.route).toMatchObject({ result: 'created', step: 'review' })
    expect(await open(c, A, 'review')).toMatchObject({ assignee: { kind: 'bot', id: 'review-bot', role: 'review' }, state: 'routed', relay: { step: 'review', repo: REPO, sha: SHA1, mr: '!204' } })
    // 2 审核通过 → 合并关卡停下等人确认
    const rv = await putReview(c, A, SHA1, 'pass')
    expect(rv.route).toMatchObject({ result: 'gate', gateId: `GT-${A}-1` })
    const gate = await c.relay.gates.get(`GT-${A}-1`)
    expect(gate).toMatchObject({ kind: 'merge', state: 'pending', auto: false, sha: SHA1, repo: REPO, reviewRef: `${A}/review@v1` })
    expect(await open(c, A, 'merge')).toBeUndefined() // 关卡没过，不开合并交接
    expect(notes.at(-1)).toMatchObject({ person: 'alice', workItem: A })
    expect(notes.at(-1)!.text).toContain(`GT-${A}-1`)
    expect((await open(c, A, 'review')) ?? null).toBeNull() // 审核交接已结案
    // 3 负责人确认关卡 → 合并交接派给服务
    const approved = await approveGate(c, `GT-${A}-1`)
    expect(approved.gate).toMatchObject({ state: 'confirmed', decidedBy: 'alice' })
    const mergeHo = (await open(c, A, 'merge'))!
    expect(mergeHo).toMatchObject({ assignee: { kind: 'service', id: 'role:merge', role: 'merge' }, state: 'routed', relay: { testBranch: 'dev-test', env: 'test' } })
    expect(mergeHo.artifactRefs).toEqual([`${A}/mr@v1`, `${A}/review@v1`])
    // 4 合并 bot 领取、交 merge → 部署关卡默认 auto，直接开部署
    const claimed = await c.handoffs.claim(svc('merge-bot'), mergeHo.id, ['merge'])
    expect(claimed).toMatchObject({ state: 'in_progress', assignee: { kind: 'service', id: 'merge-bot' } })
    const mg = await putMerge(c, A, SHA1, 'merged', { reviewRef: `${A}/review@v1` })
    expect(mg.route).toMatchObject({ result: 'created', step: 'deploy', gateId: `GT-${A}-2` })
    expect(await c.relay.gates.get(`GT-${A}-2`)).toMatchObject({ kind: 'deploy', state: 'confirmed', auto: true, decidedBy: 'auto', mergedSha: MERGED })
    expect((await c.handoffs.get(mergeHo.id)).state).toBe('done')
    // 5 部署 → 测试
    const dh = (await open(c, A, 'deploy'))!
    expect(dh).toMatchObject({ assignee: { kind: 'service', role: 'deploy' }, state: 'routed' })
    await c.handoffs.claim(svc('deploy-bot'), dh.id, ['deploy'])
    const dp = await putDeploy(c, A, SHA1, 'ok')
    expect(dp.route).toMatchObject({ result: 'created', step: 'test' })
    expect((await c.handoffs.get(dh.id)).state).toBe('done')
    // 6 测试通过 → 通知负责人，结束
    const tt = await putTest(c, A, SHA1, 'pass', '保存后库存数值正确')
    expect(tt.route).toMatchObject({ result: 'ended', step: 'test' })
    expect(notes.at(-1)).toMatchObject({ person: 'alice', workItem: A })
    expect(notes.at(-1)!.text).toContain('测试环境已验收')
    expect(await statesOf(c, A)).toEqual(['review:bot:done', 'merge:service:done', 'deploy:service:done', 'test:service:done'])
    const facts = await relayFacts(c, A)
    expect(facts?.endedAt).toBeTruthy()
    expect(facts?.gates.map(g => g.state)).toEqual(['confirmed', 'confirmed'])
    // 审计里有每一步
    const kinds = (await c.audit.read()).map(e => e.kind)
    for (const k of ['relay.gate.open', 'relay.gate.approve', 'relay.done', 'relay.route']) expect(kinds).toContain(k)
  })

  it('负责人：配置的 owners → 确认需求的人 → defaultPerson', async () => {
    const { c, notes } = rig({ owners: {} })
    const req = await c.store.put(bot('requirement-bot'), { project: 'proj', workItem: A, type: 'requirement', content: '# 需求' })
    await c.store.confirm(person('carol'), `${A}/requirement@v${req.version}`)
    await putMr(c, A, SHA1)
    await putReview(c, A, SHA1, 'pass')
    expect(notes.at(-1)!.person).toBe('carol')
    const other = rig({ owners: {} })
    await putMr(other.c, B, SHA1)
    await putReview(other.c, B, SHA1, 'pass')
    expect(other.notes.at(-1)!.person).toBe('lead') // makeConfig 的 defaultPerson
  })
})

describe('场景 B：审核打回 → 返工 → 顺向', () => {
  it('审核要修改 → 退回原开发；新 mr 来了旧审核作废，从审核重新走', async () => {
    const { c } = rig()
    await putMr(c, A, SHA1)
    const rv1 = await putReview(c, A, SHA1, 'changes', '边界没处理')
    expect(rv1.route).toMatchObject({ result: 'created', step: 'dev' })
    const dev = (await open(c, A, 'dev'))!
    expect(dev).toMatchObject({ assignee: { kind: 'bot', id: 'wish-dev', role: 'dev' }, state: 'routed', round: 2 })
    expect(dev.artifactRefs).toEqual([`${A}/mr@v1`, `${A}/review@v1`])
    // 返工，新提交
    const mr2 = await putMr(c, A, SHA2)
    expect(mr2.route).toMatchObject({ result: 'created', step: 'review' })
    expect((await c.handoffs.get(dev.id)).state).toBe('done') // 返工交接结案
    const rv1Now = await c.store.find(A, 'review', { version: 1 })
    expect(rv1Now).toMatchObject({ status: 'superseded', supersededByRef: `${A}/mr@v2` })
    const r2 = await open(c, A, 'review')
    expect(r2).toMatchObject({ relay: { sha: SHA2 }, round: 2 })
    const rv2 = await putReview(c, A, SHA2, 'pass')
    expect(rv2.route).toMatchObject({ result: 'gate' })
    expect((await c.relay.gates.get(rv2.route!.gateId!)).sha).toBe(SHA2)
  })

  it('同一个提交重复交 mr：不重复开审核', async () => {
    const { c } = rig()
    await putMr(c, A, SHA1)
    const again = await putMr(c, A, SHA1)
    expect(again.route).toMatchObject({ result: 'skipped', step: 'review' })
    expect(await step(c, A, 'review')).toHaveLength(1)
  })

  it('审核轮数：默认等于 maxReviewRounds，第 3 次仍要修改转人；rounds.review 可单独设', async () => {
    const { c, notes } = rig()
    await putMr(c, A, SHA1)
    expect((await putReview(c, A, SHA1, 'changes', '一')).route!.step).toBe('dev')
    await putMr(c, A, SHA2)
    expect((await putReview(c, A, SHA2, 'changes', '二')).route!.step).toBe('dev')
    await putMr(c, A, SHA3)
    const third = await putReview(c, A, SHA3, 'changes', '三')
    expect(third.route).toMatchObject({ result: 'human', step: 'review' })
    expect(third.route!.reason).toContain('上限 3 轮')
    expect(await open(c, A, 'dev')).toBeUndefined()
    expect((await open(c, A, 'review'))).toMatchObject({ assignee: { kind: 'person', id: 'alice' } })
    expect(notes.at(-1)!.text).toContain('第 1 轮')
    // 只设 rounds.review = 1：第一次就转人
    const r = rig({}, { rounds: { review: 1 } })
    await putMr(r.c, B, SHA1)
    expect((await putReview(r.c, B, SHA1, 'changes')).route).toMatchObject({ result: 'human' })
  })

  it('审核认为要人看 → 转人，不退回开发', async () => {
    const { c } = rig()
    await putMr(c, A, SHA1)
    expect((await putReview(c, A, SHA1, 'human', '涉及权限')).route).toMatchObject({ result: 'human', step: 'review' })
    expect(await open(c, A, 'dev')).toBeUndefined()
  })
})

describe('场景 C：测试打回 → 返工 → 顺向', () => {
  it('打回带测试产物引用；新提交后审核、合并、部署、测试结论和关卡全部作废，重新走到底', async () => {
    const { c, notes } = rig()
    await driveToTest(c, A, SHA1)
    const t1 = await putTest(c, A, SHA1, 'fail', '保存后库存数值仍显示旧值')
    expect(t1.route).toMatchObject({ result: 'created', step: 'dev' })
    const dev = (await open(c, A, 'dev'))!
    expect(dev.assignee).toMatchObject({ kind: 'bot', id: 'wish-dev' })
    expect(dev.artifactRefs).toContain(`${A}/test@v1`) // 打回带测试产物（里面有步骤和截图）
    expect(JSON.parse(await c.store.content(await c.store.find(A, 'test', { version: 1 }))).steps[0]).toMatchObject({ name: expect.stringContaining('点保存'), ok: false, screenshot: 'shot-1.png' })
    // 新提交
    const mr2 = await putMr(c, A, SHA2)
    expect(mr2.route).toMatchObject({ step: 'review' })
    for (const t of ['review', 'merge', 'deploy', 'test'] as const) expect(await c.store.find(A, t, { version: 1 }), t).toMatchObject({ status: 'superseded', supersededByRef: `${A}/mr@v2` })
    expect((await c.relay.gates.listIn('proj', A)).map(g => `${g.kind}:${g.state}`)).toEqual(['merge:confirmed', 'deploy:confirmed']) // 已经通过的关卡不改
    expect((await relayFacts(c, A))?.endedAt).toBeNull()
    // 重新顺向走到底
    await putReview(c, A, SHA2, 'pass').then(r => approveGate(c, r.route!.gateId!))
    await putMerge(c, A, SHA2, 'merged')
    await putDeploy(c, A, SHA2, 'ok')
    const t2 = await putTest(c, A, SHA2, 'pass', '修好了')
    expect(t2.route).toMatchObject({ result: 'ended' })
    expect((await relayFacts(c, A))?.endedAt).toBeTruthy()
    expect(notes.at(-1)!.text).toContain('测试环境已验收')
  })

  it('开发方是服务（自动修复）：打回派给它本人，走服务通道', async () => {
    const { c } = rig()
    await driveToTest(c, A, SHA1, { author: svc('auto-fix') })
    await putTest(c, A, SHA1, 'fail', '页面报错')
    const dev = (await open(c, A, 'dev'))!
    expect(dev.assignee).toEqual({ kind: 'service', id: 'auto-fix', role: 'dev' })
    expect((await c.handoffs.listForService('auto-fix', ['dev'], { role: 'dev', state: 'routed' })).map(h => h.id)).toEqual([dev.id])
    expect(await c.handoffs.listForService('other', ['dev'], { role: 'dev' })).toEqual([]) // 派给具体服务的，别的服务看不到
    expect((await c.handoffs.claim(svc('auto-fix'), dev.id, ['dev'])).state).toBe('in_progress')
    expect((await putMr(c, A, SHA2, svc('auto-fix'))).route).toMatchObject({ step: 'review' })
    expect((await c.handoffs.get(dev.id)).state).toBe('done')
  })

  it('测试 pass 但标了 suspectUnrelated 仍算通过；fail / human 都退回开发（轮数照算）', async () => {
    const a = rig()
    await driveToTest(a.c, A, SHA1)
    expect((await putTest(a.c, A, SHA1, 'pass', '过', { suspectUnrelated: true })).route).toMatchObject({ result: 'ended' })
    const b = rig()
    await driveToTest(b.c, B, SHA1)
    expect((await putTest(b.c, B, SHA1, 'human', '页面改版了，不确定', { suspectUnrelated: true })).route).toMatchObject({ result: 'created', step: 'dev' })
  })
})

describe('场景 D：测试连续不过 → 转人', () => {
  const failRound = async (r: ReturnType<typeof rig>, wi: string, sha: string, summary: string) => {
    await driveToTest(r.c, wi, sha)
    return putTest(r.c, wi, sha, 'fail', summary)
  }

  it('默认 3 轮：第 1、2 轮退回开发，第 3 轮停止自动循环，负责人收到每一轮的原因', async () => {
    const r = rig()
    expect((await failRound(r, A, SHA1, '第一轮：保存无效')).route).toMatchObject({ step: 'dev' })
    expect((await failRound(r, A, SHA2, '第二轮：保存后刷新丢失')).route).toMatchObject({ step: 'dev' })
    const third = await failRound(r, A, SHA3, '第三轮：保存报 500')
    expect(third.route).toMatchObject({ result: 'human', step: 'test' })
    expect(third.route!.reason).toContain('3 轮')
    expect(await open(r.c, A, 'dev')).toBeUndefined()
    const human = (await open(r.c, A, 'test'))!
    expect(human.assignee).toMatchObject({ kind: 'person', id: 'alice' })
    const text = r.notes.at(-1)!.text
    for (const s of ['第一轮：保存无效', '第二轮：保存后刷新丢失', '第三轮：保存报 500']) expect(text).toContain(s)
    expect(text).toContain('点保存')
  })

  it('轮数改成 2 再跑：第 2 轮就转人', async () => {
    const r = rig({}, { rounds: { test: 2 } })
    expect((await failRound(r, A, SHA1, '一')).route).toMatchObject({ step: 'dev' })
    expect((await failRound(r, A, SHA2, '二')).route).toMatchObject({ result: 'human', step: 'test' })
    expect(r.notes.at(-1)!.text).toContain('上限 2 轮')
  })

  it('轮数在后台改了马上生效（同一个工作项中途改）', async () => {
    const r = rig()
    expect((await failRound(r, A, SHA1, '一')).route).toMatchObject({ step: 'dev' })
    r.c.relay.settings = async () => ({ [REPO]: { enabled: true, testBranch: 'dev-test', env: 'test', gates: { merge: 'human', deploy: 'auto' }, rounds: { test: 2 } } })
    expect((await failRound(r, A, SHA2, '二')).route).toMatchObject({ result: 'human' })
  })
})

describe('场景 E：返工期间有人拿旧结论想合并', () => {
  it('新提交作废了旧关卡：确认被拒（STALE_SHA）；旧提交的 review / merge 也交不进来', async () => {
    const { c } = rig()
    await putMr(c, A, SHA1)
    const rv = await putReview(c, A, SHA1, 'pass')
    const gateId = rv.route!.gateId!
    await putMr(c, A, SHA2) // 开发又推了新提交
    expect((await c.relay.gates.get(gateId)).state).toBe('superseded')
    await expect(approveGate(c, gateId)).rejects.toMatchObject({ code: 'STALE_SHA' })
    expect(await open(c, A, 'merge')).toBeUndefined()
    // 合并 bot 拿着旧审核结论想合并：被拒
    await expect(putMerge(c, A, SHA1, 'merged', { reviewRef: `${A}/review@v1` })).rejects.toMatchObject({ code: 'STALE_SHA' })
    // 审核 bot 迟到的旧提交结论也被拒
    await expect(putReview(c, A, SHA1, 'pass')).rejects.toMatchObject({ code: 'STALE_SHA' })
    expect(await c.store.list({ workItem: A, type: 'merge' })).toEqual([])
  })

  it('新提交已经到了，新审核还没出来：想拿新提交合并也不行（没有审核通过、没有关卡）', async () => {
    const { c } = rig()
    await putMr(c, A, SHA1)
    await putReview(c, A, SHA1, 'pass')
    await putMr(c, A, SHA2)
    await expect(putMerge(c, A, SHA2, 'merged')).rejects.toMatchObject({ code: 'STALE_SHA' }) // 没有针对 SHA2 的审核
    await putReview(c, A, SHA2, 'pass') // 关卡还没确认
    await expect(putMerge(c, A, SHA2, 'merged')).rejects.toMatchObject({ code: 'NO_GATE' })
  })

  it('reviewRef 指向已作废的审核：被拒', async () => {
    const { c } = rig()
    await putMr(c, A, SHA1)
    const rv = await putReview(c, A, SHA1, 'pass')
    await approveGate(c, rv.route!.gateId!)
    await putMr(c, A, SHA2)
    const rv2 = await putReview(c, A, SHA2, 'pass')
    await approveGate(c, rv2.route!.gateId!)
    await expect(putMerge(c, A, SHA2, 'merged', { reviewRef: `${A}/review@v1` })).rejects.toMatchObject({ code: 'STALE_SHA' })
    await expect(putMerge(c, A, SHA2, 'merged', { reviewRef: `${A}/review@v9` })).rejects.toMatchObject({ code: 'NO_REVIEW' })
    expect((await putMerge(c, A, SHA2, 'merged', { reviewRef: `${A}/review@v2` })).route).toMatchObject({ step: 'deploy' })
  })

  it('旧提交的部署、测试在新提交之后到：拒绝；旧提交的交接被取消', async () => {
    const { c } = rig()
    await driveToTest(c, A, SHA1)
    const testHo = (await open(c, A, 'test'))!
    await putMr(c, A, SHA2)
    expect((await c.handoffs.get(testHo.id)).state).toBe('cancelled')
    await expect(putTest(c, A, SHA1, 'pass')).rejects.toMatchObject({ code: 'STALE_SHA' })
    await expect(putDeploy(c, A, SHA1, 'ok')).rejects.toMatchObject({ code: 'STALE_SHA' })
  })

  it('只有人能确认关卡；bot 和服务不行', async () => {
    const { c } = rig()
    await putMr(c, A, SHA1)
    const rv = await putReview(c, A, SHA1, 'pass')
    await expect(decideGate(c, bot('review-bot'), rv.route!.gateId!, 'approve')).rejects.toMatchObject({ code: 'GATE_DENIED' })
    await expect(decideGate(c, svc('merge-bot'), rv.route!.gateId!, 'approve')).rejects.toMatchObject({ code: 'GATE_DENIED' })
    expect((await c.relay.gates.get(rv.route!.gateId!)).state).toBe('pending')
  })
})

describe('场景 F：两个工作项同时到部署', () => {
  it('测试环境排队，一次部署一个；前一个测试结束后自动放行后一个', async () => {
    const { c } = rig()
    // A 先走到部署
    await putMr(c, A, SHA1)
    await putReview(c, A, SHA1, 'pass').then(r => approveGate(c, r.route!.gateId!))
    // B 也走到合并完成
    await putMr(c, B, SHA1)
    await putReview(c, B, SHA1, 'pass').then(r => approveGate(c, r.route!.gateId!))
    const mgA = await putMerge(c, A, SHA1, 'merged')
    expect(mgA.route).toMatchObject({ result: 'created', step: 'deploy' })
    const mgB = await putMerge(c, B, SHA1, 'merged')
    expect(mgB.route).toMatchObject({ result: 'queued', step: 'deploy' })
    const dB = (await open(c, B, 'deploy'))!
    expect(dB.state).toBe('new') // 排队：服务看不到
    expect(dB.relay?.queued).toBe(true)
    expect((await c.handoffs.listForService('deploy-bot', ['deploy'], { state: 'routed' })).map(h => h.workItem)).toEqual([A])
    // A 部署、测试
    await putDeploy(c, A, SHA1, 'ok')
    expect((await open(c, B, 'deploy'))!.state).toBe('new') // A 在测试，还占着环境
    await putTest(c, A, SHA1, 'pass')
    const promoted = await c.handoffs.get(dB.id)
    expect(promoted.state).toBe('routed')
    expect(promoted.relay?.queued).toBeUndefined()
    expect((await c.handoffs.listForService('deploy-bot', ['deploy'], { state: 'routed' })).map(h => h.workItem)).toEqual([B])
  })

  it('同一个工作项自己的部署不用排队；不同环境互不影响', async () => {
    const { c } = rig({ relay: { repos: { [REPO]: { enabled: true }, 'Toy/other': { enabled: true, env: 'staging' } } } })
    await putMr(c, A, SHA1)
    await putReview(c, A, SHA1, 'pass').then(r => approveGate(c, r.route!.gateId!))
    await putMerge(c, A, SHA1, 'merged')
    // 另一个仓库（环境 staging）的工作项
    const m = await c.store.put(bot('wish-dev'), { project: 'proj', workItem: B, type: 'mr', content: 'x', ref: { repo: 'Toy/other', mrId: '!9', sourceSha: SHA1 } })
    await routeAfterPut(c, bot('wish-dev'), m)
    const rv = await c.store.put(bot('review-bot'), { project: 'proj', workItem: B, type: 'review', ref: { repo: 'Toy/other', mrId: '!9', sourceSha: SHA1 }, content: JSON.stringify({ mr: '!9', sourceSha: SHA1, verdict: 'pass', findings: [], summary: 'ok' }) })
    const r = await routeAfterPut(c, bot('review-bot'), rv)
    await decideGate(c, person('alice'), r!.relay!.gateId!, 'approve')
    const mg = await c.store.put(svc('merge-bot'), { project: 'proj', workItem: B, type: 'merge', ref: { repo: 'Toy/other', mrId: '!9', sourceSha: SHA1 }, content: JSON.stringify({ outcome: 'merged', reason: 'ok', mr: '!9', by: 'merge-bot', sourceSha: SHA1, mergedSha: MERGED }) })
    expect((await routeAfterPut(c, svc('merge-bot'), mg))!.relay).toMatchObject({ result: 'created', step: 'deploy' })
    expect((await open(c, B, 'deploy'))!.relay).toMatchObject({ env: 'staging' })
  })

  it('排队期间提交又更新了：排队的部署取消，轮到时不会部署旧提交', async () => {
    const { c } = rig()
    for (const wi of [A, B]) {
      await putMr(c, wi, SHA1)
      await putReview(c, wi, SHA1, 'pass').then(r => approveGate(c, r.route!.gateId!))
    }
    await putMerge(c, A, SHA1, 'merged')
    await putMerge(c, B, SHA1, 'merged')
    const dB = (await open(c, B, 'deploy'))!
    await putMr(c, B, SHA2)
    expect((await c.handoffs.get(dB.id)).state).toBe('cancelled')
    await putDeploy(c, A, SHA1, 'ok')
    await putTest(c, A, SHA1, 'pass')
    expect(await open(c, B, 'deploy')).toBeUndefined()
  })

  it('部署失败（非编译）转人并放掉环境锁，排队的下一个放行', async () => {
    const { c, notes } = rig()
    for (const wi of [A, B]) {
      await putMr(c, wi, SHA1)
      await putReview(c, wi, SHA1, 'pass').then(r => approveGate(c, r.route!.gateId!))
      await putMerge(c, wi, SHA1, 'merged')
    }
    const failed = await putDeploy(c, A, SHA1, 'failed', { failureKind: 'infra', reason: '机器连不上' })
    expect(failed.route).toMatchObject({ result: 'human', step: 'deploy' })
    expect(notes.at(-1)!.text).toContain('机器连不上')
    expect((await open(c, B, 'deploy'))!.state).toBe('routed')
  })

  it('部署失败且是编译不过：退回开发一次，再失败转人', async () => {
    const { c } = rig()
    await putMr(c, A, SHA1)
    await putReview(c, A, SHA1, 'pass').then(r => approveGate(c, r.route!.gateId!))
    await putMerge(c, A, SHA1, 'merged')
    expect((await putDeploy(c, A, SHA1, 'failed', { failureKind: 'build', reason: 'tsc 报错' })).route).toMatchObject({ step: 'dev' })
    await putMr(c, A, SHA2)
    await putReview(c, A, SHA2, 'pass').then(r => approveGate(c, r.route!.gateId!))
    await putMerge(c, A, SHA2, 'merged')
    expect((await putDeploy(c, A, SHA2, 'failed', { failureKind: 'build', reason: '又报错' })).route).toMatchObject({ result: 'human', step: 'deploy' })
  })
})

describe('场景 G：合并冲突', () => {
  it('第一次冲突退回开发；再次冲突转人；blocked / rejected 直接转人', async () => {
    const { c, notes } = rig()
    await putMr(c, A, SHA1)
    await putReview(c, A, SHA1, 'pass').then(r => approveGate(c, r.route!.gateId!))
    const first = await putMerge(c, A, SHA1, 'conflict', { reason: 'src/a.ts 冲突' })
    expect(first.route).toMatchObject({ result: 'created', step: 'dev' })
    expect((await open(c, A, 'dev'))!.artifactRefs).toContain(`${A}/merge@v1`)
    await putMr(c, A, SHA2)
    await putReview(c, A, SHA2, 'pass').then(r => approveGate(c, r.route!.gateId!))
    const second = await putMerge(c, A, SHA2, 'conflict', { reason: '又冲突' })
    expect(second.route).toMatchObject({ result: 'human', step: 'merge' })
    expect(notes.at(-1)!.text).toContain('又冲突')
    const b = rig()
    await putMr(b.c, B, SHA1)
    await putReview(b.c, B, SHA1, 'pass').then(r => approveGate(b.c, r.route!.gateId!))
    expect((await putMerge(b.c, B, SHA1, 'blocked', { reason: 'CI 红' })).route).toMatchObject({ result: 'human', step: 'merge' })
  })

  it('merge 产物沿用 outcome 字段：merged | conflict | blocked | rejected，不认 verdict', async () => {
    const { c } = rig()
    await putMr(c, A, SHA1)
    await expect(c.store.put(svc('merge-bot'), { project: 'proj', workItem: A, type: 'merge', ref: { repo: REPO, mrId: '!204', sourceSha: SHA1 }, content: JSON.stringify({ verdict: 'merged', reason: 'x', mr: '!204', by: 'm' }) })).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    for (const outcome of ['conflict', 'blocked', 'rejected']) {
      const m = await c.store.put(svc('merge-bot'), { project: 'proj', workItem: A, type: 'merge', content: JSON.stringify({ outcome, reason: 'x', mr: '!204', by: 'm' }) })
      expect(m.type).toBe('merge')
    }
  })
})

describe('场景 H：关卡配置跟着设置变', () => {
  it('合并改自动、部署改要人：合并不停（留一条自动放行的关卡记录），部署关卡停下等人', async () => {
    const { c, notes } = rig({}, { gates: { merge: 'auto', deploy: 'human' } })
    await putMr(c, A, SHA1)
    const rv = await putReview(c, A, SHA1, 'pass')
    expect(rv.route).toMatchObject({ result: 'created', step: 'merge', gateId: `GT-${A}-1` })
    expect(await c.relay.gates.get(`GT-${A}-1`)).toMatchObject({ kind: 'merge', state: 'confirmed', auto: true })
    const mg = await putMerge(c, A, SHA1, 'merged')
    expect(mg.route).toMatchObject({ result: 'gate', gateId: `GT-${A}-2` })
    expect(await c.relay.gates.get(`GT-${A}-2`)).toMatchObject({ kind: 'deploy', state: 'pending' })
    expect(await open(c, A, 'deploy')).toBeUndefined()
    expect(notes.at(-1)!.text).toContain('部署')
    const ok = await decideGate(c, person('alice'), `GT-${A}-2`, 'approve')
    expect(ok.next).toMatchObject({ result: 'created', step: 'deploy' })
  })

  it('默认（合并要人、部署自动）和 H 相反；设置在后台改了，新的工作项马上按新的走', async () => {
    const r = rig()
    expect((await (async () => { await putMr(r.c, A, SHA1); return putReview(r.c, A, SHA1, 'pass') })()).route!.result).toBe('gate')
    r.c.relay.settings = async () => ({ [REPO]: { enabled: true, testBranch: 'release-test', env: 'test2', gates: { merge: 'auto', deploy: 'auto' }, rounds: { test: 3 } } })
    await putMr(r.c, B, SHA1)
    const rv = await putReview(r.c, B, SHA1, 'pass')
    expect(rv.route).toMatchObject({ result: 'created', step: 'merge' })
    expect((await open(r.c, B, 'merge'))!.relay).toMatchObject({ testBranch: 'release-test', env: 'test2' })
  })

  it('驳回关卡：必须写理由；驳回后转人，不自动退回开发', async () => {
    const { c, notes } = rig()
    await putMr(c, A, SHA1)
    const rv = await putReview(c, A, SHA1, 'pass')
    await expect(decideGate(c, person('alice'), rv.route!.gateId!, 'reject')).rejects.toMatchObject({ code: 'REASON_REQUIRED' })
    await expect(decideGate(c, person('alice'), rv.route!.gateId!, 'reject', '   ')).rejects.toMatchObject({ code: 'REASON_REQUIRED' })
    const r = await decideGate(c, person('alice'), rv.route!.gateId!, 'reject', '这周不合并')
    expect(r.gate).toMatchObject({ state: 'rejected', reason: '这周不合并', decidedBy: 'alice' })
    expect(r.next).toMatchObject({ result: 'human' })
    expect(await open(c, A, 'dev')).toBeUndefined()
    expect((await step(c, A, 'merge')).filter(h => h.assignee.kind === 'service')).toEqual([]) // 没有开合并交接，只有给负责人的那个
    expect(notes.at(-1)!.text).toContain('这周不合并')
    await expect(decideGate(c, person('alice'), rv.route!.gateId!, 'approve')).rejects.toMatchObject({ code: 'GATE_NOT_PENDING' })
  })

  it('关卡列表：按状态、工作项筛', async () => {
    const { c } = rig()
    for (const wi of [A, B]) {
      await putMr(c, wi, SHA1)
      await putReview(c, wi, SHA1, 'pass')
    }
    await approveGate(c, `GT-${A}-1`)
    expect((await c.relay.gates.list({ state: 'pending' })).map(g => g.id)).toEqual([`GT-${B}-1`])
    expect((await c.relay.gates.list({ workItem: A })).map(g => g.id)).toEqual([`GT-${A}-1`])
    expect(await c.relay.gates.list({ state: 'rejected' })).toEqual([])
  })
})

describe('场景 I：某一棒的 bot 离线 / 超时', () => {
  it('审核 bot 超时没动静：改派给同角色的别的 bot', async () => {
    const { c, advance } = rig({ bots: { requirement: ['requirement-bot'], design: ['figma-bot'], dev: ['wish-dev', 'autofix'], review: ['review-bot', 'review-bot-2'] } })
    await putMr(c, A, SHA1)
    const ho = (await open(c, A, 'review'))!
    expect(ho.assignee.id).toBe('review-bot')
    expect(await relaySweep(c)).toBe(0) // 还没超时
    advance(31 * 60_000)
    expect(await relaySweep(c)).toBe(1)
    const now = await c.handoffs.get(ho.id)
    expect(now).toMatchObject({ state: 'routed', assignee: { kind: 'bot', id: 'review-bot-2', role: 'review' } })
    expect(now.history.at(-1)!.reason).toContain('改派给 review-bot-2')
  })

  it('没有别的 bot 可派：转人，不卡死', async () => {
    const { c, advance, notes } = rig()
    await putMr(c, A, SHA1)
    const ho = (await open(c, A, 'review'))!
    advance(31 * 60_000)
    expect(await relaySweep(c)).toBe(1)
    expect((await c.handoffs.get(ho.id)).state).toBe('cancelled')
    expect(await open(c, A, 'review')).toMatchObject({ assignee: { kind: 'person', id: 'alice' } })
    expect(notes.at(-1)!.text).toContain('分钟没有处理')
  })

  it('服务没领取：超时转人，并放掉环境锁给排队的', async () => {
    const { c, advance } = rig()
    for (const wi of [A, B]) {
      await putMr(c, wi, SHA1)
      await putReview(c, wi, SHA1, 'pass').then(r => approveGate(c, r.route!.gateId!))
      await putMerge(c, wi, SHA1, 'merged')
    }
    const dA = (await open(c, A, 'deploy'))!
    advance(31 * 60_000)
    await relaySweep(c)
    expect((await c.handoffs.get(dA.id)).state).toBe('cancelled')
    expect((await step(c, A, 'deploy')).some(h => h.assignee.kind === 'person' && h.state === 'routed')).toBe(true)
    expect((await open(c, B, 'deploy'))).toMatchObject({ state: 'routed', assignee: { kind: 'service' } })
  })

  it('服务自己把交接标成 failed：转人（relayHandoffStopped）', async () => {
    const { c, notes } = rig()
    await putMr(c, A, SHA1)
    await putReview(c, A, SHA1, 'pass').then(r => approveGate(c, r.route!.gateId!))
    const ho = (await open(c, A, 'merge'))!
    await c.handoffs.claim(svc('merge-bot'), ho.id, ['merge'])
    const failed = await c.handoffs.transition(svc('merge-bot'), ho.id, 'failed', 'git 连不上', [`${A}/mr@v1`])
    const { relayHandoffStopped } = await import('../../src/collab/relay.ts')
    expect(await relayHandoffStopped(c, svc('merge-bot'), failed, 'git 连不上')).toMatchObject({ result: 'human', step: 'merge' })
    expect(notes.at(-1)!.text).toContain('git 连不上')
  })
})

describe('旧行为不变', () => {
  it('relay 配置默认没有任何仓库、enabled 默认 false', () => {
    expect(makeCollab().config.relay).toEqual({ repos: {}, timeoutMinutes: 30 })
    const c = makeCollab({ relay: { repos: { x: {} } } })
    expect(c.config.relay.repos.x).toMatchObject({ enabled: false, testBranch: 'dev-test', env: 'test', gates: { merge: 'human', deploy: 'auto' }, rounds: { test: 3 } })
  })

  it('仓库没启用：mr / review 完全按旧规则（autoRoute 关着什么都不做；打开按规则表），不写任何 relay 审计', async () => {
    for (const repos of [{}, { [REPO]: { enabled: false } }]) {
      const c = makeCollab({ relay: { repos } })
      const m = await c.store.put(bot('wish-dev'), { project: 'proj', workItem: A, type: 'mr', content: 'x', ref: { repo: REPO, mrId: '!1', sourceSha: SHA1 } })
      expect(await routeAfterPut(c, bot('wish-dev'), m)).toBeUndefined()
      expect(await c.handoffs.list({})).toEqual([])
      expect((await c.audit.read()).filter(e => e.kind.startsWith('relay.'))).toEqual([])
    }
    const c = makeCollab({ autoRoute: { onMachineArtifact: true } })
    const m = await c.store.put(bot('wish-dev'), { project: 'proj', workItem: A, type: 'mr', content: 'x', ref: { repo: REPO, mrId: '!1', sourceSha: SHA1 } })
    expect(await routeAfterPut(c, bot('wish-dev'), m)).toMatchObject({ result: 'created' })
    const [h] = await c.handoffs.list({})
    expect(h).toMatchObject({ assignee: { kind: 'bot', id: 'review-bot' }, state: 'routed' })
    expect(h!.relay).toBeUndefined()
    expect((await c.audit.read()).filter(e => e.kind.startsWith('relay.'))).toEqual([])
  })

  it('未启用的仓库：旧提交的 review / merge 不会被 STALE_SHA 拒绝；旧的合并记录（无 ref）照常写', async () => {
    const c = makeCollab()
    await c.store.put(bot('wish-dev'), { project: 'proj', workItem: A, type: 'mr', content: 'x', ref: { repo: REPO, mrId: '!1', sourceSha: SHA1 } })
    await c.store.put(bot('wish-dev'), { project: 'proj', workItem: A, type: 'mr', content: 'y', ref: { repo: REPO, mrId: '!1', sourceSha: SHA2 } })
    await expect(c.store.put(bot('review-bot'), { project: 'proj', workItem: A, type: 'review', content: JSON.stringify({ mr: '!1', sourceSha: SHA1, verdict: 'pass', findings: [], summary: 'ok' }) })).resolves.toBeTruthy()
    await expect(c.store.put(person('alice'), { project: 'proj', workItem: A, type: 'merge', content: JSON.stringify({ outcome: 'merged', reason: 'ok', mr: '!1', by: 'alice' }) })).resolves.toBeTruthy()
  })

  it('同一个工作项里启用的仓库才走接力：别的仓库的 mr 仍走旧规则', async () => {
    const c = makeCollab({ relay: { repos: { [REPO]: { enabled: true } } }, autoRoute: { onMachineArtifact: true } })
    const m = await c.store.put(bot('wish-dev'), { project: 'proj', workItem: B, type: 'mr', content: 'x', ref: { repo: 'Other/repo', mrId: '!1', sourceSha: SHA1 } })
    const route = await routeAfterPut(c, bot('wish-dev'), m)
    expect(route?.relay).toBeUndefined()
    expect(route).toMatchObject({ result: 'created' })
  })
})

describe('SHA 作废的细节', () => {
  it('新提交（新 sha）到来：旧提交的 review / merge / deploy / test / 待确认关卡 / 进行中的交接全部作废，已作废的不重复处理', async () => {
    const { c } = rig()
    await putMr(c, A, SHA1)
    const rv = await putReview(c, A, SHA1, 'pass')
    await putMr(c, A, SHA2)
    expect((await c.store.find(A, 'review', { version: 1 })).status).toBe('superseded')
    expect((await c.relay.gates.get(rv.route!.gateId!)).state).toBe('superseded')
    const audit = (await c.audit.read()).filter(e => e.kind === 'relay.invalidate')
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ workItem: A, newSha: SHA2, invalidated: [`${A}/review@v1`, rv.route!.gateId] })
    await putMr(c, A, SHA3) // 再来一次：review@v1 已经是 superseded，不会再记
    expect((await c.audit.read()).filter(e => e.kind === 'artifact.supersede' && e.ref === `${A}/review@v1`)).toHaveLength(1)
  })

  it('sha 比较不分大小写，前缀（≥7 位）也算同一个', async () => {
    const { c } = rig()
    await putMr(c, A, SHA1)
    const upper = await putReview(c, A, SHA1.toUpperCase(), 'pass')
    expect(upper.route).toMatchObject({ result: 'gate' })
    const { shaMatches } = await import('../../src/collab/artifacts.ts')
    expect(shaMatches('abcdef1', 'abcdef1234567')).toBe(true)
    expect(shaMatches('abcdef', 'abcdef1234567')).toBe(false)
  })
})

describe('接力产物的格式', () => {
  it('deploy / test 必须内联 JSON 且带 ref；merge 的 ref 可选；ref 不能给 doc', async () => {
    const { c } = rig()
    await putMr(c, A, SHA1)
    const ref = { repo: REPO, mrId: '!204', sourceSha: SHA1 }
    await expect(c.store.put(svc('deploy-bot'), { project: 'proj', workItem: A, type: 'deploy', content: JSON.stringify({ verdict: 'ok', env: 'test', version: 'x' }) })).rejects.toMatchObject({ code: 'BAD_CONTENT' }) // 没带 ref
    await expect(c.store.put(svc('deploy-bot'), { project: 'proj', workItem: A, type: 'deploy', link: { url: 'https://example.com/x' }, ref })).rejects.toMatchObject({ code: 'LINK_NOT_ALLOWED' })
    await expect(c.store.put(svc('deploy-bot'), { project: 'proj', workItem: A, type: 'deploy', ref, content: JSON.stringify({ verdict: 'weird', env: 'test', version: 'x' }) })).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    await expect(c.store.put(svc('test-bot'), { project: 'proj', workItem: A, type: 'test', ref, content: JSON.stringify({ verdict: 'pass', env: 'test' }) })).rejects.toMatchObject({ code: 'BAD_CONTENT' }) // 缺 version / summary
    await expect(c.store.put(bot('x'), { project: 'proj', workItem: A, type: 'doc', content: 'hi', ref })).rejects.toMatchObject({ code: 'BAD_CONTENT' })
  })

  it('autoRoute 打开也不会让接力仓库的 mr 同时走规则表（不会派两个审核）', async () => {
    const { c } = rig({ autoRoute: { onConfirm: true, onMachineArtifact: true } })
    const { m } = await putMr(c, A, SHA1)
    expect(await step(c, A, 'review')).toHaveLength(1)
    expect((await c.handoffs.list({ workItem: A })).filter(h => !h.relay)).toEqual([])
    // 直接调 autoRoute（规则表）仍可用，由调用方决定
    expect((await autoRoute(c, bot('x'), `${A}/mr@v${m.version}`, 'artifact_put')).result).toBeDefined()
  })
})
