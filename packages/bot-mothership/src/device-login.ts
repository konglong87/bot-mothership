import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { CollabError, SAFE_ID } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import { ANONYMOUS } from './audit.ts'
import type { MothershipAudit } from './audit.ts'
import type { BotRole, BotRow, DeviceRequestRow, Trust } from './model.ts'
import { Registry } from './registry.ts'
import { StoreConflictError } from './store/types.ts'
import type { MothershipStore } from './store/types.ts'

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
  purgeAfterMs: 86_400_000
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

/** 请求体里的文字会显示在管理员的终端和名录里：不许有控制字符（防终端转义序列）。 */
const noControl = (s: string): boolean => !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(s)
const text = (max: number) => z.string().trim().min(1).max(max).refine(noControl, '不能包含控制字符')

const StartSchema = z.object({
  client: z.object({ name: text(60), version: text(40).optional() }),
  localBotId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/, '只能包含字母、数字、点、下划线、连字符'),
  displayName: text(60),
  wantBotId: z.string().max(64).regex(SAFE_ID).optional(),
  description: text(200).optional()
})

export interface StartResult {
  deviceCode: string
  userCode: string
  expiresIn: number
  interval: number
}

export type PollResult =
  | { status: 'pending' }
  | { status: 'denied' }
  | { status: 'expired' }
  /** 令牌已经被领走过一次，不会再给第二次。 */
  | { status: 'delivered' }
  | { status: 'ok'; token: string; bot: BotRow }

export type DeviceView = { request: DeviceRequestRow; state: 'pending' | 'approved' | 'denied' | 'expired'; existingBot: BotRow | undefined }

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

  constructor(store: MothershipStore, registry: Registry, audit: MothershipAudit, now: () => Date = () => new Date(), limits: Partial<DeviceLimits> = {}) {
    this.store = store
    this.registry = registry
    this.audit = audit
    this.now = now
    this.limits = { ...DEFAULT_DEVICE_LIMITS, ...limits }
  }

  // ---------- 设备这一侧 ----------

  async start(input: unknown, remote: string): Promise<StartResult> {
    const parsed = StartSchema.safeParse(input)
    if (!parsed.success) throw new CollabError('BAD_INPUT', parsed.error.issues.map(i => `${i.path.join('.') || '请求体'}：${i.message}`).join('；'))
    const body = parsed.data
    const nowMs = this.now().getTime()
    if ((await this.store.limits.hit(`device.start:${remote}`, 60_000, nowMs)) > this.limits.startsPerMinute) {
      throw new CollabError('RATE_LIMITED', '登录请求太频繁，请稍后再试')
    }
    if ((await this.store.devices.countOpen(new Date(nowMs).toISOString())) >= this.limits.maxOpenRequests) {
      throw new CollabError('RATE_LIMITED', '现在挂着的登录请求太多，请稍后再试')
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
        displayName: body.displayName,
        description: body.description ?? null,
        wantBotId: body.wantBotId ?? null,
        remote,
        createdAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + this.limits.codeTtlMs).toISOString(),
        status: 'pending',
        decidedBy: null,
        decidedAt: null,
        botId: null,
        tokenPending: null,
        deliveredAt: null
      }
      try {
        await this.store.devices.insert(row)
      } catch (error) {
        if (error instanceof StoreConflictError) continue // 短码撞了：换一个
        throw error
      }
      void this.audit.append('device.start', ANONYMOUS, { request: row.id, userCode, client: body.client, localBotId: body.localBotId, displayName: body.displayName, wantBotId: body.wantBotId, remote })
      return { deviceCode, userCode, expiresIn: Math.round(this.limits.codeTtlMs / 1000), interval: this.limits.intervalSec }
    }
    throw new Error('短码连续撞车，放弃')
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
      if (row.status === 'denied') return { status: 'denied' }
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
  async approve(rawCode: string, input: { botId: string; owner: string; role: BotRole; trust: Trust; by: string }, ctx: Ctx): Promise<{ request: DeviceRequestRow; bot: BotRow; rotated: boolean }> {
    const code = await this.guard(input.by, rawCode, ctx)
    const nowMs = this.now().getTime()
    const result = await this.store.transaction(async tx => {
      const row = await tx.devices.getByUserCode(code)
      if (!row || row.status !== 'pending') return { fail: 'UNKNOWN_CODE' as const }
      if (Date.parse(row.expiresAt) <= nowMs) return { fail: 'CODE_EXPIRED' as const }
      const existing = await tx.bots.get(input.botId)
      let bot: BotRow
      let token: string
      let rotated = false
      if (existing) {
        if (existing.status !== 'active') throw new CollabError('ALREADY_REGISTERED', `${input.botId} 已经吊销，id 不能复用；请用新的 --bot`)
        if (existing.owner !== input.owner || existing.role !== input.role || existing.trust !== input.trust) {
          throw new CollabError('BOT_MISMATCH', `${input.botId} 已经注册：主人 ${existing.owner}、角色 ${existing.role}、信任等级 ${existing.trust}。设备码只换令牌，不改身份；参数要和现有的一致`)
        }
        const swapped = await this.registry.rotateToken(input.botId, { graceMs: 0 }, tx)
        if (!swapped) throw new CollabError('INTERNAL', '换发令牌失败')
        ;({ bot, token } = swapped)
        rotated = true
      } else {
        ;({ bot, token } = await this.registry.register({ id: input.botId, owner: input.owner, role: input.role, trust: input.trust, displayName: row.displayName, ...(row.description ? { description: row.description } : {}) }, tx))
      }
      const at = new Date(nowMs).toISOString()
      const deadline = Math.max(Date.parse(row.expiresAt), nowMs + this.limits.deliveryGraceMs)
      await tx.devices.update(row.id, { status: 'approved', decidedBy: input.by, decidedAt: at, botId: bot.id, tokenPending: token, expiresAt: new Date(deadline).toISOString() })
      return { ok: { request: { ...row, status: 'approved' as const, botId: bot.id }, bot, rotated } }
    })
    if ('fail' in result) return this.failedAttempt(input.by, code, result.fail!, ctx)
    const { request, bot, rotated } = result.ok
    void this.audit.append('device.approve', ctx, { request: request.id, userCode: code, bot: bot.id, owner: bot.owner, role: bot.role, trust: bot.trust, rotated, localBotId: request.localBotId, wantBotId: request.wantBotId })
    if (!rotated) void this.audit.append('bot.register', ctx, { bot: bot.id, owner: bot.owner, role: bot.role, trust: bot.trust, expiresAt: bot.expiresAt, via: 'device' })
    return result.ok
  }

  async deny(rawCode: string, by: string, ctx: Ctx): Promise<DeviceRequestRow> {
    const code = await this.guard(by, rawCode, ctx)
    const nowMs = this.now().getTime()
    const result = await this.store.transaction(async tx => {
      const row = await tx.devices.getByUserCode(code)
      if (!row || row.status !== 'pending') return { fail: 'UNKNOWN_CODE' as const }
      if (Date.parse(row.expiresAt) <= nowMs) return { fail: 'CODE_EXPIRED' as const }
      await tx.devices.update(row.id, { status: 'denied', decidedBy: by, decidedAt: new Date(nowMs).toISOString(), tokenPending: null })
      return { ok: row }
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
