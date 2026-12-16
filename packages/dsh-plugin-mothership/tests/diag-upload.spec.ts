import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DIAG_MAX_BYTES, DIAG_MAX_EVENTS, DIAG_MAX_LINE, DiagSource, createDiagUploader, levelOf, sanitizeEvent, sanitizeEvents, scrub } from '../src/diagnostics.ts'
import type { DiagBody } from '../src/diagnostics.ts'
import { HttpFailure } from '../src/types.ts'
import { PLUGIN_VERSION } from '../src/version.ts'

/** 令牌样例（拼出来的假值）：和母舰那边的测试用同一批，任何一种出现在上传体里都是事故。 */
export const TOKENS = [
  'Bearer abcdefghijklmnop1234',
  'dsb_live_' + 'a1B2c3D4e5F6g7H8',
  'msi_' + 'a1B2c3D4e5F6g7H8',
  'mst_' + 'a1B2c3D4e5F6g7H8i9J0',
  'msa_' + 'a1B2c3D4e5F6g7H8i9J0',
  'mss_' + 'a1B2c3D4e5F6g7H8i9J0',
  'sk-' + 'a1B2c3D4e5F6g7H8i9J0k1L2',
  'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4',
  'eyJhbGciOiJI' + '.eyJzdWIiOiIx' + '.SflKxwRJSMeK',
  'password=hunter2hunter2',
  'https://alice:s3cretpass@example.com/x'
]
const AT = '2026-12-01T00:00:00.000Z'
const entry = (over: Record<string, unknown> = {}) => ({ at: AT, ev: 'health.failed', ...over })

describe('脱敏：令牌样式的整行丢弃、本机用户名换成 ~', () => {
  it('每一种令牌样例：整行丢弃，其余行保留，上传体里找不到样例', () => {
    for (const t of TOKENS) {
      const out = sanitizeEvents([entry({ error: `x ${t} y` }), entry({ ev: 'safe.line' })])
      expect(out.map(e => e.ev), t).toEqual(['safe.line'])
      expect(JSON.stringify(out), t).not.toContain(t)
    }
    expect(sanitizeEvent(entry({ [`k_${TOKENS[1]}`]: 1 }))).toBeUndefined() // 字段名里藏的
    expect(sanitizeEvent({ at: AT, ev: TOKENS[1] })).toBeUndefined() // 事件名里藏的
  })

  it('这台电脑的家目录、/Users/<名>、/home/<名>、C:\\Users\\<名> 换成 ~', () => {
    const home = homedir()
    expect(scrub(`${home}/.dsh/mothership/plugin.log`)).toBe('~/.dsh/mothership/plugin.log')
    expect(scrub('open /Users/alice/.dsh/x and /home/bob/y')).toBe('open ~/.dsh/x and ~/y')
    expect(scrub('C:\\Users\\carol\\AppData\\x')).toBe('~\\AppData\\x')
    const e = sanitizeEvent(entry({ ev: 'plugin.waiting', stateDir: '/Users/alice/.dsh/mothership', other: `${home}/x` }))!
    expect(e.stateDir).toBe('~/.dsh/mothership')
    expect(e.other).toBe('~/x')
    expect(JSON.stringify(e)).not.toContain('alice')
  })

  it('行长度封顶；值只留文字 / 数字 / 布尔；数组压成一个字符串；字段数封顶；at / ev 一定留', () => {
    const fat = sanitizeEvent(entry({ big: 'x'.repeat(5000), obj: { a: 1 }, list: ['a→b', 'c'], n: 3, ok: false, ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, 'v'.repeat(100)])) }))!
    expect(JSON.stringify(fat).length).toBeLessThanOrEqual(DIAG_MAX_LINE)
    expect(fat.at).toBe(AT)
    expect(fat.ev).toBe('health.failed')
    expect(fat.obj).toBeUndefined()
    expect(fat.list).toBe('a→b,c')
    expect(sanitizeEvent(entry({ 'bad key!': 1, ok: true }))).toEqual({ at: AT, ev: 'health.failed', level: 'warn', ok: true })
  })

  it('不合格式的行丢掉：没有 at / ev、时间不是 UTC ISO、事件名怪', () => {
    for (const bad of [{ ev: 'x' }, { at: AT }, { at: 'yesterday', ev: 'x' }, { at: AT, ev: 'a b' }, { at: AT, ev: 5 }]) expect(sanitizeEvent(bad as never), JSON.stringify(bad)).toBeUndefined()
  })

  it('最多 200 行（留最新的）；总共不超过字节上限（丢最旧的）', () => {
    const many = Array.from({ length: 450 }, (_, i) => entry({ n: i }))
    const out = sanitizeEvents(many)
    expect(out).toHaveLength(DIAG_MAX_EVENTS)
    expect(out[0]!.n).toBe(250)
    expect(out.at(-1)!.n).toBe(449)
    const fat = Array.from({ length: 200 }, (_, i) => entry({ n: i, p1: 'p'.repeat(200), p2: 'p'.repeat(200), p3: 'p'.repeat(200), p4: 'p'.repeat(200) }))
    const bytes = sanitizeEvents(fat)
    expect(JSON.stringify(bytes).length).toBeLessThanOrEqual(DIAG_MAX_BYTES)
    expect(bytes.at(-1)!.n).toBe(199)
    expect(bytes.length).toBeLessThan(200)
  })

  it('级别：日志里算 warn 的事件名（或 ok:false）是 warn，出错 / 放弃 / 用尽是 error，其余 info', () => {
    expect(levelOf({ ev: 'connected' })).toBe('info')
    expect(levelOf({ ev: 'connect.failed' })).toBe('warn')
    expect(levelOf({ ev: 'connect.error' })).toBe('error')
    expect(levelOf({ ev: 'retry.gave-up' })).toBe('error')
    expect(levelOf({ ev: 'thing', ok: false })).toBe('warn')
    expect(levelOf({ ev: 'brand.fetch-failed' })).toBe('warn')
  })
})

