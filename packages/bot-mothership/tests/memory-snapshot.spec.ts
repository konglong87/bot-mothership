import { describe, expect, it } from 'vitest'
import { listArtifacts, readArtifact } from '../src/collab/collab.ts'
import { CollabError } from '../src/collab/types.ts'
import type { Ctx } from '../src/collab/types.ts'
import { MemorySnapshots, handleMemorySnapshotRequest, memoryWorkItem, splitSettingsPatch } from '../src/memory-snapshots.ts'
import { api, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const body = (over: Record<string, unknown> = {}) => ({ markdown: '# 记忆\n\n- 喜欢先写测试', entries: 1, ...over })
const botCtx = (id: string): Ctx => ({ actor: { kind: 'bot', id } })
const personCtx = (id: string): Ctx => ({ actor: { kind: 'person', id } })

/** lilei 有两个 bot（li-dev、li-ds），zhangsan 有 zhang-design；母舰时钟停在 2026-12-01。 */
const setup = async (over: Parameters<typeof startRig>[0] = {}) => {
  const rig = await startRig(over)
  await rig.add('li-dev', 'dev', 'local', 'lilei')
  await rig.add('li-ds', 'dev', 'local', 'lilei')
  await rig.add('zhang-design', 'design', 'local', 'zhangsan')
  const snaps = new MemorySnapshots({ collab: rig.m.collab, store: rig.m.store, audit: rig.m.audit, now: () => new Date(rig.clock.ms) })
  // 集成时 server.ts 的 access 里要加这一行（见交接说明）；这里模拟接好以后的样子
  rig.m.collab.access = { ...rig.m.collab.access!, trustOf: async id => (await rig.m.registry.get(id))?.trust }
  return { rig, snaps }
}
const bot = async (rig: Rig, id: string) => (await rig.m.registry.get(id))!
const auditRows = async (rig: Rig) => (await rig.m.audit.read()) as unknown as Array<Record<string, unknown>>

describe('记忆快照：交一份', () => {
  it('第一次交：写成 memory 产物（project=memory，workItem=MEM-<bot>），summary 是「日期 · N 条」，默认 private', async () => {
    const { rig, snaps } = await setup()
    const r = await snaps.put(await bot(rig, 'li-dev'), '2026-12-01', body({ entries: 3 }))
    expect(r).toMatchObject({ date: '2026-12-01', entries: 3, visibility: 'private', version: 1, replaced: false, ref: 'MEM-li-dev/memory@v1' })
    const m = await rig.m.collab.store.find('MEM-li-dev', 'memory', { latest: true })
    expect(m).toMatchObject({ project: 'memory', workItem: 'MEM-li-dev', type: 'memory', summary: '2026-12-01 · 3 条', visibility: 'private', author: { kind: 'bot', id: 'li-dev' } })
    expect(memoryWorkItem('li-dev')).toBe('MEM-li-dev')
    expect(await rig.m.collab.store.content(m)).toContain('喜欢先写测试')
    const row = (await auditRows(rig)).find(e => e.kind === 'memory.snapshot.put')!
    expect(row).toMatchObject({ bot: 'li-dev', date: '2026-12-01', entries: 3, visibility: 'private' })
    expect(JSON.stringify(row)).not.toContain('喜欢先写测试') // 审计不写正文
  })

  it('同一天重复交：只留最新的一份（旧的标成 superseded，列表里每天一份）；换一天是新的一份', async () => {
    const { rig, snaps } = await setup()
    const li = await bot(rig, 'li-dev')
    await snaps.put(li, '2026-12-01', body({ markdown: '第一版', entries: 1 }))
    const second = await snaps.put(li, '2026-12-01', body({ markdown: '第二版', entries: 2 }))
    expect(second).toMatchObject({ version: 2, replaced: true })
    await snaps.put(li, '2026-12-02', body({ markdown: '第二天', entries: 2 }))
    const all = await rig.m.collab.store.list({ workItem: 'MEM-li-dev', type: 'memory' })
    expect(all.map(m => [m.version, m.status])).toEqual([[1, 'superseded'], [2, 'draft'], [3, 'draft']])
    const live = await snaps.list('li-dev')
    expect(live.map(s => s.date)).toEqual(['2026-12-02', '2026-12-01']) // 新的在前
    expect(live.find(s => s.date === '2026-12-01')).toMatchObject({ entries: 2, version: 2 })
  })

  it('日期、请求体不合法 → BAD_INPUT；日期不能晚于明天；正文太大 → CONTENT_TOO_LARGE', async () => {
    const { rig, snaps } = await setup()
    const li = await bot(rig, 'li-dev')
    for (const date of ['2026-13-01', '2026-02-30', '12-01', 'today', '2026-12-05']) {
      await expect(snaps.put(li, date, body())).rejects.toMatchObject({ code: 'BAD_INPUT' })
    }
    await expect(snaps.put(li, '2026-12-01', { markdown: '', entries: 0 })).rejects.toMatchObject({ code: 'BAD_INPUT' })
    await expect(snaps.put(li, '2026-12-01', { markdown: 'x', entries: -1 })).rejects.toMatchObject({ code: 'BAD_INPUT' })
    await expect(snaps.put(li, '2026-12-01', { markdown: 'x', entries: 1, visibility: 'everyone' })).rejects.toMatchObject({ code: 'BAD_INPUT' })
    await expect(snaps.put(li, '2026-12-01', body({ markdown: 'x'.repeat(70 * 1024) }))).rejects.toMatchObject({ code: 'CONTENT_TOO_LARGE' })
    expect(await rig.m.collab.store.list({ type: 'memory' })).toHaveLength(0)
  })

  it('不能借通用的写文件接口写：memory 只能由快照接口写（要有日期），也只能写自己的；visibility 只有 memory 能带', async () => {
    const { rig } = await setup()
    const store = rig.m.collab.store
    const mem = { project: 'memory', workItem: 'MEM-li-dev', type: 'memory' as const, content: 'x', memoryDate: '2026-12-01', summary: '2026-12-01 · 1 条' }
    await expect(store.put(botCtx('li-dev'), { project: 'memory', workItem: 'MEM-li-dev', type: 'memory', content: 'x' })).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    await expect(store.put(botCtx('li-dev'), { ...mem, workItem: 'MEM-zhang-design' })).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    await expect(store.put(botCtx('li-dev'), { ...mem, project: 'other' })).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    await expect(store.put(botCtx('lilei'), mem)).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    await expect(store.put(botCtx('li-dev'), { project: 'proj', workItem: 'REQ-1', type: 'doc', content: 'x', visibility: 'team' })).rejects.toMatchObject({ code: 'BAD_CONTENT' })
  })
})

describe('记忆快照：谁能读', () => {
  it('private：作者的 bot 和主人能读；同一主人的另一个 bot、别人的 bot、别的人读不到，列表里也看不到', async () => {
    const { rig, snaps } = await setup()
    await snaps.put(await bot(rig, 'li-dev'), '2026-12-01', body())
    const c = rig.m.collab
    const read = (ctx: Ctx) => readArtifact(c, ctx, 'MEM-li-dev', 'memory', { latest: true })
    expect((await read(botCtx('li-dev'))).content).toContain('喜欢先写测试')
    expect((await read(personCtx('lilei'))).content).toContain('喜欢先写测试') // 作者的主人
    for (const ctx of [botCtx('li-ds'), botCtx('zhang-design'), personCtx('zhangsan')]) {
      await expect(read(ctx)).rejects.toBeInstanceOf(CollabError)
      await expect(read(ctx)).rejects.toMatchObject({ code: 'NOT_VISIBLE' })
      expect(await listArtifacts(c, ctx, { type: 'memory' })).toHaveLength(0)
    }
    expect(await listArtifacts(c, botCtx('li-dev'), { type: 'memory' })).toHaveLength(1)
    expect(await listArtifacts(c, personCtx('lilei'), { type: 'memory' })).toHaveLength(1)
  })

  it('team：全队成员的 bot 和成员本人都能读', async () => {
    const { rig, snaps } = await setup()
    await snaps.put(await bot(rig, 'li-dev'), '2026-12-01', body({ visibility: 'team', markdown: '团队可看' }))
    const c = rig.m.collab
    for (const ctx of [botCtx('li-dev'), botCtx('li-ds'), botCtx('zhang-design'), personCtx('lilei'), personCtx('zhangsan')]) {
      expect((await readArtifact(c, ctx, 'MEM-li-dev', 'memory', { latest: true })).content).toBe('团队可看')
      expect(await listArtifacts(c, ctx, { type: 'memory' })).toHaveLength(1)
    }
  })

  it('不写 visibility 时用这个 bot 的设置（默认 private）；请求体里写了就以请求体为准', async () => {
    const { rig, snaps } = await setup()
    const li = await bot(rig, 'li-dev')
    await snaps.patchSettings('li-dev', { visibility: 'team' }, botCtx('li-dev'))
    expect((await snaps.put(li, '2026-12-01', body())).visibility).toBe('team')
    expect((await snaps.put(li, '2026-12-02', body({ visibility: 'private' }))).visibility).toBe('private')
    expect((await snaps.put(await bot(rig, 'zhang-design'), '2026-12-01', body())).visibility).toBe('private')
  })

  it('管理员：走后台「看内容」，要理由、写审计；列表只有元数据', async () => {
    const { rig, snaps } = await setup({ viewReasonOptional: false })
    await snaps.put(await bot(rig, 'li-dev'), '2026-12-01', body({ markdown: '私密的记忆' }))
    const admin = (await rig.m.adminTokens.create('boss')).token
    const adm = (method: 'GET' | 'POST', path: string, b?: unknown) => api(rig, method, `/admin/v1/${path}`, { token: admin, ...(b !== undefined ? { body: b } : {}) })
    const listed = await adm('GET', 'artifacts?type=memory')
    expect(listed.body.artifacts).toHaveLength(1)
    expect(listed.body.artifacts[0]).toMatchObject({ workItem: 'MEM-li-dev', type: 'memory', visibility: 'private', summary: '2026-12-01 · 1 条' })
    expect(JSON.stringify(listed.body)).not.toContain('私密的记忆')
    expect((await adm('POST', 'artifacts/MEM-li-dev/memory/1/content', {})).status).toBe(400) // 没写理由
    const ok = await adm('POST', 'artifacts/MEM-li-dev/memory/1/content', { reason: '排查同步问题' })
    expect(ok.status).toBe(200)
    expect(ok.body.content).toBe('私密的记忆')
    expect((await auditRows(rig)).find(e => e.kind === 'admin.artifact.viewed' && e.ref === 'MEM-li-dev/memory@v1')).toMatchObject({ reason: '排查同步问题' })
  })
})

describe('记忆快照：不进看板和工作项列表', () => {
  it('memory 产物不出现在看板和工作项列表里（两者共用同一份卡片数据）（普通资料照常出现）', async () => {
    const { rig, snaps } = await setup()
    await snaps.put(await bot(rig, 'li-dev'), '2026-12-01', body())
    await rig.m.collab.store.put(botCtx('li-dev'), { project: 'proj', workItem: 'REQ-B001', type: 'doc', content: '普通资料' })
    const admin = (await rig.m.adminTokens.create('boss')).token
    const names = (b: any): string[] => JSON.stringify(b).match(/"workItem":"[^"]+"/g)?.map(s => s.slice(12, -1)) ?? []
    const items = await api(rig, 'GET', '/admin/v1/work-items', { token: admin })
    expect(items.status).toBe(200)
    expect(names(items.body)).toContain('REQ-B001')
    expect(names(items.body)).not.toContain('MEM-li-dev')
  })
})

describe('记忆快照：接口和设置', () => {
  it('PUT /v1/me/memory-snapshots/:date 永远写进令牌对应的 bot；其它路径不接', async () => {
    const { rig, snaps } = await setup()
    const deps = { snapshots: snaps }
    const li = await bot(rig, 'li-dev')
    const put = await handleMemorySnapshotRequest(deps, { method: 'PUT', path: '/v1/me/memory-snapshots/2026-12-01', bot: li, body: body({ entries: 2 }) })
    expect(put).toMatchObject({ status: 200, body: { ok: true, ref: 'MEM-li-dev/memory@v1', date: '2026-12-01', entries: 2, visibility: 'private' } })
    expect(await handleMemorySnapshotRequest(deps, { method: 'GET', path: '/v1/me', bot: li, body: undefined })).toBeUndefined()
    expect(await handleMemorySnapshotRequest(deps, { method: 'GET', path: '/v1/me/memory-snapshots/2026-12-01', bot: li, body: undefined })).toMatchObject({ status: 405 })
    expect(await handleMemorySnapshotRequest(deps, { method: 'PUT', path: '/v1/me/memory-snapshots/2026-99-99', bot: li, body: body() })).toMatchObject({ status: 400, body: { error: 'bad_request' } })
    expect(await rig.m.collab.store.list({ workItem: 'MEM-zhang-design' })).toHaveLength(0)
  })

  it('设置：默认值、改、别人的不受影响、不合法的拒绝', async () => {
    const { rig, snaps } = await setup()
    expect(await snaps.settings('li-dev')).toEqual({ enabled: true, at: '21:00', visibility: 'private' })
    const patched = await snaps.patchSettings('li-dev', { at: '22:30', enabled: false }, botCtx('li-dev'))
    expect(patched).toEqual({ enabled: false, at: '22:30', visibility: 'private' })
    expect(await snaps.settings('li-dev')).toEqual(patched)
    expect(await snaps.settings('zhang-design')).toEqual({ enabled: true, at: '21:00', visibility: 'private' })
    for (const bad of [{ at: '25:00' }, { at: '9:00' }, { visibility: 'all' }, { nope: 1 }, { enabled: 'yes' }]) {
      await expect(snaps.patchSettings('li-dev', bad, botCtx('li-dev'))).rejects.toMatchObject({ code: 'BAD_INPUT' })
    }
    expect((await auditRows(rig)).find(e => e.kind === 'memory.snapshot.settings')).toMatchObject({ bot: 'li-dev' })
  })

  it('splitSettingsPatch：把请求体里的 snapshot 拿出来，剩下的交给原来的设置处理', () => {
    expect(splitSettingsPatch({ accept: 'all', snapshot: { at: '20:00' } })).toEqual({ snapshot: { at: '20:00' }, rest: { accept: 'all' } })
    expect(splitSettingsPatch({ accept: 'all' })).toEqual({ rest: { accept: 'all' } })
    expect(splitSettingsPatch(null)).toEqual({ rest: null })
  })
})

describe('记忆快照：复核补的', () => {
  const DAY = 86_400_000

  it('external 的 bot 读不到 team 快照（要有 trustOf 才能判断；没接 trustOf 时对别人的 bot 一律不给，宁可少给）', async () => {
    const { rig, snaps } = await setup()
    await rig.add('ext-bot', 'dev', 'external', 'wangwu')
    await snaps.put(await bot(rig, 'li-dev'), '2026-12-01', body({ visibility: 'team', markdown: '团队可看' }))
    const c = rig.m.collab
    const read = (ctx: Ctx) => readArtifact(c, ctx, 'MEM-li-dev', 'memory', { latest: true })
    // 没接 trustOf：别人的 bot 不给，作者本人和人照常
    const original = c.access
    c.access = { ownerOf: original!.ownerOf, sentTo: original!.sentTo }
    await expect(read(botCtx('zhang-design'))).rejects.toMatchObject({ code: 'NOT_VISIBLE' })
    expect((await read(botCtx('li-dev'))).content).toBe('团队可看')
    expect((await read(personCtx('zhangsan'))).content).toBe('团队可看')
    // 接上 trustOf：local 的能读，external 的不行（列表里也看不到）
    c.access = { ...original!, trustOf: async id => (await rig.m.registry.get(id))?.trust }
    expect((await read(botCtx('zhang-design'))).content).toBe('团队可看')
    await expect(read(botCtx('ext-bot'))).rejects.toMatchObject({ code: 'NOT_VISIBLE' })
    expect(await listArtifacts(c, botCtx('ext-bot'), { type: 'memory' })).toHaveLength(0)
    expect(await listArtifacts(c, botCtx('zhang-design'), { type: 'memory' })).toHaveLength(1)
  })

  it('别的 bot 不能占用快照的工作项：project 是 memory 或 workItem 以 MEM- 开头，类型不是 memory 的一律拒绝；受害者照常能交', async () => {
    const { rig, snaps } = await setup()
    const store = rig.m.collab.store
    await expect(store.put(botCtx('zhang-design'), { project: 'p', workItem: 'MEM-li-dev', type: 'doc', content: '占坑' })).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    await expect(store.put(botCtx('zhang-design'), { project: 'memory', workItem: 'WI-1', type: 'doc', content: '占坑' })).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    await expect(store.put(botCtx('zhang-design'), { project: 'memory', workItem: 'MEM-zhang-design', type: 'doc', content: '占坑' })).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    expect((await snaps.put(await bot(rig, 'li-dev'), '2026-12-01', body())).ref).toBe('MEM-li-dev/memory@v1')
  })

  it('路径里的日期编码坏了（%E0%A4%A）：回 400，不抛', async () => {
    const { rig, snaps } = await setup()
    const r = await handleMemorySnapshotRequest({ snapshots: snaps }, { method: 'PUT', path: '/v1/me/memory-snapshots/%E0%A4%A', bot: await bot(rig, 'li-dev'), body: body() })
    expect(r).toMatchObject({ status: 400, body: { error: 'bad_request' } })
  })

  it('日期只收最近 7 天（含今天，到明天为止）', async () => {
    const { rig, snaps } = await setup()
    const li = await bot(rig, 'li-dev')
    await expect(snaps.put(li, '2026-11-23', body())).rejects.toMatchObject({ code: 'BAD_INPUT' }) // 8 天前
    expect((await snaps.put(li, '2026-11-24', body())).date).toBe('2026-11-24') // 7 天前
    expect((await snaps.put(li, '2026-12-02', body())).date).toBe('2026-12-02') // 明天
  })

  it('每个 bot 每天最多交 20 次：第 21 次 429；别的 bot 不受影响；过了一天又能交', async () => {
    const { rig, snaps } = await setup()
    const li = await bot(rig, 'li-dev')
    const deps = { snapshots: snaps }
    const put = (b: typeof li) => handleMemorySnapshotRequest(deps, { method: 'PUT', path: '/v1/me/memory-snapshots/2026-12-01', bot: b, body: body() })
    for (let i = 0; i < 20; i += 1) expect((await put(li))!.status).toBe(200)
    expect(await put(li)).toMatchObject({ status: 429, body: { error: 'rate_limited' } })
    expect((await put(await bot(rig, 'zhang-design')))!.status).toBe(200)
    rig.clock.ms += DAY + 1000
    expect((await put(li))!.status).toBe(200)
  })

  it('旧版本只留最近 30 天：交新快照时，日期早于 30 天前的版本（含旧的 superseded）被删掉', async () => {
    const { rig, snaps } = await setup()
    const li = await bot(rig, 'li-dev')
    await snaps.put(li, '2026-12-01', body({ markdown: '老的' }))
    await snaps.put(li, '2026-12-01', body({ markdown: '老的第二版' }))
    rig.clock.ms += 20 * DAY
    await snaps.put(li, '2026-12-21', body({ markdown: '二十天后' }))
    expect((await snaps.list('li-dev')).map(s => s.date)).toEqual(['2026-12-21', '2026-12-01']) // 还没满 30 天，都在
    rig.clock.ms += 11 * DAY // 12-01 已经是 31 天前
    await snaps.put(li, '2026-12-31', body({ markdown: '三十一天后' }))
    expect((await snaps.list('li-dev')).map(s => s.date)).toEqual(['2026-12-31', '2026-12-21'])
    const left = await rig.m.collab.store.list({ workItem: 'MEM-li-dev', type: 'memory' })
    expect(left.map(m => m.summary?.slice(0, 10)).sort()).toEqual(['2026-12-21', '2026-12-31']) // 文件也真删了（包括被取代的那份）
    expect((await rig.m.collab.store.content(left.find(m => m.summary?.startsWith('2026-12-31'))!))).toBe('三十一天后')
  })
})

