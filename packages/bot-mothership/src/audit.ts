import type { AuditEntry, AuditKind, AuditLog, CollabAuditKind } from './collab/audit.ts'
import type { Ctx } from './collab/types.ts'

/** 母舰自己的审计类型（已知的一份清单，方便补全；AuditKind 本身是开放的）。和协作层写进同一个 audit.jsonl（一条时间线）。 */
export type MothershipAuditKind =
  | CollabAuditKind
  | 'service.token.create'
  | 'service.token.revoke'
  | 'service.artifact.put'
  | 'service.denied'
  | 'bot.register'
  | 'bot.revoke'
  | 'auth.denied'
  | 'host.denied'
  | 'tool.denied'
  | 'client.initialize'
  | 'message.send'
  | 'message.deliver'
  | 'message.ack'
  | 'message.rejected'
  | 'message.expired'
  | 'message.nack'
  | 'message.dead'
  | 'message.requeue'
  | 'breaker.open'
  | 'breaker.reset'
  | 'lease.acquire'
  | 'lease.denied'
  | 'lease.release'
  | 'sync.append'
  | 'sync.denied'
  | 'device.start'
  | 'device.approve'
  | 'device.deny'
  | 'device.token'
  | 'device.denied'
  | 'token.refresh'
  | 'memory.propose'
  | 'memory.apply'
  | 'memory.apply.self_declared'
  | 'memory.reject'
  | 'memory.denied'
  | 'memory.read'
  | 'handoff.memories'
  | 'profile.update'
  | 'role.request'
  | 'role.approve'
  | 'role.reject'
  | 'settings.update'
  | 'contact.request'
  | 'contact.respond'
  | 'bot.block'
  | 'bot.unblock'
  | 'bot.report'
  | 'bot.quarantine'
  | 'wake.reported'
  | 'message.withdrawn'
  | `admin.${string}`

export type MothershipEntry = Omit<AuditEntry, 'kind'> & { kind: MothershipAuditKind | AuditKind }

/** 没有通过认证的请求用这个身份记审计（认证失败时不知道它是谁）。 */
export const ANONYMOUS: Ctx = { actor: { kind: 'bot', id: '-' } }

export class MothershipAudit {
  readonly log: AuditLog
  /** 邮箱的同步代码里不 await 写审计，所以用一条队列保证落盘顺序；flush() 等队列写完。 */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(log: AuditLog) {
    this.log = log
  }

  append(kind: MothershipAuditKind | AuditKind, ctx: Ctx, data: Record<string, unknown> = {}): Promise<AuditEntry> {
    const done = this.queue.then(() => this.log.append(kind, ctx, data))
    this.queue = done.catch(error => console.error(`[mothership] 审计写入失败：${(error as Error).message}`))
    return done
  }

  flush(): Promise<unknown> {
    return this.queue
  }

  async read(): Promise<MothershipEntry[]> {
    await this.flush()
    return this.log.read()
  }
}
