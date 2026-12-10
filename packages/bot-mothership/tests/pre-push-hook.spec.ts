import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanGitEnv } from './git-env.ts'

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
const gitEnv = () => ({ ...cleanGitEnv(), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' })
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

// 钩子按「基点..要推的提交」调用 leak-check --range；leak-check 还没带 --range 的时候（交付卡会话在加），下面几条依赖它的场景先跳过
const HAS_RANGE = readFileSync(join(REPO, 'scripts', 'leak-check.mjs'), 'utf8').includes("'--range'")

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
    const leaked = t.commit('leak.txt', '内部：ACME\n', 'leak')
    const stdin = `refs/heads/main ${leaked} refs/heads/main ${git(t.remote, 'rev-parse', 'main')}\n` // 钩子从标准输入读要推送的引用
    const hook = spawnSync(join(t.dir, 'scripts', 'git-hooks', 'pre-push'), ['origin', t.remote], { cwd: t.dir, input: stdin, encoding: 'utf8', env: { ...process.env, GIT_DIR: join(decoy.dir, '.git'), GIT_WORK_TREE: decoy.dir, GIT_INDEX_FILE: join(decoy.dir, '.git', 'index'), HOME: t.home, LEAK_DENY_WORDS_FILE: t.wordsFile } })
    expect(hook.status).toBe(1) // 按 t.dir 里的提交判断，命中了
    expect(hook.stderr).toContain('leak.txt')
    for (const d of [t.dir, decoy.dir]) expect(git(d, 'config', '--get', 'core.bare')).toBe('false')
  })
})

describe.skipIf(!HAS_RANGE)('pre-push 钩子：每个要推送的引用都扫（逐行读标准输入）', () => {
  const text = (r: { stdout: string; stderr: string }) => `${r.stdout}${r.stderr}`
  const pushRefs = (t: ReturnType<typeof setup>, ...refspecs: string[]) => spawnSync('git', ['push', ...refspecs], { cwd: t.dir, encoding: 'utf8', env: { ...gitEnv(), HOME: t.home, LEAK_DENY_WORDS_FILE: t.wordsFile } })

  it('推的不是当前分支：当前分支干净、另一个分支有词，照样拒绝，远端没有这个分支', () => {
    const t = setup()
    git(t.dir, 'switch', '-q', '-c', 'feature')
    t.commit('leak.txt', '内部：ACME\n', 'leak on feature')
    git(t.dir, 'switch', '-q', 'main') // 当前分支 main 是干净的
    const r = pushRefs(t, 'origin', 'feature')
    expect(r.status).not.toBe(0)
    expect(text(r).toLowerCase()).not.toContain('acme')
    expect(git(t.remote, 'branch', '--list', 'feature')).toBe('')
  })

  it('推 tag：tag 指向的提交里有词就拒绝；干净的 tag 推得上去', () => {
    const t = setup()
    git(t.dir, 'switch', '-q', '-c', 'side')
    t.commit('leak.txt', '内部：ACME\n', 'leak')
    git(t.dir, 'tag', '-a', 'v-leak', '-m', 'leak tag')
    git(t.dir, 'switch', '-q', 'main') // 当前分支是干净的，只有 tag 指向有词的提交
    const bad = pushRefs(t, 'origin', 'v-leak')
    expect(bad.status).not.toBe(0)
    expect(git(t.remote, 'tag', '--list')).toBe('')
    git(t.dir, 'tag', 'v-ok')
    expect(pushRefs(t, 'origin', 'v-ok').status).toBe(0)
    expect(git(t.remote, 'tag', '--list')).toBe('v-ok')
  })

  it('推到不叫 origin 的远端、没有 origin/main：新分支里有词照样拒绝', () => {
    const t = setup()
    git(t.dir, 'remote', 'rename', 'origin', 'backup')
    git(t.dir, 'update-ref', '-d', 'refs/remotes/backup/main')
    git(t.dir, 'switch', '-q', '-c', 'feature')
    t.commit('leak.txt', '内部：ACME\n', 'leak')
    git(t.dir, 'switch', '-q', 'main')
    const r = pushRefs(t, 'backup', 'feature')
    expect(r.status).not.toBe(0)
    expect(text(r).toLowerCase()).not.toContain('acme')
    expect(text(r)).toContain('git fetch') // 找不到远端主干，没法算新增：提示先 git fetch，不是静默放行
    expect(git(t.remote, 'branch', '--list', 'feature')).toBe('')
  })

  it('没有任何远端主干时，干净的新分支也被拒绝并提示先 git fetch（不放行没法检查的推送）', () => {
    const t = setup()
    git(t.dir, 'remote', 'rename', 'origin', 'backup')
    git(t.dir, 'update-ref', '-d', 'refs/remotes/backup/main')
    git(t.dir, 'switch', '-q', '-c', 'clean')
    t.commit('ok.txt', '正常\n', 'ok')
    const r = pushRefs(t, 'backup', 'clean')
    expect(r.status).not.toBe(0)
    expect(text(r)).toContain('先 git fetch')
  })

  it('远端 sha 本地没有（远端有我们没拉下来的提交）：退回共同祖先，干净的照样通过', () => {
    const t = setup()
    t.commit('ok.txt', '正常\n', 'ok')
    const stdin = `refs/heads/main ${git(t.dir, 'rev-parse', 'HEAD')} refs/heads/main ${'deadbeef'.repeat(5)}\n`
    const hook = spawnSync(join(t.dir, 'scripts', 'git-hooks', 'pre-push'), ['origin', t.remote], { cwd: t.dir, input: stdin, encoding: 'utf8', env: { ...gitEnv(), HOME: t.home, LEAK_DENY_WORDS_FILE: t.wordsFile } })
    expect(hook.status).toBe(0)
  })

  it('leak-check 退出码 3（基准或范围不对）：提示先 git fetch，并拒绝推送；退出码 2（清单是空的）也拒绝', () => {
    const t = setup()
    t.commit('ok.txt', '正常\n', 'ok')
    const run = (code: number) => {
      writeFileSync(join(t.dir, 'scripts', 'leak-check.mjs'), `process.exit(${code})\n`) // 换成只返回指定退出码的替身
      const stdin = `refs/heads/main ${git(t.dir, 'rev-parse', 'HEAD')} refs/heads/main ${git(t.remote, 'rev-parse', 'main')}\n`
      return spawnSync(join(t.dir, 'scripts', 'git-hooks', 'pre-push'), ['origin', t.remote], { cwd: t.dir, input: stdin, encoding: 'utf8', env: { ...gitEnv(), HOME: t.home } })
    }
    const three = run(3)
    expect(three.status).not.toBe(0)
    expect(three.stderr).toContain('先 git fetch')
    expect(run(2).status).not.toBe(0)
    expect(run(0).status).toBe(0)
  })

  it('推到不叫 origin 的远端、有它自己的 main：只扫新增的，旧提交里的词不拦推送', () => {
    const t = setup()
    t.commit('old.txt', '旧的：ACME\n', 'old leak, already on the remote')
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'push', '-q', 'origin', 'main'], { cwd: t.dir, env: gitEnv() })
    git(t.dir, 'remote', 'rename', 'origin', 'backup')
    git(t.dir, 'switch', '-q', '-c', 'feature')
    t.commit('ok.txt', '正常\n', 'ok')
    expect(pushRefs(t, 'backup', 'feature').status).toBe(0)
  })

  it('删除远端分支：跳过；同时推两个引用，只要有一个有词就整体拒绝（另一个也不会推上去）', () => {
    const t = setup()
    git(t.dir, 'switch', '-q', '-c', 'clean')
    t.commit('ok.txt', '正常\n', 'ok')
    expect(pushRefs(t, 'origin', 'clean').status).toBe(0)
    expect(pushRefs(t, 'origin', ':clean').status).toBe(0) // 删除：没有要扫的
    git(t.dir, 'switch', '-q', '-c', 'good')
    t.commit('ok2.txt', '正常\n', 'ok2')
    git(t.dir, 'switch', '-q', '-c', 'bad')
    t.commit('leak.txt', '内部：ACME\n', 'leak')
    git(t.dir, 'switch', '-q', 'good') // 当前分支是干净的
    const r = pushRefs(t, 'origin', 'good', 'bad')
    expect(r.status).not.toBe(0)
    expect(git(t.remote, 'branch', '--list', 'good')).toBe('')
  })
})

