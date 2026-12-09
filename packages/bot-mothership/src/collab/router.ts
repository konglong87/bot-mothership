import { randomUUID } from 'node:crypto'
import { botsFor } from './config.ts'
import type { CollabConfig } from './config.ts'
import { CollabError, ReviewContentSchema } from './types.ts'
import type { ArtifactStatus, ArtifactType, Assignee, Manifest, RouteDecision, Role, Trigger } from './types.ts'

/** 一条规则：什么产物（类型 + 状态 + 审核结论）交给谁。规则表是数据，路由不调模型。 */
export interface Rule {
  id: string
  match: { type: ArtifactType; status?: ArtifactStatus; verdict?: 'pass' | 'changes' | 'human' }
  to: { role: Role } | { person: true; awaiting?: 'merge_command' }
  /** 同一个 MR 审了这么多轮还不过，就不再回 dev，转人。 */
  maxReviewRounds?: boolean
  reason: string
}

export const DEFAULT_RULES: readonly Rule[] = [
  { id: 'requirement-confirmed', match: { type: 'requirement', status: 'confirmed' }, to: { role: 'design' }, reason: '需求已确认，交给设计' },
  { id: 'design-confirmed', match: { type: 'design', status: 'confirmed' }, to: { role: 'dev' }, reason: '设计已确认，交给开发' },
  { id: 'plan-confirmed', match: { type: 'plan', status: 'confirmed' }, to: { role: 'dev' }, reason: '开发方案已确认，交给开发' },
  { id: 'mr-produced', match: { type: 'mr' }, to: { role: 'review' }, reason: 'MR 已产出，交给审核' },
  { id: 'review-changes', match: { type: 'review', verdict: 'changes' }, to: { role: 'dev' }, maxReviewRounds: true, reason: '审核要求修改，退回开发' },
  { id: 'review-pass', match: { type: 'review', verdict: 'pass' }, to: { person: true, awaiting: 'merge_command' }, reason: '审核通过，等人下合并命令' },
  { id: 'review-human', match: { type: 'review', verdict: 'human' }, to: { person: true }, reason: '审核认为需要人工处理' }
]

/** 为什么这个 bot 现在不能派：paused = 被紧急停止 / 自动隔离；manual = 主人设了手动接单；budget = 今天的唤醒预算用完；not-hosted = 审核只能 hosted 的 bot 担任。 */
export type PoolBlock = 'paused' | 'manual' | 'budget' | 'not-hosted'

/** 某个角色里的一个候选 bot（母舰按注册表现读，再由交接服务补上手上的活和上次被派的时间）。 */
export interface PoolBot {
  id: string
  /** 注册表现有的在线口径（租约，或 lastSeenAt 在窗口内）。 */
  online: boolean
  /** 信任等级是 hosted。 */
  hosted: boolean
  /** 现在不能自动派的原因；没有 = 能派。已吊销 / 停用 / 令牌过期的根本不在名单里。 */
  blocked?: Exclude<PoolBlock, 'not-hosted'>
  /** 手上的活：派给它、还没结束的交接数（不算 done / cancelled / failed）。 */
  load: number
  /** 最近一次被派活的时间（毫秒）；从来没被派过 = 0。 */
  lastDispatchedAt: number
}
/** 每个角色现在的候选名单（按注册顺序）。 */
export type Pools = Partial<Record<Role, readonly PoolBot[]>>

const BLOCK_LABEL: Record<PoolBlock, string> = { paused: '被紧急停止或隔离', manual: '手动接单', budget: '今日唤醒预算用完', 'not-hosted': '不是 hosted，不能审核' }

export interface RouteInput {
  trigger: Trigger
  /** 触发路由的产物（已读出来的 manifest + 需要时的 JSON 内容）。 */
  source: Manifest
  sourceRef: string
  /** review 内容（source 是 review 时由调用方读好传入）。 */
  review?: { verdict: 'pass' | 'changes' | 'human'; mr: string }
  /** 同一个 MR 到这条 review 为止一共审了几轮（含这条）。 */
  reviewRounds?: number
  /** 这些 bot 不再考虑（改派时放已经失败过的）。 */
  exclude?: readonly string[]
  /** 角色候选名单（母舰里由注册表现读）；不给 = 单机用法，按配置里 bots 名单的顺序挑。 */
  pools?: Pools
}

const normalizeMr = (mr: string) => mr.trim().replace(/^!/, '')
export const sameMr = (a: string, b: string) => normalizeMr(a) === normalizeMr(b)

export function personFor(config: CollabConfig, workItem: string): Assignee {
  return { kind: 'person', id: config.owners[workItem] ?? config.defaultPerson }
}

