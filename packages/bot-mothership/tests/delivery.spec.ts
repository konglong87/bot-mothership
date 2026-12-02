import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AuditLog } from '../src/collab/audit.ts'
import { MothershipAudit } from '../src/audit.ts'
import { Mailbox } from '../src/mailbox.ts'
import { Registry } from '../src/registry.ts'
import { SqliteStore } from '../src/store/sqlite.ts'
import { bots, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const ctx = (id: string) => ({ actor: { kind: 'bot' as const, id } })
const SYSTEM = ctx('mothership')
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** 手动推进后台维护（不等定时器）。 */
const maintain = (rig: Rig) => rig.m.mailbox.maintain(SYSTEM)

describe('先落库再投递：重启不丢，领取状态也在', () => {
  it('消息写进数据库以后母舰重启，新实例照样能领取；领取中的状态也保留（期限内不会重复投递给别人）', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev']])
    const inFlight = await b['dev-a']!.call('notify', { to: 'dev-b', body: '重启之前被领走但没确认的' })
    const queued = await b['dev-a']!.call('notify', { to: 'dev-b', body: '重启之前发的、还没人领取的' })
    await rig.m.mailbox.pull('dev-b', ctx('dev-b'), 1) // 领走了第一条（处理中）
    const dbPath = join(rig.dir, 'mothership.db')
    await rig.m.close()

    // 全新的进程：新的存储连接、新的服务对象，只有数据库文件是旧的
    const store = new SqliteStore(dbPath)
    const registry = new Registry(store, () => new Date(rig.clock.ms))
    const mailbox = new Mailbox(store, registry, new MothershipAudit(new AuditLog(join(rig.dir, 'audit.jsonl'))), () => new Date(rig.clock.ms))
    try {
      const pulled = await mailbox.pull('dev-b', ctx('dev-b'))
      expect(pulled.map(m => m.id)).toEqual([queued.data.id]) // 处理中的那条还在期限内，不会再给；没人领取的那条还在
      expect(pulled[0]).toMatchObject({ body: '重启之前发的、还没人领取的', attempt: 1 })
      rig.clock.ms += 61_000
      const again = await mailbox.pull('dev-b', ctx('dev-b'))
      expect(again.map(m => `${m.id}:${m.attempt}`).sort()).toEqual([`${queued.data.id}:2`, `${inFlight.data.id}:2`].sort()) // 期限过了：都再投递一次
    } finally {
      await store.close()
    }
  })
})

describe('投递失败会重试，同一条消息同一时间只有一个处理者', () => {
  it('领取后超时没确认：再投递（attempt 加一）；确认以后不再来', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev']])
    const sent = await b['dev-a']!.call('ask', { to: 'dev-b', body: '处理一下' })
    expect((await b['dev-b']!.call('inbox_pull')).data.messages[0]).toMatchObject({ id: sent.data.id, attempt: 1 })
    rig.clock.ms += 59_000
    expect((await b['dev-b']!.call('inbox_pull')).data.count).toBe(0) // 还在期限内
    rig.clock.ms += 2_000
    const second = await b['dev-b']!.call('inbox_pull')
    expect(second.data.messages[0]).toMatchObject({ id: sent.data.id, attempt: 2 }) // 重新投递，带上第几次
    await b['dev-b']!.call('inbox_ack', { ids: [sent.data.id] })
    rig.clock.ms += 120_000
    expect((await b['dev-b']!.call('inbox_pull')).data.count).toBe(0)
    expect((await rig.m.audit.read()).filter(e => e.kind === 'message.deliver').map(e => e.attempt)).toEqual([1, 2])
  })

  it('visibilitySeconds 可以调：处理得慢的 bot 给自己更长的期限', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev']])
    await b['dev-a']!.call('notify', { to: 'dev-b', body: '慢活' })
    await b['dev-b']!.call('inbox_pull', { visibilitySeconds: 300 })
    rig.clock.ms += 120_000
    expect((await b['dev-b']!.call('inbox_pull')).data.count).toBe(0)
    rig.clock.ms += 200_000
    expect((await b['dev-b']!.call('inbox_pull')).data.count).toBe(1)
  })

  it('两个人同时领取：每条消息只会给其中一个（20 条消息、5 个并发领取，没有重复）', async () => {
    const rig = await startRig({ limits: { maxPairMessages: 100 } })
    await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev']])
    for (let i = 0; i < 20; i += 1) await rig.m.mailbox.send({ kind: 'person', id: 'lilei' }, { kind: 'notify', to: 'dev-b', body: `第 ${i} 条` }, { actor: { kind: 'person', id: 'lilei' } })
    const batches = await Promise.all(Array.from({ length: 5 }, () => rig.m.mailbox.pull('dev-b', ctx('dev-b'), 4)))
    const ids = batches.flat().map(m => m.id)
    expect(ids).toHaveLength(20)
    expect(new Set(ids).size).toBe(20)
    expect((await rig.m.mailbox.stats()).claimed).toBe(20)
  })

  it('nack：按退避稍后再投递（5 秒、20 秒……），原因记下来；只能 nack 自己领取中的', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev']])
    const sent = await b['dev-a']!.call('notify', { to: 'dev-b', body: '会失败的活' })
    expect((await b['dev-b']!.call('inbox_nack', { ids: [sent.data.id], reason: '还没领取就 nack' })).data.ignored).toEqual([sent.data.id])
    await b['dev-b']!.call('inbox_pull')
    expect((await b['dev-a']!.call('inbox_nack', { ids: [sent.data.id], reason: '别人的' })).data.ignored).toEqual([sent.data.id])
    const first = await b['dev-b']!.call('inbox_nack', { ids: [sent.data.id], reason: '依赖的服务挂了' })
    expect(first.data.retry).toEqual([{ id: sent.data.id, retryAt: new Date(rig.clock.ms + 5_000).toISOString() }])
    expect((await b['dev-b']!.call('inbox_pull')).data.count).toBe(0) // 退避中
    rig.clock.ms += 5_000
    expect((await b['dev-b']!.call('inbox_pull')).data.messages[0]).toMatchObject({ attempt: 2 })
    const second = await b['dev-b']!.call('inbox_nack', { ids: [sent.data.id], reason: '还是挂了' })
    expect(second.data.retry[0].retryAt).toBe(new Date(rig.clock.ms + 20_000).toISOString()) // 第二次失败：×4
    expect(await rig.m.mailbox.get(sent.data.id)).toMatchObject({ status: 'pending' })
    expect((await rig.m.audit.read()).filter(e => e.kind === 'message.nack').map(e => e.reason)).toEqual(['依赖的服务挂了', '还是挂了'])
  })
})