describe('发版包里不能有 deny-words* / forbidden-words* 文件', () => {
  const find = (names: string[]) => JSON.parse(execFileSync('node', ['--input-type=module', '-e', `import { findDenyFiles } from ${JSON.stringify(join(REPO, 'release', 'deny-files-check.mjs'))}; console.log(JSON.stringify(findDenyFiles(${JSON.stringify(names)})))`], { encoding: 'utf8' })) as string[]

  it('不论在哪一层、大小写，文件名以 deny-words 开头的都找出来；别的名字不误报', () => {
    expect(find(['package/lib/a.js', 'package/deny-words.txt', 'x/Deny-Words.bak', 'deny-words'])).toEqual(['package/deny-words.txt', 'x/Deny-Words.bak', 'deny-words'])
    expect(find(['package/forbidden-words.txt', 'a/b/Forbidden-Words.bak', 'package/lib/a.js'])).toEqual(['package/forbidden-words.txt', 'a/b/Forbidden-Words.bak'])
    expect(find(['package/lib/denied-words.js', 'package/README.md', 'a/deny_words.md', 'a/forbidden_words.md', 'a/not-forbidden-words.js'])).toEqual([])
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
    expect(call('bad.tgz').stderr).toContain('1 个叫 deny-words* 或 forbidden-words*')
    expect(call('bad.tgz').stderr.toLowerCase()).not.toContain('acme')
    rmSync(join(d, 'package', 'deny-words.txt'))
    writeFileSync(join(d, 'package', 'forbidden-words.txt'), 'acme\n')
    execFileSync('tar', ['-czf', join(d, 'bad2.tgz'), '-C', d, 'package'])
    expect(call('bad2.tgz').status).not.toBe(0)
    rmSync(join(d, 'package', 'forbidden-words.txt'))
    execFileSync('tar', ['-czf', join(d, 'ok2.tgz'), '-C', d, 'package'])
    expect(call('ok2.tgz').status).toBe(0)
  })
})
