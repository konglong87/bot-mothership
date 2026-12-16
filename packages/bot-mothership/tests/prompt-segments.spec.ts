import { appendFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PromptSummaries } from '../src/prompt-summary.ts'
import { api, startRig } from './helpers.ts'

/** 「按一次聊天切段」：同一个会话里相邻两条记录间隔超过 N 分钟（设置里可改，默认 30）就开新的一段；服务端按时间算，不存库。 */

const MIN = 60_000
const SESSION = 'session-li-dev-1'

async function setup() {
  const rig = await startRig({ viewReasonOptional: false })
  const a = await rig.add('li-dev', 'dev', 'local', 'lilei')
  await rig.add('zhang-design', 'design', 'local', 'zhangsan')
  const admin = (await rig.m.adminTokens.create('boss')).token
  const adm = (method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown, token: string | null = admin) => api(rig, method, `/admin/v1/${path}`, { ...(token ? { token } : {}), ...(body !== undefined ? { body } : {}) })
  const base = Date.parse('2026-11-20T08:00:00.000Z')
  let seqCounter = 0
  /** 直接写库（不经过上传接口，时间可以随便定）。 */
  const put = async (o: { at: number; role?: 'user' | 'assistant'; text?: string; bot?: string; owner?: string; session?: string | null; conversation?: string; seq?: number; tools?: string }) => {
    const seq = o.seq ?? ++seqCounter
    const text = o.text ?? `${o.role ?? 'user'}-${seq}`
    const ok = await rig.m.store.prompts.insert({ botId: o.bot ?? 'li-dev', owner: o.owner ?? 'lilei', conversation: o.conversation ?? SESSION, seq, at: new Date(o.at).toISOString(), receivedAt: new Date(o.at).toISOString(), text, role: o.role ?? 'user', sessionId: o.session === undefined ? (o.conversation ?? SESSION) : o.session, tools: o.tools ?? null })
    expect(ok).toBe(true)
  }
  const segments = async (query = '') => (await adm('GET', `prompts/segments${query}`)).body.segments as Array<Record<string, any>>
  const view = (segmentId: string, body: Record<string, unknown> = { reason: '排查问题' }) => adm('POST', `prompts/segments/${encodeURIComponent(segmentId)}/view`, body)
  const setGap = (minutes: number | null) => adm('PATCH', 'settings/prompt-log', { values: { segmentGapMinutes: minutes } })
  return { rig, a, admin, adm, base, put, segments, view, setGap }
}

