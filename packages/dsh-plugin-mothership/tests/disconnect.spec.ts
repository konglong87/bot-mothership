import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tokenUsable } from '../src/apitoken.ts'
import { parseConfig } from '../src/config.ts'
import { applyPendingCapability, cleanupDisconnect, createConnector, reconcileAtStart } from '../src/connect.ts'
import { readSecretValue } from '../src/dsfiles.ts'
import { apply } from '../src/index.ts'
import { makeEnv, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

const DS_BOT = { id: 'bot-main', name: '主助手', role: '我的主 bot', isMain: true }
const SECRET = 'MOTHERSHIP_TOKEN_ZHANG_SAN_BOT'

/** 已经接入完成并重开过一次 App 的状态：凭据、接入结果、Secret、能力、本机 API 令牌都在。 */
async function connected() {
  const e = await makeEnv({ login: false, extraBots: [DS_BOT] })
  env = e
  e.ms.addInvite('msi_abcdef123456', { botId: 'zhang-san-bot', owner: 'zhang' })
  const cfg = parseConfig({ stateDir: e.stateDir, dsBot: { home: e.dsHome, apiUrl: e.ds.url }, logFile: false }, {})
  const reload = vi.fn()
  const connector = createConnector({ cfg, store: e.store, log: x => e.logs.push(x), reload, runtimeStatus: () => [], dsBotVersion: () => '0.4.3', preset: {} })
  await connector.connect({ invite: `${e.ms.url}/join/msi_abcdef123456`, botId: 'bot-main' })
  reconcileAtStart({ cfg, store: e.store, log: x => e.logs.push(x), dsBotVersion: '0.4.3' }) // 下次启动
  applyPendingCapability({ store: e.store, dsHome: e.dsHome, log: x => e.logs.push(x) })
  return { e, cfg, connector, reload }
}

const state = (e: Env) => JSON.parse(readFileSync(join(e.dsHome, 'state.json'), 'utf8'))
const tokenFile = (e: Env) => join(e.stateDir, 'ds-bot-api.token')

describe('断开母舰', () => {
  it('点断开：马上停掉连接（运行时不再起）、记下清理单、状态里说明；母舰那边的令牌不动', async () => {
    const { e, connector, reload } = await connected()
    expect(connector.status()).toMatchObject({ mode: 'connected', bindings: [{ capability: 'ready' }] })
    reload.mockClear()
    const r = connector.disconnect()
    expect(r.ok).toBe(true)
    expect(r.message).toContain('重开一次 App')
    expect(reload).toHaveBeenCalledTimes(1)
    expect(e.store.loadConnection()).toBeUndefined()
    expect(e.store.loadDisconnect()).toMatchObject({ botId: 'bot-main', capability: 'mothership', tokenSecret: SECRET })
    expect(connector.status()).toMatchObject({ mode: 'pending', disconnecting: true, bindings: [] })
    // 清理要等下次启动：现在凭据、能力、Secret、令牌都还在
    expect(e.store.loadCredentials('bot-main')).toBeDefined()
    expect(state(e).capabilities.items.mothership).toBeDefined()
    expect(connector.disconnect()).toMatchObject({ ok: false }) // 已经断了
  })

  it('下次启动（DS Bot 还没拿 state.lock）：清掉我们加的能力、Secret、我们建的本机 API 令牌、本地凭据；别人的东西不动', async () => {
    const { e, cfg, connector } = await connected()
    // 用户自己的能力和令牌、Secret
    const s = state(e)
    s.capabilities.items.mine = { name: 'mine', kind: 'mcp', url: 'http://other/mcp', headers: { Authorization: 'Bearer ${DSH_SECRET_OTHER}' } }
    s.bots['bot-main'].capabilities.push('mine')
    writeFileSync(join(e.dsHome, 'state.json'), JSON.stringify(s))
    const sec = JSON.parse(readFileSync(join(e.dsHome, 'secrets.json'), 'utf8'))
    sec.secrets.push({ name: 'OTHER', value: 'keep', scope: 'all' })
    writeFileSync(join(e.dsHome, 'secrets.json'), JSON.stringify(sec))
    const tokens = JSON.parse(readFileSync(join(e.dsHome, 'api-tokens.json'), 'utf8'))
    tokens.push({ keyId: 'userkey1', name: '我自己的', hashAlgo: 'scrypt', salt: 'ab', hash: 'cd', scopes: ['read'], revoked: false })
    writeFileSync(join(e.dsHome, 'api-tokens.json'), JSON.stringify(tokens))

    connector.disconnect()
    // DS Bot 在跑：不动
    writeFileSync(join(e.dsHome, 'state.lock'), JSON.stringify({ pid: process.pid }))
    expect(cleanupDisconnect({ cfg, store: e.store, log: () => {} })).toBe('running')
    expect(state(e).capabilities.items.mothership).toBeDefined()
    ;(await import('node:fs')).unlinkSync(join(e.dsHome, 'state.lock'))
    // 重开 App
    expect(cleanupDisconnect({ cfg, store: e.store, log: x => e.logs.push(x) })).toBe('done')
    const after = state(e)
    expect(after.capabilities.items.mothership).toBeUndefined()
    expect(after.bots['bot-main'].capabilities).toEqual(['mine'])
    expect(after.capabilities.items.mine).toBeDefined()
    expect(readSecretValue(e.dsHome, SECRET)).toBeUndefined()
    expect(readSecretValue(e.dsHome, 'OTHER')).toBe('keep')
    expect(JSON.parse(readFileSync(join(e.dsHome, 'api-tokens.json'), 'utf8')).map((t: { name: string }) => t.name)).toEqual(['我自己的'])
    expect(JSON.parse(readFileSync(join(e.dsHome, 'api-config.json'), 'utf8')).enabled).toBe(false) // API 是插件打开的：断开后关回原样（原来没有 api-config.json = 关）
    expect(existsSync(tokenFile(e))).toBe(false)
    expect(e.store.loadCredentials('bot-main')).toBeUndefined()
    expect(e.store.loadDisconnect()).toBeUndefined()
    expect(e.store.loadProvisioned()).toBeUndefined()
    expect(cleanupDisconnect({ cfg, store: e.store, log: () => {} })).toBe('none')
  })

  it('断开后又接入（还没重开）：新的接入不会被下次启动的清理删掉', async () => {
    const { e, cfg, connector } = await connected()
    connector.disconnect()
    e.ms.addInvite('msi_second00001', { botId: 'zhang-san-bot', owner: 'zhang' })
    expect((await connector.connect({ invite: `${e.ms.url}/join/msi_second00001`, botId: 'bot-main' })).ok).toBe(true)
    expect(e.store.loadDisconnect()).toBeUndefined()
    expect(cleanupDisconnect({ cfg, store: e.store, log: () => {} })).toBe('none')
    expect(e.store.loadConnection()).toBeDefined()
    expect(e.store.loadCredentials('bot-main')).toBeDefined()
  })

  it('启动（apply）时就做清理：不再连母舰', async () => {
    const { e, cfg, connector } = await connected()
    connector.disconnect()
    const disposers: Array<() => void> = []
    apply({ effect: fn => void disposers.push(fn()) }, { stateDir: e.stateDir, dsBot: { home: e.dsHome, apiUrl: e.ds.url }, logFile: false, push: { backoffInitialMs: 20 } })
    await new Promise(r => setTimeout(r, 200))
    expect(e.ms.pushConnections('zhang-san-bot')).toBe(0)
    expect(state(e).capabilities.items.mothership).toBeUndefined()
    expect(e.store.loadCredentials('bot-main')).toBeUndefined()
    void cfg
    for (const d of disposers) d()
  })
})

describe('卸载插件再装：stateDir 里凭据还有效就自动恢复', () => {
  it('DS Bot 那边被重置了（能力、Secret、本机 API 令牌都没了）：下次启动自己补齐，并连上母舰，不用重新接入', async () => {
    const { e } = await connected()
    // 卸载插件、DS Bot 被重置：DS Bot 这边的东西都没了，stateDir 里的凭据和接入结果还在
    const s = state(e)
    s.capabilities.items = {}
    s.bots['bot-main'].capabilities = []
    writeFileSync(join(e.dsHome, 'state.json'), JSON.stringify(s))
    writeFileSync(join(e.dsHome, 'secrets.json'), JSON.stringify({ version: 1, secrets: [] }))
    writeFileSync(join(e.dsHome, 'api-tokens.json'), '[]')
    // 重装后启动：reconcile 补 Secret、待挂能力、本机 API 令牌，再补能力
    const disposers: Array<() => void> = []
    // ds-bot 0.4.3 装在 DS Bot 数据目录旁边的 profile 里（插件靠它认版本）
    mkdirSync(join(e.dsHome, '..', 'profiles', 'desktop', 'node_modules', 'ds-bot'), { recursive: true })
    writeFileSync(join(e.dsHome, '..', 'profiles', 'desktop', 'node_modules', 'ds-bot', 'package.json'), JSON.stringify({ name: 'ds-bot', version: '0.4.3' }))
    apply({ effect: fn => void disposers.push(fn()) }, { stateDir: e.stateDir, dsBot: { home: e.dsHome }, logFile: false, push: { backoffInitialMs: 20, backoffMaxMs: 100 }, memory: { team: false } })
    expect(readSecretValue(e.dsHome, SECRET)).toBe(e.store.loadCredentials('bot-main')!.token)
    expect(state(e).capabilities.items.mothership).toMatchObject({ url: `${e.ms.url}/mcp` })
    expect(state(e).bots['bot-main'].capabilities).toContain('mothership')
    expect(tokenUsable(e.dsHome, readFileSync(tokenFile(e), 'utf8').trim())).toBe(true)
    await waitFor(() => e.ms.pushConnections('zhang-san-bot') === 1, '自动连上母舰')
    for (const d of disposers) d()
  })
})
