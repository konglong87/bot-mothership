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
}

const normalizeMr = (mr: string) => mr.trim().replace(/^!/, '')
export const sameMr = (a: string, b: string) => normalizeMr(a) === normalizeMr(b)

export function personFor(config: CollabConfig, workItem: string): Assignee {
  return { kind: 'person', id: config.owners[workItem] ?? config.defaultPerson }
}

/** 在某个角色里挑 bot：按配置顺序，跳过 exclude；没有可派的就转人。 */
export function pickAssignee(config: CollabConfig, role: Role, workItem: string, exclude: readonly string[] = []): { assignee: Assignee; fellBack: boolean } {
  const bot = botsFor(config, role).find(id => !exclude.includes(id))
  if (bot) return { assignee: { kind: 'bot', id: bot, role }, fellBack: false }
  return { assignee: { ...personFor(config, workItem), role }, fellBack: true }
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

  const { assignee, fellBack } = pickAssignee(config, rule.to.role, source.workItem, input.exclude)
  const round = rule.maxReviewRounds ? (input.reviewRounds ?? 1) + 1 : 1
  const reason = fellBack ? `${rule.reason}；${rule.to.role} 角色没有可派的 bot，转人工` : `${rule.reason}（派给 ${assignee.id}）`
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
