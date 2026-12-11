import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { CollabError, SAFE_ID } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import { ANONYMOUS } from './audit.ts'
import type { MothershipAudit } from './audit.ts'
import { CLIENT_KINDS } from './model.ts'
import type { BotRole, BotRow, ClientKind, DeviceMode, DeviceRequestRow, Trust } from './model.ts'
import { AvatarSchema, noControl, text } from './profile.ts'
import { suggestBotId, suggestOwnerId } from './ids.ts'
import { readJoinSettings } from './join-settings.ts'
import { People, parsePersonName } from './people.ts'
import { Registry } from './registry.ts'
import { ROLE_KEY } from './roles.ts'
import { StoreConflictError } from './store/types.ts'
import type { MothershipStore, Tx } from './store/types.ts'

export interface DeviceLimits {
  /** 请求从发起起多久内要批准（秒数在响应里叫 expiresIn）。 */
  codeTtlMs: number
  /** 告诉设备多久轮询一次（秒）。 */
  intervalSec: number
  /** 批准以后，设备领令牌的最短期限：批准得晚也留够时间。 */
  deliveryGraceMs: number
  /** 同一个来源每分钟最多发起几次登录请求。 */
  startsPerMinute: number
  /** 同时挂着（没批准也没过期）的请求总数上限。 */
  maxOpenRequests: number
  /** 同一个设备码每分钟最多轮询几次（正常每 3 秒一次）。 */
  pollsPerMinute: number
  /** 同一个来源在 failWindowMs 内用了几次不存在的设备码，就先停一会儿（设备码是 256 位随机数，猜不中，这是挡扫描）。 */
  tokenFailuresMax: number
  /** 管理员在命令行里输错几次短码，就先停一会儿。 */
  approveFailuresMax: number
  failWindowMs: number
  /** 过期多久以后把请求行删掉。 */
  purgeAfterMs: number
  /** 申请加入（mode: "apply"）：要不要开放；关掉后新的申请一律 403 apply_disabled（已经发出的不受影响）。配置 mothership.applyEnabled。 */
  applyEnabled: boolean
  /** 申请加入的期限（管理员不一定马上看到，默认 24 小时；命令行设备码还是 codeTtlMs）。配置 mothership.applyTtlHours。 */
  applyTtlMs: number
  /** 同时挂着的申请上限（超过 → 429 apply_full）。配置 mothership.applyMaxPending。 */
  applyMaxPending: number
  /** 申请加入按来源地址限速：每小时 / 每分钟最多几次（挡灌水）。同一个公司出口 / VPN 后面的同事共用一个地址，团队大就调高。配置 mothership.applyPerIpPerHour / applyPerIpPerMinute。 */
  applyPerIpPerHour: number
  applyPerIpPerMinute: number
}

