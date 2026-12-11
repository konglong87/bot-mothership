import { mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { scryptSync } from 'node:crypto'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { API_TOKEN_NAME, API_TOKEN_SCOPES, VERIFIED_DS_BOT, provisionApiToken, removeProvisionedToken, syncApiTokenBots, tokenUsable } from '../src/apitoken.ts'
import { reconcileAtStart } from '../src/connect.ts'
import { parseConfig } from '../src/config.ts'
import { defaultSecretName } from '../src/dsfiles.ts'
import { makeEnv } from './helpers.ts'
import type { Env } from './helpers.ts'

let holder: Env | undefined
afterEach(async () => {
  await holder?.close()
  holder = undefined
})
const mk = async (): Promise<Env> => (holder = await makeEnv({ login: false }))

const run = (e: Env, over: { dsBotVersion?: string | null } = {}) => provisionApiToken({ dsHome: e.dsHome, stateDir: e.stateDir, dsBotVersion: over.dsBotVersion === undefined ? '0.4.3' : over.dsBotVersion, store: e.store, log: x => e.logs.push(x) })
const tokens = (e: Env) => JSON.parse(readFileSync(join(e.dsHome, 'api-tokens.json'), 'utf8')) as Array<Record<string, unknown>>
const tokenFile = (e: Env) => join(e.stateDir, 'ds-bot-api.token')

describe('自动建 DS Bot 本机 API 令牌（只在验证过的 ds-bot 版本 0.4.3 / 0.4.5 / 0.4.6 / 0.4.7 / 0.4.9、启动时 DS Bot 还没拿 state.lock）', () => {
  it('没有就建：打开 API、加一个叫「母舰」的令牌（read / message / memory:write，scrypt 哈希，DS Bot 自己的格式），明文只在 stateDir（0600）', async () => {
    const env = await mk()
    expect(run(env)).toBe('created')
    const cfg = JSON.parse(readFileSync(join(env.dsHome, 'api-config.json'), 'utf8'))
    expect(cfg).toMatchObject({ enabled: true, host: '127.0.0.1', port: 17830, openaiCompat: false })
    const list = tokens(env)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ name: API_TOKEN_NAME, hashAlgo: 'scrypt', scopes: [...API_TOKEN_SCOPES], targetScope: 'all_public', revoked: false, paused: false, expiresAt: null })
    expect(list[0]!.prefix).toBe(`dsb_live_${list[0]!.keyId}`)
    const token = readFileSync(tokenFile(env), 'utf8').trim()
    expect(token).toMatch(new RegExp(`^dsb_live_${list[0]!.keyId}_[A-Za-z0-9_-]{40,}$`))
    expect(statSync(tokenFile(env)).mode & 0o777).toBe(0o600)
    expect(JSON.stringify(list)).not.toContain(token.split('_').at(-1)!) // 只存哈希，不存密钥
    expect(statSync(join(env.dsHome, 'api-tokens.json')).mode & 0o777).toBe(0o600)
    expect(tokenUsable(env.dsHome, token)).toBe(true)
    expect(tokenUsable(env.dsHome, `${token}x`)).toBe(false)
    expect(env.store.loadProvisioned()).toMatchObject({ keyId: list[0]!.keyId, apiWasEnabled: false })
  })

  it('已经有可用令牌：不重复建（只保证 API 开着）；用户原来的端口和别的令牌不动', async () => {
    const env = await mk()
    mkdirSync(env.dsHome, { recursive: true })
    writeFileSync(join(env.dsHome, 'api-config.json'), JSON.stringify({ enabled: false, host: '127.0.0.1', port: 18071, openaiCompat: false }))
    writeFileSync(join(env.dsHome, 'api-tokens.json'), JSON.stringify([{ keyId: 'userkey1', name: '我自己的', hashAlgo: 'scrypt', salt: 'ab', hash: 'cd', scopes: ['read'], revoked: false }]))
    expect(run(env)).toBe('created')
    expect(JSON.parse(readFileSync(join(env.dsHome, 'api-config.json'), 'utf8'))).toMatchObject({ enabled: true, port: 18071 }) // 保留端口
    expect(tokens(env).map(t => t.name)).toEqual(['我自己的', '母舰'])
    const before = readFileSync(join(env.dsHome, 'api-tokens.json'), 'utf8')
    expect(run(env)).toBe('exists')
    expect(readFileSync(join(env.dsHome, 'api-tokens.json'), 'utf8')).toBe(before)
    expect(env.store.loadProvisioned()).toMatchObject({ apiWasEnabled: false })
  })

  it('stateDir 里的令牌在 DS Bot 里被删 / 吊销了：重新建一个，旧的我们自己建的条目换掉（不留一堆同名令牌）', async () => {
    const env = await mk()
    run(env)
    const first = tokens(env)[0]!.keyId
    const list = tokens(env)
    list[0]!.revoked = true
    writeFileSync(join(env.dsHome, 'api-tokens.json'), JSON.stringify(list))
    expect(run(env)).toBe('created')
    const now = tokens(env)
    expect(now).toHaveLength(1)
    expect(now[0]!.keyId).not.toBe(first)
    expect(tokenUsable(env.dsHome, readFileSync(tokenFile(env), 'utf8').trim())).toBe(true)
  })

  it('权限不够的旧令牌不算可用', async () => {
    const env = await mk()
    run(env)
    const list = tokens(env)
    list[0]!.scopes = ['read']
    writeFileSync(join(env.dsHome, 'api-tokens.json'), JSON.stringify(list))
    expect(tokenUsable(env.dsHome, readFileSync(tokenFile(env), 'utf8').trim())).toBe(false)
  })

  it('DS Bot 已经在跑（state.lock 有效）：不动它的文件', async () => {
    const env = await mk()
    writeFileSync(join(env.dsHome, 'state.lock'), JSON.stringify({ pid: process.pid }))
    expect(run(env)).toBe('running')
    expect(() => readFileSync(join(env.dsHome, 'api-tokens.json'))).toThrow()
    expect(() => readFileSync(tokenFile(env))).toThrow()
    unlinkSync(join(env.dsHome, 'state.lock'))
    expect(run(env)).toBe('created')
  })

  it('验证过的版本名单是 0.4.3、0.4.5、0.4.6、0.4.7（0.4.7 预先加入）、0.4.9（对着 npm 包源码和本机真实数据目录核对过）；它们都和 0.4.3 一样自动建（格式逐项对照过：api-config、api-tokens）', async () => {
    expect(VERIFIED_DS_BOT).toEqual(['0.4.3', '0.4.5', '0.4.6', '0.4.7', '0.4.9'])
    for (const v of ['0.4.3', '0.4.5', '0.4.6', '0.4.7', '0.4.9']) {
      const env = await mk()
      expect(run(env, { dsBotVersion: v })).toBe('created')
      const list = tokens(env)
      expect(list).toHaveLength(1)
      expect(list[0]).toMatchObject({ name: API_TOKEN_NAME, hashAlgo: 'scrypt', scopes: [...API_TOKEN_SCOPES] })
      expect(tokenUsable(env.dsHome, readFileSync(tokenFile(env), 'utf8').trim())).toBe(true)
      await env.close()
      holder = undefined
    }
  })

  it('DS Bot 不在验证过的名单里（含 0.4.4、0.4.8、读不到版本）：不改它的文件，退回让成员手动建', async () => {
    const env = await mk()
    for (const v of ['0.5.0', '0.4.2', '0.4.4', '0.4.8', '0.4.5-beta.1', null]) expect(run(env, { dsBotVersion: v })).toBe('unsupported')
    expect(() => readFileSync(join(env.dsHome, 'api-config.json'))).toThrow()
    expect(() => readFileSync(join(env.dsHome, 'api-tokens.json'))).toThrow()
    expect(env.logs.some(l => l.ev === 'apitoken.unsupported')).toBe(true)
  })

  it('api-tokens.json 读不出来（坏了）：不动它，记日志', async () => {
    const env = await mk()
    writeFileSync(join(env.dsHome, 'api-tokens.json'), '{not json')
    expect(run(env)).toBe('failed')
    expect(readFileSync(join(env.dsHome, 'api-tokens.json'), 'utf8')).toBe('{not json')
  })

  it('断开时只删我们自己建的那个令牌', async () => {
    const env = await mk()
    writeFileSync(join(env.dsHome, 'api-tokens.json'), JSON.stringify([{ keyId: 'userkey1', name: '我自己的', hashAlgo: 'scrypt', salt: 'ab', hash: 'cd', scopes: ['read'], revoked: false }]))
    run(env)
    expect(removeProvisionedToken({ dsHome: env.dsHome, store: env.store, log: () => {} })).toBe(true)
    expect(tokens(env).map(t => t.name)).toEqual(['我自己的'])
    expect(env.store.loadProvisioned()).toBeUndefined()
    expect(removeProvisionedToken({ dsHome: env.dsHome, store: env.store, log: () => {} })).toBe(false)
  })

  it('断开：API 是插件打开的（原来是关的）就关回去，端口等别的设置不动；原来就开着的不动', async () => {
    const env = await mk()
    mkdirSync(env.dsHome, { recursive: true })
    writeFileSync(join(env.dsHome, 'api-config.json'), JSON.stringify({ enabled: false, host: '127.0.0.1', port: 18071, openaiCompat: false }))
    run(env)
    expect(JSON.parse(readFileSync(join(env.dsHome, 'api-config.json'), 'utf8')).enabled).toBe(true)
    // 重新建（令牌被删）：「原来是关的」不能被「现在是开的」盖掉
    const list = tokens(env)
    list[0]!.revoked = true
    writeFileSync(join(env.dsHome, 'api-tokens.json'), JSON.stringify(list))
    run(env)
    expect(env.store.loadProvisioned()).toMatchObject({ apiWasEnabled: false })
    removeProvisionedToken({ dsHome: env.dsHome, store: env.store, log: x => env.logs.push(x) })
    expect(JSON.parse(readFileSync(join(env.dsHome, 'api-config.json'), 'utf8'))).toEqual({ enabled: false, host: '127.0.0.1', port: 18071, openaiCompat: false })
    expect(env.logs.some(l => l.ev === 'apitoken.api-disabled')).toBe(true)
    await env.close()

    const env2 = await mk()
    mkdirSync(env2.dsHome, { recursive: true })
    writeFileSync(join(env2.dsHome, 'api-config.json'), JSON.stringify({ enabled: true, host: '127.0.0.1', port: 18072, openaiCompat: true }))
    run(env2)
    expect(env2.store.loadProvisioned()).toMatchObject({ apiWasEnabled: true })
    removeProvisionedToken({ dsHome: env2.dsHome, store: env2.store, log: x => env2.logs.push(x) })
    expect(JSON.parse(readFileSync(join(env2.dsHome, 'api-config.json'), 'utf8'))).toEqual({ enabled: true, host: '127.0.0.1', port: 18072, openaiCompat: true })
    expect(env2.logs.some(l => l.ev === 'apitoken.api-disabled')).toBe(false)
    await env2.close()

    // 本来没有 api-config.json：建令牌时写出来（默认端口），断开后是 enabled:false
    const env3 = await mk()
    run(env3)
    expect(JSON.parse(readFileSync(join(env3.dsHome, 'api-config.json'), 'utf8')).enabled).toBe(true)
    removeProvisionedToken({ dsHome: env3.dsHome, store: env3.store, log: () => {} })
    expect(JSON.parse(readFileSync(join(env3.dsHome, 'api-config.json'), 'utf8'))).toMatchObject({ enabled: false, port: 17830 })
  })

  it('启动时自愈（reconcileAtStart）：已接入的，缺令牌就建；配置里给了令牌来源就不建', async () => {
    const env = await mk()
    env.store.saveConnection({ version: 1, mothershipUrl: env.ms.url, localBotId: 'bot-1', localBotName: '审核员', motherBotId: 'zhang-san-bot', capability: 'mothership', tokenSecret: defaultSecretName('zhang-san-bot'), connectedAt: new Date().toISOString() })
    env.store.saveCredentials({ version: 1, localBotId: 'bot-1', motherBotId: 'zhang-san-bot', owner: 'zhang', role: 'dev', trust: 'local', mothershipUrl: env.ms.url, token: 'mst_x', issuedAt: new Date().toISOString(), expiresAt: null, instance: 'i', instancePid: 0 })
    const cfg = parseConfig({ stateDir: env.stateDir, dsBot: { home: env.dsHome, apiUrl: env.ds.url }, logFile: false }, {})
    reconcileAtStart({ cfg, store: env.store, log: () => {}, dsBotVersion: '0.4.3' })
    expect(tokenUsable(env.dsHome, readFileSync(tokenFile(env), 'utf8').trim())).toBe(true)
    await env.close()
    const env2 = await mk()
    env2.store.saveConnection({ version: 1, mothershipUrl: env2.ms.url, localBotId: 'bot-1', localBotName: '审核员', motherBotId: 'zhang-san-bot', capability: 'mothership', tokenSecret: defaultSecretName('zhang-san-bot'), connectedAt: new Date().toISOString() })
    env2.store.saveCredentials({ version: 1, localBotId: 'bot-1', motherBotId: 'zhang-san-bot', owner: 'zhang', role: 'dev', trust: 'local', mothershipUrl: env2.ms.url, token: 'mst_x', issuedAt: new Date().toISOString(), expiresAt: null, instance: 'i', instancePid: 0 })
    const given = parseConfig({ stateDir: env2.stateDir, dsBot: { home: env2.dsHome, apiUrl: env2.ds.url, apiTokenEnv: 'GIVEN_TOKEN' }, logFile: false }, { GIVEN_TOKEN: 'x' })
    reconcileAtStart({ cfg: given, store: env2.store, log: () => {}, dsBotVersion: '0.4.3' })
    expect(() => readFileSync(join(env2.dsHome, 'api-tokens.json'))).toThrow()
  })
})

