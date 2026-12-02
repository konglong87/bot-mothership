import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import { MIGRATIONS, SqliteStore } from '../src/store/sqlite.ts'
import { api, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const HOUR = 3_600_000
const CODE_RE = /^msi_[A-Za-z0-9_-]{32}$/

const admin = async (rig: Rig, name = 'lilei') => (await rig.m.adminTokens.create(name)).token
const create = (rig: Rig, token: string | undefined, body: Record<string, unknown>) => api(rig, 'POST', '/admin/v1/invites', { ...(token ? { token } : {}), body })
const redeem = (rig: Rig, body: unknown) => api(rig, 'POST', '/v1/invites/redeem', { body })
const list = async (rig: Rig, token: string) => (await api(rig, 'GET', '/admin/v1/invites', { token })).body.invites as Array<Record<string, any>>
const auditKinds = async (rig: Rig, kind: string) => (await rig.m.audit.read()).filter(e => e.kind === kind)
const base = { owner: 'zhangsan', role: 'dev' }

describe('迁移 v13：invites 表', () => {
  it('新库有 invites 表；从 v12 的老库升上来也有，原来的数据（people、bots）不受影响', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'r24-mig-'))
    try {
      const path = join(dir, 'old.db')
      const db = new DatabaseSync(path)
      const apply = (m: { version: number; sql: string }) => {
        db.exec(m.sql)
        db.exec(`PRAGMA user_version = ${m.version}`)
      }
      for (const m of MIGRATIONS.filter(x => x.version <= 11)) apply(m)
      db.prepare('INSERT INTO bots (id, owner, role, trust, token_hash, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('a-1', 'lilei', 'dev', 'local', 'h1', 'active', '2026-01-01T00:00:00.000Z')
      apply(MIGRATIONS.find(x => x.version === 12)!) // v12 把这个 bot 的主人补成人
      db.close()
      const store = new SqliteStore(path)
      expect(await store.invites.list(10)).toEqual([])
      await store.close()
      const check = new DatabaseSync(path)
      expect((check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(MIGRATIONS.at(-1)!.version)
      expect(MIGRATIONS.at(-1)!.version).toBeGreaterThanOrEqual(13)
      expect((check.prepare('SELECT COUNT(*) AS n FROM people').get() as { n: number }).n).toBe(1) // v12 补的人还在
      expect((check.prepare('SELECT COUNT(*) AS n FROM bots').get() as { n: number }).n).toBe(1)
      check.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('管理员：生成、查看、作废邀请', () => {
  it('生成：201，返回 id、链接 <母舰地址>/join/<code>、code、到期时间（默认 72 小时）；code 是 msi_ + 32 个 base64url 字符', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const r = await create(rig, token, { ...base, ownerName: '张三', role: 'dev' })
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ id: expect.stringMatching(/^INV-/), link: expect.any(String), code: expect.stringMatching(CODE_RE), expiresAt: new Date(rig.clock.ms + 72 * HOUR).toISOString() })
    expect(r.body.link).toBe(`${rig.url}/join/${r.body.code}`)
    expect(Object.keys(r.body).sort()).toEqual(['code', 'expiresAt', 'id', 'link'])
    // 每次生成的 code 都不一样
    const again = await create(rig, token, { ...base, botId: 'zhangsan-bot-2' })
    expect(again.body.code).not.toBe(r.body.code)
  })

  it('链接用请求里的地址；配置了 publicUrl 就用它；X-Forwarded-Proto 照用', async () => {
    const rig = await startRig({ publicUrl: 'https://mothership.example.com/' })
    const token = await admin(rig)
    const r = await create(rig, token, base)
    expect(r.body.link).toBe(`https://mothership.example.com/join/${r.body.code}`)
    const plain = await startRig()
    const t2 = await admin(plain)
    const viaProxy = await api(plain, 'POST', '/admin/v1/invites', { token: t2, body: base, headers: { 'x-forwarded-proto': 'https' } })
    expect(viaProxy.body.link).toBe(`${plain.url.replace('http://', 'https://')}/join/${viaProxy.body.code}`)
  })

  it('默认值和范围：bot 编号默认 <主人>-bot；信任等级默认 local；有效期 1～720 小时的整数（默认 72）；备注最多 100 个字', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const ok = await create(rig, token, { ...base, ttlHours: 720, note: '新同事' })
    expect(ok.status).toBe(201)
    expect(ok.body.expiresAt).toBe(new Date(rig.clock.ms + 720 * HOUR).toISOString())
    const one = (await list(rig, token))[0]!
    expect(one).toMatchObject({ botId: 'zhangsan-bot', trust: 'local', note: '新同事', status: 'pending', createdBy: 'lilei' })
    for (const bad of [0, 721, 1.5, '5', -1]) expect((await create(rig, token, { ...base, botId: `b-${String(bad).replace(/\W/g, '')}`, ttlHours: bad })).status, `ttl ${bad}`).toBe(400)
    expect((await create(rig, token, { ...base, botId: 'b-note', note: '长'.repeat(101) })).status).toBe(400)
    expect((await create(rig, token, { ...base, botId: 'b-ttl1', ttlHours: 1 })).status).toBe(201)
  })

  it('不合法的请求被拒：主人编号缺 / 有空格、角色不在清单里、bot 编号不合法、信任等级不对、显示名太长、审核角色只能托管 bot', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const bad = async (body: Record<string, unknown>) => (await create(rig, token, body)).status
    expect(await bad({ role: 'dev' })).toBe(400)
    expect(await bad({ owner: 'has space', role: 'dev' })).toBe(400)
    expect(await bad({ owner: 'zhangsan', role: 'boss' })).toBe(400)
    expect(await bad({ owner: 'zhangsan' })).toBe(400)
    expect(await bad({ ...base, botId: '../x' })).toBe(400)
    expect(await bad({ ...base, trust: 'root' })).toBe(400)
    expect(await bad({ ...base, ownerName: '长'.repeat(33) })).toBe(400)
    expect(await bad({ owner: 'zhangsan', role: 'review' })).toBe(400) // 审核 + local
    expect(await bad({ owner: 'zhangsan', role: 'review', trust: 'hosted' })).toBe(201)
    expect(await list(rig, token)).toHaveLength(1)
  })

  it('bot 编号已经被别人占用（主人不同 / 吊销过）→ 409，不生成；主人相同（换电脑）可以', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    await rig.add('li-dev', 'dev', 'local', 'lilei')
    await rig.add('old-bot', 'dev', 'local', 'zhangsan')
    await rig.m.registry.revoke('old-bot')
    expect((await create(rig, token, { owner: 'zhangsan', role: 'dev', botId: 'li-dev' })).status).toBe(409)
    expect((await create(rig, token, { owner: 'zhangsan', role: 'dev', botId: 'old-bot' })).status).toBe(409)
    expect((await create(rig, token, { owner: 'lilei', role: 'dev', botId: 'li-dev' })).status).toBe(201)
  })

  it('列表：状态（待使用 / 已使用 / 已过期 / 已作废）、使用的 bot 和时间；不含 code 和哈希；显示名取「人」里现在的', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const a = await create(rig, token, { ...base, ownerName: '张三', botId: 'a-bot' })
    const b = await create(rig, token, { ...base, botId: 'b-bot' })
    const c = await create(rig, token, { ...base, botId: 'c-bot', ttlHours: 1 })
    const d = await create(rig, token, { ...base, botId: 'd-bot' })
    expect((await redeem(rig, { code: a.body.code })).status).toBe(200)
    expect((await api(rig, 'DELETE', `/admin/v1/invites/${b.body.id}`, { token })).status).toBe(200)
    rig.clock.ms += 2 * HOUR // c 过期，d 还没
    const byId = Object.fromEntries((await list(rig, token)).map(i => [i.id, i]))
    expect(byId[a.body.id]).toMatchObject({ status: 'used', usedBotId: 'a-bot', usedAt: expect.any(String), owner: 'zhangsan', ownerName: '张三', roleLabel: expect.any(String) })
    expect(byId[b.body.id]).toMatchObject({ status: 'revoked', revokedBy: 'lilei', revokedAt: expect.any(String) })
    expect(byId[c.body.id]!.status).toBe('expired')
    expect(byId[d.body.id]!.status).toBe('pending')
    const raw = JSON.stringify(await list(rig, token))
    for (const code of [a, b, c, d].map(x => x.body.code as string)) {
      expect(raw).not.toContain(code)
      expect(raw).not.toContain(sha(code))
    }
    expect(raw).not.toMatch(/codeHash|code_hash/)
  })

  it('作废：待使用的可以；已使用 / 已过期 / 已作废的 409；不存在 404；写审计 admin.invite.revoked', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const a = await create(rig, token, base)
    const del = (id: string) => api(rig, 'DELETE', `/admin/v1/invites/${id}`, { token })
    expect((await del(a.body.id)).status).toBe(200)
    expect((await del(a.body.id)).status).toBe(409)
    expect((await del('INV-nope')).status).toBe(404)
    const used = await create(rig, token, { ...base, botId: 'used-bot' })
    await redeem(rig, { code: used.body.code })
    expect((await del(used.body.id)).status).toBe(409)
    const old = await create(rig, token, { ...base, botId: 'old-bot', ttlHours: 1 })
    rig.clock.ms += 2 * HOUR
    expect((await del(old.body.id)).status).toBe(409)
    expect((await auditKinds(rig, 'admin.invite.revoked'))).toHaveLength(1)
    expect((await auditKinds(rig, 'admin.invite.revoked'))[0]).toMatchObject({ admin: 'lilei', invite: a.body.id, owner: 'zhangsan', botId: 'zhangsan-bot' })
  })

  it('只有管理员令牌能生成 / 查看 / 作废：没带令牌、bot 令牌都是 401', async () => {
    const rig = await startRig()
    await rig.add('li-dev', 'dev', 'local', 'lilei')
    const token = await admin(rig)
    const a = await create(rig, token, base)
    for (const t of [undefined, rig.tokens.get('li-dev')]) {
      expect((await create(rig, t, base)).status).toBe(401)
      expect((await api(rig, 'GET', '/admin/v1/invites', t ? { token: t } : {})).status).toBe(401)
      expect((await api(rig, 'DELETE', `/admin/v1/invites/${a.body.id}`, t ? { token: t } : {})).status).toBe(401)
    }
    expect((await list(rig, token))[0]!.status).toBe('pending')
  })

  it('库里只有哈希：数据库文件（含 WAL）里找不到 code 明文；审计里也没有', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const r = await create(rig, token, base)
    await redeem(rig, { code: r.body.code })
    const stored = await rig.m.store.invites.getByCodeHash(sha(r.body.code))
    expect(stored).toMatchObject({ id: r.body.id, owner: 'zhangsan' })
    expect(JSON.stringify(stored)).not.toContain(r.body.code)
    const dbPath = join(rig.dir, 'mothership.db')
    for (const f of [dbPath, `${dbPath}-wal`]) if (existsSync(f)) expect(readFileSync(f).toString('latin1')).not.toContain(r.body.code)
    expect(JSON.stringify(await rig.m.audit.read())).not.toContain(r.body.code)
  })
})

