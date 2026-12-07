import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { CODEX_PACKAGE_VERSION } from '../src/version.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8')) as Record<string, any>

describe('package', () => {
  it('versions are aligned and the bin is wired', () => {
    expect(pkg.version).toBe(CODEX_PACKAGE_VERSION)
    expect(pkg.name).toBe('codex-mothership')
    expect(pkg.bin).toEqual({ 'mothership-codex': './bin/mothership-codex' })
    expect(statSync(`${root}bin/mothership-codex`).mode & 0o111).not.toBe(0)
  })

  it('READMEs exist in both languages', () => {
    for (const f of ['README.md', 'README.en.md']) expect(existsSync(`${root}${f}`)).toBe(true)
    expect(pkg.files).toEqual(expect.arrayContaining(['README.md', 'README.en.md', 'dist', 'bin']))
  })

  it('shares the core package through a local link, not a copy', () => {
    expect(pkg.devDependencies['claude-code-mothership']).toMatch(/^(link|file|workspace):/)
    expect(pkg.dependencies ?? {}).toEqual({}) // 发布包是打包好的单文件，没有运行时依赖
  })

  it('never writes secrets into what it generates: no credential-looking fields in the source', () => {
    const src = readFileSync(`${root}src/config-toml.ts`, 'utf8') + readFileSync(`${root}src/hooks-file.ts`, 'utf8')
    expect(src).not.toMatch(/bearer_token|http_headers|Authorization/i)
  })
})
