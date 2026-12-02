import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadMothershipSettings } from '../src/mothership-settings.ts'
import { startMothership } from '../src/server.ts'
import { api, bots, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const MIN = 60_000
const admin = async (rig: Rig, name = 'lilei') => (await rig.m.adminTokens.create(name)).token
const get = (rig: Rig, token: string) => api(rig, 'GET', '/admin/v1/settings/limits', { token })
const patch = (rig: Rig, token: string, values: unknown, reason?: string) => api(rig, 'PATCH', '/admin/v1/settings/limits', { token, body: { values, ...(reason ? { reason } : {}) } })
const reset = (rig: Rig, token: string, body: Record<string, unknown> = {}) => api(rig, 'POST', '/admin/v1/settings/limits/reset', { token, body })
const item = (body: any, key: string) => body.settings.find((s: { key: string }) => s.key === key)

async function pair(over: Parameters<typeof startRig>[0] = {}) {
  const rig = await startRig(over)
  const b = await bots(rig, [['bot-a', 'dev', 'local', 'owner-a'], ['bot-b', 'dev', 'local', 'owner-b']])
  let n = 0
  /** 第 i 条：a、b 轮流发（每个 bot 每分钟的限速、重复正文的检查都不会碰到）。 */
  const send = (i = ++n, workItem = 'REQ-M001') => b[i % 2 ? 'bot-a' : 'bot-b']!.call('notify', { to: i % 2 ? 'bot-b' : 'bot-a', body: `讨论第 ${i} 条（${workItem}）`, workItem })
  return { rig, b, send }
}

describe('熔断：滑动窗口（同一对 bot、同一工作项，10 分钟内超过 20 条才熔断）', () => {
  it('默认 20 条 / 10 分钟：第 20 条通过，窗口内第 21 条熔断；熔断提示里写清窗口和上限', async () => {
    const { rig, send } = await pair()
    for (let i = 1; i <= 20; i += 1) expect((await send(i)).isError, `第 ${i} 条`).toBe(false)
    const r21 = await send(21)
    expect(r21).toMatchObject({ isError: true, data: { code: 'PING_PONG_BREAKER' } })
    expect(r21.data.message).toContain('10 分钟内已互发 20 条消息（上限 20 条）')
    expect((await rig.m.mailbox.personInbox('owner-a')).map(e => e.body).join()).toContain('10 分钟内已互发 20 条消息（上限 20 条）')
    expect((await send(22)).data.code).toBe('BREAKER_OPEN')
    expect((await send(23, 'REQ-M002')).isError).toBe(false) // 别的工作项不受影响
  })

  it('正常讨论不再被拦：围绕一份文档来回 6 条、10 条都没事', async () => {
    const { send } = await pair()
    for (let i = 1; i <= 10; i += 1) expect((await send(i)).isError).toBe(false)
  })

  it('过了窗口重新计数：滑动，不是整点清零（先发的过期了就腾出位置）', async () => {
    const { rig, send } = await pair()
    for (let i = 1; i <= 10; i += 1) await send(i) // t0：10 条
    rig.clock.ms += 6 * MIN
    for (let i = 11; i <= 20; i += 1) expect((await send(i)).isError).toBe(false) // t0+6 分：又 10 条，窗口里共 20 条
    // 这时再发第 21 条会熔断——先看窗口边界：t0+10 分整，t0 那 10 条还在窗口里（含边界）
    rig.clock.ms += 4 * MIN
    expect((await send(21)).data.code).toBe('PING_PONG_BREAKER')
  })

  it('窗口滑过之后：先发的 10 条过期，窗口里只剩 10 条，又能发 10 条', async () => {
    const { rig, send } = await pair()
    for (let i = 1; i <= 10; i += 1) await send(i)
    rig.clock.ms += 6 * MIN
    for (let i = 11; i <= 20; i += 1) await send(i)
    rig.clock.ms += 4 * MIN + 1000 // t0+10 分 1 秒：第一批过期
    for (let i = 21; i <= 30; i += 1) expect((await send(i)).isError, `第 ${i} 条`).toBe(false)
    expect((await send(31)).data.code).toBe('PING_PONG_BREAKER') // 窗口里又满 20 条了
  })

  it('整个窗口都过了：从 0 重新数', async () => {
    const { rig, send } = await pair()
    for (let i = 1; i <= 20; i += 1) await send(i)
    rig.clock.ms += 10 * MIN + 1000
    for (let i = 21; i <= 40; i += 1) expect((await send(i)).isError, `第 ${i} 条`).toBe(false)
    expect((await send(41)).data.code).toBe('PING_PONG_BREAKER')
  })

  it('窗口和条数都可配：窗口 2 分钟、上限 3 条', async () => {
    const { rig, send } = await pair({ limits: { maxPairMessages: 3, pairWindowMs: 2 * MIN } })
    for (let i = 1; i <= 3; i += 1) expect((await send(i)).isError).toBe(false)
    const r = await send(4)
    expect(r.data.code).toBe('PING_PONG_BREAKER')
    expect(r.data.message).toContain('2 分钟内已互发 3 条消息（上限 3 条）')
    const pairKey = (await rig.m.mailbox.openBreakers())[0]!.pairKey
    await rig.m.mailbox.resetBreaker(pairKey, 'REQ-M001', { actor: { kind: 'person', id: 'owner-a' } })
    expect((await send(5)).isError).toBe(false) // 重置后重新计数
  })

  it('旧配置只给 maxPairMessages：当作窗口内上限，窗口用默认的 10 分钟', async () => {
    const { rig, send } = await pair({ limits: { maxPairMessages: 4 } })
    for (let i = 1; i <= 4; i += 1) expect((await send(i)).isError).toBe(false)
    expect((await send(5)).data.message).toContain('10 分钟内已互发 4 条消息（上限 4 条）')
    expect(rig.m.mailbox.limits.pairWindowMs).toBe(10 * MIN)
  })
})

describe('后台「设置 → 限流与熔断」', () => {
  it('显示当前值和默认值（配置里给的值就是默认值）；没改过 overridden 都是 false', async () => {
    const rig = await startRig({ limits: { maxPairMessages: 30, maxPerDay: 800 } })
    const token = await admin(rig)
    const r = await get(rig, token)
    expect(r.status).toBe(200)
    expect(r.body.settings.map((s: { key: string }) => s.key)).toEqual(['breaker.windowMinutes', 'breaker.maxMessages', 'rate.perMinute', 'rate.perDay', 'quarantine.repeatCount', 'quarantine.repeatWindowMinutes', 'quarantine.fanoutCount', 'quarantine.fanoutWindowSeconds'])
    expect(item(r.body, 'breaker.windowMinutes')).toMatchObject({ value: 10, default: 10, unit: '分钟', overridden: false, group: 'breaker' })
    expect(item(r.body, 'breaker.maxMessages')).toMatchObject({ value: 30, default: 30, overridden: false })
    expect(item(r.body, 'rate.perDay')).toMatchObject({ value: 800, default: 800 })
    expect(item(r.body, 'rate.perMinute')).toMatchObject({ value: 20, default: 20, min: 1 })
    expect(item(r.body, 'quarantine.fanoutWindowSeconds')).toMatchObject({ value: 60, unit: '秒' })
    expect(r.body).toMatchObject({ updatedAt: null, updatedBy: null })
  })

  it('改熔断条数：马上生效（不重启、不改配置文件）；显示改过、默认值还在；审计记改前改后和管理员', async () => {
    const { rig, send } = await pair()
    const token = await admin(rig)
    const r = await patch(rig, token, { 'breaker.maxMessages': 3 }, '测试环境收紧一点')
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, changed: ['breaker.maxMessages'], updatedBy: 'lilei' })
    expect(item(r.body, 'breaker.maxMessages')).toMatchObject({ value: 3, default: 20, overridden: true })
    for (let i = 1; i <= 3; i += 1) expect((await send(i)).isError).toBe(false)
    expect((await send(4)).data.code).toBe('PING_PONG_BREAKER') // 第 4 条就按新的上限拦
    const audit = (await rig.m.audit.read()).filter(e => e.kind === 'admin.settings.updated')
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ admin: 'lilei', section: 'limits', before: { 'breaker.maxMessages': 20 }, after: { 'breaker.maxMessages': 3 }, reason: '测试环境收紧一点' })
  })

  it('改熔断窗口、每分钟 / 每天上限、重复正文、群发：各自马上生效', async () => {
    const { rig, b } = await pair()
    const token = await admin(rig)
    await patch(rig, token, { 'rate.perMinute': 2 })
    const say = (text: string, to = 'bot-b') => b['bot-a']!.call('notify', { to, body: text })
    expect((await say('一')).isError).toBe(false)
    expect((await say('二')).isError).toBe(false)
    expect((await say('三')).data.code).toBe('RATE_LIMITED')
    await reset(rig, token, { keys: ['rate.perMinute'] })
    rig.clock.ms += 2 * MIN
    await patch(rig, token, { 'rate.perDay': 5 })
    for (let i = 3; i <= 5; i += 1) await say(`第 ${i} 条`)
    expect((await say('第 6 条')).data.code).toBe('RATE_LIMITED')
    expect((await say('第 6 条')).data.message).toContain('每天最多 5 条')
    await reset(rig, token)
    // 重复正文：改成 2 条就隔离
    rig.clock.ms += 2 * MIN
    await patch(rig, token, { 'quarantine.repeatCount': 2 })
    expect((await b['bot-b']!.call('notify', { to: 'bot-a', body: '一模一样' })).isError).toBe(false)
    expect((await b['bot-b']!.call('notify', { to: 'bot-a', body: '一模一样' })).data.code).toBe('PAUSED')
    expect((await rig.m.audit.read()).some(e => e.kind === 'bot.quarantine')).toBe(true)
  })

  it('群发规则可改：发给 2 个不同对象就隔离；窗口改成 5 秒后过了窗口就不算', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['bot-a', 'dev'], ['bot-b', 'dev'], ['bot-c', 'dev']])
    const token = await admin(rig)
    await patch(rig, token, { 'quarantine.fanoutCount': 2, 'quarantine.fanoutWindowSeconds': 5 })
    expect((await b['bot-a']!.call('notify', { to: 'bot-b', body: '你好 b' })).isError).toBe(false)
    rig.clock.ms += 6_000 // 过了 5 秒窗口
    expect((await b['bot-a']!.call('notify', { to: 'bot-c', body: '你好 c' })).isError).toBe(false)
    expect((await b['bot-a']!.call('notify', { to: 'bot-b', body: '再给 b' })).data.code).toBe('PAUSED') // 窗口里已经有 c 和 b 两个对象
  })

  it('改成和默认值一样 = 不再算改过；null 或「恢复默认」马上回到默认值；全部恢复默认；没变化不写审计', async () => {
    const { rig, send } = await pair()
    const token = await admin(rig)
    await patch(rig, token, { 'breaker.maxMessages': 3, 'breaker.windowMinutes': 5 })
    expect(rig.m.mailbox.limits).toMatchObject({ maxPairMessages: 3, pairWindowMs: 5 * MIN })
    const same = await patch(rig, token, { 'breaker.windowMinutes': 10 }) // 和默认值一样
    expect(item(same.body, 'breaker.windowMinutes')).toMatchObject({ value: 10, overridden: false })
    expect(same.body.changed).toEqual(['breaker.windowMinutes'])
    const one = await patch(rig, token, { 'breaker.maxMessages': null })
    expect(item(one.body, 'breaker.maxMessages')).toMatchObject({ value: 20, overridden: false })
    expect(await rig.m.store.systemSettings.get('limits')).toBeUndefined() // 全是默认：库里的记录也删掉
    const before = (await rig.m.audit.read()).filter(e => e.kind === 'admin.settings.updated').length
    const nothing = await reset(rig, token) // 本来就是默认：没变化
    expect(nothing.body.changed).toEqual([])
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.settings.updated').length).toBe(before)
    await patch(rig, token, { 'rate.perMinute': 5, 'rate.perDay': 50 })
    const all = await reset(rig, token, { reason: '都撤掉' })
    expect(all.body.changed.sort()).toEqual(['rate.perDay', 'rate.perMinute'])
    expect(all.body.settings.every((s: { overridden: boolean }) => !s.overridden)).toBe(true)
    expect(rig.m.mailbox.limits).toMatchObject({ maxPerMinute: 20, maxPerDay: 500 })
    const last = (await rig.m.audit.read()).filter(e => e.kind === 'admin.settings.updated').at(-1)
    expect(last).toMatchObject({ admin: 'lilei', before: { 'rate.perMinute': 5, 'rate.perDay': 50 }, after: { 'rate.perMinute': 20, 'rate.perDay': 500 }, reason: '都撤掉' })
    for (let i = 1; i <= 20; i += 1) expect((await send(i)).isError).toBe(false) // 回到默认的 20 条
  })

  it('改动存在数据库里：母体重启以后还在；配置里的默认值变了，没改过的跟着变，改过的不变', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    await patch(rig, token, { 'breaker.maxMessages': 7, 'rate.perDay': 123 })
    const dbPath = join(rig.dir, 'mothership.db')
    const collab = rig.m.collab.config
    await rig.m.close()
    const again = await startMothership({ dbPath, collab, limits: { maxPerDay: 900, maxPerMinute: 25 } })
    try {
      expect(again.mailbox.limits).toMatchObject({ maxPairMessages: 7, maxPerDay: 123, maxPerMinute: 25 })
      const t2 = (await again.adminTokens.create('lilei2')).token
      const r = await fetch(`${again.url}/admin/v1/settings/limits`, { headers: { authorization: `Bearer ${t2}` } })
      const body = (await r.json()) as any
      expect(item(body, 'breaker.maxMessages')).toMatchObject({ value: 7, default: 20, overridden: true })
      expect(item(body, 'rate.perDay')).toMatchObject({ value: 123, default: 900, overridden: true })
      expect(item(body, 'rate.perMinute')).toMatchObject({ value: 25, default: 25, overridden: false })
    } finally {
      await again.close()
    }
  })

  it('不合法的值整批拒绝（不会改一半）：不认识的项、不是整数、超出范围、没有要改的项、理由太长', async () => {
    const { rig, send } = await pair()
    const token = await admin(rig)
    const bad = async (values: unknown, reason?: string) => (await patch(rig, token, values, reason)).status
    expect(await bad({ 'breaker.maxMessages': 5, 'nope.x': 1 })).toBe(400)
    expect(await bad({ 'breaker.maxMessages': 2.5 })).toBe(400)
    expect(await bad({ 'breaker.maxMessages': '5' })).toBe(400)
    expect(await bad({ 'breaker.maxMessages': 1 })).toBe(400) // 至少 2
    expect(await bad({ 'breaker.maxMessages': 5, 'breaker.windowMinutes': 0 })).toBe(400)
    expect(await bad({ 'quarantine.repeatCount': 1 })).toBe(400)
    expect(await bad({ 'rate.perDay': 100_001 })).toBe(400)
    expect(await bad({})).toBe(400)
    expect(await bad([1])).toBe(400)
    expect(await bad({ 'rate.perDay': 5 }, 'x'.repeat(301))).toBe(400)
    expect((await api(rig, 'PATCH', '/admin/v1/settings/limits', { token, body: {} })).status).toBe(400) // 没有 values
    expect((await reset(rig, token, { keys: ['nope'] })).status).toBe(400)
    expect((await reset(rig, token, { keys: 'rate.perDay' })).status).toBe(400)
    expect(rig.m.mailbox.limits.maxPairMessages).toBe(20) // 一项都没改
    expect(rig.m.mailbox.limits.maxPerDay).toBe(500)
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.settings.updated')).toHaveLength(0)
    expect((await send(1)).isError).toBe(false)
  })

  it('只有管理员能看、能改：没带令牌、bot 令牌都是 401', async () => {
    const { rig } = await pair()
    expect((await api(rig, 'GET', '/admin/v1/settings/limits')).status).toBe(401)
    expect((await api(rig, 'PATCH', '/admin/v1/settings/limits', { token: rig.tokens.get('bot-a')!, body: { values: { 'rate.perDay': 5 } } })).status).toBe(401)
    expect((await api(rig, 'POST', '/admin/v1/settings/limits/reset', { body: {} })).status).toBe(401)
    expect(rig.m.mailbox.limits.maxPerDay).toBe(500)
  })

  it('配置文件 mothership.limits 是默认值；不合法（不认识的键、太小）启动前就报错', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'limits-'))
    try {
      const load = (limits: unknown) => {
        const configPath = join(dir, 'c.json')
        writeFileSync(configPath, JSON.stringify({ mothership: { limits } }))
        return loadMothershipSettings({ configPath })
      }
      expect(load({ maxPairMessages: 12, pairWindowMs: 300_000 }).limits).toEqual({ maxPairMessages: 12, pairWindowMs: 300_000 })
      expect(load(undefined).limits).toEqual({})
      expect(() => load({ maxPairMessages: 1 })).toThrow()
      expect(() => load({ pairWindowMs: 1000 })).toThrow()
      expect(() => load({ maxHop: 9 })).toThrow() // 只能配这几项
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
