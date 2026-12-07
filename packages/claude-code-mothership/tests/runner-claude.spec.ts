import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MCP_SERVER_NAME, MOTHERSHIP_TOOLS, buildClaudeArgs, createClaudeAdapter, parseClaudeOutput } from '../src/runner/claude.ts'
import type { RunTask } from '../src/runner/adapter.ts'
import { tmp } from './helpers/fake-mothership.ts'

const base = { prompt: '固定提示词', allowWrites: false }
const mcp = { command: '/usr/bin/node', args: ['/x/mothership-cc', 'mcp'] }

describe('buildClaudeArgs', () => {
  it('只读：dontAsk、只给 Read/Grep/Glob，免确认清单 = 母舰工具 + 读文件；提示词紧跟 -p', () => {
    const a = buildClaudeArgs(base, { mcp })
    expect(a.slice(0, 4)).toEqual(['-p', '固定提示词', '--output-format', 'json'])
    expect(a[a.indexOf('--permission-mode') + 1]).toBe('dontAsk')
    expect(a).toContain('--tools=Read,Grep,Glob')
    const allowed = a.find(x => x.startsWith('--allowedTools='))!.slice('--allowedTools='.length).split(',')
    expect(allowed).toEqual([...MOTHERSHIP_TOOLS.map(n => `mcp__${MCP_SERVER_NAME}__${n}`), 'Read', 'Grep', 'Glob'])
    expect(allowed.some(x => /Edit|Write|Bash/.test(x))).toBe(false)
    expect(a).not.toContain('--resume')
  })

  it('不含危险工具：block_bot / unblock_bot / ask / handoff_create / notify', () => {
    for (const n of ['block_bot', 'unblock_bot', 'ask', 'handoff_create', 'notify']) expect(MOTHERSHIP_TOOLS).not.toContain(n)
  })

  it('allowWrites：acceptEdits、加 Edit/Write，仍然没有 Bash，目录靠工作目录限定（不加 --add-dir）', () => {
    const a = buildClaudeArgs({ ...base, allowWrites: true }, { mcp })
    expect(a[a.indexOf('--permission-mode') + 1]).toBe('acceptEdits')
    expect(a).toContain('--tools=Read,Grep,Glob,Edit,Write')
    expect(a.join(' ')).not.toMatch(/Bash/)
    expect(a).not.toContain('--add-dir')
  })

  it('绝不跳过审批', () => {
    for (const allowWrites of [false, true]) {
      const text = buildClaudeArgs({ ...base, allowWrites, resumeId: 's1' }, { mcp }).join(' ')
      expect(text).not.toMatch(/bypassPermissions|dangerously|skip-permissions|--permission-mode default/)
    }
  })

  it('有 resumeId 用 --resume', () => {
    const a = buildClaudeArgs({ ...base, resumeId: 'sess-1' }, { mcp })
    expect(a.slice(-2)).toEqual(['--resume', 'sess-1'])
  })

  it('MCP 配置：只挂本机代理（--strict-mcp-config），凭据目录走环境变量，没有令牌', () => {
    const a = buildClaudeArgs(base, { mcp, home: '/h/codex' })
    expect(a).toContain('--strict-mcp-config')
    const cfg = JSON.parse(a.find(x => x.startsWith('--mcp-config='))!.slice('--mcp-config='.length))
    expect(cfg).toEqual({ mcpServers: { mothership: { command: '/usr/bin/node', args: ['/x/mothership-cc', 'mcp'], env: { MOTHERSHIP_CC_HOME: '/h/codex' } } } })
    expect(JSON.stringify(cfg)).not.toMatch(/token/i)
  })

  it('不读项目 / 本地 settings', () => {
    const a = buildClaudeArgs(base, { mcp })
    expect(a.slice(a.indexOf('--setting-sources'), a.indexOf('--setting-sources') + 2)).toEqual(['--setting-sources', 'user'])
  })
})

