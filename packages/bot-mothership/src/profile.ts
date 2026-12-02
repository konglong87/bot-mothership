import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { CollabError } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import type { Mailbox } from './mailbox.ts'
import type { BotRow, RoleRequestRow } from './model.ts'
import type { Registry } from './registry.ts'
import { ROLE_KEY } from './roles.ts'
import type { MothershipStore } from './store/types.ts'

/** 显示给人看的文字不许有控制字符（防终端转义序列、防名录里藏怪东西）。 */
export const noControl = (s: string): boolean => !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(s)
export const text = (max: number) => z.string().trim().min(1).max(max).refine(noControl, '不能包含控制字符')

/** 头像解码后最大字节数。 */
export const MAX_AVATAR_BYTES = 64 * 1024
const DATA_URL = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/

/** 头像：https 链接（不带账号密码），或 data:image/(png|jpeg|webp);base64,…（解码后 ≤ 64 KB）。返回规范化后的字符串，不合法抛 BAD_INPUT。 */
export function parseAvatar(v: unknown): string {
  if (typeof v !== 'string' || !v) throw new CollabError('BAD_INPUT', 'avatar 要是 https 链接，或 data:image/(png|jpeg|webp);base64,…')
  if (v.startsWith('data:')) {
    const m = DATA_URL.exec(v)
    if (!m) throw new CollabError('BAD_INPUT', 'avatar 的 data 链接只认 data:image/png、jpeg、webp 的 base64')
    const b64 = m[2]!
    const bytes = Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0)
    if (bytes <= 0 || bytes > MAX_AVATAR_BYTES) throw new CollabError('BAD_INPUT', `头像最大 ${MAX_AVATAR_BYTES / 1024} KB（这张约 ${Math.round(bytes / 1024)} KB），请压缩成小图，或者改用 https 链接`)
    return v
  }
  let url: URL
  try {
    url = new URL(v)
  } catch {
    throw new CollabError('BAD_INPUT', 'avatar 不是合法的链接')
  }
  if (url.protocol !== 'https:' || url.username || url.password || v.length > 1000 || !noControl(v)) throw new CollabError('BAD_INPUT', 'avatar 链接要是 https 的（不带账号密码，最长 1000 字）')
  return v
}

export const AvatarSchema = z.unknown().transform((v, ctx) => {
  try {
    return parseAvatar(v)
  } catch (error) {
    ctx.addIssue({ code: 'custom', message: (error as Error).message })
    return z.NEVER
  }
})

const PatchSchema = z.object({ displayName: text(60).optional(), description: z.union([text(200), z.literal(''), z.null()]).optional(), avatar: z.union([AvatarSchema, z.literal(''), z.null()]).optional() }).strict()

/**
 * 成员自己改资料（昵称、头像、简介：直接生效，不用批准，写审计）和改角色申请（影响路由，要管理员批准；批准后通知主人）。
 */
export class Profiles {
  private readonly store: MothershipStore
  private readonly registry: Registry
  private readonly mailbox: Mailbox
  private readonly audit: MothershipAudit
  private readonly now: () => Date

  constructor(store: MothershipStore, registry: Registry, mailbox: Mailbox, audit: MothershipAudit, now: () => Date = () => new Date()) {
    this.store = store
    this.registry = registry
    this.mailbox = mailbox
    this.audit = audit
    this.now = now
  }

