import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { provisionApiToken } from '../src/apitoken.ts'
import { parseConfig } from '../src/config.ts'
import { applyPendingCapability, cleanupDisconnect, createConnector, reconcileAtStart, uniqueCapability } from '../src/connect.ts'
import type { Connector } from '../src/connect.ts'
import { defaultSecretName, hasCapability, readSecretValue } from '../src/dsfiles.ts'
import { effectiveConfig } from '../src/index.ts'
import { BOT, makeEnv } from './helpers.ts'
import type { Env } from './helpers.ts'

/**
 * 一个 DS Bot 里接入多个 bot：每个 bot 一条 connections/<bot>.json，能力名（第一个 mothership，之后 ms-<母舰 bot id>）和令牌的 Secret 名都不撞；
 * 页面和命令行 login 共用这个存储，配置文件里的 bindings 照旧支持、和它合并。
 */
const LINK = (ms: string, code: string) => `${ms}/join/${code}`
const MAIN = { id: 'bot-main', name: '主助手', role: '我的主 bot', isMain: true }
const DEV = { id: 'bot-dev', name: '开发助手', role: '写代码' }

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

/** DS Bot 里有三个 bot：审核员（bot-1，env 自带）、主助手、开发助手。 */
async function setup(config: (e: Env) => Record<string, unknown> = () => ({})) {
  const e = await makeEnv({ login: false, extraBots: [MAIN, DEV] })
  env = e
  e.ms.addInvite('msi_review00000001', { botId: 'review-alice', owner: 'alice', ownerName: '爱丽丝', role: 'review' })
  e.ms.addInvite('msi_dev0000000001', { botId: 'dev-alice', owner: 'alice', ownerName: '爱丽丝', role: 'dev' })
  e.ms.addInvite('msi_main000000001', { botId: 'main-alice', owner: 'alice', ownerName: '爱丽丝', role: 'product' })
  const cfg = parseConfig({ stateDir: e.stateDir, dsBot: { home: e.dsHome, apiUrl: e.ds.url }, logFile: false, ...config(e) }, {})
  provisionApiToken({ dsHome: e.dsHome, stateDir: e.stateDir, dsBotVersion: '0.4.3', store: e.store, log: () => {} })
  const reload = vi.fn()
  const mk = (): Connector => createConnector({ cfg, store: e.store, log: x => e.logs.push(x), reload, kickApproval: () => {}, runtimeStatus: () => [], dsBotVersion: () => '0.4.3', machine: () => 'mac', versions: () => ({ plugin: '0', dsh: null, dsBot: null }), preset: {} })
  return { e, cfg, connector: mk(), reload }
}

const connect = (c: Connector, e: Env, code: string, botId: string) => c.connect({ invite: LINK(e.ms.url, code), botId })

describe('uniqueCapability：能力名一个 DS Bot 里不重复', () => {
  it('第一个 mothership；之后 ms-<母舰 bot id>（只留 [A-Za-z0-9_-]，最长 32）；撞了加 -2、-3', () => {
    expect(uniqueCapability('review-alice', [])).toBe('mothership')
    expect(uniqueCapability('dev-alice', ['mothership'])).toBe('ms-dev-alice')
    expect(uniqueCapability('dev alice.v2', ['mothership'])).toBe('ms-dev-alice-v2')
    const long = uniqueCapability('x'.repeat(60), ['mothership'])
    expect(long).toHaveLength(32)
    expect(long).toMatch(/^[A-Za-z0-9_-]{1,32}$/)
    expect(uniqueCapability('dev-alice', ['mothership', 'ms-dev-alice'])).toBe('ms-dev-alice-2')
    expect(uniqueCapability('dev-alice', ['mothership', 'ms-dev-alice', 'ms-dev-alice-2'])).toBe('ms-dev-alice-3')
    expect(uniqueCapability('y'.repeat(60), ['mothership', uniqueCapability('y'.repeat(60), ['mothership'])])).toHaveLength(32)
  })
})

