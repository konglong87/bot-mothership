import { describe, expect, it } from 'vitest'
import { PromptLog } from '../src/prompt-log.ts'
import { api, startRig } from './helpers.ts'

/** 会话日志：成员亲手对自己 bot 打的字（不含 AI 回答）上传到母舰，只有管理员能看，看正文要写理由并留审计。 */

const DAY = 86_400_000
const iso = (ms: number) => new Date(ms).toISOString()

async function setup() {
  const rig = await startRig({ viewReasonOptional: false }) // 这里测「必须写理由」；免理由（测试期默认）在 admin.spec 的「查看正文免理由」里测
  const a = await rig.add('li-dev', 'dev', 'local', 'lilei')
  const b = await rig.add('zhang-design', 'design', 'local', 'zhangsan')
  const admin = (await rig.m.adminTokens.create('boss')).token
  const lease = (token: string, instance = 'laptop-1') => api(rig, 'POST', '/v1/lease', { token, headers: { 'x-bot-instance': instance }, body: {} })
  await lease(a)
  await lease(b)
  const push = (token: string, body: unknown, instance = 'laptop-1') => api(rig, 'POST', '/v1/prompts', { token, headers: { 'x-bot-instance': instance }, body })
  const mine = (token: string, query = '') => api(rig, 'GET', `/v1/me/prompts${query}`, { token })
  const adm = (method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown, token: string | null = admin) => api(rig, method, `/admin/v1/${path}`, { ...(token ? { token } : {}), ...(body !== undefined ? { body } : {}) })
  const at = (offsetMs: number) => iso(rig.clock.ms + offsetMs)
  return { rig, a, b, admin, push, mine, adm, at }
}

describe('POST /v1/prompts：成员的 bot 上传自己打的字', () => {
  it('只有持有租约的实例能写；重复（对话 + seq）算重复不覆盖；返回 accepted / duplicates', async () => {
    const { rig, a, push, at } = await setup()
    const items = [
      { seq: 1, at: at(-3000), text: '帮我看看这个迁移脚本' },
      { seq: 2, at: at(-2000), text: '再加一个回滚步骤' }
    ]
    const denied = await push(a, { conversation: 'session-1', items }, 'laptop-2') // 租约是 laptop-1 的
    expect(denied.status).toBe(409)
    expect(denied.body).toMatchObject({ code: 'LEASE_REQUIRED' })
    expect((await api(rig, 'POST', '/v1/prompts', { token: a, body: { conversation: 'session-1', items } })).status).toBe(409) // 不带实例头
    expect((await api(rig, 'POST', '/v1/prompts', { body: { conversation: 'c', items }, headers: { 'x-bot-instance': 'laptop-1' } })).status).toBe(401)

    const first = await push(a, { conversation: 'session-1', items })
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ accepted: 2, duplicates: 0 })
    const again = await push(a, { conversation: 'session-1', items: [...items, { seq: 3, at: at(-1000), text: '第三条' }] })
    expect(again.body).toMatchObject({ accepted: 1, duplicates: 2 })
    expect((await push(a, { conversation: 'session-2', items: [items[0]] })).body).toMatchObject({ accepted: 1, duplicates: 0 }) // 别的对话同一个 seq 不冲突
    const audit = await rig.m.audit.read()
    expect(audit.filter(e => e.kind === 'prompts.append').length).toBe(3) // 被拒的（没有租约）不算
    expect(JSON.stringify(audit)).not.toContain('迁移脚本') // 审计里没有正文
  })

  it('服务端再把每条截断到 2000 字；空的、seq 不对、时间不对、太旧的算 rejected；形状不对整批 400', async () => {
    const { rig, a, push, mine, at } = await setup()
    const long = '字'.repeat(2500)
    const r = await push(a, {
      conversation: 'session-1',
      items: [
        { seq: 1, at: at(-1000), text: long },
        { seq: 2, at: at(-1000), text: '   ' },
        { seq: -1, at: at(-1000), text: 'seq 是负数' },
        { seq: 1.5, at: at(-1000), text: 'seq 不是整数' },
        { seq: 3, at: 'not-a-date', text: '时间不对' },
        { seq: 4, at: at(-200 * DAY), text: '超过保留期' },
        { seq: 5, text: '没有时间' },
        { seq: 6, at: at(-1000), text: 123 }
      ]
    })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ accepted: 1, duplicates: 0, rejected: 7 })
    const list = (await mine(a)).body.items
    expect(list).toHaveLength(1)
    expect([...list[0].text]).toHaveLength(2000)

    const status = async (body: unknown) => (await push(a, body)).status
    expect(await status({ conversation: 'session-1', items: Array.from({ length: 201 }, (_, i) => ({ seq: i, at: at(0), text: 'x' })) })).toBe(400) // 一次最多 200
    expect(await status({ conversation: 'session-1' })).toBe(400)
    expect(await status({ conversation: 'session-1', items: 'x' })).toBe(400)
    expect(await status({ conversation: '', items: [] })).toBe(400)
    expect(await status({ conversation: 'has space/带斜杠', items: [] })).toBe(400)
    expect(await status({ items: [] })).toBe(400)
    expect((await api(rig, 'POST', '/v1/prompts', { token: a, headers: { 'x-bot-instance': 'laptop-1' }, rawBody: '{oops' })).status).toBe(400)
    expect(await status({ conversation: 'session-1', items: [] })).toBe(200) // 空批次没问题
  })

  it('一次 200 条、每条 2000 个汉字也收得下（比 1 MB 大一点）', async () => {
    const { a, push, at } = await setup()
    const items = Array.from({ length: 200 }, (_, i) => ({ seq: i + 1, at: at(-1000 + i), text: '汉'.repeat(2000) }))
    expect((await push(a, { conversation: 'session-1', items })).body).toMatchObject({ accepted: 200 })
  })

  it('主人取自写入那一刻 bot 的主人；external 令牌也能写（和记忆同步一致，只能写自己）', async () => {
    const { rig, push, adm, at } = await setup()
    const ext = await rig.add('ext-bot', 'dev', 'external', 'wangwu')
    await api(rig, 'POST', '/v1/lease', { token: ext, headers: { 'x-bot-instance': 'x1' }, body: {} })
    expect((await push(ext, { conversation: 'c', items: [{ seq: 1, at: at(-1000), text: '外部 bot 的提问' }] }, 'x1')).body).toMatchObject({ accepted: 1 })
    const list = (await adm('GET', 'prompts')).body
    expect(list.prompts[0]).toMatchObject({ owner: 'wangwu', botId: 'ext-bot' })
  })
})

