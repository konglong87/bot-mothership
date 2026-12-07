import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { HooksFileError, inspectHooks, installHooks, isOurs, uninstallHooks } from '../src/hooks-file.ts'
import { at, tmp } from './helpers/tmp.ts'

const others = {
  description: 'My hooks',
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'python3 ~/guard.py' }] }],
    SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'echo hello', timeout: 3 }] }]
  }
}

describe('hooks.json', () => {
  it('creates the file when missing and removes it again on uninstall', () => {
    const p = at(tmp(), 'hooks.json')
    expect(installHooks(p, 'mothership-codex')).toEqual({ change: 'added', backup: null })
    const json = JSON.parse(readFileSync(p, 'utf8'))
    expect(json.hooks.SessionStart[0]).toMatchObject({ matcher: 'startup|resume|clear', hooks: [{ type: 'command', command: 'mothership-codex hook unread --event SessionStart', timeout: 5 }] })
    expect(json.hooks.UserPromptSubmit[0].hooks[0].command).toBe('mothership-codex hook unread --event UserPromptSubmit')
    expect(json.hooks.UserPromptSubmit[0].matcher).toBeUndefined() // UserPromptSubmit 不支持 matcher
    expect(inspectHooks(p).installed).toEqual({ SessionStart: true, UserPromptSubmit: true })
    expect(uninstallHooks(p)).toMatchObject({ removed: true, deletedFile: true })
    expect(existsSync(p)).toBe(false)
  })

  it.each([2, 4, '\t'])('keeps other hooks and the original indentation (%j), and uninstall gives back the original bytes', indent => {
    const p = at(tmp(), 'hooks.json')
    const original = `${JSON.stringify(others, null, indent)}\n`
    writeFileSync(p, original)
    const r = installHooks(p, 'mothership-codex')
    expect(r.change).toBe('added')
    expect(r.backup && readFileSync(r.backup, 'utf8')).toBe(original)
    const mid = JSON.parse(readFileSync(p, 'utf8'))
    expect(mid.hooks.PreToolUse).toEqual(others.hooks.PreToolUse)
    expect(mid.hooks.SessionStart).toHaveLength(2)
    expect(mid.hooks.SessionStart[0]).toEqual(others.hooks.SessionStart[0])
    expect(readFileSync(p, 'utf8')).toContain(typeof indent === 'number' ? `\n${' '.repeat(indent)}"` : '\n\t"')
    const u = uninstallHooks(p)
    expect(u).toMatchObject({ removed: true, deletedFile: false })
    expect(readFileSync(p, 'utf8')).toBe(original)
  })

  it('is idempotent and replaces our entries when the command changes', () => {
    const p = at(tmp(), 'hooks.json')
    installHooks(p, 'mothership-codex')
    expect(installHooks(p, 'mothership-codex')).toEqual({ change: 'unchanged', backup: null })
    expect(installHooks(p, '/opt/mothership-codex').change).toBe('updated')
    const json = JSON.parse(readFileSync(p, 'utf8'))
    expect(json.hooks.SessionStart).toHaveLength(1)
    expect(json.hooks.SessionStart[0].hooks[0].command).toBe('/opt/mothership-codex hook unread --event SessionStart')
  })

  it('does not delete a file we created once the user added their own hooks to it', () => {
    const p = at(tmp(), 'hooks.json')
    installHooks(p, 'mothership-codex')
    const json = JSON.parse(readFileSync(p, 'utf8'))
    json.hooks.Stop = [{ hooks: [{ type: 'command', command: 'echo bye' }] }]
    writeFileSync(p, JSON.stringify(json, null, 2))
    expect(uninstallHooks(p)).toMatchObject({ removed: true, deletedFile: false })
    const after = JSON.parse(readFileSync(p, 'utf8'))
    expect(after).toEqual({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo bye' }] }] } })
  })

  it('refuses invalid JSON and leaves it alone', () => {
    const p = at(tmp(), 'hooks.json')
    writeFileSync(p, '{ not json')
    expect(() => installHooks(p, 'mothership-codex')).toThrow(HooksFileError)
    expect(readFileSync(p, 'utf8')).toBe('{ not json')
    expect(inspectHooks(p).error).toBeTruthy()
    writeFileSync(p, '[]')
    expect(() => installHooks(p, 'mothership-codex')).toThrow(HooksFileError)
  })

  it('uninstall without our hooks changes nothing', () => {
    const p = at(tmp(), 'hooks.json')
    const original = JSON.stringify(others)
    writeFileSync(p, original)
    expect(uninstallHooks(p)).toEqual({ removed: false, deletedFile: false, backup: null })
    expect(readFileSync(p, 'utf8')).toBe(original)
    expect(uninstallHooks(at(tmp(), 'missing.json'))).toEqual({ removed: false, deletedFile: false, backup: null })
  })

  it('recognises only our own commands', () => {
    expect(isOurs('mothership-codex hook unread --event SessionStart')).toBe(true)
    expect(isOurs('/opt/x/mothership-codex hook unread --event UserPromptSubmit')).toBe(true)
    expect(isOurs('echo hello')).toBe(false)
    expect(isOurs('mothership-cc hook unread')).toBe(false)
    expect(isOurs(undefined)).toBe(false)
  })
})
