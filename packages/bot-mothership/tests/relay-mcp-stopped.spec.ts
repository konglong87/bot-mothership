import { describe, expect, it } from 'vitest'
import { bots, startRig } from './helpers.ts'

const REPO = 'Toy/relay-toy'
const WI = 'REQ-M001'
const SHA = 'a1b2c3d4e5f60718'
const ref = { repo: REPO, mrId: '!204', sourceSha: SHA }

/** 接力里 bot 走 MCP 把自己的交接标 failed / blocked：和服务走 REST 一样，转人并通知；不属于接力的交接不动。 */
async function setup() {
  const rig = await startRig({ config: { relay: { repos: { [REPO]: { enabled: true } } } }, relaySweepMs: 0 })
  const b = await bots(rig, [['dev-bot', 'dev', 'local', 'lilei'], ['rev-bot', 'review', 'hosted', 'wangwu'], ['helper', 'dev', 'local', 'zhangsan']])
  await b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: WI, type: 'mr', content: 'MR', ref })
  const review = (await rig.m.collab.handoffs.list({ workItem: WI })).find(h => h.relay?.step === 'review')!
  expect(review.assignee).toMatchObject({ kind: 'bot', id: 'rev-bot' })
  await b['rev-bot']!.call('handoff_transition', { handoffId: review.id, to: 'in_progress', reason: '开始审核' })
  return { rig, b, review }
}
const inbox = async (rig: Awaited<ReturnType<typeof setup>>['rig'], who: string) => (await rig.m.mailbox.personInbox(who)).map(e => e.body).join('\n')

describe('MCP handoff_transition：接力里的交接被标 failed / blocked', () => {
  for (const to of ['failed', 'blocked'] as const) {
    it(`${to}：转人（新开给负责人的交接）并通知；原交接${to === 'blocked' ? '结案成 failed' : '保持 failed'}`, async () => {
      const { rig, b, review } = await setup()
      const r = await b['rev-bot']!.call('handoff_transition', { handoffId: review.id, to, reason: '读不到 MR' })
      expect(r.isError).toBe(false)
      expect(r.data).toMatchObject({ state: 'failed', route: { result: 'human', step: 'review' } })
      const all = await rig.m.collab.handoffs.list({ workItem: WI })
      expect(all.filter(h => h.assignee.kind === 'person' && h.state === 'routed').map(h => [h.assignee.id, h.relay?.step])).toEqual([['lilei', 'review']])
      expect(await inbox(rig, 'lilei')).toContain('读不到 MR')
      expect((await rig.m.collab.audit.read()).some(e => e.kind === 'relay.human')).toBe(true)
    })
  }

  it('同一个交接再标一次不重复转人', async () => {
    const { rig, b, review } = await setup()
    await b['rev-bot']!.call('handoff_transition', { handoffId: review.id, to: 'blocked', reason: '缺权限' })
    await b['rev-bot']!.call('handoff_transition', { handoffId: review.id, to: 'failed', reason: '确认做不了' }) // failed → failed 不合法，不应有副作用
    expect((await rig.m.collab.handoffs.list({ workItem: WI })).filter(h => h.assignee.kind === 'person')).toHaveLength(1)
  })

  it('不属于接力的交接：行为不变（只改状态，不开新交接、不通知）', async () => {
    const rig = await startRig({ config: { relay: { repos: { [REPO]: { enabled: true } } } }, relaySweepMs: 0 })
    const b = await bots(rig, [['dev-bot', 'dev', 'local', 'lilei'], ['helper', 'dev', 'local', 'zhangsan']])
    await b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: 'W-PLAIN', type: 'doc', content: '# 说明' })
    const created = await b['dev-bot']!.call('handoff_create', { workItem: 'W-PLAIN', project: 'demo', trigger: 'instant', to: { kind: 'bot', id: 'helper' }, artifactRefs: ['W-PLAIN/doc@v1'] })
    expect(created.isError).toBe(false)
    const id = created.data.id as string
    await b['helper']!.call('handoff_transition', { handoffId: id, to: 'in_progress', reason: '开始' })
    const r = await b['helper']!.call('handoff_transition', { handoffId: id, to: 'failed', reason: '做不了' })
    expect(r.data.state).toBe('failed')
    expect(r.data.route).toBeUndefined()
    expect(await rig.m.collab.handoffs.list({ workItem: 'W-PLAIN' })).toHaveLength(1)
    expect(await inbox(rig, 'lilei')).not.toContain('W-PLAIN')
  })
})
