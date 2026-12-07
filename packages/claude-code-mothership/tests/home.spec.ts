import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ccHome, createLog, ensureHome, readStateKey, updateStateKey, withFileLock } from '../src/home.ts'
import { clearCredentials, readCredentials, writeCredentials } from '../src/credentials.ts'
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

describe('ccHome', () => {
  it('uses MOTHERSHIP_CC_HOME, falls back to ~/.config/mothership-cc', () => {
    expect(ccHome()).toBe(process.env.MOTHERSHIP_CC_HOME)
    delete process.env.MOTHERSHIP_CC_HOME
    expect(ccHome().endsWith('/.config/mothership-cc')).toBe(true)
  })
  it('creates the directory with mode 0700', () => {
    ensureHome()
    expect(statSync(ccHome()).mode & 0o777).toBe(0o700)
  })
})

describe('credentials.json', () => {
  it('round-trips, mode 0600, strips trailing slash', () => {
    expect(readCredentials()).toBeNull()
    writeCredentials({ url: 'https://m.example.com/', botId: 'b1', token: 'secret', instance: 'host-1', expiresAt: '2030-01-01T00:00:00Z' })
    expect(readCredentials()).toEqual({ url: 'https://m.example.com', botId: 'b1', token: 'secret', instance: 'host-1', expiresAt: '2030-01-01T00:00:00Z' })
    expect(statSync(join(ccHome(), 'credentials.json')).mode & 0o777).toBe(0o600)
    expect(clearCredentials()).toBe(true)
    expect(readCredentials()).toBeNull()
  })
  it('treats a broken or incomplete file as not logged in', () => {
    ensureHome()
    writeFileSync(join(ccHome(), 'credentials.json'), '{not json')
    expect(readCredentials()).toBeNull()
    writeFileSync(join(ccHome(), 'credentials.json'), JSON.stringify({ url: 'x', botId: 'b' }))
    expect(readCredentials()).toBeNull()
  })
})

describe('state.json', () => {
  it('keeps each module under its own key', async () => {
    await updateStateKey('hook', () => ({ seen: 'a' }))
    await updateStateKey('duty', () => ({ n: 1 }))
    await updateStateKey<{ seen: string }>('hook', cur => ({ seen: `${cur?.seen}b` }))
    expect(readStateKey('hook')).toEqual({ seen: 'ab' })
    expect(readStateKey('duty')).toEqual({ n: 1 })
    expect(readStateKey('memory')).toBeUndefined()
  })
  it('does not lose updates from concurrent writers', async () => {
    await Promise.all(Array.from({ length: 20 }, () => updateStateKey<number>('duty', cur => (cur ?? 0) + 1)))
    expect(readStateKey('duty')).toBe(20)
  })
})

describe('withFileLock', () => {
  it('serialises and releases; takes over a stale lock', async () => {
    const order: number[] = []
    await Promise.all([1, 2, 3].map(n => withFileLock('t', async () => { order.push(n); await new Promise(r => setTimeout(r, 20)); order.push(-n) })))
    for (let i = 0; i < order.length; i += 2) expect(order[i]! + order[i + 1]!).toBe(0)
    expect(existsSync(join(ccHome(), 't.lock'))).toBe(false)
    writeFileSync(join(ccHome(), 't.lock'), '')
    await withFileLock('t', () => 1, { staleMs: -1 })
  })
  it('gives up after waitMs when the lock is held', async () => {
    ensureHome()
    writeFileSync(join(ccHome(), 'u.lock'), '')
    await expect(withFileLock('u', () => 1, { waitMs: 60, staleMs: 60_000 })).rejects.toThrow('文件锁')
  })
})

describe('createLog', () => {
  it('writes a daily JSON line and never records tokens or message bodies', () => {
    const log = createLog('test', () => new Date('2026-12-07T10:00:00Z'))
    log({ ev: 'x', token: 'SECRET', nested: { body: 'private message', ok: 1 } })
    const text = readFileSync(join(ccHome(), 'logs', '2026-12-07.log'), 'utf8')
    expect(text).not.toContain('SECRET')
    expect(text).not.toContain('private message')
    expect(JSON.parse(text.trim())).toMatchObject({ module: 'test', ev: 'x', nested: { ok: 1 } })
  })
})
