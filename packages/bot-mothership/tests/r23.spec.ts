import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import { MIGRATIONS, SqliteStore } from '../src/store/sqlite.ts'
import { personLabel, parsePersonName } from '../src/people.ts'
import { api, connect, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const admin = async (rig: Rig, name = 'lilei') => (await rig.m.adminTokens.create(name)).token
const people = async (rig: Rig, token: string) => (await api(rig, 'GET', '/admin/v1/people', { token })).body.people as Array<{ id: string; displayName: string; bots: number; createdAt: string; updatedAt: string }>
const rename = (rig: Rig, token: string | undefined, id: string, displayName: unknown) => api(rig, 'PATCH', `/admin/v1/people/${id}`, { ...(token ? { token } : {}), body: { displayName } })
const renamedAudit = async (rig: Rig) => (await rig.m.audit.read()).filter(e => e.kind === 'admin.person.renamed')

async function deviceStart(rig: Rig, local: string) {
  const r = await api(rig, 'POST', '/v1/device/start', { body: { client: { name: 'dsh-plugin', version: '0.1.0' }, localBotId: local, displayName: `${local} 的助手`, wantBotId: local } })
  return r.body as { userCode: string; deviceCode: string }
}
const approve = (rig: Rig, token: string, code: string, body: Record<string, unknown>) => api(rig, 'POST', `/admin/v1/devices/${code}/approve`, { token, body: { role: 'dev', trust: 'local', ...body } })

describe('迁移 v12：people 表，现有 bot 的主人一次补齐', () => {
  it('老库（v11）里的 owner 都补成人：显示名 = 编号，创建时间 = 这个人名下最早的 bot；吊销的 bot 的主人也补；升到 v12', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'r23-mig-'))
    try {
      const path = join(dir, 'old.db')
      const db = new DatabaseSync(path)
      for (const m of MIGRATIONS.filter(x => x.version <= 11)) {
        db.exec(m.sql)
        db.exec(`PRAGMA user_version = ${m.version}`)
      }
      const ins = db.prepare('INSERT INTO bots (id, owner, role, trust, token_hash, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      ins.run('a-2', 'lilei', 'dev', 'local', 'h2', 'active', '2026-01-02T00:00:00.000Z')
      ins.run('a-1', 'lilei', 'dev', 'local', 'h1', 'active', '2026-01-01T00:00:00.000Z')
      ins.run('b-1', 'zhangsan', 'dev', 'local', 'h3', 'revoked', '2026-01-05T00:00:00.000Z')
      db.close()
      const store = new SqliteStore(path)
      const list = await store.people.list()
      expect(list.map(p => [p.id, p.displayName, p.createdAt, p.updatedAt])).toEqual([
        ['lilei', 'lilei', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'],
        ['zhangsan', 'zhangsan', '2026-01-05T00:00:00.000Z', '2026-01-05T00:00:00.000Z']
      ])
      await store.close()
      const check = new DatabaseSync(path)
      expect((check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(MIGRATIONS.at(-1)!.version)
      check.close()
      // 再打开一次不会重复补
      const again = new SqliteStore(path)
      expect(await again.people.list()).toHaveLength(2)
      await again.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('没有 bot 的老库升级后 people 是空的', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'r23-mig-'))
    try {
      const store = new SqliteStore(join(dir, 'empty.db'))
      expect(await store.people.list()).toEqual([])
      await store.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('注册 bot 时自动建「人」', () => {
  it('注册（命令行 / rig.add）的新主人自动建一条，显示名 = 编号；同一个主人的第二个 bot 不重复建', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    await rig.add('li-dev', 'dev', 'local', 'lilei')
    await rig.add('li-asst', 'assistant', 'local', 'lilei')
    await rig.add('zhang-dev', 'dev', 'local', 'zhangsan')
    const list = await people(rig, token)
    expect(list.map(p => [p.id, p.displayName, p.bots])).toEqual([['lilei', 'lilei', 2], ['zhangsan', 'zhangsan', 1]])
    expect(Date.parse(list[0]!.createdAt)).toBeGreaterThan(0)
    expect(list[0]!.updatedAt).toBe(list[0]!.createdAt)
  })

  it('设备码批准不带显示名：新主人显示名 = 编号；已经存在的人不动', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    await rig.add('old-bot', 'dev', 'local', 'wangwu')
    await rename(rig, token, 'wangwu', '王五')
    const a = await deviceStart(rig, 'new-a')
    expect((await approve(rig, token, a.userCode, { botId: 'new-a', owner: 'zhaoliu' })).status).toBe(200)
    const b = await deviceStart(rig, 'new-b')
    expect((await approve(rig, token, b.userCode, { botId: 'new-b', owner: 'wangwu' })).status).toBe(200) // 已存在的人，没给显示名
    const byId = Object.fromEntries((await people(rig, token)).map(p => [p.id, p]))
    expect(byId.zhaoliu!.displayName).toBe('zhaoliu')
    expect(byId.wangwu!.displayName).toBe('王五') // 没被覆盖
    expect(byId.wangwu!.bots).toBe(2)
  })

  it('设备码批准带显示名：新主人用它；已经存在的人给了不同的名字 = 改名（审计 admin.person.renamed，via device-approve）；空白当作没给', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const a = await deviceStart(rig, 'new-a')
    expect((await approve(rig, token, a.userCode, { botId: 'new-a', owner: 'zhangsan', ownerName: '  张三  ' })).status).toBe(200)
    expect((await people(rig, token)).find(p => p.id === 'zhangsan')!.displayName).toBe('张三') // 去掉首尾空格
    expect(await renamedAudit(rig)).toHaveLength(0) // 新建不算改名
    const b = await deviceStart(rig, 'new-b')
    expect((await approve(rig, token, b.userCode, { botId: 'new-b', owner: 'zhangsan', ownerName: '张三丰' })).status).toBe(200)
    expect((await people(rig, token)).find(p => p.id === 'zhangsan')!.displayName).toBe('张三丰')
    expect((await renamedAudit(rig))[0]).toMatchObject({ admin: 'lilei', person: 'zhangsan', before: '张三', after: '张三丰', via: 'device-approve' })
    const c = await deviceStart(rig, 'new-c')
    expect((await approve(rig, token, c.userCode, { botId: 'new-c', owner: 'zhangsan', ownerName: '   ' })).status).toBe(200)
    expect((await people(rig, token)).find(p => p.id === 'zhangsan')!.displayName).toBe('张三丰')
    // 审计里的 device.approve 带着 ownerName
    expect((await rig.m.audit.read()).find(e => e.kind === 'admin.device.approve')).toMatchObject({ botId: 'new-a', owner: 'zhangsan', ownerName: '  张三  '.trim() === '张三' ? expect.any(String) : '' })
  })

  it('批准时显示名太长（33 个字）→ 400，什么都没建；32 个字可以', async () => {
    const rig = await startRig()
    const token = await admin(rig)
    const a = await deviceStart(rig, 'new-a')
    expect((await approve(rig, token, a.userCode, { botId: 'new-a', owner: 'zhangsan', ownerName: '长'.repeat(33) })).status).toBe(400)
    expect(await people(rig, token)).toHaveLength(0)
    expect((await rig.m.registry.get('new-a'))).toBeUndefined()
    expect((await approve(rig, token, a.userCode, { botId: 'new-a', owner: 'zhangsan', ownerName: '长'.repeat(32) })).status).toBe(200)
    expect((await people(rig, token))[0]!.displayName).toBe('长'.repeat(32))
  })

  it('命令行 device approve --owner-name（另一个进程）：建人 / 改名；不给就不动', async () => {
    const rig = await startRig()
    rig.clock.ms = Date.now() // 命令行是另一个进程，用真实时间；设备码的有效期要按它算
    const cfg = join(rig.dir, 'cli-config.json')
    writeFileSync(cfg, JSON.stringify({ root: join(rig.dir, 'artifacts') }))
    const lines: string[] = []
    const run = async (...args: string[]) => {
      const code = await runCli([...args, '--db', join(rig.dir, 'mothership.db'), '--config', cfg, '--by', 'admin1'], l => lines.push(l))
      if (code !== 0) lines.push(`（退出码 ${code}）`)
      return code
    }
    const a = await deviceStart(rig, 'cli-a')
    expect(await run('device', 'approve', a.userCode, '--bot', 'cli-a', '--owner', 'lisi', '--owner-name', '李四', '--role', 'dev')).toBe(0)
    const token = await admin(rig)
    expect((await people(rig, token)).find(p => p.id === 'lisi')!.displayName).toBe('李四')
    const b = await deviceStart(rig, 'cli-b')
    expect(await run('device', 'approve', b.userCode, '--bot', 'cli-b', '--owner', 'lisi', '--role', 'dev')).toBe(0)
    expect((await people(rig, token)).find(p => p.id === 'lisi')!.displayName).toBe('李四')
    const c = await deviceStart(rig, 'cli-c')
    expect(await run('device', 'approve', c.userCode, '--bot', 'cli-c', '--owner', 'lisi', '--owner-name', '长'.repeat(40), '--role', 'dev')).toBe(1) // 太长
    expect(await rig.m.registry.get('cli-c')).toBeUndefined()
  })
})

describe('改显示名（GET / PATCH /admin/v1/people）', () => {
  async function setup() {
    const rig = await startRig()
    await rig.add('li-dev', 'dev', 'local', 'lilei')
    await rig.add('zhang-dev', 'dev', 'local', 'zhangsan')
    return { rig, token: await admin(rig, 'boss') }
  }

  it('改名：去掉首尾空格；编号不变；写审计 admin.person.renamed（改前改后、管理员）；列表里马上是新名字', async () => {
    const { rig, token } = await setup()
    const r = await rename(rig, token, 'lilei', '  李雷  ')
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, changed: true, person: { id: 'lilei', displayName: '李雷', bots: 1 } })
    expect((await people(rig, token)).map(p => [p.id, p.displayName])).toEqual([['lilei', '李雷'], ['zhangsan', 'zhangsan']])
    expect((await renamedAudit(rig))[0]).toMatchObject({ admin: 'boss', person: 'lilei', before: 'lilei', after: '李雷' })
    expect((await rig.m.registry.mustGet('li-dev')).owner).toBe('lilei') // 编号还是编号
  })

  it('长度 1～32 个字（汉字算 1 个）；空、全是空格、太长、不是文字、带控制字符都 400；改成一样的不写审计', async () => {
    const { rig, token } = await setup()
    for (const bad of ['', '   ', '长'.repeat(33), 'a'.repeat(33), 123, null, undefined, 'a\u0000b', 'tab\tname']) expect((await rename(rig, token, 'lilei', bad)).status, JSON.stringify(bad)).toBe(400)
    expect((await rename(rig, token, 'lilei', '长'.repeat(32))).status).toBe(200)
    expect((await rename(rig, token, 'lilei', 'a')).status).toBe(200) // 1 个字
    expect((await renamedAudit(rig))).toHaveLength(2)
    const same = await rename(rig, token, 'lilei', ' a ')
    expect(same.body.changed).toBe(false)
    expect(await renamedAudit(rig)).toHaveLength(2)
  })

  it('不存在的人 404；没有管理员令牌 / bot 令牌 401', async () => {
    const { rig, token } = await setup()
    expect((await rename(rig, token, 'nobody', '某人')).status).toBe(404)
    expect((await rename(rig, undefined, 'lilei', '李雷')).status).toBe(401)
    expect((await rename(rig, rig.tokens.get('li-dev'), 'lilei', '李雷')).status).toBe(401)
    expect((await api(rig, 'GET', '/admin/v1/people')).status).toBe(401)
    expect((await people(rig, token)).find(p => p.id === 'lilei')!.displayName).toBe('lilei')
  })

  it('parsePersonName / personLabel：显示「显示名（编号）」，相同只显示一个', () => {
    expect(parsePersonName('  张三 ')).toBe('张三')
    expect(personLabel('zhangsan', '张三')).toBe('张三（zhangsan）')
    expect(personLabel('zhangsan', 'zhangsan')).toBe('zhangsan')
    expect(personLabel('zhangsan')).toBe('zhangsan')
  })
})

describe('接口里带上 ownerName（只增字段，owner 还是编号）', () => {
  async function setup() {
    const rig = await startRig()
    const dev = await connect(rig, await rig.add('li-dev', 'dev', 'local', 'lilei'))
    await rig.add('zhang-dev', 'dev', 'local', 'zhangsan')
    const token = await admin(rig)
    await rename(rig, token, 'lilei', '李雷')
    return { rig, dev, token }
  }
  const get = (rig: Rig, token: string, path: string) => api(rig, 'GET', `/admin/v1/${path}`, { token })

  it('bot 名录和 bot 详情：owner 是编号、ownerName 是显示名（没设过 = 编号）；改名后马上变', async () => {
    const { rig, token } = await setup()
    const bots = (await get(rig, token, 'bots')).body.bots
    expect(bots.find((b: { id: string }) => b.id === 'li-dev')).toMatchObject({ owner: 'lilei', ownerName: '李雷' })
    expect(bots.find((b: { id: string }) => b.id === 'zhang-dev')).toMatchObject({ owner: 'zhangsan', ownerName: 'zhangsan' })
    expect((await get(rig, token, 'bots/li-dev')).body.bot).toMatchObject({ owner: 'lilei', ownerName: '李雷' })
    await rename(rig, token, 'lilei', '雷')
    expect((await get(rig, token, 'bots/li-dev')).body.bot.ownerName).toBe('雷')
    expect((await get(rig, token, 'bots?owner=lilei')).body.bots).toHaveLength(1) // 按编号筛选照旧
  })

  it('改角色申请、周知（预览和详情）、产物作者的主人、收件箱按人的统计、紧急停止按人的列表都有显示名', async () => {
    const { rig, dev, token } = await setup()
    await dev.call('my_role_request', { role: 'qa' })
    expect((await get(rig, token, 'role-requests')).body.requests[0]).toMatchObject({ owner: 'lilei', ownerName: '李雷' })
    const target = { roles: ['dev'] }
    const preview = (await api(rig, 'POST', '/admin/v1/broadcasts/preview', { token, body: { target } })).body
    expect(preview.recipients.find((r: { id: string }) => r.id === 'li-dev')).toMatchObject({ owner: 'lilei', ownerName: '李雷' })
    const sent = (await api(rig, 'POST', '/admin/v1/broadcasts', { token, body: { title: '公告', body: '发版', target } })).body
    const detail = (await get(rig, token, `broadcasts/${sent.broadcastId}`)).body
    expect(detail.recipients.find((r: { botId: string }) => r.botId === 'li-dev')).toMatchObject({ owner: 'lilei', ownerName: '李雷' })
    expect(detail.recipients.find((r: { botId: string }) => r.botId === 'zhang-dev')).toMatchObject({ owner: 'zhangsan', ownerName: 'zhangsan' })
    await dev.call('artifact_put', { project: 'p', workItem: 'DOC-1', type: 'doc', link: { url: 'https://docs.example.com/x' } })
    expect((await get(rig, token, 'artifacts')).body.artifacts[0]).toMatchObject({ authorOwner: 'lilei', authorOwnerName: '李雷' })
    await rig.m.mailbox.systemNotify({ kind: 'person', id: 'lilei' }, '给李雷的通知', undefined, { actor: { kind: 'bot', id: 'mothership' } })
    expect((await get(rig, token, 'inbox')).body.people.find((p: { person: string }) => p.person === 'lilei')).toMatchObject({ person: 'lilei', personName: '李雷' })
    // 按人紧急停止：总览里的 kill.owners 和 POST /kill 的返回都带 targetName
    const killed = await api(rig, 'POST', '/admin/v1/kill', { token, body: { scope: 'owner', target: 'lilei', on: true, reason: '测试' } })
    expect(killed.body.kill.owners[0]).toMatchObject({ target: 'lilei', targetName: '李雷' })
    expect((await get(rig, token, 'overview')).body.kill.owners[0]).toMatchObject({ target: 'lilei', targetName: '李雷' })
    await api(rig, 'POST', '/admin/v1/kill', { token, body: { scope: 'owner', target: 'lilei', on: false, reason: '恢复' } })
  })

  it('bot 能看到主人的地方也带 ownerName：名录（MCP 和 REST，按主人显示名也搜得到）、GET /v1/me、设备码领令牌', async () => {
    const { rig, dev } = await setup()
    const list = (await dev.call('bot_directory', {})).data
    const entries = (list.bots ?? list) as Array<{ id: string; owner: string; ownerName: string }>
    expect(entries.find(b => b.id === 'li-dev')).toMatchObject({ owner: 'lilei', ownerName: '李雷' })
    expect(entries.find(b => b.id === 'zhang-dev')).toMatchObject({ owner: 'zhangsan', ownerName: 'zhangsan' })
    const rest = await api(rig, 'GET', '/v1/directory?q=李雷', { token: rig.tokens.get('li-dev')! })
    expect(rest.body.bots.map((b: { id: string }) => b.id)).toEqual(['li-dev'])
    expect((await api(rig, 'GET', '/v1/me', { token: rig.tokens.get('li-dev')! })).body).toMatchObject({ owner: 'lilei', ownerName: '李雷' })
    const token = await admin(rig, 'boss2')
    const start = await deviceStart(rig, 'wang-dev')
    await approve(rig, token, start.userCode, { botId: 'wang-dev', owner: 'wangwu', ownerName: '王五' })
    const got = await api(rig, 'POST', '/v1/device/token', { body: { deviceCode: start.deviceCode } })
    expect(got.body).toMatchObject({ owner: 'wangwu', ownerName: '王五' })
  })
})
