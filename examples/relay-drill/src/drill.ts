import { loadDrillConfig } from './config.ts'
import { DevBot } from './dev-bot.ts'
import { AdminClient, ServiceClient } from './mothership.ts'
import { renderReport } from './report.ts'
import { DEFAULT_SETTINGS, runScenario } from './runner.ts'
import type { DrillEnv, ScenarioResult } from './runner.ts'
import { Reviewer } from './reviewer.ts'
import { SCENARIOS } from './scenarios.ts'

export interface DrillOptions {
  mothershipUrl: string
  adminToken: string
  /** Service token for role `dev`; must be allowed to write `plan` and `mr` artifacts. */
  devToken: string
  /** Service token for role `review`; must be allowed to write `review` artifacts. */
  reviewToken: string
  /** Drill root made by setup.sh. */
  root: string
  /** Scenario letters to run (default: all). */
  only?: string[]
  timeoutMs?: number
  pollMs?: number
  offlineTimeoutSec?: number
  offlineGraceSec?: number
  project?: string
  progress?: (line: string) => void
  fetchImpl?: typeof fetch
}

export interface DrillOutcome {
  results: ScenarioResult[]
  markdown: string
  allPassed: boolean
}

/** Start the drill dev bot and reviewer (in this process), run the scenarios one after another, stop the bots, return the report. */
export async function runDrill(o: DrillOptions): Promise<DrillOutcome> {
  const config = loadDrillConfig(o.root)
  const tag = Date.now().toString(36).slice(-5)
  const pollMs = o.pollMs ?? 400
  const devClient = new ServiceClient(o.mothershipUrl, o.devToken, o.fetchImpl)
  const dev = new DevBot({ client: devClient, config, pollMs, ...(o.progress ? { log: e => o.progress!(`    [${String(e.role ?? 'dev')}] ${String(e.ev)} ${e.workItem ?? e.id ?? ''}`) } : {}) })
  const reviewer = new Reviewer({ client: new ServiceClient(o.mothershipUrl, o.reviewToken, o.fetchImpl), config, pollMs })
  const env: DrillEnv = {
    config,
    admin: new AdminClient(o.mothershipUrl, o.adminToken, o.fetchImpl),
    devClient,
    dev,
    reviewer,
    project: o.project ?? 'toy',
    tag,
    timeoutMs: o.timeoutMs ?? 90_000,
    pollMs,
    offlineTimeoutSec: o.offlineTimeoutSec ?? 8,
    offlineGraceSec: o.offlineGraceSec ?? 30,
    ...(o.progress ? { progress: o.progress } : {})
  }
  const wanted = o.only?.map(s => s.toUpperCase())
  const scenarios = SCENARIOS.filter(s => !wanted || wanted.includes(s.id))
  if (scenarios.length === 0) throw new Error(`no scenario matches ${String(o.only)} (available: ${SCENARIOS.map(s => s.id).join(', ')})`)
  const startedAt = new Date().toISOString()
  // remember the relay settings so the mothership is left as we found it
  const original = await env.admin.relayRepo(config.repo).catch(() => undefined)
  dev.participant.start()
  reviewer.participant.start()
  const results: ScenarioResult[] = []
  try {
    for (const s of scenarios) results.push(await runScenario(env, s))
  } finally {
    await Promise.all([dev.participant.stop(), reviewer.participant.stop()])
    // the mothership merges the fields it is given; `null` is how routedTimeoutSec is cleared again (back to the global timeout)
    // (the GET answer also carries `repo` and `source`, which the PUT refuses as unknown settings: send only the settings themselves)
    const { enabled, testBranch, env: envName, gates, rounds, routedTimeoutSec } = original ?? DEFAULT_SETTINGS(config)
    await env.admin.setRelayRepo(config.repo, { enabled, testBranch, env: envName, gates, rounds, routedTimeoutSec: routedTimeoutSec ?? null } as never).catch(error => o.progress?.(`  ⚠ could not restore the relay settings: ${(error as Error).message}`))
  }
  const markdown = renderReport(results, { mothershipUrl: o.mothershipUrl, repo: config.repo, testBranch: config.testBranch, envUrl: config.envUrl, startedAt, tag })
  return { results, markdown, allPassed: results.every(r => r.status === 'pass') }
}
