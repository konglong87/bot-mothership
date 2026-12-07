import { describe, expect, it } from 'vitest'
import { resolveLauncher, shellJoin, shellQuote } from '../src/launcher.ts'

const id = (p: string) => p

describe('resolveLauncher', () => {
  it('running the bundle: node + that file', () => {
    expect(resolveLauncher({ node: '/n/node', argv1: '/pkg/dist/mothership-codex.mjs', realpath: id })).toEqual(['/n/node', '/pkg/dist/mothership-codex.mjs'])
  })

  it('running bin/mothership-codex: prefers the sibling bundle when it exists', () => {
    const exists = (p: string) => p === '/pkg/dist/mothership-codex.mjs'
    expect(resolveLauncher({ node: '/n/node', argv1: '/pkg/bin/mothership-codex', exists, realpath: id })).toEqual(['/n/node', '/pkg/dist/mothership-codex.mjs'])
    expect(resolveLauncher({ node: '/n/node', argv1: '/pkg/bin/mothership-codex', exists: () => false, realpath: id })).toEqual(['/n/node', '/pkg/bin/mothership-codex'])
  })

  it('follows the npm bin symlink to the real package', () => {
    const real = (p: string) => (p === '/usr/local/bin/mothership-codex' ? '/lib/node_modules/codex-mothership/bin/mothership-codex' : p)
    const exists = (p: string) => p.endsWith('/dist/mothership-codex.mjs')
    const r = resolveLauncher({ node: '/n/node', argv1: '/usr/local/bin/mothership-codex', exists, realpath: real })
    expect(r[0]).toBe('/n/node')
    expect(r[1]).toContain('/lib/node_modules/codex-mothership/')
  })

  it('anything else falls back to the bare command', () => {
    expect(resolveLauncher({ argv1: '/x/vitest.mjs', realpath: id })).toEqual(['mothership-codex'])
    expect(resolveLauncher({ argv1: undefined })).toEqual(['mothership-codex'])
    expect(resolveLauncher({ argv1: '/nonexistent/zzz', realpath: () => { throw new Error('ENOENT') } })).toEqual(['mothership-codex'])
  })
})

describe('shell quoting', () => {
  it('quotes only what needs it', () => {
    expect(shellQuote('/usr/local/bin/node')).toBe('/usr/local/bin/node')
    expect(shellQuote('/Users/a b/node')).toBe("'/Users/a b/node'")
    expect(shellQuote("it's")).toBe("'it'\\''s'")
    expect(shellJoin(['/a b/node', '/c/x.mjs'])).toBe("'/a b/node' /c/x.mjs")
  })
})
