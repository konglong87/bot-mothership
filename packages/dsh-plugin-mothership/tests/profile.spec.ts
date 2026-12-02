import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import { MAX_AVATAR, avatarHash, loginProfile, readLocalProfile } from '../src/profile.ts'
import { BOT, fastSettings, makeEnv, sleep, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='
const PNG2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAB=='

/** 在 DS Bot 的 state.json 里改 bot-1 的资料（模拟成员在 DS Bot 里改名、换头像、改角色说明）。 */
function editLocal(e: Env, patch: { name?: string; role?: string; avatar?: unknown }): void {
  const path = join(e.dsHome, 'state.json')
  const state = JSON.parse(readFileSync(path, 'utf8'))
  Object.assign(state.bots['bot-1'], patch)
  writeFileSync(path, JSON.stringify(state))
}

async function cli(e: Env, args: string[], opts: { onPoll?: () => void } = {}) {
  const out: string[] = []
  const err: string[] = []
  const code = await runCli([...args, '--mothership', e.ms.url, '--state-dir', e.stateDir, '--ds-home', e.dsHome, '--ds-api', e.ds.url], { out: l => out.push(l), err: l => err.push(l), env: { DS_TOK: e.ds.token }, sleep: async () => opts.onPoll?.() })
  return { code, out: out.join('\n'), err: err.join('\n') }
}
const approve = (e: Env) => () => {
  const p = e.ms.pendingDevices()[0]
  if (p) e.ms.approveDevice(p.userCode, { botId: 'review-alice', owner: 'alice', role: 'dev' })
}
const startBody = (e: Env) => e.ms.requests.find(x => x.path === '/v1/device/start')?.body as { displayName: string; description?: string; profile?: { displayName: string; avatar?: string; description?: string; role?: string } }

describe('readLocalProfile：从 DS Bot 读名字、头像、角色说明', () => {
  it('名字和说明从 state.json 读；内置形象（shape）没有图，不带头像并说明原因', async () => {
    env = await makeEnv({ login: false })
    editLocal(env, { avatar: { shape: 'whale' } })
    const p = readLocalProfile(env.dsHome, BOT.local)!
    expect(p).toMatchObject({ name: BOT.local, description: BOT.role })
    expect(p.avatar).toBeUndefined()
    expect(p.avatarNote).toContain('内置形象')
  })

  it('上传过的图（data URL）≤64 KB 就带；太大不带并写明多大；格式不认识不带', async () => {
    env = await makeEnv({ login: false })
    editLocal(env, { avatar: { image: PNG } })
    expect(readLocalProfile(env.dsHome, BOT.localId)?.avatar).toBe(PNG) // id 或名字都能找
    editLocal(env, { avatar: { image: `data:image/png;base64,${'A'.repeat(MAX_AVATAR)}` } })
    const big = readLocalProfile(env.dsHome, BOT.local)!
    expect(big.avatar).toBeUndefined()
    expect(big.avatarNote).toMatch(/头像 6\d KB，超过 64 KB/)
    editLocal(env, { avatar: { image: 'https://example.com/a.png' } })
    expect(readLocalProfile(env.dsHome, BOT.local)?.avatarNote).toContain('格式不认识')
    expect(readLocalProfile(env.dsHome, '没有这个 bot')).toBeUndefined()
  })

  it('loginProfile：--name / --description 覆盖，其余用 DS Bot 里的', () => {
    const local = { name: 'DS 名字', description: 'DS 说明', avatar: PNG }
    expect(loginProfile({ local, fallbackName: 'x' })).toEqual({ displayName: 'DS 名字', avatar: PNG, description: 'DS 说明' })
    expect(loginProfile({ local, fallbackName: 'x', name: 'UUX99', description: '设计', role: 'ui-design' })).toEqual({ displayName: 'UUX99', avatar: PNG, description: '设计', role: 'ui-design' })
    expect(loginProfile({ local: undefined, fallbackName: 'bot-x' })).toEqual({ displayName: 'bot-x' })
  })
})

describe('login 带上资料', () => {
  it('默认：名字、说明取 DS Bot 里的，上传过的头像一起带；打印带了什么；记下 DS Bot 此刻的资料', async () => {
    env = await makeEnv({ login: false })
    editLocal(env, { avatar: { image: PNG } })
    const r = await cli(env, ['login', '--bot', BOT.local, '--as', 'review-alice'], { onPoll: approve(env) })
    expect(r.code).toBe(0)
    expect(startBody(env).profile).toEqual({ displayName: BOT.local, avatar: PNG, description: BOT.role })
    expect(startBody(env)).toMatchObject({ displayName: BOT.local, description: BOT.role }) // 老母舰只认这两个
    expect(r.out).toContain(`带给母舰的资料：名字「${BOT.local}」；头像 有（`)
    expect(env.store.loadProfile(BOT.local)).toEqual({ name: BOT.local, description: BOT.role, avatar: avatarHash(PNG) })
  })

  it('取不到头像（内置形象）：不带，说明原因，登录照样成功', async () => {
    env = await makeEnv({ login: false })
    const r = await cli(env, ['login', '--bot', BOT.local], { onPoll: approve(env) })
    expect(r.code).toBe(0)
    expect(startBody(env).profile?.avatar).toBeUndefined()
    expect(r.out).toContain('头像 不带（这个 bot 用的是 DS Bot 的内置形象')
  })

  it('--name / --role / --description 覆盖；--role 先用 /v1/roles 校验', async () => {
    env = await makeEnv({ login: false })
    const r = await cli(env, ['login', '--bot', BOT.local, '--name', 'UUX99', '--role', 'ui-design', '--description', '界面设计'], { onPoll: approve(env) })
    expect(r.code).toBe(0)
    expect(startBody(env).profile).toMatchObject({ displayName: 'UUX99', description: '界面设计', role: 'ui-design' })
    expect(env.ms.requests.some(x => x.path === '/v1/roles')).toBe(true)
    // 覆盖用的名字不影响「DS Bot 里的名字」这条记录：之后不会因为 DS Bot 名字没变而把 UUX99 改回去
    expect(env.store.loadProfile(BOT.local)?.name).toBe(BOT.local)
  })

  it('--role 不在清单里：不发起登录，列出可选项', async () => {
    env = await makeEnv({ login: false })
    const r = await cli(env, ['login', '--bot', BOT.local, '--role', 'astronaut'])
    expect(r.code).toBe(2)
    expect(r.err).toContain('没有「astronaut」')
    expect(r.err).toContain('dev（开发）：写代码')
    expect(r.err).toContain('ui-design（UI 设计）')
    expect(env.ms.requests.some(x => x.path === '/v1/device/start')).toBe(false)
  })

  it('母舰没有 /v1/roles（老母舰）：不拦着，照样发起登录', async () => {
    env = await makeEnv({ login: false })
    env.ms.failNext('/v1/roles', 404)
    const r = await cli(env, ['login', '--bot', BOT.local, '--role', 'dev'], { onPoll: approve(env) })
    expect(r.code).toBe(0)
    expect(startBody(env).profile?.role).toBe('dev')
  })
})

describe('role-request', () => {
  it('提交申请：等管理员批准，说明批准前角色不变', async () => {
    env = await makeEnv()
    const r = await cli(env, ['role-request', 'ui-design', '--bot', BOT.local, '--reason', '转岗做设计'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('等管理员批准')
    expect(env.ms.roleRequests(BOT.mother)).toEqual([{ role: 'ui-design', reason: '转岗做设计' }])
  })

  it('角色不在清单里：列出可选项，不发请求；没登录 / 没写角色报用法', async () => {
    env = await makeEnv()
    const bad = await cli(env, ['role-request', 'astronaut', '--bot', BOT.local])
    expect(bad.code).toBe(2)
    expect(bad.err).toContain('ui-design（UI 设计）')
    expect(env.ms.roleRequests(BOT.mother)).toEqual([])
    expect((await cli(env, ['role-request', '--bot', BOT.local])).err).toContain('缺少角色')
    expect((await cli(env, ['role-request', 'dev', '--bot', '没登录的'])).err).toContain('还没有登录')
  })
})

describe('运行中同步资料（DS Bot 里改了，母舰名录自动跟上）', () => {
  const snapshot = (e: Env, over: Partial<{ name: string; description: string; avatar: string }> = {}) => {
    e.store.saveProfile(BOT.local, { name: BOT.local, description: BOT.role, avatar: '', ...over })
  }

  it('连上母舰时：名字 / 说明 / 头像和上次记录不一样就 PATCH，只发变了的；之后记录更新，不重复发', async () => {
    env = await makeEnv()
    editLocal(env, { avatar: { image: PNG } })
    snapshot(env, { name: '旧名字', description: '旧说明' })
    env.start()
    await waitFor(() => env!.ms.profilePatches(BOT.mother).length === 1, '同步资料')
    expect(env.ms.profilePatches(BOT.mother)[0]).toEqual({ displayName: BOT.local, description: BOT.role, avatar: PNG })
    await waitFor(() => env!.store.loadProfile(BOT.local)?.name === BOT.local, '记录更新')
    expect(env.store.loadProfile(BOT.local)).toEqual({ name: BOT.local, description: BOT.role, avatar: avatarHash(PNG) })
    await sleep(150)
    expect(env.ms.profilePatches(BOT.mother)).toHaveLength(1)
  })

  it('没变就不发；没有记录（老版本登录的）只记下当前值，不改母舰', async () => {
    env = await makeEnv()
    snapshot(env)
    env.start()
    await waitFor(() => env!.ms.healthReports(BOT.mother).length > 0, '上线')
    await sleep(100)
    expect(env.ms.profilePatches(BOT.mother)).toEqual([])
    await env.close()
    env = await makeEnv()
    env.start()
    await waitFor(() => env!.store.loadProfile(BOT.local) !== undefined, '记下当前值')
    expect(env.ms.profilePatches(BOT.mother)).toEqual([])
  })

  it('运行中改名：下一个周期同步（login 时 --name 覆盖的名字，DS Bot 里没变就不会被改回去）', async () => {
    env = await makeEnv()
    snapshot(env)
    env.start({ settings: fastSettings({ profile: { intervalMs: 60 } }) })
    await waitFor(() => env!.ms.healthReports(BOT.mother).length > 0, '上线')
    await sleep(150)
    expect(env.ms.profilePatches(BOT.mother)).toEqual([])
    editLocal(env, { name: '新名字' })
    env.ds.renameBot('bot-1', '新名字')
    await waitFor(() => env!.ms.profilePatches(BOT.mother).length === 1, '同步新名字')
    expect(env.ms.profilePatches(BOT.mother)[0]).toEqual({ displayName: '新名字' })
  })

  it('头像去掉（只剩内置形象）：不动母舰那边的头像，只更新记录', async () => {
    env = await makeEnv()
    snapshot(env, { avatar: avatarHash(PNG2) })
    env.start()
    await waitFor(() => env!.store.loadProfile(BOT.local)?.avatar === '', '更新记录')
    expect(env.ms.profilePatches(BOT.mother)).toEqual([])
  })

  it('母舰不收（400）：记日志，更新记录，不每个周期重试；母舰没有这个接口（404）：不再同步', async () => {
    env = await makeEnv()
    snapshot(env, { name: '旧名字' })
    env.ms.failNext('/v1/me/profile', 400)
    env.start()
    await waitFor(() => env!.logs.some(l => l.ev === 'profile.rejected'), '记下被拒')
    expect(env.store.loadProfile(BOT.local)?.name).toBe(BOT.local)
    await env.close()

    env = await makeEnv()
    snapshot(env, { name: '旧名字' })
    env.ms.failNext('/v1/me/profile', 404, 5)
    env.start({ settings: fastSettings({ profile: { intervalMs: 40 } }) })
    await waitFor(() => env!.logs.some(l => l.ev === 'profile.unsupported'), '不再同步')
    await sleep(150)
    expect(env.ms.requests.filter(x => x.path === '/v1/me/profile')).toHaveLength(1)
  })
})
