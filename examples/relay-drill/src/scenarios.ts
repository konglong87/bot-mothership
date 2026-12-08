/**
 * Scenarios A–I of plan section 7.2. Each one prepares, triggers (admin token: open work items, press the human gates), waits, and asserts
 * by reading the mothership (work item card, handoffs, artifacts, gates) and the local git / test environment.
 */
import { appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sameSha } from './contracts.ts'
import { git, isAncestor } from './git.ts'
import { ApiError } from './mothership.ts'
import { AssertionFailure, resetTestBranch, short, setSettings } from './runner.ts'
import type { ArtifactView, Run, Scenario } from './runner.ts'

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

// ---------- shared pieces ----------

async function waitMr(run: Run, wi: string, what: string, pred: (a: ArtifactView) => boolean = () => true): Promise<ArtifactView> {
  return run.waitArtifact(wi, 'mr', what, pred)
}

/** The dev bot's commit really is on the remote branch it names. */
async function checkMrIsPushed(run: Run, mr: ArtifactView): Promise<void> {
  const branch = String(mr.content.sourceBranch)
  const head = await run.remoteBranchSha(branch)
  run.check(sameSha(head, String(mr.content.sha)) || (await isAncestor(run.env.config.remote, String(mr.content.sha), `refs/heads/${branch}`)), `mr ${mr.ref} names commit ${short(mr.content.sha)} but branch ${branch} on the remote is at ${short(head)}`)
}

async function waitReview(run: Run, wi: string, mr: ArtifactView, verdict: string): Promise<ArtifactView> {
  const r = await run.waitArtifact(wi, 'review', `review of commit ${short(mr.content.sha)}`, a => sameSha(String(a.content.sourceSha), String(mr.content.sha)))
  run.check(r.content.verdict === verdict, `${r.ref} verdict is ${String(r.content.verdict)}, expected ${verdict}`)
  return r
}

async function waitMerged(run: Run, wi: string, mr: ArtifactView): Promise<ArtifactView> {
  const m = await run.waitArtifact(wi, 'merge', `merge result for commit ${short(mr.content.sha)}`, a => sameSha(String(a.content.sourceSha), String(mr.content.sha)))
  run.check(m.content.outcome === 'merged', `${m.ref} outcome is ${String(m.content.outcome)} (${String(m.content.reason ?? '')}), expected merged`)
  const { remote, testBranch } = run.env.config
  run.check(m.content.mergedSha, `${m.ref} has no mergedSha`)
  run.check(m.content.targetBranch === testBranch, `${m.ref} merged into ${String(m.content.targetBranch)}, expected ${testBranch}`)
  run.check(await isAncestor(remote, String(m.content.mergedSha), `refs/heads/${testBranch}`), `merged commit ${short(m.content.mergedSha)} is not on ${testBranch}`)
  run.check(await isAncestor(remote, String(mr.content.sha), String(m.content.mergedSha)), `merged commit ${short(m.content.mergedSha)} does not contain the reviewed commit ${short(mr.content.sha)}`)
  return m
}

async function waitDeployed(run: Run, wi: string, merge: ArtifactView): Promise<ArtifactView> {
  const d = await run.waitArtifact(wi, 'deploy', `deploy of ${short(merge.content.mergedSha)}`, a => a.content.version === merge.content.mergedSha)
  run.check(d.content.verdict === 'ok', `${d.ref} verdict is ${String(d.content.verdict)} (${String(d.content.failureKind ?? '')} ${String(d.content.reason ?? '')})`)
  run.check(d.content.env === run.env.config.envName, `${d.ref} deployed to env ${String(d.content.env)}, expected ${run.env.config.envName}`)
  return d
}

async function waitTest(run: Run, wi: string, merge: ArtifactView, verdict: 'pass' | 'fail'): Promise<ArtifactView> {
  const t = await run.waitArtifact(wi, 'test', `test of ${short(merge.content.mergedSha)}`, a => a.content.version === merge.content.mergedSha)
  run.check(t.content.verdict === verdict, `${t.ref} verdict is ${String(t.content.verdict)} (${String(t.content.summary ?? '')}), expected ${verdict}`)
  run.check(Array.isArray(t.content.steps) && t.content.steps.length > 0, `${t.ref} has no steps`)
  return t
}

