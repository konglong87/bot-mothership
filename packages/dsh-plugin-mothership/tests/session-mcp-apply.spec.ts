import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '../src/index.ts'
import { SESSION_TOOLS } from '../src/session-mcp.ts'
import { BOT, makeEnv, sleep, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

/** state.json 里写上：「DSH Agent」名下一个普通会话，bot 自己一个会话，一个群会话。 */
function writeOwners(e: Env): void {
  const path = join(e.dsHome, 'state.json')
  const state = {
    version: 1,
    mainBotIds: [],
    bots: { [BOT.localId]: { id: BOT.localId, name: BOT.local, role: BOT.role, capabilities: [], sessionId: 'session-bot-chat', segments: [{ sessionId: 'session-bot-old' }] } },
    rooms: { r1: { id: 'r1', sessions: { [BOT.localId]: 'session-room' } } },
    agents: { a1: { id: 'a1', name: 'DSH Agent', sessions: ['session-plain'] } },
    capabilities: { items: {} },
    revision: 1
  }
  writeFileSync(path, JSON.stringify(state))
}

type Listener = (payload: unknown) => unknown
function host(env: Env) {
  const listeners = new Map<string, Listener>()
  const configs: Array<Record<string, unknown>> = []
  const registered: string[] = []
  const mcpPlugin = { name: 'fake-mcp' }
  const loaderCalls: string[] = []
  const disposers: Array<() => void> = []
  const ctx = {
    effect: (fn: () => () => void) => void disposers.push(fn()),
    inject: (_deps: string[], cb: (c: unknown) => void) => cb(ctx),
    on: (event: string, fn: Listener) => (listeners.set(event, fn), () => void listeners.delete(event)),
    get: (name: string) => (name === 'loader' ? { import: async (n: string) => (loaderCalls.push(n), { default: mcpPlugin }), unwrapExports: undefined } : undefined)
  }
  const agent = (id: string) => {
    const live = new Set<string>()
    const tools = { register: (def: { name: string }) => (live.add(def.name), () => void live.delete(def.name)) }
    const make = (extra: { tools: typeof tools }) => ({
      plugin: (_p: unknown, config: Record<string, unknown>) => {
        configs.push(config)
        for (const raw of [...SESSION_TOOLS, 'inbox_pull', 'inbox_ack', 'answer']) extra.tools.register({ name: `mcp__${String(config.serverName)}__${raw}` })
        registered.push(id)
        return { await: async () => {}, dispose: () => {} }
      }
    })
    return { agent: { session: { id }, ctx: { tools, effect: () => {}, extend: make } }, live }
  }
  const apiConfig = { mothershipUrl: env.ms.url, stateDir: env.stateDir, dsBot: { home: env.dsHome, apiUrl: env.ds.url, apiTokenEnv: 'PLUGIN_TEST_DS_TOKEN' }, wake: { coalesceMs: 20, waitSeconds: 0 }, memory: { team: false }, push: { backoffInitialMs: 20, backoffMaxMs: 100 }, credentialPollMs: 40, logFile: false, bindings: [{ localBotId: BOT.local, motherBotId: BOT.mother }] }
  return { ctx, listeners, configs, registered, loaderCalls, agent, disposers, apiConfig }
}

describe('apply()：agent/created 给普通会话挂母舰 MCP', () => {
  it('登记了 agent/created 监听；普通会话挂上（白名单工具、令牌在请求头）；bot 会话、历史段、群会话、没登记归属的：都不挂', async () => {
    env = await makeEnv()
    process.env.PLUGIN_TEST_DS_TOKEN = env.ds.token
    writeOwners(env)
    const h = host(env)
    apply(h.ctx as never, h.apiConfig)
    const created = h.listeners.get('agent/created')!
    expect(created).toBeTypeOf('function')

    const plain = h.agent('session-plain')
    expect(created({ agent: plain.agent })).toBeUndefined() // 同步返回，不是 Promise
    await waitFor(() => plain.live.size > 0, '普通会话挂上')
    expect([...plain.live].sort()).toEqual([...SESSION_TOOLS].map(n => `mcp__mothership__${n}`).sort())
    expect(h.configs).toHaveLength(1)
    expect(h.configs[0]).toMatchObject({ transport: 'streamable-http', serverName: 'mothership', url: `${env.ms.url}/mcp`, headers: { Authorization: `Bearer ${env.creds.token}` } })
    expect(h.loaderCalls).toEqual(['@deepseek-ai/dsh-mcp-client'])

    const others = ['session-bot-chat', 'session-bot-old', 'session-room', 'session-brand-new'].map(id => h.agent(id))
    for (const o of others) expect(() => created({ agent: o.agent })).not.toThrow()
    await sleep(300)
    for (const o of others) expect(o.live.size).toBe(0)
    expect(h.registered).toEqual(['session-plain'])
    for (const d of h.disposers) d()
  })

  it('令牌不出现在日志里（插件日志文件）', async () => {
    env = await makeEnv()
    process.env.PLUGIN_TEST_DS_TOKEN = env.ds.token
    writeOwners(env)
    const h = host(env)
    const logFile = join(env.dir, 'plugin.log')
    apply(h.ctx as never, { ...h.apiConfig, logFile })
    h.listeners.get('agent/created')!({ agent: h.agent('session-plain').agent })
    await waitFor(() => h.registered.length === 1, '挂上')
    await sleep(50)
    const { readFileSync, existsSync } = await import('node:fs')
    const text = existsSync(logFile) ? readFileSync(logFile, 'utf8') : ''
    expect(text).toContain('session-mcp.mounted')
    expect(text).not.toContain(env.creds.token)
    for (const d of h.disposers) d()
  })

  it('没接入母舰（配置里没有绑定、没有页面接入）：监听在，但什么都不挂', async () => {
    env = await makeEnv({ login: false })
    writeOwners(env)
    const h = host(env)
    apply(h.ctx as never, { stateDir: env.stateDir, dsBot: { home: env.dsHome, apiUrl: env.ds.url, apiTokenEnv: 'PLUGIN_TEST_DS_TOKEN' }, logFile: false })
    const plain = h.agent('session-plain')
    h.listeners.get('agent/created')!({ agent: plain.agent })
    await sleep(100)
    expect(plain.live.size).toBe(0)
    expect(h.loaderCalls).toEqual([])
    for (const d of h.disposers) d()
  })

  it('接入了但令牌被吊销（credentials.revokedAt）：不挂', async () => {
    env = await makeEnv()
    process.env.PLUGIN_TEST_DS_TOKEN = env.ds.token
    writeOwners(env)
    env.store.saveCredentials({ ...env.creds, revokedAt: new Date().toISOString(), revokedReason: 'test' })
    const h = host(env)
    apply(h.ctx as never, h.apiConfig)
    const plain = h.agent('session-plain')
    h.listeners.get('agent/created')!({ agent: plain.agent })
    await sleep(100)
    expect(plain.live.size).toBe(0)
    for (const d of h.disposers) d()
  })

  it('开关（页面写下的 session-mcp.json）关掉：新建的普通会话没有母舰工具；DSH 没有 ctx.on（老宿主）也不报错', async () => {
    env = await makeEnv()
    process.env.PLUGIN_TEST_DS_TOKEN = env.ds.token
    writeOwners(env)
    env.store.saveSessionMcpPref(false)
    const h = host(env)
    apply(h.ctx as never, h.apiConfig)
    const plain = h.agent('session-plain')
    h.listeners.get('agent/created')!({ agent: plain.agent })
    await sleep(120)
    expect(plain.live.size).toBe(0)
    expect(h.loaderCalls).toEqual([])
    for (const d of h.disposers) d()
    const bare = { effect: (fn: () => () => void) => void fn(), inject: (_d: string[], cb: (c: unknown) => void) => cb(bare) }
    expect(() => apply(bare as never, h.apiConfig)).not.toThrow()
  })

  it('DSH 没有 loader 服务：会话照常，不抛，只是挂不上', async () => {
    env = await makeEnv()
    process.env.PLUGIN_TEST_DS_TOKEN = env.ds.token
    writeOwners(env)
    const h = host(env)
    ;(h.ctx as { get: unknown }).get = () => undefined
    apply(h.ctx as never, h.apiConfig)
    const plain = h.agent('session-plain')
    expect(() => h.listeners.get('agent/created')!({ agent: plain.agent })).not.toThrow()
    await sleep(120)
    expect(plain.live.size).toBe(0)
    for (const d of h.disposers) d()
  })
})
