import { describe, expect, it } from 'vitest'
import { startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'
import type { BotRole, Trust } from '../src/model.ts'

/** 注册一个 bot，返回注册表里的整行（find 要的是发起人的 BotRow）。 */
async function add(rig: Rig, id: string, role: BotRole, trust: Trust, owner: string, displayName?: string) {
  const { bot, token } = await rig.m.registry.register({ id, owner, role, trust, ...(displayName ? { displayName } : {}) })
  rig.tokens.set(id, token)
  return bot
}

/** 让主人有显示名（名录里的 ownerName）。 */
const names = (rig: Rig, map: Record<string, string>) => {
  const real = rig.m.registry.ownerNames.bind(rig.m.registry)
  rig.m.registry.ownerNames = async () => new Map([...(await real()), ...Object.entries(map)])
}

describe('名录：按名字找人（Directory.find）', () => {
  it('显示名唯一精确命中：给出 match，status=match', async () => {
    const rig = await startRig()
    const me = await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan', '张三的开发')
    await add(rig, 'li-test', 'qa', 'local', 'lisi', '李四的测试')
    await add(rig, 'wang-dev', 'dev', 'local', 'wangwu', '王五的开发')
    const r = await rig.m.directory.find(me, '李四的测试')
    expect(r.status).toBe('match')
    expect(r.match?.id).toBe('li-test')
    expect(r.candidates.map(c => c.id)).toEqual(['li-test'])
  })

  it('按主人名找：主人名下只有一个 bot 就命中；前面的 @ 和空格忽略，不分大小写', async () => {
    const rig = await startRig()
    const me = await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    await add(rig, 'li-test', 'qa', 'local', 'lisi')
    names(rig, { lisi: 'Li Si' })
    const r = await rig.m.directory.find(me, '  @li si ')
    expect(r.status).toBe('match')
    expect(r.match?.id).toBe('li-test')
  })

  it('重名：两个 bot 的显示名都叫「小助手」→ 不猜，match 不给，两个都在 candidates，message 要求问人', async () => {
    const rig = await startRig()
    const me = await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    await add(rig, 'a-bot', 'dev', 'local', 'lisi', '小助手')
    await add(rig, 'b-bot', 'qa', 'local', 'wangwu', '小助手')
    const r = await rig.m.directory.find(me, '小助手')
    expect(r.status).toBe('ambiguous')
    expect(r.match).toBeUndefined()
    expect(r.candidates.map(c => c.id).sort()).toEqual(['a-bot', 'b-bot'])
    expect(r.message).toContain('问')
  })

  it('同一个人名下有两个 bot：按主人名找也是重名，要问人', async () => {
    const rig = await startRig()
    const me = await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    await add(rig, 'li-dev', 'dev', 'local', 'lisi', '李四的开发')
    await add(rig, 'li-test', 'qa', 'local', 'lisi', '李四的测试')
    names(rig, { lisi: '李四' })
    const r = await rig.m.directory.find(me, '李四')
    expect(r.status).toBe('ambiguous')
    expect(r.match).toBeUndefined()
    expect(r.candidates.map(c => c.id).sort()).toEqual(['li-dev', 'li-test'])
  })

  it('按角色名找：该角色有几个就几个候选；只有一个且是精确的才命中', async () => {
    const rig = await startRig()
    const me = await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    await add(rig, 'li-test', 'qa', 'local', 'lisi')
    await add(rig, 'wang-asst', 'assistant', 'local', 'wangwu')
    await add(rig, 'zhao-asst', 'assistant', 'local', 'zhaoliu')
    const one = await rig.m.directory.find(me, '测试') // 角色「测试」只有一个
    expect(one.status).toBe('match')
    expect(one.match?.id).toBe('li-test')
    const two = await rig.m.directory.find(me, '个人助手') // 角色「个人助手」有两个
    expect(two.status).toBe('ambiguous')
    expect(two.candidates).toHaveLength(2)
  })

  it('找不到：status=none，candidates 为空，message 说明；不抛错', async () => {
    const rig = await startRig()
    const me = await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    const r = await rig.m.directory.find(me, '没有这个人')
    expect(r).toMatchObject({ status: 'none', candidates: [] })
    expect(r.match).toBeUndefined()
    expect(r.message).toContain('没找到')
  })

  it('精确的排在模糊的前面；精确的只有一个就命中，其余模糊的仍在 candidates 里；同分在线的排前面', async () => {
    const rig = await startRig()
    const me = await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    await add(rig, 'li-exact', 'dev', 'local', 'lisi', '小李')
    await add(rig, 'li-fuzzy', 'qa', 'local', 'wangwu', '小李子')
    const r = await rig.m.directory.find(me, '小李')
    expect(r.status).toBe('match')
    expect(r.match?.id).toBe('li-exact')
    expect(r.candidates.map(c => c.id)).toEqual(['li-exact', 'li-fuzzy'])

    await add(rig, 'off-a', 'dev', 'local', 'o1', '小陈a')
    await add(rig, 'on-b', 'dev', 'local', 'o2', '小陈b')
    await rig.m.registry.acquireLease('on-b', 'i1', 45_000)
    const t = await rig.m.directory.find(me, '小陈')
    expect(t.status).toBe('ambiguous')
    expect(t.candidates.map(c => c.id)).toEqual(['on-b', 'off-a']) // 在线的在前
  })

  it('不把自己当候选（不能交给自己）', async () => {
    const rig = await startRig()
    const me = await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan', '张三的开发')
    const r = await rig.m.directory.find(me, '张三的开发')
    expect(r.status).toBe('none')
    expect(r.candidates).toEqual([])
  })

  it('external 只看得到自己和 hosted bot：找内部成员的 bot = 找不到', async () => {
    const rig = await startRig()
    const ext = await add(rig, 'ext-cc', 'dev', 'external', 'guest')
    await add(rig, 'li-test', 'qa', 'local', 'lisi', '李四的测试')
    await add(rig, 'lead-bot', 'assistant', 'hosted', 'team', '总管')
    expect((await rig.m.directory.find(ext, '李四的测试')).status).toBe('none')
    const r = await rig.m.directory.find(ext, '总管')
    expect(r.status).toBe('match')
    expect(r.match?.id).toBe('lead-bot')
  })

  it('隐藏名录的 bot（directory=hidden）别人找不到', async () => {
    const rig = await startRig()
    const me = await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    await add(rig, 'li-test', 'qa', 'local', 'lisi', '李四的测试')
    await rig.m.mailbox.settings.set('li-test', { directory: 'hidden' })
    const r = await rig.m.directory.find(me, '李四的测试')
    expect(r.status).toBe('none')
  })

  it('名字太长或为空 = BAD_INPUT', async () => {
    const rig = await startRig()
    const me = await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    await expect(rig.m.directory.find(me, '   ')).rejects.toMatchObject({ code: 'BAD_INPUT' })
    await expect(rig.m.directory.find(me, 'x'.repeat(101))).rejects.toMatchObject({ code: 'BAD_INPUT' })
  })

  it('只剩一个模糊候选（只是包含、或只有 1 个字的前缀）：放进 candidates，但不当成 match', async () => {
    const rig = await startRig()
    const me = await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    await add(rig, 'zi', 'dev', 'local', 'lisi', '小李子')
    const sub = await rig.m.directory.find(me, '李') // 只是包含
    expect(sub.status).toBe('ambiguous')
    expect(sub.match).toBeUndefined()
    expect(sub.candidates.map(c => c.id)).toEqual(['zi'])
    const one = await rig.m.directory.find(me, '小') // 1 个字的前缀
    expect(one.status).toBe('ambiguous')
    expect(one.match).toBeUndefined()
    const two = await rig.m.directory.find(me, '小李') // 至少 2 个字的前缀：唯一就算
    expect(two.status).toBe('match')
    expect(two.match?.id).toBe('zi')
  })

  it('全角的 ＠ 和全角字母也认', async () => {
    const rig = await startRig()
    const me = await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    await add(rig, 'li-qa', 'qa', 'local', 'lisi', 'Lisi Bot')
    const a = await rig.m.directory.find(me, '＠李四')
    expect(a.status).toBe('none')
    const b = await rig.m.directory.find(me, '＠ＬＩＳＩ　ＢＯＴ')
    expect(b.status).toBe('match')
    expect(b.match?.id).toBe('li-qa')
  })

  it('名录超过 200 个 bot 也找得到最后注册的那个', async () => {
    const rig = await startRig()
    const me = await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    for (let i = 0; i < 205; i++) await add(rig, `bulk-${i}`, 'assistant', 'local', `o${i}`, `批量${i}`)
    await add(rig, 'the-last', 'qa', 'local', 'lisi', '最后一个人')
    expect((await rig.m.directory.find(me, '最后一个人')).match?.id).toBe('the-last')
  })
})

describe('名录：按 id 取一个（Directory.get）', () => {
  it('看得到的给条目；不存在、已吊销、停用、隐藏的给 undefined', async () => {
    const rig = await startRig()
    const me = await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    await add(rig, 'ok', 'qa', 'local', 'lisi', '李四')
    await add(rig, 'gone', 'qa', 'local', 'lisi')
    await add(rig, 'paused', 'qa', 'local', 'lisi')
    await add(rig, 'hid', 'qa', 'local', 'lisi')
    await rig.m.registry.revoke('gone')
    await rig.m.registry.setDisabled('paused', true)
    await rig.m.mailbox.settings.set('hid', { directory: 'hidden' })
    expect((await rig.m.directory.get(me, 'ok'))?.displayName).toBe('李四')
    for (const id of ['nobody', 'gone', 'paused', 'hid']) expect(await rig.m.directory.get(me, id)).toBeUndefined()
  })

  it('external 只取得到自己和 hosted bot；名录超过 200 个也取得到', async () => {
    const rig = await startRig()
    const ext = await add(rig, 'ext', 'dev', 'external', 'guest')
    await add(rig, 'li-qa', 'qa', 'local', 'lisi')
    await add(rig, 'lead', 'assistant', 'hosted', 'team')
    expect(await rig.m.directory.get(ext, 'li-qa')).toBeUndefined()
    expect((await rig.m.directory.get(ext, 'lead'))?.id).toBe('lead')
    expect((await rig.m.directory.get(ext, 'ext'))?.id).toBe('ext')
    const me = await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    for (let i = 0; i < 205; i++) await add(rig, `bulk-${i}`, 'assistant', 'local', `o${i}`)
    await add(rig, 'the-last', 'qa', 'local', 'lisi')
    expect((await rig.m.directory.get(me, 'the-last'))?.id).toBe('the-last')
  })
})
