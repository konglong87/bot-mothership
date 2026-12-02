import { randomUUID } from 'node:crypto'
import { CollabError } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import { pausedIn } from './kill.ts'
import type { Mailbox } from './mailbox.ts'
import { BROADCAST_PRIORITIES } from './model.ts'
import type { BotRow, BroadcastPriority, BroadcastRecipientRow, BroadcastRow, BroadcastTarget, MessageRecord } from './model.ts'
import type { Registry } from './registry.ts'
import type { MothershipStore } from './store/types.ts'

export const MAX_BROADCAST_CHARS = 1000
export const MAX_BROADCAST_TITLE_CHARS = 60

/** 一个收件 bot 在这次广播里的状态：排队 / 已送达 / 已读（插件 ack） / 过期 / 死信 / 因紧急停止跳过。 */
export type RecipientStatus = 'queued' | 'delivered' | 'read' | 'expired' | 'dead' | 'skipped'

export interface BroadcastStats {
  /** 收件人数（含因紧急停止跳过的） */
  recipients: number
  /** 已送达（含已读） */
  delivered: number
  read: number
  /** 还没送达：排队 + 过期 + 死信 + 跳过 */
  undelivered: number
  byStatus: Record<RecipientStatus, number>
}

export interface RecipientView {
  botId: string
  displayName: string
  owner: string
  /** 主人的显示名（没设过 = 等于编号）。 */
  ownerName: string
  status: RecipientStatus
  /** 跳过的原因（目前只有 paused：被紧急停止） */
  skippedReason: 'paused' | null
  messageId: string | null
  attempts: number
  deliveredAt: string | null
  ackedAt: string | null
  lastError: string | null
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

export const statusOf = (r: BroadcastRecipientRow, m: MessageRecord | undefined): RecipientStatus => {
  if (!m) return 'skipped'
  switch (m.status) {
    case 'pending':
      return 'queued'
    case 'claimed':
      return 'delivered'
    case 'acked':
      return m.ackedAt ? 'read' : 'delivered'
    case 'expired':
      return 'expired'
    default:
      return 'dead'
  }
}

/**
 * 周知：管理员对全部 / 某些角色 / 某些主人 / 指定 bot 发一条消息。
 * 投递走邮箱（kind = broadcast，发件人 admin:<名字>，不计跳数、不进来回熔断），所以先落库、可靠重试、门铃照常；
 * 被紧急停止的 bot 这次不发（记成「跳过」，恢复后可以重发）。
 */
export class Broadcasts {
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

  /** 校验并规范化 target（恰好一种、列表非空、角色合法）。 */
  async parseTarget(raw: unknown): Promise<BroadcastTarget> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new CollabError('BAD_INPUT', 'target 要是对象：{ all: true } | { roles: [] } | { owners: [] } | { bots: [] }')
    const t = raw as Record<string, unknown>
    const keys = ['all', 'roles', 'owners', 'bots'].filter(k => t[k] !== undefined)
    if (keys.length !== 1) throw new CollabError('BAD_INPUT', 'target 只能给一种：all / roles / owners / bots')
    if (keys[0] === 'all') {
      if (t.all !== true) throw new CollabError('BAD_INPUT', 'target.all 只能是 true')
      return { all: true }
    }
    const key = keys[0] as 'roles' | 'owners' | 'bots'
    const list = t[key]
    if (!Array.isArray(list) || list.length === 0 || list.length > 500 || list.some(x => typeof x !== 'string' || !x.trim())) throw new CollabError('BAD_INPUT', `target.${key} 要是非空的文字数组（最多 500 个）`)
    const items = [...new Set((list as string[]).map(x => x.trim()))]
    if (key === 'roles') {
      const keys = (await this.registry.roles.list()).map(r => r.key)
      for (const r of items) if (!(await this.registry.roles.has(r))) throw new CollabError('BAD_INPUT', `没有这个角色：${r}（${keys.join(' / ')}）`)
    }
    return { [key]: items } as BroadcastTarget
  }

