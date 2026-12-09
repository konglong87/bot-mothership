import { ApiError } from './client.ts'
import type { ServiceClient } from './client.ts'
import type { Log } from './log.ts'
import { oneLine } from './types.ts'

/** 母舰 0.7.0 契约 7.8：每个服务实例每 30 秒报一次心跳；母舰只存最新一条，离线 90 秒内没心跳就判。心跳不带任何令牌 / 凭据。 */
export interface HeartbeatBody {
  instance: string
  role: string
  version: string
  state: 'ok' | 'degraded' | 'draining'
  startedAt: string
  repos?: string[]
  note?: string
  stats?: { handled: number; failed: number; lastHandoffAt?: string }
}

export interface HeartbeatStats {
  handled: number
  failed: number
  lastHandoffAt?: string
  /** 连续失败的交接数（成功一次清零）；框架用它判 degraded。 */
  consecutiveFailures: number
}

export interface HeartbeatOptions {
  client: ServiceClient
  role: string
  instance: string
  version: string
  repos?: string[]
  log: Log
  stats: () => HeartbeatStats
  /** 额外的状态说明（例如 Flow 令牌即将过期）；返回 undefined = 没有。 */
  note?: () => string | undefined
  now?: () => Date
  /** 母舰没回 nextInSec 时的间隔（默认 30 秒）。 */
  intervalMs?: number
  /** 母舰是旧版（404）时的重试间隔（默认 5 分钟）。 */
  unsupportedRetryMs?: number
}

const DEGRADED_AFTER = 3

/**
 * 心跳：失败只记一行日志（首次失败和恢复各一次），**绝不影响 bot 干活**；母舰是 0.6.6（404）就静默、每 5 分钟再试。
 * stop() 会再报一次 state=draining，让后台知道是正常停（不是掉线）。
 */
export function createHeartbeat(o: HeartbeatOptions): { start(): void; stop(): Promise<void>; beat(state?: HeartbeatBody['state']): Promise<void> } {
  const now = o.now ?? ((): Date => new Date())
  const startedAt = now().toISOString()
  let timer: NodeJS.Timeout | undefined
  let stopped = false
  let nextMs = o.intervalMs ?? 30_000
  let failing = false
  let unsupported = false

  function body(state?: HeartbeatBody['state']): HeartbeatBody {
    const s = o.stats()
    const note = o.note?.()
    const degraded = s.consecutiveFailures >= DEGRADED_AFTER
    return {
      instance: o.instance,
      role: o.role,
      version: o.version,
      state: state ?? (degraded ? 'degraded' : 'ok'),
      startedAt,
      ...(o.repos?.length ? { repos: o.repos } : {}),
      ...(note ? { note: oneLine(note, 200) } : degraded ? { note: `连续 ${s.consecutiveFailures} 次交接失败` } : {}),
      stats: { handled: s.handled, failed: s.failed, ...(s.lastHandoffAt ? { lastHandoffAt: s.lastHandoffAt } : {}) }
    }
  }

  async function beat(state?: HeartbeatBody['state']): Promise<void> {
    try {
      const r = await o.client.heartbeat(body(state))
      if (failing || unsupported) o.log({ ev: 'heartbeat.ok', recovered: true })
      failing = false
      unsupported = false
      if (r.nextInSec && r.nextInSec >= 5 && r.nextInSec <= 300) nextMs = r.nextInSec * 1000
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        if (!unsupported) o.log({ ev: 'heartbeat.unsupported', note: '母舰没有心跳接口（旧版），先不报' })
        unsupported = true
        return
      }
      if (!failing) o.log({ ev: 'heartbeat.failed', error: oneLine(o.client.scrub((error as Error).message), 160) })
      failing = true
    }
  }

  function schedule(): void {
    if (stopped) return
    timer = setTimeout(
      () => {
        void beat().finally(schedule)
      },
      unsupported ? (o.unsupportedRetryMs ?? 5 * 60_000) : nextMs
    )
    timer.unref?.()
  }

  return {
    start() {
      stopped = false
      void beat().finally(schedule)
    },
    async stop() {
      stopped = true
      clearTimeout(timer)
      if (!unsupported) await beat('draining')
    },
    beat
  }
}
