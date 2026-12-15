import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { pidAlive } from './store.ts'

/**
 * DS Bot 的本机 API **没有** Secrets 和「能力」的接口（0.4.3：`PATCH /v1/bots/:id` 只收 name/role/instructions/color/avatar/model/effort；
 * Secrets 只有网页界面用的内部通道）。所以令牌放进 Secrets、给 bot 挂上母舰的远程 MCP，只能走 DS Bot 文档里写明的数据文件：
 *   <ds-bot 数据目录>/secrets.json   {version:1, secrets:[{name, purpose, scope, value, ...}]}   0600，原子替换；宿主按文件戳发现变化并重读
 *   <ds-bot 数据目录>/state.json     宿主整份写、整份读，内存里有一份：**只能在 DSH 停着时改**
 * 这是本插件唯一不走「本机 API」的地方，REPORT 里列了请上游补的接口。
 */

export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/

/** 令牌在 Secrets 里的默认名字：由母舰 bot id 推出来，login 命令和插件配置不用各写一遍就能对上。 */
export const defaultSecretName = (motherBotId: string): string => `MOTHERSHIP_TOKEN_${motherBotId.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)}`

const writeAtomic = (path: string, content: string, mode: number): void => {
  const temp = `${path}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`
  writeFileSync(temp, content, { mode })
  chmodSync(temp, mode)
  renameSync(temp, path)
}

// ---------------------------------------------------------------- Secrets

export type SecretWrite = { ok: true; changed: boolean } | { ok: false; reason: 'encrypted' | 'unreadable'; detail: string }

interface SecretEntry {
  name: string
  purpose?: string
  scope?: 'all' | string[]
  requestedBy?: string | null
  createdAt?: number
  updatedAt?: number
  value?: string
  [k: string]: unknown
}

type SecretsFile = { version: number; secrets: SecretEntry[] }

function readSecretsFile(home: string): { ok: true; file: SecretsFile } | { ok: false; reason: 'encrypted' | 'unreadable'; detail: string } {
  const path = join(home, 'secrets.json')
  if (!existsSync(path)) return { ok: true, file: { version: 1, secrets: [] } }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    return { ok: false, reason: 'unreadable', detail: `${path} 读不出来：${(error as Error).message}` }
  }
  const p = parsed as { encrypted?: unknown; ciphertext?: unknown; secrets?: unknown }
  if (p && typeof p === 'object' && (p.encrypted === true || typeof p.ciphertext === 'string')) {
    return { ok: false, reason: 'encrypted', detail: `${path} 开了「静态加密」（口令锁），插件不能替你写；请在 DS Bot 设置 → Secrets 里手动加这个 Secret，或先关掉加密` }
  }
  if (!p || typeof p !== 'object' || !Array.isArray(p.secrets)) return { ok: false, reason: 'unreadable', detail: `${path} 格式不对（没有 secrets 数组）` }
  return { ok: true, file: parsed as SecretsFile }
}

/** 读某个 Secret 的值（只读，给「镜像是否一致」的检查用）。读不到、加密了都返回 undefined。 */
export function readSecretValue(home: string, name: string): string | undefined {
  const r = readSecretsFile(home)
  if (!r.ok) return undefined
  return r.file.secrets.find(s => s.name === name)?.value
}

/**
 * 把令牌写进 DS Bot 的 Secrets。scope 限定只有这个本机 bot 能用。
 * 已有同名 Secret：值一样就不动；值不同就更新值（保留它原来的其他字段）。
 */
export function writeSecret(home: string, input: { name: string; value: string; botId: string; purpose: string }, now: () => number = Date.now): SecretWrite {
  if (!SECRET_NAME.test(input.name)) return { ok: false, reason: 'unreadable', detail: `Secret 名字不合法：${input.name}（要 A-Z 开头，只含大写字母数字下划线，最长 64）` }
  const r = readSecretsFile(home)
  if (!r.ok) return r
  const file = r.file
  const existing = file.secrets.find(s => s.name === input.name)
  if (existing) {
    const scopeOk = existing.scope === 'all' || (Array.isArray(existing.scope) && existing.scope.includes(input.botId))
    if (existing.value === input.value && scopeOk) return { ok: true, changed: false }
    existing.value = input.value
    existing.updatedAt = now()
    if (existing.scope !== 'all') existing.scope = [...new Set([...(Array.isArray(existing.scope) ? existing.scope : []), input.botId])]
  } else {
    file.secrets.push({ name: input.name, purpose: input.purpose, scope: [input.botId], requestedBy: null, createdAt: now(), updatedAt: now(), value: input.value })
  }
  writeAtomic(join(home, 'secrets.json'), `${JSON.stringify({ ...file, version: file.version ?? 1 }, null, 2)}\n`, 0o600)
  return { ok: true, changed: true }
}