  /** 这个对象现在对应哪些 bot：没吊销、没停用、令牌没过期的。指定了 bot 的，其中有不可用的就报错（免得发了却没人收到）。 */
  async resolve(target: BroadcastTarget): Promise<BotRow[]> {
    const nowMs = this.now().getTime()
    const all = await this.registry.list()
    const usable = (b: BotRow) => b.status === 'active' && !b.disabledAt && !(b.expiresAt && Date.parse(b.expiresAt) <= nowMs)
    let picked: BotRow[]
    if ('all' in target) picked = all.filter(usable)
    else if ('roles' in target) picked = all.filter(b => usable(b) && target.roles.includes(b.role))
    else if ('owners' in target) picked = all.filter(b => usable(b) && target.owners.includes(b.owner))
    else {
      picked = []
      for (const id of target.bots) {
        const b = all.find(x => x.id === id)
        if (!b || !usable(b)) throw new CollabError('BAD_INPUT', `没有这个可用的 bot：${id}（不存在、已吊销、已停用或令牌已过期）`)
        picked.push(b)
      }
    }
    return picked.sort((a, b) => a.id.localeCompare(b.id))
  }

  /** 发之前看一眼：会发给谁、其中几个现在被紧急停止（会被跳过）。 */
  async preview(rawTarget: unknown): Promise<{ count: number; willSkip: number; recipients: Array<{ id: string; displayName: string; owner: string; ownerName: string; role: string; paused: boolean }> }> {
    const bots = await this.resolve(await this.parseTarget(rawTarget))
    const kills = await this.store.admin.listKill()
    const names = await this.registry.ownerNames()
    const recipients = bots.map(b => ({ id: b.id, displayName: b.displayName ?? '', owner: b.owner, ownerName: names.get(b.owner) ?? b.owner, role: b.role, paused: !!pausedIn(kills, b) }))
    return { count: recipients.length, willSkip: recipients.filter(r => r.paused).length, recipients }
  }

  async send(admin: string, input: Record<string, unknown>, ctx: Ctx): Promise<{ broadcastId: string; recipients: number; queued: number; skipped: number }> {
    const body = text(input.body)
    if (!body) throw new CollabError('BAD_INPUT', '周知正文不能为空')
    const chars = [...body].length
    if (chars > MAX_BROADCAST_CHARS) throw new CollabError('BODY_TOO_LONG', `周知正文最多 ${MAX_BROADCAST_CHARS} 字，收到 ${chars} 字`)
    const title = text(input.title)
    if ([...title].length > MAX_BROADCAST_TITLE_CHARS) throw new CollabError('BAD_INPUT', `标题最多 ${MAX_BROADCAST_TITLE_CHARS} 字`)
    const priority = (input.priority === undefined ? 'normal' : input.priority) as BroadcastPriority
    if (!BROADCAST_PRIORITIES.includes(priority)) throw new CollabError('BAD_INPUT', 'priority 要是 normal 或 important')
    if (input.requireAck !== undefined && typeof input.requireAck !== 'boolean') throw new CollabError('BAD_INPUT', 'requireAck 要是 true 或 false')
    const target = await this.parseTarget(input.target)
    const bots = await this.resolve(target)
    if (bots.length === 0) throw new CollabError('BAD_INPUT', '没有符合条件的 bot，没有发出')

    const row: BroadcastRow = { id: `BC-${randomUUID().slice(0, 8)}`, title: title || null, body, priority, requireAck: input.requireAck === true, target, createdBy: admin, createdAt: this.now().toISOString() }
    const messages: MessageRecord[] = []
    let skipped = 0
    await this.store.transaction(async tx => {
      const kills = await tx.admin.listKill()
      const recipients: BroadcastRecipientRow[] = []
      for (const b of bots) {
        if (pausedIn(kills, b)) {
          recipients.push({ broadcastId: row.id, botId: b.id, messageId: null, skipped: 'paused' })
          skipped += 1
          continue
        }
        const m = await this.mailbox.enqueueBroadcastTx(tx, row, b.id)
        messages.push(m)
        recipients.push({ broadcastId: row.id, botId: b.id, messageId: m.id, skipped: null })
      }
      await tx.broadcasts.insert(row, recipients)
    })
    void this.audit.append('admin.broadcast.send', ctx, { admin, broadcastId: row.id, target, recipients: bots.length, skipped, requireAck: row.requireAck, priority, ...(title ? { title } : {}), bodyChars: chars })
    for (const m of messages) this.mailbox.ring(m) // 先落库（上面事务已提交）再响铃
    return { broadcastId: row.id, recipients: bots.length, queued: messages.length, skipped }
  }

