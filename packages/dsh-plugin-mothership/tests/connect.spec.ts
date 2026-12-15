import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseConfig } from '../src/config.ts'
import { applyMessage, applyPendingCapability, cleanPersonName, createConnector, parseInvite, redeemMessage } from '../src/connect.ts'
import type { Connector } from '../src/connect.ts'
import { defaultSecretName, discoverApiUrl } from '../src/dsfiles.ts'
import { provisionApiToken } from '../src/apitoken.ts'
import { HttpFailure } from '../src/types.ts'
import { PLUGIN_VERSION } from '../src/version.ts'
import { BOT, makeDsState, makeEnv } from './helpers.ts'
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
  kick: ReturnType<typeof vi.fn>
  sessionMcp: { state: string; mounted: number; error: string | undefined; synced: number }
}

/** 还没接入的状态（配置里什么都没写）：假母舰 + 假 DS Bot 的 state.json（主 bot 叫「主助手」，另有「审核员」）。 */
async function setup(o: { config?: Record<string, unknown>; dsBotVersion?: string | null; preset?: string; onlyBot?: boolean; withToken?: boolean } = {}): Promise<Setup> {
  const e = await makeEnv({ login: false, extraBots: [DS_BOT] })
  env = e
  e.ms.addInvite('msi_abcdef123456', { botId: 'zhang-san-bot', owner: 'zhang', ownerName: '张三', role: 'dev' })
  if (o.onlyBot) {
    const path = join(e.dsHome, 'state.json')
    const state = JSON.parse(readFileSync(path, 'utf8'))
    delete state.bots[BOT.localId]
    writeFileSync(path, JSON.stringify(state))
  }
  const cfg = parseConfig({ stateDir: e.stateDir, dsBot: { home: e.dsHome, apiUrl: e.ds.url }, logFile: false, ...(o.config ?? {}) }, {})
  if (o.withToken) provisionApiToken({ dsHome: e.dsHome, stateDir: e.stateDir, dsBotVersion: '0.4.3', store: e.store, log: () => {} })
  const reload = vi.fn()
  const kick = vi.fn()
  const sessionMcp = { state: 'ready', mounted: 0, error: undefined as string | undefined, synced: 0 }
  const connector = createConnector({ cfg, store: e.store, log: x => e.logs.push(x), reload, kickApproval: kick, sessionMcp: { status: () => ({ state: sessionMcp.state, mounted: sessionMcp.mounted, ...(sessionMcp.error ? { error: sessionMcp.error } : {}) }), sync: () => void (sessionMcp.synced += 1) }, runtimeStatus: () => [], dsBotVersion: () => (o.dsBotVersion === undefined ? '0.4.3' : o.dsBotVersion), machine: () => '小王的MacBook', versions: () => ({ plugin: '0.4.1', dsh: '0.2.3-alpha.2', dsBot: '0.4.3' }), ...(o.preset ? { preset: { mothershipUrl: o.preset } } : { preset: {} }) })
  return { e, connector, reload, kick, sessionMcp }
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

  it('兑换 / 申请失败的话：各一句人话，不带技术词', () => {
    const f = (status: number) => redeemMessage(new HttpFailure('x', status, undefined), 'https://m')
    expect(f(404)).toMatch(/无效/)
    expect(f(410)).toMatch(/用过|过期|作废/)
    expect(f(409)).toMatch(/同名|占用/)
    expect(f(429)).toMatch(/频繁/)
    expect(f(503)).toMatch(/稍后/)
    expect(redeemMessage(new Error('fetch failed'), 'https://m')).toContain('https://m')
    for (const s of [404, 410, 409, 429, 503]) expect(f(s)).not.toMatch(/HTTP|token|API|JSON|\d{3}/)
    const a = (status: number) => applyMessage(new HttpFailure('x', status, undefined), 'https://m')
    expect(a(429)).toMatch(/频繁/)
    expect(a(404)).toContain('邀请链接')
    expect(a(500)).toMatch(/稍后/)
    expect(applyMessage(new Error('fetch failed'), 'https://m')).toContain('https://m')
  })

  it('母舰给的错误码（body.error）：每种一句人话，互不相同，不带技术词', () => {
    const e = (status: number, error: string, message?: string) => new HttpFailure('x', status, { error, ...(message ? { message } : {}) })
    const redeem = (status: number, error: string, message?: string) => redeemMessage(e(status, error, message), 'https://m')
    const all = [redeem(404, 'invalid_invite'), redeem(410, 'invite_used'), redeem(410, 'invite_expired'), redeem(410, 'invite_revoked'), redeem(409, 'bot_id_taken'), redeem(429, 'rate_limited'), redeem(429, 'apply_full')]
    expect(new Set(all).size).toBe(all.length)
    expect(redeem(410, 'invite_used')).toContain('名额')
    expect(redeem(410, 'invite_expired')).toContain('过期')
    expect(redeem(410, 'invite_revoked')).toContain('作废')
    expect(redeem(429, 'apply_full')).toContain('等管理员审核的人太多')
    expect(redeem(400, 'bad_request', '名字太长')).toContain('名字太长')
    expect(redeem(400, 'bad_request')).toContain('1～32')
    const apply = (status: number, error: string, message?: string) => applyMessage(e(status, error, message), 'https://m')
    expect(apply(403, 'apply_disabled')).toContain('不开放申请')
    expect(apply(429, 'apply_full')).toContain('等管理员审核的人太多')
    expect(apply(429, 'rate_limited')).toContain('太频繁')
    expect(apply(400, 'bad_request', '角色「x」不在清单里')).toContain('角色「x」不在清单里')
    expect(apply(400, 'bad_request')).toContain('1～32')
    for (const m of [...all, apply(403, 'apply_disabled'), apply(429, 'apply_full'), apply(400, 'bad_request')]) expect(m).not.toMatch(/HTTP|token|API|JSON|apply_|invite_|\d{3}/)
  })

  it('人名：压成一行、去控制字符、最多 32 字；空的不要', () => {
    expect(cleanPersonName('  张三\n  ')).toBe('张三')
    expect(cleanPersonName('a'.repeat(50))).toHaveLength(32)
    expect(cleanPersonName('   ')).toBeUndefined()
    expect(cleanPersonName(5)).toBeUndefined()
  })
})

