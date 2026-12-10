import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// 敏感词检查脚本（scripts/deny-words-check.mjs）的测试：全部用临时目录里的假词表（acme、示例公司……），不碰真的词表文件。
const REPO = join(import.meta.dirname, '..', '..', '..')
const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'deny-words-'))
  dirs.push(d)
  return d
}

const gitEnv = () => {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  for (const k of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE)$/u.test(k)) delete env[k]
  return env
}
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', env: gitEnv() }).trim()

/** 一个临时仓库，里面带着被测的脚本；词表文件放在仓库外面。 */
function repo(words = ['acme', '示例公司']) {
  const dir = tmp()
  const wordsFile = join(tmp(), 'deny-words.txt')
  writeFileSync(wordsFile, `${words.join('\n')}\n`)
  git(dir, 'init', '-q', '-b', 'main')
  mkdirSync(join(dir, 'scripts', 'git-hooks'), { recursive: true })
  for (const f of ['deny-words.mjs', 'deny-words-check.mjs', 'git-hooks/pre-push']) cpSync(join(REPO, 'scripts', f), join(dir, 'scripts', f))
  const write = (path: string, text: string) => {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  const commit = (msg: string) => {
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', msg)
    return git(dir, 'rev-parse', 'HEAD')
  }
  const run = (args: string[] = [], env: NodeJS.ProcessEnv = {}, input?: string) => {
    const r = spawnSync('node', [join(dir, 'scripts', 'deny-words-check.mjs'), '--root', dir, '--words-file', wordsFile, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, ...(input !== undefined ? { input } : {}) })
    return { code: r.status, out: `${r.stdout}${r.stderr}` }
  }
  return { dir, wordsFile, write, commit, run }
}

describe('词表读取和失败方式', () => {
  it('干净的仓库：退出码 0', () => {
    const r = repo()
    r.write('a.txt', '一切正常\n')
    r.commit('init')
    expect(r.run()).toMatchObject({ code: 0, out: expect.stringContaining('通过') })
  })

  it('词表不存在：大声警告，默认当失败（退出码 3）；加 --allow-missing 才放行，仍然警告', () => {
    const r = repo()
    r.write('a.txt', 'x\n')
    r.commit('init')
    const none = r.run(['--words-file', join(tmp(), 'nope.txt')])
    expect(none.code).toBe(3)
    expect(none.out).toContain('不存在')
    const allowed = r.run(['--words-file', join(tmp(), 'nope.txt'), '--allow-missing'])
    expect(allowed.code).toBe(0)
    expect(allowed.out).toContain('没有检查')
  })

  it('词表是空的 / 只有注释和空行：同样按「没法检查」处理', () => {
    const r = repo(['# 只有注释', '', '   '])
    r.write('a.txt', 'x\n')
    r.commit('init')
    expect(r.run()).toMatchObject({ code: 3, out: expect.stringContaining('是空的') })
  })

  it('默认路径是 ~/.config/bot-mothership/deny-words.txt，环境变量 BOT_MOTHERSHIP_DENY_WORDS_FILE 可以换；脚本只读它（文件原样不变）', () => {
    const r = repo()
    r.write('a.txt', '这里有 ACME\n')
    r.commit('init')
    const r2 = spawnSync('node', [join(r.dir, 'scripts', 'deny-words-check.mjs'), '--root', r.dir], { encoding: 'utf8', env: { ...process.env, BOT_MOTHERSHIP_DENY_WORDS_FILE: r.wordsFile } })
    expect(r2.status).toBe(1)
    const home = tmp()
    const r3 = spawnSync('node', [join(r.dir, 'scripts', 'deny-words-check.mjs'), '--root', r.dir], { encoding: 'utf8', env: { ...process.env, HOME: home, BOT_MOTHERSHIP_DENY_WORDS_FILE: '' } })
    expect(r3.status).toBe(3) // 没设环境变量：看 $HOME/.config/bot-mothership/deny-words.txt，这个临时 HOME 里没有
    expect(readFileOnce(r.wordsFile)).toBe('acme\n示例公司\n')
  })
})

const readFileOnce = (p: string): string => execFileSync('cat', [p], { encoding: 'utf8' })

describe('扫全部文件', () => {
  it('命中：不区分大小写，打印「文件:行号 第 N 个词」；不打印词的原文，也不打印命中的那一行', () => {
    const r = repo()
    r.write('docs/a.md', '第一行\n第二行\n这里有 ACME 的内部说明 secret-context\n')
    r.write('b.txt', '示例公司\n')
    r.commit('init')
    const out = r.run()
    expect(out.code).toBe(1)
    expect(out.out).toContain('docs/a.md:3  第 1 个词')
    expect(out.out).toContain('b.txt:1  第 2 个词')
    expect(out.out.toLowerCase()).not.toContain('acme')
    expect(out.out).not.toContain('示例公司')
    expect(out.out).not.toContain('secret-context')
  })

  it('拆开拼写也挡：去掉空白、引号、加号后连写', () => {
    const r = repo()
    r.write('x.ts', "const a = 'ac' + 'me'\nconst b = \"示例\" + `公司`\nconst c = 'a c m e'\n")
    r.commit('init')
    const out = r.run()
    expect(out.code).toBe(1)
    for (const where of ['x.ts:1', 'x.ts:2', 'x.ts:3']) expect(out.out).toContain(where)
    expect(out.out.toLowerCase()).not.toContain('acme')
  })

  it('路径里有词：照样命中，但不打印路径', () => {
    const r = repo()
    r.write('notes-acme.txt', '正常内容\n')
    r.commit('init')
    const out = r.run()
    expect(out.code).toBe(1)
    expect(out.out.toLowerCase()).not.toContain('acme')
    expect(out.out).toContain('路径含词')
    r.write('sub/ACME-dir/ok.txt', '内容里也有 acme\n')
    r.commit('more')
    const out2 = r.run()
    expect(out2.out.toLowerCase()).not.toContain('acme')
    expect(out2.out).toContain('<路径含敏感词>:1')
  })

  it('二进制文件不扫；词表里的词按第几个报：第 1、2 个都对得上', () => {
    const r = repo(['acme', '示例公司', 'foo-bar'])
    writeFileSync(join(r.dir, 'bin.dat'), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from('acme')]))
    r.write('t.txt', 'x foo-bar y\n')
    r.commit('init')
    const out = r.run()
    expect(out.out).toContain('t.txt:1  第 3 个词')
    expect(out.out).not.toContain('bin.dat')
  })
})

