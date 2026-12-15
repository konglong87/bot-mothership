import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import type { PromptCursor } from './prompt-log.ts'
import type { Credentials } from './types.ts'

/**
 * 插件自己的状态目录（默认 <DSH_HOME>/mothership，权限 0700，文件 0600）：
 *   bindings/<bot>.json   登录凭据（令牌的主存放处；DS Bot Secrets 里放一份给 bot 的 MCP 能力用，见 secrets.ts）
 *   state/<bot>.json      同步游标、团队记忆的「母舰 key ↔ 本机条目」对照、自己起的任务编号
 *   state/<bot>.echo      防回环登记簿（追加写，+ 登记 / - 消耗）
 * 所有写入都是「临时文件 + rename」，崩溃时不会留下半个文件。
 */

/** 文件名：非 ASCII（中文 bot 名）按码点转成 ~xxxx，不同的名字不会撞成同一个文件。 */
export const keyOf = (localBotId: string): string => localBotId.replace(/[^A-Za-z0-9._-]/gu, c => `~${c.codePointAt(0)!.toString(16)}`).slice(0, 120) || '_'

export interface TeamMapEntry {
  topic: string | null
  text: string
  localId?: string
}

export interface BindingState {
  version: 1
  /** 个人记忆：每个 journal 文件读到哪个字节了（文件变短 = 被轮转，从头来，母舰按行 id 去重）。 */
  personalCursors: Record<string, number>
  /** 团队记忆：共享 journal 里 scope=team 的新行读到哪个字节了；没有 = 还没初始化（首次从文件末尾开始，不提议历史）。 */
  teamCursor?: number
  /** 已经从母舰同步到哪个序号。 */
  teamSeq: number
  /** 母舰上次告诉我们的 scopeEpoch（这个 bot 的角色 + 仓库集合 + 仓库标签的摘要）；变了就整份重拉。老母舰没有，就一直没有。 */
  teamEpoch?: string
  /** 母舰 key ↔ 本机条目。本机条目 id 是 DS Bot 按内容算的，改了正文就变，所以对不上时靠主题 + 正文找。 */
  teamMap: Record<string, TeamMapEntry>
  /** 插件自己提议的团队记忆（最近 200 条）：母舰下发时按 proposalId 对上，本机已经有这条了，不要再写一遍。 */
  teamProposals: Record<string, { op: string; text?: string; topic: string | null; key: string | null; at: string; /** 母舰最近一次告诉我们的状态；没有这个字段 = 旧版本写的，当 pending 看。 */ status?: 'pending' | 'applied' }>
  /** 插件自己起的 DS Bot 任务（只清理这些，不碰别人通过同一个 API 令牌起的）。 */
  ownRuns: Array<{ runId: string; at: string; mode: string }>
  /** 母舰拒绝的团队记忆提议（最近 20 条），给 status 命令看。 */
  rejected: Array<{ at: string; localRef: string; reason: string }>
}

const emptyState = (): BindingState => ({ version: 1, personalCursors: {}, teamSeq: 0, teamMap: {}, teamProposals: {}, ownRuns: [], rejected: [] })

/** 「接入母舰」页面写下的接入结果（配置里没写 mothershipUrl / bindings 时，插件靠它知道连谁）。不含令牌：令牌在凭据文件里。 */
export interface StoredConnection {
  version: 1
  mothershipUrl: string
  /** DS Bot 里的 bot id（不是名字：成员改名后还认得）。 */
  localBotId: string
  localBotName: string
  motherBotId: string
  /** 能力名（模型看到的工具前缀 mcp__<能力名>__*）和令牌在 Secrets 里的名字。 */
  capability: string
  tokenSecret: string
  connectedAt: string
}

/** 方法 B 的「待完成」：能力还没挂上，插件下次启动时、DS Bot 读 state.json 之前补上。 */
export interface PendingCapability {
  version: 1
  botId: string
  name: string
  url: string
  secretName: string
  at: string
}

/**
 * 等管理员审核的接入（申请加入，或要审核的群邀请）：存在 stateDir 里，页面关了、App 重开了插件也接着等。
 * waiting = 还在等；denied / expired = 有结果了，等成员看了点「重新申请」再清掉。
 */
