import { createCollab, routeAfterPut } from '../../src/collab/collab.ts'
import type { Collab } from '../../src/collab/collab.ts'
import { relayRepos } from '../../src/collab/relay.ts'
import type { Ctx, Handoff, Manifest } from '../../src/collab/types.ts'
import { bot, makeConfig, person } from './helpers.ts'

export const REPO = 'Toy/relay-toy'
export const SHA1 = 'a1b2c3d4e5f60718'
export const SHA2 = 'f6e5d4c3b2a10987'
export const SHA3 = '0123456789abcdef'
export const MERGED = 'c0ffee1234567890'
export const svc = (id: string): Ctx => ({ actor: { kind: 'service', id } })

export interface Rig {
  c: Collab
  notes: Array<{ person: string; text: string; workItem: string }>
  advance: (ms: number) => void
}

/** 一个开了接力的协作层：时钟可控（每次读前进 1 秒），负责人 alice，通知收集在 notes 里。 */
export function rig(over: Record<string, unknown> = {}, relay: Record<string, unknown> = {}): Rig {
  let t = Date.parse('2026-12-07T00:00:00.000Z')
  const config = makeConfig({ owners: { 'REQ-R001': 'alice', 'REQ-R002': 'alice', 'REQ-R003': 'alice' }, relay: { repos: { [REPO]: { enabled: true, ...relay } } }, ...over } as never)
  const c = createCollab(config, () => new Date((t += 1000)))
  const notes: Rig['notes'] = []
  c.relay.notify = async (p, text, workItem) => {
    notes.push({ person: p, text, workItem })
  }
  return { c, notes, advance: ms => void (t += ms) }
}

export const mrRef = (sha: string, mrId = '!204') => ({ repo: REPO, mrId, sourceSha: sha })

export async function putMr(c: Collab, wi: string, sha: string, author: Ctx = bot('wish-dev')) {
  const m = await c.store.put(author, { project: 'proj', workItem: wi, type: 'mr', content: `MR ${sha}`, ref: mrRef(sha) })
  return { m, route: (await routeAfterPut(c, author, m))?.relay }
}

export async function putReview(c: Collab, wi: string, sha: string, verdict: 'pass' | 'changes' | 'human', summary = '审核意见', by: Ctx = bot('review-bot')) {
  const m = await c.store.put(by, { project: 'proj', workItem: wi, type: 'review', ref: mrRef(sha), content: JSON.stringify({ mr: '!204', sourceSha: sha, verdict, findings: verdict === 'changes' ? [{ level: 'must', text: `要改 ${(failSeq += 1)}` }] : [], summary }) })
  return { m, route: (await routeAfterPut(c, by, m))?.relay }
}

export async function putMerge(c: Collab, wi: string, sha: string, outcome: 'merged' | 'conflict' | 'blocked' | 'rejected', extra: Record<string, unknown> = {}, by: Ctx = svc('merge-bot')) {
  const content = { outcome, reason: outcome === 'merged' ? '已合并' : '没合成', mr: '!204', by: by.actor.id, targetBranch: 'dev-test', sourceSha: sha, ...(outcome === 'merged' ? { mergedSha: MERGED } : {}), ...extra }
  const m = await c.store.put(by, { project: 'proj', workItem: wi, type: 'merge', ref: mrRef(sha), content: JSON.stringify(content) })
  return { m, route: (await routeAfterPut(c, by, m))?.relay }
}

export async function putDeploy(c: Collab, wi: string, sha: string, verdict: 'ok' | 'failed', extra: Record<string, unknown> = {}, by: Ctx = svc('deploy-bot')) {
  const m = await c.store.put(by, { project: 'proj', workItem: wi, type: 'deploy', ref: mrRef(sha), content: JSON.stringify({ verdict, env: 'test', version: MERGED, workItems: [wi], pipelineUrl: 'http://pipeline.local/1', ...extra }) })
  return { m, route: (await routeAfterPut(c, by, m))?.relay }
}

/** 每次失败的名字都不一样：同一个失败连续出现两次会被转人（契约 7.5），想测那条规则的用例自己传相同的 steps / findings。 */
let failSeq = 0

export async function putTest(c: Collab, wi: string, sha: string, verdict: 'pass' | 'fail' | 'human', summary = '测试结论', extra: Record<string, unknown> = {}, by: Ctx = svc('test-bot')) {
  const steps = verdict === 'pass' ? [{ name: '打开页面', ok: true }] : [{ name: `点保存 ${(failSeq += 1)}`, ok: false, detail: '库存数值仍显示旧值', screenshot: 'shot-1.png' }]
  const m = await c.store.put(by, { project: 'proj', workItem: wi, type: 'test', ref: mrRef(sha), content: JSON.stringify({ verdict, env: 'test', version: MERGED, sha, summary, verified: [], unverified: [], steps, links: [], ...extra }) })
  return { m, route: (await routeAfterPut(c, by, m))?.relay }
}

export const handoffsOf = (c: Collab, wi: string): Promise<Handoff[]> => c.handoffs.list({ workItem: wi })
export const step = async (c: Collab, wi: string, s: string): Promise<Handoff[]> => (await handoffsOf(c, wi)).filter(h => h.relay?.step === s)
export const open = async (c: Collab, wi: string, s: string): Promise<Handoff | undefined> => (await step(c, wi, s)).find(h => !['done', 'cancelled'].includes(h.state))
export const approveGate = (c: Collab, id: string, who = 'alice') => import('../../src/collab/relay.ts').then(r => r.decideGate(c, person(who), id, 'approve'))

/** 一路走到测试环境：mr → review pass → 关卡确认 → 合并 → 部署 → 等测试（返回时测试交接已开）。 */
export async function driveToTest(c: Collab, wi: string, sha: string, opts: { author?: Ctx; gateIndex?: () => Promise<string> } = {}): Promise<void> {
  await putMr(c, wi, sha, opts.author)
  const rv = await putReview(c, wi, sha, 'pass')
  if (rv.route?.gateId && rv.route.result === 'gate') await approveGate(c, rv.route.gateId)
  const mg = await putMerge(c, wi, sha, 'merged')
  if (mg.route?.gateId && mg.route.result === 'gate') await approveGate(c, mg.route.gateId)
  await putDeploy(c, wi, sha, 'ok')
}
export type { Manifest }
export { relayRepos }
