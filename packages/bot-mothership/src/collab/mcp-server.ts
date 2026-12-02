import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { parseArgs } from 'node:util'
import type { ParseArgsOptionsConfig } from 'node:util'
import { createCollab } from './collab.ts'
import { loadConfig } from './config.ts'
import type { CollabConfig, LoadConfigOptions } from './config.ts'
import { isMain } from './is-main.ts'
import { createMcpServer } from './mcp-tools.ts'
import { SAFE_ID } from './types.ts'

/**
 * 启动 stdio MCP 服务：node src/collab/mcp-server.ts --actor review-bot [--config 文件] [--root 目录]
 * 每个 bot 单独起一个进程，用 --actor（或环境变量 MOTHERSHIP_ACTOR）告诉服务「你是谁」，审计日志据此记录。
 * stdout 只给 MCP 协议用，日志一律写 stderr。
 * 这是不经过母舰的单机用法（身份靠启动参数声明，没有认证）；有母舰时 bot 走母舰的 HTTP MCP，身份来自令牌。
 */
export async function runMcpServer(opts: { argv?: string[]; env?: NodeJS.ProcessEnv; loadConfig?: (base: LoadConfigOptions, values: Record<string, string | undefined>) => CollabConfig; extraOptions?: ParseArgsOptionsConfig } = {}): Promise<void> {
  const env = opts.env ?? process.env
  const { values } = parseArgs({
    ...(opts.argv ? { args: opts.argv } : {}),
    options: { actor: { type: 'string' }, config: { type: 'string' }, root: { type: 'string' }, ...opts.extraOptions }
  })
  const actor = (values.actor as string | undefined) ?? env.MOTHERSHIP_ACTOR ?? 'unknown-bot'
  if (!SAFE_ID.test(actor)) throw new Error(`--actor 不合法：${actor}`)
  const base: LoadConfigOptions = { ...(values.config ? { configPath: values.config as string } : {}), env, overrides: values.root ? { root: values.root as string } : {} }
  const config = (opts.loadConfig ?? loadConfig)(base, values as Record<string, string | undefined>)
  const server = createMcpServer(createCollab(config), actor)
  await server.connect(new StdioServerTransport())
  console.error(`[mothership-collab] MCP 服务已启动：actor=bot:${actor} root=${config.root} audit=${config.auditPath}`)
}

if (isMain(import.meta.url)) {
  runMcpServer().catch(error => {
    console.error(`[mothership-collab] 启动失败：${(error as Error).message}`)
    process.exit(1)
  })
}