  /** 改资料：只改给出的字段；description / avatar 给 null 或空串 = 清掉。 */
  async update(bot: BotRow, input: unknown, ctx: Ctx, via: 'bot' | 'admin' = 'bot'): Promise<BotRow> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CollabError('BAD_INPUT', '请求体要是 JSON 对象：{ displayName?, avatar?, description? }')
    const parsed = PatchSchema.safeParse(input)
    if (!parsed.success) throw new CollabError('BAD_INPUT', parsed.error.issues.map(i => `${i.path.join('.') || '请求体'}：${i.message}`).join('；'))
    const p = parsed.data
    const patch: { displayName?: string | null; description?: string | null; avatar?: string | null } = {}
    if (p.displayName !== undefined) patch.displayName = p.displayName
    if (p.description !== undefined) patch.description = p.description === '' ? null : p.description
    if (p.avatar !== undefined) patch.avatar = p.avatar === '' ? null : p.avatar
    if (Object.keys(patch).length === 0) throw new CollabError('BAD_INPUT', '至少要改一项：displayName / avatar / description')
    await this.store.bots.setProfile(bot.id, patch)
    void this.audit.append('profile.update', ctx, { bot: bot.id, via, fields: Object.keys(patch), ...(patch.displayName ? { displayName: patch.displayName } : {}), ...(patch.avatar !== undefined ? { avatarChanged: true } : {}) })
    return this.registry.mustGet(bot.id)
  }

  // ---------- 改角色申请 ----------

  async requestRole(bot: BotRow, input: unknown, ctx: Ctx): Promise<RoleRequestRow> {
    const b = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as { role?: unknown; reason?: unknown }
    if (typeof b.role !== 'string' || !ROLE_KEY.test(b.role)) throw new CollabError('BAD_INPUT', '要给 role（角色清单里的 key；GET /v1/roles 看清单）')
    const reason = typeof b.reason === 'string' ? b.reason.trim() : ''
    if ([...reason].length > 200 || !noControl(reason)) throw new CollabError('BAD_INPUT', 'reason 最多 200 个字')
    await this.registry.roles.mustGet(b.role)
    if (b.role === bot.role) throw new CollabError('BAD_INPUT', `你现在就是 ${bot.role}，不用申请`)
    if ((await this.registry.roles.isCritical(b.role)) && bot.trust !== 'hosted') throw new CollabError('TRUST_ROLE_MISMATCH', `${b.role} 是关键链路角色，只能由 hosted（托管）bot 担任，不能是 ${bot.trust}`)
    const at = this.now().toISOString()
    const pending = await this.store.roleRequests.findPendingByBot(bot.id)
    let row: RoleRequestRow
    if (pending) {
      // 已经有一条在等：改成最新的想法，不另起一条
      await this.store.roleRequests.update(pending.id, { role: b.role, reason: reason || null, createdAt: at })
      row = { ...pending, role: b.role, reason: reason || null, createdAt: at }
    } else {
      row = { id: `RR-${randomUUID().slice(0, 8)}`, botId: bot.id, role: b.role, reason: reason || null, status: 'pending', createdAt: at, decidedBy: null, decidedAt: null, decisionReason: null }
      await this.store.roleRequests.insert(row)
    }
    void this.audit.append('role.request', ctx, { request: row.id, bot: bot.id, from: bot.role, to: b.role, ...(reason ? { reason } : {}) })
    return row
  }

  async listRequests(status: 'pending' | 'approved' | 'rejected' | 'all' = 'pending'): Promise<RoleRequestRow[]> {
    return this.store.roleRequests.list(status === 'all' ? ['pending', 'approved', 'rejected'] : [status], 500)
  }

  private async decide(id: string, admin: string, ctx: Ctx, accept: boolean, reason: string): Promise<{ request: RoleRequestRow; bot: BotRow }> {
    const at = this.now().toISOString()
    const done = await this.store.transaction(async tx => {
      const r = await tx.roleRequests.get(id)
      if (!r) throw new CollabError('UNKNOWN_REQUEST', `没有这条改角色申请：${id}`)
      if (r.status !== 'pending') throw new CollabError('NOT_PENDING', `${id} 已经处理过了（${r.status}）`)
      const bot = await tx.bots.get(r.botId)
      if (!bot || bot.status !== 'active') throw new CollabError('BOT_REVOKED', `${r.botId} 已经吊销或不存在，这条申请作废`)
      if (accept) {
        if (!(await this.registry.roles.has(r.role, tx))) throw new CollabError('BAD_ROLE', `角色 ${r.role} 已经不在清单里了`)
        if ((await this.registry.roles.isCritical(r.role, tx)) && bot.trust !== 'hosted') throw new CollabError('TRUST_ROLE_MISMATCH', `${r.role} 是关键链路角色，只能由 hosted（托管）bot 担任`)
        await tx.bots.setRole(bot.id, r.role)
      }
      await tx.roleRequests.update(id, { status: accept ? 'approved' : 'rejected', decidedBy: admin, decidedAt: at, decisionReason: reason || null })
      return { request: { ...r, status: accept ? ('approved' as const) : ('rejected' as const), decidedBy: admin, decidedAt: at, decisionReason: reason || null }, bot }
    })
    void this.audit.append(accept ? 'role.approve' : 'role.reject', ctx, { request: id, bot: done.bot.id, from: done.bot.role, to: done.request.role, admin, ...(reason ? { reason } : {}) })
    await this.mailbox.systemNotify(
      { kind: 'person', id: done.bot.owner },
      accept ? `你名下的 bot ${done.bot.id} 的角色已由管理员 ${admin} 批准改为 ${done.request.role}。` : `你名下的 bot ${done.bot.id} 申请改成 ${done.request.role}，管理员 ${admin} 没有批准${reason ? `：${reason}` : ''}。`,
      undefined,
      ctx
    )
    return { request: done.request, bot: accept ? { ...done.bot, role: done.request.role } : done.bot }
  }

  /**
   * 管理员直接改 bot 的角色（不用 bot 申请）：角色要在清单里、不能和现在一样、关键链路角色只能 hosted 担任、已吊销的不能改；
   * 写审计 admin.bot.role_changed（由调用方写，带管理员名字），并通知这个 bot 的主人。
   */
  async setRoleByAdmin(botId: string, role: unknown, admin: string, reason: string, ctx: Ctx): Promise<{ bot: BotRow; from: string; closedRequest: RoleRequestRow | null }> {
    if (typeof role !== 'string' || !ROLE_KEY.test(role)) throw new CollabError('BAD_INPUT', '要给 role（角色清单里的 key）')
    const done = await this.store.transaction(async tx => {
      const bot = await tx.bots.get(botId)
      if (!bot) throw new CollabError('UNKNOWN_BOT', `没有这个 bot：${botId}`)
      if (bot.status !== 'active') throw new CollabError('BOT_REVOKED', `${botId} 的令牌已经吊销，不能改角色`)
      await this.registry.roles.mustGet(role, tx)
      if (role === bot.role) throw new CollabError('BAD_INPUT', `${botId} 现在就是 ${role}，没有变化`)
      if ((await this.registry.roles.isCritical(role, tx)) && bot.trust !== 'hosted') throw new CollabError('TRUST_ROLE_MISMATCH', `${role} 是关键链路角色，只能由 hosted（托管）bot 担任，不能是 ${bot.trust}`)
      await tx.bots.setRole(bot.id, role)
      // 这个 bot 正在等的改角色申请一起关掉（「待批准」里不再显示）：状态沿用现有的（表上有 CHECK，不加新状态、不加迁移）——
      // 管理员改成的正好是它想要的角色 = approved，否则 = rejected；decisionReason 都写「已被管理员直接处理」。
      const pending = await tx.roleRequests.findPendingByBot(bot.id)
      let closed: RoleRequestRow | null = null
      if (pending) {
        const status = pending.role === role ? ('approved' as const) : ('rejected' as const)
        const patch = { status, decidedBy: admin, decidedAt: this.now().toISOString(), decisionReason: `已被管理员直接处理（直接改成了 ${role}）` }
        await tx.roleRequests.update(pending.id, patch)
        closed = { ...pending, ...patch }
      }
      return { bot, closed }
    })
    const labels = new Map((await this.registry.roles.list()).map(r => [r.key, r.label]))
    const label = (key: string) => labels.get(key) ?? key
    if (done.closed) void this.audit.append('role.request.closed', ctx, { request: done.closed.id, bot: botId, wanted: done.closed.role, status: done.closed.status, admin, via: 'admin-direct' })
    await this.mailbox.systemNotify(
      { kind: 'person', id: done.bot.owner },
      `你名下的 bot ${done.bot.id} 的角色已由管理员 ${admin} 从「${label(done.bot.role)}」改为「${label(role)}」${reason ? `：${reason}` : ''}。${done.closed ? `你的申请（想改成「${label(done.closed.role)}」）已由管理员直接处理。` : ''}`,
      undefined,
      ctx
    )
    return { bot: { ...done.bot, role }, from: done.bot.role, closedRequest: done.closed }
  }

  approve(id: string, admin: string, ctx: Ctx, note = ''): ReturnType<Profiles['decide']> {
    return this.decide(id, admin, ctx, true, note)
  }

  reject(id: string, admin: string, ctx: Ctx, reason: string): ReturnType<Profiles['decide']> {
    return this.decide(id, admin, ctx, false, reason)
  }
}
