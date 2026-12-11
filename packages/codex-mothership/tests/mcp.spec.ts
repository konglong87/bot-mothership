import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { writeCredentials } from 'claude-code-mothership/src/credentials.ts'
import { tmp } from './helpers/tmp.ts'

const created: Array<{ opts: any }> = []
const state = { started: 0, closed: 0, memConfig: undefined as any }

const tool = (name: string) => ({ name, description: name, inputSchema: {}, handler: async () => ({ text: name }) })
const bg = (name: string) => ({ name, start: () => ({ stop: async () => {} }) })

vi.mock('claude-code-mothership/src/mcp-proxy.ts', () => ({
  createProxy: (opts: any) => (created.push({ opts }), { start: async () => void (state.started += 1), close: async () => void (state.closed += 1) })
}))
vi.mock('claude-code-mothership/src/duty/index.ts', () => ({ dutyTools: () => [tool('mothership_wait')], presence: bg('presence') }))
vi.mock('claude-code-mothership/src/memory/index.ts', async importOriginal => ({
  ...(await importOriginal<object>()),
  createMemory: (config: any) => ((state.memConfig = config), { tools: () => [tool('team_memory_propose_local')], sync: bg('memory-sync') })
}))
vi.mock('claude-code-mothership/src/memory/cli.ts', () => ({
  runMemoryCommand: async (args: string[], _io: unknown, deps: any) => {
    state.memConfig = deps?.config
    ;(globalThis as any).__memArgs = args
    return 0
  }
}))

let saved: Record<string, string | undefined>
beforeEach(() => {
  created.length = 0
  state.started = state.closed = 0
  saved = { MOTHERSHIP_CC_HOME: process.env.MOTHERSHIP_CC_HOME, CODEX_HOME: process.env.CODEX_HOME }
  process.env.MOTHERSHIP_CC_HOME = join(tmp(), 'data')
  process.env.CODEX_HOME = join(tmp(), 'codex')
})
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

describe('mothership-codex mcp', () => {
  it('builds the shared proxy with duty + memory tools, and backs up only ~/.codex/AGENTS.md', async () => {
    writeCredentials({ url: 'https://m.example.test', botId: 'zs-codex', token: 't', instance: 'i' })
    const { runCodexMcp } = await import('../src/mcp.ts')
    const p = runCodexMcp({} as never)
    await vi.waitFor(() => expect(state.started).toBe(1))
    const opts = created[0]!.opts
    expect(opts.client).toBeTruthy()
    expect(opts.tools.map((t: any) => t.name)).toEqual(['mothership_wait', 'team_memory_propose_local', 'mothership_team'])
    expect(opts.backgrounds.map((b: any) => b.name)).toEqual(['presence', 'memory-sync'])
    expect(state.memConfig.backupSources()).toEqual([{ kind: 'file', label: 'codex/AGENTS.md', path: join(process.env.CODEX_HOME!, 'AGENTS.md') }])
    process.stdin.emit('close')
    expect(await p).toBe(0)
    expect(state.closed).toBe(1)
  })

  it('still starts (status-only proxy) when not logged in', async () => {
    const { runCodexMcp } = await import('../src/mcp.ts')
    const p = runCodexMcp({} as never)
    await vi.waitFor(() => expect(state.started).toBe(1))
    expect(created[0]!.opts.client).toBeNull()
    process.stdin.emit('close')
    await p
  })
})

describe('mothership-codex memory', () => {
  it('passes every argument (including flags) to the memory module with the Codex config', async () => {
    const { runCli } = await import('../src/cli.ts')
    const out: string[] = []
    const code = await runCli(['memory', 'add', '提交前跑测试', '--topic', '流程'], { out: l => out.push(l), err: l => out.push(l) }, { env: { ...process.env, MOTHERSHIP_CC_HOME: process.env.MOTHERSHIP_CC_HOME! } })
    expect(code).toBe(0)
    expect((globalThis as any).__memArgs).toEqual(['add', '提交前跑测试', '--topic', '流程'])
    expect(state.memConfig.backupSources()[0].path).toBe(join(process.env.CODEX_HOME!, 'AGENTS.md'))
  })
})
