import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import { TeamMemorySync } from '../src/team-memory.ts'
import type { TeamProposal } from '../src/types.ts'
import { BOT, makeEnv, sleep, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

/** 方案 15.3「12-01 补充」：description、proposals 的 key / duplicate、entries 的 proposalId / via、状态码、external。 */

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

const makeTeam = (e: Env): TeamMemorySync =>
  new TeamMemorySync({ store: e.store, stateKey: BOT.local, motherBotId: BOT.mother, owner: 'alice', dsHome: e.dsHome, ds: e.dsClient, dsBotId: async () => BOT.localId, mothership: e.mothership, getToken: () => e.creds.token, proposeExisting: false, log: x => e.logs.push(x) })
const texts = (e: Env) => e.ds.teamMemory().map(x => x.text)
const state = (e: Env) => e.store.loadState(BOT.local)
const lastJournalId = (e: Env) => (JSON.parse(readFileSync(e.ds.journalPath, 'utf8').trim().split('\n').at(-1)!) as { id: string }).id

describe('提议响应的 key / duplicate / proposalId（防回环：本机刚提议的那条，母舰下发时对上，不再写一遍）', () => {
  it('提议生效：响应里的 key 立刻写进对照表（不用等下一次拉取）；记下 proposalId', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '刚提议的', topic: '规范' })
    await team.propose()
    const entry = env.ms.team.entries[0]!
    expect(entry.proposalId).toMatch(/^p\d+$/)
    expect(entry.via).toBe(BOT.mother)
    const st = state(env)
    expect(st.teamMap[entry.key]).toMatchObject({ topic: '规范', text: '刚提议的' }) // 没有 pull 过，已经对上了
    expect(st.teamProposals[entry.proposalId!]).toMatchObject({ op: 'add', text: '刚提议的', key: entry.key })
  })

  it('母舰下发自己提议的那条：按 proposalId / key 对上，不再写本机；proposalId 从待下发里划掉', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '往返的' })
    await team.propose()
    const writesBefore = readFileSync(env.ds.journalPath, 'utf8').trim().split('\n').length
    expect(await team.pull()).toBe(0)
    expect(readFileSync(env.ds.journalPath, 'utf8').trim().split('\n')).toHaveLength(writesBefore) // 本机一行都没多写
    expect(texts(env)).toEqual(['往返的'])
    expect(Object.keys(state(env).teamProposals)).toEqual([]) // 下发过了，划掉
  })

  it('bot 提议待批准（key 为 null）：批准后下发，审批人改过正文也只对上本机那条，不会再写一份（只靠正文对不上，靠 proposalId）', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: 'bot 总结的规范', actor: BOT.localId, actorName: '审核员' })
    await team.propose()
    const p = env.ms.team.proposals[0]!
    expect(p.status).toBe('pending')
    expect(p.key).toBeNull()
    expect(state(env).teamProposals[p.id]).toMatchObject({ key: null, text: 'bot 总结的规范' })
    env.ms.approveProposal(p.id, { text: 'bot 总结的规范（审批人润色）' })
    await team.pull()
    expect(texts(env)).toEqual(['bot 总结的规范']) // 没有多出一条润色版
    const st = state(env)
    const key = env.ms.team.entries[0]!.key
    expect(st.teamMap[key]).toMatchObject({ text: 'bot 总结的规范' }) // 对照指向本机那条，之后本机改它还能带上 key
    expect(st.teamProposals[p.id]).toBeUndefined()
  })

  it('别人提议的（proposalId 我们不认识）：照常写进本机', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    env.ms.addTeamEntry({ op: 'add', key: 'k9', text: '别人的', proposalId: 'p-other', via: 'dev-bob' })
    expect(await team.pull()).toBe(1)
    expect(texts(env)).toEqual(['别人的'])
  })

  it('母舰重复下发同一个 key + 同样正文：不重复写', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: 'a' })
    await team.pull()
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: 'a' })
    expect(await team.pull()).toBe(0)
    expect(texts(env)).toEqual(['a'])
  })

  it('duplicate: true（同一个 Idempotency-Key 重复提交：比如上次提交了、游标没存住就崩溃）：返回第一次的结果，插件照常记录，母舰只有一条', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '崩溃前已经提交过' })
    const rowId = lastJournalId(env)
    const proposal: TeamProposal = { space: 'team', op: 'add', text: '崩溃前已经提交过', source: { kind: 'person', id: 'alice' }, localRef: rowId }
    const first = await env.mothership.teamPropose(env.creds.token, proposal, `team-${BOT.mother}-${rowId}`) // 上一次进程提交了
    expect(first.duplicate).toBeUndefined()
    expect(await team.propose()).toBe(1) // 重启后又提交一次
    const again = env.logs.find(l => l.ev === 'memory.team.proposal')
    expect(again).toMatchObject({ status: 'applied', duplicate: true, key: first.key })
    expect(env.ms.team.entries).toHaveLength(1)
    expect(state(env).teamMap[first.key!]).toMatchObject({ text: '崩溃前已经提交过' })
  })

  it('提议里同一个 Idempotency-Key 内容不同：409，记下来跳过，不重试', async () => {
    env = await makeEnv()
    const base = { space: 'team' as const, op: 'add' as const, text: 'x', source: { kind: 'person' as const, id: 'alice' }, localRef: 'r1' }
    await env.mothership.teamPropose(env.creds.token, base, 'same-key')
    await expect(env.mothership.teamPropose(env.creds.token, { ...base, text: 'y' }, 'same-key')).rejects.toMatchObject({ status: 409, permanent: true })
  })

  it('母舰规则拒绝（200 + rejected + reason，包括 key 不存在）：记日志和原因，不重试，游标往前走', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: '共享的' })
    await team.pull()
    env.ms.addTeamEntry({ op: 'remove', key: 'k1' }) // 母舰那边已经删了；本机还不知道，本机改它 → 母舰回 key 不存在
    env.ds.humanWrite({ scope: 'team', op: 'replace', before: '共享的', text: '共享的（改）' })
    expect(await team.propose()).toBe(1)
    expect(state(env).rejected).toMatchObject([{ reason: 'key 不存在' }])
    expect(await team.propose()).toBe(0)
  })
})

