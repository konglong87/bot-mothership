import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import type { MothershipClient } from './mothership.ts'
import { formatTools, tidyPrompt, tidyReply } from './prompt-redact.ts'
import type { PluginStore } from './store.ts'
import type { Log } from './types.ts'

/**
 * 会话日志：把成员亲手对自己 bot 打的字、以及 AI 对这些话的最终回复文字（精简版）增量上传到母舰，管理员做周总结、查问题用。
 *
 * 数据来源：DS Bot 的对话记录 <sessions>/<工作区目录>/<bot id>/session.v4.jsonl.zstd（只读这个文件，不碰 session.lock）。
 *   · 文件是很多段 zstd 拼起来的（DS Bot 每次追加一段）；Node 的 zstdDecompressSync 只解第一段，所以先自己切段、逐段解。
 *   · 每行 { type, seq, time(毫秒), data }；只取 type = user/message 且 data.source 是「人在界面里打的」那种。
 *
 * 什么算「人亲手打的」（这是整个功能的隐私边界，对着 ds-bot 0.4.3 的源码和本机真文件核对过）：
 *   source.kind = 'user'，并且 source.rpcId 是界面生成的 UUID。
 *   · 插件自己唤醒 bot（POST /v1/bots/:id/messages，mode=chat；0.4.5 起 ask / handoff 也走它）：ds-bot 用 requestId = `api:<令牌>:<任务号>` 调 sendUser，
 *     记进会话时 kind 同样是 'user'，只是 rpcId 是 `api:…`。所以不能只看 kind；rpcId 必须是 UUID，`api:`（插件自己和别的 API 调用方）一律排除。
 *   · IM 渠道进来的是 `im:…`，也排除（保守：可能是群里别人的话）。ds-bot 自己的记忆审核也是这样分「owner / external」的（rpcId 以 im: 或 api: 开头 = external）。
 *   · kind = bot（别的 bot 转来的 / 母舰唤醒的 relay）、time-context、runtime-context、skill-catalog、ds-bot-memory-*、schedule、user-approval、
 *     user-question-reply 等一律不要；assistant/message、tool/*、step/* 也不要。
 *   · 还带 relay 字段（exchangeId / transferId / idempotencyKey）的也排除，双保险。
 *
 * AI 回复（精简版）：
 *   · 只取 assistant/message 里的 text 块；reasoning（思考）、tool-call（工具参数）、tool/result（工具输出）、系统上下文一律不要。
 *   · 只收「人亲手打字那一轮」的回复。一轮 = 从一条人亲手打的 user/message 开始，到下一条「新输入」之前。
 *     人打字之后 DS Bot 会马上塞进来 runtime-context / time-context / skill-catalog / 记忆注入这几种 user/message，它们是同一轮的一部分
 *     （按字面「下一条任何 user/message」切会把回复整个丢掉，对着本机真文件核对过）；除此之外的 user/message（kind = bot / schedule / user / 没见过的种类……）都是新输入。
 *   · 一轮最多一条记录：这一轮的助手文字按顺序拼起来，本机脱敏后截到 3000 字；再附一行「调用了哪些工具」（只有名字和次数）。
 *     记录的 seq = 开头那条人打的字的 seq（和它配成一对），at = 最后一段助手文字的时间。
 *   · 一轮说完才传：下一条新输入出现，或者 turn/end 之后没有新的文字，或者文件 30 分钟没动静。没说完的时候水位停在这一轮前面（人的话不会重复上传）。
 */

export const SESSION_FILE = 'session.v4.jsonl.zstd'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// ---------------------------------------------------------------- zstd 分段

export interface Frame {
  start: number
  end: number
}

/**
 * 按 zstd 帧格式（RFC 8878）找出每一段的起止字节。只认完整的段：最后一段还没写完就不返回（下次再读）；遇到看不懂的就停在那里。
 * 可跳过帧（0x184D2A5x）直接跳过。
 */