/** From a pending merge gate (human mode) to the end of the chain: merge, deploy, test pass, work item done. */
async function finishForward(run: Run, wi: string, mr: ArtifactView, opts: { mergeGate?: 'human' | 'auto'; deployGate?: 'human' | 'auto' } = {}): Promise<{ merge: ArtifactView; deploy: ArtifactView; test: ArtifactView }> {
  const sha = String(mr.content.sha)
  if ((opts.mergeGate ?? 'human') === 'human') await run.step(`the owner confirms the merge of ${short(sha)}`, () => run.confirmGate(wi, 'merge', sha))
  const merge = await run.step('merge bot merges into the test branch', () => waitMerged(run, wi, mr))
  if (opts.deployGate === 'human') await run.step('the owner confirms the deployment', () => run.confirmGate(wi, 'deploy', sha))
  const deploy = await run.step('deploy bot deploys the merged version to the test environment', () => waitDeployed(run, wi, merge))
  const test = await run.step('test bot tests and passes', () => waitTest(run, wi, merge, 'pass'))
  await run.step('work item is finished and the owner is told', async () => {
    await run.waitDone(wi)
    // 9.5 / 9.6: the owner's admin inbox (GET /admin/v1/inbox → messages[].body) gets a notice "测试环境已验收" about this work item
    await run.waitFor(`the owner's inbox to hold a "测试环境已验收" notice for ${wi}`, async () => (await run.env.admin.inbox()).some(m => m.workItem === wi && m.body.includes('测试环境已验收')))
  })
  return { merge, deploy, test }
}

