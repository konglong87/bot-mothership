import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MothershipClient } from '../src/client.ts'
import { writeCredentials } from '../src/credentials.ts'
import { runChecks } from '../src/doctor.ts'
import { clearRunnerStatus, healthReport, readRunnerStatus, writeRunnerStatus } from '../src/health.ts'
import { unreadHook } from '../src/hook.ts'
import { createProxy } from '../src/mcp-proxy.ts'
import { runCli } from '../src/cli.ts'
import { writeRunnerConfig } from '../src/runner/config.ts'
import { fakeMcp, startFakeMothership, tmp } from './helpers/fake-mothership.ts'
import type { FakeMothership } from './helpers/fake-mothership.ts'

let ms: FakeMothership
let saved: string | undefined
let home: string
beforeEach(async () => {
  ms = await startFakeMothership()
  saved = process.env.MOTHERSHIP_CC_HOME
  home = join(tmp(), 'home')
  process.env.MOTHERSHIP_CC_HOME = home
})
afterEach(async () => {
  await ms.close()
  if (saved === undefined) delete process.env.MOTHERSHIP_CC_HOME
  else process.env.MOTHERSHIP_CC_HOME = saved
})
const login = () => writeCredentials({ url: ms.url, botId: 'bot-a', token: ms.issue('bot-a'), instance: 'i1' })
const writeIndex = () => {
  mkdirSync(join(home, 'team-memory'), { recursive: true })
  writeFileSync(join(home, 'team-memory', 'INDEX.md'), '# 团队记忆目录\n\n- [提测前先跑 lint](a.md)\n')
}
const ctx = (out: string | null) => (out ? (JSON.parse(out) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext : null)

describe('SessionStart hook with team memory', () => {
  it('puts the team memory index after the unread hint (SessionStart only)', async () => {
    login()
    writeIndex()
    ms.inbox = { unread: 1, items: [{ id: 'm1', kind: 'ask', from: { id: 'bot-b', displayName: '张三' }, preview: 'hi', createdAt: '2026-12-07T00:00:00Z' }] }
    const start = ctx(await unreadHook('SessionStart'))!
    expect(start).toContain('1 条未读')
    expect(start).toContain('团队记忆目录')
    expect(start).toContain('提测前先跑 lint')
    expect(start.indexOf('未读')).toBeLessThan(start.indexOf('提测前先跑 lint'))
    expect(ctx(await unreadHook('UserPromptSubmit')) ?? '').not.toContain('团队记忆')
  })

  it('adds a one-line systemMessage the user can see when there is unread, none otherwise', async () => {
    login()
    writeIndex()
    ms.inbox = { unread: 2, items: [{ id: 'm1', kind: 'ask', from: { id: 'bot-b', displayName: '张三' }, preview: 'hi', createdAt: '2026-12-07T00:00:00Z' }] }
    const j = JSON.parse((await unreadHook('SessionStart'))!) as { systemMessage?: string; hookSpecificOutput: { additionalContext: string } }
    expect(j.systemMessage).toBe('母舰：2 条未读（张三 问询 等） · 说「处理母舰消息」来处理')
    expect(j.systemMessage).not.toContain('\n')
    ms.inbox = { unread: 0, items: [] }
    expect((JSON.parse((await unreadHook('SessionStart'))!) as { systemMessage?: string }).systemMessage).toBeUndefined()
  })

  it('shows the index even with no unread or when the mothership is unreachable', async () => {
    login()
    writeIndex()
    ms.inbox = { unread: 0, items: [] }
    expect(ctx(await unreadHook('SessionStart'))).toContain('提测前先跑 lint')
    await ms.close()
    expect(ctx(await unreadHook('SessionStart'))).toContain('提测前先跑 lint')
    ms = await startFakeMothership()
  })

  it('says nothing without an index and without unread', async () => {
    login()
    ms.inbox = { unread: 0, items: [] }
    expect(await unreadHook('SessionStart')).toBeNull()
  })
})

describe('proxy hides the forwarded team_memory_propose', () => {
  it('lists only the local propose tool and refuses calling the hidden one', async () => {
    ms.mcp = fakeMcp([{ name: 'ask' }, { name: 'team_memory_propose' }], () => 'ok')
    const client = new MothershipClient({ credentials: { url: ms.url, botId: 'bot-a', token: ms.issue('bot-a'), instance: 'i' } })
    const { memoryTools } = await import('../src/memory/index.ts')
    const proxy = createProxy({ client, tools: memoryTools() })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await proxy.start(a)
    const cc = new Client({ name: 't', version: '0' })
    await cc.connect(b)
    const names = (await cc.listTools()).tools.map(t => t.name)
    expect(names).toContain('team_memory_propose_local')
    expect(names).not.toContain('team_memory_propose')
    expect(names).toContain('ask')
    const r = await cc.callTool({ name: 'team_memory_propose', arguments: { text: 'x' } })
    expect(r.isError).toBe(true)
    expect(ms.requests.some(q => q.path === '/mcp' && JSON.stringify(q.body ?? '').includes('team_memory_propose"'))).toBe(false)
    await proxy.close()
  })
})

describe('health report shared by proxy and runner', () => {
  it('reports client kind, version, duty and runner state; falls back when the runner is not running', () => {
    let r = healthReport(home, false)
    expect(r).toMatchObject({ clientKind: 'claude-code', onDuty: false, runner: null, capability: 'ready' })
    expect(String(r.capabilityNote)).toContain('后台接活：未运行')
    mkdirSync(home, { recursive: true })
    writeRunnerStatus(home, { pid: process.pid, at: new Date().toISOString(), kind: 'claude-code', state: 'working', wakes1h: 2, failures1h: 1 })
    r = healthReport(home, true)
    expect(r).toMatchObject({ onDuty: true, runner: { kind: 'claude-code', state: 'working' }, wakeups1h: 2, failures1h: 1 })
    expect(String(r.capabilityNote)).toBe('值班中；后台接活：处理中')
    expect(readRunnerStatus(home, Date.now() + 4 * 60_000)).toBeNull() // 过期
    clearRunnerStatus(home)
    expect(readRunnerStatus(home)).toBeNull()
  })
})

describe('doctor runner check and cli wiring', () => {
  it('runner not enabled: just says so; enabled: checks directory, claude login and the runner', async () => {
    login()
    let checks = await runChecks({ claudeDir: join(tmp(), 'none') })
    expect(checks.find(c => c.name === '后台接活')).toMatchObject({ level: 'ok' })
    const dir = join(tmp(), 'work')
    mkdirSync(dir, { recursive: true })
    writeRunnerConfig(home, { enabled: true, cwd: dir, allowWrites: false })
    checks = await runChecks({ claudeDir: join(tmp(), 'none'), runnerAvailable: async () => ({ ok: false, reason: 'claude 命令行还没登录' }) })
    expect(checks.find(c => c.name === '后台接活目录')).toMatchObject({ level: 'ok' })
    expect(checks.find(c => c.name === 'claude 命令行')).toMatchObject({ level: 'fail' })
    expect(checks.find(c => c.name === '后台小程序')).toMatchObject({ level: 'warn' })
  })

  it('cli routes memory and runner subcommands', async () => {
    const out: string[] = []
    const io = { out: (l: string) => out.push(l), err: (l: string) => out.push(l) }
    expect(await runCli(['memory', 'help'], io)).toBe(0)
    expect(out.join('\n')).toContain('mothership-cc memory')
    out.length = 0
    expect(await runCli(['runner', 'help'], io)).toBe(0)
    expect(out.join('\n')).toContain('mothership-cc runner')
    out.length = 0
    expect(await runCli(['help'], io)).toBe(0)
    expect(out.join('\n')).toMatch(/memory[\s\S]*runner/)
  })
})
