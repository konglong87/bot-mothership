import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import { readSecretValue } from '../src/dsfiles.ts'
import { keyOf } from '../src/store.ts'
import { BOT, makeEnv } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

/** 跑一条命令，收集输出。sleep 钩子里模拟管理员批准（或拒绝）。 */
async function cli(e: Env, args: string[], opts: { onPoll?: () => void; extra?: string[] } = {}) {
  const out: string[] = []
  const err: string[] = []
  const code = await runCli([...args, '--mothership', e.ms.url, '--state-dir', e.stateDir, '--ds-home', e.dsHome, '--ds-api', e.ds.url, ...(opts.extra ?? [])], {
    out: l => out.push(l),
    err: l => err.push(l),
    env: { DS_TOK: e.ds.token },
    sleep: async () => opts.onPoll?.()
  })
  return { code, out: out.join('\n'), err: err.join('\n'), all: `${out.join('\n')}\n${err.join('\n')}` }
}

const approve = (e: Env, over: { ttlMs?: number | null } = {}) => () => {
  const p = e.ms.pendingDevices()[0]
  if (p) e.ms.approveDevice(p.userCode, { botId: 'review-alice', owner: 'alice', role: 'review', ...over })
}

describe('login（设备码）', () => {
  it('打印登录码 → 管理员批准 → 令牌存进凭据文件和 DS Bot Secrets，给 bot 挂上母舰能力；令牌不打印', async () => {
    env = await makeEnv({ login: false })
    const r = await cli(env, ['login', '--bot', BOT.local, '--as', 'review-alice'], { onPoll: approve(env) })
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/登录码：ABCD-\d{4}/)
    expect(r.out).toContain('device approve ABCD-')
    expect(r.out).toContain('--bot review-alice')

    const start = env.ms.requests.find(x => x.path === '/v1/device/start')!.body as { client: { name: string }; localBotId: string; wantBotId: string; displayName: string }
    // 本机 bot 叫中文名字（审核员），母舰只收 ASCII 的 localBotId：发的是 DS Bot 里的 bot id，显示名保留中文
    expect(start).toMatchObject({ localBotId: BOT.localId, wantBotId: 'review-alice', displayName: BOT.local, client: { name: 'bot-team-dsh-mothership' } })

    const token = env.ms.tokenOf('review-alice')!
    expect(r.all).not.toContain(token) // 人不经手：任何输出里都没有令牌
    const file = join(env.stateDir, 'bindings', `${keyOf(BOT.local)}.json`)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(env.store.loadCredentials(BOT.local)).toMatchObject({ token, motherBotId: 'review-alice', owner: 'alice', role: 'review', mothershipUrl: env.ms.url })

    // DS Bot Secrets：令牌放进去，只有这个 bot 能用
    expect(readSecretValue(env.dsHome, BOT.secret)).toBe(token)
    expect(JSON.parse(readFileSync(join(env.dsHome, 'secrets.json'), 'utf8')).secrets[0].scope).toEqual(['bot-1'])
    // 能力：streamable-http，令牌用 Secrets 引用，state.json 里没有明文
    const state = JSON.parse(readFileSync(join(env.dsHome, 'state.json'), 'utf8'))
    expect(state.bots['bot-1'].capabilities).toEqual(['mothership'])
    expect(state.capabilities.items.mothership).toMatchObject({ transport: 'streamable-http', url: `${env.ms.url}/mcp`, headers: { Authorization: `Bearer \${DSH_SECRET_${BOT.secret}}` }, approved: true })
    expect(readFileSync(join(env.dsHome, 'state.json'), 'utf8')).not.toContain(token)
    expect(r.out).toContain('全部就绪')
  })

  it('等待期间 pending（428）会继续轮询；轮询间隔用母舰给的 interval', async () => {
    env = await makeEnv({ login: false })
    let polls = 0
    const r = await cli(env, ['login', '--bot', BOT.local], {
      onPoll: () => {
        polls += 1
        if (polls === 3) approve(env!)()
      }
    })
    expect(r.code).toBe(0)
    expect(polls).toBe(3)
    expect(env.ms.requests.filter(x => x.path === '/v1/device/token')).toHaveLength(3)
  })

  it('管理员拒绝：不存凭据、不碰 DS Bot', async () => {
    env = await makeEnv({ login: false })
    const r = await cli(env, ['login', '--bot', BOT.local], { onPoll: () => env!.ms.denyDevice(env!.ms.pendingDevices()[0]!.userCode) })
    expect(r.code).toBe(1)
    expect(r.err).toContain('拒绝')
    expect(env.store.loadCredentials(BOT.local)).toBeUndefined()
    expect(existsSync(join(env.dsHome, 'secrets.json'))).toBe(false)
  })

  it('登录码过期（母舰回 410）：提示重新运行', async () => {
    env = await makeEnv({ login: false })
    env.ms.failNext('/v1/device/token', 410)
    const r = await cli(env, ['login', '--bot', BOT.local])
    expect(r.code).toBe(1)
    expect(r.err).toContain('过期')
  })

  it('DSH 在运行：令牌照样存好、Secrets 写好，但不能挂能力（本机 API 没有改能力的接口）→ 说明下一步；停掉 DSH 后 setup 完成', async () => {
    env = await makeEnv({ login: false })
    writeFileSync(join(env.dsHome, 'state.lock'), JSON.stringify({ pid: process.pid, host: hostname(), token: 'x' }))
    const r = await cli(env, ['login', '--bot', BOT.local, '--as', 'review-alice'], { onPoll: approve(env) })
    expect(r.code).toBe(1)
    expect(r.out).toContain('DSH 正在运行')
    expect(r.out).toContain(`setup --bot ${BOT.local}`)
    expect(env.store.loadCredentials(BOT.local)?.token).toBe(env.ms.tokenOf('review-alice'))
    expect(JSON.parse(readFileSync(join(env.dsHome, 'state.json'), 'utf8')).bots['bot-1'].capabilities).toEqual([])

    rmSync(join(env.dsHome, 'state.lock'))
    const s = await cli(env, ['setup', '--bot', BOT.local])
    expect(s.code).toBe(0)
    expect(JSON.parse(readFileSync(join(env.dsHome, 'state.json'), 'utf8')).bots['bot-1'].capabilities).toEqual(['mothership'])
    expect((await cli(env, ['setup', '--bot', BOT.local])).out).toContain('已经有母舰能力') // 幂等
  })

  it('本机 bot 不存在：令牌存好，说明怎么补救', async () => {
    env = await makeEnv({ login: false })
    const r = await cli(env, ['login', '--bot', '没有这个bot'], { onPoll: approve(env), extra: ['--ds-token-env', 'DS_TOK'] })
    expect(r.code).toBe(1)
    expect(r.err).toContain('找不到本机 bot')
    expect(env.store.loadCredentials('没有这个bot')).toBeDefined()
  })
})

