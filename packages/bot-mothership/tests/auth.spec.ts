import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BOT_TOOL_NAMES } from '../src/collab/mcp-tools.ts'
import { DIRECTORY_TOOL_NAMES, MAILBOX_TOOL_NAMES, MEMORY_TOOL_NAMES, SHARE_TOOL_NAMES, SOCIAL_TOOL_NAMES } from '../src/mcp.ts'
import { bots, connect, startRig } from './helpers.ts'

const initBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'raw', version: '0' } } })
const post = (url: string, headers: Record<string, string> = {}, path = '/mcp') =>
  fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: initBody })

const auditReasons = async (rig: Awaited<ReturnType<typeof startRig>>) => (await rig.m.audit.read()).filter(e => e.kind === 'auth.denied').map(e => e.reason)

describe('认证：身份只来自令牌', () => {
  it('没有令牌 → 401，写审计', async () => {
    const rig = await startRig()
    const res = await post(rig.url)
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toMatch(/Bearer/)
    expect(await auditReasons(rig)).toEqual(['no_token'])
  })

  it('错误的令牌 → 401，响应和「没带令牌」完全一样（不泄露原因），审计里有原因', async () => {
    const rig = await startRig()
    const none = await post(rig.url)
    const wrong = await post(rig.url, { authorization: 'Bearer mst_not-a-real-token' })
    expect(wrong.status).toBe(401)
    expect(await wrong.text()).toBe(await none.text())
    expect(await auditReasons(rig)).toEqual(['no_token', 'bad_token'])
  })

  it('令牌不能放在查询串里', async () => {
    const rig = await startRig()
    const token = await rig.add('dev-a', 'dev')
    expect((await post(rig.url, {}, `/mcp?token=${token}`)).status).toBe(401)
    expect((await post(rig.url, { authorization: `Bearer ${token}` })).status).toBe(200)
  })

  it('已吊销的令牌 → 401（已经连上的客户端下一次调用也被拒）', async () => {
    const rig = await startRig()
    const token = await rig.add('dev-a', 'dev')
    const c = await connect(rig, token)
    expect((await c.call('inbox_pull')).isError).toBe(false)
    await rig.m.registry.revoke('dev-a')
    expect((await post(rig.url, { authorization: `Bearer ${token}` })).status).toBe(401)
    expect((await c.call('inbox_pull')).isError).toBe(true)
    expect(await auditReasons(rig)).toContain('revoked')
  })

  it('过期的令牌 → 401（external 默认 30 天）', async () => {
    const rig = await startRig()
    const ext = await rig.add('ext-x', 'dev', 'external')
    const local = await rig.add('dev-a', 'dev', 'local')
    expect((await rig.m.registry.get('ext-x'))!.expiresAt).toBe(new Date(rig.clock.ms + 30 * 86_400_000).toISOString())
    expect((await rig.m.registry.get('dev-a'))!.expiresAt).toBeNull()
    rig.clock.ms += 29 * 86_400_000
    expect((await post(rig.url, { authorization: `Bearer ${ext}` })).status).toBe(200)
    rig.clock.ms += 2 * 86_400_000
    expect((await post(rig.url, { authorization: `Bearer ${ext}` })).status).toBe(401)
    expect((await post(rig.url, { authorization: `Bearer ${local}` })).status).toBe(200)
    expect(await auditReasons(rig)).toContain('expired')
  })

  it('令牌只存哈希：数据库文件和 WAL 里都找不到明文', async () => {
    const rig = await startRig()
    const token = await rig.add('dev-a', 'dev')
    expect((await connect(rig, token)).client).toBeDefined() // 让审计文件里至少有一条（client.initialize）
    // 库里能用令牌的 SHA-256 找到这个 bot，但找不到明文本身
    expect((await rig.m.store.bots.getByTokenHash(createHash('sha256').update(token).digest('hex')))?.id).toBe('dev-a')
    expect(await rig.m.store.bots.getByTokenHash(token)).toBeUndefined()
    for (const name of readdirSync(rig.dir).filter(n => n.startsWith('mothership.db'))) expect(readFileSync(join(rig.dir, name)).includes(token)).toBe(false)
    expect(readFileSync(join(rig.dir, 'audit.jsonl'), 'utf8').includes(token)).toBe(false)
  })

  it('Host 头不对、或带 Origin（浏览器页面发来的）→ 403，不看令牌', async () => {
    const rig = await startRig()
    const token = await rig.add('dev-a', 'dev')
    const raw = (headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port: rig.m.port, path: '/mcp', method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers } }, res => {
          res.resume()
          resolve(res.statusCode ?? 0)
        })
        req.on('error', reject)
        req.end(initBody)
      })
    expect(await raw({ host: 'evil.example.com' })).toBe(403)
    expect(await raw({ host: `127.0.0.1:${rig.m.port}`, origin: 'https://evil.example.com' })).toBe(403)
    expect(await raw({ host: `localhost:${rig.m.port}`, accept: 'application/json, text/event-stream' })).toBe(200)
  })

  it('注册规则：必须有主人；关键角色（review）只能托管；id 不能复用', async () => {
    const rig = await startRig()
    const r = rig.m.registry
    await expect(r.register({ id: 'a', owner: '', role: 'dev', trust: 'local' })).rejects.toThrow(/主人/)
    await expect(r.register({ id: 'rev', owner: 'lilei', role: 'review', trust: 'local' })).rejects.toThrow(/TRUST_ROLE_MISMATCH|关键链路/)
    await expect(r.register({ id: 'rev', owner: 'lilei', role: 'review', trust: 'external' })).rejects.toThrow(/关键链路/)
    await r.register({ id: 'rev', owner: 'lilei', role: 'review', trust: 'hosted' })
    await expect(r.register({ id: 'rev', owner: 'lilei', role: 'review', trust: 'hosted' })).rejects.toThrow(/已经注册/)
    await r.revoke('rev')
    await expect(r.register({ id: 'rev', owner: 'lilei', role: 'review', trust: 'hosted' })).rejects.toThrow(/已经注册/)
  })
})

