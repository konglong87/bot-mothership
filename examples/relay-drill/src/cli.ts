import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { loadDrillConfig } from './config.ts'
import { DevBot } from './dev-bot.ts'
import { runDrill } from './drill.ts'
import { ServiceClient } from './mothership.ts'
import { Reviewer } from './reviewer.ts'
import type { ReviewVerdict } from './contracts.ts'

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..')

const USAGE = `Relay drill / 接力链路演练

  run-scenarios  --mothership URL  (--root DIR | --auto-setup)  [--only A,C]  [--report FILE]
                 [--timeout SEC] [--poll-ms N] [--offline-timeout SEC] [--offline-grace SEC] [--env-port N]
      Runs scenarios A–I (all, or the letters in --only), prints progress, writes a Markdown report.
      --auto-setup : create a fresh drill root with setup.sh, run, remove it again with teardown.sh.
      Tokens (prefer the environment, a command line is visible to other users):
        RELAY_DRILL_ADMIN_TOKEN   admin token (msa_…)
        RELAY_DRILL_DEV_TOKEN     service token, role dev, may write plan and mr
        RELAY_DRILL_REVIEW_TOKEN  service token, role review, may write review
  dev-bot        --mothership URL --root DIR [--correct-on-round N]     run only the scripted developer (token: RELAY_DRILL_DEV_TOKEN)
  reviewer       --mothership URL --root DIR [--verdicts pass,changes]  run only the scripted reviewer (token: RELAY_DRILL_REVIEW_TOKEN)

Exit code: 0 all scenarios passed, 1 at least one failed, 2 bad usage.`

function sh(script: string, args: string[]): Promise<string> {
  return new Promise((res, rej) => execFile('bash', [join(KIT, script), ...args], { maxBuffer: 10_000_000 }, (e, out, err) => (e ? rej(new Error(`${script} failed: ${err || e.message}`)) : res(out))))
}

function need(value: string | undefined, name: string): string {
  if (!value) throw new UsageError(`missing ${name}`)
  return value
}

class UsageError extends Error {}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv
  if (!command || command === '-h' || command === '--help') {
    console.log(USAGE)
    return command ? 0 : 2
  }
  const { values } = parseArgs({
    args: rest,
    options: {
      mothership: { type: 'string' },
      root: { type: 'string' },
      'auto-setup': { type: 'boolean' },
      only: { type: 'string' },
      report: { type: 'string' },
      timeout: { type: 'string' },
      'poll-ms': { type: 'string' },
      'offline-timeout': { type: 'string' },
      'offline-grace': { type: 'string' },
      'env-port': { type: 'string' },
      'correct-on-round': { type: 'string' },
      verdicts: { type: 'string' }
    }
  })
  const mothership = need(values.mothership, '--mothership URL')
  const env = process.env

  if (command === 'run-scenarios') {
    const adminToken = need(env.RELAY_DRILL_ADMIN_TOKEN, 'RELAY_DRILL_ADMIN_TOKEN')
    const devToken = need(env.RELAY_DRILL_DEV_TOKEN, 'RELAY_DRILL_DEV_TOKEN')
    const reviewToken = need(env.RELAY_DRILL_REVIEW_TOKEN, 'RELAY_DRILL_REVIEW_TOKEN')
    let root = values.root
    if (values['auto-setup']) {
      if (root) throw new UsageError('use either --root or --auto-setup')
      root = /RELAY_DRILL_ROOT=(.+)/.exec(await sh('setup.sh', values['env-port'] ? ['--env-port', values['env-port']] : []))?.[1]?.trim()
      if (!root) throw new Error('setup.sh did not report a root')
      console.log(`drill root: ${root}`)
    }
    if (!root) throw new UsageError('give --root DIR (made by setup.sh) or --auto-setup')
    let outcome
    try {
      outcome = await runDrill({
        mothershipUrl: mothership,
        adminToken,
        devToken,
        reviewToken,
        root: resolve(root),
        ...(values.only ? { only: values.only.split(',').map(s => s.trim()) } : {}),
        ...(values.timeout ? { timeoutMs: Number(values.timeout) * 1000 } : {}),
        ...(values['poll-ms'] ? { pollMs: Number(values['poll-ms']) } : {}),
        ...(values['offline-timeout'] ? { offlineTimeoutSec: Number(values['offline-timeout']) } : {}),
        ...(values['offline-grace'] ? { offlineGraceSec: Number(values['offline-grace']) } : {}),
        progress: line => console.log(line)
      })
    } finally {
      if (values['auto-setup']) await sh('teardown.sh', ['--root', root]).then(() => console.log(`removed ${root}`))
    }
    const file = resolve(values.report ?? 'relay-drill-report.md')
    await writeFile(file, outcome.markdown)
    for (const r of outcome.results) console.log(`${r.status === 'pass' ? '✅' : '❌'} ${r.id}. ${r.title} (${(r.ms / 1000).toFixed(1)}s)${r.error ? `\n     ${r.error}` : ''}`)
    console.log(`\nreport: ${file}`)
    return outcome.allPassed ? 0 : 1
  }

  if (command === 'dev-bot' || command === 'reviewer') {
    const config = loadDrillConfig(resolve(need(values.root, '--root DIR')))
    const log = (e: Record<string, unknown>): void => console.log(JSON.stringify({ at: new Date().toISOString(), ...e }))
    const bot =
      command === 'dev-bot'
        ? new DevBot({ client: new ServiceClient(mothership, need(env.RELAY_DRILL_DEV_TOKEN, 'RELAY_DRILL_DEV_TOKEN')), config, ...(values['correct-on-round'] ? { correctOnRound: Number(values['correct-on-round']) } : {}), log })
        : new Reviewer({ client: new ServiceClient(mothership, need(env.RELAY_DRILL_REVIEW_TOKEN, 'RELAY_DRILL_REVIEW_TOKEN')), config, ...(values.verdicts ? { verdicts: values.verdicts.split(',') as ReviewVerdict[] } : {}), log })
    bot.participant.start()
    console.log(`${command} running against ${mothership} (Ctrl-C to stop)`)
    await new Promise<void>(res => {
      process.once('SIGINT', res)
      process.once('SIGTERM', res)
    })
    await bot.participant.stop()
    return 0
  }
  throw new UsageError(`unknown command: ${command}`)
}

main(process.argv.slice(2)).then(
  code => process.exit(code),
  error => {
    if (error instanceof UsageError) {
      console.error(`${error.message}\n\n${USAGE}`)
      process.exit(2)
    }
    console.error((error as Error).message)
    process.exit(1)
  }
)
