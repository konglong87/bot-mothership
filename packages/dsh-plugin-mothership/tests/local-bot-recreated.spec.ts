import { afterEach, describe, expect, it } from 'vitest'
import { readSecretValue } from '../src/dsfiles.ts'
import { BOT, makeEnv, sleep, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

/** 「接入母舰」页接入的绑定：配置里存的是 DS Bot 的 bot id（session-<uuid>），接入时的名字另存在连接记录里。 */
const GONE = 'session-d903513b-3e3e-4d3e-a83c-696fc98e15bd'
const remember = (e: Env, name: string, id = GONE) => {
  e.store.saveCredentials({ ...e.creds, localBotId: id }) // 登录凭据按绑定里的 bot 存
  e.store.saveConnection({ version: 1, mothershipUrl: e.ms.url, localBotId: id, localBotName: name, motherBotId: BOT.mother, capability: BOT.capability, tokenSecret: BOT.secret, connectedAt: '2026-12-01T00:00:00.000Z' })
}
const phase = (e: Env) => e.binding!.status().phase

describe('bot 被重建（id 变了、名字没变）：按接入时记下的名字找回来', () => {
  it('绑定里的 id 在 DS Bot 里已经没有，但记下的名字还在：找回来，记下新 id，上线，唤醒到对的 bot，没有错误', async () => {
    env = await makeEnv()
    remember(env, BOT.local) // 接入时叫「审核员」；DS Bot 里现在的 bot 叫「审核员」、id 是 bot-1
    env.start({ localBotId: GONE })
    await waitFor(() => phase(env!) === 'online', '上线')
    await waitFor(() => env!.store.loadLocalId(GONE) === BOT.localId, '记下新的 id')
    expect(env.logs.find(l => l.ev === 'local-bot.relinked')).toMatchObject({ to: BOT.localId, name: BOT.local, via: 'stored-name' })
    env.ms.ring(BOT.mother, { id: 'm1', kind: 'ask' })
    await waitFor(() => env!.ds.sent.length === 1, '唤醒')
    expect(env.ds.sent[0]).toMatchObject({ botId: BOT.localId })
    await waitFor(() => readSecretValue(env!.dsHome, BOT.secret) === env!.creds.token, 'Secret 镜像')
    await sleep(100)
    expect(env.binding!.status().lastError).toBeUndefined()
  })

  it('会话日志、记忆同步这些靠本机 bot id 的任务都能跑起来（不再每 30 秒 job.failed）', async () => {
    env = await makeEnv()
    remember(env, BOT.local)
    env.start({ localBotId: GONE })
    await waitFor(() => phase(env!) === 'online', '上线')
    await sleep(300)
    expect(env.logs.filter(l => l.ev === 'job.failed' && String(l.error ?? '').includes('DS Bot 里没有 bot'))).toEqual([])
  })

  it('每次找到 bot 都刷新记下的名字：改过名之后再被重建，也能靠最新的名字找回来', async () => {
    env = await makeEnv()
    remember(env, '接入时的旧名字') // 接入时叫另一个名字；id 能找到（先按 id）
    env.store.saveLocalId(GONE, BOT.localId)
    env.start({ localBotId: GONE })
    await waitFor(() => phase(env!) === 'online', '上线')
    // 绑定里的 id 在 DS Bot 里找不到，但 saved 记录（bot-1）能找到 → 走「按记下的 id」这条路，名字被刷新成现在的名字
    await waitFor(() => env!.store.loadConnection(GONE)?.localBotName === BOT.local, '名字刷新成现在的')
  })

  it('id 和记下的名字都找不到（真的删了）：lastError 说明原因，并告诉成员「断开后重新接入」；bot 回来后自动恢复', async () => {
    env = await makeEnv()
    remember(env, BOT.local)
    env.ds.renameBot(BOT.localId, '另一个名字') // 名字也对不上
    env.start({ localBotId: GONE })
    await waitFor(() => env!.binding!.status().lastError?.includes('本机 bot 找不到') === true, '报出原因')
    const err = env.binding!.status().lastError!
    expect(err).toContain('DS Bot 里没有 bot')
    expect(err).toContain('接入母舰')
    expect(err).toContain('重新接入')
    env.ds.renameBot(BOT.localId, BOT.local)
    await waitFor(() => env!.binding!.status().lastError === undefined, '恢复')
  })

  it('配置里写死的绑定（没有接入页的连接记录）：行为和以前一样，错误信息里没有「重新接入」', async () => {
    env = await makeEnv()
    env.ds.renameBot(BOT.localId, '另一个名字')
    env.start()
    await waitFor(() => env!.binding!.status().lastError?.includes('本机 bot 找不到') === true, '报出原因')
    expect(env.binding!.status().lastError).not.toContain('重新接入')
  })
})
