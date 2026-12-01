import { describe, expect, it } from 'vitest'
import { api, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const me = (rig: Rig, token: string) => api(rig, 'GET', '/v1/me', { token })
const refresh = (rig: Rig, token?: string) => api(rig, 'POST', '/v1/token/refresh', token ? { token } : {})

describe('令牌续期：换新令牌，旧令牌再认 5 分钟', () => {
  it('返回新令牌；新令牌马上能用；旧令牌 5 分钟内还能用、之后失效；local 的令牌不过期（expiresAt = null）', async () => {
    const rig = await startRig()
    const oldToken = await rig.add('dev-a', 'dev')
    const r = await refresh(rig, oldToken)
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect(r.body.token).toMatch(/^mst_/)
    expect(r.body.token).not.toBe(oldToken)
    expect(r.body.expiresAt).toBeNull()
    expect((await me(rig, r.body.token)).body.id).toBe('dev-a')

    rig.clock.ms += 5 * 60_000 - 1000
    expect((await me(rig, oldToken)).status).toBe(200) // 宽限期里
    rig.clock.ms += 1000
    expect((await me(rig, oldToken)).status).toBe(401) // 5 分钟到了
    expect((await me(rig, r.body.token)).status).toBe(200)
  })

  it('external：有效期从续期这一刻起重新算 30 天', async () => {
    const rig = await startRig()
    const t = await rig.add('ext', 'dev', 'external', 'partner')
    rig.clock.ms += 25 * 86_400_000
    const r = await refresh(rig, t)
    expect(r.body.expiresAt).toBe(new Date(rig.clock.ms + 30 * 86_400_000).toISOString())
    expect((await rig.m.registry.get('ext'))!.expiresAt).toBe(r.body.expiresAt)
    rig.clock.ms += 29 * 86_400_000 // 原来的 30 天早过了，续期后还没到
    expect((await me(rig, r.body.token)).status).toBe(200)
    rig.clock.ms += 2 * 86_400_000
    expect((await me(rig, r.body.token)).status).toBe(401)
  })

  it('宽限期里的旧令牌不能再续期（409 token_superseded）；连续续期时只留最近一个宽限令牌', async () => {
    const rig = await startRig()
    const a = await rig.add('dev-a', 'dev')
    const b = (await refresh(rig, a)).body.token as string
    const again = await refresh(rig, a)
    expect(again.status).toBe(409)
    expect(again.body.error).toBe('token_superseded')
    expect((await me(rig, a)).status).toBe(200) // 被拒绝的续期没动任何东西
    expect((await me(rig, b)).status).toBe(200)

    const c = (await refresh(rig, b)).body.token as string
    expect((await me(rig, a)).status).toBe(401) // a 是更早的宽限令牌，被挤掉了
    expect((await me(rig, b)).status).toBe(200) // b 在宽限期
    expect((await me(rig, c)).status).toBe(200)
  })

  it('两个并发的续期只有一个成功', async () => {
    const rig = await startRig()
    const a = await rig.add('dev-a', 'dev')
    const results = await Promise.all([refresh(rig, a), refresh(rig, a)])
    expect(results.map(r => r.status).sort()).toEqual([200, 409])
  })

  it('没有令牌、乱写的令牌、已吊销、已过期的令牌都续不了（401）；吊销后宽限期里的旧令牌也失效', async () => {
    const rig = await startRig()
    expect((await refresh(rig)).status).toBe(401)
    expect((await refresh(rig, 'mst_not-real')).status).toBe(401)

    const a = await rig.add('dev-a', 'dev')
    const b = (await refresh(rig, a)).body.token as string
    await rig.m.registry.revoke('dev-a')
    expect((await refresh(rig, b)).status).toBe(401)
    expect((await me(rig, a)).status).toBe(401)

    const ext = await rig.add('ext', 'dev', 'external', 'partner')
    rig.clock.ms += 31 * 86_400_000
    expect((await refresh(rig, ext)).status).toBe(401) // 过期了就不能续：要重新走设备码
  })

  it('只支持 POST；审计里有 token.refresh，但没有令牌明文', async () => {
    const rig = await startRig()
    const a = await rig.add('dev-a', 'dev')
    expect((await api(rig, 'GET', '/v1/token/refresh', { token: a })).status).toBe(405)
    const r = await refresh(rig, a)
    const audit = await rig.m.audit.read()
    expect(audit.find(e => e.kind === 'token.refresh')).toMatchObject({ actor: { id: 'dev-a' }, bot: 'dev-a', oldValidUntil: new Date(rig.clock.ms + 5 * 60_000).toISOString() })
    const text = JSON.stringify(audit)
    expect(text).not.toContain(a)
    expect(text).not.toContain(r.body.token)
  })

  it('设备码重新登录（换发）会把宽限期里的旧令牌也作废', async () => {
    const rig = await startRig()
    const a = await rig.add('dev-a', 'dev', 'local', 'lilei')
    const b = (await refresh(rig, a)).body.token as string
    const start = await api(rig, 'POST', '/v1/device/start', { body: { client: { name: 'p' }, localBotId: 'x', displayName: '甲' } })
    await rig.m.deviceLogin.approve(start.body.userCode, { botId: 'dev-a', owner: 'lilei', role: 'dev', trust: 'local', by: 'admin1' }, { actor: { kind: 'person', id: 'admin1' } })
    expect((await me(rig, a)).status).toBe(401) // 宽限令牌
    expect((await me(rig, b)).status).toBe(401) // 当前令牌
    const got = await api(rig, 'POST', '/v1/device/token', { body: { deviceCode: start.body.deviceCode } })
    expect((await me(rig, got.body.token)).status).toBe(200)
  })
})
