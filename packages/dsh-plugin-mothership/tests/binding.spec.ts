import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DsBotClient } from '../src/dsbot.ts'
import { readSecretValue } from '../src/dsfiles.ts'
import { BOT, fastSettings, makeEnv, sleep, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

const pushRequests = (e: Env) => e.ms.requests.filter(r => r.path === '/v1/push')
const phase = (e: Env) => e.binding!.status().phase

describe('推送长连接 + 租约', () => {
  it('用令牌和实例编号连上 /v1/push（同时占租约），ask → 任务、answer → 对话', async () => {
    env = await makeEnv()
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    const req = pushRequests(env)[0]!
    expect(req.token).toBe(env.creds.token)
    expect(req.instance).toBe('inst-test')
    expect(env.ms.leaseHolder(BOT.mother)).toBe('inst-test')

    env.ms.ring(BOT.mother, { id: 'm1', kind: 'ask', from: 'dev-bob', workItem: 'REQ-1' })
    await waitFor(() => env!.ds.sent.length === 1, '任务唤醒')
    expect(env.ds.sent[0]).toMatchObject({ botId: 'bot-1', mode: 'task' })

    env.ms.ring(BOT.mother, { id: 'm2', kind: 'answer', from: 'dev-bob' })
    await waitFor(() => env!.ds.sent.length === 2, '对话通知')
    expect(env.ds.sent[1]).toMatchObject({ mode: 'chat' })
    // 令牌绝不进日志
    expect(JSON.stringify(env.logs)).not.toContain(env.creds.token)
  })

  it('断线（母舰重启、网络抖动）：指数退避重连，同一个实例编号重新拿租约，之后的消息照常唤醒', async () => {
    env = await makeEnv()
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    env.ms.dropPush(BOT.mother)
    await waitFor(() => pushRequests(env!).length >= 2 && phase(env!) === 'online' && env!.ms.pushConnections(BOT.mother) === 1, '重连')
    expect(pushRequests(env).map(r => r.instance)).toEqual(['inst-test', 'inst-test'])
    env.ms.ring(BOT.mother, { id: 'm1', kind: 'ask' })
    await waitFor(() => env!.ds.sent.length === 1, '重连后的唤醒')
    expect(env.logs.some(l => l.ev === 'disconnected' || l.ev === 'connect.error')).toBe(true)
  })

  it('母舰一直连不上：退避重试，不崩；恢复后接上', async () => {
    env = await makeEnv()
    env.ms.failNext('/v1/push', 503, 3)
    env.start()
    await waitFor(() => phase(env!) === 'online', '重试后上线')
    expect(pushRequests(env).length).toBeGreaterThanOrEqual(4)
    expect(env.logs.filter(l => l.ev === 'connect.failed')).toHaveLength(3)
  })

  it('别的实例占着租约（409）：不抢，等到期；释放后接上；期间不唤醒', async () => {
    env = await makeEnv()
    env.ms.setLeaseHolder(BOT.mother, 'someone-else')
    env.start()
    await waitFor(() => phase(env!) === 'lease-held', '租约被占')
    await sleep(150)
    expect(env.ms.leaseHolder(BOT.mother)).toBe('someone-else')
    expect(env.ds.sent).toHaveLength(0)
    env.ms.setLeaseHolder(BOT.mother, undefined)
    await waitFor(() => phase(env!) === 'online', '租约释放后上线')
    expect(env.ms.leaseHolder(BOT.mother)).toBe('inst-test')
  })

  it('停止：关掉长连接，不再重连', async () => {
    env = await makeEnv()
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    await env.binding!.stop()
    await waitFor(() => env!.ms.pushConnections(BOT.mother) === 0, '连接关闭')
    const n = pushRequests(env).length
    await sleep(150)
    expect(pushRequests(env)).toHaveLength(n)
    expect(phase(env)).toBe('stopped')
  })
})

describe('吊销后停止', () => {
  it('母舰吊销令牌：停止这个绑定、记下原因、不再重连；重启插件也不再连；重新 login 后恢复', async () => {
    env = await makeEnv()
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    env.ms.revokeBot(BOT.mother)
    await waitFor(() => phase(env!) === 'revoked', '识别出吊销')
    const n = pushRequests(env).length
    await sleep(200)
    expect(pushRequests(env)).toHaveLength(n) // 停了：没有再试
    const c = env.store.loadCredentials(BOT.local)!
    expect(c.revokedAt).toBeTruthy()
    expect(env.logs.find(l => l.ev === 'binding.revoked')?.hint).toContain('login')

    // 重启插件：看到凭据里记着「已吊销」，一个请求都不发
    await env.binding!.stop()
    const before = env.ms.requests.length
    env.start()
    await waitFor(() => phase(env!) === 'revoked', '重启后仍是吊销状态')
    await sleep(150)
    expect(env.ms.requests.length).toBe(before)

    // 管理员重新批准，login 写了新凭据（没有 revokedAt）→ 自动接上
    const token = env.ms.issue(BOT.mother, { owner: 'alice' })
    env.store.saveCredentials({ ...env.creds, token, issuedAt: new Date().toISOString() })
    await waitFor(() => phase(env!) === 'online', '重新登录后上线')
    expect(pushRequests(env).at(-1)!.token).toBe(token)
  })

  it('续期时被拒（401）也算吊销', async () => {
    env = await makeEnv({ ttlMs: 5 * 60_000 })
    env.store.saveCredentials({ ...env.creds, issuedAt: new Date(Date.now() - 55 * 60_000).toISOString() })
    env.ms.revokeBot(BOT.mother) // 令牌已被吊销，但插件还不知道
    env.start()
    await waitFor(() => phase(env!) === 'revoked', '续期 401 → 吊销')
    expect(env.store.loadCredentials(BOT.local)?.revokedAt).toBeTruthy()
  })
})

describe('令牌续期 + 放进 DS Bot Secrets', () => {
  it('快到期时自动 POST /v1/token/refresh，新令牌存进凭据并更新 Secrets 里那份', async () => {
    env = await makeEnv({ ttlMs: 5 * 60_000 })
    const old = env.creds.token
    env.store.saveCredentials({ ...env.creds, issuedAt: new Date(Date.now() - 55 * 60_000).toISOString() }) // 寿命 60 分钟，只剩 5 分钟 < 1/3
    env.start()
    await waitFor(() => env!.ms.tokenRefreshes() === 1, '续期')
    await waitFor(() => env!.store.loadCredentials(BOT.local)!.token !== old, '凭据里换成新令牌')
    const fresh = env.store.loadCredentials(BOT.local)!
    expect(Date.parse(fresh.expiresAt!)).toBeGreaterThan(Date.now() + 20 * 86_400_000)
    await waitFor(() => readSecretValue(env!.dsHome, BOT.secret) === fresh.token, 'Secrets 里是新令牌')
    await waitFor(() => phase(env!) === 'online', '用新令牌上线')
    expect(env.ms.requests.filter(r => r.path === '/v1/push').every(r => r.token === fresh.token || r.token === old)).toBe(true)
    await env.binding!.tick()
    expect(env.ms.tokenRefreshes()).toBe(1) // 续完不再续，启动和 ready 同时触发也只续一次
    expect(env.store.loadCredentials(BOT.local)?.instancePid).toBe(process.pid) // 续期没有把实例记录覆盖回旧的
  })

  it('没到期不续期', async () => {
    env = await makeEnv()
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    await env.binding!.tick()
    expect(env.ms.tokenRefreshes()).toBe(0)
  })

  it('启动时把令牌写进 Secrets（scope 只有这个 bot，值是令牌本身）；有人改坏了会自愈', async () => {
    env = await makeEnv()
    env.start({ settings: fastSettings({ mirrorCheckMs: 60 }) })
    await waitFor(() => readSecretValue(env!.dsHome, BOT.secret) === env!.creds.token, 'Secrets 写入')
    const file = JSON.parse(readFileSync(join(env.dsHome, 'secrets.json'), 'utf8'))
    expect(file.secrets[0]).toMatchObject({ name: BOT.secret, scope: ['bot-1'] })
    // 宿主用旧内存副本覆盖了文件：定时核对发现不一致，改回来
    file.secrets[0].value = 'stale-value'
    writeFileSync(join(env.dsHome, 'secrets.json'), JSON.stringify(file))
    await waitFor(() => readSecretValue(env!.dsHome, BOT.secret) === env!.creds.token, 'Secrets 自愈')
  })

  it('DS Bot 的本机 API 还没起来（它通常比插件晚几秒）：先等它（不记失败），起来后自动写入 Secrets', async () => {
    env = await makeEnv()
    let calls = 0
    const flaky = new DsBotClient({ apiUrl: env.ds.url, apiToken: () => env!.ds.token, fetch: (input, init) => (++calls <= 2 ? Promise.reject(new TypeError('fetch failed')) : fetch(input, init)) })
    env.start({ dsBot: flaky })
    await waitFor(() => readSecretValue(env!.dsHome, BOT.secret) === env!.creds.token, '稍后写入 Secrets')
    expect(env.logs.some(l => l.ev === 'ds-api.waiting')).toBe(true)
    expect(env.logs.filter(l => l.ev === 'mirror.deferred' || l.ev === 'job.failed')).toEqual([]) // 等它起来不算失败
  })

  it('DS Bot 里一直找不到这个 bot：重试间隔越来越长，mirror.deferred 日志只在第 1、2、4、8… 次写（不是每次重试都写）', async () => {
    env = await makeEnv()
    const missing = new DsBotClient({ apiUrl: env.ds.url, apiToken: () => env!.ds.token })
    missing.resolveBot = () => Promise.reject(new Error('找不到这个 bot'))
    env.start({ dsBot: missing, settings: fastSettings({ mirrorRetryMs: 5 }) })
    await waitFor(() => env!.logs.some(l => l.ev === 'mirror.deferred' && l.attempt === 8), '试了 8 次')
    await sleep(100)
    const attempts = env.logs.filter(l => l.ev === 'mirror.deferred').map(l => l.attempt)
    expect(attempts.slice(0, 4)).toEqual([1, 2, 4, 8])
    expect(attempts.every(a => ((a as number) & ((a as number) - 1)) === 0)).toBe(true)
  })

  it('Secrets 开了静态加密：写不了，只记一次日志，绑定照常工作', async () => {
    env = await makeEnv()
    writeFileSync(join(env.dsHome, 'secrets.json'), JSON.stringify({ version: 1, encrypted: true, ciphertext: 'x' }))
    env.start({ settings: fastSettings({ mirrorCheckMs: 50 }) })
    await waitFor(() => phase(env!) === 'online', '上线')
    await sleep(200)
    expect(env.logs.filter(l => l.ev === 'mirror.failed')).toHaveLength(1)
  })
})

describe('登录状态', () => {
  it('还没登录：等着；login 写了凭据就自动接上（不用重启 DSH）', async () => {
    env = await makeEnv({ login: false })
    env.start()
    await waitFor(() => phase(env!) === 'no-credentials', '等登录')
    expect(env.ms.requests).toHaveLength(0)
    env.store.saveCredentials(env.creds)
    await waitFor(() => phase(env!) === 'online', '登录后上线')
  })

  it('凭据是为另一个母舰登录的：不连，说明原因', async () => {
    env = await makeEnv()
    env.store.saveCredentials({ ...env.creds, mothershipUrl: 'http://other.example' })
    env.start()
    await waitFor(() => phase(env!) === 'no-credentials', '地址不一致')
    expect(env.binding!.status().lastError).toContain('other.example')
    expect(env.ms.requests).toHaveLength(0)
  })

  it('运行中凭据被换（重新 login）：用新令牌重连', async () => {
    env = await makeEnv()
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    const token = env.ms.issue(BOT.mother, { owner: 'alice' })
    env.store.saveCredentials({ ...env.creds, token, issuedAt: new Date().toISOString() })
    await waitFor(() => pushRequests(env!).some(r => r.token === token), '用新令牌重连')
  })
})

describe('个人记忆推送（持有租约的实例）', () => {
  it('只推 scope=bot:<自己> 的新增行，带租约实例编号；增量；别的范围不推', async () => {
    env = await makeEnv()
    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: '评审先看测试', topic: '评审习惯' })
    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: '迁移脚本要回滚', topic: '规范' })
    env.ds.humanWrite({ scope: 'bot:bot-2', op: 'add', text: '别人的记忆' })
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '团队的记忆' })
    env.start({ teamCarrier: false })
    await waitFor(() => env!.ms.journal(BOT.mother).length === 2, '推上去两行')
    const posts = env.ms.requests.filter(r => r.path === '/v1/sync/journal' && r.method === 'POST')
    expect(posts.every(p => p.instance === 'inst-test' && p.token === env!.creds.token)).toBe(true)
    expect(env.ms.journal(BOT.mother).map(r => r.scope)).toEqual(['bot:bot-1', 'bot:bot-1'])

    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'replace', before: '评审先看测试', text: '评审先看测试和空值', topic: '评审习惯' })
    await env.binding!.tick()
    expect(env.ms.journal(BOT.mother)).toHaveLength(3)
    const count = env.ms.requests.filter(r => r.path === '/v1/sync/journal').length
    await env.binding!.tick() // 没有新行：不再请求
    expect(env.ms.requests.filter(r => r.path === '/v1/sync/journal')).toHaveLength(count)
  })

  it('游标存在状态文件里：重启后不重复推送旧行', async () => {
    env = await makeEnv()
    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: 'a' })
    env.start({ teamCarrier: false })
    await waitFor(() => env!.ms.journal(BOT.mother).length === 1, '首次推送')
    await env.binding!.stop()
    const posts = () => env!.ms.requests.filter(r => r.path === '/v1/sync/journal' && r.method === 'POST').length
    const n = posts()
    env.start({ teamCarrier: false })
    await waitFor(() => phase(env!) === 'online', '重启后上线')
    await env.binding!.tick()
    expect(posts()).toBe(n)
    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: 'b' })
    await env.binding!.tick()
    expect(env.ms.journal(BOT.mother)).toHaveLength(2)
  })

  it('没拿到租约（推送没上线）就不推', async () => {
    env = await makeEnv()
    env.ms.setLeaseHolder(BOT.mother, 'someone-else')
    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: 'a' })
    env.start({ teamCarrier: false })
    await waitFor(() => phase(env!) === 'lease-held', '租约被占')
    await env.binding!.tick()
    expect(env.ms.requests.filter(r => r.path === '/v1/sync/journal')).toHaveLength(0)
  })
})

