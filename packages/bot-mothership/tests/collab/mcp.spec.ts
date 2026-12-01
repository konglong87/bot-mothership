import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { describe, expect, it } from 'vitest'
import type { Collab } from '../../src/collab/collab.ts'
import { BOT_TOOL_NAMES, createMcpServer } from '../../src/collab/mcp-tools.ts'
import { makeCollab, makeConfig, person, reviewJson } from './helpers.ts'
import { writeFileSync } from 'node:fs'

async function connect(c: Collab, actor: string) {
  const server = createMcpServer(c, actor)
  const client = new Client({ name: 'ds-bot-test', version: '9.9.9' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> }
    return { isError: !!r.isError, data: JSON.parse(r.content[0]!.text) as any }
  }
  return { client, call }
}

describe('MCP 工具集', () => {
  it('正好是 7 个给 bot 用的工具；没有确认和合并', async () => {
    const { client } = await connect(makeCollab(), 'requirement-bot')
    const names = (await client.listTools()).tools.map(t => t.name).sort()
    expect(names).toEqual([...BOT_TOOL_NAMES].sort())
    expect(names).toEqual(['artifact_get', 'artifact_list', 'artifact_put', 'handoff_create', 'handoff_get', 'handoff_transition', 'route_next'])
    expect(names.join(',')).not.toMatch(/confirm|merge/)
  })

  it('artifact_put 写草稿，身份来自服务的 actor 而不是参数，审计带上客户端名', async () => {
    const c = makeCollab()
    const { call } = await connect(c, 'requirement-bot')
    const r = await call('artifact_put', { project: 'proj', workItem: 'REQ-P001', type: 'requirement', content: '# 需求' })
    expect(r.isError).toBe(false)
    expect(r.data).toMatchObject({ ref: 'REQ-P001/requirement@v1', manifest: { status: 'draft', author: { kind: 'bot', id: 'requirement-bot' } } })
    const entry = (await c.audit.read()).at(-1)!
    expect(entry).toMatchObject({ kind: 'artifact.put', actor: { kind: 'bot', id: 'requirement-bot' }, client: { name: 'ds-bot-test', version: '9.9.9' } })
  })

  it('bot 无法通过 artifact_put 写 merge，也无法冒充已确认状态', async () => {
    const c = makeCollab()
    const { call, client } = await connect(c, 'wish-dev')
    const merge = await client.callTool({ name: 'artifact_put', arguments: { project: 'proj', workItem: 'REQ-P001', type: 'merge', content: '{}' } }).then(
      r => r,
      e => e
    )
    expect(JSON.stringify(merge)).toMatch(/Invalid|invalid|error/i)
    const withStatus = await call('artifact_put', { project: 'proj', workItem: 'REQ-P001', type: 'requirement', content: 'x', status: 'confirmed' })
    expect(withStatus.data.manifest.status).toBe('draft')
  })

  it('artifact_get 默认取最新已确认版本；草稿对其他 bot 不可见；错误以 isError 返回错误码', async () => {
    const c = makeCollab()
    const author = await connect(c, 'requirement-bot')
    await author.call('artifact_put', { project: 'proj', workItem: 'REQ-P001', type: 'requirement', content: 'v1 正文' })
    const other = await connect(c, 'figma-bot')

    const hidden = await other.call('artifact_get', { workItem: 'REQ-P001', type: 'requirement' })
    expect(hidden).toMatchObject({ isError: true, data: { code: 'ARTIFACT_NOT_FOUND' } })
    const draftRead = await other.call('artifact_get', { ref: 'REQ-P001/requirement@v1' })
    expect(draftRead).toMatchObject({ isError: true, data: { code: 'NOT_VISIBLE' } })
    expect((await other.call('artifact_list', { workItem: 'REQ-P001' })).data.artifacts).toEqual([])
    expect((await author.call('artifact_list', { workItem: 'REQ-P001' })).data.artifacts).toHaveLength(1)

    await c.store.confirm(person('alice'), 'REQ-P001/requirement@v1')
    const got = await other.call('artifact_get', { workItem: 'REQ-P001', type: 'requirement' })
    expect(got.data).toMatchObject({ content: 'v1 正文', manifest: { status: 'confirmed', confirmedBy: 'alice' } })
  })

  it('交接全流程：route_next → handoff_create(template) → transition → handoff_get', async () => {
    const c = makeCollab()
    const dev = await connect(c, 'wish-dev')
    const review = await connect(c, 'review-bot')

    const mr = await dev.call('artifact_put', { project: 'proj', workItem: 'REQ-P001', type: 'mr', content: '# MR', ref: { repo: 'r', mrId: 'mr-1', sourceSha: 'abcdef1234' } })
    const next = await dev.call('route_next', { source: mr.data.ref })
    expect(next.data).toMatchObject({ ruleId: 'mr-produced', target: { kind: 'bot', id: 'review-bot' } })

    const h = await dev.call('handoff_create', { workItem: 'REQ-P001', trigger: 'template', source: mr.data.ref })
    expect(h.data).toMatchObject({ id: 'HO-REQ-P001-1', state: 'routed', assignee: { id: 'review-bot' }, artifactRefs: [mr.data.ref] })

    // review-bot 因交接被授权读 mr 草稿
    expect((await review.call('artifact_get', { ref: mr.data.ref })).data.content).toBe('# MR')
    expect((await review.call('handoff_transition', { handoffId: h.data.id, to: 'in_progress', reason: '开始审' })).isError).toBe(false)
    const rv = await review.call('artifact_put', { project: 'proj', workItem: 'REQ-P001', type: 'review', content: reviewJson({ sourceSha: 'abcdef1234' }) })
    const submitted = await review.call('handoff_transition', { handoffId: h.data.id, to: 'needs_review', reason: '审完', artifactRefs: [rv.data.ref] })
    expect(submitted.data.state).toBe('needs_review')

    // 越权：dev 不是这个交接的承办方
    const denied = await dev.call('handoff_transition', { handoffId: h.data.id, to: 'in_review', reason: '抢' })
    expect(denied).toMatchObject({ isError: true, data: { code: 'NOT_ALLOWED' } })

    const mine = await review.call('handoff_get', { assignee: 'review-bot', active: true })
    expect(mine.data.handoffs.map((x: { id: string }) => x.id)).toEqual(['HO-REQ-P001-1'])
    const one = await review.call('handoff_get', { handoffId: h.data.id })
    expect(one.data.history.map((t: { to: string }) => t.to)).toEqual(['new', 'routed', 'in_progress', 'needs_review'])
    expect((await c.audit.read()).filter(e => e.actor.id === 'review-bot' && e.kind === 'handoff.transition')).toHaveLength(2)
  })
})

