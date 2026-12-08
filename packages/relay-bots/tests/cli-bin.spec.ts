import { execFile } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startFakeMothership } from './fake-mothership.ts'
import type { FakeMothership } from './fake-mothership.ts'
import { TOKEN, makeToy, mrArtifact, reviewArtifact, setupMothership, tmp } from './helpers.ts'

const run = promisify(execFile)
let m: FakeMothership
beforeEach(async () => {
  m = await startFakeMothership()
  setupMothership(m)
})
afterEach(() => m.close())

describe('bin/relay-bot', () => {
  it('once：用配置文件和环境变量里的令牌处理一个交接；stderr 日志里没有令牌', async () => {
    const toy = makeToy()
    mrArtifact(m, { sha: toy.featureSha })
    reviewArtifact(m, { sha: toy.featureSha })
    const h = m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    const cfg = join(tmp('relay-bin-'), 'relay-bot.json')
    writeFileSync(cfg, JSON.stringify({ mothership: { url: m.url }, role: 'merge', merge: { repos: { toy: { path: toy.bare, testBranch: 'dev-test' } } } }))
    const r = await run(process.execPath, ['bin/relay-bot', 'once', '--config', cfg], { env: { ...process.env, RELAY_BOT_TOKEN: TOKEN, GIT_CONFIG_GLOBAL: '/dev/null' } })
    expect(r.stdout.trim()).toBe('handled')
    expect(r.stderr).toContain('handoff.end')
    expect(r.stderr).not.toContain(TOKEN)
    expect(h.state).toBe('done')
    expect(m.latest('WI-1', 'merge')?.content).toMatchObject({ outcome: 'merged', by: 'relay-merge' })

    const again = await run(process.execPath, ['bin/relay-bot', 'once', '--config', cfg], { env: { ...process.env, RELAY_BOT_TOKEN: TOKEN } })
    expect(again.stdout.trim()).toBe('idle')
  })

  it('配置有问题：退出码 2，不连母舰', async () => {
    const cfg = join(tmp('relay-bin-'), 'relay-bot.json')
    writeFileSync(cfg, JSON.stringify({ mothership: { url: m.url }, role: 'merge', merge: { repos: { toy: { path: '/x', testBranch: 'main' } } } }))
    const r = await run(process.execPath, ['bin/relay-bot', 'once', '--config', cfg], { env: { ...process.env, RELAY_BOT_TOKEN: TOKEN } }).catch(e => e as { code: number; stderr: string })
    expect((r as { code: number }).code).toBe(2)
    expect((r as { stderr: string }).stderr).toContain('正式分支')
    expect(m.requests).toHaveLength(0)
  })
})
