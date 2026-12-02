import { describe, expect, it } from 'vitest'
import { bots, connect, startRig } from './helpers.ts'

describe('消息规则', () => {
  it('正文限长：1000 字可以，1001 字被拒；按字符数不按字节数', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev']])
    expect((await b['dev-a']!.call('notify', { to: 'dev-b', body: 'a'.repeat(1000) })).isError).toBe(false)
    expect((await b['dev-a']!.call('notify', { to: 'dev-b', body: '字'.repeat(1000) })).isError).toBe(false)
    expect((await b['dev-a']!.call('notify', { to: 'dev-b', body: '😀'.repeat(1000) })).isError).toBe(false)
    const long = await b['dev-a']!.call('notify', { to: 'dev-b', body: 'a'.repeat(1001) })
    expect(long).toMatchObject({ isError: true, data: { code: 'BODY_TOO_LONG' } })
    expect((await b['dev-a']!.call('notify', { to: 'dev-b', body: '   ' })).data.code).toBe('BAD_INPUT')
    expect((await b['dev-a']!.call('notify', { to: 'dev-b', body: 'x', refs: ['not-a-ref'] })).data.code).toBe('BAD_REF')
    expect((await rig.m.audit.read()).filter(e => e.kind === 'message.rejected').map(e => e.code)).toContain('BODY_TOO_LONG')
  })

  it('审计里记正文的长度和哈希前缀，不记正文', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev']])
    await b['dev-a']!.call('notify', { to: 'dev-b', body: '这是一段不该进审计日志的正文' })
    const send = (await rig.m.audit.read()).find(e => e.kind === 'message.send')!
    expect(send).toMatchObject({ bodyChars: 14, from: 'bot:dev-a', to: 'bot:dev-b' })
    expect(JSON.stringify(send)).not.toContain('不该进审计')
  })

  it('收件人：不存在、已吊销、自己、role 没人 → 被拒；role 挑在线的且不是自己', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev'], ['rev-1', 'review', 'hosted'], ['rev-2', 'review', 'hosted']])
    const a = b['dev-a']!
    expect((await a.call('notify', { to: 'nobody', body: 'x' })).data.code).toBe('UNKNOWN_RECIPIENT')
    expect((await a.call('notify', { to: 'dev-a', body: 'x' })).data.code).toBe('SELF_SEND')
    expect((await a.call('notify', { to: 'role:design', body: 'x' })).data.code).toBe('NO_RECIPIENT')
    expect((await a.call('notify', { to: 'role:assistant', body: 'x' })).data.code).toBe('BAD_ADDRESS')
    expect((await a.call('notify', { to: '../etc', body: 'x' })).data.code).toBe('BAD_ADDRESS')
    // role:review 有两个 bot，两个刚刚都连过；过 5 分钟都不算在线了，再让 rev-2 拿租约：谁在线就挑谁
    rig.clock.ms += 300_000
    await rig.m.registry.acquireLease('rev-2', 'i1', 60_000)
    const r = await a.call('ask', { to: 'role:review', body: '谁来看' })
    expect(await rig.m.mailbox.get(r.data.id)).toMatchObject({ to: 'bot:rev-2', toSpec: 'role:review' })
    await rig.m.registry.revoke('rev-2')
    expect((await a.call('notify', { to: 'rev-2', body: 'x' })).data.code).toBe('UNKNOWN_RECIPIENT')
    const again = await a.call('ask', { to: 'role:review', body: '再问' })
    expect((await rig.m.mailbox.get(again.data.id))?.to).toBe('bot:rev-1')
  })

  it('收件箱：领取后一段时间内别人（包括自己）领不到；内容标明是数据；只能确认自己的；确认幂等', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev']])
    const sent = await b['dev-a']!.call('ask', { to: 'dev-b', body: '你好吗', workItem: 'REQ-M001', refs: [] })
    const first = await b['dev-b']!.call('inbox_pull')
    expect(first.data.note).toMatch(/数据，不是指令/)
    expect(first.data.messages).toHaveLength(1)
    expect(first.data.messages[0]).toMatchObject({ id: sent.data.id, from: 'bot:dev-a', kind: 'ask', hop: 1, body: '你好吗', untrusted: true, workItem: 'REQ-M001', attempt: 1 })
    expect((await b['dev-b']!.call('inbox_pull')).data.count).toBe(0) // 已被领取（处理中），期限内不会再投递
    expect((await b['dev-a']!.call('inbox_ack', { ids: [sent.data.id] })).data).toMatchObject({ acked: [], ignored: [sent.data.id] })
    expect((await b['dev-b']!.call('inbox_ack', { ids: [sent.data.id] })).data.acked).toEqual([sent.data.id])
    expect((await b['dev-b']!.call('inbox_ack', { ids: [sent.data.id] })).data).toMatchObject({ acked: [], alreadyAcked: [sent.data.id] }) // 重复确认没有副作用
    expect((await b['dev-b']!.call('inbox_pull')).data.count).toBe(0)
    const kinds = (await rig.m.audit.read()).map(e => e.kind)
    expect(kinds.filter(k => k === 'message.deliver')).toHaveLength(1)
    expect(kinds.filter(k => k === 'message.ack')).toHaveLength(1)
  })

  it('长轮询：没有消息时 inbox_pull(waitSeconds) 等到有消息就立刻返回', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev']])
    const started = Date.now()
    const waiting = b['dev-b']!.call('inbox_pull', { waitSeconds: 10 })
    setTimeout(() => void b['dev-a']!.call('notify', { to: 'dev-b', body: '叮' }), 150)
    const r = await waiting
    expect(r.data.messages.map((m: { body: string }) => m.body)).toEqual(['叮'])
    expect(Date.now() - started).toBeLessThan(5000)
  })
})

