import { CollabError } from './types.ts'
import type { HandoffState } from './types.ts'

/**
 * 交接状态机。主线：new → routed → in_progress → needs_review → in_review → done。
 * blocked 是暂停，failed 是做不下去（可以改派），cancelled 是撤销。
 * 没有「回退」边：审核要求修改时，路由层会开一个新的交接（轮次 +1），而不是把旧交接拉回去。
 */
export const TRANSITIONS: Record<HandoffState, readonly HandoffState[]> = {
  new: ['routed', 'cancelled', 'failed'],
  routed: ['in_progress', 'blocked', 'failed', 'cancelled'],
  in_progress: ['needs_review', 'blocked', 'failed', 'cancelled'],
  needs_review: ['in_review', 'blocked', 'failed', 'cancelled'],
  in_review: ['done', 'blocked', 'failed', 'cancelled'],
  blocked: ['in_progress', 'routed', 'failed', 'cancelled'], // routed = 改派
  failed: ['routed', 'cancelled'], // routed = 改派
  done: [],
  cancelled: []
}

export function canTransition(from: HandoffState, to: HandoffState): boolean {
  return TRANSITIONS[from].includes(to)
}

export function assertTransition(from: HandoffState, to: HandoffState): void {
  if (!canTransition(from, to)) {
    const allowed = TRANSITIONS[from]
    throw new CollabError('ILLEGAL_TRANSITION', `不能从 ${from} 转到 ${to}${allowed.length ? `（可转：${allowed.join('、')}）` : '（已是终态）'}`)
  }
}

/** 从 blocked / failed 回到 routed 就是改派，要重新选人。 */
export function isReassign(from: HandoffState, to: HandoffState): boolean {
  return to === 'routed' && (from === 'blocked' || from === 'failed')
}
