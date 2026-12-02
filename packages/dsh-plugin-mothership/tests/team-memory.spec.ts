import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { TeamMemorySync } from '../src/team-memory.ts'
import { BOT, makeEnv, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

const makeTeam = (e: Env, over: { proposeExisting?: boolean } = {}): TeamMemorySync =>
  new TeamMemorySync({ store: e.store, stateKey: BOT.local, motherBotId: BOT.mother, owner: 'alice', dsHome: e.dsHome, ds: e.dsClient, dsBotId: async () => BOT.localId, mothership: e.mothership, getToken: () => e.creds.token, proposeExisting: over.proposeExisting ?? false, log: x => e.logs.push(x) })

const texts = (e: Env) => e.ds.teamMemory().map(x => x.text)
const proposals = (e: Env) => e.ms.team.proposals

describe('母舰 → 本机：拉取并写进 DS Bot 团队记忆', () => {
  it('add / replace / remove 按序号应用，记下「母舰 key ↔ 本机条目」，游标往前走', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    env.ms.addTeamEntry({ op: 'add', key: 'k1', topic: '规范', text: '迁移脚本要有回滚步骤', by: 'alice', approvedBy: 'alice' })
    env.ms.addTeamEntry({ op: 'add', key: 'k2', text: 'MR 描述要写需求编号', by: 'bob', approvedBy: 'alice' })
    expect(await team.pull()).toBe(2)
    expect(env.ds.teamMemory()).toEqual([{ topic: '规范', text: '迁移脚本要有回滚步骤' }, { topic: null, text: 'MR 描述要写需求编号' }])
    let st = env.store.loadState(BOT.local)
    expect(st.teamSeq).toBe(2)
    expect(Object.keys(st.teamMap).sort()).toEqual(['k1', 'k2'])
    expect(st.teamMap.k1).toMatchObject({ topic: '规范', text: '迁移脚本要有回滚步骤' })
    expect(st.teamMap.k1!.localId).toMatch(/^mem_/)

    env.ms.addTeamEntry({ op: 'replace', key: 'k1', topic: '规范', text: '迁移脚本必须有回滚和验证步骤' })
    expect(await team.pull()).toBe(1)
    expect(new Set(texts(env))).toEqual(new Set(['MR 描述要写需求编号', '迁移脚本必须有回滚和验证步骤']))
    expect(texts(env)).not.toContain('迁移脚本要有回滚步骤')
    st = env.store.loadState(BOT.local)
    expect(st.teamMap.k1!.text).toBe('迁移脚本必须有回滚和验证步骤')

    env.ms.addTeamEntry({ op: 'remove', key: 'k2' })
    expect(await team.pull()).toBe(1)
    expect(texts(env)).toEqual(['迁移脚本必须有回滚和验证步骤'])
    expect(Object.keys(env.store.loadState(BOT.local).teamMap)).toEqual(['k1'])
    expect(env.store.loadState(BOT.local).teamSeq).toBe(4)
  })

  it('没有新记录：不再写本机；再拉一次也不重复', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: 'a' })
    await team.pull()
    expect(await team.pull()).toBe(0)
    expect(texts(env)).toEqual(['a'])
    const pulls = env.ms.requests.filter(r => r.path.startsWith('/v1/memory/team?'))
    expect(pulls.at(-1)!.path).toContain('after=1')
  })

  it('本机已经有同样的正文（比如本来就是本机提议上去的）：只记对照，不重复写', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '已有的团队记忆' })
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: '已有的团队记忆' })
    expect(await team.pull()).toBe(0)
    expect(texts(env)).toEqual(['已有的团队记忆'])
    expect(env.store.loadState(BOT.local).teamMap.k1).toBeDefined()
  })

  it('replace 时本机的旧条目已经被人删了：当新增处理；remove 找不到：只清对照', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: 'v1' })
    await team.pull()
    env.ds.humanWrite({ scope: 'team', op: 'remove', text: 'v1' }) // 人在本机删了
    env.ms.addTeamEntry({ op: 'replace', key: 'k1', text: 'v2' })
    await team.pull()
    expect(texts(env)).toEqual(['v2'])
    env.ds.humanWrite({ scope: 'team', op: 'remove', text: 'v2' })
    env.ms.addTeamEntry({ op: 'remove', key: 'k1' })
    await team.pull()
    expect(texts(env)).toEqual([])
    expect(env.store.loadState(BOT.local).teamMap).toEqual({})
  })

  it('某条写不进本机（4xx，例如超长）：跳过它，不卡住后面的；5xx：这条不算处理过，下次重试', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: 'x'.repeat(2500) }) // 假 DS Bot 对超长回 400
    env.ms.addTeamEntry({ op: 'add', key: 'k2', text: '正常的' })
    await team.pull()
    expect(texts(env)).toEqual(['正常的'])
    expect(env.logs.some(l => l.ev === 'memory.team.skip' && l.key === 'k1')).toBe(true)
    expect(env.store.loadState(BOT.local).teamSeq).toBe(2)

    env.ms.addTeamEntry({ op: 'add', key: 'k3', text: '第三条' })
    env.ds.failMemoryWrites(503)
    await expect(team.pull()).rejects.toThrow(/503/)
    expect(env.store.loadState(BOT.local).teamSeq).toBe(2)
    expect(await team.pull()).toBe(1)
    expect(texts(env)).toEqual(['正常的', '第三条'])
  })
})

