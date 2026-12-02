import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { CollabError, SAFE_ID } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import { TRUST_LEVELS } from './model.ts'
import type { BotRow, Trust } from './model.ts'
import { People, parsePersonName } from './people.ts'
import { AvatarSchema, noControl, text } from './profile.ts'
import type { Registry } from './registry.ts'
import type { InviteRow, MothershipStore } from './store/types.ts'

/**
 * 邀请码：管理员给同事生成一个一次性的链接 `<母舰地址>/join/<code>`，同事把链接粘进自己的 DS Bot，bot 就自己接入，
 * 不用管理员再逐个批准。code = `msi_` + 32 个 base64url 字符；库里只存 sha256（和令牌一样，丢了不能找回，只能再发一个）；
 * 一次性（兑换和注册在同一个事务里）；默认 72 小时有效，最长 720 小时。
 * 兑换走和设备码批准同一条注册路（人自动建、新 bot 默认名录可见范围、审计）。
 */
export const CODE_PREFIX = 'msi_'
export const CODE_RE = /^msi_[A-Za-z0-9_-]{32}$/
export const DEFAULT_TTL_HOURS = 72
export const MAX_TTL_HOURS = 720
const MAX_NOTE = 100

export interface InviteLimits {
  /** 同一个来源地址 windowMs 内最多兑换几次（含失败的）：挡住乱试。 */
  redeemsPerWindow: number
  windowMs: number
}
export const DEFAULT_INVITE_LIMITS: InviteLimits = { redeemsPerWindow: 10, windowMs: 60_000 }

export type InviteStatus = 'pending' | 'used' | 'expired' | 'revoked'
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

export interface CreateInviteInput {
  owner: unknown
  ownerName?: unknown
  botId?: unknown
  role: unknown
  trust?: unknown
  ttlHours?: unknown
  note?: unknown
}

const RedeemSchema = z
  .object({ code: z.string().max(200), name: text(60).optional(), description: text(200).optional(), avatar: AvatarSchema.optional() })
  .strict()

export class Invites {
  private readonly store: MothershipStore
  private readonly registry: Registry
  private readonly audit: MothershipAudit
  private readonly now: () => Date
  private readonly people: People
  readonly limits: InviteLimits

  constructor(store: MothershipStore, registry: Registry, audit: MothershipAudit, now: () => Date, limits: Partial<InviteLimits> = {}) {
    this.store = store
    this.registry = registry
    this.audit = audit
    this.now = now
    this.people = new People(store, audit, now)
    this.limits = { ...DEFAULT_INVITE_LIMITS, ...limits }
  }

  static status(i: InviteRow, nowMs: number): InviteStatus {
    if (i.usedAt) return 'used'
    if (i.revokedAt) return 'revoked'
    return Date.parse(i.expiresAt) <= nowMs ? 'expired' : 'pending'
  }

