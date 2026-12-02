import { EventEmitter } from 'node:events'
import { CollabError } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import type { BotRow, KillRow, KillScope } from './model.ts'
import type { Registry } from './registry.ts'
import type { AdminRepo, MothershipStore } from './store/types.ts'

export interface PauseInfo {
  scope: KillScope
  reason: string
  by: string
  at: string
}

/** 一个 bot 现在是不是被紧急停止了；多档同时生效时，最具体的一档优先（bot > owner > global）。没被停返回 null。 */
export async function pausedOf(repo: Pick<AdminRepo, 'listKill'>, bot: Pick<BotRow, 'id' | 'owner'>): Promise<PauseInfo | null> {
  return pausedIn(await repo.listKill(), bot)
}

export function pausedIn(rows: readonly KillRow[], bot: Pick<BotRow, 'id' | 'owner'>): PauseInfo | null {
  const hit = rows.find(r => r.scope === 'bot' && r.target === bot.id) ?? rows.find(r => r.scope === 'owner' && r.target === bot.owner) ?? rows.find(r => r.scope === 'global')
  return hit ? { scope: hit.scope, reason: hit.reason, by: hit.by, at: hit.at } : null
}

export const pausedMessage = (who: string, p: PauseInfo): string => `PAUSED：${who} 被管理员紧急停止了（${p.scope === 'global' ? '全局' : p.scope === 'owner' ? '按人' : '按 bot'}：${p.reason}），发不出也收不到，等管理员恢复`

export interface KillChange {
  scope: KillScope
  target: string
  on: boolean
  /** 管理员写的理由和管理员名字（推给 bot 的 admin 事件用）。 */
  reason: string
  by: string
  /** 这次操作可能影响到的 bot；是否真的变了要看每个 bot 现在的状态（可能还被别的档停着）。 */
  affected: string[]
}

/** 紧急停止开关：状态放数据库里（母舰重启后仍然有效，命令行 / 另一个进程也看得到）；停止和恢复都写审计。 */
export class KillSwitch {
  /** `change`：KillChange。服务据此给对应 bot 的推送通道发 paused / resumed 门铃。 */
  readonly events = new EventEmitter()
  private readonly store: MothershipStore
  private readonly registry: Registry
  private readonly audit: MothershipAudit
  private readonly now: () => Date

  constructor(store: MothershipStore, registry: Registry, audit: MothershipAudit, now: () => Date = () => new Date()) {
    this.store = store
    this.registry = registry
    this.audit = audit
    this.now = now
  }

  list(): Promise<KillRow[]> {
    return this.store.admin.listKill()
  }

  async state(): Promise<{ global: Omit<KillRow, 'scope' | 'target'> | null; owners: Array<Omit<KillRow, 'scope'>>; bots: Array<Omit<KillRow, 'scope'>> }> {
    const rows = await this.list()
    const strip = ({ target, reason, by, at }: KillRow) => ({ target, reason, by, at })
    const g = rows.find(r => r.scope === 'global')
    return { global: g ? { reason: g.reason, by: g.by, at: g.at } : null, owners: rows.filter(r => r.scope === 'owner').map(strip), bots: rows.filter(r => r.scope === 'bot').map(strip) }
  }

  async set(admin: string, input: { scope: unknown; target?: unknown; on: unknown; reason: unknown }): Promise<void> {
    const { scope, on } = input
    if (scope !== 'global' && scope !== 'owner' && scope !== 'bot') throw new CollabError('BAD_INPUT', 'scope 必须是 global / owner / bot')
    if (typeof on !== 'boolean') throw new CollabError('BAD_INPUT', 'on 必须是 true（停止）或 false（恢复）')
    const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
    if (!reason) throw new CollabError('BAD_INPUT', '紧急停止和恢复都要写理由')
    if ([...reason].length > 300) throw new CollabError('BAD_INPUT', '理由最多 300 个字')
    const target = scope === 'global' ? '' : typeof input.target === 'string' ? input.target.trim() : ''
    if (scope !== 'global' && !target) throw new CollabError('BAD_INPUT', `scope 是 ${scope} 时必须带 target`)
    const bots = await this.registry.list()
    if (scope === 'bot' && !bots.some(b => b.id === target)) throw new CollabError('UNKNOWN_BOT', `没有这个 bot：${target}`)
    if (scope === 'owner' && !bots.some(b => b.owner === target)) throw new CollabError('UNKNOWN_OWNER', `没有这个主人：${target}`)
    const at = this.now().toISOString()
    if (on) await this.store.admin.putKill({ scope, target, reason, by: admin, at })
    else await this.store.admin.deleteKill(scope, target)
    void this.audit.append('admin.kill', { actor: { kind: 'person', id: admin } }, { admin, scope, ...(target ? { target } : {}), on, reason })
    const live = bots.filter(b => b.status === 'active')
    const affected = (scope === 'global' ? live : scope === 'owner' ? live.filter(b => b.owner === target) : live.filter(b => b.id === target)).map(b => b.id)
    this.events.emit('change', { scope, target, on, reason, by: admin, affected } satisfies KillChange)
  }
}