export const DEFAULT_DEVICE_LIMITS: DeviceLimits = {
  codeTtlMs: 600_000,
  intervalSec: 3,
  deliveryGraceMs: 120_000,
  startsPerMinute: 10,
  maxOpenRequests: 100,
  pollsPerMinute: 60,
  tokenFailuresMax: 20,
  approveFailuresMax: 10,
  failWindowMs: 600_000,
  purgeAfterMs: 86_400_000,
  applyEnabled: true,
  applyTtlMs: 86_400_000,
  applyMaxPending: 50,
  applyPerIpPerHour: 30,
  applyPerIpPerMinute: 10
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/** 短码：4 个字母 + 4 个数字（形如 ABCD-1234），字母去掉了容易和数字混的 I、O。 */
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const makeUserCode = (): string => {
  let letters = ''
  for (let i = 0; i < 4; i += 1) letters += LETTERS[randomInt(LETTERS.length)]
  return `${letters}-${String(randomInt(10_000)).padStart(4, '0')}`
}
const USER_CODE = /^[A-Z]{4}-[0-9]{4}$/
/** 管理员输入时可以小写、不带横线、带空格。 */
export const normalizeUserCode = (raw: string): string => {
  const t = raw.toUpperCase().replace(/[\s-]/g, '')
  return t.length === 8 ? `${t.slice(0, 4)}-${t.slice(4)}` : raw.toUpperCase()
}

/** 接入资料（18.4）：昵称、头像、简介、想要的角色（角色清单里的 key；管理员批准时可以改）。头像是 https 链接或 ≤64 KB 的 data:image。 */
const ProfileSchema = z.object({ displayName: text(60), avatar: AvatarSchema.optional(), description: text(200).optional(), role: z.string().regex(ROLE_KEY, '角色要是清单里的 key').optional() })

/** 请求体里的文字会显示在管理员的终端和名录里：不许有控制字符（防终端转义序列，见 profile.ts 的 noControl）。 */
const StartSchema = z
  .object({
    client: z.object({ name: text(60), version: text(40).optional() }),
    localBotId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/, '只能包含字母、数字、点、下划线、连字符'),
    /** 老写法：顶层的 displayName / description。新写法放进 profile；两种都给时 profile 优先。 */
    displayName: text(60).optional(),
    wantBotId: z.string().max(64).regex(SAFE_ID).optional(),
    description: text(200).optional(),
    profile: ProfileSchema.optional(),
    /** cli（默认）= 命令行 / 插件的设备码登录；apply = 申请加入：管理员在后台审核，期限更长。 */
    mode: z.enum(['cli', 'apply']).optional(),
    applicant: z.object({ personName: text(32), machine: text(60).optional() }).optional(),
    /** 客户端类型：ds-bot（默认，DS Bot 插件）| claude-code（Claude Code 接入包）| codex（Codex）| other。只用来在名录和后台里标出来，不影响权限。 */
    clientKind: z.enum(CLIENT_KINDS).optional(),
    /** 新 bot 自动接入：同一个 DS Bot 里已经接入的某个 bot 的令牌（只用来验明「申请人就是这个 bot 的主人」，不会被存或写进审计）。只在 mode: apply 时有用。 */
    sponsorToken: z.string().min(1).max(200).optional()
  })
  .refine(b => b.displayName || b.profile || (b.mode === 'apply' && b.applicant), { message: '要给 profile.displayName（或老写法的 displayName）', path: ['profile'] })
  .refine(b => b.mode !== 'apply' || b.applicant, { message: 'mode 是 apply 时要给 applicant.personName（你的名字）', path: ['applicant'] })

export interface StartResult {
  deviceCode: string
  userCode: string
  expiresIn: number
  interval: number
  /** 自动批准了（新 bot 自动接入）：设备下一次轮询就能领到令牌。没有这个字段 = 等管理员批。 */
  autoApproved?: true
}

export type PollResult =
  | { status: 'pending' }
  /** reason：管理员拒绝时写的理由（没写就没有这个字段）。 */
  | { status: 'denied'; reason?: string }
  | { status: 'expired' }
  /** 令牌已经被领走过一次，不会再给第二次。 */
  | { status: 'delivered' }
  | { status: 'ok'; token: string; bot: BotRow }

export type DeviceView = { request: DeviceRequestRow; state: 'pending' | 'approved' | 'denied' | 'expired'; existingBot: BotRow | undefined }

/** 管理员批准申请时的预填：一键批准就用这些。 */
export interface ApplySuggestion {
  owner: string
  ownerName: string
  botId: string
  /** 申请里带的角色（没有就 null，界面用默认角色）。 */
  role: string | null
  /** 已经有同名（显示名相同）的人：可能是同一个人换了电脑，管理员可以选择用他的编号。 */
  sameNameOwners: string[]
}

export interface NewApplyInput {
  clientName: string
  clientVersion: string | null
  localBotId: string
  displayName: string
  description: string | null
  avatar: string | null
  role: string | null
  wantBotId: string | null
  remote: string
  personName: string
  machine: string | null
  inviteId: string | null
  /** 不给 = ds-bot。 */
  clientKind?: ClientKind
}

/**
 * 设备码登录：
 *   插件 POST /v1/device/start → 拿到设备码（只有它知道）和短码（给人看）→ 管理员在命令行 `device approve <短码> --bot ...` →
 *   插件轮询 POST /v1/device/token → 批准后领到令牌（只给这一次）。
 * 批准时 bot 当场注册（或已有 bot 换发令牌、旧令牌立即作废）；令牌明文只在「批准 → 设备领走」这段时间里暂存在请求行里，
 * 领走、过期、被拒绝都会清掉，所以数据库里平时没有任何令牌明文（只有哈希）。
 */
export class DeviceLogin {
  readonly limits: DeviceLimits
  private readonly store: MothershipStore
  private readonly registry: Registry
  private readonly audit: MothershipAudit
  private readonly now: () => Date

