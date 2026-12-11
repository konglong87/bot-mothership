import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MothershipClient } from '../src/client.ts'
import { localTools } from '../src/extensions.ts'
import { teamReport, teamTools } from '../src/team.ts'

const item = (over: Record<string, unknown>) => ({ id: 'x', title: 'X', status: { kind: 'online', label: '在线' }, badges: [], actions: [], ...over })
const MEMBERS = { rev: 'b.1', items: [
  item({ id: 'li-dev', title: '小李的开发', subtitle: '在做 REQ-001 · 开发', status: { kind: 'busy', label: '忙', busy: true }, badges: [{ text: '开发' }] }),
  item({ id: 'zhang', title: 'Zhang', subtitle: '张三', status: { kind: 'offline', label: '离线' }, badges: [{ text: '测试' }] }),
  item({ id: 'wang', title: '王五', subtitle: '王五', status: { kind: 'online', label: '在线' }, badges: [{ text: '产品' }] }),
] }
const COLUMNS = [{ id: 'todo', title: '待办' }, { id: 'doing', title: '进行中' }, { id: 'waiting', title: '等人' }, { id: 'done', title: '完成' }, { id: 'failed', title: '失败' }]
const TASKS = { rev: 'b.1', columns: COLUMNS, items: [
  item({ id: 'REQ-1', title: '登录页改版', column: 'doing', subtitle: 'REQ-1 · 李雷', status: { kind: 'busy', label: '进行中', busy: true }, badges: [{ text: '开发' }, { text: 'web' }] }),
  item({ id: 'REQ-2', title: '支付', column: 'waiting', status: { kind: 'waiting', label: '等你确认' }, badges: [{ text: '设计' }] }),
] }

let server: Server | undefined
const requests: string[] = []
afterEach(() => {
  server?.closeAllConnections()
  server?.close()
  server = undefined
  requests.length = 0
})

async function clientFor(handler: (path: string) => { status: number; body: unknown }): Promise<MothershipClient> {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    requests.push(`${url.pathname}${url.search}`)
    const r = handler(url.pathname)
    res.writeHead(r.status, { 'content-type': 'application/json' }).end(JSON.stringify(r.body))
  })
  await new Promise<void>(r => server!.listen(0, '127.0.0.1', r))
  return new MothershipClient({ credentials: { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, botId: 'me', token: 'mst_x', instance: 'i-1' } })
}

const ok = (p: string) => (p.endsWith('/members') ? { status: 200, body: MEMBERS } : p.endsWith('/tasks') ? { status: 200, body: TASKS } : { status: 404, body: {} })

describe('mothership_team：团队的文字版', () => {
  it('默认成员和任务都给：成员写在线、忙、离线的数量，每人一行；任务按列分组', async () => {
    const client = await clientFor(ok)
    const text = await teamReport(client, {})
    expect(text).toContain('成员（3 个：在线 1，忙 1，离线 1）')
    expect(text).toContain('- 小李的开发 · 忙 · 在做 REQ-001 · 开发 · [开发]')
    expect(text).toContain('- Zhang · 离线 · 张三 · [测试]')
    expect(text).toContain('任务（2 个）')
    expect(text).toContain('进行中（1）\n- 登录页改版（REQ-1） · REQ-1 · 李雷 · [开发 / web]')
    expect(text).toContain('等人（1）\n- 支付（REQ-2） · 等你确认 · [设计]')
    expect(text).not.toContain('完成（0）') // 空的列不写
  })

  it('只要成员 / 只要任务；范围和关键词原样传给母舰（成员默认看全部，任务默认只看和我有关的）', async () => {
    const client = await clientFor(ok)
    await teamReport(client, { view: 'members' })
    await teamReport(client, { view: 'tasks' })
    await teamReport(client, { view: 'tasks', filter: 'all', q: '登录' })
    expect(requests).toEqual(['/v1/panel/views/members?filter=all', '/v1/panel/views/tasks?filter=mine', `/v1/panel/views/tasks?filter=all&q=${encodeURIComponent('登录')}`])
  })

  it('没有数据时说一句话，不输出空表', async () => {
    const client = await clientFor(p => ({ status: 200, body: { rev: 'a', ...(p.endsWith('/tasks') ? { columns: COLUMNS } : {}), items: [] } }))
    const text = await teamReport(client, {})
    expect(text).toContain('成员：现在没有。')
    expect(text).toContain('任务：现在没有。')
  })

  it('母舰太旧（404）：说明需要升级，不抛错', async () => {
    const client = await clientFor(() => ({ status: 404, body: {} }))
    expect(await teamReport(client, {})).toContain('这个母舰还不支持')
  })

  it('其它错误（401 / 500）：写出状态码，让人知道去看 mothership_status', async () => {
    const client = await clientFor(() => ({ status: 500, body: {} }))
    expect(await teamReport(client, { view: 'members' })).toMatch(/成员：读不到（HTTP 500）/)
  })

  it('工具已经挂进本地工具清单，参数有 view / filter / q', () => {
    const tool = localTools().find(t => t.name === 'mothership_team')!
    expect(tool).toBeDefined()
    expect(Object.keys(teamTools()[0]!.inputSchema).sort()).toEqual(['filter', 'q', 'view'])
  })

  it('/team 命令文件：有说明、调用 mothership_team、把结果原样告诉用户', () => {
    const text = readFileSync(join(import.meta.dirname, '..', 'commands', 'team.md'), 'utf8')
    expect(text.startsWith('---\n')).toBe(true)
    expect(text.split('---')[1]).toMatch(/description:/)
    expect(text).toContain('mothership_team')
  })
})