describe('stdio 进程', () => {
  it('作为独立进程启动，通过 stdio 能列工具并写入产物，身份取自 --actor', async () => {
    const config = makeConfig()
    const configPath = join(join(config.root, '..'), 'config.json')
    writeFileSync(configPath, JSON.stringify({ root: config.root }))
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dirname, '..', '..', 'src', 'collab', 'mcp-server.ts'), '--actor', 'review-bot', '--config', configPath],
      env: { ...process.env, NODE_NO_WARNINGS: '1' } as Record<string, string>,
      stderr: 'pipe'
    })
    const client = new Client({ name: 'stdio-test', version: '1.0.0' })
    await client.connect(transport)
    try {
      expect((await client.listTools()).tools).toHaveLength(7)
      const r = (await client.callTool({ name: 'artifact_put', arguments: { project: 'proj', workItem: 'REQ-P001', type: 'plan', content: '# 方案' } })) as { content: Array<{ text: string }> }
      expect(JSON.parse(r.content[0]!.text).manifest.author).toEqual({ kind: 'bot', id: 'review-bot' })
      const audit = (await import('node:fs')).readFileSync(join(config.root, '..', 'audit.jsonl'), 'utf8')
      expect(JSON.parse(audit.trim().split('\n').at(-1)!)).toMatchObject({ actor: { kind: 'bot', id: 'review-bot' }, client: { name: 'stdio-test' } })
    } finally {
      await client.close()
    }
  })
})