export interface PendingApproval {
  version: 1
  kind: 'apply' | 'invite'
  mothershipUrl: string
  deviceCode: string
  /** 轮询间隔（秒）。 */
  interval: number
  /** 过期时刻（毫秒时间戳）。 */
  expiresAt: number
  submittedAt: string
  /** DS Bot 里选的 bot。 */
  localBotId: string
  localBotName: string
  personName?: string
  role?: string
  /** 申请 / 兑换时发给母舰的名字、说明、头像指纹：审核通过后当作「已同步的基线」（等审核期间在 DS Bot 里改了名字，通过后才会同步过去）。老记录没有。 */
  sentProfile?: ProfileSnapshot
  status: 'waiting' | 'denied' | 'expired' | 'delivered'
  /** 管理员拒绝时写的理由。 */
  reason?: string
}

/** 「断开母舰」：下次启动时（DS Bot 还没读配置）清掉我们加的东西。 */
export interface PendingDisconnect {
  version: 1
  botId: string
  capability: string
  tokenSecret: string
  at: string
}

/** 插件自己在 DS Bot 里建的本机 API 令牌（只记 keyId，明文在 ds-bot-api.token 里）：断开时只删自己建的。 */
export interface ProvisionedToken {
  version: 1
  keyId: string
  /** 建令牌时 api-config.json 里 API 是不是本来就开着。 */
  apiWasEnabled: boolean
  at: string
}

export interface ProfileSnapshot {
  name: string
  description: string
  /** 头像的指纹（没有头像 = 空串）。 */
  avatar: string
}

export type Scope = 'personal' | 'team'

/** 每日记忆快照：交到了哪一天（本机日期）、当时记忆内容的指纹。 */
export interface SnapshotState {
  lastDate?: string
  lastHash?: string
}

export interface AutoJoinState {
  optOut: string[]
  attempted: string[]
}

/** 防回环指纹：范围 + 操作 + 正文（不含主题：同一段正文在 API 写入和 journal 里的主题名不一定一样）。 */
export const fingerprint = (scope: Scope, op: string, text: string): string => createHash('sha256').update(`${scope}\0${op}\0${text.trim()}`).digest('hex').slice(0, 24)

const ECHO_TTL_MS = 24 * 3600_000
const ECHO_COMPACT_LINES = 2000

function writeAtomic(path: string, content: string): void {
  const temp = `${path}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`
  writeFileSync(temp, content, { mode: 0o600 })
  chmodSync(temp, 0o600)
  renameSync(temp, path)
}

function rm(path: string): void {
  try {
    unlinkSync(path)
  } catch {
    /* 本来就没有 */
  }
}

function readJson<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false // 0 和负数在 kill 里表示进程组，不能当成一个进程
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export const newInstance = (): string => `${hostname().replace(/[^A-Za-z0-9._-]/g, '').slice(0, 30) || 'host'}-${randomBytes(4).toString('hex')}`

export class PluginStore {
  readonly dir: string
  private readonly now: () => Date

  constructor(dir: string, now: () => Date = () => new Date()) {
    this.dir = dir
    this.now = now
    for (const sub of ['bindings', 'state', 'connections', 'pending-capabilities', 'pending-disconnects']) mkdirSync(join(dir, sub), { recursive: true, mode: 0o700 })
    try {
      chmodSync(dir, 0o700)
    } catch {
      /* 不是自己建的目录 */
    }
  }

  private bindingPath = (localBotId: string) => join(this.dir, 'bindings', `${keyOf(localBotId)}.json`)
  private statePath = (localBotId: string) => join(this.dir, 'state', `${keyOf(localBotId)}.json`)
  private localIdPath = (localBotId: string) => join(this.dir, 'state', `${keyOf(localBotId)}.local.json`)
  private profilePath = (localBotId: string) => join(this.dir, 'state', `${keyOf(localBotId)}.profile.json`)
  private promptCursorPath = (localBotId: string) => join(this.dir, 'state', `${keyOf(localBotId)}.prompts.json`)
  private promptPrefPath = () => join(this.dir, 'prompt-log.json')
  private sessionMcpPrefPath = () => join(this.dir, 'session-mcp.json')
  private snapshotPath = (localBotId: string) => join(this.dir, 'state', `${keyOf(localBotId)}.snapshot.json`)
  private autoJoinPath = () => join(this.dir, 'auto-join.json')
  private echoPath = (localBotId: string) => join(this.dir, 'state', `${keyOf(localBotId)}.echo`)

  // ---- 凭据 ----
  loadCredentials(localBotId: string): Credentials | undefined {
    return readJson<Credentials>(this.bindingPath(localBotId))
  }

  saveCredentials(c: Credentials): void {
    writeAtomic(this.bindingPath(c.localBotId), `${JSON.stringify(c, null, 2)}\n`)
  }

