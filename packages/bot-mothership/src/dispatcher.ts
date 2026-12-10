import type { Collab } from './collab/collab.ts'
import type { Ctx, Handoff } from './collab/types.ts'
import { CollabError } from './collab/types.ts'
import type { Addr, Mailbox } from './mailbox.ts'
import type { Registry } from './registry.ts'

/**
 * 调度器：把协作层的交接变成收件箱里的 `handoff` 消息。
 * 协作层的 README 里写着「还没有一个常驻的调度器」——母舰在这里补上：扫描进行中的交接，
 * 派给 bot（或人）而且没通知过的，就给对方发一条 handoff 消息（同一个交接 + 状态 + 承办方只发一次，改派后会再发）。
 * 不改协作层：交接是协作层的文件，调度器只读它。人在命令行里下的交接也会被扫到。
 */
export class HandoffDispatcher {
  private readonly collab: Collab
  private readonly mailbox: Mailbox
  /** 给手动接单的 bot 派了交接时，要找它的主人（没给就不通知）。 */
  private readonly registry: Registry | undefined
  private queued: Promise<number> | undefined
  private current: Promise<unknown> | undefined
  /** 已经处理过（发出、重复、被拒）的 key，下次扫描直接跳过，免得每次都往审计里写同一条拒绝。 */
  private readonly handled = new Set<string>()

  constructor(collab: Collab, mailbox: Mailbox, registry?: Registry) {
    this.collab = collab
    this.mailbox = mailbox
    this.registry = registry
  }

  /**
   * 扫一遍。串行执行：正在扫的时候再来调用，就排一轮新的（排队中还没开始的那一轮可以共用，
   * 因为它开始时能看到所有已经写好的交接）。返回这一轮新发出去的消息数。
   */
  scan(ctx: Ctx): Promise<number> {
    if (this.queued) return this.queued
    const previous = this.current ?? Promise.resolve()
    const run = previous.then(() => {
      this.queued = undefined
      return this.doScan(ctx)
    })
    this.queued = run
    this.current = run.catch(() => undefined)
    return run
  }

  private async doScan(ctx: Ctx): Promise<number> {
    let sent = 0
    for (const h of await this.collab.handoffs.list({ active: true })) {
      if (h.state !== 'routed') continue
      if (h.assignee.kind === 'service') continue // 服务参与方走 REST（/v1/service/handoffs），不发邮箱消息、不按门铃
      const from: Addr = h.createdBy.kind === 'bot' && h.createdBy.id === 'router' ? { kind: 'system' } : { kind: h.createdBy.kind === 'person' ? 'person' : 'bot', id: h.createdBy.id }
      const to = `${h.assignee.kind}:${h.assignee.id}`
      if (from.kind !== 'system' && `${from.kind}:${from.id}` === to) continue
      const dedupeKey = `${h.id}:${h.state}:${h.assignee.kind}:${h.assignee.id}`
      if (this.handled.has(dedupeKey)) continue
      this.handled.add(dedupeKey)
      try {
        const sentMessage = await this.mailbox.send(
          from,
          {
            kind: 'handoff',
            to: h.assignee.kind === 'person' ? to : h.assignee.id,
            body: h.reqCheck
              ? `需求检查交接 ${h.id}（工作项 ${h.workItem}）已派给你。用 req_check_get（handoffId = ${h.id}）领说明和要检查的终稿，按说明检查，把结果用 req_check_submit 交给母舰；不要用 handoff_transition 推进（母舰核对你的结果后自动结案）。做事步骤和铁规则见 req_check_get 返回的 procedure，也可以调 req_gate_guide(role="checker")。`
              : `交接 ${h.id}（工作项 ${h.workItem}，第 ${h.round} 轮）已派给你。先用 handoff_get 看详情，再按交接里的文件引用工作；做完用 handoff_transition 汇报。`,
            workItem: h.workItem,
            refs: h.artifactRefs,
            idempotencyKey: dedupeKey
          },
          ctx
        )
        if (!sentMessage.duplicate) {
          sent += 1
          await this.notifyOwnerIfManual(h, ctx)
        }
      } catch (error) {
        // 已经通知过、对方已被吊销、熔断：都不该让扫描停下来（审计里有记录）
        if (!(error instanceof CollabError)) throw error
      }
    }
    return sent
  }

  /**
   * 派给「手动接单」的 bot：母舰不按门铃（Mailbox.ring 拦住了），消息留在它的收件箱；这里通知它的主人，由主人决定要不要让 bot 接。
   * 只在这条交接消息第一次发出时通知一次；通知失败不影响派发。
   */
  private async notifyOwnerIfManual(h: Handoff, ctx: Ctx): Promise<void> {
    if (!this.registry || h.assignee.kind !== 'bot') return
    try {
      const bot = await this.registry.get(h.assignee.id)
      if (!bot || (await this.mailbox.settings.get(bot.id)).pickup !== 'manual') return
      await this.mailbox.systemNotify(
        { kind: 'person', id: bot.owner },
        `有一单交接等你决定要不要让 bot 接：${h.id}（工作项 ${h.workItem}，第 ${h.round} 轮）派给了 ${bot.id}。它现在是「手动接单」，母舰没有唤醒它，消息留在它的收件箱里。要让它接：让 ${bot.id} 去读收件箱，或把它改回「自动开干」；不想让它接：让管理员改派或取消这个交接。`,
        h.workItem,
        ctx
      )
    } catch (error) {
      if (!(error instanceof CollabError)) throw error
    }
  }
}
