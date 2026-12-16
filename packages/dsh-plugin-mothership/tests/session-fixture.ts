import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'

/**
 * DS Bot 会话文件的假样本：<sessionsDir>/<工作区目录>/<bot id>/session.v4.jsonl.zstd。
 * 格式和真文件一致（对着本机真文件核对过）：每次追加是独立的一段 zstd，整个文件是很多段拼起来的（Node 的 zstdDecompressSync 只解第一段）；
 * 每行 { type, seq, time(毫秒), data }；开头一行 { type: 'session', id, createdAt, ... }。
 * 样本里的文字都是编出来的；source 的形状取自真文件里的样子（见 README「会话日志」）。
 */

export const WORKSPACE = '--home-example-.dsh-bot-workspace--'
export const UUID_A = '3607bdef-5381-4a8c-9d44-0b8a5e1c2f10'

export interface Ev {
  type: string
  seq?: number
  time?: number
  data?: unknown
  [k: string]: unknown
}

/** 人在 DS Bot 界面里打的字（source.kind = user，rpcId 是界面生成的 UUID）。 */
export const typed = (seq: number, text: string, time = 1_796_035_459_891, extra: unknown[] = []): Ev => ({
  type: 'user/message',
  seq,
  time,
  data: { content: [{ type: 'text', text }, ...extra], source: { kind: 'user', rpcId: `${seq.toString(16).padStart(8, '0')}-5381-4a8c-9d44-0b8a5e1c2f10`, clientTimeZone: 'Asia/Shanghai' }, role: 'user', id: `m-${seq}` },
  surfaceOp: 'append'
})

/** 非人打的字：任意 source。 */
export const injected = (seq: number, source: Record<string, unknown>, text = '系统注入的内容', time = 1_796_035_459_000): Ev => ({
  type: 'user/message',
  seq,
  time,
  data: { content: [{ type: 'text', text }], source, role: 'user', id: `m-${seq}` },
  surfaceOp: 'append'
})

/**
 * 经 DS Bot 本机 API 发进去的消息（插件的唤醒就是这样）：ds-bot 用 requestId = `api:<令牌>:<任务号>` 调 sendUser，
 * 记进会话时 source.kind 同样是 'user'，rpcId 是 `api:…`（对着 ds-bot 0.4.3 源码 api/runs.js startBotRun 核对过）。
 */
export const apiSent = (seq: number, text: string, runId = 'run_1', time = 1_796_035_460_000): Ev => ({
  type: 'user/message',
  seq,
  time,
  data: { content: [{ type: 'text', text }], source: { kind: 'user', rpcId: `api:key_fake:${runId}` }, role: 'user', id: `m-${seq}` },
  surfaceOp: 'append'
})

export const other = (type: string, seq: number, data: unknown = {}): Ev => ({ type, seq, time: 1_796_035_459_500, data })

/** DS Bot 在人打字之后塞进会话的上下文消息（kind = runtime-context / time-context / skill-catalog 等）：不是新的一轮，回复照样算那一轮的。 */
export const ctxMsg = (seq: number, kind = 'runtime-context'): Ev => ({ type: 'user/message', seq, time: 1_796_035_459_900, data: { content: [{ type: 'text', text: '系统上下文：不应出现在任何上传里' }], source: { kind, form: 'x', sections: [] }, role: 'user', id: `m-${seq}` }, surfaceOp: 'append' })

/** 别的 bot 转来的 / 母舰唤醒的（kind = bot，带 relay 字段）。 */
export const relayMsg = (seq: number, text = '母舰唤醒的内容', time = 1_796_035_459_950): Ev => injected(seq, { kind: 'bot', form: 'relay', role: 'kickoff', exchangeId: 'x', transferId: 'y', senderName: '别的 bot' }, text, time)

/** 助手一条消息：blocks 是内容块（text / reasoning / tool-call）。surfaceOp 默认 append。 */
export const assistantMsg = (seq: number, blocks: unknown[], time = 1_796_035_461_000, surfaceOp: unknown = 'append'): Ev => ({
  type: 'assistant/message',
  seq,
  time,
  data: { turn: 1, step: 1, message: { role: 'assistant', content: blocks, source: { kind: 'model', provider: 'p', model: 'm' }, id: `a-${seq}` }, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } },
  surfaceOp
})
export const say = (seq: number, text: string, time = 1_796_035_461_000): Ev => assistantMsg(seq, [{ type: 'text', text }], time)
export const toolCall = (seq: number, name: string, args = '{"secret":"工具参数里的内容"}'): Ev => ({ type: 'tool/call', seq, time: 1_796_035_461_100, data: { turn: 1, step: 1, callId: `c-${seq}`, name, arguments: args } })
export const toolResult = (seq: number, text = '工具输出里的内容'): Ev => ({ type: 'tool/result', seq, time: 1_796_035_461_200, data: { turn: 1, step: 1, message: { role: 'tool', source: { kind: 'tool', callId: `c-${seq}` }, toolCallId: `c-${seq}`, content: [{ type: 'text', text }], isError: false, id: `r-${seq}` } }, surfaceOp: 'append' })
export const turnEnd = (seq: number, time = 1_796_035_462_000): Ev => ({ type: 'turn/end', seq, time, data: { turn: 1, reason: { kind: 'done' } } })

export const header = (id: string, createdAt = 1_796_035_377_796): Ev => ({ type: 'session', version: 4, id, createdAt, cwd: '/home/example/.dsh/bot/workspace', isSeeded: false, delegationDepth: 0, agentPreset: 'standard' })

/** 把一批事件压成一段 zstd（以换行结尾，和真文件每段都以换行结尾一致）。 */
export const frame = (events: Ev[]): Buffer => zstdCompressSync(Buffer.from(`${events.map(e => JSON.stringify(e)).join('\n')}\n`))

export function sessionPath(sessionsDir: string, botId: string, workspace = WORKSPACE): string {
  return join(sessionsDir, workspace, botId, 'session.v4.jsonl.zstd')
}

/** 新建会话文件：每批事件是一段 zstd（多段拼接）。 */
export function writeSession(sessionsDir: string, botId: string, batches: Ev[][], workspace = WORKSPACE): string {
  const path = sessionPath(sessionsDir, botId, workspace)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, Buffer.concat(batches.map(frame)))
  writeFileSync(join(path, '..', 'session.lock'), '')
  return path
}

/** 追加一段（DS Bot 就是这样写的）。 */
export function appendBatch(path: string, events: Ev[]): void {
  appendFileSync(path, frame(events))
}