export function splitZstdFrames(buf: Buffer): Frame[] {
  const out: Frame[] = []
  let p = 0
  while (p + 4 <= buf.length) {
    const start = p
    const magic = buf.readUInt32LE(p)
    if ((magic & 0xfffffff0) === 0x184d2a50) {
      if (p + 8 > buf.length) break
      p += 8 + buf.readUInt32LE(p + 4)
      if (p > buf.length) break
      continue
    }
    if (magic !== 0xfd2fb528) break
    p += 4
    if (p >= buf.length) break
    const descriptor = buf[p++]!
    const single = (descriptor >> 5) & 1
    const fcs = descriptor >> 6
    const dict = descriptor & 3
    const checksum = (descriptor >> 2) & 1
    if (!single) p += 1 // Window_Descriptor
    p += [0, 1, 2, 4][dict]!
    p += fcs === 0 ? (single ? 1 : 0) : [0, 2, 4, 8][fcs]!
    let complete = false
    for (;;) {
      if (p + 3 > buf.length) break
      const header = buf[p]! | (buf[p + 1]! << 8) | (buf[p + 2]! << 16)
      const last = header & 1
      const type = (header >> 1) & 3
      const size = header >>> 3
      p += 3 + (type === 1 ? 1 : size) // RLE 块只有 1 个字节的内容
      if (type === 3 || p > buf.length) break
      if (last) {
        complete = true
        break
      }
    }
    if (!complete) break
    if (checksum) p += 4
    if (p > buf.length) break
    out.push({ start, end: p })
  }
  return out
}

// ---------------------------------------------------------------- 取出人打的字

export interface PromptItem {
  seq: number
  /** ISO 时间。 */
  at: string
  /** 已脱敏、已截断。 */
  text: string
}

/** 一轮的 AI 回复（精简版）。seq = 这一轮开头那条人打的字的 seq；text 已脱敏、已截断；tools 形如 `Read×3, Bash×2`。 */
export interface ReplyItem {
  role: 'assistant'
  seq: number
  /** 最后一段助手文字的时间（ISO）。 */
  at: string
  text: string
  tools?: string
  /** 这一轮开头那条人打的字的时间（ISO）：给「成员重新打开开关之前的不传」用，不上传。 */
  turnAt: string
}

/** 人打字之后 DS Bot 自己塞进会话的上下文消息：属于同一轮，不是新输入。 */
// user-approval / user-question-reply：成员在 DS Bot 里点「同意」或回答 AI 的提问，AI 接着说的话还是原来那一轮的（不是新输入；它们自己的文字也不算成员打的字，isTypedByMember 照旧不认）
const CONTEXT_KINDS = new Set(['runtime-context', 'time-context', 'skill-catalog', 'ds-bot-own-memory', 'ds-bot-memory-update', 'ds-bot-memory-recall', 'model-selection', 'user-approval', 'user-question-reply'])
/** 一轮说到一半、文件超过这么久没动静：当作说完了。 */
const STALE_TURN_MS = 30 * 60_000

interface SessionEvent {
  type?: unknown
  seq?: unknown
  time?: unknown
  id?: unknown
  data?: unknown
  surfaceOp?: unknown
}

const dataOf = (event: SessionEvent): { content?: unknown; source?: Record<string, unknown> } | undefined => (event.data && typeof event.data === 'object' ? (event.data as { content?: unknown; source?: Record<string, unknown> }) : undefined)

/** 这条 user/message 是不是成员亲手打的（规则见文件头注释）。 */
export function isTypedByMember(source: Record<string, unknown> | undefined): boolean {
  if (!source || source.kind !== 'user') return false
  if (typeof source.rpcId !== 'string' || !UUID.test(source.rpcId)) return false
  return source.exchangeId === undefined && source.transferId === undefined && source.idempotencyKey === undefined
}

const nameOf = (item: Record<string, unknown>): string | undefined => {
  const att = item.attachment as Record<string, unknown> | undefined
  const file = item.file as Record<string, unknown> | undefined
  for (const v of [item.name, att?.name, file?.name, item.fileName]) if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 80)
  return undefined
}

