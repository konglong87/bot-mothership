import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import { shortId, slugOwner, suggestBotId, suggestOwnerId } from '../src/ids.ts'
import { MIGRATIONS, SqliteStore } from '../src/store/sqlite.ts'
import { StoreConflictError } from '../src/store/types.ts'
import { api, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const HOUR = 3_600_000
const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')) as { version: string }
const admin = async (rig: Rig, name = 'lilei') => (await rig.m.adminTokens.create(name)).token

const apply = (rig: Rig, over: Record<string, unknown> = {}, applicant: Record<string, unknown> | null = { personName: '张三', machine: '张三的 MacBook' }) =>
  api(rig, 'POST', '/v1/device/start', { body: { client: { name: 'dsh-plugin', version: '0.4.0' }, localBotId: 'local-1', mode: 'apply', ...(applicant ? { applicant } : {}), profile: { displayName: '张三的助手', role: 'dev' }, ...over } })
const poll = (rig: Rig, deviceCode: string) => api(rig, 'POST', '/v1/device/token', { body: { deviceCode } })
const devices = async (rig: Rig, token: string, status = 'pending') => (await api(rig, 'GET', `/admin/v1/devices?status=${status}`, { token })).body.devices as Array<Record<string, any>>
const approve = (rig: Rig, token: string, userCode: string, body: Record<string, unknown>) => api(rig, 'POST', `/admin/v1/devices/${userCode}/approve`, { token, body })
const deny = (rig: Rig, token: string, userCode: string, body: Record<string, unknown> = {}) => api(rig, 'POST', `/admin/v1/devices/${userCode}/deny`, { token, body })
const createInvite = (rig: Rig, token: string, body: Record<string, unknown>) => api(rig, 'POST', '/admin/v1/invites', { token, body })
const invites = async (rig: Rig, token: string) => (await api(rig, 'GET', '/admin/v1/invites', { token })).body.invites as Array<Record<string, any>>
const redeem = (rig: Rig, body: unknown) => api(rig, 'POST', '/v1/invites/redeem', { body })
const TOKEN_BODY_KEYS = ['botId', 'expiresAt', 'owner', 'ownerName', 'role', 'token', 'trust']

describe('自动编号（ids.ts）', () => {
  it('ASCII 名字 → 小写连字符；有汉字 → m-xxxx（同一个 seed 永远同一个）；撞了加后缀 / 换 seed', async () => {
    expect(slugOwner('Zhang San')).toBe('zhang-san')
    expect(slugOwner('  Li_Lei!! ')).toBe('li-lei')
    expect(slugOwner('张三')).toBeNull()
    expect(slugOwner('小李 Bob')).toBeNull()
    expect(slugOwner('!!!')).toBeNull()
    expect(shortId('seed-1')).toMatch(/^m-[0-9a-z]{4}$/)
    expect(shortId('seed-1')).toBe(shortId('seed-1'))
    expect(shortId('seed-1')).not.toBe(shortId('seed-2'))
    expect(await suggestOwnerId('Alice', 's', async () => false)).toBe('alice')
    expect(await suggestOwnerId('Alice', 's', async id => id === 'alice' || id === 'alice-2')).toBe('alice-3')
    expect(await suggestOwnerId('张三', 's', async () => false)).toBe(shortId('s'))
    expect(await suggestOwnerId('张三', 's', async id => id === shortId('s'))).toBe(shortId('s#1'))
    expect(await suggestBotId('alice', async () => false)).toBe('alice-bot')
    expect(await suggestBotId('alice', async id => id === 'alice-bot')).toBe('alice-bot-2')
    expect(slugOwner('x'.repeat(80))!.length).toBeLessThanOrEqual(40)
  })
})

describe('GET /v1/public/info：不用令牌，只有名字、角色、是否开放申请、会话日志开关、版本', () => {
  it('默认名字「母舰」；角色只有 key 和 label；版本是包版本；POST 405', async () => {
    const rig = await startRig()
    const r = await api(rig, 'GET', '/v1/public/info')
    expect(r.status).toBe(200)
    expect(Object.keys(r.body).sort()).toEqual(['applyEnabled', 'features', 'name', 'promptAiReplies', 'promptLog', 'roles', 'version'])
    expect(r.body).toMatchObject({ name: '母舰', applyEnabled: true, version: pkg.version, features: ['panel', 'memory-snapshot', 'auto-join', 'tasks'] })
    expect(r.body.roles.length).toBeGreaterThan(0)
    for (const role of r.body.roles) expect(Object.keys(role).sort()).toEqual(['key', 'label'])
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect((await api(rig, 'POST', '/v1/public/info', { body: {} })).status).toBe(405)
  })

  it('品牌名字生效；关掉申请后 applyEnabled 是 false；不泄露任何 bot、人、主人、邀请', async () => {
    const rig = await startRig({ branding: { name: '星河协作台' }, deviceLimits: { applyEnabled: false } })
    await rig.add('secret-bot', 'dev', 'local', 'secret-owner')
    const token = await admin(rig)
    await createInvite(rig, token, { owner: 'invitee', role: 'dev' })
    const r = await api(rig, 'GET', '/v1/public/info')
    expect(r.body).toMatchObject({ name: '星河协作台', applyEnabled: false })
    const raw = JSON.stringify(r.body)
    for (const secret of ['secret-bot', 'secret-owner', 'invitee', 'INV-', 'msi_', 'lilei']) expect(raw).not.toContain(secret)
  })
})

describe('申请加入（mode: apply）+ 管理员审核', () => {
  it('完整流程：start 200（期限 24 小时）→ 轮询 428 → 后台看到申请人、电脑名、建议的编号 → 一键批准 → 领到令牌（和设备码一样的 body，只一次）→ 令牌能用', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const s = await apply(rig)
    expect(s.status).toBe(200)
    expect(s.headers.get('cache-control')).toBe('no-store')
    expect(Object.keys(s.body).sort()).toEqual(['deviceCode', 'expiresIn', 'interval', 'userCode'])
    expect(s.body).toMatchObject({ expiresIn: 86_400, interval: 3 })
    expect((await poll(rig, s.body.deviceCode)).status).toBe(428)
    expect((await poll(rig, s.body.deviceCode)).body.error).toBe('authorization_pending')

    const [d] = await devices(rig, token)
    expect(d).toMatchObject({ userCode: s.body.userCode, mode: 'apply', applicantName: '张三', machine: '张三的 MacBook', displayName: '张三的助手', role: 'dev', inviteId: null, denyReason: null, status: 'pending' })
    expect(d!.suggested).toMatchObject({ owner: expect.stringMatching(/^m-[0-9a-z]{4}$/), ownerName: '张三', role: 'dev', sameNameOwners: [] })
    expect(d!.suggested.botId).toBe(`${d!.suggested.owner}-bot`)
    expect(d!.defaultRole).toBeTruthy()

    const ok = await approve(rig, token, s.body.userCode, { owner: d!.suggested.owner, ownerName: '张三', botId: d!.suggested.botId, role: 'dev', trust: 'local' })
    expect(ok.status).toBe(200)
    const got = await poll(rig, s.body.deviceCode)
    expect(got.status).toBe(200)
    expect(Object.keys(got.body).sort()).toEqual(TOKEN_BODY_KEYS)
    expect(got.body).toMatchObject({ botId: d!.suggested.botId, owner: d!.suggested.owner, ownerName: '张三', role: 'dev', trust: 'local', expiresAt: null })
    const again = await poll(rig, s.body.deviceCode)
    expect(again.status).toBe(410)
    expect(again.body.error).toBe('already_delivered')
    expect((await api(rig, 'GET', '/v1/me', { token: got.body.token })).body).toMatchObject({ id: d!.suggested.botId, ownerName: '张三' })
    expect(await devices(rig, token)).toHaveLength(0) // 批准后不再待批准
    expect((await devices(rig, token, 'approved'))[0]).toMatchObject({ mode: 'apply', botId: d!.suggested.botId })
  })

  it('建议的编号：ASCII 名字 → 小写连字符（zhang-san / zhang-san-bot）；已经有这个人 → zhang-san-2；同名的人列在 sameNameOwners 里', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    await rig.add('zhang-san-bot', 'dev', 'local', 'zhang-san')
    await rig.m.store.people.rename('zhang-san', 'Zhang San', new Date().toISOString())
    const s = await apply(rig, {}, { personName: 'Zhang San' })
    const [d] = await devices(rig, token)
    expect(d!.suggested).toMatchObject({ owner: 'zhang-san-2', ownerName: 'Zhang San', botId: 'zhang-san-2-bot', sameNameOwners: ['zhang-san'] })
    expect(s.status).toBe(200)
    // 稳定：再看一次还是同一个
    expect((await devices(rig, token))[0]!.suggested.owner).toBe('zhang-san-2')
  })

  it('没带角色：suggested.role 是 null，defaultRole 给默认角色（第一个不是审核的）', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    await apply(rig, { profile: { displayName: '助手' } })
    const [d] = await devices(rig, token)
    expect(d!.suggested.role).toBeNull()
    expect(d!.defaultRole).not.toBe('review')
  })

  it('拒绝：带理由 → 插件轮询 403 access_denied，body 里有 reason；没写理由就没有 reason', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const a = await apply(rig)
    expect((await deny(rig, token, a.body.userCode, { reason: '不认识你，请联系 Li Lei' })).status).toBe(200)
    const r = await poll(rig, a.body.deviceCode)
    expect(r.status).toBe(403)
    expect(r.body).toMatchObject({ error: 'access_denied', reason: '不认识你，请联系 Li Lei' })
    expect(r.body.message).toContain('不认识你')
    expect((await devices(rig, token, 'denied'))[0]).toMatchObject({ denyReason: '不认识你，请联系 Li Lei', status: 'denied' })

    const b = await apply(rig, { localBotId: 'local-2' })
    await deny(rig, token, b.body.userCode)
    const r2 = await poll(rig, b.body.deviceCode)
    expect(r2.status).toBe(403)
    expect(r2.body.error).toBe('access_denied')
    expect('reason' in r2.body).toBe(false)
    expect((await deny(rig, token, a.body.userCode, { reason: 'x'.repeat(201) })).status).toBe(400)
    expect((await deny(rig, token, 'ZZZZ-0000')).status).toBe(404)
  })

  it('过期：24 小时没人批准 → 410 expired_token；没过 24 小时还是 428；命令行设备码的期限还是 10 分钟', async () => {
    const rig = await startRig()
    const a = await apply(rig)
    rig.clock.ms += 23 * HOUR
    expect((await poll(rig, a.body.deviceCode)).status).toBe(428)
    rig.clock.ms += 2 * HOUR
    const r = await poll(rig, a.body.deviceCode)
    expect(r.status).toBe(410)
    expect(r.body.error).toBe('expired_token')
    const cli = await api(rig, 'POST', '/v1/device/start', { body: { client: { name: 'dsh-plugin' }, localBotId: 'x', displayName: '助手' } })
    expect(cli.body.expiresIn).toBe(600)
    expect((await devices(rig, await admin(rig), 'all')).find(d => d.userCode === cli.body.userCode)).toMatchObject({ mode: 'cli', applicantName: null, suggested: null })
  })

  it('期限可配：applyTtlMs；批准在期限内才行（过期了批准 → 409）', async () => {
    const rig = await startRig({ deviceLimits: { applyTtlMs: 2 * HOUR } })
    const token = await admin(rig)
    const a = await apply(rig)
    expect(a.body.expiresIn).toBe(7200)
    rig.clock.ms += 3 * HOUR
    const r = await approve(rig, token, a.body.userCode, { owner: 'zhangsan', botId: 'zhangsan-bot', role: 'dev' })
    expect(r.status).toBe(409)
  })

  it('同时等着审核的上限（默认 50，可配）：超过 → 429 apply_full；处理掉一个又能申请；命令行设备码不受这个上限管', async () => {
    const rig = await startRig({ deviceLimits: { applyMaxPending: 2, startsPerMinute: 100, applyPerIpPerMinute: 100, applyPerIpPerHour: 100 } })
    const token = await admin(rig)
    const first = await apply(rig, { localBotId: 'a1' })
    expect((await apply(rig, { localBotId: 'a2' })).status).toBe(200)
    const full = await apply(rig, { localBotId: 'a3' })
    expect(full.status).toBe(429)
    expect(full.body.error).toBe('apply_full')
    expect((await api(rig, 'POST', '/v1/device/start', { body: { client: { name: 'dsh-plugin' }, localBotId: 'cli', displayName: '助手' } })).status).toBe(200)
    await deny(rig, token, first.body.userCode)
    expect((await apply(rig, { localBotId: 'a4' })).status).toBe(200)
  })

  it('默认上限是 50', async () => {
    const rig = await startRig()
    expect(rig.m.deviceLogin.limits).toMatchObject({ applyPerIpPerHour: 30, applyPerIpPerMinute: 10, applyMaxPending: 50, applyTtlMs: 24 * HOUR, applyEnabled: true })
  })

  it('按来源地址限速：每分钟 applyPerIpPerMinute、每小时 applyPerIpPerHour；超过 → 429 rate_limited，message 是人话（窗口过了又行）；命令行设备码仍用 startsPerMinute，两边互不占额', async () => {
    const rig = await startRig({ deviceLimits: { startsPerMinute: 100, applyPerIpPerMinute: 3, applyPerIpPerHour: 4, applyMaxPending: 100 } })
    for (let i = 0; i < 3; i += 1) expect((await apply(rig, { localBotId: `l${i}` })).status).toBe(200)
    const limited = await apply(rig, { localBotId: 'l4' })
    expect(limited.status).toBe(429)
    expect(limited.body.error).toBe('rate_limited')
    expect(limited.body.message).toBe('申请太频繁，请过几分钟再试或联系管理员')
    // 命令行设备码不受申请限速影响
    expect((await api(rig, 'POST', '/v1/device/start', { body: { client: { name: 'dsh-plugin' }, localBotId: 'cli', displayName: '助手' } })).status).toBe(200)
    rig.clock.ms += 61_000
    expect((await apply(rig, { localBotId: 'l5' })).status).toBe(200) // 第 4 次（本小时）
    rig.clock.ms += 61_000
    const hourly = await apply(rig, { localBotId: 'l6' }) // 第 5 次：超过每小时 4 次
    expect(hourly.status).toBe(429)
    expect(hourly.body.error).toBe('rate_limited')
    rig.clock.ms += HOUR
    expect((await apply(rig, { localBotId: 'l7' })).status).toBe(200)
  })

  it('不开放（applyEnabled: false）：新申请 403 apply_disabled，邀请链接不受影响', async () => {
    const rig = await startRig({ deviceLimits: { applyEnabled: false } })
    const token = await admin(rig)
    const r = await apply(rig)
    expect(r.status).toBe(403)
    expect(r.body.error).toBe('apply_disabled')
    const inv = await createInvite(rig, token, { owner: 'zhangsan', role: 'dev' })
    expect((await redeem(rig, { code: inv.body.code })).status).toBe(200)
  })

  it('不合法的请求 400：缺 applicant / 名字空 / 名字太长 / 控制字符 / 角色不在清单里', async () => {
    const rig = await startRig({ deviceLimits: { startsPerMinute: 100 } })
    expect((await apply(rig, {}, null)).status).toBe(400)
    expect((await apply(rig, {}, { personName: '' })).status).toBe(400)
    expect((await apply(rig, {}, { personName: '长'.repeat(33) })).status).toBe(400)
    expect((await apply(rig, {}, { personName: '张\u001b[31m三' })).status).toBe(400)
    expect((await apply(rig, {}, { personName: '张三', machine: 'm'.repeat(61) })).status).toBe(400)
    expect((await apply(rig, { profile: { displayName: '助手', role: 'boss' } })).status).toBe(400)
    expect(await rig.m.store.devices.countOpen(new Date(rig.clock.ms).toISOString())).toBe(0)
  })

  it('没带 bot 名字也行：默认「<名字> 的 DS Bot」；电脑名可不填', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    await apply(rig, { profile: undefined }, { personName: '李四' })
    const [d] = await devices(rig, token)
    expect(d).toMatchObject({ displayName: '李四 的 DS Bot', machine: null })
  })

  it('新申请通知管理员收件箱（含申请人、电脑名、短码）；审计 device.start（mode: apply）', async () => {
    const rig = await startRig()
    const a = await apply(rig)
    await new Promise(r => setTimeout(r, 100))
    const inbox = await rig.m.store.messages.search({ toPerson: true, limit: 20 })
    const note = inbox.find(m => m.body.includes('加入申请'))
    expect(note).toBeTruthy()
    expect(note!.recipient).toBe('person:admin')
    expect(note!.body).toContain('张三')
    expect(note!.body).toContain('张三的 MacBook')
    expect(note!.body).toContain(a.body.userCode)
    const e = (await rig.m.audit.read()).find(x => x.kind === 'device.start')!
    expect(e).toMatchObject({ mode: 'apply', applicant: '张三', machine: '张三的 MacBook' })
  })

  it('同名同姓的人再申请：建议的编号不重复（各自一个人）；管理员也可以改成已有的编号（换电脑）', async () => {
    const rig = await startRig({ deviceLimits: { startsPerMinute: 100, applyPerIpPerMinute: 100, applyPerIpPerHour: 100 } })
    const token = await admin(rig)
    const a = await apply(rig, { localBotId: 'a' }, { personName: '王五' })
    const [d1] = await devices(rig, token)
    await approve(rig, token, a.body.userCode, { owner: d1!.suggested.owner, ownerName: '王五', botId: d1!.suggested.botId, role: 'dev' })
    await apply(rig, { localBotId: 'b' }, { personName: '王五' })
    const [d2] = await devices(rig, token)
    expect(d2!.suggested.owner).not.toBe(d1!.suggested.owner) // 另一个人：编号不撞
    expect(d2!.suggested.sameNameOwners).toEqual([d1!.suggested.owner])
  })
})