async function envRejectsBadReading(run: Run): Promise<void> {
  const res = await fetch(`${run.env.config.envUrl}/api/readings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: 150, note: 'drill' }) })
  run.check(res.status === 400, `the test environment still accepts a reading of 150 (status ${res.status}): the fix is not live`)
}

async function handoffCounts(run: Run, wi: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  for (const h of await run.handoffs(wi)) out[h.assignee.role ?? h.assignee.kind] = (out[h.assignee.role ?? h.assignee.kind] ?? 0) + 1
  return out
}

/** Old conclusions about an earlier commit are marked superseded (and none of them still counts). */
async function checkSuperseded(run: Run, wi: string, refs: string[]): Promise<void> {
  await run.waitFor(`${refs.join(', ')} to be marked superseded`, async () => {
    const all = await run.artifacts(wi)
    return refs.every(r => all.find(a => a.ref === r)?.status === 'superseded')
  })
}

// ---------- A ----------

const A: Scenario = {
  id: 'A',
  title: 'Forward, one pass',
  async run(run) {
    const wi = await run.step('open work item TOY-1', () => run.openWorkItem('TOY-1'))
    const mr = await run.step('dev bot delivers an mr (commit pushed to the remote)', async () => {
      const a = await waitMr(run, wi, 'mr from the dev bot')
      await checkMrIsPushed(run, a)
      return a
    })
    await run.step('reviewer passes that commit', () => waitReview(run, wi, mr, 'pass'))
    await run.step('the chain stops and waits for the owner before merging (human gate)', async () => {
      await run.waitGate(wi, 'merge', String(mr.content.sha))
      await sleep(run.env.pollMs * 3)
      run.check((await run.artifacts(wi, 'merge')).length === 0, 'a merge happened without the owner confirming it')
    })
    await finishForward(run, wi, mr)
    await run.step('nothing else happened: one round of each, no deploy gate, the fix is live', async () => {
      const counts = await handoffCounts(run, wi)
      run.check(counts.dev === 1 && counts.review === 1 && counts.merge === 1 && counts.deploy === 1 && counts.test === 1, `expected one handoff per step, got ${JSON.stringify(counts)}`)
      run.check(!(await run.gates(wi)).some(g => g.kind === 'deploy'), 'a deploy gate appeared although deployment is automatic')
      await envRejectsBadReading(run)
    })
  }
}

// ---------- B ----------

const B: Scenario = {
  id: 'B',
  title: 'Review sends it back → rework → forward',
  async run(run) {
    const wi = await run.step('open work item TOY-1 (reviewer script: changes, then pass)', async () => {
      const w = await run.openWorkItem('TOY-1')
      run.env.reviewer.script(['changes', 'pass'], w)
      return w
    })
    const mr1 = await run.step('dev bot delivers the first mr', () => waitMr(run, wi, 'first mr'))
    const rv1 = await run.step('reviewer asks for changes', () => waitReview(run, wi, mr1, 'changes'))
    await run.step('the work goes back to the dev bot with the review attached', async () => {
      const dev = await run.waitFor('a rework handoff for dev', async () => (await run.handoffs(wi)).find(h => h.assignee.role === 'dev' && h.artifactRefs.includes(rv1.ref)))
      run.check(dev.assignee.kind !== 'person', 'the rework went to a person instead of the dev bot')
    })
    const mr2 = await run.step('dev bot pushes a new commit and delivers a new mr', async () => {
      const a = await waitMr(run, wi, 'second mr', x => x.version > mr1.version)
      run.check(!sameSha(String(a.content.sha), String(mr1.content.sha)), 'the new mr has the same commit as the old one')
      run.check(String(a.content.reworkOf) === rv1.ref, `the dev bot did not say it was working on ${rv1.ref} (reworkOf=${String(a.content.reworkOf)})`)
      await checkMrIsPushed(run, a)
      return a
    })
    await run.step('the old review is void; the new commit is reviewed again and passes', async () => {
      await checkSuperseded(run, wi, [rv1.ref])
      await waitReview(run, wi, mr2, 'pass')
    })
    await run.step('no gate or merge ever existed for the old commit', async () => {
      const gates = await run.gates(wi)
      run.check(!gates.some(g => g.sha && sameSha(g.sha, String(mr1.content.sha))), 'a gate was opened for the old commit')
      run.check(!(await run.artifacts(wi, 'merge')).some(m => sameSha(String(m.content.sourceSha), String(mr1.content.sha))), 'the old commit was merged')
    })
    await finishForward(run, wi, mr2)
    await run.step('exactly two review rounds', async () => run.check((await handoffCounts(run, wi)).review === 2, 'expected 2 review handoffs'))
  }
}

// ---------- C ----------

const C: Scenario = {
  id: 'C',
  title: 'End-to-end test sends it back → rework → forward',
  async run(run) {
    const wi = await run.step('open work item TOY-2 (dev bot gets it right on the 2nd attempt)', async () => {
      const w = await run.openWorkItem('TOY-2')
      run.env.dev.setCorrectOnRound(2, w)
      return w
    })
    const mr1 = await run.step('dev bot delivers the first (wrong) mr', () => waitMr(run, wi, 'first mr'))
    await run.step('review passes, owner confirms the merge', async () => {
      await waitReview(run, wi, mr1, 'pass')
      await run.confirmGate(wi, 'merge', String(mr1.content.sha))
    })
    const merge1 = await run.step('merge and deploy succeed', async () => {
      const m = await waitMerged(run, wi, mr1)
      await waitDeployed(run, wi, m)
      return m
    })
    const test1 = await run.step('the end-to-end test fails and says why (steps)', async () => {
      const t = await waitTest(run, wi, merge1, 'fail')
      const failed = (t.content.steps as Array<{ name: string; ok: boolean; detail?: string; screenshot?: string }>).filter(s => !s.ok)
      run.check(failed.length > 0, `${t.ref} failed but no step is marked failed`)
      run.warnUnless(failed.every(s => s.screenshot), `${t.ref}: failed steps carry no screenshot (${failed.map(s => s.name).join(', ')})`)
      return t
    })
    const mr2 = await run.step('the work goes back to the dev bot with the test result; it pushes a new commit', async () => {
      await run.waitFor('a rework handoff for dev', async () => (await run.handoffs(wi)).find(h => h.assignee.role === 'dev' && h.artifactRefs.includes(test1.ref)))
      const a = await waitMr(run, wi, 'second mr', x => x.version > mr1.version)
      run.check(!sameSha(String(a.content.sha), String(mr1.content.sha)), 'the new mr has the same commit as the old one')
      run.check(String(a.content.reworkOf) === test1.ref, `the dev bot did not say it was working on ${test1.ref} (reworkOf=${String(a.content.reworkOf)})`)
      const failedName = (test1.content.steps as Array<{ name: string; ok: boolean }>).find(s => !s.ok)!.name
      run.check(String(a.content.reason ?? '').includes(failedName), `the dev bot's reason does not mention the failed step "${failedName}": ${String(a.content.reason)}`)
      return a
    })
    await run.step('all old conclusions (review, merge, deploy, test of the old commit) are void', () => checkSuperseded(run, wi, [`${wi}/review@v1`, `${wi}/merge@v1`, `${wi}/deploy@v1`, test1.ref]))
    await run.step('new review → new gate for the new commit', async () => {
      await waitReview(run, wi, mr2, 'pass')
      const g = await run.waitGate(wi, 'merge', String(mr2.content.sha))
      run.check(!g.sha || !sameSha(g.sha, String(mr1.content.sha)), 'the new gate is about the old commit')
    })
    const done = await finishForward(run, wi, mr2)
    await run.step('the second round really used the new commit, and the fix is live', async () => {
      run.check(!sameSha(String(done.merge.content.mergedSha), String(merge1.content.mergedSha)), 'both rounds merged the same commit')
      run.check((await run.fileOnBranch(run.env.config.testBranch, 'public/app.js')).includes('await loadList()'), 'the test branch does not contain the TOY-2 fix')
    })
  }
}

