import { mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { entryText, fetchJournal, parseJournal, pushJournal, replayRows, topicOf } from '../src/sync.ts'
import { startRig } from './helpers.ts'

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'sync-test-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const DS = 'session-src'
/** 和 DS Bot 真实 journal.jsonl 同样的形状（内容是合成的）。 */
const row = (id: string, op: string, over: Record<string, unknown> = {}) => ({ time: `2026-12-01T02:46:${id.padStart(2, '0')}.000Z`, id, op, scope: `bot:${DS}`, file: '规范.md', actor: 'user', actorName: 'user', ...over })
const line = (text: string) => `- ${text} [id: ab12; source: memory panel; by: user; added: 2026-12-01]`
const JOURNAL = [
  row('1', 'add', { file: '评审习惯.md', after: line('先看有没有补测试') }),
  row('2', 'add', { file: '评审习惯.md', after: line('MR 描述要写需求编号') }),
  row('3', 'add', { after: line('迁移脚本要有回滚步骤') }),
  row('4', 'replace', { before: line('迁移脚本要有回滚步骤'), after: line('迁移脚本必须有回滚步骤和验证步骤') }),
  row('5', 'remove', { file: '评审习惯.md', before: line('MR 描述要写需求编号') })
]
const journalText = (rows: unknown[]) => rows.map(r => JSON.stringify(r)).join('\n') + '\n'

/** 假的 DS Bot 记忆 API：内存里存条目，接口形状同 ds-bot 的 /v1/bots/:id/memory。 */
async function fakeMemoryApi() {
  const entries: Array<{ id: string; topic: string; text: string; scope: string }> = []
  let n = 0
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', c => (raw += c))
    req.on('end', () => {
      const send = (code: number, body: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      const m = /^\/v1\/bots\/([^/]+)\/memory(?:\/([^/?]+))?/.exec(req.url ?? '')
      if (!m) return send(404, {})
      const body = raw ? JSON.parse(raw) : {}
      if (req.method === 'GET') return send(200, { entries })
      if (req.method === 'POST') {
        const e = { id: `mem_${(n += 1)}`, topic: body.topic, text: body.text, scope: 'own' }
        entries.push(e)
        return send(201, { entry: e })
      }
      const i = entries.findIndex(e => e.id === m[2])
      if (i < 0) return send(404, {})
      if (req.method === 'PATCH') entries[i]!.text = body.text
      else entries.splice(i, 1)
      send(200, { ok: true })
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) }))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, entries }
}

describe('日志解析', () => {
  it('跳过写了一半的最后一行；条目正文去掉元数据；文件名变主题', () => {
    const text = journalText(JOURNAL.slice(0, 2)) + '{"time":"2026-12-01T0'
    expect(parseJournal(text).map(r => r.id)).toEqual(['1', '2'])
    expect(entryText(line('先看有没有补测试'))).toBe('先看有没有补测试')
    expect(entryText('- 带 [方括号] 的正文 [id: x; by: user]')).toBe('带 [方括号] 的正文')
    expect(topicOf('评审习惯.md')).toBe('评审习惯')
  })
})

