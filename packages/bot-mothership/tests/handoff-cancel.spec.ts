import { describe, expect, it } from 'vitest'
import { api, bots, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

/** 0.7.3：后台「取消交接」——POST /admin/v1/handoffs/:id/cancel。 */
const REPO = 'Toy/relay-toy'
const SHA = 'a1b2c3d4e5f60718'
const MERGED = 'c0ffee1234567890'
const ref = { repo: REPO, mrId: '!204', sourceSha: SHA }

async function setup() {
  const rig = await startRig({ config: { relay: { repos: { [REPO]: { enabled: true, gates: { merge: 'auto', deploy: 'auto' } } } } }, relaySweepMs: 0 })
  const b = await bots(rig, [['dev-bot', 'dev', 'local', 'lilei'], ['rev-bot', 'review', 'hosted', 'wangwu']])
  const merge = (await rig.m.serviceTokens.create('merge-bot', ['merge'], ['merge'])).token
  const admin = (await rig.m.adminTokens.create('lilei')).token
  return { rig, b, merge, admin }
}
type Ctx = Awaited<ReturnType<typeof setup>>
const cancel = (c: Ctx, id: string, body: unknown, token: string | null = c.admin) => api(c.rig as Rig, 'POST', `/admin/v1/handoffs/${id}/cancel`, { ...(token ? { token } : {}), body })
const handoffs = async (c: Ctx, wi: string) => c.rig.m.collab.handoffs.list({ workItem: wi })
const toMerged = async (c: Ctx, wi: string) => {
  await c.b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: wi, type: 'mr', content: 'MR', ref })
  await c.b['rev-bot']!.call('artifact_put', { project: 'demo', workItem: wi, type: 'review', ref, content: JSON.stringify({ mr: '!204', sourceSha: SHA, verdict: 'pass', findings: [], summary: 'ok' }) })
  await api(c.rig, 'POST', '/v1/service/artifacts', { token: c.merge, body: { project: 'demo', workItem: wi, type: 'merge', ref, content: JSON.stringify({ outcome: 'merged', reason: 'ok', mr: '!204', by: 'merge-bot', targetBranch: 'dev-test', sourceSha: SHA, mergedSha: MERGED }) } })
}

describe('后台取消交接', () => {
  it('必须写理由；取消后状态 cancelled、历史里有谁取消和理由；不会开新的交接（不转人）；写审计；再取消 409；不存在 404；没登录 401', async () => {
    const c = await setup()
    await c.b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: 'W-1', type: 'mr', content: 'MR', ref })
    const [h] = await handoffs(c, 'W-1')
    expect(h!.state).not.toBe('cancelled')
    expect((await cancel(c, h!.id, {})).status).toBe(400)
    expect((await cancel(c, h!.id, { reason: '   ' })).status).toBe(400)
    expect((await cancel(c, h!.id, { reason: 'x'.repeat(201) })).status).toBe(400)
    expect((await cancel(c, h!.id, { reason: '派错了' }, null)).status).toBe(401)
    const ok = await cancel(c, h!.id, { reason: '派错了，取消' })
    expect(ok.status).toBe(200)
    expect(ok.body.handoff.state).toBe('cancelled')
    const after = await handoffs(c, 'W-1')
    expect(after).toHaveLength(1) // 没有新的交接
    expect(after[0]!.state).toBe('cancelled')
    expect(after[0]!.history.at(-1)!.reason).toBe('lilei 在后台取消：派错了，取消')
    expect((await c.rig.m.audit.read()).find(e => e.kind === 'admin.handoff.cancel')).toMatchObject({ handoffId: h!.id, workItem: 'W-1', reason: '派错了，取消' })
    const again = await cancel(c, h!.id, { reason: '再来一次' })
    expect(again.status).toBe(409)
    expect((await cancel(c, 'HO-NOPE-1', { reason: 'x' })).status).toBe(404)
  })

  it('取消占着测试环境的部署交接：环境锁放掉，排队的部署轮到它', async () => {
    const c = await setup()
    await toMerged(c, 'W-A')
    await toMerged(c, 'W-B')
    const a = (await handoffs(c, 'W-A')).find(h => h.relay?.step === 'deploy')!
    const bq = (await handoffs(c, 'W-B')).find(h => h.relay?.step === 'deploy')!
    expect(a.state).toBe('routed')
    expect(bq.state).toBe('new') // 排队
    expect(bq.relay?.queued).toBe(true)
    const r = await cancel(c, a.id, { reason: '部署环境坏了，先不部署' })
    expect(r.status).toBe(200)
    const promoted = (await handoffs(c, 'W-B')).find(h => h.id === bq.id)!
    expect(promoted.state).toBe('routed')
    expect(promoted.relay?.queued).toBeFalsy()
  })
})
