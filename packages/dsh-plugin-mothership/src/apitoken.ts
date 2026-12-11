import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dsHostRunning } from './dsfiles.ts'
import type { PluginStore } from './store.ts'
import type { Log } from './types.ts'

/**
 * 不让成员自己去 DS Bot 里建本机 API 令牌：插件在「下次启动、DS Bot 还没拿到 state.lock」时（和挂能力同一时机），
 * 直接改 DS Bot 自己的两个文件——api-config.json（打开本机 API）和 api-tokens.json（加一个叫「母舰」的令牌，哈希存储，格式和 DS Bot 自己建的一样）。
 * 明文只存插件的 stateDir（ds-bot-api.token，0600）。这是上游没有正式接口前的做法（只对验证过的 ds-bot 版本做，见 VERIFIED_DS_BOT；别的版本不动它的文件，退回让成员手动建）。
 * 令牌在 DS Bot 设置 → Connect → API 里看得到、能删。
 */

export const API_TOKEN_NAME = '母舰'
export const API_TOKEN_SCOPES = ['read', 'message', 'memory:write'] as const
/** 只在这些版本上改 DS Bot 的文件（格式是逐项照它们验证过的：0.4.3、0.4.5、0.4.6 的 api-config / api-tokens / state.json / secrets.json 格式一致）。0.4.7 是按要求预先加入的（0.4.6 起 api-tokens / secrets / home-lock 的代码和 0.4.5 逐行一致，没有实测过 0.4.7）；0.4.9 对着 npm 包的源码和本机真实数据目录核对过：api-tokens.json（scrypt、字段不变，只多了旁边的 api-token-usage.json）、secrets.json、state.json、state.lock（pid / host / 心跳不变）、api-config.json 都和之前一致；再新的版本验证后再加进来。这个名单只管「改 DS Bot 的文件」（自动建令牌、挂能力），不管会话日志（那个只读文件，见 binding.ts）。 */
export const VERIFIED_DS_BOT: readonly string[] = ['0.4.3', '0.4.5', '0.4.6', '0.4.7', '0.4.9']
export const isVerifiedDsBot = (v: string | null | undefined): boolean => v !== null && v !== undefined && VERIFIED_DS_BOT.includes(v)
const TOKEN_PREFIX = 'dsb_live_'
const DEFAULT_PORT = 17830

interface TokenEntry {
  keyId: string
  name: string
  prefix?: string
  hashAlgo?: string
  salt?: string
  hash?: string
  scopes?: string[]
  revoked?: boolean
  paused?: boolean
  targetScope?: string
  botIds?: unknown
  expiresAt?: number | null
  [k: string]: unknown
}

const writeAtomic = (path: string, content: string, mode = 0o600): void => {
  mkdirSync(join(path, '..'), { recursive: true })
  const temp = `${path}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`
  writeFileSync(temp, content, { mode })
  chmodSync(temp, mode)
  renameSync(temp, path)
}

const readJson = <T>(path: string): T | undefined => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return undefined
  }
}

/** 这个明文令牌在 api-tokens.json 里对得上一个还能用、权限够的条目吗。 */
export function tokenUsable(dsHome: string, token: string, now: () => number = Date.now): boolean {
  const m = /^dsb_live_([0-9a-f]{8})_([A-Za-z0-9_-]{20,})$/.exec(token.trim())
  if (!m) return false
  const list = readJson<TokenEntry[]>(join(dsHome, 'api-tokens.json'))
  const e = Array.isArray(list) ? list.find(t => t?.keyId === m[1]) : undefined
  if (!e || e.revoked === true || e.paused === true || e.hashAlgo !== 'scrypt' || typeof e.salt !== 'string' || typeof e.hash !== 'string') return false
  if (typeof e.expiresAt === 'number' && e.expiresAt <= now()) return false
  if (!API_TOKEN_SCOPES.every(s => e.scopes?.includes(s))) return false
  const got = Buffer.from(scryptSync(m[2]!, e.salt, 32, { N: 16384, r: 8, p: 1 }).toString('hex'))
  const want = Buffer.from(e.hash)
  return got.length === want.length && timingSafeEqual(got, want)
}

export type ProvisionResult = 'exists' | 'created' | 'running' | 'unsupported' | 'failed'

