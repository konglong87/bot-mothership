import { describe, expect, it } from 'vitest'
import { sweepRuns } from '../src/janitor.ts'
import type { DsBotClient } from '../src/dsbot.ts'
import type { BindingState } from '../src/store.ts'

const state = (runIds: string[], at: string): BindingState => ({ version: 1, personalCursors: {}, teamSeq: 0, teamMap: {}, teamProposals: {}, ownRuns: runIds.map(runId => ({ runId, at, mode: 'chat' })), rejected: [] }) as BindingState

function rig(runs: Array<{ runId: string; status: string }>) {
  const cancelled: string[] = []
  const dsBot = { listRuns: async () => runs, cancelRun: async (id: string) => void cancelled.push(id) } as unknown as DsBotClient
  return { dsBot, cancelled }
}

describe('旧任务清理（sweepRuns）', () => {
  const NOW = Date.parse('2026-12-16T10:00:00Z')
  const OLD = '2026-12-16T08:00:00Z'

  it('自己起的、排队 / 正在跑太久的：取消并留在记录里等结果；已完成 / 失败 / 已停止 / 待验证（needs_verification）的：从记录里忘掉，不取消', async () => {
    const { dsBot, cancelled } = rig([
      { runId: 'r-run', status: 'running' },
      { runId: 'r-queued', status: 'queued' },
      { runId: 'r-done', status: 'completed' },
      { runId: 'r-failed', status: 'failed' },
      { runId: 'r-stopped', status: 'stopped' },
      { runId: 'r-verify', status: 'needs_verification' },
      { runId: 'r-wait', status: 'waiting_human' }
    ])
    const s = state(['r-run', 'r-queued', 'r-done', 'r-failed', 'r-stopped', 'r-verify', 'r-wait'], OLD)
    const result = await sweepRuns({ dsBot, botId: 'b', state: s, staleRunMs: 30 * 60_000, now: () => NOW })
    expect(cancelled.sort()).toEqual(['r-queued', 'r-run'])
    expect(result).toMatchObject({ cancelled: 2, forgotten: 4, ownOpen: 1 })
    expect(s.ownRuns.map(r => r.runId)).toEqual(['r-wait']) // 等人回应的不动
  })

  it('别人起的任务（不在自己的记录里）一概不碰，包括停在 needs_verification 的', async () => {
    const { dsBot, cancelled } = rig([{ runId: 'theirs-1', status: 'running' }, { runId: 'theirs-2', status: 'needs_verification' }])
    const s = state([], OLD)
    await sweepRuns({ dsBot, botId: 'b', state: s, staleRunMs: 1000, now: () => NOW })
    expect(cancelled).toEqual([])
  })
})
