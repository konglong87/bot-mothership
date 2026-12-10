import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { cleanMothershipUrl, readPreset } from '../src/preset.ts'

describe('预置母舰地址（preset.json）', () => {
  it('地址清洗：只收 http(s)，不带账号密码 / 查询 / 锚点，去掉末尾斜杠', () => {
    expect(cleanMothershipUrl('https://ms.example.com/')).toBe('https://ms.example.com')
    expect(cleanMothershipUrl(' http://127.0.0.1:18700 ')).toBe('http://127.0.0.1:18700')
    expect(cleanMothershipUrl('https://x.example.com/ms/')).toBe('https://x.example.com/ms')
    for (const bad of ['ftp://x', 'https://u:p@x.example.com', 'https://x.example.com/?a=1', 'https://x.example.com/#h', 'javascript:alert(1)', '', 'x', 5, undefined, `https://x.example.com/${'a'.repeat(400)}`]) expect(cleanMothershipUrl(bad)).toBeUndefined()
  })

  it('读 preset.json：有就用；没有 / 坏了 / 地址不合规 = 没有预置', () => {
    const dir = mkdtempSync(join(tmpdir(), 'preset-test-'))
    try {
      const file = join(dir, 'preset.json')
      expect(readPreset(pathToFileURL(file))).toEqual({})
      writeFileSync(file, JSON.stringify({ mothershipUrl: 'https://ms.example.com/' }))
      expect(readPreset(pathToFileURL(file))).toEqual({ mothershipUrl: 'https://ms.example.com' })
      writeFileSync(file, '{broken')
      expect(readPreset(pathToFileURL(file))).toEqual({})
      writeFileSync(file, JSON.stringify({ mothershipUrl: 'ftp://nope' }))
      expect(readPreset(pathToFileURL(file))).toEqual({})
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('开源仓库里没有写死任何地址：包里没有 preset.json', () => {
    expect(readPreset()).toEqual({})
  })
})

const { addFileToTgz, inspectTgz, paxRecords, tarEntry } = await import('../../../release/tgz.mjs')

/** 造一个 .tgz（条目：[名字, 内容, 类型?]），末尾两个结束块。 */
const craft = (file: string, entries: Array<{ name: string; data?: string; type?: string }>) => {
  const body = Buffer.concat([...entries.map(e => tarEntry({ name: e.name, ...(e.type ? { type: e.type } : {}) }, e.data ?? '')), Buffer.alloc(1024)])
  writeFileSync(file, gzipSync(body))
}

describe('release/tgz.mjs（不经系统 tar 的小工具）', () => {
  it('往 .tgz 里加文件：原来的条目都在、新文件内容对、系统 tar 也能正常列出和解开', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tgz-test-'))
    try {
      const file = join(dir, 'a.tgz')
      craft(file, [{ name: 'package/package.json', data: '{"name":"x"}' }, { name: 'package/lib/index.js', data: 'export {}\n'.repeat(200) }])
      addFileToTgz(file, 'package/preset.json', '{"mothershipUrl":"https://ms.example.com"}\n')
      expect(inspectTgz(file)).toEqual({ entries: ['package/package.json', 'package/lib/index.js', 'package/preset.json'], problems: [] })
      expect(execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).trim().split('\n')).toEqual(['package/package.json', 'package/lib/index.js', 'package/preset.json'])
      expect(execFileSync('tar', ['-xzOf', file, 'package/preset.json'], { encoding: 'utf8' })).toBe('{"mothershipUrl":"https://ms.example.com"}\n')
      expect(execFileSync('tar', ['-xzOf', file, 'package/package.json'], { encoding: 'utf8' })).toBe('{"name":"x"}')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('检查：AppleDouble「._*」条目、xattr pax 头、.DS_Store、__MACOSX 都报出来；干净的不报', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tgz-test-'))
    try {
      const clean = join(dir, 'clean.tgz')
      craft(clean, [{ name: 'package/locale/en.json', data: '{}' }, { name: 'package/._not-really-hidden-file-but-a-name-starting-with-dot-underscore-is-flagged-only-by-basename', data: '' }])
      expect(inspectTgz(clean).problems).toHaveLength(1) // 只有这个故意造的 ._ 开头的
      const ok = join(dir, 'ok.tgz')
      craft(ok, [{ name: 'package/locale/en.json', data: '{}' }, { name: 'package/dir/file._x', data: '' }])
      expect(inspectTgz(ok).problems).toEqual([])

      const apple = join(dir, 'apple.tgz')
      craft(apple, [{ name: 'package/locale/._en.json', data: 'AppleDouble' }, { name: 'package/locale/en.json', data: '{}' }])
      expect(inspectTgz(apple).problems).toEqual(['AppleDouble 条目：package/locale/._en.json'])

      const xattr = join(dir, 'xattr.tgz')
      craft(xattr, [{ name: 'PaxHeader/en.json', type: 'x', data: paxRecords({ 'LIBARCHIVE.xattr.com.apple.provenance': 'AQAA', 'SCHILY.xattr.com.apple.provenance': 'AQAA' }).toString() }, { name: 'package/locale/en.json', data: '{}' }])
      const r = inspectTgz(xattr)
      expect(r.problems.length).toBeGreaterThanOrEqual(2)
      expect(r.problems.join('\n')).toContain('xattr')

      const junk = join(dir, 'junk.tgz')
      craft(junk, [{ name: 'package/.DS_Store' }, { name: '__MACOSX/package/x' }])
      expect(inspectTgz(junk).problems).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('release/build-installer.mjs --mothership-url', () => {
  // 发版脚本开头会跑敏感词检查（清单是空的就失败）：测试里给一个假词，不依赖本机的真词表
  // （词是运行时现编的，源码里不出现）
  const buildEnv = { ...process.env, LEAK_DENY_WORDS: `qx${Date.now().toString(36)}zv` }
  const script = new URL('../../../release/build-installer.mjs', import.meta.url).pathname
  const tgzIn = (dir: string, re: RegExp) => join(dir, readdirSync(dir).find(f => re.test(f))!)

  it('只把地址写进成员插件包（tgz 里 package/preset.json），管理员插件包里没有；地址不合规就报错；每个包都检查过、没有附加属性', () => {
    const out = mkdtempSync(join(tmpdir(), 'installer-test-'))
    try {
      expect(() => execFileSync('node', [script, '--out', out, '--mothership-url', 'ftp://nope'], { stdio: 'pipe', env: buildEnv })).toThrow(/mothership-url/)
      execFileSync('node', [script, '--out', out, '--mothership-url', 'https://ms.example.com/'], { stdio: 'pipe', env: buildEnv })
      const member = tgzIn(out, /^dsh-plugin-mothership-\d.*\.tgz$/)
      const admin = tgzIn(out, /^dsh-plugin-mothership-admin-\d.*\.tgz$/)
      expect(inspectTgz(member).entries).toContain('package/preset.json')
      expect(inspectTgz(admin).entries).not.toContain('package/preset.json')
      expect(inspectTgz(member).problems).toEqual([])
      expect(inspectTgz(admin).problems).toEqual([])
      expect(JSON.parse(execFileSync('tar', ['-xzOf', member, 'package/preset.json'], { encoding: 'utf8' }))).toEqual({ mothershipUrl: 'https://ms.example.com' })
      expect(readFileSync(join(out, 'SHA256SUMS'), 'utf8')).toContain(member.split('/').at(-1)!)
      const plain = mkdtempSync(join(tmpdir(), 'installer-test-'))
      try {
        execFileSync('node', [script, '--out', plain], { stdio: 'pipe', env: buildEnv })
        expect(inspectTgz(tgzIn(plain, /^dsh-plugin-mothership-\d.*\.tgz$/)).entries).not.toContain('package/preset.json')
      } finally {
        rmSync(plain, { recursive: true, force: true })
      }
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  }, 120_000)

  // macOS：用系统 tar 解开再重打（旧办法）会把 com.apple.provenance 打成 AppleDouble「._*」条目和 xattr pax 头——文件是 tar 自己解出来的，macOS 就给它们加了这个属性。
  // 新办法（纯 Node 加文件）打出来的包不能有；检查函数要能认出旧办法的产物。
  it.skipIf(process.platform !== 'darwin')('macOS：旧办法（系统 tar 重打）会带进附加属性、检查能认出来；新办法打出来的预置地址成员包 / 管理员包 / zip 里都没有', () => {
    const out = mkdtempSync(join(tmpdir(), 'installer-test-'))
    const work = mkdtempSync(join(tmpdir(), 'bsdtar-'))
    try {
      execFileSync('node', [script, '--out', out, '--mothership-url', 'http://mothership.example.com:18700'], { stdio: 'pipe', env: buildEnv })
      const tgzs = readdirSync(out).filter(n => n.endsWith('.tgz'))
      // 两个 DSH 插件 + 两个编程助手客户端 + relay-bots（后三类不进 zip，和 zip 并排放）
      expect(tgzs).toHaveLength(5)
      expect(tgzs.some(n => /^relay-bots-\d/.test(n))).toBe(true)
      expect(tgzs.some(n => /^claude-code-mothership-\d/.test(n))).toBe(true)
      expect(tgzs.some(n => /^codex-mothership-\d/.test(n))).toBe(true)
      for (const f of tgzs) {
        const r = inspectTgz(join(out, f))
        expect(r.problems, f).toEqual([])
        expect(r.entries.some((n: string) => n.split('/').at(-1)!.startsWith('._')), f).toBe(false)
      }
      expect(inspectTgz(tgzIn(out, /^dsh-plugin-mothership-\d.*\.tgz$/)).entries).toContain('package/preset.json')
      const zipList = execFileSync('unzip', ['-Z1', join(out, readdirSync(out).find(n => n.endsWith('.zip'))!)], { encoding: 'utf8' })
      expect(zipList).not.toMatch(/__MACOSX|\/\._/)

      // 对照：旧办法
      const member = tgzIn(out, /^dsh-plugin-mothership-\d.*\.tgz$/)
      execFileSync('tar', ['-xzf', member, '-C', work])
      const tagged = execFileSync('xattr', [join(work, 'package', 'package.json')], { encoding: 'utf8' }).trim() !== ''
      execFileSync('tar', ['-czf', join(work, 'old.tgz'), '-C', work, 'package'])
      const old = inspectTgz(join(work, 'old.tgz'))
      if (tagged) expect(old.problems.length).toBeGreaterThan(0) // 这台机器上 tar 解出的文件带属性：旧办法的产物必须被检查认出来
    } finally {
      rmSync(out, { recursive: true, force: true })
      rmSync(work, { recursive: true, force: true })
    }
  }, 120_000)
})
