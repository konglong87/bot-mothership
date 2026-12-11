import { afterEach, describe, expect, it, vi } from 'vitest'
import { provisionApiToken } from '../src/apitoken.ts'
import { createApprovalWatcher } from '../src/approval.ts'
import { startAutoJoin } from '../src/auto-join.ts'
import { parseConfig } from '../src/config.ts'
import { createConnector } from '../src/connect.ts'
import type { Connector } from '../src/connect.ts'
import { BOT, makeEnv, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

const MAIN = { id: 'bot-main', name: '主助手', role: '我的主 bot', isMain: true }
const DEV = { id: 'bot-dev', name: '开发助手', role: '写代码' }
const LINK = (ms: string) => `${ms}/join/msi_review00000001`

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

/** DS Bot 里有三个 bot（审核员、主助手、开发助手）；审核员已经接入（爱丽丝的 review-alice），另外两个是「新 bot」。母舰默认支持 auto-join。 */
async function setup(o: { features?: string[] } = {}) {
  const e = await makeEnv({ login: false, extraBots: [MAIN, DEV] })
  env = e
  e.ms.addInvite('msi_review00000001', { botId: 'review-alice', owner: 'alice', ownerName: '爱丽丝', role: 'dev' })
  e.ms.setPublicInfo({ name: '测试母舰', roles: [], applyEnabled: true, features: o.features ?? ['auto-join'] })
  const cfg = parseConfig({ stateDir: e.stateDir, dsBot: { home: e.dsHome, apiUrl: e.ds.url }, logFile: false }, {})
  provisionApiToken({ dsHome: e.dsHome, stateDir: e.stateDir, dsBotVersion: '0.4.3', store: e.store, log: () => {} })
  const kick = vi.fn()
  const connector: Connector = createConnector({ cfg, store: e.store, log: x => e.logs.push(x), reload: () => {}, kickApproval: kick, runtimeStatus: () => [], dsBotVersion: () => '0.4.3', machine: () => 'mac', versions: () => ({ plugin: '0', dsh: null, dsBot: null }), preset: {} })
  const first = await connector.connect({ invite: LINK(e.ms.url), botId: BOT.localId })
  expect(first.ok).toBe(true)
  return { e, connector, kick }
}

const applies = (e: Env) => e.ms.deviceStarts.filter(d => d.mode === 'apply')

describe('新 bot 自动接入：发起申请', () => {
  it('有还没接入的新 bot：用已接入的 bot 的令牌（sponsorToken）和它主人的名字替同一个人申请；不带角色；一次只发一个', async () => {
    const { e, connector, kick } = await setup()
    expect(await connector.autoJoin()).toBe('applied')
    expect(applies(e)).toHaveLength(1)
    const req = applies(e)[0]!
    expect(req).toMatchObject({ mode: 'apply', sponsorToken: e.store.loadCredentials(BOT.localId)!.token, applicant: { personName: '爱丽丝' }, localBotId: 'bot-main' }) // 主 bot 先
    expect(req.profile).not.toHaveProperty('role')
    expect(e.store.loadApproval()).toMatchObject({ kind: 'apply', status: 'waiting', localBotId: 'bot-main' })
    expect(kick).toHaveBeenCalled()
    // 一次只处理一个：上一个还在等，不再发新的
    expect(await connector.autoJoin()).toBe('busy')
    expect(applies(e)).toHaveLength(1)
    // 日志里没有令牌
    expect(JSON.stringify(e.logs)).not.toContain(req.sponsorToken as string)
  })

  it('母舰批准后走现有流程：收令牌、写 Secrets、记待办能力（提示重开 App）；然后轮到下一个新 bot', async () => {
    const { e, connector } = await setup()
    e.ms.setAutoApprove(true)
    const watcher = createApprovalWatcher({ store: e.store, log: x => e.logs.push(x), complete: (a, r) => connector.completeApproval(a, r), minIntervalMs: 10 })
    expect(await connector.autoJoin()).toBe('applied')
    watcher.kick()
    await waitFor(() => !e.store.loadApproval(), '自动批准收尾')
    await watcher.stop()
    expect(e.store.loadCredentials('bot-main')).toMatchObject({ motherBotId: expect.stringMatching(/^alice-bot/), owner: 'alice' })
    expect(e.store.loadPending('bot-main')).toBeDefined() // 能力记成待办，重开 App 时挂上
    expect(connector.status().bindings.map(b => b.localBotId).sort()).toEqual([BOT.localId, 'bot-main'].sort())
    expect(await connector.autoJoin()).toBe('applied') // 开发助手
    expect(applies(e).map(d => d.localBotId)).toEqual(['bot-main', 'bot-dev'])
    expect(await connector.autoJoin()).toBe('busy')
  })

  it('成员标了「不接入」的 bot 不申请；取消标记后才申请；没有别的可接入时 none', async () => {
    const { e, connector } = await setup()
    expect(connector.setAutoJoin({ botId: 'bot-main', enabled: false })).toMatchObject({ ok: true })
    expect(connector.setAutoJoin({ botId: 'bot-dev', enabled: false })).toMatchObject({ ok: true })
    expect(connector.status().bots.filter(b => b.noJoin).map(b => b.id).sort()).toEqual(['bot-dev', 'bot-main'])
    expect(await connector.autoJoin()).toBe('none')
    expect(applies(e)).toHaveLength(0)
    connector.setAutoJoin({ botId: 'bot-dev', enabled: true })
    expect(connector.status().bots.find(b => b.id === 'bot-dev')!.noJoin).toBeUndefined()
    expect(await connector.autoJoin()).toBe('applied')
    expect(applies(e)[0]).toMatchObject({ localBotId: 'bot-dev' })
    // 开关记在插件本地，重新创建 store 也在
    expect(e.store.loadAutoJoin().optOut).toEqual(['bot-main'])
  })

  it('开关的输入要合法：没有的 bot、不是布尔值都拒绝', async () => {
    const { connector } = await setup()
    expect(connector.setAutoJoin({ botId: 'nope', enabled: false }).ok).toBe(false)
    expect(connector.setAutoJoin({ botId: 'bot-main', enabled: 'no' }).ok).toBe(false)
    expect(connector.setAutoJoin({ enabled: false }).ok).toBe(false)
  })

  it('母舰没有这个功能（features 里没有 auto-join，或老母舰没有 features）：不发申请，免得老母舰把它当普通申请打扰管理员', async () => {
    const { e, connector } = await setup({ features: [] })
    expect(await connector.autoJoin()).toBe('unsupported')
    e.ms.setPublicInfo({ roles: [], applyEnabled: true }) // 老母舰：没有 features
    expect(await connector.autoJoin()).toBe('unsupported')
    e.ms.setPublicInfo(undefined) // 取不到
    expect(await connector.autoJoin()).toBe('unsupported')
    expect(applies(e)).toHaveLength(0)
  })

  it('还没有接入任何 bot（没人能作保）：不申请', async () => {
    const e = await makeEnv({ login: false, extraBots: [MAIN] })
    env = e
    e.ms.setPublicInfo({ roles: [], applyEnabled: true, features: ['auto-join'] })
    const cfg = parseConfig({ stateDir: e.stateDir, dsBot: { home: e.dsHome, apiUrl: e.ds.url }, logFile: false }, {})
    const connector = createConnector({ cfg, store: e.store, log: () => {}, reload: () => {}, runtimeStatus: () => [], dsBotVersion: () => '0.4.3', machine: () => 'mac', versions: () => ({ plugin: '0', dsh: null, dsBot: null }), preset: {} })
    expect(await connector.autoJoin()).toBe('no-sponsor')
    expect(e.ms.deviceStarts).toHaveLength(0)
  })

  it('被拒绝后不会自动重试同一个 bot（每个 bot 只自动申请一次）；失败（比如 429）不算一次，下次再试', async () => {
    const { e, connector } = await setup()
    e.ms.failDeviceStart(429, 'rate_limited')
    expect(await connector.autoJoin()).toBe('failed')
    expect(e.store.loadAutoJoin().attempted).toEqual([])
    e.ms.failDeviceStart(undefined)
    expect(await connector.autoJoin()).toBe('applied')
    e.ms.denyDevice(e.ms.pendingDevices()[0]!.userCode, '先不加')
    const watcher = createApprovalWatcher({ store: e.store, log: () => {}, complete: () => {}, minIntervalMs: 10 })
    watcher.kick()
    await waitFor(() => e.store.loadApproval()?.status === 'denied', '拒绝结果')
    await watcher.stop()
    expect(await connector.autoJoin()).toBe('busy') // 结果还没处理，先不动
    connector.cancel() // 成员看过结果，点「重新申请」
    expect(await connector.autoJoin()).toBe('applied') // 下一个 bot，不是被拒绝的主助手
    expect(applies(e).map(d => d.localBotId)).toEqual(['bot-main', 'bot-main', 'bot-dev']) // 第一个是被 429 拦下的那次
    e.ms.denyDevice(e.ms.pendingDevices().at(-1)!.userCode)
    connector.cancel()
    expect(await connector.autoJoin()).toBe('none')
  })
})

describe('挑发起人（复核补的）', () => {
  it('只挑母舰地址和现在一样、而且没过期的令牌；都不合格就当没有发起人', async () => {
    const { e, connector } = await setup()
    const cred = e.store.loadCredentials(BOT.localId)!
    e.store.saveCredentials({ ...cred, expiresAt: new Date(Date.now() - 1000).toISOString() })
    expect(await connector.autoJoin()).toBe('no-sponsor')
    e.store.saveCredentials({ ...cred, mothershipUrl: 'https://other.example.com' })
    expect(await connector.autoJoin()).toBe('no-sponsor')
    e.store.saveCredentials({ ...cred, expiresAt: new Date(Date.now() + 86_400_000).toISOString() })
    expect(await connector.autoJoin()).toBe('applied')
    expect(applies(e)[0]).toMatchObject({ sponsorToken: cred.token })
  })
})

describe('startAutoJoin：定时器', () => {
  it('隔一段时间调一次；上一次没跑完不重叠；出错只记日志不崩；停了就不调', async () => {
    let calls = 0
    let release: (() => void) | undefined
    const logs: Array<Record<string, unknown>> = []
    const connector = {
      autoJoin: vi.fn(async () => {
        calls += 1
        if (calls === 1) await new Promise<void>(r => (release = r))
        if (calls === 2) throw new Error('boom')
        return 'none' as const
      })
    }
    const timer = startAutoJoin({ connector, log: x => logs.push(x), intervalMs: 10 })
    await waitFor(() => calls === 1, '第一次')
    await new Promise(r => setTimeout(r, 50))
    expect(calls).toBe(1) // 还没跑完，不重叠
    release!()
    await waitFor(() => logs.some(l => l.ev === 'auto-join.error'), '出错记日志')
    expect(logs.find(l => l.ev === 'auto-join.error')).toMatchObject({ error: 'boom' })
    await waitFor(() => calls >= 3, '出错后照常继续')
    timer.stop()
    const n = calls
    await new Promise(r => setTimeout(r, 50))
    expect(calls).toBe(n)
  })
})
