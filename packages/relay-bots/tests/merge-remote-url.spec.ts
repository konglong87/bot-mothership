import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { LocalGitHost } from '../src/adapters/local-git-host.ts'
import { ConfigError, loadConfig } from '../src/config.ts'
import { git, makeToy, pushCommit, tmp } from './helpers.ts'
import type { Toy } from './helpers.ts'

/** 「远端」用 `url` 配置（这里用 file 路径当 git 地址，和 Codeup 的 https / ssh 地址走同一条代码路径）：每次从远端克隆到临时目录，合并后只推测试分支。 */
let toy: Toy
beforeEach(() => {
  toy = makeToy()
})
const head = (b: string): string => git(toy.bare, 'rev-parse', `refs/heads/${b}`)
const host = (extra: { protectedBranches?: string[] } = {}): LocalGitHost => new LocalGitHost({ repos: { 'Team/toy': { url: toy.bare } }, ...extra })
const req = (o: Partial<Parameters<LocalGitHost['merge']>[0]> = {}): Parameters<LocalGitHost['merge']>[0] => ({ repo: 'Team/toy', sourceBranch: 'feature/x', sourceSha: toy.featureSha, targetBranch: 'dev-test', message: 'Merge mr-7 into dev-test', ...o })

describe('LocalGitHost：用 url 对远端仓库合并', () => {
  it('branchHead 走 ls-remote：读到头；分支不存在 → undefined；没配置的仓库 → undefined；远端读不了 → 抛错', async () => {
    expect(await host().branchHead('Team/toy', 'feature/x')).toBe(toy.featureSha)
    expect(await host().branchHead('Team/toy', 'nope')).toBeUndefined()
    expect(await host().branchHead('Other/repo', 'main')).toBeUndefined()
    const broken = new LocalGitHost({ repos: { 'Team/toy': { url: join(tmp(), 'missing.git') } } })
    await expect(broken.branchHead('Team/toy', 'main')).rejects.toThrow(/读不了远端/)
  })

  it('干净合并：只推测试分支，别的分支都不动', async () => {
    const before = { main: head('main'), feature: head('feature/x') }
    const r = await host().merge(req())
    expect(r).toMatchObject({ kind: 'merged' })
    expect(r.kind === 'merged' && r.mergedSha).toBe(head('dev-test'))
    expect(git(toy.bare, 'merge-base', '--is-ancestor', toy.featureSha, 'dev-test')).toBe('')
    expect(head('main')).toBe(before.main)
    expect(head('feature/x')).toBe(before.feature)
    expect(git(toy.bare, 'for-each-ref', '--format=%(refname)', 'refs/heads').split('\n').sort()).toEqual(['refs/heads/dev-test', 'refs/heads/feature/x', 'refs/heads/main'])
  })

  it('冲突：conflict，不推送，测试分支不变', async () => {
    const devHead = pushCommit(toy, 'dev-test', 'app.txt', 'line1\nline2 other\nline3\n', 'dev-test')
    const r = await host().merge(req())
    expect(r.kind).toBe('conflict')
    expect(r.kind === 'conflict' && r.files).toContain('app.txt')
    expect(head('dev-test')).toBe(devHead)
  })

  it('已经在测试分支里：不重复合', async () => {
    const first = await host().merge(req())
    const second = await host().merge(req())
    expect(second).toMatchObject({ kind: 'merged', mergedSha: first.kind === 'merged' ? first.mergedSha : '' })
  })

  it.each(['main', 'master', 'release/1.0'])('目标是正式分支 %s：拒绝，远端不动', async b => {
    const mainBefore = head('main')
    expect((await host().merge(req({ targetBranch: b }))).kind).toBe('blocked')
    expect(head('main')).toBe(mainBefore)
  })

  it('既没有 path 也没有 url：blocked', async () => {
    const h = new LocalGitHost({ repos: { 'Team/toy': {} } })
    expect((await h.merge(req())).kind).toBe('blocked')
  })
})

describe('配置：merge.repos.<repo>.url', () => {
  const write = (repo: object): string => {
    const p = join(tmp('relay-cfg-'), 'relay-bot.json')
    writeFileSync(p, JSON.stringify({ mothership: { url: 'http://127.0.0.1:1', tokenFile: 'x' }, role: 'merge', merge: { repos: { 'Team/toy': { testBranch: 'dev-test', ...repo } } } }))
    return p
  }
  it('只写 url 可以；path 和 url 都没有 / 都有：拒绝', () => {
    expect(loadConfig(write({ url: 'https://codeup.example.invalid/org/Team/toy.git' })).config.merge?.repos['Team/toy']?.url).toContain('codeup.example.invalid')
    expect(loadConfig(write({ url: 'git@codeup.example.invalid:org/Team/toy.git' })).config.merge?.repos['Team/toy']?.url).toBeTruthy()
    expect(() => loadConfig(write({}))).toThrow(ConfigError)
    expect(() => loadConfig(write({ path: '/tmp/a.git', url: 'https://x.invalid/a.git' }))).toThrow(ConfigError)
  })
  it('url 里带用户名密码 / 以 - 开头：拒绝（凭据交给 git 的凭据助手或 ssh）', () => {
    expect(() => loadConfig(write({ url: 'https://user:secret@codeup.example.invalid/a.git' }))).toThrow(/用户名密码/)
    expect(() => loadConfig(write({ url: '--upload-pack=evil' }))).toThrow(/不合法/)
  })
  it('测试分支仍然不能是正式分支', () => {
    expect(() => loadConfig(write({ url: 'https://codeup.example.invalid/a.git', testBranch: 'master' }))).toThrow(/正式分支/)
  })
})