describe('多次失败放到一边（死信），不丢', () => {
  it('领取满 maxAttempts 次都没确认：下一次不再投递，转死信，通知收件人的主人；人可以看、可以重新投递', async () => {
    const rig = await startRig({ limits: { maxAttempts: 3 } })
    const b = await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev', 'local', 'wangwu']])
    const sent = await b['dev-a']!.call('ask', { to: 'dev-b', body: '一直处理不了的活', deadlineSeconds: 86_400 })
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      expect((await b['dev-b']!.call('inbox_pull')).data.messages[0]).toMatchObject({ id: sent.data.id, attempt })
      rig.clock.ms += 61_000
    }
    expect((await b['dev-b']!.call('inbox_pull')).data.count).toBe(0) // 用完了次数，不再投递
    expect(await rig.m.mailbox.get(sent.data.id)).toMatchObject({ status: 'dead' })
    const dead = await rig.m.mailbox.deadLetters()
    expect(dead).toHaveLength(1)
    expect(dead[0]).toMatchObject({ id: sent.data.id, lastError: expect.stringContaining('没有确认'), attempt: 3 })
    expect((await rig.m.mailbox.personInbox('wangwu')).map(e => e.body).join()).toMatch(new RegExp(`${sent.data.id}.*死信.*dead requeue`))
    expect((await b['dev-b']!.call('inbox_ack', { ids: [sent.data.id] })).data.ignored).toEqual([sent.data.id]) // 死信不能再确认

    const requeued = await rig.m.mailbox.requeue(sent.data.id, { actor: { kind: 'person', id: 'wangwu' } })
    expect(requeued).toMatchObject({ id: sent.data.id, status: 'pending', attempt: 0 })
    expect((await b['dev-b']!.call('inbox_pull')).data.messages[0]).toMatchObject({ id: sent.data.id, attempt: 1, body: '一直处理不了的活' })
    await expect(rig.m.mailbox.requeue(sent.data.id, ctx('x'))).rejects.toMatchObject({ code: 'NOT_DEAD' })
    const kinds = (await rig.m.audit.read()).map(e => e.kind)
    expect(kinds).toContain('message.dead')
    expect(kinds).toContain('message.requeue')
  })

  it('收件人再也没来拉：后台维护也会把用完次数的消息转死信（不用等收件人）', async () => {
    const rig = await startRig({ limits: { maxAttempts: 1 }, sweepIntervalMs: 15 })
    const b = await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev', 'local', 'wangwu']])
    const sent = await b['dev-a']!.call('notify', { to: 'dev-b', body: '领走就失踪了' })
    await b['dev-b']!.call('inbox_pull')
    rig.clock.ms += 61_000
    for (let i = 0; i < 100 && (await rig.m.mailbox.get(sent.data.id))?.status !== 'dead'; i += 1) await pause(20)
    expect(await rig.m.mailbox.get(sent.data.id)).toMatchObject({ status: 'dead' })
    expect((await rig.m.mailbox.personInbox('wangwu')).some(e => e.body.includes('死信'))).toBe(true)
  })

  it('nack 到了次数上限也是死信', async () => {
    const rig = await startRig({ limits: { maxAttempts: 2 } })
    const b = await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev']])
    const sent = await b['dev-a']!.call('notify', { to: 'dev-b', body: '总是失败' })
    await b['dev-b']!.call('inbox_pull')
    await b['dev-b']!.call('inbox_nack', { ids: [sent.data.id], reason: '第一次' })
    rig.clock.ms += 5_000
    await b['dev-b']!.call('inbox_pull')
    const last = await b['dev-b']!.call('inbox_nack', { ids: [sent.data.id], reason: '第二次，用完了' })
    expect(last.data.dead).toEqual([sent.data.id])
    expect((await rig.m.mailbox.deadLetters())[0]).toMatchObject({ id: sent.data.id, lastError: '第二次，用完了' })
  })
})

