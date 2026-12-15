import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ApiError, ServiceClient } from '../src/client.ts'
import { DEFAULT_TUNING, createBot } from '../src/framework.ts'
import type { RoleHandler } from '../src/framework.ts'
import { makeLog } from '../src/log.ts'
import { startFakeMothership } from './fake-mothership.ts'
import type { FakeMothership } from './fake-mothership.ts'
import { TOKEN, setupMothership } from './helpers.ts'

let m: FakeMothership
beforeEach(async () => {
  m = await startFakeMothership()
  setupMothership(m)
})
afterEach(() => m.close())

const content = (outcome = 'merged'): Record<string, unknown> => ({ outcome, reason: 'ok', by: 'relay-merge', mr: 'mr-7', sourceSha: 'a1b2c3d4e5f6', targetBranch: 'dev-test', mergedSha: 'b2c3d4e5f6a1' })
const REF = { repo: 'toy', mrId: 'mr-7', sourceSha: 'a1b2c3d4e5f6' }
const okHandler = (onHandle?: () => void): RoleHandler => ({ role: 'merge', handle: async () => (onHandle?.(), { type: 'merge', ref: REF, content: content() }) })

function mk(handler: RoleHandler, tuning = {}, push = false) {
  const lines: string[] = []
  const log = makeLog(l => lines.push(l), () => [TOKEN])
  return { bot: createBot({ client: new ServiceClient({ url: m.url, token: TOKEN }), handler, log, tuning: { retryMs: 1, ...tuning }, push }), lines }
}

