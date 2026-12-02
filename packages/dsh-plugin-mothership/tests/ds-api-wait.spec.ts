import { afterEach, describe, expect, it } from 'vitest'
import { DsBotClient } from '../src/dsbot.ts'
import { BOT, fastSettings, makeEnv, sleep, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

/** 一个「还没起来」的 DS Bot 本机 API：up() 之前所有请求都像连不上（fetch failed），之后转给真的假 DS Bot。 */
function lateDsBot(e: Env) {
  const state = { up: false, calls: 0 }
  const flaky: typeof fetch = async (input, init) => {
    state.calls += 1
    if (!state.up) throw new TypeError('fetch failed')
    return fetch(input, init)
  }
  return { state, client: new DsBotClient({ apiUrl: e.ds.url, apiToken: () => e.ds.token, fetch: flaky }) }
}

const FAILURES = /job\.failed|mirror\.deferred|wake\.gave-up|connect\.check-failed/

describe('启动时 DS Bot 本机 API 还没起来（重开 App 时插件先起）', () => {
  it('等它起来：等待期间不记失败、不报 error；起来之后记忆同步补跑一次、健康报 bound、Secret 镜像写好', async () => {
    env = await makeEnv({ settings: fastSettings({ health: { intervalMs: 3_600_000, settleMs: 3_600_000 }, dsApi: { retryInitialMs: 20, retryMaxMs: 40, waitMs: 5000 } }) })
    const late = lateDsBot(env)
    env.ms.setLeaseHolder(BOT.mother, 'inst-test')
    env.ds.humanWrite({ scope: `bot:${BOT.localId}`, op: 'add', text: '重开前写的一条记忆' })
    env.start({ dsBot: late.client })
    await waitFor(() => env!.binding!.status().phase === 'online', '连上母舰')
    await sleep(300) // 母舰已连上，但 DS Bot 本机 API 还没起来
    expect(late.state.calls).toBeGreaterThan(2) // 在退避重试
    expect(env.logs.filter(l => FAILURES.test(String(l.ev)))).toEqual([])
    expect(env.ms.healthReports(BOT.mother)).toEqual([]) // 等待期间没有报 error
    expect(env.ms.journal(BOT.mother)).toHaveLength(0)
    expect(env.binding!.status().lastError).toBeUndefined()
    expect(env.logs.filter(l => l.ev === 'ds-api.waiting')).toHaveLength(1) // 只说一次

    late.state.up = true // DS Bot 本机 API 起来了
    await waitFor(() => env!.ms.healthReports(BOT.mother).length >= 1, '健康上报')
    expect(env.ms.healthReports(BOT.mother)[0]).toMatchObject({ binding: 'bound' })
    await waitFor(() => env!.ms.journal(BOT.mother).length === 1, '记忆同步补跑了一次')
    expect(env.logs.some(l => l.ev === 'ds-api.ready')).toBe(true)
    expect(env.logs.filter(l => FAILURES.test(String(l.ev)))).toEqual([])
    await waitFor(() => env!.logs.some(l => l.ev === 'mirror.written'), 'Secret 镜像写好')
  })

  it('之后的定时同步照常进行（不再等、不卡）', async () => {
    env = await makeEnv({ settings: fastSettings({ memory: { intervalMs: 80 }, health: { intervalMs: 3_600_000, settleMs: 3_600_000 } }) })
    const late = lateDsBot(env)
    env.ms.setLeaseHolder(BOT.mother, 'inst-test')
    env.start({ dsBot: late.client })
    await waitFor(() => env!.binding!.status().phase === 'online', '连上母舰')
    late.state.up = true
    await waitFor(() => env!.logs.some(l => l.ev === 'mirror.written'), 'API 可用了')
    env.ds.humanWrite({ scope: `bot:${BOT.localId}`, op: 'add', text: '之后写的' })
    await waitFor(() => env!.ms.journal(BOT.mother).length === 1, '定时同步推了新行')
    env.ds.humanWrite({ scope: `bot:${BOT.localId}`, op: 'add', text: '又一条' })
    await waitFor(() => env!.ms.journal(BOT.mother).length === 2, '下一个周期也推了')
  })

  it('等满了还连不上：才按真的出错处理——任务失败记日志、健康报 error；60 秒内不再每个周期都卡', async () => {
    env = await makeEnv({ settings: fastSettings({ health: { intervalMs: 3_600_000, settleMs: 3_600_000 }, dsApi: { retryInitialMs: 10, retryMaxMs: 20, waitMs: 150 } }) })
    const late = lateDsBot(env) // 一直不起来
    env.start({ dsBot: late.client })
    await waitFor(() => env!.logs.some(l => l.ev === 'ds-api.unavailable'), '等满了')
    expect(env.logs.find(l => l.ev === 'ds-api.unavailable')!.hint).toContain('设置 → Connect → API')
    await waitFor(() => env!.ms.healthReports(BOT.mother).length >= 1, '健康上报')
    expect(env.ms.healthReports(BOT.mother)[0]).toMatchObject({ binding: 'error' })
    await waitFor(() => env!.logs.some(l => l.ev === 'job.failed'), '任务按真的失败记录')
  })

  it('令牌不对（401）不是「还没起来」：不等，照常报错', async () => {
    env = await makeEnv({ settings: fastSettings({ health: { intervalMs: 3_600_000, settleMs: 3_600_000 }, dsApi: { retryInitialMs: 10, retryMaxMs: 20, waitMs: 60_000 } }) })
    const bad = new DsBotClient({ apiUrl: env.ds.url, apiToken: () => 'wrong-token' })
    expect(await bad.reachable()).toBe('unauthorized')
    env.start({ dsBot: bad })
    await waitFor(() => env!.ms.healthReports(BOT.mother).length >= 1, '健康上报（没有等 60 秒）', 3000)
    expect(env.logs.some(l => l.ev === 'ds-api.waiting')).toBe(false)
  })
})

describe('DsBotClient.reachable', () => {
  it('up / unauthorized / down', async () => {
    env = await makeEnv({ login: false })
    expect(await new DsBotClient({ apiUrl: env.ds.url, apiToken: () => env!.ds.token }).reachable()).toBe('up')
    expect(await new DsBotClient({ apiUrl: env.ds.url, apiToken: () => 'x' }).reachable()).toBe('unauthorized')
    expect(await new DsBotClient({ apiUrl: 'http://127.0.0.1:1', apiToken: () => 'x' }).reachable()).toBe('down')
  })
})
