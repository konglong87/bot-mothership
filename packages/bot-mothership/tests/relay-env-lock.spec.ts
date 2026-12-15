import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { relayHandoffStopped, relaySweep } from '../src/collab/relay.ts'
import { runCli } from '../src/cli.ts'
import { person } from './collab/helpers.ts'
import { REPO, SHA1, approveGate, handoffsOf, open, putDeploy, putMerge, putMr, putReview, rig, step, svc } from './collab/relay-helpers.ts'
import { api, bots, startRig } from './helpers.ts'

const A = 'REQ-R001'
const B = 'REQ-R002'

/** 两个工作项都走到部署：A 拿到环境，B 排队（new）。 */
async function twoAtDeploy(r: ReturnType<typeof rig>) {
  for (const wi of [A, B]) {
    await putMr(r.c, wi, SHA1)
    await putReview(r.c, wi, SHA1, 'pass').then(x => approveGate(r.c, x.route!.gateId!))
    await putMerge(r.c, wi, SHA1, 'merged')
  }
  const a = (await open(r.c, A, 'deploy'))!
  const b = (await open(r.c, B, 'deploy'))!
  expect(a.state).toBe('routed')
  expect(b.state).toBe('new')
  return { a, b }
}

describe('环境锁：服务把部署标成 blocked（引擎转人）', () => {
  it('转人的同时，原来的交接不再占锁（failed），排队的同环境部署被放行', async () => {
    const r = rig()
    const { a, b } = await twoAtDeploy(r)
    await r.c.handoffs.claim(svc('deploy-bot'), a.id, ['deploy'])
    const blocked = await r.c.handoffs.transition(svc('deploy-bot'), a.id, 'blocked', '权限不够')
    expect(await relayHandoffStopped(r.c, svc('deploy-bot'), blocked, '权限不够')).toMatchObject({ result: 'human', step: 'deploy' })
    expect((await step(r.c, A, 'deploy')).some(h => h.assignee.kind === 'person' && h.state === 'routed')).toBe(true) // 转人了
    expect((await r.c.handoffs.get(a.id)).state).toBe('failed') // 原交接不再 blocked 占着锁
    expect((await r.c.handoffs.get(b.id)).state).toBe('routed') // B 轮到了
  })

  it('REST：服务 blocked → 200，返回里原交接已是 failed，排队的放行', async () => {
    const rg = await startRig({ config: { relay: { repos: { [REPO]: { enabled: true, gates: { merge: 'auto', deploy: 'auto' } } } } }, relaySweepMs: 0 })
    const b = await bots(rg, [['dev-bot', 'dev', 'local', 'lilei'], ['rev-bot', 'review', 'hosted', 'wangwu']])
    const deploy = (await rg.m.serviceTokens.create('deploy-bot', ['deploy'], ['deploy'])).token
    const merge = (await rg.m.serviceTokens.create('merge-bot', ['merge'], ['merge'])).token
    const sha = SHA1
    const mref = { repo: REPO, mrId: '!204', sourceSha: sha }
    for (const wi of ['W-A', 'W-B']) {
      await b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: wi, type: 'mr', content: 'MR', ref: mref })
      await b['rev-bot']!.call('artifact_put', { project: 'demo', workItem: wi, type: 'review', ref: mref, content: JSON.stringify({ mr: '!204', sourceSha: sha, verdict: 'pass', findings: [], summary: 'ok' }) })
      await api(rg, 'POST', '/v1/service/artifacts', { token: merge, body: { project: 'demo', workItem: wi, type: 'merge', ref: mref, content: JSON.stringify({ outcome: 'merged', reason: 'ok', mr: '!204', by: 'merge-bot', targetBranch: 'dev-test', sourceSha: sha, mergedSha: 'c0ffee1234567890' }) } })
    }
    const handoffs = (wi: string) => rg.m.collab.handoffs.list({ workItem: wi })
    const a = (await handoffs('W-A')).find(h => h.relay?.step === 'deploy')!
    const q = (await handoffs('W-B')).find(h => h.relay?.step === 'deploy')!
    expect(q.state).toBe('new')
    await api(rg, 'POST', `/v1/service/handoffs/${a.id}/claim`, { token: deploy })
    const res = await api(rg, 'POST', `/v1/service/handoffs/${a.id}/transition`, { token: deploy, body: { to: 'blocked', reason: '没权限' } })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ state: 'failed', route: { result: 'human', step: 'deploy' } })
    expect((await handoffs('W-B')).find(h => h.id === q.id)!.state).toBe('routed')
  })
})

