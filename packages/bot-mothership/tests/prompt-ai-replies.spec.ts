import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PromptLog } from '../src/prompt-log.ts'
import { PromptSummaries, weekWindow } from '../src/prompt-summary.ts'
import { MIGRATIONS, SqliteStore } from '../src/store/sqlite.ts'
import { api, startRig } from './helpers.ts'

/** 会话日志加 AI 回复（精简版）和按会话聚合。 */

const DAY = 86_400_000

async function setup() {
  const rig = await startRig({ viewReasonOptional: false })
  const a = await rig.add('li-dev', 'dev', 'local', 'lilei')
  const b = await rig.add('zhang-design', 'design', 'local', 'zhangsan')
  const admin = (await rig.m.adminTokens.create('boss')).token
  const lease = (token: string) => api(rig, 'POST', '/v1/lease', { token, headers: { 'x-bot-instance': 'laptop-1' }, body: {} })
  await lease(a)
  await lease(b)
  const push = (token: string, body: unknown) => api(rig, 'POST', '/v1/prompts', { token, headers: { 'x-bot-instance': 'laptop-1' }, body })
  const mine = (token: string, query = '') => api(rig, 'GET', `/v1/me/prompts${query}`, { token })
  const adm = (method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown, token: string | null = admin) => api(rig, method, `/admin/v1/${path}`, { ...(token ? { token } : {}), ...(body !== undefined ? { body } : {}) })
  const at = (offsetMs: number) => new Date(rig.clock.ms + offsetMs).toISOString()
  return { rig, a, b, admin, push, mine, adm, at }
}
type Rig = Awaited<ReturnType<typeof setup>>

const SESSION = 'session-li-dev-1'
/** 一个会话：两轮（人问 + AI 答），第二轮 AI 回复带工具名。 */
const conversationBody = (at: Rig['at'], sessionId: string | undefined = SESSION) => ({
  conversation: SESSION,
  ...(sessionId ? { sessionId } : {}),
  items: [
    { seq: 1, at: at(-5000), text: '帮我看看这个迁移脚本', role: 'user' },
    { seq: 1, at: at(-4000), text: '脚本没问题，建议加回滚步骤。', role: 'assistant' },
    { seq: 5, at: at(-3000), text: '再加一个回滚步骤', role: 'user' },
    { seq: 5, at: at(-2000), text: '已加好。', role: 'assistant', tools: 'Edit×2, Bash×1' }
  ]
})