/** 助手消息的文字：只取 text 块（思考、工具调用不要）。 */
export function replyTextOf(event: SessionEvent): string {
  const content = (event.data as { message?: { content?: unknown } } | undefined)?.message?.content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    const b = block as { type?: unknown; text?: unknown } | null
    if (b && b.type === 'text' && typeof b.text === 'string' && b.text.trim()) parts.push(b.text.trim())
  }
  return parts.join('\n\n')
}

/** 一条消息的 content（块列表）→ 文字：文字照取；图片只写「[图片]」；别的附件写「[附件：文件名]」（没有文件名就「[附件]」）。 */
export function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const raw of content) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    if (item.type === 'text') {
      if (typeof item.text === 'string') parts.push(item.text)
    } else if (item.type === 'image') parts.push('[图片]')
    else {
      const name = nameOf(item)
      parts.push(name ? `[附件：${name}]` : '[附件]')
    }
  }
  return parts.join('\n')
}

/** 从一行事件里取出成员打的字；不是就 undefined。 */
export function promptOf(event: SessionEvent): PromptItem | undefined {
  if (event.type !== 'user/message' || typeof event.seq !== 'number' || typeof event.time !== 'number') return undefined
  const data = dataOf(event)
  if (!isTypedByMember(data?.source)) return undefined
  const text = tidyPrompt(textOfContent(data?.content))
  const at = new Date(event.time)
  return text && !Number.isNaN(at.getTime()) ? { seq: event.seq, at: at.toISOString(), text } : undefined
}

// ---------------------------------------------------------------- 读文件（增量）

/** 读到哪了：对话编号、已处理的最大 seq、已处理到的字节（完整段的末尾）、文件的 mtime 和大小（没变就不读）。 */
export interface PromptCursor {
  conversation: string
  seq: number
  offset: number
  mtimeMs: number
  size: number
  /** 已经交出去的人的话里最大的 seq：水位停在没说完的一轮前面时，靠它不重复交人的话。 */
  sentUserSeq?: number
}

export interface ScanOptions {
  /** 最后一轮还没说完时，水位停在它前面（下次连回复一起读）。不传 = 没说完的这一轮的回复直接不要。 */
  holdOpen?: boolean
  /** 当前时间（毫秒），测试用。 */
  nowMs?: number
}

export interface ScanResult {
  cursor: PromptCursor
  items: PromptItem[]
  /** 已经说完的轮次的 AI 回复。 */
  replies: ReplyItem[]
  /** 文件换了（对话编号变了、或变短 / seq 倒退）：从头读了。 */
  reset: boolean
  /** 有一段解不开：停在它前面，下次再试。 */
  corrupt: boolean
  /** 这次读到的、看到了助手消息却一个字都没取到的轮次，按原因去重（DS Bot 改了事件形状的典型症状）：bad-content = content 不是数组；unknown-blocks = 内容块里没有认识的类型；no-text = 认识的块里没有文字（比如只调用了工具）。 */
  emptyReasons: EmptyReason[]
}

export type EmptyReason = 'bad-content' | 'unknown-blocks' | 'no-text'
const KNOWN_BLOCKS = new Set(['text', 'tool-call', 'reasoning'])

/** 一条助手消息的内容形状：content 不是数组 / 没有一个认识的块类型 / 正常。 */
function shapeOf(event: SessionEvent): 'bad-content' | 'unknown-blocks' | 'known' {
  const content = (event.data as { message?: { content?: unknown } } | undefined)?.message?.content
  if (!Array.isArray(content)) return 'bad-content'
  return content.some(b => b && typeof b === 'object' && KNOWN_BLOCKS.has((b as { type?: unknown }).type as string)) ? 'known' : 'unknown-blocks'
}