// ---------------------------------------------------------------- DS Bot 本机接口的地址

/** DS Bot 在跑时会在数据目录里留一个 api-endpoint.json（含实际端口）：成员不用自己填地址。进程不在了就不信它，只信本机地址。 */
export function discoverApiUrl(dsHome: string): string | undefined {
  try {
    const f = JSON.parse(readFileSync(join(dsHome, 'api-endpoint.json'), 'utf8')) as { baseUrl?: unknown; pid?: unknown }
    if (typeof f.baseUrl !== 'string' || typeof f.pid !== 'number' || !pidAlive(f.pid)) return undefined
    const u = new URL(f.baseUrl)
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) ? u.origin : undefined
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------- 宿主是否在跑

/** DS Bot 宿主用 <数据目录>/state.lock 表示「有一个宿主在写 state.json」：pid 活着且心跳（mtime）在 60 秒内 = 在跑。 */
export function dsHostRunning(home: string, now: () => number = Date.now): boolean {
  const path = join(home, 'state.lock')
  try {
    const holder = JSON.parse(readFileSync(path, 'utf8')) as { pid?: number; host?: string }
    const age = now() - statSync(path).mtimeMs
    if (age >= 60_000) return false
    if (holder.host && holder.host !== hostname()) return true
    return typeof holder.pid === 'number' ? pidAlive(holder.pid) : true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    return true // 读不出来（正在写）：保守当成在跑
  }
}

// ---------------------------------------------------------------- 能力（state.json）

export interface CapabilityInput {
  /** 能力名，也是模型看到的工具前缀：mcp__<name>__inbox_pull。 */
  name: string
  url: string
  secretName: string
  /** 本机 bot：id 或名字。 */
  bot: string
}

export type CapabilityResult = { ok: true; changed: boolean; botId: string; botName: string } | { ok: false; reason: string }

/** 给模型看的能力说明（挂在 DS Bot 的 MCP 能力上）；改了文字，重新运行 setup 会更新已有的。 */
export const CAPABILITY_DESCRIPTION =
  '母舰：邮箱（inbox_pull / inbox_ack / ask / answer / notify）、名录和协作工具。身份由令牌决定，令牌在 Secrets 里。收发设置（my_settings_get / my_settings_set）只有主人明确要求时才改，例如主人说「把我设成勿扰到 18 点」；联系请求要等主人决定后再用 contact_respond；把文档分享到共享空间用 artifact_share：如果你能读到正文（主人发来的文件、你有权限的连接器），就转成 Markdown 作为内容副本一起分享，读不到就不要假装读过，告诉主人需要导出成 Markdown / PDF 发给你、或给你能读的权限；收到只有链接没有内容副本、又打不开的文档，回复时说明原因并请对方附内容副本；发消息被拒绝或排队时，把工具返回的说明原样转述给主人；读共享文件时如果返回里带 readable（测试规格的中文清单），给人看就展示 readable，只有人明确要看原文 / JSON 时才贴原来的 JSON。'

/** 在 DSH 停着时给 bot 加一个 streamable-http 的远程 MCP 能力，令牌用 ${DSH_SECRET_名字} 引用（state.json 里没有明文）。 */
export function addMcpCapability(home: string, input: CapabilityInput, now: () => number = Date.now): CapabilityResult {
  if (dsHostRunning(home)) return { ok: false, reason: 'DSH 还在运行（state.lock 有效）：DS Bot 把整份 state.json 放在内存里，现在改会被它覆盖。请先停掉 DSH 再运行 setup' }
  const path = join(home, 'state.json')
  let state: { bots?: Record<string, { id?: string; name?: string; capabilities?: string[] }>; capabilities?: { items?: Record<string, unknown> }; revision?: number }
  try {
    state = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    return { ok: false, reason: `读不了 ${path}：${(error as Error).message}` }
  }
  const bot = Object.entries(state.bots ?? {}).map(([key, b]) => ({ ...b, id: b.id ?? key })).find(b => b.id === input.bot || b.name === input.bot)
  if (!bot || !bot.id) return { ok: false, reason: `state.json 里没有 bot：${input.bot}` }
  const header = `Bearer \${DSH_SECRET_${input.secretName}}`
  state.capabilities ??= { items: {} }
  state.capabilities.items ??= {}
  const previous = state.capabilities.items[input.name] as { createdAt?: number; url?: string; headers?: { Authorization?: string }; approved?: boolean; description?: string } | undefined
  const owned = (state.bots?.[bot.id] ?? bot) as { capabilities?: string[] }
  const alreadyThere = previous?.url === input.url && previous.headers?.Authorization === header && previous.approved === true && previous.description === CAPABILITY_DESCRIPTION && (owned.capabilities ?? []).includes(input.name)
  if (alreadyThere) return { ok: true, changed: false, botId: bot.id, botName: bot.name ?? bot.id }
  state.capabilities.items[input.name] = {
    name: input.name,
    kind: 'mcp',
    description: CAPABILITY_DESCRIPTION,
    createdBy: null,
    createdAt: previous?.createdAt ?? now(),
    updatedAt: now(),
    transport: 'streamable-http',
    url: input.url,
    headers: { Authorization: header },
    approved: true
  }
  owned.capabilities = [...new Set([...(owned.capabilities ?? []), input.name])]
  if (state.bots?.[bot.id]) state.bots[bot.id] = { ...state.bots[bot.id], ...owned }
  state.revision = (state.revision ?? 0) + 1
  const mode = statSync(path).mode & 0o777
  writeAtomic(path, JSON.stringify(state), mode)
  return { ok: true, changed: true, botId: bot.id, botName: bot.name ?? bot.id }
}

export type CapabilityState = 'ok' | 'different' | 'missing'

/**
 * 只读：这个 bot 的这个能力是不是已经按预期挂好了（地址和令牌引用都对、也挂在这个 bot 上）。
 * ok = 是；different = 有同名能力但地址或令牌引用不对；missing = 没有（或没挂在这个 bot 上）；读不了 state.json = undefined。
 * 「接入母舰」页面靠它确认：不论是 bot 自己用工具挂的（方法 A）还是插件在启动时补的（方法 B），都以 state.json 里的结果为准。
 */
export function capabilityState(home: string, input: { botId: string; name: string; url: string; secretName: string }): CapabilityState | undefined {
  try {
    const state = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')) as { bots?: Record<string, { id?: string; capabilities?: string[] }>; capabilities?: { items?: Record<string, { url?: string; headers?: Record<string, string>; transport?: string }> } }
    const bot = Object.entries(state.bots ?? {}).map(([k, v]) => ({ ...v, id: v.id ?? k })).find(b => b.id === input.botId)
    if (!bot) return undefined
    const item = state.capabilities?.items?.[input.name]
    if (!item) return 'missing'
    const header = `Bearer \${DSH_SECRET_${input.secretName}}`
    const authorization = Object.entries(item.headers ?? {}).find(([k]) => k.toLowerCase() === 'authorization')?.[1]
    // 地址和令牌引用都对才算（说明文字可以被 bot 改写，不比）
    if (item.url !== input.url || authorization !== header || (item.transport !== undefined && item.transport !== 'streamable-http')) return 'different'
    return (bot.capabilities ?? []).includes(input.name) ? 'ok' : 'missing'
  } catch {
    return undefined
  }
}

export type CapabilityHealthState = 'ready' | 'pending-restart' | 'missing' | 'error'

/**
 * bot 的母舰工具现在好不好用（页面和健康上报共用）：
 *   pending-restart  接入时记了「待挂能力」，要等主人重开 App（令牌是新写的，运行中的 DS Bot 也看不到）
 *   missing          state.json 里这个 bot 没有这个能力
 *   error            能力在，但地址 / 令牌引用不对，或令牌不在 Secrets 里 / 和接入时拿到的不一致
 *   ready            都对
 * state.json 读不了返回 undefined（不知道，不乱报）。note 是给人看的一句原因。
 */
export function capabilityHealth(o: { home: string; botId: string; name: string; url: string; secretName: string; token?: string | undefined; pending: boolean }): { state: CapabilityHealthState; note?: string } | undefined {
  if (o.pending) return { state: 'pending-restart' }
  const st = capabilityState(o.home, { botId: o.botId, name: o.name, url: o.url, secretName: o.secretName })
  if (st === undefined) return undefined
  if (st === 'missing') return { state: 'missing', note: 'bot 里还没有母舰的工具' }
  if (st === 'different') return { state: 'error', note: 'bot 里母舰工具的地址或令牌引用不对' }
  const secret = readSecretValue(o.home, o.secretName)
  if (secret === undefined) return { state: 'error', note: '令牌不在 DS Bot 的保险箱（Secrets）里' }
  if (o.token !== undefined && secret !== o.token) return { state: 'error', note: 'DS Bot 保险箱里的令牌和接入时拿到的不一致' }
  return { state: 'ready' }
}

/** 只读：这个 bot 是不是已经挂了这个能力（status 命令用）。 */
export function hasCapability(home: string, bot: string, name: string): boolean | undefined {
  try {
    const state = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')) as { bots?: Record<string, { id?: string; name?: string; capabilities?: string[] }>; capabilities?: { items?: Record<string, unknown> } }
    const b = Object.entries(state.bots ?? {}).map(([k, v]) => ({ ...v, id: v.id ?? k })).find(x => x.id === bot || x.name === bot)
    if (!b) return undefined
    return (b.capabilities ?? []).includes(name) && Boolean(state.capabilities?.items?.[name])
  } catch {
    return undefined
  }
}

/** 只读：在 state.json 里按 id 或名字找 bot（DSH 停着时没有本机 API 可问）。 */
export function findBotInState(home: string, bot: string): { id: string; name: string; role: string } | undefined {
  try {
    const state = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')) as { bots?: Record<string, { id?: string; name?: string; role?: string }> }
    const hit = Object.entries(state.bots ?? {}).map(([k, v]) => ({ id: v.id ?? k, name: v.name ?? v.id ?? k, role: v.role ?? '' })).find(b => b.id === bot || b.name === bot)
    return hit
  } catch {
    return undefined
  }
}

/** 只读：state.json 里所有 bot 的 id 和名字；文件读不出来返回 undefined（和「没有这个 bot」区分开）。 */
export function listBotsInState(home: string): Array<{ id: string; name: string }> | undefined {
  try {
    const state = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')) as { bots?: Record<string, { id?: string; name?: string }> }
    return Object.entries(state.bots ?? {}).map(([k, v]) => ({ id: v.id ?? k, name: v.name ?? v.id ?? k }))
  } catch {
    return undefined
  }
}

/**
 * 只读：state.json 里这个会话是谁的。plain = 登记在「DSH Agent」名下的普通会话；bot = 出现在任何 bot / 群的名下（自己的会话、历史段、任务、群会话）；
 * unknown = 两边都没找到，或文件读不出来。**只有 plain 才会挂上母舰工具**：刚创建的会话在 DS Bot 登记归属之前也是 unknown，所以一个新 bot 会话不会被误判成普通会话。
 * 新会话刚出现时会每几十毫秒问一次：文件的大小和修改时间没变就用上次解析的结果，不重新解析。
 */
export type SessionOwner = 'plain' | 'bot' | 'unknown'

interface OwnerIndex {
  mtimeMs: number
  ino: number
  size: number
  plain: Set<string>
  team: Set<string>
}
const ownerIndexes = new Map<string, OwnerIndex>()

/** 一份东西里出现过的所有字符串（值和键）；层数封顶，免得坏数据拖垮。 */
function collectStrings(value: unknown, into: Set<string>, depth = 0): void {
  if (typeof value === 'string') into.add(value)
  else if (depth > 24 || typeof value !== 'object' || value === null) return
  else if (Array.isArray(value)) for (const v of value) collectStrings(v, into, depth + 1)
  else {
    for (const [k, v] of Object.entries(value)) {
      into.add(k)
      collectStrings(v, into, depth + 1)
    }
  }
}

function ownerIndex(home: string): OwnerIndex | undefined {
  const path = join(home, 'state.json')
  const st = statSync(path)
  const held = ownerIndexes.get(path)
  if (held && held.mtimeMs === st.mtimeMs && held.ino === st.ino && held.size === st.size) return held
  const state = JSON.parse(readFileSync(path, 'utf8')) as { agents?: Record<string, { sessions?: unknown }>; bots?: unknown; rooms?: unknown; privateArchives?: unknown }
  const team = new Set<string>()
  for (const part of [state.bots, state.rooms, state.privateArchives]) collectStrings(part, team)
  const plain = new Set<string>()
  for (const a of Object.values(state.agents ?? {})) if (Array.isArray(a?.sessions)) for (const id of a.sessions) if (typeof id === 'string') plain.add(id)
  const index = { mtimeMs: st.mtimeMs, ino: st.ino, size: st.size, plain, team }
  ownerIndexes.set(path, index)
  return index
}

export function sessionOwner(home: string, sessionId: string): SessionOwner {
  try {
    const index = ownerIndex(home)
    if (!index) return 'unknown'
    if (index.team.has(sessionId)) return 'bot'
    return index.plain.has(sessionId) ? 'plain' : 'unknown'
  } catch {
    return 'unknown'
  }
}

/** 只读：state.json 里所有 bot（id、名字、是不是主 bot）；读不出来返回 undefined。「接入母舰」页面让成员选 bot 用，不用问 DS Bot 本机 API。 */
export function listLocalBots(home: string): Array<{ id: string; name: string; isMain: boolean }> | undefined {
  try {
    const state = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')) as { mainBotIds?: unknown; bots?: Record<string, { id?: string; name?: string }> }
    const mains = new Set(Array.isArray(state.mainBotIds) ? state.mainBotIds.filter((x): x is string => typeof x === 'string') : [])
    return Object.entries(state.bots ?? {}).map(([k, v]) => ({ id: v.id ?? k, name: v.name ?? v.id ?? k, isMain: mains.has(v.id ?? k) }))
  } catch {
    return undefined
  }
}

/**
 * 断开：在 DSH 停着时（DS Bot 还没拿 state.lock）去掉我们加的能力——只删「地址是 <母舰>/mcp、令牌引用是我们那个 Secret」的同名条目，
 * 并从所有 bot 的能力列表里摘掉。别人建的同名能力（地址不同）不动。返回有没有改。
 */
export function removeMcpCapability(home: string, input: { name: string; secretName: string }, now: () => number = Date.now): { ok: true; changed: boolean } | { ok: false; reason: string } {
  if (dsHostRunning(home, now)) return { ok: false, reason: 'DS Bot 还在运行' }
  const path = join(home, 'state.json')
  let state: { bots?: Record<string, { capabilities?: string[] }>; capabilities?: { items?: Record<string, { headers?: Record<string, string> }> }; revision?: number }
  try {
    state = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    return { ok: false, reason: `读不了 ${path}：${(error as Error).message}` }
  }
  const item = state.capabilities?.items?.[input.name]
  const ours = item && Object.values(item.headers ?? {}).some(v => typeof v === 'string' && v.includes(`DSH_SECRET_${input.secretName}`))
  if (!item || !ours) return { ok: true, changed: false }
  delete state.capabilities!.items![input.name]
  for (const b of Object.values(state.bots ?? {})) if (b.capabilities?.includes(input.name)) b.capabilities = b.capabilities.filter(c => c !== input.name)
  state.revision = (state.revision ?? 0) + 1
  writeAtomic(path, JSON.stringify(state), statSync(path).mode & 0o777)
  return { ok: true, changed: true }
}

/** 删掉 Secrets 里我们写的那条（加密 / 读不了就不动）。返回有没有删。 */
export function deleteSecret(home: string, name: string): boolean {
  const r = readSecretsFile(home)
  if (!r.ok) return false
  const rest = r.file.secrets.filter(s => s.name !== name)
  if (rest.length === r.file.secrets.length) return false
  writeAtomic(join(home, 'secrets.json'), `${JSON.stringify({ ...r.file, secrets: rest }, null, 2)}\n`, 0o600)
  return true
}