describe('页面状态：bot 来自 state.json，不用问 DS Bot 本机 API', () => {
  it('列出 bot、默认主 bot；预置地址只在有时出现；能自动建令牌（0.4.3）就不要成员填', async () => {
    const { connector } = await setup()
    const st = connector.status()
    expect(st).toMatchObject({ mode: 'pending', bots: expect.arrayContaining([{ id: 'bot-main', name: '主助手', isMain: true, bound: false }, { id: BOT.localId, name: BOT.local, isMain: false, bound: false }]), defaultBotId: 'bot-main', needsApiToken: false, disconnecting: false, canAdd: false })
    expect(st).not.toHaveProperty('presetUrl')
    const withPreset = (await setup({ preset: 'https://ms.example.com/' })).connector.status()
    expect(withPreset.presetUrl).toBe('https://ms.example.com')
    expect((await setup({ preset: 'ftp://nope' })).connector.status()).not.toHaveProperty('presetUrl')
  })

  it('DS Bot 不在验证过的名单（0.4.3、0.4.5、0.4.6、0.4.7、0.4.9）里又没有可用令牌：才让成员自己填令牌；有可用令牌就不用；状态带验证过的版本名单', async () => {
    expect((await setup({ dsBotVersion: '0.4.3' })).connector.status().needsApiToken).toBe(false)
    expect((await setup({ dsBotVersion: '0.4.5' })).connector.status().needsApiToken).toBe(false)
    expect((await setup({ dsBotVersion: '0.4.8' })).connector.status().needsApiToken).toBe(true)
    expect((await setup({ dsBotVersion: '0.4.6' })).connector.status().needsApiToken).toBe(false)
    expect((await setup({ dsBotVersion: '0.4.7' })).connector.status().needsApiToken).toBe(false)
    expect((await setup({ dsBotVersion: '0.4.5' })).connector.status().supportedDsBot).toEqual(['0.4.3', '0.4.5', '0.4.6', '0.4.7', '0.4.9'])
    expect((await setup({ dsBotVersion: '0.5.0' })).connector.status().needsApiToken).toBe(true)
    expect((await setup({ dsBotVersion: null })).connector.status().needsApiToken).toBe(true)
    expect((await setup({ dsBotVersion: '0.5.0', withToken: true })).connector.status().needsApiToken).toBe(false)
  })
})

describe('页面上的版本和 bot 名字', () => {
  it('状态里带插件、DSH、DS Bot 的版本（拿不准是 null）；默认取插件版本常量', async () => {
    const { e, connector } = await setup()
    expect(connector.status().versions).toEqual({ plugin: '0.4.1', dsh: '0.2.3-alpha.2', dsBot: '0.4.3' })
    const cfg = parseConfig({ stateDir: e.stateDir, dsBot: { home: e.dsHome, apiUrl: e.ds.url }, logFile: false }, {})
    const real = createConnector({ cfg, store: e.store, log: () => {}, reload: () => {}, runtimeStatus: () => [], preset: {} }).status().versions
    expect(real.plugin).toBe(PLUGIN_VERSION)
    expect(real.dsBot).toBeNull() // 测试环境里没有装 ds-bot：不乱猜
  })

  it('「本机 bot」显示 DS Bot 里现在的名字：成员改名后跟着变（按记下的 bot id 找）；找不到 bot / 读不了 state.json 才用接入时记下的名字', async () => {
    const { e, connector } = await setup()
    await connector.connect({ invite: LINK(e.ms.url), botId: 'bot-main' })
    const shown = () => connector.status().bindings[0]!.localBotName
    expect(shown()).toBe('主助手')
    const path = join(e.dsHome, 'state.json')
    const state = JSON.parse(readFileSync(path, 'utf8'))
    state.bots['bot-main'].name = '主助手-001' // 成员在 DS Bot 里改了名
    writeFileSync(path, JSON.stringify(state))
    expect(shown()).toBe('主助手-001')
    expect(e.store.loadConnection()!.localBotName).toBe('主助手') // 记下的没动，只是显示用现在的
    delete state.bots['bot-main'] // bot 被删了
    writeFileSync(path, JSON.stringify(state))
    expect(shown()).toBe('主助手')
    writeFileSync(path, '{broken') // 读不了
    expect(shown()).toBe('主助手')
  })

  it('配置文件管理的（localBotId 写的是名字）也显示现在的名字', async () => {
    const m = await setup({ config: { mothershipUrl: 'http://127.0.0.1:1', bindings: [{ localBotId: BOT.local, motherBotId: 'review-alice' }] } })
    expect(m.connector.status().bindings[0]!.localBotName).toBe(BOT.local)
    m.e.store.saveLocalId(BOT.local, BOT.localId)
    const path = join(m.e.dsHome, 'state.json')
    const state = JSON.parse(readFileSync(path, 'utf8'))
    state.bots[BOT.localId].name = '审核员-新'
    writeFileSync(path, JSON.stringify(state))
    expect(m.connector.status().bindings[0]!.localBotName).toBe('审核员-新')
  })
})

