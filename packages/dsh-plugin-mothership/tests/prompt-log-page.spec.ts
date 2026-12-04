import { afterEach, describe, expect, it } from 'vitest'
import { parseConfig } from '../src/config.ts'
import { createConnector } from '../src/connect.ts'
import { ROUTES, routeHandler } from '../src/web.ts'
import { BOT, makeEnv } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

/** 配置里写死了接入（mode = managed）的连接器：凭据 makeEnv 已经存好。 */
async function connector(o: { dsBotVersion?: string | null; config?: Record<string, unknown> } = {}) {
  const e = await makeEnv()
  env = e
  const cfg = parseConfig({ mothershipUrl: e.ms.url, bindings: [{ localBotId: BOT.local, motherBotId: BOT.mother }], stateDir: e.stateDir, dsBot: { home: e.dsHome, apiUrl: e.ds.url }, logFile: false, ...(o.config ?? {}) }, {})
  const c = createConnector({ cfg, store: e.store, log: x => e.logs.push(x), reload: () => {}, runtimeStatus: () => [], dsBotVersion: () => (o.dsBotVersion === undefined ? '0.4.5' : o.dsBotVersion), versions: () => ({ plugin: '0.4.4', dsh: '0.2.3', dsBot: '0.4.5' }), preset: {} })
  return { e, c }
}

describe('「接入母舰」页面：提示词记录的状态和开关', () => {
  it('默认：配置没关、成员开关开着、版本验证过', async () => {
    const { c } = await connector()
    expect(c.status().promptLog).toEqual({ configEnabled: true, enabled: true, dsBotVerified: true, dsBotVersion: '0.4.5' })
  })

  it('DS Bot 版本没验证过 / 不明：dsBotVerified = false（页面写明不会开启）', async () => {
    expect((await connector({ dsBotVersion: '9.9.9' })).c.status().promptLog).toMatchObject({ dsBotVerified: false, dsBotVersion: '9.9.9' })
    await env?.close()
    expect((await connector({ dsBotVersion: null })).c.status().promptLog).toMatchObject({ dsBotVerified: false, dsBotVersion: null })
  })

  it('配置里 promptLog.enabled = false：configEnabled = false', async () => {
    const { c } = await connector({ config: { promptLog: { enabled: false } } })
    expect(c.status().promptLog.configEnabled).toBe(false)
  })

  it('成员关 / 开：存下来，立刻体现在状态里，记一条日志（不含内容）', async () => {
    const { c, e } = await connector()
    const off = c.setPromptLog({ enabled: false })
    expect(off.ok).toBe(true)
    expect(off.status?.promptLog.enabled).toBe(false)
    expect(e.store.loadPromptPref()).toMatchObject({ enabled: false })
    expect(c.status().promptLog.enabled).toBe(false)
    expect(c.setPromptLog({ enabled: true }).status?.promptLog.enabled).toBe(true)
    expect(e.logs.map(l => l.ev)).toEqual(expect.arrayContaining(['prompt-log.member-off', 'prompt-log.member-on']))
  })

  it('开关只收布尔值', async () => {
    const { c, e } = await connector()
    for (const bad of [undefined, 'false', 0, null, {}]) expect(c.setPromptLog({ enabled: bad }).ok).toBe(false)
    expect(e.store.loadPromptPref()).toBeUndefined()
  })
})

