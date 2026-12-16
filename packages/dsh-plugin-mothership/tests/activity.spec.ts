import { describe, expect, it } from 'vitest'
import { createActivity } from '../src/activity.ts'
import type { ActivityReport } from '../src/activity.ts'

/** 假时钟 + 假探针：runs 是 DS Bot 本机 API 里这个 bot 的任务，sessionAt 是会话文件最后改动的时间。 */
function rig() {
  const t = { now: 1_000_000, runs: [] as Array<{ status: string; mode: string }>, sessionAt: undefined as number | undefined, fail: false }
  const reports: ActivityReport[] = []
  const activity = createActivity({
    now: () => t.now,
    runs: async () => t.runs,
    sessionAt: () => t.sessionAt,
    report: async r => {
      if (t.fail) throw new Error('down')
      reports.push(r)
    }
  })
  return { t, reports, activity }
}

describe('活动上报：只在状态变化时报', () => {
  it('一开始不忙：什么也不报', async () => {
    const { reports, activity } = rig()
    await activity.tick()
    expect(reports).toEqual([])
  })

  it('有没结束的任务 = 忙（task）；任务结束 = 不忙', async () => {
    const { t, reports, activity } = rig()
    t.runs = [{ status: 'running', mode: 'task' }]
    await activity.tick()
    expect(reports).toEqual([{ busy: true, kind: 'task' }])
    await activity.tick()
    expect(reports).toHaveLength(1) // 没变：不重复报
    t.now += 11_000
    t.runs = [{ status: 'completed', mode: 'task' }]
    await activity.tick()
    expect(reports.at(-1)).toEqual({ busy: false, kind: 'task' })
  })

  it('只有排队（queued）和正在跑（running）算忙；needs_verification（被打断、等人确认）、stopped、waiting_human、idle 和认不出的状态都不算忙，大小写不敏感', async () => {
    for (const status of ['queued', 'running', 'RUNNING']) {
      const { t, reports, activity } = rig()
      t.runs = [{ status, mode: 'task' }]
      await activity.tick()
      expect(reports, status).toEqual([{ busy: true, kind: 'task' }])
    }
    for (const status of ['needs_verification', 'stopped', 'waiting_human', 'idle', 'paused', 'something_new', '']) {
      const { t, reports, activity } = rig()
      t.runs = [{ status, mode: 'chat' }]
      await activity.tick()
      expect(reports, status).toEqual([])
    }
  })

  it('一条停在 needs_verification 的旧任务 + 一条已完成的：不忙；旧任务旁边来了一条真的在跑的：忙', async () => {
    const { t, reports, activity } = rig()
    t.runs = [{ status: 'needs_verification', mode: 'chat' }, { status: 'completed', mode: 'task' }]
    await activity.tick()
    expect(reports).toEqual([])
    t.runs = [{ status: 'needs_verification', mode: 'chat' }, { status: 'running', mode: 'task' }]
    await activity.tick()
    expect(reports).toEqual([{ busy: true, kind: 'task' }])
  })

  it('已经结束的各种说法都不算忙', async () => {
    for (const status of ['done', 'completed', 'succeeded', 'failed', 'error', 'cancelled', 'canceled', 'timeout', 'expired']) {
      const { t, reports, activity } = rig()
      t.runs = [{ status, mode: 'chat' }]
      await activity.tick()
      expect(reports, status).toEqual([])
    }
  })

  it('没有任务，但会话文件刚刚在动（20 秒内）= 忙（私事）；停了 = 不忙', async () => {
    const { t, reports, activity } = rig()
    t.sessionAt = t.now - 5_000
    await activity.tick()
    expect(reports).toEqual([{ busy: true, kind: 'private' }])
    t.now += 30_000
    await activity.tick()
    expect(reports.at(-1)).toEqual({ busy: false, kind: 'private' })
  })

  it('有任务时会话文件在动也算任务（不算私事）', async () => {
    const { t, reports, activity } = rig()
    t.runs = [{ status: 'running', mode: 'task' }]
    t.sessionAt = t.now
    await activity.tick()
    expect(reports).toEqual([{ busy: true, kind: 'task' }])
  })

  it('最多每 10 秒报一次：变得太快的，等下一次 tick', async () => {
    const { t, reports, activity } = rig()
    t.runs = [{ status: 'running', mode: 'task' }]
    await activity.tick() // 报 busy
    t.runs = []
    t.now += 3_000
    await activity.tick() // 才过 3 秒：先不报
    expect(reports).toHaveLength(1)
    t.now += 8_000
    await activity.tick()
    expect(reports).toEqual([{ busy: true, kind: 'task' }, { busy: false, kind: 'task' }])
  })

  it('一直忙：每 10 分钟刷新一次（母舰 30 分钟没刷新就不算忙了）', async () => {
    const { t, reports, activity } = rig()
    t.runs = [{ status: 'running', mode: 'task' }]
    await activity.tick()
    t.now += 9 * 60_000
    await activity.tick()
    expect(reports).toHaveLength(1)
    t.now += 61_000
    await activity.tick()
    expect(reports).toHaveLength(2)
  })

  it('报失败了：当作没报，下一次 tick 再试；探针出错不抛', async () => {
    const { t, reports, activity } = rig()
    t.runs = [{ status: 'running', mode: 'task' }]
    t.fail = true
    await activity.tick()
    expect(reports).toEqual([])
    t.fail = false
    t.now += 11_000
    await activity.tick()
    expect(reports).toEqual([{ busy: true, kind: 'task' }])
  })
})
