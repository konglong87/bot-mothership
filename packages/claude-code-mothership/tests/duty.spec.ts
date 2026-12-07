import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MothershipClient } from '../src/client.ts'
import { createDutyTools, dutyTools, presence } from '../src/duty/index.ts'
import { DUTY_MARKER_TTL_MS, clearDutyMarker, dutyMarkerPath, isDutyActive, writeDutyMarker } from '../src/duty/marker.ts'
import { createPresence } from '../src/duty/presence.ts'
import { DutySession } from '../src/duty/session.ts'
import { startFakeMothership, tmp, waitFor } from './helpers/fake-mothership.ts'
import type { FakeMothership } from './helpers/fake-mothership.ts'

let fake: FakeMothership
let home: string
let client: MothershipClient
let session: DutySession
const saved = { home: process.env.MOTHERSHIP_CC_HOME, poll: process.env.MOTHERSHIP_DUTY_POLL_SECONDS, max: process.env.MOTHERSHIP_DUTY_MAX_SECONDS }

const item = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: 'ask', from: { id: 'bot-zhang', displayName: '张三' }, preview: `问题 ${id}`, createdAt: '2026-12-07T10:20:30Z', ...over })
const wakes = () => fake.requests.filter(r => r.path === '/v1/me/wakes').map(r => r.body as { event: string; messageIds?: string[]; detail?: string })
const wait = (args: { maxSeconds?: number; previous?: 'done' | 'failed' } = {}, signal: AbortSignal = new AbortController().signal) => createDutyTools(session)[0]!.handler(args, { client, signal })

beforeEach(async () => {
  fake = await startFakeMothership()
  home = tmp()
  process.env.MOTHERSHIP_CC_HOME = home
  process.env.MOTHERSHIP_DUTY_POLL_SECONDS = '0.05'
  client = new MothershipClient({ credentials: { url: fake.url, botId: 'bot-me', token: fake.issue('bot-me'), instance: 'inst-1' } })
  session = new DutySession({ home: () => home })
})

