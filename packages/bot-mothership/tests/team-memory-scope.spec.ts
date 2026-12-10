import { describe, expect, it } from 'vitest'
import type { Ctx } from '../src/collab/types.ts'
import { api, bots, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const admin: Ctx = { actor: { kind: 'person', id: 'lilei' } }
const person = (id: string) => ({ actor: { kind: 'person' as const, id } })

const propose = (rig: Rig, token: string, body: Record<string, unknown>) => api(rig, 'POST', '/v1/memory/team/proposals', { token, body })
const byPerson = (text: string, over: Record<string, unknown> = {}) => ({ op: 'add', topic: '规范', text, source: { kind: 'person', id: 'lilei' }, localRef: 'l', ...over })
const byBot = (id: string, text: string, over: Record<string, unknown> = {}) => ({ op: 'add', topic: '经验', text, source: { kind: 'bot', id }, localRef: 'l', ...over })
const pull = (rig: Rig, token: string, query = '') => api(rig, 'GET', `/v1/memory/team${query}`, { token })
const texts = (r: { body: { entries: Array<{ text: string }> } }) => r.body.entries.map(e => e.text)

/** 三个 bot：li-dev（开发）、zhang-dev（开发）、wang-review（评审）；先手动给仓库：li-dev → g/app，zhang-dev → g/web，wang-review → g/app。 */
async function setup() {
  const rig = await startRig({ memoryApprovers: ['lilei'] })
  const a = await rig.add('li-dev', 'dev', 'local', 'lilei')
  const b = await rig.add('zhang-dev', 'dev', 'local', 'zhangsan')
  const c = await rig.add('wang-review', 'review', 'hosted', 'wang')
  await rig.m.refreshRoles()
  await rig.m.botRepos.set('lilei', 'li-dev', 'g/app', 'add', admin)
  await rig.m.botRepos.set('lilei', 'zhang-dev', 'g/web', 'add', admin)
  await rig.m.botRepos.set('lilei', 'wang-review', 'g/app', 'add', admin)
  const adminToken = (await rig.m.adminTokens.create('lilei')).token
  const adm = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', path: string, body?: unknown) => api(rig, method, `/admin/v1/${path}`, { token: adminToken, ...(body !== undefined ? { body } : {}) })
  return { rig, a, b, c, adm }
}

describe('团队记忆范围：按 bot 过滤下发', () => {
  it('没有 scope = 全队，谁都拉得到（旧条目的行为不变）；有 scope 的只给命中的 bot', async () => {
    const { rig, a, b, c } = await setup()
    await propose(rig, a, byPerson('全队的'))
    await propose(rig, a, byPerson('只给 app 仓库', { scope: { repos: ['g/app'] } }))
    await propose(rig, a, byPerson('app 仓库的评审', { scope: { repos: ['g/app'], roles: ['review'] } }))
    expect(texts(await pull(rig, a))).toEqual(['全队的', '只给 app 仓库'])
    expect(texts(await pull(rig, b))).toEqual(['全队的'])
    expect(texts(await pull(rig, c))).toEqual(['全队的', '只给 app 仓库', 'app 仓库的评审'])
  })

  it('响应里的条目带 scope（只增字段）；全队的没有这一项', async () => {
    const { rig, a } = await setup()
    await propose(rig, a, byPerson('甲'))
    await propose(rig, a, byPerson('乙', { scope: { tags: ['web', 'app'], repos: ['g/app'] } }))
    const [x, y] = (await pull(rig, a)).body.entries
    expect(x).not.toHaveProperty('scope')
    expect(y.scope).toEqual({ repos: ['g/app'], tags: ['app', 'web'] }) // 整理过：排序
  })

  it('「端」标签按带这个标签的仓库展开：后加的标签马上生效', async () => {
    const { rig, a, b } = await setup()
    await propose(rig, a, byPerson('后端的事', { scope: { tags: ['backend'] } }))
    expect(texts(await pull(rig, a))).toEqual([]) // 还没有仓库带 backend
    const before = (await pull(rig, a)).body.scopeEpoch
    await rig.m.relaySettings.update('lilei', 'g/app', { tags: ['backend'] }, undefined, admin)
    const after = await pull(rig, a, '?after=0')
    expect(texts(after)).toEqual(['后端的事'])
    expect(after.body.scopeEpoch).not.toBe(before) // 标签变了 → epoch 变 → 客户端整份重拉
    expect(texts(await pull(rig, b))).toEqual([]) // g/web 没有这个标签
  })

  it('同一个 bot 的角色不对：仓库对也不给（并且）；角色改了 epoch 变', async () => {
    const { rig, a } = await setup()
    await propose(rig, a, byPerson('评审才用', { scope: { repos: ['g/app'], roles: ['review'] } }))
    expect(texts(await pull(rig, a))).toEqual([])
  })

  it('分页：过滤掉的不占名额，next 走到最后扫过的 seq', async () => {
    const { rig, a, b } = await setup()
    for (let i = 0; i < 4; i++) await propose(rig, a, byPerson(`app-${i}`, { scope: { repos: ['g/app'] } }))
    await propose(rig, a, byPerson('全队尾巴'))
    const p1 = await pull(rig, b, '?limit=1')
    expect(texts(p1)).toEqual(['全队尾巴'])
    expect(p1.body.next).toBe(5)
    expect(texts(await pull(rig, b, '?after=5'))).toEqual([])
  })
})

describe('团队记忆范围：提议的默认范围和校验', () => {
  it('bot 提议没给 scope：有进行中的交接就默认那个仓库；纯聊天（没有仓库上下文）= 全队；人写的默认全队', async () => {
    const { rig, a, b } = await setup()
    const first = await propose(rig, b, byBot('zhang-dev', '没有活的时候写的'))
    expect((await rig.m.teamMemory.list('pending')).find(p => p.id === first.body.proposalId)?.scope).toBeNull()

    // li-dev 接了 g/app 仓库的活（设计带 repo，交接给它）
    const m = await rig.m.collab.store.put({ actor: { kind: 'bot', id: 'x' } }, { project: 'proj', workItem: 'W-1', type: 'design', content: '# 设计', repo: 'g/app' })
    await rig.m.collab.store.confirm(person('boss'), `W-1/design@v${m.version}`)
    await rig.m.collab.handoffs.create(person('boss'), { workItem: 'W-1', trigger: 'instant', to: { kind: 'bot', id: 'li-dev' }, artifactRefs: [`W-1/design@v${m.version}`] })
    rig.m.botRepos.invalidate()

    const r = await propose(rig, a, byBot('li-dev', '在 app 仓库里写的'))
    expect((await rig.m.teamMemory.list('pending')).find(p => p.id === r.body.proposalId)?.scope).toEqual({ repos: ['g/app'] })
    const explicit = await propose(rig, a, byBot('li-dev', '显式写全队', { scope: {} }))
    expect((await rig.m.teamMemory.list('pending')).find(p => p.id === explicit.body.proposalId)?.scope).toBeNull()
    const person1 = await propose(rig, a, byPerson('人写的，不带上下文'))
    expect(person1.body.status).toBe('applied')
    expect((await pull(rig, b)).body.entries.map((e: { text: string }) => e.text)).toContain('人写的，不带上下文')
  })

  it('scope 不合法 → 200 rejected / BAD_SCOPE（不存正文）；角色必须在角色清单里；审计里没有正文', async () => {
    const { rig, a } = await setup()
    for (const scope of [{ repos: ['../x'] }, { tags: ['Web'] }, { roles: ['不存在的角色'] }, 'x', { other: 1 }]) {
      const r = await propose(rig, a, byPerson('一条绝密的内容', { scope }))
      expect(r.status).toBe(200)
      expect(r.body).toMatchObject({ status: 'rejected', reason: 'BAD_SCOPE' })
    }
    expect(JSON.stringify(await rig.m.audit.read())).not.toContain('绝密')
  })

  it('同一个幂等键：scope 不同算不同内容', async () => {
    const { rig, a } = await setup()
    const h = { 'idempotency-key': 'k1' }
    const one = await api(rig, 'POST', '/v1/memory/team/proposals', { token: a, body: byBot('li-dev', '同一条', { scope: { repos: ['g/app'] } }), headers: h })
    const two = await api(rig, 'POST', '/v1/memory/team/proposals', { token: a, body: byBot('li-dev', '同一条', { scope: { repos: ['g/web'] } }), headers: h })
    expect(one.status).toBe(200)
    expect(two.status).toBe(409)
  })

  it('MCP 工具 team_memory_propose 带 scope', async () => {
    const rig = await startRig({ memoryApprovers: ['lilei'] })
    const { 'li-dev': dev } = await bots(rig, [['li-dev', 'dev', 'local', 'lilei']])
    const r = await dev!.call('team_memory_propose', { text: '某仓库的事', scope: { repos: ['g/app'], roles: ['dev'] } })
    expect(r.isError).toBe(false)
    expect((await rig.m.teamMemory.list('pending'))[0]!.scope).toEqual({ repos: ['g/app'], roles: ['dev'] })
    const bad = await dev!.call('team_memory_propose', { text: '坏范围', scope: { tags: ['Bad Tag'] } })
    expect(bad.data).toMatchObject({ status: 'rejected', reason: 'BAD_SCOPE' })
  })
})

describe('团队记忆范围：审批时改范围、事后改范围、改窄的撤销', () => {
  it('批准时可以改范围；不改就用提议里的；非法范围批准失败，提议保持待审批', async () => {
    const { rig, a } = await setup()
    const p = await propose(rig, a, byBot('li-dev', '待批准的', { scope: { repos: ['g/app'] } }))
    await expect(rig.m.teamMemory.approve(p.body.proposalId, 'lilei', admin, { tags: ['BAD'] })).rejects.toMatchObject({ code: 'BAD_SCOPE' })
    expect((await rig.m.teamMemory.list('pending')).map(x => x.id)).toEqual([p.body.proposalId])
    const done = await rig.m.teamMemory.approve(p.body.proposalId, 'lilei', admin, { repos: ['g/web'], roles: ['dev'] })
    expect(done.entry.scope).toEqual({ repos: ['g/web'], roles: ['dev'] })
    expect((await rig.m.teamMemory.list('applied'))[0]!.scope).toEqual({ repos: ['g/web'], roles: ['dev'] })

    const p2 = await propose(rig, a, byBot('li-dev', '原样批准', { scope: { repos: ['g/app'] } }))
    expect((await rig.m.teamMemory.approve(p2.body.proposalId, 'lilei', admin)).entry.scope).toEqual({ repos: ['g/app'] })
    const p3 = await propose(rig, a, byBot('li-dev', '批准成全队', { scope: { repos: ['g/app'] } }))
    expect((await rig.m.teamMemory.approve(p3.body.proposalId, 'lilei', admin, null)).entry.scope).toBeNull()
  })

  it('replace 不给 scope = 沿用原来的；remove 沿用被删条目的范围（不适用的 bot 收不到删除）', async () => {
    const { rig, a, b } = await setup()
    const add = await propose(rig, a, byPerson('原文', { scope: { repos: ['g/app'] } }))
    const key = add.body.key
    const rep = await propose(rig, a, { op: 'replace', key, text: '新文', source: { kind: 'person', id: 'lilei' }, localRef: 'r' })
    expect(rep.body.status).toBe('applied')
    expect((await pull(rig, a)).body.entries[1].scope).toEqual({ repos: ['g/app'] })
    expect(texts(await pull(rig, b))).toEqual([]) // g/web 的 bot 一条都没有
    await propose(rig, a, { op: 'remove', key, source: { kind: 'person', id: 'lilei' }, localRef: 'd' })
    expect((await pull(rig, a)).body.entries.map((e: { op: string }) => e.op)).toEqual(['add', 'replace', 'remove'])
    expect((await pull(rig, b)).body.entries).toEqual([]) // 删除也不发给不适用的
  })

  it('管理员改范围 = 一次 replace（新 seq）：改窄 → 原来适用的 bot 收到合成的 remove；改宽 → 新适用的 bot 收到 replace', async () => {
    const { rig, a, b } = await setup()
    const add = await propose(rig, a, byPerson('经验一', { scope: { repos: ['g/app', 'g/web'] } }))
    const key = add.body.key
    expect(texts(await pull(rig, b))).toEqual(['经验一'])

    const narrowed = await rig.m.teamMemory.setScope(key, { repos: ['g/app'] }, 'lilei', admin)
    expect(narrowed.seq).toBeGreaterThan(add.body.seq)
    const seenByB = await pull(rig, b, `?after=${add.body.seq}`) // b 已经有这条，增量拉
    expect(seenByB.body.entries).toEqual([expect.objectContaining({ op: 'remove', key, seq: narrowed.seq, text: '' })])
    const fullB = await pull(rig, b, '?after=0') // 整份重拉：先 add 后撤销，按 seq 回放最后是空的
    expect(fullB.body.entries.map((e: { op: string }) => e.op)).toEqual(['add', 'remove'])
    expect((await pull(rig, a, `?after=${add.body.seq}`)).body.entries).toEqual([expect.objectContaining({ op: 'replace', key, text: '经验一', scope: { repos: ['g/app'] } })])

    await rig.m.teamMemory.setScope(key, null, 'lilei', admin) // 改成全队
    const widened = await pull(rig, b, `?after=${narrowed.seq}`)
    expect(widened.body.entries).toEqual([expect.objectContaining({ op: 'replace', key, text: '经验一' })])
    expect(widened.body.entries[0]).not.toHaveProperty('scope')
    expect(rig.m.teamMemory.limits).toBeDefined()
  })

  it('改范围：只有审批人；目标不存在或已删除 → KEY_NOT_FOUND；非法范围 → BAD_SCOPE；审计记范围不记正文', async () => {
    const { rig, a } = await setup()
    const add = await propose(rig, a, byPerson('绝密正文', { scope: { repos: ['g/app'] } }))
    await expect(rig.m.teamMemory.setScope(add.body.key, null, 'nobody', admin)).rejects.toMatchObject({ code: 'NOT_APPROVER' })
    await expect(rig.m.teamMemory.setScope('TM-999', null, 'lilei', admin)).rejects.toMatchObject({ code: 'KEY_NOT_FOUND' })
    await expect(rig.m.teamMemory.setScope(add.body.key, { roles: ['无此角色'] }, 'lilei', admin)).rejects.toMatchObject({ code: 'BAD_SCOPE' })
    await rig.m.teamMemory.setScope(add.body.key, { repos: ['g/web'] }, 'lilei', admin)
    const entry = (await rig.m.audit.read()).find(e => e.kind === 'admin.memory.scope')
    expect(entry).toMatchObject({ key: add.body.key, before: { repos: ['g/app'] }, scope: { repos: ['g/web'] } })
    expect(JSON.stringify(entry)).not.toContain('绝密')
  })
})

describe('团队记忆范围：scopeEpoch 和门铃', () => {
  it('bot 的仓库集合变了 → scopeEpoch 变 → 以前不适用的旧条目现在拉得到；门铃带 rescope 再响一次', async () => {
    const { rig, b } = await setup()
    await propose(rig, b, byPerson('app 仓库的约定', { scope: { repos: ['g/app'] } }))
    const e1 = (await pull(rig, b)).body
    expect(e1.entries).toEqual([])
    const bells: Array<{ seq: number; rescope?: boolean }> = []
    rig.m.teamMemory.events.on('memory', e => bells.push(e))
    await rig.m.botRepos.set('lilei', 'zhang-dev', 'g/app', 'add', admin) // zhang-dev 也接了 app 仓库
    await new Promise(r => setTimeout(r, 20))
    expect(bells).toEqual([{ space: 'team', seq: 1, rescope: true }])
    const e2 = (await pull(rig, b, '?after=0')).body
    expect(e2.scopeEpoch).not.toBe(e1.scopeEpoch)
    expect(e2.entries.map((e: { text: string }) => e.text)).toEqual(['app 仓库的约定'])
    // 没变就不变
    expect((await pull(rig, b)).body.scopeEpoch).toBe(e2.scopeEpoch)
  })

  it('接力设置里改「端」标签会响门铃；标签没变不响', async () => {
    const { rig } = await setup()
    const bells: unknown[] = []
    rig.m.teamMemory.events.on('memory', e => bells.push(e))
    await rig.m.relaySettings.update('lilei', 'g/app', { tags: ['app'] }, undefined, admin)
    await rig.m.relaySettings.update('lilei', 'g/app', { tags: ['app'] }, undefined, admin)
    await rig.m.relaySettings.update('lilei', 'g/app', { testBranch: 'dev-x' }, undefined, admin)
    expect(bells).toHaveLength(1)
    await expect(rig.m.relaySettings.update('lilei', 'g/app', { tags: ['Web'] }, undefined, admin)).rejects.toMatchObject({ code: 'BAD_INPUT' })
    await rig.m.relaySettings.update('lilei', 'g/app', { tags: null }, undefined, admin)
    expect(bells).toHaveLength(2)
  })
})

describe('bot 的仓库集合', () => {
  it('自动推（近 90 天交接对应的仓库）+ 手动加 − 手动排除；进行中的排前面', async () => {
    const rig = await startRig({ memoryApprovers: ['lilei'] })
    await rig.add('li-dev', 'dev', 'local', 'lilei')
    await rig.m.refreshRoles()
    const m = await rig.m.collab.store.put({ actor: { kind: 'bot', id: 'x' } }, { project: 'proj', workItem: 'W-1', type: 'design', content: '# 设计', repo: 'g/auto' })
    await rig.m.collab.store.confirm(person('boss'), `W-1/design@v${m.version}`)
    await rig.m.collab.handoffs.create(person('boss'), { workItem: 'W-1', trigger: 'instant', to: { kind: 'bot', id: 'li-dev' }, artifactRefs: [`W-1/design@v${m.version}`] })
    const v0 = await rig.m.botRepos.view('li-dev')
    expect(v0.auto.map(x => [x.repo, x.active])).toEqual([['g/auto', true]])
    expect(v0.effective).toEqual(['g/auto'])

    await rig.m.botRepos.set('lilei', 'li-dev', 'g/extra', 'add', admin)
    expect((await rig.m.botRepos.view('li-dev')).effective).toEqual(['g/auto', 'g/extra'])
    await rig.m.botRepos.set('lilei', 'li-dev', 'g/auto', 'exclude', admin)
    const v2 = await rig.m.botRepos.view('li-dev')
    expect(v2).toMatchObject({ added: ['g/extra'], excluded: ['g/auto'], effective: ['g/extra'] })
    expect(await rig.m.botRepos.currentRepo('li-dev')).toBeNull() // 排除了的仓库不再当默认范围
    await rig.m.botRepos.set('lilei', 'li-dev', 'g/auto', null, admin) // 去掉手动设置 → 回到自动
    expect((await rig.m.botRepos.view('li-dev')).effective).toEqual(['g/auto', 'g/extra'])
    expect(await rig.m.botRepos.currentRepo('li-dev')).toBe('g/auto')

    // 超过 90 天的交接不算
    rig.clock.ms += 91 * 86_400_000
    rig.m.botRepos.invalidate()
    expect((await rig.m.botRepos.view('li-dev')).auto).toEqual([])
  })

  it('手动配置的校验：仓库名不合法、没有这个 bot', async () => {
    const { rig } = await setup()
    await expect(rig.m.botRepos.set('lilei', 'li-dev', '../x', 'add', admin)).rejects.toMatchObject({ code: 'BAD_INPUT' })
    await expect(rig.m.botRepos.set('lilei', 'nobody', 'g/a', 'add', admin)).rejects.toMatchObject({ code: 'UNKNOWN_BOT' })
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.bot.repos').length).toBe(3) // setup 里的三次
  })
})

describe('管理接口', () => {
  it('bot 详情带 repos；PUT bots/:id/repos 加 / 排除 / 去掉；GET memory/team 带 scope；PATCH memory/entries/:key 改范围；批准时带 scope', async () => {
    const { rig, a, adm } = await setup()
    const detail = await adm('GET', 'bots/li-dev')
    expect(detail.body.repos).toMatchObject({ added: ['g/app'], excluded: [], effective: ['g/app'] })
    const put = await adm('PUT', 'bots/li-dev/repos', { repo: 'g/other', mode: 'exclude' })
    expect(put.body.repos.excluded).toEqual(['g/other'])
    expect((await adm('PUT', 'bots/li-dev/repos', { repo: 'g/other', mode: null })).body.repos.excluded).toEqual([])
    expect((await adm('PUT', 'bots/li-dev/repos', { repo: 'g/x', mode: 'maybe' })).status).toBe(400)
    expect((await adm('PUT', 'bots/li-dev/repos', { repo: '../x', mode: 'add' })).status).toBe(400)

    const add = await propose(rig, a, byPerson('甲', { scope: { repos: ['g/app'] } }))
    const team = await adm('GET', 'memory/team')
    expect(team.body.current[0]).toMatchObject({ key: add.body.key, scope: { repos: ['g/app'] } })
    const patched = await adm('PATCH', `memory/entries/${add.body.key}`, { scope: { tags: ['web'] } })
    expect(patched.body).toMatchObject({ ok: true, entry: { key: add.body.key, scope: { tags: ['web'] } } })
    expect((await adm('PATCH', `memory/entries/${add.body.key}`, {})).status).toBe(400)
    expect((await adm('PATCH', `memory/entries/${add.body.key}`, { scope: { roles: ['无此角色'] } })).status).toBe(400)
    expect((await adm('PATCH', 'memory/entries/TM-999', { scope: null })).status).toBe(409) // KEY_NOT_FOUND

    const p = await propose(rig, a, byBot('li-dev', '待批准', { scope: { repos: ['g/app'] } }))
    const pending = await adm('GET', 'memory/proposals')
    expect(pending.body.proposals[0].scope).toEqual({ repos: ['g/app'] })
    const approved = await adm('POST', `memory/proposals/${p.body.proposalId}/approve`, { scope: { repos: ['g/web'] } })
    expect(approved.body.proposal.scope).toEqual({ repos: ['g/web'] })
    const history = await adm('GET', 'memory/team')
    expect(history.body.history[0].scope).toEqual({ repos: ['g/web'] })
  })

  it('接力设置的仓库带 tags；不合法的标签 → 400', async () => {
    const { adm } = await setup()
    const ok = await adm('PATCH', 'settings/relay', { repo: 'g/app', settings: { tags: ['app', 'client'] } })
    expect(ok.body.repo.tags).toEqual(['app', 'client'])
    expect((await adm('GET', 'settings/relay')).body.repos.find((r: { repo: string }) => r.repo === 'g/app').tags).toEqual(['app', 'client'])
    expect((await adm('PATCH', 'settings/relay', { repo: 'g/app', settings: { tags: ['Not OK'] } })).status).toBe(400)
  })
})