describe('页面里接入第二个 bot', () => {
  it('两个 bot：能力名、Secret 名、凭据、待办都分开；接入第二个不碰第一个；状态列出两个，还有没接入的 bot 就能再加', async () => {
    const { e, connector, reload } = await setup()
    expect(connector.status()).toMatchObject({ mode: 'pending', canAdd: false })
    const first = await connect(connector, e, 'msi_review00000001', BOT.localId)
    expect(first.ok).toBe(true)
    const conn1 = e.store.loadConnection(BOT.localId)!
    const cred1 = e.store.loadCredentials(BOT.localId)!
    expect(conn1).toMatchObject({ localBotId: BOT.localId, motherBotId: 'review-alice', capability: 'mothership', tokenSecret: defaultSecretName('review-alice') })
    expect(connector.status()).toMatchObject({ mode: 'connected', canAdd: true, bindings: [{ source: 'page', localBotId: BOT.localId }], defaultBotId: expect.not.stringMatching(new RegExp(`^${BOT.localId}$`)) })
    expect(connector.status().bots.find(b => b.id === BOT.localId)).toMatchObject({ bound: true })

    const second = await connect(connector, e, 'msi_dev0000000001', 'bot-dev')
    expect(second.ok).toBe(true)
    const conn2 = e.store.loadConnection('bot-dev')!
    expect(conn2).toMatchObject({ motherBotId: 'dev-alice', capability: 'ms-dev-alice', tokenSecret: defaultSecretName('dev-alice') })
    expect(conn2.tokenSecret).not.toBe(conn1.tokenSecret)
    expect(conn2.capability).not.toBe(conn1.capability)
    // 第一个原封不动
    expect(e.store.loadConnection(BOT.localId)).toEqual(conn1)
    expect(e.store.loadCredentials(BOT.localId)).toEqual(cred1)
    expect(e.store.loadPending(BOT.localId)).toMatchObject({ name: 'mothership', secretName: conn1.tokenSecret })
    expect(e.store.loadPending('bot-dev')).toMatchObject({ name: 'ms-dev-alice', secretName: conn2.tokenSecret })
    // 两个令牌各存各的 Secret
    expect(readSecretValue(e.dsHome, conn1.tokenSecret)).toBe(cred1.token)
    expect(readSecretValue(e.dsHome, conn2.tokenSecret)).toBe(e.store.loadCredentials('bot-dev')!.token)
    expect(readSecretValue(e.dsHome, conn1.tokenSecret)).not.toBe(readSecretValue(e.dsHome, conn2.tokenSecret))
    const st = connector.status()
    expect(st.bindings.map(b => [b.localBotId, b.motherBotId, b.source])).toEqual([[BOT.localId, 'review-alice', 'page'], ['bot-dev', 'dev-alice', 'page']])
    expect(st.canAdd).toBe(true) // 主助手还没接入
    expect(reload).toHaveBeenCalledTimes(2)
    // 第三个，bot 都接完了就不能再加
    expect((await connect(connector, e, 'msi_main000000001', 'bot-main')).ok).toBe(true)
    expect(connector.status()).toMatchObject({ canAdd: false })
    expect(new Set(e.store.listConnections().map(c => c.capability)).size).toBe(3)
    expect((await connector.apply({ personName: '张三', botId: 'bot-main' })).message).toContain('已经接入')
  })

  it('重启（DS Bot 还没读文件）：两个 bot 的能力一起补上，名字不同；运行时两个绑定都连上母舰', async () => {
    const { e, cfg, connector } = await setup()
    await connect(connector, e, 'msi_review00000001', BOT.localId)
    await connect(connector, e, 'msi_dev0000000001', 'bot-dev')
    expect(applyPendingCapability({ store: e.store, dsHome: e.dsHome, log: () => {} })).toBe('done')
    expect(hasCapability(e.dsHome, BOT.localId, 'mothership')).toBe(true)
    expect(hasCapability(e.dsHome, 'bot-dev', 'ms-dev-alice')).toBe(true)
    expect(hasCapability(e.dsHome, BOT.localId, 'ms-dev-alice')).toBe(false) // 各挂各的
    expect(hasCapability(e.dsHome, 'bot-dev', 'mothership')).toBe(false)
    expect(e.store.listPendings()).toEqual([])
    const eff = effectiveConfig(cfg, e.store)!
    expect(eff.bindings.map(b => [b.localBotId, b.capability, b.tokenSecret])).toEqual([[BOT.localId, 'mothership', defaultSecretName('review-alice')], ['bot-dev', 'ms-dev-alice', defaultSecretName('dev-alice')]])
    expect(eff.mothershipUrl).toBe(e.ms.url)
    expect(eff.teamBinding).toBe(BOT.localId)
  })

  it('断开其中一个：只清它的能力和 Secret，另一个照旧；本机 API 令牌等最后一个断开才清', async () => {
    const { e, cfg, connector, reload } = await setup()
    await connect(connector, e, 'msi_review00000001', BOT.localId)
    await connect(connector, e, 'msi_dev0000000001', 'bot-dev')
    applyPendingCapability({ store: e.store, dsHome: e.dsHome, log: () => {} })
    const tokenFile = join(e.stateDir, 'ds-bot-api.token')
    expect(connector.disconnect().message).toContain('指定') // 有两个，不说是哪个不行
    expect(connector.disconnect({ botId: 'bot-dev' }).ok).toBe(true)
    expect(reload).toHaveBeenCalledTimes(3)
    expect(connector.status().bindings.map(b => b.localBotId)).toEqual([BOT.localId])
    expect(cleanupDisconnect({ cfg, store: e.store, log: () => {} })).toBe('done')
    expect(hasCapability(e.dsHome, 'bot-dev', 'ms-dev-alice')).toBe(false)
    expect(readSecretValue(e.dsHome, defaultSecretName('dev-alice'))).toBeUndefined()
    expect(hasCapability(e.dsHome, BOT.localId, 'mothership')).toBe(true)
    expect(readSecretValue(e.dsHome, defaultSecretName('review-alice'))).toBe(e.store.loadCredentials(BOT.localId)!.token)
    expect(e.store.loadCredentials('bot-dev')).toBeUndefined()
    expect(existsSync(tokenFile)).toBe(true) // 还有一个在用
    // 最后一个也断开
    expect(connector.disconnect().ok).toBe(true) // 只剩一个，不用指定
    cleanupDisconnect({ cfg, store: e.store, log: () => {} })
    expect(hasCapability(e.dsHome, BOT.localId, 'mothership')).toBe(false)
    expect(existsSync(tokenFile)).toBe(false)
    expect(e.store.listConnections()).toEqual([])
  })

  it('只能接入同一个母舰；有申请在等管理员时先别接入下一个', async () => {
    const { e, connector } = await setup()
    await connect(connector, e, 'msi_review00000001', BOT.localId)
    const other = await connector.connect({ invite: LINK('http://127.0.0.1:9', 'msi_other00000001'), botId: 'bot-dev' })
    expect(other.message).toContain('只能接入同一个母舰')
    e.store.saveApproval({ version: 1, kind: 'apply', mothershipUrl: e.ms.url, deviceCode: 'dc', interval: 2, expiresAt: Date.now() + 60_000, submittedAt: new Date().toISOString(), localBotId: 'bot-dev', localBotName: '开发助手', status: 'waiting' })
    expect(connector.status()).toMatchObject({ mode: 'connected', canAdd: false, approval: { state: 'waiting' } })
    expect((await connect(connector, e, 'msi_dev0000000001', 'bot-dev')).message).toContain('等管理员审核')
    expect((await connector.apply({ personName: '张三', botId: 'bot-dev' })).message).toContain('等管理员审核')
  })

  it('审核通过的接入（申请加入 / 要审核的邀请）也走同样的收尾：第二个 bot 用 ms-<母舰 bot id>', async () => {
    const { e, connector } = await setup()
    await connect(connector, e, 'msi_review00000001', BOT.localId)
    connector.completeApproval({ version: 1, kind: 'apply', mothershipUrl: e.ms.url, deviceCode: 'dc', interval: 2, expiresAt: Date.now() + 60_000, submittedAt: new Date().toISOString(), localBotId: 'bot-dev', localBotName: '开发助手', status: 'delivered' }, { token: 'mst_fake_dev_token_0001', botId: 'dev-bob', owner: 'bob', role: 'dev', trust: 'local', expiresAt: null })
    expect(e.store.loadConnection('bot-dev')).toMatchObject({ motherBotId: 'dev-bob', capability: 'ms-dev-bob', tokenSecret: defaultSecretName('dev-bob') })
    expect(e.store.loadConnection(BOT.localId)).toMatchObject({ capability: 'mothership' })
    expect(e.store.loadApproval()).toBeUndefined()
  })
})

