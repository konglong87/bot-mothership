import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Ctx } from './types.ts'

/** 协作层自己写的事件类型。AuditKind 是开放的：上层（母舰、业务）可以写自己的类型，不用强转。 */
export type CollabAuditKind =
  | 'artifact.put'
  | 'artifact.put.denied'
  | 'artifact.confirm'
  | 'artifact.confirm.denied'
  | 'artifact.supersede'
  | 'handoff.create'
  | 'handoff.transition'
  | 'handoff.denied'
  | 'route.decision'
  | 'route.auto'
  | 'route.auto.skipped'
  | 'route.auto.failed'
  | 'route.auto.closed'
  | 'route.auto.close.failed'

export type AuditKind = CollabAuditKind | (string & {})

export interface AuditEntry {
  at: string
  kind: AuditKind
  actor: Ctx['actor']
  client?: Ctx['client']
  [key: string]: unknown
}

/** 只追加的 JSONL。每条一行，不提供改和删。 */
export class AuditLog {
  readonly path: string
  private readonly now: () => Date

  constructor(path: string, now: () => Date = () => new Date()) {
    this.path = path
    this.now = now
  }

  async append(kind: AuditKind, ctx: Ctx, data: Record<string, unknown> = {}): Promise<AuditEntry> {
    const entry: AuditEntry = { at: this.now().toISOString(), kind, actor: ctx.actor, ...(ctx.client ? { client: ctx.client } : {}), ...data }
    await mkdir(dirname(this.path), { recursive: true })
    await appendFile(this.path, `${JSON.stringify(entry)}\n`, 'utf8')
    return entry
  }

  async read(): Promise<AuditEntry[]> {
    let text: string
    try {
      text = await readFile(this.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    return text
      .split('\n')
      .filter(line => line.trim())
      .map(line => JSON.parse(line) as AuditEntry)
  }
}
