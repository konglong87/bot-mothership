import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { Ctx } from '../src/collab/types.ts'
import type { BotRole, Trust } from '../src/model.ts'
import { api, connect, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const admin: Ctx = { actor: { kind: 'person', id: 'admin1' } }
const sha = (text: string) => createHash('sha256').update(text).digest('hex')

const start = (rig: Rig, over: Record<string, unknown> = {}) =>
  api(rig, 'POST', '/v1/device/start', { body: { client: { name: 'dsh-plugin', version: '0.1.0' }, localBotId: 'local-dev', displayName: '小李的开发助手', ...over } })
const poll = (rig: Rig, deviceCode: string) => api(rig, 'POST', '/v1/device/token', { body: { deviceCode } })
const approve = (rig: Rig, userCode: string, over: { botId?: string; owner?: string; role?: BotRole; trust?: Trust; by?: string } = {}) =>
  rig.m.deviceLogin.approve(userCode, { botId: 'li-dev', owner: 'lilei', role: 'dev', trust: 'local', by: 'admin1', ...over }, admin)
const codes = async (rig: Rig, over: Record<string, unknown> = {}) => {
  const r = await start(rig, over)
  expect(r.status).toBe(200)
  return r.body as { deviceCode: string; userCode: string; expiresIn: number; interval: number }
}

describe('设备码登录：发起、批准、领令牌', () => {
  it('完整流程：start → 轮询 428 → 管理员批准（bot 当场注册）→ 领到令牌（只一次）→ 令牌能用；名录字段来自 start', async () => {
    const rig = await startRig()
    const s = await codes(rig, { description: '写代码、提 MR', wantBotId: 'li-dev' })
    expect(s.userCode).toMatch(/^[A-Z]{4}-[0-9]{4}$/)
    expect(s.deviceCode).toMatch(/^dvc_/)
    expect(s.expiresIn).toBe(600)
    expect(s.interval).toBe(3)

    const pending = await poll(rig, s.deviceCode)
    expect(pending.status).toBe(428)
    expect(pending.body.error).toBe('authorization_pending')
    expect(await rig.m.registry.get('li-dev')).toBeUndefined() // 还没批准，不存在

    const views = await rig.m.deviceLogin.list()
    expect(views).toHaveLength(1)
    expect(views[0]).toMatchObject({ state: 'pending', request: { userCode: s.userCode, displayName: '小李的开发助手', localBotId: 'local-dev', wantBotId: 'li-dev', description: '写代码、提 MR', clientName: 'dsh-plugin', clientVersion: '0.1.0' } })

    const done = await approve(rig, s.userCode)
    expect(done.rotated).toBe(false)
    expect(await rig.m.registry.get('li-dev')).toMatchObject({ owner: 'lilei', role: 'dev', trust: 'local', status: 'active', displayName: '小李的开发助手', description: '写代码、提 MR' }) // 批准时当场注册
    // 令牌明文只在「批准 → 设备领走」之间暂存
    const hash = sha(s.deviceCode)
    expect((await rig.m.store.devices.getByDeviceCodeHash(hash))?.tokenPending).toMatch(/^mst_/)

    const got = await poll(rig, s.deviceCode)
    expect(got.status).toBe(200)
    expect(got.headers.get('cache-control')).toBe('no-store')
    expect(got.body).toMatchObject({ botId: 'li-dev', owner: 'lilei', role: 'dev', trust: 'local', expiresAt: null })
    expect(got.body.token).toMatch(/^mst_/)
    expect((await rig.m.store.devices.getByDeviceCodeHash(hash))?.tokenPending).toBeNull() // 领走就清掉
    // 令牌只返回这一次
    const again = await poll(rig, s.deviceCode)
    expect(again.status).toBe(410)
    expect(again.body.error).toBe('already_delivered')
    expect(JSON.stringify(again.body)).not.toContain(got.body.token)

    // 这个令牌就是 li-dev 的令牌
    const me = await api(rig, 'GET', '/v1/me', { token: got.body.token })
    expect(me.status).toBe(200)
    expect(me.body).toMatchObject({ id: 'li-dev', owner: 'lilei', role: 'dev' })
    expect((await connect(rig, got.body.token).then(c => c.call('inbox_pull'))).isError).toBe(false)

    // 审计：谁发起、谁批准、谁领走；任何地方都没有设备码和令牌明文
    const audit = await rig.m.audit.read()
    expect(audit.filter(e => e.kind.startsWith('device.') || e.kind === 'bot.register').map(e => e.kind)).toEqual(['device.start', 'device.approve', 'bot.register', 'device.token'])
    expect(audit.find(e => e.kind === 'device.approve')).toMatchObject({ actor: { kind: 'person', id: 'admin1' }, bot: 'li-dev', rotated: false, userCode: s.userCode })
    expect(audit.find(e => e.kind === 'bot.register')).toMatchObject({ bot: 'li-dev', via: 'device' })
    const text = JSON.stringify(audit)
    expect(text).not.toContain(s.deviceCode)
    expect(text).not.toContain(got.body.token)
  })

  it('短码输入宽松：小写、不带横线、带空格都认；批准过的短码不能再批准', async () => {
    const rig = await startRig()
    const s = await codes(rig)
    await approve(rig, ` ${s.userCode.replace('-', '').toLowerCase()} `)
    await expect(approve(rig, s.userCode, { botId: 'other' })).rejects.toMatchObject({ code: 'UNKNOWN_CODE' })
  })

  it('拒绝：轮询得到 403 access_denied（一直是），bot 没注册，也不再能批准', async () => {
    const rig = await startRig()
    const s = await codes(rig)
    await rig.m.deviceLogin.deny(s.userCode, 'admin1', admin)
    for (let i = 0; i < 2; i += 1) {
      const r = await poll(rig, s.deviceCode)
      expect(r.status).toBe(403)
      expect(r.body.error).toBe('access_denied')
    }
    await expect(approve(rig, s.userCode)).rejects.toMatchObject({ code: 'UNKNOWN_CODE' })
    expect(await rig.m.registry.get('li-dev')).toBeUndefined()
    expect((await rig.m.audit.read()).filter(e => e.kind === 'device.deny')).toHaveLength(1)
    expect(await rig.m.deviceLogin.list()).toHaveLength(0) // 待批准列表里没有了
    expect((await rig.m.deviceLogin.list(true))[0]).toMatchObject({ state: 'denied' })
  })

  it('过期：10 分钟没批准 → 轮询 410、批准也不行；批准得晚也留够领令牌的时间，但过了期限还没领就作废（令牌明文被清掉）', async () => {
    const rig = await startRig()
    const late = await codes(rig)
    rig.clock.ms += 10 * 60_000 + 1000
    const r = await poll(rig, late.deviceCode)
    expect(r.status).toBe(410)
    expect(r.body.error).toBe('expired_token')
    await expect(approve(rig, late.userCode)).rejects.toMatchObject({ code: 'CODE_EXPIRED' })
    expect(await rig.m.registry.get('li-dev')).toBeUndefined()
    expect((await rig.m.deviceLogin.list(true))[0]).toMatchObject({ state: 'expired' })

    // 第 9 分钟才批准：期限顺延到「批准后 2 分钟」，第 10.5 分钟还能领到
    const a = await codes(rig)
    rig.clock.ms += 9 * 60_000
    await approve(rig, a.userCode, { botId: 'a-bot' })
    rig.clock.ms += 90_000
    expect((await poll(rig, a.deviceCode)).status).toBe(200)

    // 批准了但设备一直没来：过了期限，后台清掉令牌明文；之后再来也领不到
    const b = await codes(rig)
    await approve(rig, b.userCode, { botId: 'b-bot' })
    expect((await rig.m.store.devices.getByDeviceCodeHash(sha(b.deviceCode)))?.tokenPending).toMatch(/^mst_/)
    rig.clock.ms += 10 * 60_000 + 1000
    await rig.m.deviceLogin.maintain()
    expect((await rig.m.store.devices.getByDeviceCodeHash(sha(b.deviceCode)))?.tokenPending).toBeNull()
    expect((await poll(rig, b.deviceCode)).status).toBe(410)
    // bot 已经注册了，要拿新令牌得重新走设备码（用同一个 id → 换发）
    expect((await rig.m.registry.get('b-bot'))?.status).toBe('active')
    const c = await codes(rig, { wantBotId: 'b-bot' })
    expect((await approve(rig, c.userCode, { botId: 'b-bot' })).rotated).toBe(true)
    expect((await poll(rig, c.deviceCode)).status).toBe(200)

    // 过期一天以后请求行被清掉，设备码就是「不存在」，同样回 410
    rig.clock.ms += 2 * 86_400_000
    await rig.m.deviceLogin.maintain()
    expect(await rig.m.store.devices.getByDeviceCodeHash(sha(late.deviceCode))).toBeUndefined()
    expect((await poll(rig, late.deviceCode)).status).toBe(410)
  })

  it('错码：不存在的设备码一律 410（和过期一样，不泄露差别）；同一来源错太多次先停一会儿，窗口过了恢复', async () => {
    const rig = await startRig({ deviceLimits: { tokenFailuresMax: 3 } })
    const s = await codes(rig)
    for (let i = 0; i < 3; i += 1) {
      const r = await poll(rig, `dvc_wrong-${i}`)
      expect(r.status).toBe(410)
      expect(r.body.error).toBe('expired_token')
    }
    // 锁住：连正确的设备码也先停一会儿
    const locked = await poll(rig, s.deviceCode)
    expect(locked.status).toBe(429)
    expect(locked.body.error).toBe('rate_limited')
    expect((await rig.m.audit.read()).some(e => e.kind === 'device.denied' && e.reason === 'locked')).toBe(true)
    rig.clock.ms += 10 * 60_000 + 1
    // 这时请求本身也过期了，但至少不再是 429
    expect((await poll(rig, s.deviceCode)).status).toBe(410)
    const fresh = await codes(rig)
    expect((await poll(rig, fresh.deviceCode)).status).toBe(428)
  })

  it('管理员输错短码：计数、同一个人错太多次先停一会儿（正确的短码也要等），别人不受影响', async () => {
    const rig = await startRig({ deviceLimits: { approveFailuresMax: 3 } })
    const s = await codes(rig)
    for (const bad of ['ZZZZ-0000', 'NOPE', 'ABCD-1234']) await expect(approve(rig, bad)).rejects.toMatchObject({ code: expect.stringMatching(/UNKNOWN_CODE/) })
    await expect(approve(rig, s.userCode)).rejects.toMatchObject({ code: 'RATE_LIMITED' })
    await expect(rig.m.deviceLogin.deny(s.userCode, 'admin1', admin)).rejects.toMatchObject({ code: 'RATE_LIMITED' })
    expect((await approve(rig, s.userCode, { by: 'other-admin' })).bot.id).toBe('li-dev') // 别的管理员的计数独立
    rig.clock.ms += 10 * 60_000 + 1
    const t = await codes(rig)
    expect((await approve(rig, t.userCode, { botId: 'second' })).bot.id).toBe('second') // 窗口过了，恢复
    const audit = await rig.m.audit.read()
    expect(audit.filter(e => e.kind === 'device.denied').map(e => e.reason)).toEqual(['UNKNOWN_CODE', 'BAD_CODE', 'UNKNOWN_CODE', 'locked', 'locked'])
  })

  it('请求格式：缺字段、字段太长、控制字符（防终端转义）、不是 JSON、请求体太大都被拒；GET 不行', async () => {
    const rig = await startRig()
    expect((await start(rig, { displayName: undefined })).status).toBe(400)
    expect((await start(rig, { localBotId: 'has space' })).status).toBe(400)
    expect((await start(rig, { displayName: 'x'.repeat(61) })).status).toBe(400)
    expect((await start(rig, { displayName: '好人\u001b[2J' })).status).toBe(400)
    expect((await start(rig, { description: 'a\nb' })).status).toBe(400)
    expect((await start(rig, { wantBotId: '../etc' })).status).toBe(400)
    expect((await start(rig, { client: undefined })).status).toBe(400)
    expect((await api(rig, 'POST', '/v1/device/start', { rawBody: '{不是json' })).status).toBe(400)
    expect((await api(rig, 'POST', '/v1/device/start', { rawBody: JSON.stringify({ pad: 'x'.repeat(200_000) }) })).status).toBe(413)
    expect((await api(rig, 'POST', '/v1/device/token', { body: {} })).status).toBe(400)
    expect((await api(rig, 'POST', '/v1/device/token', { body: { deviceCode: 123 } })).status).toBe(400)
    expect((await api(rig, 'GET', '/v1/device/start')).status).toBe(405)
    expect(await rig.m.deviceLogin.list(true)).toHaveLength(0)
    expect((await start(rig)).status).toBe(200)
  })

  it('限速：同一来源每分钟最多发起 10 次；同时挂着的请求有总数上限；窗口过了恢复', async () => {
    const rig = await startRig()
    for (let i = 0; i < 10; i += 1) expect((await start(rig)).status).toBe(200)
    const over = await start(rig)
    expect(over.status).toBe(429)
    expect(over.body.error).toBe('rate_limited')
    rig.clock.ms += 60_000
    expect((await start(rig)).status).toBe(200)

    const small = await startRig({ deviceLimits: { maxOpenRequests: 2 } })
    expect((await start(small)).status).toBe(200)
    expect((await start(small)).status).toBe(200)
    expect((await start(small)).status).toBe(429)
    await small.m.deviceLogin.deny((await small.m.deviceLogin.list())[0]!.request.userCode, 'admin1', admin) // 处理掉一个就腾出位置
    expect((await start(small)).status).toBe(200)
  })

  it('轮询太快（同一个设备码每分钟超过上限）→ 429', async () => {
    const rig = await startRig({ deviceLimits: { pollsPerMinute: 3 } })
    const s = await codes(rig)
    for (let i = 0; i < 3; i += 1) expect((await poll(rig, s.deviceCode)).status).toBe(428)
    expect((await poll(rig, s.deviceCode)).status).toBe(429)
    rig.clock.ms += 60_000
    expect((await poll(rig, s.deviceCode)).status).toBe(428)
  })

  it('批准时沿用注册规则：review 只能 hosted、必须有主人、吊销过的 id 不能复用、id 要合法；失败时请求仍然待批准（可以改参数重试）', async () => {
    const rig = await startRig()
    const s = await codes(rig)
    await expect(approve(rig, s.userCode, { botId: 'rev', role: 'review', trust: 'local' })).rejects.toMatchObject({ code: 'TRUST_ROLE_MISMATCH' })
    await expect(approve(rig, s.userCode, { owner: '' })).rejects.toMatchObject({ code: 'BAD_ID' })
    await expect(approve(rig, s.userCode, { botId: '../x' })).rejects.toMatchObject({ code: 'BAD_ID' })
    await expect(approve(rig, s.userCode, { role: 'boss' as BotRole })).rejects.toMatchObject({ code: 'BAD_ROLE' })
    expect(await rig.m.registry.get('rev')).toBeUndefined()
    expect((await poll(rig, s.deviceCode)).status).toBe(428) // 还在等批准

    await rig.add('gone', 'dev')
    await rig.m.registry.revoke('gone')
    await expect(approve(rig, s.userCode, { botId: 'gone' })).rejects.toMatchObject({ code: 'ALREADY_REGISTERED' })

    // 托管 review bot 可以通过设备码批准（trust 由管理员定，不是设备声明的）
    const done = await approve(rig, s.userCode, { botId: 'rev', role: 'review', trust: 'hosted' })
    expect(done.bot).toMatchObject({ id: 'rev', role: 'review', trust: 'hosted' })
    // external 默认 30 天有效
    const e = await codes(rig)
    expect((await approve(rig, e.userCode, { botId: 'ext', trust: 'external', owner: 'partner' })).bot.expiresAt).toBe(new Date(rig.clock.ms + 30 * 86_400_000).toISOString())
    expect((await poll(rig, e.deviceCode)).body.expiresAt).toBe(new Date(rig.clock.ms + 30 * 86_400_000).toISOString())
  })

  it('已有 bot 再来登录：换发新令牌、旧令牌立即作废；主人 / 角色 / 信任等级必须和现有的一致（设备码只换令牌，不改身份）', async () => {
    const rig = await startRig()
    const oldToken = await rig.add('li-dev', 'dev', 'local', 'lilei')
    expect((await api(rig, 'GET', '/v1/me', { token: oldToken })).status).toBe(200)

    const s = await codes(rig, { wantBotId: 'li-dev' })
    expect((await rig.m.deviceLogin.list())[0]!.existingBot?.id).toBe('li-dev') // 命令行据此提示「批准 = 换发令牌」
    await expect(approve(rig, s.userCode, { owner: 'someone-else' })).rejects.toMatchObject({ code: 'BOT_MISMATCH' })
    await expect(approve(rig, s.userCode, { role: 'design' })).rejects.toMatchObject({ code: 'BOT_MISMATCH' })
    await expect(approve(rig, s.userCode, { trust: 'hosted' })).rejects.toMatchObject({ code: 'BOT_MISMATCH' })
    expect((await api(rig, 'GET', '/v1/me', { token: oldToken })).status).toBe(200) // 失败的批准没动旧令牌

    expect((await approve(rig, s.userCode)).rotated).toBe(true)
    expect((await api(rig, 'GET', '/v1/me', { token: oldToken })).status).toBe(401) // 立即作废
    const got = await poll(rig, s.deviceCode)
    expect(got.status).toBe(200)
    expect(got.body.token).not.toBe(oldToken)
    expect((await api(rig, 'GET', '/v1/me', { token: got.body.token })).body.id).toBe('li-dev')
    expect((await rig.m.audit.read()).find(e => e.kind === 'device.approve')).toMatchObject({ rotated: true })
    expect((await rig.m.audit.read()).filter(e => e.kind === 'bot.register')).toHaveLength(0) // 没有新注册
  })

  it('已有 external bot 重新登录：有效期从现在起重新算 30 天', async () => {
    const rig = await startRig()
    await rig.add('ext', 'dev', 'external', 'partner')
    rig.clock.ms += 20 * 86_400_000
    const s = await codes(rig)
    await approve(rig, s.userCode, { botId: 'ext', owner: 'partner', trust: 'external' })
    expect((await poll(rig, s.deviceCode)).body.expiresAt).toBe(new Date(rig.clock.ms + 30 * 86_400_000).toISOString())
  })

  it('接口只接受本机地址：带 Origin 的请求（浏览器页面发来的）被拒', async () => {
    const rig = await startRig()
    const res = await fetch(`${rig.url}/v1/device/start`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}' })
    expect(res.status).toBe(403)
  })
})
