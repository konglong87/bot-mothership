import { git } from './git.ts'
import type { DrillConfig } from './config.ts'
import { formatRef } from './contracts.ts'
import type { PlanContent } from './contracts.ts'
import type { DevBot } from './dev-bot.ts'
import { ApiError } from './mothership.ts'
import type { AdminClient, ArtifactManifest, Gate, Handoff, RelayRepoSettings, ServiceClient } from './mothership.ts'
import type { Reviewer } from './reviewer.ts'

/** Everything a scenario needs. */
export interface DrillEnv {
  config: DrillConfig
  admin: AdminClient
  /** Dev service token: opens work items (puts the plan) and pushes "extra" commits. */
  devClient: ServiceClient
  dev: DevBot
  reviewer: Reviewer
  project: string
  /** Short run tag, makes work item ids unique on a mothership that keeps old ones. */
  tag: string
  /** How long one wait may take. */
  timeoutMs: number
  pollMs: number
  /** Scenario I: how many seconds a routed handoff may wait before the mothership gives up on it. */
  offlineTimeoutSec: number
  /** Scenario I: extra seconds to wait beyond the timeout before giving up. */
  offlineGraceSec: number
  /** Called for each new report line / event while running (progress to the console). */
  progress?: (line: string) => void
}

export class AssertionFailure extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AssertionFailure'
  }
}

export interface StepRecord {
  name: string
  ok: boolean
  ms: number
  error?: string
}

export interface TimelineEvent {
  /** ISO time. */
  at: string
  who: string
  text: string
}

export interface ScenarioResult {
  id: string
  title: string
  status: 'pass' | 'fail'
  ms: number
  steps: StepRecord[]
  /** Things that could not be verified or look off but do not fail the scenario. */
  warnings: string[]
  timeline: TimelineEvent[]
  workItems: string[]
  error?: string
}

export interface Scenario {
  id: string
  title: string
  run(run: Run): Promise<void>
}

export interface ArtifactView {
  type: string
  version: number
  status: string
  createdAt: string
  ref: string
  content: Record<string, any>
}

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
export const short = (sha: unknown): string => String(sha ?? '').slice(0, 7)

/** One scenario run: step recording, waiting, reading the mothership, the human's button presses. */
export class Run {
  readonly env: DrillEnv
  readonly scenario: Scenario
  readonly steps: StepRecord[] = []
  readonly warnings: string[] = []
  readonly workItems: string[] = []
  private readonly events: TimelineEvent[] = []
  private readonly contentCache = new Map<string, Record<string, any>>()
  readonly startedAt = Date.now()

  constructor(env: DrillEnv, scenario: Scenario) {
    this.env = env
    this.scenario = scenario
  }

  // ---------- recording ----------

  /** A line in the timeline for something the drill itself did (the human pressing a button, a teammate pushing). */
  event(who: string, text: string): void {
    this.events.push({ at: new Date().toISOString(), who, text })
    this.env.progress?.(`    · ${who}: ${text}`)
  }

