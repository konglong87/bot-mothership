import type { DsBotClient } from './dsbot.ts'
import type { BindingState } from './store.ts'
import type { Log } from './types.ts'

/**
 * 旧任务会话清理。DS Bot 公开面能做的：列出 /v1/runs、取消还在跑的（POST /v1/runs/:id/cancel）。
 * **做不到**：删除已经结束的任务会话（没有 DELETE 接口，也没有保留期设置）——每次 ask/handoff 唤醒都会留下一个，只能请上游补（见 REPORT）。
 * 所以这里只做两件事：① 取消「自己起的、卡住太久」的任务（queued / running 超过 staleRunMs；等人回应的 waiting_human 不动）；
 * ② 记录有多少积压，写日志，让人知道该去 DS Bot 界面里整理。只碰插件自己起的（state.ownRuns），不碰别人通过同一个 API 令牌起的。
 */

/** needs_verification：投递中途被打断后挂起的任务，不会再自己继续，也取消不了；不再当「没结束」留在自己起的任务记录里。 */
const TERMINAL = new Set(['completed', 'failed', 'stopped', 'needs_verification'])
const OWN_KEEP = 500
const FORGET_AFTER_MS = 24 * 3600_000

export interface SweepResult {
  total: number
  ownOpen: number
  cancelled: number
  forgotten: number
}

export async function sweepRuns(o: { dsBot: DsBotClient; botId: string; state: BindingState; staleRunMs: number; now?: () => number; log?: Log }): Promise<SweepResult> {
  const now = o.now ?? Date.now
  const log = o.log ?? (() => {})
  const runs = await o.dsBot.listRuns(o.botId)
  const byId = new Map(runs.map(r => [r.runId, r]))
  const keep: BindingState['ownRuns'] = []
  const result: SweepResult = { total: runs.length, ownOpen: 0, cancelled: 0, forgotten: 0 }
  for (const own of o.state.ownRuns) {
    const age = now() - Date.parse(own.at)
    const run = byId.get(own.runId)
    if (!run) {
      if (age < FORGET_AFTER_MS) keep.push(own)
      else result.forgotten += 1
      continue
    }
    if (TERMINAL.has(run.status)) {
      result.forgotten += 1
      continue
    }
    if ((run.status === 'queued' || run.status === 'running') && age > o.staleRunMs) {
      try {
        await o.dsBot.cancelRun(run.runId)
        result.cancelled += 1
        log({ ev: 'runs.cancelled-stale', runId: run.runId, status: run.status, ageMs: age })
        continue
      } catch (error) {
        log({ ev: 'runs.cancel-failed', runId: run.runId, error: (error as Error).message })
      }
    }
    result.ownOpen += 1
    keep.push(own)
  }
  o.state.ownRuns = keep.slice(-OWN_KEEP)
  log({ ev: 'runs.sweep', ...result })
  return result
}

/** 记下自己起的任务。 */
export function rememberRun(state: BindingState, run: { runId: string }, mode: string, now: () => number = Date.now): void {
  state.ownRuns.push({ runId: run.runId, at: new Date(now()).toISOString(), mode })
  if (state.ownRuns.length > OWN_KEEP) state.ownRuns.splice(0, state.ownRuns.length - OWN_KEEP)
}
