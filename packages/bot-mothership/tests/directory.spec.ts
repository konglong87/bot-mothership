import { describe, expect, it } from 'vitest'
import { api, connect, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'
import type { BotRole, Trust } from '../src/model.ts'

/** 注册并返回令牌（带显示名和说明）。 */
async function add(rig: Rig, id: string, role: BotRole, trust: Trust, owner: string, displayName?: string, description?: string): Promise<string> {
  const { token } = await rig.m.registry.register({ id, owner, role, trust, ...(displayName ? { displayName } : {}), ...(description ? { description } : {}) })
  rig.tokens.set(id, token)
  return token
}

const list = (rig: Rig, token: string, query = '') => api(rig, 'GET', `/v1/directory${query}`, { token })
/** 同一时刻注册的 bot 按 id 排（实际按注册时间再按 id），测试里只关心有谁，所以排个序再比。 */
const ids = (r: { body: any }) => (r.body.bots as Array<{ id: string }>).map(b => b.id).sort()

describe('名录', () => {
  it('每个 bot 有 id、显示名、主人、角色、信任等级、说明、是否在线、最后在线时间；没填显示名就用 id', async () => {
    const rig = await startRig()
    const a = await add(rig, 'li-dev', 'dev', 'local', 'lilei', '小李的开发助手', '写代码、提 MR')
    await add(rig, 'zhang-asst', 'assistant', 'local', 'zhangsan')
    const r = await list(rig, a)
    expect(r.status).toBe(200)
    expect(r.body.bots).toEqual([
      { id: 'li-dev', displayName: '小李的开发助手', avatar: null, owner: 'lilei', ownerName: 'lilei', role: { key: 'dev', label: '开发' }, trust: 'local', clientKind: 'ds-bot', description: '写代码、提 MR', online: true, lastSeenAt: new Date(rig.clock.ms).toISOString() }, // 发请求的自己：这次请求就算最后在线
      { id: 'zhang-asst', displayName: 'zhang-asst', avatar: null, owner: 'zhangsan', ownerName: 'zhangsan', role: { key: 'assistant', label: '个人助手' }, trust: 'local', clientKind: 'ds-bot', description: '', online: false, lastSeenAt: null }
    ])
  })

  it('在线 = 持有租约，或最近 2 分钟内有过请求；最后在线时间随请求更新', async () => {
    const rig = await startRig()
    const a = await add(rig, 'li-dev', 'dev', 'local', 'lilei')
    await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan')
    await add(rig, 'wang-dev', 'dev', 'local', 'wangwu')
    const c = await add(rig, 'observer', 'dev', 'local', 'chen') // 只负责查名录；它自己的请求会让它在线，所以不拿它做离线对照
    await connect(rig, a).then(x => x.call('inbox_pull')) // 请求一次 → lastSeenAt
    expect((await rig.m.registry.acquireLease('zhang-dev', 'inst-1', 45_000)).ok).toBe(true)
    const byId = (r: { body: any }) => Object.fromEntries((r.body.bots as Array<{ id: string; online: boolean; lastSeenAt: string | null }>).map(b => [b.id, b]))
    let bots = byId(await list(rig, c))
    expect(bots['li-dev']).toMatchObject({ online: true, lastSeenAt: new Date(rig.clock.ms).toISOString() })
    expect(bots['zhang-dev']).toMatchObject({ online: true, lastSeenAt: null }) // 只有租约
    expect(bots['wang-dev']!.online).toBe(false)
    rig.clock.ms += 121_000
    bots = byId(await list(rig, c))
    expect(bots['li-dev']!.online).toBe(false) // 超过 2 分钟没动静
    expect(bots['li-dev']!.lastSeenAt).not.toBeNull() // 但还记得最后在线时间
  })

  it('筛选：角色、主人、关键词（id / 显示名 / 说明 / 主人，不分大小写），可以组合', async () => {
    const rig = await startRig()
    const t = await add(rig, 'li-dev', 'dev', 'local', 'lilei', '小李的开发助手', '写代码、提 MR')
    await add(rig, 'li-asst', 'assistant', 'local', 'lilei', '小李的助手', '整理日程')
    await add(rig, 'zhang-dev', 'dev', 'local', 'zhangsan', 'Zhang Dev', 'Fixes bugs')
    expect(ids(await list(rig, t, '?role=dev'))).toEqual(['li-dev', 'zhang-dev'])
    expect(ids(await list(rig, t, '?owner=lilei'))).toEqual(['li-asst', 'li-dev'])
    expect(ids(await list(rig, t, '?role=dev&owner=lilei'))).toEqual(['li-dev'])
    expect(ids(await list(rig, t, `?q=${encodeURIComponent('日程')}`))).toEqual(['li-asst'])
    expect(ids(await list(rig, t, '?q=ZHANG'))).toEqual(['zhang-dev'])
    expect(ids(await list(rig, t, '?q=bugs'))).toEqual(['zhang-dev'])
    expect(ids(await list(rig, t, '?q=lilei'))).toEqual(['li-asst', 'li-dev'])
    expect(ids(await list(rig, t, '?q=没有这个'))).toEqual([])
    expect(ids(await list(rig, t, '?role=review'))).toEqual([])
  })

  it('筛选参数不合法 → 400（角色不在清单里、关键词太长、主人为空）', async () => {
    const rig = await startRig()
    const t = await add(rig, 'li-dev', 'dev', 'local', 'lilei')
    expect((await list(rig, t, '?role=boss')).status).toBe(400)
    expect((await list(rig, t, `?q=${'x'.repeat(101)}`)).status).toBe(400)
    expect((await list(rig, t, '?owner=')).status).toBe(400)
  })

  it('看不到已吊销的，也看不到令牌已过期的', async () => {
    const rig = await startRig()
    const t = await add(rig, 'li-dev', 'dev', 'local', 'lilei')
    await add(rig, 'gone', 'dev', 'local', 'lilei')
    await add(rig, 'short-lived', 'dev', 'external', 'partner')
    expect(ids(await list(rig, t))).toEqual(['gone', 'li-dev', 'short-lived'])
    await rig.m.registry.revoke('gone')
    expect(ids(await list(rig, t))).toEqual(['li-dev', 'short-lived'])
    rig.clock.ms += 31 * 86_400_000
    expect(ids(await list(rig, t))).toEqual(['li-dev'])
  })

  it('external 只看到自己和 hosted bot（内部成员的 bot 和主人不对外）；hosted / local 看到所有人', async () => {
    const rig = await startRig()
    const ext = await add(rig, 'partner-cc', 'dev', 'external', 'partner', '合作方的 Claude Code')
    const hosted = await add(rig, 'review-bot', 'review', 'hosted', 'lead', '审核员')
    await add(rig, 'li-dev', 'dev', 'local', 'lilei', '小李的开发助手')
    await add(rig, 'other-ext', 'dev', 'external', 'someone-else')
    expect(ids(await list(rig, ext))).toEqual(['partner-cc', 'review-bot'])
    expect(ids(await list(rig, ext, '?q=lilei'))).toEqual([]) // 不能靠关键词探出内部成员
    expect(ids(await list(rig, ext, '?owner=lilei'))).toEqual([])
    expect(ids(await list(rig, hosted))).toEqual(['li-dev', 'other-ext', 'partner-cc', 'review-bot'])
  })

  it('MCP 工具 bot_directory：和 HTTP 接口一样的结果；external 也有这个工具，但只看到自己范围内的；参数不合法是工具错误', async () => {
    const rig = await startRig()
    const t = await add(rig, 'li-dev', 'dev', 'local', 'lilei', '小李的开发助手')
    const ext = await add(rig, 'partner-cc', 'dev', 'external', 'partner')
    await add(rig, 'review-bot', 'review', 'hosted', 'lead')
    const viaMcp = await (await connect(rig, t)).call('bot_directory', { role: 'dev' })
    const http = await list(rig, t, '?role=dev')
    expect(viaMcp.isError).toBe(false)
    expect(viaMcp.data).toEqual(http.body) // 连在线状态也一样（MCP 调用已经让 li-dev 在线了）
    expect((await (await connect(rig, ext)).call('bot_directory')).data.bots.map((b: { id: string }) => b.id)).toEqual(['partner-cc', 'review-bot'])
    expect((await (await connect(rig, t)).call('bot_directory', { role: 'boss' })).isError).toBe(true)
  })

  it('没有令牌 → 401；只支持 GET', async () => {
    const rig = await startRig()
    const t = await add(rig, 'li-dev', 'dev', 'local', 'lilei')
    expect((await api(rig, 'GET', '/v1/directory')).status).toBe(401)
    expect((await api(rig, 'POST', '/v1/directory', { token: t, body: {} })).status).toBe(405)
  })
})
