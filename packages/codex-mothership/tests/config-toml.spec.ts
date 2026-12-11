import { describe, expect, it } from 'vitest'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { parse } from 'smol-toml'
import { APPROVED_TOOLS, ConfigError, addServer, inspectConfig, mcpBlock, removeServer, writeWithBackup } from '../src/config-toml.ts'
import type { McpEntry } from '../src/config-toml.ts'
import { SAMPLE_CONFIG, at, tmp } from './helpers/tmp.ts'

const entry: McpEntry = { command: 'mothership-codex', args: ['mcp'], toolTimeoutSec: 1800, startupTimeoutSec: 30 }

describe('addServer / removeServer', () => {
  it('adds the table at the end and keeps every other byte (comments, formatting)', () => {
    const r = addServer(SAMPLE_CONFIG, entry)
    expect(r.change).toBe('added')
    expect(r.text.startsWith(SAMPLE_CONFIG)).toBe(true)
    const parsed = parse(r.text) as Record<string, any>
    const { tools, ...server } = parsed.mcp_servers.mothership
    expect(server).toEqual({ command: 'mothership-codex', args: ['mcp'], tool_timeout_sec: 1800, startup_timeout_sec: 30 })
    expect(Object.keys(tools).sort()).toEqual([...APPROVED_TOOLS].sort())
    expect(parsed.mcp_servers.docs.command).toBe('npx')
    expect(parsed.model_providers.custom.base_url).toBe('https://gateway.example.test/v1')
  })

  it.each([
    ['normal file', SAMPLE_CONFIG],
    ['no trailing newline', 'model = "x"'],
    ['several trailing blank lines', 'model = "x"\n\n\n'],
    ['empty file', ''],
    ['only comments', '# nothing here\n'],
    ['CRLF line endings', 'model = "x"\r\n[features]\r\nhooks = true\r\n']
  ])('install then uninstall gives back the original bytes (%s)', (_name, original) => {
    const added = addServer(original, entry)
    expect(removeServer(added.text)).toEqual({ text: original, removed: true })
  })

  it('is idempotent and updates in place when the command changes', () => {
    const once = addServer(SAMPLE_CONFIG, entry).text
    expect(addServer(once, entry)).toEqual({ text: once, change: 'unchanged' })
    const updated = addServer(once, { ...entry, command: '/opt/bin/mothership-codex', toolTimeoutSec: 900 })
    expect(updated.change).toBe('updated')
    expect((parse(updated.text) as any).mcp_servers.mothership).toMatchObject({ command: '/opt/bin/mothership-codex', tool_timeout_sec: 900 })
    expect(updated.text.split('managed block >>>').length).toBe(2) // 还是一段
    expect(removeServer(updated.text).text).toBe(SAMPLE_CONFIG)
  })

  it('keeps content the user wrote after our block when removing', () => {
    const withBlock = addServer('a = 1\n', entry).text
    const edited = `${withBlock}b = 2\n`
    expect(removeServer(edited).text).toBe('a = 1\nb = 2\n')
  })

  it('escapes special characters in the command', () => {
    const r = addServer('', { ...entry, command: 'C:\\tools\\"x"\\mothership-codex' })
    expect((parse(r.text) as any).mcp_servers.mothership.command).toBe('C:\\tools\\"x"\\mothership-codex')
  })

  it('refuses a file that is not valid TOML', () => {
    expect(() => addServer('this is = = not toml', entry)).toThrow(ConfigError)
  })

  it('refuses to override a [mcp_servers.mothership] the user wrote themselves', () => {
    const own = '[mcp_servers.mothership]\ncommand = "other"\n'
    expect(() => addServer(own, entry)).toThrow(/不是本工具添加的/)
    const inline = 'mcp_servers = { mothership = { command = "other" } }\n'
    expect(() => addServer(inline, entry)).toThrow(ConfigError)
  })

  it('approves exactly the agreed mothership tools one by one, and nothing else', () => {
    expect([...APPROVED_TOOLS].sort()).toEqual(['answer', 'artifact_get', 'artifact_share', 'bot_directory', 'handoff_get', 'handoff_transition', 'inbox_ack', 'inbox_nack', 'inbox_pull', 'mothership_status', 'mothership_team', 'mothership_wait', 'team_memory_propose_local'])
    const parsed = parse(addServer(SAMPLE_CONFIG, entry).text) as Record<string, any>
    for (const t of APPROVED_TOOLS) expect(parsed.mcp_servers.mothership.tools[t]).toEqual({ approval_mode: 'approve' })
    for (const t of ['ask', 'notify', 'handoff_create', 'block_bot', 'unblock_bot']) expect(parsed.mcp_servers.mothership.tools[t]).toBeUndefined()
    expect(parsed.mcp_servers.mothership.default_tools_approval_mode).toBeUndefined() // 不设服务级默认值：没列出的工具仍然询问
    expect(parsed.mcp_servers.docs).toEqual({ command: 'npx', args: ['-y', 'docs-mcp'], env: { LOCAL: '1' } }) // 别的 MCP 服务不受影响
    expect(parsed.approval_policy).toBe('on-request') // Codex 自身的审批设置不动
  })

  it('removeServer without our block changes nothing', () => {
    expect(removeServer(SAMPLE_CONFIG)).toEqual({ text: SAMPLE_CONFIG, removed: false })
  })

  it('mcpBlock contains no token-like fields', () => {
    expect(mcpBlock(entry, false)).not.toMatch(/^\s*(token|env|bearer_token_env_var|http_headers|env_http_headers)\b/m)
    expect(mcpBlock(entry, false)).not.toMatch(/bearer|authorization/i)
  })
})

