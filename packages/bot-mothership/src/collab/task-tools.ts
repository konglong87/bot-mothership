import { z } from 'zod'
import type { DispatchFacts } from './handoffs.ts'
import type { ToolFn } from './mcp-tools.ts'
import { CollabError } from './types.ts'
import type { Candidate, TaskService } from './tasks.ts'
import { LEAD_GUIDE } from '../task-guide.ts'

/** 总管的工具（约定的 6 个 + task_retry_child）：只有角色是 lead、且是托管（hosted）的 bot 才有（服务端强制：tools/list 里根本没有，调用是 Tool not found）。 */
export const LEAD_TOOL_NAMES = ['task_guide', 'task_create', 'task_plan_submit', 'task_get', 'task_brief_update', 'task_close', 'task_retry_child'] as const

/** 角色是 lead，并且是托管 bot。lead 不能是本机（local）或外部（external）的 bot：总管要一直在线、行为可控。 */
export const isLeadBot = (bot: { id?: string; role: string; trust: string }): boolean => bot.role === 'lead' && bot.trust === 'hosted'

/** 给一个 bot 的 MCP 服务装上总管工具；不是总管就什么都不装，返回 false。tool 是 toolKit 给的注册函数（身份 = 令牌对应的 bot）。 */
export function registerTaskTools(tool: ToolFn, svc: TaskService, bot: { id: string; role: string; trust: string }): boolean {
  if (!isLeadBot(bot)) return false

  tool('task_guide', '总管的完整做事指引（母舰下发，不用安装任何 Skill）：每次被叫醒先做什么、怎么选模板和拆计划、事件怎么处理、简报怎么写、铁规矩。第一次当总管、或者拿不准流程时先读它。', {}, async () => ({ guide: LEAD_GUIDE }))

  tool(
    'task_create',
    '建一个任务（状态 planning）。title 一句话说清是什么事；goal 写目标和背景（会写进简报开头）。建好后用 task_get 看可选的流程模板和仓库，再用 task_plan_submit 交计划。',
    { title: z.string().min(1).max(120), goal: z.string().max(4000).optional() },
    async (a, cx) => {
      // 创建人不能由总管自己填：人交来的任务由面板动作 / 消息建好（createForLead，带真正的人）；总管自己建的，创建人就是它，计划只有管理员能确认
      const t = await svc.create({ title: a.title, ...(a.goal ? { goal: a.goal } : {}), lead: cx.actor.id, createdBy: `bot:${cx.actor.id}` })
      return { taskId: t.id, state: t.state }
    }
  )

  tool(
    'task_plan_submit',
    '交计划（任务必须是 planning，或者人还没确认时的 awaiting_confirm 可以改了重交）。母舰按模板检查：必需步骤都要在（include=true），人工关卡不能改，perRepo 的步骤按 repos 展开（repos 只能从 task_get 返回的 repos 里选：那是接力设置里开了接力的仓库，没开接力的仓库会报 UNKNOWN_REPO，要先请管理员在「接力设置」里启用）。通过后任务进入 awaiting_confirm，由人在后台或右侧栏确认；人确认后母舰才按步骤先后派活。steps 里每个要做的步骤写 { stepId, include: true }，可选步骤不写就是不做；assignee 一般不填。summary 给人看，一两句话。',
    {
      taskId: z.string(),
      template: z.string().describe('流程模板 id，例如 b-feature'),
      repos: z.array(z.string().max(200)).max(20),
      steps: z.array(z.object({ stepId: z.string(), include: z.boolean(), assignee: z.string().optional().describe('指定承办 bot（一般不填，母舰按角色和在线挑）'), gate: z.enum(['human', 'auto']).optional().describe('不用写；写了就必须和模板一样，关卡不能改') })).max(30),
      summary: z.string().min(1).max(1000)
    },
    async (a, cx) => {
      const t = await svc.submitPlan(cx.actor.id, { taskId: a.taskId, template: a.template, repos: a.repos, steps: a.steps, summary: a.summary })
      return { taskId: t.id, state: t.state, steps: t.plan?.steps?.map(s => ({ key: s.key, title: s.title, role: s.role, gate: s.gate, ...(s.repo ? { repo: s.repo } : {}), after: s.after })) ?? [], next: '计划已交，等人确认。人确认或驳回后你会收到门铃；用 task_get 读结果。' }
    }
  )

  tool(
    'task_get',
    '读任务：任务本身、子任务（状态、角色、产物、关卡、交接状态）、简报、还没看过的事件（读过就标成已看）、可选仓库；任务还在拆计划时还带可选的流程模板。每次被叫醒先调它。事件里只有「发生了什么」，没有正文；要细节去读对应的文件和交接。',
    { taskId: z.string() },
    async (a, cx) => svc.view(cx.actor.id, a.taskId)
  )

  tool(
    'task_brief_update',
    '写任务简报（Markdown，整份覆盖，不超过 8 KB）：目标、拆成了什么、现在的状态、还没解决的问题。上下文放在母舰里，不放在你的聊天记录里：会话重开或换模型，进度也不丢。文件引用用编号，不要抄正文。',
    { taskId: z.string(), brief: z.string() },
    async (a, cx) => {
      await svc.updateBrief(cx.actor.id, a.taskId, a.brief)
      return { ok: true, bytes: Buffer.byteLength(a.brief, 'utf8') }
    }
  )

  tool(
    'task_close',
    '结束任务：outcome = done（要求所有子任务都做完）| failed | cancelled；理由必填。failed / cancelled 会把还没结束的子任务和交接一起取消。',
    { taskId: z.string(), outcome: z.enum(['done', 'failed', 'cancelled']), reason: z.string().min(1).max(200) },
    async (a, cx) => {
      const t = await svc.close(cx.actor.id, a.taskId, a.outcome, a.reason)
      return { taskId: t.id, state: t.state }
    }
  )

  tool(
    'task_retry_child',
    '重试一个失败（failed）或被取消（cancelled）的子任务：没结束的旧交接取消，重新写说明、按角色和在线重新派。任务必须在进行中。交接失败后如果被改派、重新交付了，子任务会自己恢复，不用重试。',
    { taskId: z.string().describe('父任务编号'), childId: z.string().describe('子任务编号，例如 T-0001.3') },
    async (a, cx) => {
      const k = await svc.retryChild(cx.actor.id, a.taskId, a.childId)
      return { childId: k.id, state: k.state }
    }
  )

  return true
}

