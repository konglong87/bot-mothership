import { randomBytes } from 'node:crypto'
import { canRead } from './collab/collab.ts'
import type { Collab } from './collab/collab.ts'
import type { Mailbox } from './mailbox.ts'
import { CollabError, formatRef } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { BotRow } from './model.ts'
import { columnOf, registerPanelAction, relatedTo } from './panel.ts'
import type { PanelActionContext, PanelActionResult, PanelOption, PanelOptionsContext } from './panel.ts'

/**
 * 右侧栏的两个派活按钮（1.0 L3）。被 import 时就在 panel.ts 里登记好（模块级）：
 *   handoff.assign   成员视图每个条目上的「交给他」：开一个工作项（或用已有的）、把要做的事放进一份 doc、给他开一个即时交接，效果等同 handoff_create。
 *   task.new         任务视图顶部的「新建任务」：选了 bot = 建工作项 + doc + 每个 bot 一个交接；没选 = 交给总管（setLeadTaskCreator 装上的钩子，没装就 no_lead）。
 * 另有 message.send（1.1）：成员卡片上的「发消息」，见文件末尾。
 * 两个动作 external 都不能用；都写审计（谁、交给谁、哪个工作项和交接），审计里不放正文。
 *
 * 动作要碰协作层（产物和交接），panel.ts 的依赖里没有它，所以集成时要调一次 configurePanelActions({ collab })。
 */

export interface PanelActionsWiring {
  collab: Collab
  /** 「发消息」走它的 ask / notify；不给 = message.send 返回 not_ready。 */
  mailbox?: Mailbox
  /** 派活前刷新「角色名单」（server 的 refreshRoles），新注册的 bot 才带得上角色；不给就不刷。 */
  refreshRoles?: () => Promise<void>
  now?: () => Date
}
let wiring: PanelActionsWiring | undefined

/** 装上协作层（server 启动时调一次）；传 undefined 取消（测试用）。 */
export function configurePanelActions(w: PanelActionsWiring | undefined): void {
  wiring = w
}

export interface LeadTaskInput {
  title: string
  text: string
  link?: string
  /** 谁点的按钮。 */
  bot: BotRow
  actor: Ctx
}
export type LeadTaskResult = { ok: true; message?: string; data?: unknown } | { ok: false; code: string; message: string }
export type LeadTaskCreator = (input: LeadTaskInput) => Promise<LeadTaskResult> | LeadTaskResult

let leadCreator: LeadTaskCreator | undefined

/** 装上「交给总管」的钩子（L4 的 createTaskForLead 接在这里）；传 undefined 取消。没装时 task.new 不选人返回 no_lead。 */
export function setLeadTaskCreator(fn: LeadTaskCreator | undefined): void {
  leadCreator = fn
}

// ---------- 小工具 ----------

/** 派活动作建的工作项都放在这个项目下。 */
export const PANEL_PROJECT = 'tasks'
const MAX_TITLE = 100
const MAX_TEXT = 20_000
const MAX_LINK = 500
const MAX_BOTS = 10
const BUMP = ['tasks', 'members']

const fail = (code: string, message: string): PanelActionResult => ({ ok: false, code, message })
const chars = (s: string) => [...s].length

/** 母舰没接线：不崩，告诉用户。 */
const NOT_READY = fail('not_ready', '派活功能还没接上协作层，请联系管理员')

/** 换行、控制字符、方向控制符、零宽字符（Cc / Cf 和行分隔符）。 */
const CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]+/gu
/** 标题写进 doc 的第一行：控制字符换成空格、合并空白，只占一行。 */
const oneLine = (s: string): string => s.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()
/** 链接：去掉控制字符和空白，只认 http(s)；合法就返回规范化后的地址，不合法返回 undefined。 */
function cleanLink(raw: string): string | undefined {
  const t = raw.replace(CONTROL, '').trim()
  if (t === '' || chars(t) > MAX_LINK) return undefined
  try {
    const u = new URL(t)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : undefined
  } catch {
    return undefined
  }
}

/** 记一条审计（只放编号和计数，不放正文）；被拒的加 .denied 和原因码。 */
async function audit(ctx: PanelActionContext, kind: string, data: Record<string, unknown>): Promise<void> {
  await ctx.deps.audit.append(kind, ctx.actor, data)
}