describe('POST /v1/prompts：AI 回复', () => {
  it('assistant 记录和同一轮人的话 seq 相同也不冲突；带 sessionId 和工具名行；重传算 duplicates', async () => {
    const { rig, a, push, at } = await setup()
    const first = await push(a, conversationBody(at))
    expect(first.status).toBe(200)
    expect(first.body).toEqual({ accepted: 4, duplicates: 0, rejected: 0, dropped: 0 })
    expect((await push(a, conversationBody(at))).body).toMatchObject({ accepted: 0, duplicates: 4 })
    const rows = await rig.m.store.prompts.bySession(SESSION, { limit: 10 })
    expect(rows.map(r => [r.role, r.seq, r.sessionId, r.tools])).toEqual([
      ['user', 1, SESSION, null],
      ['assistant', 1, SESSION, null],
      ['user', 5, SESSION, null],
      ['assistant', 5, SESSION, 'Edit×2, Bash×1']
    ])
    const audit = (await rig.m.audit.read()).filter(e => e.kind === 'prompts.append') as Array<Record<string, unknown>>
    expect(audit[0]).toMatchObject({ accepted: 4, dropped: 0 })
    expect(JSON.stringify(audit)).not.toContain('迁移脚本') // 审计里没有正文
  })

  it('AI 回复正文服务端封顶 3000 字（人的话仍是 2000 字）；工具名行封顶；role 不认识的算 rejected；tools 只对 assistant 有效', async () => {
    const { rig, a, push, at } = await setup()
    const r = await push(a, {
      conversation: 'c1',
      items: [
        { seq: 1, at: at(-1000), text: '问'.repeat(2500), role: 'user', tools: '不该存' },
        { seq: 1, at: at(-900), text: '答'.repeat(3500), role: 'assistant', tools: `Read×1, ${'x'.repeat(1500)}` },
        { seq: 2, at: at(-800), text: '别的角色', role: 'system' },
        { seq: 3, at: at(-700), text: '  ', role: 'assistant' }
      ]
    })
    expect(r.body).toMatchObject({ accepted: 2, rejected: 2 })
    const rows = await rig.m.store.prompts.bySession('c1', { limit: 10 })
    expect([...rows[0]!.text]).toHaveLength(2000)
    expect(rows[0]!.tools).toBeNull()
    expect([...rows[1]!.text]).toHaveLength(3000)
    expect([...rows[1]!.tools!].length).toBe(1000)
  })

  it('老插件兼容：没有 role、没有 sessionId = 人的话，session_id 为空；/v1/me/prompts 照旧只返回人的话', async () => {
    const { rig, a, push, mine, at } = await setup()
    const r = await push(a, { conversation: 'session-old', items: [{ seq: 1, at: at(-1000), text: '老插件打的字' }] })
    expect(r.body).toMatchObject({ accepted: 1, rejected: 0 })
    const [row] = await rig.m.store.prompts.search({ limit: 5 })
    expect(row).toMatchObject({ role: 'user', sessionId: null, tools: null })
    await push(a, conversationBody(at))
    const list = (await mine(a)).body.items as Array<{ role: string; text: string }>
    expect(list.every(i => i.role === 'user')).toBe(true)
    expect((await mine(a, '?role=all')).body.items).toHaveLength(5)
    expect((await mine(a, '?role=assistant')).body.items.map((i: { tools?: string }) => i.tools)).toEqual(['Edit×2, Bash×1', undefined])
    expect((await mine(a, '?role=bogus')).status).toBe(400)
  })

  it('sessionId 不合规 400', async () => {
    const { a, push, at } = await setup()
    expect((await push(a, { ...conversationBody(at), sessionId: 'bad id with spaces' })).status).toBe(400)
  })
})

describe('「保存 AI 回复」总开关、AI 回复保留天数（设置页的新增两项）', () => {
  it('默认开 / 30 天；/v1/me 和 /v1/public/info 告诉插件；设置接口列出五项，改动写审计', async () => {
    const { rig, a, adm } = await setup()
    expect((await api(rig, 'GET', '/v1/me', { token: a })).body).toMatchObject({ promptLog: true, promptAiReplies: true })
    expect((await api(rig, 'GET', '/v1/public/info')).body).toMatchObject({ promptAiReplies: true })
    const view = (await adm('GET', 'settings/prompt-log')).body
    expect(view.settings.map((s: { key: string }) => s.key)).toEqual(['enabled', 'retentionDays', 'aiReplies', 'aiRetentionDays', 'segmentGapMinutes'])
    expect(view.settings.find((s: { key: string }) => s.key === 'aiReplies')).toMatchObject({ type: 'boolean', value: true, default: true, overridden: false })
    expect(view.settings.find((s: { key: string }) => s.key === 'aiRetentionDays')).toMatchObject({ type: 'number', unit: '天', min: 1, max: 3650, value: 30, default: 30, overridden: false })

    const r = await adm('PATCH', 'settings/prompt-log', { values: { aiReplies: false, aiRetentionDays: 7 }, reason: '只留一周' })
    expect(r.status).toBe(200)
    expect(r.body.changed.sort()).toEqual(['aiReplies', 'aiRetentionDays'])
    expect((await api(rig, 'GET', '/v1/me', { token: a })).body.promptAiReplies).toBe(false)
    const audit = (await rig.m.audit.read()).filter(e => e.kind === 'admin.settings.updated').at(-1) as Record<string, unknown>
    expect(audit).toMatchObject({ section: 'prompt-log', before: { aiReplies: true, aiRetentionDays: 30 }, after: { aiReplies: false, aiRetentionDays: 7 }, reason: '只留一周' })

    expect((await adm('PATCH', 'settings/prompt-log', { values: { aiRetentionDays: 0 } })).status).toBe(400)
    expect((await adm('PATCH', 'settings/prompt-log', { values: { aiRetentionDays: 3651 } })).status).toBe(400)
    expect((await adm('PATCH', 'settings/prompt-log', { values: { aiRetentionDays: 1.5 } })).status).toBe(400)
    expect((await adm('PATCH', 'settings/prompt-log', { values: { aiReplies: 'no' } })).status).toBe(400)
    const back = await adm('POST', 'settings/prompt-log/reset', { keys: ['aiReplies', 'aiRetentionDays'] })
    expect(back.body.settings.filter((s: { overridden: boolean }) => s.overridden)).toEqual([])
  })

  it('改过的两项存在库里：重新加载还在', async () => {
    const { rig, adm } = await setup()
    await adm('PATCH', 'settings/prompt-log', { values: { aiReplies: false, aiRetentionDays: 10 } })
    const log = new PromptLog(rig.m.store, rig.m.audit, () => new Date(rig.clock.ms))
    await log.load()
    expect(log.aiRepliesEnabled()).toBe(false)
    expect(log.aiRetentionDays()).toBe(10)
    expect(log.retentionDays()).toBe(90)
  })

  it('总开关关了：assistant 记录一律丢弃并在响应里数出来（dropped），人的话照收；打开后恢复', async () => {
    const { rig, a, push, adm, at } = await setup()
    await adm('PATCH', 'settings/prompt-log', { values: { aiReplies: false } })
    const r = await push(a, conversationBody(at))
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ accepted: 2, duplicates: 0, rejected: 0, dropped: 2 })
    expect((await rig.m.store.prompts.bySession(SESSION, { limit: 10 })).map(x => x.role)).toEqual(['user', 'user'])
    await adm('PATCH', 'settings/prompt-log', { values: { aiReplies: true } })
    expect((await push(a, conversationBody(at))).body).toMatchObject({ accepted: 2, duplicates: 2, dropped: 0 })
  })

  it('团队总开关关了：整个上传 403，AI 回复也一样', async () => {
    const { a, push, adm, at } = await setup()
    await adm('PATCH', 'settings/prompt-log', { values: { enabled: false } })
    const r = await push(a, conversationBody(at))
    expect(r.status).toBe(403)
    expect(r.body).toMatchObject({ error: 'prompt_log_disabled' })
  })
})

