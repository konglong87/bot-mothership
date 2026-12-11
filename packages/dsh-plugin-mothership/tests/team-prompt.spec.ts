import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '../src/index.ts'
import { TEAM_PROMPT, withTeamPrompt } from '../src/team-prompt.ts'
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

  const assembly = (tools: string[]) => ({ sections: [{ name: 'base', text: '基础说明' }], contexts: [], tools: tools.map(name => ({ name })), variables: {} })

  it('这个会话的工具表里有母舰的 bot_directory（原名或带 mcp__<能力名>__ 前缀）才加说明段；没有就原样返回，不加完整说明', () => {
    for (const name of ['bot_directory', 'mcp__mothership__bot_directory', 'mothership:bot_directory']) {
      const out = withTeamPrompt(assembly(['read', name]) as never) as ReturnType<typeof assembly>
      expect(out.sections.map(x => x.name), name).toEqual(['base', 'mothership-team'])
      expect((out.sections[1] as { text: string }).text).toBe(TEAM_PROMPT)
    }
    const none = assembly(['read', 'bash', 'web_search'])
    expect(withTeamPrompt(none as never)).toBe(none) // 「DSH Agent」下面新建的普通会话：没有母舰的工具
    expect((withTeamPrompt(assembly([]) as never) as ReturnType<typeof assembly>).sections).toHaveLength(1)
    const lookalike = assembly(['my_bot_directory_tool', 'bot_directory_x'])
    expect(withTeamPrompt(lookalike as never)).toBe(lookalike)
    // 说明里也没有「去读密钥 / 自己写客户端」这种话
    expect(TEAM_PROMPT).not.toMatch(/secrets|密钥|令牌|MCP 客户端/)
  })

  it('apply：接了母舰才登记 system-prompt/assemble 的监听；监听按工具表决定加不加；没接入母舰什么都不加', async () => {
    env = await makeEnv()
    process.env.PLUGIN_TEST_DS_TOKEN = env.ds.token
    type Listener = (assembly: unknown, context: unknown, next: () => Promise<unknown>) => Promise<{ sections: Array<{ name: string }> }>
    const listeners: Array<[string, Listener]> = []
    const ctx = {
      effect: (fn: () => () => void) => void fn(),
      inject: (_deps: string[], cb: (c: unknown) => void) => cb(ctx),
      on: (event: string, fn: Listener) => (listeners.push([event, fn]), () => {})
    }
    const base = { mothershipUrl: env.ms.url, stateDir: env.stateDir, dsBot: { home: env.dsHome, apiUrl: env.ds.url, apiTokenEnv: 'PLUGIN_TEST_DS_TOKEN' }, wake: { coalesceMs: 20, waitSeconds: 0 }, memory: { team: false }, push: { backoffInitialMs: 20, backoffMaxMs: 100 }, credentialPollMs: 40 }
    apply(ctx as never, { ...base, bindings: [{ localBotId: BOT.local, motherBotId: BOT.mother }] })
    const listener = listeners.find(([event]) => event === 'system-prompt/assemble')![1]
    const run = async (tools: string[]) => (await listener(assembly(tools), {}, async () => assembly(tools))).sections.map(x => x.name)
    expect(await run(['read', 'mcp__mothership__bot_directory'])).toEqual(['base', 'mothership-team'])
    expect(await run(['read', 'bash'])).toEqual(['base'])
  })

  it('没有接入母舰（配置里没有绑定、也没有页面接入的记录）：就算工具表里碰巧有同名工具也不加', async () => {
    env = await makeEnv()
    type Listener = (assembly: unknown, context: unknown, next: () => Promise<unknown>) => Promise<{ sections: Array<{ name: string }> }>
    const listeners: Array<[string, Listener]> = []
    const ctx = { effect: (fn: () => () => void) => void fn(), inject: (_deps: string[], cb: (c: unknown) => void) => cb(ctx), on: (event: string, fn: Listener) => (listeners.push([event, fn]), () => {}) }
    apply(ctx as never, { stateDir: env.stateDir, dsBot: { home: env.dsHome, apiUrl: env.ds.url, apiTokenEnv: 'PLUGIN_TEST_DS_TOKEN' } })
    const listener = listeners.find(([event]) => event === 'system-prompt/assemble')![1]
    expect((await listener(assembly(['bot_directory']), {}, async () => assembly(['bot_directory']))).sections.map(x => x.name)).toEqual(['base'])
  })
})
