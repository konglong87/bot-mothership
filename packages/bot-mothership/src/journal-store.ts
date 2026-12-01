import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import type { JournalRow } from './model.ts'
import type { MothershipStore } from './store/types.ts'

export type { JournalRow } from './model.ts'

export interface AppendResult {
  accepted: number
  duplicates: number
  rejected: Array<{ id: string; reason: string }>
}

export const MAX_ROWS_PER_PUSH = 500
const MAX_ROW_BYTES = 8 * 1024

/** 母体这一端再扫一遍密钥形状（DS Bot 自己也拒绝保存像密钥的内容，这是第二道）。 */
const SECRET_SHAPES = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:api[_-]?key|secret|token|passw(?:or)?d)\b\s*[:=]\s*["']?[A-Za-z0-9_\-./+=]{12,}/i
]
export const looksSecret = (text: string): boolean => SECRET_SHAPES.some(re => re.test(text))

/** 每个 bot 自己的记忆日志，按母体收到的顺序存（seq）。只有主人和这个 bot 自己能读（见 server.ts 的路由：按令牌取 bot）。 */
export class JournalStore {
  private readonly store: MothershipStore
  private readonly audit: MothershipAudit
  private readonly now: () => Date

  constructor(store: MothershipStore, audit: MothershipAudit, now: () => Date = () => new Date()) {
    this.store = store
    this.audit = audit
    this.now = now
  }

  /** 追加一批；同一个 row id 重复推送只算一次（幂等，所以客户端可以放心重试）。 */
  async append(botId: string, rows: unknown[], ctx: Ctx, instance: string): Promise<AppendResult> {
    const result: AppendResult = { accepted: 0, duplicates: 0, rejected: [] }
    const at = this.now().toISOString()
    await this.store.transaction(async tx => {
      for (const raw of rows) {
        const row = raw as Partial<JournalRow> | null
        const id = typeof row?.id === 'string' ? row.id : '?'
        const reject = (reason: string) => result.rejected.push({ id, reason })
        if (!row || typeof row !== 'object' || typeof row.id !== 'string' || row.id.length > 100) {
          reject('BAD_ROW')
          continue
        }
        if (!['add', 'replace', 'remove', 'move'].includes(String(row.op))) {
          reject(`OP_NOT_SYNCED:${String(row.op)}`)
          continue
        }
        if (typeof row.scope !== 'string' || !row.scope.startsWith('bot:')) {
          reject('SCOPE_NOT_ALLOWED') // 只同步 bot 自己的记忆
          continue
        }
        const json = JSON.stringify(row)
        if (Buffer.byteLength(json) > MAX_ROW_BYTES) {
          reject('ROW_TOO_LARGE')
          continue
        }
        if (looksSecret(`${row.before ?? ''}\n${row.after ?? ''}`)) {
          reject('LOOKS_SECRET')
          continue
        }
        const inserted = await tx.journal.insert({ botId, rowId: row.id, rowTime: typeof row.time === 'string' ? row.time : null, op: String(row.op), file: typeof row.file === 'string' ? row.file : null, rowJson: json, receivedAt: at })
        if (inserted) result.accepted += 1
        else result.duplicates += 1
      }
    })
    void this.audit.append('sync.append', ctx, { instance, accepted: result.accepted, duplicates: result.duplicates, rejected: result.rejected.map(r => `${r.id}:${r.reason}`) })
    return result
  }

  /** 从 seq 之后按顺序读（恢复用）。 */
  async since(botId: string, seq: number, limit = MAX_ROWS_PER_PUSH): Promise<{ rows: Array<JournalRow & { seq: number }>; last: number }> {
    const found = await this.store.journal.since(botId, seq, Math.min(Math.max(limit, 1), MAX_ROWS_PER_PUSH))
    const rows = found.map(r => ({ ...r.row, seq: r.seq }))
    return { rows, last: rows.length ? rows[rows.length - 1]!.seq : seq }
  }

  count(botId: string): Promise<number> {
    return this.store.journal.count(botId)
  }
}
