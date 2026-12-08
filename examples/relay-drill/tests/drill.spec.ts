import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runDrill } from '../src/drill.ts'
import { ServiceClient } from '../src/mothership.ts'
import { deployActor } from './fakes/fake-actors.ts'
import { FAKE_TOKENS } from './fakes/fake-mothership.ts'
import { startWorld, tokens } from './helpers.ts'
import type { World } from './helpers.ts'

let world: World
beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

async function drill(only: string[], extra: Record<string, unknown> = {}) {
  return runDrill({ mothershipUrl: world.url, adminToken: tokens.admin, devToken: tokens.dev, reviewToken: tokens.review, root: world.root, only, pollMs: 80, timeoutMs: 40_000, ...extra })
}

describe('scenarios A–I against the fake mothership', () => {
  for (const id of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']) {
    it(`scenario ${id} passes`, async () => {
      const out = await drill([id], { offlineTimeoutSec: 2, timeoutMs: 60_000 })
      const r = out.results[0]!
      if (r.status !== 'pass') console.log(out.markdown)
      expect(r.error).toBeUndefined()
      expect(r.status).toBe('pass')
    }, 240_000)
  }
})

describe('the mothership is left as it was found', () => {
  it('restores the relay settings after the run (scenario I changes routedTimeoutSec, H changes the gates)', async () => {
    world.ms.settings = { ...world.ms.settings, rounds: { review: 3, test: 5 }, routedTimeoutSec: 77 }
    const before = structuredClone(world.ms.settings)
    const out = await drill(['H', 'I'], { offlineTimeoutSec: 2, offlineGraceSec: 8, timeoutMs: 60_000 })
    expect(out.allPassed).toBe(true)
    expect(world.ms.settings).toEqual(before)
  }, 240_000)
})

describe('scenario F with two deploy bots (the environment lock really matters)', () => {
  it('still passes: the second deployment waits for the first', async () => {
    const second = deployActor(new ServiceClient(world.url, FAKE_TOKENS.deploy), world.config, 30)
    second.start()
    try {
      const out = await drill(['F'], { timeoutMs: 60_000 })
      if (out.results[0]!.status !== 'pass') console.log(out.markdown)
      expect(out.results[0]!.status).toBe('pass')
    } finally {
      await second.stop()
    }
  }, 240_000)
})