describe('GET /v1/me/prompts：成员看自己被上传了什么', () => {
  it('只返回自己 bot 的，新的在前，默认 20 条、最多 100 条', async () => {
    const { a, b, push, mine, at } = await setup()
    await push(a, { conversation: 'c1', items: Array.from({ length: 30 }, (_, i) => ({ seq: i + 1, at: at(-100_000 + i * 1000), text: `甲的第 ${i + 1} 条` })) })
    await push(b, { conversation: 'c1', items: [{ seq: 1, at: at(-1000), text: '乙的提问' }] })
    const r = await mine(a)
    expect(r.status).toBe(200)
    expect(r.body.items).toHaveLength(20)
    expect(r.body.items[0]).toEqual({ conversation: 'c1', seq: 30, at: at(-100_000 + 29_000), text: '甲的第 30 条', role: 'user' })
    expect(Object.keys(r.body.items[0]).sort()).toEqual(['at', 'conversation', 'role', 'seq', 'text']) // 不带别的字段（role 是新加的；有工具名行的 AI 回复才多一个 tools）
    expect(JSON.stringify(r.body)).not.toContain('乙的提问')
    expect((await mine(a, '?limit=3')).body.items.map((i: { seq: number }) => i.seq)).toEqual([30, 29, 28])
    expect((await mine(a, '?limit=1000')).body.items).toHaveLength(30)
    expect((await mine(a, '?limit=0')).status).toBe(400)
    expect((await mine(a, '?limit=abc')).status).toBe(400)
    expect((await mine(b)).body.items.map((i: { text: string }) => i.text)).toEqual(['乙的提问'])
  })

  it('没有令牌 401；管理员令牌进不了 bot 接口', async () => {
    const { rig, admin } = await setup()
    expect((await api(rig, 'GET', '/v1/me/prompts')).status).toBe(401)
    expect((await api(rig, 'GET', '/v1/me/prompts', { token: admin })).status).toBe(401)
  })
})

