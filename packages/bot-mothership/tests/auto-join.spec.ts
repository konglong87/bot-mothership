import { describe, expect, it } from 'vitest'
import { JoinSettings, readJoinSettings } from '../src/join-settings.ts'
import { api, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const adminCtx = { actor: { kind: 'person' as const, id: 'boss' } }

/** lilei（显示名「李雷」）有一个已接入的 bot li-dev；zhangsan（「张三」）有 zhang-design。 */
const setup = async () => {
  const rig = await startRig()
  const t = await rig.add('li-dev', 'dev', 'local', 'lilei')
  await rig.add('zhang-design', 'design', 'local', 'zhangsan')
  const now = new Date(rig.clock.ms).toISOString()
  await rig.m.store.people.rename('lilei', '李雷', now)
  await rig.m.store.people.rename('zhangsan', '张三', now)
  const settings = new JoinSettings(rig.m.store, rig.m.audit, () => new Date(rig.clock.ms))
  return { rig, sponsor: t, settings }
}

const start = (rig: Rig, over: Record<string, unknown> = {}) =>
  api(rig, 'POST', '/v1/device/start', {
    body: { client: { name: 'dsh-plugin', version: '1.0.0' }, mode: 'apply', localBotId: 'ds-2', profile: { displayName: '李雷的第二个 bot', role: 'dev' }, applicant: { personName: '李雷', machine: 'mac' }, ...over }
  })
const poll = (rig: Rig, deviceCode: string) => api(rig, 'POST', '/v1/device/token', { body: { deviceCode } })
const auditRows = async (rig: Rig) => (await rig.m.audit.read()) as unknown as Array<Record<string, unknown>>
const pendingCount = async (rig: Rig) => (await rig.m.deviceLogin.list()).length

describe('新 bot 自动接入：同一个人的新 bot', () => {
  it('令牌有效、主人是同一个人、策略 auto（默认）：直接批准，轮询就能领到令牌；审计写 join.auto_approved（带发起人，不带令牌）', async () => {
    const { rig, sponsor } = await setup()
    const r = await start(rig, { sponsorToken: sponsor })
    expect(r.status).toBe(200)
    expect(r.body.autoApproved).toBe(true)
    const got = await poll(rig, r.body.deviceCode)
    expect(got.status).toBe(200)
    expect(got.body).toMatchObject({ owner: 'lilei', ownerName: '李雷', role: 'dev', trust: 'local' })
    expect(got.body.botId).toBe('lilei-bot')
    const me = await api(rig, 'GET', '/v1/me', { token: got.body.token })
    expect(me.body).toMatchObject({ id: 'lilei-bot', owner: 'lilei', displayName: '李雷的第二个 bot' })
    expect(await pendingCount(rig)).toBe(0) // 没有挂着等人批的
    const row = (await auditRows(rig)).find(e => e.kind === 'join.auto_approved')!
    expect(row).toMatchObject({ bot: 'lilei-bot', sponsor: 'li-dev', owner: 'lilei' })
    expect(JSON.stringify(await auditRows(rig))).not.toContain(sponsor)
  })

  it('没带 sponsorToken：和以前一样等管理员批（老插件不受影响）', async () => {
    const { rig } = await setup()
    const r = await start(rig)
    expect(r.status).toBe(200)
    expect(r.body.autoApproved).toBeUndefined()
    expect((await poll(rig, r.body.deviceCode)).status).toBe(428)
    expect(await pendingCount(rig)).toBe(1)
  })

  it('策略是 manual：不自动批准，等管理员批；写 join.auto_declined（reason: policy_manual）', async () => {
    const { rig, sponsor, settings } = await setup()
    await settings.update('boss', { sameOwnerPolicy: 'manual' }, undefined, adminCtx)
    const r = await start(rig, { sponsorToken: sponsor })
    expect(r.body.autoApproved).toBeUndefined()
    expect((await poll(rig, r.body.deviceCode)).status).toBe(428)
    expect(await pendingCount(rig)).toBe(1)
    expect((await auditRows(rig)).find(e => e.kind === 'join.auto_declined')).toMatchObject({ reason: 'policy_manual', sponsor: 'li-dev' })
    expect((await auditRows(rig)).some(e => e.kind === 'join.auto_approved')).toBe(false)
  })

  it('超过这个人名下的 bot 上限：等管理员批（上限 2，已经有 2 个）', async () => {
    const { rig, sponsor, settings } = await setup()
    await settings.update('boss', { sameOwnerMax: 2 }, undefined, adminCtx)
    await rig.add('li-ds', 'dev', 'local', 'lilei')
    const r = await start(rig, { sponsorToken: sponsor })
    expect(r.body.autoApproved).toBeUndefined()
    expect(await pendingCount(rig)).toBe(1)
    expect((await auditRows(rig)).find(e => e.kind === 'join.auto_declined')).toMatchObject({ reason: 'limit', sponsor: 'li-dev' })
    // 吊销掉的不算数
    await rig.m.registry.revoke('li-ds')
    const again = await start(rig, { sponsorToken: sponsor, localBotId: 'ds-3' })
    expect(again.body.autoApproved).toBe(true)
  })

  it('令牌无效（乱写、已吊销）：不自动批准，当作普通申请等管理员批；审计只写原因', async () => {
    const { rig, sponsor } = await setup()
    const r = await start(rig, { sponsorToken: 'mst_not-a-real-token' })
    expect(r.status).toBe(200)
    expect(r.body.autoApproved).toBeUndefined()
    expect(await pendingCount(rig)).toBe(1)
    expect((await auditRows(rig)).find(e => e.kind === 'join.auto_declined')).toMatchObject({ reason: 'bad_sponsor_token' })
    await rig.m.registry.revoke('li-dev')
    const r2 = await start(rig, { sponsorToken: sponsor, localBotId: 'ds-3' })
    expect(r2.body.autoApproved).toBeUndefined()
    expect(await pendingCount(rig)).toBe(2)
    expect(JSON.stringify(await auditRows(rig))).not.toContain('mst_not-a-real-token')
  })

  it('令牌的主人和申请人不是同一个人：不自动批准（张三拿李雷的令牌冒名、或者名字对不上）', async () => {
    const { rig, sponsor } = await setup()
    const r = await start(rig, { sponsorToken: sponsor, applicant: { personName: '张三' } })
    expect(r.body.autoApproved).toBeUndefined()
    expect(await pendingCount(rig)).toBe(1)
    expect((await auditRows(rig)).find(e => e.kind === 'join.auto_declined')).toMatchObject({ reason: 'owner_mismatch', sponsor: 'li-dev' })
    expect(await rig.m.registry.get('lilei-bot')).toBeUndefined()
    expect(await rig.m.registry.get('zhangsan-bot')).toBeUndefined()
  })

  it('只对申请加入（mode: apply）生效；cli 模式带了 sponsorToken 也不自动批准', async () => {
    const { rig, sponsor } = await setup()
    const r = await api(rig, 'POST', '/v1/device/start', { body: { client: { name: 'dsh-plugin' }, localBotId: 'x', displayName: 'x', sponsorToken: sponsor } })
    expect(r.status).toBe(200)
    expect(r.body.autoApproved).toBeUndefined()
    expect(await pendingCount(rig)).toBe(1)
  })

  it('申请里没写角色：沿用发起人的角色；发起人的角色是关键链路角色（不能给 local bot）时不自动批准', async () => {
    const { rig, sponsor } = await setup()
    const r = await start(rig, { sponsorToken: sponsor, profile: { displayName: '无角色的 bot' } })
    expect(r.body.autoApproved).toBe(true)
    expect((await poll(rig, r.body.deviceCode)).body.role).toBe('dev')
    const hosted = (await rig.m.registry.register({ id: 'li-review', owner: 'lilei', role: 'review', trust: 'hosted' })).token
    const r2 = await start(rig, { sponsorToken: hosted, localBotId: 'ds-9', profile: { displayName: '另一个' } })
    expect(r2.body.autoApproved).toBeUndefined()
    expect(await pendingCount(rig)).toBe(1)
  })
})

describe('自动接入设置（join.sameOwnerPolicy / join.sameOwnerMax）', () => {
  it('默认 auto / 10；改了写审计；不合法的拒绝；null 恢复默认', async () => {
    const { rig, settings } = await setup()
    expect(await readJoinSettings(rig.m.store)).toEqual({ sameOwnerPolicy: 'auto', sameOwnerMax: 10 })
    const r = await settings.update('boss', { sameOwnerPolicy: 'manual', sameOwnerMax: 3 }, '先人工把关', adminCtx)
    expect(r.changed).toEqual(['sameOwnerPolicy', 'sameOwnerMax'])
    expect(await readJoinSettings(rig.m.store)).toEqual({ sameOwnerPolicy: 'manual', sameOwnerMax: 3 })
    expect((await rig.m.store.systemSettings.get('join.sameOwnerPolicy'))?.value).toBe('manual') // 键名按约定
    expect((await auditRows(rig)).find(e => e.kind === 'admin.settings.updated' && e.section === 'join')).toMatchObject({ admin: 'boss', reason: '先人工把关' })
    for (const bad of [{ sameOwnerPolicy: 'always' }, { sameOwnerMax: 0 }, { sameOwnerMax: 1.5 }, { sameOwnerMax: 1001 }, { other: 1 }, {}]) {
      await expect(settings.update('boss', bad, undefined, adminCtx)).rejects.toMatchObject({ code: 'BAD_INPUT' })
    }
    const reset = await settings.update('boss', { sameOwnerPolicy: null, sameOwnerMax: null }, undefined, adminCtx)
    expect(reset.settings.map(s => [s.key, s.value, s.overridden])).toEqual([['sameOwnerPolicy', 'auto', false], ['sameOwnerMax', 10, false]])
    expect(await rig.m.store.systemSettings.get('join.sameOwnerPolicy')).toBeUndefined()
  })
})

describe('自动批准的安全边界（复核补的）', () => {
  it('发起人是 external：不自动批准（不能借 external 的令牌把新 bot 批成 local）；写 sponsor_external', async () => {
    const { rig } = await setup()
    const ext = await rig.add('li-ext', 'dev', 'external', 'lilei')
    const r = await start(rig, { sponsorToken: ext })
    expect(r.body.autoApproved).toBeUndefined()
    expect(await pendingCount(rig)).toBe(1)
    expect((await auditRows(rig)).find(e => e.kind === 'join.auto_declined')).toMatchObject({ reason: 'sponsor_external', sponsor: 'li-ext' })
    expect(await rig.m.registry.get('lilei-bot')).toBeUndefined()
  })

  it('发起人的令牌正在宽限期（刚换发，旧令牌还能用几分钟）：不自动批准；新令牌可以', async () => {
    const { rig, sponsor } = await setup()
    const swapped = await rig.m.registry.rotateToken('li-dev', { graceMs: 600_000 })
    const old = await start(rig, { sponsorToken: sponsor })
    expect(old.body.autoApproved).toBeUndefined()
    expect((await auditRows(rig)).find(e => e.kind === 'join.auto_declined')).toMatchObject({ reason: 'sponsor_token_rotating' })
    const fresh = await start(rig, { sponsorToken: swapped!.token, localBotId: 'ds-3' })
    expect(fresh.body.autoApproved).toBe(true)
  })

  it('并发申请不会超过上限：上限 3、已经有 1 个，同时来 5 个申请，只批 2 个，其余等管理员；新 bot 编号互不相同', async () => {
    const { rig, sponsor, settings } = await setup()
    await settings.update('boss', { sameOwnerMax: 3 }, undefined, adminCtx)
    const rs = await Promise.all([1, 2, 3, 4, 5].map(n => start(rig, { sponsorToken: sponsor, localBotId: `ds-${n}` })))
    expect(rs.every(r => r.status === 200)).toBe(true)
    expect(rs.filter(r => r.body.autoApproved).length).toBe(2)
    const mine = (await rig.m.registry.list()).filter(b => b.owner === 'lilei' && b.status === 'active')
    expect(mine).toHaveLength(3)
    expect(await pendingCount(rig)).toBe(3)
    const got = await Promise.all(rs.filter(r => r.body.autoApproved).map(r => poll(rig, r.body.deviceCode)))
    expect(new Set(got.map(g => g.body.botId)).size).toBe(2)
  })

  it('自动路径永远不换发令牌：申请里指定的 wantBotId 是已有 bot 的编号也不理，母舰自己起新编号；已有 bot 的令牌照常能用', async () => {
    const { rig, sponsor } = await setup()
    const r = await start(rig, { sponsorToken: sponsor, wantBotId: 'li-dev' })
    expect(r.body.autoApproved).toBe(true)
    const got = await poll(rig, r.body.deviceCode)
    expect(got.body.botId).toBe('lilei-bot')
    expect((await api(rig, 'GET', '/v1/me', { token: sponsor })).status).toBe(200) // 发起人的令牌没被换掉
    expect((await rig.m.registry.get('li-dev'))!.id).toBe('li-dev')
  })

  it('申请里的角色和发起人不一样：不自动批准，转管理员（role_differs）', async () => {
    const { rig, sponsor } = await setup()
    const r = await start(rig, { sponsorToken: sponsor, profile: { displayName: '想当设计', role: 'design' } })
    expect(r.body.autoApproved).toBeUndefined()
    expect(await pendingCount(rig)).toBe(1)
    expect((await auditRows(rig)).find(e => e.kind === 'join.auto_declined')).toMatchObject({ reason: 'role_differs' })
  })
})

