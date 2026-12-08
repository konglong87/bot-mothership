import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FakeMothership } from './fake-mothership.ts'
import type { Log } from '../src/log.ts'

export const TOKEN = 'mss_test_token_0123456789'

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=tester', '-c', 'user.email=tester@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

export const tmp = (prefix = 'relay-test-'): string => mkdtempSync(join(tmpdir(), prefix))

export interface Toy {
  /** 本机裸仓库（当「Codeup」）。 */
  bare: string
  /** 开发者工作副本，用来造提交。 */
  work: string
  /** feature 分支的头。 */
  featureSha: string
  mainSha: string
}

/** 玩具仓库：main + dev-test（共同起点），feature/x 改了 app.txt。建一次，之后每次复制一份（比重新 git init 快得多）。 */
let template: Toy | undefined
export function makeToy(): Toy {
  template ??= buildToy()
  const root = tmp('relay-toy-')
  const t = template
  const srcRoot = join(t.bare, '..')
  cpSync(srcRoot, root, { recursive: true })
  const bare = join(root, 'toy.git')
  const work = join(root, 'work')
  git(work, 'remote', 'set-url', 'origin', bare)
  return { bare, work, featureSha: t.featureSha, mainSha: t.mainSha }
}

function buildToy(): Toy {
  const root = tmp('relay-toy-')
  const bare = join(root, 'toy.git')
  const work = join(root, 'work')
  mkdirSync(work)
  git(root, 'init', '--bare', '-b', 'main', bare)
  git(work, 'init', '-b', 'main')
  writeFileSync(join(work, 'app.txt'), 'line1\nline2\nline3\n')
  git(work, 'add', '.')
  git(work, 'commit', '-m', 'init')
  git(work, 'remote', 'add', 'origin', bare)
  git(work, 'push', 'origin', 'main')
  git(work, 'push', 'origin', 'main:refs/heads/dev-test')
  git(work, 'checkout', '-b', 'feature/x')
  writeFileSync(join(work, 'app.txt'), 'line1\nline2 fixed\nline3\n')
  git(work, 'commit', '-am', 'fix line2')
  git(work, 'push', 'origin', 'feature/x')
  return { bare, work, featureSha: git(work, 'rev-parse', 'HEAD'), mainSha: git(work, 'rev-parse', 'main') }
}

/** 往某分支再推一个提交（默认改 app.txt 第 2 行，故意和 feature/x 冲突）。 */
export function pushCommit(toy: Toy, branch: string, file: string, content: string, base = branch): string {
  git(toy.work, 'fetch', 'origin')
  git(toy.work, 'checkout', '-B', branch, `origin/${base}`)
  writeFileSync(join(toy.work, file), content)
  git(toy.work, 'add', '.')
  git(toy.work, 'commit', '-m', `change ${file}`)
  git(toy.work, 'push', '--force', 'origin', branch)
  return git(toy.work, 'rev-parse', 'HEAD')
}

export function collectLog(): { log: Log; lines: string[] } {
  const lines: string[] = []
  return { lines, log: e => void lines.push(JSON.stringify(e)) }
}

export function setupMothership(m: FakeMothership, roles = ['merge', 'deploy', 'test']): void {
  m.addToken(TOKEN, 'relay-merge', roles, ['merge', 'deploy', 'test'])
}

export function mrArtifact(m: FakeMothership, o: { workItem?: string; repo?: string; sha: string; branch?: string; mr?: string }): string {
  return m.putArtifact({ workItem: o.workItem ?? 'WI-1', type: 'mr', content: { workItem: o.workItem ?? 'WI-1', repo: o.repo ?? 'toy', mr: o.mr ?? 'mr-7', url: 'https://example.com/mr/7', sourceBranch: o.branch ?? 'feature/x', sha: o.sha }, author: 'dev' }).ref
}
export function reviewArtifact(m: FakeMothership, o: { workItem?: string; sha: string; verdict?: string; field?: 'sha' | 'sourceSha' }): string {
  return m.putArtifact({ workItem: o.workItem ?? 'WI-1', type: 'review', content: { verdict: o.verdict ?? 'pass', mr: 'mr-7', [o.field ?? 'sha']: o.sha, ...(o.field === 'sourceSha' ? { findings: [{ level: 'suggest', file: 'app.txt', line: 2, text: 'nit' }], summary: '看过了，没问题' } : { items: [] }) }, author: 'review-gate' }).ref
}
