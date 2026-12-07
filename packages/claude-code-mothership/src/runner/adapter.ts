import type { Log } from '../home.ts'

/**
 * 后台小程序的适配器接口（方案 9.7）。核心（index.ts）管收消息、排队、互斥、超时、上报；
 * 适配器只管「怎么叫醒一个 AI 干一次活」：Claude 用命令行 `claude -p`，Codex 用桌面端自带的 `codex app-server`。
 */
export type { Log } from '../home.ts'

export interface RunTask {
  /** 固定提示词（不含任何消息正文：消息由模型自己用母舰工具领取）。 */
  prompt: string
  /** 工作目录（成员在 runner.json 里登记的项目目录）。 */
  cwd: string
  /** 续接上一次的会话；没有 = 新开。 */
  resumeId?: string
  timeoutMs: number
  /** 默认 false：只读。true = 允许在 cwd 内改文件。适配器绝不能因为它放开命令执行或跳过审批。 */
  allowWrites: boolean
  /** 超时或停止时被 abort：适配器要尽快结束子进程 / 会话。 */
  signal: AbortSignal
  log: Log
}

export interface RunResult {
  status: 'done' | 'failed' | 'timeout' | 'waiting_approval'
  /** 下次续接用。 */
  sessionId?: string
  /** 一句话结果（会上报母舰看板和本机通知，别放大段正文）。 */
  summary?: string
}

export interface RunnerAdapter {
  kind: 'claude-code' | 'codex'
  /** 例如「claude 命令行没登录」「找不到 codex」。 */
  available(): Promise<{ ok: boolean; reason?: string }>
  run(task: RunTask): Promise<RunResult>
}

export { startRunner } from './index.ts'