/**
 * 保证有一个插件能用的 DS Bot 本机 API 令牌（明文在 stateDir/ds-bot-api.token）：
 *   已经有（文件里的令牌在 api-tokens.json 里还认）→ 只保证 API 是开着的；
 *   没有 → 打开 API、建「母舰」令牌。DS Bot 已经在跑（state.lock 有效）就不动（它内存里有一份，改了会被覆盖）；版本不在验证过的名单里也不动。
 * 调用方负责：配置里已经给了令牌来源（apiTokenFile / apiTokenEnv）时不要调。
 */
export function provisionApiToken(o: { dsHome: string; stateDir: string; dsBotVersion: string | null; store: PluginStore; log: Log; now?: () => number }): ProvisionResult {
  const now = o.now ?? Date.now
  const tokenFile = join(o.stateDir, 'ds-bot-api.token')
  const have = existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8').trim() : ''
  const usable = have !== '' && tokenUsable(o.dsHome, have, now)
  if (usable && apiEnabled(o.dsHome)) return 'exists'
  if (dsHostRunning(o.dsHome, now)) return 'running'
  if (!isVerifiedDsBot(o.dsBotVersion)) {
    o.log({ ev: 'apitoken.unsupported', dsBot: o.dsBotVersion, verified: [...VERIFIED_DS_BOT], hint: `只在 ds-bot ${VERIFIED_DS_BOT.join('、')} 上自动建本机 API 令牌；这个版本请在 DS Bot 里手动建（设置 → Connect → API）` })
    return 'unsupported'
  }
  try {
    const cfgPath = join(o.dsHome, 'api-config.json')
    const cfg = readJson<Record<string, unknown>>(cfgPath)
    const wasEnabled = cfg?.enabled === true
    if (!wasEnabled) {
      writeAtomic(cfgPath, `${JSON.stringify({ host: '127.0.0.1', port: DEFAULT_PORT, openaiCompat: false, ...(cfg ?? {}), enabled: true }, null, 2)}\n`)
      o.log({ ev: 'apitoken.api-enabled' })
    }
    if (usable) return 'exists'
    const tokensPath = join(o.dsHome, 'api-tokens.json')
    const parsed = readJson<TokenEntry[]>(tokensPath)
    if (existsSync(tokensPath) && !Array.isArray(parsed)) {
      o.log({ ev: 'apitoken.failed', reason: 'api-tokens.json 读不出来（不动它）' })
      return 'failed'
    }
    let list: TokenEntry[] = Array.isArray(parsed) ? parsed : []
    // 以前我们自己建的、明文已经不在的旧条目：换掉，不留一堆同名令牌
    const prev = o.store.loadProvisioned()
    if (prev) list = list.filter(t => t?.keyId !== prev.keyId)
    const keyId = randomBytes(4).toString('hex')
    const secret = randomBytes(32).toString('base64url')
    const salt = randomBytes(16).toString('hex')
    list.push({
      keyId, name: API_TOKEN_NAME, prefix: `${TOKEN_PREFIX}${keyId}`, hashAlgo: 'scrypt', salt,
      hash: scryptSync(secret, salt, 32, { N: 16384, r: 8, p: 1 }).toString('hex'),
      scopes: [...API_TOKEN_SCOPES], targetScope: 'all_public', botIds: [], roomIds: [], privateBotIds: [],
      createdAt: now(), expiresAt: null, lastUsedAt: null, paused: false, revoked: false, maxConcurrentRuns: 4, rateLimitPerMin: 120
    })
    // 先写令牌文件再写 DS Bot 的：中间崩了，最多是一个没用的明文文件，不会留下一个我们拿不到明文的令牌
    writeAtomic(tokenFile, `${TOKEN_PREFIX}${keyId}_${secret}\n`)
    writeAtomic(tokensPath, `${JSON.stringify(list, null, 2)}\n`)
    o.store.saveProvisioned({ version: 1, keyId, apiWasEnabled: prev?.apiWasEnabled ?? wasEnabled, at: new Date(now()).toISOString() })
    o.log({ ev: 'apitoken.created', name: API_TOKEN_NAME })
    return 'created'
  } catch (error) {
    o.log({ ev: 'apitoken.failed', reason: (error as Error).message })
    return 'failed'
  }
}

function apiEnabled(dsHome: string): boolean {
  return readJson<{ enabled?: unknown }>(join(dsHome, 'api-config.json'))?.enabled === true
}

