// Plan 9.7 ④: a service that reports `failed` or `blocked` with only a reason (no artifactRefs) must send the work item to a person at once,
// not leave the handoff hanging until the timeout sweep. Run it with NO drill dev bot / reviewer running (it plays both roles by hand).
// Usage: node evidence/failed-without-refs.mjs --mothership URL --root DRILL_ROOT   (env: RELAY_DRILL_ADMIN_TOKEN, RELAY_DRILL_DEV_TOKEN, RELAY_DRILL_REVIEW_TOKEN)
import { parseArgs } from 'node:util'
import { loadDrillConfig } from '../src/config.ts'
import { AdminClient, ServiceClient } from '../src/mothership.ts'
const { values } = parseArgs({ options: { mothership: { type: 'string' }, root: { type: 'string' } } })
const cfg = loadDrillConfig(values.root)
const url = values.mothership.replace(/\/+$/, '')
const devTok = process.env.RELAY_DRILL_DEV_TOKEN
const revTok = process.env.RELAY_DRILL_REVIEW_TOKEN
const dev = new ServiceClient(url, devTok)
const rev = new ServiceClient(url, revTok)
const admin = new AdminClient(url, process.env.RELAY_DRILL_ADMIN_TOKEN)
const tag = Date.now().toString(36).slice(-5)
let failed = 0
const check = (name, ok, detail) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`) }
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function open(id) {
  const ref = await dev.putArtifact({ project: 'toy', workItem: id, type: 'plan', content: { workItem: id, repo: cfg.repo, bug: 'TOY-1', title: 'probe', baseBranch: cfg.mainBranch }, repo: cfg.repo })
  await admin.confirmArtifact(id, 'plan', Number(/@v(\d+)$/.exec(ref)[1]))
}
async function waitHandoff(client, role, id) {
  for (let i = 0; i < 40; i++) {
    const h = (await client.listHandoffs(role)).find(x => x.workItem === id)
    if (h) return h
    await sleep(250)
  }
  throw new Error(`no ${role} handoff for ${id}`)
}
async function personHandoffWithin(id, ms) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const p = (await admin.handoffs(id)).find(h => h.assignee.kind === 'person' && h.state !== 'cancelled')
    if (p) return { p, took: Date.now() - t0 }
    await sleep(200)
  }
  return undefined
}

// P1: the reviewer claims the review handoff and reports `failed`, leaving out artifactRefs completely (raw request, key absent)
const p1 = `TOY-1.P1.${tag}`
await open(p1)
const d1 = await waitHandoff(dev, 'dev', p1)
await dev.claim(d1.id)
const mrRef = await dev.putArtifact({ project: 'toy', workItem: p1, type: 'mr', content: { workItem: p1, repo: cfg.repo, sha: 'abc1234def56', mr: '!900', url: 'https://codeup.example.com/x', sourceBranch: 'fix/probe' }, ref: { repo: cfg.repo, mrId: '!900', sourceSha: 'abc1234def56' } })
await dev.transition(d1.id, 'done', 'dev finished', [mrRef])
const r1 = await waitHandoff(rev, 'review', p1)
check('P1 the review handoff is routed to the review service', r1.state === 'routed')
await rev.claim(r1.id)
const res = await fetch(`${url}/v1/service/handoffs/${encodeURIComponent(r1.id)}/transition`, { method: 'POST', headers: { authorization: `Bearer ${revTok}`, 'content-type': 'application/json' }, body: JSON.stringify({ to: 'failed', reason: 'probe: the review service cannot finish and has nothing to hand in' }) })
check('P1 `failed` with only a reason (no artifactRefs key) is accepted', res.ok, `status ${res.status}`)
const h1 = (await admin.handoffs(p1)).find(h => h.id === r1.id)
check('P1 the handoff is `failed` (not stuck in_progress)', h1?.state === 'failed', `state ${h1?.state}`)
const person1 = await personHandoffWithin(p1, 4000)
check('P1 a person handoff exists within 4 s (immediately, not at the 30 min timeout)', Boolean(person1), person1 ? `found after ${person1.took} ms of polling; reason: ${person1.p.history.at(-1)?.reason ?? ''}` : 'none')

// P2: the same for `blocked`, with an empty artifactRefs list, on a fresh work item's review step
const p2 = `TOY-1.P2.${tag}`
await open(p2)
const d2 = await waitHandoff(dev, 'dev', p2)
await dev.claim(d2.id)
const mr2 = await dev.putArtifact({ project: 'toy', workItem: p2, type: 'mr', content: { workItem: p2, repo: cfg.repo, sha: 'fed4321cba98', mr: '!901', url: 'https://codeup.example.com/y', sourceBranch: 'fix/probe2' }, ref: { repo: cfg.repo, mrId: '!901', sourceSha: 'fed4321cba98' } })
await dev.transition(d2.id, 'done', 'dev finished', [mr2])
const r2 = await waitHandoff(rev, 'review', p2)
await rev.claim(r2.id)
let ok2 = true
try { await rev.transition(r2.id, 'blocked', 'probe: cannot review, the repository is not reachable', []) } catch (e) { ok2 = false; console.log(String(e.message)) }
check('P2 `blocked` with only a reason (empty artifactRefs) is accepted', ok2)
const person2 = await personHandoffWithin(p2, 4000)
check('P2 a person handoff exists within 4 s', Boolean(person2), person2 ? person2.p.history.at(-1)?.reason ?? '' : 'none')

// P3 (observation, not asserted): the very first dev handoff, opened by the confirmed plan, has no merge request yet. The mothership does not track it as a relay step.
const p3 = `TOY-1.P3.${tag}`
await open(p3)
const d3 = await waitHandoff(dev, 'dev', p3)
await dev.claim(d3.id)
await dev.transition(d3.id, 'blocked', 'probe: the developer cannot start', [])
const person3 = await personHandoffWithin(p3, 4000)
console.log(`INFO  P3 dev handoff blocked before any mr exists: ${person3 ? 'a person handoff was opened' : 'no person handoff (the first dev handoff is not supervised as a relay step)'}`)

console.log(failed ? `\n${failed} probe check(s) failed` : '\nall probe checks passed')
process.exit(failed ? 1 : 0)
