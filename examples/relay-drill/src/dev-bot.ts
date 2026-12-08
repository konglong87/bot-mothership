import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DrillConfig } from './config.ts'
import { oneLine, parseRef } from './contracts.ts'
import type { MrContent, PlanContent } from './contracts.ts'
import { FIX_BOOK, FixError, applyFix } from './fixes.ts'
import { git, remoteBranchSha } from './git.ts'
import type { Handoff, ServiceClient } from './mothership.ts'
import { Participant } from './participant.ts'
import type { Delivery } from './participant.ts'

export interface DevBotOptions {
  client: ServiceClient
  config: DrillConfig
  /** The attempt (1 = first try) at which the bot finally fixes the bug. Default 1 = right the first time. */
  correctOnRound?: number
  pollMs?: number
  log?: (event: Record<string, unknown>) => void
}

const ATTEMPT_PREFIX = '[drill-dev] attempt'

/**
 * The scripted "developer" of the drill (role `dev`, service channel of 9.4).
 *  - first handoff (a confirmed plan): cut `fix/<workItem>` from the base branch, edit, push, hand in an `mr`;
 *  - rework handoff (review / test / deploy / merge artifact attached): read why, push one more commit on the same branch, hand in a new `mr` with the new sha.
 * The attempt number is counted from the commits on the remote branch, so a restarted bot carries on correctly.
 * No model: whether an attempt is right or wrong is decided only by `correctOnRound` (per work item or default).
 */
export class DevBot {
  readonly participant: Participant
  private readonly o: DevBotOptions
  private readonly correctOn = new Map<string, number>()
  private defaultCorrectOn: number

  constructor(o: DevBotOptions) {
    this.o = o
    this.defaultCorrectOn = o.correctOnRound ?? 1
    this.participant = new Participant({ role: 'dev', client: o.client, handle: h => this.handle(h), ...(o.pollMs ? { pollMs: o.pollMs } : {}), ...(o.log ? { log: o.log } : {}) })
  }

  /** From which attempt on the fix is right, for one work item (or the default when `workItem` is omitted). */
  setCorrectOnRound(round: number, workItem?: string): void {
    if (workItem) this.correctOn.set(workItem, round)
    else this.defaultCorrectOn = round
  }

  reset(): void {
    this.correctOn.clear()
    this.defaultCorrectOn = this.o.correctOnRound ?? 1
  }

  private branchOf(workItem: string): string {
    return `fix/${workItem}`
  }

  private mrIdOf(workItem: string): string {
    return `!${100 + (Number(/(\d+)/.exec(workItem)?.[1]) || 0)}`
  }

  private async handle(h: Handoff): Promise<Delivery> {
    // Never rely on the order of artifactRefs (the mothership sends [mr, <conclusion that sent it back>]): find the conclusion by TYPE
    const refs = h.artifactRefs.map(parseRef).filter(r => r !== undefined)
    const ref = refs.find(r => ['review', 'merge', 'deploy', 'test'].includes(r.type)) ?? refs.find(r => r.type === 'plan')
    let reason = ''
    let mergeTarget: string | undefined
    if (ref && ref.type !== 'plan') {
      const trigger = await this.o.client.getArtifact(ref, h.project)
      reason = describeReason(ref.type, trigger.content)
      if (ref.type === 'merge') mergeTarget = String((trigger.content as { targetBranch?: unknown }).targetBranch ?? this.o.config.testBranch)
    }
    return this.produce(h.workItem, h.project, { ...(ref && ref.type !== 'plan' ? { reworkOf: `${ref.workItem}/${ref.type}@v${ref.version}` } : {}), reason, ...(mergeTarget ? { mergeTarget } : {}) })
  }