describe('切段规则：相邻两条间隔超过 N 分钟才开新的一段（默认 30 分钟）', () => {
  it('边界：刚好 30 分钟不切，多 1 毫秒就切；人的话和 AI 回复混排，段内顺序是对话顺序', async () => {
    const { base, put, segments, view } = await setup()
    await put({ at: base, role: 'user', seq: 1 })
    await put({ at: base + 5 * MIN, role: 'assistant', seq: 1 })
    await put({ at: base + 35 * MIN, role: 'user', seq: 2 }) // 距上一条刚好 30 分钟：不切
    await put({ at: base + 36 * MIN, role: 'assistant', seq: 2 })
    await put({ at: base + 66 * MIN + 1, role: 'user', seq: 3 }) // 距上一条 30 分钟 + 1 毫秒：切
    await put({ at: base + 67 * MIN, role: 'assistant', seq: 3 })
    const list = await segments()
    expect(list).toHaveLength(2)
    expect(list.map(s => [s.userCount, s.assistantCount])).toEqual([[1, 1], [2, 2]]) // 最近的在前
    expect(list[1]).toMatchObject({ sessionId: SESSION, botId: 'li-dev', owner: 'lilei', ownerName: expect.any(String), firstAt: new Date(base).toISOString(), lastAt: new Date(base + 36 * MIN).toISOString(), durationMinutes: 36 })
    const seg = await view(list[1]!.segmentId)
    expect(seg.status).toBe(200)
    expect(seg.body.records.map((r: { role: string; seq: number }) => [r.role, r.seq])).toEqual([['user', 1], ['assistant', 1], ['user', 2], ['assistant', 2]])
    expect(new Set(seg.body.records.map((r: { segmentId: string }) => r.segmentId))).toEqual(new Set([list[1]!.segmentId]))
    const other = await view(list[0]!.segmentId)
    expect(other.body.records.map((r: { role: string; seq: number }) => [r.role, r.seq])).toEqual([['user', 3], ['assistant', 3]])
  })

  it('segmentId = <sessionId>#<这一段第一条记录的 id>', async () => {
    const { rig, base, put, segments } = await setup()
    await put({ at: base, seq: 1 })
    await put({ at: base + 2 * MIN, role: 'assistant', seq: 1 })
    await put({ at: base + 120 * MIN, seq: 2 })
    const [newer, older] = await segments()
    const rows = await rig.m.store.prompts.bySession(SESSION, { limit: 10 })
    expect(older!.segmentId).toBe(`${SESSION}#${rows[0]!.id}`)
    expect(newer!.segmentId).toBe(`${SESSION}#${rows[2]!.id}`)
  })

  it('跨天：23:50 和 00:10（相隔 20 分钟）是一段；第二天早上 9 点是新的一段', async () => {
    const { put, segments } = await setup()
    const midnight = Date.parse('2026-11-21T00:00:00.000Z')
    await put({ at: midnight - 10 * MIN, seq: 1 })
    await put({ at: midnight + 10 * MIN, role: 'assistant', seq: 1 })
    await put({ at: midnight + 9 * 60 * MIN, seq: 2 })
    const list = await segments()
    expect(list.map(s => s.userCount + s.assistantCount)).toEqual([1, 2])
    expect(list[1]).toMatchObject({ firstAt: new Date(midnight - 10 * MIN).toISOString(), lastAt: new Date(midnight + 10 * MIN).toISOString(), durationMinutes: 20 })
  })

  it('同一个时间戳：人的话在前、AI 回复在后；同角色按 seq、再按 id；不会因为同刻被切开', async () => {
    const { base, put, segments, view } = await setup()
    await put({ at: base, role: 'assistant', seq: 1, text: 'AI 回复先写进库' })
    await put({ at: base, role: 'user', seq: 1, text: '人的话后写进库' })
    await put({ at: base, role: 'user', seq: 0, text: '人的话 seq 更小' })
    const list = await segments()
    expect(list).toHaveLength(1)
    const r = await view(list[0]!.segmentId)
    expect(r.body.records.map((x: { text: string }) => x.text)).toEqual(['人的话 seq 更小', '人的话后写进库', 'AI 回复先写进库'])
  })

  it('老记录（没有 session_id）用 conversation 回退；和新记录（有 session_id、同一个值）并成同一个会话来切段', async () => {
    const { base, put, segments, view } = await setup()
    await put({ at: base, seq: 1, session: null }) // 老插件
    await put({ at: base + 10 * MIN, seq: 2, session: null })
    await put({ at: base + 20 * MIN, seq: 3, session: SESSION }) // 升级后的新插件
    await put({ at: base + 25 * MIN, role: 'assistant', seq: 3, session: SESSION })
    const list = await segments()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ sessionId: SESSION, userCount: 3, assistantCount: 1 })
    expect((await view(list[0]!.segmentId)).body.count).toBe(4)
  })

  it('不同会话、不同 bot 各切各的，互不影响', async () => {
    const { base, put, segments } = await setup()
    await put({ at: base, seq: 1 })
    await put({ at: base + 5 * MIN, seq: 1, bot: 'zhang-design', owner: 'zhangsan', conversation: 'session-zhang', session: 'session-zhang' })
    await put({ at: base + 10 * MIN, seq: 2 })
    const list = await segments()
    expect(list).toHaveLength(2)
    expect(list.map(s => [s.sessionId, s.userCount]).sort()).toEqual([[SESSION, 2], ['session-zhang', 1]])
  })
})

