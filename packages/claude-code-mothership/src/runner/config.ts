import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { atomicWriteFileSync, ensureHome } from '../home.ts'

/** `ccHome()/runner.json`：本机开关。默认全关（enabled=false、只读）。每次开工前重新读，改了不用重启。 */
export interface RunnerConfig {
  enabled: boolean
  /** 工作目录；没登记就不开工。 */
  cwd?: string
  /** 允许在 cwd 内改文件（默认 false）。 */
  allowWrites: boolean
}

export const runnerConfigPath = (home: string): string => join(home, 'runner.json')

export function readRunnerConfig(home: string): RunnerConfig {
  let v: Record<string, unknown> = {}
  try {
    const raw: unknown = JSON.parse(readFileSync(runnerConfigPath(home), 'utf8'))
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) v = raw as Record<string, unknown>
  } catch {
    // 没有或坏了 = 默认（关）
  }
  return { enabled: v.enabled === true, ...(typeof v.cwd === 'string' && v.cwd.trim() ? { cwd: v.cwd.trim() } : {}), allowWrites: v.allowWrites === true }
}

export function writeRunnerConfig(home: string, c: RunnerConfig): void {
  ensureHome()
  atomicWriteFileSync(runnerConfigPath(home), JSON.stringify(c, null, 2) + '\n', 0o600)
}

/** 太宽的目录不允许放开写：根目录、用户主目录、母舰自己的配置目录。 */
export function tooBroadToWrite(cwd: string, home: string): boolean {
  const p = resolve(cwd)
  return p === resolve('/') || p === resolve(homedir()) || p === resolve(home)
}

export const isDirectory = (p: string): boolean => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}
