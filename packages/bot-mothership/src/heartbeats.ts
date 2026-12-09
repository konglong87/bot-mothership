import { z } from 'zod'
import { CollabError, SAFE_ID } from './collab/types.ts'

/**
 * 服务心跳（契约 7.8）：合并 / 部署 / 测试 / 审核闸门这些主机上的服务每 30 秒报一次，母舰后台「服务」页看得到。
 * 只存每个（服务, 实例）最新一条，放内存里（母舰重启后下一次心跳就补上；心跳不带任何令牌或凭据）。
 */
export const BEAT_EVERY_SEC = 30
export const STALE_AFTER_SEC = 90
/** 离线超过这么久才发 service.offline 事件（防抖）。 */
export const OFFLINE_EVENT_AFTER_SEC = 300

const SafeId = z.string().regex(SAFE_ID).max(64)
const Body = z.strictObject({
  instance: SafeId,
  role: SafeId,
  version: z.string().min(1).max(40),
  state: z.enum(['ok', 'degraded', 'draining']),
  startedAt: z.string().datetime(),
  repos: z.array(z.string().max(200)).max(50).optional(),
  note: z.string().max(200).optional(),
  stats: z.strictObject({ handled: z.number().int().min(0).optional(), failed: z.number().int().min(0).optional(), lastHandoffAt: z.string().datetime().optional() }).optional()
})
export type BeatBody = z.infer<typeof Body>

export interface BeatRow extends BeatBody {
  service: string
  lastBeatAt: string
  /** 已经发过离线事件。 */
  offlineNotified?: boolean
}

export class Heartbeats {
  private readonly rows = new Map<string, BeatRow>()
  private readonly now: () => Date

  constructor(now: () => Date) {
    this.now = now
  }

  report(service: string, raw: unknown): { ok: true; nextInSec: number; staleAfterSec: number; recovered: boolean } {
    const parsed = Body.safeParse(raw)
    if (!parsed.success) throw new CollabError('BAD_INPUT', parsed.error.issues.map(i => `${i.path.join('.') || '(根)'}：${i.message}`).join('；'))
    const key = `${service}/${parsed.data.instance}`
    const prev = this.rows.get(key)
    const recovered = !!prev?.offlineNotified
    this.rows.set(key, { ...parsed.data, service, lastBeatAt: this.now().toISOString(), ...(prev?.offlineNotified ? { offlineNotified: true } : {}) })
    return { ok: true, nextInSec: BEAT_EVERY_SEC, staleAfterSec: STALE_AFTER_SEC, recovered }
  }

  /** 所有实例；离线的排最前。 */
  list(): Array<BeatRow & { online: boolean; ageSec: number }> {
    const t = this.now().getTime()
    return [...this.rows.values()]
      .map(r => ({ ...r, ageSec: Math.round((t - Date.parse(r.lastBeatAt)) / 1000), online: (t - Date.parse(r.lastBeatAt)) / 1000 <= STALE_AFTER_SEC }))
      .sort((a, b) => Number(a.online) - Number(b.online) || a.service.localeCompare(b.service) || a.instance.localeCompare(b.instance))
  }

  /** 该发 service.offline 的实例（离线 > 5 分钟，还没发过）；该发 service.recovered 的（发过离线、又来心跳了）。调用方发完事件后标记。 */
  transitions(): { offline: BeatRow[]; recovered: BeatRow[] } {
    const t = this.now().getTime()
    const offline: BeatRow[] = []
    const recovered: BeatRow[] = []
    for (const r of this.rows.values()) {
      const age = (t - Date.parse(r.lastBeatAt)) / 1000
      if (age > OFFLINE_EVENT_AFTER_SEC && !r.offlineNotified) offline.push(r)
      else if (age <= STALE_AFTER_SEC && r.offlineNotified) recovered.push(r)
    }
    return { offline, recovered }
  }

  mark(service: string, instance: string, offlineNotified: boolean): void {
    const r = this.rows.get(`${service}/${instance}`)
    if (r) r.offlineNotified = offlineNotified
  }
}
