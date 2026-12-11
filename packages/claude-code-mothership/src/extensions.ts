import type { z } from 'zod'
import type { MothershipClient } from './client.ts'
import type { Log } from './home.ts'
import { dutyTools, presence } from './duty/index.ts'
import { memorySync, memoryTools } from './memory/index.ts'
import { teamTools } from './team.ts'

export type { Log } from './home.ts'

export interface ToolContext {
  client: MothershipClient
  signal: AbortSignal
  /** 长时间挂起的工具（如等消息）定期调一下：向 Claude Code 发 MCP 进度通知，重置它的「久无响应」计时。调用方没带进度令牌时什么也不做。 */
  progress?: (message?: string) => Promise<void>
}

/** 本地工具：只在 MCP 代理里存在，不经过母舰。 */
export interface LocalTool {
  name: string
  description: string
  inputSchema: z.ZodRawShape
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handler(args: any, ctx: ToolContext): Promise<{ text: string }>
}

/** 后台任务：代理启动时 start，退出时 stop。 */
export interface Background {
  start(ctx: { client: MothershipClient; log: Log }): { stop(): Promise<void> }
}

/** 代理要挂上的全部本地工具和后台任务（各模块自己在 duty/、memory/ 里导出）。 */
export const localTools = (): LocalTool[] => [...dutyTools(), ...memoryTools(), ...teamTools()]
export const backgrounds = (): Background[] => [presence, memorySync]