describe('团队总开关（默认开）和保留天数（默认 90）', () => {
  it('默认开；关掉后上传 403 prompt_log_disabled，/v1/me 和 /v1/public/info 都告诉插件；打开后恢复；读自己的不受影响', async () => {
    const { rig, a, push, mine, adm, at } = await setup()
    expect((await api(rig, 'GET', '/v1/me', { token: a })).body.promptLog).toBe(true)
    expect((await api(rig, 'GET', '/v1/public/info')).body.promptLog).toBe(true)
    expect((await adm('GET', 'settings/prompt-log')).body).toMatchObject({ settings: expect.any(Array) })

    await push(a, { conversation: 'c', items: [{ seq: 1, at: at(-1000), text: '关之前的' }] })
    expect((await adm('PATCH', 'settings/prompt-log', { values: { enabled: false }, reason: '先停一下' })).status).toBe(200)
    expect((await api(rig, 'GET', '/v1/me', { token: a })).body.promptLog).toBe(false)
    expect((await api(rig, 'GET', '/v1/public/info')).body.promptLog).toBe(false)
    const off = await push(a, { conversation: 'c', items: [{ seq: 2, at: at(-500), text: '关了以后的' }] })
    expect(off.status).toBe(403)
    expect(off.body).toMatchObject({ error: 'prompt_log_disabled' })
    expect(typeof off.body.message).toBe('string')
    expect((await mine(a)).body.items.map((i: { text: string }) => i.text)).toEqual(['关之前的'])

    await adm('PATCH', 'settings/prompt-log', { values: { enabled: true } })
    expect((await push(a, { conversation: 'c', items: [{ seq: 2, at: at(-500), text: '又开了' }] })).body).toMatchObject({ accepted: 1 })
  })

  it('设置接口：形状、范围校验、恢复默认、写审计 admin.settings.updated（改前改后 + 理由）；没有令牌 401', async () => {
    const { rig, adm } = await setup()
    const v = (await adm('GET', 'settings/prompt-log')).body
    const byKey = Object.fromEntries(v.settings.map((s: { key: string }) => [s.key, s]))
    expect(byKey.enabled).toMatchObject({ value: true, default: true, overridden: false })
    expect(byKey.retentionDays).toMatchObject({ value: 90, default: 90, overridden: false, unit: '天', min: 1, max: 3650 })
    expect(v.updatedAt).toBeNull()

    const bad = async (values: unknown) => (await adm('PATCH', 'settings/prompt-log', { values })).status
    expect(await bad({ retentionDays: 0 })).toBe(400)
    expect(await bad({ retentionDays: 4000 })).toBe(400)
    expect(await bad({ retentionDays: 30.5 })).toBe(400)
    expect(await bad({ retentionDays: '30' })).toBe(400)
    expect(await bad({ enabled: 'yes' })).toBe(400)
    expect(await bad({ nope: 1 })).toBe(400)
    expect(await bad({})).toBe(400)
    expect(await bad('x')).toBe(400)

    const ok = await adm('PATCH', 'settings/prompt-log', { values: { retentionDays: 30, enabled: false }, reason: '合规要求' })
    expect(ok.status).toBe(200)
    expect(ok.body.changed.sort()).toEqual(['enabled', 'retentionDays'])
    const s2 = Object.fromEntries(ok.body.settings.map((s: { key: string }) => [s.key, s]))
    expect(s2.retentionDays).toMatchObject({ value: 30, overridden: true })
    expect(s2.enabled).toMatchObject({ value: false, overridden: true })
    expect(ok.body.updatedBy).toBe('boss')
    expect((await adm('PATCH', 'settings/prompt-log', { values: { retentionDays: 30 } })).body.changed).toEqual([]) // 没变化

    const audit = (await rig.m.audit.read()).filter(e => e.kind === 'admin.settings.updated' && (e as { section?: string }).section === 'prompt-log')
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ admin: 'boss', reason: '合规要求', before: { enabled: true, retentionDays: 90 }, after: { enabled: false, retentionDays: 30 } })

    const back = await adm('POST', 'settings/prompt-log/reset', { reason: '恢复' })
    expect(back.body.changed.sort()).toEqual(['enabled', 'retentionDays'])
    expect(Object.fromEntries(back.body.settings.map((s: { key: string; overridden: boolean }) => [s.key, s.overridden])).enabled).toBe(false)
    const one = await adm('PATCH', 'settings/prompt-log', { values: { retentionDays: 7 } })
    expect(one.body.changed).toEqual(['retentionDays'])
    expect((await adm('POST', 'settings/prompt-log/reset', { keys: ['retentionDays'] })).body.changed).toEqual(['retentionDays'])
    expect((await adm('POST', 'settings/prompt-log/reset', { keys: ['nope'] })).status).toBe(400)

    expect((await adm('GET', 'settings/prompt-log', undefined, null)).status).toBe(401)
    expect((await adm('PATCH', 'settings/prompt-log', { values: { enabled: false } }, 'bad-token')).status).toBe(401)
  })

  it('改过的设置存在库里：重新加载还在；null = 恢复默认', async () => {
    const { rig, adm } = await setup()
    await adm('PATCH', 'settings/prompt-log', { values: { retentionDays: 45, enabled: false } })
    const fresh = new PromptLog(rig.m.store, rig.m.audit, () => new Date(rig.clock.ms))
    await fresh.load()
    expect(fresh.enabled()).toBe(false)
    expect(fresh.retentionDays()).toBe(45)
    await adm('PATCH', 'settings/prompt-log', { values: { retentionDays: null } })
    const again = new PromptLog(rig.m.store, rig.m.audit, () => new Date(rig.clock.ms))
    await again.load()
    expect(again.retentionDays()).toBe(90)
    expect(again.enabled()).toBe(false)
  })
})