describe('设置：聊天切段间隔（分钟），默认 30，范围 5～720，马上生效', () => {
  it('设置页多一项；校验范围和整数；写审计；恢复默认', async () => {
    const { rig, adm, setGap } = await setup()
    const view = (await adm('GET', 'settings/prompt-log')).body
    expect(view.settings.map((s: { key: string }) => s.key)).toEqual(['enabled', 'retentionDays', 'aiReplies', 'aiRetentionDays', 'segmentGapMinutes'])
    expect(view.settings.find((s: { key: string }) => s.key === 'segmentGapMinutes')).toMatchObject({ type: 'number', unit: '分钟', min: 5, max: 720, value: 30, default: 30, overridden: false, label: expect.stringContaining('新的一次聊天') })
    for (const v of [4, 721, 0, 1.5, '30', true]) expect((await adm('PATCH', 'settings/prompt-log', { values: { segmentGapMinutes: v } })).status).toBe(400)
    const ok = await adm('PATCH', 'settings/prompt-log', { values: { segmentGapMinutes: 45 }, reason: '会议比较长' })
    expect(ok.status).toBe(200)
    expect(ok.body.changed).toEqual(['segmentGapMinutes'])
    expect(rig.m.promptLog.segmentGapMinutes()).toBe(45)
    const audit = (await rig.m.audit.read()).filter(e => e.kind === 'admin.settings.updated').at(-1) as Record<string, unknown>
    expect(audit).toMatchObject({ section: 'prompt-log', before: { segmentGapMinutes: 30 }, after: { segmentGapMinutes: 45 }, reason: '会议比较长' })
    expect((await setGap(5)).status).toBe(200)
    expect((await setGap(720)).status).toBe(200)
    expect((await setGap(null)).body.settings.find((s: { key: string }) => s.key === 'segmentGapMinutes')).toMatchObject({ value: 30, overridden: false })
  })

  it('改间隔后分段马上变；原来的 segmentId 失效（404，提示重新进入）；已存的记录不动', async () => {
    const { rig, base, put, segments, view, setGap } = await setup()
    await put({ at: base, seq: 1 })
    await put({ at: base + 40 * MIN, seq: 2 }) // 间隔 40 分钟
    await put({ at: base + 40 * MIN + 10 * MIN, role: 'assistant', seq: 2 })
    const before = await segments()
    expect(before).toHaveLength(2) // 默认 30 分钟：切开
    await setGap(60)
    const merged = await segments()
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({ userCount: 2, assistantCount: 1 })
    expect(merged[0]!.segmentId).toBe(before[1]!.segmentId) // 最早那一段的第一条没变，所以编号没变；被并掉的那一段的编号失效
    const stale = await view(before[0]!.segmentId)
    expect(stale.status).toBe(404)
    expect(JSON.stringify(stale.body)).toContain('改过切段间隔')
    await setGap(5)
    expect(await segments()).toHaveLength(3) // 间隔 5 分钟：40 分钟和 10 分钟都超过，三条记录各成一段
    expect((await rig.m.store.prompts.search({ limit: 10 })).length).toBe(3)
  })
})

