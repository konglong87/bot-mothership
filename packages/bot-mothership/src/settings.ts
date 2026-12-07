import { EventEmitter } from 'node:events'
import { CollabError, SAFE_ID } from './collab/types.ts'
import { ACCEPT_MODES, DIRECTORY_MODES, PICKUP_MODES, PRESENCE_MODES } from './model.ts'
import type { BotSettings } from './model.ts'
import type { MothershipStore, Tx } from './store/types.ts'

export const DEFAULT_SETTINGS: BotSettings = { directory: 'team', presence: 'show', accept: 'all', allowlist: [], contactRequests: 'on', blocked: [], pickup: 'auto' }

export const MAX_LIST = 200

/** 每个 bot 每天被唤醒次数上限的合法范围（全局默认和单个 bot 的上限都按这个校验）。 */
export const WAKE_BUDGET_MIN = 1
export const WAKE_BUDGET_MAX = 10_000

/** 校验「每天唤醒上限」：整数，WAKE_BUDGET_MIN～WAKE_BUDGET_MAX。 */
export const parseWakeBudget = (v: unknown, name = 'wakeBudget'): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < WAKE_BUDGET_MIN || v > WAKE_BUDGET_MAX) throw new CollabError('BAD_INPUT', `${name} 要是 ${WAKE_BUDGET_MIN}～${WAKE_BUDGET_MAX} 之间的整数（每个 bot 每天最多被唤醒几次）`)
  return v
}

/** 勿扰生效中：accept 是 dnd，并且没给结束时间（一直勿扰）或结束时间还没到。 */
export const dndActive = (s: BotSettings, nowMs: number): boolean => s.accept === 'dnd' && (!s.dndUntil || Date.parse(s.dndUntil) > nowMs)

const idList = (v: unknown, name: string): string[] => {
  if (!Array.isArray(v) || v.length > MAX_LIST || v.some(x => typeof x !== 'string' || !SAFE_ID.test(x) || x.length > 64)) throw new CollabError('BAD_INPUT', `${name} 要是 bot id 的数组（最多 ${MAX_LIST} 个）`)
  return [...new Set(v as string[])]
}

/**
 * 每个 bot 的收发设置（18.2）：名录可见、在线状态、接收消息、联系请求、白名单、屏蔽。主人设（bot 令牌改自己的），管理员可以覆盖。
 * 只存改过的字段，默认值见 DEFAULT_SETTINGS。内存里留一份缓存：门铃（同步）要判断「现在是不是勿扰」。
 */
export class BotSettingsService {
  /** `change`：{ botId, before, after }。收信那边据此在「勿扰结束」时补响门铃。 */
  readonly events = new EventEmitter()
  private readonly store: MothershipStore
  private readonly now: () => Date
  private readonly cache = new Map<string, BotSettings>()

  constructor(store: MothershipStore, now: () => Date = () => new Date()) {
    this.store = store
    this.now = now
  }

  /** 母舰启动时把库里改过的设置读进缓存。 */
  async load(): Promise<void> {
    for (const r of await this.store.settings.all()) this.cache.set(r.botId, { ...DEFAULT_SETTINGS, ...r.settings })
  }

  private merge(stored: Partial<BotSettings> | undefined): BotSettings {
    return { ...DEFAULT_SETTINGS, ...(stored ?? {}), allowlist: [...(stored?.allowlist ?? [])], blocked: [...(stored?.blocked ?? [])] }
  }

  /** 读（带默认值）。在事务里读传 tx。 */
  async get(botId: string, tx?: Tx): Promise<BotSettings> {
    const s = this.merge(await (tx ?? this.store).settings.get(botId))
    this.cache.set(botId, s)
    return s
  }

  /** 同步读缓存（没读过 = 默认）：给同步的门铃用，调用前应该已经 get 过。 */
  cached(botId: string): BotSettings {
    return this.cache.get(botId) ?? DEFAULT_SETTINGS
  }

  isDnd(botId: string): boolean {
    return dndActive(this.cached(botId), this.now().getTime())
  }