/**
 * 读会话文件里自 prev 之后新增的、成员打的字。文件不存在 = undefined；mtime 和大小都没变 = 'unchanged'（不读）。
 * prev 没有（第一次）时从头读，items 是全部历史——调用方决定要不要（插件第一次只记水位、不传历史）。
 */
export function scanSession(file: string, prev: PromptCursor | undefined, opts: ScanOptions = {}): ScanResult | 'unchanged' | undefined {
  let st
  try {
    st = statSync(file)
  } catch {
    return undefined
  }
  if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) return 'unchanged'
  const buf = readFileSync(file)
  const frames = splitZstdFrames(buf)
  if (frames.length === 0) return undefined
  const decode = (f: Frame): string => zstdDecompressSync(buf.subarray(f.start, f.end)).toString('utf8')
  let conversation = ''
  try {
    const head = decode(frames[0]!).split('\n', 1)[0] ?? ''
    const parsed = JSON.parse(head) as SessionEvent
    if (parsed.type === 'session' && typeof parsed.id === 'string') conversation = parsed.id
  } catch {
    // 头一段读不出来：当作没有
  }
  if (!conversation) return undefined
  const same = prev !== undefined && prev.conversation === conversation && prev.offset <= buf.length
  const from = same ? prev.offset : 0
  const after = same ? prev.seq : -1
  const items: PromptItem[] = []
  const replies: ReplyItem[] = []
  const sentBefore = same ? (prev.sentUserSeq ?? -1) : -1
  let sentMax = sentBefore
  let maxSeq = after
  let offset = from
  let corrupt = false
  // 当前这一轮（人亲手打的那种）；别的轮次 open = undefined，里面的助手文字一概不收
  interface Turn {
    seq: number
    atMs: number
    frameStart: number
    texts: string[]
    tools: string[]
    lastTextMs: number
    ended: boolean
    /** 这一轮里看到几条助手消息、各是什么形状（取不到文字时说明原因用）。 */
    shapes: Array<'bad-content' | 'unknown-blocks' | 'known'>
  }
  let open: Turn | undefined
  const emptyReasons = new Set<EmptyReason>()
  const finish = (t: Turn) => {
    const joined = t.texts.join('\n\n')
    if (!joined.trim()) {
      if (t.shapes.length > 0) emptyReasons.add(t.shapes.includes('bad-content') ? 'bad-content' : t.shapes.every(x => x === 'unknown-blocks') ? 'unknown-blocks' : 'no-text')
      return
    }
    const text = tidyReply(joined)
    if (!text) return
    const tools = formatTools(t.tools)
    replies.push({ role: 'assistant', seq: t.seq, at: new Date(t.lastTextMs).toISOString(), text, ...(tools ? { tools } : {}), turnAt: new Date(t.atMs).toISOString() })
  }
  for (const f of frames) {
    if (f.start < from) continue
    let text: string
    try {
      text = decode(f)
    } catch {
      corrupt = true
      break
    }
    for (const line of text.split('\n')) {
      if (!line) continue
      let ev: SessionEvent
      try {
        ev = JSON.parse(line) as SessionEvent
      } catch {
        continue
      }
      if (typeof ev.seq !== 'number' || ev.seq <= after) continue
      if (ev.seq > maxSeq) maxSeq = ev.seq
      if (ev.type === 'user/message') {
        const kind = dataOf(ev)?.source?.kind
        if (open && typeof kind === 'string' && CONTEXT_KINDS.has(kind)) continue // 同一轮里的上下文注入
        if (open) {
          finish(open)
          open = undefined
        }
        const item = promptOf(ev)
        if (!item) continue
        if (item.seq > sentMax) sentMax = item.seq
        if (item.seq > sentBefore) items.push(item)
        open = { seq: item.seq, atMs: Date.parse(item.at), frameStart: f.start, texts: [], tools: [], lastTextMs: Date.parse(item.at), ended: false, shapes: [] }
      } else if (!open) {
        continue
      } else if (ev.type === 'assistant/message') {
        if (ev.surfaceOp !== 'append') continue
        open.shapes.push(shapeOf(ev))
        const t = replyTextOf(ev)
        if (!t) continue
        open.texts.push(t)
        if (typeof ev.time === 'number') open.lastTextMs = ev.time
        open.ended = false
      } else if (ev.type === 'tool/call') {
        const name = (ev.data as { name?: unknown } | undefined)?.name
        if (typeof name === 'string') open.tools.push(name)
      } else if (ev.type === 'turn/start') {
        open.ended = false
      } else if (ev.type === 'turn/end') {
        open.ended = true
      }
    }
    offset = f.end
  }
  let heldSeq: number | undefined
  if (open) {
    const stale = (opts.nowMs ?? Date.now()) - st.mtimeMs > STALE_TURN_MS
    if (open.ended || stale) finish(open)
    else if (opts.holdOpen) {
      // 还没说完：水位停在这一轮开头那一段前面，下次连回复一起读
      offset = open.frameStart
      heldSeq = open.seq - 1
    }
  }
  const reset = prev !== undefined && !same
  return { cursor: { conversation, seq: heldSeq ?? maxSeq, offset, mtimeMs: st.mtimeMs, size: st.size, ...(sentMax >= 0 ? { sentUserSeq: sentMax } : {}) }, items, replies, reset, corrupt, emptyReasons: [...emptyReasons] }
}

