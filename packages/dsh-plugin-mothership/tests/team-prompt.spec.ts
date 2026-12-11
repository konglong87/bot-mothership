import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '../src/index.ts'
import { TEAM_PROMPT } from '../src/team-prompt.ts'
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

  it('apply 在有 systemPrompt 服务时登记一个段落；接入了母舰才有内容，没接入是空的', async () => {
    env = await makeEnv()
    process.env.PLUGIN_TEST_DS_TOKEN = env.ds.token
    const sections: Array<{ name: string; order: number; text: () => string }> = []
    const ctx = {
      effect: (fn: () => () => void) => void fn(),
      inject: (_deps: string[], cb: (c: unknown) => void) => cb(ctx),
      systemPrompt: { section: (s: { name: string; order: number; text: () => string }) => (sections.push(s), () => {}) }
    }
    const base = { mothershipUrl: env.ms.url, stateDir: env.stateDir, dsBot: { home: env.dsHome, apiUrl: env.ds.url, apiTokenEnv: 'PLUGIN_TEST_DS_TOKEN' }, wake: { coalesceMs: 20, waitSeconds: 0 }, memory: { team: false }, push: { backoffInitialMs: 20, backoffMaxMs: 100 }, credentialPollMs: 40 }
    apply(ctx as never, { ...base, bindings: [{ localBotId: BOT.local, motherBotId: BOT.mother }] })
    const s = sections.find(x => x.name === 'mothership-team')
    expect(s).toBeDefined()
    expect(s!.order).toBe(200)
    expect(s!.text()).toBe(TEAM_PROMPT)
  })
})