  deleteCredentials(localBotId: string): boolean {
    const path = this.bindingPath(localBotId)
    if (!existsSync(path)) return false
    unlinkSync(path) // 令牌在母舰那边仍然有效，要作废得让管理员吊销；这里只删本机这份
    return true
  }

  /** 状态目录里所有已登录的绑定（status / setup 用）。 */
  listCredentials(): Credentials[] {
    const dir = join(this.dir, 'bindings')
    return readdirSync(dir)
      .filter(f => f.endsWith('.json'))
      .flatMap(f => {
        try {
          const c = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Credentials
          return c.localBotId && c.token ? [c] : []
        } catch {
          return []
        }
      })
  }

  /** 凭据文件的「戳」：login 在另一个进程里写了新凭据，运行中的插件靠它发现。 */
  credentialsStamp(localBotId: string): string {
    try {
      const s = statSync(this.bindingPath(localBotId))
      return `${s.mtimeMs}:${s.size}`
    } catch {
      return ''
    }
  }

  markRevoked(localBotId: string, reason: string): void {
    const c = this.loadCredentials(localBotId)
    if (!c) return
    this.saveCredentials({ ...c, revokedAt: this.now().toISOString(), revokedReason: reason })
  }

  /** 拿一个能用的实例编号：记录里的进程已经死了（或就是自己）才复用，否则新生成一个（母舰的租约会挡住重复的实例）。 */
  claimInstance(localBotId: string): string {
    const c = this.loadCredentials(localBotId)
    if (!c) throw new Error(`${localBotId} 还没有登录`)
    const reusable = c.instance && (c.instancePid === process.pid || !pidAlive(c.instancePid))
    const instance = reusable ? c.instance : newInstance()
    if (instance !== c.instance || c.instancePid !== process.pid) this.saveCredentials({ ...c, instance, instancePid: process.pid })
    return instance
  }

  // ---- 接入结果：每个 bot 一个文件 connections/<bot>.json（页面和命令行 login 都写这里；旧版的单个 connection.json 读得到、第一次写时并进来）----
  private connectionPath = () => join(this.dir, 'connection.json') // 旧版：只能有一个
  private connectionFile = (localBotId: string) => join(this.dir, 'connections', `${keyOf(localBotId)}.json`)
  private pendingPath = () => join(this.dir, 'pending-capability.json') // 旧版：只能有一个
  private pendingFile = (botId: string) => join(this.dir, 'pending-capabilities', `${keyOf(botId)}.json`)

  /** 目录里所有合法的记录，加上旧版单文件里的那一条（同一个 bot 以目录里的为准）。 */
  private records<T extends { localBotId?: string; botId?: string }>(dir: string, legacy: string, valid: (v: Partial<T>) => boolean, idOf: (v: T) => string, order: (v: T) => string): T[] {
    const out = new Map<string, T>()
    const read = (path: string): void => {
      try {
        const v = readJson<Partial<T>>(path)
        if (v && valid(v)) out.set(idOf(v as T), out.get(idOf(v as T)) ?? (v as T))
      } catch {
        /* 坏文件当没有 */
      }
    }
    const d = join(this.dir, dir)
    for (const f of existsSync(d) ? readdirSync(d).filter(n => n.endsWith('.json')).sort() : []) read(join(d, f))
    read(legacy)
    return [...out.values()].sort((x, y) => order(x).localeCompare(order(y)) || idOf(x).localeCompare(idOf(y)))
  }

  listConnections(): StoredConnection[] {
    return this.records<StoredConnection>('connections', this.connectionPath(), c => typeof c.mothershipUrl === 'string' && typeof c.localBotId === 'string' && typeof c.motherBotId === 'string' && typeof c.capability === 'string' && typeof c.tokenSecret === 'string', c => c.localBotId, c => c.connectedAt ?? '')
  }

  /** 没给 bot = 第一个（旧版只有一个时的用法）。 */
  loadConnection(localBotId?: string): StoredConnection | undefined {
    const all = this.listConnections()
    return localBotId === undefined ? all[0] : all.find(c => c.localBotId === localBotId)
  }

  saveConnection(c: StoredConnection): void {
    this.migrateLegacy('connection.json', 'connections', () => this.listConnections(), x => this.connectionFile(x.localBotId), c.localBotId, 'localBotId')
    writeAtomic(this.connectionFile(c.localBotId), `${JSON.stringify(c, null, 2)}\n`)
  }

