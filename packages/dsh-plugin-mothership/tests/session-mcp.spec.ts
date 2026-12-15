import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { sessionOwner } from '../src/dsfiles.ts'
import { SESSION_TOOLS, createSessionMcp, isSessionTool } from '../src/session-mcp.ts'
import type { SessionIdentity, SessionMcpOptions } from '../src/session-mcp.ts'
import { sleep, tmp, waitFor } from './helpers.ts'

const TOKEN = 'msk_live_SECRET_TOKEN_0123456789abcdef'
const IDENTITY: SessionIdentity = { url: 'http://127.0.0.1:18761/', token: TOKEN, capability: 'mothership' }

/** 假的 mcp-client 插件：像真的一样，按会话里 ctx.tools.register 登记它「发现」的工具；记下连接配置。 */
function fakeMcp(toolNames: string[], over: { failWith?: Error; hang?: boolean } = {}) {
  const configs: Array<Record<string, unknown>> = []
  const registered: string[] = []
  const plugin = {
    name: 'fake-mcp',
    apply: () => {},
    _run(ctx: { tools: { register: (def: { name: string }) => () => void } }, config: Record<string, unknown>) {
      configs.push(config)
      for (const raw of toolNames) ctx.tools.register({ name: `mcp__${String(config.serverName)}__${raw}` })
    }
  }
  return { plugin, configs, registered, over }
}

/** 假的会话 agent：ctx.extend({tools}) 给出带这套工具表的子上下文，ctx.plugin(plugin, config) 起一条「纤程」。 */
function fakeAgent(sessionId: string, mcp: ReturnType<typeof fakeMcp>) {
  const live = new Set<string>() // 现在在工具表里的工具名
  const tools = {
    register: (def: { name: string }) => {
      live.add(def.name)
      return () => void live.delete(def.name)
    }
  }
  const disposers: Array<() => unknown> = []
  const fibers: Array<{ disposed: number }> = []
  const effects: Array<() => () => unknown> = []
  const ctx = {
    tools,
    effect: (fn: () => () => unknown) => void effects.push(fn),
    extend: (extra: { tools: typeof tools }) => ({
      ...ctx,
      tools: extra.tools,
      plugin: (_plugin: unknown, config: Record<string, unknown>) => {
        const record = { disposed: 0 }
        fibers.push(record)
        let work: Promise<unknown>
        if (mcp.over.hang) work = new Promise(() => {})
        else if (mcp.over.failWith) work = Promise.reject(mcp.over.failWith)
        else {
          mcp.plugin._run({ tools: extra.tools }, config)
          work = Promise.resolve()
        }
        return { await: () => work, dispose: () => void (record.disposed += 1) }
      }
    })
  }
  void disposers
  return { agent: { session: { id: sessionId }, ctx }, live, fibers, effects }
}

type Owner = 'plain' | 'bot' | 'unknown'
function make(all: Partial<Omit<SessionMcpOptions, 'owner'>> & { owner?: Owner | SessionMcpOptions['owner']; mcp?: ReturnType<typeof fakeMcp> } = {}) {
  const { owner: ownerOver, mcp: mcpOver, ...over } = all
  const logs: Array<Record<string, unknown>> = []
  const mcp = mcpOver ?? fakeMcp([...SESSION_TOOLS, 'inbox_pull', 'inbox_ack', 'inbox_nack', 'answer', 'my_settings_set', 'block_bot', 'report_bot', 'handoff_transition', 'route_next', 'team_memory_propose', 'brand_new_tool'])
  let enabled = true
  let identity: SessionIdentity | undefined = IDENTITY
  const loadMcp = vi.fn(async () => mcp.plugin)
  const state = { owner: (typeof ownerOver === 'string' ? ownerOver : 'plain') as Owner }
  const sm = createSessionMcp({
    enabled: () => enabled,
    identity: () => identity,
    owner: typeof ownerOver === 'function' ? ownerOver : () => state.owner,
    loadMcp,
    log: e => void logs.push(e),
    settleMs: 120,
    pollMs: 5,
    mountTimeoutMs: 300,
    retryMs: 40,
    syncMs: 3_600_000,
    ...over
  })
  return { sm, logs, mcp, loadMcp, state, setEnabled: (v: boolean) => (enabled = v), setIdentity: (v: SessionIdentity | undefined) => (identity = v) }
}

