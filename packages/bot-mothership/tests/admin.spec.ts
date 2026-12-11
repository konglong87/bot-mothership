import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as vt from 'vitest'
import { describe, expect, it } from 'vitest'
import { ConfigSchema } from '../src/collab/config.ts'
import { runCli } from '../src/cli.ts'
import { startMothership } from '../src/server.ts'
import { api, bots, connect, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

/** 管理接口的约定检查（admin-ui/tests/contract.mjs）：假接口和这里的真接口跑同一套。 */
const contractPath = '../admin-ui/tests/contract.mjs'
const { describeAdminContract } = (await import(/* @vite-ignore */ new URL(contractPath, import.meta.url).href)) as { describeAdminContract: (vt: unknown, name: string, factory: () => Promise<{ base: string; token: string; adminName: string; close: () => Promise<void> }>) => void }

const setup = async (over: Record<string, unknown> = {}) => {
  const rig = await startRig({ memoryApprovers: ['lilei'], ...over })
  const dev = await rig.add('li-dev', 'dev', 'local', 'lilei')
  const design = await rig.add('zhang-design', 'design', 'local', 'zhangsan')
  const admin = (await rig.m.adminTokens.create('lilei')).token
  const viewer = (await rig.m.adminTokens.create('viewer')).token
  return { rig, dev, design, admin, viewer }
}

const adm = (rig: Rig, token: string | undefined, method: 'GET' | 'POST', path: string, body?: unknown) => api(rig, method, `/admin/v1/${path}`, { ...(token ? { token } : {}), ...(body !== undefined ? { body } : {}) })

// ---------- 约定检查（真接口） ----------

describeAdminContract(vt, '真接口（母舰）', async () => {
  // 契约检查要在整组用例之间共用一个母舰，所以这里自己起（helpers 的 startRig 每个用例结束就关）
  const dir = mkdtempSync(join(tmpdir(), 'mothership-contract-'))
  const parsed = ConfigSchema.parse({ root: join(dir, 'artifacts'), owners: { 'REQ-M001': 'lilei' }, mergers: ['lilei'], defaultPerson: 'lead' })
  const m = await startMothership({ dbPath: join(dir, 'mothership.db'), collab: { ...parsed, auditPath: join(dir, 'audit.jsonl') }, memoryApprovers: ['lilei'], viewReasonOptional: false })
  const dev = (await m.registry.register({ id: 'li-dev', owner: 'lilei', role: 'dev', trust: 'local' })).token
  await m.registry.register({ id: 'zhang-design', owner: 'zhangsan', role: 'design', trust: 'local' })
  const admin = (await m.adminTokens.create('lilei')).token
  // 给检查准备一点数据：一条消息（「看正文」要用）
  const client = await connect({ url: m.url } as Rig, dev)
  await client.call('notify', { to: 'zhang-design', body: '契约检查用的消息' })
  await client.client.close()
  return {
    base: m.url,
    token: admin,
    adminName: 'lilei',
    close: async () => {
      await m.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

// ---------- 鉴权和页面 ----------

describe('管理员令牌', () => {
  it('bot 令牌进不了管理接口，管理员令牌也进不了 bot 接口；吊销后立刻失效', async () => {
    const { rig, dev, admin } = await setup()
    expect((await adm(rig, dev, 'GET', 'overview')).status).toBe(401)
    expect((await adm(rig, undefined, 'GET', 'overview')).status).toBe(401)
    expect((await adm(rig, admin, 'GET', 'overview')).status).toBe(200)
    expect((await api(rig, 'GET', '/v1/me', { token: admin })).status).toBe(401)
    expect((await api(rig, 'POST', '/mcp', { token: admin, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status).toBe(401)
    await rig.m.adminTokens.revoke('lilei')
    expect((await adm(rig, admin, 'GET', 'overview')).status).toBe(401)
    const audit = await rig.m.audit.read()
    expect(audit.filter(e => e.kind === 'auth.denied' && String((e as { path?: string }).path).startsWith('/admin/v1')).length).toBeGreaterThanOrEqual(2)
  })

  it('命令行 admin token create / list / revoke：令牌只显示一次，库里只有哈希', async () => {
    const dir = (await startRig()).dir
    const run = async (...args: string[]) => {
      const lines: string[] = []
      const code = await runCli([...args, '--db', join(dir, 'cli.db'), '--config', join(dir, 'cli-config.json'), '--by', 'admin1'], line => lines.push(line))
      return { code, text: lines.join('\n') }
    }
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'cli-config.json'), JSON.stringify({ root: join(dir, 'cli-artifacts'), owners: {}, mergers: ['lilei'], defaultPerson: 'lead', auditPath: join(dir, 'cli-audit.jsonl') }))
    const created = await run('admin', 'token', 'create', '--name', 'lilei')
    expect(created.code).toBe(0)
    const token = /msa_[A-Za-z0-9_-]+/.exec(created.text)?.[0]
    expect(token).toBeTruthy()
    expect((await run('admin', 'token', 'create', '--name', 'lilei')).code).toBe(1) // 重名
    const list = await run('admin', 'token', 'list')
    expect(list.text).toContain('lilei')
    expect(list.text).not.toContain(token!)
    expect(readFileSync(join(dir, 'cli.db')).includes(Buffer.from(token!))).toBe(false)
    expect((await run('admin', 'token', 'revoke', 'lilei')).code).toBe(0)
    expect((await run('admin', 'token', 'list')).text).toContain('已吊销')
    expect((await run('admin', 'token', 'revoke', 'nobody')).code).toBe(1)
  })

  it('/admin/ 提供管理页面；路径穿越取不到；别的来源的 Origin 被拒，同源的放行', async () => {
    const { rig, admin } = await setup()
    const page = await fetch(`${rig.url}/admin/`)
    expect(page.status).toBe(200)
    expect(page.headers.get('content-type')).toContain('text/html')
    expect(await page.text()).toContain('母舰管理后台')
    expect((await fetch(`${rig.url}/admin/js/app.js`)).status).toBe(200)
    expect([401, 404]).toContain((await fetch(`${rig.url}/admin/%2e%2e/dev/fake-admin.mjs`)).status)
    expect((await fetch(`${rig.url}/admin/nope.js`)).status).toBe(404)
    const host = rig.url.replace('http://', '')
    const foreign = await fetch(`${rig.url}/admin/v1/overview`, { headers: { authorization: `Bearer ${admin}`, origin: 'http://evil.example' } })
    expect(foreign.status).toBe(403)
    const same = await fetch(`${rig.url}/admin/v1/kill`, { method: 'POST', headers: { authorization: `Bearer ${admin}`, origin: `http://${host}`, 'content-type': 'application/json' }, body: JSON.stringify({ scope: 'global', on: false, reason: '同源检查' }) })
    expect(same.status).toBe(200)
    // bot 接口对浏览器来源仍然一律拒绝
    expect((await fetch(`${rig.url}/v1/me`, { headers: { origin: `http://${host}` } })).status).toBe(403)
  })
})

// ---------- 管理操作 ----------

describe('管理操作都写审计，记下管理员', () => {
  it('停用 / 启用：停用后 bot 令牌不认（推送断开），启用后恢复；吊销不可恢复', async () => {
    const { rig, dev, admin } = await setup()
    expect((await api(rig, 'GET', '/v1/me', { token: dev })).status).toBe(200)
    const off = await adm(rig, admin, 'POST', 'bots/li-dev/disable', { reason: '换电脑' })
    expect(off.body.bot.status).toBe('disabled')
    expect((await api(rig, 'GET', '/v1/me', { token: dev })).status).toBe(401)
    expect((await adm(rig, admin, 'POST', 'bots/li-dev/disable')).status).toBe(200) // 重复停用无害
    expect((await adm(rig, admin, 'POST', 'bots/li-dev/enable')).body.bot.status).toBe('active')
    expect((await api(rig, 'GET', '/v1/me', { token: dev })).status).toBe(200)
    expect((await adm(rig, admin, 'POST', 'bots/li-dev/enable')).status).toBe(409)
    expect((await adm(rig, admin, 'POST', 'bots/li-dev/revoke')).body.bot.status).toBe('revoked')
    expect((await adm(rig, admin, 'POST', 'bots/li-dev/enable')).status).toBe(409)
    expect((await api(rig, 'GET', '/v1/me', { token: dev })).status).toBe(401)
    const kinds = (await rig.m.audit.read()).filter(e => String(e.kind).startsWith('admin.bot.'))
    expect(kinds.map(e => e.kind)).toEqual(['admin.bot.disable', 'admin.bot.disable', 'admin.bot.enable', 'admin.bot.revoke'])
    expect(kinds.every(e => (e as { admin?: string }).admin === 'lilei')).toBe(true)
    expect((kinds[0] as { reason?: string }).reason).toBe('换电脑')
  })

  it('强制释放租约', async () => {
    const { rig, admin } = await setup()
    await rig.m.registry.acquireLease('li-dev', 'mac-1', 60_000)
    expect((await adm(rig, admin, 'GET', 'bots?owner=lilei')).body.bots[0].lease.instance).toBe('mac-1')
    expect((await adm(rig, admin, 'POST', 'bots/li-dev/lease/release')).body.bot.lease).toBeNull()
    expect((await adm(rig, admin, 'POST', 'bots/li-dev/lease/release')).status).toBe(409)
  })

  it('设备码登录：管理员在页面里批准，设备领到令牌；换发（已存在）和规则报错', async () => {
    const { rig, admin } = await setup()
    const start = await api(rig, 'POST', '/v1/device/start', { body: { client: { name: 'dsh-plugin', version: '0.1.0' }, localBotId: 'wang-dev', displayName: '王五的开发', wantBotId: 'wang-dev' } })
    const list = await adm(rig, admin, 'GET', 'devices')
    expect(list.body.devices).toHaveLength(1)
    expect(list.body.devices[0]).toMatchObject({ userCode: start.body.userCode, wantBotExists: false, status: 'pending' })
    expect(JSON.stringify(list.body)).not.toContain(start.body.deviceCode)
    expect((await adm(rig, admin, 'POST', `devices/${start.body.userCode}/approve`, { botId: 'wang-dev', owner: 'wangwu', role: 'review', trust: 'local' })).status).toBe(400) // 评审只能托管
    const ok = await adm(rig, admin, 'POST', `devices/${start.body.userCode}/approve`, { botId: 'wang-dev', owner: 'wangwu', role: 'dev', trust: 'local' })
    expect(ok.body).toEqual({ ok: true, botId: 'wang-dev', replaced: false })
    const got = await api(rig, 'POST', '/v1/device/token', { body: { deviceCode: start.body.deviceCode } })
    expect(got.status).toBe(200)
    expect(got.body.token).toMatch(/^mst_/)
    expect((await adm(rig, admin, 'POST', `devices/${start.body.userCode}/approve`, { botId: 'wang-dev', owner: 'wangwu', role: 'dev' })).status).toBeGreaterThanOrEqual(400)
    // 换发
    const again = await api(rig, 'POST', '/v1/device/start', { body: { client: { name: 'dsh-plugin', version: '0.1.0' }, localBotId: 'li-dev', displayName: '李雷', wantBotId: 'li-dev' } })
    expect((await adm(rig, admin, 'GET', 'devices')).body.devices[0].wantBotExists).toBe(true)
    expect((await adm(rig, admin, 'POST', `devices/${again.body.userCode}/approve`, { botId: 'li-dev', owner: 'someone-else', role: 'dev' })).status).toBe(400) // 身份必须一致
    expect((await adm(rig, admin, 'POST', `devices/${again.body.userCode}/approve`, { botId: 'li-dev', owner: 'lilei', role: 'dev' })).body.replaced).toBe(true)
    // 拒绝
    const third = await api(rig, 'POST', '/v1/device/start', { body: { client: { name: 'x', version: '1' }, localBotId: 'x-bot', displayName: 'x' } })
    expect((await adm(rig, admin, 'POST', `devices/${third.body.userCode}/deny`, { reason: '不认识' })).status).toBe(200)
    expect((await api(rig, 'POST', '/v1/device/token', { body: { deviceCode: third.body.deviceCode } })).status).toBe(403)
    expect((await adm(rig, admin, 'POST', `devices/${third.body.userCode}/deny`)).status).toBeGreaterThanOrEqual(400)
    const approved = (await rig.m.audit.read()).filter(e => e.kind === 'admin.device.approve')
    expect(approved).toHaveLength(2)
    expect(approved[0]).toMatchObject({ admin: 'lilei', botId: 'wang-dev', owner: 'wangwu' })
  })

  it('名录里每个 bot 的 pending：想换发令牌的设备码、改角色申请、记忆提议各算各的，处理掉就清零', async () => {
    const { rig, dev, design, admin } = await setup()
    const pending = async (id: string) => (await adm(rig, admin, 'GET', 'bots')).body.bots.find((b: { id: string }) => b.id === id).pending
    expect(await pending('li-dev')).toEqual({ devices: 0, roleRequests: 0, proposals: 0 })
    await api(rig, 'POST', '/v1/memory/team/proposals', { token: dev, body: { space: 'team', op: 'add', topic: '提交规范', text: '提交信息用中文。', source: { kind: 'bot', id: 'li-dev' } } })
    const start = await api(rig, 'POST', '/v1/device/start', { body: { client: { name: 'dsh-plugin', version: '0.1.0' }, localBotId: 'li-dev', displayName: '李雷', wantBotId: 'li-dev' } })
    await api(rig, 'POST', '/v1/me/role-request', { token: design, body: { role: 'dev', reason: '换岗' } })
    expect(await pending('li-dev')).toEqual({ devices: 1, roleRequests: 0, proposals: 1 })
    expect(await pending('zhang-design')).toEqual({ devices: 0, roleRequests: 1, proposals: 0 })
    expect((await adm(rig, admin, 'GET', 'bots/li-dev')).body.bot.pending).toEqual({ devices: 1, roleRequests: 0, proposals: 1 })
    await adm(rig, admin, 'POST', `devices/${start.body.userCode}/deny`, { reason: '不是我' })
    expect((await pending('li-dev')).devices).toBe(0)
  })

  it('团队记忆提议：审批人能批准 / 拒绝，不在名单里的得到 403 not_approver；改动前后对照', async () => {
    const { rig, dev, admin, viewer } = await setup()
    const post = (body: unknown) => api(rig, 'POST', '/v1/memory/team/proposals', { token: dev, body })
    const a = await post({ space: 'team', op: 'add', topic: '提交规范', text: '提交信息用中文。', source: { kind: 'bot', id: 'li-dev' } })
    expect(a.body.status).toBe('pending')
    const me = await adm(rig, admin, 'GET', 'overview')
    expect(me.body.admin).toEqual({ name: 'lilei', canApproveMemory: true })
    expect((await adm(rig, viewer, 'GET', 'overview')).body.admin.canApproveMemory).toBe(false)

    const list = await adm(rig, admin, 'GET', 'memory/proposals')
    expect(list.body.proposals).toHaveLength(1)
    expect((await adm(rig, viewer, 'POST', `memory/proposals/${a.body.proposalId}/approve`)).body.error).toBe('not_approver')
    expect((await adm(rig, viewer, 'POST', `memory/proposals/${a.body.proposalId}/approve`)).status).toBe(403)
    expect((await adm(rig, admin, 'POST', `memory/proposals/${a.body.proposalId}/approve`, { note: '好' })).body.proposal.status).toBe('applied')
    expect((await adm(rig, admin, 'POST', `memory/proposals/${a.body.proposalId}/approve`)).status).toBe(409)
    const team = await adm(rig, admin, 'GET', 'memory/team')
    expect(team.body.current).toHaveLength(1)
    expect(team.body.history[0]).toMatchObject({ op: 'add', approvedBy: 'person:lilei' })

    const key = team.body.current[0].key
    const r = await post({ space: 'team', op: 'replace', key, text: '提交信息用中文，不超过 72 字。', source: { kind: 'bot', id: 'li-dev' } })
    const pending = (await adm(rig, admin, 'GET', 'memory/proposals')).body.proposals[0]
    expect(pending.current).toEqual({ topic: '提交规范', text: '提交信息用中文。' })
    expect((await adm(rig, admin, 'POST', `memory/proposals/${r.body.proposalId}/reject`, {})).status).toBe(400) // 拒绝要理由
    const rej = await adm(rig, admin, 'POST', `memory/proposals/${r.body.proposalId}/reject`, { reason: '太啰嗦' })
    expect(rej.body.proposal).toMatchObject({ status: 'rejected', reason: '太啰嗦' })
    expect((await adm(rig, admin, 'GET', 'memory/team')).body.current[0].text).toBe('提交信息用中文。')
    expect((await adm(rig, admin, 'GET', 'memory/proposals?status=all')).body.proposals).toHaveLength(2)
    const kinds = (await rig.m.audit.read()).map(e => e.kind)
    expect(kinds).toContain('admin.memory.approve')
    expect(kinds).toContain('admin.memory.reject')
  })

  it('看消息正文：列表没有正文；要理由；审计 admin.body.viewed 不含正文', async () => {
    const { rig, dev, admin } = await setup({ viewReasonOptional: false })
    const { call } = await connect(rig, dev)
    const sent = await call('ask', { to: 'zhang-design', workItem: 'REQ-M001', body: '这是一条不该出现在列表里的秘密正文' })
    expect(sent.isError).toBe(false)
    const list = await adm(rig, admin, 'GET', 'messages')
    expect(JSON.stringify(list.body)).not.toContain('秘密正文')
    expect(list.body.messages[0]).toMatchObject({ sender: 'li-dev', recipient: 'zhang-design', kind: 'ask', workItem: 'REQ-M001', status: 'pending', bodyChars: 17 })
    expect((await adm(rig, admin, 'GET', 'messages?bot=zhang-design&status=pending')).body.messages).toHaveLength(1)
    expect((await adm(rig, admin, 'GET', 'messages?bot=nobody')).body.messages).toHaveLength(0)
    const id = list.body.messages[0].id
    expect((await adm(rig, admin, 'POST', `messages/${id}/body`, { reason: '' })).status).toBe(400)
    const body = await adm(rig, admin, 'POST', `messages/${id}/body`, { reason: '排查卡住' })
    expect(body.body.body).toBe('这是一条不该出现在列表里的秘密正文')
    const viewed = (await rig.m.audit.read()).filter(e => e.kind === 'admin.body.viewed')
    expect(viewed).toHaveLength(1)
    expect(viewed[0]).toMatchObject({ admin: 'lilei', messageId: id, reason: '排查卡住' })
    expect(JSON.stringify(viewed[0])).not.toContain('秘密正文')
  })

  it('死信重新投递、熔断重置、审计筛选', async () => {
    const { rig, dev, admin } = await setup({ limits: { maxPairMessages: 2 } })
    const { call } = await connect(rig, dev)
    for (let i = 0; i < 3; i++) await call('notify', { to: 'zhang-design', workItem: 'REQ-M001', body: `第 ${i} 条` })
    const br = await adm(rig, admin, 'GET', 'breakers')
    expect(br.body.breakers).toHaveLength(1)
    expect((await adm(rig, admin, 'POST', `breakers/${encodeURIComponent(br.body.breakers[0].id)}/reset`)).status).toBe(200)
    expect((await adm(rig, admin, 'GET', 'breakers')).body.breakers).toHaveLength(0)
    expect((await adm(rig, admin, 'POST', `breakers/${encodeURIComponent(br.body.breakers[0].id)}/reset`)).status).toBe(404)

    const first = (await adm(rig, admin, 'GET', 'messages')).body.messages.at(-1).id
    await rig.m.store.messages.update(first, { status: 'dead', deadAt: new Date(rig.clock.ms).toISOString(), lastError: '处理超时' })
    expect((await adm(rig, admin, 'GET', 'dead-letters')).body.deadLetters).toHaveLength(1)
    expect((await adm(rig, admin, 'POST', `dead-letters/${first}/redeliver`)).body.message.status).toBe('pending')
    expect((await adm(rig, admin, 'POST', `dead-letters/${first}/redeliver`)).status).toBe(409)
    const audit = await adm(rig, admin, 'GET', 'audit?actor=lilei')
    expect(audit.body.entries.map((e: { kind: string }) => e.kind)).toEqual(expect.arrayContaining(['admin.breaker.reset', 'admin.dead.redeliver']))
    expect(audit.body.entries.every((e: { admin?: string; actor?: { id: string } }) => e.admin === 'lilei' || e.actor?.id === 'lilei')).toBe(true)
    expect(audit.body.kinds).toContain('admin.breaker.reset')
  })
})

// ---------- 紧急停止 ----------

const send = async (c: Awaited<ReturnType<typeof connect>>, to: string, body = '你好') => c.call('notify', { to, body })

describe('紧急停止', () => {
  it('停某个 bot：它发不出、别人也发不给它；别的 bot 之间不受影响；恢复后正常，期间攒下的消息还在', async () => {
    const { rig, dev, design, admin } = await setup()
    const [a, b] = [await connect(rig, dev), await connect(rig, design)]
    const c = await connect(rig, await rig.add('wang-req', 'requirement', 'local', 'wangwu'))
    expect((await adm(rig, admin, 'POST', 'kill', { scope: 'bot', target: 'zhang-design', on: true, reason: '行为异常' })).body.kill.bots[0]).toMatchObject({ target: 'zhang-design', reason: '行为异常', by: 'lilei' })

    const out = await send(b, 'li-dev')
    expect(out.isError).toBe(true)
    expect(out.data.code).toBe('PAUSED')
    expect((await send(a, 'zhang-design')).data.code).toBe('PAUSED')
    expect((await b.call('inbox_pull', {})).data.code).toBe('PAUSED')
    expect((await send(a, 'wang-req', '不受影响')).isError).toBe(false) // 别的 bot 之间照常
    expect((await send(c, 'li-dev', '不受影响')).isError).toBe(false)

    const listed = (await adm(rig, admin, 'GET', 'bots')).body.bots
    expect(listed.find((x: { id: string }) => x.id === 'zhang-design').paused).toMatchObject({ scope: 'bot', reason: '行为异常' })
    expect(listed.find((x: { id: string }) => x.id === 'li-dev').paused).toBeNull()

    await adm(rig, admin, 'POST', 'kill', { scope: 'bot', target: 'zhang-design', on: false, reason: '已排查' })
    expect((await send(a, 'zhang-design', '恢复后')).isError).toBe(false)
    expect((await b.call('inbox_pull', {})).data.messages ?? (await b.call('inbox_pull', {})).data).toBeTruthy()
    const rejected = (await rig.m.audit.read()).filter(e => e.kind === 'message.rejected' && (e as { code?: string }).code === 'PAUSED')
    expect(rejected.length).toBeGreaterThanOrEqual(2)
  })

  it('停某个人名下的全部 bot', async () => {
    const { rig, dev, design, admin } = await setup()
    const [a, b] = [await connect(rig, dev), await connect(rig, design)]
    const extra = await connect(rig, await rig.add('li-review', 'review', 'hosted', 'lilei'))
    await adm(rig, admin, 'POST', 'kill', { scope: 'owner', target: 'lilei', on: true, reason: '休假' })
    expect((await send(a, 'zhang-design')).data.code).toBe('PAUSED')
    expect((await send(b, 'li-dev')).data.code).toBe('PAUSED')
    expect((await send(extra, 'zhang-design')).data.code).toBe('PAUSED')
    const bs = (await adm(rig, admin, 'GET', 'bots')).body.bots
    expect(bs.filter((x: { paused: unknown }) => x.paused).map((x: { id: string }) => x.id).sort()).toEqual(['li-dev', 'li-review'])
    await adm(rig, admin, 'POST', 'kill', { scope: 'owner', target: 'lilei', on: false, reason: '回来了' })
    expect((await send(a, 'zhang-design')).isError).toBe(false)
  })

  it('全局停止：所有 bot 之间的消息都停，管理接口不停；恢复后继续。多档叠加时，恢复一档不会放开另一档', async () => {
    const { rig, dev, design, admin } = await setup()
    const [a, b] = [await connect(rig, dev), await connect(rig, design)]
    await adm(rig, admin, 'POST', 'kill', { scope: 'global', on: true, reason: '全停' })
    await adm(rig, admin, 'POST', 'kill', { scope: 'bot', target: 'li-dev', on: true, reason: '单停' })
    expect((await send(a, 'zhang-design')).data.code).toBe('PAUSED')
    expect((await send(b, 'li-dev')).data.code).toBe('PAUSED')
    expect((await adm(rig, admin, 'GET', 'overview')).status).toBe(200)
    expect((await adm(rig, admin, 'GET', 'overview')).body.kill.global).toMatchObject({ reason: '全停', by: 'lilei' })
    await adm(rig, admin, 'POST', 'kill', { scope: 'global', on: false, reason: '解除全局' })
    expect((await send(a, 'zhang-design')).data.code).toBe('PAUSED') // li-dev 还被单独停着
    expect((await adm(rig, admin, 'GET', 'bots')).body.bots.find((x: { id: string }) => x.id === 'li-dev').paused.scope).toBe('bot')
    await adm(rig, admin, 'POST', 'kill', { scope: 'bot', target: 'li-dev', on: false, reason: '解除单停' })
    expect((await send(a, 'zhang-design')).isError).toBe(false)
  })

  it('状态持久化：母舰重启后仍然有效，恢复也持久', async () => {
    const { rig, dev, design, admin } = await setup()
    await adm(rig, admin, 'POST', 'kill', { scope: 'global', on: true, reason: '重启测试' })
    await rig.m.close()
    const parsed = ConfigSchema.parse({ root: join(rig.dir, 'artifacts'), owners: { 'REQ-M001': 'lilei' }, mergers: ['lilei'], defaultPerson: 'lead' })
    const m2 = await startMothership({ dbPath: join(rig.dir, 'mothership.db'), collab: { ...parsed, auditPath: join(rig.dir, 'audit.jsonl') }, memoryApprovers: ['lilei'] })
    rig.m = m2
    rig.url = m2.url
    const [a] = [await connect(rig, dev)]
    expect((await send(a, 'zhang-design')).data.code).toBe('PAUSED')
    expect((await adm(rig, admin, 'GET', 'overview')).body.kill.global.reason).toBe('重启测试')
    await adm(rig, admin, 'POST', 'kill', { scope: 'global', on: false, reason: '恢复' })
    expect((await send(a, 'zhang-design')).isError).toBe(false)
    void design
  })

  it('门铃：连着的 bot 收到 event: paused / resumed；停止期间不推消息门铃，恢复后补推；重连时先告诉当前状态', async () => {
    const { rig, dev, design, admin } = await setup()
    const sender = await connect(rig, design)
    const ac = new AbortController()
    const res = await fetch(`${rig.url}/v1/push`, { headers: { authorization: `Bearer ${dev}`, 'x-bot-instance': 'test-1' }, signal: ac.signal })
    let seen = ''
    const reader = res.body!.getReader()
    const pump = (async () => {
      const dec = new TextDecoder()
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }))
        if (done) return
        seen += dec.decode(value)
      }
    })()
    const until = async (text: string, count = 1) => {
      const t0 = Date.now()
      while (seen.split(text).length - 1 < count) {
        if (Date.now() - t0 > 4000) throw new Error(`没等到 ${text}：${seen}`)
        await new Promise(r => setTimeout(r, 20))
      }
    }
    await until('event: ready')
    await adm(rig, admin, 'POST', 'kill', { scope: 'owner', target: 'lilei', on: true, reason: '门铃测试' })
    await until('event: paused')
    expect(seen).toContain('"scope":"owner"')
    const before = seen.split('event: message').length - 1
    // 发给被停 bot 的消息：直接落库（发送方 zhang-design 不在被停名单里的情况下才能发，这里让别的 owner 发给它也会被拒绝，所以先放行再停不了）
    expect((await send(sender, 'li-dev')).data.code).toBe('PAUSED')
    await adm(rig, admin, 'POST', 'kill', { scope: 'owner', target: 'lilei', on: false, reason: '解除' })
    await until('event: resumed')
    expect(seen.split('event: message').length - 1).toBe(before)
    expect((await send(sender, 'li-dev', '恢复后')).isError).toBe(false)
    await until('event: message')
    ac.abort()
    await pump
    // 重连时：仍在停止状态 → 先收到 paused
    await adm(rig, admin, 'POST', 'kill', { scope: 'bot', target: 'li-dev', on: true, reason: '再停' })
    const ac2 = new AbortController()
    const res2 = await fetch(`${rig.url}/v1/push`, { headers: { authorization: `Bearer ${dev}`, 'x-bot-instance': 'test-1' }, signal: ac2.signal })
    const reader2 = res2.body!.getReader()
    let seen2 = ''
    const dec = new TextDecoder()
    const t0 = Date.now()
    while (!seen2.includes('event: paused') && Date.now() - t0 < 4000) {
      const { value, done } = await reader2.read()
      if (done) break
      seen2 += dec.decode(value)
    }
    expect(seen2).toContain('event: ready')
    expect(seen2).toContain('event: paused')
    ac2.abort()
  })

  it('参数不合规 → 400，不写状态；停止和恢复都写审计', async () => {
    const { rig, admin } = await setup()
    expect((await adm(rig, admin, 'POST', 'kill', { scope: 'bot', target: 'li-dev', on: true })).status).toBe(400)
    expect((await adm(rig, admin, 'POST', 'kill', { scope: 'owner', target: 'ghost', on: true, reason: 'x' })).status).toBe(404)
    expect((await adm(rig, admin, 'GET', 'overview')).body.kill.bots).toEqual([])
    await adm(rig, admin, 'POST', 'kill', { scope: 'global', on: true, reason: '一' })
    await adm(rig, admin, 'POST', 'kill', { scope: 'global', on: false, reason: '二' })
    const k = (await rig.m.audit.read()).filter(e => e.kind === 'admin.kill')
    expect(k.map(e => (e as { on?: boolean }).on)).toEqual([true, false])
    expect(k[0]).toMatchObject({ admin: 'lilei', scope: 'global', reason: '一' })
  })
})

// ---------- 健康上报 ----------

describe('POST /v1/health（插件健康上报）', () => {
  it('记下最新一份，名录里显示；校验字段；无令牌 401', async () => {
    const { rig, dev, admin } = await setup()
    const report = { plugin: '0.1.0', dsh: '0.2.1-rc.3', dsBot: '0.4.3', binding: 'bound', wakeups1h: 5, failures1h: 1, usage: { tokens1h: 1200 } }
    expect((await api(rig, 'POST', '/v1/health', { body: report })).status).toBe(401)
    expect((await api(rig, 'POST', '/v1/health', { token: dev, body: report })).body).toEqual({ ok: true })
    expect((await adm(rig, admin, 'GET', 'bots')).body.bots.find((b: { id: string }) => b.id === 'li-dev').health).toMatchObject({ ...report, reportedAt: new Date(rig.clock.ms).toISOString() })
    rig.clock.ms += 60_000
    await api(rig, 'POST', '/v1/health', { token: dev, body: { ...report, wakeups1h: 9, usage: undefined } })
    const h = (await adm(rig, admin, 'GET', 'bots')).body.bots.find((b: { id: string }) => b.id === 'li-dev').health
    expect(h.wakeups1h).toBe(9)
    expect(h.usage).toBeUndefined()
    for (const bad of [{ ...report, binding: 'weird' }, { ...report, wakeups1h: -1 }, { ...report, wakeups1h: 1.5 }, { ...report, plugin: 'x'.repeat(100) }, { ...report, usage: { a: 'b' } }, 'not-object']) {
      expect((await api(rig, 'POST', '/v1/health', { token: dev, body: bad })).status, JSON.stringify(bad)).toBe(400)
    }
    expect((await api(rig, 'GET', '/v1/health', { token: dev })).status).toBe(405)
    // 没上报过的 bot：health 是 null
    expect((await adm(rig, admin, 'GET', 'bots')).body.bots.find((b: { id: string }) => b.id === 'zhang-design').health).toBeNull()
    void bots
  })
})

describe('POST /v1/health：bot 工具状态（capability，只加字段）', () => {
  const view = async (rig: Awaited<ReturnType<typeof setup>>['rig'], admin: string) => (await adm(rig, admin, 'GET', 'bots')).body.bots.find((b: { id: string }) => b.id === 'li-dev').health
  const base = { plugin: '0.3.1', dsh: '0.2.3-alpha.2', dsBot: '0.4.3', binding: 'bound', wakeups1h: 0, failures1h: 0 }

  it('四种状态都存下来、名录里原样给出（含原因）；不报（旧插件）就没有这个字段；下一份会盖掉上一份', async () => {
    const { rig, dev, admin } = await setup()
    await api(rig, 'POST', '/v1/health', { token: dev, body: base })
    expect(await view(rig, admin)).not.toHaveProperty('capability')
    for (const capability of ['ready', 'pending-restart']) {
      await api(rig, 'POST', '/v1/health', { token: dev, body: { ...base, capability } })
      const h = await view(rig, admin)
      expect(h.capability).toBe(capability)
      expect(h).not.toHaveProperty('capabilityNote')
    }
    for (const capability of ['missing', 'error']) {
      expect((await api(rig, 'POST', '/v1/health', { token: dev, body: { ...base, capability, capabilityNote: '令牌缺失：请在「接入母舰」页点「再试一次」' } })).body).toEqual({ ok: true })
      expect(await view(rig, admin)).toMatchObject({ capability, capabilityNote: '令牌缺失：请在「接入母舰」页点「再试一次」', dsh: '0.2.3-alpha.2' })
    }
    await api(rig, 'POST', '/v1/health', { token: dev, body: base }) // 又变回不报
    expect(await view(rig, admin)).not.toHaveProperty('capability')
  })

  it('dsh 拿不到时插件报 null：存成 null（后台写「未知」）；不合法的 capability / 过长的原因：400', async () => {
    const { rig, dev, admin } = await setup()
    await api(rig, 'POST', '/v1/health', { token: dev, body: { ...base, dsh: null, capability: 'ready' } })
    expect((await view(rig, admin)).dsh).toBeNull()
    for (const bad of [{ capability: 'weird' }, { capability: 1 }, { capability: 'error', capabilityNote: 'x'.repeat(121) }, { capability: 'error', capabilityNote: 'a\nb' }, { capability: 'error', capabilityNote: 5 }]) {
      expect((await api(rig, 'POST', '/v1/health', { token: dev, body: { ...base, ...bad } })).status, JSON.stringify(bad)).toBe(400)
    }
  })
})

// ---------- 产物、bot 详情、对话（方案 16.5） ----------

const openPush = async (rig: Rig, token: string, instance: string) => {
  const ac = new AbortController()
  const res = await fetch(`${rig.url}/v1/push`, { headers: { authorization: `Bearer ${token}`, 'x-bot-instance': instance }, signal: ac.signal })
  const reader = res.body!.getReader()
  let seen = ''
  const dec = new TextDecoder()
  const pump = (async () => {
    for (;;) {
      const r = await reader.read().catch(() => ({ done: true, value: undefined }))
      if (r.done) return
      seen += dec.decode(r.value)
    }
  })()
  const t0 = Date.now()
  while (!seen.includes('event: ready') && Date.now() - t0 < 4000) await new Promise(r => setTimeout(r, 10))
  return { close: async () => { ac.abort(); await pump }, seen: () => seen }
}

describe('产物页', () => {
  it('列表带作者和作者的主人；详情带版本历史和相关审计；正文要理由并写审计 admin.artifact.viewed', async () => {
    const { rig, admin } = await setup({ viewReasonOptional: false })
    const bot = { actor: { kind: 'bot' as const, id: 'li-dev' } }
    const person = { actor: { kind: 'person' as const, id: 'lilei' } }
    const v1 = await rig.m.collab.store.put(bot, { project: 'pilot', workItem: 'REQ-M001', type: 'design', content: '# 设计稿 v1\n秘密设计内容' })
    const v2 = await rig.m.collab.store.put(bot, { project: 'pilot', workItem: 'REQ-M001', type: 'design', content: '# 设计稿 v2', parentVersion: 1 })
    await rig.m.collab.store.confirm(person, `REQ-M001/design@v${v2.version}`)
    void v1

    const list = await adm(rig, admin, 'GET', 'artifacts?workItem=REQ-M001')
    expect(list.body.artifacts).toHaveLength(2)
    const newest = list.body.artifacts[0]
    expect(newest).toMatchObject({ ref: 'REQ-M001/design@v2', type: 'design', status: 'confirmed', author: { kind: 'bot', id: 'li-dev' }, authorOwner: 'lilei', confirmedBy: 'lilei' })
    expect(list.body.artifacts[1]).toMatchObject({ version: 1, status: 'draft', supersededBy: null }) // 只有已确认的旧版本才会被取代
    expect(JSON.stringify(list.body)).not.toContain('秘密设计内容') // 列表和详情都没有正文
    expect((await adm(rig, admin, 'GET', 'artifacts?author=zhang-design')).body.artifacts).toHaveLength(0)
    expect((await adm(rig, admin, 'GET', 'artifacts?status=confirmed')).body.artifacts).toHaveLength(1)

    const detail = await adm(rig, admin, 'GET', 'artifacts/REQ-M001/design/1')
    expect(detail.body.artifact.version).toBe(1)
    expect(detail.body.versions.map((v: { version: number }) => v.version)).toEqual([1, 2])
    expect(detail.body.events.map((e: { kind: string }) => e.kind)).toEqual(expect.arrayContaining(['artifact.put', 'artifact.confirm']))
    expect(JSON.stringify(detail.body)).not.toContain('秘密设计内容')
    expect((await adm(rig, admin, 'GET', 'artifacts/REQ-M001/design/9')).status).toBe(404)
    expect((await adm(rig, admin, 'GET', 'artifacts/REQ-M001/nope/1')).status).toBe(400)

    expect((await adm(rig, admin, 'POST', 'artifacts/REQ-M001/design/1/content', {})).status).toBe(400)
    const body = await adm(rig, admin, 'POST', 'artifacts/REQ-M001/design/1/content', { reason: '核对设计稿' })
    expect(body.body).toMatchObject({ ref: 'REQ-M001/design@v1', format: 'md' })
    expect(body.body.content).toContain('秘密设计内容')
    const viewed = (await rig.m.audit.read()).filter(e => e.kind === 'admin.artifact.viewed')
    expect(viewed).toHaveLength(1)
    expect(viewed[0]).toMatchObject({ admin: 'lilei', ref: 'REQ-M001/design@v1', reason: '核对设计稿' })
    expect(JSON.stringify(viewed[0])).not.toContain('秘密设计内容')
  })
})

describe('产物页：列表上的结论（verdict）', () => {
  it('审核 / 合并 / 部署 / 测试的列表项带结论枚举值，其它类型和链接文件是 null；只给枚举值，不给正文，也不写「看内容」的审计', async () => {
    const { rig, admin } = await setup({ viewReasonOptional: false })
    const bot = { actor: { kind: 'bot' as const, id: 'li-dev' } }
    const svc = { actor: { kind: 'service' as const, id: 'ci-svc' } }
    const sha = 'a1b2c3d4e5f6'
    const ref = { repo: 'r', mrId: 'mr-1', sourceSha: sha }
    const WI = 'REQ-V001'
    const put = (ctx: typeof bot | typeof svc, type: string, body: unknown, extra: Record<string, unknown> = {}) => rig.m.collab.store.put(ctx as never, { project: 'pilot', workItem: WI, type, format: 'json', content: JSON.stringify(body), ...extra } as never)
    await rig.m.collab.store.put(bot, { project: 'pilot', workItem: WI, type: 'design', content: '# 设计 秘密正文' })
    await put(bot, 'review', { mr: 'mr-1', sourceSha: sha, verdict: 'changes', findings: [{ level: 'must', text: '秘密意见' }], summary: 's' }, { ref })
    await put(svc, 'merge', { outcome: 'merged', reason: 'ok', mr: 'mr-1', by: 'ci-svc', sourceSha: sha }, { ref })
    await put(svc, 'deploy', { verdict: 'failed', env: 'test', version: 'v1' }, { ref })
    await put(svc, 'test', { verdict: 'pass', env: 'test', version: 'v1', summary: 's', verified: [], unverified: [], steps: [], links: [] }, { ref })
    const list = (await adm(rig, admin, 'GET', `artifacts?workItem=${WI}`)).body.artifacts as Array<{ type: string; verdict: string | null }>
    const by = Object.fromEntries(list.map(a => [a.type, a.verdict]))
    expect(by).toEqual({ design: null, review: 'changes', merge: 'merged', deploy: 'failed', test: 'pass' })
    expect(JSON.stringify(list)).not.toMatch(/秘密/)
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.artifact.viewed')).toHaveLength(0)
    const detail = (await adm(rig, admin, 'GET', `artifacts/${WI}/test/1`)).body
    expect(detail.artifact.verdict).toBe('pass')
    expect(detail.versions[0].verdict).toBe('pass')
  })
})

describe('产物页：MR 和提交的链接（mrRef / mrUrl / commitUrl）', () => {
  it('带 ref 的文件多返回 mrRef；MR 链接：正文自带的优先，否则按仓库的链接模板拼，都没有是 null；提交链接按模板拼；只增字段', async () => {
    const { rig, admin } = await setup({ viewReasonOptional: false })
    const svc = { actor: { kind: 'service' as const, id: 'auto-fix' } }
    const bot = { actor: { kind: 'bot' as const, id: 'li-dev' } }
    const sha = 'fca5b17a0b1c2d3e4f5061728394a5b6c7d8e9f0'
    const mk = (workItem: string, mrId: string, content: string, extra: Record<string, unknown> = {}) => rig.m.collab.store.put(svc as never, { project: 'pilot', workItem, type: 'mr', content, ref: { repo: 'group/shop', mrId, sourceSha: sha }, ...extra } as never)
    await mk('REQ-L001', '!2', '# MR !2\n\n只写了说明，没有链接')
    await mk('REQ-L002', '3', '# MR !3\n\n[MR 页面](https://git.example.com/group/shop/merge_requests/3) 在这里')
    await rig.m.collab.store.put(bot, { project: 'pilot', workItem: 'REQ-L003', type: 'design', content: '# 设计（没有 ref）' })
    const get = async (wi: string) => ((await adm(rig, admin, 'GET', `artifacts?workItem=${wi}`)).body.artifacts as Array<Record<string, unknown>>)[0]!
    // 还没配模板：正文自带的有，其余是 null；ref 照给
    expect(await get('REQ-L001')).toMatchObject({ mrRef: { repo: 'group/shop', mrId: '!2', sourceSha: sha }, mrUrl: null, commitUrl: null })
    expect(await get('REQ-L002')).toMatchObject({ mrUrl: 'https://git.example.com/group/shop/merge_requests/3' })
    expect(await get('REQ-L003')).toMatchObject({ mrRef: null, mrUrl: null, commitUrl: null })
    // 配了模板
    const put = await adm(rig, admin, 'PUT' as never, 'relay/repos/group/shop', { mrUrlTemplate: 'https://code.example.com/{repo}/merge_requests/{mrId}', commitUrlTemplate: 'https://code.example.com/{repo}/commit/{sha}' })
    expect(put.status).toBe(200)
    expect(await get('REQ-L001')).toMatchObject({ mrUrl: 'https://code.example.com/group/shop/merge_requests/2', commitUrl: `https://code.example.com/group/shop/commit/${sha}` })
    expect(await get('REQ-L002')).toMatchObject({ mrUrl: 'https://git.example.com/group/shop/merge_requests/3' }) // 正文自带的优先
    // 详情里也有；review 等带 ref 的类型用模板
    await rig.m.collab.store.put(svc as never, { project: 'pilot', workItem: 'REQ-L001', type: 'review', format: 'json', content: JSON.stringify({ mr: '!2', sourceSha: sha, verdict: 'pass', findings: [], summary: 'ok' }), ref: { repo: 'group/shop', mrId: '!2', sourceSha: sha } } as never)
    const detail = (await adm(rig, admin, 'GET', 'artifacts/REQ-L001/review/1')).body.artifact
    expect(detail).toMatchObject({ mrRef: { mrId: '!2' }, mrUrl: 'https://code.example.com/group/shop/merge_requests/2' })
    // 内容不外泄：只有链接，没有正文
    expect(JSON.stringify((await adm(rig, admin, 'GET', 'artifacts?workItem=REQ-L001')).body)).not.toContain('只写了说明')
    // 不合法的模板整个拒绝；null 清掉
    const badTpl = await adm(rig, admin, 'PUT' as never, 'relay/repos/group/shop', { mrUrlTemplate: 'http://insecure.example.com/{repo}' })
    expect(badTpl.status).toBe(400)
    expect((await adm(rig, admin, 'PUT' as never, 'relay/repos/group/shop', { mrUrlTemplate: null })).status).toBe(200)
    expect(await get('REQ-L001')).toMatchObject({ mrUrl: null })
  })
})

describe('bot 详情：上线历史、活跃时长、活动轨迹', () => {
  it('推送连上 / 断开都记成历史；每天活跃时长按本地零点切开；母舰重启补记断开', async () => {
    const { rig, dev, admin } = await setup()
    rig.clock.ms = Date.parse('2026-12-01T03:00:00.000Z')
    const c1 = await openPush(rig, dev, 'mac-1')
    expect((await adm(rig, admin, 'GET', 'bots/li-dev')).body.presence.online).toBe(true)
    rig.clock.ms += 3_600_000 // 在线 1 小时（租约按假时钟已过期，但连接还在：以上线历史为准）
    let detail = (await adm(rig, admin, 'GET', 'bots/li-dev')).body
    expect(detail.presence.connectedSince).toBe('2026-12-01T03:00:00.000Z')
    expect(detail.presence.sessions[0]).toMatchObject({ instance: 'mac-1', to: null, seconds: 3600 })
    expect(detail.presence.daily).toHaveLength(14)
    expect(detail.presence.daily.reduce((n: number, x: { activeSeconds: number }) => n + x.activeSeconds, 0)).toBe(3600)
    await c1.close()
    await new Promise(r => setTimeout(r, 100))
    detail = (await adm(rig, admin, 'GET', 'bots/li-dev')).body
    expect(detail.presence.connectedSince).toBeNull()
    expect(detail.presence.sessions[0]).toMatchObject({ instance: 'mac-1', seconds: 3600, endReason: 'closed' })
    expect(detail.presence.lastDisconnectAt).toBe('2026-12-01T04:00:00.000Z')
    expect(detail.token).toMatchObject({ status: 'active', expiresAt: null })
    expect(detail.stats).toEqual({ sent: 0, received: 0, dead: 0 })
    expect((await adm(rig, admin, 'GET', 'bots/nobody')).status).toBe(404)

    // 母舰崩了（没有记断开）→ 重启时补记
    const c2 = await openPush(rig, dev, 'mac-2')
    await rig.m.store.admin.addPresence({ botId: 'zhang-design', instance: 'x', event: 'connect', at: new Date(rig.clock.ms).toISOString(), reason: null }) // 孤立的连接
    await rig.m.close()
    void c2
    const parsed = ConfigSchema.parse({ root: join(rig.dir, 'artifacts'), owners: {}, mergers: ['lilei'], defaultPerson: 'lead' })
    const m2 = await startMothership({ dbPath: join(rig.dir, 'mothership.db'), collab: { ...parsed, auditPath: join(rig.dir, 'audit.jsonl') }, memoryApprovers: ['lilei'], now: () => new Date(rig.clock.ms) })
    rig.m = m2
    rig.url = m2.url
    const ev = await m2.store.admin.listPresence('zhang-design')
    expect(ev.map(e => [e.event, e.reason])).toEqual([['connect', null], ['disconnect', 'mothership-restart']])
  })

  it('活动轨迹：连上/断开、发出和收到的消息、领取、交接、产物、记忆提议、管理员操作，按时间从新到旧，可翻页和筛选', async () => {
    const { rig, dev, design, admin } = await setup()
    const a = await connect(rig, dev)
    const b = await connect(rig, design)
    const push = await openPush(rig, dev, 'mac-1')
    await a.call('ask', { to: 'zhang-design', workItem: 'REQ-M001', body: '问个问题' })
    await b.call('notify', { to: 'li-dev', workItem: 'REQ-M001', body: '给你的通知' })
    expect((await a.call('inbox_pull', {})).isError).toBe(false)
    await rig.m.collab.store.put({ actor: { kind: 'bot', id: 'li-dev' } }, { project: 'pilot', workItem: 'REQ-M001', type: 'design', content: '# x' })
    await api(rig, 'POST', '/v1/memory/team/proposals', { token: dev, body: { space: 'team', op: 'add', topic: 't', text: '提议', source: { kind: 'bot', id: 'li-dev' } } })
    await adm(rig, admin, 'POST', 'bots/li-dev/disable', { reason: '测试' })
    await rig.m.audit.flush()
    await push.close()

    const r = await adm(rig, admin, 'GET', 'bots/li-dev/activity?limit=200')
    const types = r.body.events.map((e: { type: string }) => e.type)
    expect(types).toEqual(expect.arrayContaining(['presence.connect', 'message.send', 'message.incoming', 'message.deliver', 'artifact.put', 'memory.propose', 'admin.bot.disable']))
    const times = r.body.events.map((e: { at: string }) => e.at)
    expect([...times].sort().reverse()).toEqual(times)
    expect(r.body.events.find((e: { type: string }) => e.type === 'message.send').summary).toContain('→ zhang-design')
    expect(JSON.stringify(r.body)).not.toContain('问个问题') // 轨迹里没有消息正文
    expect(JSON.stringify(r.body)).not.toContain('给你的通知')
    // zhang-design 的轨迹里没有 li-dev 自己的操作
    const other = (await adm(rig, admin, 'GET', 'bots/zhang-design/activity')).body.events
    expect(other.some((e: { type: string }) => e.type === 'artifact.put')).toBe(false)
    // 筛选和翻页
    expect((await adm(rig, admin, 'GET', 'bots/li-dev/activity?type=message')).body.events.every((e: { type: string }) => e.type.startsWith('message.'))).toBe(true)
    const p1 = await adm(rig, admin, 'GET', 'bots/li-dev/activity?limit=2')
    expect(p1.body.events).toHaveLength(2)
    expect(p1.body.next).toBeTruthy()
    expect((await adm(rig, admin, 'GET', `bots/li-dev/activity?limit=2&before=${encodeURIComponent(p1.body.next)}`)).body.events.every((e: { at: string }) => e.at < p1.body.next)).toBe(true)
    expect((await adm(rig, admin, 'GET', 'bots/nobody/activity')).status).toBe(404)
    // 详情里的消息统计
    const d = (await adm(rig, admin, 'GET', 'bots/li-dev')).body
    expect(d.stats).toMatchObject({ sent: 1, received: 1 })
    expect(d.bot.status).toBe('disabled')
  })
})

describe('对话视图', () => {
  it('bot 之间的消息按工作项或按两个 bot 串成对话；有序；不含正文；看正文走原来的理由 + 审计', async () => {
    const { rig, dev, design, admin } = await setup({ viewReasonOptional: false })
    const a = await connect(rig, dev)
    const b = await connect(rig, design)
    const ask = await a.call('ask', { to: 'zhang-design', workItem: 'REQ-M001', body: '第一句' })
    await b.call('inbox_pull', {})
    await b.call('answer', { replyTo: ask.data.id, body: '第二句' })
    await a.call('notify', { to: 'zhang-design', body: '没有工作项的一句' })
    await rig.m.mailbox.systemNotify({ kind: 'person', id: 'lilei' }, '系统通知不算对话', undefined, { actor: { kind: 'bot', id: 'mothership' } })
    await rig.m.mailbox.send({ kind: 'bot', id: 'li-dev' }, { kind: 'notify', to: 'person:lilei', body: '发给人的不算 bot 之间' }, { actor: { kind: 'bot', id: 'li-dev' } })

    const byWork = (await adm(rig, admin, 'GET', 'conversations')).body.conversations
    expect(byWork.map((c: { id: string }) => c.id).sort()).toEqual(['w~-', 'w~REQ-M001'])
    const req = byWork.find((c: { id: string }) => c.id === 'w~REQ-M001')
    expect(req).toMatchObject({ group: 'workItem', workItem: 'REQ-M001', bots: ['li-dev', 'zhang-design'], messageCount: 2 })
    const thread = (await adm(rig, admin, 'GET', `conversations/${encodeURIComponent('w~REQ-M001')}`)).body
    expect(thread.messages.map((m: { sender: string }) => m.sender)).toEqual(['li-dev', 'zhang-design'])
    expect(JSON.stringify(thread)).not.toContain('第一句')

    const byPair = (await adm(rig, admin, 'GET', 'conversations?group=pair')).body.conversations
    expect(byPair).toHaveLength(1)
    expect(byPair[0]).toMatchObject({ id: 'p~li-dev~zhang-design', messageCount: 3, workItems: ['REQ-M001'] })
    const pairThread = (await adm(rig, admin, 'GET', `conversations/${encodeURIComponent('p~li-dev~zhang-design')}`)).body
    expect(pairThread.messages).toHaveLength(3)
    expect((await adm(rig, admin, 'GET', 'conversations?bot=nobody')).body.conversations).toHaveLength(0)
    expect((await adm(rig, admin, 'GET', 'conversations?workItem=REQ-M001')).body.conversations).toHaveLength(1)
    expect((await adm(rig, admin, 'GET', 'conversations/w~NOPE')).status).toBe(404)
    // messages 接口也能按「两个 bot 之间」筛、按时间正序
    const pair = await adm(rig, admin, 'GET', 'messages?bot=li-dev&with=zhang-design')
    expect(pair.body.messages).toHaveLength(3)

    const id = thread.messages[0].id
    expect((await adm(rig, admin, 'POST', `messages/${id}/body`, { reason: '看对话' })).body.body).toBe('第一句')
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.body.viewed')).toHaveLength(1)
  })
})

describe('任务看板（/admin/v1/work-items）', () => {
  const bot = (id: string) => ({ actor: { kind: 'bot' as const, id } })
  const SECRET = '看板测试的秘密正文'
  const put = (rig: Rig, workItem: string, type: 'requirement' | 'design' | 'plan' | 'mr', by = 'zhang-design', over: Record<string, unknown> = {}) => rig.m.collab.store.put(bot(by), { project: 'pilot', workItem, type, content: `# ${type} ${SECRET}`, ...over } as never)
  const confirm = (rig: Rig, ref: string) => rig.m.collab.store.confirm({ actor: { kind: 'person', id: 'lilei' } }, ref)
  /** 让 bot 连一下母舰（记下 lastSeenAt）：从没连过的承办 bot 在看板上算离线。 */
  const seen = async (rig: Rig, token: string) => {
    const c = await connect(rig, token)
    await c.call('my_settings_get') // 只是露个面，不去领收件箱里的消息
    return c
  }

  it('要管理员令牌：没有令牌、bot 令牌都是 401（列表和详情）', async () => {
    const { rig, dev } = await setup()
    await put(rig, 'REQ-B001', 'requirement')
    for (const path of ['work-items', 'work-items/REQ-B001']) {
      expect((await adm(rig, undefined, 'GET', path)).status).toBe(401)
      expect((await adm(rig, dev, 'GET', path)).status).toBe(401)
    }
  })

  it('列表形状：卡片字段、counts 的键总是全的、attention；待确认的卡带确认按钮；overview.pending.workItemsWaiting 同一个数', async () => {
    const { rig, admin } = await setup()
    const empty = await adm(rig, admin, 'GET', 'work-items')
    expect(empty.status).toBe(200)
    expect(empty.body).toEqual({
      items: [],
      counts: { byStage: { intake: 0, requirement: 0, design: 0, dev: 0, review: 0, merge_deploy: 0, test: 0, done: 0, live: 0 }, byStatus: { active: 0, waiting_human: 0, clarifying: 0, stuck: 0, done: 0, failed: 0, cancelled: 0 } },
      attention: { waitingHuman: 0, waitingMerge: 0, waitingGate: 0, stuck: 0 }
    })
    expect((await adm(rig, admin, 'GET', 'overview')).body.pending.workItemsWaiting).toBe(0)

    await put(rig, 'REQ-B001', 'requirement', 'zhang-design', { summary: '导出功能需求\n细节在后面' })
    const r = await adm(rig, admin, 'GET', 'work-items')
    expect(r.body.items).toHaveLength(1)
    expect(r.body.items[0]).toMatchObject({
      workItem: 'REQ-B001',
      project: 'pilot',
      title: '导出功能需求',
      stage: 'requirement',
      status: { kind: 'waiting_human', label: '需求 v1 待确认', action: { type: 'confirm', ref: 'REQ-B001/requirement@v1' } },
      assignee: null,
      participants: [{ id: 'zhang-design', kind: 'bot', roles: ['requirement'] }],
      round: 1,
      artifacts: { requirement: 'REQ-B001/requirement@v1(待确认)', design: null, plan: null, mr: null, review: null, merge: null },
      handoff: null,
      finishedAt: null,
      manual: false
    })
    expect(Object.keys(r.body.items[0]).sort()).toEqual(['adminUrl', 'artifacts', 'assignee', 'externalId', 'externalUrl', 'finishedAt', 'handoff', 'kind', 'liveAt', 'liveBy', 'manual', 'participants', 'project', 'relay', 'repo', 'reported', 'round', 'source', 'stage', 'startedAt', 'status', 'title', 'updatedAt', 'waitingOn', 'workItem'])
    expect(Object.keys(r.body.items[0].status).sort()).toEqual(['action', 'kind', 'label', 'reason', 'since', 'waitingFor'])
    expect(r.body.counts.byStage.requirement).toBe(1)
    expect(r.body.counts.byStatus.waiting_human).toBe(1)
    expect(r.body.attention).toEqual({ waitingHuman: 1, waitingMerge: 0, waitingGate: 0, stuck: 0 })
    expect((await adm(rig, admin, 'GET', 'overview')).body.pending).toMatchObject({ workItemsWaiting: 1, devices: 0, proposals: 0, roleRequests: 0 })
    expect(JSON.stringify(r.body)).not.toContain(SECRET) // 没有正文
  })

  it('列表按最近更新排序；筛选 stage / status / bot / q / limit；counts 不受 stage、status、limit 影响，attention 不受 q、bot 影响', async () => {
    const { rig, admin } = await setup()
    const tick = () => (rig.clock.ms += 1000) // 时钟是固定的，让每次变化的时间不一样，排序才有意义
    await put(rig, 'REQ-B001', 'requirement', 'zhang-design', { summary: '导出功能需求' })
    tick()
    await put(rig, 'REQ-B002', 'design', 'li-dev', { summary: '设计稿' })
    await confirm(rig, 'REQ-B002/design@v1')
    tick()
    await put(rig, 'REQ-B003', 'requirement', 'zhang-design', { summary: '登录页改版' })
    await confirm(rig, 'REQ-B003/requirement@v1')
    tick()
    await put(rig, 'REQ-B003', 'design', 'li-dev') // B003 又有一份设计草稿在等

    const all = await adm(rig, admin, 'GET', 'work-items')
    expect(all.body.items.map((i: { workItem: string }) => i.workItem)).toEqual(['REQ-B003', 'REQ-B002', 'REQ-B001'])
    expect(all.body.counts.byStage).toEqual({ intake: 0, requirement: 1, design: 2, dev: 0, review: 0, merge_deploy: 0, test: 0, done: 0, live: 0 })
    expect(all.body.counts.byStatus).toMatchObject({ waiting_human: 3, active: 0 }) // B002 设计已确认、还没有交接 = 等人开下一棒（也算等人）

    const list = async (qs: string) => (await adm(rig, admin, 'GET', `work-items?${qs}`)).body
    expect((await list('stage=design')).items.map((i: { workItem: string }) => i.workItem)).toEqual(['REQ-B003', 'REQ-B002'])
    expect((await list('stage=design')).counts).toEqual(all.body.counts) // 点了某一列，筛选条上的数字不变
    expect((await list('status=waiting_human')).items.map((i: { workItem: string }) => i.workItem)).toEqual(['REQ-B003', 'REQ-B002', 'REQ-B001'])
    expect((await list('status=active')).items).toEqual([])
    expect((await list('stage=design&status=waiting_human')).items.map((i: { workItem: string }) => i.workItem)).toEqual(['REQ-B003', 'REQ-B002'])
    expect((await list('bot=li-dev')).items.map((i: { workItem: string }) => i.workItem)).toEqual(['REQ-B003', 'REQ-B002'])
    expect((await list('q=导出')).items.map((i: { workItem: string }) => i.workItem)).toEqual(['REQ-B001'])
    expect((await list('q=req-b002')).items.map((i: { workItem: string }) => i.workItem)).toEqual(['REQ-B002'])
    expect((await list('q=导出')).counts.byStage).toEqual({ intake: 0, requirement: 1, design: 0, dev: 0, review: 0, merge_deploy: 0, test: 0, done: 0, live: 0 }) // q 缩小统计范围
    expect((await list('q=导出')).attention).toEqual(all.body.attention) // attention 是全队的
    expect((await list('bot=li-dev')).attention).toEqual({ waitingHuman: 2, waitingMerge: 0, waitingGate: 0, stuck: 0 })
    const one = await list('limit=1')
    expect(one.items).toHaveLength(1)
    expect(one.counts).toEqual(all.body.counts)
    expect((await list('limit=100000')).items).toHaveLength(3) // 超过 500 按 500，不报错
  })

  it('不合规的参数是 400：stage / status / limit', async () => {
    const { rig, admin } = await setup()
    for (const qs of ['stage=nope', 'status=nope', 'limit=0', 'limit=abc', 'limit=-3', 'limit=1.5']) {
      const r = await adm(rig, admin, 'GET', `work-items?${qs}`)
      expect(r.status, qs).toBe(400)
      expect(r.body.error).toBe('bad_request')
    }
  })

  it('详情：卡片 + 时间线（从旧到新，来自审计和消息元数据，不含正文）；没有这个工作项 404；编号不合规 400；读接口不写审计', async () => {
    const { rig, admin, design } = await setup({ config: { autoRoute: { onConfirm: true } } })
    await seen(rig, design)
    await put(rig, 'REQ-B001', 'requirement', 'zhang-design', { summary: '导出功能需求' })
    const confirmed = await adm(rig, admin, 'POST', 'artifacts/REQ-B001/requirement/1/confirm', {})
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.route).toMatchObject({ result: 'created', handoffId: 'HO-REQ-B001-1' })
    await rig.m.dispatcher.scan({ actor: { kind: 'service', id: 'system' } }) // 把交接变成消息

    const auditBefore = (await rig.m.audit.read()).length
    const r = await adm(rig, admin, 'GET', 'work-items/REQ-B001')
    expect(r.status).toBe(200)
    expect(r.body.item).toMatchObject({
      workItem: 'REQ-B001',
      stage: 'design',
      status: { kind: 'active', label: 'zhang-design · 已派发' },
      assignee: { kind: 'bot', id: 'zhang-design', ownerName: 'zhangsan', online: true },
      handoff: { id: 'HO-REQ-B001-1', state: 'routed' },
      artifacts: { requirement: 'REQ-B001/requirement@v1(已确认)' },
      manual: false
    })
    const kinds = r.body.timeline.map((e: { kind: string }) => e.kind)
    expect(kinds).toEqual(expect.arrayContaining(['artifact.put', 'artifact.confirm', 'route.decision', 'handoff.create', 'handoff.transition', 'route.auto', 'message']))
    const ats = r.body.timeline.map((e: { at: string }) => e.at)
    expect(ats).toEqual([...ats].sort())
    const entry = (kind: string) => r.body.timeline.find((e: { kind: string }) => e.kind === kind)
    expect(entry('artifact.put')).toMatchObject({ actor: { kind: 'bot', id: 'zhang-design' }, summary: '提交了需求 v1', ref: 'REQ-B001/requirement@v1' })
    expect(entry('artifact.confirm')).toMatchObject({ actor: { kind: 'person', id: 'lilei' }, summary: '确认了需求 v1' })
    expect(entry('route.auto')).toMatchObject({ ref: 'HO-REQ-B001-1' })
    expect(entry('message')).toMatchObject({ actor: { kind: 'person', id: 'lilei' }, ref: expect.stringMatching(/^MSG-/), summary: expect.stringContaining('handoff 消息 lilei → zhang-design') })
    for (const e of r.body.timeline) expect(Object.keys(e).filter(k => !['at', 'kind', 'actor', 'summary', 'ref'].includes(k))).toEqual([])
    expect(JSON.stringify(r.body)).not.toContain(SECRET)
    expect(JSON.stringify(r.body)).not.toContain('已派给你') // 消息正文也不在里面
    expect((await rig.m.audit.read()).length).toBe(auditBefore) // 只读，不写审计

    expect((await adm(rig, admin, 'GET', 'work-items/REQ-NOPE')).status).toBe(404)
    expect((await adm(rig, admin, 'GET', 'work-items/bad%20id')).status).toBe(400)
  })

  it('卡点：紧急停止（承办 bot 被停 → 卡住，attention.stuck 计数；恢复后回到进行中）', async () => {
    const { rig, admin, design } = await setup({ config: { autoRoute: { onConfirm: true } } })
    await seen(rig, design)
    await put(rig, 'REQ-B001', 'requirement')
    await adm(rig, admin, 'POST', 'artifacts/REQ-B001/requirement/1/confirm', {})
    expect((await adm(rig, admin, 'GET', 'work-items')).body.items[0].status.kind).toBe('active')
    expect((await adm(rig, admin, 'POST', 'kill', { scope: 'bot', target: 'zhang-design', on: true, reason: '演练' })).status).toBe(200)
    const stuck = await adm(rig, admin, 'GET', 'work-items')
    expect(stuck.body.items[0].status).toMatchObject({ kind: 'stuck', label: '被紧急停止：演练' })
    expect(stuck.body.attention.stuck).toBe(1)
    expect(stuck.body.counts.byStatus.stuck).toBe(1)
    await adm(rig, admin, 'POST', 'kill', { scope: 'bot', target: 'zhang-design', on: false, reason: '演练结束' })
    expect((await adm(rig, admin, 'GET', 'work-items')).body.items[0].status.kind).toBe('active')
  })

  it('离线超过 10 分钟的承办 bot → 卡住；5 分钟只是不在 120 秒窗口里，还不算', async () => {
    const { rig, admin, design } = await setup({ config: { autoRoute: { onConfirm: true } } })
    await put(rig, 'REQ-B001', 'requirement')
    await adm(rig, admin, 'POST', 'artifacts/REQ-B001/requirement/1/confirm', {})
    await rig.m.dispatcher.scan({ actor: { kind: 'service', id: 'system' } })
    const c = await connect(rig, design)
    const pulled = await c.call('inbox_pull')
    await c.call('inbox_ack', { ids: pulled.data.messages.map((m: { id: string }) => m.id) })
    expect((await c.call('handoff_transition', { handoffId: 'HO-REQ-B001-1', to: 'in_progress', reason: '开始' })).isError).toBe(false)
    await c.client.close()
    const status = async () => (await adm(rig, admin, 'GET', 'work-items')).body.items[0].status
    expect(await status()).toMatchObject({ kind: 'active', label: 'zhang-design · 进行中' })
    rig.clock.ms += 5 * 60_000
    expect((await status()).kind).toBe('active')
    rig.clock.ms += 6 * 60_000
    expect(await status()).toMatchObject({ kind: 'stuck', label: 'zhang-design 离线' })
  })

  it('交接消息超过 5 分钟没人领取 → 卡住（bot 在线，只是没领）', async () => {
    const { rig, admin, design } = await setup({ config: { autoRoute: { onConfirm: true } } })
    await put(rig, 'REQ-B001', 'requirement')
    await adm(rig, admin, 'POST', 'artifacts/REQ-B001/requirement/1/confirm', {})
    await rig.m.dispatcher.scan({ actor: { kind: 'service', id: 'system' } })
    const status = async () => {
      await seen(rig, design)
      return (await adm(rig, admin, 'GET', 'work-items')).body.items[0].status
    }
    rig.clock.ms += 4 * 60_000
    expect((await status()).kind).toBe('active')
    rig.clock.ms += 2 * 60_000
    expect(await status()).toMatchObject({ kind: 'stuck', label: 'zhang-design 没有领取交接消息' })
  })

  it('后台确认 + 自动开棒：开着 onConfirm 时响应只多一个 route；刷新注册表后挑到刚注册的 bot；开棒失败不影响确认', async () => {
    const { rig, admin } = await setup({ config: { autoRoute: { onConfirm: true } } })
    await put(rig, 'REQ-B001', 'requirement')
    await rig.add('late-design', 'design', 'local', 'zhangsan') // 启动之后才注册的 bot：确认前会刷新名单
    expect(rig.m.collab.config.bots.design).not.toContain('late-design')
    const ok = await adm(rig, admin, 'POST', 'artifacts/REQ-B001/requirement/1/confirm', {})
    expect(ok.body.route).toMatchObject({ result: 'created', handoffId: 'HO-REQ-B001-1' })
    expect(rig.m.collab.config.bots.design).toContain('late-design')
    await put(rig, 'REQ-B002', 'requirement')
    rig.m.collab.handoffs.create = async () => {
      throw new Error('磁盘满了')
    }
    const failed = await adm(rig, admin, 'POST', 'artifacts/REQ-B002/requirement/1/confirm', {})
    expect(failed.status).toBe(200)
    expect(failed.body).toMatchObject({ ok: true, artifact: { status: 'confirmed' }, route: { result: 'failed', reason: '磁盘满了' } })
    expect((await adm(rig, admin, 'GET', 'artifacts/REQ-B002/requirement/1')).body.artifact.status).toBe('confirmed')
    expect((await rig.m.audit.read()).filter(e => e.kind === 'route.auto.failed')).toHaveLength(1)
  })

  it('默认关：后台确认的响应和以前一样（没有 route），不开交接', async () => {
    const { rig, admin } = await setup()
    await put(rig, 'REQ-B001', 'requirement')
    const r = await adm(rig, admin, 'POST', 'artifacts/REQ-B001/requirement/1/confirm', {})
    expect(Object.keys(r.body).sort()).toEqual(['artifact', 'ok'])
    expect(await rig.m.collab.handoffs.list({})).toEqual([])
    expect((await rig.m.audit.read()).filter(e => e.kind.startsWith('route.auto'))).toEqual([])
    const card = (await adm(rig, admin, 'GET', 'work-items')).body.items[0]
    expect(card.status).toMatchObject({ kind: 'waiting_human', label: '等人开下一棒', waitingFor: 'route' })
  })

  it('bot 经 MCP 提交 mr 后自动路由（onMachineArtifact），看板上卡片进入测试审核列', async () => {
    const { rig, admin, dev } = await setup({ config: { autoRoute: { onMachineArtifact: true } } })
    await rig.add('rev-bot', 'review', 'hosted', 'lilei')
    const devClient = await connect(rig, dev)
    await put(rig, 'REQ-B001', 'design')
    await confirm(rig, 'REQ-B001/design@v1')
    const r = await devClient.call('artifact_put', { project: 'pilot', workItem: 'REQ-B001', type: 'mr', content: '# MR', ref: { repo: 'r', mrId: 'mr-1', sourceSha: 'abcdef1234567' } })
    expect(r.isError).toBe(false)
    expect(r.data.route).toMatchObject({ result: 'created' })
    const card = (await adm(rig, admin, 'GET', 'work-items/REQ-B001')).body.item
    expect(card).toMatchObject({ stage: 'review', assignee: { id: 'rev-bot' }, handoff: { state: 'routed' } })
  })

  it('验收报告第 2 节全链路（0.4.7）：每一步卡片所在的列、返工回开发列、确认时旧交接结案、顶部数字', async () => {
    const { rig, admin, dev, design } = await setup({ config: { autoRoute: { onConfirm: true, onMachineArtifact: true } } })
    const pmToken = await rig.add('pm-bot', 'requirement', 'local', 'lilei')
    const revToken = await rig.add('rev-bot', 'review', 'hosted', 'lilei')
    const [pm, ui, dv, rv] = [await connect(rig, pmToken), await connect(rig, design), await connect(rig, dev), await connect(rig, revToken)]
    const WI = 'REQ-C001'
    const card = async () => (await adm(rig, admin, 'GET', `work-items/${WI}`)).body.item
    const confirmRef = async (type: string) => (await adm(rig, admin, 'POST', `artifacts/${WI}/${type}/1/confirm`, {})).body
    const move = async (c: typeof pm, id: string, to: string, refs: string[] = []) => expect((await c.call('handoff_transition', { handoffId: id, to, reason: `到 ${to}`, ...(refs.length ? { artifactRefs: refs } : {}) })).isError).toBe(false)
    const mrArgs = (sha: string) => ({ project: 'pilot', workItem: WI, type: 'mr', content: '# MR', ref: { repo: 'r', mrId: 'mr-1', sourceSha: sha } })
    const reviewArgs = (verdict: string, sha: string) => ({ project: 'pilot', workItem: WI, type: 'review', format: 'json', content: JSON.stringify({ mr: 'mr-1', sourceSha: sha, verdict, findings: verdict === 'pass' ? [] : [{ level: 'must', text: '改一下' }], summary: 'ok' }) })
    const state = async (id: string) => (await rig.m.collab.handoffs.get(id)).state
    const overview = async () => (await adm(rig, admin, 'GET', 'overview')).body.pending

    // 1 产品 bot 提交需求草稿
    expect((await pm.call('artifact_put', { project: 'pilot', workItem: WI, type: 'requirement', content: '# 需求' })).isError).toBe(false)
    expect(await card()).toMatchObject({ stage: 'requirement', status: { kind: 'waiting_human', waitingFor: 'confirm', action: { type: 'confirm' } } })
    expect(await overview()).toMatchObject({ workItemsWaiting: 1, workItemsWaitingMerge: 0 })

    // 2 人确认需求：设计交接自动开出，卡片到「设计」列
    expect((await confirmRef('requirement')).route).toMatchObject({ result: 'created', handoffId: `HO-${WI}-1` })
    expect(await card()).toMatchObject({ stage: 'design', status: { kind: 'active', label: 'zhang-design · 已派发' } })

    // 3 设计 bot 接单、提交设计、交接 needs_review：仍在「设计」列（不是测试审核），等人确认
    await move(ui, `HO-${WI}-1`, 'in_progress')
    const d = await ui.call('artifact_put', { project: 'pilot', workItem: WI, type: 'design', content: '# 设计' })
    await move(ui, `HO-${WI}-1`, 'needs_review', [d.data.ref])
    expect(await card()).toMatchObject({ stage: 'design', status: { kind: 'waiting_human', label: '设计 v1 待确认' } })

    // 4 人确认设计：开发交接自动开出，旧设计交接被结案，卡片进「开发」列
    expect((await confirmRef('design')).route).toMatchObject({ result: 'created', handoffId: `HO-${WI}-2` })
    expect(await state(`HO-${WI}-1`)).toBe('done')
    expect((await ui.call('handoff_get', { assignee: 'zhang-design', active: true })).data.handoffs).toEqual([]) // 设计 bot 的 active 里没有做完的活
    expect(await card()).toMatchObject({ stage: 'dev', status: { kind: 'active', label: 'li-dev · 已派发' }, manual: false }) // 自动结案不算「人工处理」

    // 5 开发 bot 提交 mr：审核交接自动开出，卡片到「测试审核」列
    await move(dv, `HO-${WI}-2`, 'in_progress')
    const mr1 = await dv.call('artifact_put', mrArgs('abcdef1234567'))
    expect(mr1.data.route).toMatchObject({ result: 'created', handoffId: `HO-${WI}-3` })
    await move(dv, `HO-${WI}-2`, 'needs_review', [mr1.data.ref])
    expect(await card()).toMatchObject({ stage: 'review', assignee: { id: 'rev-bot' } })

    // 6a 审核「需要修改」：退回开发，卡片回到「开发」列，第 2 轮
    await move(rv, `HO-${WI}-3`, 'in_progress')
    const rev1 = await rv.call('artifact_put', reviewArgs('changes', 'abcdef1234567'))
    expect(rev1.data.route).toMatchObject({ result: 'created', handoffId: `HO-${WI}-4` })
    await move(rv, `HO-${WI}-3`, 'needs_review', [rev1.data.ref]) // 审核 bot 交完结论，自己的交接也提交
    expect(await card()).toMatchObject({ stage: 'dev', round: 2, assignee: { id: 'li-dev' } })

    // 6b 开发再提 mr、审核通过：卡片在「测试审核」列，等人下合并命令；顶部数字另数
    await move(dv, `HO-${WI}-4`, 'in_progress')
    const mr2 = await dv.call('artifact_put', mrArgs('abcdef7654321'))
    expect(mr2.data.route).toMatchObject({ result: 'created' })
    await move(dv, `HO-${WI}-4`, 'needs_review', [mr2.data.ref])
    await move(rv, mr2.data.route.handoffId, 'in_progress')
    const rev2 = await rv.call('artifact_put', reviewArgs('pass', 'abcdef7654321'))
    expect(rev2.data.route).toMatchObject({ result: 'created' })
    await move(rv, mr2.data.route.handoffId, 'needs_review', [rev2.data.ref])
    expect(await card()).toMatchObject({ stage: 'review', status: { kind: 'waiting_human', label: '审核已通过，等人下合并命令', waitingFor: 'merge', action: null } })
    expect(await overview()).toMatchObject({ workItemsWaiting: 0, workItemsWaitingMerge: 1 })
    expect((await adm(rig, admin, 'GET', 'work-items')).body.attention).toEqual({ waitingHuman: 0, waitingMerge: 1, waitingGate: 0, stuck: 0 })
  })

  it('开关关着：设计 bot 提交设计、人确认后，旧交接原样留在 needs_review（和 0.4.6 一样），不写 route.auto*', async () => {
    const { rig, admin, design } = await setup()
    const ui = await connect(rig, design)
    await put(rig, 'REQ-C002', 'requirement', 'zhang-design')
    await confirm(rig, 'REQ-C002/requirement@v1')
    const h = await rig.m.collab.handoffs.create({ actor: { kind: 'person', id: 'lilei' } }, { workItem: 'REQ-C002', trigger: 'template', source: 'REQ-C002/requirement@v1' })
    await ui.call('handoff_transition', { handoffId: h.id, to: 'in_progress', reason: '开始' })
    const d = await ui.call('artifact_put', { project: 'pilot', workItem: 'REQ-C002', type: 'design', content: '# 设计' })
    await ui.call('handoff_transition', { handoffId: h.id, to: 'needs_review', reason: '做完了', artifactRefs: [d.data.ref] })
    const r = await adm(rig, admin, 'POST', 'artifacts/REQ-C002/design/1/confirm', {})
    expect(Object.keys(r.body).sort()).toEqual(['artifact', 'ok'])
    expect((await rig.m.collab.handoffs.get(h.id)).state).toBe('needs_review')
    expect((await rig.m.audit.read()).filter(e => e.kind.startsWith('route.auto'))).toEqual([])
    expect((await adm(rig, admin, 'GET', 'work-items/REQ-C002')).body.item).toMatchObject({ stage: 'design', handoff: { id: h.id, state: 'needs_review' } })
  })
})

describe('查看正文免理由（测试期开关）', () => {
  it('默认打开：消息正文、文件内容、会话日志正文不填理由也能看，审计照写、理由记成「免理由（测试期）」；填了就记填的', async () => {
    const { rig, dev, admin } = await setup()
    expect((await adm(rig, admin, 'GET', 'overview')).body.viewing).toEqual({ reasonOptional: true })
    expect((await adm(rig, admin, 'GET', 'settings/viewing')).body.settings[0]).toMatchObject({ key: 'reasonOptional', value: true, default: true, overridden: false })
    const { call } = await connect(rig, dev)
    await call('ask', { to: 'zhang-design', workItem: 'REQ-M001', body: '免理由的正文' })
    const id = (await adm(rig, admin, 'GET', 'messages')).body.messages[0].id
    expect((await adm(rig, admin, 'POST', `messages/${id}/body`, {})).body.body).toBe('免理由的正文')
    expect((await adm(rig, admin, 'POST', `messages/${id}/body`, { reason: '看' })).status).toBe(200) // 少于 2 个字当没填
    expect((await adm(rig, admin, 'POST', `messages/${id}/body`, { reason: '排查卡住' })).status).toBe(200)
    expect((await adm(rig, admin, 'POST', `messages/${id}/body`, { reason: 'x'.repeat(301) })).status).toBe(400)
    const viewed = (await rig.m.audit.read()).filter(e => e.kind === 'admin.body.viewed')
    expect(viewed).toHaveLength(3)
    expect(viewed[0]).toMatchObject({ admin: 'lilei', messageId: id, reason: '免理由（测试期）', reasonFree: true })
    expect(viewed[2]).toMatchObject({ reason: '排查卡住' })
    expect(viewed[2]).not.toHaveProperty('reasonFree')
    expect(JSON.stringify(viewed)).not.toContain('免理由的正文')

    const person = { actor: { kind: 'person' as const, id: 'lilei' } }
    await rig.m.collab.store.put({ actor: { kind: 'bot' as const, id: 'li-dev' } }, { project: 'pilot', workItem: 'REQ-M001', type: 'design', content: '# 设计稿\n免理由内容' })
    void person
    expect((await adm(rig, admin, 'POST', 'artifacts/REQ-M001/design/1/content', {})).body.content).toContain('免理由内容')
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.artifact.viewed')[0]).toMatchObject({ reason: '免理由（测试期）', reasonFree: true })

    expect((await adm(rig, admin, 'POST', 'prompts/view', {})).status).toBe(200)
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.prompts.viewed')[0]).toMatchObject({ reason: '免理由（测试期）', reasonFree: true })
  })

  it('在后台关掉就回到必须写理由；改动写审计 admin.settings.updated；恢复默认再打开', async () => {
    const { rig, dev, admin, viewer } = await setup()
    const { call } = await connect(rig, dev)
    await call('ask', { to: 'zhang-design', workItem: 'REQ-M001', body: '正文' })
    const id = (await adm(rig, admin, 'GET', 'messages')).body.messages[0].id
    const patch = (token: string, values: unknown, reason?: string) => api(rig, 'PATCH', '/admin/v1/settings/viewing', { token, body: { values, ...(reason ? { reason } : {}) } })
    expect((await patch(admin, { reasonOptional: 'yes' })).status).toBe(400)
    expect((await patch(admin, { other: true })).status).toBe(400)
    const off = await patch(admin, { reasonOptional: false }, '正式使用了')
    expect(off.status).toBe(200)
    expect(off.body).toMatchObject({ changed: ['reasonOptional'], settings: [{ value: false, overridden: true }] })
    expect((await adm(rig, admin, 'GET', 'overview')).body.viewing).toEqual({ reasonOptional: false })
    expect((await adm(rig, admin, 'POST', `messages/${id}/body`, {})).status).toBe(400)
    expect((await adm(rig, admin, 'POST', 'artifacts/REQ-M001/design/1/content', {})).status).toBe(400)
    expect((await adm(rig, admin, 'POST', 'prompts/view', { reason: '' })).status).toBe(400)
    expect((await adm(rig, admin, 'POST', `messages/${id}/body`, { reason: '排查卡住' })).status).toBe(200)
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.settings.updated' && e.section === 'viewing')[0]).toMatchObject({ admin: 'lilei', before: { reasonOptional: true }, after: { reasonOptional: false }, reason: '正式使用了' })
    const back = await api(rig, 'POST', '/admin/v1/settings/viewing/reset', { token: admin, body: {} })
    expect(back.body).toMatchObject({ settings: [{ value: true, overridden: false }] })
    expect((await adm(rig, admin, 'POST', `messages/${id}/body`, {})).status).toBe(200)
    void viewer
  })

  it('配置里 viewReasonOptional: false 就是默认必须写理由', async () => {
    const { rig, admin } = await setup({ viewReasonOptional: false })
    expect((await adm(rig, admin, 'GET', 'settings/viewing')).body.settings[0]).toMatchObject({ value: false, default: false })
  })
})