describe('母体这一端：按令牌存各自的记忆日志', () => {
  it('只有持有租约的实例能推；重复推送幂等；团队和群的记忆、疑似密钥、不认识的操作都被拒；只能读自己的', async () => {
    const rig = await startRig()
    const token = await rig.add('dev-a', 'dev')
    const other = await rig.add('dev-b', 'dev')
    const post = (tok: string, instance: string, rows: unknown[]) => fetch(`${rig.url}/v1/sync/journal`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'x-bot-instance': instance, 'content-type': 'application/json' }, body: JSON.stringify({ rows }) })

    // 没有租约 → 409
    const denied = await post(token, 'laptop-1', JOURNAL.slice(0, 1))
    expect(denied.status).toBe(409)
    expect(await denied.json()).toMatchObject({ code: 'LEASE_REQUIRED' })

    await fetch(`${rig.url}/v1/lease`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'x-bot-instance': 'laptop-1' }, body: '{}' })
    // 租约是 laptop-1 的，laptop-2 不能写
    expect((await post(token, 'laptop-2', JOURNAL.slice(0, 1))).status).toBe(409)

    const bad = [
      row('t1', 'add', { scope: 'team', after: line('团队记忆不同步') }),
      row('g1', 'add', { scope: 'group:room-1', after: line('群里的内容不同步') }),
      row('s1', 'add', { after: line('api_key = abcdef0123456789abcdef') }),
      row('a1', 'archive', { to: 'archive/x' }),
      { nope: true }
    ]
    const first = await (await post(token, 'laptop-1', [...JOURNAL, ...bad])).json() as any
    expect(first).toMatchObject({ accepted: 5, duplicates: 0 })
    expect(first.rejected.map((r: { reason: string }) => r.reason)).toEqual(['SCOPE_NOT_ALLOWED', 'SCOPE_NOT_ALLOWED', 'LOOKS_SECRET', 'OP_NOT_SYNCED:archive', 'BAD_ROW'])
    expect(await (await post(token, 'laptop-1', JOURNAL)).json()).toMatchObject({ accepted: 0, duplicates: 5 }) // 重试不会重复

    const mine = await (await fetch(`${rig.url}/v1/sync/journal?since=0`, { headers: { authorization: `Bearer ${token}` } })).json() as any
    expect(mine.rows.map((r: { id: string }) => r.id)).toEqual(['1', '2', '3', '4', '5'])
    expect(mine.rows.map((r: { seq: number }) => r.seq)).toEqual([...mine.rows.map((r: { seq: number }) => r.seq)].sort((a, b) => a - b))
    const part = await (await fetch(`${rig.url}/v1/sync/journal?since=${mine.rows[2].seq}`, { headers: { authorization: `Bearer ${token}` } })).json() as any
    expect(part.rows.map((r: { id: string }) => r.id)).toEqual(['4', '5'])
    // 别的 bot 读不到
    const theirs = await (await fetch(`${rig.url}/v1/sync/journal?since=0`, { headers: { authorization: `Bearer ${other}` } })).json() as any
    expect(theirs.rows).toEqual([])
    const audit = await rig.m.audit.read()
    expect(audit.filter(e => e.kind === 'sync.denied')).toHaveLength(2)
    expect(JSON.stringify(audit)).not.toContain('abcdef0123456789') // 密钥内容不进审计
  })
})

describe('推送 → 取回 → 回放到另一个 bot', () => {
  it('增量推送；回放后新 bot 的记忆和原 bot 一致（改过的是新文本，删掉的不在）', async () => {
    const rig = await startRig()
    const token = await rig.add('rev-1', 'review', 'hosted')
    const dir = tmp()
    const journal = join(dir, 'journal.jsonl')
    const state = join(dir, 'sync-state.json')
    writeFileSync(journal, journalText(JOURNAL.slice(0, 3)))
    const opts = { mothershipUrl: rig.url, token, instance: 'plugin-1', journalPaths: [journal], dsBotId: DS, statePath: state }

    const first = await pushJournal(opts)
    expect(first).toMatchObject({ read: 3, pushed: 3, accepted: 3 })
    expect((await pushJournal(opts)).pushed).toBe(0) // 没有新行
    appendFileSync(journal, journalText(JOURNAL.slice(3)) + journalText([row('x1', 'add', { scope: 'bot:someone-else', after: line('别的 bot 的记忆') })]))
    const second = await pushJournal(opts)
    expect(second).toMatchObject({ read: 5, pushed: 2, accepted: 2 }) // 只推新增的，别的 bot 的行不推
    expect(JSON.parse(readFileSync(state, 'utf8')).lastRowId).toBe('5')

    // 换一个全新的 bot 回放（它用同一个令牌取回自己的日志；这里目标是假的 DS Bot API）
    const api = await fakeMemoryApi()
    const rows = await fetchJournal({ mothershipUrl: rig.url, token })
    expect(rows.map(r => r.id)).toEqual(['1', '2', '3', '4', '5'])
    const stats = await replayRows(rows, { dsApiUrl: api.url, dsToken: 'ds', botId: 'target' })
    expect(stats).toEqual({ added: 3, replaced: 1, removed: 1, replacedAsAdd: 0, skipped: 0 })
    expect(api.entries.map(e => `${e.topic}:${e.text}`)).toEqual(['评审习惯:先看有没有补测试', '规范:迁移脚本必须有回滚步骤和验证步骤'])
  })

  it('同一个 bot 的第二个实例不能推（租约在第一个手里），等租约释放后可以', async () => {
    const rig = await startRig()
    const token = await rig.add('rev-1', 'review', 'hosted')
    const dir = tmp()
    const journal = join(dir, 'journal.jsonl')
    writeFileSync(journal, journalText(JOURNAL.slice(0, 1)))
    await pushJournal({ mothershipUrl: rig.url, token, instance: 'laptop-1', journalPaths: [journal], dsBotId: DS })
    await expect(pushJournal({ mothershipUrl: rig.url, token, instance: 'laptop-2', journalPaths: [journal], dsBotId: DS })).rejects.toThrow(/租约/)
    await rig.m.registry.releaseLease('rev-1')
    expect(await pushJournal({ mothershipUrl: rig.url, token, instance: 'laptop-2', journalPaths: [journal], dsBotId: DS })).toMatchObject({ accepted: 0, duplicates: 1 })
  })
})
