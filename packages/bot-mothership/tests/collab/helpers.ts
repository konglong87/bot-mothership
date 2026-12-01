import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import { createCollab } from '../../src/collab/collab.ts'
import type { Collab } from '../../src/collab/collab.ts'
import { ConfigSchema } from '../../src/collab/config.ts'
import type { CollabConfig } from '../../src/collab/config.ts'
import type { Actor, Ctx } from '../../src/collab/types.ts'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

export const tmp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'collab-test-'))
  dirs.push(dir)
  return dir
}

export const bot = (id: string): Ctx => ({ actor: { kind: 'bot', id } })
export const person = (id: string): Ctx => ({ actor: { kind: 'person', id } })
export const actorOf = (ctx: Ctx): Actor => ctx.actor

/** 测试里每个角色先排好几个 bot（核心默认名单是空的）。 */
export const TEST_BOTS = { requirement: ['requirement-bot'], design: ['figma-bot'], dev: ['wish-dev', 'autofix'], review: ['review-bot'] }

export function makeConfig(overrides: Partial<Parameters<typeof ConfigSchema.parse>[0]> = {}): CollabConfig {
  const base = tmp()
  const parsed = ConfigSchema.parse({
    root: join(base, 'artifacts'),
    bots: TEST_BOTS,
    owners: { 'REQ-P001': 'alice' },
    mergers: ['merger1'],
    defaultPerson: 'lead',
    ...overrides
  })
  return { ...parsed, auditPath: parsed.auditPath ?? join(base, 'audit.jsonl') }
}

/** 一个可控的时钟，每次调用前进 1 秒，让时间戳可预测。 */
export function makeCollab(overrides: Partial<Parameters<typeof ConfigSchema.parse>[0]> = {}): Collab {
  let t = Date.parse('2026-12-01T00:00:00.000Z')
  return createCollab(makeConfig(overrides), () => new Date((t += 1000)))
}

const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 'tester', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'tester', GIT_COMMITTER_EMAIL: 't@t' }
  }).trim()

/** 建一个本地测试仓库：main 上有一个提交，mr/<mrId> 分支上有一个新提交。返回仓库路径和 MR 分支当前 SHA。 */
export function makeRepo(mrId = 'mr-1'): { repo: string; sha: string; git: (...args: string[]) => string } {
  const repo = tmp()
  git(repo, 'init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'README.md'), 'hello\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  git(repo, 'checkout', '-q', '-b', `mr/${mrId}`)
  writeFileSync(join(repo, 'feature.txt'), 'feature\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'feature')
  const sha = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'checkout', '-q', 'main')
  return { repo, sha, git: (...args) => git(repo, ...args) }
}

export const reviewJson = (over: Partial<{ mr: string; sourceSha: string; verdict: string; findings: unknown[]; summary: string }> = {}): string =>
  JSON.stringify({ mr: 'mr-1', sourceSha: 'abcdef1234567', verdict: 'pass', findings: [], summary: 'ok', ...over })

/** 写一个已确认的产物（bot 写草稿，人确认）。 */
export async function putConfirmed(c: Collab, workItem: string, type: 'requirement' | 'design' | 'plan', content = '# 正文\n'): Promise<string> {
  const m = await c.store.put(bot('requirement-bot'), { project: 'proj', workItem, type, content })
  const ref = `${workItem}/${type}@v${m.version}`
  await c.store.confirm(person('alice'), ref)
  return ref
}
