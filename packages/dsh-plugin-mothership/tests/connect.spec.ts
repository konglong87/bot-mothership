import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseConfig } from '../src/config.ts'
import { applyPendingCapability, createConnector, parseInvite, redeemMessage } from '../src/connect.ts'
import type { Connector } from '../src/connect.ts'
import { defaultSecretName, discoverApiUrl } from '../src/dsfiles.ts'
import { HttpFailure } from '../src/types.ts'
import { BOT, makeEnv } from './helpers.ts'
import type { Env } from './helpers.ts'

const LINK = (ms: string, code = 'msi_abcdef123456') => `${ms}/join/${code}`
const DS_BOT = { id: 'bot-main', name: '主助手', role: '我的主 bot', isMain: true }
const SECRET = defaultSecretName('zhang-san-bot')
const CAP_URL = (ms: string) => `${ms}/mcp`

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

interface Setup {
  e: Env
  connector: Connector
  reload: ReturnType<typeof vi.fn>
}

/** 还没接入的状态（配置里什么都没写）：假母舰 + 假 DS Bot（主 bot 叫「主助手」）。 */
async function setup(o: { config?: Record<string, unknown> } = {}): Promise<Setup> {
  const e = await makeEnv({ login: false, extraBots: [DS_BOT] })
  env = e
  e.ms.addInvite('msi_abcdef123456', { botId: 'zhang-san-bot', owner: 'zhang', ownerName: '张三', role: 'dev' })
  const cfg = parseConfig({ stateDir: e.stateDir, dsBot: { home: e.dsHome, apiUrl: e.ds.url }, logFile: false, ...(o.config ?? {}) }, {})
  const reload = vi.fn()
  const connector = createConnector({ cfg, store: e.store, log: x => e.logs.push(x), reload, runtimeStatus: () => [] })
  return { e, connector, reload }
}

describe('邀请链接', () => {
  it('拆出母舰地址和 code（地址后面可以有路径前缀）', () => {
    expect(parseInvite('https://ms.example.com/join/msi_abcdef123456')).toEqual({ ok: true, mothershipUrl: 'https://ms.example.com', code: 'msi_abcdef123456' })
    expect(parseInvite('  http://127.0.0.1:18700/join/msi_AbC-12_xyz/  ')).toEqual({ ok: true, mothershipUrl: 'http://127.0.0.1:18700', code: 'msi_AbC-12_xyz' })
    expect(parseInvite('https://x.example.com/ms/join/msi_abcdef123456')).toEqual({ ok: true, mothershipUrl: 'https://x.example.com/ms', code: 'msi_abcdef123456' })
  })

  it('看不懂的一律拒绝，说一句人话', () => {
    for (const bad of ['', 'hello', 'https://ms.example.com/join/abc123456789', 'https://ms.example.com/join/msi_', 'ftp://ms.example.com/join/msi_abcdef123456', 'https://u:p@ms.example.com/join/msi_abcdef123456', 'https://ms.example.com/other/msi_abcdef123456', 'javascript:alert(1)', 42, undefined, 'https://ms.example.com/join/msi_abc def']) {
      const r = parseInvite(bad)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.message).toContain('邀请链接')
    }
  })

  it('兑换失败的话：404 / 410 / 409 / 429 / 5xx / 连不上，各一句人话，不带技术词', () => {
    const f = (status: number) => redeemMessage(new HttpFailure('x', status, undefined), 'https://m')
    expect(f(404)).toMatch(/无效/)
    expect(f(410)).toMatch(/用过|过期|作废/)
    expect(f(409)).toMatch(/同名|占用/)
    expect(f(429)).toMatch(/频繁/)
    expect(f(503)).toMatch(/稍后/)
    expect(redeemMessage(new Error('fetch failed'), 'https://m')).toContain('https://m')
    for (const s of [404, 410, 409, 429, 503]) expect(f(s)).not.toMatch(/HTTP|token|API|JSON|\d{3}/)
  })
})