describe('防回环：插件自己写进本机的条目，不能再被当成新提议推回母舰', () => {
  it('拉取写入本机（DS Bot 的 journal 里留下 actor=user 的行）→ 扫 journal 时认出是回声，一条提议都不发；登记被消耗', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose() // 先初始化游标
    env.ms.addTeamEntry({ op: 'add', key: 'k1', topic: '规范', text: 'A' })
    env.ms.addTeamEntry({ op: 'add', key: 'k2', text: 'B' })
    await team.pull()
    env.ms.addTeamEntry({ op: 'replace', key: 'k1', topic: '规范', text: 'A2' })
    env.ms.addTeamEntry({ op: 'remove', key: 'k2' })
    await team.pull()
    expect(readFileSync(env.ds.journalPath, 'utf8').trim().split('\n')).toHaveLength(4) // 本机 journal 里确实有 4 行（add、add、replace、remove）
    expect(await team.propose()).toBe(0)
    expect(proposals(env)).toHaveLength(0)
    expect(env.logs.filter(l => l.ev === 'memory.team.echo-skipped')).toHaveLength(4)
    expect(env.store.echoLoad(BOT.local).size).toBe(0)
  })

  it('回声和人写的混在一起：只有人写的被提议', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: '母舰来的' })
    await team.pull()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '人写的', topic: '规范' })
    expect(await team.propose()).toBe(1)
    expect(proposals(env).map(p => p.proposal.text)).toEqual(['人写的'])
  })

  it('登记簿存在文件里：插件重启（新实例）后回声仍然认得', async () => {
    env = await makeEnv()
    await makeTeam(env).propose()
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: 'A' })
    await makeTeam(env).pull() // 写本机、登记回声，然后「崩溃」
    const afterRestart = makeTeam(env)
    expect(await afterRestart.propose()).toBe(0)
    expect(proposals(env)).toHaveLength(0)
  })

  it('往本机写失败：撤销登记（没写成就没有回声，不会吞掉之后人写的同样内容）', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ds.failMemoryWrites(503)
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: '同一句话' })
    await expect(team.pull()).rejects.toThrow()
    expect(env.store.echoLoad(BOT.local).size).toBe(0)
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '同一句话' }) // 之后人真的写了这句话
    expect(await team.propose()).toBe(1)
  })

  it('二道保险：对照表里已有同样正文，本机又出现同样的 add 行（登记丢了/过期）→ 当作已共享，不提议', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: '共享的' })
    await team.pull()
    // 模拟登记簿丢了（过期或被清掉）
    env.store.echoConsume(BOT.local, [...env.store.echoLoad(BOT.local).keys()])
    expect(env.store.echoLoad(BOT.local).size).toBe(0)
    expect(await team.propose()).toBe(0)
    expect(proposals(env)).toHaveLength(0)
  })

  it('完整往返：本机人写 → 提议上去 → 母舰下发 → 本机拉取时发现已有 → 不重复写、不再提议', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '往返测试', topic: '规范' })
    expect(await team.propose()).toBe(1)
    expect(env.ms.team.entries).toHaveLength(1)
    expect(await team.pull()).toBe(0) // 母舰把它下发回来：本机已经有，只记对照
    expect(texts(env)).toEqual(['往返测试'])
    expect(Object.values(env.store.loadState(BOT.local).teamMap).map(m => m.text)).toEqual(['往返测试'])
    expect(await team.propose()).toBe(0)
    expect(proposals(env)).toHaveLength(1)
  })
})