describe('兑换（POST /v1/invites/redeem，不用令牌）', () => {
  async function setup(over: Parameters<typeof startRig>[0] = {}) {
    const rig = await startRig(over)
    const token = await admin(rig)
    const make = async (extra: Record<string, unknown> = {}) => (await create(rig, token, { ...base, ...extra })).body as { id: string; code: string }
    return { rig, token, make }
  }

  it('成功：返回体和设备码领令牌成功时完全一样（token、botId、owner、ownerName、role、trust、expiresAt）；令牌马上能用；人自动建、显示名用邀请里的', async () => {
    const { rig, token, make } = await setup()
    const inv = await make({ ownerName: '张三', botId: 'zhang-dev' })
    const r = await redeem(rig, { code: inv.code, name: '张三的助手', description: '写代码', avatar: undefined })
    expect(r.status).toBe(200)
    expect(Object.keys(r.body).sort()).toEqual(['botId', 'expiresAt', 'owner', 'ownerName', 'role', 'token', 'trust'])
    expect(r.body).toMatchObject({ botId: 'zhang-dev', owner: 'zhangsan', ownerName: '张三', role: 'dev', trust: 'local', expiresAt: null, token: expect.stringMatching(/^mst_/) })
    expect(r.headers.get('cache-control')).toBe('no-store')
    const me = await api(rig, 'GET', '/v1/me', { token: r.body.token })
    expect(me.body).toMatchObject({ id: 'zhang-dev', owner: 'zhangsan', ownerName: '张三', displayName: '张三的助手', description: '写代码' })
    expect((await api(rig, 'GET', '/admin/v1/people', { token })).body.people.find((p: { id: string }) => p.id === 'zhangsan')).toMatchObject({ displayName: '张三', bots: 1 })
    // 和设备码领令牌的返回形状一致
    const start = await api(rig, 'POST', '/v1/device/start', { body: { client: { name: 'dsh-plugin', version: '0.1.0' }, localBotId: 'dev-x', displayName: 'x' } })
    await api(rig, 'POST', `/admin/v1/devices/${start.body.userCode}/approve`, { token, body: { botId: 'dev-x', owner: 'lisi', role: 'dev', trust: 'local' } })
    const viaDevice = await api(rig, 'POST', '/v1/device/token', { body: { deviceCode: start.body.deviceCode } })
    expect(Object.keys(viaDevice.body).sort()).toEqual(Object.keys(r.body).sort())
  })

  it('注册走同一条路：新 bot 的名录可见范围按「新 bot 默认值」；审计里有 invite.used 和 bot.register（via invite）；邀请变成已使用', async () => {
    const { rig, token, make } = await setup()
    await api(rig, 'PATCH', '/admin/v1/settings/new-bot', { token, body: { values: { directory: 'hidden' } } })
    const inv = await make({ botId: 'zhang-dev' })
    const r = await redeem(rig, { code: inv.code })
    expect(r.status).toBe(200)
    expect((await rig.m.mailbox.settings.get('zhang-dev')).directory).toBe('hidden')
    expect((await auditKinds(rig, 'invite.used'))[0]).toMatchObject({ invite: inv.id, bot: 'zhang-dev', owner: 'zhangsan', role: 'dev', trust: 'local', rotated: false })
    expect((await auditKinds(rig, 'bot.register'))[0]).toMatchObject({ bot: 'zhang-dev', owner: 'zhangsan', via: 'invite' })
    expect((await list(rig, token))[0]).toMatchObject({ status: 'used', usedBotId: 'zhang-dev' })
  })

  it('不给显示名：bot 的名字就是编号，人的显示名 = 编号；外部（external）接入方的令牌 30 天有效', async () => {
    const { rig, make } = await setup()
    const a = await make({ botId: 'plain-bot' })
    const r = await redeem(rig, { code: a.code })
    expect(r.body.ownerName).toBe('zhangsan')
    const ext = await make({ botId: 'ext-bot', trust: 'external' })
    const e = await redeem(rig, { code: ext.code })
    expect(Date.parse(e.body.expiresAt)).toBe(rig.clock.ms + 30 * 24 * HOUR)
  })

  it('一次性：用过再兑换 → 410 invite_used', async () => {
    const { rig, make } = await setup()
    const inv = await make()
    expect((await redeem(rig, { code: inv.code })).status).toBe(200)
    const again = await redeem(rig, { code: inv.code })
    expect(again.status).toBe(410)
    expect(again.body.error).toBe('invite_used')
    expect(await rig.m.registry.list()).toHaveLength(1)
  })

  it('并发兑换同一个邀请：只成功一次，其余 410，只注册一个 bot', async () => {
    const { rig, make } = await setup({ inviteLimits: { redeemsPerWindow: 100 } })
    const inv = await make()
    const results = await Promise.all(Array.from({ length: 8 }, () => redeem(rig, { code: inv.code })))
    expect(results.filter(r => r.status === 200)).toHaveLength(1)
    expect(results.filter(r => r.status === 410)).toHaveLength(7)
    expect(await rig.m.registry.list()).toHaveLength(1)
    expect(await auditKinds(rig, 'invite.used')).toHaveLength(1)
  })

  it('过期：72 小时过了 → 410 invite_expired；刚好过期前还能用', async () => {
    const { rig, make } = await setup()
    const a = await make({ botId: 'a-bot' })
    const b = await make({ botId: 'b-bot' })
    rig.clock.ms += 72 * HOUR - 1000
    expect((await redeem(rig, { code: a.code })).status).toBe(200)
    rig.clock.ms += 1000
    const late = await redeem(rig, { code: b.code })
    expect(late.status).toBe(410)
    expect(late.body.error).toBe('invite_expired')
    expect(await rig.m.registry.get('b-bot')).toBeUndefined()
  })

  it('作废后兑换 → 410 invite_revoked', async () => {
    const { rig, token, make } = await setup()
    const inv = await make()
    await api(rig, 'DELETE', `/admin/v1/invites/${inv.id}`, { token })
    const r = await redeem(rig, { code: inv.code })
    expect(r.status).toBe(410)
    expect(r.body.error).toBe('invite_revoked')
  })

  it('无效：不存在的 code、格式不对的 code → 404 invalid_invite；缺 code / 多余的字段 / 头像不合法 → 400', async () => {
    const { rig, make } = await setup({ inviteLimits: { redeemsPerWindow: 100 } })
    const inv = await make()
    for (const code of ['msi_' + 'A'.repeat(32), 'msi_short', 'nope', '', inv.code + 'x', inv.code.slice(0, -1)]) {
      const r = await redeem(rig, { code })
      expect(r.status, code).toBe(404)
      expect(r.body.error).toBe('invalid_invite')
    }
    expect((await redeem(rig, {})).status).toBe(400)
    expect((await redeem(rig, { code: inv.code, extra: 1 })).status).toBe(400)
    expect((await redeem(rig, { code: inv.code, avatar: 'http://evil.example.com/a.png' })).status).toBe(400)
    expect((await api(rig, 'POST', '/v1/invites/redeem', { rawBody: 'not json' })).status).toBe(400)
    expect((await api(rig, 'GET', '/v1/invites/redeem')).status).toBe(405)
    // 这些失败都没有把邀请用掉
    expect((await redeem(rig, { code: inv.code })).status).toBe(200)
  })

  it('限速：同一个来源 1 分钟内超过上限（含失败的）→ 429 rate_limited；过了窗口又可以', async () => {
    const { rig, make } = await setup({ inviteLimits: { redeemsPerWindow: 3, windowMs: 60_000 } })
    const inv = await make()
    for (let i = 0; i < 3; i += 1) expect((await redeem(rig, { code: 'msi_' + 'B'.repeat(32) })).status).toBe(404)
    const blocked = await redeem(rig, { code: inv.code })
    expect(blocked.status).toBe(429)
    expect(blocked.body.error).toBe('rate_limited')
    rig.clock.ms += 61_000
    expect((await redeem(rig, { code: inv.code })).status).toBe(200)
  })

  it('bot 编号被别人占用（发出邀请之后才被占）→ 409 bot_id_taken；整个兑换回滚：邀请没用掉、人也没建', async () => {
    const { rig, token, make } = await setup()
    const inv = await make({ owner: 'newowner', ownerName: '新人', botId: 'taken-bot' })
    await rig.add('taken-bot', 'dev', 'local', 'someoneelse')
    const r = await redeem(rig, { code: inv.code })
    expect(r.status).toBe(409)
    expect(r.body.error).toBe('bot_id_taken')
    expect((await list(rig, token))[0]!.status).toBe('pending')
    expect((await api(rig, 'GET', '/admin/v1/people', { token })).body.people.map((p: { id: string }) => p.id)).not.toContain('newowner')
    // 吊销过的编号同样不能用
    await rig.m.registry.revoke('taken-bot')
    expect((await redeem(rig, { code: inv.code })).status).toBe(409)
  })

  it('换电脑：bot 编号已存在且主人相同 → 换发令牌，旧令牌立即作废，不另建 bot；邀请用掉，审计 rotated: true', async () => {
    const { rig, make } = await setup()
    const old = await rig.add('zhang-dev', 'dev', 'local', 'zhangsan')
    const inv = await make({ botId: 'zhang-dev' })
    const r = await redeem(rig, { code: inv.code })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ botId: 'zhang-dev', owner: 'zhangsan' })
    expect(r.body.token).not.toBe(old)
    expect((await api(rig, 'GET', '/v1/me', { token: old })).status).toBe(401) // 旧令牌作废
    expect((await api(rig, 'GET', '/v1/me', { token: r.body.token })).status).toBe(200)
    expect(await rig.m.registry.list()).toHaveLength(1)
    expect((await auditKinds(rig, 'invite.used'))[0]).toMatchObject({ bot: 'zhang-dev', rotated: true })
    expect(await auditKinds(rig, 'bot.register')).toHaveLength(0) // 换电脑不算新注册（rig.add 直接注册，不写这条）
    expect((await redeem(rig, { code: inv.code })).status).toBe(410)
  })

  it('给了新的主人显示名而人已经存在：改名并写审计（via invite）；没给就不动', async () => {
    const { rig, make } = await setup()
    await rig.add('li-dev', 'dev', 'local', 'lilei')
    const keep = await make({ owner: 'lilei', botId: 'li-2' })
    await redeem(rig, { code: keep.code })
    expect((await rig.m.store.people.get('lilei'))!.displayName).toBe('lilei')
    const rename = await make({ owner: 'lilei', ownerName: '李雷', botId: 'li-3' })
    await redeem(rig, { code: rename.code })
    expect((await rig.m.store.people.get('lilei'))!.displayName).toBe('李雷')
    expect((await auditKinds(rig, 'admin.person.renamed'))[0]).toMatchObject({ person: 'lilei', before: 'lilei', after: '李雷', via: 'invite' })
  })

  it('审计：生成 admin.invite.created（管理员、主人、bot、角色、到期；没有 code）', async () => {
    const { rig, make } = await setup()
    const inv = await make({ ownerName: '张三', note: '新同事' })
    const e = (await auditKinds(rig, 'admin.invite.created'))[0]!
    expect(e).toMatchObject({ admin: 'lilei', invite: inv.id, owner: 'zhangsan', ownerName: '张三', botId: 'zhangsan-bot', role: 'dev', trust: 'local', ttlHours: 72, note: '新同事' })
    expect(JSON.stringify(e)).not.toContain(inv.code)
  })
})