// ---------- 人的入口：右侧栏按钮动作和后台接口 ----------

export interface PanelCall {
  actor: { kind: 'person' | 'bot' | 'service'; id: string }
  /** 这个人是不是管理员（由 L2 的面板动作分发层按母舰的管理员判断给）；不是创建人的普通成员，只有管理员能确认 / 驳回计划。 */
  admin?: boolean
  /** 被点的那一项的编号（任务编号或子任务编号）。 */
  item?: string
  input: Record<string, unknown>
}
export type PanelActionHandler = (call: PanelCall) => Promise<unknown>

const mustPerson = (call: PanelCall): string => {
  if (call.actor.kind !== 'person') throw new CollabError('PERSON_ONLY', '确认和驳回只能由人来做')
  return call.actor.id
}
const mustItem = (call: PanelCall): string => {
  if (!call.item) throw new CollabError('BAD_INPUT', '没有指明是哪个任务')
  return call.item
}

/** 右侧栏要注册的按钮动作（L2 的 registerPanelAction(id, handler)）：确认计划（要带 planHash）、驳回计划（要理由）、放行人工关卡、重试子任务（item = 子任务编号，input.taskId = 父任务编号）。 */
const planHashOf = (input: Record<string, unknown>): string => {
  if (typeof input.planHash !== 'string' || !input.planHash) throw new CollabError('BAD_INPUT', '确认计划要带上你看到的那一版计划的 planHash（任务详情里的 plan.hash）')
  return input.planHash
}

