import { ApiError } from './client.ts'
import type { ServiceClient } from './client.ts'
import type { Log } from './log.ts'
import type { HeartbeatStats } from './heartbeat.ts'
import { oneLine } from './types.ts'
import type { ArtifactOut, Handoff } from './types.ts'

/** 一个角色（merge / deploy / test）要实现的东西。框架负责领、认领、超时、交产物、推进交接。 */
export interface RoleHandler {
  role: string
  /** 做事并返回要交的产物。业务上的「不行」（冲突、测试不过）也是正常产物；只有程序出错才抛。 */
  handle(ctx: HandoffContext): Promise<ArtifactOut>
  /** 程序出错或超时时，如实交一份说明原因的产物（merge→blocked、deploy→failed、test→human）。返回 undefined = 没法交。 */
  failureArtifact?(ctx: HandoffContext, reason: string, kind: 'timeout' | 'error'): Promise<ArtifactOut | undefined>
}

export interface HandoffContext {
  handoff: Handoff
  client: ServiceClient
  /** 超时或停止时触发；handler 应当尽快收手（不收手也会被框架撇下）。 */
  signal: AbortSignal
  log: Log
}

export interface BotTuning {
  /** 没有门铃时看待办的间隔（默认 15 秒，方案 9.4）。 */
  pollMs: number
  /** 单个交接的超时（默认 10 分钟）。 */
  timeoutMs: number
  /**
   * 交产物 / 推进交接遇到「母舰不可达」（连不上、超时、5xx、408、429）时指数退避重试：第一次等 retryMs，之后翻倍，单次最多等 retryMaxMs，
   * 总共最多重试 retryBudgetMs（默认 5 分钟，母舰重启、短暂断网都能熬过去）；4xx（母舰明确拒绝）不重试。
   */
  retryMs: number
  retryMaxMs: number
  retryBudgetMs: number
  /** 门铃断线后的重连等待。 */
  bellRetryMs: number
}

export const DEFAULT_TUNING: BotTuning = { pollMs: 15_000, timeoutMs: 10 * 60_000, retryMs: 1000, retryMaxMs: 30_000, retryBudgetMs: 5 * 60_000, bellRetryMs: 5000 }

export type TickResult = 'idle' | 'handled' | 'busy' | 'error'

export interface BotOptions {
  client: ServiceClient
  handler: RoleHandler
  log: Log
  tuning?: Partial<BotTuning>
  /** 用门铃（SSE）加快响应；断了照样 15 秒轮询。 */
  push?: boolean
}

class TimeoutError extends Error {}

/**
 * 服务 bot 运行框架：同时只做 1 个交接。
 * 领（routed）→ claim → handler 做事（带超时）→ 交产物（内联 JSON）→ transition。
 * 业务结论一律走产物，交接推进到 done；程序出错 / 超时则尽量交一份如实说明的失败产物，交接推进到 failed，原因写进 reason。
 */