  /** 没给 bot = 全部清掉（旧版只有一个时的用法）。 */
  clearConnection(localBotId?: string): void {
    this.migrateLegacy('connection.json', 'connections', () => this.listConnections(), x => this.connectionFile(x.localBotId), undefined, 'localBotId')
    for (const c of localBotId === undefined ? this.listConnections() : [{ localBotId }]) rm(this.connectionFile(c.localBotId))
  }

  /** 旧版单文件里还有记录：先搬进目录（除了马上要被覆盖 / 删掉的那个），再删旧文件。 */
  private migrateLegacy<T>(legacyName: string, _dir: string, list: () => T[], file: (x: T) => string, except: string | undefined, key: string): void {
    const legacy = join(this.dir, legacyName)
    if (!existsSync(legacy)) return
    for (const x of list()) if (!existsSync(file(x)) && (x as Record<string, unknown>)[key] !== except) writeAtomic(file(x), `${JSON.stringify(x, null, 2)}\n`)
    rm(legacy)
  }

  listPendings(): PendingCapability[] {
    return this.records<PendingCapability>('pending-capabilities', this.pendingPath(), p => typeof p.botId === 'string' && typeof p.name === 'string' && typeof p.url === 'string' && typeof p.secretName === 'string', p => p.botId, p => p.at ?? '')
  }

  /** 没给 bot = 第一个。 */
  loadPending(botId?: string): PendingCapability | undefined {
    const all = this.listPendings()
    return botId === undefined ? all[0] : all.find(p => p.botId === botId)
  }

  savePending(p: PendingCapability): void {
    this.migrateLegacy('pending-capability.json', 'pending-capabilities', () => this.listPendings(), x => this.pendingFile(x.botId), p.botId, 'botId')
    writeAtomic(this.pendingFile(p.botId), `${JSON.stringify(p, null, 2)}\n`)
  }

  /** 没给 bot = 全部清掉。 */
  clearPending(botId?: string): void {
    this.migrateLegacy('pending-capability.json', 'pending-capabilities', () => this.listPendings(), x => this.pendingFile(x.botId), undefined, 'botId')
    for (const p of botId === undefined ? this.listPendings() : [{ botId }]) rm(this.pendingFile(p.botId))
  }

  // ---- 等管理员审核的接入 ----
  private approvalPath = () => join(this.dir, 'pending-approval.json')
  private disconnectPath = () => join(this.dir, 'pending-disconnect.json')
  private provisionedPath = () => join(this.dir, 'provisioned-token.json')

  loadApproval(): PendingApproval | undefined {
    try {
      const a = readJson<Partial<PendingApproval>>(this.approvalPath())
      if (!(a && typeof a.deviceCode === 'string' && typeof a.mothershipUrl === 'string' && typeof a.localBotId === 'string' && typeof a.expiresAt === 'number' && (a.status === 'waiting' || a.status === 'denied' || a.status === 'expired' || a.status === 'delivered'))) return undefined
      // sentProfile 是后加的、只当「已同步的基线」用：格式不对就丢掉（退回读本机），免得把错的基线写进资料同步
      const p = a.sentProfile as Partial<ProfileSnapshot> | undefined
      if (p !== undefined && !(p && typeof p === 'object' && typeof p.name === 'string' && p.name !== '' && typeof p.description === 'string' && typeof p.avatar === 'string')) delete a.sentProfile
      return a as PendingApproval
    } catch {
      return undefined
    }
  }

  saveApproval(a: PendingApproval): void {
    writeAtomic(this.approvalPath(), `${JSON.stringify(a, null, 2)}\n`)
  }

  clearApproval(): void {
    try {
      unlinkSync(this.approvalPath())
    } catch {
      /* 本来就没有 */
    }
  }

  // ---- 断开：每个 bot 一个文件 pending-disconnects/<bot>.json（旧版的单个 pending-disconnect.json 读得到）----
  private disconnectFile = (botId: string) => join(this.dir, 'pending-disconnects', `${keyOf(botId)}.json`)

  listDisconnects(): PendingDisconnect[] {
    return this.records<PendingDisconnect>('pending-disconnects', this.disconnectPath(), d => typeof d.botId === 'string' && typeof d.capability === 'string' && typeof d.tokenSecret === 'string', d => d.botId, d => d.at ?? '')
  }

  /** 没给 bot = 第一个。 */
  loadDisconnect(botId?: string): PendingDisconnect | undefined {
    const all = this.listDisconnects()
    return botId === undefined ? all[0] : all.find(d => d.botId === botId)
  }

