import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { inspectSkills, installSkills, skillUpToDate, uninstallSkills } from '../src/skills.ts'
import { SKILLS } from '../src/skills-content.ts'
import { at, tmp } from './helpers/tmp.ts'

describe('skills', () => {
  it('main skill tells the bot to show `readable` to people and paste the JSON only on request', () => {
    const md = SKILLS.find(s => s.name === 'mothership')!.files.find(f => f.path === 'SKILL.md')!.content
    expect(md).toContain('`readable`')
    expect(md).toContain('原文 / JSON')
  })

  it('every SKILL.md has the required front matter and the Codex wording', () => {
    for (const s of SKILLS) {
      const md = s.files.find(f => f.path === 'SKILL.md')!.content
      expect(md).toMatch(new RegExp(`^---\\nname: ${s.name}\\ndescription: .+\\n---\\n`))
      expect(md).not.toMatch(/\/mothership:|mothership-cc|Claude Code 会话|~\/\.claude/)
    }
    const duty = SKILLS.find(s => s.name === 'mothership-duty')!.files.find(f => f.path === 'SKILL.md')!.content
    expect(duty).toContain('$mothership-duty')
    expect(duty).toContain('mothership_wait')
    expect(duty).toContain('inbox_pull')
    const remember = SKILLS.find(s => s.name === 'mothership-remember')!.files.find(f => f.path === 'SKILL.md')!.content
    expect(remember).toContain("mothership-codex memory add '")
  })

  it('duty and remember can only be invoked explicitly', () => {
    for (const name of ['mothership-duty', 'mothership-remember']) {
      expect(SKILLS.find(s => s.name === name)!.files.find(f => f.path === 'agents/openai.yaml')!.content).toContain('allow_implicit_invocation: false')
    }
    expect(SKILLS.find(s => s.name === 'mothership')!.files.some(f => f.path === 'agents/openai.yaml')).toBe(false)
  })

  it('installs, is idempotent, and uninstall removes only what it installed', () => {
    const dir = tmp()
    mkdirSync(at(dir, 'mine'))
    writeFileSync(at(dir, 'mine', 'SKILL.md'), 'keep me')
    expect(installSkills(dir).installed).toEqual(['mothership', 'mothership-duty', 'mothership-remember'])
    expect(installSkills(dir).installed).toHaveLength(3)
    expect(inspectSkills(dir)).toEqual({ present: ['mothership', 'mothership-duty', 'mothership-remember'], foreign: [], missing: [] })
    expect(skillUpToDate(dir, 'mothership-duty')).toBe(true)
    expect(uninstallSkills(dir).removed).toHaveLength(3)
    expect(existsSync(at(dir, 'mothership-duty'))).toBe(false)
    expect(readFileSync(at(dir, 'mine', 'SKILL.md'), 'utf8')).toBe('keep me')
  })

  it('never overwrites or deletes a same-named skill that someone else made', () => {
    const dir = tmp()
    mkdirSync(at(dir, 'mothership-duty'))
    writeFileSync(at(dir, 'mothership-duty', 'SKILL.md'), 'theirs')
    const r = installSkills(dir)
    expect(r.skipped).toEqual(['mothership-duty'])
    expect(r.installed).toEqual(['mothership', 'mothership-remember'])
    expect(readFileSync(at(dir, 'mothership-duty', 'SKILL.md'), 'utf8')).toBe('theirs')
    expect(inspectSkills(dir).foreign).toEqual(['mothership-duty'])
    expect(uninstallSkills(dir)).toEqual({ removed: ['mothership', 'mothership-remember'], kept: ['mothership-duty'] })
    expect(readFileSync(at(dir, 'mothership-duty', 'SKILL.md'), 'utf8')).toBe('theirs')
  })

  it('mothership skill: "@name" means hand it over, no second question; dispatch vs ask vs notify; tell the user right away', () => {
    const t = SKILLS.find(x => x.name === 'mothership')!.files[0]!.content
    expect(t).toContain('不用再问用户')
    for (const w of ['bot_directory', 'handoff_create', 'ask', 'notify', 'ambiguous', '转述', '已转给', '完全一样', '不对就说一声']) expect(t).toContain(w)
    expect(t).not.toMatch(/zhang-dev/i)
  })
})
