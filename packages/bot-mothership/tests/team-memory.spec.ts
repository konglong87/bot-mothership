import { describe, expect, it } from 'vitest'
import type { Ctx } from '../src/collab/types.ts'
import { TeamMemory } from '../src/team-memory.ts'
import { api, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'
import { openPush } from './sse.ts'

const admin: Ctx = { actor: { kind: 'person', id: 'lilei' } }
const SECRET = '部署用的 sk-abcdefghijklmnopqrstuvwxyz1234'

const propose = (rig: Rig, token: string, body: Record<string, unknown>, idempotencyKey?: string) =>
  api(rig, 'POST', '/v1/memory/team/proposals', { token, body, ...(idempotencyKey ? { headers: { 'idempotency-key': idempotencyKey } } : {}) })
const byPerson = (text: string, over: Record<string, unknown> = {}) => ({ space: 'team', op: 'add', topic: '规范', text, source: { kind: 'person', id: 'lilei' }, localRef: 'local-1', ...over })
const byBot = (id: string, text: string, over: Record<string, unknown> = {}) => ({ space: 'team', op: 'add', topic: '经验', text, source: { kind: 'bot', id }, localRef: 'local-2', ...over })
const entries = (rig: Rig, token: string, query = '') => api(rig, 'GET', `/v1/memory/team${query}`, { token })
const rig2 = async (over: Parameters<typeof startRig>[0] = {}) => {
  const rig = await startRig({ memoryApprovers: ['lilei'], ...over })
  const a = await rig.add('li-dev', 'dev', 'local', 'lilei')
  const b = await rig.add('zhang-dev', 'dev', 'local', 'zhangsan')
  return { rig, a, b }
}

describe('团队记忆：人写的直接生效', () => {
  it('source.kind=person → applied，返回 seq 和母舰分配的编号；所有成员按 seq 拉到同样的条目；审计只记元数据（没有正文）', async () => {
    const { rig, a, b } = await rig2()
    const r = await propose(rig, a, byPerson('提交前先跑 pnpm test'))
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ status: 'applied', seq: 1 })
    expect(r.body.key).toBe('TM-1')
    expect(r.body.proposalId).toMatch(/^TMP-/)

    const got = await entries(rig, b) // 另一个成员的 bot 也能拉到
    expect(got.status).toBe(200)
    expect(got.body).toEqual({
      entries: [{ seq: 1, op: 'add', key: 'TM-1', topic: '规范', text: '提交前先跑 pnpm test', by: 'person:lilei', approvedBy: 'person:lilei', at: new Date(rig.clock.ms).toISOString(), proposalId: r.body.proposalId, via: 'li-dev' }],
      next: 1,
      scopeEpoch: expect.any(String)
    })
    const audit = await rig.m.audit.read()
    expect(audit.filter(e => e.kind.startsWith('memory.')).map(e => e.kind)).toEqual(['memory.propose', 'memory.apply.self_declared']) // 自报为 person 的自动生效单独一种事件
    expect(audit.find(e => e.kind === 'memory.apply.self_declared')).toMatchObject({ actor: { id: 'li-dev' }, proposal: r.body.proposalId, seq: 1, key: 'TM-1', declaredPerson: 'lilei', via: 'li-dev', trust: 'local', localRef: 'local-1' })
    expect(audit.find(e => e.kind === 'memory.propose')).toMatchObject({ actor: { id: 'li-dev' }, proposal: r.body.proposalId, op: 'add', via: 'li-dev', by: 'person:lilei', status: 'applied', localRef: 'local-1', textChars: 15 })
    expect(JSON.stringify(audit)).not.toContain('pnpm test')
  })

  it('topic 不填 → general；hosted 令牌也能提交人写的', async () => {
    const { rig } = await rig2()
    const h = await rig.add('review-bot', 'review', 'hosted', 'lead')
    const r = await propose(rig, h, { op: 'add', text: '评审看 diff 不看描述', source: { kind: 'person', id: 'lead' }, localRef: 'x' })
    expect(r.body.status).toBe('applied')
    expect((await entries(rig, h)).body.entries[0]).toMatchObject({ topic: 'general', by: 'person:lead', via: 'review-bot' })
  })

  it('并发提交：每条都生效，seq 和编号互不重复', async () => {
    const { rig, a } = await rig2()
    const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => propose(rig, a, byPerson(`第 ${i} 条`, { localRef: `l${i}` }))))
    expect(rs.every(r => r.body.status === 'applied')).toBe(true)
    expect(new Set(rs.map(r => r.body.seq)).size).toBe(8)
    expect(new Set(rs.map(r => r.body.key)).size).toBe(8)
    expect((await entries(rig, a)).body.entries).toHaveLength(8)
  })
})