describe('定时清理：超过保留天数的自动删掉', () => {
  it('purge 按注入的时钟算；保留天数改了就按新的；写一条审计，只记删了多少条，不带正文', async () => {
    const { rig, a, push, adm, at } = await setup()
    await push(a, { conversation: 'c', items: [
      { seq: 1, at: at(-80 * DAY), text: '八十天前的提问' },
      { seq: 2, at: at(-40 * DAY), text: '四十天前的提问' },
      { seq: 3, at: at(-1 * DAY), text: '昨天的提问' }
    ] })
    expect(await rig.m.promptLog.purge()).toBe(0) // 默认 90 天：都在期内
    await adm('PATCH', 'settings/prompt-log', { values: { retentionDays: 30 } })
    expect(await rig.m.promptLog.purge()).toBe(2) // 八十天前、四十天前的删掉
    expect((await adm('GET', 'prompts')).body.prompts).toHaveLength(1)
    rig.clock.ms += 40 * DAY // 时间往前走：昨天的提问现在是 41 天前
    expect(await rig.m.promptLog.purge()).toBe(1)
    expect(await rig.m.promptLog.purge()).toBe(0)
    const audit = (await rig.m.audit.read()).filter(e => e.kind === 'prompts.purged')
    expect(audit.map(e => (e as { deleted?: number }).deleted)).toEqual([2, 1]) // 没删到东西不写
    expect(audit[0]).toMatchObject({ retentionDays: 30 })
    expect(JSON.stringify(audit)).not.toContain('提问')
  })

  it('maintain：最多每小时清一次（按注入的时钟）', async () => {
    const { rig, a, push, at } = await setup()
    await push(a, { conversation: 'c', items: [{ seq: 1, at: at(-80 * DAY), text: '老的' }] })
    const log = new PromptLog(rig.m.store, rig.m.audit, () => new Date(rig.clock.ms))
    await log.load()
    await log.update('boss', { retentionDays: 30 }, undefined, { actor: { kind: 'person', id: 'boss' } })
    await log.maintain()
    expect((await rig.m.store.prompts.search({ limit: 10 })).length).toBe(0)
    await rig.m.store.prompts.insert({ botId: 'li-dev', owner: 'lilei', conversation: 'c', seq: 9, at: at(-80 * DAY), receivedAt: at(0), text: '又一条老的' })
    await log.maintain() // 还不到一小时：不清
    expect((await rig.m.store.prompts.search({ limit: 10 })).length).toBe(1)
    rig.clock.ms += 3_600_001
    await log.maintain()
    expect((await rig.m.store.prompts.search({ limit: 10 })).length).toBe(0)
  })
})

