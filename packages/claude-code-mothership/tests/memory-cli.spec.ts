import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runMemoryCommand, registerMemoryCommands } from '../src/memory/cli.ts'
import { createMemory, memorySync, memoryTools, syncOnce } from '../src/memory/index.ts'
import { readMemoryState } from '../src/memory/state.ts'
import { FakeClient, entry, put, sandbox } from './memory-fixtures.ts'
import type { Sandbox } from './memory-fixtures.ts'
import { sleep, waitFor } from './helpers/fake-mothership.ts'

let sb: Sandbox
let c: FakeClient
let out: string[]
let err: string[]
beforeEach(() => {
  sb = sandbox()
  c = new FakeClient()
  out = []
  err = []
})
afterEach(() => sb.restore())

const run = (...args: string[]) => runMemoryCommand(args, { out: l => out.push(l), err: l => err.push(l) }, { client: c.asClient(), config: sb.config })

describe('mothership-cc memory …', () => {
  it('add：来源是 person，直接生效；--topic 带上', async () => {
    expect(await run('add', '合并前', '必须', '过评审', '--topic', '流程')).toBe(0)
    expect(c.proposeTeamMemory.mock.calls[0]![0]).toEqual({ text: '合并前 必须 过评审', topic: '流程', source: 'person' })
    expect(out.join('\n')).toContain('已加入团队记忆')
  })

  it('add：没内容 / 有敏感内容 → 退出码 1，不提交', async () => {
    expect(await run('add', '')).toBe(1)
    expect(await run('add', '电话 13800138000')).toBe(1)
    expect(c.proposeTeamMemory).not.toHaveBeenCalled()
    expect(err.join('\n')).toContain('没有提交')
  })

  it('add：-- 之后的全是内容（内容可以以 -- 开头）', async () => {
    await run('add', '--', '--force 要慎用')
    expect(c.proposeTeamMemory.mock.calls[0]![0].text).toBe('--force 要慎用')
  })

  it('没登录（没有 client 也没有凭据文件）：提示先 login', async () => {
    const code = await runMemoryCommand(['add', 'x'], { out: l => out.push(l), err: l => err.push(l) }, { config: sb.config })
    expect(code).toBe(1)
    expect(err.join('\n')).toContain('mothership-cc login')
  })

  it('backup on / off / status：默认关；开关写进 state.json 的 memory 键', async () => {
    expect(readMemoryState().backup).toBe(false)
    await run('backup', 'status')
    expect(out.at(-1)).toContain('关')
    await run('backup', 'on')
    expect(readMemoryState().backup).toBe(true)
    expect(out.at(-1)).toContain('脱敏')
    expect(JSON.parse(readFileSync(join(sb.home, 'state.json'), 'utf8')).memory.backup).toBe(true)
    await run('backup', 'off')
    expect(readMemoryState().backup).toBe(false)
    expect(await run('backup', 'maybe')).toBe(1)
  })

  it('restore：把备份取回来', async () => {
    await run('backup', 'on')
    put(join(sb.claude, 'CLAUDE.md'), '规则\n')
    await syncOnce({ client: c.asClient(), config: sb.config, log: () => {} })
    expect(c.journal.length).toBeGreaterThan(0)
    sb.restore()
    sb = sandbox()
    expect(await run('restore')).toBe(0)
    expect(readFileSync(join(sb.claude, 'CLAUDE.md'), 'utf8')).toBe('规则\n')
    expect(out.at(-1)).toContain('写回原位置 1 个')
  })

  it('sync / status / help / 未知子命令', async () => {
    c.entries = [entry(1, 'M-1', '团队规则')]
    expect(await run('sync')).toBe(0)
    expect(out.at(-1)).toContain('新写 1 条')
    expect(await run('status')).toBe(0)
    expect(out.at(-1)).toContain('本机 1 条')
    expect(await run('help')).toBe(0)
    expect(await run('nope')).toBe(1)
  })

  it('registerMemoryCommands 把 memory 命令挂到程序上', async () => {
    const seen: string[] = []
    registerMemoryCommands({
      command: name => {
        seen.push(name)
      }
    })
    expect(seen).toEqual(['memory'])
  })
})

describe('后台同步（memorySync）', () => {
  it('默认导出：一个本地工具 + 一个后台任务；启动后马上停也不出错、不碰网络', async () => {
    expect(memoryTools().map(t => t.name)).toEqual(['team_memory_propose_local'])
    const h = memorySync.start({ client: c.asClient(), log: () => {} })
    await h.stop()
    expect(c.teamMemory).not.toHaveBeenCalled()
  })

  it('启动后拉一轮，之后按间隔再拉；stop 后不再拉', async () => {
    c.entries = [entry(1, 'M-1', '团队规则')]
    const { sync } = createMemory({ ...sb.config, syncIntervalMs: 60 })
    const h = sync.start({ client: c.asClient(), log: () => {} })
    await waitFor(() => c.teamMemory.mock.calls.length >= 3, '拉了三轮')
    expect(readFileSync(join(sb.home, 'team-memory', 'M-1.md'), 'utf8')).toContain('团队规则')
    await h.stop()
    const n = c.teamMemory.mock.calls.length
    await sleep(150)
    expect(c.teamMemory.mock.calls.length).toBe(n)
  })

  it('一步出错不拖累别的步骤，也不抛出来', async () => {
    const logs: Array<Record<string, unknown>> = []
    c.teamMemory.mockRejectedValue(new Error('network down'))
    await run('backup', 'on')
    put(join(sb.claude, 'CLAUDE.md'), '规则\n')
    await expect(syncOnce({ client: c.asClient(), config: sb.config, log: e => logs.push(e) })).resolves.toBeUndefined()
    expect(logs.some(l => l.ev === 'memory.sync.error' && l.step === 'team-pull')).toBe(true)
    expect(c.journal.length).toBeGreaterThan(0) // 备份照做
  })

  it('日志里没有正文', async () => {
    const logs: Array<Record<string, unknown>> = []
    c.entries = [entry(1, 'M-1', '很机密的团队规则正文')]
    await syncOnce({ client: c.asClient(), config: sb.config, log: e => logs.push(e) })
    expect(JSON.stringify(logs)).not.toContain('很机密')
  })
})