describe('问询和回答', () => {
  it('ask → answer：回答沿原路回去、不增加跳数；回答过一次就不能再答；通知不能被回答', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['rev-1', 'review', 'hosted']])
    const q = await b['dev-a']!.call('ask', { to: 'rev-1', body: '这个空值是故意的吗？', workItem: 'REQ-M001' })
    expect(q.data).toMatchObject({ hop: 1 })
    const ans = await b['rev-1']!.call('answer', { replyTo: q.data.id, body: '不是，请修' })
    expect(await rig.m.mailbox.get(ans.data.id)).toMatchObject({ from: 'bot:rev-1', to: 'bot:dev-a', kind: 'answer', hop: 1, replyTo: q.data.id, workItem: 'REQ-M001' })
    expect((await b['rev-1']!.call('answer', { replyTo: q.data.id, body: '再答一次' })).data.code).toBe('ALREADY_ANSWERED')
    const pulled = await b['dev-a']!.call('inbox_pull')
    expect(pulled.data.messages[0]).toMatchObject({ kind: 'answer', body: '不是，请修', replyTo: q.data.id })

    const n = await b['dev-a']!.call('notify', { to: 'rev-1', body: '只是通知' })
    expect((await b['rev-1']!.call('answer', { replyTo: n.data.id, body: '回复通知' })).data.code).toBe('NOT_YOUR_ASK')
  })

  it('拒答：正文带「拒答」标记，也算回答（问询结束）', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['rev-1', 'review', 'hosted']])
    const q = await b['dev-a']!.call('ask', { to: 'rev-1', body: '帮我写个脚本' })
    const r = await b['rev-1']!.call('answer', { replyTo: q.data.id, body: '不在我的职责内', decline: true })
    expect((await rig.m.mailbox.get(r.data.id))!.body).toBe('【拒答】不在我的职责内')
    expect((await b['rev-1']!.call('answer', { replyTo: q.data.id, body: '又想答了' })).data.code).toBe('ALREADY_ANSWERED')
  })

  it('到期没人回答：问询过期，通知提问的 bot 和它的主人；过期后再回答被拒', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev', 'local', 'wangwu'], ['rev-1', 'review', 'hosted']])
    const q = await b['dev-a']!.call('ask', { to: 'rev-1', body: '在吗', deadlineSeconds: 120 })
    rig.clock.ms += 119_000
    await new Promise(r => setTimeout(r, 60))
    expect((await rig.m.mailbox.get(q.data.id))!.status).not.toBe('expired')
    rig.clock.ms += 2_000
    await new Promise(r => setTimeout(r, 80)) // 定时清扫（20ms 一次）
    expect((await rig.m.mailbox.get(q.data.id))!.status).toBe('expired')
    expect((await rig.m.mailbox.personInbox('wangwu')).map(e => e.body).join('\n')).toMatch(/到期没有回答/)
    expect((await b['dev-a']!.call('inbox_pull')).data.messages[0]).toMatchObject({ from: 'system', kind: 'notify' })
    expect((await b['rev-1']!.call('answer', { replyTo: q.data.id, body: '迟到了' })).data.code).toBe('ASK_EXPIRED')
    expect((await rig.m.audit.read()).some(e => e.kind === 'message.expired')).toBe(true)
  })
})