  /** 管理员生成邀请。code 只在这里返回一次（库里只有哈希）。 */
  async create(admin: string, input: CreateInviteInput, ctx: Ctx): Promise<{ invite: InviteRow; code: string }> {
    const bad = (message: string) => new CollabError('BAD_INPUT', message)
    if (typeof input.owner !== 'string' || !SAFE_ID.test(input.owner.trim()) || input.owner.trim().length > 64) throw bad('要填主人编号（字母、数字、点、下划线、连字符，最多 64 个）')
    const owner = input.owner.trim()
    const ownerName = typeof input.ownerName === 'string' && input.ownerName.trim() !== '' ? parsePersonName(input.ownerName) : null
    const botId = typeof input.botId === 'string' && input.botId.trim() !== '' ? input.botId.trim() : `${owner}-bot`
    if (!SAFE_ID.test(botId) || botId.length > 64) throw bad(`bot 编号不合法：${botId}（字母、数字、点、下划线、连字符，最多 64 个）`)
    if (typeof input.role !== 'string' || input.role === '') throw bad('要选一个角色（角色清单里的 key）')
    await this.registry.roles.mustGet(input.role)
    const trust = (input.trust === undefined || input.trust === '' ? 'local' : input.trust) as Trust
    if (!TRUST_LEVELS.includes(trust)) throw bad(`信任等级应为 ${TRUST_LEVELS.join(' | ')}`)
    if ((await this.registry.roles.isCritical(input.role)) && trust !== 'hosted') throw new CollabError('TRUST_ROLE_MISMATCH', `${input.role} 是关键链路角色，只能由 hosted（托管）bot 担任，不能是 ${trust}`)
    const ttl = input.ttlHours === undefined || input.ttlHours === null || input.ttlHours === '' ? DEFAULT_TTL_HOURS : input.ttlHours
    if (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 1 || ttl > MAX_TTL_HOURS) throw bad(`有效期要是 1～${MAX_TTL_HOURS} 小时的整数，默认 ${DEFAULT_TTL_HOURS}`)
    let note: string | null = null
    if (input.note !== undefined && input.note !== null && input.note !== '') {
      if (typeof input.note !== 'string' || !noControl(input.note) || [...input.note.trim()].length > MAX_NOTE) throw bad(`备注最多 ${MAX_NOTE} 个字`)
      note = input.note.trim() || null
    }
    // bot 编号已经被别人占用（主人不同，或者吊销过）：现在就拒绝，免得发出一个用不了的邀请
    const existing = await this.registry.get(botId)
    if (existing && (existing.status !== 'active' || existing.owner !== owner)) throw new CollabError('BOT_ID_TAKEN', `bot 编号 ${botId} 已经被占用（${existing.status !== 'active' ? '吊销过的编号不能再用' : `它的主人是 ${existing.owner}`}），换一个`)

    const code = `${CODE_PREFIX}${randomBytes(24).toString('base64url')}`
    const nowMs = this.now().getTime()
    const invite: InviteRow = {
      id: `INV-${randomUUID().slice(0, 8)}`,
      codeHash: sha256(code),
      owner,
      ownerName,
      botId,
      role: input.role,
      trust,
      note,
      createdBy: admin,
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + ttl * 3_600_000).toISOString(),
      usedAt: null,
      usedBotId: null,
      revokedAt: null,
      revokedBy: null
    }
    await this.store.invites.insert(invite)
    void this.audit.append('admin.invite.created', ctx, { admin, invite: invite.id, owner, ...(ownerName ? { ownerName } : {}), botId, role: invite.role, trust, ttlHours: ttl, expiresAt: invite.expiresAt, ...(note ? { note } : {}) })
    return { invite, code }
  }

  async list(limit = 200): Promise<Array<InviteRow & { status: InviteStatus }>> {
    const nowMs = this.now().getTime()
    return (await this.store.invites.list(limit)).map(i => ({ ...i, status: Invites.status(i, nowMs) }))
  }

  /** 作废还没用的邀请。已经用了 / 过期了 / 作废过的 → 报错（NOT_PENDING）。 */
  async revoke(id: string, admin: string, ctx: Ctx): Promise<InviteRow> {
    const nowMs = this.now().getTime()
    const at = new Date(nowMs).toISOString()
    const invite = await this.store.invites.get(id)
    if (!invite) throw new CollabError('NOT_FOUND', `没有这个邀请：${id}`)
    const status = Invites.status(invite, nowMs)
    if (status !== 'pending') throw new CollabError('NOT_PENDING', `这个邀请已经${status === 'used' ? '被使用了' : status === 'expired' ? '过期了' : '作废过了'}，不用再作废`)
    if (!(await this.store.invites.revoke(id, admin, at))) throw new CollabError('NOT_PENDING', '这个邀请刚刚被用掉或作废了')
    void this.audit.append('admin.invite.revoked', ctx, { admin, invite: id, owner: invite.owner, botId: invite.botId })
    return { ...invite, revokedAt: at, revokedBy: admin }
  }

  /**
   * 兑换（插件调，不用令牌）：成功返回 bot 和令牌明文（只此一次）。
   * 错误：INVITE_INVALID（不存在 / 格式不对）、INVITE_USED / INVITE_EXPIRED / INVITE_REVOKED、BOT_ID_TAKEN、RATE_LIMITED。
   * 兑换、注册（或换发令牌）、标记已使用在同一个事务里：并发兑换同一个邀请只会有一个成功。
   * bot 编号已存在且主人相同 = 换电脑：换发令牌，旧令牌立即作废（和设备码重新批准一样）；主人不同 / 吊销过 = BOT_ID_TAKEN。
   */
  async redeem(rawInput: unknown, remote: string, ctx: Ctx): Promise<{ bot: BotRow; token: string; rotated: boolean; invite: InviteRow; ownerName: string; renamedFrom: string | null }> {
    const nowMs = this.now().getTime()
    if ((await this.store.limits.hit(`invite.redeem:${remote}`, this.limits.windowMs, nowMs)) > this.limits.redeemsPerWindow) {
      throw new CollabError('RATE_LIMITED', '操作太频繁，请稍后再试')
    }
    const parsed = RedeemSchema.safeParse(rawInput)
    if (!parsed.success) throw new CollabError('BAD_INPUT', parsed.error.issues.map(i => `${i.path.join('.') || '请求体'}：${i.message}`).join('；'))
    const input = parsed.data
    if (!CODE_RE.test(input.code)) throw new CollabError('INVITE_INVALID', '这个邀请无效，请向管理员要一个新的')
    const at = new Date(nowMs).toISOString()
    const result = await this.store.transaction(async tx => {
      const invite = await tx.invites.getByCodeHash(sha256(input.code))
      if (!invite) throw new CollabError('INVITE_INVALID', '这个邀请无效，请向管理员要一个新的')
      if (invite.usedAt) throw new CollabError('INVITE_USED', '这个邀请已经被使用过了，请向管理员要一个新的')
      if (invite.revokedAt) throw new CollabError('INVITE_REVOKED', '这个邀请已经被作废了，请向管理员要一个新的')
      if (Date.parse(invite.expiresAt) <= nowMs) throw new CollabError('INVITE_EXPIRED', '这个邀请已经过期了，请向管理员要一个新的')
      const existing = await tx.bots.get(invite.botId)
      const person = await this.people.ensure(invite.owner, invite.ownerName ?? undefined, tx)
      let bot: BotRow
      let token: string
      let rotated = false
      if (existing) {
        if (existing.status !== 'active' || existing.owner !== invite.owner) throw new CollabError('BOT_ID_TAKEN', `bot 编号 ${invite.botId} 已经被别人占用了，请向管理员要一个新的邀请`)
        const swapped = await this.registry.rotateToken(invite.botId, { graceMs: 0 }, tx)
        if (!swapped) throw new CollabError('INTERNAL', '换发令牌失败')
        ;({ bot, token } = swapped)
        rotated = true
      } else {
        ;({ bot, token } = await this.registry.register(
          { id: invite.botId, owner: invite.owner, role: invite.role, trust: invite.trust, ...(input.name ? { displayName: input.name } : {}), ...(input.description ? { description: input.description } : {}), ...(input.avatar ? { avatar: input.avatar } : {}) },
          tx
        ))
      }
      if (!(await tx.invites.markUsed(invite.id, bot.id, at))) throw new CollabError('INVITE_USED', '这个邀请已经被使用过了，请向管理员要一个新的')
      return { bot, token, rotated, invite: { ...invite, usedAt: at, usedBotId: bot.id }, ownerName: person.person.displayName, renamedFrom: person.renamedFrom }
    })
    void this.audit.append('invite.used', ctx, { invite: result.invite.id, bot: result.bot.id, owner: result.bot.owner, role: result.bot.role, trust: result.bot.trust, rotated: result.rotated, remote })
    if (!result.rotated) void this.audit.append('bot.register', ctx, { bot: result.bot.id, owner: result.bot.owner, role: result.bot.role, trust: result.bot.trust, expiresAt: result.bot.expiresAt, via: 'invite' })
    if (result.renamedFrom !== null) void this.audit.append('admin.person.renamed', ctx, { person: result.bot.owner, before: result.renamedFrom, after: result.ownerName, via: 'invite' })
    return result
  }
}
