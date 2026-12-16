import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { levelOf } from '../src/diagnostics.ts'
import { pushPrompts, scanSession } from '../src/prompt-log.ts'
import { HIDDEN, REPLY_MAX_CHARS, formatTools, tidyReply } from '../src/prompt-redact.ts'
import { BOT, makeEnv } from './helpers.ts'
import type { Env } from './helpers.ts'
import { apiSent, appendBatch, assistantMsg, ctxMsg, header, injected, relayMsg, say, toolCall, toolResult, turnEnd, typed, writeSession } from './session-fixture.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

const BOT_ID = 'session-a228c465-6d4e-4265-b52b-3f8f144fe59d'
// 都是编出来的样例：令牌、身份证、手机号
const TOKEN = 'sk-FAKEFAKEFAKEFAKEFAKE1234'
const ID_CARD = '110105194912310021'
const PHONE = '13812345678'

const scan = (dir: string, botId = BOT_ID, opts: Parameters<typeof scanSession>[2] = {}) => {
  const file = join(dir, '--home-example-.dsh-bot-workspace--', botId, 'session.v4.jsonl.zstd')
  const r = scanSession(file, undefined, opts)
  if (r === undefined || r === 'unchanged') throw new Error('扫描没有结果')
  return r
}
const tmp = () => join(process.env.TMPDIR ?? '/tmp', `prompt-replies-${Math.random().toString(36).slice(2)}`)

describe('只取回复文字：思考、工具参数和输出、系统上下文一律不要', () => {
  it('回复里的 text 块照取；reasoning、tool-call、工具结果、上下文消息都不进上传内容', () => {
    const dir = tmp()
    writeSession(dir, BOT_ID, [
      [
        header(BOT_ID),
        typed(1, '帮我看看今天的计划'),
        ctxMsg(2, 'runtime-context'),
        ctxMsg(3, 'skill-catalog'),
        ctxMsg(4, 'time-context'),
        assistantMsg(5, [
          { type: 'reasoning', text: '思考过程：不应出现' },
          { type: 'tool-call', id: 'c1', name: 'Read', arguments: '{"path":"/x"}' }
        ]),
        toolCall(6, 'Read'),
        toolResult(7, '工具输出：不应出现'),
        assistantMsg(8, [
          { type: 'reasoning', text: '又一段思考：不应出现' },
          { type: 'text', text: '这是给你的最终回复' }
        ]),
        turnEnd(9)
      ]
    ])
    const r = scan(dir)
    expect(r.replies).toHaveLength(1)
    expect(r.replies[0]).toMatchObject({ role: 'assistant', seq: 1, text: '这是给你的最终回复', tools: 'Read×1' })
    const all = JSON.stringify(r.replies)
    for (const bad of ['思考过程', '又一段思考', '工具输出', '系统上下文', '/x', 'arguments', '工具参数']) expect(all).not.toContain(bad)
  })

  it('一轮里的多段助手文字按顺序拼起来，一轮只出一条；seq = 开头那条人打的字的 seq，时间 = 最后一段文字的时间', () => {
    const dir = tmp()
    writeSession(dir, BOT_ID, [[header(BOT_ID), typed(1, '问题', 1_000), say(2, '先看一下。', 2_000), toolCall(3, 'Read'), toolResult(4), say(5, '结论如下。', 9_000), turnEnd(6, 9_500)]])
    const r = scan(dir)
    expect(r.replies).toEqual([{ role: 'assistant', seq: 1, at: new Date(9_000).toISOString(), text: '先看一下。\n\n结论如下。', tools: 'Read×1', turnAt: new Date(1_000).toISOString() }])
  })

  it('surfaceOp 不是 append（被压缩 / 替换过的记录）的助手消息不取', () => {
    const dir = tmp()
    writeSession(dir, BOT_ID, [[header(BOT_ID), typed(1, '问题'), assistantMsg(2, [{ type: 'text', text: '被替换掉的' }], 2_000, { op: 'replace', startSeq: 2, endSeq: 2 }), say(3, '留下的'), turnEnd(4)]])
    expect(scan(dir).replies.map(x => x.text)).toEqual(['留下的'])
  })

  it('助手这一轮没有文字（只调用了工具）：不产生记录', () => {
    const dir = tmp()
    writeSession(dir, BOT_ID, [[header(BOT_ID), typed(1, '问题'), assistantMsg(2, [{ type: 'tool-call', id: 'c', name: 'Bash', arguments: '{}' }]), toolCall(3, 'Bash'), toolResult(4), turnEnd(5)]])
    expect(scan(dir).replies).toEqual([])
  })
})