/** 找 bot 的会话文件：<sessions>/<工作区>/<bot id>/session.v4.jsonl.zstd，多个工作区里都有就取最新的。bot id 只认 [A-Za-z0-9._-]（来自 DS Bot 的接口，防路径穿越）。 */
export function findSessionFile(sessionsDir: string, botId: string): string | undefined {
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(botId) || botId === '.' || botId === '..') return undefined
  let best: { file: string; at: number } | undefined
  let workspaces: string[]
  try {
    workspaces = readdirSync(sessionsDir)
  } catch {
    return undefined
  }
  for (const ws of workspaces) {
    const file = join(sessionsDir, ws, botId, SESSION_FILE)
    if (!existsSync(file)) continue
    const at = statSync(file).mtimeMs
    if (!best || at > best.at) best = { file, at }
  }
  return best?.file
}

// ---------------------------------------------------------------- 推送

export interface PromptPushDeps {
  store: PluginStore
  /** 状态文件的键（本机 bot 的配置名）。 */
  stateKey: string
  /** DS Bot 内部 bot id（也是会话目录名）。 */
  dsBotId: string
  sessionsDir: string
  mothership: MothershipClient
  getToken: () => string
  instance: string
  /** upload = 正常上传；skip = 只把水位推到末尾、什么都不传（成员关了开关 / 团队总开关关着：关着期间打的字，打开后也不补传）。 */
  mode: 'upload' | 'skip'
  /** 只传这个时刻（毫秒）之后打的字：成员重新打开开关的时刻，之前打的不传。 */
  since?: number
  log?: Log
  /** 每批最多几条（母舰上限 200）。 */
  batch?: number
  /** 同时上传 AI 的回复（精简版）：母舰说它支持、且团队开着「保存 AI 回复」才传 true；老母舰传了会把回复当成人的话存，所以默认不传。 */
  aiReplies?: boolean
  /** 当前时间（毫秒），测试用。 */
  nowMs?: number
}

/** 上传的一条：role = user（人的话）或 assistant（AI 的回复，带工具名行）。 */
export interface UploadItem {
  seq: number
  at: string
  text: string
  role: 'user' | 'assistant'
  tools?: string
}

export interface PromptPushResult {
  read: number
  uploaded: number
  accepted: number
  duplicates: number
  skipped: number
  /** 第一次：只记了水位，历史不传。 */
  baseline?: boolean
  noFile?: boolean
  unchanged?: boolean
}

/** 已经记过 reply-empty 的（会话 | 原因）：每个进程里同一个会话同一种原因只记一次。 */
const EMPTY_LOGGED = new Set<string>()

