/** Merge / deploy / test participants for tests only (R2a writes the real ones). Real git, the real fake pipeline, specs run in a simulated browser DOM. */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DrillConfig } from '../../src/config.ts'
import { parseRef } from '../../src/contracts.ts'
import { git, GitError } from '../../src/git.ts'
import type { Handoff, ServiceClient } from '../../src/mothership.ts'
import { Participant } from '../../src/participant.ts'
import type { Delivery } from '../../src/participant.ts'
import { runSpec } from './spec-runner.ts'
import type { Spec } from './spec-runner.ts'

export function mergeActor(client: ServiceClient, config: DrillConfig, pollMs = 100): Participant {
  const handle = async (h: Handoff): Promise<Delivery> => {
    const reviewRef = parseRef(h.artifactRefs[0]!)!
    const review = (await client.getArtifact<{ mr: string; sourceSha: string }>(reviewRef, h.project)).content
    const mr = (await client.latestArtifact<{ sourceBranch: string; sha: string }>(h.workItem, 'mr', h.project))!.content
    const dir = join(config.workDir, '_merge-bot')
    if (!existsSync(join(dir, '.git'))) await git(config.workDir, ['clone', '-q', config.remote, dir])
    await git(dir, ['fetch', '-q', 'origin'])
    await git(dir, ['checkout', '-q', '-f', '-B', config.testBranch, `origin/${config.testBranch}`])
    const base = { mr: review.mr, by: 'relay-merge', sourceSha: review.sourceSha, targetBranch: config.testBranch, reviewRef: h.artifactRefs[0]! }
    try {
      await git(dir, ['merge', '--no-ff', '-q', '-m', `Merge ${review.mr} (${h.workItem}) into ${config.testBranch}`, review.sourceSha])
    } catch (error) {
      if (!(error instanceof GitError)) throw error
      await git(dir, ['merge', '--abort']).catch(() => '')
      return { type: 'merge', content: { ...base, outcome: 'conflict', reason: `conflict while merging ${mr.sourceBranch} into ${config.testBranch}` } }
    }
    await git(dir, ['push', '-q', 'origin', `HEAD:refs/heads/${config.testBranch}`])
    return { type: 'merge', content: { ...base, outcome: 'merged', reason: `merged into ${config.testBranch}`, mergedSha: await git(dir, ['rev-parse', 'HEAD']) } }
  }
  return new Participant({ role: 'merge', client, handle, pollMs })
}

export function deployActor(client: ServiceClient, config: DrillConfig, pollMs = 100): Participant {
  const handle = async (h: Handoff): Promise<Delivery> => {
    const merge = (await client.getArtifact<{ mergedSha: string; sourceSha: string }>(h.artifactRefs[0]!, h.project)).content
    const result = await new Promise<{ code: number; out: string }>(resolve => {
      execFile('bash', [config.pipeline, '--root', config.root], { maxBuffer: 5_000_000, env: { ...process.env, RELAY_ENV: config.envName, RELAY_VERSION: merge.mergedSha, RELAY_WORK_ITEMS: h.workItem } }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 30) : 0, out: stdout + stderr }))
    })
    const kind = result.code === 0 ? undefined : result.code === 10 ? 'build' : result.code === 20 ? 'infra' : 'unknown'
    return { type: 'deploy', content: { workItem: h.workItem, repo: config.repo, sha: merge.sourceSha, verdict: result.code === 0 ? 'ok' : 'failed', env: config.envName, version: merge.mergedSha, workItems: [h.workItem], ...(kind ? { failureKind: kind, reason: result.out.trim().split('\n').slice(-2).join(' | ') } : {}) } }
  }
  return new Participant({ role: 'deploy', client, handle, pollMs })
}

export function testActor(client: ServiceClient, config: DrillConfig, specsRoot: string, pollMs = 100): Participant {
  const handle = async (h: Handoff): Promise<Delivery> => {
    const deploy = (await client.getArtifact<{ version: string; env: string; repo: string; sha: string }>(h.artifactRefs[0]!, h.project)).content
    const wi = h.workItem
    const file = [join(specsRoot, `${wi}.json`), join(specsRoot, `${wi.split('.')[0]}.json`)].find(existsSync)
    if (!file) throw new Error(`no test spec for ${wi}`)
    const steps = [...(existsSync(join(specsRoot, '_smoke.json')) ? await runSpec(JSON.parse(await readFile(join(specsRoot, '_smoke.json'), 'utf8')) as Spec, config.envUrl) : []), ...(await runSpec(JSON.parse(await readFile(file, 'utf8')) as Spec, config.envUrl))]
    const live = (await (await fetch(`${config.envUrl}/version`)).json()) as { sha: string }
    const failed = steps.filter(s => !s.ok)
    const verdict = failed.length === 0 ? 'pass' : 'fail'
    return { type: 'test', content: { workItem: wi, repo: deploy.repo, sha: deploy.sha, verdict, env: deploy.env, version: deploy.version, summary: verdict === 'pass' ? 'all steps passed' : `${failed.length} step(s) failed: ${failed.map(s => s.name).join(', ')}`, verified: steps.filter(s => s.ok).map(s => s.name), unverified: [], steps, links: [], liveVersion: live.sha } }
  }
  return new Participant({ role: 'test', client, handle, pollMs })
}