describe('群邀请：maxUses / requireApproval', () => {
  it('生成：maxUses 2～100，不用填主人和 bot 编号（填了 400）；列表里 owner 是 null，有 maxUses / useCount / requireApproval / uses；审计带 maxUses', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const r = await createInvite(rig, token, { role: 'dev', maxUses: 5, note: '前端组' })
    expect(r.status).toBe(201)
    expect(Object.keys(r.body).sort()).toEqual(['code', 'expiresAt', 'id', 'link'])
    expect(r.body.link).toBe(`${rig.url}/join/${r.body.code}`)
    const [i] = await invites(rig, token)
    expect(i).toMatchObject({ id: r.body.id, status: 'pending', owner: null, ownerName: null, botId: null, maxUses: 5, useCount: 0, requireApproval: false, uses: [], role: 'dev', note: '前端组' })
    expect((await rig.m.audit.read()).find(e => e.kind === 'admin.invite.created')).toMatchObject({ maxUses: 5, role: 'dev' })
    for (const extra of [{ owner: 'zhangsan' }, { ownerName: '张三' }, { botId: 'x-bot' }]) expect((await createInvite(rig, token, { role: 'dev', maxUses: 5, ...extra })).status).toBe(400)
    for (const maxUses of [0, 101, 1.5, '3', -2]) expect((await createInvite(rig, token, { role: 'dev', maxUses })).status, `maxUses ${maxUses}`).toBe(400)
    expect((await createInvite(rig, token, { role: 'dev', maxUses: 100 })).status).toBe(201)
    expect((await createInvite(rig, token, { role: 'dev', maxUses: 5, requireApproval: 'yes' })).status).toBe(400)
    expect((await createInvite(rig, token, { role: 'review', maxUses: 5 })).status).toBe(400) // 审核角色只能托管 bot
    // maxUses 默认 1 = 原来的一次性邀请，主人必填
    expect((await createInvite(rig, token, { role: 'dev' })).status).toBe(400)
    const single = await createInvite(rig, token, { role: 'dev', owner: 'one', maxUses: 1 })
    expect(single.status).toBe(201)
    expect((await invites(rig, token)).find(x => x.id === single.body.id)).toMatchObject({ owner: 'one', maxUses: 1, useCount: 0, requireApproval: false })
  })

  it('兑换（不用审核）：必须带 personName（缺 → 400 person_name_required）；主人和 bot 编号自动生成；每个人各一个 bot；用满 → 410 invite_used', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const inv = await createInvite(rig, token, { role: 'dev', maxUses: 3 })
    const none = await redeem(rig, { code: inv.body.code })
    expect(none.status).toBe(400)
    expect(none.body.error).toBe('person_name_required')
    expect((await invites(rig, token))[0]).toMatchObject({ useCount: 0 }) // 失败不占名额

    const a = await redeem(rig, { code: inv.body.code, personName: 'Alice Smith', machine: 'alice-mac' })
    expect(a.status).toBe(200)
    expect(Object.keys(a.body).sort()).toEqual(TOKEN_BODY_KEYS)
    expect(a.body).toMatchObject({ owner: 'alice-smith', ownerName: 'Alice Smith', botId: 'alice-smith-bot', role: 'dev', trust: 'local', expiresAt: null })
    const b = await redeem(rig, { code: inv.body.code, personName: '张三', name: '张三的助手' })
    expect(b.status).toBe(200)
    expect(b.body.owner).toMatch(/^m-[0-9a-z]{4}$/)
    expect(b.body).toMatchObject({ ownerName: '张三', botId: `${b.body.owner}-bot` })
    const c = await redeem(rig, { code: inv.body.code, personName: 'Alice Smith' }) // 同名：另一个人，编号不撞
    expect(c.status).toBe(200)
    expect(c.body).toMatchObject({ owner: 'alice-smith-2', ownerName: 'Alice Smith', botId: 'alice-smith-2-bot' })
    const full = await redeem(rig, { code: inv.body.code, personName: '李四' })
    expect(full.status).toBe(410)
    expect(full.body.error).toBe('invite_used')

    expect((await rig.m.registry.get(b.body.botId))).toMatchObject({ displayName: '张三的助手', owner: b.body.owner })
    expect((await rig.m.registry.ownerNames()).get(b.body.owner)).toBe('张三')
    const [i] = await invites(rig, token)
    expect(i).toMatchObject({ status: 'used', useCount: 3, maxUses: 3 })
    expect(i!.uses.map((u: any) => [u.personName, u.botId, u.pending])).toEqual([['Alice Smith', 'alice-smith-bot', false], ['张三', b.body.botId, false], ['Alice Smith', 'alice-smith-2-bot', false]])
    // 每个令牌都能用
    for (const x of [a, b, c]) expect((await api(rig, 'GET', '/v1/me', { token: x.body.token })).status).toBe(200)
    // 审计
    const used = (await rig.m.audit.read()).filter(e => e.kind === 'invite.used')
    expect(used).toHaveLength(3)
    expect(used[0]).toMatchObject({ group: true, bot: 'alice-smith-bot' })
    expect((await rig.m.audit.read()).filter(e => e.kind === 'bot.register' && e.via === 'invite')).toHaveLength(3)
  })

  it('一次性邀请不要求 personName（照旧）；填了也不影响（主人是邀请里定的）', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const inv = await createInvite(rig, token, { owner: 'zhangsan', role: 'dev' })
    const r = await redeem(rig, { code: inv.body.code, personName: '别人' })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ owner: 'zhangsan', botId: 'zhangsan-bot' })
  })

  it('并发：名额 3、同时 8 个人兑换 → 恰好 3 个成功、5 个 410；bot 和人各 3 个，useCount = 3', async () => {
    const rig = await startRig({ inviteLimits: { redeemsPerWindow: 1000 } })
    const token = await admin(rig)
    const inv = await createInvite(rig, token, { role: 'dev', maxUses: 3 })
    const results = await Promise.all(Array.from({ length: 8 }, (_, n) => redeem(rig, { code: inv.body.code, personName: `Person ${n}` })))
    expect(results.filter(r => r.status === 200)).toHaveLength(3)
    expect(results.filter(r => r.status === 410).map(r => r.body.error)).toEqual(Array(5).fill('invite_used'))
    expect((await rig.m.registry.list()).filter(b => b.status === 'active')).toHaveLength(3)
    expect((await invites(rig, token))[0]).toMatchObject({ useCount: 3, status: 'used' })
    expect(new Set(results.filter(r => r.status === 200).map(r => r.body.owner)).size).toBe(3)
  })

  it('过期 → 410 invite_expired；作废 → 410 invite_revoked（已用掉的名额不退，作废后剩下的名额也不能用）；用满的不能作废', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const inv = await createInvite(rig, token, { role: 'dev', maxUses: 3, ttlHours: 1 })
    expect((await redeem(rig, { code: inv.body.code, personName: 'A1' })).status).toBe(200)
    expect((await api(rig, 'DELETE', `/admin/v1/invites/${inv.body.id}`, { token })).status).toBe(200)
    const revoked = await redeem(rig, { code: inv.body.code, personName: 'A2' })
    expect(revoked.status).toBe(410)
    expect(revoked.body.error).toBe('invite_revoked')
    expect((await invites(rig, token))[0]).toMatchObject({ status: 'revoked', useCount: 1 })
    const inv2 = await createInvite(rig, token, { role: 'dev', maxUses: 2, ttlHours: 1 })
    expect((await redeem(rig, { code: inv2.body.code, personName: 'B1' })).status).toBe(200)
    rig.clock.ms += 2 * HOUR
    expect((await redeem(rig, { code: inv2.body.code, personName: 'B2' })).body.error).toBe('invite_expired')
    const inv3 = await createInvite(rig, token, { role: 'dev', maxUses: 2 })
    await redeem(rig, { code: inv3.body.code, personName: 'C1' })
    await redeem(rig, { code: inv3.body.code, personName: 'C2' })
    expect((await api(rig, 'DELETE', `/admin/v1/invites/${inv3.body.id}`, { token })).status).toBe(409)
  })

  it('用群邀请接入的 bot 照样可以吊销；吊销后编号不再被占着（不会影响别人）', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const inv = await createInvite(rig, token, { role: 'dev', maxUses: 2 })
    const a = await redeem(rig, { code: inv.body.code, personName: 'Alice' })
    expect((await api(rig, 'POST', `/admin/v1/bots/${a.body.botId}/revoke`, { token, body: {} })).status).toBe(200)
    expect((await api(rig, 'GET', '/v1/me', { token: a.body.token })).status).toBe(401)
    const b = await redeem(rig, { code: inv.body.code, personName: 'Alice' })
    expect(b.status).toBe(200) // 吊销过的编号算占用，所以新的人拿到的是 alice-2
    expect(b.body.botId).toBe('alice-2-bot')
  })

  it('要审核的群邀请：兑换 202 {deviceCode, interval, expiresIn}（没有令牌）；占一个名额；轮询 428；后台「待批准」里标明来自哪个群邀请；批准后领令牌、uses 里补上 bot', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const inv = await createInvite(rig, token, { role: 'dev', maxUses: 2, requireApproval: true, note: '前端组' })
    expect((await redeem(rig, { code: inv.body.code })).body.error).toBe('person_name_required')
    const r = await redeem(rig, { code: inv.body.code, personName: '赵六', machine: '赵六的 Mac', name: '赵六的助手' })
    expect(r.status).toBe(202)
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect(Object.keys(r.body).sort()).toEqual(['deviceCode', 'expiresIn', 'interval'])
    expect(r.body).toMatchObject({ expiresIn: 86_400, interval: 3 })
    expect((await poll(rig, r.body.deviceCode)).status).toBe(428)
    expect(await rig.m.registry.list()).toHaveLength(0) // 还没批准，没有 bot

    const [i] = await invites(rig, token)
    expect(i).toMatchObject({ requireApproval: true, useCount: 1, status: 'pending' })
    expect(i!.uses).toEqual([expect.objectContaining({ personName: '赵六', botId: null, pending: true })])

    const [d] = await devices(rig, token)
    expect(d).toMatchObject({ mode: 'apply', applicantName: '赵六', machine: '赵六的 Mac', inviteId: inv.body.id, inviteNote: '前端组', displayName: '赵六的助手', role: 'dev' })
    expect(d!.suggested).toMatchObject({ ownerName: '赵六', role: 'dev' })
    const ok = await approve(rig, token, d!.userCode, { owner: d!.suggested.owner, ownerName: '赵六', botId: d!.suggested.botId, role: 'dev' })
    expect(ok.status).toBe(200)
    const got = await poll(rig, r.body.deviceCode)
    expect(got.status).toBe(200)
    expect(Object.keys(got.body).sort()).toEqual(TOKEN_BODY_KEYS)
    expect((await invites(rig, token))[0]!.uses).toEqual([expect.objectContaining({ personName: '赵六', botId: d!.suggested.botId, pending: false })])
    // 通知管理员（带群邀请编号）
    await new Promise(res => setTimeout(res, 100))
    expect((await rig.m.store.messages.search({ toPerson: true, limit: 20 })).some(m => m.body.includes('加入申请') && m.body.includes(inv.body.id))).toBe(true)
  })

  it('要审核的群邀请被拒绝：名额还回去（useCount 减一），插件轮询 403 带理由；还能再给别人用', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const inv = await createInvite(rig, token, { role: 'dev', maxUses: 1 + 1, requireApproval: true })
    const a = await redeem(rig, { code: inv.body.code, personName: 'A' })
    const b = await redeem(rig, { code: inv.body.code, personName: 'B' })
    expect((await redeem(rig, { code: inv.body.code, personName: 'C' })).status).toBe(410) // 满了
    const pending = await devices(rig, token)
    const dA = pending.find(d => d.applicantName === 'A')!
    await deny(rig, token, dA.userCode, { reason: '不是我们组的' })
    expect((await poll(rig, a.body.deviceCode)).body).toMatchObject({ error: 'access_denied', reason: '不是我们组的' })
    expect((await invites(rig, token))[0]).toMatchObject({ useCount: 1, status: 'pending' })
    expect((await invites(rig, token))[0]!.uses.map((u: any) => u.personName)).toEqual(['B'])
    expect((await redeem(rig, { code: inv.body.code, personName: 'C' })).status).toBe(202)
    expect((await poll(rig, b.body.deviceCode)).status).toBe(428)
  })

  it('一次性邀请 + 要审核：主人和 bot 编号用邀请里定的（建议里就是它们）；批准后 usedBotId 补上；拒绝后邀请又能用', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const inv = await createInvite(rig, token, { owner: 'zhangsan', ownerName: '张三', role: 'dev', requireApproval: true })
    const r = await redeem(rig, { code: inv.body.code })
    expect(r.status).toBe(202)
    expect((await redeem(rig, { code: inv.body.code })).body.error).toBe('invite_used') // 名额占着
    const [d] = await devices(rig, token)
    expect(d!.suggested).toMatchObject({ owner: 'zhangsan', botId: 'zhangsan-bot', ownerName: '张三' })
    await deny(rig, token, d!.userCode)
    expect((await invites(rig, token))[0]).toMatchObject({ status: 'pending', useCount: 0, usedAt: null })
    const again = await redeem(rig, { code: inv.body.code })
    expect(again.status).toBe(202)
    const [d2] = await devices(rig, token)
    await approve(rig, token, d2!.userCode, { owner: 'zhangsan', ownerName: '张三', botId: 'zhangsan-bot', role: 'dev' })
    expect((await poll(rig, again.body.deviceCode)).status).toBe(200)
    expect((await invites(rig, token))[0]).toMatchObject({ status: 'used', usedBotId: 'zhangsan-bot', useCount: 1 })
  })

  it('等着审核的申请太多（apply_full）时兑换失败 → 429，名额不被占；不用审核的群邀请不受影响', async () => {
    const rig = await startRig({ deviceLimits: { applyMaxPending: 1 }, inviteLimits: { redeemsPerWindow: 100 } })
    const token = await admin(rig)
    const inv = await createInvite(rig, token, { role: 'dev', maxUses: 5, requireApproval: true })
    expect((await redeem(rig, { code: inv.body.code, personName: 'A' })).status).toBe(202)
    const full = await redeem(rig, { code: inv.body.code, personName: 'B' })
    expect(full.status).toBe(429)
    expect(full.body.error).toBe('apply_full')
    expect((await invites(rig, token))[0]).toMatchObject({ useCount: 1 })
    const open = await createInvite(rig, token, { role: 'dev', maxUses: 5 })
    expect((await redeem(rig, { code: open.body.code, personName: 'C' })).status).toBe(200)
  })

  it('按来源地址限速：兑换太频繁 → 429 rate_limited（群邀请也一样）', async () => {
    const rig = await startRig({ inviteLimits: { redeemsPerWindow: 2 } })
    const token = await admin(rig)
    const inv = await createInvite(rig, token, { role: 'dev', maxUses: 10 })
    expect((await redeem(rig, { code: inv.body.code, personName: 'A' })).status).toBe(200)
    expect((await redeem(rig, { code: inv.body.code, personName: 'B' })).status).toBe(200)
    const limited = await redeem(rig, { code: inv.body.code, personName: 'C' })
    expect(limited.status).toBe(429)
    expect(limited.body.error).toBe('rate_limited')
  })

  it('personName 不合法 → 400（太长、控制字符）；不占名额', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const inv = await createInvite(rig, token, { role: 'dev', maxUses: 3 })
    expect((await redeem(rig, { code: inv.body.code, personName: '长'.repeat(33) })).status).toBe(400)
    expect((await redeem(rig, { code: inv.body.code, personName: 'a\u0007b' })).status).toBe(400)
    expect((await invites(rig, token))[0]).toMatchObject({ useCount: 0 })
  })
})

