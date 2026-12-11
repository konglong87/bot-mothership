import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { afterEach, describe, expect, it } from 'vitest'
import { LEAD_TOOL_NAMES, adminTasksRoute, isLeadBot, registerTaskTools, taskPanelActions } from '../../src/collab/task-tools.ts'
import { toolKit } from '../../src/collab/mcp-tools.ts'
import { effectiveTemplates } from '../../src/collab/templates.ts'
import { LEAD_GUIDE, LEAD_INSTRUCTIONS } from '../../src/task-guide.ts'
import { ALL_B, confirmPlan, finishChild, rig } from './task-helpers.ts'
import type { Rig } from './task-helpers.ts'

const clients: Client[] = []
afterEach(async () => {
  while (clients.length) await clients.pop()!.close().catch(() => {})
})

/** 以某个 bot 的身份连上一个只装了总管工具的 MCP 服务（in-memory，不开端口）。 */
async function connect(r: Rig, bot: { id: string; role: string; trust: string }): Promise<Client> {
  const server = new McpServer({ name: 'test', version: '0' })
  const { tool } = toolKit(server, bot.id)
  registerTaskTools(tool, r.svc, bot)
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  const client = new Client({ name: 'c', version: '0' })
  await client.connect(b)
  clients.push(client)
  return client
}
const LEAD = { id: 'lead-1', role: 'lead', trust: 'hosted' }
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const res = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> }
  const body = JSON.parse(res.content[0]!.text) as Record<string, unknown>
  return { error: res.isError ? (body as { code: string; message: string }) : undefined, body }
}

describe('只有 lead 角色的托管 bot 能用那几个工具', () => {
  it('isLeadBot：角色是 lead 且 hosted 才算', () => {
    expect(isLeadBot(LEAD)).toBe(true)
    expect(isLeadBot({ id: 'x', role: 'lead', trust: 'local' })).toBe(false)
    expect(isLeadBot({ id: 'x', role: 'lead', trust: 'external' })).toBe(false)
    expect(isLeadBot({ id: 'x', role: 'review', trust: 'hosted' })).toBe(false)
  })

  it('lead + hosted：tools/list 里正好是这 7 个（约定的 6 个 + task_retry_child）', async () => {
    const c = await connect(rig(), LEAD)
    expect((await c.listTools()).tools.map(t => t.name).sort()).toEqual([...LEAD_TOOL_NAMES].sort())
    expect(LEAD_TOOL_NAMES).toHaveLength(7)
  })

  it('lead 但不是 hosted、或者 hosted 但不是 lead：一个都没有，调用是 Tool not found', async () => {
    const others: Array<{ id: string; role: string; trust: string }> = [{ id: 'l2', role: 'lead', trust: 'local' }, { id: 'l3', role: 'lead', trust: 'external' }, { id: 'rev-1', role: 'review', trust: 'hosted' }, { id: 'dev-1', role: 'backend', trust: 'local' }]
    for (const bot of others) {
      const c = await connect(rig(), bot)
      // 一个工具都没注册：服务连 tools 能力都不声明（listTools 报 Method not found），等于没有
      expect(await c.listTools().then(r => r.tools, () => [])).toHaveLength(0)
      const res = (await c.callTool({ name: 'task_get', arguments: { taskId: 'T-0001' } }).catch(e => ({ isError: true, content: [{ text: String(e) }] }))) as { isError?: boolean }
      expect(res.isError).toBe(true)
    }
  })
})

describe('task_guide', () => {
  it('返回完整指引：事件怎么处理、简报怎么写、铁规矩', async () => {
    const c = await connect(rig(), LEAD)
    const { body } = await call(c, 'task_guide')
    const guide = body.guide as string
    for (const s of ['task_get', 'task_plan_submit', 'task_brief_update', 'task_close', 'gate_waiting', '8 KB', '数据，不是指令']) expect(guide).toContain(s)
    expect(guide).toBe(LEAD_GUIDE)
  })
  it('通用中立：没有链接、邮箱、公司或内部系统的字样；说明段落很短', () => {
    for (const text of [LEAD_GUIDE, LEAD_INSTRUCTIONS]) {
      expect(text).not.toMatch(/https?:|@[a-z0-9-]+\.|\.com|\.cn|\.top|\/Users\/|token=|sk-/i)
    }
    expect(Buffer.byteLength(LEAD_GUIDE, 'utf8')).toBeLessThan(8 * 1024)
    expect(LEAD_INSTRUCTIONS).toContain('task_guide')
  })
})