  saveDisconnect(d: PendingDisconnect): void {
    this.migrateLegacy('pending-disconnect.json', 'pending-disconnects', () => this.listDisconnects(), x => this.disconnectFile(x.botId), d.botId, 'botId')
    writeAtomic(this.disconnectFile(d.botId), `${JSON.stringify(d, null, 2)}\n`)
  }

  /** 没给 bot = 全部清掉。 */
  clearDisconnect(botId?: string): void {
    this.migrateLegacy('pending-disconnect.json', 'pending-disconnects', () => this.listDisconnects(), x => this.disconnectFile(x.botId), undefined, 'botId')
    for (const d of botId === undefined ? this.listDisconnects() : [{ botId }]) rm(this.disconnectFile(d.botId))
  }

  loadProvisioned(): ProvisionedToken | undefined {
    try {
      const p = readJson<Partial<ProvisionedToken>>(this.provisionedPath())
      return p && typeof p.keyId === 'string' ? (p as ProvisionedToken) : undefined
    } catch {
      return undefined
    }
  }

  saveProvisioned(p: ProvisionedToken): void {
    writeAtomic(this.provisionedPath(), `${JSON.stringify(p, null, 2)}\n`)
  }

  clearProvisioned(): void {
    try {
      unlinkSync(this.provisionedPath())
    } catch {
      /* 本来就没有 */
    }
  }

  // ---- 同步状态 ----
  loadState(localBotId: string): BindingState {
    return { ...emptyState(), ...(readJson<Partial<BindingState>>(this.statePath(localBotId)) ?? {}) }
  }

  saveState(localBotId: string, state: BindingState): void {
    writeAtomic(this.statePath(localBotId), `${JSON.stringify(state)}\n`)
  }

  // ---- DS Bot 里的 bot id ----
  /**
   * 配置里的 localBotId 常常写的是名字，成员在 DS Bot 里改名后按名字就找不到了；DS Bot 内部的 bot id 不会变。
   * login / setup / 绑定第一次解析成功时记下来，之后先按 id 找、再按名字找（按名字找到的和记录不同就更新）。
   */
  loadLocalId(localBotId: string): string | undefined {
    const id = readJson<{ id?: unknown }>(this.localIdPath(localBotId))?.id
    return typeof id === 'string' && id ? id : undefined
  }

  saveLocalId(localBotId: string, id: string): void {
    writeAtomic(this.localIdPath(localBotId), `${JSON.stringify({ id })}\n`)
  }

  // ---- 名录资料快照 ----
  /**
   * 上次看到的 DS Bot 里的名字 / 简介 / 头像指纹（不是母舰那边的值：login 时 --name 覆盖过的名字，不会被 DS Bot 里没变的名字改回去）。
   * 单独一个文件：同步状态文件被好几个周期任务「读—改—写」，放在里面会被别的任务用旧内容盖掉。
   */
  loadProfile(localBotId: string): ProfileSnapshot | undefined {
    return readJson<ProfileSnapshot>(this.profilePath(localBotId))
  }

  saveProfile(localBotId: string, snap: ProfileSnapshot): void {
    writeAtomic(this.profilePath(localBotId), `${JSON.stringify(snap)}\n`)
  }

  // ---- 会话日志 ----
  /** 读到会话文件的哪里了。单独一个文件（理由同名录资料快照：不能被别的周期任务用旧内容盖掉）。 */
  loadPromptCursor(localBotId: string): PromptCursor | undefined {
    const c = readJson<Partial<PromptCursor>>(this.promptCursorPath(localBotId))
    return c && typeof c.conversation === 'string' && typeof c.seq === 'number' && typeof c.offset === 'number' && typeof c.mtimeMs === 'number' && typeof c.size === 'number' ? (c as PromptCursor) : undefined
  }

  savePromptCursor(localBotId: string, cursor: PromptCursor): void {
    writeAtomic(this.promptCursorPath(localBotId), `${JSON.stringify(cursor)}\n`)
  }

  /** 成员在「接入母舰」页面里对「上传我对 bot 说的话」的选择：没选过 = undefined（默认打开）。at = 改的时刻（毫秒）：重新打开之前打的字不传。 */
  loadPromptPref(): { enabled: boolean; at: number } | undefined {
    const v = readJson<{ enabled?: unknown; at?: unknown }>(this.promptPrefPath())
    return v && typeof v.enabled === 'boolean' ? { enabled: v.enabled, at: typeof v.at === 'number' ? v.at : 0 } : undefined
  }