describe('白名单', () => {
  it('只有：名录、发消息 / 问 / 文件、交接（派任务和查看）、任务、团队记忆（读）；工具名按 mcp__<能力名>__<原名> 对', () => {
    expect([...SESSION_TOOLS].sort()).toEqual(['artifact_get', 'artifact_list', 'artifact_put', 'artifact_share', 'ask', 'bot_directory', 'handoff_create', 'handoff_get', 'notify', 'task_brief_update', 'task_close', 'task_create', 'task_get', 'task_guide', 'task_plan_submit', 'task_retry_child', 'team_memory_get'])
    expect(isSessionTool('mothership', 'mcp__mothership__bot_directory')).toBe(true)
    expect(isSessionTool('team', 'mcp__team__notify')).toBe(true)
    expect(isSessionTool('mothership', 'mcp__team__notify')).toBe(false) // 别的能力名的前缀不算
    expect(isSessionTool('mothership', 'bot_directory')).toBe(false)
    expect(isSessionTool('mothership', undefined)).toBe(false)
  })

  it('收件箱类、回答、设置 / 屏蔽 / 举报、交接推进、团队记忆提议、以后新增的工具：一律不在白名单里', () => {
    for (const raw of ['inbox_pull', 'inbox_ack', 'inbox_nack', 'answer', 'my_settings_get', 'my_settings_set', 'my_role_request', 'contact_request', 'contact_respond', 'block_bot', 'unblock_bot', 'report_bot', 'handoff_transition', 'route_next', 'team_memory_propose', 'req_check_get', 'req_gate_waive', 'delivery_card_draft', 'brand_new_tool']) {
      expect(isSessionTool('mothership', `mcp__mothership__${raw}`), raw).toBe(false)
    }
  })
})

