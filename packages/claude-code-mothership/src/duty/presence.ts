import { RevokedError } from '../client.ts'
import { healthReport } from '../health.ts'
import { ccHome } from '../home.ts'
import type { Background } from '../extensions.ts'
import type { DutySession } from './session.ts'

/** 在线：占租约 / 续租、每分钟健康上报（带「是否在值班」）。拿不到租约、上报失败都不报错，只记日志。 */

export interface PresenceOptions {
  session: DutySession
  /** 租约续租间隔，默认 15 秒（母舰租约 45 秒过期）。 */
  leaseMs?: number
  /** 健康上报间隔，默认 60 秒。 */
  healthMs?: number
}

export function createPresence(o: PresenceOptions): Background {
  const { session } = o
  return {
    start({ client, log }) {
      let held = false
      let stopped = false
      let loggedHeld = false
      let dead = false // 令牌被拒：不再打扰母舰
      const timers: NodeJS.Timeout[] = []

      const guard = async (what: string, fn: () => Promise<void>) => {
        if (stopped || dead) return
        try {
          await fn()
        } catch (error) {
          if (error instanceof RevokedError) {
            dead = true
            log({ ev: 'presence.revoked', what })
          } else log({ ev: `presence.${what}.failed`, error: (error as Error).message })
        }
      }

      const lease = () =>
        guard('lease', async () => {
          const r = await client.lease(held ? 'renew' : 'acquire')
          if (r.ok && !held) log({ ev: 'lease.acquired' })
          if (!r.ok && held) log({ ev: 'lease.lost' })
          if (!r.ok && !held && !loggedHeld) log({ ev: 'lease.held-by-other' })
          loggedHeld = !r.ok
          held = r.ok
        })

      const health = () => guard('health', () => client.health(healthReport(ccHome(), session.onDuty)))

      void lease()
      void health()
      timers.push(setInterval(() => void lease(), o.leaseMs ?? 15_000), setInterval(() => void health(), o.healthMs ?? 60_000))
      for (const t of timers) t.unref()

      return {
        async stop() {
          stopped = true
          for (const t of timers) clearInterval(t)
          session.end()
          if (held && !dead) {
            try {
              await client.lease('release')
            } catch {
              // 租约自己会过期
            }
          }
        }
      }
    }
  }
}
