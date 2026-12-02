import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseConfig } from '../src/config.ts'
import { CAPABILITY_NAME, applyPendingCapability, capabilityRequestText, createConnector, discoverApiUrl, parseInvite, redeemMessage } from '../src/connect.ts'
import type { Connector } from '../src/connect.ts'
import { defaultSecretName } from '../src/dsfiles.ts'
import { HttpFailure } from '../src/types.ts'
import { BOT, makeEnv } from './helpers.ts'
import type { Env } from './helpers.ts'

const LINK = (ms: string, code = 'msi_abcdef123456') => `${ms}/join/${code}`
const DS_BOT = { id: 'bot-main', name: '主助手', role: '我的主 bot', isMain: true }
const SECRET = defaultSecretName('zhang-san-bot')
const CAP_URL = (ms: string) => `${ms}/mcp`

/** 假装 bot 照消息里的要求挂上了能力（DS Bot 把整份 state.json 写回去）。 */
function mount(dsHome: string, botId: string, name: string, url: string, secretName: string): void {
  const path = join(dsHome, 'state.json')
  const state = JSON.parse(readFileSync(path, 'utf8'))
  state.capabilities ??= { items: {} }
  state.capabilities.items[name] = { name, kind: 'mcp', transport: 'streamable-http', url, headers: { Authorization: `Bearer \${DSH_SECRET_${secretName}}` }, createdBy: botId }
  state.bots[botId].capabilities = [...new Set([...(state.bots[botId].capabilities ?? []), name])]
  writeFileSync(path, JSON.stringify(state))
}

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

/** 还没接入的状态（配置里什么都没写）：假母舰 + 假 DS Bot（主 bot 叫「主助手」）。bot 会照请求挂能力（botMounts=false 时不挂）。 */
async function setup(o: { botMounts?: boolean; config?: Record<string, unknown>; waitMs?: number } = {}): Promise<Setup> {
  const holder: { e?: Env } = {}
  const e = await makeEnv({
    login: false,
    extraBots: [DS_BOT],
    dsOnMessage: m => {
      if (o.botMounts !== false && m.text.includes('save_capability')) mount(holder.e!.dsHome, m.botId, CAPABILITY_NAME, CAP_URL(holder.e!.ms.url), SECRET)
    }
  })
  holder.e = e
  env = e
  e.ms.addInvite('msi_abcdef123456', { botId: 'zhang-san-bot', owner: 'zhang', ownerName: '张三', role: 'dev' })
  const cfg = parseConfig({ stateDir: e.stateDir, dsBot: { home: e.dsHome, apiUrl: e.ds.url }, logFile: false, ...(o.config ?? {}) }, {})
  const reload = vi.fn()
  const connector = createConnector({ cfg, store: e.store, log: x => e.logs.push(x), reload, runtimeStatus: () => [], capabilityWaitMs: o.waitMs ?? 300, capabilityPollMs: 10 })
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
    expect(off.message).toContain('打开 API')
  })

  it('令牌对：列出 bot，主 bot 带标记（页面默认选它）；令牌没有被保存', async () => {
    const { e, connector } = await setup()
    const r = await connector.check({ apiToken: e.ds.token })
    expect(r.ok).toBe(true)
    expect(r.bots).toEqual(expect.arrayContaining([{ id: 'bot-main', name: '主助手', isMain: true }, { id: BOT.localId, name: BOT.local, isMain: false }]))
    expect(existsSync(join(e.stateDir, 'ds-bot-api.token'))).toBe(false)
  })
})

