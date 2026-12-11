import { createHash, randomBytes } from 'node:crypto'
import { CollabError, SAFE_ID } from './collab/types.ts'
import { DIRECTORY_MODES, TRUST_LEVELS } from './model.ts'
import type { BotRole, ClientKind, BotRow, BotSettings, RouteStep, Trust } from './model.ts'
import { Roles } from './roles.ts'
import { StoreConflictError } from './store/types.ts'
import type { MothershipStore, Tx } from './store/types.ts'

/** viaGrace：用的是已经被换发掉、还在宽限期里的旧令牌（续期接口不认它）。 */
export type AuthResult = { ok: true; bot: BotRow; viaGrace: boolean } | { ok: false; reason: 'no_token' | 'bad_token' | 'revoked' | 'expired' | 'disabled' }

export type LeaseResult = { ok: true; renewed: boolean } | { ok: false; heldBy: string; expiresInMs: number }

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/** 令牌很长且随机，所以只存 SHA-256，不需要慢哈希；明文只在注册时给出一次。 */
export const TOKEN_PREFIX = 'mst_'

/** external 的令牌默认 30 天有效；续期、设备码换发都按这个重新计。 */
export const EXTERNAL_TTL_DAYS = 30
/** 续期以后，旧令牌再认多久（让客户端有时间把新令牌换进去）。 */
export const TOKEN_GRACE_MS = 5 * 60_000