describe('团队记忆：bot 写的要人批准', () => {
  it('source.kind=bot → pending（不下发）；审批人批准 → 进入条目、门铃响、通知提议 bot 的主人；批准人记在 approvedBy', async () => {
    const { rig, a } = await rig2()
    const r = await propose(rig, a, byBot('li-dev', '部署前要先通知 QA'))
    expect(r.body).toEqual({ proposalId: expect.stringMatching(/^TMP-/), status: 'pending', key: null })
    expect((await entries(rig, a)).body).toEqual({ entries: [], next: 0, scopeEpoch: expect.any(String) })
    expect((await rig.m.teamMemory.list()).map(p => p.id)).toEqual([r.body.proposalId])

    const done = await rig.m.teamMemory.approve(r.body.proposalId, 'lilei', admin)
    expect(done.entry).toMatchObject({ seq: 1, key: 'TM-1', op: 'add', by: 'bot:li-dev', approvedBy: 'person:lilei', via: 'li-dev' })
    expect((await entries(rig, a)).body.entries[0]).toMatchObject({ seq: 1, key: 'TM-1', text: '部署前要先通知 QA', by: 'bot:li-dev', approvedBy: 'person:lilei', proposalId: r.body.proposalId })
    expect(await rig.m.teamMemory.list()).toEqual([]) // 待审批的没了
    expect((await rig.m.teamMemory.list('applied'))[0]).toMatchObject({ status: 'applied', key: 'TM-1', seq: 1, decidedBy: 'lilei' })

    const inbox = await rig.m.mailbox.personInbox('lilei') // li-dev 的主人是 lilei
    expect(inbox).toHaveLength(1)
    expect(inbox[0]).toMatchObject({ from: 'system', kind: 'notify' })
    expect(inbox[0]!.body).toContain(r.body.proposalId)
    expect(inbox[0]!.body).toContain('批准')
    const audit = await rig.m.audit.read()
    expect(audit.filter(e => e.kind === 'memory.apply').at(-1)).toMatchObject({ actor: { kind: 'person', id: 'lilei' }, proposal: r.body.proposalId, approvedBy: 'person:lilei', seq: 1 })
    expect(audit.some(e => e.kind === 'memory.apply.self_declared')).toBe(false) // bot 写的经审批人批准，不是自报
  })

  it('bot 提议的 by 永远是令牌对应的 bot（source.id 填别人的也没用），不能冒充；批准人通知的是提议 bot 的主人，不是批准人', async () => {
    const { rig, b } = await rig2({ memoryApprovers: ['lilei', 'zhangsan'] })
    const r = await propose(rig, b, byBot('li-dev', '我是 zhang-dev，但声称是 li-dev')) // zhang-dev 的令牌
    await rig.m.teamMemory.approve(r.body.proposalId, 'lilei', admin)
    expect((await entries(rig, b)).body.entries[0]).toMatchObject({ by: 'bot:zhang-dev', via: 'zhang-dev' })
    expect(await rig.m.mailbox.personInbox('zhangsan')).toHaveLength(1) // 通知 zhang-dev 的主人
    expect(await rig.m.mailbox.personInbox('lilei')).toHaveLength(0)
  })

  it('拒绝：带理由，通知主人，不进条目；拒绝或批准过的不能再处理；理由太长不行', async () => {
    const { rig, a } = await rig2()
    const r = await propose(rig, a, byBot('li-dev', '这条不对'))
    await expect(rig.m.teamMemory.reject(r.body.proposalId, 'lilei', 'x'.repeat(201), admin)).rejects.toMatchObject({ code: 'BAD_INPUT' })
    const rejected = await rig.m.teamMemory.reject(r.body.proposalId, 'lilei', '和现有规范冲突', admin)
    expect(rejected).toMatchObject({ status: 'rejected', reason: '和现有规范冲突', decidedBy: 'lilei', text: null }) // 拒绝后正文也不留
    expect((await entries(rig, a)).body.entries).toEqual([])
    expect((await rig.m.mailbox.personInbox('lilei'))[0]!.body).toMatch(/拒绝.*和现有规范冲突/)
    await expect(rig.m.teamMemory.approve(r.body.proposalId, 'lilei', admin)).rejects.toMatchObject({ code: 'NOT_PENDING' })
    await expect(rig.m.teamMemory.reject(r.body.proposalId, 'lilei', undefined, admin)).rejects.toMatchObject({ code: 'NOT_PENDING' })
    await expect(rig.m.teamMemory.approve('TMP-nope', 'lilei', admin)).rejects.toMatchObject({ code: 'UNKNOWN_PROPOSAL' })
    expect((await rig.m.audit.read()).find(e => e.kind === 'memory.reject')).toMatchObject({ proposal: r.body.proposalId, rejectedBy: 'lilei', reason: '和现有规范冲突' })
  })

  it('只有配置里的审批人能批准 / 拒绝；没配置审批人 = 谁都不能；失败写审计，提议保持待审批', async () => {
    const { rig, a } = await rig2()
    const r = await propose(rig, a, byBot('li-dev', '待批'))
    await expect(rig.m.teamMemory.approve(r.body.proposalId, 'mallory', admin)).rejects.toMatchObject({ code: 'NOT_APPROVER' })
    await expect(rig.m.teamMemory.reject(r.body.proposalId, 'li-dev', undefined, admin)).rejects.toMatchObject({ code: 'NOT_APPROVER' }) // 提议人自己也不行
    expect((await rig.m.teamMemory.list()).map(p => p.status)).toEqual(['pending'])
    expect((await rig.m.audit.read()).filter(e => e.kind === 'memory.denied' && e.reason === 'NOT_APPROVER')).toHaveLength(2)

    const none = await startRig() // 没配置审批人
    const t = await none.add('li-dev', 'dev')
    const p = await propose(none, t, byBot('li-dev', '待批'))
    await expect(none.m.teamMemory.approve(p.body.proposalId, 'lilei', admin)).rejects.toThrow(/memoryApprovers/)
  })
})