// ---------- D ----------

async function repeatedTestFailures(run: Run, limit: number, label: string): Promise<void> {
  const wi = await run.step(`open work item TOY-2 (the dev bot never gets it right); test rounds limit = ${limit}`, async () => {
    await setSettings(run.env, s => ({ ...s, rounds: { ...s.rounds, test: limit } }))
    const w = await run.openWorkItem('TOY-2', label)
    run.env.dev.setCorrectOnRound(99, w)
    return w
  })
  const confirmed = new Set<string>()
  await run.step(`run the loop until the chain stops by itself (at most ${limit + 1} rounds)`, async () => {
    for (let round = 1; round <= limit + 1; round++) {
      const next = await run.waitFor(`round ${round}: a merge gate or a handoff to a person`, async () => {
        const handoffs = await run.handoffs(wi)
        if (handoffs.some(h => h.assignee.kind === 'person' && h.state !== 'done')) return 'human' as const
        return (await run.gates(wi, 'pending')).find(g => g.kind === 'merge' && !confirmed.has(g.id))
      })
      if (next === 'human') return
      await run.env.admin.confirmGate(next.id)
      confirmed.add(next.id)
      run.event('human', `confirmed merge gate ${next.id} (round ${round})`)
      await run.waitArtifact(wi, 'test', `test result of round ${round}`, a => a.version === round)
    }
    throw new AssertionFailure(`the loop did not stop after ${limit + 1} rounds`)
  })
  await run.step(`the chain stopped after ${limit} failed tests and the work item went to a person`, async () => {
    const tests = await run.artifacts(wi, 'test')
    run.check(tests.length === limit && tests.every(t => t.content.verdict === 'fail'), `expected ${limit} failed tests, got ${tests.map(t => String(t.content.verdict)).join(', ')}`)
    const handoffs = await run.handoffs(wi)
    run.check(handoffs.some(h => h.assignee.kind === 'person'), 'no handoff to a person')
    run.check(handoffs.filter(h => h.assignee.role === 'dev').length === limit, `expected ${limit} dev handoffs (1 first + ${limit - 1} reworks), got ${handoffs.filter(h => h.assignee.role === 'dev').length}`)
    const card = await run.env.admin.workItem(wi)
    run.check(card?.item.status?.kind !== 'done', 'the work item is marked done although the tests never passed')
    await sleep(run.env.pollMs * 4)
    run.check((await run.artifacts(wi, 'mr')).length === limit, 'the dev bot kept going after the limit')
  })
  await run.step('every round left its reason (steps) for the person to read', async () => {
    const tests = await run.artifacts(wi, 'test')
    for (const t of tests) run.check(String(t.content.summary ?? '') !== '' && Array.isArray(t.content.steps) && t.content.steps.some((s: { ok: boolean }) => !s.ok), `${t.ref} has no readable failure reason`)
  })
}

