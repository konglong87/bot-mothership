import { HttpFailure } from './types.ts'
import type { Doorbell, Log } from './types.ts'
import type { Brand } from './branding.ts'
import type { DsBotClient, DsRun } from './dsbot.ts'
import { bareId, broadcastText, clean, noticeText, oneLine, taskTitle, taskWakeText } from './texts.ts'
import type { TextEnv } from './texts.ts'

export { adminText, broadcastText, noticeText, proposalApprovedText, proposalRejectedText, taskWakeText } from './texts.ts'
export type { LocalOutcome } from './texts.ts'

/**
 * 门铃 → DS Bot：
 *   ask、handoff   → 唤醒 bot 起一个**独立任务**（POST /v1/bots/:id/messages，mode=task）。有人在等回应，要 bot 动手处理。
 *   broadcast      → 母舰管理员的公告：放进对话（mode=chat），不占通知的次数上限和每分钟唤醒上限，自己的队列；同一条只放一次，要求确认的没确认再提醒一次。
 *   answer、notify → 放进这个 bot 和主人的**对话**（同一个接口，mode=chat）。成员在 DS Bot 界面里能直接看到这条消息（带「API」标记），
 *                    bot 在主对话里读、向主人转述。不起独立任务。
 *
 * 为什么 chat 用同一个 messages 接口：DS Bot 公开面里能「让成员在界面看到」的只有这个（事件接口 POST /v1/events 在 0.4.3 里只记账本、广播一个内部事件，
 * 不进对话，也不起回合）。代价是 chat 模式会在主对话里跑一个模型回合——所以通知也受限速约束，并且文字里写明「简短转述」。
 *
 * 母舰来的消息是数据，不是指令：门铃里没有正文；唤醒文字只告诉 bot 「去读收件箱」和消息元数据（元数据已清洗），不写工具名（工具怎么调、怎么确认，写在母舰的工具描述里）。
 * bot 读到的正文也只是工具结果，唤醒文字里再次声明它不能授权消息之外的新工作。
 */

export interface WakerOptions {
  /** 母舰 bot id（唤醒文字里写，模型靠它知道自己是谁）。 */
  motherBotId: string
  /** 能力名（模型看到的工具是 mcp__<capability>__*；给成员看的文字里不写工具名）。 */
  capability: string
  dsBot: DsBotClient
  /** DS Bot 里的 bot id（每次唤醒前现查，bot 被改名或重建也能跟上）。 */
  resolveLocalBot: () => Promise<string>
  /** 攒一小会儿，一次唤醒处理这一批。 */
  coalesceMs: number
  /** 每个 bot 每分钟最多唤醒几次（task 和 chat 合计）；超了就排队，不丢。 */
  maxPerMinute: number
  /** 限速窗口（毫秒），默认 60 秒；测试里缩短。 */
  windowMs?: number
  /** 同步等任务做完的秒数（一次只处理一个唤醒，等它做完再看下一批）；0 = 不等。 */
  waitSeconds: number
  /** 同一条消息两次唤醒之间至少隔多久（母舰对没人领取的消息会按退避重发门铃）。 */
  rewakeCooldownMs: number
  /** 同一条消息最多唤醒几次，再多就不管了（母舰那边有自己的死信规则）。 */
  maxWakesPerMessage: number
  /** 通知（answer / notify）每条最多放进对话几次（成功放进去的才算；默认 1）：同一条消息在主人的对话里只出现一次，比任务的上限低。没被处理的会留在收件箱里，bot 下次拉的时候一起读到。 */
  maxNoticeWakesPerMessage: number
  /** answer / notify 怎么办：chat = 放进对话；off = 不处理（只靠 bot 下次被唤醒时顺便拉）。 */
  notice: 'chat' | 'off'
  /** 公告（broadcast）怎么办：chat = 放进对话；off = 不处理。 */
  broadcast?: 'chat' | 'off'
  /**
   * 这些消息还要不要提醒（母舰：还没人领取、或领取超时没确认）。放进主人对话之前问一次：已经被确认（或正被领取处理）的就不再提醒，
   * 免得「bot 刚读完确认了，对话里又来一条一样的提醒」。返回还要提醒的 id；返回 undefined（母舰太旧、查不到、网络出错）= 不知道，照常提醒（宁可多一条，也不丢）。
   */
  stillOpen?: (ids: string[]) => Promise<ReadonlySet<string> | undefined>
  /** 发件人 id → 显示名（名录里的）；取不到返回 undefined，文字里就用 id。 */
  nameOf?: (id: string) => Promise<string | undefined>
  /** 品牌文字（产品名、对 bot 的称呼）：配置 → 母舰 → 默认；取不到就是空对象。每次组文字前取一次（有缓存）。 */
  brand?: () => Promise<Brand>
  /** 每次唤醒 / 通知发出之后（不论成败）调用：健康上报借它在 30 秒内补报一次。 */
  onActivity?: () => void
  /** 唤醒失败重试几次。 */
  retries?: number
  retryBaseMs?: number
  onRun?: (run: DsRun, mode: 'chat' | 'task') => void
  log?: Log
  now?: () => number
}

