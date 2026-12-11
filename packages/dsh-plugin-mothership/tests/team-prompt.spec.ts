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

  const assembly = () => ({ sections: [{ name: 'base', text: '基础说明' }], contexts: [], tools: [{ name: 'read' }], variables: {} })
  type Out = { sections: Array<{ name: string; order?: number; text?: string; interpolate?: boolean }> }

  it('withTeamPrompt：不看工具表，每个有 sections 数组的装配都加一段（literal，不插值）；已经有了不重复加；不改原来的对象', () => {
    const a = assembly()
    const out = withTeamPrompt(a) as unknown as Out
    expect(out.sections.map(x => x.name)).toEqual(['base', 'mothership-team'])
    expect(out.sections[1]).toEqual({ name: 'mothership-team', order: 200, text: TEAM_PROMPT, interpolate: false })
    // DSH 0.2.3 起段落必须带有限的数字 order，否则写 system/message 事件时报「不是合法 JSON」
    expect(Number.isFinite((out.sections[1] as { order?: number }).order)).toBe(true)
    expect(Object.values(out.sections[1]!).every(v => v !== undefined)).toBe(true) // 没有 undefined 字段（不是合法 JSON）
    expect(a.sections).toHaveLength(1)
    expect(withTeamPrompt(out)).toBe(out)
    // 没有 tools 字段、tools 是别的东西：照样加
    for (const tools of [undefined, null, 'x', {}, 7]) {
      const odd = { sections: [{ name: 'base', text: 'b' }], ...(tools === undefined ? {} : { tools }) }
      expect((withTeamPrompt(odd) as unknown as Out).sections.map(x => x.name), String(tools)).toEqual(['base', 'mothership-team'])
    }
  })

  it('withTeamPrompt：assembly 不是对象、sections 不是数组（DS Bot 的 bot 会话里装配出来的字段不齐）：不抛，原样返回同一个值', () => {
    for (const odd of [undefined, null, 'str', 5, [], {}, { sections: undefined }, { sections: null }, { sections: 'x' }, { sections: {} }, { tools: undefined }]) {
      expect(() => withTeamPrompt(odd)).not.toThrow()
      expect(withTeamPrompt(odd)).toBe(odd)
    }
    // sections 里混着怪东西也不抛
    const weird = { sections: [null, 3, { name: 'base' }] }
    expect((withTeamPrompt(weird) as unknown as Out).sections.at(-1)!.name).toBe('mothership-team')
  })

  describe('teamPromptListener：永远不抛', () => {
    const mk = (enabled: () => boolean = () => true) => {
      const logs: Array<Record<string, unknown>> = []
      return { logs, listener: teamPromptListener({ enabled, log: e => logs.push(e) }) }
    }

    it('正常：拿 next() 的结果加说明段；没接入（enabled 为假）原样返回 next() 的结果', async () => {
      const a = assembly()
      expect(((await mk().listener(a, {}, async () => a)) as Out).sections.map(x => x.name)).toEqual(['base', 'mothership-team'])
      const off = await mk(() => false).listener(a, {}, async () => a)
      expect(off).toBe(a)
    })

    it('next() 返回的 assembly 没有 tools、tools 不是数组、sections 不是数组：都不抛，没有 sections 数组的原样返回', async () => {
      const { listener, logs } = mk()
      const noTools = { sections: [{ name: 'base', text: 'b' }], contexts: [] }
      expect(((await listener(noTools, {}, async () => noTools)) as Out).sections.map(x => x.name)).toEqual(['base', 'mothership-team'])
      const badTools = { sections: [], tools: 'nope' }
      expect(((await listener(badTools, {}, async () => badTools)) as Out).sections.map(x => x.name)).toEqual(['mothership-team'])
      for (const bad of [{ tools: [] }, { sections: 'x', tools: [] }, { sections: null }, undefined, null, 42]) {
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
    const names = async (a: unknown) => ((await listener(a, {}, async () => a)) as Out).sections.map(x => x.name)
    expect(await names(assembly())).toEqual(['base', 'mothership-team'])
    expect(await names({ sections: [{ name: 'base' }] })).toEqual(['base', 'mothership-team']) // 没有 tools 的装配（bot 会话里就是这样）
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
    expect((await listener(assembly(), {}, async () => assembly())).sections.map(x => x.name)).toEqual(['base'])
  })
})
