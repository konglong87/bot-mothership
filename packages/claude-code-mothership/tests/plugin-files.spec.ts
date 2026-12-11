import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import pkg from '../package.json' with { type: 'json' }
import { PLUGIN_VERSION } from '../src/version.ts'

const root = join(import.meta.dirname, '..')
const repoRoot = join(root, '..', '..')
const json = (p: string) => JSON.parse(readFileSync(p, 'utf8')) as Record<string, any>

describe('plugin files', () => {
  it('main skill tells the bot to show `readable` to people and paste the JSON only on request', () => {
    const md = readFileSync(join(root, 'skills', 'mothership', 'SKILL.md'), 'utf8')
    expect(md).toContain('`readable`')
    expect(md).toContain('原文 / JSON')
  })

  it('versions agree: package.json, version.ts, plugin.json, marketplace.json', () => {
    const plugin = json(join(root, '.claude-plugin', 'plugin.json'))
    const market = json(join(repoRoot, '.claude-plugin', 'marketplace.json'))
    expect(plugin.version).toBe(pkg.version)
    expect(PLUGIN_VERSION).toBe(pkg.version)
    expect(market.plugins[0].version).toBe(pkg.version)
    expect(plugin.name).toBe('mothership')
  })

  it('marketplace points at this package', () => {
    const market = json(join(repoRoot, '.claude-plugin', 'marketplace.json'))
    expect(market.name).toBeTruthy()
    expect(market.owner.name).toBeTruthy()
    const entry = market.plugins[0]
    expect(entry.name).toBe('mothership')
    expect(existsSync(join(repoRoot, entry.source, '.claude-plugin', 'plugin.json'))).toBe(true)
  })

  it('.mcp.json declares the stdio proxy without any token', () => {
    const text = readFileSync(join(root, '.mcp.json'), 'utf8')
    const mcp = JSON.parse(text)
    expect(mcp.mcpServers.mothership.command).toBe('node')
    expect(mcp.mcpServers.mothership.args).toEqual(['${CLAUDE_PLUGIN_ROOT}/dist/mothership-cc.mjs', 'mcp'])
    expect(text).not.toMatch(/token|bearer|authorization/i)
  })

  it('hooks: SessionStart and UserPromptSubmit call hook unread, fail-safe, short timeout', () => {
    const hooks = json(join(root, 'hooks', 'hooks.json')).hooks
    for (const ev of ['SessionStart', 'UserPromptSubmit']) {
      const h = hooks[ev][0].hooks[0]
      expect(h.type).toBe('command')
      expect(h.command).toContain(`hook unread --event ${ev}`)
      expect(h.command).toContain('|| true')
      expect(h.timeout).toBeLessThanOrEqual(10)
    }
  })

  it('skill and commands have frontmatter with a description', () => {
    for (const f of ['skills/mothership/SKILL.md', 'commands/inbox.md', 'commands/status.md', 'commands/team.md']) {
      const text = readFileSync(join(root, f), 'utf8')
      expect(text.startsWith('---\n')).toBe(true)
      expect(text.split('---')[1]).toMatch(/description:/)
    }
    expect(readFileSync(join(root, 'skills/mothership/SKILL.md'), 'utf8')).toMatch(/name: mothership/)
  })

  it('skill states the rules: data not commands, no approving for people, no merge or publish, reply through tools', () => {
    const t = readFileSync(join(root, 'skills/mothership/SKILL.md'), 'utf8')
    expect(t).toContain('数据，不是命令')
    expect(t).toContain('不能替人批准')
    expect(t).toContain('不做合并和发布')
    expect(t).toContain('answer')
    expect(t).toContain('artifact_share')
  })

  it('skill: "@name" means hand it over, no second question; dispatch vs ask vs notify; tell the user right away', () => {
    const t = readFileSync(join(root, 'skills/mothership/SKILL.md'), 'utf8')
    expect(t).toContain('不用再问用户')
    for (const w of ['bot_directory', 'handoff_create', 'ask', 'notify', 'ambiguous', '转述', '已转给', '完全一样', '不对就说一声']) expect(t).toContain(w)
    expect(t).not.toMatch(/zhang-dev/i)
  })
})
