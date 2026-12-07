import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { HttpFailure, MothershipClient, RevokedError } from './client.ts'
import { readCredentials, writeCredentials } from './credentials.ts'
import { backgrounds as defaultBackgrounds, localTools as defaultLocalTools } from './extensions.ts'
import type { Background, LocalTool } from './extensions.ts'
import { createLog } from './home.ts'
import type { Log } from './home.ts'
import { PLUGIN_VERSION } from './version.ts'
import { cliName, identity } from './identity.ts'

/**
 * 本机 stdio MCP 服务（`mothership-cc mcp`）：
 *  - 把母舰 `/mcp` 的工具原样转发（令牌从 credentials.json 读，加在请求头里，不进 Claude Code 的配置）；
 *  - 再加上本地工具（extensions.ts：值班、记忆）和一个总有的 `mothership_status`；
 *  - 启动各模块的 Background（租约、在线、记忆同步）；
 *  - 没登录时只有 `mothership_status`，告诉人先跑 `mothership-cc login`。
 */

export const STATUS_TOOL = 'mothership_status'

/**
 * 母舰转发来的工具里要藏起来的：团队记忆提议统一走本地的 team_memory_propose_local（先本机去重、脱敏检查、记提议结果），
 * 两个同时露出来模型会混用，转发的那个本机拦不到也跟踪不到。
 */
export const HIDDEN_UPSTREAM_TOOLS: ReadonlySet<string> = new Set(['team_memory_propose'])

const textResult = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }], ...(isError ? { isError: true } : {}) })

function toJsonSchema(shape: z.ZodRawShape): Tool['inputSchema'] {
  const schema = z.toJSONSchema(z.object(shape), { target: 'draft-7' }) as Record<string, unknown>
  delete schema.$schema
  return { ...schema, type: 'object' } as Tool['inputSchema']
}

export interface StatusInfo {
  loggedIn: boolean
  text: string
}

/** 登录状态 + 母舰连通 + 未读数（给 mothership_status 和 doctor / status 命令用）。 */
export async function statusReport(client: MothershipClient | null): Promise<StatusInfo> {
  if (!client) return { loggedIn: false, text: `还没有登录母舰。请在终端运行：${cliName()} login --url <母舰地址>（登录码要管理员批准），然后重新打开 ${identity().product} 会话。\nNot logged in. Run \`${cliName()} login --url <mothership url>\` in a terminal, then restart the session.` }
  const lines = [`母舰：${client.url}`, `bot：${client.botId}`]
  try {
    await client.me()
    lines.push('连通：正常，令牌有效')
  } catch (error) {
    if (error instanceof RevokedError) return { loggedIn: true, text: [...lines, `连通：令牌被母舰拒绝（吊销或过期），请重新运行 ${cliName()} login`].join('\n') }
    return { loggedIn: true, text: [...lines, `连通：失败（${error instanceof Error ? error.message : String(error)}）`].join('\n') }
  }
  try {
    const s = await client.inboxSummary(3)
    lines.push(s ? `未读：${s.unread} 条` : '未读：这个母舰版本还不能只看不领（没有 /v1/inbox/summary）；用 inbox_pull 领取')
  } catch {
    lines.push('未读：查询失败')
  }
  return { loggedIn: true, text: lines.join('\n') }
}

export interface ProxyOptions {
  /** null = 没登录。 */
  client: MothershipClient | null
  tools?: LocalTool[]
  backgrounds?: Background[]
  log?: Log
  /** 母舰 /mcp 单次调用的超时（毫秒），默认 5 分钟。 */
  upstreamTimeoutMs?: number
  /** 上游没连上时多久重试一次（毫秒），默认 30 秒。 */
  retryMs?: number
}

export interface Proxy {
  server: Server
  start(transport: Transport): Promise<void>
  close(): Promise<void>
}