describe('团队记忆：改和删', () => {
  it('replace 沿用编号和话题、remove 留下一条删除记录；拉取方按 seq 回放就能得到当前状态', async () => {
    const { rig, a } = await rig2()
    const one = (await propose(rig, a, byPerson('甲', { topic: '规范' }))).body
    const two = (await propose(rig, a, byPerson('乙'))).body
    const rep = await propose(rig, a, { op: 'replace', key: one.key, text: '甲（改）', source: { kind: 'person', id: 'lilei' }, localRef: 'x' })
    expect(rep.body).toMatchObject({ status: 'applied', key: one.key, seq: 3 })
    const del = await propose(rig, a, { op: 'remove', key: two.key, source: { kind: 'person', id: 'lilei' }, localRef: 'y' })
    expect(del.body).toMatchObject({ status: 'applied', key: two.key, seq: 4 })
    const all = (await entries(rig, a)).body.entries as Array<{ seq: number; op: string; key: string; topic: string; text: string }>
    expect(all.map(e => [e.seq, e.op, e.key, e.topic, e.text])).toEqual([
      [1, 'add', one.key, '规范', '甲'],
      [2, 'add', two.key, '规范', '乙'],
      [3, 'replace', one.key, '规范', '甲（改）'], // 话题沿用
      [4, 'remove', two.key, '规范', '']
    ])
  })

  it('改或删不存在的、已经删掉的编号 → rejected / KEY_NOT_FOUND（200，不进条目）', async () => {
    const { rig, a } = await rig2()
    const one = (await propose(rig, a, byPerson('甲'))).body
    await propose(rig, a, { op: 'remove', key: one.key, source: { kind: 'person', id: 'lilei' }, localRef: 'x' })
    for (const key of ['TM-999', one.key]) {
      const r = await propose(rig, a, { op: 'replace', key, text: '改它', source: { kind: 'person', id: 'lilei' }, localRef: 'x' })
      expect(r.status).toBe(200)
      expect(r.body).toMatchObject({ status: 'rejected', reason: 'KEY_NOT_FOUND', key })
    }
    expect((await entries(rig, a)).body.entries).toHaveLength(2) // 一条 add + 一条 remove
  })

  it('待批准的 replace，批准前目标被删了 → 批准失败（KEY_NOT_FOUND），提议保持待审批，可以拒绝', async () => {
    const { rig, a } = await rig2()
    const one = (await propose(rig, a, byPerson('甲'))).body
    const rep = await propose(rig, a, byBot('li-dev', '甲（bot 改）', { op: 'replace', key: one.key }))
    expect(rep.body.status).toBe('pending')
    await propose(rig, a, { op: 'remove', key: one.key, source: { kind: 'person', id: 'lilei' }, localRef: 'x' })
    await expect(rig.m.teamMemory.approve(rep.body.proposalId, 'lilei', admin)).rejects.toMatchObject({ code: 'KEY_NOT_FOUND' })
    expect((await rig.m.teamMemory.list()).map(p => p.id)).toEqual([rep.body.proposalId])
    expect((await rig.m.teamMemory.reject(rep.body.proposalId, 'lilei', '目标已删除', admin)).status).toBe('rejected')
  })
})