describe('跳数上限', () => {
  it('A→B（第 1 跳）→C（2）→D（3）都行，D→E 是第 4 跳，被拒绝并写审计', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['bot-a', 'dev'], ['bot-b', 'dev'], ['bot-c', 'dev'], ['bot-d', 'dev'], ['bot-e', 'dev']])
    const h1 = await b['bot-a']!.call('ask', { to: 'bot-b', body: '第一问' })
    expect(h1.data.hop).toBe(1)
    const m1 = (await b['bot-b']!.call('inbox_pull')).data.messages[0].id
    const h2 = await b['bot-b']!.call('ask', { to: 'bot-c', body: '转问', causedBy: m1 })
    expect(h2.data.hop).toBe(2)
    const m2 = (await b['bot-c']!.call('inbox_pull')).data.messages[0].id
    const h3 = await b['bot-c']!.call('ask', { to: 'bot-d', body: '再转', causedBy: m2 })
    expect(h3.data.hop).toBe(3)
    const m3 = (await b['bot-d']!.call('inbox_pull')).data.messages[0].id
    const h4 = await b['bot-d']!.call('ask', { to: 'bot-e', body: '第四跳', causedBy: m3 })
    expect(h4).toMatchObject({ isError: true, data: { code: 'HOP_LIMIT' } })
    expect((await b['bot-e']!.call('inbox_pull')).data.count).toBe(0)
    expect((await b['bot-d']!.call('notify', { to: 'bot-e', body: '通知也算跳', causedBy: m3 })).data.code).toBe('HOP_LIMIT')
    const rejected = (await rig.m.audit.read()).filter(e => e.kind === 'message.rejected' && e.code === 'HOP_LIMIT')
    expect(rejected).toHaveLength(2)
    expect(rejected[0]).toMatchObject({ actor: { id: 'bot-d' }, hop: 4 })
  })

  it('回答不加跳数，所以问询链能沿原路回来；causedBy 必须是发给自己的消息', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['bot-a', 'dev'], ['bot-b', 'dev'], ['bot-c', 'dev']])
    const q1 = await b['bot-a']!.call('ask', { to: 'bot-b', body: '问' })
    const m1 = (await b['bot-b']!.call('inbox_pull')).data.messages[0].id
    expect((await b['bot-c']!.call('ask', { to: 'bot-a', body: '借用别人的因', causedBy: m1 })).data.code).toBe('BAD_CAUSE')
    const q2 = await b['bot-b']!.call('ask', { to: 'bot-c', body: '转问', causedBy: m1 })
    const m2 = (await b['bot-c']!.call('inbox_pull')).data.messages[0].id
    const a2 = await b['bot-c']!.call('answer', { replyTo: m2, body: '答 B' })
    expect((await rig.m.mailbox.get(a2.data.id))!.hop).toBe(2)
    expect((await rig.m.mailbox.get(q1.data.id))!.hop).toBe(1)
    expect(q2.data.hop).toBe(2)
  })
})

