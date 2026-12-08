import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LocalGitHost } from '../src/adapters/local-git-host.ts'
import { ScriptPipeline } from '../src/adapters/script-pipeline.ts'
import { ServiceClient } from '../src/client.ts'
import { createBot } from '../src/framework.ts'
import { deployRole } from '../src/roles/deploy.ts'
import { mergeRole } from '../src/roles/merge.ts'
import { testRole } from '../src/roles/test.ts'
import { FakeDriver } from './fake-driver.ts'
import { startToySite } from './toy-site.ts'
import { startFakeMothership } from './fake-mothership.ts'
import type { FakeMothership } from './fake-mothership.ts'
import { TOKEN, collectLog, git, makeToy, mrArtifact, pushCommit, reviewArtifact, setupMothership, tmp } from './helpers.ts'
import type { Toy } from './helpers.ts'

let m: FakeMothership
let toy: Toy
let dir: string
beforeEach(async () => {
  m = await startFakeMothership()
  setupMothership(m)
  m.autoRoute = true
  m.enableRepo('toy')
  toy = makeToy()
  dir = tmp('relay-chain-')
})
afterEach(() => m.close())

describe('三个 bot 接力（假母舰按「产物 → 下一棒」派活）', () => {
  it('顺向：merge → deploy → test，一路 done；打回后新提交再走一遍', async () => {
    const client = new ServiceClient({ url: m.url, token: TOKEN })
    const log = collectLog().log
    const deployed = join(dir, 'deployed.log')
    const site = await startToySite()
    site.bug = true // 第 1 轮部署出来的版本带 Bug：什么读数都收
    const specRoot = join(dir, 'repo')
    mkdirSync(join(specRoot, 'relay-tests'), { recursive: true })
    writeFileSync(join(specRoot, 'relay-tests', 'WI-1.json'), JSON.stringify({ steps: [{ name: '150 被拒绝', type: 'api', request: { method: 'POST', path: '/api/readings', json: { value: 150 } }, expect: { status: 400 } }] }))
    const driver = new FakeDriver()
    const merge = createBot({ client, log, handler: mergeRole({ host: new LocalGitHost({ repos: { toy: { path: toy.bare } } }), repos: { toy: { testBranch: 'dev-test' } } }) })
    const deploy = createBot({ client, log, handler: deployRole({ pipeline: new ScriptPipeline({ command: [process.execPath, '-e', `require('fs').appendFileSync(${JSON.stringify(deployed)}, process.env.RELAY_VERSION + '\\n')`], logDir: join(dir, 'logs') }), repos: { toy: { env: 'test' } }, lockDir: join(dir, 'locks') }) })
    const test = createBot({ client, log, handler: testRole({ driver, repos: { toy: { env: 'test', specRoot } }, envs: { test: { baseUrl: site.url } }, artifactsDir: join(dir, 'shots') }) })

    // 第 1 轮：测试不通过
    mrArtifact(m, { sha: toy.featureSha })
    reviewArtifact(m, { sha: toy.featureSha })
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    expect(await merge.tick()).toBe('handled')
    expect(await deploy.tick()).toBe('handled')
    expect(await test.tick()).toBe('handled')
    expect(m.latest('WI-1', 'test')!.content).toMatchObject({ verdict: 'fail' })
    const v1 = (m.latest('WI-1', 'deploy')!.content as { version: string }).version

    // 开发返工：推新提交 → 新 mr、新 review（旧结论针对旧 sha，已经不是当前的）
    site.bug = false // 返工后的版本修好了
    const sha2 = pushCommit(toy, 'feature/x', 'extra.txt', 'rework\n')
    mrArtifact(m, { sha: sha2 })
    // 这时有人拿旧 review（针对旧 sha）想合并：合并 bot 拒绝
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    expect(await merge.tick()).toBe('handled')
    expect(m.latest('WI-1', 'merge')!.content).toMatchObject({ outcome: 'blocked' })
    expect(String((m.latest('WI-1', 'merge')!.content as { reason: string }).reason)).toContain('旧提交')

    // 新的 review 通过后才能合并
    reviewArtifact(m, { sha: sha2 })
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    expect(await merge.tick()).toBe('handled')
    expect(m.latest('WI-1', 'merge')!.content).toMatchObject({ outcome: 'merged', sourceSha: sha2 })
    expect(await deploy.tick()).toBe('handled')
    expect(await test.tick()).toBe('handled')

    expect(m.latest('WI-1', 'test')!.content).toMatchObject({ verdict: 'pass', sha: sha2 })
    const v2 = (m.latest('WI-1', 'deploy')!.content as { version: string }).version
    expect(v2).not.toBe(v1)
    expect(readFileSync(deployed, 'utf8').trim().split('\n')).toEqual([v1, v2])
    expect(git(toy.bare, 'rev-parse', 'refs/heads/main')).toBe(toy.mainSha)
    expect(m.handoffs.every(h => h.state === 'done')).toBe(true)
    await site.close()
  })

  it('仓库没启用接力（relay.repos.<repo>.enabled 默认 false）：假母舰不会派下一棒', async () => {
    m.enabledRepos.clear()
    mrArtifact(m, { sha: toy.featureSha })
    reviewArtifact(m, { sha: toy.featureSha })
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    const merge = createBot({ client: new ServiceClient({ url: m.url, token: TOKEN }), log: collectLog().log, handler: mergeRole({ host: new LocalGitHost({ repos: { toy: { path: toy.bare } } }), repos: { toy: { testBranch: 'dev-test' } } }) })
    await merge.tick()
    expect(m.latest('WI-1', 'merge')!.content).toMatchObject({ outcome: 'merged' })
    expect(m.handoffs.filter(h => h.assignee.role === 'deploy')).toHaveLength(0)
  })
})
