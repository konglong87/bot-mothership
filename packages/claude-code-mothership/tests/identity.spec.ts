import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { RevokedError } from '../src/client.ts'
import { runChecks } from '../src/doctor.ts'
import { healthReport } from '../src/health.ts'
import { cliName, identity, resetIdentity, setIdentity } from '../src/identity.ts'
import { statusReport } from '../src/mcp-proxy.ts'
import { memoryHelp } from '../src/memory/cli.ts'
import { runnerHelp } from '../src/runner/launchd.ts'
import { tmp } from './helpers/fake-mothership.ts'

let saved: string | undefined
beforeEach(() => {
  saved = process.env.MOTHERSHIP_CC_HOME
  process.env.MOTHERSHIP_CC_HOME = join(tmp(), 'home')
  resetIdentity()
})
afterEach(() => {
  resetIdentity()
  if (saved === undefined) delete process.env.MOTHERSHIP_CC_HOME
  else process.env.MOTHERSHIP_CC_HOME = saved
})

describe('client identity', () => {
  it('defaults to Claude Code', async () => {
    expect(identity()).toEqual({ cli: 'mothership-cc', product: 'Claude Code', kind: 'claude-code' })
    expect(healthReport(process.env.MOTHERSHIP_CC_HOME!, false)).toMatchObject({ clientKind: 'claude-code' })
    expect((await statusReport(null)).text).toContain('mothership-cc login')
    expect(runnerHelp()).toContain('mothership-cc runner')
    expect(memoryHelp()).toContain('mothership-cc memory')
  })

  it('another tool (Codex) changes the health clientKind and every command name shown to the user', async () => {
    setIdentity({ cli: 'mothership-codex', product: 'Codex', kind: 'codex' })
    expect(cliName()).toBe('mothership-codex')
    expect(healthReport(process.env.MOTHERSHIP_CC_HOME!, true)).toMatchObject({ clientKind: 'codex', onDuty: true })
    expect(healthReport(process.env.MOTHERSHIP_CC_HOME!, true, Date.now(), 'other')).toMatchObject({ clientKind: 'other' }) // 也可以直接传
    const status = (await statusReport(null)).text
    expect(status).toContain('mothership-codex login')
    expect(status).toContain('重新打开 Codex 会话')
    expect(status).not.toContain('mothership-cc')
    expect(status).not.toContain('Claude Code')
    expect(runnerHelp()).toContain('mothership-codex runner')
    expect(memoryHelp()).toContain('mothership-codex memory')
    expect(memoryHelp()).not.toContain('Claude Code')
    expect(new RevokedError().message).toContain('mothership-codex login')
    const checks = await runChecks({ pluginCheck: () => null, runnerChecks: async () => [] })
    expect(checks.find(c => c.name === '登录')?.detail).toContain('mothership-codex login')
  })
})