describe('promptLog()：最近被上传的内容（只返回自己的）', () => {
  it('取最近的（新的在前）和团队总开关', async () => {
    const { c, e } = await connector()
    e.ms.setLeaseHolder(BOT.mother, 'inst-test')
    await e.mothership.promptsPush(e.creds.token, 'inst-test', 'conv', [{ seq: 1, at: '2026-12-01T01:00:00.000Z', text: '第一条' }, { seq: 2, at: '2026-12-01T02:00:00.000Z', text: '第二条' }])
    expect(await c.promptLog()).toEqual({ ok: true, supported: true, teamEnabled: true, items: [{ at: '2026-12-01T02:00:00.000Z', text: '第二条' }, { at: '2026-12-01T01:00:00.000Z', text: '第一条' }] })
  })

  it('最多 20 条', async () => {
    const { c, e } = await connector()
    e.ms.setLeaseHolder(BOT.mother, 'inst-test')
    await e.mothership.promptsPush(e.creds.token, 'inst-test', 'conv', Array.from({ length: 30 }, (_, i) => ({ seq: i + 1, at: `2026-12-01T00:00:${String(i).padStart(2, '0')}.000Z`, text: `第 ${i + 1} 条` })))
    const r = await c.promptLog()
    expect(r.items).toHaveLength(20)
    expect(r.items[0]!.text).toBe('第 30 条')
  })

  it('团队总开关关着：teamEnabled = false，不再取内容', async () => {
    const { c, e } = await connector()
    e.ms.setPromptLog(false)
    expect(await c.promptLog()).toEqual({ ok: true, supported: true, teamEnabled: false, items: [] })
    expect(e.ms.requests.some(r => r.path === '/v1/me/prompts')).toBe(false)
  })

  it('老母舰（/v1/me 里没有 promptLog）：supported = false', async () => {
    const { c, e } = await connector()
    e.ms.setPromptLog(undefined)
    expect(await c.promptLog()).toEqual({ ok: true, supported: false, items: [] })
  })

  it('母舰出错：ok = false，一句人话，不带细节', async () => {
    const { c, e } = await connector()
    e.ms.failNext('/v1/me', 500)
    const r = await c.promptLog()
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/稍后/)
    expect(JSON.stringify(r)).not.toMatch(/500|token/i)
  })

  it('没有凭据：ok = false', async () => {
    const e = await makeEnv({ login: false })
    env = e
    const cfg = parseConfig({ mothershipUrl: e.ms.url, bindings: [{ localBotId: BOT.local, motherBotId: BOT.mother }], stateDir: e.stateDir, dsBot: { home: e.dsHome, apiUrl: e.ds.url }, logFile: false }, {})
    const c = createConnector({ cfg, store: e.store, log: () => {}, reload: () => {}, runtimeStatus: () => [], dsBotVersion: () => '0.4.5', preset: {} })
    expect(await c.promptLog()).toMatchObject({ ok: false })
  })
})

describe('路由', () => {
  it('prompts 是 GET，prompt-log 是 POST；都在路由表里', () => {
    expect(ROUTES).toEqual(expect.arrayContaining(['prompts', 'prompt-log']))
  })

  it('prompt-log 路由：POST {enabled} 写开关；GET 方法被拒；prompts 路由只收 GET', async () => {
    const { c } = await connector()
    const call = async (name: 'prompts' | 'prompt-log', method: string, body?: unknown) => {
      const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
      const handlers = { on: (ev: string, fn: (x?: Buffer) => void) => (ev === 'data' ? chunks.forEach(ch => fn(ch)) : ev === 'end' ? fn() : undefined) }
      const req = { method, headers: { host: '127.0.0.1:1', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' }, ...handlers, destroy: () => {} }
      let status = 0
      let text = ''
      await new Promise<void>(resolve => {
        const res = { writeHead: (s: number) => (status = s), end: (t: string) => ((text = t), resolve()) }
        routeHandler(name, c)(req as never, res as never)
      })
      return { status, json: JSON.parse(text) as Record<string, unknown> }
    }
    expect((await call('prompt-log', 'POST', { enabled: false })).json).toMatchObject({ ok: true })
    expect(c.status().promptLog.enabled).toBe(false)
    expect((await call('prompt-log', 'GET')).status).toBe(405)
    expect((await call('prompts', 'POST', {})).status).toBe(405)
    expect((await call('prompts', 'GET')).json).toMatchObject({ ok: true, supported: true })
  })
})