describe('「接入母舰」：检查令牌、列出 bot', () => {
  it('没填令牌 / 令牌不对 / DS Bot 的接口没开：各一句人话', async () => {
    const { e, connector } = await setup()
    expect(await connector.check({})).toMatchObject({ ok: false, message: expect.stringContaining('令牌') })
    const wrong = await connector.check({ apiToken: 'nope' })
    expect(wrong.ok).toBe(false)
    expect(wrong.message).toContain('设置 → Connect → API')
    await e.ds.close()
    const off = await connector.check({ apiToken: e.ds.token })
    expect(off.ok).toBe(false)
    expect(off.message).toBe('连不上 DS Bot：请到 DS Bot 设置 → Connect → API，打开 API 后再试。')
    expect(off.message).not.toBe(wrong.message) // 连不上和令牌不对分开说
  })

  it('令牌对：列出 bot，主 bot 带标记（页面默认选它）；令牌没有被保存', async () => {
    const { e, connector } = await setup()
    const r = await connector.check({ apiToken: e.ds.token })
    expect(r.ok).toBe(true)
    expect(r.bots).toEqual(expect.arrayContaining([{ id: 'bot-main', name: '主助手', isMain: true }, { id: BOT.localId, name: BOT.local, isMain: false }]))
    expect(existsSync(join(e.stateDir, 'ds-bot-api.token'))).toBe(false)
  })
})