describe('/join/<code>：给人看的页面', () => {
  it('不管 code 对不对都是同一页：不透露邀请是否有效、属于谁；只写怎么用；不缓存、不让搜索引擎收录、不带来源', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const good = (await create(rig, token, { ...base, ownerName: '张三' })).body
    const used = (await create(rig, token, { ...base, botId: 'used-bot' })).body
    await redeem(rig, { code: used.code })
    const fetchPage = async (path: string) => {
      const res = await fetch(`${rig.url}${path}`)
      return { status: res.status, text: await res.text(), headers: res.headers }
    }
    const pages = await Promise.all([`/join/${good.code}`, `/join/${used.code}`, '/join/msi_' + 'Z'.repeat(32)].map(fetchPage))
    const plain = await Promise.all(['/join/garbage', '/join/'].map(fetchPage))
    const sameShape = (t: string) => t.replace(/value="[^"]*"/, 'value=""') // 页面里只多一个「这个链接」（访问者自己输入的路径）
    for (const p of [...pages, ...plain]) {
      expect(p.status).toBe(200)
      if (pages.includes(p)) expect(sameShape(p.text)).toBe(sameShape(pages[0]!.text)) // 路径格式对的：除了链接，一模一样（不管有效、用过、乱写的）
      else expect(p.text).not.toContain('id="link"') // 路径格式不对：没有链接框
      expect(p.headers.get('content-type')).toContain('text/html')
      expect(p.headers.get('cache-control')).toBe('no-store')
      expect(p.headers.get('x-robots-tag')).toContain('noindex')
      expect(p.headers.get('referrer-policy')).toBe('no-referrer')
      expect(p.headers.get('content-security-policy')).toContain("default-src 'none'")
    }
    const text = pages[0]!.text
    expect(text).toContain('加入母舰，只要三步')
    expect(text).toContain('DeepSeek Harness')
    expect(text).toContain('「接入母舰」')
    for (const secret of ['张三', 'zhangsan', good.id, 'INV-']) expect(text).not.toContain(secret)
    expect(text).not.toMatch(/<script(?![^>]*\bsrc=)/i) // 没有内联脚本
    // 不用令牌；不是 GET / HEAD 的方法 405
    expect((await fetch(`${rig.url}/join/${good.code}`, { method: 'POST' })).status).toBe(405)
    expect((await fetch(`${rig.url}/join/${good.code}`, { method: 'HEAD' })).status).toBe(200)
  })
})

