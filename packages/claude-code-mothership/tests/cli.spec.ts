import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readCredentials, writeCredentials } from '../src/credentials.ts'
import { runCli } from '../src/cli.ts'
import { PLUGIN_VERSION } from '../src/version.ts'
import pkg from '../package.json' with { type: 'json' }
import { tmp } from './helpers/fake-mothership.ts'

let saved: string | undefined
beforeEach(() => {
  saved = process.env.MOTHERSHIP_CC_HOME
  process.env.MOTHERSHIP_CC_HOME = join(tmp(), 'home')
})
afterEach(() => {
  if (saved === undefined) delete process.env.MOTHERSHIP_CC_HOME
  else process.env.MOTHERSHIP_CC_HOME = saved
})

const run = async (...argv: string[]) => {
  const out: string[] = []
  const err: string[] = []
  const code = await runCli(argv, { out: l => out.push(l), err: l => err.push(l) })
  return { code, out: out.join('\n'), err: err.join('\n') }
}

describe('cli', () => {
  it('version matches package.json', async () => {
    expect(PLUGIN_VERSION).toBe(pkg.version)
    expect((await run('version')).out).toBe(pkg.version)
  })
  it('prints help', async () => {
    expect((await run()).out).toContain('mothership-cc')
  })
  it('status: not logged in = exit 1; logged in shows bot and never the token', async () => {
    expect((await run('status')).code).toBe(1)
    writeCredentials({ url: 'https://m.example.com', botId: 'b1', token: 'SECRET', instance: 'i' })
    const r = await run('status')
    expect(r.code).toBe(0)
    expect(r.out).toContain('b1')
    expect(r.out).not.toContain('SECRET')
  })
  it('logout deletes credentials', async () => {
    writeCredentials({ url: 'https://m.example.com', botId: 'b1', token: 't', instance: 'i' })
    expect((await run('logout')).code).toBe(0)
    expect(readCredentials()).toBeNull()
  })
  it('login without a url is a usage error', async () => {
    delete process.env.MOTHERSHIP_URL
    const r = await run('login')
    expect(r.code).toBe(1)
    expect(r.err).toContain('母舰地址')
  })
  it('unknown command exits 1', async () => {
    expect((await run('nope')).code).toBe(1)
  })
  it('bin/mothership-cc runs from source', () => {
    const r = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'bin', 'mothership-cc'), 'version'], { encoding: 'utf8' })
    expect(r.stdout.trim()).toBe(pkg.version)
  })
})