describe('轮次判定：只收人亲手打字那一轮的回复', () => {
  it('母舰唤醒 / 别的 bot 转来的 / 本机 API / 定时任务 / IM 那些轮次的回复不收', () => {
    const dir = tmp()
    writeSession(dir, BOT_ID, [
      [
        header(BOT_ID),
        relayMsg(1),
        say(2, '回复母舰唤醒：不应出现'),
        turnEnd(3),
        apiSent(4, '📨 唤醒'),
        say(5, '回复 API 唤醒：不应出现'),
        turnEnd(6),
        injected(7, { kind: 'schedule', form: 'x' }, '定时任务'),
        say(8, '回复定时任务：不应出现'),
        turnEnd(9),
        injected(10, { kind: 'user', rpcId: 'im:feishu:om_1' }, '群里别人的话'),
        say(11, '回复 IM：不应出现'),
        turnEnd(12),
        typed(13, '我亲手打的'),
        say(14, '回复我：应该出现'),
        turnEnd(15)
      ]
    ])
    const r = scan(dir)
    expect(r.replies.map(x => x.text)).toEqual(['回复我：应该出现'])
    expect(JSON.stringify(r.replies)).not.toContain('不应出现')
  })

  it('人打字之后的上下文注入（runtime / time / skill-catalog / 记忆）不算新一轮；真正的新输入才结束上一轮', () => {
    const dir = tmp()
    writeSession(dir, BOT_ID, [
      [
        header(BOT_ID),
        typed(1, '第一问'),
        ctxMsg(2, 'runtime-context'),
        ctxMsg(3, 'time-context'),
        say(4, '回答一'),
        ctxMsg(5, 'ds-bot-memory-recall'),
        say(6, '回答一（续）'),
        relayMsg(7), // 新输入：结束第一轮，且它自己不是人打的
        say(8, '回答母舰：不应出现'),
        typed(9, '第二问'),
        say(10, '回答二'),
        turnEnd(11)
      ]
    ])
    expect(scan(dir).replies).toMatchObject([
      { seq: 1, text: '回答一\n\n回答一（续）' },
      { seq: 9, text: '回答二' }
    ])
  })

  it('成员点「同意」/ 回答 AI 的提问（user-approval / user-question-reply）不结束这一轮：批准之后 AI 接着说的话并进同一轮；这两类消息自己的文字不当作成员的话', () => {
    const dir = tmp()
    writeSession(dir, BOT_ID, [
      [
        header(BOT_ID),
        typed(1, '帮我改一下配置'),
        say(2, '需要你批准这次修改。'),
        injected(3, { kind: 'user-approval', form: 'x' }, '批准：不应作为成员的话上传'),
        say(4, '已经改好了。'),
        injected(5, { kind: 'user-question-reply', form: 'x' }, '回答：不应作为成员的话上传'),
        say(6, '按你的回答又调整了一处。'),
        turnEnd(7)
      ]
    ])
    const r = scan(dir)
    expect(r.items.map(i => i.text)).toEqual(['帮我改一下配置']) // 批准 / 回答本身不是成员打的字
    expect(r.replies).toHaveLength(1)
    expect(r.replies[0]).toMatchObject({ seq: 1, text: '需要你批准这次修改。\n\n已经改好了。\n\n按你的回答又调整了一处。' })
    expect(JSON.stringify(r)).not.toContain('不应作为成员的话上传')
  })

  it('批准出现在没有成员打字的轮次里（母舰唤醒的轮次）：回复照样不收', () => {
    const dir = tmp()
    writeSession(dir, BOT_ID, [[header(BOT_ID), relayMsg(1), say(2, '母舰那一轮：不应出现'), injected(3, { kind: 'user-approval', form: 'x' }, '批准'), say(4, '批准之后：不应出现'), turnEnd(5)]])
    expect(scan(dir).replies).toEqual([])
  })

  it('未知的 user/message 种类一律当作新输入（宁可少收）', () => {
    const dir = tmp()
    writeSession(dir, BOT_ID, [[header(BOT_ID), typed(1, '问'), say(2, '前半'), injected(3, { kind: 'brand-new-kind-from-future' }), say(4, '后半：不应出现'), turnEnd(5)]])
    expect(scan(dir).replies.map(x => x.text)).toEqual(['前半'])
  })
})