describe('服务 bot 运行框架 + 假母舰往返', () => {
  it('领待办 → claim → 做事 → 交产物 → transition(done, artifactRefs)；用的是服务令牌', async () => {
    const h = m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    const { bot } = mk(okHandler())
    expect(await bot.tick()).toBe('handled')
    expect(h.state).toBe('done')
    expect(h.history.map(x => x.to)).toEqual(['in_progress', 'done'])
    expect(h.history[1]).toMatchObject({ reason: 'merge 完成', artifactRefs: ['WI-1/merge@v1'] })
    expect(m.artifacts[0]).toMatchObject({ type: 'merge', author: 'relay-merge', round: 1 })
    expect(typeof m.artifacts[0]!.content).toBe('object')
    expect(m.requests.every(r => r.auth === `Bearer ${TOKEN}`)).toBe(true)
    expect(m.requests.every(r => !r.path.includes(TOKEN))).toBe(true) // 令牌不进 URL
    expect(await bot.tick()).toBe('idle')
  })

  it('交产物时带 ref {repo, mrId, sourceSha}；没有 ref 的 deploy / test 被母舰拒绝（和真母舰一样）', async () => {
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    await mk(okHandler()).bot.tick()
    expect(m.artifacts[0]!.mrRef).toEqual(REF)
    const post = (body: Record<string, unknown>) => fetch(`${m.url}/v1/service/artifacts`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ project: 'demo', workItem: 'WI-1', format: 'json', ...body }) })
    const deploy = JSON.stringify({ verdict: 'ok', workItem: 'WI-1', repo: 'toy', sha: 'a1b2c3d4e5f6', env: 'test', version: 'b2c3d4e5f6a1', workItems: ['WI-1'] })
    const noRef = await post({ type: 'deploy', content: deploy })
    expect(noRef.status).toBe(400)
    expect(((await noRef.json()) as { message: string }).message).toContain('必须带 ref')
    expect((await post({ type: 'test', content: deploy })).status).toBe(400)
    expect((await post({ type: 'deploy', content: deploy, ref: { repo: 'toy', mrId: 'mr-7', sourceSha: 'zzz' } })).status).toBe(400)
    expect((await post({ type: 'deploy', content: deploy, ref: REF })).status).toBe(200)
  })

  it('只领自己 role 的交接', async () => {
    const other = m.addHandoff({ role: 'deploy', workItem: 'WI-1' })
    const { bot } = mk(okHandler())
    expect(await bot.tick()).toBe('idle')
    expect(other.state).toBe('routed')
  })

  it('同时只做 1 个：做的时候再 tick 返回 busy；一个 tick 只处理一个', async () => {
    const a = m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    const b = m.addHandoff({ role: 'merge', workItem: 'WI-2' })
    let release!: () => void
    const gate = new Promise<void>(r => (release = r))
    const running: string[] = []
    const handler: RoleHandler = { role: 'merge', handle: async ctx => (running.push(ctx.handoff.id), await gate, { type: 'merge', ref: REF, content: content() }) }
    const { bot } = mk(handler)
    const first = bot.tick()
    await new Promise(r => setTimeout(r, 100))
    expect(await bot.tick()).toBe('busy')
    expect(running).toEqual([a.id])
    release()
    expect(await first).toBe('handled')
    expect(b.state).toBe('routed') // 第二个要等下一轮
    expect(await bot.tick()).toBe('handled')
    expect(b.state).toBe('done')
  })

  it('别人先领走了（claim 409）：跳过，领下一个', async () => {
    const a = m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    const b = m.addHandoff({ role: 'merge', workItem: 'WI-2' })
    const client = new ServiceClient({ url: m.url, token: TOKEN })
    const realList = client.listHandoffs.bind(client)
    client.listHandoffs = async (r, s) => {
      const l = await realList(r, s)
      a.state = 'in_progress' // 列出来之后、认领之前被别人领了
      return l
    }
    const lines: string[] = []
    const bot = createBot({ client, handler: okHandler(), log: e => void lines.push(JSON.stringify(e)), tuning: { retryMs: 1 } })
    expect(await bot.tick()).toBe('handled')
    expect(a.state).toBe('in_progress')
    expect(b.state).toBe('done')
    expect(lines.join()).toContain('claim.lost')
  })

  it('handler 超时：没有失败产物 → 交接 failed，reason 写超时', async () => {
    const h = m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    let aborted = false
    const handler: RoleHandler = { role: 'merge', handle: ctx => new Promise(() => ctx.signal.addEventListener('abort', () => (aborted = true))) }
    const { bot } = mk(handler, { timeoutMs: 150 })
    expect(await bot.tick()).toBe('handled')
    expect(aborted).toBe(true)
    expect(h.state).toBe('failed')
    expect(h.history.at(-1)?.reason).toContain('超时')
    expect(m.artifacts).toHaveLength(0)
  })

  it('handler 抛错 + 有失败产物：产物如实交上去，交接 failed，reason 是原因', async () => {
    const h = m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    const handler: RoleHandler = {
      role: 'merge',
      handle: async () => {
        throw new Error('disk on fire')
      },
      failureArtifact: async (_c, reason) => ({ type: 'merge', ref: REF, content: { ...content('blocked'), mergedSha: undefined, reason } })
    }
    const { bot } = mk(handler)
    await bot.tick()
    expect(h.state).toBe('failed')
    expect(h.history.at(-1)).toMatchObject({ reason: 'disk on fire', artifactRefs: ['WI-1/merge@v1'] })
    expect(m.latest('WI-1', 'merge')?.content).toMatchObject({ outcome: 'blocked', reason: 'disk on fire' })
  })

  it('交产物被母舰拒绝（400）：不重试，交接 failed 并写原因', async () => {
    const h = m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    const { bot } = mk({ role: 'merge', handle: async () => ({ type: 'merge', ref: REF, content: { outcome: 'nonsense', reason: 'x', mr: 'm', by: 'relay-merge' } }) })
    await bot.tick()
    expect(h.state).toBe('failed')
    expect(h.history.at(-1)?.reason).toContain('交产物失败')
    expect(m.requests.filter(r => r.method === 'POST' && r.path === '/v1/service/artifacts')).toHaveLength(1)
  })

  it('母舰抖动（503）：交产物和推进交接各自重试，最后成功', async () => {
    const h = m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    m.failNext.set('POST /v1/service/artifacts', 2)
    m.failNext.set('POST /v1/service/handoffs/', 1) // claim 也抖一次 → tick 报 error，下一轮再来
    const { bot } = mk(okHandler(), { retries: 3 })
    expect(await bot.tick()).toBe('error')
    expect(h.state).toBe('routed')
    expect(await bot.tick()).toBe('handled')
    expect(h.state).toBe('done')
    expect(m.artifacts).toHaveLength(1) // 重试没有多交
  })

  it('母舰长时间不可达（交产物、改状态各失败很多次）：持续退避重试，母舰恢复后把这一棒交上去，先产物后状态', async () => {
    const h = m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    m.failNext.set('POST /v1/service/artifacts', 8)
    m.failNext.set(`POST /v1/service/handoffs/${h.id}/transition`, 8)
    const { bot, lines } = mk(okHandler())
    expect(await bot.tick()).toBe('handled')
    expect(h.state).toBe('done')
    expect(h.history.at(-1)).toMatchObject({ reason: 'merge 完成', artifactRefs: ['WI-1/merge@v1'] })
    expect(m.artifacts).toHaveLength(1)
    expect(lines.join('\n')).not.toContain('artifact.failed')
    expect(lines.join('\n')).not.toContain('transition.failed')
    const posts = m.requests.filter(r => r.method === 'POST' && (r.path === '/v1/service/artifacts' || r.path.endsWith('/transition'))).map(r => (r.path.endsWith('/transition') ? 'transition' : 'artifact'))
    expect(posts.lastIndexOf('artifact')).toBeLessThan(posts.indexOf('transition')) // 产物交上去以后才改状态
  })

  it('网络错误（连不上，不是 HTTP 响应）也按「不可达」持续重试', async () => {
    const h = m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    let down = 6
    const flaky: typeof fetch = async (input, init) => {
      const url = String(input)
      if ((url.endsWith('/v1/service/artifacts') || url.endsWith('/transition')) && init?.method === 'POST' && down-- > 0) throw new TypeError('fetch failed')
      return fetch(input, init)
    }
    const lines: string[] = []
    const bot = createBot({ client: new ServiceClient({ url: m.url, token: TOKEN, fetch: flaky }), handler: okHandler(), log: makeLog(l => lines.push(l), () => [TOKEN]), tuning: { retryMs: 1 } })
    expect(await bot.tick()).toBe('handled')
    expect(h.state).toBe('done')
    expect(m.artifacts).toHaveLength(1)
  })

  it('总时长有上限：一直不可达就在上限到了以后放弃，不会无限重试', async () => {
    const h = m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    m.failNext.set('POST /v1/service/artifacts', 1_000_000)
    m.failNext.set(`POST /v1/service/handoffs/${h.id}/transition`, 1_000_000)
    const { bot, lines } = mk(okHandler(), { retryBudgetMs: 150 })
    const t0 = Date.now()
    expect(await bot.tick()).toBe('handled')
    expect(Date.now() - t0).toBeLessThan(5000)
    expect(h.state).toBe('in_progress') // 交不上去：交接留在原状态，由母舰的超时扫描接手
    expect(lines.join('\n')).toContain('artifact.failed')
    expect(lines.join('\n')).toContain('transition.failed')
  })

  it('默认上限是几分钟，不是几秒', () => {
    expect(DEFAULT_TUNING.retryBudgetMs).toBeGreaterThanOrEqual(3 * 60_000)
  })

  it('重试中收到 stop：马上收手，不等到上限', async () => {
    const h = m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    m.failNext.set('POST /v1/service/artifacts', 1_000_000)
    m.failNext.set(`POST /v1/service/handoffs/${h.id}/transition`, 1_000_000)
    const { bot } = mk(okHandler(), { pollMs: 50, retryMs: 200, retryBudgetMs: 60_000 })
    bot.start()
    await expect.poll(() => m.requests.filter(r => r.path === '/v1/service/artifacts').length, { timeout: 3000 }).toBeGreaterThanOrEqual(1)
    const t0 = Date.now()
    await bot.stop()
    expect(Date.now() - t0).toBeLessThan(3000)
  })

  it('令牌被吊销（401）：tick 报 error，不崩', async () => {
    const lines: string[] = []
    const bot = createBot({ client: new ServiceClient({ url: m.url, token: 'mss_wrong_token_value' }), handler: okHandler(), log: makeLog(l => lines.push(l), () => ['mss_wrong_token_value']), tuning: { retryMs: 1 } })
    expect(await bot.tick()).toBe('error')
    expect(lines.join('\n')).toContain('401')
    expect(lines.join('\n')).not.toContain('mss_wrong_token_value')
  })

  it('日志不记令牌：哪怕令牌出现在错误信息里', async () => {
    const h = m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    const { bot, lines } = mk({
      role: 'merge',
      handle: async () => {
        throw new Error(`request failed with Authorization: Bearer ${TOKEN}`)
      }
    })
    await bot.tick()
    expect(lines.length).toBeGreaterThan(2)
    expect(lines.join('\n')).not.toContain(TOKEN)
    expect(lines.join('\n')).toContain('***')
    expect(h.history.at(-1)?.reason).toContain('request failed')
    expect(h.history.at(-1)?.reason).not.toContain(TOKEN) // 发给母舰的失败原因也抹掉令牌
  })

  it('ApiError 的消息不带令牌和请求头', async () => {
    const client = new ServiceClient({ url: m.url, token: TOKEN })
    const e = await client.listHandoffs('merge').catch(x => x) // merge 没问题
    expect(Array.isArray(e)).toBe(true)
    const bad = await new ServiceClient({ url: m.url, token: 'mss_nope_nope_nope' }).listHandoffs('merge').catch(x => x as ApiError)
    expect(bad).toBeInstanceOf(ApiError)
    expect((bad as ApiError).status).toBe(401)
    expect((bad as ApiError).message).not.toContain('nope_nope')
  })

  it('持续运行：轮询到新交接就处理；stop 干净退出', async () => {
    const { bot } = mk(okHandler(), { pollMs: 50 })
    bot.start()
    const h = m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    await expect.poll(() => h.state, { timeout: 3000 }).toBe('done')
    await bot.stop()
  })

  it('门铃（SSE）：轮询间隔很长，也能马上响应', async () => {
    const { bot } = mk(okHandler(), { pollMs: 60_000, bellRetryMs: 50 }, true)
    bot.start()
    await new Promise(r => setTimeout(r, 300)) // 等门铃连上
    const h = m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    await expect.poll(() => h.state, { timeout: 3000 }).toBe('done')
    await bot.stop()
  })

  it('停止时正在做的任务被中断并如实交接 failed', async () => {
    const h = m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    const handler: RoleHandler = { role: 'merge', handle: ctx => new Promise((_, rej) => ctx.signal.addEventListener('abort', () => rej(new Error('aborted')))) }
    const { bot } = mk(handler, { pollMs: 50 })
    bot.start()
    await expect.poll(() => h.state, { timeout: 3000 }).toBe('in_progress')
    await bot.stop()
    expect(h.state).toBe('failed')
    expect(h.history.at(-1)?.reason).toContain('停止')
  })
})