  async step<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const t0 = Date.now()
    this.env.progress?.(`  ▸ ${name}`)
    try {
      const out = await fn()
      this.steps.push({ name, ok: true, ms: Date.now() - t0 })
      return out
    } catch (error) {
      this.steps.push({ name, ok: false, ms: Date.now() - t0, error: (error as Error).message })
      throw error
    }
  }

  check(cond: unknown, message: string): void {
    if (!cond) throw new AssertionFailure(message)
  }

  /** A check that only warns (something the other side may not provide yet). */
  warnUnless(cond: unknown, message: string): void {
    if (!cond) {
      this.warnings.push(message)
      this.env.progress?.(`    ⚠ ${message}`)
    }
  }

  // ---------- waiting ----------

  async waitFor<T>(what: string, probe: () => Promise<T | undefined | false>, timeoutMs = this.env.timeoutMs): Promise<T> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const got = await probe()
      if (got) return got
      if (Date.now() > deadline) throw new AssertionFailure(`timed out after ${Math.round(timeoutMs / 1000)}s waiting for: ${what}`)
      await sleep(this.env.pollMs)
    }
  }

  // ---------- reading the mothership ----------

  async artifacts(workItem: string, type?: string): Promise<ArtifactView[]> {
    const manifests: ArtifactManifest[] = await this.env.admin.artifacts(workItem, type)
    const out: ArtifactView[] = []
    for (const m of manifests) {
      if (m.type === 'plan') continue
      const key = `${m.workItem}/${m.type}@v${m.version}`
      const content: Record<string, any> = this.contentCache.get(key) ?? (await this.env.admin.artifactContent<Record<string, any>>(m.workItem, m.type, m.version))
      this.contentCache.set(key, content)
      out.push({ type: m.type, version: m.version, status: m.status, createdAt: m.createdAt, ref: key, content })
    }
    return out
  }

  /** Wait for an artifact of `type` that satisfies `pred` (superseded ones count: they existed). */
  async waitArtifact(workItem: string, type: string, what: string, pred: (a: ArtifactView) => boolean = () => true): Promise<ArtifactView> {
    return this.waitFor(`${workItem}: ${what}`, async () => (await this.artifacts(workItem, type)).find(pred))
  }

  handoffs(workItem: string): Promise<Handoff[]> {
    return this.env.admin.handoffs(workItem)
  }

  async gates(workItem: string, state?: string): Promise<Gate[]> {
    return this.env.admin.gates({ workItem, ...(state ? { state } : {}) })
  }

  /** The newest mr artifact (the commit everything downstream must be about). */
  async currentMr(workItem: string): Promise<ArtifactView | undefined> {
    return (await this.artifacts(workItem, 'mr')).at(-1)
  }

  async waitDone(workItem: string): Promise<void> {
    await this.waitFor(`${workItem} to be finished`, async () => (await this.env.admin.workItem(workItem))?.item.status?.kind === 'done')
  }

  // ---------- the people side ----------

  /** The human presses "confirm" on the next pending gate of `kind` (for the given commit when `sha` is given). */
  async confirmGate(workItem: string, kind: 'merge' | 'deploy', sha?: string): Promise<Gate> {
    const gate = await this.waitGate(workItem, kind, sha)
    await this.env.admin.confirmGate(gate.id)
    this.event('human', `confirmed ${kind} gate ${gate.id}${gate.sha ? ` (commit ${short(gate.sha)})` : ''}`)
    return gate
  }

  async waitGate(workItem: string, kind: 'merge' | 'deploy', sha?: string): Promise<Gate> {
    return this.waitFor(`${workItem}: pending ${kind} gate${sha ? ` for ${short(sha)}` : ''}`, async () => (await this.gates(workItem, 'pending')).find(g => g.kind === kind && (!sha || !g.sha || g.sha.startsWith(sha) || sha.startsWith(g.sha))))
  }

  // ---------- opening work items ----------

  /** Work item id: `<bug>.<scenario><label>.<tag>`, e.g. TOY-1.A.k3f9 (the spec of TOY-1 is used for it). */
  async openWorkItem(bug: string, label = ''): Promise<string> {
    const workItem = `${bug}.${this.scenario.id}${label}.${this.env.tag}`
    const plan: PlanContent = { workItem, repo: this.env.config.repo, bug, title: `Fix ${bug}`, baseBranch: this.env.config.mainBranch }
    const ref = await this.env.devClient.putArtifact({ project: this.env.project, workItem, type: 'plan', content: plan, repo: plan.repo })
    const version = Number(/@v(\d+)$/.exec(ref)?.[1] ?? 1)
    await this.env.admin.confirmArtifact(workItem, 'plan', version)
    this.workItems.push(workItem)
    this.event('human', `opened work item ${workItem} (${bug})`)
    return workItem
  }

  // ---------- git helpers ----------

  remoteBranchSha(branch: string): Promise<string> {
    return git(this.env.config.remote, ['rev-parse', `refs/heads/${branch}`])
  }

  async fileOnBranch(branch: string, file: string): Promise<string> {
    return git(this.env.config.remote, ['show', `refs/heads/${branch}:${file}`])
  }

  // ---------- timeline ----------

  async buildTimeline(): Promise<TimelineEvent[]> {
    const out: TimelineEvent[] = [...this.events]
    for (const wi of this.workItems) {
      try {
        for (const h of await this.handoffs(wi)) {
          for (const t of h.history) {
            const role = h.assignee.role ?? h.assignee.kind
            const text = t.from === null ? `handoff ${h.id} → ${h.assignee.kind}:${h.assignee.id} (${role}), round ${h.round}${t.artifactRefs.length ? `, inputs ${t.artifactRefs.join(' ')}` : ''}` : `handoff ${h.id} (${role}) ${t.from} → ${t.to}${t.reason ? `: ${t.reason}` : ''}`
            out.push({ at: t.at, who: `${t.by.kind}:${t.by.id}`, text })
          }
        }
        for (const a of await this.artifacts(wi)) {
          const c = a.content
          const detail = [c.verdict ?? c.outcome, c.sha ?? c.sourceSha ? `sha ${short(c.sha ?? c.sourceSha)}` : '', c.mergedSha ? `merged ${short(c.mergedSha)}` : '', c.version ? `version ${short(c.version)}` : ''].filter(Boolean).join(', ')
          out.push({ at: a.createdAt, who: 'artifact', text: `${a.ref}${detail ? ` (${detail})` : ''} — now ${a.status}` })
        }
        for (const g of await this.env.admin.gates({ workItem: wi }, { includeAuto: true })) out.push({ at: g.createdAt ?? new Date(this.startedAt).toISOString(), who: 'gate', text: `${g.id} ${g.kind} gate for ${short(g.sha)}${g.auto ? ' (released by the mothership itself)' : ''} — now ${g.state}` })
      } catch {
        // timeline is best effort
      }
    }
    return out.sort((a, b) => a.at.localeCompare(b.at))
  }
}