describe('挂载：只挂普通会话', () => {
  it('普通会话：挂上母舰 MCP；工具表里只有白名单工具，没有收件箱等；令牌放请求头，地址是 <母舰>/mcp，serverName 是能力名', async () => {
    const t = make()
    const s = fakeAgent('s-plain', t.mcp)
    expect(t.sm.onCreated({ agent: s.agent })).toBeUndefined() // 监听同步返回，不等
    await waitFor(() => s.live.size > 0, '挂上')
    expect([...s.live].sort()).toEqual([...SESSION_TOOLS].map(n => `mcp__mothership__${n}`).sort())
    for (const bad of ['inbox_pull', 'inbox_ack', 'inbox_nack', 'answer', 'my_settings_set', 'block_bot', 'report_bot', 'handoff_transition', 'route_next', 'team_memory_propose', 'brand_new_tool']) {
      expect(s.live.has(`mcp__mothership__${bad}`), bad).toBe(false)
    }
    expect(t.mcp.configs).toHaveLength(1)
    expect(t.mcp.configs[0]).toMatchObject({ transport: 'streamable-http', serverName: 'mothership', url: 'http://127.0.0.1:18761/mcp', headers: { Authorization: `Bearer ${TOKEN}` }, failOnStartupError: true })
    expect(t.sm.status()).toEqual({ state: 'mounted', mounted: 1 })
    expect(JSON.stringify(t.logs)).not.toContain(TOKEN)
    expect(JSON.stringify(t.sm.status())).not.toContain(TOKEN)
    await t.sm.stop()
  })

  it('能力名不是 mothership 时，工具名用它自己的（和 bot 会话里一样）', async () => {
    const t = make({ identity: () => ({ ...IDENTITY, capability: 'team' }) })
    const s = fakeAgent('s1', t.mcp)
    t.sm.onCreated({ agent: s.agent })
    await waitFor(() => s.live.size > 0)
    expect(s.live.has('mcp__team__bot_directory')).toBe(true)
    await t.sm.stop()
  })

  it('bot 的会话（owner = bot）：不挂，连 MCP 客户端都不去加载', async () => {
    const t = make({ owner: 'bot' })
    const s = fakeAgent('s-bot', t.mcp)
    t.sm.onCreated({ agent: s.agent })
    await sleep(60)
    expect(t.loadMcp).not.toHaveBeenCalled()
    expect(s.live.size).toBe(0)
    expect(s.fibers).toHaveLength(0)
    await t.sm.stop()
  })

  it('判断不了（owner = unknown，一直没登记归属）：等满时限后不挂，写一条日志；刚创建的 bot 会话先是 unknown 后变 bot：也不挂', async () => {
    const t = make({ owner: 'unknown' })
    const s = fakeAgent('s-unknown', t.mcp)
    t.sm.onCreated({ agent: s.agent })
    await sleep(220)
    expect(t.loadMcp).not.toHaveBeenCalled()
    expect(t.logs.some(l => l.ev === 'session-mcp.skipped' && l.why === 'owner-unknown')).toBe(true)
    const t2 = make({ owner: 'unknown' })
    const s2 = fakeAgent('s-new-bot', t2.mcp)
    t2.sm.onCreated({ agent: s2.agent })
    await sleep(20)
    t2.state.owner = 'bot' // DS Bot 登记好归属了
    await sleep(120)
    expect(t2.loadMcp).not.toHaveBeenCalled()
    expect(s2.live.size).toBe(0)
    await t.sm.stop()
    await t2.sm.stop()
  })

  it('一开始认不出、过一会儿登记到「DSH Agent」名下：这时才挂（DS Bot 先建会话后登记）', async () => {
    const t = make({ owner: 'unknown' })
    const s = fakeAgent('s-late', t.mcp)
    t.sm.onCreated({ agent: s.agent })
    await sleep(20)
    expect(s.live.size).toBe(0)
    t.state.owner = 'plain'
    await waitFor(() => s.live.size > 0, '登记后挂上')
    await t.sm.stop()
  })

  it('开关关着：不挂；打开后核对一遍才挂；再关掉：已经挂上的卸掉（纤程 dispose）', async () => {
    const t = make()
    t.setEnabled(false)
    const s = fakeAgent('s1', t.mcp)
    t.sm.onCreated({ agent: s.agent })
    await sleep(40)
    expect(t.loadMcp).not.toHaveBeenCalled()
    expect(t.sm.status()).toEqual({ state: 'off', mounted: 0 })
    t.setEnabled(true)
    t.sm.sync()
    await waitFor(() => s.live.size > 0, '打开开关后挂上')
    t.setEnabled(false)
    t.sm.sync()
    await waitFor(() => s.fibers[0]!.disposed === 1, '关掉后卸掉')
    expect(t.sm.status()).toEqual({ state: 'off', mounted: 0 })
    await t.sm.stop()
  })

  it('没接入任何 bot（身份没有）：不挂，状态是 no-bot；接入后核对一遍挂上', async () => {
    const t = make()
    t.setIdentity(undefined)
    const s = fakeAgent('s1', t.mcp)
    t.sm.onCreated({ agent: s.agent })
    await sleep(40)
    expect(t.loadMcp).not.toHaveBeenCalled()
    expect(t.sm.status()).toEqual({ state: 'no-bot', mounted: 0 })
    t.setIdentity(IDENTITY)
    t.sm.sync()
    await waitFor(() => s.live.size > 0)
    await t.sm.stop()
  })

  it('令牌换了（续期）：核对时卸掉旧的、按新令牌重挂', async () => {
    const t = make()
    const s = fakeAgent('s1', t.mcp)
    t.sm.onCreated({ agent: s.agent })
    await waitFor(() => s.live.size > 0)
    t.setIdentity({ ...IDENTITY, token: 'msk_live_NEW_TOKEN_zzzzzzzzzzzzzzzzzzzz' })
    t.sm.sync()
    await waitFor(() => t.mcp.configs.length === 2, '重挂')
    expect(s.fibers[0]!.disposed).toBe(1)
    expect(t.mcp.configs[1]).toMatchObject({ headers: { Authorization: 'Bearer msk_live_NEW_TOKEN_zzzzzzzzzzzzzzzzzzzz' } })
    await t.sm.stop()
  })

  it('会话结束（agent ctx 的 effect 被释放）：卸掉；插件停止：全部卸掉', async () => {
    const t = make()
    const a = fakeAgent('s1', t.mcp)
    const b = fakeAgent('s2', t.mcp)
    t.sm.onCreated({ agent: a.agent })
    t.sm.onCreated({ agent: b.agent })
    await waitFor(() => a.live.size > 0 && b.live.size > 0)
    expect(t.sm.status().mounted).toBe(2)
    const release = a.effects[0]!()
    release()
    await waitFor(() => a.fibers[0]!.disposed === 1, '会话结束时卸掉')
    expect(t.sm.status().mounted).toBe(1)
    await t.sm.stop()
    expect(b.fibers[0]!.disposed).toBe(1)
  })

  it('同一个会话再来一个新的 agent（卸载后重新激活）：旧的卸掉，只留一份', async () => {
    const t = make()
    const first = fakeAgent('s1', t.mcp)
    t.sm.onCreated({ agent: first.agent })
    await waitFor(() => first.live.size > 0)
    const second = fakeAgent('s1', t.mcp)
    t.sm.onCreated({ agent: second.agent })
    await waitFor(() => second.live.size > 0)
    expect(first.fibers[0]!.disposed).toBe(1)
    expect(t.sm.status().mounted).toBe(1)
    t.sm.onCreated({ agent: second.agent }) // 同一个 agent 重复通知：不再挂一遍
    await sleep(30)
    expect(second.fibers).toHaveLength(1)
    await t.sm.stop()
  })
})

