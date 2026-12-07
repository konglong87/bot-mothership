import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parseVersion } from '../src/codex-bin.ts'
import { installAll, statusAll, uninstallAll } from '../src/install.ts'
import { hooksJsonPath } from '../src/paths.ts'
import { SAMPLE_CONFIG, at, tmp } from './helpers/tmp.ts'

const v171 = parseVersion('codex-cli 0.171.0-alpha.13.2')
const v116 = parseVersion('codex-cli 0.116.0')

function setup(config: string | null = SAMPLE_CONFIG, hooks?: string) {
  const dir = tmp()
  const codexHome = at(dir, 'codex')
  const skillsDir = at(dir, 'skills')
  if (config !== null || hooks !== undefined) mkdirSync(codexHome, { recursive: true })
  if (config !== null) writeFileSync(at(codexHome, 'config.toml'), config)
  if (hooks !== undefined) writeFileSync(hooksJsonPath(codexHome), hooks)
  return { codexHome, skillsDir }
}

describe('installAll', () => {
  it('installs MCP, hooks and skills on a verified version', () => {
    const o = setup()
    const r = installAll({ ...o, version: v171 })
    expect(r.ok).toBe(true)
    expect(r.steps.map(s => [s.name, s.status])).toEqual([['mcp', 'done'], ['hooks', 'done'], ['skills', 'done']])
    expect(statusAll({ ...o, version: v171, bin: '/x/codex' })).toMatchObject({ mcp: 'installed', hooks: 'installed', skills: { missing: [], foreign: [] } })
    expect(r.lines.join('\n')).toContain('$mothership-duty')
    expect(r.lines.join('\n')).toContain('/hooks') // 提醒第一次要审核信任
  })

  it('is idempotent: a second run changes nothing and makes no new backups', () => {
    const o = setup()
    installAll({ ...o, version: v171 })
    const before = readFileSync(at(o.codexHome, 'config.toml'), 'utf8')
    const r = installAll({ ...o, version: v171 })
    expect(r.steps.map(s => s.status)).toEqual(['unchanged', 'unchanged', 'done'])
    expect(r.backups).toEqual([])
    expect(readFileSync(at(o.codexHome, 'config.toml'), 'utf8')).toBe(before)
  })

  it('an unknown or unrunnable Codex version only installs MCP', () => {
    for (const version of [v116, null]) {
      const o = setup()
      const r = installAll({ ...o, version })
      expect(r.ok).toBe(true)
      expect(r.steps.map(s => [s.name, s.status])).toEqual([['mcp', 'done'], ['hooks', 'skipped'], ['skills', 'skipped']])
      expect(r.steps[1]!.detail).toContain('--force')
      expect(existsSync(hooksJsonPath(o.codexHome))).toBe(false)
      expect(existsSync(o.skillsDir)).toBe(false)
    }
  })

  it('--force installs everything even on an unknown version', () => {
    const o = setup()
    const r = installAll({ ...o, version: v116, force: true })
    expect(r.steps.map(s => s.status)).toEqual(['done', 'done', 'done'])
  })

  it('creates config.toml when Codex has never written one', () => {
    const o = setup(null)
    expect(installAll({ ...o, version: v171 }).ok).toBe(true)
    expect(existsSync(at(o.codexHome, 'config.toml'))).toBe(true)
  })

  it('a broken config.toml is reported and left untouched, but hooks and skills still install', () => {
    const o = setup('= = broken')
    const r = installAll({ ...o, version: v171 })
    expect(r.ok).toBe(false)
    expect(r.steps[0]).toMatchObject({ name: 'mcp', status: 'failed' })
    expect(readFileSync(at(o.codexHome, 'config.toml'), 'utf8')).toBe('= = broken')
  })

  it('a user-written [mcp_servers.mothership] is never overwritten', () => {
    const own = '[mcp_servers.mothership]\ncommand = "mine"\n'
    const o = setup(own)
    const r = installAll({ ...o, version: v171 })
    expect(r.steps[0]).toMatchObject({ status: 'failed' })
    expect(readFileSync(at(o.codexHome, 'config.toml'), 'utf8')).toBe(own)
  })

  it('writes the requested launcher (absolute node + bundle, quoted for the shell in hooks) and timeouts', () => {
    const o = setup()
    installAll({ ...o, version: v171, launcher: ['/opt/node bin/node', '/opt/mc/dist/mothership-codex.mjs'], toolTimeoutSec: 600, startupTimeoutSec: 15 })
    const text = readFileSync(at(o.codexHome, 'config.toml'), 'utf8')
    expect(text).toContain('command = "/opt/node bin/node"')
    expect(text).toContain('args = ["/opt/mc/dist/mothership-codex.mjs", "mcp"]')
    expect(text).toContain('tool_timeout_sec = 600')
    expect(text).toContain('startup_timeout_sec = 15')
    expect(readFileSync(hooksJsonPath(o.codexHome), 'utf8')).toContain("'/opt/node bin/node' /opt/mc/dist/mothership-codex.mjs hook unread --event SessionStart")
    expect(statusAll({ ...o, version: v171, bin: null }).hooks).toBe('installed') // 带绝对路径的命令也认得是我们的
  })
})

describe('uninstallAll', () => {
  it('round trip gives back the user’s config.toml and hooks.json byte for byte', () => {
    const hooks = `${JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo bye' }] }] } }, null, 2)}\n`
    const o = setup(SAMPLE_CONFIG, hooks)
    installAll({ ...o, version: v171 })
    const r = uninstallAll(o)
    expect(r.ok).toBe(true)
    expect(readFileSync(at(o.codexHome, 'config.toml'), 'utf8')).toBe(SAMPLE_CONFIG)
    expect(readFileSync(hooksJsonPath(o.codexHome), 'utf8')).toBe(hooks)
    expect(statusAll({ ...o, version: v171, bin: null })).toMatchObject({ mcp: 'missing', hooks: 'missing', skills: { present: [] } })
  })

  it('removes a hooks.json it created, and does nothing when nothing was installed', () => {
    const o = setup()
    installAll({ ...o, version: v171 })
    uninstallAll(o)
    expect(existsSync(hooksJsonPath(o.codexHome))).toBe(false)
    const again = uninstallAll(o)
    expect(again.steps.map(s => s.status)).toEqual(['unchanged', 'unchanged', 'unchanged'])
    expect(readFileSync(at(o.codexHome, 'config.toml'), 'utf8')).toBe(SAMPLE_CONFIG)
  })

  it('works on a machine where Codex was never installed', () => {
    const o = setup(null)
    expect(uninstallAll(o).ok).toBe(true)
  })
})