  /**
   * Make one more commit for the work item and return the `mr` delivery. Also callable directly (scenario E: "the developer pushes again by themselves").
   */
  async produce(workItem: string, project: string, how: { reworkOf?: string; reason?: string; mergeTarget?: string; extra?: boolean } = {}): Promise<Delivery> {
    const { config } = this.o
    const plan = (await this.o.client.latestArtifact<PlanContent>(workItem, 'plan', project))?.content
    if (!plan) throw new Error(`${workItem} has no plan artifact to work from`)
    const fix = FIX_BOOK[plan.bug]
    if (!fix) throw new Error(`the fix book has no entry for ${plan.bug}`)
    const branch = this.branchOf(workItem)
    const dir = join(config.workDir, workItem)
    if (!existsSync(join(dir, '.git'))) await git(config.workDir, ['clone', '-q', config.remote, dir])
    await git(dir, ['fetch', '-q', 'origin'])
    const existing = await remoteBranchSha(config.remote, branch)
    await git(dir, ['checkout', '-q', '-f', '-B', branch, existing ? `origin/${branch}` : `origin/${plan.baseBranch}`])

    // attempts so far = our own commits on the branch
    const attempt = existing ? (await git(dir, ['log', '--format=%s', `origin/${plan.baseBranch}..HEAD`])).split('\n').filter(s => s.startsWith(ATTEMPT_PREFIX)).length + 1 : 1
    const correctOn = this.correctOn.get(workItem) ?? this.defaultCorrectOn
    const right = attempt >= correctOn && !how.extra

    if (how.mergeTarget) await git(dir, ['merge', '-q', '-X', 'ours', '--no-edit', `origin/${how.mergeTarget}`]) // conflict with the test branch: bring it in, keep our side
    // an "extra" commit (someone pushes again on their own) must not touch the code
    if (!how.extra) {
      const path = join(dir, fix.file)
      const after = applyFix(await readFile(path, 'utf8'), fix, right ? 'right' : 'wrong', `drill attempt ${attempt} (${workItem}): not fixed yet`)
      if (after.changed) await writeFile(path, after.text)
    }
    const why = how.reason ? ` — ${oneLine(how.reason, 120)}` : ''
    const subject = `${ATTEMPT_PREFIX} ${attempt} for ${workItem}: ${right ? fix.title : 'looked at it, change not in yet'}${how.extra ? ' (extra push)' : ''}${why}`
    await git(dir, ['add', '-A'])
    await git(dir, ['commit', '-q', '--allow-empty', '-m', subject])
    const sha = await git(dir, ['rev-parse', 'HEAD'])
    await git(dir, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`])
    this.o.log?.({ ev: 'dev.pushed', workItem, attempt, right, sha, branch })

    const mr = this.mrIdOf(workItem)
    const content: MrContent = {
      workItem,
      repo: plan.repo,
      sha,
      mr,
      url: `https://codeup.example.com/${plan.repo}/merge_requests/${mr.slice(1)}`,
      sourceBranch: branch,
      ...(how.reworkOf ? { reworkOf: how.reworkOf } : {}),
      ...(how.reason ? { reason: oneLine(how.reason, 400) } : {})
    }
    return { type: 'mr', content, ref: { repo: plan.repo, mrId: mr, sourceSha: sha } }
  }
}

/** Turn the artifact that sent the work back into one readable sentence. */
export function describeReason(type: string, content: Record<string, unknown>): string {
  const c = content as { verdict?: string; summary?: string; reason?: string; findings?: Array<{ text?: string }>; steps?: Array<{ name?: string; ok?: boolean; detail?: string }> }
  if (type === 'review') return `review ${c.verdict ?? '?'}: ${(c.findings ?? []).map(i => i.text).filter(Boolean).join('; ') || c.summary || ''}`
  if (type === 'test') {
    const failed = (c.steps ?? []).filter(s => s.ok === false).map(s => `${s.name}${s.detail ? ` (${s.detail})` : ''}`)
    return `test ${c.verdict ?? '?'}: ${failed.join('; ') || c.summary || ''}`
  }
  if (type === 'merge') return `merge ${c.verdict ?? '?'}: ${c.reason ?? ''}`
  if (type === 'deploy') return `deploy ${c.verdict ?? '?'}: ${c.reason ?? ''}`
  return `${type}: ${c.summary ?? c.reason ?? ''}`
}

export { FixError }
