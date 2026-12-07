import { mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFileSync } from '../home.ts'

/**
 * 「值班中」标记：值班会话在等消息或处理消息时，在 ccHome() 里放一个带进程号和时间的文件，
 * 后台小程序（runner）看到它就不接活，避免两边同时处理同一条消息。
 * 超过 DUTY_MARKER_TTL_MS 没刷新、或进程已经不在，都算失效。
 */

export const DUTY_MARKER_TTL_MS = 120_000
export const dutyMarkerPath = (home: string): string => join(home, 'duty.lock')

/** 文件内容（和后台小程序约定好的格式）：{"pid": 进程号, "at": "ISO 时间"}。 */
interface Marker {
  pid: number
  updatedAt: number
}

function readMarker(home: string): Marker | undefined {
  try {
    const v = JSON.parse(readFileSync(dutyMarkerPath(home), 'utf8')) as { pid?: unknown; at?: unknown } | null
    const at = typeof v?.at === 'string' ? Date.parse(v.at) : NaN
    if (!v || typeof v.pid !== 'number' || !Number.isFinite(at)) return undefined
    return { pid: v.pid, updatedAt: at }
  } catch {
    return undefined
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM' // 没权限发信号 = 进程在，只是不是我们的
  }
}

/** 现在有没有值班会话在值班（给后台小程序用）。文件没有、坏了、过期、进程不在，都是 false。 */
export function isDutyActive(home: string, now: number = Date.now()): boolean {
  const m = readMarker(home)
  if (!m) return false
  if (now - m.updatedAt > DUTY_MARKER_TTL_MS) return false
  return pidAlive(m.pid)
}

/** 写（或刷新）标记。 */
export function writeDutyMarker(home: string, now: number = Date.now()): void {
  mkdirSync(home, { recursive: true, mode: 0o700 })
  atomicWriteFileSync(dutyMarkerPath(home), JSON.stringify({ pid: process.pid, at: new Date(now).toISOString() }) + '\n')
}

/** 只删自己写的标记（别的值班会话的不动）。 */
export function clearDutyMarker(home: string): void {
  const m = readMarker(home)
  if (!m || m.pid !== process.pid) return
  try {
    unlinkSync(dutyMarkerPath(home))
  } catch {
    // 已经没了
  }
}