describe('/join 页：三步图文、复制链接、下载插件、固定地址', () => {
  const page = async (rig: Rig, path: string) => {
    const res = await fetch(`${rig.url}${path}`)
    return { status: res.status, text: await res.text(), headers: res.headers }
  }
  const code = 'msi_' + 'A'.repeat(32)

  it('三步：装 DeepSeek Harness → 在插件页面装母舰插件 → 打开「接入母舰」粘贴链接、重启 App；有三张图、复制按钮；链接框里是这个链接；CSP 只放行自己的图和脚本', async () => {
    const rig = await startRig()
    const p = await page(rig, `/join/${code}`)
    expect(p.status).toBe(200)
    for (const text of ['DeepSeek Harness', '「插件」页面', '「母舰」插件', '「接入母舰」', '重启 App', '复制这个链接', '/join/assets/step1.svg', '/join/assets/step2.svg', '/join/assets/step3.svg']) expect(p.text).toContain(text)
    expect(p.text).toContain(`value="${rig.url}/join/${code}"`)
    expect(p.text).not.toContain('下载插件')
    expect(p.text).not.toContain('plugin.tgz')
    expect(p.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    expect(p.headers.get('cache-control')).toBe('no-store')
    expect(p.headers.get('x-robots-tag')).toContain('noindex')
  })

  it('图片和脚本：只提供清单里的文件；类型对；不存在 / 路径穿越 404；图片带自己的 CSP（里面不能跑脚本）', async () => {
    const rig = await startRig()
    for (const name of ['step1.svg', 'step2.svg', 'step3.svg']) {
      const r = await fetch(`${rig.url}/join/assets/${name}`)
      expect(r.status).toBe(200)
      expect(r.headers.get('content-type')).toBe('image/svg+xml')
      expect(r.headers.get('content-security-policy')).toContain("default-src 'none'")
      const svg = await r.text()
      expect(svg).toMatch(/^<svg /)
      expect(svg).not.toMatch(/<script|onload|href=/i)
    }
    const js = await fetch(`${rig.url}/join/assets/join.js`)
    expect(js.status).toBe(200)
    expect(js.headers.get('content-type')).toContain('text/javascript')
    expect(await js.text()).toContain('clipboard')
    for (const bad of ['nope.svg', '..%2Fpackage.json', '%2e%2e%2f%2e%2e%2fpackage.json', 'join.js%00', '']) expect((await fetch(`${rig.url}/join/assets/${bad}`)).status, bad).toBe(404)
    expect((await fetch(`${rig.url}/join/assets/step1.svg`, { method: 'POST' })).status).toBe(405)
  })

  it('没配 pluginPackagePath：没有「下载插件」按钮，/join/plugin.tgz 404', async () => {
    const rig = await startRig()
    expect((await fetch(`${rig.url}/join/plugin.tgz`)).status).toBe(404)
    expect((await page(rig, '/join/')).text).not.toContain('下载插件')
  })

  it('配了 pluginPackagePath（本地 .tgz）：页面有「下载插件」，GET /join/plugin.tgz 下载（不用令牌，字节一致，attachment）；HEAD 不带内容；文件没了就没有按钮', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'r26-plugin-'))
    try {
      const file = join(dir, 'dsh-plugin-mothership-0.4.0.tgz')
      const bytes = Buffer.from([0x1f, 0x8b, 8, 0, 1, 2, 3, 4, 255, 0, 7, 7, 7])
      writeFileSync(file, bytes)
      const rig = await startRig({ pluginPackagePath: file })
      const p = await page(rig, `/join/${code}`)
      expect(p.text).toContain('下载插件')
      expect(p.text).toContain('href="/join/plugin.tgz"')
      const r = await fetch(`${rig.url}/join/plugin.tgz`)
      expect(r.status).toBe(200)
      expect(r.headers.get('content-type')).toBe('application/gzip')
      expect(r.headers.get('content-disposition')).toBe('attachment; filename="dsh-plugin-mothership-0.4.0.tgz"')
      expect(r.headers.get('content-length')).toBe(String(bytes.length))
      expect(Buffer.from(await r.arrayBuffer()).equals(bytes)).toBe(true)
      const head = await fetch(`${rig.url}/join/plugin.tgz`, { method: 'HEAD' })
      expect(head.status).toBe(200)
      expect((await head.arrayBuffer()).byteLength).toBe(0)
      expect((await fetch(`${rig.url}/join/plugin.tgz`, { method: 'POST' })).status).toBe(405)
      rmSync(file)
      expect((await fetch(`${rig.url}/join/plugin.tgz`)).status).toBe(404)
      expect((await page(rig, `/join/${code}`)).text).not.toContain('下载插件')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('指向一个目录 / 不存在的路径：当作没配（没有按钮）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'r26-plugin-'))
    try {
      const rig = await startRig({ pluginPackagePath: dir })
      expect((await page(rig, '/join/')).text).not.toContain('下载插件')
      const rig2 = await startRig({ pluginPackagePath: join(dir, 'missing.tgz') })
      expect((await fetch(`${rig2.url}/join/plugin.tgz`)).status).toBe(404)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('固定地址：配了 publicUrl，后台生成的邀请链接和 /join 页里的链接都用它；没配按 Host 和 X-Forwarded-Proto', async () => {
    const rig = await startRig({ publicUrl: 'https://mothership.example.com/' })
    const token = await admin(rig)
    const inv = await createInvite(rig, token, { role: 'dev', maxUses: 2 })
    expect(inv.body.link).toBe(`https://mothership.example.com/join/${inv.body.code}`)
    const p = await page(rig, `/join/${inv.body.code}`)
    expect(p.text).toContain(`value="https://mothership.example.com/join/${inv.body.code}"`)
    const plain = await startRig()
    const proxied = await fetch(`${plain.url}/join/${code}`, { headers: { 'x-forwarded-proto': 'https' } })
    expect(await proxied.text()).toContain(`value="${plain.url.replace('http://', 'https://')}/join/${code}"`)
  })

  it('链接里的内容都转义：路径里有奇怪字符的页面不显示链接框（只认 msi_ + 32 个字符的路径）', async () => {
    const rig = await startRig()
    for (const path of ['/join/%22%3E%3Cscript%3Ealert(1)%3C/script%3E', '/join/msi_short', '/join/']) {
      const p = await page(rig, path)
      expect(p.status).toBe(200)
      expect(p.text).not.toContain('alert(1)')
      expect(p.text).not.toContain('id="link"')
    }
  })
})

describe('迁移 v14', () => {
  it('从 v13 的老库升上来：已使用的邀请 use_count = 1、补一条使用记录；设备请求默认 mode = cli', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'r26-mig-'))
    try {
      const path = join(dir, 'old.db')
      const db = new DatabaseSync(path)
      const run = (m: { version: number; sql: string }) => {
        db.exec(m.sql)
        db.exec(`PRAGMA user_version = ${m.version}`)
      }
      for (const m of MIGRATIONS.filter(x => x.version <= 13)) run(m)
      const ins = db.prepare('INSERT INTO invites (id, code_hash, owner, owner_name, bot_id, role, trust, note, created_by, created_at, expires_at, used_at, used_bot_id, revoked_at, revoked_by) VALUES (?, ?, ?, NULL, ?, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, NULL)')
      ins.run('INV-A', 'ha', 'zhang', 'zhang-bot', 'dev', 'local', 'boss', '2026-01-01T00:00:00.000Z', '2026-01-04T00:00:00.000Z', '2026-01-02T00:00:00.000Z', 'zhang-bot')
      ins.run('INV-B', 'hb', 'li', 'li-bot', 'dev', 'local', 'boss', '2026-01-01T00:00:00.000Z', '2026-01-04T00:00:00.000Z', null, null)
      db.prepare("INSERT INTO device_requests (id, device_code_hash, user_code, local_bot_id, display_name, created_at, expires_at, status) VALUES ('D1', 'dh', 'ABCD-0001', 'l', 'x', '2026-01-01T00:00:00.000Z', '2026-01-01T00:10:00.000Z', 'pending')").run()
      db.close()
      const store = new SqliteStore(path)
      const list = await store.invites.list(10)
      expect(list.find(i => i.id === 'INV-A')).toMatchObject({ maxUses: 1, useCount: 1, requireApproval: false, usedBotId: 'zhang-bot' })
      expect(list.find(i => i.id === 'INV-B')).toMatchObject({ maxUses: 1, useCount: 0 })
      expect((await store.invites.listUses(['INV-A', 'INV-B'])).map(u => [u.inviteId, u.botId])).toEqual([['INV-A', 'zhang-bot']])
      expect(await store.devices.getByUserCode('ABCD-0001')).toMatchObject({ mode: 'cli', applicantName: null, machine: null, inviteId: null, denyReason: null, clientKind: 'ds-bot' })
      await store.close()
      const check = new DatabaseSync(path)
      expect((check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(MIGRATIONS.at(-1)!.version)
      expect(MIGRATIONS.at(-1)!.version).toBe(24)
      check.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('命令行：群邀请、拒绝理由、配置', () => {
  it('invite create --max-uses N --require-approval：不用 --owner；列出显示 已用/上限；device deny --reason', async () => {
    const rig = await startRig()
    const cfg = join(rig.dir, 'cli-config.json')
    writeFileSync(cfg, JSON.stringify({ root: join(rig.dir, 'artifacts') }))
    rig.clock.ms = Date.now()
    const lines: string[] = []
    const run = async (...args: string[]) => {
      lines.length = 0
      const code = await runCli([...args, '--db', join(rig.dir, 'mothership.db'), '--config', cfg, '--by', 'admin1'], l => lines.push(l))
      return { code, text: lines.join('\n') }
    }
    const made = await run('invite', 'create', '--max-uses', '3', '--role', 'dev', '--require-approval', '--url', 'http://127.0.0.1:18700')
    expect(made.code).toBe(0)
    expect(made.text).toContain('多人邀请')
    expect(made.text).toContain('最多 3 人')
    expect(made.text).toContain('要管理员批准')
    const link = /http:\/\/127\.0\.0\.1:18700\/join\/(msi_[A-Za-z0-9_-]{32})/.exec(made.text)!
    expect(link).toBeTruthy()
    const r = await redeem(rig, { code: link[1], personName: '钱七' })
    expect(r.status).toBe(202)
    const list = await run('invite', 'list')
    expect(list.text).toContain('多人邀请 1/3')
    const dev = await run('device', 'list')
    expect(dev.text).toContain('申请人=钱七')
    expect(dev.text).toContain('群邀请=INV-')
    const userCode = dev.text.split(/\s+/)[0]!
    const denied = await run('device', 'deny', userCode, '--reason', '不是我们组的')
    expect(denied.code).toBe(0)
    expect((await poll(rig, r.body.deviceCode)).body).toMatchObject({ reason: '不是我们组的' })
    expect((await run('invite', 'create', '--role', 'dev')).code).not.toBe(0) // 一次性邀请还是要 --owner
  })
})

describe('迁移 v20（团队记忆适用范围）', () => {
  it('从 v19 的老库升上来：老条目和老提议原样保留、范围是 null（全队），能写进范围；新表 bot_repo_overrides 可用', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'r26-mig20-'))
    try {
      const path = join(dir, 'old.db')
      const db = new DatabaseSync(path)
      for (const m of MIGRATIONS.filter(x => x.version <= 19)) {
        db.exec(m.sql)
        db.exec(`PRAGMA user_version = ${m.version}`)
      }
      db.prepare("INSERT INTO team_memory_entries (space, op, entry_key, topic, text, author, approved_by, proposal_id, via, at) VALUES ('team', 'add', 'TM-1', '规范', '老条目', 'person:lilei', 'person:lilei', 'TMP-old', 'li-dev', '2026-01-01T00:00:00.000Z')").run()
      db.prepare("INSERT INTO team_memory_proposals (id, space, op, entry_key, topic, text, author, source_kind, via, status, created_at) VALUES ('TMP-pend', 'team', 'add', NULL, '规范', '老提议', 'bot:li-dev', 'bot', 'li-dev', 'pending', '2026-01-02T00:00:00.000Z')").run()
      db.close()
      const store = new SqliteStore(path)
      expect((await store.teamMemory.entriesSince('team', 0, 10)).map(e => [e.key, e.text, e.scope])).toEqual([['TM-1', '老条目', null]])
      expect(await store.teamMemory.getProposal('TMP-pend')).toMatchObject({ text: '老提议', scope: null })
      const next = await store.teamMemory.appendEntry({ space: 'team', op: 'add', key: null, topic: 't', text: '新的', by: 'person:a', approvedBy: 'person:a', proposalId: 'TMP-new', via: 'li-dev', at: '2026-01-03T00:00:00.000Z', scope: { repos: ['g/a'] } })
      expect((await store.teamMemory.latestEntry('team', next.key))?.scope).toEqual({ repos: ['g/a'] })
      await store.botRepos.set({ botId: 'li-dev', repo: 'g/a', mode: 'add', by: 'lilei', at: '2026-01-03T00:00:00.000Z' })
      expect(await store.botRepos.list('li-dev')).toHaveLength(1)
      await store.close()
      const check = new DatabaseSync(path)
      expect((check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(24)
      check.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('迁移 v21（仓库交付卡）', () => {
  it('从 v20 的老库升上来：老数据不动；新表 delivery_cards 可用，每个仓库只能有一个生效版本、一份没走完的草稿', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'r26-mig21-'))
    try {
      const path = join(dir, 'old.db')
      const db = new DatabaseSync(path)
      for (const m of MIGRATIONS.filter(x => x.version <= 20)) {
        db.exec(m.sql)
        db.exec(`PRAGMA user_version = ${m.version}`)
      }
      db.prepare("INSERT INTO team_memory_entries (space, op, entry_key, topic, text, author, approved_by, proposal_id, via, at, scope_json) VALUES ('team', 'add', 'TM-1', '规范', '老条目', 'person:lilei', 'person:lilei', 'TMP-old', 'li-dev', '2026-01-01T00:00:00.000Z', NULL)").run()
      db.close()
      const store = new SqliteStore(path)
      expect((await store.teamMemory.entriesSince('team', 0, 10)).map(e => e.text)).toEqual(['老条目'])
      const row = { repo: 'acme/demo-app', baseRev: null, content: { repo: 'acme/demo-app' }, meta: {}, createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' }
      expect((await store.deliveryCards.insert({ ...row, status: 'active' })).rev).toBe(1)
      await expect(store.deliveryCards.insert({ ...row, status: 'active' })).rejects.toBeInstanceOf(StoreConflictError)
      expect((await store.deliveryCards.insert({ ...row, status: 'checking' })).rev).toBe(2)
      await expect(store.deliveryCards.insert({ ...row, status: 'ready' })).rejects.toBeInstanceOf(StoreConflictError)
      await store.close()
      const check = new DatabaseSync(path)
      expect((check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(24)
      check.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