describe('同一条消息不处理两次：幂等', () => {
  it('同一个发送方用同一个幂等键重复发送（比如超时后重试）：只存一条，返回第一次的，不多算来回次数', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev']])
    const first = await b['dev-a']!.call('ask', { to: 'dev-b', body: '只问一次', workItem: 'REQ-M001', idempotencyKey: 'retry-1' })
    for (let i = 0; i < 10; i += 1) {
      const again = await b['dev-a']!.call('ask', { to: 'dev-b', body: '只问一次', workItem: 'REQ-M001', idempotencyKey: 'retry-1' })
      expect(again.data).toMatchObject({ id: first.data.id, duplicate: true })
    }
    expect((await b['dev-b']!.call('inbox_pull', { limit: 50 })).data.count).toBe(1)
    expect((await rig.m.audit.read()).filter(e => e.kind === 'message.send')).toHaveLength(1)
    expect((await rig.m.mailbox.openBreakers())).toHaveLength(0) // 重复的不算「来回」
    // 别的发送方用同一个键是另一条；键不合法被拒
    const other = await b['dev-b']!.call('notify', { to: 'dev-a', body: '另一条', idempotencyKey: 'retry-1' })
    expect(other.data.id).not.toBe(first.data.id)
    expect((await b['dev-a']!.call('notify', { to: 'dev-b', body: 'x', idempotencyKey: '含 空格' })).data.code).toBe('BAD_INPUT')
  })

  it('同一个键发给两个不同的人是两条消息（各自重试仍然去重）；不带键时母舰自动生成，连发两条相同内容也是两条', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev']])
    const one = await b['dev-a']!.call('notify', { to: 'person:lilei', body: '通知', idempotencyKey: 'same' })
    const two = await b['dev-a']!.call('notify', { to: 'person:wangwu', body: '通知', idempotencyKey: 'same' })
    expect(two.isError).toBe(false)
    expect(two.data.duplicate).toBeUndefined()
    expect(two.data.id).not.toBe(one.data.id)
    expect((await b['dev-a']!.call('notify', { to: 'person:wangwu', body: '通知', idempotencyKey: 'same' })).data).toMatchObject({ id: two.data.id, duplicate: true })
    expect((await b['dev-a']!.call('notify', { to: 'person:lilei', body: '通知', idempotencyKey: 'same' })).data).toMatchObject({ id: one.data.id, duplicate: true })
    expect(await rig.m.mailbox.personInbox('lilei')).toHaveLength(1)
    expect(await rig.m.mailbox.personInbox('wangwu')).toHaveLength(1)
    // 没带键：每条都带一个母舰生成的键，不会互相当成重复
    const x = await b['dev-a']!.call('notify', { to: 'person:lilei', body: '一样' })
    const y = await b['dev-a']!.call('notify', { to: 'person:lilei', body: '一样' })
    expect(y.data.id).not.toBe(x.data.id)
    expect(y.data.duplicate).toBeUndefined()
    expect((await rig.m.store.messages.get(x.data.id))?.idempotencyKey).toMatch(/^auto-/)
    expect((await rig.m.audit.read()).filter(e => e.kind === 'message.send' && 'idempotencyKey' in e && String(e.idempotencyKey).startsWith('auto-'))).toHaveLength(0)
  })

  it('answer 也能带幂等键；调度器给交接发的消息同一个交接同一个状态只发一次', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['rev-1', 'review', 'hosted']])
    const q = await b['dev-a']!.call('ask', { to: 'rev-1', body: '问' })
    const a1 = await b['rev-1']!.call('answer', { replyTo: q.data.id, body: '答', idempotencyKey: 'ans-1' })
    expect(a1.isError).toBe(false)
    // 回答已经存下了；同一个键重试，返回的是第一次的那条（不是「已经回答过了」的报错）
    expect((await b['rev-1']!.call('answer', { replyTo: q.data.id, body: '答', idempotencyKey: 'ans-1' })).data).toMatchObject({ id: a1.data.id, duplicate: true })

    const mr = await b['dev-a']!.call('artifact_put', { project: 'p', workItem: 'REQ-M001', type: 'mr', content: '# MR', ref: { repo: 'r', mrId: 'mr-1', sourceSha: 'abcdef1234' } })
    await b['dev-a']!.call('handoff_create', { workItem: 'REQ-M001', trigger: 'template', source: mr.data.ref })
    for (let i = 0; i < 3; i += 1) await rig.m.dispatcher.scan(SYSTEM)
    expect((await rig.m.audit.read()).filter(e => e.kind === 'message.send' && e.msgKind === 'handoff')).toHaveLength(1)
  })
})

