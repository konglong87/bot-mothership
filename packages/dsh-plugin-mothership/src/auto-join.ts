import type { AutoJoinOutcome, Connector } from './connect.ts'
import type { Log } from './types.ts'

/**
 * 新 bot 自动接入的定时器：每 60 秒让 connector.autoJoin() 看一眼（DS Bot 里有没有还没接入的新 bot），
 * 有就替同一个人自动申请加入。逻辑都在 connect.ts 的 autoJoin()，这里只管「隔多久、别重叠、出错别崩」。
 */
export function startAutoJoin(o: { connector: Pick<Connector, 'autoJoin'>; log: Log; intervalMs?: number }): { stop: () => void; tick: () => Promise<AutoJoinOutcome | undefined> } {
  let busy = false
  let stopped = false
  const tick = async (): Promise<AutoJoinOutcome | undefined> => {
    if (busy || stopped) return undefined
    busy = true
    try {
      return await o.connector.autoJoin()
    } catch (error) {
      o.log({ ev: 'auto-join.error', error: (error as Error).message })
      return undefined
    } finally {
      busy = false
    }
  }
  const timer = setInterval(() => void tick(), o.intervalMs ?? 60_000)
  timer.unref?.()
  return {
    tick,
    stop: () => {
      stopped = true
      clearInterval(timer)
    }
  }
}
