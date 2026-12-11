import { afterEach, describe, expect, it } from 'vitest'
import { scopePrefix, stripScopePrefix, withScopePrefix } from '../src/scope.ts'
import { TeamMemorySync } from '../src/team-memory.ts'
import { BOT, makeEnv, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

const makeTeam = (e: Env): TeamMemorySync =>
  new TeamMemorySync({ store: e.store, stateKey: BOT.local, motherBotId: BOT.mother, owner: 'alice', dsHome: e.dsHome, ds: e.dsClient, dsBotId: async () => BOT.localId, mothership: e.mothership, getToken: () => e.creds.token, proposeExisting: false, log: x => e.logs.push(x) })
const texts = (e: Env) => e.ds.teamMemory().map(x => x.text)

describe('范围前缀', () => {
  it('全队没有前缀；有范围时按「仓库 / 端 / 角色」写成一行，同类用顿号；strip 只去掉开头那一行', () => {
    expect(scopePrefix(null)).toBe('')
    expect(scopePrefix({})).toBe('')
    expect(scopePrefix({ repos: ['g/a', 'g/b'], tags: ['backend'], roles: ['dev'] })).toBe('【适用：仓库 g/a、g/b / 端 backend / 角色 dev】')
    expect(withScopePrefix('正文', { repos: ['g/a'] })).toBe('【适用：仓库 g/a】\n正文')
    expect(withScopePrefix('正文', undefined)).toBe('正文')
    expect(stripScopePrefix('【适用：仓库 g/a】\n正文')).toBe('正文')
    expect(stripScopePrefix('正文里提到【适用：x】')).toBe('正文里提到【适用：x】')
  })
})

describe('母舰 → 本机：适用范围', () => {
  it('有范围的条目：本机文字前面带一行条件，全队的不带；对照表按带前缀的文字记', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: '改库要用 Python 连测试库', scope: { repos: ['g/app'], roles: ['dev'] } })
    env.ms.addTeamEntry({ op: 'add', key: 'k2', text: '提交说明写中文' })
    await team.pull()
    expect(texts(env)).toEqual(['【适用：仓库 g/app / 角色 dev】\n改库要用 Python 连测试库', '提交说明写中文'])
    expect(env.store.loadState(BOT.local).teamMap.k1!.text).toBe('【适用：仓库 g/app / 角色 dev】\n改库要用 Python 连测试库')
  })

  it('范围改了（replace 同样的正文、新范围）：前缀跟着变；replace 一个本机没有的 key 当新增', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: '甲', scope: { repos: ['g/a'] } })
    await team.pull()
    env.ms.addTeamEntry({ op: 'replace', key: 'k1', text: '甲', scope: { repos: ['g/a', 'g/b'] } })
    await team.pull()
    expect(texts(env)).toEqual(['【适用：仓库 g/a、g/b】\n甲'])
    env.ms.addTeamEntry({ op: 'replace', key: 'k9', text: '乙（新适用）', scope: { tags: ['web'] } })
    await team.pull()
    expect(texts(env)).toEqual(['【适用：仓库 g/a、g/b】\n甲', '【适用：端 web】\n乙（新适用）'])
    expect(Object.keys(env.store.loadState(BOT.local).teamMap).sort()).toEqual(['k1', 'k9'])
  })

  it('合成的 remove（范围改窄，这个 bot 不再适用）：和普通 remove 一样撤掉本机那条', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: '甲', scope: { repos: ['g/a'] } })
    await team.pull()
    env.ms.addTeamEntry({ op: 'remove', key: 'k1', text: '' })
    await team.pull()
    expect(texts(env)).toEqual([])
    expect(env.store.loadState(BOT.local).teamMap).toEqual({})
  })
})

