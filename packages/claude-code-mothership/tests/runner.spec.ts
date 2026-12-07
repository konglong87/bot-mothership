import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MothershipClient } from '../src/client.ts'
import { readStateKey } from '../src/home.ts'
import { RUNNER_PROMPT, startRunner } from '../src/runner/index.ts'
import type { RunResult, RunTask, RunnerAdapter } from '../src/runner/adapter.ts'
import { sleep, startFakeMothership, tmp, waitFor } from './helpers/fake-mothership.ts'
import type { FakeMothership } from './helpers/fake-mothership.ts'

let ms: FakeMothership
let home: string
let work: string
let stops: Array<() => Promise<void>> = []
const oldHome = process.env.MOTHERSHIP_CC_HOME

beforeEach(async () => {
  ms = await startFakeMothership()
  home = tmp()
  work = tmp()
  process.env.MOTHERSHIP_CC_HOME = home
  stops = []
})
afterEach(async () => {
  for (const s of stops) await s()
  await ms.close()
  if (oldHome === undefined) delete process.env.MOTHERSHIP_CC_HOME
  else process.env.MOTHERSHIP_CC_HOME = oldHome
})

const config = (c: Record<string, unknown>) => writeFileSync(join(home, 'runner.json'), JSON.stringify(c))
const enable = (extra: Record<string, unknown> = {}) => config({ enabled: true, cwd: work, ...extra })
const dutyLock = (at: number) => writeFileSync(join(home, 'duty.lock'), JSON.stringify({ pid: process.pid, at: new Date(at).toISOString() }))