describe('令牌的可用 bot 范围跟着接入的 bot 走（targetScope 是 selected 的令牌：把所有已接入母舰的本机 bot 补进 botIds）', () => {
  const KEY = 'a1b2c3d4'
  const SECRET = 'S'.repeat(32)
  const TOKEN = `dsb_live_${KEY}_${SECRET}`
  const ours = (over: Record<string, unknown> = {}) => ({ keyId: KEY, name: '团队的令牌', prefix: `dsb_live_${KEY}`, hashAlgo: 'scrypt', salt: 'ab', hash: 'cd', scopes: [...API_TOKEN_SCOPES, 'team:manage'], targetScope: 'selected', botIds: ['bot-a'], roomIds: ['room-1'], privateBotIds: ['bot-a'], createdAt: 1, expiresAt: null, lastUsedAt: 5, paused: false, revoked: false, maxConcurrentRuns: 4, rateLimitPerMin: 120, ...over })
  const other = { keyId: 'ffff0000', name: '别人的', hashAlgo: 'scrypt', salt: 'ee', hash: 'ff', scopes: ['read'], targetScope: 'selected', botIds: ['bot-z'], revoked: false }
  const put = (e: Env, list: unknown[]) => (mkdirSync(e.dsHome, { recursive: true }), writeFileSync(join(e.dsHome, 'api-tokens.json'), `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 }))
  const sync = (e: Env, over: Partial<Parameters<typeof syncApiTokenBots>[0]> = {}, logs: Array<Record<string, unknown>> = []) => syncApiTokenBots({ dsHome: e.dsHome, token: TOKEN, botIds: ['bot-a', 'bot-b'], dsBotVersion: '0.4.9', log: x => logs.push(x), ...over })

  it('原来只有一个 bot，接入第二个以后：botIds 里有两个；这一条的其他字段、别的令牌原样不动；写一条日志（不带令牌）', async () => {
    const env = await mk()
    put(env, [other, ours()])
    const logs: Array<Record<string, unknown>> = []
    expect(sync(env, {}, logs)).toBe('updated')
    const list = tokens(env)
    expect(list[1]).toEqual(ours({ botIds: ['bot-a', 'bot-b'] }))
    expect(list[0]).toEqual(other)
    expect(logs).toEqual([{ ev: 'apitoken.scope-synced', added: 1 }])
    expect(JSON.stringify(logs)).not.toContain(SECRET)
    expect(statSync(join(env.dsHome, 'api-tokens.json')).mode & 0o777).toBe(0o600)
    expect(readFileSync(join(env.dsHome, 'api-tokens.json'), 'utf8').endsWith('\n')).toBe(true)
  })

  it('再来一遍什么都不改（幂等）；已有的 bot 不会被删（只补不减）', async () => {
    const env = await mk()
    put(env, [ours({ botIds: ['bot-a', 'bot-b', 'bot-old'] })])
    const before = readFileSync(join(env.dsHome, 'api-tokens.json'), 'utf8')
    expect(sync(env)).toBe('unchanged')
    expect(readFileSync(join(env.dsHome, 'api-tokens.json'), 'utf8')).toBe(before)
    put(env, [ours()])
    expect(sync(env)).toBe('updated')
    expect(sync(env)).toBe('unchanged')
    expect(tokens(env)[0]!.botIds).toEqual(['bot-a', 'bot-b'])
  })

  it('targetScope 不是 selected（all_public 等）不用改；找不到这条令牌、没给令牌：不动文件', async () => {
    const env = await mk()
    put(env, [ours({ targetScope: 'all_public', botIds: [] })])
    const before = readFileSync(join(env.dsHome, 'api-tokens.json'), 'utf8')
    expect(sync(env)).toBe('unchanged')
    put(env, [other])
    const before2 = readFileSync(join(env.dsHome, 'api-tokens.json'), 'utf8')
    expect(sync(env)).toBe('unchanged')
    expect(sync(env, { token: undefined })).toBe('skipped')
    expect(sync(env, { token: 'not-a-token' })).toBe('skipped')
    expect(readFileSync(join(env.dsHome, 'api-tokens.json'), 'utf8')).toBe(before2)
    expect(before).toContain('all_public')
  })

  it('ds-bot 版本不在验证名单里：不改文件；DS Bot 正在跑（state.lock 有效）也不改', async () => {
    const env = await mk()
    put(env, [ours()])
    const before = readFileSync(join(env.dsHome, 'api-tokens.json'), 'utf8')
    expect(sync(env, { dsBotVersion: '9.9.9' })).toBe('unsupported')
    expect(sync(env, { dsBotVersion: null })).toBe('unsupported')
    writeFileSync(join(env.dsHome, 'state.lock'), JSON.stringify({ pid: process.pid }))
    expect(sync(env)).toBe('running')
    expect(readFileSync(join(env.dsHome, 'api-tokens.json'), 'utf8')).toBe(before)
  })

  it('api-tokens.json 读不出来或不是数组：不动它', async () => {
    const env = await mk()
    mkdirSync(env.dsHome, { recursive: true })
    writeFileSync(join(env.dsHome, 'api-tokens.json'), '{ 坏了')
    expect(sync(env)).toBe('failed')
    expect(readFileSync(join(env.dsHome, 'api-tokens.json'), 'utf8')).toBe('{ 坏了')
  })

  it('启动自愈（reconcileAtStart）里接上：页面接入的每个 bot 的 DS Bot 编号都进了令牌的 botIds，用的是 apiTokenFile 里的令牌', async () => {
    const env = await mk()
    // DS Bot 里有两个 bot（名字、编号）；插件接入了两个
    writeFileSync(join(env.dsHome, 'state.json'), JSON.stringify({ version: 1, bots: { 'bot-a': { id: 'bot-a', name: '甲' }, 'bot-b': { id: 'bot-b', name: '乙' } } }))
    // 令牌是真的能验过的（插件认它能用，就不会自己另建一把）
    const salt = 'c0ffee'
    put(env, [ours({ salt, hash: scryptSync(SECRET, salt, 32, { N: 16384, r: 8, p: 1 }).toString('hex') })])
    writeFileSync(join(env.stateDir, 'ds-bot-api.token'), `${TOKEN}\n`, { mode: 0o600 })
    for (const [localBotId, motherBotId] of [['bot-a', 'm-a'], ['bot-b', 'm-b']] as const) {
      env.store.saveConnection({ version: 1, localBotId, localBotName: localBotId, motherBotId, mothershipUrl: env.ms.url, tokenSecret: defaultSecretName(motherBotId), capability: 'mothership', connectedAt: new Date().toISOString() })
      env.store.saveCredentials({ ...env.creds, localBotId, motherBotId })
    }
    const cfg = parseConfig({ stateDir: env.stateDir, dsBot: { home: env.dsHome, apiUrl: env.ds.url }, logFile: false }, {})
    reconcileAtStart({ cfg, store: env.store, log: () => {}, dsBotVersion: '0.4.9' })
    expect(tokens(env)[0]!.botIds).toEqual(['bot-a', 'bot-b'])
  })
})
