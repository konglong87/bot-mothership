import { afterEach, describe, expect, it } from 'vitest'
import { fetchAll, pushPersonal, replayRows } from '../src/personal-memory.ts'
import type { JournalRow } from '../src/types.ts'
import { BOT, makeEnv } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

const line = (text: string) => `- ${text} [id: ab12; source: x; by: user; added: 2026-12-01]`
const history: JournalRow[] = [
  { id: 'r1', op: 'add', scope: 'bot:old-bot', file: '评审习惯.md', after: line('评审先看测试'), actor: 'user' },
  { id: 'r2', op: 'add', scope: 'bot:old-bot', file: '规范.md', after: line('迁移脚本要回滚'), actor: 'user' },
  { id: 'r3', op: 'replace', scope: 'bot:old-bot', file: '规范.md', before: line('迁移脚本要回滚'), after: line('迁移脚本必须有回滚和验证步骤'), actor: 'user' },
  { id: 'r4', op: 'add', scope: 'bot:old-bot', file: '临时.md', after: line('要删掉的'), actor: 'user' },
  { id: 'r5', op: 'remove', scope: 'bot:old-bot', file: '临时.md', before: line('要删掉的'), actor: 'user' },
  { id: 'r6', op: 'move', scope: 'bot:old-bot', file: '规范.md', actor: 'user' }
]

const pushDeps = (e: Env) => ({ store: e.store, stateKey: BOT.local, dsBotId: BOT.localId, dsHome: e.dsHome, mothership: e.mothership, getToken: () => e.creds.token, instance: 'inst-test', log: (x: Record<string, unknown>) => e.logs.push(x) })

describe('pushPersonal', () => {
  it('持有租约的实例只推 scope=bot:<自己> 的新行；增量；坏行和别的范围不推', async () => {
    env = await makeEnv()
    env.ms.setLeaseHolder(BOT.mother, 'inst-test')
    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: 'a' })
    env.ds.humanWrite({ scope: 'bot:bot-9', op: 'add', text: '别的 bot' })
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '团队' })
    const r1 = await pushPersonal(pushDeps(env))
    expect(r1).toMatchObject({ read: 1, pushed: 1, accepted: 1, duplicates: 0 })
    const r2 = await pushPersonal(pushDeps(env))
    expect(r2).toMatchObject({ pushed: 0 })
    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: 'b' })
    expect(await pushPersonal(pushDeps(env))).toMatchObject({ pushed: 1, accepted: 1 })
    expect(env.ms.journal(BOT.mother)).toHaveLength(2)
  })

  it('没有租约：母体回 409，抛出去（调用方只在租约在手时才调）', async () => {
    env = await makeEnv()
    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: 'a' })
    await expect(pushPersonal(pushDeps(env))).rejects.toThrow(/409/)
    env.ms.setLeaseHolder(BOT.mother, 'inst-test')
    expect(await pushPersonal(pushDeps(env))).toMatchObject({ pushed: 1 }) // 失败时游标没动，补上租约后重推
  })

  it('一次推送分批（每批最多 batch 行）', async () => {
    env = await makeEnv()
    env.ms.setLeaseHolder(BOT.mother, 'inst-test')
    for (let i = 0; i < 5; i += 1) env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: `行 ${i}` })
    const r = await pushPersonal({ ...pushDeps(env), batch: 2 })
    expect(r.accepted).toBe(5)
    expect(env.ms.requests.filter(x => x.path === '/v1/sync/journal' && x.method === 'POST')).toHaveLength(3)
  })

  it('母体拒绝的行（例如疑似密钥）出现在结果里，不影响别的行', async () => {
    env = await makeEnv()
    env.ms.setLeaseHolder(BOT.mother, 'inst-test')
    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: 'ok' })
    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: 'ok2' })
    const r = await pushPersonal(pushDeps(env))
    expect(r.rejected).toEqual([])
    expect(r.accepted).toBe(2)
  })
})

describe('restore：取回并通过 DS Bot 本机 API 回放', () => {
  it('add / replace / remove 按序回放成和原来一样的结果；move 跳过', async () => {
    env = await makeEnv()
    env.ms.seedJournal(BOT.mother, history)
    const rows = await fetchAll(env.mothership, env.creds.token)
    expect(rows).toHaveLength(6)
    const stats = await replayRows(rows, { ds: env.dsClient, botId: BOT.localId, store: env.store, stateKey: BOT.local })
    expect(stats).toEqual({ added: 3, replaced: 1, removed: 1, replacedAsAdd: 0, skipped: 1 })
    expect(env.ds.memory(BOT.localId)).toEqual([
      { topic: '评审习惯', text: '评审先看测试' },
      { topic: '规范', text: '迁移脚本必须有回滚和验证步骤' }
    ])
  })

  it('replace 找不到旧条目（旧版本不在母体里）：按新增处理', async () => {
    env = await makeEnv()
    const stats = await replayRows([{ id: 'x', op: 'replace', scope: 'bot:o', file: '规范.md', before: line('不存在的旧版本'), after: line('新版本') }], { ds: env.dsClient, botId: BOT.localId })
    expect(stats.replacedAsAdd).toBe(1)
    expect(env.ds.memory(BOT.localId)).toEqual([{ topic: '规范', text: '新版本' }])
  })

  it('没有主题的条目（journal 里 file=MEMORY.md）回放时不带主题，不会建出一个叫 MEMORY 的主题', async () => {
    env = await makeEnv()
    await replayRows([{ id: 'x', op: 'add', scope: 'bot:o', file: 'MEMORY.md', after: line('没有主题的个人记忆') }], { ds: env.dsClient, botId: BOT.localId })
    expect(env.ds.memory(BOT.localId)).toEqual([{ topic: null, text: '没有主题的个人记忆' }])
  })

  it('防回环：回放写进 DS Bot 的行，登记过指纹，之后的个人记忆推送不会把它们又推回母体', async () => {
    env = await makeEnv()
    env.ms.seedJournal(BOT.mother, history)
    const rows = await fetchAll(env.mothership, env.creds.token)
    await replayRows(rows, { ds: env.dsClient, botId: BOT.localId, store: env.store, stateKey: BOT.local })
    env.ms.setLeaseHolder(BOT.mother, 'inst-test')
    const before = env.ms.journal(BOT.mother).length
    const r = await pushPersonal(pushDeps(env))
    expect(r.pushed).toBe(0)
    expect(r.echoesSkipped).toBe(5) // 3 次 add + 1 次 replace + 1 次 remove
    expect(env.ms.journal(BOT.mother)).toHaveLength(before)
    // 之后人新写的照常推送
    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: '回放之后新写的' })
    expect(await pushPersonal(pushDeps(env))).toMatchObject({ pushed: 1 })
  })

  it('回放写失败：撤销防回环登记', async () => {
    env = await makeEnv()
    env.ds.failMemoryWrites(503)
    await expect(replayRows([history[0]!], { ds: env.dsClient, botId: BOT.localId, store: env.store, stateKey: BOT.local })).rejects.toThrow(/503/)
    expect(env.store.echoLoad(BOT.local).size).toBe(0)
  })
})