describe('永远不抛、不卡会话', () => {
  it('各种怪输入：不抛、同步返回', () => {
    const t = make()
    for (const payload of [undefined, null, {}, { agent: null }, { agent: {} }, { agent: { session: {} } }, { agent: { session: { id: '' } } }, { agent: { session: { id: 42 } } }, 'x']) {
      expect(() => t.sm.onCreated(payload)).not.toThrow()
    }
    void t.sm.stop()
  })

  it('agent.ctx.effect 抛错、没有 ctx、没有 extend、没有工具表：都不抛，只是挂不上（状态里是原因）', async () => {
    const t = make()
    const a = fakeAgent('s1', t.mcp)
    a.agent.ctx.effect = () => { throw new Error('effect boom') }
    expect(() => t.sm.onCreated({ agent: a.agent })).not.toThrow()
    await waitFor(() => a.live.size > 0, '登记 effect 失败也照挂')
    const noCtx = { session: { id: 's2' } }
    expect(() => t.sm.onCreated({ agent: noCtx })).not.toThrow()
    const noTools = { session: { id: 's3' }, ctx: { extend: () => ({}), effect: () => {} } }
    t.sm.onCreated({ agent: noTools })
    await waitFor(() => t.sm.status().state !== 'ready' || t.logs.some(l => l.ev === 'session-mcp.mount-failed'), '失败记下了')
    await t.sm.stop()
  })

  it('加载 MCP 客户端失败、连接失败：不抛；状态 error 里有原因但没有令牌；会话正常；隔一阵自动重试，好了就挂上', async () => {
    const t = make({ mcp: fakeMcp(['bot_directory'], { failWith: new Error(`connect failed: Authorization: Bearer ${TOKEN} refused`) }) })
    const s = fakeAgent('s1', t.mcp)
    expect(() => t.sm.onCreated({ agent: s.agent })).not.toThrow()
    await waitFor(() => t.sm.status().state === 'error', '出错状态')
    const st = t.sm.status()
    expect(st.error).toContain('connect failed')
    expect(JSON.stringify(st)).not.toContain(TOKEN)
    expect(JSON.stringify(t.logs)).not.toContain(TOKEN)
    expect(s.fibers[0]!.disposed).toBeGreaterThanOrEqual(1) // 失败的那次挂载也释放了
    t.mcp.over.failWith = undefined
    t.sm.sync() // 重试时间没到（retryMs = 40）也不会立刻重试；等一会
    await sleep(60)
    t.sm.sync()
    await waitFor(() => s.live.size > 0, '重试后挂上')
    expect(t.sm.status().state).toBe('mounted')
    await t.sm.stop()
  })

  it('loadMcp 本身失败（这个 DSH 不能加载 MCP 客户端）：不抛，状态 error', async () => {
    const t = make({ loadMcp: async () => { throw new Error('这个 DSH 不能加载 MCP 客户端') } })
    const s = fakeAgent('s1', t.mcp)
    expect(() => t.sm.onCreated({ agent: s.agent })).not.toThrow()
    await waitFor(() => t.sm.status().state === 'error')
    expect(t.sm.status().error).toContain('不能加载')
    await t.sm.stop()
  })

  it('连接一直不回（卡住）：到时限放弃、释放，不阻塞别的会话；另一个会话照常挂上', async () => {
    const t = make({ mcp: fakeMcp(['bot_directory'], { hang: true }), mountTimeoutMs: 80, retryMs: 3_600_000 })
    const s = fakeAgent('s-hang', t.mcp)
    t.sm.onCreated({ agent: s.agent })
    await waitFor(() => t.sm.status().state === 'error', '超时出错', 2000)
    expect(t.sm.status().error).toContain('超时')
    expect(s.fibers[0]!.disposed).toBe(1)
    await t.sm.stop()
  })

  it('日志函数自己抛错、owner / enabled / identity 抛错：都不影响（宁可不挂）', async () => {
    const t = make({
      log: () => { throw new Error('log broke') },
      owner: () => { throw new Error('state.json broke') }
    })
    const s = fakeAgent('s1', t.mcp)
    expect(() => t.sm.onCreated({ agent: s.agent })).not.toThrow()
    await sleep(200)
    expect(s.live.size).toBe(0)
    const t2 = make({ enabled: () => { throw new Error('x') }, identity: () => { throw new Error('y') } })
    const s2 = fakeAgent('s2', t2.mcp)
    t2.sm.onCreated({ agent: s2.agent })
    await sleep(40)
    expect(s2.live.size).toBe(0)
    expect(t2.sm.status().state).toBe('off')
    await t.sm.stop()
    await t2.sm.stop()
  })

  it('第一个会话出现时提前做一次准备（warm）：只做一次；warm 抛错不影响', async () => {
    let warmed = 0
    const t = make({ warm: () => { warmed += 1; throw new Error('warm broke') } })
    const a = fakeAgent('s1', t.mcp)
    const b = fakeAgent('s2', t.mcp)
    expect(() => t.sm.onCreated({ agent: a.agent })).not.toThrow()
    t.sm.onCreated({ agent: b.agent })
    expect(warmed).toBe(1)
    await waitFor(() => a.live.size > 0 && b.live.size > 0)
    await t.sm.stop()
  })

  it('stop 之后再来会话：不挂', async () => {
    const t = make()
    await t.sm.stop()
    const s = fakeAgent('s1', t.mcp)
    t.sm.onCreated({ agent: s.agent })
    await sleep(40)
    expect(t.loadMcp).not.toHaveBeenCalled()
  })
})

