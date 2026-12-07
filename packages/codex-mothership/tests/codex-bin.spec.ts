import { describe, expect, it } from 'vitest'
import { APP_BUNDLE_CODEX, detectCodexVersion, findCodexBinary, inVerifiedRange, parseVersion } from '../src/codex-bin.ts'

describe('findCodexBinary', () => {
  it('prefers an explicit override, then the desktop app bundle, then PATH', () => {
    const all = () => true
    expect(findCodexBinary({ env: { MOTHERSHIP_CODEX_BIN: '/x/codex', PATH: '/usr/bin' }, isExecutable: all })).toBe('/x/codex')
    expect(findCodexBinary({ env: { PATH: '/usr/bin' }, isExecutable: all })).toBe(APP_BUNDLE_CODEX)
    expect(findCodexBinary({ env: { PATH: '/nvm/bin:/usr/bin' }, isExecutable: p => p === '/usr/bin/codex' })).toBe('/usr/bin/codex')
    expect(findCodexBinary({ env: { PATH: '/usr/bin' }, isExecutable: () => false })).toBeNull()
    expect(findCodexBinary({ env: { MOTHERSHIP_CODEX_BIN: '/x/codex' }, isExecutable: () => false })).toBeNull()
  })
})

describe('versions', () => {
  it('parses the real `--version` output', () => {
    expect(parseVersion('codex-cli 0.171.0-alpha.13.2\n')).toMatchObject({ raw: '0.171.0-alpha.13.2', major: 0, minor: 171, patch: 0 })
    expect(parseVersion('codex 1.2.3')).toMatchObject({ major: 1, minor: 2, patch: 3 })
    expect(parseVersion('not a version')).toBeNull()
  })

  it('only trusts the verified range', () => {
    const v = (s: string) => parseVersion(s)
    expect(inVerifiedRange(v('0.171.0-alpha.13.2'))).toBe(true)
    expect(inVerifiedRange(v('0.171.5'))).toBe(true)
    expect(inVerifiedRange(v('0.199.9'))).toBe(true)
    expect(inVerifiedRange(v('0.116.0'))).toBe(false)
    expect(inVerifiedRange(v('0.200.0'))).toBe(false)
    expect(inVerifiedRange(v('1.0.0'))).toBe(false)
    expect(inVerifiedRange(null)).toBe(false)
  })

  it('a binary that cannot run (killed, timeout, non-zero) means unknown version', async () => {
    expect(await detectCodexVersion('/x/codex', async () => null)).toBeNull()
    expect(await detectCodexVersion('/x/codex', async () => 'codex-cli 0.171.0')).toMatchObject({ minor: 171 })
  })
})