describe('环境锁：所有取消路径都放锁', () => {
  it('命令行 handoff move … cancelled：占锁的部署取消后，排队的立刻放行', async () => {
    const rg = await startRig({ config: { relay: { repos: { [REPO]: { enabled: true, gates: { merge: 'auto', deploy: 'auto' } } } } }, relaySweepMs: 0 })
    const b = await bots(rg, [['dev-bot', 'dev', 'local', 'lilei'], ['rev-bot', 'review', 'hosted', 'wangwu']])
    const merge = (await rg.m.serviceTokens.create('merge-bot', ['merge'], ['merge'])).token
    const mref = { repo: REPO, mrId: '!204', sourceSha: SHA1 }
    for (const wi of ['W-A', 'W-B']) {
      await b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: wi, type: 'mr', content: 'MR', ref: mref })
      await b['rev-bot']!.call('artifact_put', { project: 'demo', workItem: wi, type: 'review', ref: mref, content: JSON.stringify({ mr: '!204', sourceSha: SHA1, verdict: 'pass', findings: [], summary: 'ok' }) })
      await api(rg, 'POST', '/v1/service/artifacts', { token: merge, body: { project: 'demo', workItem: wi, type: 'merge', ref: mref, content: JSON.stringify({ outcome: 'merged', reason: 'ok', mr: '!204', by: 'merge-bot', targetBranch: 'dev-test', sourceSha: SHA1, mergedSha: 'c0ffee1234567890' }) } })
    }
    const a = (await rg.m.collab.handoffs.list({ workItem: 'W-A' })).find(h => h.relay?.step === 'deploy')!
    const q = (await rg.m.collab.handoffs.list({ workItem: 'W-B' })).find(h => h.relay?.step === 'deploy')!
    expect(q.state).toBe('new')
    const dir = mkdtempSync(join(tmpdir(), 'cli-cancel-'))
    const cfg = join(dir, 'c.json')
    writeFileSync(cfg, JSON.stringify({ root: join(rg.dir, 'artifacts'), auditPath: join(rg.dir, 'audit.jsonl'), relay: { repos: { [REPO]: { enabled: true, gates: { merge: 'auto', deploy: 'auto' } } } } }))
    const out: string[] = []
    const code = await runCli(['handoff', 'move', a.id, 'cancelled', '--reason', '环境坏了', '--by', 'lilei', '--config', cfg], l => out.push(l))
    expect(code, out.join('\n')).toBe(0)
    expect((await rg.m.collab.handoffs.get(a.id)).state).toBe('cancelled')
    expect((await rg.m.collab.handoffs.get(q.id)).state).toBe('routed')
  })

  it('别的进程（命令行）放掉锁却没放行排队的：母舰的维护扫描补上', async () => {
    const r = rig()
    const { a, b } = await twoAtDeploy(r)
    await r.c.handoffs.transition(person('alice'), a.id, 'cancelled', '人取消') // 没有经过任何放行逻辑
    expect((await r.c.handoffs.get(b.id)).state).toBe('new')
    await relaySweep(r.c)
    expect((await r.c.handoffs.get(b.id)).state).toBe('routed')
  })
})