describe('团队记忆：规则在母舰执行', () => {
  it('正文超长 → rejected / TEXT_TOO_LONG；话题超长 → TOPIC_TOO_LONG；刚好在上限的可以；被拒绝的不存正文', async () => {
    const { rig, a } = await rig2()
    expect((await propose(rig, a, byPerson('长'.repeat(500)))).body.status).toBe('applied')
    const big = '长'.repeat(501)
    const r = await propose(rig, a, byPerson(big))
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ status: 'rejected', reason: 'TEXT_TOO_LONG', key: null })
    expect(await rig.m.store.teamMemory.getProposal(r.body.proposalId)).toMatchObject({ status: 'rejected', text: null, decidedBy: 'mothership' })
    expect((await propose(rig, a, byPerson('短', { topic: '题'.repeat(61) }))).body).toMatchObject({ status: 'rejected', reason: 'TOPIC_TOO_LONG' })
    expect((await entries(rig, a)).body.entries).toHaveLength(1)
    expect(JSON.stringify(await rig.m.audit.read())).not.toContain(big)
  })

  it('像密钥的正文 → rejected / LOOKS_SECRET；正文不存进数据库、不进审计；bot 写的也一样（根本进不了待审批）', async () => {
    const { rig, a } = await rig2()
    const r = await propose(rig, a, byPerson(SECRET))
    expect(r.body).toMatchObject({ status: 'rejected', reason: 'LOOKS_SECRET' })
    const viaBot = await propose(rig, a, byBot('li-dev', SECRET))
    expect(viaBot.body).toMatchObject({ status: 'rejected', reason: 'LOOKS_SECRET' })
    expect(await rig.m.teamMemory.list()).toEqual([])
    for (const id of [r.body.proposalId, viaBot.body.proposalId]) expect((await rig.m.store.teamMemory.getProposal(id))!.text).toBeNull()
    expect(JSON.stringify(await rig.m.audit.read())).not.toContain('sk-abcdefgh')
    // 话题里夹带密钥也不行
    expect((await propose(rig, a, byPerson('正常的话', { topic: 'token=abcdef0123456789abcdef' }))).body.reason).toBe('LOOKS_SECRET')
  })

  it('每个 bot 每 24 小时最多 N 条提议（被规则拒绝的也算）；别的 bot 不受影响；过了 24 小时恢复；超限 → 429 quota_exceeded', async () => {
    const { rig, a, b } = await rig2({ teamMemory: { maxProposalsPerDay: 3 } })
    await propose(rig, a, byPerson('一'))
    await propose(rig, a, byPerson(SECRET)) // 被拒绝的也计数
    await propose(rig, a, byBot('li-dev', '三'))
    const over = await propose(rig, a, byPerson('四'))
    expect(over.status).toBe(429)
    expect(over.body.error).toBe('quota_exceeded')
    expect((await propose(rig, b, byPerson('别的 bot 的第一条'))).status).toBe(200)
    expect((await rig.m.audit.read()).find(e => e.kind === 'memory.denied' && e.reason === 'QUOTA_EXCEEDED')).toMatchObject({ actor: { id: 'li-dev' }, limit: 3 })
    rig.clock.ms += 24 * 3600_000 + 1000
    expect((await propose(rig, a, byPerson('四'))).status).toBe(200)
  })

  it('请求格式：缺 text、add 带 key、replace / remove 不带 key、不认识的 op / space / source、非法 key 或控制字符、不是 JSON → 400', async () => {
    const { rig, a } = await rig2()
    const cases: Array<Record<string, unknown>> = [
      byPerson('x', { text: undefined }),
      byPerson('   '),
      byPerson('x', { key: 'TM-1' }),
      byPerson('x', { op: 'replace' }),
      byPerson('x', { op: 'remove' }),
      byPerson('x', { op: 'move' }),
      byPerson('x', { source: { kind: 'robot', id: 'x' } }),
      byPerson('x', { source: { kind: 'person', id: '../x' } }),
      byPerson('x', { source: undefined }),
      byPerson('x', { op: 'replace', key: 'bad key' }),
      byPerson('带控制字符\u0007的'),
      byPerson('x', { topic: '话题\u001b[0m' }),
      byPerson('x', { localRef: 'l'.repeat(201) })
    ]
    for (const body of cases) expect((await propose(rig, a, body)).status, JSON.stringify(body)).toBe(400)
    expect((await propose(rig, a, byPerson('x', { space: 'role:dev' }))).body.error).toBe('unsupported_space')
    expect((await api(rig, 'POST', '/v1/memory/team/proposals', { token: a, rawBody: '不是 json' })).status).toBe(400)
    expect((await propose(rig, a, byPerson('x'), 'bad key!')).status).toBe(400)
    expect((await propose(rig, a, byPerson('x'), 'k'.repeat(101))).status).toBe(400)
    expect((await entries(rig, a)).body.entries).toEqual([]) // 格式错的不留痕迹（不占提议数、不进库）
    expect(await rig.m.store.teamMemory.countProposalsSince('li-dev', '2000-01-01T00:00:00.000Z')).toBe(0)
  })

  it('幂等：同一个 Idempotency-Key 同样内容重复提交 → 同一个 proposalId（duplicate: true），不重复生效、不占提议数；同键不同内容 → 409；键按 bot 隔离', async () => {
    const { rig, a, b } = await rig2({ teamMemory: { maxProposalsPerDay: 2 } })
    const first = await propose(rig, a, byPerson('只记一次'), 'k-1')
    expect(first.body).toMatchObject({ status: 'applied', seq: 1 })
    expect(first.body.duplicate).toBeUndefined()
    for (let i = 0; i < 3; i += 1) {
      const again = await propose(rig, a, byPerson('只记一次'), 'k-1')
      expect(again.status).toBe(200)
      expect(again.body).toMatchObject({ proposalId: first.body.proposalId, status: 'applied', key: first.body.key, seq: 1, duplicate: true })
    }
    expect((await entries(rig, a)).body.entries).toHaveLength(1)
    expect(await rig.m.store.teamMemory.countProposalsSince('li-dev', '2000-01-01T00:00:00.000Z')).toBe(1)
    const conflict = await propose(rig, a, byPerson('内容变了'), 'k-1')
    expect(conflict.status).toBe(409)
    expect(conflict.body.error).toBe('idempotency_conflict')
    expect((await propose(rig, b, byPerson('另一个 bot 用同一个键'), 'k-1')).body.status).toBe('applied') // 键按 bot 隔离
    // 待审批的提议重复提交，状态随时间变化：批准以后再重复提交，看到的是 applied
    const pend = await propose(rig, b, byBot('zhang-dev', '待批'), 'k-2')
    expect(pend.body.status).toBe('pending')
    await rig.m.teamMemory.approve(pend.body.proposalId, 'lilei', admin)
    expect((await propose(rig, b, byBot('zhang-dev', '待批'), 'k-2')).body).toMatchObject({ proposalId: pend.body.proposalId, status: 'applied', duplicate: true })
    // 超过提议数上限以后，重复提交也还能拿到之前的结果（不是 429）
    expect((await propose(rig, a, byPerson('只记一次'), 'k-1')).status).toBe(200)
  })
})

