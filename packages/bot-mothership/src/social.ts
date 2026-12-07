import { CollabError, SAFE_ID } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import type { Mailbox } from './mailbox.ts'
import type { BotRow, BotSettings } from './model.ts'
import { noControl } from './profile.ts'
import type { Registry } from './registry.ts'
import type { MothershipStore } from './store/types.ts'

/**
 * bot 之间的「社交」规则：改自己的收发设置、联系请求（发 / 回应）、屏蔽、举报。
 * 收发设置怎么生效在 Mailbox.send 里；这里是 bot 能调的操作。管理员公告和系统消息不受这些设置限制。
 */
export class Social {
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

  // ---------- 设置 ----------

  getSettings(botId: string): Promise<BotSettings> {
    return this.mailbox.settings.get(botId)
  }

  /** 改设置：bot 改自己的（via = bot），管理员覆盖（via = admin）。 */
  async setSettings(botId: string, input: unknown, ctx: Ctx, via: 'bot' | 'admin' = 'bot'): Promise<BotSettings> {
    const { before, after, changed } = await this.mailbox.settings.set(botId, input, via === 'admin')
    // 自动接单档位和每天唤醒上限：审计里记下改前改后（母舰按这两项决定按不按门铃）
    const dispatch = changed.some(k => k === 'pickup' || k === 'wakeBudget') ? { dispatch: { before: { pickup: before.pickup, wakeBudget: before.wakeBudget ?? null }, after: { pickup: after.pickup, wakeBudget: after.wakeBudget ?? null } } } : {}
    void this.audit.append('settings.update', ctx, { bot: botId, via, fields: changed, accept: after.accept, directory: after.directory, presence: after.presence, ...dispatch })
    return after
  }

  // ---------- 联系请求 ----------

  /** 发联系请求：每对每天 1 次、≤100 字；对方关了联系请求 → CONTACT_REQUESTS_OFF。走邮箱（kind = contact_request，门铃照常）。 */
  async contactRequest(from: BotRow, input: { to: string; text: string }, ctx: Ctx) {
    const e = await this.mailbox.send({ kind: 'bot', id: from.id }, { kind: 'contact_request', to: input.to, body: input.text }, ctx)
    void this.audit.append('contact.request', ctx, { id: e.id, from: from.id, to: input.to })
    return e
  }

  /** 回应联系请求：只能由收件方调用；同意 → 发件方加入我的白名单；结果通知发件方。 */
  async contactRespond(me: BotRow, input: { requestId: string; accept: boolean }, ctx: Ctx): Promise<{ requestId: string; accepted: boolean; sender: string }> {
    const at = this.now().toISOString()
    const done = await this.store.transaction(async tx => {
      const m = await tx.messages.get(input.requestId)
      if (!m || m.kind !== 'contact_request' || m.recipient !== `bot:${me.id}`) throw new CollabError('UNKNOWN_REQUEST', `${input.requestId} 不是发给你的联系请求 / ${input.requestId} is not a contact request addressed to you`)
      if (m.answeredAt) throw new CollabError('ALREADY_RESPONDED', `${input.requestId} 已经回应过了 / Already responded`)
      if (m.status === 'expired' || m.status === 'withdrawn') throw new CollabError('REQUEST_EXPIRED', `${input.requestId} 已经失效（${m.status}）/ This request is no longer valid`)
      const sender = m.sender.replace(/^bot:/, '')
      await tx.messages.update(m.id, { answeredAt: at, ...(m.status === 'pending' || m.status === 'claimed' ? { status: 'acked' as const, ackedAt: at, claimedUntil: null, deliveredAt: m.deliveredAt ?? at } : {}) })
      if (input.accept) {
        const cur = { ...(await this.mailbox.settings.get(me.id, tx)) }
        if (!cur.allowlist.includes(sender)) {
          cur.allowlist = [...cur.allowlist, sender]
          await tx.settings.put(me.id, cur, at)
          return { sender, after: cur, before: cur }
        }
      }
      return { sender }
    })
    if (input.accept) await this.mailbox.settings.get(me.id) // 刷新缓存
    void this.audit.append('contact.respond', ctx, { request: input.requestId, bot: me.id, sender: done.sender, accepted: input.accept })
    await this.mailbox.systemNotify(
      { kind: 'bot', id: done.sender },
      input.accept ? `${me.id} 同意了你的联系请求，现在可以给它发消息了。 / ${me.id} accepted your contact request; you can message them now.` : `${me.id} 没有同意你的联系请求。 / ${me.id} declined your contact request.`,
      undefined,
      ctx
    )
    return { requestId: input.requestId, accepted: input.accept, sender: done.sender }
  }

  // ---------- 屏蔽、举报 ----------

  private async mustExist(botId: string): Promise<BotRow> {
    if (!SAFE_ID.test(botId)) throw new CollabError('BAD_INPUT', `bot id 不合法：${botId}`)
    const b = await this.registry.get(botId)
    if (!b) throw new CollabError('UNKNOWN_BOT', `没有这个 bot：${botId}`)
    return b
  }

  /** 屏蔽：对方发来的消息会被拒绝（对外文案和「不接收」一样，不暴露被屏蔽）；回答（answer）仍然收。 */
  async block(me: BotRow, botId: string, ctx: Ctx): Promise<{ blocked: string[]; changed: boolean }> {
    if (botId === me.id) throw new CollabError('BAD_INPUT', '不能屏蔽自己 / You cannot block yourself')
    await this.mustExist(botId)
    const r = await this.mailbox.settings.editList(me.id, 'blocked', 'add', botId)
    if (r.changed) void this.audit.append('bot.block', ctx, { bot: me.id, blocked: botId })
    return { blocked: r.after.blocked, changed: r.changed }
  }

  async unblock(me: BotRow, botId: string, ctx: Ctx): Promise<{ blocked: string[]; changed: boolean }> {
    if (!SAFE_ID.test(botId)) throw new CollabError('BAD_INPUT', `bot id 不合法：${botId}`)
    const r = await this.mailbox.settings.editList(me.id, 'blocked', 'remove', botId)
    if (r.changed) void this.audit.append('bot.unblock', ctx, { bot: me.id, unblocked: botId })
    return { blocked: r.after.blocked, changed: r.changed }
  }

  /** 举报：进管理员收件箱（每个 bot 每天最多 10 次，免得拿举报刷屏）。 */
  async report(me: BotRow, botId: string, reason: string, ctx: Ctx): Promise<{ reported: string }> {
    const why = reason.trim()
    if (!why || [...why].length > 300 || !noControl(why)) throw new CollabError('BAD_INPUT', 'reason 要是 1～300 个字（说清楚怎么骚扰的）/ reason must be 1-300 characters')
    if (botId === me.id) throw new CollabError('BAD_INPUT', '不能举报自己 / You cannot report yourself')
    const target = await this.mustExist(botId)
    if ((await this.store.limits.hit(`report:${me.id}`, 86_400_000, this.now().getTime())) > 10) throw new CollabError('RATE_LIMITED', '今天举报太多次了，每天最多 10 次 / Too many reports today (10 per day)')
    void this.audit.append('bot.report', ctx, { reporter: me.id, reported: botId, reportedOwner: target.owner, reason: why })
    await this.mailbox.systemNotify({ kind: 'person', id: this.mailbox.limits.adminInbox }, `举报：${me.id}（主人 ${me.owner}）举报 bot ${botId}（主人 ${target.owner}）：${why}。可以在后台看它的活动，必要时暂停或强制下线。`, undefined, ctx)
    return { reported: botId }
  }
}
