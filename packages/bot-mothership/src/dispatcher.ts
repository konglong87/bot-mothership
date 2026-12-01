import type { Collab } from './collab/collab.ts'
import type { Ctx } from './collab/types.ts'
import { CollabError } from './collab/types.ts'
import type { Addr, Mailbox } from './mailbox.ts'

/**
 * 调度器：把协作层的交接变成收件箱里的 `handoff` 消息。
 * 协作层的 README 里写着「还没有一个常驻的调度器」——母体在这里补上：扫描进行中的交接，
 * 派给 bot（或人）而且没通知过的，就给对方发一条 handoff 消息（同一个交接 + 状态 + 承办方只发一次，改派后会再发）。
 * 不改协作层：交接是协作层的文件，调度器只读它。人在命令行里下的交接也会被扫到。
 */
export class HandoffDispatcher {
  private readonly collab: Collab
  private readonly mailbox: Mailbox
  private queued: Promise<number> | undefined
  private current: Promise<unknown> | undefined
  /** 已经处理过（发出、重复、被拒）的 key，下次扫描直接跳过，免得每次都往审计里写同一条拒绝。 */
  private readonly handled = new Set<string>()

  constructor(collab: Collab, mailbox: Mailbox) {
    this.collab = collab
    this.mailbox = mailbox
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
            body: `交接 ${h.id}（工作项 ${h.workItem}，第 ${h.round} 轮）已派给你。先用 handoff_get 看详情，再按交接里的产物引用工作；做完用 handoff_transition 汇报。`,
            workItem: h.workItem,
            refs: h.artifactRefs,
            idempotencyKey: dedupeKey
          },
          ctx
        )
        if (!sentMessage.duplicate) sent += 1
      } catch (error) {
        // 已经通知过、对方已被吊销、熔断：都不该让扫描停下来（审计里有记录）
        if (!(error instanceof CollabError)) throw error
      }
    }
    return sent
  }
}
