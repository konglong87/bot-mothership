import { z } from 'zod'
import { CollabError } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { HandoffService } from './collab/handoffs.ts'
import type { MothershipAudit } from './audit.ts'
import type { BotRow } from './model.ts'
import type { MothershipStore } from './store/types.ts'

/** 唤醒结果：开始处理、处理完、失败、等批准、没事可做。 */
export const WAKE_EVENTS = ['started', 'done', 'failed', 'waiting_approval', 'idle'] as const
export type WakeEventName = (typeof WAKE_EVENTS)[number]

/** 每个 bot 每分钟最多上报几次（超了 429；防止客户端写坏了刷审计）。 */
export const WAKE_REPORTS_PER_MINUTE = 30
const MAX_MESSAGE_IDS = 20
const MAX_DETAIL_CHARS = 500

const noControl = (s: string): boolean => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)

/** 不认识的字段忽略（向后兼容）；detail 里允许换行和制表符，不许别的控制字符。 */
const WakeEventSchema = z.object({
  event: z.enum(WAKE_EVENTS),
  messageIds: z.array(z.string().min(1).max(100)).max(MAX_MESSAGE_IDS).optional(),
  handoffId: z.string().min(1).max(200).optional(),
  detail: z
    .string()
    .refine(s => [...s].length <= MAX_DETAIL_CHARS, `detail 最多 ${MAX_DETAIL_CHARS} 个字`)
    .refine(noControl, '不能包含控制字符')
    .optional()
})

export interface WakeReportResult {
  ok: true
  /** 这次上报关联到的工作项（按 messageIds 和 handoffId 查出来，只认发给自己 / 派给自己的）；后台工作项时间线据此显示。 */
  workItems: string[]
}

/**
 * 唤醒结果上报：客户端（Claude Code 的值班会话、桥接）被唤醒后告诉母舰「开始了 / 做完了 / 失败了 / 在等批准 / 没事做」。
 * 只做三件事：校验、限流、写审计 `wake.reported`（后台工作项时间线从审计里读）。不改消息状态、不影响唤醒预算。
 */
export class WakeReports {
  private readonly store: MothershipStore
  private readonly handoffs: HandoffService
  private readonly audit: MothershipAudit
  private readonly now: () => Date

  constructor(store: MothershipStore, handoffs: HandoffService, audit: MothershipAudit, now: () => Date = () => new Date()) {
    this.store = store
    this.handoffs = handoffs
    this.audit = audit
    this.now = now
  }

  async report(bot: BotRow, raw: unknown, ctx: Ctx): Promise<WakeReportResult> {
    const parsed = WakeEventSchema.safeParse(raw)
    if (!parsed.success) throw new CollabError('BAD_INPUT', parsed.error.issues.map(i => `${i.path.join('.') || '请求体'}：${i.message}`).join('；'))
    const ev = parsed.data
    if ((await this.store.limits.hit(`wake.report:${bot.id}`, 60_000, this.now().getTime())) > WAKE_REPORTS_PER_MINUTE) {
      throw new CollabError('RATE_LIMITED', `上报太频繁：每个 bot 每分钟最多 ${WAKE_REPORTS_PER_MINUTE} 次 / Too many wake reports: at most ${WAKE_REPORTS_PER_MINUTE} per minute`)
    }
    const workItems = new Set<string>()
    const messageIds = [...new Set(ev.messageIds ?? [])]
    for (const id of messageIds) {
      const m = await this.store.messages.get(id)
      if (m && m.recipient === `bot:${bot.id}` && m.workItem) workItems.add(m.workItem)
    }
    if (ev.handoffId) {
      try {
        const h = await this.handoffs.get(ev.handoffId)
        if (h.assignee.kind === 'bot' && h.assignee.id === bot.id) workItems.add(h.workItem)
      } catch (error) {
        if (!(error instanceof CollabError)) throw error // 编号不对、找不到：照常记，只是关联不到工作项
      }
    }
    const items = [...workItems]
    void this.audit.append('wake.reported', ctx, { event: ev.event, ...(messageIds.length ? { messageIds } : {}), ...(ev.handoffId ? { handoffId: ev.handoffId } : {}), ...(ev.detail ? { detail: ev.detail } : {}), ...(items.length ? { workItem: items[0], workItems: items } : {}), clientKind: bot.clientKind })
    return { ok: true, workItems: items }
  }
}
