/**
 * 管理接口约定的自动检查（对应 API.md）：同一套检查既跑假接口，也能跑第二段做出来的真接口。
 *
 * 用法（vt 是测试框架的 { describe, it, expect, beforeAll, afterAll }，由调用方传进来：真接口的测试在另一个包里跑，
 * 不能让两个包各 import 一份 vitest）：
 *   describeAdminContract(vt, '名字', async () => ({ base: 'http://127.0.0.1:端口', token: '管理员令牌', adminName: '管理员名字', close: async () => {} }))
 *
 * 要求被测的母体里至少有：一个 bot、一条消息（给「看正文」用）。检查会做紧急停止的「停止 → 恢复」，结束时会恢复；
 * 不会批准 / 拒绝 / 吊销 / 停用任何东西；会给第一个可用的 bot 发一条周知（检查「周知」接口用）。
 */
const GETS = ['overview', 'bots', 'devices', 'memory/proposals', 'memory/team', 'messages', 'handoffs', 'dead-letters', 'breakers', 'audit', 'broadcasts', 'inbox']
const RECIPIENT_STATUSES = ['queued', 'delivered', 'read', 'expired', 'dead', 'skipped']
const isIso = v => typeof v === 'string' && !Number.isNaN(Date.parse(v))
const isNullOr = (v, check) => v === null || check(v)

