import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HttpFailure, MothershipClient, RevokedError } from '../src/client.ts'
import type { Credentials } from '../src/client.ts'
import { startFakeMothership } from './helpers/fake-mothership.ts'
import type { FakeMothership } from './helpers/fake-mothership.ts'

let ms: FakeMothership
beforeEach(async () => {
  ms = await startFakeMothership()
})
afterEach(() => ms.close())

const make = (over: Partial<Credentials> = {}, opts: Partial<ConstructorParameters<typeof MothershipClient>[0]> = {}) => {
  const token = ms.issue('bot-a', { expiresAt: over.expiresAt ?? null })
  return new MothershipClient({ credentials: { url: ms.url, botId: 'bot-a', token, instance: 'inst-1', ...over }, ...opts })
}

describe('MothershipClient', () => {
  it('sends token and instance headers', async () => {
    await make().me()
    expect(ms.requests.at(-1)).toMatchObject({ path: '/v1/me', instance: 'inst-1' })
    expect(ms.requests.at(-1)?.token).toContain('bot-a')
  })

  it('throws RevokedError on 401', async () => {
    const c = new MothershipClient({ credentials: { url: ms.url, botId: 'x', token: 'nope', instance: 'i' } })
    await expect(c.me()).rejects.toBeInstanceOf(RevokedError)
  })

  it('inboxSummary: returns items, null when mothership has no such endpoint', async () => {
    ms.inbox = { unread: 2, items: [{ id: 'm1', kind: 'ask', from: { id: 'bot-b', displayName: '张三' }, preview: '接口什么时候好', createdAt: '2026-12-07T00:00:00Z' }, { id: 'm2', kind: 'notify', from: { id: 'bot-c' }, preview: 'hi', createdAt: 'x' }] }
    const r = await make().inboxSummary(5)
    expect(r?.unread).toBe(2)
    expect(r?.items[0]).toMatchObject({ id: 'm1', from: { displayName: '张三' } })
    expect(r?.items[1]?.from.displayName).toBe('bot-c')
    expect(ms.requests.at(-1)?.path).toBe('/v1/inbox/summary?limit=5')
    ms.inbox = null
    expect(await make().inboxSummary()).toBeNull()
  })

  it('inboxSummary: other errors still throw', async () => {
    const c = make()
    ms.failNext(500)
    await expect(c.inboxSummary()).rejects.toBeInstanceOf(HttpFailure)
  })

  it('reportWake is silent on 404, posts the event otherwise', async () => {
    const c = make()
    ms.failNext(404)
    await c.reportWake({ event: 'idle' })
    await c.reportWake({ event: 'started', messageIds: ['m1'] })
    expect(ms.requests.at(-1)).toMatchObject({ method: 'POST', path: '/v1/me/wakes', body: { event: 'started', messageIds: ['m1'] } })
  })

  it('lease: acquire, renew, denied by another instance, release', async () => {
    const a = make({ instance: 'inst-a' })
    const b = make({ instance: 'inst-b' })
    const first = await a.lease('acquire')
    expect(first.ok).toBe(true)
    expect(first.expiresAt).toBeGreaterThan(Date.now())
    expect((await a.lease('renew')).ok).toBe(true)
    expect(await b.lease('acquire')).toEqual({ ok: false })
    await a.lease('release')
    expect(ms.leaseHolder).toBeUndefined()
    expect((await b.lease('acquire')).ok).toBe(true)
  })

  it('health fills in the fields the mothership requires', async () => {
    await make().health({ capability: 'ready' })
    expect(ms.requests.at(-1)?.body).toMatchObject({ binding: 'bound', wakeups1h: 0, failures1h: 0, capability: 'ready' })
  })

  it('proposeTeamMemory sends idempotency key and source', async () => {
    await make().proposeTeamMemory({ text: '规则', topic: 't', source: 'bot' }, 'key-1')
    expect(ms.requests.at(-1)).toMatchObject({ path: '/v1/memory/team/proposals', idempotencyKey: 'key-1', body: { space: 'team', op: 'add', text: '规则', topic: 't', source: { kind: 'bot', id: 'bot-a' }, localRef: 'key-1' } })
  })

  it('teamMemory passes cursor and limit', async () => {
    const r = await make().teamMemory(7, 50)
    expect(ms.requests.at(-1)?.path).toBe('/v1/memory/team?after=7&limit=50&space=team')
    expect(r).toEqual({ entries: [], next: 7 })
  })

  it('refreshes a token that is about to expire and reports the new one', async () => {
    const got: Credentials[] = []
    const soon = new Date(Date.now() + 3600_000).toISOString()
    const c = make({ expiresAt: soon }, { onTokenRefreshed: x => got.push(x) })
    await c.me()
    await c.me()
    expect(ms.refreshes).toBe(1)
    expect(got).toHaveLength(1)
    expect(got[0]?.token).not.toContain('tok_1')
    expect(ms.requests.at(-1)?.token).toBe(got[0]?.token)
  })

  it('does not refresh a token with plenty of life left', async () => {
    await make({ expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString() }).me()
    expect(ms.refreshes).toBe(0)
  })

  it('adopts a token another process already refreshed instead of refreshing again', async () => {
    const soon = new Date(Date.now() + 3600_000).toISOString()
    const fresh = ms.issue('bot-a', { expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString() })
    const c = make({ expiresAt: soon }, { reloadCredentials: () => ({ url: ms.url, botId: 'bot-a', token: fresh, instance: 'inst-1', expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString() }) })
    await c.me()
    expect(ms.refreshes).toBe(0)
    expect(ms.requests.at(-1)?.token).toBe(fresh)
  })

  it('authedFetch adds auth headers for forwarding /mcp', async () => {
    const c = make()
    await c.authedFetch(`${ms.url}/v1/me`, { headers: { accept: 'application/json' } })
    expect(ms.requests.at(-1)).toMatchObject({ path: '/v1/me', instance: 'inst-1' })
  })
})