export function taskPanelActions(svc: TaskService): Record<'task.plan.confirm' | 'task.plan.reject' | 'task.gate.confirm' | 'task.child.retry', PanelActionHandler> {
  return {
    'task.plan.confirm': async c => {
      const t = await svc.confirm(mustItem(c), mustPerson(c), planHashOf(c.input), { admin: !!c.admin })
      return { taskId: t.id, state: t.state }
    },
    'task.plan.reject': async c => {
      const t = await svc.reject(mustItem(c), mustPerson(c), typeof c.input.reason === 'string' ? c.input.reason : '', { admin: !!c.admin })
      return { taskId: t.id, state: t.state }
    },
    'task.gate.confirm': async c => {
      await svc.confirmGate(mustItem(c), mustPerson(c))
      return { ok: true }
    },
    'task.child.retry': async c => {
      const k = await svc.retryChildBy(typeof c.input.taskId === 'string' ? c.input.taskId : '', mustItem(c), mustPerson(c))
      return { childId: k.id, state: k.state }
    }
  }
}

/**
 * 后台接口（路径是 /admin/v1 之后的部分）；不认识的路径返回 undefined，让原来的路由继续。出错抛 CollabError（后台的错误映射照旧）。
 *   GET  /tasks[?state=]                    任务列表（带进度）
 *   GET  /tasks/:id                         详情：任务、子任务树、事件
 *   POST /tasks/:id/confirm   { planHash } 确认计划（后台操作人就是管理员；必须带上看到的那一版的 hash）
 *   POST /tasks/:id/reject    { reason }    驳回计划（理由必填）
 *   POST /tasks/:id/gates/:child/confirm    放行子任务的人工关卡
 *   POST /tasks/:id/children/:child/retry   重试失败 / 被取消的子任务
 *   GET  /task-templates                    流程模板（只读）
 */
export async function adminTasksRoute(svc: TaskService, listTemplates: () => Promise<unknown>, method: string, path: string, query: URLSearchParams, body: unknown, admin: string): Promise<unknown | undefined> {
  const seg = path.split('/').filter(Boolean)
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  if (seg[0] === 'task-templates' && seg.length === 1 && method === 'GET') return { templates: await listTemplates() }
  if (seg[0] !== 'tasks') return undefined
  if (seg.length === 1 && method === 'GET') {
    const state = query.get('state')
    const tasks = await svc.list(state ? { state: state as never } : {})
    return { tasks: await Promise.all(tasks.map(async t => ({ ...t, plan: undefined, brief: undefined, progress: await svc.progress(t.id) }))) }
  }
  const id = seg[1]
  if (!id) return undefined
  if (seg.length === 2 && method === 'GET') return svc.detail(id)
  if (method !== 'POST') return undefined
  if (seg.length === 3 && seg[2] === 'confirm') {
    const t = await svc.confirm(id, admin, planHashOf(b), { admin: true })
    return { taskId: t.id, state: t.state }
  }
  if (seg.length === 3 && seg[2] === 'reject') {
    const t = await svc.reject(id, admin, typeof b.reason === 'string' ? b.reason : '', { admin: true })
    return { taskId: t.id, state: t.state }
  }
  if (seg.length === 5 && seg[2] === 'gates' && seg[4] === 'confirm') {
    await svc.confirmGate(seg[3]!, admin)
    return { ok: true }
  }
  if (seg.length === 5 && seg[2] === 'children' && seg[4] === 'retry') {
    const k = await svc.retryChildBy(id, seg[3]!, admin)
    return { childId: k.id, state: k.state }
  }
  return undefined
}

// ---------- 接线用的小适配器 ----------

/** 候选 bot：直接用母舰现有的派发事实（dispatchFacts）。模板里的角色就是协作层的环节（requirement / design / dev / review）。 */
export const candidatesFromDispatch = (facts: DispatchFacts) => async (role: string): Promise<Candidate[]> => [...((await facts.roster())[role as 'dev'] ?? [])]

/** 总管候选：注册表里角色是 lead 的 bot（createForLead 只会选托管的）。 */
export function leadsFromRegistry(registry: { list(): Promise<Array<{ id: string; role: string; trust: string }>>; isOnline(bot: never): Promise<boolean> }) {
  return async (): Promise<Candidate[]> => {
    const out: Candidate[] = []
    for (const b of await registry.list()) if (b.role === 'lead') out.push({ id: b.id, online: await registry.isOnline(b as never), hosted: b.trust === 'hosted' })
    return out
  }
}