/** 在某个角色里挑 bot：按配置顺序，跳过 exclude；没有可派的就转人。（单机用法：没有注册表，不知道在线、负载。） */
export function pickAssignee(config: CollabConfig, role: Role, workItem: string, exclude: readonly string[] = [], pools?: Pools): { assignee: Assignee; fellBack: boolean; why?: string } {
  const pool = pools?.[role]
  // 没有能派的 bot 时，先看这个角色有没有配置的服务参与方（config.services），再转人
  const service = (config.services[role] ?? []).find(id => !exclude.includes(id))
  if (!pool) {
    const bot = botsFor(config, role).find(id => !exclude.includes(id))
    if (bot) return { assignee: { kind: 'bot', id: bot, role }, fellBack: false }
    if (service) return { assignee: { kind: 'service', id: service, role }, fellBack: false, why: `没有可派的 bot，派给服务 ${service}` }
    return { assignee: { ...personFor(config, workItem), role }, fellBack: true }
  }
  const eligible = pool.filter(b => !exclude.includes(b.id) && !b.blocked && ((role !== 'review' && role !== 'req_review') || b.hosted)) // 审核和需求检查只能由 hosted bot 担任
  if (eligible.length === 0) {
    // 为什么每个候选都不能派：转人和派给服务都要写出来（派给服务时以前把它吞了，排查时看不出 bot 是被停了、手动接单还是预算用完）
    const skipped = pool.filter(b => !exclude.includes(b.id)).map(b => `${b.id}（${BLOCK_LABEL[b.blocked ?? 'not-hosted']}）`)
    if (service) return { assignee: { kind: 'service', id: service, role }, fellBack: false, why: skipped.length ? `没有可派的 bot（候选都不能派：${skipped.join('、')}），派给服务 ${service}` : `没有可派的 bot，派给服务 ${service}` }
    return { assignee: { ...personFor(config, workItem), role }, fellBack: true, why: skipped.length ? `候选都不能派：${skipped.join('、')}` : '' }
  }
  // 在线的优先；其中手上活最少的优先；活一样多就最久没被派过的（轮流）；再一样按注册顺序
  const rank = (b: PoolBot) => [b.online ? 0 : 1, b.load, b.lastDispatchedAt] as const
  const best = eligible.reduce((a, b) => {
    const [ra, rb] = [rank(a), rank(b)]
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i]! < rb[i]! ? a : b
    return a
  })
  const why = best.online ? `派给 ${best.id}：在线，手上 ${best.load} 件，候选 ${eligible.length} 个` : `派给离线的 ${best.id}：${role} 角色现在没有在线的 bot，它手上 ${best.load} 件，候选 ${eligible.length} 个，消息先在母舰里等它上线`
  return { assignee: { kind: 'bot', id: best.id, role }, fellBack: false, why }
}

export function route(config: CollabConfig, input: RouteInput, now: Date, rules: readonly Rule[] = DEFAULT_RULES): RouteDecision {
  const { source } = input
  const base = { id: `RD-${randomUUID().slice(0, 8)}`, at: now.toISOString(), trigger: input.trigger, workItem: source.workItem, source: input.sourceRef }

  const rule = rules.find(r => {
    if (r.match.type !== source.type) return false
    if (r.match.status && r.match.status !== source.status) return false
    if (r.match.verdict && r.match.verdict !== input.review?.verdict) return false
    return true
  })
  if (!rule) {
    const why = isUnconfirmedHumanType(source) ? `${source.type} 还没有被人确认（当前 ${source.status}），确认后才会路由` : `没有匹配的规则（${source.type}，${source.status}）`
    return { ...base, ruleId: 'none', target: null, round: 1, reason: why }
  }

  if ('person' in rule.to) {
    return { ...base, ruleId: rule.id, target: personFor(config, source.workItem), round: 1, ...(rule.to.awaiting ? { awaiting: rule.to.awaiting } : {}), reason: rule.reason }
  }

  if (rule.maxReviewRounds) {
    const rounds = input.reviewRounds ?? 1
    if (rounds >= config.maxReviewRounds) {
      return { ...base, ruleId: `${rule.id}-overflow`, target: personFor(config, source.workItem), round: rounds, reason: `同一个 MR 已审 ${rounds} 轮仍需修改（上限 ${config.maxReviewRounds} 轮），转人工` }
    }
  }

  const { assignee, fellBack, why } = pickAssignee(config, rule.to.role, source.workItem, input.exclude, input.pools)
  const round = rule.maxReviewRounds ? (input.reviewRounds ?? 1) + 1 : 1
  const reason = fellBack ? `${rule.reason}；${rule.to.role} 角色没有可派的 bot${why ? `（${why}）` : ''}，转人工` : `${rule.reason}（${why ?? `派给 ${assignee.id}`}）`
  return { ...base, ruleId: fellBack ? `${rule.id}-no-bot` : rule.id, target: assignee, round, reason }
}

function isUnconfirmedHumanType(m: Manifest): boolean {
  return (m.type === 'requirement' || m.type === 'design' || m.type === 'plan') && m.status !== 'confirmed'
}

export function parseReview(content: string): { verdict: 'pass' | 'changes' | 'human'; mr: string } {
  const parsed = ReviewContentSchema.safeParse(JSON.parse(content))
  if (!parsed.success) throw new CollabError('BAD_CONTENT', `review 内容格式不对：${parsed.error.message}`)
  return { verdict: parsed.data.verdict, mr: parsed.data.mr }
}
