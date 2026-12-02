import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DsBotClient } from '../src/dsbot.ts'
import type { Doorbell } from '../src/types.ts'
import { startWaker } from '../src/waker.ts'
import type { Waker, WakerOptions } from '../src/waker.ts'
import { startFakeDsBot } from './fake-dsbot.ts'
import type { FakeDsBot } from './fake-dsbot.ts'
import { BOT, makeDsState, makeEnv, sleep, tmp, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

/**
 * 用户截图里的现象：丙已经读过并确认了「甲的助手 回答了你的问题」，之后对话里又来一条同样的提醒，bot 自己说「这条是重复通知」。
 * 原因有两个：
 *  1. 母舰对没人领取的消息按退避重发门铃（30 秒、1 分钟……）。bot 的回合排在后面、还没来得及读时，第二次门铃又放进一条一样的通知；等 bot 读完确认，第二条才轮到它。
 *  2. 通知在插件里排队（攒一小会儿、或被每分钟唤醒上限挡住）的时候，bot 已经因为别的唤醒把它读了、确认了（inbox_pull 会领走收件箱里的全部消息），排队的通知还是发出去了。
 * 修法：同一条通知只放进对话一次（成功放进去才算）；放进去之前向母舰问一下这条是不是已经处理过（GET /v1/inbox/status）。
 */

const bell = (id: string, kind: string, extra: Partial<Doorbell> = {}): Doorbell => ({ id, kind, from: 'dev-bob', hop: 1, createdAt: new Date().toISOString(), ...extra })

describe('端到端：母舰重发门铃 + 已确认的消息', () => {
  let env: Env
  beforeEach(async () => {
    env = await makeEnv()
  })
  afterEach(async () => {
    await env.close()
  })

  it('同一条通知在主人对话里只出现一次：母舰按退避重发门铃（bot 还没来得及读）也不再放第二条', async () => {
    env.start()
    await waitFor(() => env.ms.pushConnections(BOT.mother) === 1, '连上母舰')
    env.ms.setMessageStatus('m1', 'pending')
    env.ms.ring(BOT.mother, { id: 'm1', kind: 'answer', from: 'dev-bob' })
    await waitFor(() => env.ds.sent.length === 1, '放进对话')
    for (let i = 0; i < 3; i += 1) {
      env.ms.ring(BOT.mother, { id: 'm1', kind: 'answer', from: 'dev-bob' }) // 母舰的 30 秒 / 1 分钟 / 2 分钟重发
      await sleep(80)
    }
    expect(env.ds.sent.filter(s => s.mode === 'chat')).toHaveLength(1)
    expect(env.logs.some(l => l.ev === 'bell.exhausted')).toBe(true)
  })

  it('母舰说这条已经确认了：门铃到了也不放进对话（不再提醒已确认的消息）', async () => {
    env.start()
    await waitFor(() => env.ms.pushConnections(BOT.mother) === 1, '连上母舰')
    env.ms.setMessageStatus('m2', 'acked')
    env.ms.ring(BOT.mother, { id: 'm2', kind: 'answer', from: 'dev-bob' })
    await waitFor(() => env.logs.some(l => l.ev === 'wake.skipped'), '查到已确认、跳过')
    expect(env.ds.sent).toHaveLength(0)
    expect(env.logs.find(l => l.ev === 'wake.skipped')).toMatchObject({ why: 'already-handled', messages: ['m2'] })
    // 同一批里没确认的照常提醒
    env.ms.setMessageStatus('m3', 'pending')
    env.ms.ring(BOT.mother, { id: 'm3', kind: 'notify', from: 'dev-bob' })
    await waitFor(() => env.ds.sent.length === 1, '没确认的照常提醒')
    expect(env.ms.requests.some(r => r.path.startsWith('/v1/inbox/status?ids=m2'))).toBe(true)
  })

  it('母舰太旧（没有 /v1/inbox/status，404）或查询出错：照常提醒，不丢消息', async () => {
    env.start()
    await waitFor(() => env.ms.pushConnections(BOT.mother) === 1, '连上母舰')
    env.ms.failInboxStatus(404)
    env.ms.ring(BOT.mother, { id: 'o1', kind: 'answer', from: 'dev-bob' })
    await waitFor(() => env.ds.sent.length === 1, '404 时照常提醒')
    env.ms.failInboxStatus(500)
    env.ms.ring(BOT.mother, { id: 'o2', kind: 'answer', from: 'dev-bob' })
    await waitFor(() => env.ds.sent.length === 2, '500 时照常提醒')
    expect(env.logs.some(l => l.ev === 'status.failed')).toBe(true)
  })
})

describe('waker：排队期间被确认 / 放不进去不占名额', () => {
  let ds: FakeDsBot
  let waker: Waker | undefined
  const logs: Array<Record<string, unknown>> = []
  const make = (over: Partial<WakerOptions> = {}): Waker =>
    (waker = startWaker({
      motherBotId: 'review-alice',
      capability: 'mothership',
      dsBot: new DsBotClient({ apiUrl: ds.url, apiToken: () => ds.token }),
      resolveLocalBot: async () => 'bot-1',
      coalesceMs: 30,
      maxPerMinute: 100,
      waitSeconds: 0,
      rewakeCooldownMs: 0,
      maxWakesPerMessage: 5,
      maxNoticeWakesPerMessage: 1,
      notice: 'chat',
      retryBaseMs: 10,
      log: e => logs.push(e),
      ...over
    }))
  beforeEach(async () => {
    const home = tmp()
    makeDsState(home, [{ id: 'bot-1', name: '审核员' }])
    ds = await startFakeDsBot({ home })
    logs.length = 0
  })
  afterEach(async () => {
    await waker?.stop()
    waker = undefined
    await ds.close()
  })

  it('通知被每分钟上限挡在队列里时，bot 已经读了并确认：发出去之前查到，不再提醒；没确认的照常发', async () => {
    const handled = new Set<string>()
    const w = make({ maxPerMinute: 1, windowMs: 300, stillOpen: async ids => new Set(ids.filter(id => !handled.has(id))) })
    w.onBell(bell('t1', 'ask')) // 占掉这一分钟的名额
    await sleep(60)
    w.onBell(bell('n1', 'answer')) // 排在后面等名额
    w.onBell(bell('n2', 'notify'))
    handled.add('n1') // 等待期间，bot 因为别的唤醒把 n1 读了、确认了
    await w.idle()
    expect(ds.sent.map(s => s.mode)).toEqual(['task', 'chat'])
    expect(ds.sent[1]!.text).toContain('发来一条通知')
    expect(ds.sent[1]!.text).not.toContain('回答了你的问题')
    expect(logs.find(l => l.ev === 'wake.skipped')).toMatchObject({ messages: ['n1'] })
  })

  it('整批都已确认：一条也不发，也不占每分钟的名额', async () => {
    const w = make({ maxPerMinute: 1, windowMs: 5_000, stillOpen: async () => new Set() })
    w.onBell(bell('n1', 'answer'))
    await w.idle()
    expect(ds.sent).toHaveLength(0)
    const open = make({ maxPerMinute: 1, windowMs: 5_000 })
    open.onBell(bell('n2', 'answer'))
    await open.idle()
    expect(ds.sent).toHaveLength(1)
  })

  it('任务（ask / handoff）也一样：排队时被确认了就不再唤醒', async () => {
    const w = make({ stillOpen: async () => new Set() })
    w.onBell(bell('t1', 'ask'))
    await w.idle()
    expect(ds.sent).toHaveLength(0)
  })

  it('要求确认的公告：重发门铃时如果已经确认了，不再提醒', async () => {
    let acked = false
    const w = make({ rewakeCooldownMs: 0, stillOpen: async ids => (acked ? new Set() : new Set(ids)) })
    const b = bell('b1', 'broadcast', { title: '周五停机', requireAck: true })
    w.onBell(b)
    await w.idle()
    expect(ds.sent).toHaveLength(1)
    acked = true
    w.onBell(b)
    await w.idle()
    expect(ds.sent).toHaveLength(1)
  })

  it('放不进对话（DS Bot 拒收）的通知不算「放过了」：母舰重发门铃时还能再放，之后才不再放', async () => {
    ds.failMessages(403, 1)
    const w = make({ retries: 1 })
    w.onBell(bell('n1', 'answer'))
    await w.idle()
    expect(ds.sent).toHaveLength(0)
    w.onBell(bell('n1', 'answer'))
    await w.idle()
    expect(ds.sent).toHaveLength(1)
    expect(ds.sent[0]!.idempotencyKey).toBe('mothership-note-review-alice-n1-2') // 换了新的幂等键
    w.onBell(bell('n1', 'answer'))
    await w.idle()
    expect(ds.sent).toHaveLength(1)
    await waitFor(() => logs.some(l => l.ev === 'bell.exhausted'))
  })
})
