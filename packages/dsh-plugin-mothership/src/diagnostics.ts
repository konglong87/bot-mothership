import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { homedir } from 'node:os'
import type { BrandStatus } from './panel.ts'
import { PLUGIN_VERSION } from './version.ts'
import { HttpFailure } from './types.ts'
import type { Log } from './types.ts'

/**
 * 插件诊断（1.4.0）：把插件自己运行日志里的 warn / error 事件（加一份团队名取得状态）上传到团队母舰，供管理员在后台排查
 * 「某个成员那边为什么不对」。**不含对话内容和令牌**：日志里本来只记 id、状态码、计数；上传前再过一遍（令牌样式的整行丢弃、
 * 本机用户名换成 ~、行数 / 字节 / 行长度封顶），母舰收到后还会再做一遍。
 *
 * 什么时候传：启动（连上母舰）时一次 snapshot；之后出现 warn / error 时再传，同一个 bot 最少间隔 10 分钟；管理员在后台点「拉取日志」
 * 时母舰响一声门铃，传一次 tail（最近最多 200 行，不受 10 分钟限制，但 30 秒内只理一次）。
 * 失败只记本地日志，不重试风暴（下次最早也要等间隔过完），不阻塞、不影响会话和母舰业务；母舰回 404 / 405（老母舰）= 记一次、不再传；
 * 回 enabled: false（后台全局开关关了）= 记一次、停到重启。
 */

export const DIAG_MAX_EVENTS = 200
export const DIAG_SNAPSHOT_EVENTS = 20
/** 事件加起来最多这么多字节（母舰的上限是 64 KB，这里留一点余量）。 */
export const DIAG_MAX_BYTES = 60 * 1024
export const DIAG_MAX_LINE = 1000
const MAX_VALUE = 200
const MAX_FIELDS = 14

/** 日志里这些事件名算 warn（和 index.ts 写日志时分 warn / info 用同一个规则）。 */
export const WARN = /fail|error|revoked|gave-up|exhausted|denied|wrong|unreadable|rate-limited/

export type DiagLevel = 'info' | 'warn' | 'error'
export const levelOf = (entry: Record<string, unknown>): DiagLevel => {
  const ev = String(entry.ev ?? '')
  if (!WARN.test(ev) && entry.ok !== false) return 'info'
  return /error|gave-up|exhausted/.test(ev) ? 'error' : 'warn'
}

export interface DiagEvent {
  at: string
  ev: string
  [field: string]: string | number | boolean
}
export interface DiagBody {
  pluginVersion: string
  kind: 'snapshot' | 'tail'
  binding?: string
  brand: { ok: boolean; reason?: string }
  events: DiagEvent[]
}

/** 令牌 / 密钥样式：命中就整行丢弃。要和母舰 bot-mothership/src/diagnostics.ts 里的同步（两边各有一套测试，用同一批样例）。 */
const TOKEN_PATTERNS: RegExp[] = [
  /\bBearer\s+\S{8,}/i,
  /(?<![A-Za-z0-9])(?:mst|msa|mss|msi)_[A-Za-z0-9_-]{8,}/,
  /(?<![A-Za-z0-9])dsb_(?:live|test)_[A-Za-z0-9]{6,}/,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{35}/,
  /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]+@/i,
  /(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)["']?\s*[:=]\s*["']?[^\s"',;]{4,}/i
]
export const looksLikeToken = (s: string): boolean => TOKEN_PATTERNS.some(re => re.test(s))

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 本机用户名：这台电脑的家目录、/Users/<名>、/home/<名>、C:\Users\<名> → ~。 */
export function scrub(text: string, home: string = homedir()): string {
  let out = text
  if (home.length > 1) out = out.replace(new RegExp(escapeRe(home), 'g'), '~')
  return out.replace(/\/Users\/[^/\s"']+/g, '~').replace(/\/home\/[^/\s"']+/g, '~').replace(/[A-Za-z]:\\Users\\[^\\\s"']+/g, '~')
}

