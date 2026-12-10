import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// pre-push 钩子（scripts/git-hooks/pre-push，只调用 scripts/leak-check.mjs）和发版包检查的测试：全部用临时目录里的假词表，不碰本机真文件。
const REPO = join(import.meta.dirname, '..', '..', '..')
const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'pre-push-'))
  dirs.push(d)
  return d
}
const gitEnv = () => {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  for (const k of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE)$/u.test(k)) delete env[k]
  return env
}
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', env: gitEnv() }).trim()

/** 一个带钩子和脚本的临时克隆 + 裸远程；假词表在仓库外面。 */
function setup() {
  const dir = tmp()
  const home = tmp()
  const wordsFile = join(tmp(), 'words.txt')
  writeFileSync(wordsFile, 'acme\n示例公司\n')
  git(dir, 'init', '-q', '-b', 'main')
  mkdirSync(join(dir, 'scripts', 'git-hooks'), { recursive: true })
  for (const f of ['leak-check.mjs', 'git-hooks/pre-push']) cpSync(join(REPO, 'scripts', f), join(dir, 'scripts', f))
  const remote = join(tmp(), 'remote.git')
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote)
  git(dir, 'remote', 'add', 'origin', remote)
  const commit = (path: string, text: string, msg: string) => {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), text)
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', msg)
    return git(dir, 'rev-parse', 'HEAD')
  }
  commit('a.txt', '干净\n', 'init')
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'push', '-q', 'origin', 'main'], { cwd: dir, env: gitEnv() })
  git(dir, 'config', 'core.hooksPath', 'scripts/git-hooks')
  const push = (env: NodeJS.ProcessEnv = {}) => spawnSync('git', ['push', 'origin', 'main'], { cwd: dir, encoding: 'utf8', env: { ...gitEnv(), HOME: home, LEAK_DENY_WORDS_FILE: wordsFile, ...env } })
  return { dir, home, wordsFile, remote, commit, push }
}

describe('pre-push 钩子：只调用 leak-check', () => {
  it('新增行里有词：拒绝推送，远端没有新提交，输出里没有原词；干净的提交推得上去', () => {
    const t = setup()
    const leaked = t.commit('leak.txt', '内部：ACME\n', 'leak')
    const bad = t.push()
    const text = `${bad.stdout}${bad.stderr}`
    expect(bad.status).not.toBe(0)
    expect(text).toContain('敏感内容')
    expect(text.toLowerCase()).not.toContain('acme')
    expect(git(t.remote, 'rev-parse', 'main')).not.toBe(leaked)
    git(t.dir, 'reset', '-q', '--hard', 'HEAD~1')
    const clean = t.commit('ok.txt', '正常\n', 'ok')
    expect(t.push().status).toBe(0)
    expect(git(t.remote, 'rev-parse', 'main')).toBe(clean)
  })

  it('词表是空的：推送被拒绝（不是静默通过）', () => {
    const t = setup()
    t.commit('ok.txt', '正常\n', 'ok')
    const r = t.push({ LEAK_DENY_WORDS_FILE: join(tmp(), 'nope.txt') })
    expect(r.status).not.toBe(0)
    expect(`${r.stdout}${r.stderr}`).toContain('清单是空的')
  })

  it('钩子继承了 GIT_DIR 等本地环境变量也不会弄坏仓库：按真正的仓库判断，两边的 core.bare 都还是 false', () => {
    const t = setup()
    const decoy = setup()
    t.commit('leak.txt', '内部：ACME\n', 'leak')
    const hook = spawnSync(join(t.dir, 'scripts', 'git-hooks', 'pre-push'), ['origin', t.remote], { cwd: t.dir, input: '', encoding: 'utf8', env: { ...process.env, GIT_DIR: join(decoy.dir, '.git'), GIT_WORK_TREE: decoy.dir, GIT_INDEX_FILE: join(decoy.dir, '.git', 'index'), HOME: t.home, LEAK_DENY_WORDS_FILE: t.wordsFile } })
    expect(hook.status).toBe(1) // 按 t.dir 里的提交判断，命中了
    expect(hook.stderr).toContain('leak.txt')
    for (const d of [t.dir, decoy.dir]) expect(git(d, 'config', '--get', 'core.bare')).toBe('false')
  })
})

describe('发版包里不能有 deny-words* 文件', () => {
  const find = (names: string[]) => JSON.parse(execFileSync('node', ['--input-type=module', '-e', `import { findDenyFiles } from ${JSON.stringify(join(REPO, 'release', 'deny-files-check.mjs'))}; console.log(JSON.stringify(findDenyFiles(${JSON.stringify(names)})))`], { encoding: 'utf8' })) as string[]

  it('不论在哪一层、大小写，文件名以 deny-words 开头的都找出来；别的名字不误报', () => {
    expect(find(['package/lib/a.js', 'package/deny-words.txt', 'x/Deny-Words.bak', 'deny-words'])).toEqual(['package/deny-words.txt', 'x/Deny-Words.bak', 'deny-words'])
    expect(find(['package/lib/denied-words.js', 'package/README.md', 'a/deny_words.md'])).toEqual([])
  })

  it('assertNoDenyFiles：包里有就抛错（只写包名和个数，不列词表内容）；没有就通过', () => {
    const d = tmp()
    mkdirSync(join(d, 'package'))
    writeFileSync(join(d, 'package', 'ok.txt'), 'x')
    execFileSync('tar', ['-czf', join(d, 'ok.tgz'), '-C', d, 'package'])
    writeFileSync(join(d, 'package', 'deny-words.txt'), 'acme\n')
    execFileSync('tar', ['-czf', join(d, 'bad.tgz'), '-C', d, 'package'])
    const call = (f: string) => spawnSync('node', ['--input-type=module', '-e', `import { assertNoDenyFiles } from ${JSON.stringify(join(REPO, 'release', 'deny-files-check.mjs'))}; assertNoDenyFiles(${JSON.stringify(join(d, f))})`], { encoding: 'utf8' })
    expect(call('bad.tgz').status).not.toBe(0)
    expect(call('bad.tgz').stderr).toContain('1 个叫 deny-words*')
    expect(call('bad.tgz').stderr.toLowerCase()).not.toContain('acme')
    rmSync(join(d, 'package', 'deny-words.txt'))
    execFileSync('tar', ['-czf', join(d, 'ok2.tgz'), '-C', d, 'package'])
    expect(call('ok2.tgz').status).toBe(0)
  })
})