/**
 * 断开：只删我们自己建的那个令牌（按记下的 keyId）；本机 API 是我们打开的（建令牌时记下「原来是关的」）就关回去，
 * 原来就开着的不动（也不动端口等别的设置）。返回有没有删到令牌。
 */
export function removeProvisionedToken(o: { dsHome: string; store: PluginStore; log: Log }): boolean {
  const p = o.store.loadProvisioned()
  if (!p) return false
  const path = join(o.dsHome, 'api-tokens.json')
  const list = readJson<TokenEntry[]>(path)
  if (!Array.isArray(list)) return false
  const rest = list.filter(t => t?.keyId !== p.keyId)
  if (rest.length !== list.length) {
    writeAtomic(path, `${JSON.stringify(rest, null, 2)}\n`)
    o.log({ ev: 'apitoken.removed' })
  }
  if (p.apiWasEnabled === false) {
    const cfgPath = join(o.dsHome, 'api-config.json')
    const cfg = readJson<Record<string, unknown>>(cfgPath)
    if (cfg && cfg.enabled === true) {
      writeAtomic(cfgPath, `${JSON.stringify({ ...cfg, enabled: false }, null, 2)}\n`)
      o.log({ ev: 'apitoken.api-disabled', why: '本机 API 是插件打开的，断开时关回原样' })
    }
  }
  o.store.clearProvisioned()
  return rest.length !== list.length
}

export type SyncResult = 'updated' | 'unchanged' | 'skipped' | 'running' | 'unsupported' | 'failed'

/**
 * 插件在用的那把 DS Bot 本机 API 令牌如果是「只给选定的 bot」（targetScope: selected），新接入母舰的 bot 不在它的 botIds 里，
 * 插件就看不到这个 bot（日志里一直 mirror.deferred）、也没法唤醒它。DS Bot 的设置界面改不了已有令牌的 bot 范围，所以和自动建令牌同一个时机
 * （启动、DS Bot 还没拿 state.lock）：把所有已接入母舰的本机 bot 补进这一条的 botIds——只补不减，只改这一条（按 keyId）的 botIds 字段，
 * 其他字段、别的令牌原样保留，targetScope 不变；只在验证过的 ds-bot 版本上改；原子写。不读也不打印令牌值（只取 keyId 找条目）。
 */
export function syncApiTokenBots(o: { dsHome: string; token: string | undefined; botIds: string[]; dsBotVersion: string | null; log: Log; now?: () => number }): SyncResult {
  const m = /^dsb_live_([0-9a-f]{8})_[A-Za-z0-9_-]{20,}$/.exec((o.token ?? '').trim())
  if (!m || o.botIds.length === 0) return 'skipped'
  const path = join(o.dsHome, 'api-tokens.json')
  const list = readJson<TokenEntry[]>(path)
  if (existsSync(path) && !Array.isArray(list)) {
    o.log({ ev: 'apitoken.scope-sync-failed', reason: 'api-tokens.json 读不出来（不动它）' })
    return 'failed'
  }
  const index = Array.isArray(list) ? list.findIndex(t => t?.keyId === m[1]) : -1
  const entry = index >= 0 ? list![index] : undefined
  if (!entry || entry.targetScope !== 'selected') return 'unchanged'
  const have = Array.isArray(entry.botIds) ? (entry.botIds as unknown[]).filter((b): b is string => typeof b === 'string') : []
  const missing = [...new Set(o.botIds)].filter(b => !have.includes(b))
  if (missing.length === 0) return 'unchanged'
  if (dsHostRunning(o.dsHome, o.now)) return 'running'
  if (!isVerifiedDsBot(o.dsBotVersion)) {
    o.log({ ev: 'apitoken.unsupported', dsBot: o.dsBotVersion, verified: [...VERIFIED_DS_BOT], hint: '这个 ds-bot 版本不自动改令牌的 bot 范围；请在 DS Bot 里换一把「所有 bot」的令牌，或重新建一把' })
    return 'unsupported'
  }
  try {
    const next = list!.map((t, i) => (i === index ? { ...t, botIds: [...have, ...missing] } : t))
    writeAtomic(path, `${JSON.stringify(next, null, 2)}\n`)
    o.log({ ev: 'apitoken.scope-synced', added: missing.length })
    return 'updated'
  } catch (error) {
    o.log({ ev: 'apitoken.scope-sync-failed', reason: (error as Error).message })
    return 'failed'
  }
}