export function createProxy(opts: ProxyOptions): Proxy {
  const log = opts.log ?? (() => {})
  const client = opts.client
  const locals = [...(opts.tools ?? [])]
  const upstreamTimeout = opts.upstreamTimeoutMs ?? 300_000
  const retryMs = opts.retryMs ?? 30_000

  const server = new Server({ name: 'mothership', version: PLUGIN_VERSION }, { capabilities: { tools: { listChanged: true } } })

  let upstream: Client | undefined
  let upstreamTools: Tool[] = []
  let connecting: Promise<boolean> | undefined
  let retryTimer: NodeJS.Timeout | undefined
  let closed = false

  async function connectUpstream(): Promise<boolean> {
    if (!client) return false
    if (upstream) return true
    return (connecting ??= (async () => {
      const c = new Client({ name: 'mothership-cc-proxy', version: PLUGIN_VERSION })
      try {
        await c.connect(new StreamableHTTPClientTransport(new URL(`${client.url}/mcp`), { fetch: client.authedFetch }))
        const listed = await c.listTools()
        upstream = c
        upstreamTools = listed.tools
        c.onclose = () => {
          if (upstream === c) upstream = undefined
        }
        return true
      } catch (error) {
        log({ ev: 'upstream.connect-failed', error: error instanceof Error ? error.message : String(error) })
        await c.close().catch(() => {})
        return false
      } finally {
        connecting = undefined
      }
    })())
  }

  function scheduleRetry(): void {
    if (retryTimer || closed || !client) return
    retryTimer = setTimeout(async () => {
      retryTimer = undefined
      if (await connectUpstream()) await server.sendToolListChanged().catch(() => {})
      else scheduleRetry()
    }, retryMs)
    retryTimer.unref?.()
  }

  const statusTool: Tool = { name: STATUS_TOOL, description: '母舰连接状态：是否已登录、令牌是否有效、母舰是否连得上、有几条未读。没登录时告诉你怎么登录。 / Mothership connection status.', inputSchema: { type: 'object', properties: {} } }
  const localDefs: Tool[] = locals.map(t => ({ name: t.name, description: t.description, inputSchema: toJsonSchema(t.inputSchema) }))

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const ok = await connectUpstream()
    if (!ok) scheduleRetry()
    const own = new Set([STATUS_TOOL, ...locals.map(t => t.name)])
    return { tools: [statusTool, ...localDefs, ...upstreamTools.filter(t => !own.has(t.name) && !HIDDEN_UPSTREAM_TOOLS.has(t.name))] }
  })

  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const { name } = req.params
    const args = req.params.arguments ?? {}
    if (name === STATUS_TOOL) return textResult((await statusReport(client)).text)
    const local = locals.find(t => t.name === name)
    if (local) {
      if (!client) return textResult(`还没有登录母舰：请先运行 ${cliName()} login。`, true)
      const parsed = z.object(local.inputSchema).safeParse(args)
      if (!parsed.success) return textResult(`参数不对：${parsed.error.issues.map(i => `${i.path.join('.') || '参数'}：${i.message}`).join('；')}`, true)
      try {
        const token = extra._meta?.progressToken
        let tick = 0
        const progress = token === undefined ? undefined : async (message?: string) => extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: (tick += 1), ...(message ? { message } : {}) } }).catch(() => {})
        return textResult((await local.handler(parsed.data, { client, signal: extra.signal, ...(progress ? { progress } : {}) })).text)
      } catch (error) {
        log({ ev: 'local-tool.failed', tool: name, error: error instanceof Error ? error.message : String(error) })
        return textResult(errorText(error), true)
      }
    }
    if (HIDDEN_UPSTREAM_TOOLS.has(name)) return textResult(`工具 ${name} 在这里不开放，请改用 ${name}_local。`, true)
    if (!client) return textResult(`还没有登录母舰：请先运行 ${cliName()} login。`, true)
    if (!(await connectUpstream()) || !upstream) {
      scheduleRetry()
      return textResult('连不上母舰，稍后再试（mothership_status 可以看原因）。', true)
    }
    try {
      return (await upstream.callTool({ name, arguments: args }, undefined, { timeout: upstreamTimeout, resetTimeoutOnProgress: true, signal: extra.signal })) as ReturnType<typeof textResult>
    } catch (error) {
      log({ ev: 'upstream.call-failed', tool: name, error: error instanceof Error ? error.message : String(error) })
      if (!(error instanceof RevokedError)) {
        const c = upstream
        upstream = undefined // 下次重连
        void c?.close().catch(() => {})
      }
      return textResult(errorText(error), true)
    }
  })

  let running: Array<{ stop(): Promise<void> }> = []

  return {
    server,
    async start(transport) {
      await server.connect(transport)
      if (client) {
        for (const b of opts.backgrounds ?? []) {
          try {
            running.push(b.start({ client, log }))
          } catch (error) {
            log({ ev: 'background.start-failed', error: error instanceof Error ? error.message : String(error) })
          }
        }
        void connectUpstream().then(ok => !ok && scheduleRetry())
      }
    },
    async close() {
      closed = true
      if (retryTimer) clearTimeout(retryTimer)
      await Promise.allSettled(running.map(r => Promise.race([r.stop(), new Promise<void>(resolve => setTimeout(resolve, 3000).unref?.())])))
      running = []
      await upstream?.close().catch(() => {})
      await server.close().catch(() => {})
    }
  }
}

function errorText(error: unknown): string {
  if (error instanceof RevokedError) return error.message
  if (error instanceof HttpFailure) return `母舰回答：${error.message}`
  return `出错了：${error instanceof Error ? error.message : String(error)}`
}

/** `mothership-cc mcp`：stdio 上跑到 stdin 关闭（Claude Code 会话结束）为止。 */
export async function runMcp(): Promise<number> {
  const creds = readCredentials()
  const client = creds ? new MothershipClient({ credentials: creds, onTokenRefreshed: writeCredentials, reloadCredentials: readCredentials }) : null
  const proxy = createProxy({ client, tools: defaultLocalTools(), backgrounds: defaultBackgrounds(), log: createLog('mcp') })
  await proxy.start(new StdioServerTransport())
  await new Promise<void>(resolve => {
    process.stdin.once('end', resolve)
    process.stdin.once('close', resolve)
    process.once('SIGTERM', resolve)
    process.once('SIGINT', resolve)
  })
  await proxy.close()
  return 0
}