  /**
   * 校验一份「部分设置」：只认已知字段；dndUntil、wakeBudget 给 null 表示清掉（wakeBudget 清掉 = 回到全局默认）。
   * wakeBudget 只有管理员能改（admin = true）：bot 自己改会被拒绝。
   */
  parse(input: unknown, admin = false): Partial<BotSettings> & { dndUntil?: string | undefined; wakeBudget?: number | undefined } {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CollabError('BAD_INPUT', '设置要是 JSON 对象')
    const b = input as Record<string, unknown>
    const known = ['directory', 'presence', 'accept', 'allowlist', 'contactRequests', 'dndUntil', 'blocked', 'pickup', ...(admin ? ['wakeBudget'] : [])]
    const extra = Object.keys(b).find(k => !known.includes(k))
    if (extra === 'wakeBudget') throw new CollabError('BAD_INPUT', 'wakeBudget（每天唤醒上限）只有管理员能改')
    if (extra) throw new CollabError('BAD_INPUT', `不认识的设置项：${extra}（可改：${known.join(' / ')}）`)
    const out: Partial<BotSettings> & { dndUntil?: string | undefined; wakeBudget?: number | undefined } = {}
    const oneOf = <T extends string>(k: string, list: readonly T[]): T => {
      if (typeof b[k] !== 'string' || !(list as readonly string[]).includes(b[k] as string)) throw new CollabError('BAD_INPUT', `${k} 应为 ${list.join(' | ')}`)
      return b[k] as T
    }
    if (b.directory !== undefined) out.directory = oneOf('directory', DIRECTORY_MODES)
    if (b.presence !== undefined) out.presence = oneOf('presence', PRESENCE_MODES)
    if (b.accept !== undefined) out.accept = oneOf('accept', ACCEPT_MODES)
    if (b.pickup !== undefined) out.pickup = oneOf('pickup', PICKUP_MODES)
    if (b.wakeBudget !== undefined) out.wakeBudget = b.wakeBudget === null ? undefined : parseWakeBudget(b.wakeBudget)
    if (b.contactRequests !== undefined) out.contactRequests = oneOf('contactRequests', ['on', 'off'] as const)
    if (b.allowlist !== undefined) out.allowlist = idList(b.allowlist, 'allowlist')
    if (b.blocked !== undefined) out.blocked = idList(b.blocked, 'blocked')
    if (b.dndUntil !== undefined) {
      if (b.dndUntil === null) out.dndUntil = undefined
      else if (typeof b.dndUntil !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(b.dndUntil) || Number.isNaN(Date.parse(b.dndUntil))) throw new CollabError('BAD_INPUT', 'dndUntil 要是 ISO 时间（例如 2026-12-02T09:00:00Z），或 null（清掉）')
      else out.dndUntil = new Date(Date.parse(b.dndUntil)).toISOString()
    }
    return out
  }

  /** 改（只改给出的字段）。返回改前和改后。 */
  async set(botId: string, input: unknown, admin = false): Promise<{ before: BotSettings; after: BotSettings; changed: string[] }> {
    const patch = this.parse(input, admin)
    const keys = Object.keys(patch)
    if (keys.length === 0) throw new CollabError('BAD_INPUT', '至少要改一项')
    const { before, after } = await this.store.transaction(async tx => {
      const before = await this.get(botId, tx)
      const after: BotSettings = { ...before, ...patch }
      if (patch.dndUntil === undefined && ('dndUntil' in patch || patch.accept === 'dnd')) delete (after as { dndUntil?: string }).dndUntil // 给 null 清掉；重新设成勿扰又没给结束时间 = 一直勿扰（不沿用旧的结束时间）
      if (after.accept !== 'dnd') delete (after as { dndUntil?: string }).dndUntil // 不勿扰了，结束时间没有意义
      if (after.wakeBudget === undefined) delete (after as { wakeBudget?: number }).wakeBudget // 给 null 清掉 = 用全局默认
      await tx.settings.put(botId, after, this.now().toISOString())
      return { before, after }
    })
    this.cache.set(botId, after)
    this.events.emit('change', { botId, before, after })
    return { before, after, changed: keys }
  }

  /** 屏蔽名单加一个 / 减一个。 */
  async editList(botId: string, list: 'blocked' | 'allowlist', op: 'add' | 'remove', id: string): Promise<{ changed: boolean; after: BotSettings }> {
    const cur = await this.get(botId)
    const has = cur[list].includes(id)
    if ((op === 'add') === has) return { changed: false, after: cur }
    const next = op === 'add' ? [...cur[list], id] : cur[list].filter(x => x !== id)
    if (next.length > MAX_LIST) throw new CollabError('BAD_INPUT', `${list} 最多 ${MAX_LIST} 个`)
    const { after } = await this.set(botId, { [list]: next })
    return { changed: true, after }
  }
}
