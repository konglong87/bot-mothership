import { appendFileSync, chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 本机文件的位置和读写工具：凭据、各模块的游标（state.json）、日志。令牌只存在 credentials.json。 */

export type Log = (entry: Record<string, unknown>) => void

/** `MOTHERSHIP_CC_HOME`，否则 `~/.config/mothership-cc/`。 */
export function ccHome(): string {
  const env = process.env.MOTHERSHIP_CC_HOME
  return env && env.trim() ? env : join(homedir(), '.config', 'mothership-cc')
}

/** 目录不存在就建（0700）。 */
export function ensureHome(): string {
  const dir = ccHome()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    chmodSync(dir, 0o700)
  } catch {
    // 不是自己建的目录（或系统不支持）：不强求
  }
  return dir
}

export const credentialsPath = (): string => join(ccHome(), 'credentials.json')
export const statePath = (): string => join(ccHome(), 'state.json')
export const logsDir = (): string => join(ccHome(), 'logs')

/** 先写临时文件再改名：读的人要么看到旧的、要么看到新的，不会看到写了一半的。 */
export function atomicWriteFileSync(path: string, data: string, mode = 0o600): void {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, data, { mode })
  try {
    renameSync(tmp, path)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {
      // 临时文件已经没了
    }
    throw error
  }
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/**
 * 跨进程的文件锁（open 'wx'）：多个 Claude Code 会话各有一个代理进程，都会读改写 state.json。
 * 锁文件超过 `staleMs` 没动就当作持有者已经死了，直接抢。拿不到锁（`waitMs` 内）抛错，调用方决定要不要忽略。
 */
export async function withFileLock<T>(name: string, fn: () => Promise<T> | T, o: { waitMs?: number; staleMs?: number } = {}): Promise<T> {
  const waitMs = o.waitMs ?? 3000
  const staleMs = o.staleMs ?? 10_000
  ensureHome()
  const lock = join(ccHome(), `${name}.lock`)
  const t0 = Date.now()
  for (;;) {
    try {
      const fd = openSync(lock, 'wx', 0o600)
      closeSync(fd)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      try {
        if (Date.now() - statSync(lock).mtimeMs > staleMs) {
          unlinkSync(lock)
          continue
        }
      } catch {
        continue // 刚好被别人释放了
      }
      if (Date.now() - t0 > waitMs) throw new Error(`拿不到文件锁 ${name}（${waitMs} ms）`)
      await sleep(15 + Math.floor(Math.random() * 20))
    }
  }
  try {
    return await fn()
  } finally {
    try {
      unlinkSync(lock)
    } catch {
      // 已经被当作过期抢走了
    }
  }
}

function readStateFile(): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(readFileSync(statePath(), 'utf8'))
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** 读某个模块的游标（键：hook / duty / memory）。文件不存在或坏了 = undefined。 */
export function readStateKey<T = unknown>(key: string): T | undefined {
  return readStateFile()[key] as T | undefined
}

/** 读改写某个模块自己的键（加锁，别的键原样保留）。返回写进去的值。 */
export async function updateStateKey<T>(key: string, fn: (current: T | undefined) => T): Promise<T> {
  return withFileLock('state', () => {
    ensureHome()
    const all = readStateFile()
    const next = fn(all[key] as T | undefined)
    atomicWriteFileSync(statePath(), JSON.stringify({ ...all, [key]: next }, null, 2) + '\n')
    return next
  })
}

/** 日志里绝不出现的字段名：令牌、请求头、消息正文。 */
const FORBIDDEN_LOG_KEYS = /^(token|authorization|password|secret|body|text|preview|content|message|prompt)$/i

function scrub(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[深]'
  if (Array.isArray(value)) return value.slice(0, 20).map(v => scrub(v, depth + 1))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, FORBIDDEN_LOG_KEYS.test(k) ? '[不记录]' : scrub(v, depth + 1)]))
  }
  if (typeof value === 'string') return value.length > 300 ? `${value.slice(0, 300)}…` : value
  return value
}

/** 按天滚动的 JSON 行日志（`logs/YYYY-MM-DD.log`）。写失败一律吞掉：日志不能拖垮 MCP 或 hook。 */
export function createLog(module: string, now: () => Date = () => new Date()): Log {
  return entry => {
    try {
      const at = now()
      const dir = logsDir()
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      appendFileSync(join(dir, `${at.toISOString().slice(0, 10)}.log`), `${JSON.stringify({ at: at.toISOString(), module, ...(scrub(entry) as object) })}\n`, { mode: 0o600 })
    } catch {
      // 吞掉
    }
  }
}