describe('「接入母舰」：接入', () => {
  it('成功：兑换（名字和说明取 DS Bot 里的）、凭据和接入结果落盘、令牌进 Secrets、记下待挂能力、运行时重启；令牌不回显；不打扰 bot', async () => {
    const { e, connector, reload } = await setup()
    const r = await connector.connect({ invite: LINK(e.ms.url), apiToken: e.ds.token, botId: 'bot-main' })
    expect(r.ok).toBe(true)
    expect(r.message).toContain('退出并重新打开') // ds-bot 运行中看不到新写的令牌，要重启一次
    // 兑换请求
    expect(e.ms.redeemed).toEqual([{ code: 'msi_abcdef123456', name: '主助手', description: '我的主 bot' }])
    // 凭据（0600）和接入结果
    const cred = e.store.loadCredentials('bot-main')!
    expect(cred).toMatchObject({ motherBotId: 'zhang-san-bot', owner: 'zhang', ownerName: '张三', role: 'dev', mothershipUrl: e.ms.url })
    expect(cred.token).toMatch(/^mst_fake_/)
    expect(statSync(join(e.stateDir, 'bindings', 'bot-main.json')).mode & 0o777).toBe(0o600)
    expect(e.store.loadConnection()).toMatchObject({ mothershipUrl: e.ms.url, localBotId: 'bot-main', localBotName: '主助手', motherBotId: 'zhang-san-bot', capability: 'mothership', tokenSecret: SECRET })
    // DS Bot 的 API 令牌存进 stateDir，0600
    expect(readFileSync(join(e.stateDir, 'ds-bot-api.token'), 'utf8').trim()).toBe(e.ds.token)
    expect(statSync(join(e.stateDir, 'ds-bot-api.token')).mode & 0o777).toBe(0o600)
    // Secrets：只有这个 bot 能用
    const secrets = JSON.parse(readFileSync(join(e.dsHome, 'secrets.json'), 'utf8')).secrets
    expect(secrets.find((s: { name: string }) => s.name === SECRET)).toMatchObject({ value: cred.token, scope: ['bot-main'] })
    // 待挂能力；没有给 bot 发任何消息；state.json 没有被改
    expect(e.store.loadPending()).toMatchObject({ botId: 'bot-main', name: 'mothership', url: CAP_URL(e.ms.url), secretName: SECRET })
    expect(e.ds.sent).toEqual([])
    expect(JSON.parse(readFileSync(join(e.dsHome, 'state.json'), 'utf8')).capabilities?.items?.mothership).toBeUndefined()
    // 状态
    expect(reload).toHaveBeenCalledTimes(1)
    const st = connector.status()
    expect(st).toMatchObject({ mode: 'connected', mothershipUrl: e.ms.url, hasApiToken: true, bindings: [{ localBotId: 'bot-main', localBotName: '主助手', motherBotId: 'zhang-san-bot', owner: 'zhang', ownerName: '张三', capability: 'pending-restart', tokenDaysLeft: 30 }] })
    expect(JSON.stringify(st) + JSON.stringify(r)).not.toContain(cred.token)
    expect(JSON.stringify(st) + JSON.stringify(r)).not.toContain(e.ds.token)
  })

  it('下次启动（DS Bot 还没拿 state.lock）：插件补上能力；DS Bot 已经在跑就不动 state.json', async () => {
    const { e, connector } = await setup()
    await connector.connect({ invite: LINK(e.ms.url), apiToken: e.ds.token, botId: 'bot-main' })
    const lock = join(e.dsHome, 'state.lock')
    writeFileSync(lock, JSON.stringify({ pid: process.pid })) // DS Bot 已经在跑
    expect(applyPendingCapability({ store: e.store, dsHome: e.dsHome, log: () => {} })).toBe('running')
    expect(e.store.loadPending()).toBeDefined()
    expect(JSON.parse(readFileSync(join(e.dsHome, 'state.json'), 'utf8')).capabilities?.items?.mothership).toBeUndefined()

    unlinkSync(lock) // 重新打开 App：锁不在
    expect(applyPendingCapability({ store: e.store, dsHome: e.dsHome, log: () => {} })).toBe('done')
    expect(e.store.loadPending()).toBeUndefined()
    const state = JSON.parse(readFileSync(join(e.dsHome, 'state.json'), 'utf8'))
    expect(state.capabilities.items.mothership).toMatchObject({ kind: 'mcp', transport: 'streamable-http', url: CAP_URL(e.ms.url), headers: { Authorization: `Bearer \${DSH_SECRET_${SECRET}}` } })
    expect(state.bots['bot-main'].capabilities).toContain('mothership')
    expect(state.bots[BOT.localId].capabilities).toEqual([]) // 只挂给选的那个 bot
    expect(connector.status().bindings[0]!.capability).toBe('ready')
    expect(applyPendingCapability({ store: e.store, dsHome: e.dsHome, log: () => {} })).toBe('none')
  })

  it('状态里的工具状态：待重开 → 就绪；能力不见了 → missing；令牌被改 / 不在 Secrets 里 → error + 原因（不含令牌）', async () => {
    const { e, connector } = await setup()
    await connector.connect({ invite: LINK(e.ms.url), apiToken: e.ds.token, botId: 'bot-main' })
    const cap = () => connector.status().bindings[0]!
    expect(cap().capability).toBe('pending-restart')
    applyPendingCapability({ store: e.store, dsHome: e.dsHome, log: () => {} })
    expect(cap()).toMatchObject({ capability: 'ready' })
    expect(cap()).not.toHaveProperty('capabilityNote')
    // 令牌不在保险箱里
    const secretsPath = join(e.dsHome, 'secrets.json')
    const secrets = readFileSync(secretsPath, 'utf8')
    writeFileSync(secretsPath, JSON.stringify({ version: 1, secrets: [] }))
    expect(cap()).toMatchObject({ capability: 'error', capabilityNote: expect.stringContaining('保险箱') })
    // 令牌和接入时拿到的不一致
    writeFileSync(secretsPath, secrets.replace(/mst_fake_[A-Za-z0-9_]+/, 'other-token'))
    expect(cap()).toMatchObject({ capability: 'error', capabilityNote: expect.stringContaining('不一致') })
    expect(JSON.stringify(connector.status())).not.toContain('other-token')
    writeFileSync(secretsPath, secrets)
    // 能力被删了
    const statePath = join(e.dsHome, 'state.json')
    const state = JSON.parse(readFileSync(statePath, 'utf8'))
    state.bots['bot-main'].capabilities = []
    writeFileSync(statePath, JSON.stringify(state))
    expect(cap()).toMatchObject({ capability: 'missing', capabilityNote: expect.stringContaining('没有母舰的工具') })
    // state.json 读不了：unknown（不乱说）
    writeFileSync(statePath, '{broken')
    expect(cap().capability).toBe('unknown')
  })

  it('第二次接入（重新接入）：令牌用存过的，不用再填；能力已经在也照样提示重启（令牌是新的）', async () => {
    const { e, connector } = await setup()
    await connector.connect({ invite: LINK(e.ms.url), apiToken: e.ds.token, botId: 'bot-main' })
    applyPendingCapability({ store: e.store, dsHome: e.dsHome, log: () => {} })
    e.ms.addInvite('msi_second00001', { botId: 'zhang-san-bot', owner: 'zhang' })
    const again = await connector.connect({ invite: LINK(e.ms.url, 'msi_second00001'), botId: 'bot-main' })
    expect(again.ok).toBe(true)
    expect(again.message).toContain('重新打开')
    expect(e.store.loadPending()).toBeDefined()
    expect(applyPendingCapability({ store: e.store, dsHome: e.dsHome, log: () => {} })).toBe('done') // 能力已经对了：不改，只清待办
    expect(connector.status().hasApiToken).toBe(true)
  })

  it('头像：DS Bot 里上传过图的会带给母舰', async () => {
    const { e, connector } = await setup()
    const png = `data:image/png;base64,${Buffer.from('fake-image').toString('base64')}`
    const path = join(e.dsHome, 'state.json')
    const state = JSON.parse(readFileSync(path, 'utf8'))
    state.bots['bot-main'].avatar = { image: png }
    writeFileSync(path, JSON.stringify(state))
    await connector.connect({ invite: LINK(e.ms.url), apiToken: e.ds.token, botId: 'bot-main' })
    expect(e.ms.redeemed[0]!.avatar).toBe(png)
  })
})