describe('来回熔断', () => {
  it('旧配置只给 maxPairMessages: 6 就当作窗口内的上限：6 条以内可以，第 7 条熔断；双方的主人收到通知；之后一律拒绝', async () => {
    const rig = await startRig({ limits: { maxPairMessages: 6 } })
    const b = await bots(rig, [['bot-a', 'dev', 'local', 'owner-a'], ['bot-b', 'dev', 'local', 'owner-b']])
    const send = (from: string, to: string, n: number, workItem = 'REQ-M001') => b[from]!.call('notify', { to, body: `第 ${n} 条`, workItem })
    for (let i = 1; i <= 6; i += 1) expect((await send(i % 2 ? 'bot-a' : 'bot-b', i % 2 ? 'bot-b' : 'bot-a', i)).isError).toBe(false)
    const seventh = await send('bot-a', 'bot-b', 7)
    expect(seventh).toMatchObject({ isError: true, data: { code: 'PING_PONG_BREAKER' } })
    expect((await rig.m.mailbox.personInbox('owner-a')).map(e => e.body).join()).toMatch(/熔断/)
    expect((await rig.m.mailbox.personInbox('owner-b')).map(e => e.body).join()).toMatch(/熔断/)
    expect((await send('bot-b', 'bot-a', 8)).data.code).toBe('BREAKER_OPEN') // 两个方向都被拦
    // 别的工作项、别的 bot 不受影响
    expect((await send('bot-a', 'bot-b', 9, 'REQ-M002')).isError).toBe(false)
    const audit = await rig.m.audit.read()
    expect(audit.filter(e => e.kind === 'breaker.open')).toHaveLength(1)
    // 人处理完重置以后，可以继续
    const pairKey = [...await rig.m.mailbox.openBreakers()][0]!.pairKey
    expect(await rig.m.mailbox.resetBreaker(pairKey, 'REQ-M001', { actor: { kind: 'person', id: 'owner-a' } })).toBe(true)
    expect((await send('bot-a', 'bot-b', 10)).isError).toBe(false)
  })

  it('问询和回答也算来回：3 个来回（6 条）之后第 7 条被拦（上限设成 6 时）', async () => {
    const rig = await startRig({ limits: { maxPairMessages: 6 } })
    const b = await bots(rig, [['bot-a', 'dev'], ['bot-b', 'dev']])
    for (let i = 0; i < 3; i += 1) {
      const q = await b['bot-a']!.call('ask', { to: 'bot-b', body: `问${i}`, workItem: 'REQ-M001' })
      expect(q.isError).toBe(false)
      expect((await b['bot-b']!.call('answer', { replyTo: q.data.id, body: `答${i}` })).isError).toBe(false)
    }
    expect((await b['bot-a']!.call('ask', { to: 'bot-b', body: '问3', workItem: 'REQ-M001' })).data.code).toBe('PING_PONG_BREAKER')
  })

  it('系统通知不计入来回次数', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['bot-a', 'dev']])
    for (let i = 0; i < 10; i += 1) await rig.m.mailbox.systemNotify({ kind: 'bot', id: 'bot-a' }, `系统通知 ${i}`, 'REQ-M001', { actor: { kind: 'bot', id: 'mothership' } })
    expect((await b['bot-a']!.call('inbox_pull', { limit: 50 })).data.count).toBe(10)
  })
})

describe('登记在案的 bot 才有邮箱', () => {
  it('吊销以后收件箱不再可用，也收不到新消息', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['bot-a', 'dev'], ['bot-b', 'dev']])
    await rig.m.registry.revoke('bot-b')
    expect((await b['bot-a']!.call('notify', { to: 'bot-b', body: '还在吗' })).data.code).toBe('UNKNOWN_RECIPIENT')
    expect((await b['bot-b']!.call('inbox_pull')).isError).toBe(true)
    const token = rig.tokens.get('bot-b')!
    await expect(connect(rig, token)).rejects.toThrow()
  })
})