describe('状态码', () => {
  it('提议 429（每天超限）：退避、不抛错、游标不动；退避期间不再请求；窗口过去后补提议；拉取不受影响', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ms.setProposalLimit(1)
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '第一条' })
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '第二条' })
    expect(await team.propose()).toBe(1) // 第二条回 429
    expect(env.logs.some(l => l.ev === 'memory.team.proposal-rate-limited')).toBe(true)
    const n = env.ms.requests.filter(r => r.path === '/v1/memory/team/proposals').length
    expect(await team.propose()).toBe(0) // 退避中：不请求
    expect(env.ms.requests.filter(r => r.path === '/v1/memory/team/proposals')).toHaveLength(n)
    env.ms.addTeamEntry({ op: 'add', key: 'kx', text: '别人的' })
    expect(await team.pull()).toBe(1) // 拉取不受提议限速影响
    env.ms.setProposalLimit(undefined)
    await sleep(1100) // retry-after: 1
    expect(await team.propose()).toBe(1)
    expect(env.ms.team.entries.map(e => e.text)).toEqual(['第一条', '别人的', '第二条'])
  })

  it('提议 400（格式错）：记下，跳过，不卡住后面的', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '格式错的' })
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '正常的' })
    env.ms.failNext('/v1/memory/team/proposals', 400)
    expect(await team.propose()).toBe(1)
    expect(state(env).rejected).toHaveLength(1)
    expect(env.ms.team.entries.map(e => e.text)).toEqual(['正常的'])
  })

  it('拉取 429：暂停到 retry-after，记一次日志，不刷失败', async () => {
    env = await makeEnv()
    env.ms.failNext('/v1/memory/team', 429, 1, 2)
    env.start()
    await waitFor(() => env!.logs.some(l => l.ev === 'memory.team.rate-limited'), '识别出限速')
    await env.binding!.tick()
    expect(env.logs.filter(l => l.ev === 'job.failed')).toHaveLength(0)
    expect(env.logs.filter(l => l.ev === 'memory.team.rate-limited')).toHaveLength(1)
    expect(env.logs.find(l => l.ev === 'memory.team.rate-limited')!.waitMs).toBeGreaterThan(1000)
  })

  it('拉取 403（令牌没有团队记忆权限）：暂停 1 小时，说清楚原因，个人记忆照常', async () => {
    env = await makeEnv()
    env.ms.failNext('/v1/memory/team', 403)
    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: '个人的' })
    env.start()
    await waitFor(() => env!.logs.some(l => l.ev === 'memory.team.forbidden'), '识别出 403')
    expect(String(env.logs.find(l => l.ev === 'memory.team.forbidden')!.hint)).toContain('external')
    await waitFor(() => env!.ms.journal(BOT.mother).length === 1, '个人记忆照常推送')
    expect(env.logs.filter(l => l.ev === 'job.failed')).toHaveLength(0)
  })

  it('external 令牌：团队记忆一律 403（母舰按约定），插件一开始就不碰团队记忆，只记一次日志；个人记忆照常', async () => {
    env = await makeEnv()
    const token = env.ms.issue(BOT.mother, { owner: 'alice', trust: 'external' })
    env.store.saveCredentials({ ...env.creds, token, trust: 'external' })
    env.ds.humanWrite({ scope: 'team', op: 'add', text: 'external 写了也不会提议' })
    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: '个人的' })
    env.start()
    await waitFor(() => env!.ms.journal(BOT.mother).length === 1, '个人记忆照常推送')
    await env.binding!.tick()
    expect(env.ms.requests.filter(r => r.path.startsWith('/v1/memory/team'))).toHaveLength(0)
    expect(env.logs.filter(l => l.ev === 'memory.team.disabled')).toHaveLength(1)
    // 对照：同一个令牌直接去拿，母舰回 403
    await expect(env.mothership.teamPull(token, 0)).rejects.toMatchObject({ status: 403 })
  })

  it('续期 409（手里是宽限期里的旧令牌，新令牌没保存下来）：说清楚下一步，不反复重试，绑定照常工作到旧令牌失效', async () => {
    env = await makeEnv({ ttlMs: 5 * 60_000 })
    env.store.saveCredentials({ ...env.creds, issuedAt: new Date(Date.now() - 55 * 60_000).toISOString() })
    await env.mothership.refresh(env.creds.token) // 上一次进程续期成功了，但新令牌没来得及存
    env.start()
    await waitFor(() => env!.logs.some(l => l.ev === 'token.refresh-conflict'), '识别出 409')
    expect(String(env.logs.find(l => l.ev === 'token.refresh-conflict')!.hint)).toContain('login')
    await waitFor(() => env!.binding!.status().phase === 'online', '旧令牌在宽限期里还能连')
    await env.binding!.tick()
    await env.binding!.tick()
    expect(env.ms.requests.filter(r => r.path === '/v1/token/refresh')).toHaveLength(2) // 一次是上面手动的，一次是插件的；之后不再试
    expect(env.logs.filter(l => l.ev === 'job.failed')).toHaveLength(0)
  })
})