const EV_RE = /^[A-Za-z0-9._:-]{1,60}$/
const KEY_RE = /^[A-Za-z0-9_]{1,30}$/
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/

/** 一行日志 → 上传格式；undefined = 这一行不上传（不合格式，或含令牌样式）。 */
export function sanitizeEvent(entry: Record<string, unknown>, home: string = homedir()): DiagEvent | undefined {
  const at = typeof entry.at === 'string' ? entry.at : undefined
  const ev = typeof entry.ev === 'string' ? entry.ev : undefined
  if (!at || !ISO_RE.test(at) || !ev || !EV_RE.test(ev) || looksLikeToken(ev)) return undefined
  const out: DiagEvent = { at, ev, level: levelOf(entry) }
  for (const [k, raw] of Object.entries(entry)) {
    if (k === 'at' || k === 'ev' || k === 'level') continue
    if (looksLikeToken(k)) return undefined
    const v = Array.isArray(raw) && raw.every(x => ['string', 'number', 'boolean'].includes(typeof x)) ? raw.join(',') : raw // 一维的数组压成一个字符串
    if (!KEY_RE.test(k) || (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean')) continue
    if (typeof v === 'number' && !Number.isFinite(v)) continue
    if (typeof v === 'string') {
      if (looksLikeToken(v)) return undefined
      out[k] = [...scrub(v, home)].slice(0, MAX_VALUE).join('')
      // 换了 ~ 以后再看一遍：拼起来的也不能像令牌
      if (looksLikeToken(out[k] as string)) return undefined
    } else out[k] = v
  }
  const keys = Object.keys(out).filter(k => k !== 'at' && k !== 'ev' && k !== 'level')
  while ((keys.length > MAX_FIELDS || JSON.stringify(out).length > DIAG_MAX_LINE) && keys.length > 0) delete out[keys.pop()!]
  return out
}

/** 一批日志 → 上传的事件：每行脱敏，最多 max 行（留最新的），总共不超过 DIAG_MAX_BYTES（丢最旧的）。 */
export function sanitizeEvents(entries: ReadonlyArray<Record<string, unknown>>, max: number = DIAG_MAX_EVENTS, home: string = homedir()): DiagEvent[] {
  const clean = entries.flatMap(e => {
    const x = sanitizeEvent(e, home)
    return x ? [x] : []
  })
  const picked = clean.slice(-max)
  let bytes = 2
  let keep = picked.length
  for (let i = picked.length - 1; i >= 0; i -= 1) {
    bytes += JSON.stringify(picked[i]).length + 1
    if (bytes > DIAG_MAX_BYTES) break
    keep = i
  }
  return picked.slice(keep)
}

const SEED_BYTES = 128 * 1024

/** 读日志文件最后一段（最多 128 KB）里的 JSON 行；读不了 = 空。 */
function readTail(file: string): Array<Record<string, unknown>> {
  let fd: number | undefined
  try {
    fd = openSync(file, 'r')
    const size = fstatSync(fd).size
    const len = Math.min(size, SEED_BYTES)
    const buf = Buffer.alloc(len)
    readSync(fd, buf, 0, len, size - len)
    const lines = buf.toString('utf8').split('\n')
    if (size > len) lines.shift() // 第一行可能被截断
    return lines.flatMap(line => {
      try {
        const v = JSON.parse(line) as unknown
        return v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { ev?: unknown }).ev === 'string' ? [v as Record<string, unknown>] : []
      } catch {
        return []
      }
    })
  } catch {
    return []
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export interface DiagSourceOptions {
  /** 插件日志文件（JSON 行）；启动时读最后一段，这样重启之后「最近的 warn / error」还在。null = 不读。 */
  logFile?: string | null
  now?: () => number
  /** 内存里留多少行（默认 400）。 */
  capacity?: number
  /** 家目录（测试用）；默认这台电脑的。 */
  home?: string
}

/**
 * 日志的「旁听者」：包住写日志的函数（tee），把每一行记在内存里；warn / error 出现时通知上传器。
 * 记录和通知都在日志调用里同步做一点点事（不碰网络、不抛错），真正的上传在后面异步做。
 */
export class DiagSource {
  /** 团队名现在取得到吗（index.ts 接上 PanelHost.brandStatus）；没接 = 正常。 */
  brand: () => Promise<BrandStatus> = async () => ({ ok: true })
  private readonly ring: Array<Record<string, unknown>> = []
  private readonly listeners = new Set<() => void>()
  private readonly now: () => number
  private readonly capacity: number
  private readonly home: string

  constructor(opts: DiagSourceOptions = {}) {
    this.now = opts.now ?? Date.now
    this.capacity = opts.capacity ?? 400
    this.home = opts.home ?? homedir()
    if (opts.logFile) this.ring.push(...readTail(opts.logFile).slice(-this.capacity))
  }

  /** 包一层：先记下，再交给原来的日志函数（原来的行为一点不变）。 */
  tee(log: Log): Log {
    return entry => {
      try {
        const rec: Record<string, unknown> = { at: new Date(this.now()).toISOString(), ...entry }
        this.ring.push(rec)
        if (this.ring.length > this.capacity) this.ring.splice(0, this.ring.length - this.capacity)
        // 上传自己的事件（diagnostics.*）不触发新的上传，免得失败 → 记日志 → 又上传
        if (levelOf(rec) !== 'info' && !String(rec.ev).startsWith('diagnostics.')) for (const l of this.listeners) l()
      } catch {
        /* 旁听出错不影响写日志 */
      }
      log(entry)
    }
  }

  /** warn / error 出现时叫一声（回调自己负责不抛、不阻塞）。返回取消订阅。 */
  onWarn(cb: () => void): () => void {
    this.listeners.add(cb)
    return () => void this.listeners.delete(cb)
  }

  /** snapshot = 最近 20 条 warn / error；tail = 最近最多 200 行（不分级）。 */
  async build(kind: 'snapshot' | 'tail', extra: { binding?: string } = {}): Promise<DiagBody> {
    const pool = kind === 'snapshot' ? this.ring.filter(e => levelOf(e) !== 'info') : this.ring
    const events = sanitizeEvents(pool.slice(-(kind === 'snapshot' ? DIAG_SNAPSHOT_EVENTS : DIAG_MAX_EVENTS) * 2), kind === 'snapshot' ? DIAG_SNAPSHOT_EVENTS : DIAG_MAX_EVENTS, this.home)
    const b = await this.brand().catch((): BrandStatus => ({ ok: false, reason: 'network' }))
    return { pluginVersion: PLUGIN_VERSION, kind, ...(extra.binding ? { binding: extra.binding } : {}), brand: { ok: b.ok, ...(b.reason ? { reason: b.reason } : {}) }, events }
  }
}

export interface UploaderDeps {
  /** 发给母舰；非 2xx 抛 HttpFailure。返回 { enabled: false } = 后台全局开关关了。 */
  send: (body: DiagBody) => Promise<{ enabled?: boolean } | undefined>
  build: (kind: 'snapshot' | 'tail') => Promise<DiagBody>
  /** 现在能传吗（在线、有令牌）。不能就先不传，攒着。 */
  canSend: () => boolean
  log: Log
  now?: () => number
  /** 同一个 bot 两次自动上传之间最少隔多久（默认 10 分钟）。 */
  minIntervalMs: number
  /** 管理员连着点「拉取日志」时，最少隔多久才理一次（默认 30 秒）。 */
  pullMinMs?: number
  /** 一次上传最多等多久（默认 30 秒）；超了当超时，不让一次卡死挡住以后的上传。 */
  timeoutMs?: number
}

export interface DiagUploader {
  /** 连上母舰：传一份 snapshot（受 10 分钟限制）。 */
  startup: () => void
  /** 日志里出现了 warn / error。 */
  notify: () => void
  /** 管理员拉取：传一份 tail（不受 10 分钟限制）。 */
  pull: () => void
  stop: () => void
  /** 测试 / 状态用。 */
  state: () => { stopped: 'unsupported' | 'disabled' | 'stopped' | undefined; dirty: boolean; lastSentAt: number | undefined }
}

const errorClass = (error: unknown): string => {
  const code = (error as { cause?: { code?: unknown }; code?: unknown } | null)?.cause?.code ?? (error as { code?: unknown } | null)?.code
  if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{2,31}$/.test(code)) return code
  const name = (error as { name?: unknown } | null)?.name
  return typeof name === 'string' && /^[A-Za-z]{2,32}$/.test(name) ? name : 'UNKNOWN'
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), ms)
    t.unref?.()
    p.then(
      v => (clearTimeout(t), resolve(v)),
      e => (clearTimeout(t), reject(e))
    )
  })

