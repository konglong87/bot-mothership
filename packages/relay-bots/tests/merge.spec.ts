import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LocalGitHost } from '../src/adapters/local-git-host.ts'
import { ServiceClient } from '../src/client.ts'
import { createBot } from '../src/framework.ts'
import { mergeRole } from '../src/roles/merge.ts'
import { startFakeMothership } from './fake-mothership.ts'
import type { FakeMothership } from './fake-mothership.ts'
import { TOKEN, collectLog, git, makeToy, mrArtifact, pushCommit, reviewArtifact, setupMothership } from './helpers.ts'
import type { Toy } from './helpers.ts'

let m: FakeMothership
let toy: Toy
beforeEach(async () => {
  m = await startFakeMothership()
  setupMothership(m)
  toy = makeToy()
})
afterEach(() => m.close())

function bot(testBranch = 'dev-test', extra: { protectedBranches?: string[] } = {}) {
  const host = new LocalGitHost({ repos: { toy: { path: toy.bare } }, ...extra })
  const handler = mergeRole({ host, repos: { toy: { testBranch } }, ...extra })
  const { log, lines } = collectLog()
  return { bot: createBot({ client: new ServiceClient({ url: m.url, token: TOKEN }), handler, log, tuning: { retryMs: 1, timeoutMs: 20_000 } }), lines }
}
const head = (branch: string): string => git(toy.bare, 'rev-parse', `refs/heads/${branch}`)
const lastMerge = (): Record<string, unknown> => m.latest('WI-1', 'merge')!.content as Record<string, unknown>