describe('设备码登录的补充', () => {
  const run = async (e: Env, args: string[], onPoll?: () => void) => {
    const out: string[] = []
    const err: string[] = []
    const code = await runCli([...args, '--mothership', e.ms.url, '--state-dir', e.stateDir, '--ds-home', e.dsHome, '--ds-api', e.ds.url], { out: l => out.push(l), err: l => err.push(l), env: {}, sleep: async () => onPoll?.() })
    return { code, out: out.join('\n'), err: err.join('\n') }
  }
  const approve = (e: Env) => () => {
    const p = e.ms.pendingDevices()[0]
    if (p) e.ms.approveDevice(p.userCode, { botId: BOT.mother, owner: 'alice', role: 'assistant' })
  }

  it('device/start 带 description：默认取 DS Bot 里这个 bot 的角色说明；--description 覆盖；太长截断、换行压成空格', async () => {
    env = await makeEnv({ login: false })
    const seen: Array<string | undefined> = []
    const approveAndRecord = () => {
      seen.push(env!.ms.pendingDevices()[0]?.description)
      approve(env!)()
    }
    expect((await run(env, ['login', '--bot', BOT.local, '--as', BOT.mother], approveAndRecord)).code).toBe(0)
    expect(seen[0]).toBe(BOT.role)
    expect((env.ms.requests.find(r => r.path === '/v1/device/start')!.body as { description: string }).description).toBe(BOT.role)

    env.store.deleteCredentials(BOT.local)
    expect((await run(env, ['login', '--bot', BOT.local, '--description', '审核 MR\n并回答问询'], approveAndRecord)).code).toBe(0)
    expect(seen[1]).toBe('审核 MR 并回答问询')

    env.store.deleteCredentials(BOT.local)
    await run(env, ['login', '--bot', BOT.local, '--description', 'x'.repeat(500)], approveAndRecord)
    expect(seen[2]).toHaveLength(200)
  })

  it('device/token 429（被限速）：多等一会儿（至少 interval 的 2 倍）再轮询，不放弃', async () => {
    env = await makeEnv({ login: false })
    env.ms.failNext('/v1/device/token', 429, 2, 1)
    const waits: number[] = []
    const out: string[] = []
    let polls = 0
    const code = await runCli(['login', '--bot', BOT.local, '--mothership', env.ms.url, '--state-dir', env.stateDir, '--ds-home', env.dsHome], {
      out: l => out.push(l),
      err: () => {},
      env: {},
      sleep: async ms => {
        waits.push(ms)
        if (++polls === 4) approve(env!)()
      }
    })
    expect(code).toBe(0)
    expect(waits).toEqual([1000, 2000, 1000, 2000, 1000]) // 每轮先等 interval（1 秒）再轮询；两次 429 之后各多等 max(retry-after 1 s, interval×2 = 2 s)；最后一轮的轮询拿到批准
  })

  it('令牌已经领走过（410）：说清楚「只返回一次」，让用户重新 login', async () => {
    env = await makeEnv({ login: false })
    const start = await env.mothership.deviceStart({ client: { name: 'x', version: '1' }, localBotId: BOT.localId, displayName: BOT.local })
    env.ms.approveDevice(env.ms.pendingDevices()[0]!.userCode, { botId: BOT.mother, owner: 'alice' })
    expect((await env.mothership.deviceToken(start.deviceCode)).kind).toBe('approved')
    expect((await env.mothership.deviceToken(start.deviceCode)).kind).toBe('expired') // 已经领过
    // login 命令里遇到 410：提示里写了「领走过」
    env.ms.failNext('/v1/device/token', 410)
    const r = await run(env, ['login', '--bot', BOT.local])
    expect(r.code).toBe(1)
    expect(r.err).toContain('领走过')
  })

  it('device/start 被限速（429）：提示等多久再试，不是一串 HTTP 错误', async () => {
    env = await makeEnv({ login: false })
    env.ms.failNext('/v1/device/start', 429, 1, 30)
    const r = await run(env, ['login', '--bot', BOT.local])
    expect(r.code).toBe(1)
    expect(r.err).toContain('限速')
    expect(r.err).toContain('30 秒')
  })
})
