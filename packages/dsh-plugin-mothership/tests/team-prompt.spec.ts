import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '../src/index.ts'
import { TEAM_PROMPT, teamPromptListener, withTeamPrompt } from '../src/team-prompt.ts'
import { BOT, makeEnv } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

describe('团队协作说明（注册进 DSH 的系统提示，模型一定看得到）', () => {
  it('说明写了：看到 @名字 就是交给 / 转给他，不用再问用户；唯一命中直接办，重名或找不到才回问', () => {
    expect(TEAM_PROMPT).toContain('@')
    expect(TEAM_PROMPT).toContain('不用再问')
    expect(TEAM_PROMPT).toContain('bot_directory')
    expect(TEAM_PROMPT).toContain('match')
    expect(TEAM_PROMPT).toMatch(/重名|ambiguous/)
    expect(TEAM_PROMPT).toContain('不要猜')
  })

  it('说明写了三种匹配情况：完全一致直接办；只写一部分但唯一命中也直接办并说「不对就说一声」；重名或找不到先问用户', () => {
    expect(TEAM_PROMPT).toContain('完全一样')
    expect(TEAM_PROMPT).toContain('不对就说一声')
    expect(TEAM_PROMPT).toMatch(/重名/)
    expect(TEAM_PROMPT).toMatch(/找不到|none/)
  })

  it('说明分清三种：要对方动手干活 → handoff_create；传话要对方回答 → ask（回答后转述给用户）；不需要回答 → notify', () => {
    expect(TEAM_PROMPT).toMatch(/handoff_create/)
    expect(TEAM_PROMPT).toMatch(/\bask\b/)
    expect(TEAM_PROMPT).toMatch(/\bnotify\b/)
    expect(TEAM_PROMPT).toContain('转述')
    expect(TEAM_PROMPT).toContain('收到请回复') // 例子：传话
    expect(TEAM_PROMPT).toMatch(/改代码|评审|测试/) // 例子：干活
    expect(TEAM_PROMPT).toContain('已转给') // 发出去马上告诉用户
  })

  it('没有 inbox_pull 的会话（普通会话挂上母舰工具时没有收件箱）：说明告诉模型回复会进它的 bot 的收件箱，请用户到 bot 对话里看，不要等 inbox_pull', () => {
    expect(TEAM_PROMPT).toContain('没有 inbox_pull')
    expect(TEAM_PROMPT).toContain('收件箱')
    expect(TEAM_PROMPT).toContain('bot 对话')
  })

  it('说明里不写死任何真名；够短（系统提示里每次都带）', () => {
    expect(TEAM_PROMPT).not.toMatch(/zhang|li-dev/i)
    expect([...TEAM_PROMPT].length).toBeLessThan(900)
  })

  it('第一句是条件：只有工具里有 bot_directory（母舰）才照下面做；没有就告诉用户这个会话没接入团队、请到左侧他的 bot 对话里再 @ 成员，不要自己找令牌、也不要自己写客户端', () => {
    const lines = TEAM_PROMPT.split('\n')
    expect(lines[0]).toBe('【团队协作（母舰）】')
    expect(lines[1]).toBe('只有当你的工具里有 bot_directory（母舰）时才按下面做；没有的话，告诉用户这个会话没接入团队，请到左侧他的 bot 对话里再 @ 成员，不要自己去找令牌、也不要自己写客户端。')
    // 后面的规则还在
    expect(lines[2]).toContain('「@某某」')
    expect(lines.slice(3).join('\n')).toContain('先调 bot_directory')
  })

  const assembly = () => ({ sections: [{ name: 'base', text: '基础说明' }], contexts: [{ name: 'cwd', text: '工作目录' }], tools: [{ name: 'read' }], variables: {} })
  type Out = { sections: Array<{ name: string }>; contexts: Array<{ name: string; order?: number; text?: string; interpolate?: boolean }> }
  const ctxNames = (o: unknown) => (o as Out).contexts.map(x => x?.name)

  it('withTeamPrompt：不看工具表，每个有 contexts 数组的装配都加一条运行时上下文（literal，不插值）；sections 不动；已经有了不重复加；不改原来的对象', () => {
    const a = assembly()
    const out = withTeamPrompt(a) as unknown as Out
    expect(ctxNames(out)).toEqual(['cwd', 'mothership-team'])
    expect(out.contexts[1]).toEqual({ name: 'mothership-team', text: TEAM_PROMPT, interpolate: false })
    expect(Object.values(out.contexts[1]!).every(v => v !== undefined)).toBe(true) // 没有 undefined 字段（不是合法 JSON）
    expect(out.sections).toEqual(a.sections) // 不再往 sections 里加：bot 会话的 complete 提示会把它丢掉
    expect(a.contexts).toHaveLength(1)
    expect(withTeamPrompt(out)).toBe(out)
    // 没有 tools 字段、tools 是别的东西：照样加
    for (const tools of [undefined, null, 'x', {}, 7]) {
      const odd = { sections: [], contexts: [], ...(tools === undefined ? {} : { tools }) }
      expect(ctxNames(withTeamPrompt(odd)), String(tools)).toEqual(['mothership-team'])
    }
  })

  it('withTeamPrompt：assembly 不是对象、contexts 不是数组：不抛，原样返回同一个值', () => {
    for (const odd of [undefined, null, 'str', 5, [], {}, { contexts: undefined }, { contexts: null }, { contexts: 'x' }, { contexts: {} }, { sections: [] }]) {
      expect(() => withTeamPrompt(odd)).not.toThrow()
      expect(withTeamPrompt(odd)).toBe(odd)
    }
    // contexts 里混着怪东西也不抛
    const weird = { contexts: [null, 3, { name: 'cwd' }] }
    expect(ctxNames(withTeamPrompt(weird)).at(-1)).toBe('mothership-team')
  })

  describe('teamPromptListener：永远不抛', () => {
    const mk = (enabled: () => boolean = () => true) => {
      const logs: Array<Record<string, unknown>> = []
      return { logs, listener: teamPromptListener({ enabled, log: e => logs.push(e) }) }
    }

    it('正常：拿 next() 的结果加说明段；没接入（enabled 为假）原样返回 next() 的结果', async () => {
      const a = assembly()
      expect(ctxNames(await mk().listener(a, {}, async () => a))).toEqual(['cwd', 'mothership-team'])
      const off = await mk(() => false).listener(a, {}, async () => a)
      expect(off).toBe(a)
    })

    it('next() 返回的 assembly 没有 tools、tools 不是数组、contexts 不是数组：都不抛，没有 contexts 数组的原样返回', async () => {
      const { listener, logs } = mk()
      const noTools = { sections: [{ name: 'base', text: 'b' }], contexts: [] }
      expect(ctxNames(await listener(noTools, {}, async () => noTools))).toEqual(['mothership-team'])
      const badTools = { sections: [], contexts: [], tools: 'nope' }
      expect(ctxNames(await listener(badTools, {}, async () => badTools))).toEqual(['mothership-team'])
      for (const bad of [{ tools: [] }, { contexts: 'x', tools: [] }, { contexts: null }, { sections: [] }, undefined, null, 42]) {
        const out = await listener(bad, {}, async () => bad)
        expect(out).toBe(bad)
      }
      expect(logs).toEqual([])
    })

    it('next() 抛错（下游的错，不是我们造成的）：原样抛回去（同一个错误对象），写一条日志；同一种错误只记一次，不同的错误各记一次', async () => {
      const { listener, logs } = mk()
      const a = assembly()
      const boom = new Error('下游监听坏了')
      for (let i = 0; i < 3; i++) await expect(listener(a, {}, async () => { throw boom })).rejects.toBe(boom)
      expect(logs).toEqual([{ ev: 'team-prompt.failed', stage: 'next', reason: '下游监听坏了' }])
      await expect(listener(a, {}, async () => { throw 'plain string' })).rejects.toBe('plain string')
      expect(logs).toHaveLength(2)
      expect(JSON.stringify(logs)).not.toMatch(/mst_|token/i)
    })

    it('判断是否接入时抛错（enabled 抛）：不往外抛，返回 next() 的结果，写一条日志', async () => {
      const { listener, logs } = mk(() => { throw new Error('读配置失败') })
      const a = assembly()
      expect(await listener(a, {}, async () => a)).toBe(a)
      expect(await listener(a, {}, async () => a)).toBe(a)
      expect(logs).toEqual([{ ev: 'team-prompt.failed', stage: 'inject', reason: '读配置失败' }])
    })

    it('连日志函数自己抛错也不影响结果', async () => {
      const listener = teamPromptListener({ enabled: () => true, log: () => { throw new Error('log broke') } })
      const a = assembly()
      const boom = new Error('x')
      await expect(listener(a, {}, async () => { throw boom })).rejects.toBe(boom) // 抛回去的是下游原来的错，不是日志函数的错
    })
  })

  it('apply：接了母舰才登记 system-prompt/assemble 的监听；每个会话都加（不看工具表）；监听抛不出来；没接入母舰什么都不加', async () => {
    env = await makeEnv()
    process.env.PLUGIN_TEST_DS_TOKEN = env.ds.token
    type Listener = (assembly: unknown, context: unknown, next: () => Promise<unknown>) => Promise<Out | unknown>
    const listeners: Array<[string, Listener]> = []
    const ctx = {
      effect: (fn: () => () => void) => void fn(),
      inject: (_deps: string[], cb: (c: unknown) => void) => cb(ctx),
      on: (event: string, fn: Listener) => (listeners.push([event, fn]), () => {})
    }
    const base = { mothershipUrl: env.ms.url, stateDir: env.stateDir, dsBot: { home: env.dsHome, apiUrl: env.ds.url, apiTokenEnv: 'PLUGIN_TEST_DS_TOKEN' }, wake: { coalesceMs: 20, waitSeconds: 0 }, memory: { team: false }, push: { backoffInitialMs: 20, backoffMaxMs: 100 }, credentialPollMs: 40 }
    apply(ctx as never, { ...base, bindings: [{ localBotId: BOT.local, motherBotId: BOT.mother }] })
    const listener = listeners.find(([event]) => event === 'system-prompt/assemble')![1]
    const names = async (a: unknown) => ctxNames(await listener(a, {}, async () => a))
    expect(await names(assembly())).toEqual(['cwd', 'mothership-team'])
    expect(await names({ sections: [{ name: 'base' }], contexts: [] })).toEqual(['mothership-team']) // 没有 tools 的装配（bot 会话里就是这样）
    await expect(listener({ tools: undefined }, {}, async () => ({ tools: undefined }))).resolves.toEqual({ tools: undefined })
    await expect(listener(assembly(), {}, async () => { throw new Error('boom') })).rejects.toThrow('boom') // 下游的错原样抛出
  })

  it('没有接入母舰（配置里没有绑定、也没有页面接入的记录）：什么都不加', async () => {
    env = await makeEnv()
    type Listener = (assembly: unknown, context: unknown, next: () => Promise<unknown>) => Promise<Out>
    const listeners: Array<[string, Listener]> = []
    const ctx = { effect: (fn: () => () => void) => void fn(), inject: (_deps: string[], cb: (c: unknown) => void) => cb(ctx), on: (event: string, fn: Listener) => (listeners.push([event, fn]), () => {}) }
    apply(ctx as never, { stateDir: env.stateDir, dsBot: { home: env.dsHome, apiUrl: env.ds.url, apiTokenEnv: 'PLUGIN_TEST_DS_TOKEN' } })
    const listener = listeners.find(([event]) => event === 'system-prompt/assemble')![1]
    expect(ctxNames(await listener(assembly(), {}, async () => assembly()))).toEqual(['cwd'])
  })
})