describe('配置文件里的 bindings 和页面 / 命令行接入的并存', () => {
  it('配置绑了一个、页面再接一个：状态里两种来源都列出（配置的页面不能断开）；能力名避开配置里已有的；运行时两个都用；配置里写了的 bot 以配置为准', async () => {
    const { e, cfg, connector } = await setup(e => ({ mothershipUrl: e.ms.url, bindings: [{ localBotId: BOT.local, motherBotId: 'review-alice' }] }))
    expect(connector.status()).toMatchObject({ mode: 'managed', canAdd: true, bindings: [{ source: 'config', localBotId: BOT.local, capability: expect.any(String) }] })
    const added = await connect(connector, e, 'msi_dev0000000001', 'bot-dev')
    expect(added.ok).toBe(true)
    expect(e.store.loadConnection('bot-dev')).toMatchObject({ capability: 'ms-dev-alice' }) // 'mothership' 已经被配置里的那个占了
    const st = connector.status()
    expect(st).toMatchObject({ mode: 'connected' })
    expect(st.bindings.map(b => [b.localBotId, b.source])).toEqual([[BOT.local, 'config'], ['bot-dev', 'page']])
    expect(connector.disconnect({ botId: BOT.local }).message).toContain('配置文件')
    expect(connector.disconnect().ok).toBe(true) // 页面接入的只有一个：不用指定
    // 页面 / 命令行又给配置里的 bot 记了一条：以配置为准，不重复
    e.store.saveConnection({ version: 1, mothershipUrl: e.ms.url, localBotId: BOT.local, localBotName: BOT.local, motherBotId: 'someone-else', capability: 'zzz', tokenSecret: 'ZZZ', connectedAt: new Date().toISOString() })
    e.store.saveConnection({ version: 1, mothershipUrl: e.ms.url, localBotId: 'bot-dev', localBotName: '开发助手', motherBotId: 'dev-alice', capability: 'ms-dev-alice', tokenSecret: defaultSecretName('dev-alice'), connectedAt: new Date().toISOString() })
    const eff = effectiveConfig(cfg, e.store)!
    expect(eff.bindings.map(b => [b.localBotId, b.motherBotId])).toEqual([[BOT.local, 'review-alice'], ['bot-dev', 'dev-alice']])
    expect(eff.teamBinding).toBe(cfg.teamBinding)
    // 地址不同的页面记录不连
    e.store.saveConnection({ version: 1, mothershipUrl: 'http://other.example.com', localBotId: 'bot-main', localBotName: '主助手', motherBotId: 'm', capability: 'q', tokenSecret: 'Q', connectedAt: new Date().toISOString() })
    expect(effectiveConfig(cfg, e.store)!.bindings.map(b => b.localBotId)).toEqual([BOT.local, 'bot-dev'])
  })

  it('旧版的单个 connection.json / pending-capability.json 读得到，第一次写新记录时搬进目录（不丢）', async () => {
    const { e } = await setup()
    const legacy = { version: 1 as const, mothershipUrl: e.ms.url, localBotId: BOT.localId, localBotName: BOT.local, motherBotId: 'review-alice', capability: 'mothership', tokenSecret: defaultSecretName('review-alice'), connectedAt: '2026-01-01T00:00:00.000Z' }
    writeFileSync(join(e.stateDir, 'connection.json'), JSON.stringify(legacy))
    writeFileSync(join(e.stateDir, 'pending-capability.json'), JSON.stringify({ version: 1, botId: BOT.localId, name: 'mothership', url: `${e.ms.url}/mcp`, secretName: legacy.tokenSecret, at: '2026-01-01T00:00:00.000Z' }))
    expect(e.store.listConnections()).toEqual([legacy])
    expect(e.store.loadConnection()).toEqual(legacy)
    expect(e.store.loadPending(BOT.localId)).toMatchObject({ name: 'mothership' })
    e.store.saveConnection({ ...legacy, localBotId: 'bot-dev', localBotName: '开发助手', motherBotId: 'dev-alice', capability: 'ms-dev-alice', tokenSecret: defaultSecretName('dev-alice') })
    expect(existsSync(join(e.stateDir, 'connection.json'))).toBe(false)
    expect(e.store.listConnections().map(c => c.localBotId).sort()).toEqual(['bot-dev', BOT.localId].sort())
    e.store.savePending({ version: 1, botId: 'bot-dev', name: 'ms-dev-alice', url: 'u', secretName: 'S', at: '2026-01-02T00:00:00.000Z' })
    expect(existsSync(join(e.stateDir, 'pending-capability.json'))).toBe(false)
    expect(e.store.listPendings().map(p => p.botId).sort()).toEqual(['bot-dev', BOT.localId].sort())
    // 清掉一个只清一个；不给 bot 全清
    e.store.clearPending('bot-dev')
    expect(e.store.listPendings().map(p => p.botId)).toEqual([BOT.localId])
    e.store.clearConnection()
    expect(e.store.listConnections()).toEqual([])
  })

  it('启动自愈（reconcileAtStart）：每个页面接入的 bot 缺了能力就各记一条待办，不动配置里的', async () => {
    const { e, cfg, connector } = await setup()
    await connect(connector, e, 'msi_review00000001', BOT.localId)
    await connect(connector, e, 'msi_dev0000000001', 'bot-dev')
    applyPendingCapability({ store: e.store, dsHome: e.dsHome, log: () => {} })
    // DS Bot 被重置：state.json 里的能力没了
    const path = join(e.dsHome, 'state.json')
    const state = JSON.parse(readFileSync(path, 'utf8')) as { bots: Record<string, { mcp?: unknown; capabilities?: unknown }> }
    expect(JSON.stringify(state)).toContain('ms-dev-alice')
    writeFileSync(path, readFileSync(path, 'utf8').replaceAll('ms-dev-alice', 'gone-1').replaceAll('"mothership"', '"gone-0"'))
    reconcileAtStart({ cfg, store: e.store, log: () => {}, dsBotVersion: '0.4.3' })
    expect(e.store.listPendings().map(p => [p.botId, p.name]).sort()).toEqual([['bot-dev', 'ms-dev-alice'], [BOT.localId, 'mothership']].sort())
  })
})