  private readonly people: People
  /** 同一个主人的自动批准排队（见 tryAutoApprove）。 */
  private readonly autoLocks = new Map<string, Promise<void>>()

  constructor(store: MothershipStore, registry: Registry, audit: MothershipAudit, now: () => Date = () => new Date(), limits: Partial<DeviceLimits> = {}) {
    this.store = store
    this.registry = registry
    this.audit = audit
    this.now = now
    this.limits = { ...DEFAULT_DEVICE_LIMITS, ...limits }
    this.people = new People(store, audit, now)
  }

  // ---------- 设备这一侧 ----------

  /** 新的加入申请通知管理员收件箱（server.ts 接上 mailbox；没接就不通知）。 */
  notifyAdmin?: (text: string) => Promise<unknown>

  async start(input: unknown, remote: string): Promise<StartResult> {
    const parsed = StartSchema.safeParse(input)
    if (!parsed.success) throw new CollabError('BAD_INPUT', parsed.error.issues.map(i => `${i.path.join('.') || '请求体'}：${i.message}`).join('；'))
    const body = parsed.data
    const mode: DeviceMode = body.mode ?? 'cli'
    let personName: string | null = null
    if (mode === 'apply') {
      if (!this.limits.applyEnabled) throw new CollabError('APPLY_DISABLED', '这个母舰现在不接受加入申请，请向管理员要一个邀请链接')
      personName = parsePersonName(body.applicant!.personName)
    }
    const profile = { displayName: body.profile?.displayName ?? body.displayName ?? `${personName} 的 DS Bot`, avatar: body.profile?.avatar ?? null, description: body.profile?.description ?? body.description ?? null, role: body.profile?.role ?? null }
    if (profile.role && !(await this.registry.roles.has(profile.role))) {
      throw new CollabError('BAD_INPUT', `profile.role「${profile.role}」不在团队的角色清单里（现有：${(await this.registry.roles.list()).map(r => r.key).join(' | ')}）`)
    }
    const nowMs = this.now().getTime()
    if (mode === 'apply') {
      // 申请加入有自己的限速（团队常在同一个出口后面，共用一个地址）；被分钟窗口挡下的不计入小时
      const tooFast = new CollabError('RATE_LIMITED', '申请太频繁，请过几分钟再试或联系管理员')
      if ((await this.store.limits.hit(`device.apply-min:${remote}`, 60_000, nowMs)) > this.limits.applyPerIpPerMinute) throw tooFast
      if ((await this.store.limits.hit(`device.apply:${remote}`, 3_600_000, nowMs)) > this.limits.applyPerIpPerHour) throw tooFast
    } else if ((await this.store.limits.hit(`device.start:${remote}`, 60_000, nowMs)) > this.limits.startsPerMinute) {
      throw new CollabError('RATE_LIMITED', '登录请求太频繁，请稍后再试')
    }
    if ((await this.store.devices.countOpen(new Date(nowMs).toISOString())) >= this.limits.maxOpenRequests) {
      throw new CollabError('RATE_LIMITED', '现在挂着的登录请求太多，请稍后再试')
    }
    if (mode === 'apply') {
      const { row, result } = await this.createApplication(this.store, { clientName: body.client.name, clientVersion: body.client.version ?? null, localBotId: body.localBotId, displayName: profile.displayName, description: profile.description, avatar: profile.avatar, role: profile.role, wantBotId: body.wantBotId ?? null, remote, personName: personName!, machine: body.applicant?.machine ?? null, inviteId: null, clientKind: body.clientKind ?? 'ds-bot' }, nowMs)
      if (body.sponsorToken && (await this.tryAutoApprove(row, body.sponsorToken, remote))) return { ...result, autoApproved: true }
      this.announceApplication(row)
      return result
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const deviceCode = `dvc_${randomBytes(32).toString('base64url')}`
      const userCode = makeUserCode()
      const row: DeviceRequestRow = {
        id: `DEV-${randomUUID().slice(0, 8)}`,
        deviceCodeHash: sha256(deviceCode),
        userCode,
        clientName: body.client.name,
        clientVersion: body.client.version ?? null,
        localBotId: body.localBotId,
        displayName: profile.displayName,
        description: profile.description,
        wantBotId: body.wantBotId ?? null,
        avatar: profile.avatar,
        role: profile.role,
        remote,
        createdAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + this.limits.codeTtlMs).toISOString(),
        status: 'pending',
        decidedBy: null,
        decidedAt: null,
        botId: null,
        tokenPending: null,
        deliveredAt: null,
        mode: 'cli',
        applicantName: null,
        machine: null,
        inviteId: null,
        denyReason: null,
        clientKind: body.clientKind ?? 'ds-bot'
      }
      try {
        await this.store.devices.insert(row)
      } catch (error) {
        if (error instanceof StoreConflictError) continue // 短码撞了：换一个
        throw error
      }
      void this.audit.append('device.start', ANONYMOUS, { request: row.id, userCode, client: body.client, clientKind: body.clientKind ?? 'ds-bot', localBotId: body.localBotId, displayName: profile.displayName, ...(profile.role ? { role: profile.role } : {}), ...(profile.avatar ? { avatar: true } : {}), wantBotId: body.wantBotId, remote })
      return { deviceCode, userCode, expiresIn: Math.round(this.limits.codeTtlMs / 1000), interval: this.limits.intervalSec }
    }
    throw new Error('短码连续撞车，放弃')
  }

  /**
   * 建一条加入申请（mode: apply）：申请加入和「要审核的群邀请」兑换共用。限制：同时挂着的申请不超过 applyMaxPending（否则 APPLY_FULL）。
   * 可以在事务里调（tx）：群邀请兑换要和占名额放在同一个事务里。审计 device.start（mode: apply）。
   */
  async createApplication(tx: Tx, input: NewApplyInput, nowMs: number): Promise<{ row: DeviceRequestRow; result: StartResult }> {
    if ((await tx.devices.countOpen(new Date(nowMs).toISOString(), 'apply')) >= this.limits.applyMaxPending) {
      throw new CollabError('APPLY_FULL', '现在等着审核的申请太多了，请先联系管理员处理，或稍后再试')
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const deviceCode = `dvc_${randomBytes(32).toString('base64url')}`
      const userCode = makeUserCode()
      const row: DeviceRequestRow = {
        id: `DEV-${randomUUID().slice(0, 8)}`,
        deviceCodeHash: sha256(deviceCode),
        userCode,
        clientName: input.clientName,
        clientVersion: input.clientVersion,
        localBotId: input.localBotId,
        displayName: input.displayName,
        description: input.description,
        wantBotId: input.wantBotId,
        avatar: input.avatar,
        role: input.role,
        remote: input.remote,
        createdAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + this.limits.applyTtlMs).toISOString(),
        status: 'pending',
        decidedBy: null,
        decidedAt: null,
        botId: null,
        tokenPending: null,
        deliveredAt: null,
        mode: 'apply',
        applicantName: input.personName,
        machine: input.machine,
        inviteId: input.inviteId,
        denyReason: null,
        clientKind: input.clientKind ?? 'ds-bot'
      }
      try {
        await tx.devices.insert(row)
      } catch (error) {
        if (error instanceof StoreConflictError) continue
        throw error
      }
      void this.audit.append('device.start', ANONYMOUS, { request: row.id, userCode, mode: 'apply', applicant: input.personName, ...(input.machine ? { machine: input.machine } : {}), ...(input.inviteId ? { invite: input.inviteId } : {}), localBotId: input.localBotId, displayName: input.displayName, ...(input.role ? { role: input.role } : {}), remote: input.remote })
      return { row, result: { deviceCode, userCode, expiresIn: Math.round(this.limits.applyTtlMs / 1000), interval: this.limits.intervalSec } }
    }
    throw new Error('短码连续撞车，放弃')
  }

  /**
   * 新 bot 自动接入：同一个成员的新 bot 带着「已接入的 bot 的令牌」来申请，满足下面几条就当场批准（审计 join.auto_approved，带发起人）：
   *   策略是 auto（join.sameOwnerPolicy）、令牌有效、令牌的主人就是申请人（显示名或编号对得上）、这个人名下在用的 bot 没到上限（join.sameOwnerMax）。
   * 不满足的不报错：当作普通申请留给管理员批，审计写 join.auto_declined 和原因（不写令牌）。返回有没有批准。
   */
  private async tryAutoApprove(row: DeviceRequestRow, sponsorToken: string, remote: string): Promise<boolean> {
    const ctxOf = (id: string): Ctx => ({ actor: { kind: 'bot', id } })
    const decline = (reason: string, sponsor?: BotRow): false => {
      void this.audit.append('join.auto_declined', sponsor ? ctxOf(sponsor.id) : ANONYMOUS, { request: row.id, reason, ...(sponsor ? { sponsor: sponsor.id, owner: sponsor.owner } : {}), remote })
      return false
    }
    const auth = await this.registry.authenticate(sponsorToken)
    if (!auth.ok) return decline('bad_sponsor_token')
    const sponsor = auth.bot
    if (auth.viaGrace) return decline('sponsor_token_rotating', sponsor) // 正在轮换的旧令牌（宽限期里）：可能是已经泄露的那一个，不能拿它作保
    if (sponsor.trust === 'external') return decline('sponsor_external', sponsor) // 外部接入方不能替别人批出 local 的 bot
    const settings = await readJoinSettings(this.store)
    if (settings.sameOwnerPolicy !== 'auto') return decline('policy_manual', sponsor)
    const ownerName = (await this.registry.ownerNames()).get(sponsor.owner)
    if (row.applicantName !== ownerName && row.applicantName !== sponsor.owner) return decline('owner_mismatch', sponsor)
    if (row.role && row.role !== sponsor.role) return decline('role_differs', sponsor) // 角色只能和发起人一样，想换别的要管理员定
    const role = sponsor.role
    if (await this.registry.roles.isCritical(role)) return decline('role_needs_admin', sponsor) // 关键链路角色只能托管 bot，要管理员定
    // 同一个主人的自动批准一个一个来；数名额、起编号、注册 bot 在同一个事务里做（并发的申请不会超过上限，也拿不到同一个编号）
    const lock = this.autoLocks.get(sponsor.owner) ?? Promise.resolve()
    const run = lock.then(() => this.autoRegister(row, sponsor, role, settings.sameOwnerMax))
    this.autoLocks.set(sponsor.owner, run.then(() => undefined, () => undefined))
    let outcome: { bot: BotRow } | { fail: string }
    try {
      outcome = await run
    } catch (error) {
      if (!(error instanceof CollabError)) throw error
      return decline(`approve_failed:${error.code}`, sponsor)
    }
    if ('fail' in outcome) return decline(outcome.fail, sponsor)
    void this.audit.append('device.approve', ctxOf(sponsor.id), { request: row.id, userCode: row.userCode, bot: outcome.bot.id, owner: outcome.bot.owner, role: outcome.bot.role, trust: outcome.bot.trust, rotated: false, localBotId: row.localBotId, auto: true })
    void this.audit.append('bot.register', ctxOf(sponsor.id), { bot: outcome.bot.id, owner: outcome.bot.owner, role: outcome.bot.role, trust: outcome.bot.trust, expiresAt: outcome.bot.expiresAt, via: 'device-auto' })
    void this.audit.append('join.auto_approved', ctxOf(sponsor.id), { request: row.id, bot: outcome.bot.id, sponsor: sponsor.id, owner: sponsor.owner, role: outcome.bot.role, remote })
    return true
  }

  /** 自动路径只会「新注册」：编号由母舰按主人起、在事务里确认没人用；永远不走换发令牌（approve() 才会换发）。 */
  private async autoRegister(row: DeviceRequestRow, sponsor: BotRow, role: string, max: number): Promise<{ bot: BotRow } | { fail: string }> {
    const nowMs = this.now().getTime()
    return this.store.transaction(async tx => {
      const cur = await tx.devices.getByUserCode(row.userCode)
      if (!cur || cur.status !== 'pending' || Date.parse(cur.expiresAt) <= nowMs) return { fail: 'request_not_pending' }
      const bots = await tx.bots.list()
      if (bots.filter(b => b.owner === sponsor.owner && b.status === 'active').length >= max) return { fail: 'limit' }
      const botId = await suggestBotId(sponsor.owner, async id => bots.some(b => b.id === id))
      await this.people.ensure(sponsor.owner, undefined, tx)
      const { bot, token } = await this.registry.register({ id: botId, owner: sponsor.owner, role, trust: 'local', displayName: row.displayName, ...(row.description ? { description: row.description } : {}), ...(row.avatar ? { avatar: row.avatar } : {}), clientKind: row.clientKind }, tx)
      const deadline = Math.max(Date.parse(cur.expiresAt), nowMs + this.limits.deliveryGraceMs)
      await tx.devices.update(cur.id, { status: 'approved', decidedBy: `auto:${sponsor.id}`, decidedAt: new Date(nowMs).toISOString(), botId: bot.id, tokenPending: token, expiresAt: new Date(deadline).toISOString() })
      return { bot }
    })
  }

  /** 通知管理员收件箱：有新的加入申请（失败不影响申请）。 */
  announceApplication(row: DeviceRequestRow): void {
    const who = row.applicantName ?? row.displayName
    const text = `新的加入申请：${who}${row.machine ? `（电脑：${row.machine}）` : ''}${row.role ? `，想当「${row.role}」` : ''}${row.inviteId ? `，用的是群邀请 ${row.inviteId}` : ''}。请到后台「待批准」页批准或拒绝（短码 ${row.userCode}）。`
    void Promise.resolve(this.notifyAdmin?.(text)).catch(() => undefined)
  }

  /** 管理员批准申请时的预填（编号和 bot 编号不撞已有的）。不是申请加入的请求返回 null。 */
  async suggest(row: DeviceRequestRow): Promise<ApplySuggestion | null> {
    if (row.mode !== 'apply' || !row.applicantName) return null
    const invite = row.inviteId ? await this.store.invites.get(row.inviteId) : undefined
    const people = await this.store.people.list()
    const bots = await this.store.bots.list()
    const owner = invite && invite.owner ? invite.owner : await suggestOwnerId(row.applicantName, row.id, async id => people.some(p => p.id === id) || bots.some(x => x.owner === id))
    const botId = invite && invite.botId ? invite.botId : (row.wantBotId ?? (await suggestBotId(owner, async id => bots.some(x => x.id === id))))
    return { owner, ownerName: row.applicantName, botId, role: row.role ?? invite?.role ?? null, sameNameOwners: people.filter(p => p.displayName === row.applicantName).map(p => p.id) }
  }

  async poll(deviceCode: unknown, remote: string): Promise<PollResult> {
    if (typeof deviceCode !== 'string' || deviceCode.length === 0 || deviceCode.length > 200) throw new CollabError('BAD_INPUT', '要给 deviceCode（字符串）')
    const nowMs = this.now().getTime()
    const failKey = `device.token-fail:${remote}`
    if ((await this.store.limits.peek(failKey, this.limits.failWindowMs, nowMs)) >= this.limits.tokenFailuresMax) {
      void this.audit.append('device.denied', ANONYMOUS, { reason: 'locked', remote })
      throw new CollabError('RATE_LIMITED', '错误的设备码太多次，请稍后再试')
    }
    const hash = sha256(deviceCode)
    if ((await this.store.limits.hit(`device.poll:${hash.slice(0, 16)}`, 60_000, nowMs)) > this.limits.pollsPerMinute) {
      throw new CollabError('RATE_LIMITED', `轮询太快，请每 ${this.limits.intervalSec} 秒一次`)
    }
    const nowIso = new Date(nowMs).toISOString()
    const out = await this.store.transaction<PollResult | 'unknown'>(async tx => {
      const row = await tx.devices.getByDeviceCodeHash(hash)
      if (!row) return 'unknown'
      if (row.status === 'denied') return row.denyReason ? { status: 'denied', reason: row.denyReason } : { status: 'denied' }
      const expired = Date.parse(row.expiresAt) <= nowMs
      if (row.status === 'pending') return { status: expired ? 'expired' : 'pending' }
      if (row.deliveredAt) return { status: 'delivered' }
      if (expired || !row.tokenPending || !row.botId) {
        await tx.devices.update(row.id, { tokenPending: null })
        return { status: 'expired' }
      }
      const bot = await tx.bots.get(row.botId)
      if (!bot) return { status: 'expired' }
      await tx.devices.update(row.id, { tokenPending: null, deliveredAt: nowIso })
      return { status: 'ok', token: row.tokenPending, bot }
    })
    if (out === 'unknown') {
      await this.store.limits.hit(failKey, this.limits.failWindowMs, nowMs)
      return { status: 'expired' } // 不存在和过期对设备来说是一回事：重新发起
    }
    if (out.status === 'ok') void this.audit.append('device.token', { actor: { kind: 'bot', id: out.bot.id } }, { bot: out.bot.id, remote })
    return out
  }

  // ---------- 管理员这一侧（命令行） ----------

  /** 默认只列还没处理、没过期的；all = 连已批准、已拒绝、已过期的也列。 */
  async list(all = false): Promise<DeviceView[]> {
    const nowMs = this.now().getTime()
    const rows = await this.store.devices.list(['pending', 'approved', 'denied'], 200)
    const views: DeviceView[] = []
    for (const request of rows) {
      const state: DeviceView['state'] = request.status !== 'pending' ? request.status : Date.parse(request.expiresAt) <= nowMs ? 'expired' : 'pending'
      if (!all && state !== 'pending') continue
      views.push({ request, state, existingBot: request.wantBotId ? await this.registry.get(request.wantBotId) : undefined })
    }
    return views
  }

  /** 管理员输错短码也要计数：同一个人 failWindowMs 内输错太多次就先停一会儿。 */
  private async failedAttempt(by: string, code: string, reason: string, ctx: Ctx): Promise<never> {
    await this.store.limits.hit(`device.approve-fail:${by}`, this.limits.failWindowMs, this.now().getTime())
    void this.audit.append('device.denied', ctx, { reason, userCode: code })
    throw new CollabError(reason === 'CODE_EXPIRED' ? 'CODE_EXPIRED' : 'UNKNOWN_CODE', reason === 'CODE_EXPIRED' ? `短码 ${code} 已过期，让对方重新发起登录` : `没有这个待批准的短码：${code}（不存在、已处理，或输错了）`)
  }

  private async guard(by: string, raw: string, ctx: Ctx): Promise<string> {
    if ((await this.store.limits.peek(`device.approve-fail:${by}`, this.limits.failWindowMs, this.now().getTime())) >= this.limits.approveFailuresMax) {
      void this.audit.append('device.denied', ctx, { reason: 'locked' })
      throw new CollabError('RATE_LIMITED', `输错短码太多次，${Math.round(this.limits.failWindowMs / 60_000)} 分钟后再试`)
    }
    const code = normalizeUserCode(raw)
    if (!USER_CODE.test(code)) return this.failedAttempt(by, code, 'BAD_CODE', ctx)
    return code
  }

  /**
   * 批准。bot 的注册规则和命令行 register 一样（必须有主人、review 只能 hosted、id 不能复用，吊销过的 id 也不能复用）；
   * 已有的 active bot：主人、角色、信任等级必须和现有的一致（设备码只换令牌，不改身份），换发令牌、旧令牌（包括宽限期里的）立即作废。
   * 令牌不在这里显示——设备下一次轮询时领走。
   */
  async approve(rawCode: string, input: { botId: string; owner: string; ownerName?: string; role?: BotRole; trust: Trust; by: string }, ctx: Ctx): Promise<{ request: DeviceRequestRow; bot: BotRow; rotated: boolean; owner: { created: boolean; renamedFrom: string | null; displayName: string } }> {
    const code = await this.guard(input.by, rawCode, ctx)
    const nowMs = this.now().getTime()
    const result = await this.store.transaction(async tx => {
      const row = await tx.devices.getByUserCode(code)
      if (!row || row.status !== 'pending') return { fail: 'UNKNOWN_CODE' as const }
      if (Date.parse(row.expiresAt) <= nowMs) return { fail: 'CODE_EXPIRED' as const }
      const existing = await tx.bots.get(input.botId)
      // 角色：管理员批准时填的优先；没填就用申请里带来的（已有 bot 就沿用它现在的）
      const role = input.role ?? (existing ? existing.role : row.role)
      if (!role) throw new CollabError('BAD_INPUT', '要选一个角色（申请里没带角色，批准时必须指定）')
      let bot: BotRow
      let token: string
      let rotated = false
      // 主人（「人」）：批准时给了显示名就用它（人已经存在又给了不同的名字 = 改名）；没给显示名、人又不存在 = 显示名等于编号
      const ownerInfo = await this.people.ensure(input.owner, input.ownerName, tx)
      if (existing) {
        if (existing.status !== 'active') throw new CollabError('ALREADY_REGISTERED', `${input.botId} 已经吊销，id 不能复用；请用新的 --bot`)
        if (existing.owner !== input.owner || existing.role !== role || existing.trust !== input.trust) {
          throw new CollabError('BOT_MISMATCH', `${input.botId} 已经注册：主人 ${existing.owner}、角色 ${existing.role}、信任等级 ${existing.trust}。设备码只换令牌，不改身份；参数要和现有的一致（改角色请让 bot 提交改角色申请）`)
        }
        const swapped = await this.registry.rotateToken(input.botId, { graceMs: 0 }, tx)
        if (!swapped) throw new CollabError('INTERNAL', '换发令牌失败')
        ;({ bot, token } = swapped)
        rotated = true
        // 同一个 bot 换了客户端重新登录（例如从 DS Bot 换成 Claude Code）：以这次自报的为准
        if (bot.clientKind !== row.clientKind) {
          await tx.bots.setClientKind(bot.id, row.clientKind)
          bot = { ...bot, clientKind: row.clientKind }
        }
      } else {
        ;({ bot, token } = await this.registry.register({ id: input.botId, owner: input.owner, role, trust: input.trust, displayName: row.displayName, ...(row.description ? { description: row.description } : {}), ...(row.avatar ? { avatar: row.avatar } : {}), clientKind: row.clientKind }, tx))
      }
      const at = new Date(nowMs).toISOString()
      const deadline = Math.max(Date.parse(row.expiresAt), nowMs + this.limits.deliveryGraceMs)
      await tx.devices.update(row.id, { status: 'approved', decidedBy: input.by, decidedAt: at, botId: bot.id, tokenPending: token, expiresAt: new Date(deadline).toISOString() })
      if (row.inviteId) await tx.invites.setUseBot(row.id, bot.id)
      return { ok: { request: { ...row, status: 'approved' as const, botId: bot.id }, bot, rotated, owner: { created: ownerInfo.created, renamedFrom: ownerInfo.renamedFrom, displayName: ownerInfo.person.displayName } } }
    })
    if ('fail' in result) return this.failedAttempt(input.by, code, result.fail!, ctx)
    const { request, bot, rotated, owner } = result.ok
    if (owner.renamedFrom !== null) void this.audit.append('admin.person.renamed', ctx, { admin: input.by, person: bot.owner, before: owner.renamedFrom, after: owner.displayName, via: 'device-approve' })
    void this.audit.append('device.approve', ctx, { request: request.id, userCode: code, bot: bot.id, owner: bot.owner, role: bot.role, trust: bot.trust, rotated, localBotId: request.localBotId, wantBotId: request.wantBotId })
    if (!rotated) void this.audit.append('bot.register', ctx, { bot: bot.id, owner: bot.owner, role: bot.role, trust: bot.trust, expiresAt: bot.expiresAt, via: 'device' })
    return result.ok
  }

  /** 拒绝。reason 可不填（≤200 字），插件轮询时能看到；来自群邀请的，名额还回去。 */
  async deny(rawCode: string, by: string, ctx: Ctx, reason?: string): Promise<DeviceRequestRow> {
    const code = await this.guard(by, rawCode, ctx)
    const nowMs = this.now().getTime()
    const result = await this.store.transaction(async tx => {
      const row = await tx.devices.getByUserCode(code)
      if (!row || row.status !== 'pending') return { fail: 'UNKNOWN_CODE' as const }
      if (Date.parse(row.expiresAt) <= nowMs) return { fail: 'CODE_EXPIRED' as const }
      await tx.devices.update(row.id, { status: 'denied', decidedBy: by, decidedAt: new Date(nowMs).toISOString(), tokenPending: null, denyReason: reason ?? null })
      if (row.inviteId) await tx.invites.releaseUse(row.id)
      return { ok: { ...row, denyReason: reason ?? null } }
    })
    if ('fail' in result) return this.failedAttempt(by, code, result.fail!, ctx)
    void this.audit.append('device.deny', ctx, { request: result.ok.id, userCode: code, localBotId: result.ok.localBotId, wantBotId: result.ok.wantBotId })
    return result.ok
  }

  /** 后台维护：过期没领走的令牌明文清掉、很久以前的请求行和计数删掉。 */
  async maintain(): Promise<void> {
    const nowMs = this.now().getTime()
    await this.store.devices.purgeExpired(new Date(nowMs).toISOString(), new Date(nowMs - this.limits.purgeAfterMs).toISOString())
    await this.store.limits.prune(nowMs - 86_400_000)
  }
}