export async function pushPrompts(d: PromptPushDeps): Promise<PromptPushResult> {
  const log = d.log ?? (() => {})
  const result: PromptPushResult = { read: 0, uploaded: 0, accepted: 0, duplicates: 0, skipped: 0 }
  const file = findSessionFile(d.sessionsDir, d.dsBotId)
  if (!file) return { ...result, noFile: true }
  const prev = d.store.loadPromptCursor(d.stateKey)
  const replyOn = d.mode === 'upload' && d.aiReplies === true
  const scan = scanSession(file, prev, { holdOpen: replyOn && prev !== undefined, ...(d.nowMs !== undefined ? { nowMs: d.nowMs } : {}) })
  if (scan === undefined) return { ...result, noFile: true }
  if (scan === 'unchanged') return { ...result, unchanged: true }
  if (scan.reset) log({ ev: 'prompt-log.reset', why: '会话文件换了（对话编号变了或文件变短）：从头读，母舰按（bot、对话、seq）去重' })
  if (replyOn && prev) {
    // 看到了助手消息却一个字都没取到：DS Bot 将来改了事件形状的典型症状。同一个会话同一种原因只记一次，不带内容（带 ok:false，诊断里算 warn）
    for (const reason of scan.emptyReasons) {
      const key = `${scan.cursor.conversation}|${reason}`
      if (EMPTY_LOGGED.has(key)) continue
      EMPTY_LOGGED.add(key)
      log({ ev: 'prompt-log.reply-empty', ok: false, reason, conversation: scan.cursor.conversation, hint: '看到了助手消息，但这一轮一个字都没取到：DS Bot 的事件形状可能变了（只认 assistant/message 里 type=text 的块）' })
    }
  }
  if (scan.corrupt) log({ ev: 'prompt-log.corrupt', hint: '会话文件里有一段解不开，先读到它前面；之后再试' })
  result.read = scan.items.length
  if (!prev) {
    // 第一次：只记水位。功能上线之前打的字不传（成员当时不知道会被记录）
    d.store.savePromptCursor(d.stateKey, scan.cursor)
    log({ ev: 'prompt-log.baseline', conversation: scan.cursor.conversation, seq: scan.cursor.seq, history: scan.items.length })
    return { ...result, baseline: true, skipped: scan.items.length }
  }
  const since = d.since ?? 0
  const people = d.mode === 'upload' ? scan.items.filter(i => Date.parse(i.at) >= since) : []
  const answers = replyOn ? scan.replies.filter(r => Date.parse(r.turnAt) >= since) : []
  result.skipped = scan.items.length - people.length
  // 人的话在前、回复在后（同一轮的 seq 相同，母舰按角色区分）；按时间排好，一批里的顺序就是对话的顺序
  const wanted: UploadItem[] = [...people.map(i => ({ seq: i.seq, at: i.at, text: i.text, role: 'user' as const })), ...answers.map(r => ({ seq: r.seq, at: r.at, text: r.text, role: 'assistant' as const, ...(r.tools ? { tools: r.tools } : {}) }))].sort((a, b) => a.at.localeCompare(b.at) || (a.role === b.role ? 0 : a.role === 'user' ? -1 : 1))
  const size = d.batch ?? 100
  for (let i = 0; i < wanted.length; i += size) {
    const chunk = wanted.slice(i, i + size)
    const body = await d.mothership.promptsPush(d.getToken(), d.instance, scan.cursor.conversation, chunk) // 失败直接抛：水位没动，下次重传（母舰去重）
    result.uploaded += chunk.length
    result.accepted += body.accepted
    result.duplicates += body.duplicates
  }
  d.store.savePromptCursor(d.stateKey, scan.cursor)
  if (result.uploaded > 0 || result.skipped > 0) log({ ev: d.mode === 'upload' ? 'prompt-log.pushed' : 'prompt-log.skipped', uploaded: result.uploaded, accepted: result.accepted, duplicates: result.duplicates, skipped: result.skipped })
  return result
}
