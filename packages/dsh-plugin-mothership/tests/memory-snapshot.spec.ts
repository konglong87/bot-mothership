import { afterEach, describe, expect, it } from 'vitest'
import { buildSnapshot, createSnapshotJob, dueSlot, localDate } from '../src/memory-snapshot.ts'
import { BOT, fastSettings, makeEnv, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

/** 本地时间（和电脑的时区一致）：测试不依赖时区。 */
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m, 0)

describe('dueSlot：现在该不该交、交哪一天', () => {
  it('没到点：不交；到了点（含之后）：交今天；今天交过了：不交', () => {
    expect(dueSlot(at(11, 20, 59), '21:00', undefined)).toBeUndefined()
    expect(dueSlot(at(11, 21, 0), '21:00', undefined)).toBe('2026-12-11')
    expect(dueSlot(at(11, 23, 30), '21:00', '2026-12-10')).toBe('2026-12-11')
    expect(dueSlot(at(11, 23, 30), '21:00', '2026-12-11')).toBeUndefined()
  })

  it('错过了时间（电脑关着）：开机时补交昨天那一份（不是今天的，今天还没到点）', () => {
    expect(dueSlot(at(12, 8, 0), '21:00', '2026-12-10')).toBe('2026-12-11') // 昨天 21:00 没交
    expect(dueSlot(at(12, 8, 0), '21:00', '2026-12-11')).toBeUndefined() // 昨天交过了
    expect(dueSlot(at(14, 8, 0), '21:00', '2026-12-10')).toBe('2026-12-13') // 关了几天：只补最近的一份
  })

  it('第一次启用（没有记录）：早上开机不补昨天的，等到今天的点', () => {
    expect(dueSlot(at(12, 8, 0), '21:00', undefined)).toBeUndefined()
  })

  it('跨月跨年的「昨天」', () => {
    expect(dueSlot(new Date(2027, 0, 1, 8, 0), '21:00', '2026-12-30')).toBe('2026-12-31')
    expect(localDate(new Date(2026, 11, 1, 0, 5))).toBe('2026-12-01')
  })
})

describe('buildSnapshot：个人记忆 → Markdown（不调模型）', () => {
  it('按主题分组，没有主题的放「未分类」；多行条目缩进；返回条数和指纹（顺序不影响指纹）', () => {
    const a = buildSnapshot('2026-12-11', [
      { id: '1', scope: 'bot:x', topic: '评审习惯', text: '先看测试' },
      { id: '2', scope: 'bot:x', topic: null, text: '第一行\n第二行' },
      { id: '3', scope: 'bot:x', topic: '评审习惯', text: '再看命名' }
    ])
    expect(a.entries).toBe(3)
    expect(a.markdown).toBe('# 记忆快照 · 2026-12-11\n\n共 3 条\n\n## 评审习惯\n\n- 先看测试\n- 再看命名\n\n## 未分类\n\n- 第一行\n  第二行\n')
    const b = buildSnapshot('2026-12-12', [
      { id: '9', scope: 'bot:x', topic: '评审习惯', text: '再看命名' },
      { id: '8', scope: 'bot:x', topic: null, text: '第一行\n第二行' },
      { id: '7', scope: 'bot:x', topic: '评审习惯', text: '先看测试' }
    ])
    expect(b.hash).toBe(a.hash) // 内容一样，日期和 id 不同，指纹不变
    expect(buildSnapshot('2026-12-11', []).entries).toBe(0)
  })
})

