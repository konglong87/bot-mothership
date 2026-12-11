import { describe, expect, it } from 'vitest'
import type { Ctx } from '../src/collab/types.ts'
import { api, bots, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const admin: Ctx = { actor: { kind: 'person', id: 'lilei' } }
const person = (id: string) => ({ actor: { kind: 'person' as const, id } })
const add = (rig: Rig, token: string, text: string, scope?: Record<string, unknown>, topic = '经验') =>
  api(rig, 'POST', '/v1/memory/team/proposals', { token, body: { op: 'add', topic, text, ...(scope ? { scope } : {}), source: { kind: 'person', id: 'lilei' }, localRef: text } })

/** 一个 dev bot（li-dev），g/app 仓库带 backend 标签，一个开发交接已经派给它。 */
async function setup() {
  const rig = await startRig({ memoryApprovers: ['lilei'] })
  const { 'li-dev': dev } = await bots(rig, [['li-dev', 'dev', 'local', 'lilei']])
  await rig.m.refreshRoles()
  await rig.m.relaySettings.update('lilei', 'g/app', { tags: ['backend'] }, undefined, admin)
  const token = rig.tokens.get('li-dev')!
  const m = await rig.m.collab.store.put({ actor: { kind: 'bot', id: 'x' } }, { project: 'proj', workItem: 'W-1', type: 'design', content: '# 设计', repo: 'g/app' })
  const ref = `W-1/design@v${m.version}`
  await rig.m.collab.store.confirm(person('boss'), ref)
  await rig.m.collab.handoffs.create(person('boss'), { workItem: 'W-1', trigger: 'instant', to: { kind: 'bot', id: 'li-dev' }, artifactRefs: [ref] })
  return { rig, dev: dev!, token }
}
const pull = async (dev: Awaited<ReturnType<typeof setup>>['dev']) => (await dev.call('inbox_pull', { waitSeconds: 3 })).data.messages.find((x: { kind: string }) => x.kind === 'handoff')

describe('交接领取时附上适用的团队记忆', () => {
  it('只附有范围且命中的（全队的不附）；按「命中仓库 > 命中标签 > 只命中角色」排序；只有编号和标题，没有正文', async () => {
    const { rig, dev, token } = await setup()
    await add(rig, token, '全队的', undefined, '全队')
    await add(rig, token, '只命中角色', { roles: ['dev'] }, '角色')
    await add(rig, token, '命中标签', { tags: ['backend'] }, '标签')
    await add(rig, token, '命中仓库', { repos: ['g/app'] }, '仓库')
    await add(rig, token, '别的仓库', { repos: ['g/other'] }, '别的')
    await add(rig, token, '评审才用', { roles: ['review'] }, '评审')
    const h = await pull(dev)
    expect(h.memories).toEqual([
      { key: 'TM-4', topic: '仓库' },
      { key: 'TM-3', topic: '标签' },
      { key: 'TM-2', topic: '角色' }
    ])
    expect(JSON.stringify(h)).not.toContain('命中仓库"') // 正文不在信封里（只在标题里出现主题）
    expect(h.memories.every((m: Record<string, unknown>) => Object.keys(m).sort().join() === 'key,topic')).toBe(true)
    expect(h.memoriesHint).toContain('TM-4《仓库》、TM-3《标签》、TM-2《角色》')
    expect(h.memoriesHint).toContain('team_memory_get')
  })

  it('最多 5 条；同级新的在前', async () => {
    const { rig, dev, token } = await setup()
    for (let i = 0; i < 7; i++) await add(rig, token, `仓库经验 ${i}`, { repos: ['g/app'] }, `题 ${i}`)
    const h = await pull(dev)
    expect(h.memories.map((m: { topic: string }) => m.topic)).toEqual(['题 6', '题 5', '题 4', '题 3', '题 2'])
  })

  it('没有适用的：信封里没有 memories 这一项；不是交接的消息不附', async () => {
    const { rig, dev, token } = await setup()
    await add(rig, token, '全队的')
    await add(rig, token, '别的仓库', { repos: ['g/other'] })
    const h = await pull(dev)
    expect(h).not.toHaveProperty('memories')
    expect((await rig.m.audit.read()).some(e => e.kind === 'handoff.memories')).toBe(false)
  })

  it('改了范围以后，下次领取看到的是最新的（不存）；已删的不附', async () => {
    const { rig, token } = await setup()
    await add(rig, token, '甲', { repos: ['g/app'] }, '甲')
    await add(rig, token, '乙', { repos: ['g/app'] }, '乙')
    await rig.m.teamMemory.setScope('TM-1', { repos: ['g/other'] }, 'lilei', admin)
    await api(rig, 'POST', '/v1/memory/team/proposals', { token, body: { op: 'remove', key: 'TM-2', source: { kind: 'person', id: 'lilei' }, localRef: 'd' } })
    expect(await rig.m.teamMemory.forHandoff((await rig.m.registry.get('li-dev'))!, 'W-1')).toEqual([])
  })

  it('审计 handoff.memories 记交接编号和附了哪几个编号，不含正文', async () => {
    const { rig, dev, token } = await setup()
    await add(rig, token, '一条绝密正文', { repos: ['g/app'] })
    await pull(dev)
    const e = (await rig.m.audit.read()).find(x => x.kind === 'handoff.memories')!
    expect(e).toMatchObject({ bot: 'li-dev', workItem: 'W-1', keys: ['TM-1'], handoffId: expect.stringMatching(/^HO-/) })
    expect(JSON.stringify(e)).not.toContain('绝密')
  })
})

describe('team_memory_get', () => {
  it('读全文：ok 带 topic / text / scope / at；不存在 not_found；不适用 not_applicable；全队的能读', async () => {
    const { rig, dev, token } = await setup()
    await add(rig, token, '全队的', undefined, '全队')
    await add(rig, token, '本仓库的', { repos: ['g/app'] }, '本仓库')
    await add(rig, token, '别的仓库的', { repos: ['g/other'] }, '别的')
    await add(rig, token, '评审的', { roles: ['review'] }, '评审')
    await pull(dev) // 领取以后自动推出 g/app 这个仓库
    const r = (await dev.call('team_memory_get', { keys: ['TM-1', 'TM-2', 'TM-3', 'TM-4', 'TM-99'] })).data.memories
    expect(r[0]).toMatchObject({ key: 'TM-1', status: 'ok', text: '全队的' })
    expect(r[1]).toMatchObject({ key: 'TM-2', status: 'ok', topic: '本仓库', text: '本仓库的', scope: { repos: ['g/app'] } })
    expect(r[2]).toEqual({ key: 'TM-3', status: 'not_applicable' })
    expect(r[3]).toEqual({ key: 'TM-4', status: 'not_applicable' })
    expect(r[4]).toEqual({ key: 'TM-99', status: 'not_found' })
  })

  it('审计 memory.read 记读了哪几条（只算 ok 的），不含正文；一次最多 5 个；external 没有这个工具', async () => {
    const { rig, dev, token } = await setup()
    await add(rig, token, '一条绝密正文', { repos: ['g/app'] })
    await pull(dev)
    expect((await dev.call('team_memory_get', { keys: ['TM-1', 'TM-7'] })).isError).toBe(false)
    const e = (await rig.m.audit.read()).find(x => x.kind === 'memory.read')!
    expect(e).toMatchObject({ bot: 'li-dev', keys: ['TM-1', 'TM-7'], read: ['TM-1'] })
    expect(JSON.stringify(e)).not.toContain('绝密')
    expect((await dev.call('team_memory_get', { keys: ['a', 'b', 'c', 'd', 'e', 'f'] })).isError).toBe(true)
    expect((await dev.call('team_memory_get', { keys: [] })).isError).toBe(true)
    const { 'ext-bot': ext } = await bots(rig, [['ext-bot', 'dev', 'external', 'someone']])
    expect((await ext!.call('team_memory_get', { keys: ['TM-1'] })).isError).toBe(true)
  })
})

describe('后台交接列表：附了几条、读了几条', () => {
  it('领取后附过记忆的交接带 memories { keys, read }；接手 bot 读过以后 read 增加', async () => {
    const { rig, dev, token } = await setup()
    await add(rig, token, '甲', { repos: ['g/app'] })
    await add(rig, token, '乙', { repos: ['g/app'] })
    await pull(dev)
    const adminToken = (await rig.m.adminTokens.create('lilei')).token
    const list = () => api(rig, 'GET', '/admin/v1/handoffs', { token: adminToken })
    expect((await list()).body.handoffs[0].memories).toMatchObject({ keys: ['TM-2', 'TM-1'], read: 0 })
    await dev.call('team_memory_get', { keys: ['TM-1'] })
    rig.clock.ms += 21_000 // 缓存 20 秒
    expect((await list()).body.handoffs[0].memories.read).toBe(1)
  })

  it('没附过记忆的交接没有 memories 这一项', async () => {
    const { rig, dev } = await setup()
    await pull(dev)
    const adminToken = (await rig.m.adminTokens.create('lilei')).token
    expect((await api(rig, 'GET', '/admin/v1/handoffs', { token: adminToken })).body.handoffs[0]).not.toHaveProperty('memories')
  })
})
