import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error 仓库根目录下的普通 JS 脚本，没有类型声明
import { fold, loadDenyWords, main, matcher } from '../../../scripts/leak-check.mjs'

// 来自交付卡分支 dev-claude/delivery-card-392f10 的 leak-check 测试（只取 leak-check 相关的部分）；
// 去掉了「用这台机器上的真实清单扫本分支」那条：测试一律用临时目录里的假词表，不碰本机真文件。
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
    const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=tester', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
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

  it('文件名命中：不打印文件名；删掉的文件、二进制内容、零宽字符和拼接写法也认得出', () => {
    const repo = tmp()
    const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=tester', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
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
    expect(main(['--base', base], env, () => {}, () => {}, repo)).toBe(1)
  })

  it('中文文件名在提交模式下也查；内容命中时，文件名本身也命中的话一起隐藏', () => {
    const repo = tmp()
    const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=tester', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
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
})