describe('没人来领取：门铃按退避重发，超过保留期过期并通知发送方', () => {
  it('对方不在线时，门铃按 1×、2×、4× 的间隔重发；领取以后不再重发', async () => {
    const rig = await startRig({ limits: { ringBaseMs: 1_000 }, sweepIntervalMs: 3_600_000 }) // 后台定时器不干扰，下面手动推进
    const b = await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev']])
    const bells: string[] = []
    rig.m.mailbox.events.on('to:dev-b', (e: { id: string }) => bells.push(e.id))
    const sent = await b['dev-a']!.call('notify', { to: 'dev-b', body: '有人在吗' })
    expect(bells).toEqual([sent.data.id]) // 落库以后立刻响一次
    expect(await rig.m.mailbox.ringDue()).toBe(0) // 还没到时间
    rig.clock.ms += 1_000
    expect(await rig.m.mailbox.ringDue()).toBe(1) // 第一次重发；下一次间隔 2 秒
    rig.clock.ms += 1_000
    expect(await rig.m.mailbox.ringDue()).toBe(0)
    rig.clock.ms += 1_000
    expect(await rig.m.mailbox.ringDue()).toBe(1) // 第二次重发；下一次间隔 4 秒
    expect(bells).toHaveLength(3)
    await b['dev-b']!.call('inbox_pull')
    rig.clock.ms += 60_000
    expect(await rig.m.mailbox.ringDue()).toBe(0) // 已经领取，不再响
    expect(bells).toHaveLength(3)
  })

  it('超过保留期（默认 7 天）还没人领取：标记过期，通知发送方；收件人再也领不到', async () => {
    const rig = await startRig({ limits: { retentionMs: 86_400_000 } })
    const b = await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev']])
    const sent = await b['dev-a']!.call('notify', { to: 'dev-b', body: '一直没人领' })
    rig.clock.ms += 2 * 86_400_000
    await maintain(rig)
    expect(await rig.m.mailbox.get(sent.data.id)).toMatchObject({ status: 'expired' })
    expect((await b['dev-b']!.call('inbox_pull')).data.messages.map((m: { from: string }) => m.from)).toEqual([]) // 过期的不给
    const notice = (await b['dev-a']!.call('inbox_pull')).data.messages[0]
    expect(notice).toMatchObject({ from: 'system', kind: 'notify' })
    expect(notice.body).toContain(sent.data.id)
  })
})

describe('一致性：规则检查和写入在同一个事务里', () => {
  it('熔断在事务里提交（记下来、通知主人），再拒绝这一条；并发的发送也不会超过上限', async () => {
    const rig = await startRig({ limits: { maxPairMessages: 3 } })
    const b = await bots(rig, [['bot-a', 'dev', 'local', 'owner-a'], ['bot-b', 'dev', 'local', 'owner-b']])
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => b['bot-a']!.call('notify', { to: 'bot-b', body: `并发 ${i}`, workItem: 'REQ-M001' })))
    expect(results.filter(r => !r.isError)).toHaveLength(3) // 并发发 8 条，只有 3 条进得去
    expect(new Set(results.filter(r => r.isError).map(r => r.data.code))).toEqual(new Set(['PING_PONG_BREAKER', 'BREAKER_OPEN']))
    expect(await rig.m.mailbox.openBreakers()).toHaveLength(1)
    expect((await rig.m.mailbox.personInbox('owner-a')).length).toBe(1) // 熔断通知只发一次，不会因为并发发多条
    expect((await b['bot-b']!.call('inbox_pull', { limit: 50 })).data.count).toBe(3)
  })
})