describe('脱敏先于截断；3000 字封顶；工具名汇总', () => {
  it('令牌、身份证、手机号在回复里一律被隐藏', () => {
    const out = tidyReply(`令牌 ${TOKEN}，身份证 ${ID_CARD}，手机 ${PHONE}，密码: hunter22secret`)
    expect(out).not.toContain(TOKEN)
    expect(out).not.toContain(ID_CARD)
    expect(out).not.toContain(PHONE)
    expect(out).not.toContain('hunter22secret')
    expect(out).toContain(HIDDEN)
  })

  it('超长回复：总长不超过 3000 字，末尾带「已截断 N 字」，N 是被去掉的字数', () => {
    const raw = '甲'.repeat(5000)
    const out = tidyReply(raw)
    expect([...out].length).toBeLessThanOrEqual(REPLY_MAX_CHARS)
    const m = /…（已截断 (\d+) 字）$/.exec(out)
    expect(m).not.toBeNull()
    const kept = [...out.replace(/\n?…（已截断 \d+ 字）$/, '')].length
    expect(kept + Number(m![1])).toBe(5000)
  })

  it('刚好 3000 字不截断；不切开 emoji', () => {
    expect(tidyReply('乙'.repeat(3000))).toBe('乙'.repeat(3000))
    const out = tidyReply('😀'.repeat(4000))
    expect(out).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/) // 没有落单的高位代理
    expect([...out].length).toBeLessThanOrEqual(REPLY_MAX_CHARS)
  })

  it('横跨截断边界的令牌不会留下半截（先脱敏再截断）', () => {
    const raw = `${'a '.repeat(1400)}${TOKEN}${' b'.repeat(2000)}`
    const out = tidyReply(raw)
    expect(out).not.toMatch(/sk-FAKE/)
    // 令牌的前半段恰好落在边界附近的情形
    for (const pad of [2950, 2960, 2970, 2980, 2990]) {
      const t = tidyReply(`${'x '.repeat(pad / 2)}${TOKEN} ${'y '.repeat(500)}`)
      expect(t).not.toMatch(/FAKEFAKE/)
    }
  })

  it('扫描结果里的回复正文已经脱敏、截断', () => {
    const dir = tmp()
    writeSession(dir, BOT_ID, [[header(BOT_ID), typed(1, '问'), say(2, `手机 ${PHONE}，令牌 ${TOKEN}。${'长'.repeat(4000)}`), turnEnd(3)]])
    const text = scan(dir).replies[0]!.text
    expect(text).not.toContain(PHONE)
    expect(text).not.toContain(TOKEN)
    expect([...text].length).toBeLessThanOrEqual(REPLY_MAX_CHARS)
    expect(text).toMatch(/已截断 \d+ 字）$/)
  })

  it('工具名汇总：只有名字和次数，次数多的在前，最多 20 个名字，名字只留安全字符', () => {
    expect(formatTools(['Read', 'Bash', 'Read', 'Read', 'Bash'])).toBe('Read×3, Bash×2')
    expect(formatTools([])).toBeUndefined()
    const many = Array.from({ length: 30 }, (_, i) => `tool_${String(i).padStart(2, '0')}`)
    expect(formatTools(many)!.split(', ')).toHaveLength(20)
    expect(formatTools(['mcp__mr-review__submit', 'we ird/name;rm -rf', 'x'.repeat(200)])).toMatch(/^mcp__mr-review__submit×1, /)
    expect(formatTools(['we ird/name;rm -rf'])).not.toMatch(/[ /;]/)
  })

  it('扫描：工具名行里没有参数和结果', () => {
    const dir = tmp()
    writeSession(dir, BOT_ID, [[header(BOT_ID), typed(1, '问'), toolCall(2, 'Read', '{"path":"/etc/passwd"}'), toolResult(3, '输出'), toolCall(4, 'Read'), toolCall(5, 'Bash'), say(6, '好了'), turnEnd(7)]])
    const reply = scan(dir).replies[0]!
    expect(reply.tools).toBe('Read×2, Bash×1')
    expect(JSON.stringify(reply)).not.toMatch(/passwd|输出/)
  })
})