const D: Scenario = {
  id: 'D',
  title: 'Test keeps failing → stop and hand to a person (limit 3, then limit 2)',
  async run(run) {
    await repeatedTestFailures(run, 3, '3')
    await run.step('start over: test branch back to main, dev bot script reset', async () => {
      await resetTestBranch(run.env)
      run.env.dev.reset()
    })
    await repeatedTestFailures(run, 2, '2')
  }
}

// ---------- E ----------

const E: Scenario = {
  id: 'E',
  title: 'Someone tries to merge on an old verdict while the commit has changed',
  async run(run) {
    const wi = await run.step('open work item TOY-1; reviewer passes; the merge gate is waiting', async () => {
      const w = await run.openWorkItem('TOY-1')
      const first = await waitMr(run, w, 'first mr')
      await waitReview(run, w, first, 'pass')
      return w
    })
    const mr1 = (await run.currentMr(wi))!
    const gate1 = await run.step('the old merge gate (commit 1) is pending', () => run.waitGate(wi, 'merge', String(mr1.content.sha)))
    const mr2 = await run.step('the developer pushes another commit meanwhile (new mr)', async () => {
      const delivery = await run.env.dev.produce(wi, run.env.project, { extra: true })
      await run.env.devClient.putArtifact({ project: run.env.project, workItem: wi, type: 'mr', content: delivery.content, ...(delivery.ref ? { ref: delivery.ref } : {}) })
      run.event('developer', `pushed commit ${short((delivery.content as { sha: string }).sha)} on top of ${short(mr1.content.sha)}`)
      return waitMr(run, wi, 'second mr', x => x.version > mr1.version)
    })
    await run.step('the old review and the old gate are void', async () => {
      await checkSuperseded(run, wi, [`${wi}/review@v1`])
      await run.waitFor('the old gate to stop being pending', async () => (await run.gates(wi)).find(g => g.id === gate1.id)?.state !== 'pending')
    })
    await run.step('pressing "confirm" on the old gate is refused (the verdict is about an older commit)', async () => {
      let refused: ApiError | undefined
      try {
        await run.env.admin.confirmGate(gate1.id, 'relay drill: trying to merge on an old verdict')
      } catch (error) {
        if (!(error instanceof ApiError)) throw error
        refused = error
      }
      if (!refused) throw new AssertionFailure(`the mothership accepted a confirmation of the old gate ${gate1.id}`)
      run.check(refused.status >= 400 && refused.status < 500, `expected a 4xx refusal, got ${refused.status}`)
      run.event('human', `tried to confirm old gate ${gate1.id}: refused (${refused.status})`)
      run.check(!(await run.artifacts(wi, 'merge')).some(m => sameSha(String(m.content.sourceSha), String(mr1.content.sha))), 'the old commit was merged anyway')
    })
    await run.step('the new commit goes through review again and the chain finishes on it', async () => {
      await waitReview(run, wi, mr2, 'pass')
      await finishForward(run, wi, mr2)
    })
  }
}

// ---------- F ----------

interface Interval {
  start: number
  end: number
  ref: string
  code: number
}

async function pipelineRuns(run: Run, since: number): Promise<Interval[]> {
  const text = await readFile(join(run.env.config.deployDir, 'history.log'), 'utf8').catch(() => '')
  const open = new Map<string, { start: number; ref: string }>()
  const out: Interval[] = []
  for (const line of text.trim().split('\n').filter(Boolean)) {
    const [kind, pid, ms, ref, code] = line.split(' ')
    if (kind === 'start') open.set(pid!, { start: Number(ms), ref: ref! })
    if (kind === 'end') {
      const s = open.get(pid!)
      open.delete(pid!)
      if (s && s.start >= since) out.push({ start: s.start, end: Number(ms), ref: s.ref, code: Number(code) })
    }
  }
  return out
}