describe('快照任务', () => {
  const setup = async (now: { value: Date }) => {
    env = await makeEnv()
    const token = env.creds.token
    const job = createSnapshotJob({ store: env.store, stateKey: BOT.local, ds: env.dsClient, mothership: env.mothership, getToken: () => token, now: () => now.value, log: x => env!.logs.push(x), settingsTtlMs: 0 })
    return { job }
  }
  const tick = (job: Awaited<ReturnType<typeof setup>>['job']) => job.tick(BOT.localId)

  it('到点交一份：正文是 Markdown，条数对；之后同一天不再交', async () => {
    const now = { value: at(11, 20, 0) }
    const { job } = await setup(now)
    env!.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: '喜欢先写测试', topic: '习惯' })
    expect(await tick(job)).toBe('not-due')
    now.value = at(11, 21, 1)
    expect(await tick(job)).toBe('submitted')
    const got = env!.ms.snapshots(BOT.mother)
    expect(got).toHaveLength(1)
    expect(got[0]).toMatchObject({ date: '2026-12-11', body: { entries: 1 } })
    expect((got[0]!.body as { markdown: string }).markdown).toContain('- 喜欢先写测试')
    expect(got[0]!.body).not.toHaveProperty('visibility') // 不写 = 用母舰上的设置
    expect(await tick(job)).toBe('not-due')
    expect(env!.ms.snapshots(BOT.mother)).toHaveLength(1)
  })

  it('错过了：第二天早上开机补交昨天那份，日期写昨天', async () => {
    const now = { value: at(12, 8, 0) }
    const { job } = await setup(now)
    env!.store.saveSnapshotState(BOT.local, { lastDate: '2026-12-10', lastHash: 'old' })
    env!.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: '新记忆' })
    expect(await tick(job)).toBe('submitted')
    expect(env!.ms.snapshots(BOT.mother)[0]).toMatchObject({ date: '2026-12-11' })
  })

  it('当天没变化就跳过：和上一份内容一样，不交，但记下今天已经处理过', async () => {
    const now = { value: at(11, 21, 5) }
    const { job } = await setup(now)
    env!.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: '不变的记忆' })
    expect(await tick(job)).toBe('submitted')
    now.value = at(12, 21, 5)
    expect(await tick(job)).toBe('unchanged')
    expect(env!.ms.snapshots(BOT.mother)).toHaveLength(1)
    expect(env!.store.loadSnapshotState(BOT.local).lastDate).toBe('2026-12-12')
    expect(await tick(job)).toBe('not-due') // 今天不会再算一遍
    env!.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: '后来加的' })
    now.value = at(13, 21, 5)
    expect(await tick(job)).toBe('submitted')
    expect(env!.ms.snapshots(BOT.mother).map(s => s.date)).toEqual(['2026-12-11', '2026-12-13'])
  })

  it('记忆清空了（0 条）：交一份「空」快照（母舰那边看得出来是清空了，不是没交）；之后一直是空的就不再交', async () => {
    const now = { value: at(11, 21, 5) }
    const { job } = await setup(now)
    expect(await tick(job)).toBe('submitted')
    expect(env!.ms.snapshots(BOT.mother)[0]).toMatchObject({ date: '2026-12-11', body: { entries: 0 } })
    expect((env!.ms.snapshots(BOT.mother)[0]!.body as { markdown: string }).markdown).toContain('共 0 条')
    now.value = at(12, 21, 5)
    expect(await tick(job)).toBe('unchanged')
    expect(env!.ms.snapshots(BOT.mother)).toHaveLength(1)
  })

  it('用母舰上的设置：关掉就不交；改了时间就按新时间', async () => {
    const now = { value: at(11, 21, 5) }
    const { job } = await setup(now)
    env!.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: 'x' })
    env!.ms.setSnapshotSettings(BOT.mother, { enabled: false })
    expect(await tick(job)).toBe('disabled')
    env!.ms.setSnapshotSettings(BOT.mother, { enabled: true, at: '22:30' })
    expect(await tick(job)).toBe('not-due')
    now.value = at(11, 22, 31)
    expect(await tick(job)).toBe('submitted')
  })

  it('母舰太旧（设置里没有 snapshot，或交快照 404）：什么都不做、不报错，也不记「已交」', async () => {
    const now = { value: at(11, 21, 5) }
    const { job } = await setup(now)
    env!.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: 'x' })
    env!.ms.setSnapshotSupport(false)
    expect(await tick(job)).toBe('unsupported')
    expect(env!.store.loadSnapshotState(BOT.local).lastDate).toBeUndefined()
    env!.ms.setSnapshotSupport(true)
    env!.ms.failNext('/v1/me/memory-snapshots', 404)
    expect(await tick(job)).toBe('unsupported')
    expect(await tick(job)).toBe('submitted') // 母舰升级后自动恢复
  })

  it('两次同时触发（周期任务和上线那次撞在一起）：只交一份', async () => {
    const now = { value: at(11, 21, 5) }
    const { job } = await setup(now)
    env!.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: 'x' })
    const [a, b] = await Promise.all([tick(job), tick(job)])
    expect([a, b]).toEqual(['submitted', 'submitted']) // 后来的拿到同一次的结果
    expect(env!.ms.snapshots(BOT.mother)).toHaveLength(1)
  })

  it('交失败（500）：抛出去让上层记日志，状态不变，下次再试', async () => {
    const now = { value: at(11, 21, 5) }
    const { job } = await setup(now)
    env!.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: 'x' })
    env!.ms.failNext('/v1/me/memory-snapshots', 500)
    await expect(tick(job)).rejects.toThrow(/500/)
    expect(env!.store.loadSnapshotState(BOT.local).lastDate).toBeUndefined()
    expect(await tick(job)).toBe('submitted')
  })
})