// ---------- environment preparation shared by all scenarios ----------

export const DEFAULT_SETTINGS = (config: DrillConfig): RelayRepoSettings => ({ enabled: true, testBranch: config.testBranch, env: config.envName, gates: { merge: 'human', deploy: 'auto' }, rounds: { review: 3, test: 3 } })

/** The test branch goes back to main (earlier scenarios merged their commits into it). */
export function resetTestBranch(env: DrillEnv): Promise<string> {
  const { config } = env
  return git(config.seedDir, ['push', '-q', '-f', 'origin', `${config.mainBranch}:refs/heads/${config.testBranch}`])
}

/** Put the local world and the mothership settings back to the starting point. Returns warnings (e.g. a settings API the mothership does not have yet). */
export async function prepare(env: DrillEnv): Promise<string[]> {
  const warnings: string[] = []
  const { config } = env
  await resetTestBranch(env)
  const { rm } = await import('node:fs/promises')
  for (const f of ['delay-sec', 'infra-fail']) await rm(`${config.injectDir}/${f}`, { force: true })
  env.dev.reset()
  env.reviewer.reset()
  env.reviewer.participant.resume()
  try {
    await env.admin.setRelayRepo(config.repo, DEFAULT_SETTINGS(config))
  } catch (error) {
    if (!(error instanceof ApiError)) throw error
    warnings.push(`could not reset the relay settings (${error.message}); relying on the mothership's own defaults`)
  }
  return warnings
}

export async function setSettings(env: DrillEnv, patch: (s: RelayRepoSettings) => RelayRepoSettings): Promise<void> {
  const next = patch(DEFAULT_SETTINGS(env.config))
  try {
    await env.admin.setRelayRepo(env.config.repo, next)
  } catch (error) {
    if (error instanceof ApiError) throw new AssertionFailure(`cannot change the relay settings of ${env.config.repo}: ${error.message} (assumed PUT /admin/v1/relay/repos/:repo — see README)`)
    throw error
  }
}

export async function runScenario(env: DrillEnv, scenario: Scenario): Promise<ScenarioResult> {
  const run = new Run(env, scenario)
  env.progress?.(`Scenario ${scenario.id}: ${scenario.title}`)
  let error: string | undefined
  try {
    run.warnings.push(...(await run.step('prepare: reset the test branch, flags, settings and scripts', () => prepare(env))))
    await scenario.run(run)
  } catch (e) {
    error = (e as Error).message
    env.progress?.(`  ✗ ${error}`)
  } finally {
    // never leave the reviewer paused or the pipeline broken for the next scenario
    env.reviewer.participant.resume()
  }
  const timeline = await run.buildTimeline()
  return { id: scenario.id, title: scenario.title, status: error ? 'fail' : 'pass', ms: Date.now() - run.startedAt, steps: run.steps, warnings: run.warnings, timeline, workItems: run.workItems, ...(error ? { error } : {}) }
}

export { formatRef }