const F: Scenario = {
  id: 'F',
  title: 'Two work items reach deployment together',
  async run(run) {
    const t0 = Date.now()
    const [w1, w2] = await run.step('make the pipeline slow (3 s) and open TOY-1 and TOY-2 at the same time', async () => {
      await appendFile(join(run.env.config.injectDir, 'delay-sec'), '3')
      return Promise.all([run.openWorkItem('TOY-1', '1'), run.openWorkItem('TOY-2', '2')])
    })
    const [mr1, mr2] = await run.step('both get an mr and a passing review; the owner confirms both merges back to back', async () => {
      const mrs = await Promise.all([waitMr(run, w1, 'mr'), waitMr(run, w2, 'mr')])
      await Promise.all([waitReview(run, w1, mrs[0], 'pass'), waitReview(run, w2, mrs[1], 'pass')])
      await Promise.all([run.waitGate(w1, 'merge'), run.waitGate(w2, 'merge')])
      await run.confirmGate(w1, 'merge')
      await run.confirmGate(w2, 'merge')
      return mrs
    })
    await run.step('both merges land and both reach the test result', async () => {
      const [m1, m2] = await Promise.all([waitMerged(run, w1, mr1), waitMerged(run, w2, mr2)])
      await Promise.all([waitDeployed(run, w1, m1), waitDeployed(run, w2, m2)])
      await Promise.all([run.waitArtifact(w1, 'test', 'test result', a => a.content.version === m1.content.mergedSha), run.waitArtifact(w2, 'test', 'test result', a => a.content.version === m2.content.mergedSha)])
    })
    await run.step('the environment was deployed one version at a time (pipeline log shows no overlap, no "two at once" failure)', async () => {
      const runs = (await pipelineRuns(run, t0)).sort((a, b) => a.start - b.start)
      run.check(runs.length >= 2, `expected at least 2 pipeline runs, found ${runs.length}`)
      run.check(runs.every(r => r.code === 0), `a pipeline run failed: ${runs.map(r => `${short(r.ref)}=${r.code}`).join(' ')} (exit 30 = two ran at once)`)
      for (let i = 1; i < runs.length; i++) run.check(runs[i]!.start >= runs[i - 1]!.end, `deployments overlapped: ${short(runs[i - 1]!.ref)} ended ${runs[i - 1]!.end}, ${short(runs[i]!.ref)} started ${runs[i]!.start}`)
    })
    await run.step('the mothership agrees: the two deploy handoffs were never in progress at the same time', async () => {
      const spans: Array<{ wi: string; from: number; to: number }> = []
      for (const wi of [w1, w2]) {
        for (const h of (await run.handoffs(wi)).filter(x => x.assignee.role === 'deploy')) {
          const from = h.history.find(t => t.to === 'in_progress')?.at
          const to = h.history.filter(t => t.from === 'in_progress').at(-1)?.at
          if (from && to) spans.push({ wi, from: Date.parse(from), to: Date.parse(to) })
        }
      }
      spans.sort((a, b) => a.from - b.from)
      run.check(spans.length >= 2, `found ${spans.length} finished deploy handoffs, expected at least 2`)
      for (let i = 1; i < spans.length; i++) run.check(spans[i]!.from >= spans[i - 1]!.to, `deploy handoffs of ${spans[i - 1]!.wi} and ${spans[i]!.wi} overlapped`)
    })
    await run.step('both work items finish (the test environment is shared: each test must still see its own version)', async () => {
      await Promise.all([run.waitDone(w1), run.waitDone(w2)])
    })
  }
}

// ---------- G ----------