  savePromptPref(enabled: boolean): { enabled: boolean; at: number } {
    const pref = { enabled, at: this.now().getTime() }
    writeAtomic(this.promptPrefPath(), `${JSON.stringify(pref)}\n`)
    return pref
  }

  /** 成员在「接入母舰」页面里对「普通会话也能用母舰」的选择：没选过 = undefined（默认打开）。 */
  loadSessionMcpPref(): boolean | undefined {
    const v = readJson<{ enabled?: unknown }>(this.sessionMcpPrefPath())
    return v && typeof v.enabled === 'boolean' ? v.enabled : undefined
  }

  saveSessionMcpPref(enabled: boolean): void {
    writeAtomic(this.sessionMcpPrefPath(), `${JSON.stringify({ enabled, at: this.now().getTime() })}\n`)
  }

  // ---- 每日记忆快照 ----
  /** 上次交到哪一天、当时的内容指纹（没变化就不再交）。单独一个文件（理由同名录资料快照）。 */
  loadSnapshotState(localBotId: string): SnapshotState {
    const v = readJson<Partial<SnapshotState>>(this.snapshotPath(localBotId))
    return { ...(typeof v?.lastDate === 'string' ? { lastDate: v.lastDate } : {}), ...(typeof v?.lastHash === 'string' ? { lastHash: v.lastHash } : {}) }
  }

  saveSnapshotState(localBotId: string, state: SnapshotState): void {
    writeAtomic(this.snapshotPath(localBotId), `${JSON.stringify(state)}\n`)
  }

  // ---- 新 bot 自动接入 ----
  /** optOut = 成员在「接入母舰」页标了「不接入」的 DS Bot 里的 bot id；attempted = 已经自动申请过一次的（被拒绝后不再自动重试，要接入请在页面里手动申请）。 */
  loadAutoJoin(): AutoJoinState {
    const v = readJson<Partial<AutoJoinState>>(this.autoJoinPath())
    const ids = (x: unknown): string[] => (Array.isArray(x) ? x.filter((i): i is string => typeof i === 'string').slice(0, 200) : [])
    return { optOut: ids(v?.optOut), attempted: ids(v?.attempted) }
  }

  saveAutoJoin(state: AutoJoinState): void {
    writeAtomic(this.autoJoinPath(), `${JSON.stringify(state)}\n`)
  }

  // ---- 防回环登记簿 ----
  /** 在「向本机 DS Bot 写一条记忆」之前登记：这条写入会在 journal 里留下一行，扫描时认出来就不当成新提议。 */
  echoAdd(localBotId: string, fp: string): void {
    appendFileSync(this.echoPath(localBotId), `+${fp}\t${this.now().getTime()}\n`, { mode: 0o600 })
  }

  /** 写入失败了：撤销登记。 */
  echoUndo(localBotId: string, fp: string): void {
    appendFileSync(this.echoPath(localBotId), `-${fp}\n`, { mode: 0o600 })
  }

  /** 读出当前还没被消耗的登记（过期的不算）。扫描一批 journal 前读一次，扫完把消耗的写回。 */
  echoLoad(localBotId: string): Map<string, number> {
    const path = this.echoPath(localBotId)
    let text: string
    try {
      text = readFileSync(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map()
      throw error
    }
    const lines = text.split('\n').filter(Boolean)
    const cutoff = this.now().getTime() - ECHO_TTL_MS
    const counts = new Map<string, number>()
    for (const line of lines) {
      const fp = line.slice(1, 25)
      if (line[0] === '+') {
        const at = Number(line.split('\t')[1] ?? 0)
        if (at >= cutoff) counts.set(fp, (counts.get(fp) ?? 0) + 1)
      } else if (line[0] === '-') {
        const left = (counts.get(fp) ?? 0) - 1
        if (left > 0) counts.set(fp, left)
        else counts.delete(fp)
      }
    }
    if (lines.length > ECHO_COMPACT_LINES) {
      const at = this.now().getTime()
      writeAtomic(path, [...counts].flatMap(([fp, n]) => Array.from({ length: n }, () => `+${fp}\t${at}\n`)).join(''))
    }
    return counts
  }

  echoConsume(localBotId: string, fps: string[]): void {
    if (fps.length > 0) appendFileSync(this.echoPath(localBotId), fps.map(fp => `-${fp}\n`).join(''), { mode: 0o600 })
  }
}
