/**
 * 管理接口约定的自动检查（对应 API.md）：同一套检查既跑假接口，也能跑第二段做出来的真接口。
 *
 * 用法（vt 是测试框架的 { describe, it, expect, beforeAll, afterAll }，由调用方传进来：真接口的测试在另一个包里跑，
 * 不能让两个包各 import 一份 vitest）：
 *   describeAdminContract(vt, '名字', async () => ({ base: 'http://127.0.0.1:端口', token: '管理员令牌', adminName: '管理员名字', close: async () => {} }))
 *
 * 要求被测的母舰里至少有：一个 bot、一条消息（给「看正文」用）。检查会做紧急停止的「停止 → 恢复」，结束时会恢复；
 * 不会批准 / 拒绝 / 吊销 / 停用任何东西；会给第一个可用的 bot 发一条周知（检查「周知」接口用）。
 */
const GETS = ['overview', 'bots', 'devices', 'memory/proposals', 'memory/team', 'messages', 'handoffs', 'dead-letters', 'breakers', 'audit', 'broadcasts', 'inbox', 'roles', 'role-requests', 'settings/limits', 'settings/branding', 'settings/new-bot', 'settings/viewing', 'settings/diagnostics', 'diagnostics', 'settings/wake', 'settings/prompt-log', 'prompts', 'prompts/sessions', 'prompts/segments', 'prompts/summaries', 'people', 'invites', 'delivery-cards']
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
        expect(Number.isInteger(o.pending.roleRequests)).toBe(true)
        expect(Number.isInteger(o.inbox.unread)).toBe(true)
        expect(o.kill).toMatchObject({ owners: expect.any(Array), bots: expect.any(Array) })
        expect(isNullOr(o.kill.global, g => typeof g.reason === 'string' && typeof g.by === 'string' && isIso(g.at))).toBe(true)
      })

      it('bots：字段齐全；status / lease / paused / health 的取值合规；支持筛选', async () => {
        const { bots } = await ok('GET', 'bots')
        expect(bots.length).toBeGreaterThan(0)
        for (const b of bots) {
          for (const k of ['id', 'owner', 'role', 'roleLabel', 'trust', 'status']) expect(typeof b[k], `${b.id}.${k}`).toBe('string')
          expect(isNullOr(b.avatar, v => typeof v === 'string'), `${b.id}.avatar`).toBe(true)
          expect(isNullOr(b.paused, p => typeof p.by === 'string' && typeof p.reason === 'string')).toBe(true)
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
          for (const k of ['devices', 'roleRequests', 'proposals']) expect(Number.isInteger(b.pending?.[k]) && b.pending[k] >= 0, `${b.id}.pending.${k}`).toBe(true)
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
          expect(isNullOr(d.avatar, v => typeof v === 'string')).toBe(true)
          expect(isNullOr(d.role, v => typeof v === 'string')).toBe(true)
          expect(JSON.stringify(d)).not.toMatch(/deviceCode|tokenPending/) // 设备码和令牌不出现
          // 加入申请（mode: apply）：申请人、电脑名、来自哪个群邀请、拒绝理由、批准时的预填
          expect(['cli', 'apply']).toContain(d.mode)
          for (const k of ['applicantName', 'machine', 'inviteId', 'inviteNote', 'denyReason', 'defaultRole']) expect(isNullOr(d[k], v => typeof v === 'string'), `${d.userCode}.${k}`).toBe(true)
          if (d.mode === 'apply') expect(typeof d.applicantName).toBe('string')
          if (d.suggested !== null) {
            expect(d.mode).toBe('apply')
            expect(d.status).toBe('pending')
            for (const k of ['owner', 'ownerName', 'botId']) expect(typeof d.suggested[k], k).toBe('string')
            expect(isNullOr(d.suggested.role, v => typeof v === 'string')).toBe(true)
            expect(Array.isArray(d.suggested.sameNameOwners)).toBe(true)
          }
        }
        const { proposals } = await ok('GET', 'memory/proposals?status=all')
        for (const p of proposals) {
          expect(['add', 'replace', 'remove']).toContain(p.op)
          expect(['pending', 'applied', 'rejected']).toContain(p.status)
          expect(typeof p.by).toBe('string')
          expect(isNullOr(p.scope, v => typeof v === 'object' && !Array.isArray(v))).toBe(true) // 适用范围：null = 全队，否则 { repos?, tags?, roles? }
        }
        const team = await ok('GET', 'memory/team')
        expect(Array.isArray(team.current)).toBe(true)
        expect(Array.isArray(team.history)).toBe(true)
        for (const e of team.current) {
          expect(e).toMatchObject({ key: expect.any(String), topic: expect.any(String), text: expect.any(String) })
          expect(isNullOr(e.scope, v => typeof v === 'object' && !Array.isArray(v))).toBe(true)
        }
        for (const e of team.history) expect(isNullOr(e.scope, v => typeof v === 'object' && !Array.isArray(v))).toBe(true)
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

    describe('设置：限流与熔断', () => {
      it('GET：8 项，每项有当前值、默认值、是否改过、范围；PATCH 改了马上能读到并写审计，null / reset 恢复默认；不合法整批拒绝', async () => {
        const read = async () => (await ok('GET', 'settings/limits')).settings
        const list = await read()
        expect(list.map(x => x.key)).toEqual(['breaker.windowMinutes', 'breaker.maxMessages', 'rate.perMinute', 'rate.perDay', 'quarantine.repeatCount', 'quarantine.repeatWindowMinutes', 'quarantine.fanoutCount', 'quarantine.fanoutWindowSeconds'])
        for (const x of list) {
          expect(['breaker', 'rate', 'quarantine']).toContain(x.group)
          for (const k of ['value', 'default', 'min', 'max']) expect(Number.isInteger(x[k]), `${x.key}.${k}`).toBe(true)
          expect(typeof x.overridden).toBe('boolean')
          expect(typeof x.label).toBe('string')
          expect(typeof x.unit).toBe('string')
          expect(x.value).toBeGreaterThanOrEqual(x.min)
          expect(x.value).toBeLessThanOrEqual(x.max)
        }
        // 不合法的值整批拒绝，什么都不改
        const key = 'breaker.maxMessages'
        const was = list.find(x => x.key === key)
        for (const values of [{ [key]: 'x' }, { [key]: 1.5 }, { [key]: was.max + 1 }, { 'nope.x': 1 }, {}, null]) expectError(await call('PATCH', 'settings/limits', { body: { values } }), 400, 'bad_request')
        expectError(await call('PATCH', 'settings/limits', { body: { values: { [key]: 5 }, reason: 'x'.repeat(301) } }), 400, 'bad_request')
        expectError(await call('POST', 'settings/limits/reset', { body: { keys: ['nope'] } }), 400, 'bad_request')
        expectError(await call('PATCH', 'settings/limits', { token: null, body: { values: { [key]: 5 } } }), 401, 'unauthorized')
        expect((await read()).find(x => x.key === key).value).toBe(was.value)
        // 改一下，读回来，写审计，再改回去（不留痕迹在设置里；审计里会有两条）
        const target = was.value === was.max ? was.value - 1 : was.value + 1
        const reason = `契约检查 ${Date.now()}`
        const r = await ok('PATCH', 'settings/limits', { values: { [key]: target }, reason })
        expect(r.ok).toBe(true)
        expect(r.changed).toEqual([key])
        const after = r.settings.find(x => x.key === key)
        expect(after.value).toBe(target)
        expect(after.overridden).toBe(target !== was.default)
        expect(r.updatedBy).toBe(h.adminName)
        expect(isIso(r.updatedAt)).toBe(true)
        expect((await read()).find(x => x.key === key).value).toBe(target)
        const { entries } = await ok('GET', 'audit?kind=admin.settings.updated&limit=20')
        const e = entries.find(x => x.reason === reason)
        expect(e).toMatchObject({ admin: h.adminName, section: 'limits', before: { [key]: was.value }, after: { [key]: target } })
        const back = await ok('PATCH', 'settings/limits', { values: { [key]: was.overridden ? was.value : null } })
        expect(back.settings.find(x => x.key === key)).toMatchObject({ value: was.value, overridden: was.overridden })
        // 全部恢复默认只在本来就没有改过的服务上做（不动别人的设置）
        if (!(await read()).some(x => x.overridden)) {
          const none = await ok('POST', 'settings/limits/reset', {})
          expect(none.changed).toEqual([])
        }
      })
    })

    describe('设置：新 bot 默认值', () => {
      it('GET：一项 directory（选项、当前值、默认值、是否改过）；PATCH 改了马上读得到并写审计，null / reset 恢复默认；不合法拒绝', async () => {
        const read = async () => (await ok('GET', 'settings/new-bot')).settings[0]
        const was = await read()
        expect(was.key).toBe('directory')
        expect(was.options.map(o => o.value)).toEqual(['team', 'role', 'hidden'])
        for (const o of was.options) expect(typeof o.label).toBe('string')
        expect(was.options.map(o => o.value)).toContain(was.value)
        expect(was.options.map(o => o.value)).toContain(was.default)
        expect(typeof was.overridden).toBe('boolean')
        expect(typeof (await ok('GET', 'settings/new-bot')).note).toBe('string')
        for (const values of [{ directory: 'everyone' }, { directory: 5 }, { nope: 'role' }, {}, null]) expectError(await call('PATCH', 'settings/new-bot', { body: { values } }), 400, 'bad_request')
        expectError(await call('PATCH', 'settings/new-bot', { body: { values: { directory: 'role' }, reason: 'x'.repeat(301) } }), 400, 'bad_request')
        expectError(await call('PATCH', 'settings/new-bot', { token: null, body: { values: { directory: 'role' } } }), 401, 'unauthorized')
        expectError(await call('POST', 'settings/new-bot/reset', { token: null, body: {} }), 401, 'unauthorized')
        expect((await read()).value).toBe(was.value)
        // 改一下，读回来，写审计，再改回去（改的只是「以后新注册的 bot」的默认值，不动已有的 bot）
        const target = was.options.map(o => o.value).find(v => v !== was.value)
        const reason = `契约检查 ${Date.now()}`
        const r = await ok('PATCH', 'settings/new-bot', { values: { directory: target }, reason })
        expect(r.ok).toBe(true)
        expect(r.changed).toEqual(['directory'])
        expect(r.settings[0].value).toBe(target)
        expect((await read()).value).toBe(target)
        const { entries } = await ok('GET', 'audit?kind=admin.settings.updated&limit=20')
        expect(entries.find(x => x.reason === reason)).toMatchObject({ admin: h.adminName, section: 'new-bot', before: { directory: was.value }, after: { directory: target } })
        const back = await ok('PATCH', 'settings/new-bot', { values: { directory: was.overridden ? was.value : null } })
        expect(back.settings[0]).toMatchObject({ value: was.value, overridden: was.overridden })
      })
    })

    describe('设置：查看正文要不要填理由（测试期开关）', () => {
      it('GET：一项 reasonOptional（布尔，带默认值和是否改过）；PATCH 改了马上读得到并写审计、overview 里也有；打开后看正文不填理由也行，审计记「免理由（测试期）」；不合法拒绝', async () => {
        const read = async () => (await ok('GET', 'settings/viewing')).settings[0]
        const was = await read()
        expect(was).toMatchObject({ key: 'reasonOptional' })
        expect(typeof was.value).toBe('boolean')
        expect(typeof was.default).toBe('boolean')
        expect(typeof was.overridden).toBe('boolean')
        expect(typeof (await ok('GET', 'settings/viewing')).note).toBe('string')
        for (const values of [{ reasonOptional: 'yes' }, { reasonOptional: 1 }, { nope: true }, {}, null]) expectError(await call('PATCH', 'settings/viewing', { body: { values } }), 400, 'bad_request')
        expectError(await call('PATCH', 'settings/viewing', { body: { values: { reasonOptional: true }, reason: 'x'.repeat(301) } }), 400, 'bad_request')
        expectError(await call('PATCH', 'settings/viewing', { token: null, body: { values: { reasonOptional: true } } }), 401, 'unauthorized')
        expectError(await call('POST', 'settings/viewing/reset', { token: null, body: {} }), 401, 'unauthorized')
        const reason = `契约检查 ${Date.now()}`
        try {
          const on = await ok('PATCH', 'settings/viewing', { values: { reasonOptional: true }, reason })
          expect(on.ok).toBe(true)
          expect(on.settings[0].value).toBe(true)
          expect((await ok('GET', 'overview')).viewing).toEqual({ reasonOptional: true })
          const { entries } = await ok('GET', 'audit?kind=admin.settings.updated&limit=20')
          if (!was.value) expect(entries.find(x => x.reason === reason)).toMatchObject({ admin: h.adminName, section: 'viewing', before: { reasonOptional: false }, after: { reasonOptional: true } })
          const { messages } = await ok('GET', 'messages?limit=1')
          const id = messages[0].id
          const free = await ok('POST', `messages/${encodeURIComponent(id)}/body`, {})
          expect(typeof free.body).toBe('string')
          const viewed = (await ok('GET', 'audit?kind=admin.body.viewed&limit=5')).entries
          expect(viewed[0]).toMatchObject({ admin: h.adminName, messageId: id, reason: '免理由（测试期）', reasonFree: true })
          expect(JSON.stringify(viewed[0])).not.toContain(free.body)
          expectError(await call('POST', `messages/${encodeURIComponent(id)}/body`, { body: { reason: 'x'.repeat(301) } }), 400, 'bad_request')
        } finally {
          const back = await ok('PATCH', 'settings/viewing', { values: { reasonOptional: was.overridden ? was.value : null } })
          expect(back.settings[0]).toMatchObject({ value: was.value, overridden: was.overridden })
        }
      })
    })

    describe('插件诊断（1.4.0）：成员插件上传的运行日志，只有管理员看得到', () => {
      it('列表（不带事件）、单个 bot 详情（report 是 null 或带事件）、全局开关（关了不能拉取）、拉取日志（给插件响门铃）；没令牌 401、未知 bot 404', async () => {
        const list = await ok('GET', 'diagnostics')
        expect(typeof list.enabled).toBe('boolean')
        expect(Number.isInteger(list.retentionDays)).toBe(true)
        expect(Array.isArray(list.bots)).toBe(true)
        for (const r of list.bots) {
          expect(r).toMatchObject({ botId: expect.any(String), kind: expect.stringMatching(/^(snapshot|tail)$/), brand: { ok: expect.any(Boolean) }, counts: { warn: expect.any(Number), error: expect.any(Number), total: expect.any(Number) } })
          expect(isIso(r.reportedAt)).toBe(true)
          expect(r.events).toBeUndefined()
        }
        const botId = (await ok('GET', 'bots')).bots[0].id
        const detail = await ok('GET', `bots/${encodeURIComponent(botId)}/diagnostics`)
        expect(detail).toMatchObject({ enabled: expect.any(Boolean), botId })
        expect(isNullOr(detail.report, r => Array.isArray(r.events))).toBe(true)
        expectError(await call('GET', 'bots/no-such-bot/diagnostics'), 404, 'not_found')
        expectError(await call('POST', 'bots/no-such-bot/diagnostics/pull', { body: {} }), 404, 'not_found')
        for (const [m, p] of [['GET', 'diagnostics'], ['GET', `bots/${botId}/diagnostics`], ['POST', `bots/${botId}/diagnostics/pull`], ['GET', 'settings/diagnostics']]) expectError(await call(m, p, { token: null, ...(m === 'POST' ? { body: {} } : {}) }), 401, 'unauthorized')
        const was = (await ok('GET', 'settings/diagnostics')).settings[0]
        expect(was).toMatchObject({ key: 'enabled', default: true })
        for (const values of [{ enabled: 'no' }, { nope: true }, {}, null]) expectError(await call('PATCH', 'settings/diagnostics', { body: { values } }), 400, 'bad_request')
        try {
          expect((await ok('PATCH', 'settings/diagnostics', { values: { enabled: false } })).settings[0]).toMatchObject({ value: false, overridden: true })
          expect((await ok('GET', 'diagnostics')).enabled).toBe(false)
          expectError(await call('POST', `bots/${encodeURIComponent(botId)}/diagnostics/pull`, { body: {} }), 409, 'diagnostics_disabled')
          expect((await ok('POST', 'settings/diagnostics/reset', {})).settings[0]).toMatchObject({ value: true, overridden: false })
          const pulled = await ok('POST', `bots/${encodeURIComponent(botId)}/diagnostics/pull`, {})
          expect(pulled).toMatchObject({ ok: true, delivered: expect.any(Boolean) })
        } finally {
          await ok('PATCH', 'settings/diagnostics', { values: { enabled: was.overridden ? was.value : null } })
        }
      })
    })

    describe('设置：每天唤醒上限和自动接单', () => {
      it('GET settings/wake：一项 dailyDefault（整数、默认 30、范围 1～10000）；PATCH 改了马上读得到并写审计，null / reset 恢复默认；不合法拒绝', async () => {
        const read = async () => (await ok('GET', 'settings/wake')).settings[0]
        const was = await read()
        expect(was).toMatchObject({ key: 'dailyDefault', default: 30, min: 1, max: 10000 })
        expect(Number.isInteger(was.value)).toBe(true)
        expect(typeof was.overridden).toBe('boolean')
        expect(typeof (await ok('GET', 'settings/wake')).note).toBe('string')
        for (const values of [{ dailyDefault: 0 }, { dailyDefault: 10001 }, { dailyDefault: 2.5 }, { dailyDefault: '5' }, { nope: 5 }, {}, null]) expectError(await call('PATCH', 'settings/wake', { body: { values } }), 400, 'bad_request')
        expectError(await call('PATCH', 'settings/wake', { body: { values: { dailyDefault: 5 }, reason: 'x'.repeat(301) } }), 400, 'bad_request')
        expectError(await call('PATCH', 'settings/wake', { token: null, body: { values: { dailyDefault: 5 } } }), 401, 'unauthorized')
        expectError(await call('POST', 'settings/wake/reset', { token: null, body: {} }), 401, 'unauthorized')
        expect((await read()).value).toBe(was.value)
        const target = was.value === 45 ? 46 : 45
        const reason = `契约检查 ${Date.now()}`
        const r = await ok('PATCH', 'settings/wake', { values: { dailyDefault: target }, reason })
        expect(r).toMatchObject({ ok: true, changed: ['dailyDefault'] })
        expect(r.settings[0]).toMatchObject({ value: target, overridden: true })
        const { entries } = await ok('GET', 'audit?kind=admin.settings.updated&limit=20')
        expect(entries.find(x => x.reason === reason)).toMatchObject({ admin: h.adminName, section: 'wake-budget', before: { dailyDefault: was.value }, after: { dailyDefault: target } })
        const back = await ok('POST', 'settings/wake/reset', {})
        expect(back.settings[0]).toMatchObject({ value: 30, overridden: false })
        if (was.value !== 30) await ok('PATCH', 'settings/wake', { values: { dailyDefault: was.value } })
      })

      it('bots[].dispatch 有 pickup / wakeBudget / limit / wakesToday；管理员改 bot 的档位和上限（PATCH bots/:id/settings），不合法拒绝，改了马上读得到', async () => {
        const { bots } = await ok('GET', 'bots')
        const bot = bots[0]
        expect(bot.dispatch).toMatchObject({ pickup: expect.stringMatching(/^(auto|manual)$/), limit: expect.any(Number), wakesToday: expect.any(Number) })
        expect(bot.dispatch.wakeBudget === null || Number.isInteger(bot.dispatch.wakeBudget)).toBe(true)
        const path = `bots/${encodeURIComponent(bot.id)}/settings`
        const was = await ok('GET', path)
        expect(was.pickup).toMatch(/^(auto|manual)$/)
        for (const body of [{ pickup: 'sometimes' }, { wakeBudget: 0 }, { wakeBudget: 10001 }, { wakeBudget: 1.5 }, { wakeBudget: '9' }]) expectError(await call('PATCH', path, { body }), 400, 'bad_request')
        const r = await ok('PATCH', path, { pickup: 'manual', wakeBudget: 9, reason: '契约检查' })
        expect(r.settings).toMatchObject({ pickup: 'manual', wakeBudget: 9 })
        expect((await ok('GET', `bots/${encodeURIComponent(bot.id)}`)).bot.dispatch).toMatchObject({ pickup: 'manual', wakeBudget: 9, limit: 9 })
        const back = await ok('PATCH', path, { pickup: was.pickup, wakeBudget: null })
        expect(back.settings.wakeBudget).toBeUndefined()
        expect((await ok('GET', 'bots')).bots.find(b => b.id === bot.id).dispatch).toMatchObject({ pickup: was.pickup, wakeBudget: null })
      })
    })

    describe('设置：会话日志', () => {
      it('GET：团队总开关 enabled、保留天数 retentionDays、保存 AI 回复 aiReplies（布尔）、AI 回复保留天数 aiRetentionDays（整数）+ summary 说明；不合法的拒绝；改了马上读得到并写审计，再改回去', async () => {
        const read = async () => Object.fromEntries((await ok('GET', 'settings/prompt-log')).settings.map(s => [s.key, s]))
        const was = await read()
        expect(Object.keys(was).sort()).toEqual(['aiReplies', 'aiRetentionDays', 'enabled', 'retentionDays', 'segmentGapMinutes'])
        expect(was.segmentGapMinutes).toMatchObject({ type: 'number', unit: '分钟', min: 5, max: 720, default: 30 })
        expect(Number.isInteger(was.segmentGapMinutes.value)).toBe(true)
        expect(was.aiReplies).toMatchObject({ type: 'boolean', default: true })
        expect(typeof was.aiReplies.value).toBe('boolean')
        expect(was.aiRetentionDays).toMatchObject({ type: 'number', unit: '天', min: 1, max: 3650, default: 30 })
        expect(Number.isInteger(was.aiRetentionDays.value)).toBe(true)
        expect(was.enabled).toMatchObject({ type: 'boolean', default: true })
        expect(typeof was.enabled.value).toBe('boolean')
        expect(was.retentionDays).toMatchObject({ type: 'number', unit: '天', min: 1, max: 3650, default: 90 })
        expect(Number.isInteger(was.retentionDays.value)).toBe(true)
        const meta = await ok('GET', 'settings/prompt-log')
        expect(typeof meta.summary.configured).toBe('boolean')
        expect(Number.isInteger(meta.summary.hour)).toBe(true)
        expect(isNullOr(meta.updatedAt, isIso)).toBe(true)
        for (const values of [{ retentionDays: 0 }, { retentionDays: 4000 }, { retentionDays: 1.5 }, { retentionDays: '30' }, { aiRetentionDays: 0 }, { aiRetentionDays: 4000 }, { segmentGapMinutes: 4 }, { segmentGapMinutes: 721 }, { segmentGapMinutes: 1.5 }, { segmentGapMinutes: '30' }, { aiRetentionDays: 1.5 }, { aiReplies: 'yes' }, { enabled: 'yes' }, { nope: 1 }, {}, null]) expectError(await call('PATCH', 'settings/prompt-log', { body: { values } }), 400, 'bad_request')
        expectError(await call('PATCH', 'settings/prompt-log', { body: { values: { enabled: false }, reason: 'x'.repeat(301) } }), 400, 'bad_request')
        expectError(await call('POST', 'settings/prompt-log/reset', { body: { keys: ['nope'] } }), 400, 'bad_request')
        expectError(await call('PATCH', 'settings/prompt-log', { token: null, body: { values: { enabled: false } } }), 401, 'unauthorized')
        expectError(await call('POST', 'settings/prompt-log/reset', { token: null, body: {} }), 401, 'unauthorized')
        expect((await read()).retentionDays.value).toBe(was.retentionDays.value)

        const target = was.retentionDays.value === 45 ? 46 : 45
        const reason = `契约检查 ${Date.now()}`
        const r = await ok('PATCH', 'settings/prompt-log', { values: { retentionDays: target }, reason })
        expect(r.ok).toBe(true)
        expect(r.changed).toEqual(['retentionDays'])
        expect((await read()).retentionDays.value).toBe(target)
        const { entries } = await ok('GET', 'audit?kind=admin.settings.updated&limit=20')
        expect(entries.find(x => x.reason === reason)).toMatchObject({ admin: h.adminName, section: 'prompt-log', before: { retentionDays: was.retentionDays.value }, after: { retentionDays: target } })
        await ok('PATCH', 'settings/prompt-log', { values: { retentionDays: was.retentionDays.overridden ? was.retentionDays.value : null } })
        expect((await read()).retentionDays).toMatchObject({ value: was.retentionDays.value, overridden: was.retentionDays.overridden })

        // 新增的两项：改完读得到、写审计，再改回去
        const aiTarget = was.aiRetentionDays.value === 12 ? 13 : 12
        const aiReason = `契约检查 AI ${Date.now()}`
        const r2 = await ok('PATCH', 'settings/prompt-log', { values: { aiReplies: !was.aiReplies.value, aiRetentionDays: aiTarget }, reason: aiReason })
        expect(r2.changed.sort()).toEqual(['aiReplies', 'aiRetentionDays'])
        const now2 = await read()
        expect(now2.aiReplies.value).toBe(!was.aiReplies.value)
        expect(now2.aiRetentionDays.value).toBe(aiTarget)
        const audit2 = (await ok('GET', 'audit?kind=admin.settings.updated&limit=20')).entries.find(x => x.reason === aiReason)
        expect(audit2).toMatchObject({ section: 'prompt-log', before: { aiReplies: was.aiReplies.value, aiRetentionDays: was.aiRetentionDays.value }, after: { aiReplies: !was.aiReplies.value, aiRetentionDays: aiTarget } })
        await ok('PATCH', 'settings/prompt-log', { values: { aiReplies: was.aiReplies.overridden ? was.aiReplies.value : null, aiRetentionDays: was.aiRetentionDays.overridden ? was.aiRetentionDays.value : null } })
        expect(await read()).toMatchObject({ aiReplies: { value: was.aiReplies.value, overridden: was.aiReplies.overridden }, aiRetentionDays: { value: was.aiRetentionDays.value, overridden: was.aiRetentionDays.overridden } })

        // 聊天切段间隔：改完读得到、写审计，再改回去
        const gapTarget = was.segmentGapMinutes.value === 41 ? 42 : 41
        const gapReason = `契约检查切段 ${Date.now()}`
        const r3 = await ok('PATCH', 'settings/prompt-log', { values: { segmentGapMinutes: gapTarget }, reason: gapReason })
        expect(r3.changed).toEqual(['segmentGapMinutes'])
        expect((await read()).segmentGapMinutes.value).toBe(gapTarget)
        const audit3 = (await ok('GET', 'audit?kind=admin.settings.updated&limit=20')).entries.find(x => x.reason === gapReason)
        expect(audit3).toMatchObject({ section: 'prompt-log', before: { segmentGapMinutes: was.segmentGapMinutes.value }, after: { segmentGapMinutes: gapTarget } })
        await ok('PATCH', 'settings/prompt-log', { values: { segmentGapMinutes: was.segmentGapMinutes.overridden ? was.segmentGapMinutes.value : null } })
        expect((await read()).segmentGapMinutes).toMatchObject({ value: was.segmentGapMinutes.value, overridden: was.segmentGapMinutes.overridden })
      })
    })

    describe('会话日志', () => {
      it('列表只有元数据（没有正文）；people 按人统计；不能在列表里搜正文；筛选条件不合法 → 400', async () => {
        const r = await ok('GET', 'prompts?limit=5')
        expect(Array.isArray(r.prompts)).toBe(true)
        expect(Array.isArray(r.people)).toBe(true)
        expect(isNullOr(r.next, Number.isInteger)).toBe(true)
        for (const p of r.prompts) {
          expect(Object.keys(p).sort()).toEqual(['at', 'botId', 'chars', 'conversation', 'id', 'owner', 'ownerName', 'role', 'seq', 'sessionId'])
          expect(['user', 'assistant']).toContain(p.role)
          expect(typeof p.sessionId).toBe('string')
          expect(isIso(p.at)).toBe(true)
          expect(Number.isInteger(p.chars)).toBe(true)
        }
        for (const p of r.people) {
          expect(Object.keys(p).sort()).toEqual(['count', 'lastAt', 'owner', 'ownerName'])
          expect(Number.isInteger(p.count)).toBe(true)
        }
        expectError(await call('GET', 'prompts?q=abc'), 400, 'bad_request')
        expectError(await call('GET', 'prompts?role=system'), 400, 'bad_request')
        expectError(await call('GET', 'prompts?limit=0'), 400, 'bad_request')
        expectError(await call('GET', 'prompts?since=garbage'), 400, 'bad_request')
        expectError(await call('GET', 'prompts', { token: null }), 401, 'unauthorized')
      })

      it('按会话：列表只有元数据（没有正文），免理由；带 q 要理由并写审计 admin.prompts.sessions.searched（不带关键词）；筛选不合法 → 400', async () => {
        const r = await ok('GET', 'prompts/sessions?limit=5')
        expect(Array.isArray(r.sessions)).toBe(true)
        expect(isNullOr(r.next, Number.isInteger)).toBe(true)
        for (const s of r.sessions) {
          expect(Object.keys(s).sort()).toEqual(['assistantCount', 'botId', 'firstAt', 'lastAt', 'owner', 'ownerName', 'sessionId', 'userCount'])
          expect(isIso(s.firstAt) && isIso(s.lastAt)).toBe(true)
          expect(Number.isInteger(s.userCount) && Number.isInteger(s.assistantCount)).toBe(true)
        }
        expectError(await call('GET', 'prompts/sessions?q=abc'), 400, 'bad_request') // 搜正文要理由
        expectError(await call('GET', 'prompts/sessions?q=abc&reason=%E7%9C%8B'), 400, 'bad_request') // 理由太短
        expectError(await call('GET', 'prompts/sessions?limit=0'), 400, 'bad_request')
        expectError(await call('GET', 'prompts/sessions?since=garbage'), 400, 'bad_request')
        expectError(await call('GET', 'prompts/sessions?role=user'), 400, 'bad_request')
        expectError(await call('GET', 'prompts/sessions', { token: null }), 401, 'unauthorized')
        const reason = `契约检查会话搜索 ${Date.now()}`
        const found = await ok('GET', `prompts/sessions?q=${encodeURIComponent('契约检查关键词')}&reason=${encodeURIComponent(reason)}`)
        expect(Array.isArray(found.sessions)).toBe(true)
        const { entries } = await ok('GET', 'audit?kind=admin.prompts.sessions.searched&limit=20')
        const entry = entries.find(x => x.reason === reason)
        expect(entry).toMatchObject({ admin: h.adminName, hasKeyword: true, keywordChars: 7, count: found.sessions.length })
        expect(JSON.stringify(entries)).not.toContain('契约检查关键词')
      })

      it('按会话：详情是 POST（理由在请求体里），要理由（没有 / 太短 → 400，不写审计）；有理由才给整个会话按时间顺序的记录，写审计 admin.prompts.session.viewed（不带正文）；不存在 → 404；旧的 GET 详情已删', async () => {
        expectError(await call('POST', 'prompts/sessions/no-such-session/view', { body: {} }), 400, 'bad_request')
        expectError(await call('POST', 'prompts/sessions/no-such-session/view', { body: { reason: '看' } }), 400, 'bad_request')
        expectError(await call('POST', 'prompts/sessions/no-such-session/view', { body: { reason: '检查一下' }, token: null }), 401, 'unauthorized')
        expectError(await call('POST', 'prompts/sessions/no-such-session/view', { body: { reason: '检查一下', limit: 0 } }), 400, 'bad_request')
        expectError(await call('POST', 'prompts/sessions/no-such-session/view', { body: { reason: '检查一下' } }), 404, 'not_found')
        expect((await call('GET', 'prompts/sessions/no-such-session?reason=%E6%A3%80%E6%9F%A5%E4%B8%80%E4%B8%8B')).status).toBeGreaterThanOrEqual(400) // 旧的 GET 详情接口没有了
        const list = await ok('GET', 'prompts/sessions?limit=1')
        const first = list.sessions[0]
        if (!first) return
        const reason = `契约检查会话详情 ${Date.now()}`
        const d = await ok('POST', `prompts/sessions/${encodeURIComponent(first.sessionId)}/view`, { reason, bot: first.botId, limit: 20 })
        expect(d).toMatchObject({ sessionId: first.sessionId, botId: first.botId, owner: first.owner })
        expect(typeof d.ownerName).toBe('string')
        expect(d.count).toBe(d.records.length)
        expect(Array.isArray(d.segments)).toBe(true)
        for (const sg of d.segments) {
          expect(Object.keys(sg).sort()).toEqual(['count', 'firstAt', 'lastAt', 'segmentId'])
          expect(isIso(sg.firstAt) && isIso(sg.lastAt) && Number.isInteger(sg.count)).toBe(true)
        }
        const segIds = new Set(d.segments.map(sg => sg.segmentId))
        for (const x of d.records) expect(segIds.has(x.segmentId)).toBe(true)
        expect(isNullOr(d.next, Number.isInteger)).toBe(true)
        let prev = ''
        for (const x of d.records) {
          expect(['user', 'assistant']).toContain(x.role)
          expect(typeof x.text).toBe('string')
          expect(Number.isInteger(x.seq) && Number.isInteger(x.chars) && Number.isInteger(x.id)).toBe(true)
          expect(isIso(x.at)).toBe(true)
          expect(x.at >= prev).toBe(true) // 按时间从旧到新
          prev = x.at
          if (x.tools !== undefined) expect(typeof x.tools).toBe('string')
        }
        const { entries } = await ok('GET', 'audit?kind=admin.prompts.session.viewed&limit=20')
        const entry = entries.find(x => x.reason === reason)
        expect(entry).toMatchObject({ admin: h.adminName, sessionId: first.sessionId, count: d.records.length })
        for (const x of d.records) if (x.text.length >= 4) expect(JSON.stringify(entries)).not.toContain(x.text)
      })

      it('按一次聊天：列表免理由、不含正文，带 q 要理由并写审计 admin.prompts.segments.searched（不带关键词）；筛选不合法 → 400', async () => {
        const r = await ok('GET', 'prompts/segments?limit=5')
        expect(Array.isArray(r.segments)).toBe(true)
        expect(isNullOr(r.next, Number.isInteger)).toBe(true)
        for (const sg of r.segments) {
          expect(Object.keys(sg).sort()).toEqual(['assistantCount', 'botId', 'durationMinutes', 'firstAt', 'lastAt', 'owner', 'ownerName', 'segmentId', 'sessionId', 'userCount'])
          expect(sg.segmentId.startsWith(`${sg.sessionId}#`)).toBe(true)
          expect(isIso(sg.firstAt) && isIso(sg.lastAt)).toBe(true)
          expect(Number.isInteger(sg.durationMinutes) && Number.isInteger(sg.userCount) && Number.isInteger(sg.assistantCount)).toBe(true)
        }
        expectError(await call('GET', 'prompts/segments?q=abc'), 400, 'bad_request')
        expectError(await call('GET', 'prompts/segments?q=abc&reason=%E7%9C%8B'), 400, 'bad_request')
        expectError(await call('GET', 'prompts/segments?limit=0'), 400, 'bad_request')
        expectError(await call('GET', 'prompts/segments?since=garbage'), 400, 'bad_request')
        expectError(await call('GET', 'prompts/segments?role=user'), 400, 'bad_request')
        expectError(await call('GET', 'prompts/segments', { token: null }), 401, 'unauthorized')
        const reason = `契约检查聊天搜索 ${Date.now()}`
        const found = await ok('GET', `prompts/segments?q=${encodeURIComponent('契约检查关键词')}&reason=${encodeURIComponent(reason)}`)
        expect(Array.isArray(found.segments)).toBe(true)
        const { entries } = await ok('GET', 'audit?kind=admin.prompts.segments.searched&limit=20')
        expect(entries.find(x => x.reason === reason)).toMatchObject({ admin: h.adminName, hasKeyword: true, keywordChars: 7, count: found.segments.length })
        expect(JSON.stringify(entries)).not.toContain('契约检查关键词')
      })

      it('按一次聊天：详情是 POST（理由在请求体里）要理由（没有 / 太短 → 400，不写审计）；有理由才给这一段按时间顺序的记录，写审计 admin.prompts.segment.viewed（sessionId、segmentId、条数，不带正文）；不存在 → 404', async () => {
        expectError(await call('POST', 'prompts/segments/no-such-session%231/view', { body: {} }), 400, 'bad_request')
        expectError(await call('POST', 'prompts/segments/no-such-session%231/view', { body: { reason: '看' } }), 400, 'bad_request')
        expectError(await call('POST', 'prompts/segments/no-such-session%231/view', { body: { reason: '检查一下' }, token: null }), 401, 'unauthorized')
        expectError(await call('POST', 'prompts/segments/no-such-session%231/view', { body: { reason: '检查一下', limit: 0 } }), 400, 'bad_request')
        expectError(await call('POST', 'prompts/segments/no-such-session%231/view', { body: { reason: '检查一下' } }), 404, 'not_found')
        const first = (await ok('GET', 'prompts/segments?limit=1')).segments[0]
        if (!first) return
        const reason = `契约检查聊天详情 ${Date.now()}`
        const d = await ok('POST', `prompts/segments/${encodeURIComponent(first.segmentId)}/view`, { reason, limit: 20 })
        expect(d).toMatchObject({ segmentId: first.segmentId, sessionId: first.sessionId, botId: first.botId, owner: first.owner })
        expect(typeof d.ownerName).toBe('string')
        expect(d.count).toBe(d.records.length)
        expect(isNullOr(d.next, Number.isInteger)).toBe(true)
        let prev = ''
        for (const x of d.records) {
          expect(['user', 'assistant']).toContain(x.role)
          expect(typeof x.text).toBe('string')
          expect(x.segmentId).toBe(first.segmentId)
          expect(isIso(x.at) && x.at >= prev).toBe(true)
          prev = x.at
        }
        const { entries } = await ok('GET', 'audit?kind=admin.prompts.segment.viewed&limit=20')
        expect(entries.find(x => x.reason === reason)).toMatchObject({ admin: h.adminName, sessionId: first.sessionId, segmentId: first.segmentId, count: d.records.length })
        for (const x of d.records) if (x.text.length >= 4) expect(JSON.stringify(entries)).not.toContain(x.text)
      })

      it('看正文：没有理由 / 理由太短 → 400；有理由才给，每次写审计 admin.prompts.viewed（管理员、理由、条数；不带正文和关键词）', async () => {
        expectError(await call('POST', 'prompts/view', { body: {} }), 400, 'bad_request')
        expectError(await call('POST', 'prompts/view', { body: { reason: ' 看 ' } }), 400, 'bad_request')
        expectError(await call('POST', 'prompts/view', { token: null, body: { reason: '检查一下' } }), 401, 'unauthorized')
        const reason = `契约检查 ${Date.now()}`
        const r = await ok('POST', 'prompts/view', { reason, q: '契约检查关键词', limit: 5 })
        expect(Array.isArray(r.prompts)).toBe(true)
        expect(r.count).toBe(r.prompts.length)
        const all = await ok('POST', 'prompts/view', { reason: `${reason} 全部`, limit: 5 })
        for (const p of all.prompts) expect(typeof p.text).toBe('string')
        const { entries } = await ok('GET', 'audit?kind=admin.prompts.viewed&limit=20')
        const entry = entries.find(e => e.reason === reason)
        expect(entry, '审计里有这次查看').toBeTruthy()
        expect(entry).toMatchObject({ admin: h.adminName, count: r.prompts.length, hasKeyword: true, keywordChars: 7 })
        expect(JSON.stringify(entries)).not.toContain('契约检查关键词')
        for (const p of all.prompts) if (p.text.length >= 4) expect(JSON.stringify(entries)).not.toContain(p.text)
      })

      it('每周总结：列表（只有概要）、详情（overview + 每人一段）；不存在的周 404；手动生成要令牌', async () => {
        const list = await ok('GET', 'prompts/summaries')
        expect(Array.isArray(list.summaries)).toBe(true)
        for (const s of list.summaries) {
          expect(Object.keys(s).sort()).toEqual(['createdAt', 'method', 'people', 'promptCount', 'week', 'weekEnd', 'weekStart'])
          expect(['ai', 'stats']).toContain(s.method)
          expect(Number.isInteger(s.people)).toBe(true)
        }
        const week = list.summaries[0]?.week
        if (week) {
          const d = (await ok('GET', `prompts/summaries/${week}`)).summary
          expect(d.week).toBe(week)
          expect(typeof d.overview).toBe('string')
          expect(Array.isArray(d.people)).toBe(true)
          for (const p of d.people) expect(Object.keys(p).sort()).toEqual(['activeDays', 'count', 'owner', 'ownerName', 'summary'])
        }
        expectError(await call('GET', 'prompts/summaries/2020-01-06'), 404, 'not_found')
        expectError(await call('POST', 'prompts/summaries/generate', { token: null, body: {} }), 401, 'unauthorized')
        const g = await ok('POST', 'prompts/summaries/generate', { week: '2020-01-06' })
        expect(g).toMatchObject({ created: false, summary: null })
      })
    })

    describe('管理员直接改 bot 的角色', () => {
      it('POST bots/:id/role：不存在 404、缺 role / 不在清单里 / 和现在一样 400、没有令牌 401；改一下再改回去（写审计 admin.bot.role_changed）', async () => {
        const { bots } = await ok('GET', 'bots')
        const { roles } = await ok('GET', 'roles')
        const bot = bots.find(b => b.status === 'active' && !roles.find(r => r.key === b.role && r.step === 'review'))
        expectError(await call('POST', 'bots/no-such-bot/role', { body: { role: roles[0].key } }), 404, 'not_found')
        if (!bot) return
        const path = `bots/${encodeURIComponent(bot.id)}/role`
        expectError(await call('POST', path, { body: {} }), 400, 'bad_request')
        expectError(await call('POST', path, { body: { role: 'no-such-role-key' } }), 400, 'bad_request')
        expectError(await call('POST', path, { body: { role: bot.role } }), 400, 'bad_request')
        expectError(await call('POST', path, { body: { role: roles[0].key, reason: 'x'.repeat(301) } }), 400, 'bad_request')
        expectError(await call('POST', path, { token: null, body: { role: roles[0].key } }), 401, 'unauthorized')
        const target = roles.find(r => r.key !== bot.role && r.step !== 'review')
        if (!target) return
        const reason = `契约检查 ${Date.now()}`
        const changed = await ok('POST', path, { role: target.key, reason })
        expect(changed).toMatchObject({ ok: true, bot: { id: bot.id, role: target.key } })
        expect(typeof changed.bot.roleLabel).toBe('string')
        const { entries } = await ok('GET', 'audit?kind=admin.bot.role_changed&limit=20')
        expect(entries.find(x => x.reason === reason)).toMatchObject({ admin: h.adminName, botId: bot.id, from: bot.role, to: target.key })
        const back = await ok('POST', path, { role: bot.role })
        expect(back.bot.role).toBe(bot.role)
      })
    })

    describe('人（bot 的主人）和显示名', () => {
      it('GET people：编号、显示名、名下的 bot 数；每个 bot 都带 ownerName（owner 还是编号）', async () => {
        const { people } = await ok('GET', 'people')
        expect(people.length).toBeGreaterThan(0)
        for (const p of people) {
          expect(typeof p.id, 'id').toBe('string')
          expect(typeof p.displayName, `${p.id}.displayName`).toBe('string')
          expect([...p.displayName.trim()].length).toBeGreaterThanOrEqual(1)
          expect(isIso(p.createdAt) && isIso(p.updatedAt)).toBe(true)
          expect(Number.isInteger(p.bots) && p.bots >= 0).toBe(true)
        }
        const { bots } = await ok('GET', 'bots')
        const names = new Map(people.map(p => [p.id, p.displayName]))
        for (const b of bots) {
          expect(typeof b.ownerName, `${b.id}.ownerName`).toBe('string')
          expect(b.ownerName).toBe(names.get(b.owner) ?? b.owner)
        }
      })

      it('PATCH people/:id：改名（去掉首尾空格）马上读得到并写审计，再改回去；空 / 太长 / 不是文字 400，不存在 404，没有令牌 401', async () => {
        const { people } = await ok('GET', 'people')
        const person = people[0]
        const path = `people/${encodeURIComponent(person.id)}`
        for (const displayName of ['', '   ', '长'.repeat(33), 123, null]) expectError(await call('PATCH', path, { body: { displayName } }), 400, 'bad_request')
        expectError(await call('PATCH', 'people/no-such-person', { body: { displayName: '某人' } }), 404, 'not_found')
        expectError(await call('PATCH', path, { token: null, body: { displayName: '某人' } }), 401, 'unauthorized')
        expect((await ok('GET', 'people')).people.find(p => p.id === person.id).displayName).toBe(person.displayName)
        const stamp = `契约${Date.now() % 100000}`
        const renamed = await ok('PATCH', path, { displayName: `  ${stamp}  ` })
        expect(renamed).toMatchObject({ ok: true, changed: true, person: { id: person.id, displayName: stamp } })
        expect((await ok('GET', 'bots')).bots.filter(b => b.owner === person.id).every(b => b.ownerName === stamp)).toBe(true)
        const { entries } = await ok('GET', 'audit?kind=admin.person.renamed&limit=20')
        expect(entries.find(x => x.after === stamp)).toMatchObject({ admin: h.adminName, person: person.id, before: person.displayName })
        const same = await ok('PATCH', path, { displayName: stamp })
        expect(same.changed).toBe(false)
        const back = await ok('PATCH', path, { displayName: person.displayName })
        expect(back.person.displayName).toBe(person.displayName)
      })
    })

    describe('邀请码（一次性链接）', () => {
      it('POST invites：201，返回 id、link（<地址>/join/<code>）、code（msi_ + 32 个字符）、expiresAt；GET 列表里没有 code；DELETE 作废；不合法 400；没有令牌 401', async () => {
        const { roles } = await ok('GET', 'roles')
        const role = roles.find(r => r.step !== 'review') ?? roles[0]
        const owner = `contract${Date.now() % 100000}`
        const body = { owner, role: role.key, ttlHours: 1, note: '契约检查' }
        expectError(await call('POST', 'invites', { body: { role: role.key } }), 400, 'bad_request')
        expectError(await call('POST', 'invites', { body: { ...body, owner: 'has space' } }), 400, 'bad_request')
        expectError(await call('POST', 'invites', { body: { ...body, role: 'no-such-role-key' } }), 400, 'bad_request')
        for (const ttlHours of [0, 721, 1.5, '5']) expectError(await call('POST', 'invites', { body: { ...body, ttlHours } }), 400, 'bad_request')
        expectError(await call('POST', 'invites', { token: null, body }), 401, 'unauthorized')
        const created = await call('POST', 'invites', { body })
        expect(created.status, JSON.stringify(created.json)).toBe(201)
        expect(Object.keys(created.json).sort()).toEqual(['code', 'expiresAt', 'id', 'link'])
        expect(created.json.code).toMatch(/^msi_[A-Za-z0-9_-]{32}$/)
        expect(created.json.link.endsWith(`/join/${created.json.code}`)).toBe(true)
        expect(created.json.link).toMatch(/^https?:\/\//)
        expect(isIso(created.json.expiresAt)).toBe(true)
        const { invites } = await ok('GET', 'invites')
        const mine = invites.find(i => i.id === created.json.id)
        expect(mine).toMatchObject({ status: 'pending', owner, botId: `${owner}-bot`, role: role.key, trust: 'local', note: '契约检查', createdBy: h.adminName, usedAt: null, usedBotId: null, revokedAt: null, maxUses: 1, useCount: 0, requireApproval: false, uses: [] })
        for (const k of ['ownerName', 'roleLabel', 'createdAt', 'expiresAt']) expect(typeof mine[k], k).toBe('string')
        expect(JSON.stringify(invites)).not.toContain(created.json.code)
        const { entries } = await ok('GET', 'audit?kind=admin.invite.created&limit=20')
        expect(entries.find(e => e.invite === created.json.id)).toMatchObject({ admin: h.adminName, owner })
        expectError(await call('DELETE', `invites/${created.json.id}`, { token: null }), 401, 'unauthorized')
        expect((await ok('DELETE', `invites/${created.json.id}`)).ok).toBe(true)
        expect((await ok('GET', 'invites')).invites.find(i => i.id === created.json.id).status).toBe('revoked')
        expectError(await call('DELETE', `invites/${created.json.id}`), 409, 'conflict')
        expectError(await call('DELETE', 'invites/INV-nope'), 404, 'not_found')
        expect(JSON.stringify((await ok('GET', 'audit?kind=admin.invite.created&limit=50')).entries)).not.toContain(created.json.code)
      })
    })

    describe('多人邀请（群邀请）', () => {
      it('POST invites 带 maxUses / requireApproval：不用填主人和 bot 编号（填了 400）；列表里 owner / ownerName / botId 是 null，有 maxUses / useCount / requireApproval / uses；不合法 400；可以作废', async () => {
        const { roles } = await ok('GET', 'roles')
        const role = roles.find(r => r.step !== 'review') ?? roles[0]
        const body = { role: role.key, maxUses: 3, requireApproval: true, ttlHours: 1, note: '群邀请契约检查' }
        for (const maxUses of [0, 101, 1.5, '3', -1]) expectError(await call('POST', 'invites', { body: { ...body, maxUses } }), 400, 'bad_request')
        for (const extra of [{ owner: 'someone' }, { ownerName: '某人' }, { botId: 'some-bot' }]) expectError(await call('POST', 'invites', { body: { ...body, ...extra } }), 400, 'bad_request')
        expectError(await call('POST', 'invites', { body: { ...body, requireApproval: 'yes' } }), 400, 'bad_request')
        expectError(await call('POST', 'invites', { body: { role: role.key } }), 400, 'bad_request') // 一次性邀请还是要主人编号
        const created = await call('POST', 'invites', { body })
        expect(created.status, JSON.stringify(created.json)).toBe(201)
        expect(Object.keys(created.json).sort()).toEqual(['code', 'expiresAt', 'id', 'link'])
        const mine = (await ok('GET', 'invites')).invites.find(i => i.id === created.json.id)
        expect(mine).toMatchObject({ status: 'pending', owner: null, ownerName: null, botId: null, role: role.key, maxUses: 3, useCount: 0, requireApproval: true, uses: [], note: '群邀请契约检查', usedAt: null })
        const { entries } = await ok('GET', 'audit?kind=admin.invite.created&limit=20')
        expect(entries.find(e => e.invite === created.json.id)).toMatchObject({ admin: h.adminName, maxUses: 3 })
        expect((await ok('DELETE', `invites/${created.json.id}`)).ok).toBe(true)
        expect((await ok('GET', 'invites')).invites.find(i => i.id === created.json.id).status).toBe('revoked')
      })
    })

    describe('品牌', () => {
      it('/admin/branding.json：不用登录，是只含 name / botTerm / logoUrl / color 的对象（没配置就是空对象）', async () => {
        const res = await fetch(`${h.base}/admin/branding.json`)
        expect(res.status).toBe(200)
        expect(res.headers.get('content-type')).toMatch(/json/)
        const b = await res.json()
        expect(b !== null && typeof b === 'object' && !Array.isArray(b)).toBe(true)
        for (const [k, v] of Object.entries(b)) {
          expect(['name', 'botTerm', 'logoUrl', 'color'], k).toContain(k)
          expect(typeof v, k).toBe('string')
        }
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
          expect(typeof a.needsConfirm, `${a.ref}.needsConfirm`).toBe('boolean')
          expect(a.needsConfirm, a.ref).toBe(['requirement', 'design', 'plan'].includes(a.type))
        }
        expect((await call('GET', 'artifacts/NOPE-1/design/1')).status).toBe(404)
        expect((await call('GET', 'artifacts/NOPE-1/nope/1')).status).toBe(400)
        // 确认（只有管理员，bot 永远不能）：这里只检查拒绝的情况，不会真的确认任何东西
        expectError(await call('POST', 'artifacts/NOPE-1/design/1/confirm', { body: {} }), 404, 'not_found')
        expectError(await call('POST', 'artifacts/NOPE-1/nope/1/confirm', { body: {} }), 400, 'bad_request')
        expectError(await call('POST', 'artifacts/NOPE-1/design/1/confirm', { token: null, body: {} }), 401, 'unauthorized')
        for (const t of ['doc', 'mr', 'review']) {
          const x = artifacts.find(a => a.type === t)
          if (x) expectError(await call('POST', `artifacts/${encodeURIComponent(x.workItem)}/${t}/${x.version}/confirm`, { body: {} }), 400, 'bad_request') // 不需要确认
        }
        if (artifacts.length === 0) return
        for (const x of artifacts) {
          expect(isNullOr(x.summary, v => typeof v === 'string' && [...v].length <= 500), `${x.ref}.summary`).toBe(true)
          expect(isNullOr(x.link, l => typeof l.url === 'string' && l.url.startsWith('https://') && isIso(l.registeredAt)), `${x.ref}.link`).toBe(true)
        }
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
        // 负责的仓库：自动推的 + 手动加 / 排除；PUT 加一个再去掉，回到原样
        expect(d.repos).toMatchObject({ auto: expect.any(Array), added: expect.any(Array), excluded: expect.any(Array), effective: expect.any(Array) })
        const reposPath = `bots/${encodeURIComponent(bots[0].id)}/repos`
        const added = await ok('PUT', reposPath, { repo: 'contract/probe-repo', mode: 'add' })
        expect(added.repos.added).toContain('contract/probe-repo')
        expect(added.repos.effective).toContain('contract/probe-repo')
        const excluded = await ok('PUT', reposPath, { repo: 'contract/probe-repo', mode: 'exclude' })
        expect(excluded.repos.effective).not.toContain('contract/probe-repo')
        const removed = await ok('PUT', reposPath, { repo: 'contract/probe-repo', mode: null })
        expect([...removed.repos.added, ...removed.repos.excluded]).not.toContain('contract/probe-repo')
        expectError(await call('PUT', reposPath, { body: { repo: '../x', mode: 'add' } }), 400, 'bad_request')
        expectError(await call('PUT', reposPath, { body: { repo: 'g/a', mode: 'maybe' } }), 400, 'bad_request')
        expectError(await call('PUT', 'bots/no-such-bot/repos', { body: { repo: 'g/a', mode: 'add' } }), 404, 'not_found')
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
          for (const c of conversations) expect(c).toMatchObject({ id: expect.stringMatching(group === 'pair' ? /^p~/ : /^w~/), group, bots: expect.any(Array), messageCount: expect.any(Number), firstAt: expect.any(String), lastAt: expect.any(String), lastMessageId: expect.any(String), lastSender: expect.any(String), lastKind: expect.any(String), lastBodyChars: expect.any(Number) })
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

    describe('第 18 轮：角色清单、改角色申请、收发设置、强制下线', () => {
      it('roles：形状齐全；新增 → 改 → 删（key 不合规 400、重复 409、不存在 404）；有 bot 在用的删不掉', async () => {
        const { roles } = await ok('GET', 'roles')
        expect(roles.length).toBeGreaterThan(0)
        for (const r of roles) {
          expect(r).toMatchObject({ key: expect.stringMatching(/^[a-z][a-z0-9-]*$/), label: expect.any(String), description: expect.any(String), bots: expect.any(Number) })
          expect(isNullOr(r.step, v => ['requirement', 'design', 'dev', 'review'].includes(v))).toBe(true)
        }
        const key = `contract-${Date.now().toString(36)}`
        const made = await ok('POST', 'roles', { key, label: '契约检查角色', description: '临时' })
        expect(made.role).toEqual({ key, label: '契约检查角色', description: '临时', step: null })
        expectError(await call('POST', 'roles', { body: { key, label: 'x' } }), 409, 'conflict')
        expectError(await call('POST', 'roles', { body: { key: 'Bad Key', label: 'x' } }), 400, 'bad_request')
        expectError(await call('POST', 'roles', { body: { key: `${key}-2`, label: '' } }), 400, 'bad_request')
        expectError(await call('POST', 'roles', { body: { key: `${key}-3`, label: 'x', step: 'boss' } }), 400, 'bad_request')
        const patched = await ok('PATCH', `roles/${key}`, { label: '改过的名字', step: 'dev' })
        expect(patched.role).toMatchObject({ key, label: '改过的名字', step: 'dev', description: '临时' })
        expect((await ok('GET', 'roles')).roles.find(r => r.key === key)).toMatchObject({ label: '改过的名字', bots: 0 })
        expectError(await call('PATCH', 'roles/no-such-role', { body: { label: 'x' } }), 404, 'not_found')
        await ok('DELETE', `roles/${key}`)
        expectError(await call('DELETE', `roles/${key}`), 404, 'not_found')
        const used = roles.find(r => r.bots > 0)
        if (used) expectError(await call('DELETE', `roles/${used.key}`), 409, 'conflict')
      })

      it('role-requests：形状齐全；status 不合规 400；批准 / 拒绝不存在的 404', async () => {
        const { requests } = await ok('GET', 'role-requests?status=all')
        for (const r of requests) {
          expect(r).toMatchObject({ id: expect.any(String), botId: expect.any(String), toRole: expect.any(String), toRoleLabel: expect.any(String), status: expect.stringMatching(/^(pending|approved|rejected)$/) })
          expect(isIso(r.createdAt)).toBe(true)
          expect(isNullOr(r.reason, v => typeof v === 'string')).toBe(true)
        }
        expect((await ok('GET', 'role-requests')).requests.every(r => r.status === 'pending')).toBe(true)
        expectError(await call('GET', 'role-requests?status=bad'), 400, 'bad_request')
        expectError(await call('POST', 'role-requests/RR-no-such/approve', { body: {} }), 404, 'not_found')
        expectError(await call('POST', 'role-requests/RR-no-such/reject', { body: { reason: '无' } }), 404, 'not_found')
      })

      it('bots/:id/settings：形状齐全；改 → 再读 → 复原；不合规 400；不存在 404；写审计', async () => {
        const { bots } = await ok('GET', 'bots')
        const id = bots.find(b => b.status === 'active').id
        const path = `bots/${encodeURIComponent(id)}/settings`
        const before = await ok('GET', path)
        expect(['team', 'role', 'hidden']).toContain(before.directory)
        expect(['show', 'invisible']).toContain(before.presence)
        expect(['all', 'allowlist', 'dnd', 'none']).toContain(before.accept)
        expect(['on', 'off']).toContain(before.contactRequests)
        expect(Array.isArray(before.allowlist)).toBe(true)
        expect(Array.isArray(before.blocked)).toBe(true)
        try {
          const reason = `契约检查 ${Date.now()}`
          const r = await ok('PATCH', path, { accept: 'allowlist', allowlist: ['contract-peer'], reason })
          expect(r.settings).toMatchObject({ accept: 'allowlist', allowlist: ['contract-peer'] })
          expect(await ok('GET', path)).toMatchObject({ accept: 'allowlist', allowlist: ['contract-peer'] })
          const { entries } = await ok('GET', 'audit?kind=admin.bot.settings&limit=20')
          expect(entries.find(e => e.reason === reason)?.admin).toBe(h.adminName)
          for (const bad of [{ accept: 'maybe' }, { directory: 'x' }, { allowlist: 'a' }, { dndUntil: 'tomorrow' }, { nope: 1 }, {}]) expectError(await call('PATCH', path, { body: bad }), 400, 'bad_request')
        } finally {
          await ok('PATCH', path, { accept: before.accept, allowlist: before.allowlist, ...(before.dndUntil ? { dndUntil: before.dndUntil } : {}) })
        }
        expectError(await call('GET', 'bots/no-such-bot/settings'), 404, 'not_found')
        expectError(await call('PATCH', 'bots/no-such-bot/settings', { body: { accept: 'all' } }), 404, 'not_found')
      })

      it('force-offline：要理由；不存在的 bot 404；withdraw 要是布尔（这里不真的下线任何 bot）', async () => {
        const { bots } = await ok('GET', 'bots')
        const id = bots.find(b => b.status === 'active').id
        expectError(await call('POST', `bots/${encodeURIComponent(id)}/force-offline`, { body: {} }), 400, 'bad_request')
        expectError(await call('POST', `bots/${encodeURIComponent(id)}/force-offline`, { body: { reason: '契约检查', withdraw: 'yes' } }), 400, 'bad_request')
        expectError(await call('POST', 'bots/no-such-bot/force-offline', { body: { reason: '契约检查' } }), 404, 'not_found')
        expectError(await call('POST', `bots/${encodeURIComponent(id)}/force-offline`, { token: null, body: { reason: '契约检查' } }), 401, 'unauthorized')
        expect((await ok('GET', 'bots')).bots.find(b => b.id === id).status).toBe('active')
      })
    })
  })
}