describe('「接入母舰」：出错', () => {
  it('邀请码无效 / 已用 / 名字被占 / 太频繁 / 连不上：一句人话；什么都没存', async () => {
    const { e, connector, reload } = await setup()
    e.ms.addInvite('msi_taken0000001', { botId: 'x' })
    e.ms.failInvite('msi_taken0000001', 409)
    e.ms.addInvite('msi_busy00000001', { botId: 'y' })
    e.ms.failInvite('msi_busy00000001', 429)
    const go = (code: string, url = e.ms.url) => connector.connect({ invite: LINK(url, code), apiToken: e.ds.token, botId: 'bot-main' })
    expect((await go('msi_doesnotexist1')).message).toMatch(/无效/)
    expect((await go('msi_taken0000001')).message).toMatch(/同名|占用/)
    expect((await go('msi_busy00000001')).message).toMatch(/频繁/)
    expect((await go('msi_abcdef123456')).ok).toBe(true) // 这个能用
    expect((await go('msi_abcdef123456')).message).toMatch(/用过|过期|作废/) // 再用就是 410
    expect((await go('msi_whatever0001', 'http://127.0.0.1:9')).message).toContain('http://127.0.0.1:9')
    expect(reload).toHaveBeenCalledTimes(1) // 只有成功的那次
  })

  it('失败时不存令牌、不写接入结果', async () => {
    const { e, connector } = await setup()
    const r = await connector.connect({ invite: LINK(e.ms.url, 'msi_doesnotexist1'), apiToken: e.ds.token, botId: 'bot-main' })
    expect(r.ok).toBe(false)
    expect(existsSync(join(e.stateDir, 'ds-bot-api.token'))).toBe(false)
    expect(e.store.loadConnection()).toBeUndefined()
    expect(e.store.listCredentials()).toEqual([])
  })

  it('邀请链接看不懂、没令牌、令牌不对、bot 不存在：不去碰母舰', async () => {
    const { e, connector } = await setup()
    expect((await connector.connect({ invite: 'hello', apiToken: e.ds.token, botId: 'bot-main' })).message).toContain('邀请链接')
    expect((await connector.connect({ invite: LINK(e.ms.url), botId: 'bot-main' })).message).toContain('令牌')
    expect((await connector.connect({ invite: LINK(e.ms.url), apiToken: 'bad', botId: 'bot-main' })).message).toContain('令牌')
    expect((await connector.connect({ invite: LINK(e.ms.url), apiToken: e.ds.token, botId: 'no-such' })).message).toContain('找不到')
    expect(e.ms.redeemed).toEqual([])
  })

  it('配置文件里写了接入信息：页面只看状态，不让改', async () => {
    const { e, connector } = await setup({ config: { mothershipUrl: 'http://127.0.0.1:1', bindings: [{ localBotId: BOT.local, motherBotId: 'review-alice' }] } })
    expect(connector.status()).toMatchObject({ mode: 'managed', mothershipUrl: 'http://127.0.0.1:1', bindings: [{ localBotId: BOT.local, motherBotId: 'review-alice' }] })
    expect((await connector.connect({ invite: LINK(e.ms.url), apiToken: e.ds.token, botId: 'bot-main' })).message).toContain('配置文件')
    expect(e.ms.redeemed).toEqual([])
  })

  it('令牌已写进 Secrets 之前就失败（Secrets 开了加密）：说清楚，邀请码已经用掉，可以「再试一次」', async () => {
    const { e, connector } = await setup()
    writeFileSync(join(e.dsHome, 'secrets.json'), JSON.stringify({ encrypted: true, ciphertext: 'x' }))
    const r = await connector.connect({ invite: LINK(e.ms.url), apiToken: e.ds.token, botId: 'bot-main' })
    expect(r.ok).toBe(false)
    expect(r.message).toContain('静态加密')
    expect(e.store.loadConnection()).toBeDefined() // 兑换成功了，结果已经存下
    writeFileSync(join(e.dsHome, 'secrets.json'), JSON.stringify({ version: 1, secrets: [] }))
    const again = await connector.finish()
    expect(again.ok).toBe(true)
    expect(e.store.loadPending()).toBeDefined()
    expect(JSON.parse(readFileSync(join(e.dsHome, 'secrets.json'), 'utf8')).secrets[0].name).toBe(SECRET)
  })
})

