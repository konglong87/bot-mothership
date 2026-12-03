import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import { readSecretValue } from '../src/dsfiles.ts'
import { BOT, makeEnv, sleep, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

/** 成员在 DS Bot 里给 bot 改名（本机 API 和 state.json 一起变）。 */
function rename(e: Env, name: string, id = BOT.localId): void {
  e.ds.renameBot(id, name)
  const path = join(e.dsHome, 'state.json')
  const state = JSON.parse(readFileSync(path, 'utf8'))
  state.bots[id].name = name
  writeFileSync(path, JSON.stringify(state))
}

const phase = (e: Env) => e.binding!.status().phase

describe('DS Bot 里给 bot 改名：绑定靠记下的 id 认得它', () => {
  it('改名 + 重启：先按 id 找，绑定照常上线、唤醒、写 Secret 镜像，状态里没有错误', async () => {
    env = await makeEnv()
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    await waitFor(() => env!.store.loadLocalId(BOT.local) === BOT.localId, '记下 DS Bot 里的 id')
    await env.binding!.stop()

    rename(env, '改名了')
    env.logs.length = 0
    env.start() // 重启 DSH：配置里 localBotId 还是旧名字
    await waitFor(() => phase(env!) === 'online', '重启后上线')
    env.ms.ring(BOT.mother, { id: 'm1', kind: 'ask' })
    await waitFor(() => env!.ds.sent.length === 1, '唤醒')
    expect(env.ds.sent[0]).toMatchObject({ botId: BOT.localId, mode: 'task' })
    await waitFor(() => readSecretValue(env!.dsHome, BOT.secret) === env!.creds.token, 'Secret 镜像')
    await sleep(100)
    expect(env.binding!.status().lastError).toBeUndefined()
    expect(env.logs.some(l => l.ev === 'mirror.deferred' || l.ev === 'job.failed')).toBe(false)
  })

  it('第一次只能按名字找到：把 id 记下来；bot 重建（id 变了）：id 找不到就按名字找，并更新记录', async () => {
    env = await makeEnv()
    env.start()
    await waitFor(() => env!.store.loadLocalId(BOT.local) === BOT.localId, '按名字找到后记下 id')
    await env.binding!.stop()

    env.store.saveLocalId(BOT.local, 'bot-已删除') // 记录的 id 已经不存在
    env.start()
    await waitFor(() => env!.store.loadLocalId(BOT.local) === BOT.localId, '更新记录')
    await waitFor(() => env!.logs.some(l => l.ev === 'local-bot.relinked'), '记下 relinked 日志') // 记录先写、日志后写：机器忙时中间有空档
  })

  it('id 和名字都找不到：status 的 lastError 说明原因（不再只在日志里重试）；bot 回来后自动恢复', async () => {
    env = await makeEnv()
    env.store.saveLocalId(BOT.local, 'bot-不存在')
    env.ds.renameBot(BOT.localId, '另一个名字') // 名字也对不上
    env.start()
    await waitFor(() => env!.binding!.status().lastError?.includes('本机 bot 找不到') === true, '报出原因')
    expect(env.binding!.status().lastError).toContain('DS Bot 里没有 bot')
    env.ds.renameBot(BOT.localId, BOT.local) // 改回来
    await waitFor(() => env!.binding!.status().lastError === undefined, '恢复')
    await waitFor(() => readSecretValue(env!.dsHome, BOT.secret) === env!.creds.token, 'Secret 镜像')
  })
})

describe('命令行：login / setup 记下 id，status 看得出改名和找不到', () => {
  async function cli(e: Env, args: string[]) {
    const out: string[] = []
    const err: string[] = []
    const code = await runCli([...args, '--mothership', e.ms.url, '--state-dir', e.stateDir, '--ds-home', e.dsHome, '--ds-api', e.ds.url], { out: l => out.push(l), err: l => err.push(l), env: { DS_TOK: e.ds.token }, sleep: async () => { const p = e.ms.pendingDevices()[0]; if (p) e.ms.approveDevice(p.userCode, { botId: BOT.mother, owner: 'alice' }) } })
    return { code, out: out.join('\n'), err: err.join('\n') }
  }

  it('login 之后 id 已记下；改名后 status 仍「正常」并说明已改名', async () => {
    env = await makeEnv({ login: false })
    expect((await cli(env, ['login', '--bot', BOT.local, '--as', BOT.mother])).code).toBe(0)
    expect(env.store.loadLocalId(BOT.local)).toBe(BOT.localId)
    rename(env, '改名了')
    const r = await cli(env, ['status'])
    expect(r.out).toContain('正常')
    expect(r.out).toContain('本机 bot 已改名为「改名了」')
    expect(r.out).toContain('能力=已挂')
  })

  it('找不到（没记过 id、名字也对不上）：status 写「异常」和原因，不再显示「正常」', async () => {
    env = await makeEnv()
    rename(env, '改名了')
    const r = await cli(env, ['status'])
    expect(r.out).toContain('异常')
    expect(r.out).not.toMatch(/\s正常/)
    expect(r.out).toContain('本机 bot 找不到：DS Bot 里没有「审核员」')
    expect(r.out).toContain('有：改名了')
  })
})