describe('扫这次要推送的新增行和提交说明', () => {
  it('只报新增的行（旧提交里的不报）；提交说明里的词也报，说明只写提交号和行号', () => {
    const r = repo()
    r.write('a.txt', '旧的\n这行旧的有 acme\n')
    const base = r.commit('init')
    r.write('a.txt', '旧的\n这行旧的有 acme\n新增一行 ACME\n')
    r.write('b.txt', '干净\n')
    const tip = r.commit('这次提交说明里也有示例公司')
    const out = r.run(['--range', `${base}..${tip}`, '--no-tree'])
    expect(out.code).toBe(1)
    expect(out.out).toContain('a.txt:3  第 1 个词') // 只有新增的第 3 行，旧的第 2 行不报
    expect(out.out).not.toContain('a.txt:2')
    expect(out.out).toMatch(/提交 [0-9a-f]+（说明第 1 行）  第 2 个词/u)
    expect(out.out.toLowerCase()).not.toContain('acme')
    expect(out.out).not.toContain('示例公司')
  })

  it('新增的行是干净的：范围检查通过（旧提交里的词不拦推送）', () => {
    const r = repo()
    r.write('a.txt', '这行旧的有 acme\n')
    const base = r.commit('init')
    r.write('b.txt', '干净\n')
    const tip = r.commit('clean')
    expect(r.run(['--range', `${base}..${tip}`, '--no-tree']).code).toBe(0)
  })
})

describe('pre-push 钩子', () => {
  /** 一个裸远程 + 一个启用了钩子的克隆（钩子只在这个临时克隆里启用）。 */
  function withRemote(words?: string[]) {
    const r = repo(words)
    const remote = join(tmp(), 'remote.git')
    git(r.dir, 'init', '-q', '--bare', '-b', 'main', remote)
    git(r.dir, 'remote', 'add', 'origin', remote)
    r.write('a.txt', '干净\n')
    r.commit('init')
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'push', '-q', 'origin', 'main'], { cwd: r.dir, env: gitEnv() })
    git(r.dir, 'config', 'core.hooksPath', 'scripts/git-hooks')
    const push = (extra: NodeJS.ProcessEnv = {}) => spawnSync('git', ['push', 'origin', 'main'], { cwd: r.dir, encoding: 'utf8', env: { ...gitEnv(), BOT_MOTHERSHIP_DENY_WORDS_FILE: r.wordsFile, ...extra } })
    return { ...r, remote, push }
  }

  it('新增行有词：拒绝推送，远端没有新提交，输出里没有原词；干净的提交推得上去', () => {
    const t = withRemote()
    t.write('leak.txt', '内部：ACME\n')
    const leaked = t.commit('leak')
    const bad = t.push()
    expect(bad.status).not.toBe(0)
    expect(`${bad.stdout}${bad.stderr}`).toContain('leak.txt:1  第 1 个词')
    expect(`${bad.stdout}${bad.stderr}`.toLowerCase()).not.toContain('acme')
    expect(git(t.remote, 'rev-parse', 'main')).not.toBe(leaked)
    // 把含词的提交撤掉，换干净的
    git(t.dir, 'reset', '-q', '--hard', 'HEAD~1')
    t.write('ok.txt', '正常\n')
    const clean = t.commit('ok')
    const good = t.push()
    expect(good.status).toBe(0)
    expect(git(t.remote, 'rev-parse', 'main')).toBe(clean)
  })

  it('词表缺失：推送被拒绝（不是静默通过）', () => {
    const t = withRemote()
    t.write('ok.txt', '正常\n')
    t.commit('ok')
    const r = t.push({ BOT_MOTHERSHIP_DENY_WORDS_FILE: join(tmp(), 'nope.txt') })
    expect(r.status).not.toBe(0)
    expect(`${r.stdout}${r.stderr}`).toContain('不存在')
  })

  it('钩子继承了 GIT_DIR 等本地环境变量也不会弄坏仓库：照常按真正的仓库判断，两边的 core.bare 都还是 false', () => {
    const t = withRemote()
    const decoy = repo()
    decoy.write('d.txt', '无关\n')
    decoy.commit('decoy')
    t.write('leak.txt', '内部：ACME\n')
    const leaked = t.commit('leak')
    const stdin = `refs/heads/main ${leaked} refs/heads/main ${git(t.remote, 'rev-parse', 'main')}\n`
    const hook = spawnSync(join(t.dir, 'scripts', 'git-hooks', 'pre-push'), ['origin', t.remote], { cwd: t.dir, input: stdin, encoding: 'utf8', env: { ...process.env, GIT_DIR: join(decoy.dir, '.git'), GIT_WORK_TREE: decoy.dir, GIT_INDEX_FILE: join(decoy.dir, '.git', 'index'), BOT_MOTHERSHIP_DENY_WORDS_FILE: t.wordsFile } })
    expect(hook.status).toBe(1) // 按 t.dir 里的提交判断，命中了
    expect(hook.stderr).toContain('leak.txt:1')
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