describe('接口：列表免理由、不含正文；带 q 要理由并写审计；详情要理由并写审计', () => {
  async function seeded() {
    const s = await setup()
    await s.put({ at: s.base, seq: 1, text: '帮我看看这个迁移脚本' })
    await s.put({ at: s.base + MIN, role: 'assistant', seq: 1, text: '脚本没问题，建议加回滚步骤。', tools: 'Edit×2' })
    await s.put({ at: s.base + 3 * 60 * MIN, seq: 2, text: '再看看部署文档' })
    await s.put({ at: s.base + 5 * 60 * MIN, seq: 1, bot: 'zhang-design', owner: 'zhangsan', conversation: 'session-zhang', session: 'session-zhang', text: '写一份设计评审模板' })
    return s
  }

  it('列表：每段一行（segmentId、sessionId、botId、owner、起止、持续分钟、人 / AI 条数），最近的在前，没有任何正文和工具名', async () => {
    const { adm } = await seeded()
    const r = (await adm('GET', 'prompts/segments')).body
    expect(r.segments).toHaveLength(3)
    expect(r.segments.map((s: { sessionId: string }) => s.sessionId)).toEqual(['session-zhang', SESSION, SESSION])
    expect(Object.keys(r.segments[0]).sort()).toEqual(['assistantCount', 'botId', 'durationMinutes', 'firstAt', 'lastAt', 'owner', 'ownerName', 'segmentId', 'sessionId', 'userCount'])
    expect(r.next).toBeNull()
    expect(JSON.stringify(r)).not.toMatch(/迁移脚本|回滚|部署文档|设计评审|Edit/)
  })

  it('筛选：成员 / bot / 时间；翻页；参数不对 400', async () => {
    const { adm, base } = await seeded()
    expect(((await adm('GET', 'prompts/segments?owner=zhangsan')).body.segments as unknown[]).length).toBe(1)
    expect(((await adm('GET', 'prompts/segments?bot=li-dev')).body.segments as unknown[]).length).toBe(2)
    const since = encodeURIComponent(new Date(base + 2 * 60 * MIN).toISOString())
    const until = encodeURIComponent(new Date(base + 4 * 60 * MIN).toISOString())
    expect((await adm('GET', `prompts/segments?since=${since}&until=${until}`)).body.segments).toHaveLength(1) // 只有「再看看部署文档」那一段
    const page = (await adm('GET', 'prompts/segments?limit=2')).body
    expect(page.segments).toHaveLength(2)
    expect(page.next).toBe(2)
    expect((await adm('GET', `prompts/segments?limit=2&offset=${page.next}`)).body).toMatchObject({ segments: [expect.anything()], next: null })
    for (const bad of ['limit=0', 'since=garbage', 'role=user', 'session=x', 'id=1']) expect((await adm('GET', `prompts/segments?${bad}`)).status).toBe(400)
  })

  it('q 按正文关键词找（AI 回复里的词也算；段里任何一条命中就返回整段）：要理由并写审计，审计里没有关键词', async () => {
    const { rig, adm } = await seeded()
    const q = encodeURIComponent('回滚')
    expect((await adm('GET', `prompts/segments?q=${q}`)).status).toBe(400)
    expect((await adm('GET', `prompts/segments?q=${q}&reason=${encodeURIComponent('看')}`)).status).toBe(400)
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.prompts.segments.searched')).toHaveLength(0)
    const hit = await adm('GET', `prompts/segments?q=${q}&reason=${encodeURIComponent('排查回滚问题')}`)
    expect(hit.status).toBe(200)
    expect(hit.body.segments).toHaveLength(1)
    expect(hit.body.segments[0]).toMatchObject({ userCount: 1, assistantCount: 1 }) // 条数按整段算
    const audit = (await rig.m.audit.read()).filter(e => e.kind === 'admin.prompts.segments.searched') as Array<Record<string, unknown>>
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ admin: 'boss', reason: '排查回滚问题', hasKeyword: true, keywordChars: 2, count: 1 })
    expect(JSON.stringify(await rig.m.audit.read())).not.toContain('"回滚"')
  })

  it('详情：没有 / 太短的理由 400，不返回正文也不写审计；有理由才给，写 admin.prompts.segment.viewed（admin、reason、sessionId、segmentId、count，没有正文）', async () => {
    const { rig, adm, view } = await seeded()
    const [, seg] = (await adm('GET', 'prompts/segments')).body.segments
    for (const body of [{}, { reason: '' }, { reason: '看' }, { reason: 'x'.repeat(301) }]) {
      const r = await view(seg.segmentId, body)
      expect(r.status).toBe(400)
      expect(JSON.stringify(r.body)).not.toContain('迁移脚本')
    }
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.prompts.segment.viewed')).toHaveLength(0)
    const ok = await view(seg.segmentId, { reason: '排查迁移脚本' })
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ segmentId: seg.segmentId, sessionId: SESSION, botId: 'li-dev', owner: 'lilei', count: 1, next: null })
    expect(ok.body.records[0]).toMatchObject({ role: 'user', text: '再看看部署文档', segmentId: seg.segmentId })
    const older = (await view((await adm('GET', 'prompts/segments')).body.segments[2].segmentId, { reason: '看第一段' })).body
    expect(older.records.map((r: { text: string }) => r.text)).toEqual(['帮我看看这个迁移脚本', '脚本没问题，建议加回滚步骤。'])
    expect(older.records[1]).toMatchObject({ tools: 'Edit×2' })
    const audit = (await rig.m.audit.read()).filter(e => e.kind === 'admin.prompts.segment.viewed') as Array<Record<string, unknown>>
    expect(audit).toHaveLength(2)
    expect(audit[0]).toMatchObject({ admin: 'boss', reason: '排查迁移脚本', sessionId: SESSION, segmentId: seg.segmentId, count: 1 })
    const all = JSON.stringify(await rig.m.audit.read())
    for (const secret of ['再看看部署文档', '帮我看看这个迁移脚本', '回滚步骤', 'Edit']) expect(all).not.toContain(secret)
  })

  it('详情：不存在 404（不写审计）；编号不合规 400；limit / offset 校验与翻页', async () => {
    const { rig, adm, view, put, base } = await seeded()
    expect((await view(`${SESSION}#999999`)).status).toBe(404)
    expect((await view('nope#1')).status).toBe(404)
    expect((await view('no-hash-here')).status).toBe(404)
    expect((await view('bad id#1')).status).toBe(400)
    expect((await view(`${SESSION}#1`, { reason: '看看', limit: 0 })).status).toBe(400)
    expect((await view(`${SESSION}#1`, { reason: '看看', limit: 501 })).status).toBe(400)
    expect((await view(`${SESSION}#1`, { reason: '看看', offset: -1 })).status).toBe(400)
    for (let i = 0; i < 5; i += 1) await put({ at: base + 10 * 24 * 60 * MIN + i * MIN, seq: 100 + i })
    const seg = (await adm('GET', 'prompts/segments')).body.segments[0]
    const p1 = await view(seg.segmentId, { reason: '翻页看', limit: 2 })
    expect(p1.body).toMatchObject({ count: 2, next: 2 })
    expect((await view(seg.segmentId, { reason: '翻页看', limit: 2, offset: 4 })).body).toMatchObject({ count: 1, next: null })
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.prompts.segment.viewed')).toHaveLength(2) // 404 和参数不对的不写
  })

  it('非管理员（没有令牌 / bot 令牌）都进不去', async () => {
    const { a, adm } = await seeded()
    expect((await adm('GET', 'prompts/segments', undefined, null)).status).toBe(401)
    expect((await adm('GET', 'prompts/segments', undefined, a)).status).toBe(401)
    expect((await adm('POST', `prompts/segments/${SESSION}%231/view`, { reason: '看看看' }, null)).status).toBe(401)
    expect((await adm('POST', `prompts/segments/${SESSION}%231/view`, { reason: '看看看' }, a)).status).toBe(401)
  })

  it('会话详情：每条记录多带 segmentId，另给 segments 摘要（segmentId、起止时间、条数），能按日期跳转；翻到后面的页摘要仍是整个会话的', async () => {
    const { adm } = await seeded()
    const r = (await adm('POST', `prompts/sessions/${SESSION}/view`, { reason: '看会话' })).body
    expect(r.records).toHaveLength(3)
    expect(r.segments).toHaveLength(2)
    expect(r.segments.map((s: { count: number }) => s.count)).toEqual([2, 1]) // 从旧到新
    expect(Object.keys(r.segments[0]).sort()).toEqual(['count', 'firstAt', 'lastAt', 'segmentId'])
    expect(r.records.map((x: { segmentId: string }) => x.segmentId)).toEqual([r.segments[0].segmentId, r.segments[0].segmentId, r.segments[1].segmentId])
    const page2 = (await adm('POST', `prompts/sessions/${SESSION}/view`, { reason: '看会话', limit: 1, offset: 2 })).body
    expect(page2.segments).toHaveLength(2)
    expect(page2.records[0].segmentId).toBe(r.segments[1].segmentId)
  })
})