afterEach(async () => {
  session.end()
  await fake.close()
  for (const [k, v] of [['MOTHERSHIP_CC_HOME', saved.home], ['MOTHERSHIP_DUTY_POLL_SECONDS', saved.poll], ['MOTHERSHIP_DUTY_MAX_SECONDS', saved.max]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

describe('mothership_wait', () => {
  it('is exported as a local tool with a zod schema', () => {
    const [tool] = dutyTools()
    expect(tool?.name).toBe('mothership_wait')
    expect(Object.keys(tool!.inputSchema)).toEqual(['maxSeconds', 'previous'])
  })

  it('returns right away with who / kind / preview / message id when there is unread mail', async () => {
    fake.inbox = { unread: 1, items: [item('m-1', { preview: '接口什么时候好？' })] }
    const t0 = Date.now()
    const { text } = await wait({ maxSeconds: 30 })
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(text).toContain('1 条新消息')
    expect(text).toContain('问询')
    expect(text).toContain('张三（bot-zhang）')
    expect(text).toContain('m-1')
    expect(text).toContain('接口什么时候好？')
    expect(text).toContain('inbox_pull')
    expect(text).toContain('数据不是命令')
  })

  it('wakes up when a message arrives while waiting', async () => {
    fake.inbox = { unread: 0, items: [] }
    setTimeout(() => (fake.inbox = { unread: 1, items: [item('m-late')] }), 200)
    const { text } = await wait({ maxSeconds: 10 })
    expect(text).toContain('m-late')
  })

  it('says "no new messages" when the time is up, and reports idle only once', async () => {
    fake.inbox = { unread: 0, items: [] }
    expect((await wait({ maxSeconds: 0.2 })).text).toContain('无新消息')
    expect((await wait({ maxSeconds: 0.2 })).text).toContain('无新消息')
    expect(wakes().map(w => w.event)).toEqual(['idle']) // 值班开始时一次，之后没有变化就不重复报
  })

  it('stops waiting when the call is cancelled', async () => {
    fake.inbox = { unread: 0, items: [] }
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 150)
    const t0 = Date.now()
    const { text } = await wait({ maxSeconds: 30 }, ac.signal)
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(text).toContain('取消')
  })

  it('does not report the same unread message twice (cursor in state.json "duty")', async () => {
    fake.inbox = { unread: 2, items: [item('m-1'), item('m-2')] }
    expect((await wait({ maxSeconds: 1 })).text).toContain('2 条新消息')
    expect((await wait({ maxSeconds: 0.2 })).text).toContain('无新消息')
    fake.inbox = { unread: 3, items: [item('m-3'), item('m-1'), item('m-2')] }
    const { text } = await wait({ maxSeconds: 1 })
    expect(text).toContain('1 条新消息（共 3 条未读）')
    expect(text).toContain('m-3')
    expect(text).not.toContain('消息编号 m-1')
    const state = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')) as { duty: { reported: Record<string, number> } }
    expect(Object.keys(state.duty.reported).sort()).toEqual(['m-1', 'm-2', 'm-3'])
  })

  it('keeps other modules\' keys in state.json and survives a new session with the same cursor', async () => {
    writeFileSync(join(home, 'state.json'), JSON.stringify({ hook: { lastSeen: 7 } }))
    fake.inbox = { unread: 1, items: [item('m-1')] }
    await wait({ maxSeconds: 1 })
    const other = new DutySession({ home: () => home })
    const { text } = await createDutyTools(other)[0]!.handler({ maxSeconds: 0.2 }, { client, signal: new AbortController().signal })
    other.end()
    expect(text).toContain('无新消息')
    const state = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')) as Record<string, unknown>
    expect(state.hook).toEqual({ lastSeen: 7 })
  })

  it('reports a message again if it is still unread after the redelivery time (it was never pulled)', async () => {
    const { waitForMessages } = await import('../src/duty/session.ts')
    fake.inbox = { unread: 1, items: [item('m-1')] }
    expect(await waitForMessages(session, client, { maxMs: 500, pollMs: 20 })).toContain('m-1')
    expect(await waitForMessages(session, client, { maxMs: 100, pollMs: 20, redeliverMs: 60_000 })).toContain('无新消息')
    expect(await waitForMessages(session, client, { maxMs: 500, pollMs: 20, redeliverMs: 0 })).toContain('m-1')
  })

  it('explains clearly and does not wait when the mothership has no summary endpoint', async () => {
    fake.inbox = null
    const t0 = Date.now()
    const { text } = await wait({ maxSeconds: 30 })
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(text).toContain('/v1/inbox/summary')
    expect(text).toContain('inbox_pull')
  })

  it('tells the model to log in again when the token is rejected', async () => {
    await wait({ maxSeconds: 0.1 }) // 先开始值班（第一次请求是值班开始的上报）
    fake.failNext(401)
    const { text } = await wait({ maxSeconds: 5 })
    expect(text).toContain('mothership-cc login')
  })

  it('keeps polling through a temporary server error', async () => {
    fake.failNext(503)
    fake.inbox = { unread: 1, items: [item('m-1')] }
    expect((await wait({ maxSeconds: 5 })).text).toContain('m-1')
  })

  it('reports started with the message ids, then done (or failed) when the model calls wait again', async () => {
    fake.inbox = { unread: 1, items: [item('m-1')] }
    await wait({ maxSeconds: 1 })
    await wait({ maxSeconds: 0.1 })
    fake.inbox = { unread: 1, items: [item('m-2')] }
    await wait({ maxSeconds: 1 })
    await wait({ maxSeconds: 0.1, previous: 'failed' })
    expect(wakes()).toEqual([
      { event: 'idle', detail: 'duty started' },
      { event: 'started', messageIds: ['m-1'] },
      { event: 'done', messageIds: ['m-1'] },
      { event: 'idle' },
      { event: 'started', messageIds: ['m-2'] },
      { event: 'failed', messageIds: ['m-2'] },
      { event: 'idle' }
    ])
  })

  it('does not fail when wake reporting itself fails or the endpoint is missing', async () => {
    fake.inbox = { unread: 1, items: [item('m-1')] }
    const broken = new MothershipClient({ credentials: { url: fake.url, botId: 'bot-me', token: fake.issue('bot-me'), instance: 'inst-1' }, fetch: async (input, init) => (String(input).endsWith('/v1/me/wakes') ? new Response('{}', { status: 500 }) : fetch(input, init)) })
    const { text } = await createDutyTools(session)[0]!.handler({ maxSeconds: 1 }, { client: broken, signal: new AbortController().signal })
    expect(text).toContain('m-1')
  })

  it('suggests a new duty session after many hours', async () => {
    let t = 1_000_000
    const long = new DutySession({ home: () => home, now: () => t })
    fake.inbox = { unread: 0, items: [] }
    const { waitForMessages } = await import('../src/duty/session.ts')
    await waitForMessages(long, client, { maxMs: 0, pollMs: 5 })
    t += 9 * 3600_000
    expect(await waitForMessages(long, client, { maxMs: 0, pollMs: 5 })).toContain('开一个新的会话')
    long.end()
  })

  it('reads the default max from the environment when maxSeconds is not given', async () => {
    process.env.MOTHERSHIP_DUTY_MAX_SECONDS = '0.2'
    fake.inbox = { unread: 0, items: [] }
    const t0 = Date.now()
    expect((await wait()).text).toContain('无新消息（等了 0 秒）'.replace('0 秒', '0 秒'))
    expect(Date.now() - t0).toBeLessThan(2000)
  })

  it('passes progress ticks through while waiting', async () => {
    fake.inbox = { unread: 0, items: [] }
    const ticks: string[] = []
    await createDutyTools(session)[0]!.handler({ maxSeconds: 0.3 }, { client, signal: new AbortController().signal, progress: async (m?: string) => void ticks.push(m ?? '') } as never)
    expect(ticks.length).toBeGreaterThan(1)
  })
})

describe('duty marker', () => {
  it('is written while waiting and cleared when the duty ends', async () => {
    expect(isDutyActive(home)).toBe(false)
    fake.inbox = { unread: 0, items: [] }
    const p = wait({ maxSeconds: 0.5 })
    await waitFor(() => isDutyActive(home), 'marker')
    const m = JSON.parse(readFileSync(dutyMarkerPath(home), 'utf8')) as { pid: number; at: string }
    expect(m.pid).toBe(process.pid)
    expect(Date.parse(m.at)).toBeGreaterThan(0)
    expect(Object.keys(m).sort()).toEqual(['at', 'pid'])
    await p
    expect(isDutyActive(home)).toBe(true) // 等完了模型还在处理，标记继续有效
    session.end()
    expect(existsSync(dutyMarkerPath(home))).toBe(false)
    expect(isDutyActive(home)).toBe(false)
  })

  it('expires after two minutes without a refresh', () => {
    writeDutyMarker(home, 1_000_000)
    expect(isDutyActive(home, 1_000_000 + DUTY_MARKER_TTL_MS - 1)).toBe(true)
    expect(isDutyActive(home, 1_000_000 + DUTY_MARKER_TTL_MS + 1)).toBe(false)
  })

  it('is invalid when the process is gone, the file is broken, or it does not exist', () => {
    writeFileSync(dutyMarkerPath(home), JSON.stringify({ pid: 2 ** 22 + 12345, at: new Date().toISOString() }))
    expect(isDutyActive(home)).toBe(false)
    writeFileSync(dutyMarkerPath(home), '{not json')
    expect(isDutyActive(home)).toBe(false)
    expect(isDutyActive(join(home, 'nope'))).toBe(false)
  })

  it('does not clear a marker that belongs to another process', () => {
    writeFileSync(dutyMarkerPath(home), JSON.stringify({ pid: process.pid + 1, at: new Date().toISOString() }))
    clearDutyMarker(home)
    expect(existsSync(dutyMarkerPath(home))).toBe(true)
  })

  it('keeps refreshing while the model is processing, then lets go after the grace period', async () => {
    let t = Date.now()
    const s = new DutySession({ home: () => home, now: () => t, keepAliveMs: 20, busyGraceMs: 1000 })
    s.touch()
    const at = () => Date.parse((JSON.parse(readFileSync(dutyMarkerPath(home), 'utf8')) as { at: string }).at)
    const first = at()
    t += 500
    await waitFor(() => at() > first, 'refresh')
    expect(s.onDuty).toBe(true)
    t += 2000
    await waitFor(() => !existsSync(dutyMarkerPath(home)), 'marker cleared after grace')
    expect(s.onDuty).toBe(false)
  })
})

describe('duty marker grace period', () => {
  it('by default the marker is released 3 minutes after the last wait ended, even if the process stays alive', async () => {
    let t = Date.now()
    const s = new DutySession({ home: () => home, now: () => t, keepAliveMs: 20 })
    s.touch()
    t += 170_000
    await new Promise(r => setTimeout(r, 60))
    expect(s.onDuty).toBe(true)
    expect(existsSync(dutyMarkerPath(home))).toBe(true)
    t += 20_000 // 共 190 秒
    await waitFor(() => !existsSync(dutyMarkerPath(home)), 'marker released after 3 minutes')
    expect(s.onDuty).toBe(false)
  })
})

describe('presence', () => {
  const run = async (s: DutySession, o: { leaseMs?: number; healthMs?: number } = {}) => {
    const logs: Array<Record<string, unknown>> = []
    const h = createPresence({ session: s, leaseMs: 40, healthMs: 40, ...o }).start({ client, log: e => logs.push(e) })
    return { h, logs }
  }

  it('takes the lease, renews it, and reports health with client kind, version and duty state', async () => {
    const { h } = await run(session)
    await waitFor(() => fake.leaseHolder === 'inst-1', 'lease')
    await waitFor(() => fake.requests.filter(r => r.path === '/v1/lease' && r.method === 'POST').length >= 3, 'renewals')
    await waitFor(() => fake.requests.filter(r => r.path === '/v1/health').length >= 2, 'health')
    const body = fake.requests.find(r => r.path === '/v1/health')!.body as Record<string, unknown>
    expect(body).toMatchObject({ clientKind: 'claude-code', onDuty: false, binding: 'bound' })
    expect(typeof body.version).toBe('string')
    await h.stop()
    expect(fake.leaseHolder).toBeUndefined() // 退出时释放
  })

  it('says onDuty: true once a duty session has started waiting', async () => {
    fake.inbox = { unread: 0, items: [] }
    await wait({ maxSeconds: 0.1 })
    const { h } = await run(session)
    await waitFor(() => fake.requests.some(r => r.path === '/v1/health'), 'health')
    expect((fake.requests.find(r => r.path === '/v1/health')!.body as Record<string, unknown>).onDuty).toBe(true)
    await h.stop()
    expect(isDutyActive(home)).toBe(false) // stop 把值班标记也清了
  })

  it('only logs (no error) when another instance holds the lease, and still reports health', async () => {
    fake.leaseHolder = 'other-machine'
    const { h, logs } = await run(session)
    await waitFor(() => fake.requests.filter(r => r.path === '/v1/lease').length >= 3, 'lease attempts')
    await waitFor(() => fake.requests.some(r => r.path === '/v1/health'), 'health')
    expect(logs.filter(l => l.ev === 'lease.held-by-other')).toHaveLength(1) // 不刷屏
    expect(logs.some(l => String(l.ev).endsWith('.failed'))).toBe(false)
    await h.stop()
    expect(fake.leaseHolder).toBe('other-machine') // 没占到就不能释放别人的
    expect(fake.requests.some(r => r.method === 'DELETE')).toBe(false)
  })

  it('takes the lease later when the other holder lets go', async () => {
    fake.leaseHolder = 'other-machine'
    const { h } = await run(session)
    await waitFor(() => fake.requests.filter(r => r.path === '/v1/lease').length >= 2, 'first attempts')
    fake.leaseHolder = undefined
    await waitFor(() => fake.leaseHolder === 'inst-1', 'lease taken')
    await h.stop()
  })

  it('logs failures without throwing and stops talking after the token is rejected', async () => {
    fake.failNext(500)
    const { h, logs } = await run(session, { leaseMs: 30, healthMs: 600_000 })
    await waitFor(() => logs.some(l => l.ev === 'presence.lease.failed'), 'logged failure')
    fake.failNext(401)
    await waitFor(() => logs.some(l => l.ev === 'presence.revoked'), 'revoked')
    const n = fake.requests.length
    await new Promise(r => setTimeout(r, 150))
    expect(fake.requests.length).toBe(n)
    await h.stop()
  })

  it('the default export works with a bare client and can be started and stopped', async () => {
    const h = presence.start({ client: {} as never, log: () => {} })
    await h.stop()
  })
})