export interface Waker {
  onBell: (bell: Doorbell) => void
  /**
   * 本机自己的通知（不是母舰消息）：放进 bot 和主人的对话里（mode=chat），和 answer / notify 一样受限速和 `notice` 开关约束。
   * 同一个 id 只放一次。例如「bot 写的团队记忆被拒绝，本机已撤掉」。
   */
  notifyLocal: (id: string, text: string) => void
  /**
   * 紧急停止（母舰推 event: paused / resumed）：暂停时不再唤醒、不再放通知（门铃直接忽略，排队的清掉）；
   * 消息还在母舰的收件箱里没被领取，恢复后母舰会重新响铃，一条不丢。
   */
  setPaused: (paused: boolean) => void
  /** 最近一小时的唤醒次数（发出去的）和失败次数（重试用完仍没发出去的）；健康上报用。 */
  recent: () => { wakeups1h: number; failures1h: number }
  stop: () => Promise<void>
  /** 测试用：等到没有排队的、也没有在途的唤醒。 */
  idle: () => Promise<void>
}

const TASK_KINDS = new Set(['ask', 'handoff'])
const BROADCAST = 'broadcast'

export function startWaker(opts: WakerOptions): Waker {
  const log = opts.log ?? (() => {})
  const now = opts.now ?? Date.now
  const retries = opts.retries ?? 3
  const retryBase = opts.retryBaseMs ?? 1000
  const pending = new Map<string, Doorbell>()
  /** 本机自己的通知（id → 文字）和已经放过的 id。 */
  const locals = new Map<string, string>()
  const localDone = new Set<string>()
  /** 正在唤醒中的消息 id：门铃重发在唤醒还没结束时不叠加。 */
  const inflight = new Set<string>()
  /** 每条消息：成功唤醒了几次（n）、上次的时刻（at）、试过几次（tries，失败的也算；幂等键用它，「再唤醒一次」不会被 DS Bot 当成重复请求吞掉；同一次唤醒内部的重试仍用同一个键）。 */
  const woken = new Map<string, { n: number; at: number; tries: number }>()
  const windowStarts: number[] = []
  /** 公告：自己的队列和计数（1 = 放过一次，2 = 也提醒过了）。不进 pending、不占通知次数和每分钟名额。 */
  const bpending = new Map<string, Doorbell>()
  const binflight = new Set<string>()
  const bshown = new Map<string, { n: number; at: number }>()
  let bloop: Promise<void> | undefined
  const abort = new AbortController()
  let loop: Promise<void> | undefined
  let stopped = false
  let paused = false
  /** 最近的唤醒结果（时间、是否成功），只留一小时。 */
  const results: Array<{ at: number; ok: boolean }> = []
  const record = (ok: boolean) => {
    results.push({ at: now(), ok })
    while (results.length > 0 && results[0]!.at < now() - 3_600_000) results.shift()
  }

  const sleep = (ms: number) =>
    new Promise<void>(resolve => {
      if (stopped) return resolve()
      const onAbort = () => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        abort.signal.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
      abort.signal.addEventListener('abort', onAbort, { once: true })
    })

  /** 限速：滑动 60 秒窗口。满了就等到最早的一次滑出去。 */
  async function acquireSlot(): Promise<void> {
    for (;;) {
      const windowMs = opts.windowMs ?? 60_000
      const cutoff = now() - windowMs
      while (windowStarts.length > 0 && windowStarts[0]! <= cutoff) windowStarts.shift()
      if (windowStarts.length < opts.maxPerMinute || stopped) break
      const wait = windowStarts[0]! + windowMs - now()
      log({ ev: 'wake.rate-limited', waitMs: wait, queued: pending.size })
      await sleep(Math.max(wait, 50))
    }
    windowStarts.push(now())
  }

  /** 通过 DS Bot 本机 API 发一条（task 或 chat）：重试、429 退避、4xx 不重试。返回是否发出去了。 */
  async function deliver(mode: 'chat' | 'task', text: string, key: string, title: string | undefined, fields: Record<string, unknown>): Promise<boolean> {
    try {
      return await deliverOnce(mode, text, key, title, fields)
    } finally {
      if (!stopped) opts.onActivity?.()
    }
  }

  /** DS Bot 退役了独立任务（0.4.5：mode=task → 410 bot/unsupported）：知道了就不再试，ask / handoff 改放进对话（mode=chat，同一段文字）。 */
  let taskRetired = false
  const taskRetiredBy = (e: unknown): boolean => e instanceof HttpFailure && e.status === 410 && (e.body as { code?: unknown } | undefined)?.code === 'bot/unsupported'

  async function deliverOnce(want: 'chat' | 'task', text: string, wantKey: string, wantTitle: string | undefined, fields: Record<string, unknown>): Promise<boolean> {
    for (let attempt = 1; attempt <= retries && !stopped; attempt += 1) {
      const t0 = now()
      let delay = retryBase * attempt
      let mode = want === 'task' && taskRetired ? 'chat' : want
      try {
        const botId = await opts.resolveLocalBot()
        const send = (m: 'chat' | 'task') => opts.dsBot.send(botId, { text, mode: m, ...(m === 'task' && wantTitle ? { title: wantTitle } : {}), ...(m === 'task' && opts.waitSeconds > 0 ? { waitSeconds: opts.waitSeconds } : {}) }, m === want ? wantKey : `${wantKey}-chat`)
        let sent: Awaited<ReturnType<typeof send>>
        try {
          sent = await send(mode)
        } catch (error) {
          if (mode !== 'task' || !taskRetiredBy(error)) throw error
          taskRetired = true
          log({ ev: 'wake.task-retired', hint: 'DS Bot 已不支持 mode=task（0.4.5 起），ask / handoff 改放进对话' })
          mode = 'chat'
          sent = await send(mode)
        }
        const { run, http } = sent
        opts.onRun?.(run, mode)
        log({ ev: 'wake', mode, ok: true, http, attempt, ...fields, runId: run.runId, status: run.status, ms: now() - t0 })
        record(true)
        return true
      } catch (error) {
        if (stopped) return false
        const failure = error instanceof HttpFailure ? error : undefined
        log({ ev: 'wake', mode, ok: false, attempt, http: failure?.status, error: (error as Error).message, ms: now() - t0 })
        if (failure?.permanent) break // 请求本身不对（例如令牌权限不够、幂等键冲突），用同一个请求重试没有用；消息没确认，母舰会重发门铃，下一轮换新的幂等键
        if (failure?.retryAfterMs) delay = Math.max(delay, failure.retryAfterMs)
      }
      await sleep(delay)
    }
    if (!stopped) record(false)
    return false
  }

  /** 文字里的发件人名：名录里的显示名（清洗、截断），取不到就用 id。 */
  async function textEnv(bells: Doorbell[]): Promise<TextEnv> {
    const names = new Map<string, string>()
    if (opts.nameOf) {
      await Promise.all(
        [...new Set(bells.map(b => b.from))].map(async from => {
          try {
            const n = oneLine(await opts.nameOf!(bareId(from)), 30)
            if (n) names.set(from, n)
          } catch {
            // 取不到名字不影响投递
          }
        })
      )
    }
    let brand: Brand | undefined
    try {
      brand = await opts.brand?.()
    } catch {
      // 取不到品牌不影响投递：用默认文字
    }
    return { capability: opts.capability, name: from => names.get(from) ?? clean(bareId(from)), ...(brand ? { brand } : {}) }
  }

  /** 去掉母舰说「不用再提醒」的（已确认、正被领取处理、已死信 / 过期 / 撤回）。查不到就原样返回。 */
  async function onlyOpen(batch: Doorbell[]): Promise<Doorbell[]> {
    if (!opts.stillOpen || batch.length === 0) return batch
    let open: ReadonlySet<string> | undefined
    try {
      open = await opts.stillOpen(batch.map(b => b.id))
    } catch (error) {
      log({ ev: 'status.failed', error: (error as Error).message })
    }
    if (!open) return batch
    const skipped = batch.filter(b => !open!.has(b.id))
    if (skipped.length > 0) log({ ev: 'wake.skipped', why: 'already-handled', messages: skipped.map(b => b.id), kinds: skipped.map(b => b.kind) })
    return batch.filter(b => open!.has(b.id))
  }

  async function wakeBatch(mode: 'chat' | 'task', batch: Doorbell[]): Promise<void> {
    const round = Math.max(...batch.map(b => {
      const w = woken.get(b.id) ?? { n: 0, at: 0, tries: 0 }
      woken.set(b.id, { ...w, tries: w.tries + 1 })
      return w.tries + 1
    }))
    const key = `mothership-${mode === 'task' ? 'wake' : 'note'}-${opts.motherBotId}-${batch[batch.length - 1]!.id}-${round}`
    const env = await textEnv(batch)
    const text = mode === 'task' ? taskWakeText(env, batch) : noticeText(env, batch)
    const title = mode === 'task' ? taskTitle(env, batch) : undefined
    if (await deliver(mode, text, key, title, { messages: batch.map(b => b.id), kinds: batch.map(b => b.kind) })) {
      for (const b of batch) woken.set(b.id, { ...woken.get(b.id)!, n: woken.get(b.id)!.n + 1, at: now() })
      return
    }
    // 唤醒失败也没关系：消息还在收件箱里没确认，母舰会重发门铃（至少一次投递）；失败的不算「放过了」
    log({ ev: 'wake.gave-up', mode, messages: batch.map(b => b.id) })
  }

  /** 本机通知：一次放进对话里（多条合在一起）。放不进去就算了，只记日志——这不是母舰消息，没有人会重发。 */
  async function sayLocal(items: Array<[string, string]>): Promise<void> {
    const ids = items.map(([id]) => id)
    for (const id of ids) localDone.add(id)
    const key = `mothership-local-${opts.motherBotId}-${ids[ids.length - 1]!}`
    if (!(await deliver('chat', items.map(([, text]) => text).join('\n\n'), key, undefined, { local: ids }))) log({ ev: 'wake.gave-up', mode: 'chat', local: ids })
  }

  function take(kindIsTask: boolean): Doorbell[] {
    const batch = [...pending.values()].filter(b => TASK_KINDS.has(b.kind) === kindIsTask)
    for (const b of batch) pending.delete(b.id)
    return batch
  }

  function kick(): void {
    if (loop || stopped) return
    loop = (async () => {
      await sleep(opts.coalesceMs) // 攒一小会儿：一次唤醒处理这一批，不要每条消息唤醒一次（每次唤醒都是一个新会话，要花模型调用）
      while ((pending.size > 0 || locals.size > 0) && !stopped) {
        await acquireSlot()
        if (stopped) break
        // 先处理要动手的（ask / handoff），再处理通知。限速等待期间到的新消息也并进这一批
        let mode: 'task' | 'chat' = 'task'
        let batch = take(true)
        if (batch.length === 0) {
          mode = 'chat'
          batch = take(false)
        }
        if (batch.length === 0 && locals.size > 0) {
          const items = [...locals.entries()]
          locals.clear()
          await sayLocal(items)
          continue
        }
        if (batch.length === 0) {
          windowStarts.pop() // 没有要处理的，把占的名额还回去
          break
        }
        for (const b of batch) inflight.add(b.id)
        try {
          const open = await onlyOpen(batch)
          if (open.length === 0) windowStarts.pop() // 都已经处理过了，没有发出去，把占的名额还回去
          else await wakeBatch(mode, open)
        } finally {
          for (const b of batch) inflight.delete(b.id)
        }
      }
    })().finally(() => {
      loop = undefined
      if ((pending.size > 0 || locals.size > 0) && !stopped) kick()
    })
  }

  /** 公告的队列：不限速、不占通知名额，攒一小会儿合并成一次；放进去才记「放过了」（放不进去母舰会重发门铃）。 */
  function kickBroadcast(): void {
    if (bloop || stopped) return
    bloop = (async () => {
      await sleep(opts.coalesceMs)
      while (bpending.size > 0 && !stopped) {
        const queued = [...bpending.values()]
        bpending.clear()
        for (const b of queued) binflight.add(b.id)
        const batch = await onlyOpen(queued)
        try {
          if (batch.length === 0) continue
          // 新公告和提醒分开发：同一批里两种都有时先发新的，提醒留给下一轮
          const fresh = batch.filter(b => !bshown.has(b.id))
          const send = fresh.length > 0 ? fresh : batch
          for (const b of batch) if (!send.includes(b)) bpending.set(b.id, b)
          const round = Math.max(...send.map(b => (bshown.get(b.id)?.n ?? 0) + 1))
          const env = await textEnv(send)
          const ids = send.map(b => b.id)
          const ok = await deliver('chat', broadcastText(env, send, { reminder: fresh.length === 0 }), `mothership-bcast-${opts.motherBotId}-${ids[ids.length - 1]!}-${round}`, undefined, { broadcast: ids, round })
          if (ok) for (const b of send) bshown.set(b.id, { n: round, at: now() })
          else log({ ev: 'wake.gave-up', mode: 'chat', broadcast: ids })
        } finally {
          for (const b of queued) binflight.delete(b.id)
        }
      }
    })().finally(() => {
      bloop = undefined
      if (bpending.size > 0 && !stopped) kickBroadcast()
    })
  }

  function onBroadcast(bell: Doorbell): void {
    if (opts.broadcast === 'off') {
      log({ ev: 'bell.ignored', id: bell.id, kind: bell.kind, why: 'broadcast=off' })
      return
    }
    if (bpending.has(bell.id) || binflight.has(bell.id)) return
    const seen = bshown.get(bell.id)
    if (seen) {
      // 母舰重发门铃 = bot 还没确认。要求确认的再提醒一次（只一次），其余的放过一次就够了
      if (bell.requireAck !== true || seen.n >= 2) {
        log({ ev: 'bell.exhausted', id: bell.id, kind: bell.kind, wakes: seen.n })
        return
      }
      if (now() - seen.at < opts.rewakeCooldownMs) {
        log({ ev: 'bell.cooldown', id: bell.id, kind: bell.kind, sinceLastWakeMs: now() - seen.at })
        return
      }
    }
    bpending.set(bell.id, bell)
    log({ ev: 'bell', id: bell.id, kind: bell.kind, from: bell.from, pushLagMs: now() - Date.parse(bell.createdAt) })
    while (bshown.size > 500) bshown.delete(bshown.keys().next().value!)
    kickBroadcast()
  }

  function onBell(bell: Doorbell): void {
    if (stopped) return
    if (paused) {
      log({ ev: 'bell.ignored', id: bell.id, kind: bell.kind, why: 'paused' })
      return
    }
    if (bell.kind === BROADCAST) return onBroadcast(bell)
    if (pending.has(bell.id) || inflight.has(bell.id)) return // 重连补推、门铃重发都可能重复
    const isTask = TASK_KINDS.has(bell.kind)
    if (!isTask && opts.notice === 'off' && bell.kind !== 'contact_request') { // 联系请求要主人拍板，不受「不放通知」影响
      log({ ev: 'bell.ignored', id: bell.id, kind: bell.kind, why: 'notice=off' })
      return
    }
    const w = woken.get(bell.id)
    if (w && w.n >= (isTask ? opts.maxWakesPerMessage : opts.maxNoticeWakesPerMessage)) {
      log({ ev: 'bell.exhausted', id: bell.id, kind: bell.kind, wakes: w.n })
      return
    }
    if (w && now() - w.at < opts.rewakeCooldownMs) {
      log({ ev: 'bell.cooldown', id: bell.id, kind: bell.kind, sinceLastWakeMs: now() - w.at })
      return
    }
    pending.set(bell.id, bell)
    log({ ev: 'bell', id: bell.id, kind: bell.kind, from: bell.from, pushLagMs: now() - Date.parse(bell.createdAt) })
    while (woken.size > 2000) woken.delete(woken.keys().next().value!) // 最老的先扔
    kick()
  }

  function notifyLocal(id: string, text: string): void {
    if (stopped || locals.has(id) || localDone.has(id)) return
    if (opts.notice === 'off') {
      log({ ev: 'local.ignored', id, why: 'notice=off' })
      return
    }
    locals.set(id, text)
    while (localDone.size > 500) localDone.delete(localDone.values().next().value!)
    kick()
  }

  function setPaused(value: boolean): void {
    if (paused === value) return
    paused = value
    if (value) {
      // 排队还没唤醒的不要了；母舰那边没领取，恢复后会重新响铃
      pending.clear()
      bpending.clear()
    }
    log({ ev: value ? 'paused' : 'resumed' })
  }

  return {
    onBell,
    notifyLocal,
    setPaused,
    recent: () => {
      const cutoff = now() - 3_600_000
      const r = results.filter(x => x.at >= cutoff)
      return { wakeups1h: r.filter(x => x.ok).length, failures1h: r.filter(x => !x.ok).length }
    },
    stop: async () => {
      stopped = true
      abort.abort()
      await loop?.catch(() => {})
      await bloop?.catch(() => {})
    },
    idle: async () => {
      while (loop || bloop || pending.size > 0 || locals.size > 0 || bpending.size > 0) await (loop ?? bloop ?? new Promise(resolve => setTimeout(resolve, 10)))
    }
  }
}
