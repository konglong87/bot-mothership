import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AuditLog } from '../src/collab/audit.ts'
import { MothershipAudit } from '../src/audit.ts'
import { runCli } from '../src/cli.ts'
import { DeviceLogin } from '../src/device-login.ts'
import { Mailbox } from '../src/mailbox.ts'
import { Registry } from '../src/registry.ts'
import { SqliteStore } from '../src/store/sqlite.ts'
import { TeamMemory } from '../src/team-memory.ts'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

async function cli(dir: string, by: string, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
  const lines: string[] = []
  const errs: string[] = []
  const realError = console.error
  console.error = (...a: unknown[]) => void errs.push(a.join(' '))
  try {
    const code = await runCli([...args, '--db', join(dir, 'm.db'), '--config', join(dir, 'config.json'), '--by', by], line => lines.push(line))
    return { code, out: lines.join('\n'), err: errs.join('\n') }
  } finally {
    console.error = realError
  }
}

/** 开一个只在 fn 里用的存储（命令行是另一个进程，用完要关，才不会和它抢）。 */
async function withServices<T>(dir: string, fn: (s: { registry: Registry; devices: DeviceLogin; team: TeamMemory; mailbox: Mailbox }) => Promise<T>): Promise<T> {
  const store = new SqliteStore(join(dir, 'm.db'))
  const registry = new Registry(store)
  const audit = new MothershipAudit(new AuditLog(join(dir, 'audit.jsonl')))
  const mailbox = new Mailbox(store, registry, audit)
  try {
    return await fn({ registry, devices: new DeviceLogin(store, registry, audit), team: new TeamMemory(store, registry, audit, mailbox, { approvers: ['lilei'] }), mailbox })
  } finally {
    await audit.flush()
    await store.close()
  }
}

const start = (devices: DeviceLogin, over: Record<string, unknown> = {}) => devices.start({ client: { name: 'dsh-plugin', version: '0.1.0' }, localBotId: 'local-dev', displayName: '小李的开发助手', description: '写代码', wantBotId: 'li-dev', ...over }, '127.0.0.1')

