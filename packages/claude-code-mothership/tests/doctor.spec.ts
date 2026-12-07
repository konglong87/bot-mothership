import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeCredentials } from '../src/credentials.ts'
import { credentialsPath } from '../src/home.ts'
import { runChecks, runDoctor } from '../src/doctor.ts'
import { startFakeMothership, tmp } from './helpers/fake-mothership.ts'
import type { FakeMothership } from './helpers/fake-mothership.ts'

let ms: FakeMothership
let saved: string | undefined
let claudeDir: string
beforeEach(async () => {
  ms = await startFakeMothership()
  saved = process.env.MOTHERSHIP_CC_HOME
  process.env.MOTHERSHIP_CC_HOME = join(tmp(), 'home')
  claudeDir = join(tmp(), '.claude')
})
afterEach(async () => {
  await ms.close()
  if (saved === undefined) delete process.env.MOTHERSHIP_CC_HOME
  else process.env.MOTHERSHIP_CC_HOME = saved
})

const by = (checks: Awaited<ReturnType<typeof runChecks>>, name: string) => checks.find(c => c.name === name)

describe('doctor extension points', () => {
  it('pluginCheck and runnerChecks replace the Claude-specific groups; null hides the plugin line', async () => {
    const checks = await runChecks({ claudeDir, pluginCheck: () => null, runnerChecks: async () => [{ level: 'ok', name: 'Codex 后台接活', detail: 'x' }] })
    expect(by(checks, 'Claude Code 插件')).toBeUndefined()
    expect(by(checks, '后台接活')).toBeUndefined()
    expect(by(checks, 'Codex 后台接活')).toMatchObject({ level: 'ok' })
    const own = await runChecks({ claudeDir, pluginCheck: () => ({ level: 'warn', name: 'Codex 配置', detail: 'y' }), runnerChecks: async () => [] })
    expect(by(own, 'Codex 配置')).toMatchObject({ level: 'warn' })
    const lines: string[] = []
    await runDoctor(l => lines.push(l), { claudeDir, title: 'mothership-codex doctor', pluginCheck: () => null, runnerChecks: async () => [] })
    expect(lines[0]).toContain('mothership-codex doctor')
  })
})

describe('doctor', () => {
  it('not logged in = fail with the fix', async () => {
    const checks = await runChecks({ claudeDir })
    expect(by(checks, '登录')).toMatchObject({ level: 'fail' })
    expect(by(checks, '登录')?.detail).toContain('mothership-cc login')
    const lines: string[] = []
    expect(await runDoctor(l => lines.push(l), { claudeDir })).toBe(1)
    expect(lines.join('\n')).toContain('✗ 登录')
  })

  it('logged in and healthy: all ok except the plugin check when not installed', async () => {
    writeCredentials({ url: ms.url, botId: 'bot-a', token: ms.issue('bot-a'), instance: 'i' })
    const checks = await runChecks({ claudeDir })
    expect(by(checks, '登录')?.level).toBe('ok')
    expect(by(checks, '母舰连通')?.level).toBe('ok')
    expect(by(checks, '未读提示')?.level).toBe('ok')
    expect(by(checks, '凭据文件权限')?.level).toBe('ok')
    expect(by(checks, 'Claude Code 插件')?.level).toBe('warn')
  })

  it('flags a revoked token, an old mothership, loose file permissions, and detects the plugin', async () => {
    writeCredentials({ url: ms.url, botId: 'bot-a', token: 'revoked', instance: 'i' })
    chmodSync(credentialsPath(), 0o644)
    mkdirSync(join(claudeDir, 'plugins'), { recursive: true })
    writeFileSync(join(claudeDir, 'plugins', 'installed_plugins.json'), '{"plugins":{"mothership@bot-mothership":[{}]}}')
    let checks = await runChecks({ claudeDir })
    expect(by(checks, '母舰连通')).toMatchObject({ level: 'fail' })
    expect(by(checks, '凭据文件权限')?.level).toBe('warn')
    expect(by(checks, 'Claude Code 插件')?.level).toBe('ok')
    writeCredentials({ url: ms.url, botId: 'bot-a', token: ms.issue('bot-a'), instance: 'i' })
    ms.inbox = null
    checks = await runChecks({ claudeDir })
    expect(by(checks, '未读提示')?.level).toBe('warn')
  })

  it('unreachable mothership = fail', async () => {
    writeCredentials({ url: 'http://127.0.0.1:1', botId: 'b', token: 't', instance: 'i' })
    expect(by(await runChecks({ claudeDir }), '母舰连通')?.level).toBe('fail')
  })

  it('old Node = fail', async () => {
    expect(by(await runChecks({ claudeDir, nodeVersion: '20.1.0' }), 'Node')?.level).toBe('fail')
  })
})