describe('DS Bot 本机接口地址', () => {
  it('每次请求现找：DS Bot 比插件晚起来（先找不到、后来有了）也跟得上', async () => {
    const { e } = await setup()
    const cfg = parseConfig({ stateDir: e.stateDir, dsBot: { home: e.dsHome }, logFile: false }, {})
    expect(cfg.dsBot.apiUrlNow()).toBe('http://127.0.0.1:17830') // 还没有 api-endpoint.json：默认
    writeFileSync(join(e.dsHome, 'api-endpoint.json'), JSON.stringify({ pid: process.pid, baseUrl: e.ds.url }))
    expect(cfg.dsBot.apiUrlNow()).toBe(e.ds.url)
    expect(parseConfig({ stateDir: e.stateDir, dsBot: { home: e.dsHome, apiUrl: 'http://127.0.0.1:1/' }, logFile: false }, {}).dsBot.apiUrlNow()).toBe('http://127.0.0.1:1') // 明写的优先
  })

  it('没明写就按 api-endpoint.json 找（进程还活着才信）；写了就用写的', async () => {
    const { e } = await setup()
    expect(discoverApiUrl(e.dsHome)).toBeUndefined()
    writeFileSync(join(e.dsHome, 'api-endpoint.json'), JSON.stringify({ version: 1, pid: process.pid, baseUrl: 'http://127.0.0.1:18071', mcpUrl: 'http://127.0.0.1:18071/mcp' }))
    expect(discoverApiUrl(e.dsHome)).toBe('http://127.0.0.1:18071')
    writeFileSync(join(e.dsHome, 'api-endpoint.json'), JSON.stringify({ pid: 999999, baseUrl: 'http://127.0.0.1:18071' }))
    expect(discoverApiUrl(e.dsHome)).toBeUndefined()
    writeFileSync(join(e.dsHome, 'api-endpoint.json'), JSON.stringify({ pid: process.pid, baseUrl: 'http://evil.example:80' }))
    expect(discoverApiUrl(e.dsHome)).toBeUndefined() // 只信本机地址
    mkdirSync(e.dsHome, { recursive: true })
  })
})