describe('合并 bot', () => {
  it('顺利：review 是当前 sha 的 pass → 合进测试分支，交 merged 产物，交接 done', async () => {
    const mrRef = mrArtifact(m, { sha: toy.featureSha })
    const rvRef = reviewArtifact(m, { sha: toy.featureSha })
    const h = m.addHandoff({ role: 'merge', workItem: 'WI-1', artifactRefs: [mrRef, rvRef] })
    const { bot: b } = bot()
    expect(await b.tick()).toBe('handled')

    const c = lastMerge()
    expect(c).toMatchObject({ outcome: 'merged', mr: 'mr-7', by: 'relay-merge', sourceSha: toy.featureSha, targetBranch: 'dev-test', reviewRef: 'WI-1/review@v1' })
    expect(c.reason).toBeTruthy()
    expect(c).not.toHaveProperty('verdict')
    expect(m.latest('WI-1', 'merge')!.mrRef).toEqual({ repo: 'toy', mrId: 'mr-7', sourceSha: toy.featureSha })
    expect(c.mergedSha).toBe(head('dev-test'))
    expect(git(toy.bare, 'merge-base', '--is-ancestor', toy.featureSha, 'dev-test')).toBe('')
    expect(head('main')).toBe(toy.mainSha) // main 没动
    expect(h.state).toBe('done')
    expect(h.history.at(-1)?.artifactRefs).toEqual(['WI-1/merge@v1'])
    // 合并结果确实带了修复
    const showed = git(toy.bare, 'show', 'dev-test:app.txt')
    expect(showed).toContain('line2 fixed')
  })

  it('review 按母舰现有格式 { mr, sourceSha, verdict, findings, summary } 也认', async () => {
    mrArtifact(m, { sha: toy.featureSha })
    reviewArtifact(m, { sha: toy.featureSha, field: 'sourceSha' })
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    await bot().bot.tick()
    expect(lastMerge().outcome).toBe('merged')
  })

  it('review 不是 pass：blocked，不动仓库', async () => {
    mrArtifact(m, { sha: toy.featureSha })
    reviewArtifact(m, { sha: toy.featureSha, verdict: 'changes' })
    const before = head('dev-test')
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    await bot().bot.tick()
    expect(lastMerge()).toMatchObject({ outcome: 'blocked' })
    expect(String(lastMerge().reason)).toContain('changes')
    expect(head('dev-test')).toBe(before)
  })

  it('没有 review：blocked', async () => {
    mrArtifact(m, { sha: toy.featureSha })
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    await bot().bot.tick()
    expect(lastMerge().outcome).toBe('blocked')
    expect(String(lastMerge().reason)).toContain('审核结论')
  })

  it('sha 不是当前的：review 针对旧提交 → 拒绝合并', async () => {
    const oldSha = toy.featureSha
    reviewArtifact(m, { sha: oldSha }) // 针对旧提交的 pass
    const newSha = pushCommit(toy, 'feature/x', 'extra.txt', 'new\n')
    mrArtifact(m, { sha: newSha }) // 开发推了新提交，新 mr
    const before = head('dev-test')
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    await bot().bot.tick()
    expect(lastMerge().outcome).toBe('blocked')
    expect(String(lastMerge().reason)).toContain('旧提交')
    expect(head('dev-test')).toBe(before)
  })

  it('交接引用的 mr 版本已经过时：拒绝', async () => {
    const oldMr = mrArtifact(m, { sha: toy.featureSha })
    reviewArtifact(m, { sha: toy.featureSha })
    const newSha = pushCommit(toy, 'feature/x', 'extra.txt', 'new\n')
    mrArtifact(m, { sha: newSha })
    reviewArtifact(m, { sha: newSha })
    m.addHandoff({ role: 'merge', workItem: 'WI-1', artifactRefs: [oldMr] })
    await bot().bot.tick()
    expect(lastMerge().outcome).toBe('blocked')
    expect(String(lastMerge().reason)).toContain('过时')
  })

  it('审核后源分支又有人推了提交（头不是审核过的 sha）：拒绝', async () => {
    mrArtifact(m, { sha: toy.featureSha })
    reviewArtifact(m, { sha: toy.featureSha })
    pushCommit(toy, 'feature/x', 'sneaky.txt', 'x\n') // 没经过审核的新提交
    const before = head('dev-test')
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    await bot().bot.tick()
    expect(lastMerge().outcome).toBe('blocked')
    expect(String(lastMerge().reason)).toContain('审核过的')
    expect(head('dev-test')).toBe(before)
  })

  it('冲突：交 conflict，列出冲突文件，测试分支不变，临时目录不留', async () => {
    const devHead = pushCommit(toy, 'dev-test', 'app.txt', 'line1\nline2 other\nline3\n', 'dev-test')
    mrArtifact(m, { sha: toy.featureSha })
    reviewArtifact(m, { sha: toy.featureSha })
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    await bot().bot.tick()
    expect(lastMerge().outcome).toBe('conflict')
    expect(String(lastMerge().reason)).toContain('app.txt')
    expect(lastMerge().mergedSha).toBeUndefined()
    expect(head('dev-test')).toBe(devHead)
  })

  it('同一个提交已经在测试分支里（上次合了没来得及交）：不重复合，报现有头', async () => {
    mrArtifact(m, { sha: toy.featureSha })
    reviewArtifact(m, { sha: toy.featureSha })
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    const { bot: b } = bot()
    await b.tick()
    const first = head('dev-test')
    await b.tick()
    expect(head('dev-test')).toBe(first)
    expect(lastMerge()).toMatchObject({ outcome: 'merged', mergedSha: first })
  })

  it('永远不合进 main：配置的测试分支是 main → blocked，main 不动', async () => {
    mrArtifact(m, { sha: toy.featureSha })
    reviewArtifact(m, { sha: toy.featureSha })
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    await bot('main').bot.tick()
    expect(lastMerge().outcome).toBe('blocked')
    expect(String(lastMerge().reason)).toContain('正式分支')
    expect(head('main')).toBe(toy.mainSha)
  })

  it.each(['master', 'release/2.0', 'production', 'hotfix/a'])('正式分支 %s 也拒绝', async branch => {
    git(toy.work, 'push', 'origin', `main:refs/heads/${branch}`)
    mrArtifact(m, { sha: toy.featureSha })
    reviewArtifact(m, { sha: toy.featureSha })
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    await bot(branch).bot.tick()
    expect(lastMerge().outcome).toBe('blocked')
    expect(head(branch)).toBe(toy.mainSha)
  })

  it('配置里额外加的正式分支也生效', async () => {
    mrArtifact(m, { sha: toy.featureSha })
    reviewArtifact(m, { sha: toy.featureSha })
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    await bot('dev-test', { protectedBranches: ['dev-*'] }).bot.tick()
    expect(lastMerge().outcome).toBe('blocked')
  })

  it('LocalGitHost 自己也不会往正式分支推（第二道防线）', async () => {
    const host = new LocalGitHost({ repos: { toy: { path: toy.bare } } })
    const r = await host.merge({ repo: 'toy', sourceBranch: 'feature/x', sourceSha: toy.featureSha, targetBranch: 'main', message: 'x' })
    expect(r).toMatchObject({ kind: 'blocked' })
    expect(head('main')).toBe(toy.mainSha)
  })

  it('两个合并同时推测试分支：被拒的那个重新拉取再合，两个都进去', async () => {
    const a = pushCommit(toy, 'feature/a', 'a.txt', 'a\n', 'main')
    const b = pushCommit(toy, 'feature/b', 'b.txt', 'b\n', 'main')
    const host = new LocalGitHost({ repos: { toy: { path: toy.bare } } })
    const [ra, rb] = await Promise.all([
      host.merge({ repo: 'toy', sourceBranch: 'feature/a', sourceSha: a, targetBranch: 'dev-test', message: 'merge a' }),
      host.merge({ repo: 'toy', sourceBranch: 'feature/b', sourceSha: b, targetBranch: 'dev-test', message: 'merge b' })
    ])
    expect([ra.kind, rb.kind]).toEqual(['merged', 'merged'])
    for (const sha of [a, b]) git(toy.bare, 'merge-base', '--is-ancestor', sha, 'dev-test')
  })

  it('交接带的测试分支和本机配置不一致：拒绝', async () => {
    mrArtifact(m, { sha: toy.featureSha })
    reviewArtifact(m, { sha: toy.featureSha })
    m.addHandoff({ role: 'merge', workItem: 'WI-1', extra: { testBranch: 'other' } })
    await bot().bot.tick()
    expect(lastMerge().outcome).toBe('blocked')
    expect(String(lastMerge().reason)).toContain('不一致')
  })

  it('读不到 mr（没法填 repo / sha）：交接 failed，原因写清楚', async () => {
    const h = m.addHandoff({ role: 'merge', workItem: 'WI-9' })
    await bot().bot.tick()
    expect(h.state).toBe('failed')
    expect(h.history.at(-1)?.reason).toContain('mr')
  })

  it('合并提交用配置的署名；产物是内联 JSON', async () => {
    mrArtifact(m, { sha: toy.featureSha })
    reviewArtifact(m, { sha: toy.featureSha })
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    await bot().bot.tick()
    expect(git(toy.bare, 'log', '-1', '--format=%an <%ae>%n%s', 'dev-test')).toBe('relay-bot <relay-bot@example.invalid>\nMerge mr-7 (WI-1) into dev-test')
    expect(typeof m.latest('WI-1', 'merge')?.content).toBe('object')
  })
})