describe('团队记忆：拉取', () => {
  it('after / limit 分页，next 是最后一条的 seq（没有新条目时保持 after）；非法参数 → 400；space 只认 team', async () => {
    const { rig, a } = await rig2()
    for (let i = 1; i <= 5; i += 1) await propose(rig, a, byPerson(`第 ${i} 条`, { localRef: `l${i}` }))
    const p1 = (await entries(rig, a, '?limit=2')).body
    expect(p1.entries.map((e: { seq: number }) => e.seq)).toEqual([1, 2])
    expect(p1.next).toBe(2)
    const p2 = (await entries(rig, a, `?after=${p1.next}&limit=2`)).body
    expect(p2.entries.map((e: { seq: number }) => e.seq)).toEqual([3, 4])
    const p3 = (await entries(rig, a, `?after=${p2.next}&limit=2&space=team`)).body
    expect(p3).toMatchObject({ next: 5 })
    expect(p3.entries).toHaveLength(1)
    expect((await entries(rig, a, '?after=5')).body).toEqual({ entries: [], next: 5, scopeEpoch: expect.any(String) })
    expect((await entries(rig, a, '?after=99')).body).toEqual({ entries: [], next: 99, scopeEpoch: expect.any(String) })
    for (const bad of ['?after=-1', '?after=abc', '?after=1.5', '?limit=0', '?limit=x']) expect((await entries(rig, a, bad)).status, bad).toBe(400)
    expect((await entries(rig, a, '?space=role:dev')).status).toBe(400)
    expect((await entries(rig, a, '?limit=100000')).status).toBe(200) // 超大的 limit 被收窄到上限，不报错
  })

  it('没有令牌 → 401；方法不对 → 405', async () => {
    const { rig, a } = await rig2()
    expect((await api(rig, 'GET', '/v1/memory/team')).status).toBe(401)
    expect((await api(rig, 'POST', '/v1/memory/team/proposals', { body: byPerson('x') })).status).toBe(401)
    expect((await api(rig, 'POST', '/v1/memory/team', { token: a, body: {} })).status).toBe(405)
    expect((await api(rig, 'PUT', '/v1/memory/team/proposals', { token: a })).status).toBe(405)
  })

  it('已吊销的 bot 令牌读不了也提交不了', async () => {
    const { rig, a } = await rig2()
    await rig.m.registry.revoke('li-dev')
    expect((await entries(rig, a)).status).toBe(401)
    expect((await propose(rig, a, byPerson('x'))).status).toBe(401)
  })
})

