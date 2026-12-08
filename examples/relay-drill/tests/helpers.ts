import { execFile } from 'node:child_process'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadDrillConfig } from '../src/config.ts'
import type { DrillConfig } from '../src/config.ts'
import { ServiceClient } from '../src/mothership.ts'
import type { Participant } from '../src/participant.ts'
import { deployActor, mergeActor, testActor } from './fakes/fake-actors.ts'
import { FAKE_ADMIN_TOKEN, FAKE_TOKENS, FakeMothership } from './fakes/fake-mothership.ts'

export const KIT = join(dirname(fileURLToPath(import.meta.url)), '..')

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => execFile(cmd, args, { cwd: KIT, maxBuffer: 5_000_000 }, (e, out, err) => (e ? reject(new Error(`${cmd} ${args.join(' ')}: ${err || e.message}`)) : resolve(out))))
}

export function freePort(): Promise<number> {
  return new Promise(resolve => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port
      s.close(() => resolve(port))
    })
  })
}

export interface World {
  root: string
  config: DrillConfig
  ms: FakeMothership
  url: string
  actors: Participant[]
  stop(): Promise<void>
}

/** A real drill root (setup.sh), a fake mothership, and merge / deploy / test stand-ins on the service channel. */
export async function startWorld(): Promise<World> {
  const port = await freePort()
  const out = await run('bash', ['setup.sh', '--env-port', String(port)])
  const root = /RELAY_DRILL_ROOT=(.+)/.exec(out)![1]!.trim()
  const config = loadDrillConfig(root)
  const ms = new FakeMothership()
  const url = await ms.start()
  const actors = [mergeActor(new ServiceClient(url, FAKE_TOKENS.merge), config), deployActor(new ServiceClient(url, FAKE_TOKENS.deploy), config), testActor(new ServiceClient(url, FAKE_TOKENS.test), config, join(KIT, 'toy-app', 'relay-tests'))]
  for (const a of actors) a.start()
  return {
    root,
    config,
    ms,
    url,
    actors,
    async stop() {
      await Promise.all(actors.map(a => a.stop()))
      await ms.stop()
      await run('bash', ['teardown.sh', '--root', root])
    }
  }
}

export const tokens = { admin: FAKE_ADMIN_TOKEN, dev: FAKE_TOKENS.dev, review: FAKE_TOKENS.review }
