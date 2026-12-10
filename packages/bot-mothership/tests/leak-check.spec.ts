// 防泄漏扫描脚本 scripts/leak-check.mjs 的测试（只依赖这个脚本，不依赖任何包的代码，可以原样搬到别的分支）。
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error 仓库根目录下的普通 JS 脚本，没有类型声明
import { fold, loadDenyWords, main, matcher } from '../../../scripts/leak-check.mjs'

const ROOT = join(import.meta.dirname, '..', '..', '..')
const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'leak-'))
  dirs.push(d)
  return d
}

/** 跑 git 用的环境：去掉 `git rev-parse --local-env-vars` 列出的变量（GIT_DIR、GIT_WORK_TREE、GIT_INDEX_FILE……）。不去掉的话，外面设了 GIT_DIR，测试就会往别的仓库里写提交。 */
const cleanEnv = (): NodeJS.ProcessEnv => {
  const env = { ...process.env }
  for (const k of execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8', cwd: tmpdir() }).split('\n').filter(Boolean)) delete env[k]
  return env
}
/** 在 repo 里跑 git（只认 -C 指的目录，不受外面的 GIT_DIR 影响）。 */
const gitAt = (repo: string) => (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=tester', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', env: cleanEnv() })

describe('防泄漏：敏感词清单只来自本机（和需求门禁同一个机制）', () => {
  it('没有环境变量、没有文件 = 空；扫描脚本以 2 退出（不会因为忘了配置就放行）', () => {
    const home = tmp()
    expect(loadDenyWords({}, home)).toEqual([])
    const err: string[] = []
    expect(main(['--tree'], { HOME: home }, () => {}, (s: string) => err.push(s), ROOT)).toBe(2)
    expect(err.join('')).toContain('清单是空的')
  })

  it('本机文件和环境变量合并去重，需求门禁的禁用词表也读', () => {
    const home = tmp()
    mkdirSync(join(home, '.config', 'bot-mothership'), { recursive: true })
    mkdirSync(join(home, '.config', 'req-gate'), { recursive: true })
    writeFileSync(join(home, '.config', 'bot-mothership', 'deny-words.txt'), '# 注释行\nzzqword\nqqxword,')
    writeFileSync(join(home, '.config', 'req-gate', 'forbidden-words.txt'), 'qqxword\nwwvword')
    expect(loadDenyWords({ LEAK_DENY_WORDS: 'zzqword, kkjword' }, home)).toEqual(['zzqword', 'kkjword', 'qqxword', 'wwvword'])
  })

  it('拆开拼写也认得出来（空格、连字符、下划线、点、大小写、全角）', () => {
    const m = matcher(['zzqword'])
    for (const line of ['ZZQWORD', 'z z q w o r d', 'zzq-word', 'zzq_word', 'zzq.word', 'ｚｚｑｗｏｒｄ']) expect(m(line)).toBe(0)
    expect(m('zzq word2')).toBe(0)
    expect(m('nothing here')).toBe(-1)
    expect(fold('A-b_C')).toBe('abc')
  })

  it('扫待推送的提交：改动和提交说明里都查；命中只报位置，不显示命中的词', () => {
    const repo = tmp()
    const git = gitAt(repo)
    git('init', '-q', '-b', 'main')
    writeFileSync(join(repo, 'a.txt'), 'hello\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    const base = git('rev-parse', 'HEAD').trim()
    writeFileSync(join(repo, 'a.txt'), 'hello\nuse zzq-word here\n')
    git('add', '.')
    git('commit', '-q', '-m', 'mention z z q word in message')
    const err: string[] = []
    expect(main(['--base', base], { HOME: tmp(), LEAK_DENY_WORDS: 'zzqword' }, () => {}, (s: string) => err.push(s), repo)).toBe(1)
    const text = err.join('\n')
    expect(text).toContain('提交说明')
    expect(text).toContain('a.txt')
    expect(fold(text)).not.toContain('zzqword')
    expect(main(['--tree'], { HOME: tmp(), LEAK_DENY_WORDS: 'zzqword' }, () => {}, () => {}, repo)).toBe(1)
  })

  it('用这台机器上的真实清单扫本分支待推送的提交（改动、文件名、提交说明；清单不在仓库里，没有清单就跳过）', ({ skip }) => {
    if (loadDenyWords().length === 0) skip()
    const err: string[] = []
    // 全仓库 / 全历史扫描（--tree / --history）是手动命令：main 上以前留下的要另外处理，不让它挡住这里
    expect(main(['--base', 'origin/main'], process.env, () => {}, (s: string) => err.push(s), ROOT), err.join('\n')).toBe(0)
  })

  it('文件名命中：不打印文件名；删掉的文件、二进制内容、零宽字符和拼接写法也认得出', () => {
    const repo = tmp()
    const git = gitAt(repo)
    git('init', '-q', '-b', 'main')
    writeFileSync(join(repo, 'zzq-word-notes.md'), 'clean\n')
    writeFileSync(join(repo, 'b.bin'), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from('zzqword')]))
    writeFileSync(join(repo, 'c.ts'), "const w = 'zz\u200bq' + 'word'\n")
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    const base = git('rev-parse', 'HEAD').trim()
    git('rm', '-q', 'c.ts')
    git('commit', '-q', '-m', 'drop')
    const env = { HOME: tmp(), LEAK_DENY_WORDS: 'zzqword' }
    const tree: string[] = []
    expect(main(['--tree'], env, () => {}, (s: string) => tree.push(s), repo)).toBe(1)
    expect(tree.join('\n')).toContain('文件名本身命中，已隐藏')
    expect(tree.join('\n')).toContain('b.bin')
    expect(fold(tree.join('\n'))).not.toContain('zzqword')
    const hist: string[] = []
    expect(main(['--history'], env, () => {}, (s: string) => hist.push(s), repo)).toBe(1)
    expect(hist.join('\n')).toContain('c.ts（删的行）') // 删掉的文件记成原来的文件名，不是 /dev/null
    expect(hist.join('\n')).toContain('改动文件的文件名（已隐藏）')
    // 提交范围模式只看新增的：base 之后只删了 c.ts（删掉的内容本来就在基准里，不是新泄漏）
    expect(main(['--base', base], env, () => {}, () => {}, repo)).toBe(0)
  })

  it('中文文件名在提交模式下也查；内容命中时，文件名本身也命中的话一起隐藏', () => {
    const repo = tmp()
    const git = gitAt(repo)
    git('init', '-q', '-b', 'main')
    writeFileSync(join(repo, 'a.txt'), 'x\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    const base = git('rev-parse', 'HEAD').trim()
    writeFileSync(join(repo, '笔记甲乙丙丁.md'), 'clean\n')
    writeFileSync(join(repo, '记录甲乙丙丁.md'), '甲乙丙丁\n')
    git('add', '.')
    git('commit', '-q', '-m', 'add')
    const err: string[] = []
    expect(main(['--base', base], { HOME: tmp(), LEAK_DENY_WORDS: '甲乙丙丁' }, () => {}, (s: string) => err.push(s), repo)).toBe(1)
    const text = err.join('\n')
    expect(text).toContain('改动文件的文件名（已隐藏）')
    expect(text).toContain('（文件名本身命中，已隐藏）（加的行）')
    expect(text).not.toContain('甲乙丙丁')
  })

  it('--range A..B：只扫这个范围（推的不是当前分支、推 tag、推到别的远端时，钩子按实际推送的范围调）', () => {
    const repo = tmp()
    const git = gitAt(repo)
    git('init', '-q', '-b', 'main')
    writeFileSync(join(repo, 'a.txt'), 'x\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    git('checkout', '-q', '-b', 'topic')
    writeFileSync(join(repo, 'b.txt'), 'zzq word\n')
    git('add', '.')
    git('commit', '-q', '-m', 'topic')
    git('tag', 'v9')
    git('checkout', '-q', 'main') // 当前分支是 main，要推的是 topic / tag
    const env = { HOME: tmp(), LEAK_DENY_WORDS: 'zzqword' }
    const err: string[] = []
    expect(main(['--range', 'main..topic'], env, () => {}, (s: string) => err.push(s), repo)).toBe(1)
    expect(err.join('\n')).toContain('b.txt（加的行）')
    expect(main(['--range', 'main..v9'], env, () => {}, () => {}, repo)).toBe(1)
    expect(main(['--range', 'topic..main'], env, () => {}, () => {}, repo)).toBe(0)
  })

  it('找不到基准 / 范围写错：一句看得懂的中文报错，以 3 退出，不打调用栈', () => {
    const repo = tmp()
    const git = gitAt(repo)
    git('init', '-q', '-b', 'main')
    writeFileSync(join(repo, 'a.txt'), 'x\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    const env = { HOME: tmp(), LEAK_DENY_WORDS: 'zzqword' }
    for (const argv of [[], ['--base', 'nope'], ['--range', 'nope..HEAD'], ['--range', 'HEAD'], ['--range']]) {
      const err: string[] = []
      expect(main(argv, env, () => {}, (s: string) => err.push(s), repo), argv.join(' ')).toBe(3)
      const text = err.join('\n')
      expect(text).toMatch(/找不到|范围要写成/)
      expect(text).not.toMatch(/\n\s+at |Error:|fatal:/)
    }
  })

  it('提交范围模式不把删掉的行、删掉的文件名算成命中（删公司词的提交不能被拦）；--history 照样报', () => {
    const repo = tmp()
    const git = gitAt(repo)
    git('init', '-q', '-b', 'main')
    writeFileSync(join(repo, 'a.ts'), "const words = ['zzqword']\nkeep\n")
    writeFileSync(join(repo, 'zzqword.txt'), 'old\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    const base = git('rev-parse', 'HEAD').trim()
    writeFileSync(join(repo, 'a.ts'), 'keep\n')
    git('rm', '-q', 'zzqword.txt')
    git('add', '.')
    git('commit', '-q', '-m', 'remove the company word list')
    const env = { HOME: tmp(), LEAK_DENY_WORDS: 'zzqword' }
    expect(main(['--base', base], env, () => {}, () => {}, repo)).toBe(0)
    expect(main(['--range', `${base}..HEAD`], env, () => {}, () => {}, repo)).toBe(0)
    const hist: string[] = []
    expect(main(['--history'], env, () => {}, (s: string) => hist.push(s), repo)).toBe(1)
    expect(hist.join('\n')).toContain('a.ts（删的行）')
  })

  it('外面设了 GIT_DIR：测试的 git 帮手和扫描脚本都只认自己的目录，不会往别的仓库写提交、也不会扫错仓库', () => {
    const decoy = tmp()
    const dgit = gitAt(decoy)
    dgit('init', '-q', '-b', 'main')
    writeFileSync(join(decoy, 'd.txt'), 'decoy\n')
    dgit('add', '.')
    dgit('commit', '-q', '-m', 'decoy')
    const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE }
    process.env.GIT_DIR = join(decoy, '.git')
    process.env.GIT_WORK_TREE = decoy
    try {
      const repo = tmp()
      const git = gitAt(repo)
      git('init', '-q', '-b', 'main')
      writeFileSync(join(repo, 'a.txt'), 'x\n')
      git('add', '.')
      git('commit', '-q', '-m', 'init')
      const base = git('rev-parse', 'HEAD').trim()
      writeFileSync(join(repo, 'b.txt'), 'zzqword\n')
      git('add', '.')
      git('commit', '-q', '-m', 'add')
      expect(main(['--range', `${base}..HEAD`], { HOME: tmp(), LEAK_DENY_WORDS: 'zzqword' }, () => {}, () => {}, repo)).toBe(1)
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
    expect(dgit('rev-list', '--count', 'HEAD').trim()).toBe('1') // 诱饵仓库里还是只有自己那一个提交
  })
})