export function createBot(opts: BotOptions): { tick(): Promise<TickResult>; start(): void; stop(): Promise<void>; stats(): HeartbeatStats } {
  const { client, handler, log } = opts
  const t: BotTuning = { ...DEFAULT_TUNING, ...opts.tuning }
  const stopCtl = new AbortController()
  let busy = false
  let loop: Promise<void> | undefined
  let wake: (() => void) | undefined
  const finished = new Set<string>()
  const stats: HeartbeatStats = { handled: 0, failed: 0, consecutiveFailures: 0 }

  const sleep = (ms: number): Promise<void> =>
    new Promise(resolve => {
      const done = (): void => {
        clearTimeout(timer)
        wake = undefined
        stopCtl.signal.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      wake = done
      if (stopCtl.signal.aborted) done()
      else stopCtl.signal.addEventListener('abort', done, { once: true })
    })

  /** 等 ms 毫秒；bot 要停了就提前醒（返回 false）。 */
  const pause = (ms: number): Promise<boolean> =>
    new Promise(resolve => {
      const done = (ok: boolean): void => {
        clearTimeout(timer)
        stopCtl.signal.removeEventListener('abort', onAbort)
        resolve(ok)
      }
      const onAbort = (): void => done(false)
      const timer = setTimeout(() => done(true), ms)
      if (stopCtl.signal.aborted) done(false)
      else stopCtl.signal.addEventListener('abort', onAbort, { once: true })
    })

  async function withRetry<T>(what: string, fn: () => Promise<T>): Promise<T> {
    const started = Date.now()
    let wait = t.retryMs
    for (let i = 1; ; i++) {
      try {
        return await fn()
      } catch (error) {
        // 4xx（除超时 / 限流）是母舰明确拒绝，重试没用；其余（连不上、超时、5xx）等母舰回来
        const fatal = error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429
        const delay = Math.min(wait, t.retryMaxMs)
        if (fatal || stopCtl.signal.aborted || Date.now() - started + delay > t.retryBudgetMs) throw error
        log({ ev: 'retry', what, attempt: i, waitMs: delay, error: oneLine((error as Error).message, 200) })
        if (!(await pause(delay))) throw error
        wait *= 2
      }
    }
  }

  async function process(handoff: Handoff): Promise<void> {
    const ac = new AbortController()
    const onStop = (): void => ac.abort()
    stopCtl.signal.addEventListener('abort', onStop, { once: true })
    const ctx: HandoffContext = { handoff, client, signal: ac.signal, log }
    let timer: NodeJS.Timeout | undefined
    log({ ev: 'handoff.start', id: handoff.id, workItem: handoff.workItem, role: handler.role })

    let out: ArtifactOut | undefined
    let failure: { reason: string; kind: 'timeout' | 'error' } | undefined
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          ac.abort()
          reject(new TimeoutError(`超时（${Math.round(t.timeoutMs / 1000)} 秒）`))
        }, t.timeoutMs)
      })
      const work = handler.handle(ctx)
      work.catch(() => {}) // 被撇下的任务之后再出错，不要变成未处理的拒绝
      out = await Promise.race([work, timeout])
    } catch (error) {
      const stopped = stopCtl.signal.aborted
      failure = error instanceof TimeoutError ? { reason: error.message, kind: 'timeout' } : { reason: stopped ? 'bot 已停止，任务中断' : oneLine(client.scrub((error as Error).message || String(error)), 180), kind: 'error' }
      log({ ev: 'handoff.failed', id: handoff.id, kind: failure.kind, reason: failure.reason })
    } finally {
      clearTimeout(timer)
      stopCtl.signal.removeEventListener('abort', onStop)
    }

    if (failure && handler.failureArtifact) {
      try {
        out = await handler.failureArtifact({ ...ctx, signal: new AbortController().signal }, failure.reason, failure.kind)
      } catch (error) {
        log({ ev: 'failure-artifact.error', id: handoff.id, error: oneLine((error as Error).message, 200) })
      }
    }

    const refs: string[] = []
    if (out) {
      try {
        const o = out
        const ref = await withRetry('artifact', () => client.putArtifact({ project: handoff.project, workItem: handoff.workItem, type: o.type, content: o.content, round: handoff.round, ref: o.ref }))
        refs.push(ref)
        log({ ev: 'artifact.put', id: handoff.id, type: out.type, ref })
      } catch (error) {
        const reason = `交产物失败：${oneLine((error as Error).message, 150)}`
        log({ ev: 'artifact.failed', id: handoff.id, error: reason })
        failure = { reason, kind: 'error' }
      }
    } else if (!failure) {
      failure = { reason: 'handler 没有返回产物', kind: 'error' }
    }

    const to = failure ? 'failed' : 'done'
    stats.handled++
    stats.lastHandoffAt = new Date().toISOString()
    if (failure) {
      stats.failed++
      stats.consecutiveFailures++
    } else stats.consecutiveFailures = 0
    const reason = failure ? failure.reason : `${handler.role} 完成`
    try {
      await withRetry('transition', () => client.transition(handoff.id, to, reason, refs))
      log({ ev: 'handoff.end', id: handoff.id, to, refs })
    } catch (error) {
      log({ ev: 'transition.failed', id: handoff.id, to, error: oneLine((error as Error).message, 200) })
    }
  }

  async function tick(): Promise<TickResult> {
    if (busy) return 'busy'
    busy = true
    try {
      let list: Handoff[]
      try {
        list = await client.listHandoffs(handler.role)
      } catch (error) {
        log({ ev: 'poll.error', error: oneLine((error as Error).message, 200) })
        return 'error'
      }
      for (const h of list) {
        if (finished.has(h.id)) continue
        let claimed: Handoff | undefined
        try {
          claimed = await client.claim(h.id)
        } catch (error) {
          log({ ev: 'claim.error', id: h.id, error: oneLine((error as Error).message, 200) })
          return 'error'
        }
        if (!claimed) {
          log({ ev: 'claim.lost', id: h.id })
          continue
        }
        finished.add(h.id)
        if (finished.size > 1000) finished.delete(finished.values().next().value!)
        // 认领接口只回确认；用列表里的完整交接（带上认领返回里更新的字段）
        await process({ ...h, ...claimed })
        return 'handled'
      }
      return 'idle'
    } finally {
      busy = false
    }
  }

  async function bellLoop(): Promise<void> {
    while (!stopCtl.signal.aborted) {
      try {
        for await (const _ of client.bell(handler.role, stopCtl.signal)) wake?.()
      } catch (error) {
        if (stopCtl.signal.aborted) return
        log({ ev: 'bell.error', error: oneLine((error as Error).message, 200) })
      }
      if (stopCtl.signal.aborted) return
      await new Promise(r => setTimeout(r, t.bellRetryMs))
    }
  }

  async function run(): Promise<void> {
    while (!stopCtl.signal.aborted) {
      const r = await tick()
      if (r === 'handled') continue
      await sleep(t.pollMs)
    }
  }

  return {
    tick,
    stats: () => ({ ...stats }),
    start() {
      if (loop) return
      log({ ev: 'bot.start', role: handler.role, pollMs: t.pollMs, push: Boolean(opts.push) })
      loop = Promise.all([run(), opts.push ? bellLoop() : Promise.resolve()]).then(() => undefined)
    },
    async stop() {
      stopCtl.abort()
      await loop
      log({ ev: 'bot.stop' })
    }
  }
}