describe('「接入母舰」：接入（方法 A：bot 自己挂能力）', () => {
  it('成功：兑换（名字和说明取 DS Bot 里的）、凭据和接入结果落盘、令牌进 Secrets、挂上能力、运行时重启；令牌不回显', async () => {
    const { e, connector, reload } = await setup()
    const r = await connector.connect({ invite: LINK(e.ms.url), apiToken: e.ds.token, botId: 'bot-main' })
    expect(r).toMatchObject({ ok: true, message: '已接入。' })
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
    // 请 bot 挂能力的那条消息：chat，里面有地址和令牌引用（不是令牌本身）
    expect(e.ds.sent).toHaveLength(1)
    const msg = e.ds.sent[0]!
    expect(msg).toMatchObject({ botId: 'bot-main', mode: 'chat' })
    expect(msg.text).toContain('save_capability')
    expect(msg.text).toContain('attach_capability')
    expect(msg.text).toContain(CAP_URL(e.ms.url))
    expect(msg.text).toContain(`\${DSH_SECRET_${SECRET}}`)
    expect(msg.text).not.toContain(cred.token)
    expect(e.store.loadPending()).toBeUndefined()
    // 状态
    expect(reload).toHaveBeenCalledTimes(1)
    const st = connector.status()
    expect(st).toMatchObject({ mode: 'connected', mothershipUrl: e.ms.url, hasApiToken: true, bindings: [{ localBotId: 'bot-main', localBotName: '主助手', motherBotId: 'zhang-san-bot', owner: 'zhang', ownerName: '张三', capability: 'ok', tokenDaysLeft: 30 }] })
    expect(JSON.stringify(st) + JSON.stringify(r)).not.toContain(cred.token)
    expect(JSON.stringify(st) + JSON.stringify(r)).not.toContain(e.ds.token)
  })

  it('第二次接入（重新接入）：令牌用存过的，不用再填；能力已经在就不再打扰 bot', async () => {
    const { e, connector } = await setup()
    await connector.connect({ invite: LINK(e.ms.url), apiToken: e.ds.token, botId: 'bot-main' })
    e.ms.addInvite('msi_second00001', { botId: 'zhang-san-bot', owner: 'zhang' })
    const again = await connector.connect({ invite: LINK(e.ms.url, 'msi_second00001'), botId: 'bot-main' })
    expect(again.ok).toBe(true)
    expect(e.ds.sent).toHaveLength(1) // 能力还在，不重复发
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

describe('「接入母舰」：方法 B（bot 没能挂上，下次启动时补）', () => {
  it('A 没成功：记下待完成，告诉成员「退出并重新打开一次 App」；启动时（DS Bot 还没拿 state.lock）补上', async () => {
    const { e, connector } = await setup({ botMounts: false })
    const r = await connector.connect({ invite: LINK(e.ms.url), apiToken: e.ds.token, botId: 'bot-main' })
    expect(r.ok).toBe(true)
    expect(r.message).toContain('退出并重新打开')
    expect(e.store.loadPending()).toMatchObject({ botId: 'bot-main', name: 'mothership', url: CAP_URL(e.ms.url), secretName: SECRET })
    expect(connector.status().bindings[0]!.capability).toBe('pending-restart')

    // DS Bot 已经在跑（state.lock 有效）：不动 state.json
    const lock = join(e.dsHome, 'state.lock')
    writeFileSync(lock, JSON.stringify({ pid: process.pid }))
    expect(applyPendingCapability({ store: e.store, dsHome: e.dsHome, log: () => {} })).toBe('running')
    expect(e.store.loadPending()).toBeDefined()
    expect(JSON.parse(readFileSync(join(e.dsHome, 'state.json'), 'utf8')).capabilities?.items?.mothership).toBeUndefined()

    // 下次启动：锁不在，补上
    writeFileSync(lock, '')
    ;(await import('node:fs')).unlinkSync(lock)
    expect(applyPendingCapability({ store: e.store, dsHome: e.dsHome, log: () => {} })).toBe('done')
    expect(e.store.loadPending()).toBeUndefined()
    const state = JSON.parse(readFileSync(join(e.dsHome, 'state.json'), 'utf8'))
    expect(state.capabilities.items.mothership).toMatchObject({ kind: 'mcp', transport: 'streamable-http', url: CAP_URL(e.ms.url), headers: { Authorization: `Bearer \${DSH_SECRET_${SECRET}}` } })
    expect(state.bots['bot-main'].capabilities).toContain('mothership')
    expect(state.bots[BOT.localId].capabilities).toEqual([])
    expect(connector.status().bindings[0]!.capability).toBe('ok')
    expect(applyPendingCapability({ store: e.store, dsHome: e.dsHome, log: () => {} })).toBe('none')
  })

  it('bot 把地址写错了：以 state.json 里的结果为准，当作没成功，走 B', async () => {
    const holder: { e?: Env } = {}
    const { e, connector } = await setup({ botMounts: false })
    holder.e = e
    e.ds.sent.length = 0
    const state0 = JSON.parse(readFileSync(join(e.dsHome, 'state.json'), 'utf8'))
    state0.capabilities = { items: { mothership: { name: 'mothership', kind: 'mcp', transport: 'streamable-http', url: 'http://wrong.example/mcp', headers: { Authorization: 'Bearer x' } } } }
    state0.bots['bot-main'].capabilities = ['mothership']
    writeFileSync(join(e.dsHome, 'state.json'), JSON.stringify(state0))
    const r = await connector.connect({ invite: LINK(e.ms.url), apiToken: e.ds.token, botId: 'bot-main' })
    expect(r.message).toContain('重新打开')
    expect(e.store.loadPending()).toBeDefined()
  })

  it('「再试一次」：能力后来挂上了就清掉待办', async () => {
    const { e, connector } = await setup({ botMounts: false })
    await connector.connect({ invite: LINK(e.ms.url), apiToken: e.ds.token, botId: 'bot-main' })
    mount(e.dsHome, 'bot-main', 'mothership', CAP_URL(e.ms.url), SECRET)
    const r = await connector.finish()
    expect(r).toMatchObject({ ok: true, message: '已接入。' })
    expect(e.store.loadPending()).toBeUndefined()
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
    expect((await connector.finish()).ok).toBe(true)
  })
})

describe('DS Bot 本机接口地址', () => {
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

  it('请 bot 挂能力的消息：参数写死、可复制，不含令牌', () => {
    const t = capabilityRequestText({ name: 'mothership', url: 'http://m/mcp', secretName: 'MOTHERSHIP_TOKEN_X' })
    expect(t).toContain('"url":"http://m/mcp"')
    expect(t).toContain('Bearer ${DSH_SECRET_MOTHERSHIP_TOKEN_X}')
    expect(t.split('\n').length).toBeLessThanOrEqual(5)
  })
})