  private async stats(b: BroadcastRow): Promise<{ stats: BroadcastStats; views: Array<{ r: BroadcastRecipientRow; m: MessageRecord | undefined; status: RecipientStatus }> }> {
    const recs = await this.store.broadcasts.recipients(b.id)
    const byBot = new Map((await this.store.messages.listByBroadcast(b.id)).map(m => [m.recipient, m]))
    const byStatus: Record<RecipientStatus, number> = { queued: 0, delivered: 0, read: 0, expired: 0, dead: 0, skipped: 0 }
    const views = recs.map(r => {
      const m = r.messageId ? byBot.get(`bot:${r.botId}`) : undefined
      const status = statusOf(r, m)
      byStatus[status] += 1
      return { r, m, status }
    })
    const read = byStatus.read
    const delivered = byStatus.delivered + read
    return { stats: { recipients: recs.length, delivered, read, undelivered: recs.length - delivered, byStatus }, views }
  }

  private head(b: BroadcastRow) {
    return { id: b.id, title: b.title, priority: b.priority, requireAck: b.requireAck, target: b.target, createdBy: b.createdBy, createdAt: b.createdAt, bodyChars: [...b.body].length, preview: [...b.body].slice(0, 80).join('') }
  }

  async list(limit = 100) {
    const out = []
    for (const b of await this.store.broadcasts.list(limit)) out.push({ ...this.head(b), stats: (await this.stats(b)).stats })
    return out
  }

  async get(id: string) {
    const b = await this.store.broadcasts.get(id)
    if (!b) throw new CollabError('NOT_FOUND', `没有这次广播：${id}`)
    const { stats, views } = await this.stats(b)
    const bots = new Map((await this.registry.list()).map(x => [x.id, x]))
    const names = await this.registry.ownerNames()
    const recipients: RecipientView[] = views.map(({ r, m, status }) => ({
      botId: r.botId,
      displayName: bots.get(r.botId)?.displayName ?? '',
      owner: bots.get(r.botId)?.owner ?? '',
      ownerName: names.get(bots.get(r.botId)?.owner ?? '') ?? bots.get(r.botId)?.owner ?? '',
      status,
      skippedReason: r.skipped,
      messageId: r.messageId,
      attempts: m?.attempts ?? 0,
      deliveredAt: m?.deliveredAt ?? null,
      ackedAt: m?.ackedAt ?? null,
      lastError: m?.lastError ?? null
    }))
    return { broadcast: { ...this.head(b), body: b.body }, stats, recipients }
  }

  /** 重发：只动「还没送达」的——排队的重新响铃，过期 / 死信的放回队列，因紧急停止跳过的（现在已恢复）补发；已送达、已读的不动。 */
  async resend(admin: string, id: string, ctx: Ctx): Promise<{ resent: number; stillPaused: number }> {
    const b = await this.store.broadcasts.get(id)
    if (!b) throw new CollabError('NOT_FOUND', `没有这次广播：${id}`)
    const toRing: MessageRecord[] = []
    let stillPaused = 0
    await this.store.transaction(async tx => {
      const kills = await tx.admin.listKill()
      const recs = await tx.broadcasts.recipients(id)
      const msgs = new Map((await tx.messages.listByBroadcast(id)).map(m => [m.recipient, m]))
      for (const r of recs) {
        const m = r.messageId ? msgs.get(`bot:${r.botId}`) : undefined
        if (!m) {
          const bot = await tx.bots.get(r.botId)
          if (!bot || bot.status !== 'active' || bot.disabledAt) continue
          if (pausedIn(kills, bot)) {
            stillPaused += 1
            continue
          }
          const created = await this.mailbox.enqueueBroadcastTx(tx, b, r.botId)
          await tx.broadcasts.updateRecipient(id, r.botId, { messageId: created.id, skipped: null })
          toRing.push(created)
        } else if (m.status === 'pending') toRing.push(m)
        else if (m.status === 'expired' || m.status === 'dead') toRing.push(await this.mailbox.requeueTx(tx, m))
      }
    })
    void this.audit.append('admin.broadcast.resend', ctx, { admin, broadcastId: id, resent: toRing.length, stillPaused })
    for (const m of toRing) this.mailbox.ring(m)
    return { resent: toRing.length, stillPaused }
  }
}
