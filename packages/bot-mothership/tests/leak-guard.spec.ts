import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error 仓库根目录下的普通 JS 脚本，没有类型声明
import { fold, loadDenyWords, main, matcher } from '../../../scripts/leak-check.mjs'
import { PROTECTED_BRANCHES, looksLikeProd } from '../src/delivery-card.ts'
import { looksLikeProd as relayLooksLikeProd } from '../../relay-bots/src/roles/deploy.ts'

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

describe('母本和 relay-bots 的拷贝一致', () => {
  it('src/delivery-card.ts 和 relay-bots/src/vendor/delivery-card.ts 逐字相同', () => {
    expect(readFileSync(join(ROOT, 'packages/relay-bots/src/vendor/delivery-card.ts'), 'utf8')).toBe(readFileSync(join(import.meta.dirname, '..', 'src', 'delivery-card.ts'), 'utf8'))
  })
  it('正式分支清单和 relay-bots 合并 bot 用的一样；looksLikeProd 写法一样', () => {
    const githost = readFileSync(join(ROOT, 'packages/relay-bots/src/adapters/githost.ts'), 'utf8')
    const list = /DEFAULT_PROTECTED_BRANCHES = (\[[^\]]*\])/.exec(githost)![1]!
    expect(JSON.parse(list.replace(/'/g, '"'))).toEqual([...PROTECTED_BRANCHES])
    for (const n of ['prod', 'production', 'prod-1', 'a-prod', 'a.production.b', 'live', 'online-x', 'release', 'main', 'master', 'test', 'acme-test', 'product', 'producer', 'staging']) expect(looksLikeProd(n)).toBe(relayLooksLikeProd(n))
  })
})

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

  it('用这台机器上的真实清单扫本分支待推送的提交（改动、文件名、提交说明；清单不在仓库里，没有清单就跳过）', ({ skip }) => {
    if (loadDenyWords().length === 0) skip()
    const err: string[] = []
    // 全仓库 / 全历史扫描（--tree / --history）是手动命令：main 上以前留下的要另外处理，不让它挡住这里
    expect(main(['--base', 'origin/main'], process.env, () => {}, (s: string) => err.push(s), ROOT), err.join('\n')).toBe(0)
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

describe('防泄漏：交付卡相关文件里只用假数据（公开检查，不需要知道真实值）', () => {
  /** 本分支改过的文件（和 origin/main 比；拿不到 origin/main 就只用下面的固定清单）。 */
  const changed = (() => {
    try {
      return execFileSync('git', ['-C', ROOT, 'diff', '--name-only', '--diff-filter=AMR', 'origin/main...HEAD'], { encoding: 'utf8' }).split('\n').filter(f => f && !/\.(png|jpe?g|webp|gif|ico|tgz|zip|lock|yaml)$/.test(f) && !f.endsWith('pnpm-lock.yaml'))
    } catch {
      return []
    }
  })()
  const FIXED = [
    'docs/plans/delivery-card.md',
    'packages/bot-mothership/src/delivery-card.ts',
    'packages/bot-mothership/src/delivery-cards.ts',
    'packages/bot-mothership/src/delivery-card-guide.ts',
    'packages/bot-mothership/tests/delivery-cards.spec.ts',
    'packages/bot-mothership/admin-ui/public/js/views/delivery-cards.js',
    'packages/bot-mothership/admin-ui/tests/delivery-cards.spec.mjs',
    'packages/bot-mothership/admin-ui/dev/fake-admin.mjs',
    'packages/bot-mothership/admin-ui/API.md',
    'packages/relay-bots/src/cards.ts',
    'packages/relay-bots/src/card-checks.ts',
    'packages/relay-bots/src/card-export.ts',
    'packages/relay-bots/tests/cards.spec.ts',
    'packages/relay-bots/README.md',
    'packages/bot-mothership/docs/delivery-card.zh.md'
  ]
  const FILES = [...new Set([...FIXED, ...changed])].sort()
  /** 失败信息里不打印完整的值（CI 日志也算公开）。 */
  const mask = (v: string) => `${v.slice(0, 2)}…（${[...v].length} 个字符）`
  const FAKE_IDS = new Set(['123456', '123457', '123458', '777', '1001', '2001', '4242', 'org123', 'org-x', '<云效组织 ID>'])
  /** 允许的主机：保留的示例域名（RFC 2606）、本机、云效公开的产品域名（不是公司的）。 */
const OK_HOST = /(^|\.)(example(\.(com|org|net))?|invalid|localhost)$|^127\.0\.0\.1$|^::1$|^(codeup\.aliyun\.com|flow\.aliyun\.com|openapi-rdc\.aliyuncs\.com|www\.w3\.org|mothership)$|^\$\{[A-Za-z]+\}$/

  it.each(FILES)('%s', file => {
    let text: string
    text = readFileSync(join(ROOT, file), 'utf8') // 读不到就失败：文件改名后这条检查不能悄悄失效
    const problems: string[] = []
    for (const m of text.matchAll(/(pipelineId|repositoryId|projectId|organizationId|ackPipelineId)["']?\s*[:=]\s*["']?([A-Za-z0-9<>_ -]{1,40})["']?/g)) {
      const v = m[2]!.trim()
      if (/^[0-9]+$/.test(v) || /^[a-f0-9]{24}$/i.test(v)) if (!FAKE_IDS.has(v)) problems.push(`${m[1]} = ${mask(v)}`)
    }
    for (const m of text.matchAll(/\b[a-f0-9]{24}\b/gi)) if (!/^(.)\1+$/.test(m[0])) problems.push(`24 位十六进制：${mask(m[0])}`)
    for (const m of text.matchAll(/https?:\/\/[^\s"'`)<>，。（）、；…]+/g)) {
      let host: string
      try {
        host = new URL(m[0]).hostname.replace(/^\[|\]$/g, '')
      } catch {
        host = m[0].replace(/^https?:\/\//, '').split(/[:/]/)[0]!
      }
      if (!OK_HOST.test(host) && !/^(100\.100\.100\.200|169\.254\.\d+\.\d+|192\.0\.2\.\d+|(0:){5}ffff:.*|::ffff:.*)$/i.test(host)) problems.push(`网址主机 ${mask(host)}`)
    }
    for (const m of text.matchAll(/\bgit@([A-Za-z0-9.-]+):/g)) if (!OK_HOST.test(m[1]!)) problems.push(`git 地址主机 ${mask(m[1]!)}`)
    expect(problems, `${file} 里出现了不像假数据的值`).toEqual([])
  })
})