export const newToken = (): string => `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
export const hashToken = sha256

/** 最近这么久内有过请求（MCP、推送心跳、健康上报、别的接口）= 在线。 */
export const ONLINE_WINDOW_MS = 120_000
/** 插件每 5 分钟报一次健康（它的心跳）；窗口盖住一次再留 1 分钟余量，长连接掉了也不会在两次上报之间闪成离线。 */
export const HEARTBEAT_WINDOW_MS = 6 * 60_000
/** 同一个 bot 写 lastSeenAt 的最小间隔（推送心跳 15 秒一次，每次都写没必要）。 */
const SEEN_THROTTLE_MS = 10_000

const expired = (bot: BotRow, nowMs: number): boolean => !!bot.expiresAt && Date.parse(bot.expiresAt) <= nowMs

/** 能用 = 没吊销、没被管理员停用、令牌没过期。 */
export const usable = (bot: BotRow, nowMs: number): boolean => bot.status === 'active' && !bot.disabledAt && !expired(bot, nowMs)

/**
 * 在线判断（全站唯一的规则）：能用（没吊销、没停用、令牌没过期），并且满足其一：
 * 持有租约（常驻连接还活着）、最近 2 分钟内有过请求（lastSeenAt）、最近 6 分钟内报过健康（插件心跳）。
 */
export const onlineOf = (bot: BotRow, signals: { lease: boolean; heartbeatAt?: string | null }, nowMs: number): boolean => {
  if (!usable(bot, nowMs)) return false
  if (signals.lease) return true
  const within = (iso: string | null | undefined, ms: number) => !!iso && nowMs - Date.parse(iso) < ms
  return within(bot.lastSeenAt, ONLINE_WINDOW_MS) || within(signals.heartbeatAt, HEARTBEAT_WINDOW_MS)
}

/** bot 注册表、令牌认证和租约。规则在这里，存储在 store 后面。 */
export class Registry {
  private readonly store: MothershipStore
  private readonly now: () => Date
  private readonly seenAt = new Map<string, number>()
  /** 角色清单（管理员维护）。 */
  readonly roles: Roles
  /** 新 bot 默认的名录可见范围（配置文件给的；没给 = 团队可见）。管理员在后台「设置」页改的存在数据库里，优先于它。 */
  baseNewBotDirectory: BotSettings['directory'] = 'team'

  constructor(store: MothershipStore, now: () => Date = () => new Date()) {
    this.store = store
    this.now = now
    this.roles = new Roles(store)
  }

  /** 注册一个 bot，返回令牌明文（只此一次）。给了 tx 就在那个事务里写（设备码批准要和请求状态一起提交）。 */
  async register(input: { id: string; owner: string; role: BotRole; trust: Trust; ttlDays?: number; displayName?: string; description?: string; avatar?: string; clientKind?: ClientKind }, tx?: Tx): Promise<{ bot: BotRow; token: string }> {
    if (!SAFE_ID.test(input.id)) throw new CollabError('BAD_ID', `bot id 不合法：${input.id}`)
    if (!SAFE_ID.test(input.owner)) throw new CollabError('BAD_ID', `主人不合法：${input.owner}（每个 bot 必须有一个真人主人）`)
    await this.roles.mustGet(input.role, tx)
    if (!TRUST_LEVELS.includes(input.trust)) throw new CollabError('BAD_TRUST', `信任等级应为 ${TRUST_LEVELS.join(' | ')}`)
    if ((await this.roles.isCritical(input.role, tx)) && input.trust !== 'hosted') {
      throw new CollabError('TRUST_ROLE_MISMATCH', `${input.role} 是关键链路角色，只能由 hosted（托管）bot 担任，不能是 ${input.trust}`)
    }
    const token = newToken()
    const created = this.now()
    const ttlDays = input.ttlDays ?? (input.trust === 'external' ? EXTERNAL_TTL_DAYS : undefined)
    const bot: BotRow = {
      id: input.id,
      owner: input.owner,
      role: input.role,
      trust: input.trust,
      status: 'active',
      createdAt: created.toISOString(),
      expiresAt: ttlDays ? new Date(created.getTime() + ttlDays * 86_400_000).toISOString() : null,
      revokedAt: null,
      lastSeenAt: null,
      clientName: null,
      clientVersion: null,
      protocolVersion: null,
      displayName: input.displayName ?? null,
      description: input.description ?? null,
      avatar: input.avatar ?? null,
      disabledAt: null,
      clientKind: input.clientKind ?? 'ds-bot'
    }
    try {
      await (tx ?? this.store).bots.insert(bot, sha256(token))
    } catch (error) {
      if (error instanceof StoreConflictError) throw new CollabError('ALREADY_REGISTERED', `${input.id} 已经注册过（吊销后也不能复用 id；要换令牌请先吊销再用新 id）`)
      throw error
    }
    // 主人（「人」）还不存在就建一条，显示名默认等于编号；批准时给了显示名的话，调用方（设备码批准）已经先建好了
    const people = (tx ?? this.store).people
    if (!(await people.get(bot.owner))) await people.insert({ id: bot.owner, displayName: bot.owner, createdAt: created.toISOString(), updatedAt: created.toISOString() })
    // 新 bot 的名录可见范围按「新 bot 默认值」设（后台「设置」页）；默认的团队可见不用存。只影响这一个新 bot，已有的 bot 不变。
    const directory = await this.newBotDirectory(tx)
    if (directory !== 'team') await (tx ?? this.store).settings.put(bot.id, { directory }, created.toISOString())
    return { bot, token }
  }

  /** 主人编号 → 显示名（没设过的主人不在里面，调用方用编号兜底）。 */
  async ownerNames(): Promise<Map<string, string>> {
    return new Map((await this.store.people.list()).map(p => [p.id, p.displayName]))
  }

  /** 现在新 bot 的默认名录可见范围：后台改过的（数据库）→ 配置里的 → 团队可见。每次现读数据库，命令行（另一个进程）注册也认。 */
  async newBotDirectory(tx?: Tx): Promise<BotSettings['directory']> {
    const row = await (tx ?? this.store).systemSettings.get('newBotDefaults')
    const v = (row?.value as { directory?: unknown } | undefined)?.directory
    return typeof v === 'string' && (DIRECTORY_MODES as readonly string[]).includes(v) ? (v as BotSettings['directory']) : this.baseNewBotDirectory
  }

  /**
   * 换发令牌（续期、设备码重新登录）。graceMs > 0：旧令牌在这段时间里还认（续期用，5 分钟）；0：旧令牌立即作废。
   * 有过期时间的 bot（external）重新从现在起算 30 天；没有过期时间的保持不过期。
   * expectedToken：只在 bot 当前令牌正是它的时候才换（两个并发的续期只有一个成功 → 返回 undefined）。
   */
  async rotateToken(id: string, opts: { graceMs: number; expectedToken?: string }, tx?: Tx): Promise<{ bot: BotRow; token: string } | undefined> {
    const repo = (tx ?? this.store).bots
    const bot = await repo.get(id)
    if (!bot) throw new CollabError('UNKNOWN_BOT', `没有这个 bot：${id}`)
    if (bot.status !== 'active') throw new CollabError('BOT_REVOKED', `${id} 已吊销，不能换发令牌`)
    const now = this.now()
    const token = newToken()
    const expiresAt = bot.expiresAt ? new Date(now.getTime() + EXTERNAL_TTL_DAYS * 86_400_000).toISOString() : null
    const swapped = await repo.replaceToken(id, sha256(token), {
      ...(opts.expectedToken ? { expectedHash: sha256(opts.expectedToken) } : {}),
      retireOldUntil: opts.graceMs > 0 ? new Date(now.getTime() + opts.graceMs).toISOString() : null,
      expiresAt,
      nowIso: now.toISOString()
    })
    if (!swapped) return undefined
    return { bot: { ...bot, expiresAt }, token }
  }

  async revoke(id: string): Promise<BotRow> {
    await this.mustGet(id)
    await this.store.transaction(async tx => {
      await tx.bots.revoke(id, this.now().toISOString())
      await tx.leases.delete(id)
    })
    return this.mustGet(id)
  }

  /** 管理员停用 / 启用：停用 = 令牌暂时不认、租约释放；吊销过的不能再改。 */
  async setDisabled(id: string, disabled: boolean): Promise<BotRow> {
    const bot = await this.mustGet(id)
    if (bot.status !== 'active') throw new CollabError('BOT_REVOKED', `${id} 的令牌已经吊销，不能停用或启用`)
    await this.store.transaction(async tx => {
      await tx.bots.setDisabled(id, disabled ? this.now().toISOString() : null)
      if (disabled) await tx.leases.delete(id)
    })
    return this.mustGet(id)
  }

  get(id: string): Promise<BotRow | undefined> {
    return this.store.bots.get(id)
  }

  /** 按 id 取一个能用的 bot（没吊销、没停用、令牌没过期）；不是就返回 undefined。 */
  async getUsable(id: string): Promise<BotRow | undefined> {
    const bot = await this.store.bots.get(id)
    return bot && usable(bot, this.now().getTime()) ? bot : undefined
  }

  async mustGet(id: string): Promise<BotRow> {
    const bot = await this.store.bots.get(id)
    if (!bot) throw new CollabError('UNKNOWN_BOT', `没有这个 bot：${id}`)
    return bot
  }

  list(): Promise<BotRow[]> {
    return this.store.bots.list()
  }

  /** 身份只来自令牌。失败原因只写审计，不告诉调用方（都回 401）。 */
  async authenticate(token: string | undefined): Promise<AuthResult> {
    if (!token) return { ok: false, reason: 'no_token' }
    const hash = sha256(token)
    let bot = await this.store.bots.getByTokenHash(hash)
    let viaGrace = false
    if (!bot) {
      bot = await this.store.bots.getByRetiredTokenHash(hash, this.now().toISOString())
      viaGrace = !!bot
    }
    if (!bot) return { ok: false, reason: 'bad_token' }
    if (bot.status !== 'active') return { ok: false, reason: 'revoked' }
    if (bot.disabledAt) return { ok: false, reason: 'disabled' }
    if (expired(bot, this.now().getTime())) return { ok: false, reason: 'expired' }
    return { ok: true, bot, viaGrace }
  }

  /** 记下最后在线时间；initialize 时再记下客户端名、版本和协商出的协议版本（方案 5.3 第 4 步）。 */
  touch(id: string, client?: { name?: string; version?: string; protocolVersion?: string }): Promise<void> {
    const at = this.now().toISOString()
    return this.store.bots.touch(id, at, client?.name ? { name: client.name, ...(client.version ? { version: client.version } : {}), ...(client.protocolVersion ? { protocolVersion: client.protocolVersion } : {}) } : undefined)
  }

  /** 认证通过的请求都算「它在」：记下 lastSeenAt（同一个 bot 10 秒内只写一次）。插件走长连接和健康上报，不调 MCP，只靠这一条才有 lastSeenAt。 */
  async seen(id: string): Promise<void> {
    const nowMs = this.now().getTime()
    const last = this.seenAt.get(id)
    if (last !== undefined && nowMs - last < SEEN_THROTTLE_MS) return
    this.seenAt.set(id, nowMs)
    await this.touch(id)
  }

  // ---------- 租约：同一个 bot 同一时间只有一个常驻实例 ----------

  /** 拿租约或续租。别的实例持有且没过期 → 拒绝（不顶掉：顶掉会让被盗令牌的人踢掉真正的实例，而且旧实例可能还在写）。 */
  acquireLease(botId: string, instance: string, ttlMs: number): Promise<LeaseResult> {
    return this.store.transaction(async tx => {
      const nowMs = this.now().getTime()
      const held = await tx.leases.get(botId)
      if (held && held.expiresAt > nowMs && held.instance !== instance) return { ok: false as const, heldBy: held.instance, expiresInMs: held.expiresAt - nowMs }
      const renewed = !!held && held.instance === instance && held.expiresAt > nowMs
      await tx.leases.put({ botId, instance, acquiredAt: renewed ? held.acquiredAt : this.now().toISOString(), expiresAt: nowMs + ttlMs })
      return { ok: true as const, renewed }
    })
  }

  /** 释放租约。给了 instance 就只释放自己的；不给（人在命令行里）= 强制释放。 */
  releaseLease(botId: string, instance?: string): Promise<boolean> {
    return this.store.leases.delete(botId, instance)
  }

  async leaseOf(botId: string): Promise<{ instance: string; acquiredAt: string; expiresAt: number } | undefined> {
    const lease = await this.store.leases.get(botId)
    if (!lease || lease.expiresAt <= this.now().getTime()) return undefined
    return { instance: lease.instance, acquiredAt: lease.acquiredAt, expiresAt: lease.expiresAt }
  }

  /** 在线判断见 onlineOf；这里取出租约和最近一次健康上报。 */
  async isOnline(bot: BotRow): Promise<boolean> {
    return onlineOf(bot, { lease: !!(await this.leaseOf(bot.id)), heartbeatAt: (await this.store.admin.getHealth(bot.id))?.reportedAt ?? null }, this.now().getTime())
  }

  /** 能用的 bot：没吊销、令牌没过期，按注册顺序。 */
  async listUsable(): Promise<BotRow[]> {
    const nowMs = this.now().getTime()
    return (await this.list()).filter(b => usable(b, nowMs))
  }

  /** 某个角色（清单里的 key）里可用的 bot（启用、没过期），在线的排前面，再按注册顺序。 */
  botsInRole(role: BotRole): Promise<string[]> {
    return this.pickByRoles([role])
  }

  /** 担任协作层某个环节（requirement / design / dev / review）的可用 bot：清单里标了这个环节的角色，加上同名的旧版角色。路由层按这个顺序挑。 */
  async botsInStep(step: RouteStep): Promise<string[]> {
    return this.pickByRoles(await this.roles.keysForStep(step))
  }

  private async pickByRoles(keys: readonly string[]): Promise<string[]> {
    const bots = (await this.listUsable()).filter(b => keys.includes(b.role))
    const online = new Set<string>()
    for (const b of bots) if (await this.isOnline(b)) online.add(b.id)
    return [...bots.filter(b => online.has(b.id)), ...bots.filter(b => !online.has(b.id))].map(b => b.id)
  }

  /** 事务只在 acquireLease 里用；服务关闭时由持有者关存储。 */
  close(): Promise<void> {
    return this.store.close()
  }
}