describe('pushPrompts：回复随人的话一起上传，带 role 和 sessionId，幂等，闸门照旧', () => {
  const deps = (e: Env, over: Partial<Parameters<typeof pushPrompts>[0]> = {}) => ({ store: e.store, stateKey: BOT.local, dsBotId: BOT_ID, sessionsDir: e.sessionsDir, mothership: e.mothership, getToken: () => e.creds.token, instance: 'inst-test', mode: 'upload' as const, aiReplies: true, log: (x: Record<string, unknown>) => e.logs.push(x), ...over })
  const start = async (e: Env) => {
    e.ms.setLeaseHolder(BOT.mother, 'inst-test')
    e.ms.setPromptAiReplies(true)
    const path = writeSession(e.sessionsDir, BOT_ID, [[header(BOT_ID), typed(1, '功能上线前')]])
    await pushPrompts(deps(e)) // 第一次只记水位
    return path
  }

  it('人的话和 AI 回复一起上传：role、sessionId、工具名行；敏感内容不出现在请求体里', async () => {
    env = await makeEnv()
    const path = await start(env)
    appendBatch(path, [typed(2, '这周的评审', 3_000), ctxMsg(3), toolCall(4, 'Read'), say(5, `评审结论；联系 ${PHONE}，令牌 ${TOKEN}，证件 ${ID_CARD}`, 4_000), assistantMsg(6, [{ type: 'reasoning', text: '思考内容：不应出现' }]), turnEnd(7, 4_500)])
    const r = await pushPrompts(deps(env))
    expect(r).toMatchObject({ uploaded: 2, accepted: 2, duplicates: 0 })
    expect(env.ms.prompts(BOT.mother)).toMatchObject([
      { role: 'user', seq: 2, text: '这周的评审', sessionId: BOT_ID },
      { role: 'assistant', seq: 2, text: `评审结论；联系 ${HIDDEN}，令牌 ${HIDDEN}，证件 ${HIDDEN}`, tools: 'Read×1', sessionId: BOT_ID }
    ])
    const sent = JSON.stringify(env.ms.requests.filter(x => x.path === '/v1/prompts'))
    for (const bad of [PHONE, TOKEN, ID_CARD, '思考内容', '系统上下文']) expect(sent).not.toContain(bad)
  })

  it('重传、重扫不产生重复记录', async () => {
    env = await makeEnv()
    const path = await start(env)
    appendBatch(path, [typed(2, '问'), say(3, '答'), turnEnd(4)])
    await pushPrompts(deps(env))
    expect(await pushPrompts(deps(env))).toMatchObject({ unchanged: true })
    // 水位丢了（比如状态文件被删）：从头再传一遍，母舰按（对话、seq、role）去重
    env.store.savePromptCursor(BOT.local, { ...env.store.loadPromptCursor(BOT.local)!, seq: 1, offset: 0, mtimeMs: 0, size: 0, sentUserSeq: undefined })
    const again = await pushPrompts(deps(env))
    expect(again.duplicates).toBeGreaterThanOrEqual(2)
    expect(env.ms.prompts(BOT.mother).filter(p => p.seq === 2).map(p => p.role)).toEqual(['user', 'assistant'])
  })

  it('还没说完的一轮先不传回复（水位停在它前面），说完（turn/end）后传一次，人的话不重复上传', async () => {
    env = await makeEnv()
    const path = await start(env)
    appendBatch(path, [typed(2, '长任务'), say(3, '先说一半')])
    const r1 = await pushPrompts(deps(env))
    expect(r1).toMatchObject({ uploaded: 1 })
    expect(env.ms.prompts(BOT.mother).map(p => p.role)).toEqual(['user'])
    appendBatch(path, [toolCall(4, 'Bash'), say(5, '再说另一半'), turnEnd(6)])
    const r2 = await pushPrompts(deps(env))
    expect(r2).toMatchObject({ uploaded: 1, accepted: 1, duplicates: 0 })
    expect(env.ms.prompts(BOT.mother).map(p => [p.role, p.seq, p.text])).toEqual([
      ['user', 2, '长任务'],
      ['assistant', 2, '先说一半\n\n再说另一半']
    ])
  })

  it('下一条人打的字出现 = 上一轮说完了', async () => {
    env = await makeEnv()
    const path = await start(env)
    appendBatch(path, [typed(2, '问一', 1_000), say(3, '答一', 2_000), typed(4, '问二', 3_000), say(5, '答二（还没说完）', 4_000)])
    await pushPrompts(deps(env))
    expect(env.ms.prompts(BOT.mother).map(p => [p.role, p.seq])).toEqual([
      ['user', 2],
      ['assistant', 2],
      ['user', 4]
    ])
  })

  it('说了一半就没下文（超过 30 分钟没动静）：当作说完，传已有的部分', async () => {
    env = await makeEnv()
    const path = await start(env)
    appendBatch(path, [typed(2, '问'), say(3, '只说了一半')])
    const r = await pushPrompts(deps(env, { nowMs: Date.now() + 31 * 60_000 }))
    expect(r).toMatchObject({ uploaded: 2 })
    expect(env.ms.prompts(BOT.mother).map(p => p.role)).toEqual(['user', 'assistant'])
  })

  it('闸门：成员关了 / 团队总开关关了（skip 模式）→ 回复也不传，之后也不补传', async () => {
    env = await makeEnv()
    const path = await start(env)
    appendBatch(path, [typed(2, '关着打的'), say(3, '关着时的回复'), turnEnd(4)])
    expect(await pushPrompts(deps(env, { mode: 'skip' }))).toMatchObject({ uploaded: 0 })
    appendBatch(path, [typed(5, '开着打的'), say(6, '开着时的回复'), turnEnd(7)])
    await pushPrompts(deps(env))
    expect(env.ms.prompts(BOT.mother).map(p => p.text)).toEqual(['开着打的', '开着时的回复'])
  })

  it('闸门：老母舰（/v1/me 里没有 promptAiReplies）→ 只传人的话，不能把回复当成人的话传过去', async () => {
    env = await makeEnv()
    const path = await start(env)
    appendBatch(path, [typed(2, '问'), say(3, '答'), turnEnd(4)])
    const r = await pushPrompts(deps(env, { aiReplies: false }))
    expect(r).toMatchObject({ uploaded: 1 })
    expect(env.ms.prompts(BOT.mother).map(p => p.role)).toEqual(['user'])
    expect(env.store.loadPromptCursor(BOT.local)!.seq).toBeGreaterThanOrEqual(4) // 不开回复时水位照常推进，不停在那一轮前面
  })

  it('开着 AI 回复之后，since（成员重新打开的时刻）之前那一轮的回复也不传', async () => {
    env = await makeEnv()
    const path = await start(env)
    appendBatch(path, [typed(2, '关着时打的', 1_000), say(3, '回复', 1_500), turnEnd(4, 1_600), typed(5, '打开后打的', 5_000), say(6, '回复二', 5_500), turnEnd(7, 5_600)])
    await pushPrompts(deps(env, { since: 3_000 }))
    expect(env.ms.prompts(BOT.mother).map(p => p.text)).toEqual(['打开后打的', '回复二'])
  })

  it('第一次只记水位：功能上线前的回复一概不传，也不会因为「没说完」被补传', async () => {
    env = await makeEnv()
    env.ms.setLeaseHolder(BOT.mother, 'inst-test')
    env.ms.setPromptAiReplies(true)
    const path = writeSession(env.sessionsDir, BOT_ID, [[header(BOT_ID), typed(1, '以前的问'), say(2, '以前的答（没有 turn/end）')]])
    expect(await pushPrompts(deps(env))).toMatchObject({ baseline: true, uploaded: 0 })
    appendBatch(path, [say(3, '以前那一轮的后半句'), turnEnd(4)])
    await pushPrompts(deps(env))
    expect(env.ms.prompts(BOT.mother)).toEqual([])
  })

  it('老插件兼容：没有开回复时，上传体和以前一样（人的话 seq/at/text），不含回复', async () => {
    env = await makeEnv()
    const path = await start(env)
    appendBatch(path, [typed(2, '问'), say(3, '答'), turnEnd(4)])
    await pushPrompts(deps(env, { aiReplies: false }))
    const body = env.ms.requests.filter(x => x.path === '/v1/prompts').at(-1)!.body as { items: Array<Record<string, unknown>> }
    expect(body.items).toHaveLength(1)
    expect(body.items[0]).toMatchObject({ seq: 2, text: '问' })
  })
})

