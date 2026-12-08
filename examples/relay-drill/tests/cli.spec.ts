import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { KIT, startWorld, tokens } from './helpers.ts'
import type { World } from './helpers.ts'

let world: World
beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

function cli(args: string[], env: Record<string, string> = {}): Promise<{ code: number; out: string }> {
  return new Promise(resolve => execFile(join(KIT, 'run-scenarios'), args, { env: { ...process.env, ...env }, maxBuffer: 5_000_000 }, (e, stdout, stderr) => resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: stdout + stderr })))
}

const tokenEnv = () => ({ RELAY_DRILL_ADMIN_TOKEN: tokens.admin, RELAY_DRILL_DEV_TOKEN: tokens.dev, RELAY_DRILL_REVIEW_TOKEN: tokens.review })

describe('run-scenarios command', () => {
  it('runs the chosen scenarios, prints progress, writes the Markdown report, exits 0', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'drill-report-'))
    const report = join(dir, 'report.md')
    const r = await cli(['--mothership', world.url, '--root', world.root, '--only', 'A,B', '--poll-ms', '80', '--report', report], tokenEnv())
    expect(r.code).toBe(0)
    expect(r.out).toContain('✅ A. Forward, one pass')
    expect(r.out).toContain('✅ B.')
    const md = await readFile(report, 'utf8')
    expect(md).toContain('2/2 通过 passed')
    expect(md).toContain('## 场景 B')
    expect(md).not.toContain(tokens.admin)
    await rm(dir, { recursive: true })
  }, 120_000)

  it('exits 1 when a scenario fails', async () => {
    world.ms.quirks = { staleGateAccepted: true }
    try {
      const dir = await mkdtemp(join(tmpdir(), 'drill-report-'))
      const r = await cli(['--mothership', world.url, '--root', world.root, '--only', 'E', '--poll-ms', '80', '--timeout', '10', '--report', join(dir, 'r.md')], tokenEnv())
      expect(r.code).toBe(1)
      expect(r.out).toContain('❌ E.')
      expect(await readFile(join(dir, 'r.md'), 'utf8')).toContain('FAIL')
      await rm(dir, { recursive: true })
    } finally {
      world.ms.quirks = {}
    }
  }, 120_000)

  it('exits 2 with a hint when tokens, root or the scenario letter are missing', async () => {
    expect((await cli(['--mothership', world.url, '--root', world.root])).out).toMatch(/RELAY_DRILL_ADMIN_TOKEN/)
    expect((await cli(['--mothership', world.url, '--root', world.root])).code).toBe(2)
    expect((await cli(['--mothership', world.url], tokenEnv())).code).toBe(2)
    const bad = await cli(['--mothership', world.url, '--root', world.root, '--only', 'Z'], tokenEnv())
    expect(bad.code).toBe(1)
    expect(bad.out).toMatch(/no scenario matches/)
  })
})
