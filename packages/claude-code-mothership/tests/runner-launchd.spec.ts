import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeCredentials } from '../src/client.ts'
import { LABEL_PREFIX, labelFor, registerRunnerCommands, renderPlist, runRunnerCommand } from '../src/runner/launchd.ts'
import { readRunnerConfig } from '../src/runner/config.ts'
import { tmp } from './helpers/fake-mothership.ts'

describe('plist', () => {
  it('标签带凭据目录的哈希：不同目录不同标签，同一目录稳定', () => {
    expect(labelFor('/a/mothership-cc')).toBe(labelFor('/a/mothership-cc'))
    expect(labelFor('/a/mothership-cc')).not.toBe(labelFor('/a/mothership-codex'))
    expect(labelFor('/a')).toMatch(new RegExp(`^${LABEL_PREFIX}\\.[0-9a-f]{10}$`))
  })

  it('内容：启动命令、凭据目录和 PATH 环境变量、日志在凭据目录的 logs/、常驻、特殊字符转义，没有令牌', () => {
    const text = renderPlist({ label: 'com.x.y', program: ['/usr/bin/node', '/p/a&b/mothership-cc', 'runner', 'run'], home: '/h/<cc>', env: { PATH: '/a:/b', MOTHERSHIP_CC_CLAUDE_BIN: '/c/claude' } })
    expect(text).toContain('<key>Label</key>\n  <string>com.x.y</string>')
    expect(text).toContain('<string>/usr/bin/node</string>\n    <string>/p/a&amp;b/mothership-cc</string>\n    <string>runner</string>\n    <string>run</string>')
    expect(text).toContain('<key>MOTHERSHIP_CC_HOME</key>\n    <string>/h/&lt;cc&gt;</string>')
    expect(text).toContain('<key>PATH</key>\n    <string>/a:/b</string>')
    expect(text).toContain('<key>MOTHERSHIP_CC_CLAUDE_BIN</key>')
    expect(text).toContain('<key>RunAtLoad</key>\n  <true/>')
    expect(text).toContain('<key>KeepAlive</key>\n  <true/>')
    expect(text).toContain('/h/&lt;cc&gt;/logs/runner.out.log')
    expect(text).not.toMatch(/token/i)
  })
})

describe('runner 命令（假的 launchctl，不真的装）', () => {
  let home: string
  let agents: string
  let work: string
  let calls: string[][]
  let out: string[]
  let err: string[]
  const old = process.env.MOTHERSHIP_CC_HOME
  const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) }
  const deps = () => ({
    agentsDir: agents,
    program: ['/usr/bin/node', '/x/mothership-cc'],
    claudeBin: '/opt/claude/bin/claude',
    uid: 501,
    launchctl: async (a: string[]) => {
      calls.push(a)
      return { code: a[0] === 'print' && !existsSync(join(agents, `${labelFor(home)}.plist`)) ? 113 : 0, stdout: '' }
    }
  })

  beforeEach(() => {
    home = tmp()
    agents = tmp()
    work = tmp()
    calls = []
    out = []
    err = []
    process.env.MOTHERSHIP_CC_HOME = home
  })
  afterEach(() => {
    if (old === undefined) delete process.env.MOTHERSHIP_CC_HOME
    else process.env.MOTHERSHIP_CC_HOME = old
  })
  const login = () => writeCredentials({ url: 'http://x', botId: 'bot-a', token: 'secret-token', instance: 'i1' })

  it('install：没登录不装；没给工作目录不装', async () => {
    expect(await runRunnerCommand(['install', '--cwd', work], io, deps())).toBe(1)
    expect(err.join()).toContain('login')
    login()
    err.length = 0
    expect(await runRunnerCommand(['install'], io, deps())).toBe(1)
    expect(err.join()).toContain('工作目录')
    expect(calls).toHaveLength(0)
  })

  it('install：写 plist 和 runner.json（默认只读），先 bootout 再 bootstrap；plist 里没有令牌', async () => {
    login()
    expect(await runRunnerCommand(['install', '--cwd', work], io, deps())).toBe(0)
    const label = labelFor(home)
    const plist = readFileSync(join(agents, `${label}.plist`), 'utf8')
    expect(plist).toContain(`<string>${label}</string>`)
    expect(plist).toContain('<string>runner</string>\n    <string>run</string>')
    expect(plist).toContain(`<string>${home}</string>`)
    expect(plist).toContain('/opt/claude/bin')
    expect(plist).not.toContain('secret-token')
    expect(readRunnerConfig(home)).toEqual({ enabled: true, cwd: work, allowWrites: false })
    expect(calls).toEqual([['bootout', `gui/501/${label}`], ['bootstrap', 'gui/501', join(agents, `${label}.plist`)]])
  })

  it('install --allow-writes：目录太宽（用户主目录）拒绝，具体目录可以', async () => {
    login()
    expect(await runRunnerCommand(['install', '--cwd', process.env.HOME!, '--allow-writes'], io, deps())).toBe(1)
    expect(err.join()).toContain('不能是')
    expect(await runRunnerCommand(['install', '--cwd', work, '--allow-writes'], io, deps())).toBe(0)
    expect(readRunnerConfig(home).allowWrites).toBe(true)
  })

  it('status / disable / enable / uninstall', async () => {
    login()
    await runRunnerCommand(['install', '--cwd', work], io, deps())
    out.length = 0
    expect(await runRunnerCommand(['status'], io, deps())).toBe(0)
    const s = out.join('\n')
    expect(s).toContain('bot-a')
    expect(s).toContain('开关：开')
    expect(s).toContain('不允许（只读）')
    expect(s).toContain('已装并在运行')
    await runRunnerCommand(['disable'], io, deps())
    expect(readRunnerConfig(home).enabled).toBe(false)
    await runRunnerCommand(['enable'], io, deps())
    expect(readRunnerConfig(home).enabled).toBe(true)
    expect(await runRunnerCommand(['uninstall'], io, deps())).toBe(0)
    expect(existsSync(join(agents, `${labelFor(home)}.plist`))).toBe(false)
    expect(calls.at(-1)).toEqual(['bootout', `gui/501/${labelFor(home)}`])
  })

  it('registerRunnerCommands：注册 runner 子命令', async () => {
    const reg = new Map<string, (a: string[], io: { out: (l: string) => void; err: (l: string) => void }) => Promise<number>>()
    registerRunnerCommands({ command: (n, h) => void reg.set(n, h) }, deps())
    expect([...reg.keys()]).toEqual(['runner'])
    expect(await reg.get('runner')!(['help'], io)).toBe(0)
    expect(out.join()).toContain('install')
  })
})