/** 新工作项编号：TK-日期-4 位随机，撞了就重抽。 */
async function newWorkItem(w: PanelActionsWiring): Promise<string> {
  const day = (w.now ?? (() => new Date()))().toISOString().slice(2, 10).replace(/-/g, '')
  for (let i = 0; i < 8; i++) {
    const id = `TK-${day}-${randomBytes(2).toString('hex')}`
    if (!(await w.collab.store.findProject(id))) return id
  }
  throw new CollabError('INTERNAL', '生成不出没用过的工作项编号，请重试')
}

/** 目标 bot 的检查：不能是自己、按 id 在名录里取得到（沿用可见范围）、不是 external（external 没有交接的收发工具，派过去只会干等）。通过返回 undefined。 */
async function checkTarget(ctx: PanelActionContext, id: string): Promise<PanelActionResult | undefined> {
  if (id === ctx.bot.id) return fail('self_assign', '不能交给自己')
  const entry = await ctx.deps.directory.get(ctx.bot, id)
  if (!entry) return fail('unknown_bot', `找不到 ${id}（或你看不到他）`)
  if (entry.trust === 'external') return fail('external_target', `${entry.displayName} 是外部接入的 bot，不能接交接`)
  return undefined
}

/** 往工作项下放一份 doc，返回引用。 */
async function putDoc(w: PanelActionsWiring, ctx: PanelActionContext, project: string, workItem: string, content: string, summary?: string): Promise<string> {
  const m = await w.collab.store.put(ctx.actor, { project, workItem, type: 'doc', content, ...(summary ? { summary } : {}) })
  return formatRef(m.workItem, m.type, m.version)
}

// ---------- handoff.assign ----------

/** 工作项里这个 bot **读得到**的最早一份带摘要的文件的摘要（走协作层的 canRead：别人的草稿不算）；没有就 undefined。 */
export async function readableSummary(collab: Collab, botId: string, workItem: string): Promise<string | undefined> {
  const ctx: Ctx = { actor: { kind: 'bot', id: botId } }
  for (const m of await collab.store.list({ workItem })) if (m.summary && (await canRead(collab, ctx, m))) return m.summary
  return undefined
}

/** 「交给他」的关联任务下拉：和我或对方有关、还没结束的工作项，最近更新的在前，每条「编号 · 标题」。 */
async function workItemOptions({ bot, item, deps }: PanelOptionsContext): Promise<PanelOption[]> {
  const ongoing = new Set(['todo', 'doing', 'waiting'])
  const cards = (await deps.boardCards()).filter(c => ongoing.has(columnOf(c) ?? '') && (relatedTo(c, bot.id) || (item !== undefined && relatedTo(c, item))))
  cards.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.workItem.localeCompare(b.workItem))
  const out: PanelOption[] = []
  for (const c of cards.slice(0, 20)) {
    let title = oneLine(c.title)
    // 面板建的任务，看板上标题就是编号（标题只写在文件摘要里）：用最早一份带摘要的文件的摘要
    if ((!title || title === c.workItem) && wiring) {
      const summary = await readableSummary(wiring.collab, bot.id, c.workItem)
      if (summary) title = oneLine(summary).slice(0, 60)
    }
    out.push({ value: c.workItem, label: title && title !== c.workItem ? `${c.workItem} · ${title}` : c.workItem })
  }
  return out
}