describe('本机 → 母舰：journal 里新出现的 team 行变成提议', () => {
  it('人写的标 person（主人的名字），母舰直接生效；带幂等键和 localRef', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: 'PR 描述必须写需求编号', topic: '规范' })
    expect(await team.propose()).toBe(1)
    const p = proposals(env)[0]!
    expect(p.proposal).toMatchObject({ space: 'team', op: 'add', topic: '规范', text: 'PR 描述必须写需求编号', source: { kind: 'person', id: 'alice' } })
    expect(p.proposal.localRef).toMatch(/^jr-/)
    expect(p.status).toBe('applied')
    expect(env.ms.team.entries).toHaveLength(1)
    const req = env.ms.requests.find(r => r.path === '/v1/memory/team/proposals')!
    expect(req.idempotencyKey).toBe(`team-${BOT.mother}-${p.proposal.localRef}`)
    expect(req.token).toBe(env.creds.token)
  })

  it('没有主题的团队记忆（DS Bot 写在 MEMORY.md 里）：提议里不带 topic，不会冒出一个叫 MEMORY 的主题', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '没有主题的' })
    expect(await team.propose()).toBe(1)
    expect('topic' in proposals(env)[0]!.proposal).toBe(false)
    expect(env.ms.team.entries[0]).not.toHaveProperty('topic')
  })

  it('bot 写的标 bot，母舰放进待批准；批准后下发，本机拉取时发现已有 → 不重复写', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: 'bot 总结出的规范', actor: BOT.localId, actorName: '审核员' })
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '另一个 bot 写的', actor: 'bot-7', actorName: '开发员' })
    expect(await team.propose()).toBe(2)
    expect(proposals(env).map(p => [p.proposal.source, p.status])).toEqual([
      [{ kind: 'bot', id: BOT.mother }, 'pending'], // 本绑定的 bot：用母舰 bot id
      [{ kind: 'bot', id: 'local:开发员' }, 'pending'] // 别的本机 bot：标明是本机的
    ])
    expect(env.ms.team.entries).toHaveLength(0)
    env.ms.approveProposal(proposals(env)[0]!.id)
    expect(await team.pull()).toBe(0)
    expect(texts(env).filter(t => t === 'bot 总结出的规范')).toHaveLength(1)
  })

  it('本机改了共享条目（replace）→ 带 key 的 replace；删了（remove）→ 带 key 的 remove；改的是本机独有的 → 当新增', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: '共享 1' })
    env.ms.addTeamEntry({ op: 'add', key: 'k2', text: '共享 2' })
    await team.pull()
    env.ds.humanWrite({ scope: 'team', op: 'replace', before: '共享 1', text: '共享 1（改）' })
    env.ds.humanWrite({ scope: 'team', op: 'remove', text: '共享 2' })
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '本机独有' })
    env.ds.humanWrite({ scope: 'team', op: 'replace', before: '本机独有', text: '本机独有（改）' })
    expect(await team.propose()).toBe(4)
    expect(proposals(env).map(p => [p.proposal.op, p.proposal.key, p.proposal.text])).toEqual([
      ['replace', 'k1', '共享 1（改）'],
      ['remove', 'k2', undefined],
      ['add', undefined, '本机独有'],
      ['replace', expect.stringMatching(/^k\d+$/), '本机独有（改）'] // 刚提议生效的条目，响应里的 key 立刻进了对照表，所以接着改它就是带 key 的 replace
    ])
  })

  it('母舰从没有过的条目被本机删了：不用提议（被拒绝的提议、待批准的 bot 提议都没有 key）', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: `密钥是 ${'sk'}-${'ABCDEFGHIJKLMNOP'}` }) // 被拒绝：母舰没有这条
    env.ds.humanWrite({ scope: 'team', op: 'add', text: 'bot 写的', actor: BOT.localId, actorName: '审核员' }) // 待批准：key 为 null
    expect(await team.propose()).toBe(2)
    env.ds.humanWrite({ scope: 'team', op: 'remove', text: `密钥是 ${'sk'}-${'ABCDEFGHIJKLMNOP'}` })
    env.ds.humanWrite({ scope: 'team', op: 'remove', text: 'bot 写的' })
    expect(await team.propose()).toBe(0)
  })

  it('刚提议生效的条目又被本机删了：带 key 的 remove（响应里的 key 立刻对上，不用等下一次拉取）', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '先加后删' })
    await team.propose()
    const key = env.ms.team.entries[0]!.key
    env.ds.humanWrite({ scope: 'team', op: 'remove', text: '先加后删' })
    expect(await team.propose()).toBe(1)
    expect(proposals(env).at(-1)!.proposal).toMatchObject({ op: 'remove', key })
    expect(env.ms.team.entries.at(-1)).toMatchObject({ op: 'remove', key })
  })

  it('母舰拒绝（疑似密钥）：记下原因，不抛错，游标照常往前走', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: `密钥是 ${'sk'}-${'ABCDEFGHIJKLMNOP'}` }) // 运行时拼出来：仓库里不留密钥形状的字面量
    expect(await team.propose()).toBe(1)
    expect(env.store.loadState(BOT.local).rejected).toMatchObject([{ reason: '疑似密钥' }])
    expect(await team.propose()).toBe(0) // 不会反复提议
  })

  it('首次启动：本机已有的团队记忆历史默认不提议；proposeExisting=true 才提议', async () => {
    env = await makeEnv()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '历史 1' })
    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: '个人的，不属于团队' })
    const team = makeTeam(env)
    expect(await team.propose()).toBe(0)
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '之后新增' })
    expect(await team.propose()).toBe(1)
    expect(proposals(env).map(p => p.proposal.text)).toEqual(['之后新增'])
    await env.close()

    env = await makeEnv()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '历史 1' })
    expect(await makeTeam(env, { proposeExisting: true }).propose()).toBe(1)
  })

  it('网络 / 5xx：游标不动；重试用同一个幂等键，母舰只收一条', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '重试的' })
    env.ms.failNext('/v1/memory/team/proposals', 503)
    await expect(team.propose()).rejects.toThrow(/503/)
    expect(await team.propose()).toBe(1)
    expect(env.ms.team.entries).toHaveLength(1)
    const keys = env.ms.requests.filter(r => r.path === '/v1/memory/team/proposals').map(r => r.idempotencyKey)
    expect(new Set(keys).size).toBe(1)
    expect(await team.propose()).toBe(0)
  })

  it('母舰回 4xx（请求本身不对）：记下，跳过，不卡住后面的', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '会被 422 的' })
    env.ds.humanWrite({ scope: 'team', op: 'add', text: '正常的' })
    env.ms.failNext('/v1/memory/team/proposals', 422)
    expect(await team.propose()).toBe(1)
    expect(env.store.loadState(BOT.local).rejected).toHaveLength(1)
    expect(env.ms.team.entries.map(e => e.text)).toEqual(['正常的'])
  })

  it('401（令牌被吊销）：抛出去让绑定停止', async () => {
    env = await makeEnv()
    const team = makeTeam(env)
    await team.propose()
    env.ds.humanWrite({ scope: 'team', op: 'add', text: 'x' })
    env.ms.revokeBot(BOT.mother)
    await expect(team.propose()).rejects.toThrow(/401/)
  })
})

