import { describe, expect, it } from 'vitest'
import type { Collab } from '../src/collab/collab.ts'
import { CollabError } from '../src/collab/types.ts'
import type { Handoff } from '../src/collab/types.ts'
import { HandoffDispatcher } from '../src/dispatcher.ts'
import type { Mailbox } from '../src/mailbox.ts'
import { startRig } from './helpers.ts'

const SYSTEM = { actor: { kind: 'bot' as const, id: 'mothership' } }

/** 调度器的发送结果分类：发出 / 重复 = 已处理；因暂停、限速发不出 = 以后还要补发；对方已吊销之类的永久失败 = 记下并跳过。 */
function unit() {
  const clock = { ms: Date.parse('2026-12-10T00:00:00.000Z') }
  const h = { id: 'HO-W-1-1', state: 'routed', assignee: { kind: 'bot', id: 'dev-a' }, createdBy: { kind: 'person', id: 'boss' }, workItem: 'W-1', round: 1, artifactRefs: [] } as unknown as Handoff
  const script: Array<'ok' | 'dup' | CollabError | Error> = []
  let calls = 0
  const mailbox = {
    send: async () => {
      calls += 1
      const r = script.shift() ?? 'ok'
      if (r instanceof Error) throw r
      return { duplicate: r === 'dup' }
    }
  } as unknown as Mailbox
  const collab = { handoffs: { list: async () => [h] }, now: () => new Date(clock.ms) } as unknown as Collab
  const d = new HandoffDispatcher(collab, mailbox)
  return { d, script, clock, calls: () => calls }
}

describe('调度器：什么时候才算「已处理」', () => {
  it('发送成功：记为已处理，之后不再发', async () => {
    const t = unit()
    expect(await t.d.scan(SYSTEM)).toBe(1)
    expect(await t.d.scan(SYSTEM)).toBe(0)
    expect(t.calls()).toBe(1)
  })

  it('确认重复（duplicate）：记为已处理', async () => {
    const t = unit()
    t.script.push('dup')
    expect(await t.d.scan(SYSTEM)).toBe(0)
    await t.d.scan(SYSTEM)
    expect(t.calls()).toBe(1)
  })

  it('被紧急停止（PAUSED）发不出：不记为已处理，过了退避时间再扫就补发', async () => {
    const t = unit()
    t.script.push(new CollabError('PAUSED', 'dev-a 被紧急停止了'))
    expect(await t.d.scan(SYSTEM)).toBe(0)
    await t.d.scan(SYSTEM) // 退避期内不重发，免得审计里一直写同一条拒绝
    expect(t.calls()).toBe(1)
    t.clock.ms += 61_000
    expect(await t.d.scan(SYSTEM)).toBe(1)
    expect(t.calls()).toBe(2)
    await t.d.scan(SYSTEM)
    expect(t.calls()).toBe(2) // 发出以后就是已处理
  })

  it('限速（RATE_LIMITED）同样是暂时的，补发', async () => {
    const t = unit()
    t.script.push(new CollabError('RATE_LIMITED', '发得太快了'))
    await t.d.scan(SYSTEM)
    t.clock.ms += 61_000
    expect(await t.d.scan(SYSTEM)).toBe(1)
  })

  for (const code of ['UNKNOWN_RECIPIENT', 'BLOCKED', 'NOT_IN_ALLOWLIST', 'RECIPIENT_NOT_ACCEPTING', 'BREAKER_OPEN', 'HOP_LIMIT']) {
    it(`${code}（永久失败）：记为已处理，不重试，不会变成重试风暴`, async () => {
      const t = unit()
      t.script.push(new CollabError(code, '对方不收'))
      await t.d.scan(SYSTEM)
      for (let i = 0; i < 5; i += 1) {
        t.clock.ms += 3_600_000
        await t.d.scan(SYSTEM)
      }
      expect(t.calls()).toBe(1)
    })
  }

  it('意外错误（不是 CollabError）：照旧抛出去让调用方记录，不记为已处理，退避后再试', async () => {
    const t = unit()
    t.script.push(new Error('db busy'))
    await expect(t.d.scan(SYSTEM)).rejects.toThrow('db busy')
    t.clock.ms += 61_000
    expect(await t.d.scan(SYSTEM)).toBe(1)
  })
})

describe('紧急停止解除后补发（整机）', () => {
  it('停止期间派给 bot 的交接：解除后收件箱里补上这条 handoff 消息，不用重启母舰', async () => {
    const rig = await startRig()
    await rig.add('dev-a', 'dev', 'local', 'owner-a')
    await rig.m.refreshRoles()
    await rig.m.collab.store.put({ actor: { kind: 'bot', id: 'x' } }, { project: 'proj', workItem: 'W-1', type: 'doc', content: '# 说明' })
    await rig.m.kill.set('boss', { scope: 'bot', target: 'dev-a', on: true, reason: '测试' })
    const h = await rig.m.collab.handoffs.create({ actor: { kind: 'person', id: 'boss' } }, { workItem: 'W-1', project: 'proj', trigger: 'instant', to: { kind: 'bot', id: 'dev-a' }, artifactRefs: ['W-1/doc@v1'] })
    await rig.m.dispatcher.scan(SYSTEM)
    await new Promise(r => setTimeout(r, 120)) // 后台调度器也扫了几轮，都被 PAUSED 拒绝
    expect(await rig.m.mailbox.claimable('dev-a')).toEqual([])
    await rig.m.kill.set('boss', { scope: 'bot', target: 'dev-a', on: false, reason: '已排查' })
    await expect.poll(async () => (await rig.m.mailbox.claimable('dev-a')).map(e => e.kind), { timeout: 3000 }).toEqual(['handoff'])
    expect((await rig.m.mailbox.claimable('dev-a'))[0]!.body).toContain(h.id)
  })
})