registerPanelAction(
  'handoff.assign',
  async ctx => {
    const target = ctx.item
    const deny = async (code: string, message: string): Promise<PanelActionResult> => {
      await audit(ctx, 'panel.handoff.assign.denied', { target: target ?? null, code })
      return fail(code, message)
    }
    if (ctx.bot.trust === 'external') throw new CollabError('FORBIDDEN', '这个身份不能派活')
    const w = wiring
    if (!w) return NOT_READY
    if (ctx.view !== 'members') return deny('bad_input', '这个动作只能从成员视图来')
    if (!target) return deny('bad_input', '要指定交给谁（点成员条目上的按钮）')
    const text = ctx.input.text
    if (typeof text !== 'string' || text.trim() === '' || chars(text) > MAX_TEXT) return deny('bad_input', `要写清楚做什么（1～${MAX_TEXT} 字）`)
    const given = ctx.input.workItem
    if (given !== undefined && given !== '' && (typeof given !== 'string' || chars(given) > 120)) return deny('bad_input', 'workItem 应为工作项编号')
    const refused = await checkTarget(ctx, target)
    if (refused && !refused.ok) return deny(refused.code, refused.message)

    try {
      await w.refreshRoles?.()
      const workItem = typeof given === 'string' && given !== '' ? given : await newWorkItem(w)
      const project = typeof given === 'string' && given !== '' ? await w.collab.store.requireProject(workItem) : PANEL_PROJECT
      const ref = await putDoc(w, ctx, project, workItem, text)
      const h = await w.collab.handoffs.create(ctx.actor, { workItem, project, trigger: 'instant', to: { kind: 'bot', id: target }, artifactRefs: [ref] })
      await audit(ctx, 'panel.handoff.assign', { target, workItem, handoffId: h.id, ref })
      return { ok: true, message: '已交给他', data: { workItem, handoffId: h.id, ref }, bump: BUMP }
    } catch (error) {
      await audit(ctx, 'panel.handoff.assign.denied', { target, code: error instanceof CollabError ? error.code : 'error' })
      throw error
    }
  },
  {
    view: 'members',
    label: '交给他',
    form: {
      fields: [
        { id: 'text', label: '要做什么', type: 'textarea', required: true, placeholder: '写清楚要他做什么、做到什么程度……' },
        { id: 'workItem', label: '关联的任务（可不选，不选就新建一个）', type: 'combo', placeholder: '输入编号，或从下拉里选' }
      ]
    },
    options: { workItem: workItemOptions },
    when: (item, { bot }) => item.id !== bot.id
  }
)

// ---------- task.new ----------

registerPanelAction(
  'task.new',
  async ctx => {
    const deny = async (code: string, message: string): Promise<PanelActionResult> => {
      await audit(ctx, 'panel.task.new.denied', { code })
      return fail(code, message)
    }
    if (ctx.bot.trust === 'external') throw new CollabError('FORBIDDEN', '这个身份不能新建任务')
    const w = wiring
    if (!w) return NOT_READY
    if (ctx.view !== 'tasks') return deny('bad_input', '这个动作只能从任务视图来')
    const { title, text, link, bots } = ctx.input
    const cleanTitle = typeof title === 'string' ? oneLine(title) : ''
    if (cleanTitle === '' || chars(cleanTitle) > MAX_TITLE) return deny('bad_input', `标题要写（1～${MAX_TITLE} 字）`)
    if (text !== undefined && (typeof text !== 'string' || chars(text) > MAX_TEXT)) return deny('bad_input', `说明最多 ${MAX_TEXT} 字`)
    let href: string | undefined
    if (link !== undefined && link !== '') {
      href = typeof link === 'string' ? cleanLink(link) : undefined
      if (!href) return deny('bad_input', '链接要是 http 或 https 地址')
    }
    if (bots !== undefined && (!Array.isArray(bots) || bots.length > MAX_BOTS || bots.some(b => typeof b !== 'string' || b === ''))) return deny('bad_input', `bots 应为 bot 编号数组（最多 ${MAX_BOTS} 个）`)
    const cleanText = typeof text === 'string' ? text.trim() : ''
    const chosen = [...new Set((bots as string[] | undefined) ?? [])]

    // 不选人：交给总管
    if (chosen.length === 0) {
      if (!leadCreator) return deny('no_lead', '还没有总管 bot')
      const r = await leadCreator({ title: cleanTitle, text: cleanText, ...(href ? { link: href } : {}), bot: ctx.bot, actor: ctx.actor })
      if (!r.ok) return deny(r.code, r.message)
      await audit(ctx, 'panel.task.new', { lead: true, bots: [], workItem: null, handoffs: [], result: 'ok' })
      return { ok: true, message: r.message ?? '已交给总管', ...(r.data !== undefined ? { data: r.data } : {}), bump: BUMP }
    }

    // 选了人：把所有人都验完（存在、看得到、不是自己、不是 external），一个都没问题才动手，不留孤儿
    for (const id of chosen) {
      const refused = await checkTarget(ctx, id)
      if (refused && !refused.ok) return deny(refused.code, refused.message)
    }
    let workItem: string | undefined
    const handoffs: string[] = []
    const failed: Array<{ bot: string; code: string }> = []
    let crashed = false
    try {
      await w.refreshRoles?.()
      workItem = await newWorkItem(w)
      const content = [`# ${cleanTitle}`, cleanText, href ? `链接：${href}` : ''].filter(Boolean).join('\n\n')
      const ref = await putDoc(w, ctx, PANEL_PROJECT, workItem, content, cleanTitle)
      let firstError: unknown
      for (const id of chosen) {
        try {
          handoffs.push((await w.collab.handoffs.create(ctx.actor, { workItem, project: PANEL_PROJECT, trigger: 'instant', to: { kind: 'bot', id }, artifactRefs: [ref] })).id)
        } catch (error) {
          if (!(error instanceof CollabError)) throw error
          firstError ??= error
          failed.push({ bot: id, code: error.code })
        }
      }
      if (handoffs.length === 0) throw firstError
      return { ok: true, message: failed.length ? `已建任务，开了 ${handoffs.length} 个交接，${failed.length} 个没开成（${failed.map(f => f.bot).join('、')}）` : '已建任务并交给他们', data: { workItem, ref, handoffs, ...(failed.length ? { failed } : {}) }, bump: BUMP }
    } catch (error) {
      if (error instanceof CollabError) await audit(ctx, 'panel.task.new.denied', { code: error.code })
      else crashed = true
      throw error
    } finally {
      // 建出了工作项就一定留一条审计：ok = 全开成；partial = 开了一部分；error = 一个都没开成
      if (workItem) await audit(ctx, 'panel.task.new', { lead: false, bots: chosen, workItem, handoffs, ...(failed.length ? { failed } : {}), result: handoffs.length === 0 ? 'error' : failed.length || crashed ? 'partial' : 'ok' })
    }
  },
  {
    view: 'tasks',
    level: 'view',
    label: '新建任务',
    form: {
      fields: [
        { id: 'title', label: '标题', type: 'text', required: true, placeholder: '一句话说清楚要做什么' },
        { id: 'text', label: '说明', type: 'textarea', placeholder: '补充说明（可不写）' },
        { id: 'link', label: '链接', type: 'url', placeholder: 'https://……（可不填）' },
        { id: 'bots', label: '谁来做（不选 = 交给总管）', type: 'bots' }
      ]
    }
  }
)