describe('命令行：设备码登录和团队记忆审批', () => {
  it('device list / approve / deny：列出待批准的、批准后新 bot 当场注册且令牌不出现在输出里、拒绝；用法错误返回 2', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-dm-'))
    dirs.push(dir)
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ root: join(dir, 'artifacts') }))
    const [ok, bad] = await withServices(dir, async ({ devices }) => [await start(devices), await start(devices, { displayName: '可疑的请求', wantBotId: undefined })])

    const list = await cli(dir, 'admin1', 'device', 'list')
    expect(list.code).toBe(0)
    expect(list.out).toContain(ok.userCode)
    expect(list.out).toContain(bad.userCode)
    expect(list.out).toMatch(/显示名=小李的开发助手.*想要的id=li-dev/)
    expect(list.out).toContain('说明=写代码')

    expect((await cli(dir, 'admin1', 'device', 'approve', ok.userCode, '--owner', 'lilei', '--role', 'dev')).code).toBe(2) // 缺 --bot
    expect((await cli(dir, 'admin1', 'device', 'approve', ok.userCode, '--bot', 'li-dev', '--owner', 'lilei', '--role', 'boss')).code).toBe(2)
    expect((await cli(dir, 'admin1', 'device', 'approve', ok.userCode, '--bot', 'li-dev', '--owner', 'lilei', '--role', 'dev', '--trust', 'weird')).code).toBe(2)
    const approved = await cli(dir, 'admin1', 'device', 'approve', ok.userCode.toLowerCase(), '--bot', 'li-dev', '--owner', 'lilei', '--role', 'dev')
    expect(approved.code).toBe(0)
    expect(approved.out).toContain('新注册 li-dev')
    expect(approved.out).not.toMatch(/mst_/) // 令牌不在命令行里显示
    expect((await cli(dir, 'admin1', 'list')).out).toMatch(/li-dev .*主人=lilei .*角色=dev .*信任=local .*active/)

    expect((await cli(dir, 'admin1', 'device', 'deny', bad.userCode)).out).toContain('已拒绝')
    expect((await cli(dir, 'admin1', 'device', 'list')).out).toContain('没有待批准')
    expect((await cli(dir, 'admin1', 'device', 'list', '--all')).out).toMatch(/已批准.*\n.*已拒绝|已拒绝.*\n.*已批准/)
    const again = await cli(dir, 'admin1', 'device', 'approve', ok.userCode, '--bot', 'other', '--owner', 'lilei', '--role', 'dev')
    expect(again.code).toBe(1)
    expect(again.err).toContain('UNKNOWN_CODE')

    // 设备这一侧：批准的领到令牌，被拒绝的收到拒绝
    await withServices(dir, async ({ devices, registry }) => {
      expect((await devices.poll(ok.deviceCode, '127.0.0.1')).status).toBe('ok')
      expect((await devices.poll(bad.deviceCode, '127.0.0.1')).status).toBe('denied')
      expect(await registry.get('li-dev')).toMatchObject({ displayName: '小李的开发助手', description: '写代码' })
    })
  })

  it('已有 bot 再登录：命令行提示「批准 = 换发令牌」，批准后旧令牌作废；register 可以带显示名和说明', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-dm-'))
    dirs.push(dir)
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ root: join(dir, 'artifacts') }))
    const tokenFile = join(dir, 'li.token')
    expect((await cli(dir, 'admin1', 'register', '--id', 'li-dev', '--owner', 'lilei', '--role', 'dev', '--trust', 'local', '--token-file', tokenFile, '--display-name', '小李的开发助手', '--description', '写代码')).code).toBe(0)
    const s = await withServices(dir, async ({ devices }) => start(devices))
    expect((await cli(dir, 'admin1', 'device', 'list')).out).toContain('已存在：批准 = 换发令牌')
    const r = await cli(dir, 'admin1', 'device', 'approve', s.userCode, '--bot', 'li-dev', '--owner', 'lilei', '--role', 'dev')
    expect(r.code).toBe(0)
    expect(r.out).toContain('令牌已换发')
    await withServices(dir, async ({ registry }) => {
      const old = (await import('node:fs')).readFileSync(tokenFile, 'utf8').trim()
      expect((await registry.authenticate(old)).ok).toBe(false)
      expect((await registry.get('li-dev'))?.displayName).toBe('小李的开发助手')
    })
  })

  it('memory proposals / approve / reject：只有配置里的审批人能批；批准后进入条目并通知提议 bot 的主人；非审批人、没配置审批人都被拒绝', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-dm-'))
    dirs.push(dir)
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ root: join(dir, 'artifacts'), mothership: { memoryApprovers: ['lilei'] } }))
    const [p1, p2] = await withServices(dir, async ({ registry, team }) => {
      await registry.register({ id: 'li-dev', owner: 'zhangsan', role: 'dev', trust: 'local' })
      const bot = (await registry.get('li-dev'))!
      const ctx = { actor: { kind: 'bot' as const, id: 'li-dev' } }
      return [await team.propose(bot, { op: 'add', topic: '经验', text: '改配置要先备份', source: { kind: 'bot', id: 'li-dev' } }, undefined, ctx), await team.propose(bot, { op: 'add', text: '这条会被拒绝', source: { kind: 'bot', id: 'li-dev' } }, undefined, ctx)]
    })

    const list = await cli(dir, 'lilei', 'memory', 'proposals')
    expect(list.out).toContain(p1.proposalId)
    expect(list.out).toMatch(/pending.*by=bot:li-dev.*add.*\[经验\].*改配置要先备份/)

    const denied = await cli(dir, 'mallory', 'memory', 'approve', p1.proposalId)
    expect(denied.code).toBe(1)
    expect(denied.err).toContain('NOT_APPROVER')
    expect((await cli(dir, 'lilei', 'memory', 'proposals')).out).toContain(p1.proposalId) // 还是待审批

    const ok = await cli(dir, 'lilei', 'memory', 'approve', p1.proposalId)
    expect(ok.code).toBe(0)
    expect(ok.out).toMatch(/seq=1.*TM-1.*改配置要先备份/)
    const rej = await cli(dir, 'lilei', 'memory', 'reject', p2.proposalId, '--reason', '太笼统')
    expect(rej.out).toContain('已拒绝')
    expect((await cli(dir, 'lilei', 'memory', 'approve', p2.proposalId)).err).toContain('NOT_PENDING')
    expect((await cli(dir, 'lilei', 'memory', 'proposals')).out).toContain('没有提议')
    const all = (await cli(dir, 'lilei', 'memory', 'proposals', '--status', 'all')).out
    expect(all).toMatch(/applied.*seq=1/)
    expect(all).toMatch(/rejected.*原因=太笼统/)
    // 通知了提议 bot 的主人 zhangsan（不是批准人）
    const inbox = (await cli(dir, 'admin1', 'inbox', 'zhangsan')).out
    expect(inbox).toMatch(/批准/)
    expect(inbox).toMatch(/拒绝.*太笼统/)
    expect((await cli(dir, 'admin1', 'inbox', 'lilei')).out).toContain('没有消息')
    expect((await cli(dir, 'lilei', 'memory', 'proposals', '--status', 'bogus')).code).toBe(2)
    expect((await cli(dir, 'lilei', 'memory', 'approve')).code).toBe(2)

    // 配置里没有审批人：谁都批不了
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ root: join(dir, 'artifacts') }))
    expect((await cli(dir, 'lilei', 'memory', 'approve', p1.proposalId)).err).toContain('memoryApprovers')
  })
})
