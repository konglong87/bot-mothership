import { afterAll, beforeAll, afterEach, describe, expect, it } from 'vitest'
import { runDrill } from '../src/drill.ts'
import { ServiceClient } from '../src/mothership.ts'
import { deployActor } from './fakes/fake-actors.ts'
import { FAKE_TOKENS } from './fakes/fake-mothership.ts'
import { startWorld, tokens } from './helpers.ts'
import type { World } from './helpers.ts'

// The scenarios must FAIL when the mothership misbehaves — otherwise their assertions prove nothing.
let world: World
beforeAll(async () => {
  world = await startWorld()
})
afterEach(() => {
  world.ms.quirks = {}
})
afterAll(async () => {
  await world.stop()
})

async function drill(only: string) {
  const out = await runDrill({ mothershipUrl: world.url, adminToken: tokens.admin, devToken: tokens.dev, reviewToken: tokens.review, root: world.root, only: [only], pollMs: 80, timeoutMs: 12_000, offlineTimeoutSec: 2 })
  return out.results[0]!
}

describe('scenarios catch a misbehaving mothership', () => {
  it('B fails when an old review is not voided by the new commit', async () => {
    world.ms.quirks = { noSupersede: true }
    const r = await drill('B')
    expect(r.status).toBe('fail')
    expect(r.error).toMatch(/superseded/)
  })

  it('E fails when an old gate can still be confirmed', async () => {
    world.ms.quirks = { staleGateAccepted: true, noSupersede: false }
    const r = await drill('E')
    expect(r.status).toBe('fail')
    expect(r.error).toMatch(/accepted a confirmation of the old gate/)
  })

  it('F fails when the environment is not locked (two deploy bots are running)', async () => {
    world.ms.quirks = { noEnvLock: true }
    const second = deployActor(new ServiceClient(world.url, FAKE_TOKENS.deploy), world.config, 30)
    second.start()
    try {
      const r = await drill('F')
      expect(r.status).toBe('fail')
    } finally {
      await second.stop()
    }
  })

  it('H fails when the gate settings are ignored', async () => {
    world.ms.quirks = { ignoreGateSettings: true }
    const r = await drill('H')
    expect(r.status).toBe('fail')
    expect(r.error).toMatch(/merge gate was opened although merge is automatic|timed out/)
  })

  it('I fails when nobody ever deals with the unanswered handoff', async () => {
    world.ms.quirks = { noTimeout: true }
    const out = await runDrill({ mothershipUrl: world.url, adminToken: tokens.admin, devToken: tokens.dev, reviewToken: tokens.review, root: world.root, only: ['I'], pollMs: 80, timeoutMs: 8_000, offlineTimeoutSec: 1, offlineGraceSec: 2 })
    expect(out.results[0]!.status).toBe('fail')
    expect(out.results[0]!.error).toMatch(/timed out/)
  })
})