describe('集成：绑定在线时', () => {
  it('母舰门铃 event: memory → 自动拉取并写进本机；本机人写的 → 下一轮周期任务提议上去', async () => {
    env = await makeEnv()
    env.start()
    await waitFor(() => env!.binding!.status().phase === 'online', '上线')
    await waitFor(() => env!.ms.requests.some(r => r.path.startsWith('/v1/memory/team?')), '启动时先拉一次')
    env.ms.addTeamEntry({ op: 'add', key: 'k1', topic: '规范', text: '门铃触发的同步' }) // fake 会推 event: memory
    await waitFor(() => texts(env!).includes('门铃触发的同步'), '门铃触发拉取')
    expect(env.logs.some(l => l.ev === 'bell.memory')).toBe(true)

    env.ds.humanWrite({ scope: 'team', op: 'add', text: '本机新写的' })
    await env.binding!.tick()
    expect(proposals(env).map(p => p.proposal.text)).toEqual(['本机新写的']) // 门铃触发的那条是回声，没有被提议
  })

  it('母舰没有团队记忆接口（旧版本回 404）：记一次日志，暂停，不刷失败；个人记忆照常', async () => {
    env = await makeEnv()
    env.ms.failNext('/v1/memory/team', 404, 5)
    env.ds.humanWrite({ scope: 'bot:bot-1', op: 'add', text: '个人的' })
    env.start()
    await waitFor(() => env!.binding!.status().phase === 'online', '上线')
    await waitFor(() => env!.logs.some(l => l.ev === 'memory.team.unsupported'), '识别出不支持')
    await env.binding!.tick()
    await env.binding!.tick()
    expect(env.logs.filter(l => l.ev === 'memory.team.unsupported')).toHaveLength(1)
    expect(env.logs.filter(l => l.ev === 'job.failed')).toHaveLength(0)
    expect(env.ms.requests.filter(r => r.path.startsWith('/v1/memory/team'))).toHaveLength(1) // 暂停期间不再请求
    await waitFor(() => env!.ms.journal(BOT.mother).length === 1, '个人记忆仍然在推送')
  })

  it('不是团队记忆承载者的绑定：不碰团队记忆', async () => {
    env = await makeEnv()
    env.start({ teamCarrier: false })
    await waitFor(() => env!.binding!.status().phase === 'online', '上线')
    env.ms.addTeamEntry({ op: 'add', key: 'k1', text: 'x' })
    env.ds.humanWrite({ scope: 'team', op: 'add', text: 'y' })
    await env.binding!.tick()
    await new Promise(r => setTimeout(r, 200))
    expect(env.ms.requests.filter(r => r.path.startsWith('/v1/memory/team'))).toHaveLength(0)
    expect(texts(env)).toEqual(['y'])
  })
})