/** 门铃：可控的 SSE 流（假母舰没有 /v1/push，这里在 fetch 层接管）。 */
class Push {
  mode: 'stream' | 'conflict' | 'fail' = 'stream'
  connects = 0
  private ctrl: ReadableStreamDefaultController<Uint8Array> | undefined
  private enc = new TextEncoder()
  response(signal?: AbortSignal | null): Response {
    this.connects += 1
    if (this.mode === 'conflict') return new Response(JSON.stringify({ code: 'LEASE_HELD', heldBy: 'other' }), { status: 409 })
    if (this.mode === 'fail') return new Response('x', { status: 503 })
    const stream = new ReadableStream<Uint8Array>({
      start: c => {
        this.ctrl = c
      }
    })
    signal?.addEventListener('abort', () => {
      try {
        this.ctrl?.close()
      } catch {
        // 已经关了
      }
    })
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  send(event: string, data: unknown): void {
    this.ctrl?.enqueue(this.enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
  }
  ready = () => this.send('ready', { bot: 'bot-a' })
  bell = (id: string, kind = 'ask', extra: Record<string, unknown> = {}) => this.send('message', { id, kind, from: 'bot:bot-b', hop: 0, createdAt: new Date().toISOString(), ...extra })
  drop(): void {
    try {
      this.ctrl?.close()
    } catch {
      // 已经关了
    }
  }
}

interface Fake extends RunnerAdapter {
  tasks: RunTask[]
  active: number
  maxActive: number
  availability: { ok: boolean; reason?: string }
  next: (t: RunTask) => Promise<RunResult> | RunResult
}
const fakeAdapter = (): Fake => {
  const a: Fake = {
    kind: 'claude-code',
    tasks: [],
    active: 0,
    maxActive: 0,
    availability: { ok: true },
    next: () => ({ status: 'done' }),
    available: async () => a.availability,
    run: async task => {
      a.tasks.push(task)
      a.active += 1
      a.maxActive = Math.max(a.maxActive, a.active)
      try {
        return await a.next(task)
      } finally {
        a.active -= 1
      }
    }
  }
  return a
}

const start = (adapter: RunnerAdapter, push: Push, over: Record<string, unknown> = {}, fetchOver?: (url: string) => Response | undefined, wakeDelayMs = 0) => {
  const token = ms.issue('bot-a')
  const client = new MothershipClient({
    credentials: { url: ms.url, botId: 'bot-a', token, instance: 'inst-1' },
    fetch: async (input, init) => {
      const url = String(input)
      if (url.endsWith('/v1/push')) return push.response(init?.signal)
      if (wakeDelayMs > 0 && url.endsWith('/v1/me/wakes')) {
        const res = await fetch(input, init)
        await sleep(wakeDelayMs) // 母舰已经收到上报，但回答晚一点到：核心要等这个回答之后才会弹本机通知
        return res
      }
      return fetchOver?.(url) ?? fetch(input, init)
    }
  })
  const notes: Array<[string, string]> = []
  const logs: Array<Record<string, unknown>> = []
  const r = startRunner({
    adapter,
    home,
    client,
    log: e => logs.push(e),
    tuning: { coalesceMs: 20, recheckMs: 50, pollMs: 80, backoffInitialMs: 20, backoffMaxMs: 40, leaseHeldWaitMs: 150, availabilityTtlMs: 0, notify: (a, b) => notes.push([a, b]), ...over }
  })
  stops.push(() => r.stop())
  return { notes, logs, stop: r.stop }
}

const wakes = () => ms.requests.filter(r => r.path === '/v1/me/wakes').map(r => r.body as { event: string; messageIds?: string[]; handoffId?: string; detail?: string })
const connect = async (push: Push) => {
  await waitFor(() => push.connects > 0, '门铃连上')
  await new Promise(r => setTimeout(r, 20))
  push.ready()
}

describe('runner：收消息', () => {
  it('门铃：ask 开一个任务，提示词固定、默认只读，开始 / 完成都上报并通知', async () => {
    enable()
    const push = new Push()
    const ad = fakeAdapter()
    const { notes } = start(ad, push)
    await connect(push)
    push.bell('m1')
    await waitFor(() => wakes().some(w => w.event === 'done'), '上报 done')
    expect(ad.tasks).toHaveLength(1)
    expect(ad.tasks[0]).toMatchObject({ prompt: RUNNER_PROMPT, cwd: work, allowWrites: false, timeoutMs: 20 * 60_000 })
    expect(ad.tasks[0]!.prompt).toContain('inbox_pull')
    expect(ad.tasks[0]!.prompt).not.toContain('m1') // 提示词里没有消息内容
    expect(wakes().map(w => w.event)).toEqual(['started', 'done'])
    expect(wakes()[0]).toMatchObject({ messageIds: ['m1'] })
    expect(notes).toHaveLength(1)
  })

  it('通知 / 回答 / 公告不开工；同一条门铃重发只开一次，完成后的冷却期内再响也不开', async () => {
    enable()
    const push = new Push()
    const ad = fakeAdapter()
    start(ad, push)
    await connect(push)
    push.bell('n1', 'notify')
    push.bell('a1', 'answer')
    push.bell('b1', 'broadcast')
    push.bell('m1')
    push.bell('m1')
    await waitFor(() => wakes().some(w => w.event === 'done'))
    push.bell('m1') // 冷却期内
    await new Promise(r => setTimeout(r, 200))
    expect(ad.tasks).toHaveLength(1)
    expect(wakes()[0]!.messageIds).toEqual(['m1'])
  })

  it('同一批里的多条消息合成一个任务', async () => {
    enable()
    const push = new Push()
    const ad = fakeAdapter()
    start(ad, push)
    await connect(push)
    push.bell('m1')
    push.bell('m2', 'handoff', { workItem: 'h1' })
    await waitFor(() => wakes().some(w => w.event === 'done'))
    expect(ad.tasks).toHaveLength(1)
    expect(wakes()[0]).toMatchObject({ messageIds: ['m1', 'm2'], handoffId: 'h1' })
  })

  it('租约被占（409）：退回每隔一段时间看一次未读摘要，并且之后会再试门铃', async () => {
    enable()
    ms.inbox = { unread: 1, items: [{ id: 'p1', kind: 'ask', from: { id: 'bot-b', displayName: 'B' }, preview: 'hi', createdAt: 'x' }] }
    const push = new Push()
    push.mode = 'conflict'
    const ad = fakeAdapter()
    start(ad, push)
    await waitFor(() => wakes().some(w => w.event === 'done'), '轮询开工')
    expect(ad.tasks).toHaveLength(1)
    expect(ms.requests.some(r => r.path.startsWith('/v1/inbox/summary'))).toBe(true)
    await waitFor(() => push.connects >= 2, '重试门铃')
  })

  it('门铃断线：重连；断线期间走轮询', async () => {
    enable()
    ms.inbox = { unread: 0, items: [] }
    const push = new Push()
    const ad = fakeAdapter()
    start(ad, push)
    await connect(push)
    push.drop()
    await waitFor(() => push.connects >= 2, '重连')
    ms.inbox = { unread: 1, items: [{ id: 'p2', kind: 'ask', from: { id: 'bot-b', displayName: 'B' }, preview: '', createdAt: 'x' }] }
    await waitFor(() => ad.tasks.length === 1, '断线期间轮询到')
  })

  it('门铃在线时不轮询', async () => {
    enable()
    ms.inbox = { unread: 1, items: [{ id: 'p3', kind: 'ask', from: { id: 'bot-b', displayName: 'B' }, preview: '', createdAt: 'x' }] }
    const push = new Push()
    const ad = fakeAdapter()
    start(ad, push)
    await connect(push)
    await new Promise(r => setTimeout(r, 300))
    expect(ad.tasks).toHaveLength(0)
    expect(ms.requests.some(r => r.path.startsWith('/v1/inbox/summary'))).toBe(false)
  })

  it('轮询模式照母舰给的 wakeable 办：false 的不开工，其余照开；交接消息带 handoffId 上报', async () => {
    enable()
    ms.inbox = {
      unread: 3,
      items: [
        { id: 'h1', kind: 'handoff', from: { id: 'bot-b', displayName: 'B' }, preview: '', createdAt: 'x', wakeable: false, workItem: 'W-1', handoffId: 'HO-1' },
        { id: 'q1', kind: 'ask', from: { id: 'bot-c', displayName: 'C' }, preview: '', createdAt: 'x', wakeable: true },
        { id: 'h2', kind: 'handoff', from: { id: 'bot-b', displayName: 'B' }, preview: '', createdAt: 'x', wakeable: true, workItem: 'W-2', handoffId: 'HO-2' }
      ]
    }
    const push = new Push()
    push.mode = 'conflict'
    const ad = fakeAdapter()
    start(ad, push)
    await waitFor(() => wakes().some(w => w.event === 'done'))
    await waitFor(() => ad.tasks.length >= 1)
    expect(wakes().flatMap(w => w.messageIds ?? []).sort()).toEqual(['h2', 'h2', 'q1', 'q1'])
    expect(wakes().some(w => (w.messageIds ?? []).includes('h1'))).toBe(false)
  })

  it('轮询模式：同一个交接的后续消息用 workItem 作键，续接同一个会话', async () => {
    enable()
    ms.inbox = { unread: 1, items: [{ id: 'a1', kind: 'handoff', from: { id: 'bot-b', displayName: 'B' }, preview: '', createdAt: 'x', wakeable: true, workItem: 'W-9', handoffId: 'HO-9' }] }
    const push = new Push()
    push.mode = 'conflict'
    const ad = fakeAdapter()
    ad.next = () => ({ status: 'done', sessionId: 'S-9' })
    start(ad, push, { cooldownMs: 0, pollMs: 40, coalesceMs: 5 })
    await waitFor(() => ad.tasks.length === 1, '第一次')
    ms.inbox = { unread: 1, items: [{ id: 'a2', kind: 'handoff', from: { id: 'bot-b', displayName: 'B' }, preview: '', createdAt: 'x', wakeable: true, workItem: 'W-9', handoffId: 'HO-9' }] }
    await waitFor(() => ad.tasks.length === 2, '第二次')
    expect(ad.tasks[1]!.resumeId).toBe('S-9')
    expect(wakes().find(w => w.event === 'started')!.handoffId).toBe('HO-9')
  })

  it('轮询模式每天开工次数有上限', async () => {
    enable()
    const push = new Push()
    push.mode = 'conflict'
    const ad = fakeAdapter()
    let n = 0
    start(ad, push, { pollWakesPerDay: 2, cooldownMs: 0, pollMs: 40, coalesceMs: 5 })
    const feed = setInterval(() => {
      n += 1
      ms.inbox = { unread: 1, items: [{ id: `x${n}`, kind: 'ask', from: { id: 'bot-b', displayName: 'B' }, preview: '', createdAt: 'x' }] }
    }, 30)
    await new Promise(r => setTimeout(r, 600))
    clearInterval(feed)
    expect(ad.tasks).toHaveLength(2)
  })
})

describe('runner：本机挡一道', () => {
  it('开关默认关：不开工；打开后（消息还排着）开工', async () => {
    const push = new Push()
    const ad = fakeAdapter()
    start(ad, push)
    await connect(push)
    push.bell('m1')
    await new Promise(r => setTimeout(r, 250))
    expect(ad.tasks).toHaveLength(0)
    enable()
    await waitFor(() => ad.tasks.length === 1, '打开后开工')
  })

  it('没登记工作目录 / 目录不存在：不开工', async () => {
    config({ enabled: true })
    const push = new Push()
    const ad = fakeAdapter()
    start(ad, push)
    await connect(push)
    push.bell('m1')
    await waitFor(() => wakes().some(w => w.event === 'failed' && String(w.detail).includes('工作目录')), '上报没登记目录')
    expect(ad.tasks).toHaveLength(0)
  })

  it('allowWrites 只在 runner.json 里打开才为 true；目录太宽（用户主目录）时拒绝放开', async () => {
    enable({ allowWrites: true })
    const push = new Push()
    const ad = fakeAdapter()
    start(ad, push)
    await connect(push)
    push.bell('m1')
    await waitFor(() => ad.tasks.length === 1)
    expect(ad.tasks[0]!.allowWrites).toBe(true)
    config({ enabled: true, cwd: process.env.HOME, allowWrites: true })
    push.bell('m2')
    await waitFor(() => ad.tasks.length === 2)
    expect(ad.tasks[1]!.allowWrites).toBe(false)
  })

  it('值班中不接活；值班标记失效（超过 2 分钟 / 删掉）后接活', async () => {
    enable()
    dutyLock(Date.now())
    const push = new Push()
    const ad = fakeAdapter()
    start(ad, push)
    await connect(push)
    push.bell('m1')
    await new Promise(r => setTimeout(r, 300))
    expect(ad.tasks).toHaveLength(0)
    expect(wakes()).toHaveLength(0) // 值班中不上报失败：消息还在，只是没人动手
    rmSync(join(home, 'duty.lock'))
    await waitFor(() => ad.tasks.length === 1, '值班结束后开工')
  })

  it('过期的值班标记（3 分钟前）不挡', async () => {
    enable()
    dutyLock(Date.now() - 3 * 60_000)
    const push = new Push()
    const ad = fakeAdapter()
    start(ad, push)
    await connect(push)
    push.bell('m1')
    await waitFor(() => ad.tasks.length === 1)
  })

  it('坏掉的值班标记当作没有；进程已经不在的标记也当作没有', async () => {
    enable()
    writeFileSync(join(home, 'duty.lock'), '{坏的')
    const push = new Push()
    const ad = fakeAdapter()
    start(ad, push)
    await connect(push)
    push.bell('m1')
    await waitFor(() => ad.tasks.length === 1)
    writeFileSync(join(home, 'duty.lock'), JSON.stringify({ pid: 999_999_99, at: new Date().toISOString() }))
    push.bell('m2')
    await waitFor(() => ad.tasks.length === 2)
  })

  it('适配器不可用（没登录等）：不开工，上报一次原因；好了以后开工', async () => {
    enable()
    const push = new Push()
    const ad = fakeAdapter()
    ad.availability = { ok: false, reason: 'claude 还没登录' }
    start(ad, push)
    await connect(push)
    push.bell('m1')
    await waitFor(() => wakes().some(w => w.event === 'failed'))
    await new Promise(r => setTimeout(r, 250))
    expect(wakes().filter(w => w.event === 'failed')).toHaveLength(1)
    expect(wakes()[0]!.detail).toContain('没登录')
    expect(ad.tasks).toHaveLength(0)
    ad.availability = { ok: true }
    await waitFor(() => ad.tasks.length === 1)
  })

  it('母舰暂停（paused 事件）期间不开工，排队的清掉', async () => {
    enable()
    const push = new Push()
    const ad = fakeAdapter()
    start(ad, push)
    await connect(push)
    push.send('paused', { scope: 'bot' })
    await new Promise(r => setTimeout(r, 30))
    push.bell('m1')
    await new Promise(r => setTimeout(r, 200))
    expect(ad.tasks).toHaveLength(0)
    push.send('resumed', {})
    push.bell('m1')
    await waitFor(() => ad.tasks.length === 1)
  })
})

describe('runner：排队、续接、结果', () => {
  it('同时只跑 1 个任务：第二批等第一个做完', async () => {
    enable()
    const push = new Push()
    const ad = fakeAdapter()
    let release!: () => void
    const gate = new Promise<void>(r => (release = r))
    let first = true
    ad.next = async () => {
      if (first) {
        first = false
        await gate
      }
      return { status: 'done' }
    }
    start(ad, push)
    await connect(push)
    push.bell('m1')
    await waitFor(() => ad.tasks.length === 1)
    push.bell('m2')
    await new Promise(r => setTimeout(r, 200))
    expect(ad.tasks).toHaveLength(1)
    release()
    await waitFor(() => ad.tasks.length === 2)
    expect(ad.maxActive).toBe(1)
  })

  it('同一个交接续接同一个 sessionId；别的交接新开；映射存在 state.json 的 runner 键', async () => {
    enable()
    const push = new Push()
    const ad = fakeAdapter()
    let n = 0
    ad.next = () => ({ status: 'done', sessionId: `s${(n += 1)}` })
    start(ad, push)
    await connect(push)
    push.bell('m1', 'handoff', { workItem: 'h1' })
    await waitFor(() => ad.tasks.length === 1)
    expect(ad.tasks[0]!.resumeId).toBeUndefined()
    await waitFor(() => wakes().filter(w => w.event === 'done').length === 1)
    push.bell('m2', 'handoff', { workItem: 'h1' })
    await waitFor(() => ad.tasks.length === 2)
    expect(ad.tasks[1]!.resumeId).toBe('s1')
    await waitFor(() => wakes().filter(w => w.event === 'done').length === 2)
    push.bell('m3', 'handoff', { workItem: 'h2' })
    await waitFor(() => ad.tasks.length === 3)
    expect(ad.tasks[2]!.resumeId).toBeUndefined()
    await waitFor(() => wakes().filter(w => w.event === 'done').length === 3)
    const state = readStateKey<{ sessions: Record<string, { id: string }> }>('runner')
    expect(state?.sessions['work:h1']?.id).toBe('s2')
    expect(state?.sessions['work:h2']?.id).toBe('s3')
    expect(JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')).runner).toBeTruthy()
  })

  it('同一个对话（没有交接号）按发件人续接', async () => {
    enable()
    const push = new Push()
    const ad = fakeAdapter()
    ad.next = () => ({ status: 'done', sessionId: 'chat-1' })
    start(ad, push)
    await connect(push)
    push.bell('q1')
    await waitFor(() => wakes().filter(w => w.event === 'done').length === 1)
    push.bell('q2')
    await waitFor(() => ad.tasks.length === 2)
    expect(ad.tasks[1]!.resumeId).toBe('chat-1')
  })

  it('续接失败（没拿到会话）：丢掉旧会话，新开重试一次', async () => {
    enable()
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, 'state.json'), JSON.stringify({ runner: { sessions: { 'from:bot-b': { id: 'old', at: Date.now() } } } }))
    const push = new Push()
    const ad = fakeAdapter()
    ad.next = t => (t.resumeId ? { status: 'failed' } : { status: 'done', sessionId: 'fresh' })
    start(ad, push)
    await connect(push)
    push.bell('q1')
    await waitFor(() => wakes().some(w => w.event === 'done'))
    expect(ad.tasks.map(t => t.resumeId)).toEqual(['old', undefined])
    expect(readStateKey<{ sessions: Record<string, { id: string }> }>('runner')?.sessions['from:bot-b']?.id).toBe('fresh')
  })

  it('超时：abort 信号、上报 failed（超时）、通知', async () => {
    enable()
    const push = new Push()
    const ad = fakeAdapter()
    let aborted = false
    ad.next = t =>
      new Promise<RunResult>(resolve => {
        t.signal.addEventListener('abort', () => {
          aborted = true
          resolve({ status: 'timeout' })
        })
      })
    // 母舰的回答故意晚 150 ms：核心的顺序是「上报 → 等回答 → 弹通知」，所以母舰收到上报时通知还没弹（以前直接断言通知，机器一忙就偶尔失败）
    const { notes } = start(ad, push, { timeoutMs: 120 }, undefined, 150)
    await connect(push)
    push.bell('m1')
    await waitFor(() => wakes().some(w => w.event === 'failed'), '上报超时')
    expect(aborted).toBe(true)
    expect(wakes().at(-1)!.detail).toContain('超时')
    await waitFor(() => notes.some(n => n[1].includes('超时')), '超时通知')
  })

  it('适配器卡死不返回：超时后核心自己结束这一轮，不会一直占着', async () => {
    enable()
    const push = new Push()
    const ad = fakeAdapter()
    ad.next = () => new Promise<RunResult>(() => {})
    start(ad, push, { timeoutMs: 100 })
    await connect(push)
    push.bell('m1')
    await waitFor(() => wakes().some(w => w.event === 'failed'))
    push.bell('m2')
    await waitFor(() => ad.tasks.length === 2)
  })

  it('waiting_approval：上报并通知，不算完成', async () => {
    enable()
    const push = new Push()
    const ad = fakeAdapter()
    ad.next = () => ({ status: 'waiting_approval', sessionId: 's9', summary: '有工具调用被拒绝' })
    const { notes } = start(ad, push)
    await connect(push)
    push.bell('m1', 'handoff', { workItem: 'h7' })
    await waitFor(() => wakes().some(w => w.event === 'waiting_approval'))
    expect(wakes().map(w => w.event)).toEqual(['started', 'waiting_approval'])
    expect(wakes()[1]).toMatchObject({ handoffId: 'h7', detail: '有工具调用被拒绝' })
    expect(notes[0]![1]).toContain('批准')
  })

  it('失败、适配器抛错：上报 failed', async () => {
    enable()
    const push = new Push()
    const ad = fakeAdapter()
    ad.next = () => {
      throw new Error('boom')
    }
    start(ad, push)
    await connect(push)
    push.bell('m1')
    await waitFor(() => wakes().some(w => w.event === 'failed'))
    expect(wakes().at(-1)!.detail).toBe('boom')
  })

  it('消息正文和令牌不进日志', async () => {
    enable()
    const push = new Push()
    const ad = fakeAdapter()
    const { logs } = start(ad, push)
    await connect(push)
    push.bell('m1')
    await waitFor(() => wakes().some(w => w.event === 'done'))
    const text = JSON.stringify(logs)
    expect(text).not.toContain('tok_')
    expect(text).not.toContain(RUNNER_PROMPT)
  })

  it('stop：停掉正在跑的任务，不再上报 done', async () => {
    enable()
    const push = new Push()
    const ad = fakeAdapter()
    ad.next = t => new Promise<RunResult>(resolve => t.signal.addEventListener('abort', () => resolve({ status: 'timeout' })))
    const { stop } = start(ad, push)
    await connect(push)
    push.bell('m1')
    await waitFor(() => ad.tasks.length === 1)
    await stop()
    expect(wakes().some(w => w.event === 'done')).toBe(false)
    expect(wakes().at(-1)!.event).toBe('failed')
  })
})