describe('用邀请链接接入', () => {
  it('成功：兑换（名字和说明取 state.json 里的）、凭据和接入结果落盘、令牌进 Secrets、记下待挂能力；不需要成员的 DS Bot 令牌；不打扰 bot', async () => {
    const { e, connector, reload } = await setup()
    const r = await connector.connect({ invite: LINK(e.ms.url), botId: 'bot-main' })
    expect(r.ok).toBe(true)
    expect(r.message).toContain('退出并重新打开')
    expect(e.ms.redeemed).toEqual([{ code: 'msi_abcdef123456', name: '主助手', description: '我的主 bot' }])
    const cred = e.store.loadCredentials('bot-main')!
    expect(cred).toMatchObject({ motherBotId: 'zhang-san-bot', owner: 'zhang', ownerName: '张三', role: 'dev', mothershipUrl: e.ms.url })
    expect(statSync(join(e.stateDir, 'bindings', 'bot-main.json')).mode & 0o777).toBe(0o600)
    expect(e.store.loadConnection()).toMatchObject({ mothershipUrl: e.ms.url, localBotId: 'bot-main', localBotName: '主助手', motherBotId: 'zhang-san-bot', capability: 'mothership', tokenSecret: SECRET })
    const secrets = JSON.parse(readFileSync(join(e.dsHome, 'secrets.json'), 'utf8')).secrets
    expect(secrets.find((s: { name: string }) => s.name === SECRET)).toMatchObject({ value: cred.token, scope: ['bot-main'] })
    expect(e.store.loadPending()).toMatchObject({ botId: 'bot-main', name: 'mothership', url: CAP_URL(e.ms.url), secretName: SECRET })
    expect(e.ds.sent).toEqual([])
    expect(JSON.parse(readFileSync(join(e.dsHome, 'state.json'), 'utf8')).capabilities?.items?.mothership).toBeUndefined()
    // 本机 API 令牌要等下次启动才建：现在没有，先不起运行时（起了也唤醒不了 bot）
    expect(existsSync(join(e.stateDir, 'ds-bot-api.token'))).toBe(false)
    expect(reload).not.toHaveBeenCalled()
    expect(e.logs.some(l => l.ev === 'connect.runtime-deferred')).toBe(true)
    const st = connector.status()
    expect(st).toMatchObject({ mode: 'connected', mothershipUrl: e.ms.url, bindings: [{ localBotId: 'bot-main', localBotName: '主助手', motherBotId: 'zhang-san-bot', ownerName: '张三', capability: 'pending-restart', tokenDaysLeft: 30 }] })
    expect(JSON.stringify(st) + JSON.stringify(r)).not.toContain(cred.token)
  })

  it('已经有可用的本机 API 令牌：运行时马上起来', async () => {
    const { e, connector, reload } = await setup({ withToken: true })
    await connector.connect({ invite: LINK(e.ms.url), botId: 'bot-main' })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('只有一个 bot 时不用选：不传 botId 就是它；多个时默认主 bot；传了不存在的报错', async () => {
    const one = await setup({ onlyBot: true })
    expect(one.connector.status().bots).toHaveLength(1)
    await one.connector.connect({ invite: LINK(one.e.ms.url) })
    expect(one.e.store.loadConnection()!.localBotId).toBe('bot-main')
    await one.e.close()
    const many = await setup()
    await many.connector.connect({ invite: LINK(many.e.ms.url) })
    expect(many.e.store.loadConnection()!.localBotId).toBe('bot-main') // 主 bot
    await many.e.close()
    const bad = await setup()
    expect((await bad.connector.connect({ invite: LINK(bad.e.ms.url), botId: 'no-such' })).message).toContain('找不到')
    expect(bad.e.ms.redeemed).toEqual([])
  })

  it('群邀请：第一次返回 person_name_required，让成员填名字；带上 personName 再提交就成功', async () => {
    const { e, connector } = await setup()
    e.ms.addInvite('msi_group00000001', { botId: 'zhang-san-bot', owner: 'zhang', group: true })
    const first = await connector.connect({ invite: LINK(e.ms.url, 'msi_group00000001'), botId: 'bot-main' })
    expect(first).toMatchObject({ ok: false, code: 'person_name_required' })
    expect(first.message).toContain('你的名字')
    expect(e.store.loadConnection()).toBeUndefined()
    const second = await connector.connect({ invite: LINK(e.ms.url, 'msi_group00000001'), botId: 'bot-main', personName: '  张三\n ' })
    expect(second.ok).toBe(true)
    expect(e.ms.redeemed).toEqual([expect.objectContaining({ code: 'msi_group00000001', personName: '张三' })])
    expect(e.store.loadConnection()).toBeDefined()
  })

  it('要管理员审核的邀请（202）：记下等审核，通知审核轮询；不写凭据', async () => {
    const { e, connector, kick } = await setup()
    e.ms.addInvite('msi_review0000001', { botId: 'zhang-san-bot', owner: 'zhang', group: true, review: true })
    const r = await connector.connect({ invite: LINK(e.ms.url, 'msi_review0000001'), botId: 'bot-main', personName: '李四' })
    expect(r).toMatchObject({ ok: true, message: '已提交，等管理员审核。', status: { mode: 'awaiting', approval: { kind: 'invite', state: 'waiting', personName: '李四', mothershipUrl: e.ms.url } } })
    expect(kick).toHaveBeenCalledTimes(1)
    expect(e.store.loadApproval()).toMatchObject({ kind: 'invite', status: 'waiting', localBotId: 'bot-main', personName: '李四', interval: 1 })
    expect(e.store.loadConnection()).toBeUndefined()
    expect(e.store.listCredentials()).toEqual([])
  })

  it('头像：state.json 里上传过图的会带给母舰', async () => {
    const { e, connector } = await setup()
    const png = `data:image/png;base64,${Buffer.from('fake-image').toString('base64')}`
    const path = join(e.dsHome, 'state.json')
    const state = JSON.parse(readFileSync(path, 'utf8'))
    state.bots['bot-main'].avatar = { image: png }
    writeFileSync(path, JSON.stringify(state))
    await connector.connect({ invite: LINK(e.ms.url), botId: 'bot-main' })
    expect(e.ms.redeemed[0]!.avatar).toBe(png)
  })

  it('邀请码无效 / 已用 / 名字被占 / 太频繁 / 连不上：一句人话；什么都没存', async () => {
    const { e, connector, reload } = await setup({ withToken: true })
    e.ms.addInvite('msi_taken0000001', { botId: 'x' })
    e.ms.failInvite('msi_taken0000001', 409)
    e.ms.addInvite('msi_busy00000001', { botId: 'y' })
    e.ms.failInvite('msi_busy00000001', 429)
    const go = (code: string, url = e.ms.url) => connector.connect({ invite: LINK(url, code), botId: 'bot-main' })
    expect((await go('msi_doesnotexist1')).message).toMatch(/无效/)
    expect((await go('msi_taken0000001')).message).toMatch(/同名|占用/)
    expect((await go('msi_busy00000001')).message).toMatch(/频繁/)
    expect((await go('msi_abcdef123456')).ok).toBe(true)
    expect((await go('msi_abcdef123456')).message).toContain('已经接入') // 这个 bot 已经接入了：不能再选它
    expect(connector.disconnect().ok).toBe(true) // 断开后它又空出来了：同一个邀请码再用，母舰说名额用完了
    expect((await go('msi_abcdef123456')).message).toContain('名额')
    expect((await go('msi_whatever0001', 'http://127.0.0.1:9')).message).toContain('http://127.0.0.1:9')
    expect(reload).toHaveBeenCalledTimes(2) // 接入一次、断开一次
  })

  it('邀请链接看不懂：不去碰母舰；配置文件里写了接入信息：页面只看状态，不让改', async () => {
    const { e, connector } = await setup()
    expect((await connector.connect({ invite: 'hello', botId: 'bot-main' })).message).toContain('邀请链接')
    expect(e.ms.redeemed).toEqual([])
    const m = await setup({ config: { mothershipUrl: 'http://127.0.0.1:1', bindings: [{ localBotId: BOT.local, motherBotId: 'review-alice' }] } })
    expect(m.connector.status()).toMatchObject({ mode: 'managed', mothershipUrl: 'http://127.0.0.1:1', bindings: [{ localBotId: BOT.local, motherBotId: 'review-alice' }] })
    // 配置里写的绑定页面不能断开；再接入另一个 bot 只能接同一个母舰、选还没接入的 bot
    expect((await m.connector.connect({ invite: LINK(m.e.ms.url), botId: 'bot-main' })).message).toContain('只能接入同一个母舰')
    expect((await m.connector.apply({ personName: '张三' })).message).toContain('连不上母舰') // 配置里只绑了一个 bot，还有别的 bot 可以接：走到去连配置里的母舰（这里是个连不上的假地址）
    expect((await m.connector.apply({ personName: '张三', botId: BOT.localId })).message).toContain('已经接入') // 配置里绑了的那个不能再选
    expect(m.connector.disconnect({ botId: BOT.local }).message).toContain('配置文件')
  })

  it('Secrets 开了加密：说清楚，邀请码已经用掉，可以「再试一次」', async () => {
    const { e, connector } = await setup()
    writeFileSync(join(e.dsHome, 'secrets.json'), JSON.stringify({ encrypted: true, ciphertext: 'x' }))
    const r = await connector.connect({ invite: LINK(e.ms.url), botId: 'bot-main' })
    expect(r.ok).toBe(false)
    expect(r.message).toContain('静态加密')
    expect(e.store.loadConnection()).toBeDefined()
    writeFileSync(join(e.dsHome, 'secrets.json'), JSON.stringify({ version: 1, secrets: [] }))
    expect((await connector.finish()).ok).toBe(true)
    expect(e.store.loadPending()).toBeDefined()
  })
})

describe('手动令牌（DS Bot 版本不在验证过的名单里、不能自动建）', () => {
  it('要填令牌：没填 / 不对 / DS Bot 的接口没开 各一句人话；对了才接入并存进 stateDir（0600）', async () => {
    const { e, connector, reload } = await setup({ dsBotVersion: '0.5.0' })
    const go = (apiToken?: string) => connector.connect({ invite: LINK(e.ms.url), botId: 'bot-main', ...(apiToken ? { apiToken } : {}) })
    expect((await go()).message).toContain('令牌')
    const bad = await go('wrong')
    expect(bad.message).toContain('令牌不对')
    expect(e.ms.redeemed).toEqual([])
    const good = await go(e.ds.token)
    expect(good.ok).toBe(true)
    expect(readFileSync(join(e.stateDir, 'ds-bot-api.token'), 'utf8').trim()).toBe(e.ds.token)
    expect(statSync(join(e.stateDir, 'ds-bot-api.token')).mode & 0o777).toBe(0o600)
    expect(reload).toHaveBeenCalledTimes(1) // 有令牌，运行时马上起
    await e.ds.close()
    expect(connector.disconnect().ok).toBe(true) // 同一个 bot 要先断开才能再接入
    e.ms.addInvite('msi_again000000001', { botId: 'zhang-san-bot' })
    const off = await connector.connect({ invite: LINK(e.ms.url, 'msi_again000000001'), botId: 'bot-main', apiToken: 'other-token' })
    expect(off.message).toBe('连不上 DS Bot：请到 DS Bot 设置 → Connect → API，打开 API 后再试。')
  })
})

describe('申请加入', () => {
  it('提交：mode=apply、申请人名字和电脑名、名字 / 说明、想要的角色；记下等审核；通知轮询', async () => {
    const { e, connector, kick } = await setup({ preset: undefined })
    e.ms.addInvite('x', { botId: 'unused' })
    // device/start：假母舰按设备码逻辑回答
    const r = await connector.apply({ mothershipUrl: e.ms.url, personName: ' 王小明 ', role: 'dev', botId: 'bot-main' })
    expect(r).toMatchObject({ ok: true, message: '已提交，等管理员审核。', status: { mode: 'awaiting', approval: { kind: 'apply', state: 'waiting', personName: '王小明' } } })
    expect(e.ms.deviceStarts).toHaveLength(1)
    expect(e.ms.deviceStarts[0]).toMatchObject({ mode: 'apply', applicant: { personName: '王小明', machine: '小王的MacBook' }, profile: { displayName: '主助手', description: '我的主 bot', role: 'dev' }, client: { name: 'bot-team-dsh-mothership' }, localBotId: 'bot-main' })
    expect(e.ms.deviceStarts[0]).not.toHaveProperty('displayName') // 名字、说明、头像、角色都在 profile 里
    expect(kick).toHaveBeenCalledTimes(1)
    const a = e.store.loadApproval()!
    expect(a).toMatchObject({ kind: 'apply', mothershipUrl: e.ms.url, localBotId: 'bot-main', localBotName: '主助手', personName: '王小明', role: 'dev', status: 'waiting', interval: 1 })
    expect(a.expiresAt).toBeGreaterThan(Date.now() + 500_000)
    expect(e.store.loadConnection()).toBeUndefined()
  })

  it('有预置地址：不用填也能申请；角色不选就不带；非法地址 / 没填名字 / 非法角色名：不去碰母舰', async () => {
    const { e, connector } = await setup({ preset: undefined })
    expect((await connector.apply({ personName: '王小明' })).message).toContain('母舰地址')
    expect((await connector.apply({ mothershipUrl: 'ftp://x', personName: '王小明' })).message).toContain('母舰地址')
    expect((await connector.apply({ mothershipUrl: e.ms.url, personName: '  ' })).message).toContain('你的名字')
    expect(e.ms.deviceStarts).toEqual([])
    await e.close()
    const p = await setup({ preset: undefined })
    const withPreset = createConnector({ cfg: parseConfig({ stateDir: p.e.stateDir, dsBot: { home: p.e.dsHome, apiUrl: p.e.ds.url }, logFile: false }, {}), store: p.e.store, log: () => {}, reload: () => {}, runtimeStatus: () => [], dsBotVersion: () => '0.4.3', preset: { mothershipUrl: `${p.e.ms.url}/` } })
    expect(withPreset.status().presetUrl).toBe(p.e.ms.url)
    const r = await withPreset.apply({ personName: '王小明', role: 'bad role!', botId: 'bot-main' })
    expect(r.ok).toBe(true)
    expect(p.e.ms.deviceStarts[0]).toMatchObject({ mode: 'apply' })
    expect((p.e.ms.deviceStarts[0] as { profile: Record<string, unknown> }).profile).not.toHaveProperty('role') // 角色名不合规：不带
  })

  it('申请失败：连不上 / 太频繁 各一句人话，什么都没记', async () => {
    const { e, connector } = await setup()
    const off = await connector.apply({ mothershipUrl: 'http://127.0.0.1:9', personName: '王小明', botId: 'bot-main' })
    expect(off.ok).toBe(false)
    expect(off.message).toContain('http://127.0.0.1:9')
    expect(e.store.loadApproval()).toBeUndefined()
  })

  it('申请被母舰拒绝（不开放 / 等审核的太多 / 太频繁）：一句人话，什么都没记', async () => {
    const { e, connector } = await setup()
    for (const [status, error, want] of [[403, 'apply_disabled', '不开放申请'], [429, 'apply_full', '人太多'], [429, 'rate_limited', '太频繁']] as const) {
      e.ms.failDeviceStart(status, error)
      const r = await connector.apply({ mothershipUrl: e.ms.url, personName: '王小明', botId: 'bot-main' })
      expect(r.ok).toBe(false)
      expect(r.message).toContain(want)
    }
    expect(e.store.loadApproval()).toBeUndefined()
  })

  it('邀请的各种失败按 body.error 说清楚（名额满 / 过期 / 作废 / 等审核的太多）', async () => {
    const { e, connector } = await setup()
    for (const [error, status, want] of [['invite_used', 410, '名额'], ['invite_expired', 410, '过期'], ['invite_revoked', 410, '作废'], ['apply_full', 429, '人太多']] as const) {
      e.ms.addInvite(`msi_${error}0000001`, { botId: 'x' })
      e.ms.failInvite(`msi_${error}0000001`, status, error)
      expect((await connector.connect({ invite: LINK(e.ms.url, `msi_${error}0000001`), botId: 'bot-main' })).message).toContain(want)
    }
  })

  it('取消 / 重新申请：清掉审核记录，回到首页', async () => {
    const { e, connector, kick } = await setup()
    await connector.apply({ mothershipUrl: e.ms.url, personName: '王小明', botId: 'bot-main' })
    expect(connector.status().mode).toBe('awaiting')
    expect(connector.cancel()).toMatchObject({ ok: true, status: { mode: 'pending' } })
    expect(e.store.loadApproval()).toBeUndefined()
    expect(kick).toHaveBeenCalledTimes(2)
  })

  it('审核通过（由后台轮询调 completeApproval）：和邀请兑换成功一样收尾，审核记录清掉', async () => {
    const { e, connector, reload } = await setup({ withToken: true })
    await connector.apply({ mothershipUrl: e.ms.url, personName: '王小明', botId: 'bot-main' })
    const a = e.store.loadApproval()!
    connector.completeApproval(a, { token: 'mst_from_review', botId: 'zhang-san-bot', owner: 'zhang', ownerName: '张三', role: 'dev', trust: 'local', expiresAt: null })
    expect(e.store.loadApproval()).toBeUndefined()
    expect(e.store.loadCredentials('bot-main')).toMatchObject({ token: 'mst_from_review', motherBotId: 'zhang-san-bot', ownerName: '张三' })
    expect(e.store.loadPending()).toBeDefined()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(connector.status()).toMatchObject({ mode: 'connected', bindings: [{ capability: 'pending-restart', tokenDaysLeft: null }] })
  })
})

describe('等审核期间改了名字（母舰后台还是旧昵称的 bug）', () => {
  it('已同步的基线是「申请时发给母舰的名字」，不是通过那一刻本机的名字：这样之后的资料同步会把新名字带过去', async () => {
    const { e, connector } = await setup({ withToken: true })
    await connector.apply({ mothershipUrl: e.ms.url, personName: '王小明', botId: 'bot-main' })
    expect(e.ms.deviceStarts[0]).toMatchObject({ profile: { displayName: '主助手' } })
    expect(e.store.loadApproval()!.sentProfile).toMatchObject({ name: '主助手' })
    makeDsState(e.dsHome, [{ id: 'bot-main', name: '新名字', role: '我的主 bot', isMain: true }, { id: 'bot-1', name: '审核员' }]) // 等审核时在 DS Bot 里改了名
    connector.completeApproval(e.store.loadApproval()!, { token: 'mst_from_review', botId: 'zhang-san-bot', owner: 'zhang', role: 'dev', trust: 'local', expiresAt: null })
    expect(e.store.loadProfile('bot-main')).toMatchObject({ name: '主助手' }) // 不是新名字：profileJob 看到本机是新名字、记录是主助手，就会 PATCH
  })

  it('待审记录里的 sentProfile 格式不对（缺字段 / 类型错 / 名字是空的 / 不是对象）：丢掉它、记录本身照旧，退回读本机，不会把错的基线写进资料同步', async () => {
    const { e, connector } = await setup({ withToken: true })
    await connector.apply({ mothershipUrl: e.ms.url, personName: '王小明', botId: 'bot-main' })
    const good = e.store.loadApproval()!
    expect(good.sentProfile).toMatchObject({ name: '主助手' })
    for (const bad of [{ name: '主助手' }, { name: 1, description: '', avatar: '' }, { name: '', description: '', avatar: '' }, 'x', null, []]) {
      e.store.saveApproval({ ...good, sentProfile: bad as never })
      const loaded = e.store.loadApproval()!
      expect(loaded.deviceCode).toBe(good.deviceCode) // 记录本身还在
      expect(loaded.sentProfile).toBeUndefined()
    }
    e.store.saveApproval({ ...good, sentProfile: { name: '主助手', description: '我的主 bot', avatar: '' } })
    expect(e.store.loadApproval()!.sentProfile).toEqual({ name: '主助手', description: '我的主 bot', avatar: '' })
  })

  it('老的待审记录（没有 sentProfile）退回读本机的名字，不出错', async () => {
    const { e, connector } = await setup({ withToken: true })
    const a = { version: 1 as const, kind: 'apply' as const, mothershipUrl: e.ms.url, deviceCode: 'd', interval: 1, expiresAt: Date.now() + 600_000, submittedAt: new Date().toISOString(), localBotId: 'bot-main', localBotName: '主助手', status: 'waiting' as const }
    connector.completeApproval(a, { token: 'mst_old', botId: 'zhang-san-bot', owner: 'zhang', role: 'dev', trust: 'local', expiresAt: null })
    expect(e.store.loadProfile('bot-main')).toMatchObject({ name: '主助手' })
  })
})

describe('母舰公开信息（角色清单）', () => {
  it('取到角色；取不到（404 / 连不上）说一句，不挡申请；没有地址要先填', async () => {
    const { e, connector } = await setup()
    e.ms.setPublicInfo({ name: '星河', roles: [{ key: 'dev', label: '开发' }, { key: 'ui', label: 'UI 设计' }, 'qa', { nope: 1 }] })
    expect(await connector.info({ mothershipUrl: e.ms.url })).toEqual({ ok: true, message: '', name: '星河', roles: [{ key: 'dev', label: '开发' }, { key: 'ui', label: 'UI 设计' }, { key: 'qa', label: 'qa' }], applyEnabled: true })
    e.ms.setPublicInfo({ name: '星河', roles: [], applyEnabled: false, version: '0.4.0' })
    expect(await connector.info({ mothershipUrl: e.ms.url })).toMatchObject({ ok: true, applyEnabled: false, message: expect.stringContaining('不开放申请加入') })
    e.ms.setPublicInfo()
    expect(await connector.info({ mothershipUrl: e.ms.url })).toMatchObject({ ok: false, roles: [], message: expect.stringContaining('可以不选') })
    expect(await connector.info({ mothershipUrl: 'http://127.0.0.1:9' })).toMatchObject({ ok: false, roles: [] })
    expect(await connector.info({})).toMatchObject({ ok: false, message: expect.stringContaining('母舰地址') })
  })
})

describe('待挂能力、状态里的工具状态', () => {
  it('下次启动（DS Bot 还没拿 state.lock）：插件补上能力；DS Bot 已经在跑就不动 state.json', async () => {
    const { e, connector } = await setup()
    await connector.connect({ invite: LINK(e.ms.url), botId: 'bot-main' })
    const lock = join(e.dsHome, 'state.lock')
    writeFileSync(lock, JSON.stringify({ pid: process.pid }))
    expect(applyPendingCapability({ store: e.store, dsHome: e.dsHome, log: () => {} })).toBe('running')
    expect(JSON.parse(readFileSync(join(e.dsHome, 'state.json'), 'utf8')).capabilities?.items?.mothership).toBeUndefined()
    ;(await import('node:fs')).unlinkSync(lock)
    expect(applyPendingCapability({ store: e.store, dsHome: e.dsHome, log: () => {} })).toBe('done')
    const state = JSON.parse(readFileSync(join(e.dsHome, 'state.json'), 'utf8'))
    expect(state.capabilities.items.mothership).toMatchObject({ kind: 'mcp', url: CAP_URL(e.ms.url), headers: { Authorization: `Bearer \${DSH_SECRET_${SECRET}}` } })
    expect(state.bots['bot-main'].capabilities).toContain('mothership')
    expect(state.bots[BOT.localId].capabilities).toEqual([])
    expect(connector.status().bindings[0]!.capability).toBe('ready')
  })

  it('状态里的工具状态：ready / missing / error（原因不含令牌）/ unknown', async () => {
    const { e, connector } = await setup()
    await connector.connect({ invite: LINK(e.ms.url), botId: 'bot-main' })
    applyPendingCapability({ store: e.store, dsHome: e.dsHome, log: () => {} })
    const cap = () => connector.status().bindings[0]!
    expect(cap()).toMatchObject({ capability: 'ready' })
    const secretsPath = join(e.dsHome, 'secrets.json')
    const secrets = readFileSync(secretsPath, 'utf8')
    writeFileSync(secretsPath, JSON.stringify({ version: 1, secrets: [] }))
    expect(cap()).toMatchObject({ capability: 'error', capabilityNote: expect.stringContaining('保险箱') })
    writeFileSync(secretsPath, secrets.replace(/mst_fake_[A-Za-z0-9_]+/, 'other-token'))
    expect(cap()).toMatchObject({ capability: 'error', capabilityNote: expect.stringContaining('不一致') })
    expect(JSON.stringify(connector.status())).not.toContain('other-token')
    writeFileSync(secretsPath, secrets)
    const statePath = join(e.dsHome, 'state.json')
    const state = JSON.parse(readFileSync(statePath, 'utf8'))
    state.bots['bot-main'].capabilities = []
    writeFileSync(statePath, JSON.stringify(state))
    expect(cap()).toMatchObject({ capability: 'missing' })
    writeFileSync(statePath, '{broken')
    expect(cap().capability).toBe('unknown')
  })
})

describe('DS Bot 本机接口地址', () => {
  it('每次请求现找：DS Bot 比插件晚起来也跟得上；明写的优先；只信本机地址和活着的进程', async () => {
    const { e } = await setup()
    const cfg = parseConfig({ stateDir: e.stateDir, dsBot: { home: e.dsHome }, logFile: false }, {})
    expect(cfg.dsBot.apiUrlNow()).toBe('http://127.0.0.1:17830')
    writeFileSync(join(e.dsHome, 'api-endpoint.json'), JSON.stringify({ pid: process.pid, baseUrl: e.ds.url }))
    expect(cfg.dsBot.apiUrlNow()).toBe(e.ds.url)
    expect(discoverApiUrl(e.dsHome)).toBe(e.ds.url)
    writeFileSync(join(e.dsHome, 'api-endpoint.json'), JSON.stringify({ pid: 999999, baseUrl: e.ds.url }))
    expect(discoverApiUrl(e.dsHome)).toBeUndefined()
    writeFileSync(join(e.dsHome, 'api-endpoint.json'), JSON.stringify({ pid: process.pid, baseUrl: 'http://evil.example:80' }))
    expect(discoverApiUrl(e.dsHome)).toBeUndefined()
    expect(parseConfig({ stateDir: e.stateDir, dsBot: { home: e.dsHome, apiUrl: 'http://127.0.0.1:1/' }, logFile: false }, {}).dsBot.apiUrlNow()).toBe('http://127.0.0.1:1')
  })
})

describe('普通会话也能用母舰（页面开关和状态）', () => {
  it('状态里默认开着（没动过 = 开）；带插件算出的状态（已挂上几个会话）；出错时带原因', async () => {
    const { connector, sessionMcp } = await setup()
    expect(connector.status().sessionMcp).toEqual({ enabled: true, state: 'ready', mounted: 0 })
    sessionMcp.state = 'mounted'
    sessionMcp.mounted = 2
    expect(connector.status().sessionMcp).toEqual({ enabled: true, state: 'mounted', mounted: 2 })
    sessionMcp.state = 'error'
    sessionMcp.mounted = 0
    sessionMcp.error = '连接母舰超时（15 秒）'
    expect(connector.status().sessionMcp).toEqual({ enabled: true, state: 'error', mounted: 0, error: '连接母舰超时（15 秒）' })
  })

  it('setSessionMcp：存下选择（重启还在），通知插件核对；状态里 enabled 跟着变；不是布尔值就拒绝、什么也不改', async () => {
    const { e, connector, sessionMcp } = await setup()
    const off = connector.setSessionMcp({ enabled: false })
    expect(off.ok).toBe(true)
    expect(off.status?.sessionMcp.enabled).toBe(false)
    expect(sessionMcp.synced).toBe(1)
    expect(e.store.loadSessionMcpPref()).toBe(false)
    expect(e.logs.some(l => l.ev === 'session-mcp.member-off')).toBe(true)
    expect(connector.setSessionMcp({ enabled: 'yes' }).ok).toBe(false)
    expect(connector.setSessionMcp({}).ok).toBe(false)
    expect(e.store.loadSessionMcpPref()).toBe(false)
    expect(sessionMcp.synced).toBe(1)
    connector.setSessionMcp({ enabled: true })
    expect(e.store.loadSessionMcpPref()).toBe(true)
    expect(connector.status().sessionMcp.enabled).toBe(true)
  })

  it('没有插件算出的状态（直接用 createConnector）：开着是 ready，关着是 off', async () => {
    const e = await makeEnv({ login: false })
    env = e
    const cfg = parseConfig({ stateDir: e.stateDir, dsBot: { home: e.dsHome, apiUrl: e.ds.url }, logFile: false }, {})
    const connector = createConnector({ cfg, store: e.store, log: () => {}, reload: () => {}, runtimeStatus: () => [], preset: {} })
    expect(connector.status().sessionMcp).toEqual({ enabled: true, state: 'ready', mounted: 0 })
    connector.setSessionMcp({ enabled: false })
    expect(connector.status().sessionMcp).toEqual({ enabled: false, state: 'off', mounted: 0 })
  })
})
