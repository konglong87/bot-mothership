import { z } from 'zod'
import type { MothershipClient } from '../client.ts'
import type { Background, LocalTool } from '../extensions.ts'
import { createLog } from '../home.ts'
import { createPresence } from './presence.ts'
import { DutySession, waitForMessages } from './session.ts'

export { isDutyActive, DUTY_MARKER_TTL_MS } from './marker.ts'

/** 值班：本机工具 mothership_wait + 值班标记 + 在线（租约、健康）。详见 skills/mothership-duty。 */

const DEFAULT_MAX_SECONDS = 600
const MAX_MAX_SECONDS = 3600
const DEFAULT_POLL_SECONDS = 15

const numEnv = (name: string): number | undefined => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n : undefined
}

/** 这个代理进程的值班状态（工具和 presence 共用）。 */
export const defaultSession = new DutySession({ log: createLog('duty') })

export function createDutyTools(session: DutySession): LocalTool[] {
  return [
    {
      name: 'mothership_wait',
      description:
        '值班用：挂起等待母舰收件箱的新消息（本机每 15 秒看一次，不花模型额度）。有新消息就立刻返回摘要，之后用 inbox_pull 领取全文；到时间没有消息返回「无新消息」，请再调用一次继续值班。只在 /mothership:duty 值班会话里使用。',
      inputSchema: {
        maxSeconds: z.number().min(1).max(MAX_MAX_SECONDS).optional().describe(`最长等多少秒，默认 ${DEFAULT_MAX_SECONDS}（环境变量 MOTHERSHIP_DUTY_MAX_SECONDS 可改默认）`),
        previous: z.enum(['done', 'failed']).optional().describe('上一批消息处理得怎么样，默认 done；没处理成功就填 failed')
      },
      async handler(args: { maxSeconds?: number; previous?: 'done' | 'failed' }, ctx: { client: MothershipClient; signal: AbortSignal; progress?: (message?: string) => Promise<void> }) {
        const wanted = typeof args?.maxSeconds === 'number' && Number.isFinite(args.maxSeconds) ? args.maxSeconds : (numEnv('MOTHERSHIP_DUTY_MAX_SECONDS') ?? DEFAULT_MAX_SECONDS)
        const maxSeconds = Math.min(MAX_MAX_SECONDS, Math.max(0.05, wanted))
        const pollSeconds = numEnv('MOTHERSHIP_DUTY_POLL_SECONDS') ?? DEFAULT_POLL_SECONDS
        const text = await waitForMessages(session, ctx.client, {
          maxMs: maxSeconds * 1000,
          pollMs: Math.max(20, pollSeconds * 1000),
          signal: ctx.signal,
          ...(args?.previous ? { previous: args.previous } : {}),
          ...(ctx.progress ? { progress: ctx.progress } : {})
        })
        return { text }
      }
    }
  ]
}

export const dutyTools = (): LocalTool[] => createDutyTools(defaultSession)
export const presence: Background = createPresence({ session: defaultSession })