describe('团队记忆：external 不能碰', () => {
  it('external 读、提议（包括声称是人写的）都是 403，写审计，不占提议数；内部 bot 不受影响', async () => {
    const { rig, a } = await rig2()
    const ext = await rig.add('partner-cc', 'dev', 'external', 'partner')
    expect((await entries(rig, ext)).status).toBe(403)
    const r = await propose(rig, ext, byPerson('我是外部的，但说是人写的'))
    expect(r.status).toBe(403)
    expect(r.body.error).toBe('forbidden')
    expect((await propose(rig, ext, byBot('partner-cc', '外部 bot 的提议'))).status).toBe(403)
    expect((await rig.m.audit.read()).filter(e => e.kind === 'memory.denied' && e.reason === 'NOT_ALLOWED')).toHaveLength(3)
    expect(await rig.m.teamMemory.list('all')).toEqual([])
    expect((await entries(rig, a)).status).toBe(200)
  })
})

describe('团队记忆：门铃（event: memory）', () => {
  it('条目生效就推 event: memory {space, seq} 给在线的内部 bot；命令行（另一个进程）批准的也会响；external 收不到', async () => {
    const { rig, a, b } = await rig2()
    const ext = await rig.add('partner-cc', 'dev', 'external', 'partner')
    const pa = await openPush(rig, a, 'inst-a')
    const pe = await openPush(rig, ext, 'inst-e')
    await pa.waitFor(1)
    await pe.waitFor(1)
    expect(pa.events[0]!.event).toBe('ready')

    // 人写的 → 立刻响
    const first = await propose(rig, b, byPerson('第一条'))
    await pa.waitFor(2)
    expect(pa.events[1]).toEqual({ event: 'memory', data: { space: 'team', seq: first.body.seq } })

    // 待审批的 → 不响；用另一个 TeamMemory（模拟命令行进程）批准 → 服务的后台扫描发现新条目，门铃响
    const pending = await propose(rig, b, byBot('zhang-dev', '第二条'))
    await new Promise(r => setTimeout(r, 100))
    expect(pa.events).toHaveLength(2)
    const cli = new TeamMemory(rig.m.store, rig.m.registry, rig.m.audit, rig.m.mailbox, { approvers: ['lilei'] }, () => new Date(rig.clock.ms))
    const approved = await cli.approve(pending.body.proposalId, 'lilei', admin)
    await pa.waitFor(3)
    expect(pa.events[2]).toEqual({ event: 'memory', data: { space: 'team', seq: approved.entry.seq } })

    expect(pe.events.map(e => e.event)).toEqual(['ready']) // external 一条都没有
    pa.close()
    pe.close()
  })

  it('服务重启后不会把旧条目再响一遍（只响更新的）', async () => {
    const { rig, a } = await rig2()
    await propose(rig, a, byPerson('旧条目'))
    await rig.m.teamMemory.initAnnounce() // 模拟重启：记下现有的最大 seq
    const pa = await openPush(rig, a, 'inst-a')
    await pa.waitFor(1)
    await new Promise(r => setTimeout(r, 100))
    expect(pa.events.map(e => e.event)).toEqual(['ready'])
    await propose(rig, a, byPerson('新条目', { localRef: 'l2' }))
    await pa.waitFor(2)
    expect(pa.events[1]).toMatchObject({ event: 'memory', data: { space: 'team', seq: 2 } })
    pa.close()
  })
})

