import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApprovalWatcher } from '../src/approval.ts'
import type { ApprovalWatcher } from '../src/approval.ts'
import type { PendingApproval } from '../src/store.ts'
import { waitFor, makeEnv } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
let watcher: ApprovalWatcher | undefined
afterEach(async () => {
  await watcher?.stop()
  watcher = undefined
  await env?.close()
  env = undefined
})

/** 向假母舰提交一个要审核的申请，并写一份等审核的单子（和页面做的一样）。 */
async function submit(e: Env, over: Partial<PendingApproval> = {}): Promise<{ userCode: string; approval: PendingApproval }> {
  const t = await e.mothership.applyStart({ applicant: { personName: '王小明', machine: 'mac' }, profile: { displayName: '主助手' }, client: { name: 't', version: '0' }, localBotId: 'bot-1' })
  const approval: PendingApproval = { version: 1, kind: 'apply', mothershipUrl: e.ms.url, deviceCode: t.deviceCode, interval: 1, expiresAt: Date.now() + 600_000, submittedAt: new Date().toISOString(), localBotId: 'bot-1', localBotName: '审核员', personName: '王小明', status: 'waiting', ...over }
  e.store.saveApproval(approval)
  return { userCode: t.userCode!, approval }
}

const watch = (e: Env, complete: (a: PendingApproval, r: unknown) => void, extra: Partial<Parameters<typeof createApprovalWatcher>[0]> = {}) =>
  (watcher = createApprovalWatcher({ store: e.store, log: x => e.logs.push(x), complete: complete as never, minIntervalMs: 20, maxBackoffMs: 80, ...extra }))

describe('等管理员审核的后台轮询', () => {
  it('还没批准就接着等；批准后拿到令牌，交给收尾函数', async () => {
    env = await makeEnv({ login: false })
    const { userCode } = await submit(env)
    const done = vi.fn()
    watch(env, done).kick()
    await new Promise(r => setTimeout(r, 120))
    expect(done).not.toHaveBeenCalled() // 母舰那边还没批
    expect(env.store.loadApproval()!.status).toBe('waiting')
    env.ms.approveDevice(userCode, { botId: 'wang-bot', owner: 'wang', role: 'dev' })
    await waitFor(() => done.mock.calls.length === 1, '批准后收尾')
    expect(done.mock.calls[0]![1]).toMatchObject({ token: expect.stringMatching(/^mst_fake_/), botId: 'wang-bot', owner: 'wang', role: 'dev' })
    expect(done.mock.calls[0]![0]).toMatchObject({ localBotId: 'bot-1', personName: '王小明' })
    expect(env.logs.some(l => l.ev === 'approval.approved')).toBe(true)
  })

  it('拒绝：把结果和理由记下，页面给人话；不再轮询', async () => {
    env = await makeEnv({ login: false })
    const { userCode } = await submit(env)
    const done = vi.fn()
    watch(env, done).kick()
    env.ms.denyDevice(userCode, '名字对不上，请用真名重新申请')
    await waitFor(() => env!.store.loadApproval()?.status === 'denied', '记下拒绝')
    expect(env.store.loadApproval()).toMatchObject({ status: 'denied', reason: '名字对不上，请用真名重新申请' })
    expect(done).not.toHaveBeenCalled()
    const polls = env.ms.requests.filter(r => r.path === '/v1/device/token').length
    await new Promise(r => setTimeout(r, 150))
    expect(env.ms.requests.filter(r => r.path === '/v1/device/token').length).toBe(polls) // 有结果就停
  })

  it('拒绝没写理由：状态是 denied，没有 reason', async () => {
    env = await makeEnv({ login: false })
    const { userCode } = await submit(env)
    watch(env, vi.fn()).kick()
    env.ms.denyDevice(userCode)
    await waitFor(() => env!.store.loadApproval()?.status === 'denied', '记下拒绝')
    expect(env.store.loadApproval()).not.toHaveProperty('reason')
  })

  it('过期：到了过期时间就不等了；母舰说过期（410）也一样', async () => {
    env = await makeEnv({ login: false })
    await submit(env, { expiresAt: Date.now() - 1 })
    watch(env, vi.fn()).kick()
    await waitFor(() => env!.store.loadApproval()?.status === 'expired', '到期')
    await watcher!.stop()
    // 设备码母舰不认（过期 / 不存在）
    env.store.saveApproval({ ...env.store.loadApproval()!, status: 'waiting', deviceCode: 'dc_unknown', expiresAt: Date.now() + 600_000 })
    watch(env, vi.fn()).kick()
    await waitFor(() => env!.store.loadApproval()?.status === 'expired', '母舰说过期')
  })

  it('令牌已经领走过（410 already_delivered）：状态是 delivered，和过期分开说', async () => {
    env = await makeEnv({ login: false })
    const { userCode } = await submit(env)
    env.ms.approveDevice(userCode, { botId: 'wang-bot', owner: 'wang' })
    await env.mothership.deviceToken(env.store.loadApproval()!.deviceCode) // 别处已经领走了
    watch(env, vi.fn()).kick()
    await waitFor(() => env!.store.loadApproval()?.status === 'delivered', '记下已领走')
    expect(env.logs.some(l => l.ev === 'approval.already-delivered')).toBe(true)
  })

  it('页面关了、App 重开了也继续等：单子在 stateDir 里，新的轮询接着等，批准后照样收尾', async () => {
    env = await makeEnv({ login: false })
    const { userCode } = await submit(env)
    const first = watch(env, vi.fn())
    first.kick()
    await new Promise(r => setTimeout(r, 60))
    await first.stop() // 关 App
    const done = vi.fn()
    env.ms.approveDevice(userCode, { botId: 'wang-bot', owner: 'wang' }) // 关着的时候被批准了
    watch(env, done).kick() // 重开 App：插件启动时 kick
    await waitFor(() => done.mock.calls.length === 1, '重开后接着拿到结果')
  })

  it('母舰暂时连不上：退避重试，不改单子；恢复后批准照样拿到', async () => {
    env = await makeEnv({ login: false })
    const { userCode, approval } = await submit(env)
    let down = true
    const flaky: typeof fetch = async (input, init) => {
      if (down) throw new TypeError('fetch failed')
      return fetch(input, init)
    }
    const done = vi.fn()
    watch(env, done, { fetch: flaky }).kick()
    await new Promise(r => setTimeout(r, 200))
    expect(env.store.loadApproval()).toEqual(approval) // 单子没动
    expect(env.logs.filter(l => l.ev === 'approval.poll-failed')).toHaveLength(1) // 只记一次
    env.ms.approveDevice(userCode, { botId: 'wang-bot', owner: 'wang' })
    down = false
    await waitFor(() => done.mock.calls.length === 1, '恢复后拿到令牌', 4000)
  })

  it('没有单子 / 单子已有结果：什么也不做；新提交后 kick 就开始', async () => {
    env = await makeEnv({ login: false })
    const done = vi.fn()
    const w = watch(env, done)
    w.kick()
    await new Promise(r => setTimeout(r, 80))
    expect(env.ms.requests.filter(r => r.path === '/v1/device/token')).toHaveLength(0)
    const { userCode } = await submit(env)
    w.kick()
    env.ms.approveDevice(userCode, { botId: 'wang-bot', owner: 'wang' })
    await waitFor(() => done.mock.calls.length === 1, '新提交的也能等到')
  })
})