describe('快照太大、被母舰拒绝、设置缓存', () => {
  const setup2 = async (now: { value: Date }, over: { settingsTtlMs?: number } = {}) => {
    env = await makeEnv()
    const token = env.creds.token
    const job = createSnapshotJob({ store: env.store, stateKey: BOT.local, ds: env.dsClient, mothership: env.mothership, getToken: () => token, now: () => now.value, log: x => env!.logs.push(x), ...over })
    return { job }
  }

  it('buildSnapshot 超过上限就截断：条目整条整条留，写明「已截断」和总条数；指纹仍按全部条目算', () => {
    const big = Array.from({ length: 300 }, (_, i) => ({ id: String(i), scope: 'bot:x', topic: i % 2 ? '甲' : null, text: `条目${i} ${'字'.repeat(1000)}` }))
    const full = buildSnapshot('2026-12-11', big, 10_000_000)
    const cut = buildSnapshot('2026-12-11', big)
    expect(Buffer.byteLength(cut.markdown, 'utf8')).toBeLessThanOrEqual(60 * 1024)
    expect(cut.markdown).toContain('已截断')
    expect(cut.markdown).toContain('共 300 条')
    expect(cut.entries).toBe(300)
    expect(cut.hash).toBe(full.hash)
    expect(Buffer.byteLength(full.markdown, 'utf8')).toBeGreaterThan(64 * 1024)
    expect(buildSnapshot('2026-12-11', big.slice(0, 3)).markdown).not.toContain('已截断')
  })

  it('特别大的记忆：截断后能交上去（不会被母舰的 64 KB 上限拒绝）', async () => {
    const now = { value: at(11, 21, 5) }
    const { job } = await setup2(now)
    for (let i = 0; i < 120; i += 1) env!.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: `大条目${i} ${'字'.repeat(1500)}` })
    expect(await job.tick(BOT.localId)).toBe('submitted')
    const body = env!.ms.snapshots(BOT.mother)[0]!.body as { markdown: string }
    expect(Buffer.byteLength(body.markdown, 'utf8')).toBeLessThanOrEqual(64 * 1024)
    expect(body.markdown).toContain('已截断')
  })

  it.each([413, 400])('母舰回 %i（拒收这一份）：当天标成已处理、记日志，不再每个周期重试；第二天照常交', async status => {
    const now = { value: at(11, 21, 5) }
    const { job } = await setup2(now)
    env!.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: 'x' })
    env!.ms.failNext('/v1/me/memory-snapshots', status)
    expect(await job.tick(BOT.localId)).toBe('rejected')
    expect(env!.store.loadSnapshotState(BOT.local).lastDate).toBe('2026-12-11')
    expect(env!.logs.find(l => l.ev === 'memory.snapshot.rejected')).toMatchObject({ date: '2026-12-11', status })
    expect(await job.tick(BOT.localId)).toBe('not-due')
    expect(env!.ms.snapshots(BOT.mother)).toHaveLength(0)
    now.value = at(12, 21, 5)
    expect(await job.tick(BOT.localId)).toBe('submitted')
  })

  it('母舰上的设置缓存按注入的时钟算（不是真实时间）：10 分钟内只问一次，过了 10 分钟再问', async () => {
    const now = { value: at(11, 20, 0) }
    const { job } = await setup2(now)
    const gets = () => env!.ms.requests.filter(r => r.method === 'GET' && r.path === '/v1/me/settings').length
    await job.tick(BOT.localId)
    now.value = at(11, 20, 1)
    await job.tick(BOT.localId)
    expect(gets()).toBe(1)
    now.value = at(11, 20, 11)
    await job.tick(BOT.localId)
    expect(gets()).toBe(2)
  })
})

describe('接进绑定：上线后的周期任务里顺手交快照', () => {
  it('持有租约、点已经到了：交一份；母舰太旧：不交也不报错', async () => {
    env = await makeEnv()
    env.ms.setSnapshotSettings(BOT.mother, { at: '00:00' }) // 00:00 之后任何时刻都算到点
    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: '绑定里的记忆' })
    const b = env.start({ settings: fastSettings() })
    await waitFor(() => b.status().phase === 'online', '上线')
    await waitFor(async () => {
      await b.tick()
      return env!.ms.snapshots(BOT.mother).length === 1
    }, '交快照')
    expect(env.ms.snapshots(BOT.mother)[0]!.body).toMatchObject({ entries: 1 })
    expect(JSON.stringify(env.logs)).not.toContain(env.creds.token)
    await b.tick()
    expect(env.ms.snapshots(BOT.mother)).toHaveLength(1) // 同一天不重复
  })
})