describe('inspectConfig', () => {
  it('tells managed, foreign, missing and unparsable apart', () => {
    const dir = tmp()
    const p = at(dir, 'config.toml')
    expect(inspectConfig(p)).toEqual({ exists: false, managed: false, foreign: false })
    writeFileSync(p, SAMPLE_CONFIG)
    expect(inspectConfig(p)).toMatchObject({ exists: true, managed: false, foreign: false })
    writeFileSync(p, addServer(SAMPLE_CONFIG, entry).text)
    expect(inspectConfig(p)).toMatchObject({ managed: true, foreign: false, command: 'mothership-codex' })
    writeFileSync(p, '[mcp_servers.mothership]\ncommand = "x"\n')
    expect(inspectConfig(p)).toMatchObject({ managed: false, foreign: true, command: 'x' })
    writeFileSync(p, '= =')
    expect(inspectConfig(p).parseError).toBeTruthy()
  })
})

describe('writeWithBackup', () => {
  it('backs up the old file, keeps its permissions and never overwrites an earlier backup', () => {
    const dir = tmp()
    const p = at(dir, 'config.toml')
    writeFileSync(p, 'a = 1\n', { mode: 0o640 })
    const now = () => new Date('2026-12-07T10:00:00Z')
    const b1 = writeWithBackup(p, 'a = 2\n', now)!
    const b2 = writeWithBackup(p, 'a = 3\n', now)!
    expect(b1).not.toBe(b2)
    expect(readFileSync(b1, 'utf8')).toBe('a = 1\n')
    expect(readFileSync(b2, 'utf8')).toBe('a = 2\n')
    expect(readFileSync(p, 'utf8')).toBe('a = 3\n')
    expect(statSync(p).mode & 0o777).toBe(0o640)
    expect(readdirSync(dir).filter(f => f.includes('.tmp'))).toEqual([])
  })

  it('writes through a symlink instead of replacing it', () => {
    const dir = tmp()
    mkdirSync(at(dir, 'dotfiles'))
    const real = at(dir, 'dotfiles', 'config.toml')
    writeFileSync(real, 'a = 1\n')
    const link = at(dir, 'config.toml')
    symlinkSync(real, link)
    writeWithBackup(link, 'a = 2\n')
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toBe('a = 2\n')
  })

  it('creates the file (and directories) when there was none, with no backup', () => {
    const dir = tmp()
    const p = at(dir, 'nested', 'config.toml')
    expect(writeWithBackup(p, 'a = 1\n')).toBeNull()
    expect(existsSync(p)).toBe(true)
  })
})