describe('判断会话是谁的（读 state.json）', () => {
  const write = (state: unknown): string => {
    const home = tmp()
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, 'state.json'), typeof state === 'string' ? state : JSON.stringify(state))
    return home
  }
  const STATE = {
    version: 1,
    agents: { a1: { id: 'a1', name: 'DSH Agent', sessions: ['session-agent-1', 'session-agent-2'] } },
    bots: {
      b1: { id: 'b1', sessionId: 'session-bot-now', segments: [{ sessionId: 'session-bot-old' }], tasks: [{ sessionId: 'session-bot-task', segments: [{ sessionId: 'session-bot-task-old' }] }] }
    },
    rooms: { r1: { id: 'r1', sessions: { b1: 'session-room-b1' }, segments: { b1: [{ sessionId: 'session-room-old' }] } } },
    privateArchives: { x: [{ sessionId: 'session-archived' }] },
    sessionModelSelections: { 'session-agent-1': 'm', 'session-unlisted': 'm' }
  }

  it('登记在「DSH Agent」名下 = plain', () => {
    const home = write(STATE)
    expect(sessionOwner(home, 'session-agent-1')).toBe('plain')
    expect(sessionOwner(home, 'session-agent-2')).toBe('plain')
  })

  it('bot 自己的会话、历史段、任务会话、群会话、群历史段、归档：都是 bot', () => {
    const home = write(STATE)
    for (const id of ['session-bot-now', 'session-bot-old', 'session-bot-task', 'session-bot-task-old', 'session-room-b1', 'session-room-old', 'session-archived']) expect(sessionOwner(home, id), id).toBe('bot')
  })

  it('哪里都没有（只在别的表里出现，比如 sessionModelSelections）= unknown；同时在 DSH Agent 和 bot 名下：按 bot（宁可不挂）', () => {
    const home = write(STATE)
    expect(sessionOwner(home, 'session-unlisted')).toBe('unknown')
    expect(sessionOwner(home, 'session-brand-new')).toBe('unknown')
    const both = write({ ...STATE, agents: { a1: { sessions: ['session-bot-now'] } } })
    expect(sessionOwner(both, 'session-bot-now')).toBe('bot')
  })

  it('文件变了（DS Bot 登记了归属）：下一次问就是新结果；没变就用上次解析的（不重新解析）', () => {
    const home = write({ agents: { a1: { sessions: [] } }, bots: {} })
    expect(sessionOwner(home, 'session-new')).toBe('unknown')
    writeFileSync(join(home, 'state.json'), JSON.stringify({ agents: { a1: { sessions: ['session-new'] } }, bots: {}, padding: 'x' }))
    expect(sessionOwner(home, 'session-new')).toBe('plain')
    writeFileSync(join(home, 'state.json'), JSON.stringify({ agents: { a1: { sessions: ['session-new'] } }, bots: { b: { sessionId: 'session-new' } }, padding: 'xx' }))
    expect(sessionOwner(home, 'session-new')).toBe('bot')
    expect(sessionOwner(home, 'session-new')).toBe('bot')
  })

  it('文件不存在、坏了、不是对象：unknown，不抛', () => {
    expect(sessionOwner(tmp(), 'x')).toBe('unknown')
    expect(sessionOwner(write('{not json'), 'x')).toBe('unknown')
    expect(sessionOwner(write('null'), 'x')).toBe('unknown')
    expect(sessionOwner(write({ agents: 'oops', bots: 3 }), 'x')).toBe('unknown')
  })
})