export function describeAdminContract(vt, name, factory) {
  const { afterAll, beforeAll, describe, expect, it } = vt
  describe(`管理接口约定：${name}`, () => {
    let h
    beforeAll(async () => {
      h = await factory()
    })
    afterAll(async () => {
      await h?.close?.()
    })

    async function call(method, path, { body, token = h.token } = {}) {
      const res = await fetch(`${h.base}/admin/v1/${path}`, {
        method,
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body)
      })
      const text = await res.text()
      let json = null
      try {
        json = JSON.parse(text)
      } catch {
        /* 留给断言去报 */
      }
      return { status: res.status, json, headers: res.headers }
    }
    const ok = async (method, path, body) => {
      const r = await call(method, path, { body })
      expect(r.status, `${method} ${path} → ${JSON.stringify(r.json)}`).toBe(200)
      return r.json
    }
    const expectError = (r, status, code) => {
      expect(r.status, JSON.stringify(r.json)).toBe(status)
      expect(r.json.error).toMatch(/^[a-z][a-z0-9_]*$/)
      expect(typeof r.json.message).toBe('string')
      expect(r.json.message.length).toBeGreaterThan(0)
      if (code) expect(r.json.error).toBe(code)
    }

    describe('鉴权', () => {
      it.each(GETS)('GET %s：没有令牌 / 令牌不对 → 401', async path => {
        expectError(await call('GET', path, { token: null }), 401, 'unauthorized')
        expectError(await call('GET', path, { token: 'not-the-token' }), 401, 'unauthorized')
      })

      it('写操作同样要令牌', async () => {
        expectError(await call('POST', 'kill', { token: null, body: { scope: 'global', on: true, reason: '不该成功' } }), 401, 'unauthorized')
        expectError(await call('POST', 'bots/anything/revoke', { token: 'nope', body: {} }), 401, 'unauthorized')
        const o = await ok('GET', 'overview')
        expect(o.kill.global).toBeNull() // 上面那条没有生效
      })

      it('不存在的接口返回 JSON 错误（404 / 405），不是 HTML', async () => {
        const r = await call('GET', 'no-such-thing')
        expect([404, 405]).toContain(r.status)
        expect(typeof r.json?.error).toBe('string')
      })
    })

    describe('读接口的形状', () => {
      it('overview', async () => {
        const o = await ok('GET', 'overview')
        expect(isIso(o.now)).toBe(true)
        expect(typeof o.admin.name).toBe('string')
        expect(o.admin.name).toBe(h.adminName)
        expect(typeof o.admin.canApproveMemory).toBe('boolean')
        for (const k of ['total', 'active', 'online', 'disabled', 'revoked']) expect(Number.isInteger(o.bots[k]), `bots.${k}`).toBe(true)
        expect(isIso(o.today.since)).toBe(true)
        expect(Number.isInteger(o.today.messages)).toBe(true)
        expect(Number.isInteger(o.today.wakeups)).toBe(true)
        expect(Number.isInteger(o.deadLetters)).toBe(true)
        expect(Number.isInteger(o.breakers)).toBe(true)
        expect(Number.isInteger(o.pending.devices)).toBe(true)
        expect(Number.isInteger(o.pending.proposals)).toBe(true)
        expect(Number.isInteger(o.inbox.unread)).toBe(true)
        expect(o.kill).toMatchObject({ owners: expect.any(Array), bots: expect.any(Array) })
        expect(isNullOr(o.kill.global, g => typeof g.reason === 'string' && typeof g.by === 'string' && isIso(g.at))).toBe(true)
      })

      it('bots：字段齐全；status / lease / paused / health 的取值合规；支持筛选', async () => {
        const { bots } = await ok('GET', 'bots')
        expect(bots.length).toBeGreaterThan(0)
        for (const b of bots) {
          for (const k of ['id', 'owner', 'role', 'trust', 'status']) expect(typeof b[k], `${b.id}.${k}`).toBe('string')
          expect(['active', 'disabled', 'revoked']).toContain(b.status)
          expect(['hosted', 'local', 'external']).toContain(b.trust)
          expect(typeof b.online).toBe('boolean')
          expect(isNullOr(b.lastSeenAt, isIso)).toBe(true)
          expect(isNullOr(b.connectedSince, isIso)).toBe(true)
          if (!b.online) expect(b.connectedSince).toBeNull()
          expect(isIso(b.createdAt)).toBe(true)
          expect(isNullOr(b.expiresAt, isIso)).toBe(true)
          expect(isNullOr(b.lease, l => typeof l.instance === 'string' && isIso(l.expiresAt))).toBe(true)
          expect(isNullOr(b.paused, p => ['global', 'owner', 'bot'].includes(p.scope))).toBe(true)
          expect(isNullOr(b.health, hl => isIso(hl.reportedAt) && ['bound', 'unbound', 'error'].includes(hl.binding))).toBe(true)
          expect(JSON.stringify(b)).not.toMatch(/token_hash|tokenHash|"token"/) // 令牌不出现在名录里
        }
        const first = bots[0]
        const filtered = await ok('GET', `bots?owner=${encodeURIComponent(first.owner)}`)
        expect(filtered.bots.length).toBeGreaterThan(0)
        expect(filtered.bots.every(b => b.owner === first.owner)).toBe(true)
      })

      it('devices / memory/proposals / memory/team', async () => {
        const { devices } = await ok('GET', 'devices?status=all')
        for (const d of devices) {
          expect(typeof d.userCode).toBe('string')
          expect(['pending', 'approved', 'denied', 'expired']).toContain(d.status)
          expect(typeof d.wantBotExists).toBe('boolean')
          expect(JSON.stringify(d)).not.toMatch(/deviceCode|tokenPending/) // 设备码和令牌不出现
        }
        const { proposals } = await ok('GET', 'memory/proposals?status=all')
        for (const p of proposals) {
          expect(['add', 'replace', 'remove']).toContain(p.op)
          expect(['pending', 'applied', 'rejected']).toContain(p.status)
          expect(typeof p.by).toBe('string')
        }
        const team = await ok('GET', 'memory/team')
        expect(Array.isArray(team.current)).toBe(true)
        expect(Array.isArray(team.history)).toBe(true)
        for (const e of team.current) expect(e).toMatchObject({ key: expect.any(String), topic: expect.any(String), text: expect.any(String) })
      })

      it('messages：只有元数据，没有正文；limit 和翻页管用', async () => {
        const page = await ok('GET', 'messages?limit=2')
        expect(page.messages.length).toBeGreaterThan(0)
        expect(page.messages.length).toBeLessThanOrEqual(2)
        for (const m of page.messages) {
          for (const k of ['id', 'sender', 'recipient', 'kind', 'status']) expect(typeof m[k], k).toBe('string')
          expect(Number.isInteger(m.seq)).toBe(true)
          expect(Number.isInteger(m.hop)).toBe(true)
          expect(Number.isInteger(m.attempts)).toBe(true)
          expect(Number.isInteger(m.bodyChars)).toBe(true)
          expect(m).not.toHaveProperty('body')
          expect(m).not.toHaveProperty('refs')
        }
        expect(page.next === null || Number.isInteger(page.next)).toBe(true)
        if (page.next !== null) {
          const more = await ok('GET', `messages?limit=2&before=${page.next}`)
          expect(more.messages.every(m => m.seq < page.next)).toBe(true)
        }
        const byStatus = await ok('GET', `messages?status=${page.messages[0].status}`)
        expect(byStatus.messages.every(m => m.status === page.messages[0].status)).toBe(true)
      })

      it('handoffs / dead-letters / breakers / audit', async () => {
        const { handoffs } = await ok('GET', 'handoffs')
        for (const x of handoffs) expect(x).toMatchObject({ id: expect.any(String), workItem: expect.any(String), state: expect.any(String), history: expect.any(Array) })
        const { deadLetters } = await ok('GET', 'dead-letters')
        for (const m of deadLetters) expect(m).toMatchObject({ id: expect.any(String), sender: expect.any(String), recipient: expect.any(String) })
        expect(deadLetters.every(m => !('body' in m))).toBe(true)
        const { breakers } = await ok('GET', 'breakers')
        for (const b of breakers) expect(b).toMatchObject({ id: expect.any(String), pairKey: expect.any(String), workItem: expect.any(String) })
        const audit = await ok('GET', 'audit?limit=5')
        expect(audit.entries.length).toBeLessThanOrEqual(5)
        for (const e of audit.entries) expect(e).toMatchObject({ at: expect.any(String), kind: expect.any(String) })
        expect(Array.isArray(audit.kinds)).toBe(true)
      })
    })

    describe('看消息正文', () => {
      it('没有理由 → 400；有理由才给正文，并写审计 admin.body.viewed（带管理员和理由，不带正文）', async () => {
        const { messages } = await ok('GET', 'messages?limit=1')
        const id = messages[0].id
        expectError(await call('POST', `messages/${encodeURIComponent(id)}/body`, { body: {} }), 400, 'bad_request')
        expectError(await call('POST', `messages/${encodeURIComponent(id)}/body`, { body: { reason: ' ' } }), 400, 'bad_request')
        expectError(await call('POST', 'messages/no-such-message/body', { body: { reason: '检查' } }), 404, 'not_found')

        const reason = `契约检查 ${Date.now()}`
        const r = await ok('POST', `messages/${encodeURIComponent(id)}/body`, { reason })
        expect(r.id).toBe(id)
        expect(typeof r.body).toBe('string')
        const { entries } = await ok('GET', 'audit?kind=admin.body.viewed&limit=20')
        const entry = entries.find(e => e.reason === reason)
        expect(entry, '审计里有这次查看').toBeTruthy()
        expect(entry.admin).toBe(h.adminName)
        if (r.body.length >= 4) expect(JSON.stringify(entry)).not.toContain(r.body)
      })
    })

    describe('bot 操作：不存在的 bot', () => {
      it.each(['disable', 'enable', 'revoke', 'lease/release'])('%s → 404', async action => {
        expectError(await call('POST', `bots/no-such-bot/${action}`, { body: {} }), 404, 'not_found')
      })
    })

    describe('产物、bot 详情、对话（方案 16.5）', () => {
      it('artifacts：形状齐全，没有正文；有产物时详情和看正文（要理由、写审计）管用', async () => {
        const { artifacts } = await ok('GET', 'artifacts')
        for (const a of artifacts) {
          for (const k of ['ref', 'project', 'workItem', 'type', 'status', 'format']) expect(typeof a[k], k).toBe('string')
          expect(Number.isInteger(a.version)).toBe(true)
          expect(['draft', 'confirmed', 'superseded']).toContain(a.status)
          expect(a.author).toMatchObject({ kind: expect.stringMatching(/^(bot|person)$/), id: expect.any(String) })
          expect(isIso(a.createdAt)).toBe(true)
          expect(a).not.toHaveProperty('content')
        }
        expect((await call('GET', 'artifacts/NOPE-1/design/1')).status).toBe(404)
        expect((await call('GET', 'artifacts/NOPE-1/nope/1')).status).toBe(400)
        if (artifacts.length === 0) return
        const a = artifacts[0]
        const path = `artifacts/${encodeURIComponent(a.workItem)}/${a.type}/${a.version}`
        const d = await ok('GET', path)
        expect(d.artifact.ref).toBe(a.ref)
        expect(d.versions.length).toBeGreaterThan(0)
        expect(Array.isArray(d.events)).toBe(true)
        expect(JSON.stringify(d)).not.toContain('"content"')
        expectError(await call('POST', `${path}/content`, { body: {} }), 400, 'bad_request')
        const reason = `契约检查 ${Date.now()}`
        const c = await ok('POST', `${path}/content`, { reason })
        expect(typeof c.content).toBe('string')
        const { entries } = await ok('GET', 'audit?kind=admin.artifact.viewed&limit=20')
        const e = entries.find(x => x.reason === reason)
        expect(e?.admin).toBe(h.adminName)
        if (c.content.length >= 4) expect(JSON.stringify(e)).not.toContain(c.content)
      })

      it('bots/:id：令牌、上线历史（会话、每天活跃时长）、统计；不存在 404', async () => {
        const { bots } = await ok('GET', 'bots')
        const d = await ok('GET', `bots/${encodeURIComponent(bots[0].id)}`)
        expect(d.bot.id).toBe(bots[0].id)
        expect(d.token).toMatchObject({ status: expect.any(String) })
        expect(typeof d.presence.online).toBe('boolean')
        expect(Array.isArray(d.presence.sessions)).toBe(true)
        expect(d.presence.daily).toHaveLength(14)
        for (const x of d.presence.daily) expect(x).toMatchObject({ date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), activeSeconds: expect.any(Number) })
        for (const s of d.presence.sessions) expect(s).toMatchObject({ instance: expect.any(String), from: expect.any(String), seconds: expect.any(Number) })
        expect(d.stats).toMatchObject({ sent: expect.any(Number), received: expect.any(Number), dead: expect.any(Number) })
        expectError(await call('GET', 'bots/no-such-bot'), 404, 'not_found')
        expectError(await call('GET', 'bots/no-such-bot/activity'), 404, 'not_found')
      })

      it('bots/:id/activity：从新到旧，没有正文，能翻页和筛选', async () => {
        const { bots } = await ok('GET', 'bots')
        const a = await ok('GET', `bots/${encodeURIComponent(bots[0].id)}/activity?limit=2`)
        expect(a.events.length).toBeLessThanOrEqual(2)
        for (const e of a.events) expect(e).toMatchObject({ at: expect.any(String), type: expect.any(String), summary: expect.any(String) })
        const times = a.events.map(e => e.at)
        expect([...times].sort().reverse()).toEqual(times)
        expect(a.next === null || typeof a.next === 'string').toBe(true)
        if (a.next) {
          const more = await ok('GET', `bots/${encodeURIComponent(bots[0].id)}/activity?limit=2&before=${encodeURIComponent(a.next)}`)
          expect(more.events.every(e => e.at < a.next)).toBe(true)
        }
        const msgs = await ok('GET', `bots/${encodeURIComponent(bots[0].id)}/activity?type=message`)
        expect(msgs.events.every(e => e.type.startsWith('message.'))).toBe(true)
      })

      it('conversations：按工作项 / 按两个 bot；对话详情有序、没有正文', async () => {
        for (const group of ['workItem', 'pair']) {
          const { conversations } = await ok('GET', `conversations?group=${group}`)
          for (const c of conversations) expect(c).toMatchObject({ id: expect.stringMatching(group === 'pair' ? /^p~/ : /^w~/), group, bots: expect.any(Array), messageCount: expect.any(Number), firstAt: expect.any(String), lastAt: expect.any(String) })
          if (conversations.length === 0) continue
          const t = await ok('GET', `conversations/${encodeURIComponent(conversations[0].id)}`)
          expect(t.conversation.id).toBe(conversations[0].id)
          expect(t.messages.length).toBe(conversations[0].messageCount)
          const seqs = t.messages.map(m => m.seq)
          expect([...seqs].sort((x, y) => x - y)).toEqual(seqs)
          for (const m of t.messages) {
            expect(m).not.toHaveProperty('body')
            expect(typeof m.bodyChars).toBe('number')
          }
        }
        expectError(await call('GET', 'conversations/w~NO-SUCH-WORK-ITEM'), 404, 'not_found')
      })
    })

    describe('周知（管理员广播）', () => {
      it('参数不合规 → 400，不会发出', async () => {
        const before = (await ok('GET', 'broadcasts')).broadcasts.length
        const { bots } = await ok('GET', 'bots')
        const id = bots.find(b => b.status === 'active').id
        for (const bad of [
          { body: '', target: { all: true } },
          { body: 'x'.repeat(1001), target: { all: true } },
          { body: '好', target: { all: true, roles: ['dev'] } },
          { body: '好', target: { roles: [] } },
          { body: '好', target: { roles: ['no-such-role'] } },
          { body: '好', target: { bots: ['no-such-bot'] } },
          { body: '好', target: { bots: [id] }, priority: 'urgent' },
          { body: '好', target: { bots: [id] }, requireAck: 'yes' },
          { body: '好' }
        ]) expectError(await call('POST', 'broadcasts', { body: bad }), 400, 'bad_request')
        expect((await ok('GET', 'broadcasts')).broadcasts.length).toBe(before)
        expectError(await call('GET', 'broadcasts/BC-no-such'), 404, 'not_found')
        expectError(await call('POST', 'broadcasts/BC-no-such/resend', { body: {} }), 404, 'not_found')
      })

      it('预览 → 发给某个 bot → 列表、详情、统计一致；重发不报错；写审计并记下管理员', async () => {
        const { bots } = await ok('GET', 'bots')
        const target = bots.find(b => b.status === 'active')
        const pv = await ok('POST', 'broadcasts/preview', { target: { bots: [target.id] } })
        expect(pv).toMatchObject({ count: 1, willSkip: expect.any(Number), recipients: [expect.objectContaining({ id: target.id })] })

        const text = `契约检查 ${Date.now()} ${'长'.repeat(200)}`
        const sent = await ok('POST', 'broadcasts', { title: '契约检查', body: text, target: { bots: [target.id] }, requireAck: true, priority: 'important' })
        expect(sent).toMatchObject({ broadcastId: expect.any(String), recipients: 1, queued: expect.any(Number), skipped: expect.any(Number) })

        const { broadcasts } = await ok('GET', 'broadcasts')
        const row = broadcasts.find(b => b.id === sent.broadcastId)
        expect(row).toMatchObject({ title: '契约检查', priority: 'important', requireAck: true, target: { bots: [target.id] }, createdBy: h.adminName, stats: { recipients: 1 } })
        expect(isIso(row.createdAt)).toBe(true)

        const d = await ok('GET', `broadcasts/${encodeURIComponent(sent.broadcastId)}`)
        expect(d.broadcast).toMatchObject({ id: sent.broadcastId, body: text })
        expect(d.recipients).toHaveLength(1)
        expect(d.recipients[0]).toMatchObject({ botId: target.id, status: expect.stringMatching(new RegExp(`^(${RECIPIENT_STATUSES.join('|')})$`)), attempts: expect.any(Number) })
        expect(isNullOr(d.recipients[0].deliveredAt, isIso)).toBe(true)
        expect(isNullOr(d.recipients[0].ackedAt, isIso)).toBe(true)
        const s = d.stats
        expect(s.recipients).toBe(1)
        expect(s.delivered + s.undelivered).toBe(s.recipients)
        expect(s.read).toBeLessThanOrEqual(s.delivered)
        expect(JSON.stringify(row)).not.toContain(text) // 列表里没有整段正文（只有前 80 字的预览）
        expect([...row.preview].length).toBeLessThanOrEqual(80)

        const r = await ok('POST', `broadcasts/${encodeURIComponent(sent.broadcastId)}/resend`, {})
        expect(r).toMatchObject({ ok: true, resent: expect.any(Number), stillPaused: expect.any(Number) })
        const { entries } = await ok('GET', 'audit?kind=admin.broadcast.send&limit=20')
        const e = entries.find(x => x.broadcastId === sent.broadcastId)
        expect(e?.admin).toBe(h.adminName)
        expect(JSON.stringify(e)).not.toContain(text) // 审计里不带正文
      })
    })

    describe('管理员收件箱', () => {
      it('inbox：形状齐全，能按人和未读筛选；参数不合规 → 400', async () => {
        const d = await ok('GET', 'inbox')
        expect(Number.isInteger(d.unread)).toBe(true)
        expect(Array.isArray(d.people)).toBe(true)
        for (const p of d.people) expect(p).toMatchObject({ person: expect.any(String), unread: expect.any(Number), total: expect.any(Number) })
        for (const m of d.messages) {
          expect(m).toMatchObject({ id: expect.any(String), person: expect.any(String), from: expect.any(String), kind: expect.any(String), body: expect.any(String), read: expect.any(Boolean) })
          expect(isIso(m.createdAt)).toBe(true)
          expect(isNullOr(m.readAt, isIso)).toBe(true)
        }
        if (d.messages.length) {
          const person = d.messages[0].person
          const only = await ok('GET', `inbox?person=${encodeURIComponent(person)}&unread=1`)
          expect(only.messages.every(m => m.person === person && m.read === false)).toBe(true)
        }
        expect((await ok('GET', 'inbox?person=no-such-person')).messages).toEqual([])
        expectError(await call('POST', 'inbox/read', { body: {} }), 400, 'bad_request')
        expectError(await call('POST', 'inbox/read', { body: { ids: [] } }), 400, 'bad_request')
        expectError(await call('POST', 'inbox/read', { token: null, body: { ids: ['x'] } }), 401, 'unauthorized')
      })
    })

    describe('紧急停止', () => {
      it('参数不合规 → 400 / 404，不改变状态', async () => {
        expectError(await call('POST', 'kill', { body: { scope: 'nope', on: true, reason: '测试' } }), 400, 'bad_request')
        expectError(await call('POST', 'kill', { body: { scope: 'global', on: 'yes', reason: '测试' } }), 400, 'bad_request')
        expectError(await call('POST', 'kill', { body: { scope: 'global', on: true } }), 400, 'bad_request')
        expectError(await call('POST', 'kill', { body: { scope: 'bot', on: true, reason: '测试' } }), 400, 'bad_request')
        expectError(await call('POST', 'kill', { body: { scope: 'bot', target: 'no-such-bot', on: true, reason: '测试' } }), 404, 'not_found')
        const o = await ok('GET', 'overview')
        expect(o.kill.global).toBeNull()
        expect(o.kill.bots).toEqual([])
      })

      it('全局：停止 → 总览和名录都看得到；恢复 → 复原；两次都写审计并记下管理员', async () => {
        const on = await ok('POST', 'kill', { scope: 'global', on: true, reason: '契约检查：停' })
        expect(on.kill.global).toMatchObject({ reason: '契约检查：停', by: h.adminName })
        try {
          const o = await ok('GET', 'overview')
          expect(o.kill.global).toBeTruthy()
          const { bots } = await ok('GET', 'bots')
          for (const b of bots.filter(x => x.status !== 'revoked')) expect(b.paused?.scope, b.id).toBe('global')
          // 全局停止不停管理接口：上面这些读都成功了
        } finally {
          const off = await ok('POST', 'kill', { scope: 'global', on: false, reason: '契约检查：恢复' })
          expect(off.kill.global).toBeNull()
        }
        const o = await ok('GET', 'overview')
        expect(o.kill.global).toBeNull()
        const { entries } = await ok('GET', 'audit?kind=admin.kill&limit=10')
        expect(entries.some(e => e.scope === 'global' && e.on === true && e.admin === h.adminName)).toBe(true)
        expect(entries.some(e => e.scope === 'global' && e.on === false && e.admin === h.adminName)).toBe(true)
      })

      it('按 bot、按人：只影响对应的 bot；恢复后复原', async () => {
        const { bots } = await ok('GET', 'bots')
        const live = bots.filter(b => b.status === 'active')
        expect(live.length).toBeGreaterThan(0)
        const target = live[0]
        const sameOwner = bots.filter(b => b.owner === target.owner && b.status !== 'revoked')

        await ok('POST', 'kill', { scope: 'bot', target: target.id, on: true, reason: '契约检查' })
        try {
          const after = (await ok('GET', 'bots')).bots
          expect(after.find(b => b.id === target.id).paused?.scope).toBe('bot')
          for (const b of after.filter(x => x.id !== target.id)) expect(b.paused, b.id).toBeNull()
        } finally {
          await ok('POST', 'kill', { scope: 'bot', target: target.id, on: false, reason: '契约检查：恢复' })
        }

        await ok('POST', 'kill', { scope: 'owner', target: target.owner, on: true, reason: '契约检查' })
        try {
          const after = (await ok('GET', 'bots')).bots
          for (const b of sameOwner) expect(after.find(x => x.id === b.id).paused?.scope, b.id).toBe('owner')
          for (const b of after.filter(x => x.owner !== target.owner)) expect(b.paused, b.id).toBeNull()
        } finally {
          await ok('POST', 'kill', { scope: 'owner', target: target.owner, on: false, reason: '契约检查：恢复' })
        }
        const o = await ok('GET', 'overview')
        expect(o.kill).toMatchObject({ global: null, owners: [], bots: [] })
      })
    })
  })
}
