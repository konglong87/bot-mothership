import { z } from 'zod'
import type { MothershipClient } from '../client.ts'
import { HttpFailure, RevokedError } from '../client.ts'
import type { Background, LocalTool } from '../extensions.ts'
import { createLog, withFileLock } from '../home.ts'
import type { Log } from '../home.ts'
import { backupOnce } from './backup.ts'
import { defaultMemoryConfig } from './config.ts'
import type { MemoryConfig } from './config.ts'
import { proposeTeamMemoryText } from './propose.ts'
import { pullTeamMemory, refreshProposals } from './team.ts'

export { teamMemoryIndex } from './team.ts'
export { claudeCodeSources, codexSources, defaultMemoryConfig } from './config.ts'
export type { BackupSource, MemoryConfig } from './config.ts'
export { registerMemoryCommands, runMemoryCommand } from './cli.ts'

/** 一轮同步：团队记忆拉取 → 提议结果 → 个人记忆备份（开着才做）。各步互不拖累，出错只记日志。 */
export async function syncOnce(o: { client: MothershipClient; config: MemoryConfig; log: Log }): Promise<void> {
  const step = async (name: string, fn: () => Promise<unknown>): Promise<void> => {
    try {
      await fn()
    } catch (error) {
      const status = error instanceof HttpFailure ? error.status : undefined
      o.log({ ev: 'memory.sync.error', step: name, ...(status ? { status } : {}), error: error instanceof Error ? error.message : String(error), ...(error instanceof RevokedError ? { revoked: true } : {}) })
    }
  }
  try {
    // 几个会话各有一个代理进程：同一时间只让一个做这一轮，其余跳过（下一轮再来）
    await withFileLock('memory-sync', async () => {
      await step('team-pull', () => pullTeamMemory({ client: o.client, config: o.config, log: o.log }))
      await step('proposals', () => refreshProposals({ client: o.client, config: o.config, log: o.log }))
      await step('backup', () => backupOnce({ client: o.client, config: o.config, log: o.log }))
    }, { waitMs: 300, staleMs: 120_000 })
  } catch (error) {
    o.log({ ev: 'memory.sync.skipped', error: error instanceof Error ? error.message : String(error) })
  }
}

/** 做出记忆模块的两个部件。Claude Code 用下面的默认导出；Codex 包用自己的配置调这个。 */
export function createMemory(config: MemoryConfig = defaultMemoryConfig()): { tools: () => LocalTool[]; sync: Background } {
  const tools = (): LocalTool[] => [
    {
      name: 'team_memory_propose_local',
      description: '把一条值得全队共享的规则、约定或经验提议成团队记忆（先在本机查有没有重复，再提交给母舰；你提议的会进「待批准」，由管理员决定）。只提议团队通用的内容；个人隐私、客户信息、密钥一律不要提。',
      inputSchema: {
        text: z.string().describe('要共享的内容，一两句话，最多 500 字'),
        topic: z.string().optional().describe('主题（可选，最多 60 字）'),
        scope: z
          .object({ repos: z.array(z.string()).max(10).optional(), tags: z.array(z.string()).max(10).optional(), roles: z.array(z.string()).max(10).optional() })
          .optional()
          .describe('适用范围（可选）：repos 仓库名（group/repo）、tags 仓库的「端」标签（backend / web / app / client…）、roles 角色 key；同类取「或」，类之间取「并且」。只和某个仓库 / 某一端 / 某个角色有关的经验要写上；不写 = 你正在做某个仓库的活就默认那个仓库，否则全队')
      },
      async handler(args: { text: string; topic?: string; scope?: { repos?: string[]; tags?: string[]; roles?: string[] } }, ctx) {
        const r = await proposeTeamMemoryText({ client: ctx.client, config, text: args.text, topic: args.topic, scope: args.scope, source: 'bot', log: createLog('memory') })
        return { text: r.message }
      }
    }
  ]
  const sync: Background = {
    start({ client, log }) {
      let stopped = false
      let running: Promise<void> = Promise.resolve()
      const round = (): void => {
        if (stopped) return
        running = syncOnce({ client, config, log })
      }
      const first = setTimeout(round, 50)
      const timer = setInterval(round, config.syncIntervalMs)
      first.unref()
      timer.unref()
      return {
        stop: async () => {
          stopped = true
          clearTimeout(first)
          clearInterval(timer)
          await running
        }
      }
    }
  }
  return { tools, sync }
}

const defaults = createMemory()
export const memoryTools = (): LocalTool[] => defaults.tools()
export const memorySync: Background = defaults.sync
