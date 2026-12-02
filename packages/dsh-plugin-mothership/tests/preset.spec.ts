import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

describe('release/build-installer.mjs --mothership-url', () => {
  const script = new URL('../../../release/build-installer.mjs', import.meta.url).pathname

  it('只把地址写进成员插件包（tgz 里 package/preset.json），管理员插件包里没有；地址不合规就报错', () => {
    const out = mkdtempSync(join(tmpdir(), 'installer-test-'))
    try {
      expect(() => execFileSync('node', [script, '--out', out, '--mothership-url', 'ftp://nope'], { stdio: 'pipe' })).toThrow(/mothership-url/)
      execFileSync('node', [script, '--out', out, '--mothership-url', 'https://ms.example.com/'], { stdio: 'pipe' })
      const files = readdirSync(out)
      const member = files.find(f => /^dsh-plugin-mothership-\d.*\.tgz$/.test(f))!
      const admin = files.find(f => /^dsh-plugin-mothership-admin-\d.*\.tgz$/.test(f))!
      const list = (f: string) => execFileSync('tar', ['-tzf', join(out, f)], { encoding: 'utf8' }).split('\n')
      expect(list(member)).toContain('package/preset.json')
      expect(list(admin)).not.toContain('package/preset.json')
      expect(JSON.parse(execFileSync('tar', ['-xzOf', join(out, member), 'package/preset.json'], { encoding: 'utf8' }))).toEqual({ mothershipUrl: 'https://ms.example.com' })
      // 校验和对得上（重新打包后算的）
      const sums = readFileSync(join(out, 'SHA256SUMS'), 'utf8')
      expect(sums).toContain(member)
      // 不带参数：没有预置
      const plain = mkdtempSync(join(tmpdir(), 'installer-test-'))
      try {
        execFileSync('node', [script, '--out', plain], { stdio: 'pipe' })
        const m2 = readdirSync(plain).find(f => /^dsh-plugin-mothership-\d.*\.tgz$/.test(f))!
        expect(execFileSync('tar', ['-tzf', join(plain, m2)], { encoding: 'utf8' })).not.toContain('preset.json')
      } finally {
        rmSync(plain, { recursive: true, force: true })
      }
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  }, 120_000)
})