describe('超时取消后，原服务迟到的结果被拒绝（不再推进链路）', () => {
  async function timedOut() {
    const r = rig()
    await putMr(r.c, A, SHA1)
    await putReview(r.c, A, SHA1, 'pass').then(x => approveGate(r.c, x.route!.gateId!))
    await putMerge(r.c, A, SHA1, 'merged')
    const dep = (await open(r.c, A, 'deploy'))!
    await r.c.handoffs.claim(svc('deploy-bot'), dep.id, ['deploy'])
    r.advance(31 * 60_000)
    expect(await relaySweep(r.c)).toBe(1)
    expect((await r.c.handoffs.get(dep.id)).state).toBe('cancelled')
    return { r, dep }
  }

  it('迟到的 deploy 产物：拒绝并写审计；不开测试交接，给人的交接不动', async () => {
    const { r, dep } = await timedOut()
    await expect(putDeploy(r.c, A, SHA1, 'ok')).rejects.toMatchObject({ code: 'HANDOFF_CANCELLED' })
    expect(await step(r.c, A, 'test')).toEqual([])
    expect((await step(r.c, A, 'deploy')).filter(h => h.id !== dep.id).map(h => `${h.assignee.kind}:${h.state}`)).toEqual(['person:routed'])
    expect((await r.c.audit.read()).find(e => e.kind === 'relay.late.denied')).toMatchObject({ workItem: A, type: 'deploy' })
  })

  it('人选择重试以后，新的服务交接可以正常收产物', async () => {
    const { r } = await timedOut()
    const { relayRetry } = await import('../src/collab/relay.ts')
    await relayRetry(r.c, person('alice'), A, 'deploy')
    expect(await open(r.c, A, 'deploy')).toMatchObject({ assignee: { kind: 'service' }, state: 'routed' })
    expect((await putDeploy(r.c, A, SHA1, 'ok')).route).toMatchObject({ result: 'created', step: 'test' })
  })

  it('没有交接可对照的产物（没开过交接）照旧接受', async () => {
    const r = rig()
    await putMr(r.c, A, SHA1)
    await putReview(r.c, A, SHA1, 'pass').then(x => approveGate(r.c, x.route!.gateId!))
    await putMerge(r.c, A, SHA1, 'merged')
    for (const h of await handoffsOf(r.c, A)) if (h.relay?.step === 'deploy') await r.c.handoffs.force(svc('x'), h.id, 'done', '手工结案')
    expect((await putDeploy(r.c, A, SHA1, 'ok')).m.type).toBe('deploy')
  })

  it('REST：迟到的 transition(done) 返回 409 HANDOFF_CANCELLED 并写审计；迟到的产物同样 409', async () => {
    const rg = await startRig({ config: { relay: { repos: { [REPO]: { enabled: true, gates: { merge: 'auto', deploy: 'auto' } } } } }, relaySweepMs: 0 })
    const b = await bots(rg, [['dev-bot', 'dev', 'local', 'lilei'], ['rev-bot', 'review', 'hosted', 'wangwu']])
    const deploy = (await rg.m.serviceTokens.create('deploy-bot', ['deploy'], ['deploy'])).token
    const merge = (await rg.m.serviceTokens.create('merge-bot', ['merge'], ['merge'])).token
    const mref = { repo: REPO, mrId: '!204', sourceSha: SHA1 }
    await b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: 'W-A', type: 'mr', content: 'MR', ref: mref })
    await b['rev-bot']!.call('artifact_put', { project: 'demo', workItem: 'W-A', type: 'review', ref: mref, content: JSON.stringify({ mr: '!204', sourceSha: SHA1, verdict: 'pass', findings: [], summary: 'ok' }) })
    await api(rg, 'POST', '/v1/service/artifacts', { token: merge, body: { project: 'demo', workItem: 'W-A', type: 'merge', ref: mref, content: JSON.stringify({ outcome: 'merged', reason: 'ok', mr: '!204', by: 'merge-bot', targetBranch: 'dev-test', sourceSha: SHA1, mergedSha: 'c0ffee1234567890' }) } })
    const a = (await rg.m.collab.handoffs.list({ workItem: 'W-A' })).find(h => h.relay?.step === 'deploy')!
    await api(rg, 'POST', `/v1/service/handoffs/${a.id}/claim`, { token: deploy })
    await rg.m.collab.handoffs.force({ actor: { kind: 'person', id: 'lilei' } }, a.id, 'cancelled', '人取消')
    const dep = { verdict: 'ok', env: 'test', version: 'c0ffee1234567890', workItems: ['W-A'] }
    const put = await api(rg, 'POST', '/v1/service/artifacts', { token: deploy, body: { project: 'demo', workItem: 'W-A', type: 'deploy', ref: mref, content: JSON.stringify(dep) } })
    expect(put.status).toBe(409)
    expect(put.body.code).toBe('HANDOFF_CANCELLED')
    const late = await api(rg, 'POST', `/v1/service/handoffs/${a.id}/transition`, { token: deploy, body: { to: 'done', reason: 'deploy 完成', artifactRefs: ['W-A/deploy@v1'] } })
    expect(late.status).toBe(409)
    expect(late.body.code).toBe('HANDOFF_CANCELLED')
    expect((await rg.m.collab.handoffs.list({ workItem: 'W-A' })).filter(h => h.relay?.step === 'test')).toEqual([])
    expect((await rg.m.collab.audit.read()).filter(e => e.kind === 'relay.late.denied').map(e => e.via)).toEqual(['artifact', 'transition']) // 产物和汇报各记一条
  })
})