describe('status / logout / 用法', () => {
  it('status：有效期、Secrets 是否一致、能力有没有挂、DSH 是否在跑；不显示令牌', async () => {
    env = await makeEnv({ login: false })
    await cli(env, ['login', '--bot', BOT.local, '--as', 'review-alice'], { onPoll: approve(env) })
    const r = await cli(env, ['status'])
    expect(r.code).toBe(0)
    expect(r.out).toContain(`${BOT.local} → review-alice`)
    expect(r.out).toContain('Secrets=一致')
    expect(r.out).toContain('能力=已挂')
    expect(r.out).toContain('DSH 没在运行')
    expect(r.out).toMatch(/还剩 (29|30) 天/)
    expect(r.all).not.toContain(env.ms.tokenOf('review-alice')!)

    env.store.markRevoked(BOT.local, '测试')
    expect((await cli(env, ['status'])).out).toContain('已停止')
  })

  it('logout：只删本机凭据', async () => {
    env = await makeEnv()
    const r = await cli(env, ['logout', '--bot', BOT.local])
    expect(r.out).toContain('已删除')
    expect(r.out).toContain('吊销')
    expect(env.store.loadCredentials(BOT.local)).toBeUndefined()
    expect((await cli(env, ['logout', '--bot', BOT.local])).out).toContain('没有登录')
  })

  it('参数错误：退出码 2 并给用法；未知命令 2；--help 0', async () => {
    env = await makeEnv({ login: false })
    expect((await cli(env, ['login'])).code).toBe(2)
    expect((await cli(env, ['setup'])).code).toBe(2) // 还没有任何登录的绑定
    expect((await cli(env, ['frobnicate'])).code).toBe(2)
    expect((await cli(env, ['--help'])).code).toBe(0)
    expect((await runCli([], { out: () => {}, err: () => {}, env: {} }))).toBe(2)
  })
})

describe('restore', () => {
  const line = (t: string) => `- ${t} [id: x; source: y; by: user; added: 2026-12-01]`
  const seed = (e: Env) => e.ms.seedJournal(BOT.mother, [{ id: 'r1', op: 'add', scope: 'bot:old', file: '规范.md', after: line('迁移脚本要回滚'), actor: 'user' }])

  it('从母舰取回并回放；目标 bot 非空时拒绝，--force 才继续', async () => {
    env = await makeEnv()
    seed(env)
    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: '已有的' })
    const refused = await cli(env, ['restore', '--bot', BOT.local], { extra: ['--ds-token-env', 'DS_TOK'] })
    expect(refused.code).toBe(2)
    expect(refused.err).toContain('已经有 1 条个人记忆')
    const forced = await cli(env, ['restore', '--bot', BOT.local, '--force'], { extra: ['--ds-token-env', 'DS_TOK'] })
    expect(forced.code).toBe(0)
    expect(forced.out).toContain('新增 1')
    expect(env.ds.memory('bot-1').map(m => m.text)).toEqual(['已有的', '迁移脚本要回滚'])
  })

  it('空的新 bot：直接回放', async () => {
    env = await makeEnv()
    seed(env)
    const r = await cli(env, ['restore', '--bot', BOT.local], { extra: ['--ds-token-env', 'DS_TOK'] })
    expect(r.code).toBe(0)
    expect(r.out).toContain('回放到 bot「审核员」')
    expect(env.ds.memory('bot-1')).toEqual([{ topic: '规范', text: '迁移脚本要回滚' }])
  })

  it('回放到绑定自己的 bot：登记防回环指纹；回放到别的 bot：不登记（登记永远不会被消耗）', async () => {
    env = await makeEnv({ extraBots: [{ id: 'bot-2', name: '审核员2' }] })
    seed(env)
    const other = await cli(env, ['restore', '--bot', BOT.local, '--target', '审核员2'], { extra: ['--ds-token-env', 'DS_TOK'] })
    expect(other.code).toBe(0)
    expect(env.ds.memory('bot-2')).toHaveLength(1)
    expect(env.store.echoLoad(BOT.local).size).toBe(0)
    const same = await cli(env, ['restore', '--bot', BOT.local], { extra: ['--ds-token-env', 'DS_TOK'] })
    expect(same.code).toBe(0)
    expect(env.store.echoLoad(BOT.local).size).toBe(1)
  })

  it('没登录：提示先 login', async () => {
    env = await makeEnv({ login: false })
    const r = await cli(env, ['restore', '--bot', BOT.local], { extra: ['--ds-token-env', 'DS_TOK'] })
    expect(r.code).toBe(2)
    expect(r.err).toContain('先运行 login')
  })
})