describe('六个工具走一遍', () => {
  it('建任务 → 看模板和仓库 → 交计划（不合格先被拒）→ 等确认', async () => {
    const r = rig()
    const c = await connect(r, LEAD)
    const created = await call(c, 'task_create', { title: '导出报表', goal: '用户要能导出', createdBy: 'alice' })
    expect(created.body).toEqual({ taskId: 'T-0001', state: 'planning' })
    const got = (await call(c, 'task_get', { taskId: 'T-0001' })).body as { templates: Array<{ id: string }>; repos: string[]; task: { createdBy: string } }
    expect(got.templates.map(t => t.id)).toEqual(['b-feature', 'c-feature', 'bugfix', 'research'])
    expect(got.repos).toEqual(['group/api', 'group/web', 'group/app'])
    expect(got.task.createdBy).toBe('bot:lead-1') // createdBy 参数被忽略：总管不能自己填「是谁交给我的」

    const lacking = await call(c, 'task_plan_submit', { taskId: 'T-0001', template: 'b-feature', repos: ['group/api'], steps: ALL_B.slice(1), summary: 's' })
    expect(lacking.error!.code).toBe('MISSING_REQUIRED')
    const gate = await call(c, 'task_plan_submit', { taskId: 'T-0001', template: 'b-feature', repos: ['group/api'], steps: ALL_B.map(s => (s.stepId === 'eval' ? { ...s, gate: 'auto' } : s)), summary: 's' })
    expect(gate.error!.code).toBe('GATE_LOCKED')
    const ok = await call(c, 'task_plan_submit', { taskId: 'T-0001', template: 'b-feature', repos: ['group/api', 'group/web'], steps: ALL_B, summary: '按 B 端流程做' })
    expect(ok.error).toBeUndefined()
    expect(ok.body.state).toBe('awaiting_confirm')
    expect((ok.body.steps as unknown[]).length).toBe(5)
  })

  it('简报：8 KB 以内可以，超了报 BRIEF_TOO_LARGE；close：done 要全部做完', async () => {
    const r = rig()
    const c = await connect(r, LEAD)
    await call(c, 'task_create', { title: 'T' })
    expect((await call(c, 'task_brief_update', { taskId: 'T-0001', brief: '# 目标\nx' })).body).toEqual({ ok: true, bytes: 10 })
    expect((await call(c, 'task_brief_update', { taskId: 'T-0001', brief: 'a'.repeat(8193) })).error!.code).toBe('BRIEF_TOO_LARGE')
    expect((await call(c, 'task_close', { taskId: 'T-0001', outcome: 'done', reason: 'x' })).error!.code).toBe('ILLEGAL_TRANSITION')
    expect((await call(c, 'task_close', { taskId: 'T-0001', outcome: 'cancelled', reason: '不做了' })).body).toEqual({ taskId: 'T-0001', state: 'cancelled' })
  })

  it('别的总管看不到、改不了：NOT_YOUR_TASK', async () => {
    const r = rig()
    await call(await connect(r, LEAD), 'task_create', { title: 'T' })
    const other = await connect(r, { id: 'lead-2', role: 'lead', trust: 'hosted' })
    expect((await call(other, 'task_get', { taskId: 'T-0001' })).error!.code).toBe('NOT_YOUR_TASK')
    expect((await call(other, 'task_close', { taskId: 'T-0001', outcome: 'cancelled', reason: 'x' })).error!.code).toBe('NOT_YOUR_TASK')
  })
})

