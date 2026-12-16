import { describe, expect, it } from 'vitest'
import type { BotRow, DeviceRequestRow, NewMessage, PromptRow, PromptSummaryRow, TeamProposalRow } from '../src/model.ts'
import { StoreConflictError } from '../src/store/types.ts'
import type { MothershipStore } from '../src/store/types.ts'

/**
 * 存储契约：任何 MothershipStore 实现（现在是 SQLite，以后可能是 MySQL）都要通过这一套。
 * 换存储时：写新实现，在对应的 spec 里调用 describeStoreContract('mysql', factory) 即可。
 */
export function describeStoreContract(name: string, make: () => Promise<{ store: MothershipStore; cleanup?: () => void | Promise<void> }>): void {
  const T0 = Date.parse('2026-12-01T00:00:00.000Z')
  const at = (offsetMs: number) => new Date(T0 + offsetMs).toISOString()

  const bot = (id: string, over: Partial<BotRow> = {}): BotRow => ({
    id,
    owner: 'lilei',
    role: 'dev',
    trust: 'local',
    status: 'active',
    avatar: null,
    disabledAt: null,
    createdAt: at(0),
    expiresAt: null,
    revokedAt: null,
    lastSeenAt: null,
    clientName: null,
    clientVersion: null,
    protocolVersion: null,
    displayName: null,
    description: null,
    clientKind: 'ds-bot',
    ...over
  })

  let n = 0
  const msg = (over: Partial<NewMessage> = {}): NewMessage => ({
    id: `MSG-${(n += 1)}`,
    sender: 'bot:a',
    recipient: 'bot:b',
    toSpec: 'b',
    kind: 'notify',
    workItem: null,
    refs: [],
    body: '你好',
    hop: 1,
    deadline: null,
    replyTo: null,
    causedBy: null,
    createdAt: at(0),
    status: 'pending',
    attempts: 0,
    availableAt: at(0),
    claimedUntil: null,
    lastError: null,
    ringCount: 0,
    nextRingAt: null,
    expiresAt: at(7 * 86_400_000),
    deliveredAt: null,
    ackedAt: null,
    deadAt: null,
    answeredAt: null,
    pairKey: null,
    wiKey: null,
    idempotencyKey: null,
    broadcastId: null,
    ...over
  })


  const device = (id: string, over: Partial<DeviceRequestRow> = {}): DeviceRequestRow => ({
    id,
    deviceCodeHash: `dh-${id}`,
    userCode: `ABCD-${id.replace(/\D/g, '').padStart(4, '0')}`,
    clientName: 'dsh-plugin',
    clientVersion: '0.1.0',
    localBotId: 'local-1',
    displayName: '小李的助手',
    description: null,
    wantBotId: null,
    avatar: null,
    role: null,
    remote: '127.0.0.1',
    createdAt: at(0),
    expiresAt: at(600_000),
    status: 'pending',
    decidedBy: null,
    decidedAt: null,
    botId: null,
    tokenPending: null,
    deliveredAt: null,
    mode: 'cli',
    applicantName: null,
    machine: null,
    inviteId: null,
    denyReason: null,
    clientKind: 'ds-bot',
    ...over
  })

  let pn = 0
  const proposal = (over: Partial<TeamProposalRow> = {}): TeamProposalRow => ({
    id: `TMP-${(pn += 1)}`,
    space: 'team',
    op: 'add',
    key: null,
    topic: '规范',
    text: '提交前先跑 pnpm test',
    by: 'person:lilei',
    sourceKind: 'person',
    via: 'bot-a',
    localRef: null,
    idempotencyKey: null,
    requestHash: null,
    status: 'pending',
    reason: null,
    createdAt: at(0),
    decidedBy: null,
    decidedAt: null,
    seq: null,
    scope: null,
    ...over
  })

  const withStore = (fn: (store: MothershipStore) => Promise<void>) => async () => {
    const { store, cleanup } = await make()
    try {
      await fn(store)
    } finally {
      await store.close()
      await cleanup?.()
    }
  }

  describe(`存储契约：${name}`, () => {
    it(
      'bots：增、查、按令牌哈希查、列出、吊销、记在线时间和客户端；id 或令牌哈希重复 → StoreConflictError',
      withStore(async s => {
        await s.bots.insert(bot('a'), 'hash-a')
        await s.bots.insert(bot('b', { createdAt: at(1000), expiresAt: at(86_400_000) }), 'hash-b')
        expect((await s.bots.get('a'))?.id).toBe('a')
        expect(await s.bots.get('zzz')).toBeUndefined()
        expect((await s.bots.getByTokenHash('hash-b'))?.id).toBe('b')
        expect((await s.bots.get('b'))?.expiresAt).toBe(at(86_400_000))
        expect((await s.bots.list()).map(b => b.id)).toEqual(['a', 'b'])
        await expect(s.bots.insert(bot('a'), 'other')).rejects.toBeInstanceOf(StoreConflictError)
        await expect(s.bots.insert(bot('c'), 'hash-a')).rejects.toBeInstanceOf(StoreConflictError)

        await s.bots.touch('a', at(5000))
        expect(await s.bots.get('a')).toMatchObject({ lastSeenAt: at(5000), clientName: null })
        await s.bots.touch('a', at(6000), { name: 'dsh-mcp-client', version: '0.0.1', protocolVersion: '2025-11-25' })
        expect(await s.bots.get('a')).toMatchObject({ lastSeenAt: at(6000), clientName: 'dsh-mcp-client', clientVersion: '0.0.1', protocolVersion: '2025-11-25' })
        await s.bots.revoke('a', at(7000))
        expect(await s.bots.get('a')).toMatchObject({ status: 'revoked', revokedAt: at(7000) })
      })
    )

    it(
      'leases：写入（覆盖）、读、按实例删、强制删',
      withStore(async s => {
        expect(await s.leases.get('a')).toBeUndefined()
        await s.leases.put({ botId: 'a', instance: 'i1', acquiredAt: at(0), expiresAt: T0 + 45_000 })
        expect(await s.leases.get('a')).toEqual({ botId: 'a', instance: 'i1', acquiredAt: at(0), expiresAt: T0 + 45_000 })
        await s.leases.put({ botId: 'a', instance: 'i2', acquiredAt: at(1), expiresAt: T0 + 90_000 })
        expect((await s.leases.get('a'))?.instance).toBe('i2')
        expect(await s.leases.delete('a', 'i1')).toBe(false)
        expect(await s.leases.delete('a', 'i2')).toBe(true)
        await s.leases.put({ botId: 'a', instance: 'i3', acquiredAt: at(2), expiresAt: T0 + 1 })
        expect(await s.leases.delete('a')).toBe(true)
        expect(await s.leases.delete('a')).toBe(false)
      })
    )

    it(
      'broadcasts：广播 + 收件行往返、按时间从新到旧、更新收件行；messages 能按广播和「发给人」「未读」查',
      withStore(async s => {
        const b = (id: string, over: Record<string, unknown> = {}) => ({ id, title: null, body: '周知', priority: 'normal' as const, requireAck: false, target: { all: true } as const, createdBy: 'boss', createdAt: at(0), ...over })
        await s.broadcasts.insert(b('BC-1'), [{ broadcastId: 'BC-1', botId: 'a', messageId: null, skipped: 'paused' }, { broadcastId: 'BC-1', botId: 'b', messageId: 'MSG-x', skipped: null }])
        await s.broadcasts.insert(b('BC-2', { title: '标题', priority: 'important', requireAck: true, target: { roles: ['dev'] } }), [])
        expect(await s.broadcasts.get('BC-2')).toMatchObject({ title: '标题', priority: 'important', requireAck: true, target: { roles: ['dev'] } })
        expect(await s.broadcasts.get('BC-1')).toMatchObject({ title: null, requireAck: false, target: { all: true } })
        expect(await s.broadcasts.get('nope')).toBeUndefined()
        expect((await s.broadcasts.list(10)).map(x => x.id)).toEqual(['BC-2', 'BC-1'])
        expect((await s.broadcasts.getMany(['BC-1', 'nope'])).map(x => x.id)).toEqual(['BC-1'])
        expect(await s.broadcasts.getMany([])).toEqual([])
        expect(await s.broadcasts.recipients('BC-1')).toEqual([
          { broadcastId: 'BC-1', botId: 'a', messageId: null, skipped: 'paused' },
          { broadcastId: 'BC-1', botId: 'b', messageId: 'MSG-x', skipped: null }
        ])
        await s.broadcasts.updateRecipient('BC-1', 'a', { messageId: 'MSG-y', skipped: null })
        expect((await s.broadcasts.recipients('BC-1'))[0]).toMatchObject({ botId: 'a', messageId: 'MSG-y', skipped: null })

        const m1 = await s.messages.insert(msg({ kind: 'broadcast', sender: 'admin:boss', broadcastId: 'BC-1' }))
        await s.messages.insert(msg({ kind: 'broadcast', sender: 'admin:boss', broadcastId: 'BC-2' }))
        expect((await s.messages.listByBroadcast('BC-1')).map(m => m.id)).toEqual([m1.id])
        const p1 = await s.messages.insert(msg({ recipient: 'person:lilei', toSpec: 'person:lilei' }))
        const p2 = await s.messages.insert(msg({ recipient: 'person:wang', toSpec: 'person:wang', status: 'acked' }))
        expect((await s.messages.search({ toPerson: true, limit: 10 })).map(m => m.id)).toEqual([p2.id, p1.id])
        expect((await s.messages.search({ toPerson: 'lilei', limit: 10 })).map(m => m.id)).toEqual([p1.id])
        expect((await s.messages.search({ toPerson: true, unread: true, limit: 10 })).map(m => m.id)).toEqual([p1.id])
      })
    )

    it(
      'messages：增（seq 递增）、查、局部更新、引用列表往返；幂等键在（发件人，收件人）内唯一（只对非空键），不同发送方、不同收件人互不影响',
      withStore(async s => {
        const a = await s.messages.insert(msg({ refs: ['REQ-1/mr@v1'], idempotencyKey: 'k1' }))
        const b = await s.messages.insert(msg({ idempotencyKey: null }))
        const c = await s.messages.insert(msg({ idempotencyKey: null })) // 空键可以有很多条
        expect(b.seq).toBeGreaterThan(a.seq)
        expect(c.seq).toBeGreaterThan(b.seq)
        expect(await s.messages.get(a.id)).toEqual(a)
        expect((await s.messages.get(a.id))?.refs).toEqual(['REQ-1/mr@v1'])
        expect((await s.messages.findByIdempotencyKey(a.sender, a.toSpec, 'k1'))?.id).toBe(a.id)
        expect(await s.messages.findByIdempotencyKey('bot:x', a.toSpec, 'k1')).toBeUndefined()
        expect(await s.messages.findByIdempotencyKey(a.sender, 'person:别人', 'k1')).toBeUndefined() // 同一个键、不同收件人 = 另一条
        await expect(s.messages.insert(msg({ idempotencyKey: 'k1' }))).rejects.toBeInstanceOf(StoreConflictError)
        await s.messages.insert(msg({ sender: 'bot:x', idempotencyKey: 'k1' }))
        await s.messages.insert(msg({ toSpec: 'person:别人', recipient: 'person:别人', idempotencyKey: 'k1' }))
        await s.messages.update(a.id, { status: 'claimed', attempts: 2, claimedUntil: at(60_000), refs: ['REQ-1/mr@v2'], lastError: '超时' })
        expect(await s.messages.get(a.id)).toMatchObject({ status: 'claimed', attempts: 2, claimedUntil: at(60_000), refs: ['REQ-1/mr@v2'], lastError: '超时', body: '你好' })
        await s.messages.update(a.id, {}) // 空补丁不报错
        expect(await s.messages.get('nope')).toBeUndefined()
      })
    )

    it(
      'messages.listClaimable：pending 且到了可用时间的；claimed 但期限已过的；不含别人的、未到时间的、期限内的；按 seq，有上限',
      withStore(async s => {
        const ready = await s.messages.insert(msg())
        await s.messages.insert(msg({ availableAt: at(10_000) })) // 退避中
        const timedOut = await s.messages.insert(msg({ status: 'claimed', attempts: 1, claimedUntil: at(500) }))
        await s.messages.insert(msg({ status: 'claimed', attempts: 1, claimedUntil: at(60_000) })) // 还在处理期限内
        await s.messages.insert(msg({ recipient: 'bot:other' }))
        await s.messages.insert(msg({ status: 'acked' }))
        await s.messages.insert(msg({ status: 'dead' }))
        const claimable = await s.messages.listClaimable('bot:b', at(1000), 10)
        expect(claimable.map(m => m.id)).toEqual([ready.id, timedOut.id])
        expect((await s.messages.listClaimable('bot:b', at(1000), 1)).map(m => m.id)).toEqual([ready.id])
        expect((await s.messages.listClaimable('bot:b', at(10_000), 10)).length).toBe(3) // 退避结束的也可以领了
      })
    )

    it(
      'messages：按收件人和状态列、按状态列、统计',
      withStore(async s => {
        await s.messages.insert(msg({ recipient: 'person:lilei', status: 'pending' }))
        await s.messages.insert(msg({ recipient: 'person:lilei', status: 'acked' }))
        await s.messages.insert(msg({ status: 'dead' }))
        expect((await s.messages.listByRecipient('person:lilei', ['pending', 'claimed'], 10)).length).toBe(1)
        expect((await s.messages.listByRecipient('person:lilei', ['pending', 'acked'], 10)).length).toBe(2)
        expect((await s.messages.listByStatus('dead', 10)).length).toBe(1)
        expect(await s.messages.countByStatus()).toEqual({ pending: 1, claimed: 0, acked: 1, dead: 1, expired: 0, withdrawn: 0 })
      })
    )

    it(
      'messages：后台要找的几类——该重发门铃的、问询到期的、超过保留期的、领取超时次数用完的',
      withStore(async s => {
        const ring = await s.messages.insert(msg({ nextRingAt: at(1000) }))
        await s.messages.insert(msg({ nextRingAt: at(9000) })) // 还没到
        await s.messages.insert(msg({ nextRingAt: at(1000), availableAt: at(9000) })) // 退避中，不重发
        await s.messages.insert(msg({ nextRingAt: null })) // 人的收件箱没有门铃
        expect((await s.messages.listDueForRing(at(2000), 10)).map(m => m.id)).toEqual([ring.id])

        const ask = await s.messages.insert(msg({ kind: 'ask', deadline: at(1000) }))
        await s.messages.insert(msg({ kind: 'ask', deadline: at(1000), answeredAt: at(500) })) // 已回答
        await s.messages.insert(msg({ kind: 'ask', deadline: at(9000) }))
        await s.messages.insert(msg({ kind: 'ask', deadline: at(1000), status: 'expired' }))
        expect((await s.messages.listAsksPastDeadline(at(2000))).map(m => m.id)).toEqual([ask.id])

        const old = await s.messages.insert(msg({ expiresAt: at(1000) }))
        await s.messages.insert(msg({ expiresAt: at(1000), status: 'claimed', claimedUntil: at(5000) })) // 有人领了，不算没人领
        expect((await s.messages.listUnclaimedPastRetention(at(2000), 10)).map(m => m.id)).toContain(old.id)

        const stuck = await s.messages.insert(msg({ status: 'claimed', attempts: 5, claimedUntil: at(500) }))
        await s.messages.insert(msg({ status: 'claimed', attempts: 2, claimedUntil: at(500) })) // 次数没用完
        await s.messages.insert(msg({ status: 'claimed', attempts: 5, claimedUntil: at(9000) })) // 还在期限内
        expect((await s.messages.listClaimTimedOut(at(1000), 5, 10)).map(m => m.id)).toEqual([stuck.id])
      })
    )

    it(
      '熔断窗口：countPair 给了 sinceIso 只数这个时间（含）之后创建的',
      withStore(async s => {
        for (const ms of [0, 1000, 2000, 3000]) await s.messages.insert(msg({ pairKey: 'bot:a|bot:b', wiKey: 'W', createdAt: at(ms) }))
        expect(await s.messages.countPair('bot:a|bot:b', 'W')).toBe(4)
        expect(await s.messages.countPair('bot:a|bot:b', 'W', at(0))).toBe(4)
        expect(await s.messages.countPair('bot:a|bot:b', 'W', at(1000))).toBe(3) // 含边界
        expect(await s.messages.countPair('bot:a|bot:b', 'W', at(3001))).toBe(0)
        expect(await s.messages.countPair('bot:a|bot:b', 'OTHER', at(0))).toBe(0)
      })
    )

    it(
      '邀请码（invites）：插入、按 id / 哈希查、从新到旧列出；claim（占名额）和 revoke 只有第一次成功；哈希重复报冲突',
      withStore(async s => {
        const inv = (over: Record<string, unknown> = {}) => ({ id: 'INV-1', codeHash: 'h1', owner: 'lilei', ownerName: null, botId: 'li-bot', role: 'dev', trust: 'local' as const, note: null, createdBy: 'boss', createdAt: at(0), expiresAt: at(3_600_000), usedAt: null, usedBotId: null, revokedAt: null, revokedBy: null, maxUses: 1, useCount: 0, requireApproval: false, ...over })
        await s.invites.insert(inv())
        await s.invites.insert(inv({ id: 'INV-2', codeHash: 'h2', createdAt: at(10), ownerName: '李雷', note: '备注' }))
        await expect(s.invites.insert(inv({ id: 'INV-3', codeHash: 'h1' }))).rejects.toBeInstanceOf(StoreConflictError)
        expect(await s.invites.get('INV-2')).toMatchObject({ ownerName: '李雷', note: '备注', usedAt: null })
        expect((await s.invites.getByCodeHash('h1'))?.id).toBe('INV-1')
        expect(await s.invites.getByCodeHash('nope')).toBeUndefined()
        expect((await s.invites.list(10)).map(i => i.id)).toEqual(['INV-2', 'INV-1'])
        expect((await s.invites.list(1)).map(i => i.id)).toEqual(['INV-2'])
        expect(await s.invites.claim('INV-1', at(20), 'li-bot')).toBe(true)
        expect(await s.invites.claim('INV-1', at(21), 'other')).toBe(false) // 一次性邀请名额满了
        expect(await s.invites.get('INV-1')).toMatchObject({ usedAt: at(20), usedBotId: 'li-bot', useCount: 1, maxUses: 1 })
        expect(await s.invites.revoke('INV-1', 'boss', at(22))).toBe(false) // 已经用了
        expect(await s.invites.revoke('INV-2', 'boss', at(22))).toBe(true)
        expect(await s.invites.revoke('INV-2', 'boss', at(23))).toBe(false)
        expect(await s.invites.claim('INV-2', at(24), 'x')).toBe(false) // 已经作废
        expect(await s.invites.get('INV-2')).toMatchObject({ revokedAt: at(22), revokedBy: 'boss', usedAt: null, useCount: 0 })
      })
    )

    it(
      '群邀请（invites 的 maxUses / requireApproval / invite_uses）：名额占满为止；使用记录；要审核的批准后补上 bot、拒绝后还名额；devices 的 mode / 申请人 / 拒绝理由',
      withStore(async s => {
        const inv = { id: 'INV-G', codeHash: 'hg', owner: '', ownerName: null, botId: '', role: 'dev', trust: 'local' as const, note: null, createdBy: 'boss', createdAt: at(0), expiresAt: at(3_600_000), usedAt: null, usedBotId: null, revokedAt: null, revokedBy: null, maxUses: 2, useCount: 0, requireApproval: true }
        await s.invites.insert(inv)
        expect(await s.invites.get('INV-G')).toMatchObject({ owner: '', maxUses: 2, useCount: 0, requireApproval: true })
        expect(await s.invites.claim('INV-G', at(1), null)).toBe(true)
        await s.invites.addUse({ id: 'U1', inviteId: 'INV-G', personName: '张三', botId: null, deviceRequestId: 'd1', usedAt: at(1) })
        expect(await s.invites.claim('INV-G', at(2), null)).toBe(true)
        await s.invites.addUse({ id: 'U2', inviteId: 'INV-G', personName: '李四', botId: 'li-bot', deviceRequestId: null, usedAt: at(2) })
        expect(await s.invites.claim('INV-G', at(3), null)).toBe(false) // 名额满了
        expect(await s.invites.get('INV-G')).toMatchObject({ useCount: 2, usedBotId: null })
        expect(await s.invites.revoke('INV-G', 'boss', at(4))).toBe(false) // 用完的不能作废
        expect((await s.invites.listUses(['INV-G'])).map(u => [u.personName, u.botId])).toEqual([['张三', null], ['李四', 'li-bot']])
        expect(await s.invites.listUses([])).toEqual([])
        await s.invites.setUseBot('d1', 'zhang-bot')
        expect((await s.invites.listUses(['INV-G']))[0]).toMatchObject({ botId: 'zhang-bot' })
        expect(await s.invites.releaseUse('d1')).toBe(true) // 拒绝：还名额
        expect(await s.invites.releaseUse('d1')).toBe(false)
        expect(await s.invites.get('INV-G')).toMatchObject({ useCount: 1 })
        expect(await s.invites.claim('INV-G', at(5), null)).toBe(true)

        // 一次性邀请 + 要审核：批准后 usedBotId 补上；拒绝后清掉
        await s.invites.insert({ ...inv, id: 'INV-S', codeHash: 'hs', owner: 'wang', botId: 'wang-bot', maxUses: 1 })
        expect(await s.invites.claim('INV-S', at(6), null)).toBe(true)
        await s.invites.addUse({ id: 'U3', inviteId: 'INV-S', personName: '王五', botId: null, deviceRequestId: 'd2', usedAt: at(6) })
        await s.invites.setUseBot('d2', 'wang-bot')
        expect(await s.invites.get('INV-S')).toMatchObject({ usedBotId: 'wang-bot', useCount: 1 })
        expect(await s.invites.releaseUse('d2')).toBe(true)
        expect(await s.invites.get('INV-S')).toMatchObject({ usedBotId: null, usedAt: null, useCount: 0 })

        await s.devices.insert(device('a1', { mode: 'apply', applicantName: '赵六', machine: '赵六的 Mac', inviteId: 'INV-G', denyReason: null }))
        await s.devices.insert(device('a2'))
        expect(await s.devices.getByUserCode('ABCD-0001')).toMatchObject({ mode: 'apply', applicantName: '赵六', machine: '赵六的 Mac', inviteId: 'INV-G' })
        expect(await s.devices.countOpen(at(0), 'apply')).toBe(1)
        expect(await s.devices.countOpen(at(0), 'cli')).toBe(1)
        expect(await s.devices.countOpen(at(0))).toBe(2)
        await s.devices.update('a1', { status: 'denied', denyReason: '不认识你' })
        expect(await s.devices.getByUserCode('ABCD-0001')).toMatchObject({ status: 'denied', denyReason: '不认识你' })
      })
    )

    it(
      '人（people）：插入、读取、列出、改显示名；编号重复报冲突',
      withStore(async s => {
        expect(await s.people.get('lilei')).toBeUndefined()
        await s.people.insert({ id: 'lilei', displayName: 'lilei', createdAt: at(0), updatedAt: at(0) })
        await s.people.insert({ id: 'zhangsan', displayName: '张三', createdAt: at(1), updatedAt: at(1) })
        await expect(s.people.insert({ id: 'lilei', displayName: '别的', createdAt: at(2), updatedAt: at(2) })).rejects.toBeInstanceOf(StoreConflictError)
        expect(await s.people.get('lilei')).toEqual({ id: 'lilei', displayName: 'lilei', createdAt: at(0), updatedAt: at(0) })
        await s.people.rename('lilei', '李雷', at(5))
        expect(await s.people.get('lilei')).toEqual({ id: 'lilei', displayName: '李雷', createdAt: at(0), updatedAt: at(5) })
        expect((await s.people.list()).map(p => p.id)).toEqual(['lilei', 'zhangsan'])
      })
    )

    it(
      '系统设置（systemSettings）：按键存 JSON，覆盖写，删除 = 恢复默认',
      withStore(async s => {
        expect(await s.systemSettings.get('limits')).toBeUndefined()
        await s.systemSettings.put({ key: 'limits', value: { 'rate.perDay': 5 }, updatedAt: at(0), updatedBy: 'lilei' })
        expect(await s.systemSettings.get('limits')).toEqual({ key: 'limits', value: { 'rate.perDay': 5 }, updatedAt: at(0), updatedBy: 'lilei' })
        await s.systemSettings.put({ key: 'limits', value: { 'rate.perDay': 9 }, updatedAt: at(1), updatedBy: 'zhang' })
        expect((await s.systemSettings.get('limits'))?.value).toEqual({ 'rate.perDay': 9 })
        expect(await s.systemSettings.delete('limits')).toBe(true)
        expect(await s.systemSettings.delete('limits')).toBe(false)
        expect(await s.systemSettings.get('limits')).toBeUndefined()
      })
    )

    it(
      '熔断：按配对和工作项键计数；重置 = 旧消息改键（保留）、从零重新计数；开熔断幂等',
      withStore(async s => {
        for (let i = 0; i < 3; i += 1) await s.messages.insert(msg({ pairKey: 'bot:a|bot:b', wiKey: 'REQ-1' }))
        await s.messages.insert(msg({ pairKey: 'bot:a|bot:b', wiKey: 'REQ-2' }))
        expect(await s.messages.countPair('bot:a|bot:b', 'REQ-1')).toBe(3)
        expect(await s.messages.getBreaker('bot:a|bot:b', 'REQ-1')).toBeUndefined()
        await s.messages.openBreaker({ pairKey: 'bot:a|bot:b', workItem: 'REQ-1', openedAt: at(1) })
        await s.messages.openBreaker({ pairKey: 'bot:a|bot:b', workItem: 'REQ-1', openedAt: at(2) })
        expect(await s.messages.listBreakers()).toEqual([{ pairKey: 'bot:a|bot:b', workItem: 'REQ-1', openedAt: at(1) }])
        expect(await s.messages.deleteBreaker('bot:a|bot:b', 'REQ-1')).toBe(true)
        expect(await s.messages.deleteBreaker('bot:a|bot:b', 'REQ-1')).toBe(false)
        await s.messages.rekeyPair('bot:a|bot:b', 'REQ-1', 'REQ-1#reset')
        expect(await s.messages.countPair('bot:a|bot:b', 'REQ-1')).toBe(0)
        expect(await s.messages.countPair('bot:a|bot:b', 'REQ-1#reset')).toBe(3)
        expect(await s.messages.countPair('bot:a|bot:b', 'REQ-2')).toBe(1)
      })
    )

    it(
      'journal：按 (bot, 行 id) 幂等；按 seq 顺序读、能分页；各 bot 互相隔离',
      withStore(async s => {
        const row = (botId: string, rowId: string) => ({ botId, rowId, rowTime: at(0), op: 'add', file: '规范.md', rowJson: JSON.stringify({ id: rowId, op: 'add', scope: 'bot:x', time: at(0) }), receivedAt: at(1) })
        expect(await s.journal.insert(row('a', 'r1'))).toBe(true)
        expect(await s.journal.insert(row('a', 'r1'))).toBe(false)
        expect(await s.journal.insert(row('a', 'r2'))).toBe(true)
        expect(await s.journal.insert(row('b', 'r1'))).toBe(true) // 别的 bot 同一个 row id 不冲突
        const all = await s.journal.since('a', 0, 10)
        expect(all.map(r => r.row.id)).toEqual(['r1', 'r2'])
        expect((await s.journal.since('a', all[0]!.seq, 10)).map(r => r.row.id)).toEqual(['r2'])
        expect((await s.journal.since('a', 0, 1)).length).toBe(1)
        expect(await s.journal.count('a')).toBe(2)
        expect(await s.journal.count('b')).toBe(1)
        expect(await s.journal.count('nobody')).toBe(0)
      })
    )

    it(
      '事务：正常返回提交；抛异常回滚；并发的事务串行（先检查再写不会被穿插）',
      withStore(async s => {
        const kept = await s.transaction(async tx => {
          const m = await tx.messages.insert(msg())
          return m.id
        })
        expect(await s.messages.get(kept)).toBeDefined()

        const ghost = msg()
        await expect(
          s.transaction(async tx => {
            await tx.messages.insert(ghost)
            throw new Error('回滚吧')
          })
        ).rejects.toThrow('回滚吧')
        expect(await s.messages.get(ghost.id)).toBeUndefined()

        // 20 个事务同时「数一数、再决定能不能写」：每个事务内部不会被别的事务穿插，所以只有前 5 个能写进去
        const results = await Promise.all(
          Array.from({ length: 20 }, () =>
            s.transaction(async tx => {
              const count = await tx.messages.countPair('p', 'w')
              if (count >= 5) return false
              await tx.messages.insert(msg({ pairKey: 'p', wiKey: 'w' }))
              return true
            })
          )
        )
        expect(results.filter(Boolean)).toHaveLength(5)
        expect(await s.messages.countPair('p', 'w')).toBe(5)
        // 事务出错以后后面的调用还能正常用
        expect(await s.messages.countPair('p', 'w')).toBe(5)
      })
    )
    it(
      'bots / devices：客户端类型往返（默认 ds-bot），setClientKind 能改',
      withStore(async s => {
        await s.bots.insert(bot('a'), 'h1')
        await s.bots.insert(bot('b', { clientKind: 'claude-code' }), 'h2')
        expect((await s.bots.get('a'))?.clientKind).toBe('ds-bot')
        expect((await s.bots.get('b'))?.clientKind).toBe('claude-code')
        await s.bots.setClientKind('a', 'other')
        expect((await s.bots.get('a'))?.clientKind).toBe('other')
        expect((await s.bots.list()).find(x => x.id === 'b')?.clientKind).toBe('claude-code')
        await s.devices.insert(device('d1', { clientKind: 'claude-code' }))
        await s.devices.insert(device('d2'))
        expect((await s.devices.getByUserCode('ABCD-0001'))?.clientKind).toBe('claude-code')
        expect((await s.devices.getByUserCode('ABCD-0002'))?.clientKind).toBe('ds-bot')
      })
    )
    it(
      'bots：显示名和说明往返；换令牌（并发保护、宽限期、立即作废、只留一个宽限令牌）',
      withStore(async s => {
        await s.bots.insert(bot('a', { displayName: '小李的开发助手', description: '写代码' }), 'h1')
        expect(await s.bots.get('a')).toMatchObject({ displayName: '小李的开发助手', description: '写代码' })
        expect(await s.bots.replaceToken('nobody', 'x', { retireOldUntil: null, expiresAt: null, nowIso: at(0) })).toBe(false)

        // 带宽限：新令牌立刻生效，旧令牌到 at(5 分钟) 之前还认
        expect(await s.bots.replaceToken('a', 'h2', { expectedHash: 'h1', retireOldUntil: at(300_000), expiresAt: at(86_400_000), nowIso: at(0) })).toBe(true)
        expect((await s.bots.getByTokenHash('h2'))?.id).toBe('a')
        expect((await s.bots.get('a'))?.expiresAt).toBe(at(86_400_000))
        expect(await s.bots.getByTokenHash('h1')).toBeUndefined()
        expect((await s.bots.getByRetiredTokenHash('h1', at(299_999)))?.id).toBe('a')
        expect(await s.bots.getByRetiredTokenHash('h1', at(300_000))).toBeUndefined() // 到点就不认了
        expect(await s.bots.getByRetiredTokenHash('h2', at(0))).toBeUndefined() // 当前令牌不在宽限表里

        // expectedHash 不对（别人已经换过了）→ 不换
        expect(await s.bots.replaceToken('a', 'h3', { expectedHash: 'h1', retireOldUntil: at(300_000), expiresAt: null, nowIso: at(1000) })).toBe(false)
        expect((await s.bots.getByTokenHash('h2'))?.id).toBe('a')

        // 再换一次：只留一个宽限令牌（h1 作废，h2 进宽限）
        expect(await s.bots.replaceToken('a', 'h3', { expectedHash: 'h2', retireOldUntil: at(400_000), expiresAt: null, nowIso: at(100_000) })).toBe(true)
        expect(await s.bots.getByRetiredTokenHash('h1', at(100_000))).toBeUndefined()
        expect((await s.bots.getByRetiredTokenHash('h2', at(100_000)))?.id).toBe('a')

        // 不给宽限 = 旧令牌和宽限令牌全部立即作废
        expect(await s.bots.replaceToken('a', 'h4', { retireOldUntil: null, expiresAt: null, nowIso: at(200_000) })).toBe(true)
        expect(await s.bots.getByRetiredTokenHash('h2', at(200_000))).toBeUndefined()
        expect(await s.bots.getByRetiredTokenHash('h3', at(200_000))).toBeUndefined()
        expect((await s.bots.getByTokenHash('h4'))?.id).toBe('a')
        // 新哈希和别的 bot 重复 → 冲突
        await s.bots.insert(bot('b'), 'hb')
        await expect(s.bots.replaceToken('a', 'hb', { retireOldUntil: null, expiresAt: null, nowIso: at(0) })).rejects.toBeInstanceOf(StoreConflictError)
      })
    )

    it(
      'prompts：按 (bot, 对话, seq) 幂等；按时间从新到旧、能按人 / 时间 / 关键词筛、分页；各 bot 隔离；清理旧的；按人统计',
      withStore(async s => {
        const row = (over: Partial<PromptRow> = {}): PromptRow => ({ botId: 'a', owner: 'lilei', conversation: 'session-1', seq: 1, at: at(0), receivedAt: at(10), text: '帮我看看这个迁移脚本', ...over })
        expect(await s.prompts.insert(row())).toBe(true)
        expect(await s.prompts.insert(row({ text: '同一个 seq 再来一次' }))).toBe(false) // 幂等：不覆盖
        expect(await s.prompts.insert(row({ seq: 2, at: at(1000), text: '100% 的覆盖率_够吗' }))).toBe(true)
        expect(await s.prompts.insert(row({ conversation: 'session-2' }))).toBe(true) // 别的对话同一个 seq 不冲突
        expect(await s.prompts.insert(row({ botId: 'b', owner: 'zhangsan', seq: 1, at: at(2000), text: '写一份周报模板' }))).toBe(true) // 别的 bot 同一个 (对话, seq) 不冲突
        expect(await s.prompts.insert(row({ botId: 'a', seq: 3, at: at(3000), text: 'Hello World' }))).toBe(true)

        const all = await s.prompts.search({ limit: 50 })
        expect(all.map(r => r.text)).toEqual(['Hello World', '写一份周报模板', '100% 的覆盖率_够吗', '帮我看看这个迁移脚本', '帮我看看这个迁移脚本']) // at 从新到旧；同一时间按 id 从新到旧
        expect(all[0]).toMatchObject({ botId: 'a', owner: 'lilei', conversation: 'session-1', seq: 3, at: at(3000), receivedAt: at(10) })
        expect(typeof all[0]!.id).toBe('number')
        expect((await s.prompts.search({ owner: 'zhangsan', limit: 50 })).map(r => r.text)).toEqual(['写一份周报模板'])
        expect((await s.prompts.search({ since: at(1000), until: at(3000), limit: 50 })).map(r => r.text)).toEqual(['写一份周报模板', '100% 的覆盖率_够吗']) // since 含、until 不含
        expect((await s.prompts.search({ q: 'hello', limit: 50 })).map(r => r.text)).toEqual(['Hello World']) // 不分大小写
        expect((await s.prompts.search({ q: '100%', limit: 50 })).map(r => r.text)).toEqual(['100% 的覆盖率_够吗']) // % 和 _ 当普通字符
        expect((await s.prompts.search({ q: '%', limit: 50 })).length).toBe(1)
        expect((await s.prompts.search({ q: '_', limit: 50 })).length).toBe(1)
        expect((await s.prompts.search({ q: '迁移', owner: 'lilei', limit: 1, offset: 1 })).length).toBe(1) // 分页
        expect((await s.prompts.search({ id: all[1]!.id, limit: 50 })).map(r => r.text)).toEqual(['写一份周报模板'])

        // 成员看自己的：只有这个 bot 的，新的在前
        expect((await s.prompts.recentByBot('a', 2)).map(r => r.text)).toEqual(['Hello World', '100% 的覆盖率_够吗'])
        expect((await s.prompts.recentByBot('b', 20)).map(r => r.text)).toEqual(['写一份周报模板'])
        expect(await s.prompts.recentByBot('nobody', 20)).toEqual([])

        expect(await s.prompts.countByOwner({})).toEqual([
          { owner: 'lilei', count: 4, lastAt: at(3000) },
          { owner: 'zhangsan', count: 1, lastAt: at(2000) }
        ])
        expect(await s.prompts.countByOwner({ since: at(2000) })).toEqual([
          { owner: 'lilei', count: 1, lastAt: at(3000) },
          { owner: 'zhangsan', count: 1, lastAt: at(2000) }
        ])
        expect((await s.prompts.listRange(at(0), at(2000), 100)).map(r => r.text)).toEqual(['帮我看看这个迁移脚本', '帮我看看这个迁移脚本', '100% 的覆盖率_够吗']) // 周报用：从旧到新

        expect(await s.prompts.purgeBefore(at(1000))).toBe(2) // 早于 at(1000) 的两条（at(0)）
        expect(await s.prompts.purgeBefore(at(1000))).toBe(0)
        expect((await s.prompts.search({ limit: 50 })).length).toBe(3)
        expect(await s.prompts.insert(row())).toBe(true) // 删掉后同一个 (bot, 对话, seq) 可以重新写入
      })
    )

    it(
      'promptSummaries：每周一份（week 唯一，重复写入不覆盖）；按 week 取；从新到旧列出；people 原样存取',
      withStore(async s => {
        const sum = (week: string, over: Partial<PromptSummaryRow> = {}): PromptSummaryRow => ({
          week,
          weekStart: `${week}T00:00:00.000Z`,
          weekEnd: `${week}T23:59:59.000Z`,
          method: 'stats',
          promptCount: 3,
          createdAt: at(0),
          overview: '全队概览',
          people: [{ owner: 'lilei', ownerName: '示例成员甲', count: 3, activeDays: 2, summary: '这周主要在做迁移' }],
          ...over
        })
        expect(await s.promptSummaries.insert(sum('2026-11-16'))).toBe(true)
        expect(await s.promptSummaries.insert(sum('2026-11-16', { overview: '不该覆盖' }))).toBe(false)
        expect(await s.promptSummaries.insert(sum('2026-11-23', { method: 'ai' }))).toBe(true)
        expect(await s.promptSummaries.get('2026-11-16')).toEqual(sum('2026-11-16'))
        expect(await s.promptSummaries.get('2026-01-01')).toBeUndefined()
        expect((await s.promptSummaries.list(10)).map(r => r.week)).toEqual(['2026-11-23', '2026-11-16'])
        expect((await s.promptSummaries.list(1)).map(r => r.week)).toEqual(['2026-11-23'])
      })
    )

    it(
      'devices：增、按设备码哈希 / 短码查、列出（按状态）、局部更新、数还没处理的；设备码哈希和短码都唯一；清理过期的令牌明文和旧行',
      withStore(async s => {
        await s.devices.insert(device('d1', { wantBotId: 'dev-a', description: '写代码' }))
        await s.devices.insert(device('d2', { createdAt: at(1000), expiresAt: at(601_000) }))
        await s.devices.insert(device('d3', { status: 'approved', botId: 'x', tokenPending: 'mst_secret', expiresAt: at(120_000) }))
        expect(await s.devices.getByDeviceCodeHash('dh-d1')).toMatchObject({ id: 'd1', wantBotId: 'dev-a', description: '写代码', status: 'pending', tokenPending: null })
        expect((await s.devices.getByUserCode('ABCD-0002'))?.id).toBe('d2')
        expect(await s.devices.getByDeviceCodeHash('nope')).toBeUndefined()
        await expect(s.devices.insert(device('d1'))).rejects.toBeInstanceOf(StoreConflictError)
        await expect(s.devices.insert(device('d9', { userCode: 'ABCD-0001' }))).rejects.toBeInstanceOf(StoreConflictError) // 短码撞了
        await expect(s.devices.insert(device('d8', { deviceCodeHash: 'dh-d1' }))).rejects.toBeInstanceOf(StoreConflictError)
        expect((await s.devices.list(['pending'], 10)).map(d => d.id)).toEqual(['d1', 'd2'])
        expect((await s.devices.list(['pending', 'approved'], 10)).map(d => d.id)).toEqual(['d1', 'd3', 'd2']) // 按创建时间
        expect(await s.devices.countOpen(at(0))).toBe(2)
        expect(await s.devices.countOpen(at(700_000))).toBe(0) // 过期的不算

        await s.devices.update('d1', { status: 'denied', decidedBy: 'lilei', decidedAt: at(5) })
        await s.devices.update('d1', {}) // 空补丁不报错
        expect(await s.devices.getByUserCode('ABCD-0001')).toMatchObject({ status: 'denied', decidedBy: 'lilei' })
        expect(await s.devices.countOpen(at(0))).toBe(1)

        // 清理：d3 过期了（at(120_000) 之前），令牌明文清掉；整行要过期早于 purgeBefore 才删
        expect(await s.devices.purgeExpired(at(130_000), at(0))).toBe(1)
        expect(await s.devices.getByDeviceCodeHash('dh-d3')).toMatchObject({ tokenPending: null, status: 'approved' })
        expect(await s.devices.purgeExpired(at(130_000), at(200_000))).toBe(1) // d3 的整行被删（d1 的期限是 at(600_000)，还在）
        expect(await s.devices.getByDeviceCodeHash('dh-d3')).toBeUndefined()
        expect(await s.devices.getByDeviceCodeHash('dh-d1')).toBeDefined()
      })
    )

    it(
      'limits：固定窗口计数（窗口内累加，过了窗口从 1 重来）；peek 不计数；reset；prune；key 互相独立',
      withStore(async s => {
        expect(await s.limits.peek('k', 60_000, T0)).toBe(0)
        expect(await s.limits.hit('k', 60_000, T0)).toBe(1)
        expect(await s.limits.hit('k', 60_000, T0 + 10_000)).toBe(2)
        expect(await s.limits.peek('k', 60_000, T0 + 20_000)).toBe(2)
        expect(await s.limits.peek('k', 60_000, T0 + 20_000)).toBe(2) // peek 不加一
        expect(await s.limits.hit('other', 60_000, T0)).toBe(1)
        expect(await s.limits.hit('k', 60_000, T0 + 59_999)).toBe(3)
        expect(await s.limits.peek('k', 60_000, T0 + 60_000)).toBe(0) // 窗口从第一次计数起算，过了就归零
        expect(await s.limits.hit('k', 60_000, T0 + 60_000)).toBe(1)
        await s.limits.reset('k')
        expect(await s.limits.peek('k', 60_000, T0 + 60_001)).toBe(0)
        expect(await s.limits.prune(T0 + 1)).toBe(1) // 'other' 的窗口开始于 T0，早于 T0+1
        expect(await s.limits.peek('other', 60_000, T0)).toBe(0)
      })
    )

    it(
      'teamMemory.提议：增、查、按幂等键查（按 bot 隔离、同键重复 → 冲突）、局部更新、按状态列出、数某个 bot 从某时刻起的提议数',
      withStore(async s => {
        const a = proposal({ idempotencyKey: 'k1', requestHash: 'h', localRef: 'local-9' })
        await s.teamMemory.insertProposal(a)
        await s.teamMemory.insertProposal(proposal({ idempotencyKey: null, createdAt: at(1000) }))
        await s.teamMemory.insertProposal(proposal({ idempotencyKey: null, createdAt: at(2000), via: 'bot-b', status: 'rejected', reason: 'LOOKS_SECRET', text: null }))
        expect(await s.teamMemory.getProposal(a.id)).toEqual(a)
        expect(await s.teamMemory.getProposal('nope')).toBeUndefined()
        expect((await s.teamMemory.findProposalByIdempotencyKey('bot-a', 'k1'))?.id).toBe(a.id)
        expect(await s.teamMemory.findProposalByIdempotencyKey('bot-b', 'k1')).toBeUndefined()
        await expect(s.teamMemory.insertProposal(proposal({ idempotencyKey: 'k1' }))).rejects.toBeInstanceOf(StoreConflictError)
        await s.teamMemory.insertProposal(proposal({ via: 'bot-b', idempotencyKey: 'k1' })) // 别的 bot 同一个键不冲突
        await s.teamMemory.updateProposal(a.id, { status: 'applied', key: 'TM-1', seq: 1, decidedBy: 'lilei', decidedAt: at(5) })
        await s.teamMemory.updateProposal(a.id, {})
        expect(await s.teamMemory.getProposal(a.id)).toMatchObject({ status: 'applied', key: 'TM-1', seq: 1, decidedBy: 'lilei', text: '提交前先跑 pnpm test' })
        expect((await s.teamMemory.listProposals(['pending'], 10)).length).toBe(2)
        expect((await s.teamMemory.listProposals(['applied', 'rejected'], 10)).map(p => p.status)).toEqual(['applied', 'rejected'])
        expect(await s.teamMemory.countProposalsSince('bot-a', at(0))).toBe(2)
        expect(await s.teamMemory.countProposalsSince('bot-a', at(1000))).toBe(1) // 含边界
        expect(await s.teamMemory.countProposalsSince('bot-a', at(1001))).toBe(0)
        expect(await s.teamMemory.countProposalsSince('bot-b', at(0))).toBe(2)
      })
    )

    it(
      'teamMemory.条目：add 的编号 = TM-<自己的 seq>；replace / remove 沿用原编号；按 space 和 seq 分页；latestEntry 看到最新一条；maxSeq',
      withStore(async s => {
        const entry = (over: Record<string, unknown>) => ({ space: 'team', op: 'add' as const, key: null, topic: '规范', text: '甲', by: 'person:lilei', approvedBy: 'person:lilei', proposalId: `TMP-${(pn += 1)}`, via: 'bot-a', at: at(0), ...over })
        expect(await s.teamMemory.maxSeq('team')).toBe(0)
        const one = await s.teamMemory.appendEntry(entry({}))
        const two = await s.teamMemory.appendEntry(entry({ text: '乙' }))
        expect(one.key).toBe(`TM-${one.seq}`)
        expect(two.seq).toBeGreaterThan(one.seq)
        expect(two.key).not.toBe(one.key)
        const rep = await s.teamMemory.appendEntry(entry({ op: 'replace', key: one.key, text: '甲（改）' }))
        expect(rep.key).toBe(one.key)
        await s.teamMemory.appendEntry(entry({ space: 'role:dev', text: '别的 space' }))
        expect(await s.teamMemory.maxSeq('team')).toBe(rep.seq)
        expect((await s.teamMemory.entriesSince('team', 0, 10)).map(e => e.text)).toEqual(['甲', '乙', '甲（改）'])
        expect((await s.teamMemory.entriesSince('team', one.seq, 1)).map(e => e.text)).toEqual(['乙'])
        expect((await s.teamMemory.latestEntry('team', one.key))?.text).toBe('甲（改）')
        expect(await s.teamMemory.latestEntry('team', 'TM-999')).toBeUndefined()
        expect(await s.teamMemory.latestEntry('role:dev', one.key)).toBeUndefined() // space 隔离
        await s.teamMemory.appendEntry(entry({ op: 'remove', key: two.key, text: '' }))
        expect((await s.teamMemory.latestEntry('team', two.key))?.op).toBe('remove')
        expect(await s.teamMemory.entriesSince('nope', 0, 10)).toEqual([])
      })
    )

    it(
      '事务：设备请求、团队记忆提议和条目也跟着回滚；条目编号不会因为回滚重复',
      withStore(async s => {
        const ghostProposal = proposal()
        await expect(
          s.transaction(async tx => {
            await tx.devices.insert(device('d7'))
            await tx.teamMemory.insertProposal(ghostProposal)
            await tx.teamMemory.appendEntry({ space: 'team', op: 'add', key: null, topic: 't', text: 'x', by: 'person:a', approvedBy: 'person:a', proposalId: ghostProposal.id, via: 'bot-a', at: at(0) })
            throw new Error('回滚')
          })
        ).rejects.toThrow('回滚')
        expect(await s.devices.getByDeviceCodeHash('dh-d7')).toBeUndefined()
        expect(await s.teamMemory.getProposal(ghostProposal.id)).toBeUndefined()
        expect(await s.teamMemory.maxSeq('team')).toBe(0)
        const kept = await s.transaction(async tx => {
          const p = proposal()
          await tx.teamMemory.insertProposal(p)
          return tx.teamMemory.appendEntry({ space: 'team', op: 'add', key: null, topic: 't', text: 'x', by: 'person:a', approvedBy: 'person:a', proposalId: p.id, via: 'bot-a', at: at(0) })
        })
        expect(await s.teamMemory.latestEntry('team', kept.key)).toBeDefined()
      })
    )

    it(
      'teamMemory.范围：条目和提议的 scope 原样存取（null = 全队）；updateProposal 能改 scope；previousEntry 取这个编号在某个 seq 之前最近的一条',
      withStore(async s => {
        const entry = (over: Record<string, unknown>) => ({ space: 'team', op: 'add' as const, key: null, topic: '规范', text: '甲', by: 'person:lilei', approvedBy: 'person:lilei', proposalId: `TMP-${(pn += 1)}`, via: 'bot-a', at: at(0), ...over })
        const p = proposal({ scope: { repos: ['g/a'], roles: ['dev'] } })
        await s.teamMemory.insertProposal(p)
        expect((await s.teamMemory.getProposal(p.id))?.scope).toEqual({ repos: ['g/a'], roles: ['dev'] })
        await s.teamMemory.updateProposal(p.id, { scope: null })
        expect((await s.teamMemory.getProposal(p.id))?.scope).toBeNull()
        await s.teamMemory.updateProposal(p.id, { scope: { tags: ['web'] } })
        expect((await s.teamMemory.getProposal(p.id))?.scope).toEqual({ tags: ['web'] })

        const one = await s.teamMemory.appendEntry(entry({ scope: { repos: ['g/a'] } }))
        expect(one.scope).toEqual({ repos: ['g/a'] })
        const two = await s.teamMemory.appendEntry(entry({ op: 'replace', key: one.key, text: '甲（改）' })) // 没给 scope = 全队
        expect(two.scope).toBeNull()
        expect((await s.teamMemory.entriesSince('team', 0, 10)).map(e => e.scope)).toEqual([{ repos: ['g/a'] }, null])
        expect((await s.teamMemory.latestEntry('team', one.key))?.scope).toBeNull()
        expect((await s.teamMemory.previousEntry('team', one.key, two.seq))?.scope).toEqual({ repos: ['g/a'] })
        expect(await s.teamMemory.previousEntry('team', one.key, one.seq)).toBeUndefined()
        expect(await s.teamMemory.previousEntry('role:dev', one.key, two.seq)).toBeUndefined()
      })
    )

    it(
      'botRepos：手动加 / 排除，同 bot 同仓库覆盖；按 bot 列、列全部；去掉；回滚的事务里改动不留',
      withStore(async s => {
        const row = (over: Record<string, unknown> = {}) => ({ botId: 'bot-a', repo: 'g/app', mode: 'add' as const, by: 'lilei', at: at(0), ...over })
        await s.botRepos.set(row())
        await s.botRepos.set(row({ repo: 'g/web', mode: 'exclude' }))
        await s.botRepos.set(row({ botId: 'bot-b' }))
        expect((await s.botRepos.list('bot-a')).map(r => [r.repo, r.mode])).toEqual([['g/app', 'add'], ['g/web', 'exclude']])
        expect((await s.botRepos.list()).map(r => r.botId)).toEqual(['bot-a', 'bot-a', 'bot-b'])
        await s.botRepos.set(row({ mode: 'exclude', by: 'wang', at: at(5) })) // 覆盖
        expect((await s.botRepos.list('bot-a'))[0]).toEqual(row({ mode: 'exclude', by: 'wang', at: at(5) }))
        expect(await s.botRepos.remove('bot-a', 'g/app')).toBe(true)
        expect(await s.botRepos.remove('bot-a', 'g/app')).toBe(false)
        await expect(
          s.transaction(async tx => {
            await tx.botRepos.set(row({ botId: 'bot-c' }))
            throw new Error('回滚')
          })
        ).rejects.toThrow('回滚')
        expect(await s.botRepos.list('bot-c')).toEqual([])
      })
    )

    it(
      'health：按 bot 取最近一份上报（没报过 = undefined），和 listHealth 一致，再报一次覆盖',
      withStore(async s => {
        expect(await s.admin.getHealth('a')).toBeUndefined()
        await s.admin.putHealth({ botId: 'a', reportedAt: at(1000), plugin: '0.4.5', dsh: null, dsBot: null, binding: 'bound', wakeups1h: 1, failures1h: 0 })
        expect(await s.admin.getHealth('a')).toMatchObject({ botId: 'a', reportedAt: at(1000), plugin: '0.4.5', binding: 'bound', wakeups1h: 1 })
        await s.admin.putHealth({ botId: 'a', reportedAt: at(2000), plugin: '0.4.5', dsh: null, dsBot: null, binding: 'bound', wakeups1h: 2, failures1h: 0 })
        expect((await s.admin.getHealth('a'))?.reportedAt).toBe(at(2000))
        expect(await s.admin.listHealth()).toEqual([await s.admin.getHealth('a')])
      })
    )

    it(
      'diagnostics：按 bot 只存最近一份（覆盖）、列出、清掉早于某个时间的',
      withStore(async s => {
        const row = (botId: string, reportedAt: string, n: number) => ({ botId, reportedAt, pluginVersion: '1.4.0', kind: 'snapshot' as const, brand: { ok: true }, events: [{ at: reportedAt, ev: 'x', n }], counts: { warn: 0, error: 0, total: 1 } })
        expect(await s.admin.getDiagnostics('a')).toBeUndefined()
        await s.admin.putDiagnostics(row('a', at(1000), 1))
        await s.admin.putDiagnostics(row('b', at(5000), 1))
        await s.admin.putDiagnostics(row('a', at(2000), 2))
        expect(await s.admin.getDiagnostics('a')).toEqual(row('a', at(2000), 2))
        expect((await s.admin.listDiagnostics()).map(r => r.botId).sort()).toEqual(['a', 'b'])
        expect(await s.admin.purgeDiagnostics(at(3000))).toBe(1)
        expect((await s.admin.listDiagnostics()).map(r => r.botId)).toEqual(['b'])
      })
    )

    it(
      'services：增、按令牌哈希查（吊销后查不到）、列出带类型清单、吊销；名字重复 → StoreConflictError',
      withStore(async s => {
        await s.admin.insertService('review-gate', ['review'], 'svc-hash-1', at(0))
        await s.admin.insertService('multi', ['review', 'mr'], 'svc-hash-2', at(1000), ['merge'])
        expect((await s.admin.getServiceByTokenHash('svc-hash-2'))?.roles).toEqual(['merge']) // --roles 单独存；没给 = 等于 types
        expect(await s.admin.getServiceByTokenHash('svc-hash-1')).toEqual({ name: 'review-gate', types: ['review'], roles: ['review'], caps: [], createdAt: at(0), revokedAt: null })
        expect(await s.admin.getServiceByTokenHash('nope')).toBeUndefined()
        await expect(s.admin.insertService('review-gate', ['review'], 'other-hash', at(5))).rejects.toBeInstanceOf(StoreConflictError)
        expect((await s.admin.listServices()).map(x => [x.name, x.types])).toEqual([['review-gate', ['review']], ['multi', ['review', 'mr']]])
        expect(await s.admin.setServiceCaps('review-gate', ['report'])).toBe(true)
        expect((await s.admin.getServiceByTokenHash('svc-hash-1'))?.caps).toEqual(['report'])
        expect(await s.admin.rotateService('review-gate', 'svc-hash-new')).toBe(true)
        expect(await s.admin.getServiceByTokenHash('svc-hash-1')).toBeUndefined()
        expect((await s.admin.getServiceByTokenHash('svc-hash-new'))?.name).toBe('review-gate')
        expect(await s.admin.rotateService('nobody', 'x')).toBe(false)
        await s.admin.setServiceCaps('review-gate', ['report'])
        expect(await s.admin.revokeService('review-gate', at(2000))).toBe(true)
        expect(await s.admin.setServiceCaps('review-gate', [])).toBe(false)
        expect(await s.admin.rotateService('review-gate', 'again')).toBe(false) // 已吊销的不能轮换
        expect(await s.admin.revokeService('review-gate', at(3000))).toBe(false)
        expect(await s.admin.getServiceByTokenHash('svc-hash-1')).toBeUndefined()
        expect((await s.admin.listServices()).find(x => x.name === 'review-gate')?.revokedAt).toBe(at(2000))
      })
    )

    it(
      'roles：迁移带的默认清单（按添加顺序）、增、改、删；key 重复 → StoreConflictError；update / delete 返回有没有这个 key',
      withStore(async s => {
        expect((await s.roles.list()).map(r => r.key)).toEqual(['product', 'ui-design', 'frontend', 'backend', 'qa', 'review', 'assistant', 'lead'])
        expect(await s.roles.get('frontend')).toEqual({ key: 'frontend', label: '前端', description: '写页面和交互代码', step: 'dev' })
        expect(await s.roles.get('nope')).toBeUndefined()
        await s.roles.insert({ key: 'data', label: '数据', description: '', step: null })
        await expect(s.roles.insert({ key: 'data', label: 'x', description: '', step: null })).rejects.toBeInstanceOf(StoreConflictError)
        expect((await s.roles.list()).at(-1)?.key).toBe('data')
        expect(await s.roles.update('data', { label: '数据分析', step: 'dev' })).toBe(true)
        expect(await s.roles.get('data')).toEqual({ key: 'data', label: '数据分析', description: '', step: 'dev' })
        expect(await s.roles.update('data', { step: null })).toBe(true)
        expect((await s.roles.get('data'))?.step).toBeNull()
        expect(await s.roles.update('nope', { label: 'x' })).toBe(false)
        expect(await s.roles.delete('data')).toBe(true)
        expect(await s.roles.delete('data')).toBe(false)
      })
    )

    it(
      'roleRequests：增、查、一个 bot 最多一条待批准、改、按状态列出；bots.setRole / setProfile 只改给出的字段（null = 清空）',
      withStore(async s => {
        await s.bots.insert(bot('a', { displayName: '甲', description: '说明', avatar: 'https://example.com/a.png' }), 'hash-a')
        await s.bots.setProfile('a', { displayName: '乙' })
        expect(await s.bots.get('a')).toMatchObject({ displayName: '乙', description: '说明', avatar: 'https://example.com/a.png' })
        await s.bots.setProfile('a', { description: null, avatar: null })
        expect(await s.bots.get('a')).toMatchObject({ displayName: '乙', description: null, avatar: null })
        await s.bots.setRole('a', 'frontend')
        expect((await s.bots.get('a'))?.role).toBe('frontend')

        const r = { id: 'RR-1', botId: 'a', role: 'backend', reason: '想试试', status: 'pending' as const, createdAt: at(0), decidedBy: null, decidedAt: null, decisionReason: null }
        await s.roleRequests.insert(r)
        expect(await s.roleRequests.get('RR-1')).toEqual(r)
        expect((await s.roleRequests.findPendingByBot('a'))?.id).toBe('RR-1')
        expect(await s.roleRequests.findPendingByBot('b')).toBeUndefined()
        await s.roleRequests.update('RR-1', { role: 'qa', createdAt: at(10) })
        expect(await s.roleRequests.get('RR-1')).toMatchObject({ role: 'qa', createdAt: at(10) })
        await s.roleRequests.update('RR-1', { status: 'approved', decidedBy: 'lilei', decidedAt: at(20), decisionReason: null })
        expect(await s.roleRequests.findPendingByBot('a')).toBeUndefined()
        await s.roleRequests.insert({ ...r, id: 'RR-2', createdAt: at(30) })
        expect((await s.roleRequests.list(['pending'], 10)).map(x => x.id)).toEqual(['RR-2'])
        expect((await s.roleRequests.list(['pending', 'approved'], 10)).map(x => x.id)).toEqual(['RR-1', 'RR-2'])
      })
    )

    it(
      'settings：只存改过的字段；覆盖写；列出全部',
      withStore(async s => {
        expect(await s.settings.get('a')).toBeUndefined()
        await s.settings.put('a', { accept: 'dnd', dndUntil: at(5000), allowlist: ['b'] }, at(0))
        expect(await s.settings.get('a')).toEqual({ accept: 'dnd', dndUntil: at(5000), allowlist: ['b'] })
        await s.settings.put('a', { accept: 'all' }, at(1))
        expect(await s.settings.get('a')).toEqual({ accept: 'all' })
        await s.settings.put('b', { blocked: ['a'] }, at(2))
        expect((await s.settings.all()).map(x => x.botId).sort()).toEqual(['a', 'b'])
      })
    )

    it(
      'messages：recentBySender 按发件人和时间从新到旧；withdrawPendingBySender 只撤回 pending（状态 withdrawn，不再可领取）；listClaimable 可以只要管理员公告和系统消息（勿扰用）',
      withStore(async s => {
        await s.messages.insert(msg({ id: 'M1', sender: 'bot:a', recipient: 'bot:b', createdAt: at(0), body: '一' }))
        await s.messages.insert(msg({ id: 'M2', sender: 'bot:a', recipient: 'bot:c', createdAt: at(1000), body: '二' }))
        await s.messages.insert(msg({ id: 'M3', sender: 'bot:z', recipient: 'bot:b', createdAt: at(2000), body: '三' }))
        await s.messages.insert(msg({ id: 'M4', sender: 'admin:lilei', recipient: 'bot:b', createdAt: at(3000), body: '公告' }))
        await s.messages.insert(msg({ id: 'M5', sender: 'system', recipient: 'bot:b', createdAt: at(4000), body: '系统' }))
        expect((await s.messages.recentBySender('bot:a', at(0), 10)).map(m => m.id)).toEqual(['M2', 'M1'])
        expect((await s.messages.recentBySender('bot:a', at(500), 10)).map(m => m.id)).toEqual(['M2'])
        expect((await s.messages.listClaimable('bot:b', at(10_000), 10)).map(m => m.id)).toEqual(['M1', 'M3', 'M4', 'M5'])
        expect((await s.messages.listClaimable('bot:b', at(10_000), 10, true)).map(m => m.id)).toEqual(['M4', 'M5'])

        await s.messages.update('M1', { status: 'claimed', claimedUntil: at(60_000), attempts: 1 })
        const withdrawn = await s.messages.withdrawPendingBySender('bot:a', '被强制下线')
        expect(withdrawn.map(m => m.id)).toEqual(['M2']) // M1 已被领取，不动
        expect(await s.messages.get('M2')).toMatchObject({ status: 'withdrawn', lastError: '被强制下线', nextRingAt: null })
        expect((await s.messages.get('M1'))?.status).toBe('claimed')
        expect(await s.messages.withdrawPendingBySender('bot:a', '再来一次')).toEqual([])
        expect((await s.messages.listClaimable('bot:c', at(10_000), 10)).map(m => m.id)).toEqual([])
        expect((await s.messages.countByStatus()).withdrawn).toBe(1)
      })
    )

    it(
      'messages：wakeupCounts 按收件 bot 汇总领取次数（attempts），从首次投递时间（没投递过的按创建时间）起算，只算发给 bot 的',
      withStore(async s => {
        await s.messages.insert(msg({ id: 'W1', sender: 'bot:a', recipient: 'bot:b', createdAt: at(1000), body: '一' }))
        await s.messages.insert(msg({ id: 'W2', sender: 'bot:a', recipient: 'bot:b', createdAt: at(2000), body: '二' }))
        await s.messages.insert(msg({ id: 'W3', sender: 'bot:a', recipient: 'bot:c', createdAt: at(3000), body: '三' }))
        await s.messages.insert(msg({ id: 'W4', sender: 'bot:a', recipient: 'person:lilei', createdAt: at(4000), body: '给人' }))
        await s.messages.insert(msg({ id: 'W5', sender: 'bot:a', recipient: 'bot:b', createdAt: at(0), body: '昨天创建、今天才投递' }))
        await s.messages.update('W1', { status: 'claimed', attempts: 2, deliveredAt: at(1500) })
        await s.messages.update('W2', { status: 'acked', attempts: 1, deliveredAt: at(2500) })
        await s.messages.update('W3', { status: 'acked', attempts: 1, deliveredAt: at(3500) })
        await s.messages.update('W4', { status: 'acked', attempts: 1, deliveredAt: at(4500) })
        await s.messages.update('W5', { status: 'acked', attempts: 1, deliveredAt: at(1200) })
        expect([...(await s.messages.wakeupCounts(at(1000))).entries()].sort()).toEqual([['bot:b', 4], ['bot:c', 1]])
        expect([...(await s.messages.wakeupCounts(at(1300))).entries()].sort()).toEqual([['bot:b', 3], ['bot:c', 1]]) // W5 的首次投递在 at(1200)，早于起点
        expect([...(await s.messages.wakeupCounts(at(1000), 'bot:c')).entries()]).toEqual([['bot:c', 1]])
        expect((await s.messages.wakeupCounts(at(9000))).size).toBe(0)
      })
    )
  })
}