describe('管理后台：按人、按时间看；看正文要写理由，每次查看写审计，审计里没有正文', () => {
  async function seeded() {
    const s = await setup()
    await s.push(s.a, { conversation: 'c1', items: [
      { seq: 1, at: s.at(-5 * DAY), text: '帮我看看这个迁移脚本' },
      { seq: 2, at: s.at(-2 * DAY), text: '回滚步骤怎么写' }
    ] })
    await s.push(s.b, { conversation: 'c9', items: [{ seq: 1, at: s.at(-1 * DAY), text: '写一份设计评审模板' }] })
    return s
  }

  it('列表只有元数据（不含正文），按人统计条数；可按人、按时间筛、翻页', async () => {
    const { adm, at } = await seeded()
    const all = (await adm('GET', 'prompts')).body
    expect(all.prompts).toHaveLength(3)
    expect(all.prompts[0]).toMatchObject({ owner: 'zhangsan', botId: 'zhang-design', conversation: 'c9', seq: 1, at: at(-1 * DAY), chars: 9 })
    expect(JSON.stringify(all)).not.toMatch(/迁移脚本|回滚步骤|设计评审/) // 没有任何正文
    expect(all.prompts[0]).not.toHaveProperty('text')
    expect(all.people).toEqual([
      expect.objectContaining({ owner: 'lilei', count: 2 }),
      expect.objectContaining({ owner: 'zhangsan', count: 1 })
    ])
    expect(all.people[0]).toHaveProperty('ownerName')
    expect(all.people[0].lastAt).toBe(at(-2 * DAY))
    expect(all.next).toBeNull()

    expect((await adm('GET', 'prompts?owner=lilei')).body.prompts.map((p: { seq: number }) => p.seq)).toEqual([2, 1])
    expect((await adm('GET', `prompts?since=${encodeURIComponent(at(-3 * DAY))}&until=${encodeURIComponent(at(-1.5 * DAY))}`)).body.prompts).toHaveLength(1)
    const page = (await adm('GET', 'prompts?limit=2')).body
    expect(page.prompts).toHaveLength(2)
    expect(page.next).toBe(2)
    expect((await adm('GET', `prompts?limit=2&offset=${page.next}`)).body).toMatchObject({ prompts: [expect.anything()], next: null })
    expect((await adm('GET', 'prompts?limit=0')).status).toBe(400)
    expect((await adm('GET', 'prompts?since=garbage')).status).toBe(400)
  })

  it('POST prompts/view：没写理由（少于 2 个字）400，不返回正文也不写 viewed 审计', async () => {
    const { rig, adm } = await seeded()
    expect((await adm('POST', 'prompts/view', {})).status).toBe(400)
    expect((await adm('POST', 'prompts/view', { reason: '' })).status).toBe(400)
    expect((await adm('POST', 'prompts/view', { reason: '看' })).status).toBe(400)
    expect((await adm('POST', 'prompts/view', { reason: 'x'.repeat(301) })).status).toBe(400)
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.prompts.viewed')).toHaveLength(0)
  })

  it('填理由后返回正文；按人 / 时间 / 关键词筛；每次查看写 admin.prompts.viewed（理由、筛选条件、条数），审计里没有正文和关键词', async () => {
    const { rig, adm, at } = await seeded()
    const all = await adm('POST', 'prompts/view', { reason: '做每周总结前核对' })
    expect(all.status).toBe(200)
    expect(all.body.prompts.map((p: { text: string }) => p.text)).toEqual(['写一份设计评审模板', '回滚步骤怎么写', '帮我看看这个迁移脚本'])
    expect(all.body.prompts[0]).toMatchObject({ owner: 'zhangsan', botId: 'zhang-design', conversation: 'c9', seq: 1, at: at(-1 * DAY), chars: 9 })
    expect(all.body.count).toBe(3)

    const one = await adm('POST', 'prompts/view', { reason: '排查问题', owner: 'lilei', since: at(-3 * DAY) })
    expect(one.body.prompts.map((p: { text: string }) => p.text)).toEqual(['回滚步骤怎么写'])
    const q = await adm('POST', 'prompts/view', { reason: '搜一下迁移', q: '迁移' })
    expect(q.body.prompts.map((p: { text: string }) => p.text)).toEqual(['帮我看看这个迁移脚本'])
    const single = await adm('POST', 'prompts/view', { reason: '看这一条', id: all.body.prompts[1].id })
    expect(single.body.prompts.map((p: { text: string }) => p.text)).toEqual(['回滚步骤怎么写'])
    expect((await adm('POST', 'prompts/view', { reason: '没有的关键词', q: '不存在的词' })).body).toMatchObject({ prompts: [], count: 0 })
    expect((await adm('POST', 'prompts/view', { reason: '翻页', limit: 1 })).body).toMatchObject({ next: 1 })

    const audit = (await rig.m.audit.read()).filter(e => e.kind === 'admin.prompts.viewed') as Array<Record<string, unknown>>
    expect(audit).toHaveLength(6) // 每次查看都写，包括没查到东西的
    expect(audit[0]).toMatchObject({ admin: 'boss', reason: '做每周总结前核对', count: 3 })
    expect(audit[1]).toMatchObject({ owner: 'lilei', reason: '排查问题', count: 1 })
    expect(audit[2]).toMatchObject({ hasKeyword: true, keywordChars: 2, count: 1 })
    expect(audit[3]).toMatchObject({ promptId: all.body.prompts[1].id })
    const everything = JSON.stringify(await rig.m.audit.read())
    for (const secret of ['迁移脚本', '回滚步骤', '设计评审模板', '"迁移"', '不存在的词']) expect(everything).not.toContain(secret)
  })

  it('没有令牌 / 用 bot 令牌都进不去', async () => {
    const { rig, a, adm } = await seeded()
    expect((await adm('GET', 'prompts', undefined, null)).status).toBe(401)
    expect((await adm('POST', 'prompts/view', { reason: '看看看' }, a)).status).toBe(401)
    expect((await api(rig, 'GET', '/admin/v1/prompts/summaries')).status).toBe(401)
  })
})