describe('冒充和越权', () => {
  it('在参数里冒充别人：from / actor / author / by 都被忽略，身份是令牌的', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['rev-1', 'review', 'hosted']])
    const asked = await b['dev-a']!.call('ask', { to: 'rev-1', body: '你好', workItem: 'REQ-M001', from: 'bot:rev-1', actor: 'rev-1', by: 'lilei' })
    expect(asked.isError).toBe(false)
    expect(await rig.m.mailbox.get(asked.data.id)).toMatchObject({ from: 'bot:dev-a', to: 'bot:rev-1' })

    const put = await b['dev-a']!.call('artifact_put', { project: 'p', workItem: 'REQ-M001', type: 'plan', content: 'x', author: { kind: 'bot', id: 'rev-1' }, status: 'confirmed', confirmedBy: 'lilei' })
    expect(put.data.manifest).toMatchObject({ author: { kind: 'bot', id: 'dev-a' }, status: 'draft' })
    expect(put.data.manifest.confirmedBy).toBeUndefined()

    const entries = await rig.m.audit.read()
    expect(entries.filter(e => e.kind === 'artifact.put').every(e => (e.actor as { id: string }).id === 'dev-a')).toBe(true)
    expect(entries.find(e => e.kind === 'message.send')).toMatchObject({ actor: { kind: 'bot', id: 'dev-a' }, from: 'bot:dev-a' })
  })

  it('在请求头里冒充别人（X-Bot-Id、X-Actor）：没有用，/v1/me 还是令牌的身份', async () => {
    const rig = await startRig()
    const token = await rig.add('dev-a', 'dev')
    await rig.add('rev-1', 'review', 'hosted')
    const me = await fetch(`${rig.url}/v1/me`, { headers: { authorization: `Bearer ${token}`, 'x-bot-id': 'rev-1', 'x-actor': 'rev-1' } })
    expect(((await me.json()) as { id: string }).id).toBe('dev-a')
  })

  it('bot 没有「确认」和「合并」：工具不存在；artifact_put 不能写 merge', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev']])
    const names = (await b['dev-a']!.client.listTools()).tools.map(t => t.name).sort()
    expect(names).toEqual([...BOT_TOOL_NAMES, ...SHARE_TOOL_NAMES, ...MAILBOX_TOOL_NAMES, ...DIRECTORY_TOOL_NAMES, ...SOCIAL_TOOL_NAMES, ...MEMORY_TOOL_NAMES].sort())
    expect(names.join(',')).not.toMatch(/confirm|merge/)
    for (const name of ['artifact_confirm', 'merge', 'merge_command']) {
      const r = await b['dev-a']!.call(name, { ref: 'REQ-M001/requirement@v1' })
      expect(r.isError).toBe(true)
      expect(r.data.message).toMatch(/not found|Tool/i)
    }
    expect((await b['dev-a']!.call('artifact_put', { project: 'p', workItem: 'REQ-M001', type: 'merge', content: '{}' })).isError).toBe(true)
    const audit = (await rig.m.audit.read()).filter(e => e.kind === 'tool.denied')
    expect(audit.map(e => e.tool)).toEqual(['artifact_confirm', 'merge', 'merge_command'])
  })

  it('external：tools/list 里没有交接、路由、发起问询、通知；直接调用 → 找不到，写 tool.denied', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['ext-cc', 'dev', 'external', 'partner']])
    const names = (await b['ext-cc']!.client.listTools()).tools.map(t => t.name).sort()
    expect(names).toEqual(['answer', 'artifact_get', 'artifact_list', 'artifact_put', 'block_bot', 'bot_directory', 'contact_respond', 'inbox_ack', 'inbox_nack', 'inbox_pull', 'my_role_request', 'my_settings_get', 'my_settings_set', 'report_bot', 'unblock_bot'])
    const r = await b['ext-cc']!.call('handoff_create', { workItem: 'REQ-M001', trigger: 'instant', to: { kind: 'bot', id: 'x' }, artifactRefs: ['REQ-M001/plan@v1'] })
    expect(r.isError).toBe(true)
    expect((await rig.m.audit.read()).find(e => e.kind === 'tool.denied')).toMatchObject({ tool: 'handoff_create', trust: 'external', actor: { id: 'ext-cc' } })
  })

  it('越权读写：别人的草稿读不了；别人的交接推不动；回答不是发给自己的问询、确认别人的消息都不行', async () => {
    const rig = await startRig()
    const b = await bots(rig, [['dev-a', 'dev'], ['dev-b', 'dev'], ['rev-1', 'review', 'hosted']])
    const put = await b['dev-a']!.call('artifact_put', { project: 'p', workItem: 'REQ-M001', type: 'plan', content: '草稿' })
    expect((await b['dev-b']!.call('artifact_get', { ref: put.data.ref })).data.code).toBe('NOT_VISIBLE')

    const mr = await b['dev-a']!.call('artifact_put', { project: 'p', workItem: 'REQ-M001', type: 'mr', content: '# MR', ref: { repo: 'r', mrId: 'mr-1', sourceSha: 'abcdef1234' } })
    const ho = await b['dev-a']!.call('handoff_create', { workItem: 'REQ-M001', trigger: 'template', source: mr.data.ref })
    expect(ho.data.assignee.id).toBe('rev-1')
    expect((await b['dev-b']!.call('handoff_transition', { handoffId: ho.data.id, to: 'in_progress', reason: '抢活' })).data.code).toBe('NOT_ALLOWED')

    const q = await b['dev-a']!.call('ask', { to: 'rev-1', body: '问' })
    expect((await b['dev-b']!.call('answer', { replyTo: q.data.id, body: '我替他答' })).data.code).toBe('NOT_YOUR_ASK')
    const pulled = await b['rev-1']!.call('inbox_pull')
    expect(pulled.data.messages.length).toBeGreaterThan(0)
    expect((await b['dev-b']!.call('inbox_ack', { ids: pulled.data.messages.map((m: { id: string }) => m.id) })).data).toMatchObject({ acked: [] })
    expect((await b['dev-b']!.call('inbox_pull')).data.count).toBe(0)
  })
})
