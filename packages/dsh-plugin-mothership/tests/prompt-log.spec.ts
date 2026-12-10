import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { findSessionFile, isTypedByMember, promptOf, pushPrompts, scanSession, splitZstdFrames, textOfContent } from '../src/prompt-log.ts'
import { BOT, fastSettings, makeEnv, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'
import { UUID_A, apiSent, appendBatch, frame, header, injected, other, typed, writeSession } from './session-fixture.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

const BOT_ID = 'session-a228c465-6d4e-4265-b52b-3f8f144fe59d'
const tmpDir = () => join(process.env.TMPDIR ?? '/tmp', `prompt-log-${Math.random().toString(36).slice(2)}`)

describe('splitZstdFrames：DS Bot 的会话文件是很多段 zstd 拼起来的', () => {
  it('Node 的 zstdDecompressSync 只解第一段 —— 这是必须自己切段的原因', () => {
    const a = frame([header(BOT_ID)])
    const b = frame([typed(1, '第二段')])
    expect(zstdDecompressSync(Buffer.concat([a, b])).toString()).toBe(zstdDecompressSync(a).toString())
  })

  it('切出每一段，起止首尾相接', () => {
    const parts = [frame([header(BOT_ID)]), frame([typed(1, 'a'), typed(2, 'b')]), frame([typed(3, 'c')])]
    const frames = splitZstdFrames(Buffer.concat(parts))
    expect(frames).toHaveLength(3)
    expect(frames[0]).toEqual({ start: 0, end: parts[0]!.length })
    expect(frames[2]!.end).toBe(parts.reduce((n, p) => n + p.length, 0))
  })

  it('最后一段还没写完：不返回（下次再读），前面完整的照常返回', () => {
    const parts = [frame([header(BOT_ID)]), frame([typed(1, 'a')])]
    const whole = Buffer.concat(parts)
    const third = frame([typed(2, 'b')])
    const cut = Buffer.concat([whole, third.subarray(0, third.length - 5)])
    expect(splitZstdFrames(cut)).toHaveLength(2)
    expect(splitZstdFrames(Buffer.concat([whole, third.subarray(0, 3)]))).toHaveLength(2) // 连头都没写全
  })

  it('空文件、乱码：什么都不返回、不抛错', () => {
    expect(splitZstdFrames(Buffer.alloc(0))).toEqual([])
    expect(splitZstdFrames(Buffer.from('not zstd at all'))).toEqual([])
  })

  it('跳过可跳过帧', () => {
    const skippable = Buffer.concat([Buffer.from([0x50, 0x2a, 0x4d, 0x18, 3, 0, 0, 0]), Buffer.from('xyz')])
    const frames = splitZstdFrames(Buffer.concat([frame([header(BOT_ID)]), skippable, frame([typed(1, 'a')])]))
    expect(frames).toHaveLength(2)
  })
})

describe('谁打的字：只要成员亲手打的', () => {
  it('界面里打的字（kind=user，rpcId 是 UUID）算', () => {
    expect(promptOf(typed(7, '帮我看看这周的计划'))).toMatchObject({ seq: 7, text: '帮我看看这周的计划', at: new Date(1_796_035_459_891).toISOString() })
  })

  // 证明唤醒消息不会被当成人打的字：下面每一种都是真实会出现在会话文件里的 source 形状
  it('插件唤醒 bot 走本机 API：kind 也是 user，但 rpcId 是 api:…，不算（本机 API 发进去的 ask / notify / 公告都是这样）', () => {
    expect(promptOf(apiSent(5, '📨 小王 向你的助手提了一个问题：……'))).toBeUndefined()
    expect(isTypedByMember({ kind: 'user', rpcId: 'api:key_abc123:run_9' })).toBe(false)
  })

  it('IM 渠道进来的（rpcId 以 im: 开头）不算', () => {
    expect(isTypedByMember({ kind: 'user', rpcId: 'im:feishu:om_123' })).toBe(false)
  })

  it('别的 source.kind 一律不算', () => {
    for (const source of [
      { kind: 'bot', form: 'relay', role: 'kickoff', exchangeId: 'x', transferId: 'y', senderName: '别的 bot' },
      { kind: 'bot', form: 'relay', role: 'update', exchangeId: 'x', idempotencyKey: 'x', senderName: 'You' },
      { kind: 'time-context', form: 'x', sections: [] },
      { kind: 'runtime-context', form: 'x', sections: [] },
      { kind: 'skill-catalog', form: 'x', entries: [] },
      { kind: 'ds-bot-memory-update', form: 'x' },
      { kind: 'ds-bot-memory-recall', form: 'x' },
      { kind: 'ds-bot-own-memory', form: 'x' },
      { kind: 'model-selection', form: 'x' },
      { kind: 'tool-jobs', form: 'x' },
      { kind: 'schedule' },
      { kind: 'user-approval' },
      { kind: 'user-question-reply', callId: 'c', outcome: 'answered' }
    ]) {
      expect(promptOf(injected(1, source)), JSON.stringify(source)).toBeUndefined()
    }
  })

  it('kind=user 但带 relay 字段、或没有 rpcId / rpcId 不是 UUID：不算（保守）', () => {
    expect(isTypedByMember({ kind: 'user', rpcId: UUID_A, exchangeId: 'x' })).toBe(false)
    expect(isTypedByMember({ kind: 'user', rpcId: UUID_A, idempotencyKey: 'x' })).toBe(false)
    expect(isTypedByMember({ kind: 'user' })).toBe(false)
    expect(isTypedByMember({ kind: 'user', rpcId: 'not-a-uuid' })).toBe(false)
    expect(isTypedByMember(undefined)).toBe(false)
  })

  it('AI 的回答、工具调用、步骤都不取', () => {
    for (const type of ['assistant/message', 'tool/call', 'tool/result', 'step/start', 'step/end', 'turn/start', 'system/message', 'developer/message', 'agent/inbox/spliced']) {
      expect(promptOf({ ...other(type, 3, { content: [{ type: 'text', text: '不该被取' }], source: { kind: 'user', rpcId: UUID_A } }) })).toBeUndefined()
    }
  })

  it('文字之外：图片只写 [图片]；别的附件写文件名；文件名也要脱敏', () => {
    expect(textOfContent([{ type: 'image', attachment: { attachmentId: 'sha256:x', name: 'screenshot.png', mediaType: 'image/png' } }, { type: 'text', text: '看这张图' }])).toBe('[图片]\n看这张图')
    expect(textOfContent([{ type: 'file', receiptId: 'r1', name: '周报.xlsx' }])).toBe('[附件：周报.xlsx]')
    expect(textOfContent([{ type: 'file', receiptId: 'r1' }])).toBe('[附件]')
    const p = promptOf(typed(2, '看附件', 1_796_035_459_891, [{ type: 'file', name: '13812345678-体检.pdf' }]))
    expect(p?.text).toBe('看附件\n[附件：[已隐藏]-体检.pdf]')
  })

  it('只有图片也记一条「[图片]」；空消息不记', () => {
    expect(promptOf({ ...typed(3, ''), data: { ...(typed(3, '') as { data: object }).data, content: [{ type: 'image', attachment: { name: 'a.png' } }] } })?.text).toBe('[图片]')
    expect(promptOf(typed(4, '   '))).toBeUndefined()
  })

  it('正文里的敏感信息在这里就已经脱敏', () => {
    expect(promptOf(typed(5, '客户手机 13812345678，帮我写回访'))?.text).toBe('客户手机 [已隐藏]，帮我写回访')
  })
})

describe('scanSession：增量读文件', () => {
  const sessions = () => {
    const dir = tmpDir()
    mkdirSync(dir, { recursive: true })
    return dir
  }

  it('混合的真实形状：只取出人打的字，按 seq 顺序', () => {
    const dir = sessions()
    const path = writeSession(dir, BOT_ID, [
      [header(BOT_ID), other('turn/start', 1), injected(2, { kind: 'time-context' }), injected(3, { kind: 'skill-catalog' })],
      [typed(4, '第一句'), other('assistant/message', 5, { content: [{ type: 'text', text: 'AI 的回答' }] }), other('tool/call', 6)],
      [injected(7, { kind: 'bot', form: 'relay', exchangeId: 'e', senderName: '别人' }, '别的 bot 发来的'), apiSent(8, '母舰唤醒'), typed(9, '第二句')]
    ])
    const r = scanSession(path, undefined)
    expect(r).not.toBe('unchanged')
    if (r === 'unchanged' || !r) throw new Error('应该读到')
    expect(r.items.map(i => [i.seq, i.text])).toEqual([[4, '第一句'], [9, '第二句']])
    expect(r.cursor).toMatchObject({ conversation: BOT_ID, seq: 9 })
    expect(JSON.stringify(r)).not.toMatch(/AI 的回答|别的 bot|母舰唤醒/)
  })

  it('增量：只读新追加的；没变的文件（mtime、大小都没变）不再读', () => {
    const dir = sessions()
    const path = writeSession(dir, BOT_ID, [[header(BOT_ID), typed(1, 'a')]])
    const first = scanSession(path, undefined)
    if (first === 'unchanged' || !first) throw new Error('应该读到')
    expect(first.items).toHaveLength(1)
    expect(scanSession(path, first.cursor)).toBe('unchanged')
    appendBatch(path, [typed(2, 'b'), other('assistant/message', 3)])
    const second = scanSession(path, first.cursor)
    if (second === 'unchanged' || !second) throw new Error('应该读到')
    expect(second.items.map(i => i.text)).toEqual(['b'])
    expect(second.cursor.offset).toBeGreaterThan(first.cursor.offset)
    expect(second.reset).toBe(false)
  })

  it('最后一段写了一半：先读到前面完整的，水位停在它前面；写完后补上', () => {
    const dir = sessions()
    const path = writeSession(dir, BOT_ID, [[header(BOT_ID), typed(1, 'a')]])
    const first = scanSession(path, undefined)
    if (first === 'unchanged' || !first) throw new Error('应该读到')
    const next = frame([typed(2, 'b')])
    appendFileSync(path, next.subarray(0, next.length - 4))
    const half = scanSession(path, first.cursor)
    if (half === 'unchanged' || !half) throw new Error('应该读到')
    expect(half.items).toEqual([])
    expect(half.cursor.offset).toBe(first.cursor.offset)
    appendFileSync(path, next.subarray(next.length - 4))
    const whole = scanSession(path, half.cursor)
    if (whole === 'unchanged' || !whole) throw new Error('应该读到')
    expect(whole.items.map(i => i.text)).toEqual(['b'])
  })

  it('对话编号变了（文件被换掉）：从头读，标 reset', () => {
    const dir = sessions()
    const path = writeSession(dir, BOT_ID, [[header(BOT_ID), typed(1, 'a'), typed(2, 'b')]])
    const first = scanSession(path, undefined)
    if (first === 'unchanged' || !first) throw new Error('应该读到')
    writeFileSync(path, frame([header('session-other'), typed(1, '新对话的第一句')]))
    const again = scanSession(path, first.cursor)
    if (again === 'unchanged' || !again) throw new Error('应该读到')
    expect(again.reset).toBe(true)
    expect(again.cursor.conversation).toBe('session-other')
    expect(again.items.map(i => i.text)).toEqual(['新对话的第一句'])
  })

  it('文件不存在、不是 zstd：undefined，不抛错', () => {
    const dir = sessions()
    expect(scanSession(join(dir, 'nope'), undefined)).toBeUndefined()
    const bad = join(dir, 'bad.zstd')
    writeFileSync(bad, 'garbage')
    expect(scanSession(bad, undefined)).toBeUndefined()
  })

  it('有一段解不开：读到它前面，标 corrupt（不抛错）', () => {
    const dir = sessions()
    const good = frame([header(BOT_ID), typed(1, 'a')])
    const broken = Buffer.from(frame([typed(2, 'b')]))
    broken[broken.length - 6] = broken[broken.length - 6]! ^ 0xff // 弄坏压缩数据，帧结构还完整
    const path = join(dir, 's.zstd')
    writeFileSync(path, Buffer.concat([good, broken]))
    const r = scanSession(path, undefined)
    if (r === 'unchanged' || !r) throw new Error('应该读到')
    expect(r.items.map(i => i.text)).toEqual(['a'])
    expect(r.corrupt).toBe(true)
  })
})

describe('findSessionFile', () => {
  it('在各工作区目录下按 bot id 找；多个取最新的；不认带路径的 bot id', () => {
    const dir = tmpDir()
    const a = writeSession(dir, BOT_ID, [[header(BOT_ID)]], '--ws-a--')
    const b = writeSession(dir, BOT_ID, [[header(BOT_ID)]], '--ws-b--')
    utimesSync(a, new Date(2026, 0, 1), new Date(2026, 0, 1))
    expect(findSessionFile(dir, BOT_ID)).toBe(b)
    expect(findSessionFile(dir, 'session-none')).toBeUndefined()
    expect(findSessionFile(dir, '../x')).toBeUndefined()
    expect(findSessionFile(dir, '..')).toBeUndefined()
    expect(findSessionFile(join(dir, 'missing'), BOT_ID)).toBeUndefined()
  })
})

describe('pushPrompts：上传、水位、开关', () => {
  const deps = (e: Env, over: Partial<Parameters<typeof pushPrompts>[0]> = {}) => ({ store: e.store, stateKey: BOT.local, dsBotId: BOT_ID, sessionsDir: e.sessionsDir, mothership: e.mothership, getToken: () => e.creds.token, instance: 'inst-test', mode: 'upload' as const, log: (x: Record<string, unknown>) => e.logs.push(x), ...over })

  it('第一次只记水位：功能上线之前打的字不传', async () => {
    env = await makeEnv()
    env.ms.setLeaseHolder(BOT.mother, 'inst-test')
    writeSession(env.sessionsDir, BOT_ID, [[header(BOT_ID), typed(1, '功能上线前打的'), typed(2, '也是以前的')]])
    const r = await pushPrompts(deps(env))
    expect(r).toMatchObject({ baseline: true, uploaded: 0, skipped: 2 })
    expect(env.ms.prompts(BOT.mother)).toEqual([])
    expect(env.store.loadPromptCursor(BOT.local)).toMatchObject({ conversation: BOT_ID, seq: 2 })
  })

  it('之后新打的上传；AI 回答、唤醒消息不上传；再跑一次不重复', async () => {
    env = await makeEnv()
    env.ms.setLeaseHolder(BOT.mother, 'inst-test')
    const path = writeSession(env.sessionsDir, BOT_ID, [[header(BOT_ID), typed(1, '旧的')]])
    await pushPrompts(deps(env))
    appendBatch(path, [typed(2, '这周要做迁移评审，手机 13812345678'), other('assistant/message', 3, { content: [{ type: 'text', text: '好的，AI 回答' }] }), apiSent(4, '📨 唤醒文字'), typed(5, '另一个问题')])
    const r = await pushPrompts(deps(env))
    expect(r).toMatchObject({ uploaded: 2, accepted: 2, duplicates: 0 })
    expect(env.ms.prompts(BOT.mother).map(p => [p.conversation, p.seq, p.text])).toEqual([
      [BOT_ID, 2, '这周要做迁移评审，手机 [已隐藏]'],
      [BOT_ID, 5, '另一个问题']
    ])
    expect(await pushPrompts(deps(env))).toMatchObject({ unchanged: true })
    expect(JSON.stringify(env.ms.requests.filter(x => x.path === '/v1/prompts'))).not.toMatch(/AI 回答|唤醒文字|13812345678/)
  })

  it('上传失败：水位不动，下次重传（母舰按 seq 去重，不会重复）', async () => {
    env = await makeEnv()
    const path = writeSession(env.sessionsDir, BOT_ID, [[header(BOT_ID), typed(1, '旧的')]])
    await pushPrompts(deps(env))
    appendBatch(path, [typed(2, '新的')])
    await expect(pushPrompts(deps(env))).rejects.toThrow(/409/) // 没有租约
    expect(env.ms.prompts(BOT.mother)).toEqual([])
    env.ms.setLeaseHolder(BOT.mother, 'inst-test')
    expect(await pushPrompts(deps(env))).toMatchObject({ uploaded: 1, accepted: 1 })
  })

  it('skip 模式：只推进水位、什么都不传；打开后之前关着期间打的字也不补传', async () => {
    env = await makeEnv()
    env.ms.setLeaseHolder(BOT.mother, 'inst-test')
    const path = writeSession(env.sessionsDir, BOT_ID, [[header(BOT_ID), typed(1, '旧的')]])
    await pushPrompts(deps(env))
    appendBatch(path, [typed(2, '关着的时候打的')])
    expect(await pushPrompts(deps(env, { mode: 'skip' }))).toMatchObject({ uploaded: 0, skipped: 1 })
    appendBatch(path, [typed(3, '打开之后打的')])
    expect(await pushPrompts(deps(env))).toMatchObject({ uploaded: 1 })
    expect(env.ms.prompts(BOT.mother).map(p => p.text)).toEqual(['打开之后打的'])
  })

  it('since：重新打开开关的时刻之前打的字不传（水位没来得及推进的那一小段）', async () => {
    env = await makeEnv()
    env.ms.setLeaseHolder(BOT.mother, 'inst-test')
    const path = writeSession(env.sessionsDir, BOT_ID, [[header(BOT_ID), typed(1, '旧的')]])
    await pushPrompts(deps(env))
    appendBatch(path, [typed(2, '关着时打的', 1_000), typed(3, '打开后打的', 5_000)])
    expect(await pushPrompts(deps(env, { since: 3_000 }))).toMatchObject({ uploaded: 1, skipped: 1 })
    expect(env.ms.prompts(BOT.mother).map(p => p.text)).toEqual(['打开后打的'])
  })

  it('没有会话文件：noFile，不抛错', async () => {
    env = await makeEnv()
    expect(await pushPrompts(deps(env))).toMatchObject({ noFile: true })
  })

  it('一次推送分批', async () => {
    env = await makeEnv()
    env.ms.setLeaseHolder(BOT.mother, 'inst-test')
    const path = writeSession(env.sessionsDir, BOT_ID, [[header(BOT_ID), typed(1, '旧的')]])
    await pushPrompts(deps(env))
    appendBatch(path, [typed(2, 'a'), typed(3, 'b'), typed(4, 'c'), typed(5, 'd'), typed(6, 'e')])
    await pushPrompts(deps(env, { batch: 2 }))
    expect(env.ms.requests.filter(x => x.path === '/v1/prompts' && x.method === 'POST')).toHaveLength(3)
  })
})

describe('绑定运行时：什么时候读、什么时候传', () => {
  const lines = (e: Env) => e.logs.filter(l => String(l.ev).startsWith('prompt-log.'))

  async function online(e: Env, settings = fastSettings()) {
    const binding = e.start({ settings })
    await waitFor(() => binding.status().phase === 'online', 'online')
    await waitFor(() => e.ms.leaseHolder(BOT.mother) !== undefined, '租约')
    return binding
  }

  it('验证过的 DS Bot 版本：先记水位，之后新打的上传，AI 回答不上传', async () => {
    env = await makeEnv({ dsVersion: '0.4.5' })
    const path = writeSession(env.sessionsDir, BOT.localId, [[header(BOT.localId), typed(1, '上线前的')]])
    const binding = await online(env)
    await binding.tick()
    expect(lines(env)).toContainEqual(expect.objectContaining({ ev: 'prompt-log.baseline' }))
    appendBatch(path, [typed(2, '这周的重点是迁移'), other('assistant/message', 3, { content: [{ type: 'text', text: 'AI 答' }] })])
    await binding.tick()
    expect(env.ms.prompts(BOT.mother).map(p => p.text)).toEqual(['这周的重点是迁移'])
  })

  it('没验证过的 DS Bot 版本：不读文件、不上传，日志写明原因（只写一次）', async () => {
    env = await makeEnv({ dsVersion: '9.9.9' })
    const path = writeSession(env.sessionsDir, BOT.localId, [[header(BOT.localId), typed(1, 'a')]])
    const binding = await online(env)
    await binding.tick()
    appendBatch(path, [typed(2, 'b')])
    await binding.tick()
    expect(env.ms.prompts(BOT.mother)).toEqual([])
    expect(env.store.loadPromptCursor(BOT.local)).toBeUndefined() // 连水位都没记 = 没读
    const off = lines(env).filter(l => l.ev === 'prompt-log.off')
    expect(off).toHaveLength(1)
    expect(off[0]).toMatchObject({ why: 'ds-bot-version-unverified', version: '9.9.9' })
  })

  it('版本不明（取不到）也不读', async () => {
    env = await makeEnv()
    writeSession(env.sessionsDir, BOT.localId, [[header(BOT.localId), typed(1, 'a')]])
    const binding = await online(env)
    await binding.tick()
    expect(env.store.loadPromptCursor(BOT.local)).toBeUndefined()
    expect(lines(env)[0]).toMatchObject({ why: 'ds-bot-version-unverified' })
  })

  it('0.4.9 在验证名单里：照常先记水位、之后新打的上传，AI 回答不上传', async () => {
    env = await makeEnv({ dsVersion: '0.4.9' })
    const path = writeSession(env.sessionsDir, BOT.localId, [[header(BOT.localId), typed(1, '上线前的')]])
    const binding = await online(env)
    await binding.tick()
    appendBatch(path, [typed(2, '新打的'), other('assistant/message', 3, { content: [{ type: 'text', text: 'AI 答' }] })])
    await binding.tick()
    expect(env.ms.prompts(BOT.mother).map(p => p.text)).toEqual(['新打的'])
    expect(lines(env).some(l => l.ev === 'prompt-log.off')).toBe(false)
  })

  it('配置里 promptLog.enabled = false：不读不传', async () => {
    env = await makeEnv({ dsVersion: '0.4.5' })
    writeSession(env.sessionsDir, BOT.localId, [[header(BOT.localId), typed(1, 'a')]])
    const binding = await online(env, fastSettings({ promptLog: { enabled: false } }))
    await binding.tick()
    expect(env.store.loadPromptCursor(BOT.local)).toBeUndefined()
    expect(lines(env)[0]).toMatchObject({ why: 'config' })
  })

  it('成员在页面里关掉：立刻停止上传；关着期间打的字重新打开后也不补传；打开后新打的照传', async () => {
    env = await makeEnv({ dsVersion: '0.4.5' })
    const path = writeSession(env.sessionsDir, BOT.localId, [[header(BOT.localId), typed(1, '旧的')]])
    const binding = await online(env)
    await binding.tick() // 水位
    env.store.savePromptPref(false)
    appendBatch(path, [typed(2, '关着时打的')])
    await binding.tick()
    expect(env.ms.prompts(BOT.mother)).toEqual([])
    expect(lines(env)).toContainEqual(expect.objectContaining({ ev: 'prompt-log.off', why: 'member-off' }))
    env.store.savePromptPref(true)
    appendBatch(path, [typed(3, '打开后打的', Date.now() + 1000)])
    await binding.tick()
    expect(env.ms.prompts(BOT.mother).map(p => p.text)).toEqual(['打开后打的'])
  })

  it('团队总开关关着（母舰 /v1/me 的 promptLog = false）：不上传', async () => {
    env = await makeEnv({ dsVersion: '0.4.5' })
    env.ms.setPromptLog(false)
    const path = writeSession(env.sessionsDir, BOT.localId, [[header(BOT.localId), typed(1, '旧的')]])
    const binding = await online(env)
    await binding.tick()
    appendBatch(path, [typed(2, '团队关着时打的')])
    await binding.tick()
    expect(env.ms.prompts(BOT.mother)).toEqual([])
    expect(lines(env)).toContainEqual(expect.objectContaining({ ev: 'prompt-log.off', why: 'team-off' }))
  })

  it('老母舰（没有 promptLog 字段）：不读不传', async () => {
    env = await makeEnv({ dsVersion: '0.4.5' })
    env.ms.setPromptLog(undefined)
    writeSession(env.sessionsDir, BOT.localId, [[header(BOT.localId), typed(1, 'a')]])
    const binding = await online(env)
    await binding.tick()
    expect(env.store.loadPromptCursor(BOT.local)).toBeUndefined()
    expect(lines(env)[0]).toMatchObject({ why: 'mothership-unsupported' })
  })

  it('端到端：插件唤醒 bot（经本机 API）在会话文件里留下 kind=user 的一行，但它不会被上传', async () => {
    env = await makeEnv({ dsVersion: '0.4.5' })
    const path = writeSession(env.sessionsDir, BOT.localId, [[header(BOT.localId), typed(1, '上线前的')]])
    const binding = await online(env)
    await binding.tick() // 水位
    env.ms.ring(BOT.mother, { id: 'msg-1', kind: 'notify', from: 'bob', hop: 0, createdAt: new Date().toISOString() })
    await waitFor(() => env!.ds.sent.length > 0, '唤醒发出去了')
    await binding.idle()
    // 假 DS Bot 和真的一样：把唤醒记成 user/message（rpcId = api:…）
    const scanned = scanSession(path, undefined)
    if (scanned === 'unchanged' || !scanned) throw new Error('应该读到')
    expect(scanned.items.map(i => i.text)).toEqual(['上线前的'])
    appendBatch(path, [typed(2, '唤醒之后我自己打的')])
    await binding.tick()
    expect(env.ms.prompts(BOT.mother).map(p => p.text)).toEqual(['唤醒之后我自己打的'])
    expect(JSON.stringify(env.ms.requests.filter(x => x.path === '/v1/prompts'))).not.toContain(env.ds.sent[0]!.text.slice(0, 10))
  })
})