describe('DiagSource：旁听日志', () => {
  let dir: string
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'diag-'))))
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('tee 不改变原来的日志：原样交给下游；同步返回', () => {
    const seen: Array<Record<string, unknown>> = []
    const src = new DiagSource()
    const log = src.tee(e => seen.push(e))
    log({ ev: 'a', n: 1 })
    expect(seen).toEqual([{ ev: 'a', n: 1 }])
  })

  it('warn / error 才叫一声；info 和 diagnostics.* 自己的事件不叫；回调抛错不影响写日志', () => {
    const src = new DiagSource()
    let calls = 0
    src.onWarn(() => {
      calls += 1
      throw new Error('listener boom')
    })
    const seen: unknown[] = []
    const log = src.tee(e => seen.push(e))
    log({ ev: 'connected' })
    log({ ev: 'diagnostics.upload-failed', http: 503 })
    expect(calls).toBe(0)
    log({ ev: 'connect.failed', http: 500 })
    expect(calls).toBe(1)
    expect(seen).toHaveLength(3) // 抛错的回调没挡住日志
  })

  it('取消订阅后不再叫', () => {
    const src = new DiagSource()
    let calls = 0
    const off = src.onWarn(() => (calls += 1))
    const log = src.tee(() => {})
    log({ ev: 'x.failed' })
    off()
    log({ ev: 'x.failed' })
    expect(calls).toBe(1)
  })

  it('snapshot：最近 20 条 warn / error（info 不带）、带插件版本、绑定状态和团队名状态；tail：最近最多 200 行不分级', async () => {
    const src = new DiagSource({ now: () => Date.parse(AT) })
    src.brand = async () => ({ ok: false, reason: 'http-503' })
    const log = src.tee(() => {})
    for (let i = 0; i < 30; i += 1) {
      log({ ev: 'connected', i })
      log({ ev: 'health.failed', i })
    }
    const snap = await src.build('snapshot', { binding: 'online' })
    expect(snap).toMatchObject({ pluginVersion: PLUGIN_VERSION, kind: 'snapshot', binding: 'online', brand: { ok: false, reason: 'http-503' } })
    expect(snap.events).toHaveLength(20)
    expect(snap.events.every(e => e.ev === 'health.failed')).toBe(true)
    expect(snap.events.at(-1)!.i).toBe(29)
    const tail = await src.build('tail')
    expect(tail.events).toHaveLength(60)
    expect(tail.events.some(e => e.ev === 'connected')).toBe(true)
  })

  it('令牌样例不会出现在上传体里（snapshot 和 tail），别的行照常', async () => {
    const src = new DiagSource({ now: () => Date.parse(AT) })
    const log = src.tee(() => {})
    for (const t of TOKENS) log({ ev: 'health.failed', error: `boom ${t}` })
    log({ ev: 'safe.failed', n: 1 })
    for (const kind of ['snapshot', 'tail'] as const) {
      const text = JSON.stringify(await src.build(kind))
      for (const t of TOKENS) expect(text, `${kind} ${t}`).not.toContain(t)
      expect(text).toContain('safe.failed')
    }
  })

  it('重启后还在：启动时读日志文件的最后一段（坏行跳过）', async () => {
    const file = join(dir, 'plugin.log')
    writeFileSync(file, [JSON.stringify({ at: AT, ev: 'connect.failed', http: 502 }), 'not json', JSON.stringify({ at: AT, ev: 'connected' }), JSON.stringify([1])].join('\n') + '\n')
    const src = new DiagSource({ logFile: file })
    const snap = await src.build('snapshot')
    expect(snap.events.map(e => e.ev)).toEqual(['connect.failed'])
    expect((await new DiagSource({ logFile: join(dir, 'nope.log') }).build('snapshot')).events).toEqual([])
  })
})