describe('周总结和统计不受切段影响', () => {
  it('改切段间隔不改变周总结用的记录和人数统计（只有人的话）', async () => {
    const { rig, base, put, setGap } = await setup()
    await put({ at: base, seq: 1 })
    await put({ at: base + MIN, role: 'assistant', seq: 1 })
    await put({ at: base + 600 * MIN, seq: 2 })
    const range = [new Date(base - MIN).toISOString(), new Date(base + 1000 * MIN).toISOString()] as const
    const before = (await rig.m.store.prompts.listRange(range[0], range[1], 100)).map(r => r.id)
    const countBefore = await rig.m.store.prompts.countByOwner({})
    await setGap(5)
    await setGap(720)
    expect((await rig.m.store.prompts.listRange(range[0], range[1], 100)).map(r => r.id)).toEqual(before)
    expect(await rig.m.store.prompts.countByOwner({})).toEqual(countBefore)
    expect(before).toHaveLength(2) // 只有人的话
    expect(typeof PromptSummaries).toBe('function')
  })
})

describe('大会话的耗时（几万条记录）', () => {
  it('5 万条记录的一个会话：分段列表、翻到深处的会话详情、一段的详情都在几百毫秒量级', async () => {
    const { rig, adm, base } = await setup()
    const db = (rig.m.store as unknown as { rawDb: import('node:sqlite').DatabaseSync }).rawDb
    const ins = db.prepare("INSERT INTO prompt_log (bot_id, owner, conversation, seq, at, received_at, text, role, session_id) VALUES ('li-dev', 'lilei', ?, ?, ?, ?, ?, ?, ?)")
    const N = 50_000
    db.exec('BEGIN')
    // 每「一次聊天」10 条（人 / AI 交替，间隔 1 分钟），聊天之间隔 2 小时：约 5000 段，跨约 400 天内的时间
    for (let i = 0; i < N; i += 1) {
      const chat = Math.floor(i / 10)
      const at = new Date(base + chat * 120 * MIN + (i % 10) * MIN).toISOString()
      ins.run(SESSION, Math.floor(i / 2), at, at, `第 ${i} 条`, i % 2 === 0 ? 'user' : 'assistant', SESSION)
    }
    db.exec('COMMIT')
    const timed = async <T>(label: string, f: () => Promise<T>): Promise<{ ms: number; value: T; label: string }> => {
      const t0 = performance.now()
      const value = await f()
      return { ms: Math.round(performance.now() - t0), value, label }
    }
    const list = await timed('segments list (limit 50)', () => adm('GET', 'prompts/segments?limit=50'))
    const deep = await timed('session detail page at offset 40000 (limit 200) + segment summary', () => adm('POST', `prompts/sessions/${SESSION}/view`, { reason: '大会话耗时', limit: 200, offset: 40_000 }))
    const first = await timed('session detail first page', () => adm('POST', `prompts/sessions/${SESSION}/view`, { reason: '大会话耗时', limit: 200 }))
    const segId = (list.value.body.segments as Array<{ segmentId: string }>)[0]!.segmentId
    const one = await timed('one segment view', () => adm('POST', `prompts/segments/${encodeURIComponent(segId)}/view`, { reason: '大会话耗时' }))
    const searched = await timed('segments search q (limit 50)', () => adm('GET', `prompts/segments?q=${encodeURIComponent('第 49999 条')}&reason=${encodeURIComponent('大会话耗时')}`))
    // 耗时写到 PERF_OUT 指向的文件里（vitest 配置会吞掉 console 输出），用来记进报告
    if (process.env.PERF_OUT) appendFileSync(process.env.PERF_OUT, `${N} records, ~${N / 10} segments:\n` + [list, deep, first, one, searched].map(t => `  ${t.label}: ${t.ms} ms`).join('\n') + '\n')
    expect(list.value.body.segments).toHaveLength(50)
    expect(deep.value.body.count).toBe(200)
    expect(deep.value.body.segments.length).toBe(5000)
    expect(one.value.body.count).toBe(10)
    expect(searched.value.body.segments).toHaveLength(1)
    for (const t of [list, deep, first, one, searched]) expect(t.ms).toBeLessThan(5000) // 宽松的上限：只防止退化成分钟级
  })
})
