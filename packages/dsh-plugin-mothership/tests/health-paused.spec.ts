import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { writeSecret } from '../src/dsfiles.ts'
import { PLUGIN_VERSION } from '../src/version.ts'
import { BOT, fastSettings, makeEnv, sleep, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})
const phase = (e: Env) => e.binding!.status().phase

describe('健康上报（POST /v1/health）', () => {
  it('版本号和 package.json 一致', () => {
    expect(PLUGIN_VERSION).toBe((JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version)
  })

  it('连上母舰（ready）就上报一次：插件版本、绑定状态、最近一小时唤醒和失败次数；之后按间隔再报', async () => {
    env = await makeEnv({ settings: fastSettings({ health: { intervalMs: 80, dsh: '0.2.1-rc.3', dsBot: '0.4.3' } }) })
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    await waitFor(() => env!.ms.healthReports(BOT.mother).length >= 1, '第一次上报')
    expect(env.ms.healthReports(BOT.mother)[0]).toEqual({ plugin: PLUGIN_VERSION, dsh: '0.2.1-rc.3', dsBot: '0.4.3', binding: 'bound', wakeups1h: 0, failures1h: 0, capability: 'missing', capabilityNote: 'bot 里还没有母舰的工具' }) // 这个测试环境的 bot 没有挂母舰能力
    await waitFor(() => env!.ms.healthReports(BOT.mother).length >= 3, '定时再报')
    const req = env.ms.requests.find(r => r.path === '/v1/health')!
    expect(req.method).toBe('POST')
    expect(req.token).toBe(env.creds.token)
    expect(JSON.stringify(env.ms.healthReports(BOT.mother))).not.toContain(env.creds.token)
  })

  it('唤醒次数和失败次数是最近一小时发生的真实数字', async () => {
    env = await makeEnv({ settings: fastSettings({ health: { intervalMs: 60, dsh: '', dsBot: '' } }) })
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    env.ms.ring(BOT.mother, { id: 'm1', kind: 'ask' })
    env.ms.ring(BOT.mother, { id: 'm2', kind: 'answer' })
    await waitFor(() => env!.ds.sent.length === 2, '两次唤醒')
    await waitFor(() => env!.ms.healthReports(BOT.mother).some(r => r.wakeups1h === 2), '上报里是 2 次唤醒')
    const last = env.ms.healthReports(BOT.mother).at(-1)!
    expect(last.failures1h).toBe(0)
  })

  it('本机 DS Bot 连不上：绑定状态报 error（唤醒会失败），不影响上报本身', async () => {
    env = await makeEnv({ settings: fastSettings({ health: { intervalMs: 60, dsh: '', dsBot: '' } }) })
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    await waitFor(() => env!.ms.healthReports(BOT.mother).length >= 1, '先正常上报')
    await env.ds.close()
    await waitFor(() => env!.ms.healthReports(BOT.mother).some(r => r.binding === 'error'), '报 error')
  })

  it('老母舰没有 /v1/health（404）：只记一次日志，不再上报，其它工作照常', async () => {
    env = await makeEnv({ settings: fastSettings({ health: { intervalMs: 40, dsh: '', dsBot: '' } }) })
    env.ms.failNext('/v1/health', 404, 100)
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    await waitFor(() => env!.logs.some(l => l.ev === 'health.unsupported'), '记下不支持')
    const n = env.ms.requests.filter(r => r.path === '/v1/health').length
    await sleep(200)
    expect(env.ms.requests.filter(r => r.path === '/v1/health').length).toBe(n)
    expect(phase(env)).toBe('online')
  })

  it('上报时令牌被吊销（401）：绑定停止，和别的接口一样', async () => {
    env = await makeEnv({ settings: fastSettings({ health: { intervalMs: 40, dsh: '', dsBot: '' } }) })
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    await waitFor(() => env!.ms.healthReports(BOT.mother).length >= 1, '先上报')
    env.ms.revokeBot(BOT.mother)
    await waitFor(() => phase(env!) === 'revoked', '吊销')
  })
})

describe('紧急停止：paused / resumed', () => {
  it('paused 之后不再唤醒（门铃被忽略），状态里能看到 paused；resumed 后恢复', async () => {
    env = await makeEnv()
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    env.ms.emit(BOT.mother, 'paused', { scope: 'owner', reason: '休假' })
    await waitFor(() => env!.binding!.status().paused === true, '进入暂停')
    env.ms.ring(BOT.mother, { id: 'p1', kind: 'ask' })
    env.ms.ring(BOT.mother, { id: 'p2', kind: 'notify' })
    await sleep(200)
    expect(env.ds.sent.map(s => s.mode)).toEqual(['chat']) // 只有一句「管理员暂停了」的本机提示，没有因消息而起的唤醒
    expect(env.ds.sent[0]!.text).toMatch(/^⏸ 管理员暂停了本 bot 和团队的通信（休假）/)
    expect(env.logs.filter(l => l.ev === 'bell.ignored' && l.why === 'paused')).toHaveLength(2)
    env.ds.sent.length = 0

    env.ms.emit(BOT.mother, 'resumed', {})
    await waitFor(() => env!.binding!.status().paused !== true, '恢复')
    // 母舰恢复后会把攒下的消息重新响铃：同一个消息 id 这次能唤醒（暂停期间没有被记成已唤醒）
    env.ms.ring(BOT.mother, { id: 'p1', kind: 'ask' })
    await waitFor(() => env!.ds.sent.some(x => x.mode === 'task'), '恢复后唤醒')
    expect(env.ds.sent.find(x => x.mode === 'task')).toBeDefined()
  })

  it('暂停时已经排队、还没唤醒的会被清掉（不会在暂停期间被唤醒）', async () => {
    env = await makeEnv({ settings: fastSettings({ wake: { coalesceMs: 300 } }) })
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    env.ms.ring(BOT.mother, { id: 'q1', kind: 'ask' })
    await waitFor(() => env!.logs.some(l => l.ev === 'bell' && l.id === 'q1'), '已入队')
    env.ms.emit(BOT.mother, 'paused', { scope: 'global', reason: '全停' })
    await sleep(500)
    expect(env.ds.sent.filter(s => s.mode === 'task')).toHaveLength(0)
  })

  it('断线重连：暂停状态由母舰连上后重新告知（先 paused 再说别的）；重连前的暂停标记不带过去', async () => {
    env = await makeEnv()
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    env.ms.emit(BOT.mother, 'paused', { scope: 'bot', reason: 'x' })
    await waitFor(() => env!.binding!.status().paused === true, '暂停')
    env.ms.dropPush(BOT.mother)
    await waitFor(() => env!.binding!.status().paused !== true && phase(env!) !== 'online', '断线后清掉本地标记')
    await waitFor(() => phase(env!) === 'online', '重连')
    env.ms.emit(BOT.mother, 'paused', { scope: 'bot', reason: 'x' }) // 母舰重连后重新告知
    await waitFor(() => env!.binding!.status().paused === true, '再次暂停')
  })
})

describe('健康上报：bot 的母舰工具状态（capability）', () => {
  let env2: Env | undefined
  afterEach(async () => {
    await env2?.close()
    env2 = undefined
  })

  const report = async (e: Env) => {
    e.start({ settings: fastSettings({ health: { intervalMs: 3_600_000, dsh: '', dsBot: '' } }) })
    await waitFor(() => e.ms.healthReports(BOT.mother).length >= 1, '第一次上报')
    return e.ms.healthReports(BOT.mother)[0]!
  }
  const mountCapability = (e: Env, over: { url?: string; secret?: string } = {}) => {
    const path = join(e.dsHome, 'state.json')
    const state = JSON.parse(readFileSync(path, 'utf8'))
    state.capabilities = { items: { mothership: { name: 'mothership', kind: 'mcp', transport: 'streamable-http', url: over.url ?? `${e.ms.url}/mcp`, headers: { Authorization: `Bearer \${DSH_SECRET_${over.secret ?? BOT.secret}}` } } } }
    state.bots[BOT.localId].capabilities = ['mothership']
    writeFileSync(path, JSON.stringify(state))
  }

  it('没有能力：missing + 原因；等重开 App（有待挂能力）：pending-restart；挂好且令牌在 Secrets 里：ready（不带原因）', async () => {
    env2 = await makeEnv()
    expect(await report(env2)).toMatchObject({ capability: 'missing', capabilityNote: 'bot 里还没有母舰的工具' })
    await env2.close()

    env2 = await makeEnv()
    env2.store.savePending({ version: 1, botId: BOT.localId, name: 'mothership', url: `${env2.ms.url}/mcp`, secretName: BOT.secret, at: new Date().toISOString() })
    const pending = await report(env2)
    expect(pending.capability).toBe('pending-restart')
    expect(pending).not.toHaveProperty('capabilityNote')
    await env2.close()

    env2 = await makeEnv()
    mountCapability(env2)
    writeSecret(env2.dsHome, { name: BOT.secret, value: env2.creds.token, botId: BOT.localId, purpose: 'test' })
    const ready = await report(env2)
    expect(ready.capability).toBe('ready')
    expect(ready).not.toHaveProperty('capabilityNote')
  })

  it('出错：能力地址不对 / 令牌不在 Secrets 里 / 和接入时拿到的不一致：error + 一句原因（不含令牌）', async () => {
    env2 = await makeEnv()
    mountCapability(env2, { url: 'http://wrong.example/mcp' })
    expect(await report(env2)).toMatchObject({ capability: 'error', capabilityNote: expect.stringContaining('地址或令牌引用不对') })
    await env2.close()

    env2 = await makeEnv()
    mountCapability(env2)
    rmSync(join(env2.dsHome, 'secrets.json'), { force: true })
    // 绑定启动时会自愈：先把令牌镜像进 Secrets——所以这里直接测函数
    const { capabilityHealth } = await import('../src/dsfiles.ts')
    expect(capabilityHealth({ home: env2.dsHome, botId: BOT.localId, name: 'mothership', url: `${env2.ms.url}/mcp`, secretName: BOT.secret, token: env2.creds.token, pending: false })).toMatchObject({ state: 'error', note: expect.stringContaining('保险箱') })
    writeSecret(env2.dsHome, { name: BOT.secret, value: 'another-token', botId: BOT.localId, purpose: 'test' })
    const h = capabilityHealth({ home: env2.dsHome, botId: BOT.localId, name: 'mothership', url: `${env2.ms.url}/mcp`, secretName: BOT.secret, token: env2.creds.token, pending: false })
    expect(h).toMatchObject({ state: 'error', note: expect.stringContaining('不一致') })
    expect(JSON.stringify(h)).not.toContain('another-token')
    expect(capabilityHealth({ home: join(env2.dsHome, 'nowhere'), botId: BOT.localId, name: 'mothership', url: 'x', secretName: BOT.secret, pending: false })).toBeUndefined() // 读不了 state.json：不乱报
  })
})