describe('上传器：限频、不抛、不阻塞、老母舰 / 全局关闭都停', () => {
  beforeEach(() => void vi.useFakeTimers({ now: Date.parse(AT) }))
  afterEach(() => void vi.useRealTimers())

  const body = (kind: 'snapshot' | 'tail'): DiagBody => ({ pluginVersion: PLUGIN_VERSION, kind, brand: { ok: true }, events: [] })
  const make = (send: (b: DiagBody) => Promise<{ enabled?: boolean } | undefined>, over: { canSend?: () => boolean; minIntervalMs?: number; timeoutMs?: number } = {}) => {
    const logs: Array<Record<string, unknown>> = []
    const calls: DiagBody[] = []
    const up = createDiagUploader({ send: async b => (calls.push(b), send(b)), build: async k => body(k), canSend: over.canSend ?? (() => true), log: e => logs.push(e), minIntervalMs: over.minIntervalMs ?? 600_000, ...(over.timeoutMs ? { timeoutMs: over.timeoutMs } : {}) })
    return { up, logs, calls }
  }
  const flush = () => vi.advanceTimersByTimeAsync(0)

  it('启动传一份 snapshot；10 分钟内再出 warn 不立刻传，攒到 10 分钟后只传一次', async () => {
    const { up, calls, logs } = make(async () => ({ ok: true } as never))
    up.startup()
    await flush()
    expect(calls.map(c => c.kind)).toEqual(['snapshot'])
    for (let i = 0; i < 20; i += 1) up.notify()
    await vi.advanceTimersByTimeAsync(9 * 60_000)
    expect(calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(61_000)
    expect(calls).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(60 * 60_000) // 之后没有新的 warn：不再传
    expect(calls).toHaveLength(2)
    expect(logs.filter(l => l.ev === 'diagnostics.uploaded')).toHaveLength(2)
  })

  it('没有 warn 就不传；传完之后过了 10 分钟再出 warn 马上传', async () => {
    const { up, calls } = make(async () => undefined)
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(calls).toHaveLength(0)
    up.notify()
    await flush()
    expect(calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(601_000)
    up.notify()
    await flush()
    expect(calls).toHaveLength(2)
  })

  it('母舰回 404 / 405（老母舰）：只记一次日志，之后什么都不传（含启动、warn、拉取）', async () => {
    for (const status of [404, 405]) {
      const { up, calls, logs } = make(async () => Promise.reject(new HttpFailure('diagnostics', status, undefined)))
      up.startup()
      await flush()
      up.notify()
      up.pull()
      await vi.advanceTimersByTimeAsync(3_600_000)
      up.startup()
      up.notify()
      await flush()
      expect(calls).toHaveLength(1)
      expect(logs.filter(l => l.ev === 'diagnostics.unsupported')).toHaveLength(1)
      expect(up.state().stopped).toBe('unsupported')
    }
  })

  it('母舰回 enabled:false（后台全局开关关了）：记一次，停到重启', async () => {
    const { up, calls, logs } = make(async () => ({ enabled: false }))
    up.startup()
    await flush()
    up.notify()
    up.pull()
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(calls).toHaveLength(1)
    expect(logs.filter(l => l.ev === 'diagnostics.disabled')).toHaveLength(1)
    expect(up.state().stopped).toBe('disabled')
  })

  it('5xx / 断网 / 超时都不抛、不卡：只记本地日志（不带完整错误信息）；失败后要等满间隔才再试，不重试风暴', async () => {
    const errors: unknown[] = [
      new HttpFailure('diagnostics', 503, 'Service Unavailable https://mothership.example.com'),
      Object.assign(new TypeError('fetch failed https://mothership.example.com?token=abc'), { cause: { code: 'ECONNREFUSED' } }),
      new Promise(() => {}) // 一直不回
    ]
    for (const e of errors) {
      const { up, calls, logs } = make(() => (e instanceof Promise ? e : Promise.reject(e)) as never, { timeoutMs: 5_000 })
      up.startup()
      for (let i = 0; i < 50; i += 1) up.notify() // 同步返回，不 await
      await vi.advanceTimersByTimeAsync(6_000)
      expect(calls).toHaveLength(1)
      const failed = logs.filter(l => l.ev === 'diagnostics.upload-failed')
      expect(failed).toHaveLength(1)
      expect(JSON.stringify(failed)).not.toContain('example.com')
      expect(JSON.stringify(failed)).not.toContain('abc')
      await vi.advanceTimersByTimeAsync(9 * 60_000)
      expect(calls).toHaveLength(1) // 间隔没过完：不重试
      await vi.advanceTimersByTimeAsync(2 * 60_000)
      expect(calls.length).toBe(2) // 间隔过完才再试一次
      up.stop()
    }
  })

  it('不在线 / 没令牌（canSend=false）：先不传、攒着；能传了下一次 startup 就传', async () => {
    let ok = false
    const { up, calls } = make(async () => undefined, { canSend: () => ok })
    up.notify()
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(calls).toHaveLength(0)
    ok = true
    up.startup()
    await flush()
    expect(calls).toHaveLength(1)
  })

  it('拉取（门铃）：传一份 tail，不受 10 分钟限制；连着响只理一次（30 秒内）', async () => {
    const { up, calls } = make(async () => undefined)
    up.startup()
    await flush()
    up.pull()
    await flush()
    up.pull()
    up.pull()
    await flush()
    expect(calls.map(c => c.kind)).toEqual(['snapshot', 'tail'])
    await vi.advanceTimersByTimeAsync(31_000)
    up.pull()
    await flush()
    expect(calls.map(c => c.kind)).toEqual(['snapshot', 'tail', 'tail'])
  })

  it('build 抛错也不抛出来；stop 之后什么都不做', async () => {
    const logs: Array<Record<string, unknown>> = []
    let sent = 0
    const up = createDiagUploader({ send: async () => (sent += 1, undefined), build: async () => Promise.reject(new Error('boom')), canSend: () => true, log: e => logs.push(e), minIntervalMs: 1000 })
    expect(() => up.startup()).not.toThrow()
    await flush()
    expect(logs.some(l => l.ev === 'diagnostics.upload-failed')).toBe(true)
    up.stop()
    up.notify()
    up.pull()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent).toBe(0)
  })
})