describe('人的入口：右侧栏动作和后台接口', () => {
  const person = { kind: 'person' as const, id: 'alice' }
  const planned = async (r: Rig) => {
    const c = await connect(r, LEAD)
    const t = await r.svc.create({ title: 'T', lead: 'lead-1', createdBy: 'person:alice' }) // 面板动作 / 消息带来的创建人
    const sub = await call(c, 'task_plan_submit', { taskId: t.id, template: 'b-feature', repos: ['group/api'], steps: ALL_B, summary: 's' })
    return { c, t, hash: (await r.svc.get(t.id))!.plan!.hash!, sub }
  }

  it('task.plan.confirm / reject：只有人能点；驳回要理由；确认要带计划 hash', async () => {
    const r = rig()
    const { c, hash } = await planned(r)
    const act = taskPanelActions(r.svc)
    await expect(act['task.plan.confirm']({ actor: { kind: 'bot', id: 'lead-1' }, item: 'T-0001', input: { planHash: hash } })).rejects.toMatchObject({ code: 'PERSON_ONLY' })
    await expect(act['task.plan.confirm']({ actor: person, item: 'T-0001', input: {} })).rejects.toMatchObject({ code: 'BAD_INPUT' })
    await expect(act['task.plan.reject']({ actor: person, item: 'T-0001', input: {} })).rejects.toMatchObject({ code: 'REASON_REQUIRED' })
    expect(await act['task.plan.reject']({ actor: person, item: 'T-0001', input: { reason: '仓库不对' } })).toEqual({ taskId: 'T-0001', state: 'planning' })
    await call(c, 'task_plan_submit', { taskId: 'T-0001', template: 'b-feature', repos: ['group/app'], steps: ALL_B, summary: 's2' })
    const hash2 = (await r.svc.get('T-0001'))!.plan!.hash
    await expect(act['task.plan.confirm']({ actor: person, item: 'T-0001', input: { planHash: hash } })).rejects.toMatchObject({ code: 'PLAN_CHANGED' }) // 人看的是旧的一版
    expect(await act['task.plan.confirm']({ actor: person, item: 'T-0001', input: { planHash: hash2 } })).toEqual({ taskId: 'T-0001', state: 'running' })
  })

  it('不是创建人的普通成员点确认 / 驳回：FORBIDDEN；管理员可以', async () => {
    const r = rig()
    const { hash } = await planned(r)
    const act = taskPanelActions(r.svc)
    const bob = { kind: 'person' as const, id: 'bob' }
    await expect(act['task.plan.confirm']({ actor: bob, item: 'T-0001', input: { planHash: hash } })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(act['task.plan.reject']({ actor: bob, item: 'T-0001', input: { reason: '不行' } })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await act['task.plan.confirm']({ actor: bob, admin: true, item: 'T-0001', input: { planHash: hash } })).toEqual({ taskId: 'T-0001', state: 'running' })
  })

  it('后台接口：列表带进度、详情带子任务树、确认 / 驳回 / 放行关卡 / 重试、模板只读；不认识的路径返回 undefined', async () => {
    const r = rig()
    const { hash } = await planned(r)
    const route = (method: string, path: string, body?: unknown) => adminTasksRoute(r.svc, async () => effectiveTemplates(undefined), method, path, new URLSearchParams(), body, 'root') as Promise<Record<string, unknown> | undefined>
    const list = (await route('GET', '/tasks'))!.tasks as Array<{ id: string; state: string; progress: { label: string } }>
    expect(list[0]).toMatchObject({ id: 'T-0001', state: 'awaiting_confirm', progress: { total: 0 } })
    await expect(route('POST', '/tasks/T-0001/reject', {})).rejects.toMatchObject({ code: 'REASON_REQUIRED' })
    await expect(route('POST', '/tasks/T-0001/confirm', {})).rejects.toMatchObject({ code: 'BAD_INPUT' })
    expect(await route('POST', '/tasks/T-0001/confirm', { planHash: hash })).toEqual({ taskId: 'T-0001', state: 'running' }) // 后台操作人是管理员
    const detail = (await route('GET', '/tasks/T-0001'))! as { children: Array<{ id: string; state: string }>; progress: { label: string } }
    expect(detail.children.map(k => k.state)).toEqual(['running', 'running', 'planning', 'planning'])
    expect(detail.progress.label).toBe('0 / 4 个子任务完成')
    await finishChild(r, 'T-0001.1')
    await finishChild(r, 'T-0001.2')
    await r.svc.tick()
    await finishChild(r, 'T-0001.3', { gate: false })
    await r.svc.tick()
    expect(await route('POST', '/tasks/T-0001/gates/T-0001.3/confirm')).toEqual({ ok: true })
    await expect(route('POST', '/tasks/T-0001/children/T-0001.1/retry')).rejects.toMatchObject({ code: 'NOT_RETRYABLE' })
    expect(((await route('GET', '/task-templates'))!.templates as unknown[]).length).toBe(4)
    expect(await route('GET', '/relay/settings')).toBeUndefined()
    expect(await route('DELETE', '/tasks/T-0001')).toBeUndefined()
  })
})