describe('命令行 invite create | list | revoke', () => {
  it('生成（链接只打印一次，--url 或配置里的 publicUrl）→ 列出 → 作废；链接能兑换；参数和后台一样', async () => {
    const rig = await startRig()
    const cfg = join(rig.dir, 'cli-config.json')
    writeFileSync(cfg, JSON.stringify({ root: join(rig.dir, 'artifacts'), mothership: { publicUrl: 'https://mothership.example.com' } }))
    rig.clock.ms = Date.now()
    const lines: string[] = []
    const run = async (...args: string[]) => {
      lines.length = 0
      const code = await runCli([...args, '--db', join(rig.dir, 'mothership.db'), '--config', cfg, '--by', 'admin1'], l => lines.push(l))
      return { code, out: lines.join('\n') }
    }
    const made = await run('invite', 'create', '--owner', 'wangwu', '--owner-name', '王五', '--role', 'dev', '--ttl-hours', '24', '--note', '新同事')
    expect(made.code).toBe(0)
    const link = /https:\/\/mothership\.example\.com\/join\/(msi_[A-Za-z0-9_-]{32})/.exec(made.out)
    expect(link).toBeTruthy()
    expect(made.out).toContain('只显示这一次')
    const viaUrl = await run('invite', 'create', '--owner', 'wangwu', '--role', 'dev', '--bot', 'wang-2', '--url', 'http://10.0.0.5:18700/')
    expect(viaUrl.out).toMatch(/http:\/\/10\.0\.0\.5:18700\/join\/msi_/)
    const listed = await run('invite', 'list')
    expect(listed.out).toContain('待使用')
    expect(listed.out).toContain('王五（wangwu）')
    expect(listed.out).not.toContain(link![1]!) // 列表里没有 code
    const token = await admin(rig)
    const invs = await list(rig, token)
    expect(invs.find(i => i.botId === 'wangwu-bot')).toMatchObject({ note: '新同事', createdBy: 'admin1' })
    expect((await redeem(rig, { code: link![1] })).status).toBe(200)
    expect((await run('invite', 'list')).out).toContain('已使用')
    const second = invs.find(i => i.botId === 'wang-2')!
    expect((await run('invite', 'revoke', second.id)).code).toBe(0)
    expect((await run('invite', 'list')).out).toContain('已作废')
    expect((await run('invite', 'revoke', second.id)).code).toBe(1) // 已经作废过
    expect((await run('invite', 'create', '--owner', 'x', '--role', 'boss')).code).toBe(1) // 角色不在清单里
    expect((await run('invite', 'create', '--role', 'dev')).code).toBe(2) // 缺 --owner
  })
})