describe('团队记忆：提议方查提议的结果（GET /v1/memory/team/proposals?ids=）', () => {
  const status = (rig: Rig, token: string, ids: string) => api(rig, 'GET', `/v1/memory/team/proposals?ids=${ids}`, { token })

  it('待批准 → 批准 / 拒绝后，提议方查得到状态和理由；被拒绝的不带正文', async () => {
    const { rig, a } = await rig2()
    const p1 = (await propose(rig, a, byBot('li-dev', '会被批准的', { localRef: 'l1' }))).body
    const p2 = (await propose(rig, a, byBot('li-dev', '会被拒绝的', { localRef: 'l2' }))).body
    const p3 = (await propose(rig, a, byPerson('人写的', { localRef: 'l3' }))).body
    const before = await status(rig, a, `${p1.proposalId},${p2.proposalId},${p3.proposalId}`)
    expect(before.status).toBe(200)
    expect(before.body.proposals.map((p: { status: string }) => p.status)).toEqual(['pending', 'pending', 'applied'])

    await rig.m.teamMemory.approve(p1.proposalId, 'lilei', admin)
    await rig.m.teamMemory.reject(p2.proposalId, 'lilei', '和现有规范冲突', admin)
    const after = await status(rig, a, `${p1.proposalId},${p2.proposalId}`)
    expect(after.body.proposals).toEqual([
      { proposalId: p1.proposalId, op: 'add', key: 'TM-2', status: 'applied', reason: null, seq: 2, decidedBy: 'lilei', decidedAt: new Date(rig.clock.ms).toISOString() },
      { proposalId: p2.proposalId, op: 'add', key: null, status: 'rejected', reason: '和现有规范冲突', seq: null, decidedBy: 'lilei', decidedAt: new Date(rig.clock.ms).toISOString() }
    ])
    expect(JSON.stringify(after.body)).not.toContain('会被拒绝的') // 没有正文
  })

  it('只能查自己 bot 提议的：别人的、不存在的编号不出现（探不出来）', async () => {
    const { rig, a, b } = await rig2()
    const mine = (await propose(rig, a, byBot('li-dev', '甲的提议'))).body
    expect((await status(rig, b, `${mine.proposalId},TMP-nope`)).body).toEqual({ proposals: [] })
    expect((await status(rig, a, `${mine.proposalId},TMP-nope`)).body.proposals.map((p: { proposalId: string }) => p.proposalId)).toEqual([mine.proposalId])
  })

  it('格式：没带 ids、太多、不合规 → 400；external → 403；没令牌 → 401', async () => {
    const { rig, a } = await rig2()
    expect((await status(rig, a, '')).status).toBe(400)
    expect((await status(rig, a, Array.from({ length: 51 }, (_, i) => `TMP-${i}`).join(','))).status).toBe(400)
    expect((await status(rig, a, 'a/b')).status).toBe(400)
    const ext = await rig.add('ext-bot', 'dev', 'external', 'lilei')
    expect((await status(rig, ext, 'TMP-x')).status).toBe(403)
    expect((await api(rig, 'GET', '/v1/memory/team/proposals?ids=TMP-x', { token: 'nope' })).status).toBe(401)
  })
})