describe('保留期分角色：人的话 90 天，AI 回复 30 天（可分别改），自动清理按角色分别过期', () => {
  it('purge 分别按各自的天数删；审计只记条数（分角色），不带正文', async () => {
    const { rig, a, push, adm, at } = await setup()
    await push(a, {
      conversation: 'c1',
      sessionId: 'c1',
      items: [
        { seq: 1, at: at(-70 * DAY), text: '七十天前的问', role: 'user' },
        { seq: 1, at: at(-70 * DAY + 1000), text: '七十天前的答（早已过期）', role: 'assistant' }, // 早于 30 天：上传时就不收
        { seq: 2, at: at(-20 * DAY), text: '二十天前的问', role: 'user' },
        { seq: 2, at: at(-20 * DAY + 1000), text: '二十天前的答', role: 'assistant' }
      ]
    })
    expect((await rig.m.store.prompts.bySession('c1', { limit: 10 })).map(r => [r.role, r.seq])).toEqual([['user', 1], ['user', 2], ['assistant', 2]]) // 七十天前的 AI 回复根本没收
    expect(await rig.m.promptLog.purge()).toBe(0)
    rig.clock.ms += 15 * DAY // 二十天前的 → 三十五天前：AI 回复过期，人的话还在
    expect(await rig.m.promptLog.purge()).toBe(1)
    expect((await rig.m.store.prompts.bySession('c1', { limit: 10 })).map(r => [r.role, r.seq])).toEqual([['user', 1], ['user', 2]])
    await adm('PATCH', 'settings/prompt-log', { values: { retentionDays: 30 } })
    expect(await rig.m.promptLog.purge()).toBe(2) // 人的话改成 30 天：七十天前（现在 85 天前）和三十五天前的都过期
    const audit = (await rig.m.audit.read()).filter(e => e.kind === 'prompts.purged') as Array<Record<string, unknown>>
    expect(audit.map(e => [e.deletedUser, e.deletedAssistant])).toEqual([[0, 1], [2, 0]])
    expect(JSON.stringify(audit)).not.toMatch(/七十天|二十天/)
  })

  it('AI 回复保留天数改大后，按新的算（人的话不受影响）', async () => {
    const { rig, a, push, adm, at } = await setup()
    await adm('PATCH', 'settings/prompt-log', { values: { aiRetentionDays: 60 } })
    await push(a, { conversation: 'c1', items: [{ seq: 1, at: at(-50 * DAY), text: '五十天前的答', role: 'assistant' }, { seq: 1, at: at(-50 * DAY), text: '五十天前的问', role: 'user' }] })
    expect((await rig.m.store.prompts.bySession('c1', { limit: 10 })).map(r => r.role)).toEqual(['user', 'assistant']) // 60 天内的 AI 回复收下
    expect(await rig.m.promptLog.purge()).toBe(0)
    rig.clock.ms += 11 * DAY
    expect(await rig.m.promptLog.purge()).toBe(1) // 61 天前的 AI 回复过期；人的话（61 天前）还在 90 天内
  })
})