describe('parseClaudeOutput', () => {
  const ok = { type: 'result', subtype: 'success', is_error: false, result: '已回复  张三的问题\n完成', session_id: 'abc', permission_denials: [] }
  it('成功：done + sessionId + 一行摘要', () => {
    expect(parseClaudeOutput(JSON.stringify(ok), 0)).toEqual({ status: 'done', sessionId: 'abc', summary: '已回复 张三的问题 完成' })
  })
  it('有被拒绝的工具调用：waiting_approval', () => {
    const r = parseClaudeOutput(JSON.stringify({ ...ok, permission_denials: [{ tool_name: 'Edit', tool_use_id: 't1', tool_input: {} }] }), 0)
    expect(r).toMatchObject({ status: 'waiting_approval', sessionId: 'abc' })
  })
  it('is_error / 非 success 子类型 / 退出码非 0：failed', () => {
    expect(parseClaudeOutput(JSON.stringify({ ...ok, is_error: true, result: 'API error' }), 1)).toMatchObject({ status: 'failed', summary: 'API error', sessionId: 'abc' })
    expect(parseClaudeOutput(JSON.stringify({ ...ok, subtype: 'error_max_turns', result: undefined }), 0)).toMatchObject({ status: 'failed' })
    expect(parseClaudeOutput(JSON.stringify(ok), 2).status).toBe('failed')
  })
  it('没有输出 / 不是 JSON：failed，带 stderr', () => {
    expect(parseClaudeOutput('', 1, 'No conversation found')).toMatchObject({ status: 'failed', summary: expect.stringContaining('No conversation found') })
    expect(parseClaudeOutput('garbage', 0).status).toBe('failed')
  })
  it('输出是消息数组 / 前面混了别的行：取最后的 result', () => {
    expect(parseClaudeOutput(JSON.stringify([{ type: 'system' }, ok]), 0).sessionId).toBe('abc')
    expect(parseClaudeOutput(`warning\n${JSON.stringify(ok)}`, 0).status).toBe('done')
  })
})

/** 假的 claude 可执行文件（node 脚本）：记下收到的参数，按环境变量决定输出。 */
function fakeClaude(): { bin: string; argsFile: string } {
  const dir = tmp()
  const bin = join(dir, 'claude')
  const argsFile = join(dir, 'args.json')
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require('fs')
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('9.9.9 (fake)'); process.exit(0) }
if (a[0] === 'auth') { console.log(JSON.stringify({ loggedIn: process.env.FAKE_LOGGED_IN === '1' })); process.exit(process.env.FAKE_LOGGED_IN === '1' ? 0 : 1) }
fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify({ args: a, cwd: process.cwd() }))
if (process.env.FAKE_HANG) setTimeout(() => {}, 60000)
else console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 'sess-42', permission_denials: [] }))
`
  )
  chmodSync(bin, 0o755)
  return { bin, argsFile }
}

describe('createClaudeAdapter（假的 claude 命令行；真实调用未测：本机 claude 没登录）', () => {
  const task = (over: Partial<RunTask> = {}): RunTask => ({ prompt: 'p', cwd: tmp(), timeoutMs: 5000, allowWrites: false, signal: new AbortController().signal, log: () => {}, ...over })

  it('available：找不到命令行', async () => {
    const r = await createClaudeAdapter({ bin: '/nonexistent/claude' }).available()
    expect(r.ok).toBe(false)
    expect(r.reason).toContain('找不到')
  })

  it('available：没登录 / 已登录（读 claude auth status 的 JSON，不替成员登录）', async () => {
    const { bin } = fakeClaude()
    delete process.env.FAKE_LOGGED_IN
    const no = await createClaudeAdapter({ bin }).available()
    expect(no.ok).toBe(false)
    expect(no.reason).toContain('claude auth login')
    process.env.FAKE_LOGGED_IN = '1'
    try {
      expect(await createClaudeAdapter({ bin }).available()).toEqual({ ok: true })
    } finally {
      delete process.env.FAKE_LOGGED_IN
    }
  })

  it('run：在工作目录里执行，带上拼好的参数，解析出 session_id', async () => {
    const { bin, argsFile } = fakeClaude()
    const t = task({ resumeId: 'prev' })
    const r = await createClaudeAdapter({ bin, mcp }).run(t)
    expect(r).toEqual({ status: 'done', sessionId: 'sess-42', summary: 'ok' })
    const seen = JSON.parse(readFileSync(argsFile, 'utf8')) as { args: string[]; cwd: string }
    expect(seen.args).toEqual(buildClaudeArgs(t, { bin, mcp }))
    expect(seen.cwd).toContain(t.cwd.replace(/^\/private/, ''))
  })

  it('run：被 abort（超时 / 停止）就杀掉子进程并返回 timeout', async () => {
    const { bin } = fakeClaude()
    process.env.FAKE_HANG = '1'
    try {
      const ac = new AbortController()
      const p = createClaudeAdapter({ bin, mcp }).run(task({ signal: ac.signal }))
      setTimeout(() => ac.abort(), 200)
      expect(await p).toEqual({ status: 'timeout' })
    } finally {
      delete process.env.FAKE_HANG
    }
  })

  it('run：启动失败 = failed', async () => {
    const r = await createClaudeAdapter({ bin: '/nonexistent/claude', mcp }).run(task())
    expect(r.status).toBe('failed')
  })
})
