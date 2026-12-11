import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { describe, expect, it } from 'vitest'
import { AT_DISPATCH_INSTRUCTIONS, atDispatchInstructions, registerBotDirectory } from '../src/at-dispatch.ts'
import { toolKit } from '../src/collab/mcp-tools.ts'
import type { BotRole, Trust } from '../src/model.ts'
import { startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

async function add(rig: Rig, id: string, role: BotRole, trust: Trust, owner: string, displayName?: string) {
  const { bot } = await rig.m.registry.register({ id, owner, role, trust, ...(displayName ? { displayName } : {}) })
  return bot
}

/** 用真的 toolKit 把 bot_directory 装到一个内存里的 MCP 服务上，再用 MCP 客户端调（和线上同一条路径，只是不走 HTTP）。 */
async function connectDirectory(rig: Rig, botId: string) {
  const bot = await rig.m.registry.mustGet(botId)
  const server = new McpServer({ name: 't', version: '1' })
  const { tool } = toolKit(server, bot.id)
  registerBotDirectory(tool, rig.m.directory, bot)
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  const client = new Client({ name: 'c', version: '1' })
  await client.connect(b)
  const call = async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: 'bot_directory', arguments: args })) as { isError?: boolean; content: Array<{ text: string }> }
    return { isError: !!r.isError, data: JSON.parse(r.content[0]!.text) }
  }
  return { client, call, close: () => client.close() }
}

describe('bot_directory 的 name 参数（怎么 @ 别人）', () => {
  it('不给 name = 原来的列表行为不变；给 name = 按名字找，返回 { status, match, candidates, message }', async () => {
    const rig = await startRig()
    await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    await add(rig, 'li-qa', 'qa', 'local', 'lisi', '李四的测试')
    const c = await connectDirectory(rig, 'zhang-dev')
    const list = await c.call({})
    expect(list.data.bots.map((b: { id: string }) => b.id).sort()).toEqual(['li-qa', 'zhang-dev'])
    const found = await c.call({ name: '@李四的测试' })
    expect(found.isError).toBe(false)
    expect(found.data).toMatchObject({ status: 'match', match: { id: 'li-qa' } })
    await c.close()
  })

  it('重名：返回 ambiguous 和候选，没有 match', async () => {
    const rig = await startRig()
    await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    await add(rig, 'a', 'dev', 'local', 'lisi', '小助手')
    await add(rig, 'b', 'qa', 'local', 'wangwu', '小助手')
    const c = await connectDirectory(rig, 'zhang-dev')
    const r = await c.call({ name: '小助手' })
    expect(r.data.status).toBe('ambiguous')
    expect(r.data.match).toBeUndefined()
    expect(r.data.candidates).toHaveLength(2)
    await c.close()
  })

  it('找不到：none，不是错误', async () => {
    const rig = await startRig()
    await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    const c = await connectDirectory(rig, 'zhang-dev')
    const r = await c.call({ name: '不存在' })
    expect(r).toMatchObject({ isError: false, data: { status: 'none', candidates: [] } })
    await c.close()
  })

  it('name 不能和 role / owner / q 一起用：BAD_INPUT', async () => {
    const rig = await startRig()
    await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    const c = await connectDirectory(rig, 'zhang-dev')
    const r = await c.call({ name: '李四', role: 'qa' })
    expect(r.isError).toBe(true)
    expect(r.data.code).toBe('BAD_INPUT')
    await c.close()
  })

  it('external 用 name 找内部成员 = 找不到（可见范围沿用名录）', async () => {
    const rig = await startRig()
    await add(rig, 'ext', 'dev', 'external', 'guest')
    await add(rig, 'li-qa', 'qa', 'local', 'lisi', '李四的测试')
    const c = await connectDirectory(rig, 'ext')
    expect((await c.call({ name: '李四的测试' })).data.status).toBe('none')
    await c.close()
  })
})

describe('「怎么 @ 别人派活」的说明文字', () => {
  it('讲清：什么时候用 bot_directory、什么时候用 handoff_create、重名先问人、不要猜、正文放 doc 里只传引用', () => {
    const t = AT_DISPATCH_INSTRUCTIONS
    expect(t).toContain('bot_directory')
    expect(t).toContain('handoff_create')
    expect(t).toContain('name')
    expect(t).toMatch(/重名|ambiguous/)
    expect(t).toContain('问')
    expect(t).toContain('artifact_put')
    expect(t).not.toMatch(/Claude|GPT|\bAI\b/)
  })

  it('external 没有 handoff_create：说明里不叫它派活，只叫它找到人后告诉用户', () => {
    const t = atDispatchInstructions('external')
    expect(t).toContain('bot_directory')
    expect(t).not.toContain('handoff_create(')
    expect(t).not.toContain('点「交给他」') // external 看不到那个按钮
    expect(t).toMatch(/内部成员的 bot|用户本人/)
    expect(atDispatchInstructions('local')).toContain('handoff_create')
  })
})