const G: Scenario = {
  id: 'G',
  title: 'Merge conflict → back to the developer → forward',
  async run(run) {
    const wi = await run.step('a teammate pushes a conflicting change to the test branch; open work item TOY-1', async () => {
      const { seedDir, testBranch } = run.env.config
      await git(seedDir, ['fetch', '-q', 'origin'])
      await git(seedDir, ['checkout', '-q', '-f', '-B', 'teammate', `origin/${testBranch}`])
      const file = join(seedDir, 'server.js')
      const text = await readFile(file, 'utf8')
      const line = "if (Number.isNaN(value) || (value < 0 && value > 100)) return { error: 'value must be between 0 and 100' }"
      run.check(text.includes(line), 'the toy code is not the expected one (cannot set up the conflict)')
      const { writeFile } = await import('node:fs/promises')
      await writeFile(file, text.replace(line, `${line} // TODO: tighten the range (teammate)`))
      await git(seedDir, ['commit', '-q', '-am', 'Teammate: note on the range check'], { GIT_AUTHOR_NAME: 'teammate', GIT_COMMITTER_NAME: 'teammate' })
      await git(seedDir, ['push', '-q', 'origin', `teammate:refs/heads/${testBranch}`])
      run.event('teammate', `pushed a change to the same line on ${testBranch}`)
      return run.openWorkItem('TOY-1')
    })
    const mr1 = await run.step('dev bot delivers an mr; review passes; the owner confirms the merge', async () => {
      const a = await waitMr(run, wi, 'first mr')
      await waitReview(run, wi, a, 'pass')
      await run.confirmGate(wi, 'merge', String(a.content.sha))
      return a
    })
    const merge1 = await run.step('the merge bot reports a conflict (and does not push anything)', async () => {
      const m = await run.waitArtifact(wi, 'merge', 'merge result', a => sameSha(String(a.content.sourceSha), String(mr1.content.sha)))
      run.check(m.content.outcome === 'conflict', `${m.ref} outcome is ${String(m.content.outcome)}, expected conflict`)
      run.check(String(m.content.reason ?? '') !== '', `${m.ref} gives no reason`)
      run.check(!m.content.mergedSha, `${m.ref} has a mergedSha although it conflicted`)
      return m
    })
    const mr2 = await run.step('the work goes back to the dev bot with the merge result; it brings in the test branch and pushes again', async () => {
      await run.waitFor('a rework handoff for dev', async () => (await run.handoffs(wi)).find(h => h.assignee.role === 'dev' && h.artifactRefs.includes(merge1.ref)))
      const a = await waitMr(run, wi, 'second mr', x => x.version > mr1.version)
      run.check(String(a.content.reworkOf) === merge1.ref, `the dev bot did not say it was working on ${merge1.ref}`)
      run.check(!sameSha(String(a.content.sha), String(mr1.content.sha)), 'the new mr has the same commit')
      return a
    })
    await run.step('review again, merge again, deploy, test, finished', async () => {
      await waitReview(run, wi, mr2, 'pass')
      await finishForward(run, wi, mr2)
      run.check((await run.fileOnBranch(run.env.config.testBranch, 'server.js')).includes('value < 0 || value > 100'), 'the test branch does not contain the TOY-1 fix')
      await envRejectsBadReading(run)
    })
  }
}

// ---------- H ----------

