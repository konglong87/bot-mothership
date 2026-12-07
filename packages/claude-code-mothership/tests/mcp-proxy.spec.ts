import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { z } from 'zod'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MothershipClient } from '../src/client.ts'
import type { LocalTool } from '../src/extensions.ts'
import { createProxy } from '../src/mcp-proxy.ts'
import { fakeMcp, startFakeMothership, waitFor } from './helpers/fake-mothership.ts'
import type { FakeMothership } from './helpers/fake-mothership.ts'

let ms: FakeMothership
beforeEach(async () => {
  ms = await startFakeMothership()
})
afterEach(() => ms.close())

async function connect(opts: { loggedIn: boolean; tools?: LocalTool[]; backgrounds?: Parameters<typeof createProxy>[0]['backgrounds']; retryMs?: number }) {
  const token = ms.issue('bot-a')
  const client = opts.loggedIn ? new MothershipClient({ credentials: { url: ms.url, botId: 'bot-a', token, instance: 'inst-1' } }) : null
  const proxy = createProxy({ client, ...(opts.tools ? { tools: opts.tools } : {}), ...(opts.backgrounds ? { backgrounds: opts.backgrounds } : {}), ...(opts.retryMs ? { retryMs: opts.retryMs } : {}) })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await proxy.start(a)
  const cc = new Client({ name: 'test', version: '0' })
  await cc.connect(b)
  return { cc, proxy }
}

const text = (r: unknown): string => ((r as { content: Array<{ text: string }> }).content[0]?.text ?? '')

describe('mcp proxy', () => {
  it('not logged in: only mothership_status, which says how to log in', async () => {
    const { cc, proxy } = await connect({ loggedIn: false })
    expect((await cc.listTools()).tools.map(t => t.name)).toEqual(['mothership_status'])
    expect(text(await cc.callTool({ name: 'mothership_status', arguments: {} }))).toContain('mothership-cc login')
    await proxy.close()
  })

  it('forwards the mothership tools unchanged, with the token header, and adds mothership_status', async () => {
    ms.mcp = fakeMcp([{ name: 'inbox_pull', description: 'pull' }, { name: 'ask' }], (name, args) => `called ${name} ${JSON.stringify(args)}`)
    const { cc, proxy } = await connect({ loggedIn: true })
    const names = (await cc.listTools()).tools.map(t => t.name)
    expect(names).toEqual(['mothership_status', 'inbox_pull', 'ask'])
    expect(text(await cc.callTool({ name: 'ask', arguments: { to: 'bot-b', question: 'q' } }))).toBe('called ask {"to":"bot-b","question":"q"}')
    const mcpCalls = ms.requests.filter(r => r.path === '/mcp' && r.method === 'POST')
    expect(mcpCalls.length).toBeGreaterThan(2)
    expect(mcpCalls.every(r => r.token?.includes('bot-a') && r.instance === 'inst-1')).toBe(true)
    await proxy.close()
  })

  it('local tools are listed with a JSON schema, validated and called with the client', async () => {
    ms.mcp = fakeMcp([{ name: 'ask' }], () => '')
    const tool: LocalTool = { name: 'mothership_echo', description: 'echo', inputSchema: { msg: z.string(), n: z.number().optional() }, handler: async (a, ctx) => ({ text: `${a.msg}@${ctx.client.botId}` }) }
    const { cc, proxy } = await connect({ loggedIn: true, tools: [tool] })
    const listed = (await cc.listTools()).tools.find(t => t.name === 'mothership_echo')!
    expect(listed.inputSchema).toMatchObject({ type: 'object', properties: { msg: { type: 'string' } }, required: ['msg'] })
    expect(text(await cc.callTool({ name: 'mothership_echo', arguments: { msg: 'hi' } }))).toBe('hi@bot-a')
    const bad = await cc.callTool({ name: 'mothership_echo', arguments: { msg: 1 } })
    expect(bad.isError).toBe(true)
    await proxy.close()
  })

  it('a long-running local tool can send progress notifications', async () => {
    ms.mcp = fakeMcp([], () => '')
    const seen: string[] = []
    const tool: LocalTool = {
      name: 'slow',
      description: 'x',
      inputSchema: {},
      handler: async (_a, ctx) => {
        await ctx.progress?.('waiting')
        await ctx.progress?.('still waiting')
        return { text: 'done' }
      }
    }
    const { cc, proxy } = await connect({ loggedIn: true, tools: [tool] })
    const r = await cc.callTool({ name: 'slow', arguments: {} }, undefined, { onprogress: p => seen.push(String(p.message)) })
    expect(text(r)).toBe('done')
    expect(seen).toEqual(['waiting', 'still waiting'])
    await proxy.close()
  })

  it('a failing local tool becomes an error result, not a crash', async () => {
    ms.mcp = fakeMcp([], () => '')
    const tool: LocalTool = { name: 'boom', description: 'x', inputSchema: {}, handler: async () => { throw new Error('kaboom') } }
    const { cc, proxy } = await connect({ loggedIn: true, tools: [tool] })
    const r = await cc.callTool({ name: 'boom', arguments: {} })
    expect(r.isError).toBe(true)
    expect(text(r)).toContain('kaboom')
    await proxy.close()
  })

  it('starts backgrounds with the client and stops them on close', async () => {
    ms.mcp = fakeMcp([], () => '')
    const events: string[] = []
    const { proxy } = await connect({ loggedIn: true, backgrounds: [{ start: ({ client }) => { events.push(`start ${client.botId}`); return { stop: async () => { events.push('stop') } } } }] })
    expect(events).toEqual(['start bot-a'])
    await proxy.close()
    expect(events).toEqual(['start bot-a', 'stop'])
  })

  it('does not start backgrounds when not logged in', async () => {
    const events: string[] = []
    const { proxy } = await connect({ loggedIn: false, backgrounds: [{ start: () => { events.push('start'); return { stop: async () => {} } } }] })
    expect(events).toEqual([])
    await proxy.close()
  })

  it('mothership down at first: local tools still work, tool list is refreshed once it is back', async () => {
    const { cc, proxy } = await connect({ loggedIn: true, retryMs: 30 })
    let changed = 0
    const { ToolListChangedNotificationSchema } = await import('@modelcontextprotocol/sdk/types.js')
    cc.setNotificationHandler(ToolListChangedNotificationSchema, () => { changed += 1 })
    expect((await cc.listTools()).tools.map(t => t.name)).toEqual(['mothership_status'])
    expect((await cc.callTool({ name: 'ask', arguments: {} })).isError).toBe(true)
    ms.mcp = fakeMcp([{ name: 'ask' }], () => 'ok')
    await waitFor(() => changed > 0, 'tool list changed notification')
    expect((await cc.listTools()).tools.map(t => t.name)).toEqual(['mothership_status', 'ask'])
    await proxy.close()
  })

  it('a revoked token is reported as an error with the fix', async () => {
    ms.mcp = fakeMcp([{ name: 'ask' }], () => 'ok')
    const { cc, proxy } = await connect({ loggedIn: true })
    await cc.listTools()
    ms.failNext(401)
    const r = await cc.callTool({ name: 'ask', arguments: {} })
    expect(r.isError).toBe(true)
    await proxy.close()
  })

  it('mothership_status reports connectivity and unread', async () => {
    ms.inbox = { unread: 3, items: [] }
    const { cc, proxy } = await connect({ loggedIn: true })
    const t = text(await cc.callTool({ name: 'mothership_status', arguments: {} }))
    expect(t).toContain('bot-a')
    expect(t).toContain('3 条')
    await proxy.close()
  })
})