describe('按会话聚合：列表（免理由、不含正文）', () => {
  async function seeded() {
    const s = await setup()
    await s.push(s.a, conversationBody(s.at)) // lilei 的新会话：2 人 + 2 AI
    await s.push(s.a, { conversation: 'session-li-dev-old', items: [{ seq: 1, at: s.at(-10 * DAY), text: '老插件时代的话' }, { seq: 2, at: s.at(-9 * DAY), text: '老插件时代的第二句' }] }) // 没有 sessionId：按 conversation 聚合
    await s.push(s.b, { conversation: 'session-zhang-1', sessionId: 'session-zhang-1', items: [{ seq: 1, at: s.at(-1 * DAY), text: '写一份设计评审模板', role: 'user' }, { seq: 1, at: s.at(-1 * DAY + 5000), text: '模板如下：……', role: 'assistant', tools: 'Write×1' }] })
    return s
  }

  it('每个会话一行：成员、bot、起止时间、人 / AI 条数；最近有动静的在前；不含任何正文', async () => {
    const { adm, at } = await seeded()
    const r = (await adm('GET', 'prompts/sessions')).body
    expect(r.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual([SESSION, 'session-zhang-1', 'session-li-dev-old'])
    expect(r.sessions[0]).toMatchObject({ sessionId: SESSION, botId: 'li-dev', owner: 'lilei', ownerName: expect.any(String), firstAt: at(-5000), lastAt: at(-2000), userCount: 2, assistantCount: 2 })
    expect(r.sessions[1]).toMatchObject({ botId: 'zhang-design', owner: 'zhangsan', userCount: 1, assistantCount: 1 })
    expect(r.sessions[2]).toMatchObject({ botId: 'li-dev', userCount: 2, assistantCount: 0, firstAt: at(-10 * DAY), lastAt: at(-9 * DAY) }) // 老记录回退到 conversation
    expect(r.next).toBeNull()
    expect(JSON.stringify(r)).not.toMatch(/迁移脚本|回滚|设计评审|老插件时代|Edit|Bash/) // 没有正文，也没有工具名
  })

  it('老记录（没有 sessionId）和新记录同一个 conversation 聚合成一个会话', async () => {
    const { push, a, adm, at } = await seeded()
    await push(a, { conversation: 'session-li-dev-old', sessionId: 'session-li-dev-old', items: [{ seq: 3, at: at(-1000), text: '升级后新插件打的', role: 'user' }, { seq: 3, at: at(-500), text: '回复', role: 'assistant' }] })
    const r = (await adm('GET', 'prompts/sessions?owner=lilei')).body
    const old = r.sessions.find((s: { sessionId: string }) => s.sessionId === 'session-li-dev-old')
    expect(old).toMatchObject({ userCount: 3, assistantCount: 1 })
    expect(r.sessions.filter((s: { sessionId: string }) => s.sessionId === 'session-li-dev-old')).toHaveLength(1)
  })

  it('按成员 / bot / 时间筛、翻页；参数不对 400', async () => {
    const { adm, at } = await seeded()
    expect((await adm('GET', 'prompts/sessions?owner=zhangsan')).body.sessions).toHaveLength(1)
    expect((await adm('GET', 'prompts/sessions?bot=li-dev')).body.sessions).toHaveLength(2)
    const since = encodeURIComponent(at(-3 * DAY))
    expect((await adm('GET', `prompts/sessions?since=${since}`)).body.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual([SESSION, 'session-zhang-1']) // 命中的会话整个返回
    const until = encodeURIComponent(at(-8 * DAY))
    expect((await adm('GET', `prompts/sessions?until=${until}`)).body.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual(['session-li-dev-old'])
    const page = (await adm('GET', 'prompts/sessions?limit=2')).body
    expect(page.sessions).toHaveLength(2)
    expect(page.next).toBe(2)
    expect((await adm('GET', `prompts/sessions?limit=2&offset=${page.next}`)).body).toMatchObject({ sessions: [expect.anything()], next: null })
    expect((await adm('GET', 'prompts/sessions?limit=0')).status).toBe(400)
    expect((await adm('GET', 'prompts/sessions?since=garbage')).status).toBe(400)
    expect((await adm('GET', 'prompts/sessions?role=user')).status).toBe(400)
  })

  it('q 按正文关键词搜（AI 回复里的词也算，命中任一条就整个会话返回）；因为能探测正文，要写理由、写审计（没有关键词和正文）', async () => {
    const { rig, adm } = await seeded()
    const noReason = await adm('GET', `prompts/sessions?q=${encodeURIComponent('加好')}`)
    expect(noReason.status).toBe(400)
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.prompts.sessions.searched')).toHaveLength(0)
    const hit = await adm('GET', `prompts/sessions?q=${encodeURIComponent('已加好')}&reason=${encodeURIComponent('排查回滚问题')}`) // 只出现在 AI 回复里
    expect(hit.status).toBe(200)
    expect(hit.body.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual([SESSION])
    expect(hit.body.sessions[0]).toMatchObject({ userCount: 2, assistantCount: 2 }) // 条数按整个会话算
    expect((await adm('GET', `prompts/sessions?q=${encodeURIComponent('设计评审')}&reason=${encodeURIComponent('排查问题')}`)).body.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual(['session-zhang-1'])
    expect((await adm('GET', `prompts/sessions?q=${encodeURIComponent('根本没有的词')}&reason=${encodeURIComponent('排查问题')}`)).body.sessions).toEqual([])
    const audit = (await rig.m.audit.read()).filter(e => e.kind === 'admin.prompts.sessions.searched') as Array<Record<string, unknown>>
    expect(audit).toHaveLength(3)
    expect(audit[0]).toMatchObject({ admin: 'boss', reason: '排查回滚问题', hasKeyword: true, keywordChars: 3, count: 1 })
    const all = JSON.stringify(await rig.m.audit.read())
    for (const secret of ['已加好', '设计评审', '根本没有的词']) expect(all).not.toContain(secret)
  })

  it('没有令牌 / 用 bot 令牌都进不去', async () => {
    const { rig, a, adm } = await seeded()
    expect((await adm('GET', 'prompts/sessions', undefined, null)).status).toBe(401)
    expect((await adm('GET', 'prompts/sessions', undefined, a)).status).toBe(401)
    expect((await adm('POST', `prompts/sessions/${SESSION}/view`, { reason: '看看看' }, null)).status).toBe(401)
    expect((await adm('POST', `prompts/sessions/${SESSION}/view`, { reason: '看看看' }, a)).status).toBe(401)
    expect((await api(rig, 'GET', '/admin/v1/prompts/sessions')).status).toBe(401)
  })
})

describe('按会话聚合：详情（含正文，要理由、写审计）', () => {
  async function seeded() {
    const s = await setup()
    await s.push(s.a, conversationBody(s.at))
    await s.push(s.a, { conversation: 'session-li-dev-old', items: [{ seq: 1, at: s.at(-10 * DAY), text: '老插件时代的话' }] })
    return s
  }

  it('没写理由（少于 2 个字）400，不返回正文也不写审计', async () => {
    const { rig, adm } = await seeded()
    for (const reason of ['', '看', 'x'.repeat(301)]) expect((await adm('POST', `prompts/sessions/${SESSION}/view`, { reason })).status).toBe(400)
    expect((await adm('POST', `prompts/sessions/${SESSION}/view`, {})).status).toBe(400)
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.prompts.session.viewed')).toHaveLength(0)
  })

  it('填理由后按时间顺序返回整个会话：人的话、AI 回复、工具名行；写审计（理由、会话编号、条数），审计里没有正文', async () => {
    const { rig, adm, at } = await seeded()
    const r = await adm('POST', `prompts/sessions/${SESSION}/view`, { reason: '排查迁移脚本问题' })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ sessionId: SESSION, botId: 'li-dev', owner: 'lilei', count: 4, next: null })
    expect(r.body.records.map((x: { role: string; seq: number; text: string }) => [x.role, x.seq, x.text])).toEqual([
      ['user', 1, '帮我看看这个迁移脚本'],
      ['assistant', 1, '脚本没问题，建议加回滚步骤。'],
      ['user', 5, '再加一个回滚步骤'],
      ['assistant', 5, '已加好。']
    ])
    expect(r.body.records[3]).toMatchObject({ tools: 'Edit×2, Bash×1', at: at(-2000), chars: 4 })
    expect(r.body.records[0]).not.toHaveProperty('tools')
    const audit = (await rig.m.audit.read()).filter(e => e.kind === 'admin.prompts.session.viewed') as Array<Record<string, unknown>>
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ admin: 'boss', reason: '排查迁移脚本问题', sessionId: SESSION, count: 4 })
    const all = JSON.stringify(await rig.m.audit.read())
    for (const secret of ['帮我看看这个迁移脚本', '脚本没问题', '已加好', 'Edit']) expect(all).not.toContain(secret)
  })

  it('老记录（没有 sessionId）用 conversation 也能查；不存在的会话 404（不写审计）；编号不合规 400；翻页', async () => {
    const { rig, adm } = await seeded()
    const old = await adm('POST', 'prompts/sessions/session-li-dev-old/view', { reason: '看老记录' })
    expect(old.body.records.map((x: { text: string }) => x.text)).toEqual(['老插件时代的话'])
    const miss = await adm('POST', 'prompts/sessions/nope/view', { reason: '看看' })
    expect(miss.status).toBe(404)
    expect((await adm('POST', `prompts/sessions/${encodeURIComponent('bad id')}/view`, { reason: '看看' })).status).toBe(400)
    expect((await adm('POST', `prompts/sessions/${SESSION}/view`, { reason: '看看', limit: 0 })).status).toBe(400)
    expect((await adm('POST', `prompts/sessions/${SESSION}/view`, { reason: '看看', limit: 501 })).status).toBe(400)
    expect((await adm('POST', `prompts/sessions/${SESSION}/view`, { reason: '看看', offset: -1 })).status).toBe(400)
    const page = (await adm('POST', `prompts/sessions/${SESSION}/view`, { reason: '翻页看', limit: 3 })).body
    expect(page).toMatchObject({ count: 3, next: 3 })
    expect((await adm('POST', `prompts/sessions/${SESSION}/view`, { reason: '翻页看', limit: 3, offset: 3 })).body).toMatchObject({ count: 1, next: null })
    const audit = (await rig.m.audit.read()).filter(e => e.kind === 'admin.prompts.session.viewed')
    expect(audit).toHaveLength(3) // 404 和参数不对的不写
  })

  it('旧的 GET 详情接口已经删掉：不管带不带 reason 都进不去，也不写审计；理由放在请求体里，查询串里的 reason 不算', async () => {
    const { rig, adm } = await seeded()
    for (const path of [`prompts/sessions/${SESSION}`, `prompts/sessions/${SESSION}?reason=${encodeURIComponent('排查迁移脚本问题')}`]) {
      const r = await adm('GET', path)
      expect(r.status).toBeGreaterThanOrEqual(400)
      expect(JSON.stringify(r.body)).not.toContain('帮我看看这个迁移脚本') // 没有正文
    }
    expect((await adm('POST', `prompts/sessions/${SESSION}/view?reason=${encodeURIComponent('排查迁移脚本问题')}`, {})).status).toBe(400) // 查询串里的理由不认
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.prompts.session.viewed')).toHaveLength(0)
  })

  it('现有列表加 session= 过滤（两种角色都看），role= 过滤；平铺列表默认仍只有人的话', async () => {
    const { adm } = await seeded()
    expect((await adm('GET', 'prompts')).body.prompts.every((p: { role: string }) => p.role === 'user')).toBe(true)
    expect((await adm('GET', 'prompts')).body.prompts).toHaveLength(3)
    expect((await adm('GET', 'prompts')).body.people).toEqual([expect.objectContaining({ owner: 'lilei', count: 3 })]) // 按人统计只算人的话
    const inSession = (await adm('GET', `prompts?session=${SESSION}`)).body
    expect(inSession.prompts).toHaveLength(4)
    expect(inSession.prompts.every((p: { sessionId: string; text?: string }) => p.sessionId === SESSION && p.text === undefined)).toBe(true)
    expect(JSON.stringify(inSession)).not.toMatch(/迁移脚本|Edit/) // 列表仍然只有元数据
    expect((await adm('GET', `prompts?session=${SESSION}&role=assistant`)).body.prompts).toHaveLength(2)
    expect((await adm('GET', 'prompts?role=assistant')).body.prompts).toHaveLength(2)
    expect((await adm('GET', 'prompts?session=session-li-dev-old')).body.prompts[0]).toMatchObject({ sessionId: 'session-li-dev-old' }) // 老记录的 sessionId 回退成 conversation
    expect((await adm('GET', 'prompts?role=system')).status).toBe(400)
    expect((await adm('POST', 'prompts/view', { reason: '看会话', session: SESSION })).body.prompts).toHaveLength(4)
    expect((await adm('POST', 'prompts/view', { reason: '看一方', role: 'assistant' })).body.prompts.map((p: { text: string }) => p.text)).toEqual(['已加好。', '脚本没问题，建议加回滚步骤。'])
  })
})

describe('每周总结只统计人的话，不含 AI 回复', () => {
  it('listRange / countByOwner 只取 role = user', async () => {
    const { rig, a, push, at } = await setup()
    await push(a, conversationBody(at))
    const rows = await rig.m.store.prompts.listRange(at(-DAY), at(DAY), 100)
    expect(rows.map(r => r.role)).toEqual(['user', 'user'])
    expect(await rig.m.store.prompts.countByOwner({})).toEqual([expect.objectContaining({ owner: 'lilei', count: 2 })])
  })

  it('生成总结：条数只算人的话；发给模型的请求里没有 AI 回复和工具名', async () => {
    const rig = await startRig()
    await rig.add('li-dev', 'dev', 'local', 'lilei')
    const win = weekWindow(new Date(rig.clock.ms), 8)
    const day = (n: number) => new Date(win.start.getFullYear(), win.start.getMonth(), win.start.getDate() + n, 10).toISOString()
    const ins = (r: { seq: number; day: number; text: string; role: 'user' | 'assistant'; tools?: string }) => rig.m.store.prompts.insert({ botId: 'li-dev', owner: 'lilei', conversation: 'c1', seq: r.seq, at: day(r.day), receivedAt: day(r.day), text: r.text, role: r.role, sessionId: 'c1', tools: r.tools ?? null })
    await ins({ seq: 1, day: 0, text: '帮我看看这个迁移脚本', role: 'user' })
    await ins({ seq: 1, day: 0, text: 'AI回复：机密的诊断结论', role: 'assistant', tools: 'SecretTool×3' })
    await ins({ seq: 2, day: 1, text: '回滚步骤怎么写', role: 'user' })
    const bodies: string[] = []
    const fetchStub = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(String(init?.body))
      return new Response(JSON.stringify({ choices: [{ message: { content: '这周在做迁移。' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    const config = { baseUrl: 'https://llm.example.com/v1', apiKey: 'not-a-real-key', model: 'demo-chat' }
    const make = (withModel: boolean) => new PromptSummaries({ store: rig.m.store, audit: rig.m.audit, now: () => new Date(rig.clock.ms), notify: async () => undefined, ownerNames: async () => new Map([['lilei', '示例成员甲']]), ...(withModel ? { config, fetch: fetchStub } : {}), log: () => undefined })
    const r = (await make(true).generate())!
    expect(r.summary).toMatchObject({ method: 'ai', promptCount: 2 }) // 只算人的话
    expect(r.summary.people).toMatchObject([{ owner: 'lilei', count: 2 }])
    expect(bodies.length).toBeGreaterThan(0)
    const sent = bodies.join('\n')
    expect(sent).toContain('迁移脚本')
    expect(sent).not.toMatch(/机密|SecretTool/) // 发给模型的内容里没有 AI 回复和工具名
    expect(JSON.stringify(r.summary)).not.toMatch(/机密|SecretTool/)
  })
})

describe('迁移 24：会话日志表加 role / session_id / tools，唯一键加 role；对 1.4.0 的旧库安全', () => {
  it('在第 23 版（1.4.0）形状的库上升级：数据、id 原样保留，role = user，session_id 为空，可继续写入 assistant 记录', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'migrate-24-'))
    try {
      const path = join(dir, 'v23.db')
      const { DatabaseSync } = await import('node:sqlite')
      const old = new DatabaseSync(path)
      for (const m of MIGRATIONS.filter(x => x.version <= 23)) old.exec(m.sql)
      old.exec('PRAGMA user_version = 23')
      const ins = old.prepare('INSERT INTO prompt_log (bot_id, owner, conversation, seq, at, received_at, text) VALUES (?, ?, ?, ?, ?, ?, ?)')
      const N = 5000
      old.exec('BEGIN')
      for (let i = 0; i < N; i += 1) ins.run(`bot-${i % 7}`, `owner-${i % 3}`, `session-${i % 11}`, i, new Date(Date.UTC(2026, 10, 1) + i * 60_000).toISOString(), '2026-12-01T00:00:00.000Z', `第 ${i} 条`)
      old.exec('COMMIT')
      const before = old.prepare('SELECT id, bot_id, owner, conversation, seq, at, received_at, text FROM prompt_log ORDER BY id').all()
      const seqBefore = Number((old.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'prompt_log'").get() as { seq: number }).seq)
      old.close()

      const store = new SqliteStore(path)
      await store.close()
      const upgraded = new DatabaseSync(path)
      expect(Number((upgraded.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(24)
      const after = upgraded.prepare('SELECT id, bot_id, owner, conversation, seq, at, received_at, text FROM prompt_log ORDER BY id').all()
      expect(after).toEqual(before) // 一条不少、内容和 id 都不变
      expect(upgraded.prepare("SELECT COUNT(*) AS n FROM prompt_log WHERE role = 'user' AND session_id IS NULL AND tools IS NULL").get()).toEqual({ n: N })
      const indexes = (upgraded.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'prompt_log'").all() as Array<{ name: string }>).map(i => i.name)
      expect(indexes).toEqual(expect.arrayContaining(['idx_prompt_log_at', 'idx_prompt_log_owner', 'idx_prompt_log_session', 'idx_prompt_log_role_at']))
      upgraded.close()

      const again = new SqliteStore(path) // 再打开一次：不会重复迁移
      expect(await again.prompts.insert({ botId: 'bot-0', owner: 'owner-0', conversation: 'session-0', seq: 0, at: '2026-12-02T00:00:00.000Z', receivedAt: '2026-12-02T00:00:00.000Z', text: '同一个 seq 的 AI 回复', role: 'assistant', sessionId: 'session-0', tools: 'Read×1' })).toBe(true) // 同 (bot, 对话, seq)、不同 role 不冲突
      expect(await again.prompts.insert({ botId: 'bot-0', owner: 'owner-0', conversation: 'session-0', seq: 0, at: '2026-12-02T00:00:00.000Z', receivedAt: '2026-12-02T00:00:00.000Z', text: '重复', role: 'assistant' })).toBe(false)
      expect(await again.prompts.insert({ botId: 'bot-0', owner: 'owner-0', conversation: 'session-0', seq: 0, at: '2026-12-02T00:00:00.000Z', receivedAt: '2026-12-02T00:00:00.000Z', text: '老行为：同一个 seq 的人的话不能重复' })).toBe(false)
      const [added] = await again.prompts.bySession('session-0', { limit: 1, offset: 0 })
      expect(added).toBeDefined()
      const rows = await again.prompts.search({ session: 'session-0', role: 'assistant', limit: 5 })
      expect(rows[0]!.id).toBeGreaterThan(seqBefore) // 自增编号接着旧的往后
      await again.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('role 只能是 user / assistant（表上有 CHECK）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'migrate-24-'))
    try {
      const store = new SqliteStore(join(dir, 'm.db'))
      await expect(store.prompts.insert({ botId: 'a', owner: 'o', conversation: 'c', seq: 1, at: '2026-12-01T00:00:00.000Z', receivedAt: '2026-12-01T00:00:00.000Z', text: 'x', role: 'system' as never })).rejects.toThrow()
      await store.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