describe('scopeEpoch：范围变了就整份重拉', () => {
  it('第一次见到 scopeEpoch（本机还什么都没有）：只记下来，不重拉；之后没变就一直增量', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    env.ms.team.epoch = 'e1'
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: '甲' })
    await team.pull()
    expect(env.store.loadState(BOT.local).teamEpoch).toBe('e1')
    env.ms.addTeamEntry({ op: 'add', key: 'k2', text: '乙' })
    await team.pull()
    const pulls = env.ms.requests.filter(r => r.path.startsWith('/v1/memory/team?')).map(r => r.path)
    expect(pulls.every(p => !p.includes('after=0') || pulls.indexOf(p) === 0)).toBe(true)
    expect(env.logs.some(l => l.ev === 'memory.team.resync')).toBe(false)
  })

  it('scopeEpoch 变了：从头整份重拉；以前不适用、现在适用的条目写进来，现在不适用的撤掉', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    env.ms.team.epoch = 'e1'
    env.ms.team.visible = e => e.key !== 'k2' // 现在只适用 k1、k3
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: '甲' })
    env.ms.addTeamEntry({ op: 'add', key: 'k2', text: '乙', scope: { repos: ['g/new'] } })
    env.ms.addTeamEntry({ op: 'add', key: 'k3', text: '丙' })
    await team.pull()
    expect(texts(env)).toEqual(['甲', '丙'])

    env.ms.team.epoch = 'e2' // bot 接了 g/new：k2 现在适用，k3 不再适用
    env.ms.team.visible = e => e.key !== 'k3'
    await team.pull()
    expect(env.logs.some(l => l.ev === 'memory.team.resync')).toBe(true)
    expect(new Set(texts(env))).toEqual(new Set(['甲', '【适用：仓库 g/new】\n乙']))
    const st = env.store.loadState(BOT.local)
    expect(st.teamEpoch).toBe('e2')
    expect(Object.keys(st.teamMap).sort()).toEqual(['k1', 'k2'])
    expect(env.ms.requests.filter(r => r.path.includes('after=0')).length).toBeGreaterThanOrEqual(2) // 重拉从 0 开始
  })

  it('老母舰（不返回 scopeEpoch）：照旧增量，不重拉', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: '甲' })
    await team.pull()
    env.ms.addTeamEntry({ op: 'add', key: 'k2', text: '乙' })
    await team.pull()
    expect(env.store.loadState(BOT.local).teamEpoch).toBeUndefined()
    expect(env.ms.requests.filter(r => r.path.includes('after=0'))).toHaveLength(1)
  })

  it('升级前已经同步过全部（teamSeq > 0、没存过 scopeEpoch），母舰开始返回 scopeEpoch：重拉一次，把不适用的清掉', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: '甲' })
    env.ms.addTeamEntry({ op: 'add', key: 'k2', text: '乙' })
    await team.pull() // 老母舰：全部同步进来
    expect(texts(env)).toEqual(['甲', '乙'])
    env.ms.team.epoch = 'e1'
    env.ms.team.visible = e => e.key === 'k1' // 升级后的母舰：k2 对这个 bot 不适用
    await team.pull()
    expect(texts(env)).toEqual(['甲'])
    expect(env.store.loadState(BOT.local).teamEpoch).toBe('e1')
  })
})

describe('rescope 门铃', () => {
  it('收到带 rescope 的门铃（seq 没变）也立刻拉一次，并对上新的 scopeEpoch', async () => {
    env = await makeEnv()
    env.ms.team.epoch = 'e1'
    env.ms.team.visible = e => e.key !== 'k2'
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: '甲' })
    env.ms.addTeamEntry({ op: 'add', key: 'k2', text: '乙' })
    env.start()
    await waitFor(() => env!.binding!.status().phase === 'online', '上线')
    await waitFor(() => texts(env!).join() === '甲', '启动时拉过一次')
    await waitFor(() => env!.ms.requests.some(r => r.path === '/v1/push'), '推送通道已连上（不然 rescope 门铃没人收）')
    await new Promise(r => setTimeout(r, 50)) // 请求到了、通道登记好之间留一点点时间
    env.ms.team.epoch = 'e2'
    env.ms.team.visible = () => true
    env.ms.rescope()
    await waitFor(() => texts(env!).includes('乙'), 'rescope 门铃触发整份重拉')
    expect(env.store.loadState(BOT.local).teamEpoch).toBe('e2')
  })
})

describe('本机 → 母舰：前缀不是正文', () => {
  it('本机改了带前缀的条目再提议上去：去掉前缀；提议生效以后对照表仍然对得上本机文字', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: '旧正文', scope: { repos: ['g/a'] } })
    await team.pull()
    await team.propose() // 首次只记游标，不提议历史
    const local = env.ds.teamMemory()[0]!
    env.ds.humanWrite({ scope: 'team', op: 'replace', text: '【适用：仓库 g/a】\n新正文', before: local.text } as never)
    await team.propose()
    const sent = env.ms.team.proposals.at(-1)!.proposal
    expect(sent).toMatchObject({ op: 'replace', key: 'k1', text: '新正文' })
    expect(env.store.loadState(BOT.local).teamMap.k1!.text).toBe('【适用：仓库 g/a】\n新正文')
  })
})