// ---------- message.send ----------

/** 勾选框的值：新插件传布尔；老插件不认识 checkbox，会把它当文本框，传来字符串 "true" 也算勾了。 */
const truthy = (v: unknown): boolean => v === true || v === 'true'

registerPanelAction(
  'message.send',
  async ctx => {
    const w = wiring
    if (!w?.mailbox) return NOT_READY
    if (ctx.view !== 'members') return fail('bad_input', '这个动作只能从成员视图来')
    // 目标认点的那张卡片（item）；没有 item 才看 input.botId
    const target = ctx.item ?? (typeof ctx.input.botId === 'string' ? ctx.input.botId : undefined)
    if (!target) return fail('bad_input', '要指定发给谁（点成员卡片上的按钮）')
    const text = ctx.input.text
    if (typeof text !== 'string' || text.trim() === '') return fail('bad_input', '要写消息内容')
    if (target === ctx.bot.id) return fail('self_send', '不能给自己发消息')
    if (!(await ctx.deps.directory.get(ctx.bot, target))) return fail('unknown_bot', `找不到 ${target}（或你看不到他）`)
    const needReply = truthy(ctx.input.needReply)
    // 长度上限、勿扰 / 屏蔽 / 白名单、限流、熔断都由邮箱把关（和 ask / notify 一样）；被拒就把它的话原样抛回去
    const e = await w.mailbox.send({ kind: 'bot', id: ctx.bot.id }, { kind: needReply ? 'ask' : 'notify', to: target, body: text }, ctx.actor)
    await audit(ctx, 'panel.message.send', { target, needReply, messageId: e.id })
    return { ok: true, message: needReply ? '已发给他，等他回复' : '已发给他', data: { id: e.id, to: target, kind: needReply ? 'ask' : 'notify' } }
  },
  {
    view: 'members',
    label: '发消息',
    form: {
      fields: [
        { id: 'text', label: '想对他说什么', type: 'textarea', required: true, placeholder: '写点什么……' },
        { id: 'needReply', label: '需要他回复（回复会回到你的 bot）', type: 'checkbox' }
      ]
    },
    when: (item, { bot }) => item.id !== bot.id
  }
)
