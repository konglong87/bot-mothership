import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { MothershipClient } from 'claude-code-mothership/src/client.ts'
import { readCredentials, writeCredentials } from 'claude-code-mothership/src/credentials.ts'
import { dutyTools, presence } from 'claude-code-mothership/src/duty/index.ts'
import { createLog } from 'claude-code-mothership/src/home.ts'
import { createProxy } from 'claude-code-mothership/src/mcp-proxy.ts'
import { createMemory } from 'claude-code-mothership/src/memory/index.ts'
import { teamTools } from 'claude-code-mothership/src/team.ts'
import { codexMemoryConfig } from './memory-files.ts'

/**
 * `mothership-codex mcp`：本机 stdio MCP 服务（Codex 启动它，config.toml 里 [mcp_servers.mothership] 指向它）。
 * 和 Claude Code 版是同一个代理（母舰工具转发 + 值班 + 记忆），区别只有两处：凭据目录是 Codex 自己的，
 * 个人记忆备份的文件清单是 ~/.codex/AGENTS.md。stdin 关闭（Codex 会话结束）才退出。
 */
export async function runCodexMcp(transport: Transport = new StdioServerTransport()): Promise<number> {
  const credentials = readCredentials()
  const client = credentials ? new MothershipClient({ credentials, onTokenRefreshed: writeCredentials, reloadCredentials: readCredentials }) : null
  const mem = createMemory(codexMemoryConfig())
  const proxy = createProxy({ client, tools: [...dutyTools(), ...mem.tools(), ...teamTools()], backgrounds: [presence, mem.sync], log: createLog('mcp') })
  await proxy.start(transport)
  await new Promise<void>(resolve => {
    process.stdin.once('end', resolve)
    process.stdin.once('close', resolve)
    process.once('SIGTERM', resolve)
    process.once('SIGINT', resolve)
  })
  await proxy.close()
  return 0
}
