import { randomBytes } from 'node:crypto'
import type { Collab } from './collab/collab.ts'
import { CollabError, formatRef } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { BotRow } from './model.ts'
import { registerPanelAction } from './panel.ts'
import type { PanelActionContext, PanelActionResult } from './panel.ts'

/**
 * 右侧栏的两个派活按钮（1.0 L3）。被 import 时就在 panel.ts 里登记好（模块级）：
 *   handoff.assign   成员视图每个条目上的「交给他」：开一个工作项（或用已有的）、把要做的事放进一份 doc、给他开一个即时交接，效果等同 handoff_create。
 *   task.new         任务视图顶部的「新建任务」：选了 bot = 建工作项 + doc + 每个 bot 一个交接；没选 = 交给总管（setLeadTaskCreator 装上的钩子，没装就 no_lead）。
 * 两个动作 external 都不能用；都写审计（谁、交给谁、哪个工作项和交接），审计里不放正文。
 *
 * 动作要碰协作层（产物和交接），panel.ts 的依赖里没有它，所以集成时要调一次 configurePanelActions({ collab })。
 */

export interface PanelActionsWiring {
  collab: Collab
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

/** 要交给的 bot 必须是发起人在名录里看得到的（沿用名录的可见范围：external 只看得到 hosted、隐藏的看不到）。 */
async function visibleBot(ctx: PanelActionContext, id: string): Promise<boolean> {
  return (await ctx.deps.directory.list(ctx.bot)).bots.some(b => b.id === id)
}

/** 往工作项下放一份 doc，返回引用。 */
async function putDoc(w: PanelActionsWiring, ctx: PanelActionContext, project: string, workItem: string, content: string, summary?: string): Promise<string> {
  const m = await w.collab.store.put(ctx.actor, { project, workItem, type: 'doc', content, ...(summary ? { summary } : {}) })
  return formatRef(m.workItem, m.type, m.version)
}

const asString = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

// ---------- handoff.assign ----------

registerPanelAction(
  'handoff.assign',
  async ctx => {
    const target = asString(ctx.input.botId) ?? ctx.item
    const base = { target: target ?? null }
    const deny = async (code: string, message: string): Promise<PanelActionResult> => {
      await audit(ctx, 'panel.handoff.assign.denied', { ...base, code })
      return fail(code, message)
    }
    if (ctx.bot.trust === 'external') throw new CollabError('FORBIDDEN', '这个身份不能派活')
    const w = wiring
    if (!w) return NOT_READY
    if (!target) return deny('bad_input', '要指定交给谁（botId）')
    if (target === ctx.bot.id) return deny('self_assign', '不能交给自己')
    const text = ctx.input.text
    if (typeof text !== 'string' || text.trim() === '' || chars(text) > MAX_TEXT) return deny('bad_input', `要写清楚做什么（1～${MAX_TEXT} 字）`)
    const given = ctx.input.workItem
    if (given !== undefined && given !== '' && (typeof given !== 'string' || chars(given) > 120)) return deny('bad_input', 'workItem 应为工作项编号')
    if (!(await visibleBot(ctx, target))) return deny('unknown_bot', `找不到 ${target}（或你看不到他）`)

    try {
      const workItem = typeof given === 'string' && given !== '' ? given : await newWorkItem(w)
      const project = typeof given === 'string' && given !== '' ? await w.collab.store.requireProject(workItem) : PANEL_PROJECT
      const ref = await putDoc(w, ctx, project, workItem, text)
      const h = await w.collab.handoffs.create(ctx.actor, { workItem, project, trigger: 'instant', to: { kind: 'bot', id: target }, artifactRefs: [ref] })
      await audit(ctx, 'panel.handoff.assign', { target, workItem, handoffId: h.id, ref })
      return { ok: true, message: '已交给他', data: { workItem, handoffId: h.id, ref }, bump: BUMP }
    } catch (error) {
      if (error instanceof CollabError) await audit(ctx, 'panel.handoff.assign.denied', { ...base, code: error.code })
      throw error
    }
  },
  {
    view: 'members',
    label: '交给他',
    form: {
      fields: [
        { id: 'text', label: '要做什么', type: 'textarea', required: true },
        { id: 'workItem', label: '关联的任务编号（可不填，不填就新建一个）', type: 'text' }
      ]
    },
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
    const { title, text, link, bots } = ctx.input
    if (typeof title !== 'string' || title.trim() === '' || chars(title.trim()) > MAX_TITLE) return deny('bad_input', `标题要写（1～${MAX_TITLE} 字）`)
    if (text !== undefined && (typeof text !== 'string' || chars(text) > MAX_TEXT)) return deny('bad_input', `说明最多 ${MAX_TEXT} 字`)
    if (link !== undefined && link !== '') {
      let ok = false
      try {
        ok = typeof link === 'string' && chars(link) <= MAX_LINK && ['http:', 'https:'].includes(new URL(link).protocol)
      } catch {
        ok = false
      }
      if (!ok) return deny('bad_input', '链接要是 http 或 https 地址')
    }
    if (bots !== undefined && (!Array.isArray(bots) || bots.length > MAX_BOTS || bots.some(b => typeof b !== 'string' || b === ''))) return deny('bad_input', `bots 应为 bot 编号数组（最多 ${MAX_BOTS} 个）`)
    const cleanTitle = title.trim()
    const cleanText = typeof text === 'string' ? text.trim() : ''
    const cleanLink = typeof link === 'string' && link !== '' ? link : undefined
    const chosen = [...new Set((bots as string[] | undefined) ?? [])]

    // 不选人：交给总管
    if (chosen.length === 0) {
      if (!leadCreator) return deny('no_lead', '还没有总管 bot')
      const r = await leadCreator({ title: cleanTitle, text: cleanText, ...(cleanLink ? { link: cleanLink } : {}), bot: ctx.bot, actor: ctx.actor })
      if (!r.ok) return deny(r.code, r.message)
      await audit(ctx, 'panel.task.new', { lead: true, bots: [], workItem: null, handoffs: [] })
      return { ok: true, ...(r.message ? { message: r.message } : { message: '已交给总管' }), ...(r.data !== undefined ? { data: r.data } : {}), bump: BUMP }
    }

    // 选了人：先把人都验一遍，再动手（不会开一半）
    for (const id of chosen) if (!(await visibleBot(ctx, id))) return deny('unknown_bot', `找不到 ${id}（或你看不到他）`)
    try {
      const workItem = await newWorkItem(w)
      const content = [`# ${cleanTitle}`, cleanText, cleanLink ? `链接：${cleanLink}` : ''].filter(Boolean).join('\n\n')
      const ref = await putDoc(w, ctx, PANEL_PROJECT, workItem, content, cleanTitle)
      const handoffs: string[] = []
      const failed: Array<{ bot: string; code: string }> = []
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
      await audit(ctx, 'panel.task.new', { lead: false, bots: chosen, workItem, handoffs, ...(failed.length ? { failed } : {}) })
      if (handoffs.length === 0) throw firstError
      return { ok: true, message: failed.length ? `已建任务，开了 ${handoffs.length} 个交接，${failed.length} 个没开成（${failed.map(f => f.bot).join('、')}）` : '已建任务并交给他们', data: { workItem, ref, handoffs, ...(failed.length ? { failed } : {}) }, bump: BUMP }
    } catch (error) {
      if (error instanceof CollabError) await audit(ctx, 'panel.task.new.denied', { code: error.code })
      throw error
    }
  },
  {
    view: 'tasks',
    level: 'view',
    label: '新建任务',
    form: {
      fields: [
        { id: 'title', label: '标题', type: 'text', required: true },
        { id: 'text', label: '说明', type: 'textarea' },
        { id: 'link', label: '链接', type: 'url' },
        { id: 'bots', label: '谁来做（不选 = 交给总管）', type: 'bots' }
      ]
    }
  }
)