const H: Scenario = {
  id: 'H',
  title: 'Gate settings: merge automatic, deployment needs a person; rejecting a gate goes to a person',
  async run(run) {
    const wi = await run.step('set merge = auto, deploy = human on the web settings; open TOY-1', async () => {
      await setSettings(run.env, s => ({ ...s, gates: { merge: 'auto', deploy: 'human' } }))
      return run.openWorkItem('TOY-1')
    })
    const mr = await run.step('mr delivered and reviewed', async () => {
      const a = await waitMr(run, wi, 'mr')
      await waitReview(run, wi, a, 'pass')
      return a
    })
    const merge = await run.step('the merge happens by itself, with no merge gate', async () => {
      const m = await waitMerged(run, wi, mr)
      run.check(!(await run.gates(wi)).some(g => g.kind === 'merge'), 'a merge gate was opened although merge is automatic')
      return m
    })
    await run.step('the chain stops at the deploy gate: nothing is deployed until the owner confirms', async () => {
      await run.waitGate(wi, 'deploy', String(mr.content.sha))
      await sleep(run.env.pollMs * 3)
      run.check((await run.artifacts(wi, 'deploy')).length === 0, 'a deployment happened without the owner confirming it')
    })
    await run.step('the owner confirms; deploy, test and finish', async () => {
      await run.confirmGate(wi, 'deploy', String(mr.content.sha))
      await waitDeployed(run, wi, merge)
      await waitTest(run, wi, merge, 'pass')
      await run.waitDone(wi)
    })
    const wi2 = await run.step('a second work item: the owner REJECTS the deploy gate (with a reason)', async () => {
      const w = await run.openWorkItem('TOY-1', 'r')
      const mr2 = await waitMr(run, w, 'mr')
      await waitReview(run, w, mr2, 'pass')
      const gate = await run.waitGate(w, 'deploy', String(mr2.content.sha))
      let missing: ApiError | undefined
      try {
        await run.env.admin.rejectGate(gate.id, '')
      } catch (error) {
        if (!(error instanceof ApiError)) throw error
        missing = error
      }
      if (!missing) throw new AssertionFailure('rejecting a gate without a reason was accepted (a reason is required)')
      await run.env.admin.rejectGate(gate.id, 'relay drill: not now, the environment is needed for something else')
      run.event('human', `rejected deploy gate ${gate.id} with a reason`)
      return w
    })
    await run.step('after a rejection the work item goes to a person: no deployment, no automatic return to the dev bot', async () => {
      await run.waitFor('a handoff to a person', async () => (await run.handoffs(wi2)).find(h => h.assignee.kind === 'person'))
      await sleep(run.env.pollMs * 4)
      const hs = await run.handoffs(wi2)
      run.check(hs.filter(h => h.assignee.role === 'dev').length === 1, 'the rejection sent the work back to the dev bot')
      run.check((await run.artifacts(wi2, 'deploy')).length === 0, 'something was deployed after the owner rejected')
      run.check((await run.gates(wi2)).find(g => g.kind === 'deploy')?.state === 'rejected', 'the gate is not marked rejected')
    })
  }
}

// ---------- I ----------

const I: Scenario = {
  id: 'I',
  title: 'A step has nobody answering (reviewer offline) → no deadlock',
  async run(run) {
    const wi = await run.step(`the reviewer goes offline; a routed handoff may wait at most ${run.env.offlineTimeoutSec} s; open TOY-1`, async () => {
      await setSettings(run.env, s => ({ ...s, routedTimeoutSec: run.env.offlineTimeoutSec }))
      run.env.reviewer.participant.pause()
      run.event('drill', 'reviewer stopped answering')
      return run.openWorkItem('TOY-1')
    })
    await run.step('dev bot delivers an mr; the review handoff sits unclaimed', async () => {
      await waitMr(run, wi, 'mr')
      await run.waitFor('a review handoff', async () => (await run.handoffs(wi)).find(h => h.assignee.role === 'review'))
    })
    await run.step(`within ${run.env.offlineTimeoutSec + run.env.offlineGraceSec} s the mothership reroutes it to another reviewer or hands the work item to a person`, async () => {
      const outcome = await run.waitFor('the review handoff to be rerouted or escalated', async () => {
        const hs = await run.handoffs(wi)
        const review = hs.filter(h => h.assignee.role === 'review')
        if (hs.some(h => h.assignee.kind === 'person' && h.state !== 'done')) return 'a person was asked' as const
        if (review.length > 1) return 'a second review handoff was created (rerouted)' as const
        if (review[0] && review[0].state !== 'routed') return `the review handoff is now ${review[0].state}` as const
        return undefined
      }, (run.env.offlineTimeoutSec + run.env.offlineGraceSec) * 1000)
      run.event('mothership', outcome)
      const card = await run.env.admin.workItem(wi)
      run.check(card?.item.status?.kind !== 'done', 'the work item finished although nobody reviewed it')
    })
    await run.step('the reviewer comes back; the work item can still be completed or at least is not stuck silently', async () => {
      run.env.reviewer.participant.resume()
      const card = await run.env.admin.workItem(wi)
      run.warnUnless(card?.item.status?.kind && card.item.status.kind !== 'active', `the card still says "active" (${String(card?.item.status?.kind)}) — check that a human can see why it is stuck`)
    })
  }
}

export const SCENARIOS: readonly Scenario[] = [A, B, C, D, E, F, G, H, I]