describe('旧任务清理', () => {
  it('取消自己起的、卡住太久的任务；已结束的从记录里去掉；别人起的任务不碰', async () => {
    env = await makeEnv({ settings: fastSettings({ janitor: { intervalMs: 3_600_000, staleRunMs: 1000 } }) })
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    env.ms.ring(BOT.mother, { id: 'm1', kind: 'ask' })
    await waitFor(() => env!.ds.sent.length === 1, '起了一个任务')
    // 别人通过同一个 API 令牌起的任务（不在 ownRuns 里）
    env.ds.runs.push({ runId: 'run_foreign', mode: 'task', status: 'running', createdAt: new Date(0).toISOString(), target: { id: 'bot-1' } })
    // 把自己的任务记录改成 1 小时前起的
    const st = env.store.loadState(BOT.local)
    expect(st.ownRuns).toHaveLength(1)
    st.ownRuns[0]!.at = new Date(Date.now() - 3600_000).toISOString()
    env.store.saveState(BOT.local, st)
    await env.binding!.tick()
    expect(env.ds.cancelled).toEqual([st.ownRuns[0]!.runId])
    expect(env.ds.cancelled).not.toContain('run_foreign')
    await env.binding!.tick() // 下一轮：已经是 stopped，从记录里去掉
    expect(env.store.loadState(BOT.local).ownRuns).toHaveLength(0)
  })

  it('等人回应（waiting_human）的任务不取消', async () => {
    env = await makeEnv({ settings: fastSettings({ janitor: { intervalMs: 3_600_000, staleRunMs: 1000 } }) })
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    env.ms.ring(BOT.mother, { id: 'm1', kind: 'ask' })
    await waitFor(() => env!.ds.sent.length === 1, '起了一个任务')
    env.ds.runs[0]!.status = 'waiting_human'
    const st = env.store.loadState(BOT.local)
    st.ownRuns[0]!.at = new Date(Date.now() - 3600_000).toISOString()
    env.store.saveState(BOT.local, st)
    await env.binding!.tick()
    expect(env.ds.cancelled).toEqual([])
  })
})