describe('命令行 login 和页面共用一个存储', () => {
  it('两个 bot 各 login 一次：各记一条 connections/<bot>.json，能力名不同；setup 按记下的能力名各挂各的；不需要配置里的 bindings', async () => {
    const { runCli } = await import('../src/cli.ts')
    const e = await makeEnv({ login: false, extraBots: [MAIN, DEV] })
    env = e
    const run = async (args: string[], approve: () => void) => {
      const out: string[] = []
      const code = await runCli([...args, '--mothership', e.ms.url, '--state-dir', e.stateDir, '--ds-home', e.dsHome, '--ds-api', e.ds.url], { out: l => out.push(l), err: l => out.push(l), env: { DS_TOK: e.ds.token }, sleep: async () => approve() })
      return { code, text: out.join('\n') }
    }
    const approve = (botId: string) => () => {
      const p = e.ms.pendingDevices()[0]
      if (p) e.ms.approveDevice(p.userCode, { botId, owner: 'alice', role: 'dev' })
    }
    const r1 = await run(['login', '--bot', BOT.local, '--as', 'review-alice'], approve('review-alice'))
    const r2 = await run(['login', '--bot', DEV.name, '--as', 'dev-alice'], approve('dev-alice'))
    expect(r1.code).toBe(0)
    expect(r2.code).toBe(0)
    const conns = e.store.listConnections()
    expect(conns.map(c => [c.localBotId, c.motherBotId, c.capability, c.mothershipUrl])).toEqual([[BOT.local, 'review-alice', 'mothership', e.ms.url], [DEV.name, 'dev-alice', 'ms-dev-alice', e.ms.url]])
    expect(new Set(conns.map(c => c.tokenSecret)).size).toBe(2)
    expect(hasCapability(e.dsHome, BOT.localId, 'mothership')).toBe(true)
    expect(hasCapability(e.dsHome, DEV.id, 'ms-dev-alice')).toBe(true)
    expect(hasCapability(e.dsHome, DEV.id, 'mothership')).toBe(false)
    // 运行时靠这个存储认得两个 bot（配置里什么都没写）
    const cfg = parseConfig({ stateDir: e.stateDir, dsBot: { home: e.dsHome }, logFile: false }, {})
    expect(effectiveConfig(cfg, e.store)!.bindings.map(b => [b.localBotId, b.capability])).toEqual([[BOT.local, 'mothership'], [DEV.name, 'ms-dev-alice']])
    expect(`${r1.text}${r2.text}`).not.toMatch(/mst_fake_/)
    // 手动指定 --capability 就用它
    const r3 = await run(['login', '--bot', DEV.name, '--as', 'dev-alice', '--capability', 'my-dev'], approve('dev-alice'))
    expect(r3.code).toBe(0)
    expect(e.store.loadConnection(DEV.name)!.capability).toBe('my-dev')
  })
})