describe('解析为空要留痕：看到了助手消息却一个字都没取到', () => {
  const deps = (e: Env, over: Partial<Parameters<typeof pushPrompts>[0]> = {}) => ({ store: e.store, stateKey: BOT.local, dsBotId: BOT_ID, sessionsDir: e.sessionsDir, mothership: e.mothership, getToken: () => e.creds.token, instance: 'inst-test', mode: 'upload' as const, aiReplies: true, log: (x: Record<string, unknown>) => e.logs.push(x), ...over })
  const emptyLogs = (e: Env) => e.logs.filter(l => l.ev === 'prompt-log.reply-empty')
  const start = async (e: Env, botId: string) => {
    e.ms.setLeaseHolder(BOT.mother, 'inst-test')
    e.ms.setPromptAiReplies(true)
    const path = writeSession(e.sessionsDir, botId, [[header(botId), typed(1, '功能上线前')]])
    await pushPrompts(deps(e, { dsBotId: botId }))
    return path
  }

  it('三种原因：content 不是数组 / 没有认识的块类型 / 认识的块里没有文字', () => {
    const dir = tmp()
    writeSession(dir, 'session-a', [[header('session-a'), typed(1, '问'), assistantMsg(2, '字符串形状' as never), turnEnd(3)]])
    writeSession(dir, 'session-b', [[header('session-b'), typed(1, '问'), assistantMsg(2, [{ type: 'output_text', value: '新形状里的文字：不应出现' }]), turnEnd(3)]])
    writeSession(dir, 'session-c', [[header('session-c'), typed(1, '问'), assistantMsg(2, [{ type: 'tool-call', id: 'c', name: 'Bash', arguments: '{}' }]), toolCall(3, 'Bash'), turnEnd(4)]])
    expect(scan(dir, 'session-a').emptyReasons).toEqual(['bad-content'])
    expect(scan(dir, 'session-b').emptyReasons).toEqual(['unknown-blocks'])
    expect(scan(dir, 'session-c').emptyReasons).toEqual(['no-text'])
    expect(scan(dir, 'session-b').replies).toEqual([])
  })

  it('正常的轮次、没有助手消息的轮次、母舰唤醒的轮次都不算「为空」', () => {
    const dir = tmp()
    writeSession(dir, BOT_ID, [[header(BOT_ID), typed(1, '问一'), say(2, '答一'), turnEnd(3), typed(4, '问二（还没回）'), turnEnd(5), relayMsg(6), assistantMsg(7, [{ type: 'output_text', value: 'x' }]), turnEnd(8)]])
    expect(scan(dir).emptyReasons).toEqual([])
  })

  it('pushPrompts 记一条 prompt-log.reply-empty：同一个会话同一种原因只记一次，不带内容；诊断里是 warn', async () => {
    env = await makeEnv()
    const id = `session-empty-${Math.random().toString(36).slice(2)}`
    const path = await start(env, id)
    appendBatch(path, [typed(2, '这句话不该出现在日志里'), assistantMsg(3, [{ type: 'output_text', value: '新形状里的文字：不应出现' }]), turnEnd(4)])
    await pushPrompts(deps(env, { dsBotId: id }))
    appendBatch(path, [typed(5, '又问一句'), assistantMsg(6, [{ type: 'output_text', value: '又是新形状' }]), turnEnd(7)])
    await pushPrompts(deps(env, { dsBotId: id }))
    const logs = emptyLogs(env).filter(l => l.conversation === id)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ ev: 'prompt-log.reply-empty', reason: 'unknown-blocks', conversation: id })
    expect(levelOf(logs[0]!)).toBe('warn')
    expect(JSON.stringify(logs)).not.toMatch(/不该出现|不应出现|又是新形状|又问一句/)
    // 另一种原因（只调用了工具）是另一条
    appendBatch(path, [typed(8, '第三句'), assistantMsg(9, [{ type: 'tool-call', id: 'c', name: 'Bash', arguments: '{}' }]), toolCall(10, 'Bash'), turnEnd(11)])
    await pushPrompts(deps(env, { dsBotId: id }))
    expect(emptyLogs(env).filter(l => l.conversation === id).map(l => l.reason)).toEqual(['unknown-blocks', 'no-text'])
  })

  it('没开 AI 回复（老母舰 / 成员关了）：不解析回复，也不留这条痕迹', async () => {
    env = await makeEnv()
    const id = `session-empty-${Math.random().toString(36).slice(2)}`
    const path = await start(env, id)
    appendBatch(path, [typed(2, '问'), assistantMsg(3, [{ type: 'output_text', value: 'x' }]), turnEnd(4)])
    await pushPrompts(deps(env, { dsBotId: id, aiReplies: false }))
    expect(emptyLogs(env).filter(l => l.conversation === id)).toEqual([])
  })
})