export function createDiagUploader(deps: UploaderDeps): DiagUploader {
  const now = deps.now ?? Date.now
  const pullMin = deps.pullMinMs ?? 30_000
  let stopped: 'unsupported' | 'disabled' | 'stopped' | undefined
  let dirty = false
  let inflight = false
  let lastSentAt: number | undefined
  let lastPullAt: number | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  /** 发一份；永远不抛。 */
  const transmit = async (kind: 'snapshot' | 'tail'): Promise<void> => {
    inflight = true
    try {
      const body = await deps.build(kind)
      const res = await withTimeout(deps.send(body), deps.timeoutMs ?? 30_000)
      if (res && res.enabled === false) {
        stopped = 'disabled'
        deps.log({ ev: 'diagnostics.disabled', hint: '母舰管理员关了插件诊断的全局开关：不再上传，重启插件后再试' })
        return
      }
      deps.log({ ev: 'diagnostics.uploaded', kind, events: body.events.length })
    } catch (error) {
      if (error instanceof HttpFailure && (error.status === 404 || error.status === 405)) {
        stopped = 'unsupported'
        deps.log({ ev: 'diagnostics.unsupported', hint: '母舰没有 /v1/diagnostics 接口，不再上传诊断（母舰升级后重启插件即可）' })
      } else {
        if (kind === 'snapshot') dirty = true // 下次间隔过完再试，不马上重试
        deps.log({ ev: 'diagnostics.upload-failed', kind, ...(error instanceof HttpFailure ? { http: error.status } : { error: errorClass(error) }) })
      }
    } finally {
      inflight = false
      schedule()
    }
  }

  /** dirty 就按限频传；还没到时间就定个闹钟，同一时刻只有一个。 */
  function schedule(): void {
    if (stopped || !dirty || inflight || timer) return
    if (!deps.canSend()) return
    const wait = lastSentAt === undefined ? 0 : lastSentAt + deps.minIntervalMs - now()
    if (wait <= 0) {
      dirty = false
      lastSentAt = now() // 按「试过」算：失败了也要等满间隔，不重试风暴
      void transmit('snapshot')
      return
    }
    timer = setTimeout(() => {
      timer = undefined
      schedule()
    }, wait)
    timer.unref?.()
  }

  return {
    startup: () => {
      dirty = true
      schedule()
    },
    notify: () => {
      dirty = true
      schedule()
    },
    pull: () => {
      if (stopped || inflight || !deps.canSend()) return
      if (lastPullAt !== undefined && now() - lastPullAt < pullMin) return
      lastPullAt = now()
      void transmit('tail')
    },
    stop: () => {
      stopped ??= 'stopped'
      if (timer) clearTimeout(timer)
      timer = undefined
    },
    state: () => ({ stopped, dirty, lastSentAt })
  }
}
