import { readFileSync, unlinkSync } from 'node:fs'
import { identity } from './identity.ts'
import { join } from 'node:path'
import { atomicWriteFileSync } from './home.ts'
import { PLUGIN_VERSION } from './version.ts'

/**
 * 健康上报的内容：MCP 代理（presence）和后台小程序（runner）共用同一份，谁上报都一样，母舰上不会来回跳。
 * 后台小程序把自己的状态写在 ccHome()/runner-status.json（每次上报前刷新），代理读它拼进上报。
 * 母舰目前只存 plugin / binding / wakeups1h / failures1h / capability / capabilityNote，
 * clientKind、version、onDuty、runner 作为附加字段一起发（母舰忽略不认识的字段），状态摘要放在 capabilityNote 里让后台看得见。
 */

export const RUNNER_STATUS_TTL_MS = 3 * 60_000

export interface RunnerStatus {
  pid: number
  at: string
  kind: string
  /** idle 空闲 / working 处理中 / disabled 本机开关关着 / held:<原因> 被挡住（值班中、没登记目录、适配器不可用……） */
  state: string
  wakes1h: number
  failures1h: number
}

export const runnerStatusPath = (home: string): string => join(home, 'runner-status.json')

export function writeRunnerStatus(home: string, s: RunnerStatus): void {
  atomicWriteFileSync(runnerStatusPath(home), JSON.stringify(s) + '\n')
}

export function clearRunnerStatus(home: string): void {
  try {
    const s = JSON.parse(readFileSync(runnerStatusPath(home), 'utf8')) as { pid?: unknown }
    if (s.pid === process.pid) unlinkSync(runnerStatusPath(home))
  } catch {
    // 没有或不是自己的
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** 后台小程序现在在不在、什么状态；文件没有、坏了、过期、进程不在 = null。 */
export function readRunnerStatus(home: string, now: number = Date.now()): RunnerStatus | null {
  try {
    const s = JSON.parse(readFileSync(runnerStatusPath(home), 'utf8')) as Partial<RunnerStatus> | null
    const at = typeof s?.at === 'string' ? Date.parse(s.at) : NaN
    if (!s || typeof s.pid !== 'number' || !Number.isFinite(at) || now - at > RUNNER_STATUS_TTL_MS || !alive(s.pid)) return null
    return { pid: s.pid, at: s.at!, kind: String(s.kind ?? 'claude-code'), state: String(s.state ?? 'idle'), wakes1h: Number(s.wakes1h) || 0, failures1h: Number(s.failures1h) || 0 }
  } catch {
    return null
  }
}

const STATE_TEXT: Record<string, string> = { idle: '空闲', working: '处理中', disabled: '本机开关关着' }
const clip = (s: string, n: number): string => [...s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()].slice(0, n).join('')

export function healthReport(home: string, onDuty: boolean, now: number = Date.now(), clientKind: string = identity().kind): Record<string, unknown> {
  const r = readRunnerStatus(home, now)
  const runnerText = r ? `后台接活：${r.state.startsWith('held:') ? `暂停（${r.state.slice(5)}）` : (STATE_TEXT[r.state] ?? r.state)}` : '后台接活：未运行'
  return {
    clientKind,
    version: PLUGIN_VERSION,
    onDuty,
    runner: r ? { kind: r.kind, state: r.state } : null,
    wakeups1h: r?.wakes1h ?? 0,
    failures1h: r?.failures1h ?? 0,
    capability: 'ready',
    capabilityNote: clip([onDuty ? '值班中' : '没在值班', runnerText].join('；'), 120)
  }
}
