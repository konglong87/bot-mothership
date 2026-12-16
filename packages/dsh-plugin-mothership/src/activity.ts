/**
 * 活动上报：告诉母舰「我这个 bot 现在忙不忙」，右侧栏的成员视图据此显示转圈。只报状态，不报内容。
 *   忙（task）：DS Bot 本机 API 里这个 bot 有没结束的任务（母舰派的活、别的 API 调用方起的任务都算）。
 *   忙（private）：没有任务，但会话文件刚刚在动 = 成员正在和 bot 聊天。母舰只显示「忙（私事）」，不显示任何内容。
 * 只在状态变化时报，最多每 10 秒一次；一直忙时每 10 分钟刷新一次（母舰 30 分钟没刷新就不算忙了）。
 */

export interface ActivityReport {
  busy: boolean
  kind: 'task' | 'private'
}

export interface ActivityDeps {
  /** DS Bot 本机 API 里这个 bot 的任务（status、mode）。 */
  runs: () => Promise<Array<{ status: string; mode: string }>>
  /** 会话文件最后改动的时间（毫秒）；找不到 = undefined。 */
  sessionAt: () => number | undefined
  report: (r: ActivityReport) => Promise<void>
  now?: () => number
}

/**
 * 只有这两种算「忙」：排着队（queued）和正在跑（running）。白名单而不是「不在完成名单里就算忙」：DS Bot 的任务还有
 * waiting_human（等人回答）、needs_verification（投递中途被打断、等人确认，没人处理就永远停在那）、stopped（已停止）、idle 等状态，
 * 以前按「不在完成名单里」判断，一条停在 needs_verification 的旧任务会让 bot 在成员页一直显示「忙」。认不出的状态一律不算忙。
 */
const ACTIVE = new Set(['queued', 'running'])
export const MIN_REPORT_GAP_MS = 10_000
export const REFRESH_MS = 10 * 60_000
export const SESSION_ACTIVE_MS = 20_000

export function createActivity(deps: ActivityDeps): { tick: () => Promise<void> } {
  const now = deps.now ?? Date.now
  /** 母舰那边现在记着的状态（报成功了才改）。 */
  let reported: ActivityReport = { busy: false, kind: 'task' }
  let reportedAt = 0
  return {
    async tick() {
      let current: ActivityReport
      try {
        const runBusy = (await deps.runs()).some(r => ACTIVE.has(String(r.status).toLowerCase()))
        const at = deps.sessionAt()
        const chatting = !runBusy && at !== undefined && now() - at <= SESSION_ACTIVE_MS
        current = runBusy ? { busy: true, kind: 'task' } : chatting ? { busy: true, kind: 'private' } : { busy: false, kind: reported.kind }
      } catch {
        return // 本机 API 暂时问不到：保持原状，下次再说
      }
      const changed = current.busy !== reported.busy || (current.busy && current.kind !== reported.kind)
      const refresh = current.busy && now() - reportedAt >= REFRESH_MS
      if (!changed && !refresh) return
      if (now() - reportedAt < MIN_REPORT_GAP_MS && reportedAt !== 0) return
      try {
        await deps.report(current)
      } catch {
        return // 没报成：当作没报，下次 tick 再试
      }
      reported = current
      reportedAt = now()
    }
  }
}
