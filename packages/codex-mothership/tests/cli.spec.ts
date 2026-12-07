import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeCredentials } from 'claude-code-mothership/src/credentials.ts'
import { parseVersion } from '../src/codex-bin.ts'
import { runCli } from '../src/cli.ts'
import { CODEX_PACKAGE_VERSION } from '../src/version.ts'
import { SAMPLE_CONFIG, at, tmp } from './helpers/tmp.ts'

let dir: string
let env: NodeJS.ProcessEnv
let out: string[]
let err: string[]
let savedHome: string | undefined

const io = () => ({ out: (l: string) => out.push(l), err: (l: string) => err.push(l) })
const LAUNCHER = ['/fake/bin/node', '/fake/pkg/dist/mothership-codex.mjs']
const run = (args: string[], version: string | null = 'codex-cli 0.171.0-alpha.13.2') =>
  runCli(args, io(), { env, launcher: () => LAUNCHER, detect: async () => ({ bin: version ? '/fake/codex' : null, version: version ? parseVersion(version) : null }) })

beforeEach(() => {
  dir = tmp()
  mkdirSync(at(dir, 'codex'))
  writeFileSync(at(dir, 'codex', 'config.toml'), SAMPLE_CONFIG)
  env = { CODEX_HOME: at(dir, 'codex'), MOTHERSHIP_CC_HOME: at(dir, 'data'), MOTHERSHIP_CODEX_SKILLS_DIR: at(dir, 'skills'), PATH: '' }
  out = []
  err = []
  savedHome = process.env.MOTHERSHIP_CC_HOME
  process.env.MOTHERSHIP_CC_HOME = env.MOTHERSHIP_CC_HOME // 核心包的 ccHome() 读真实环境变量
})
afterEach(() => {
  if (savedHome === undefined) delete process.env.MOTHERSHIP_CC_HOME
  else process.env.MOTHERSHIP_CC_HOME = savedHome
})

describe('cli', () => {
  it('help and version', async () => {
    expect(await run([])).toBe(0)
    expect(out.join('\n')).toContain('install [--command')
    out = []
    expect(await run(['version'])).toBe(0)
    expect(out).toEqual([CODEX_PACKAGE_VERSION])
  })

  it('install → status → uninstall through the cli leaves config.toml exactly as it was', async () => {
    expect(await run(['install'])).toBe(0)
    expect(readFileSync(at(dir, 'codex', 'config.toml'), 'utf8')).toContain('[mcp_servers.mothership]')
    expect(existsSync(at(dir, 'codex', 'hooks.json'))).toBe(true)
    expect(existsSync(at(dir, 'skills', 'mothership-duty', 'SKILL.md'))).toBe(true)
    out = []
    expect(await run(['status'])).toBe(0)
    const status = out.join('\n')
    expect(status).toContain('在核实范围内')
    expect(status).toContain('已装')
    expect(status).toContain('还没有') // 没登录
    expect(await run(['uninstall'])).toBe(0)
    expect(readFileSync(at(dir, 'codex', 'config.toml'), 'utf8')).toBe(SAMPLE_CONFIG)
    expect(existsSync(at(dir, 'codex', 'hooks.json'))).toBe(false)
  })

  it('install on an unknown version only installs MCP and says so', async () => {
    expect(await run(['install'], 'codex-cli 0.116.0')).toBe(0)
    expect(readFileSync(at(dir, 'codex', 'config.toml'), 'utf8')).toContain('[mcp_servers.mothership]')
    expect(existsSync(at(dir, 'codex', 'hooks.json'))).toBe(false)
    expect(existsSync(at(dir, 'skills'))).toBe(false)
    expect(out.join('\n')).toContain('只装了 MCP')
    out = []
    expect(await run(['install'], null)).toBe(0) // 找不到 / 跑不起来的 Codex 同样只装 MCP
    expect(out.join('\n')).toContain('只装了 MCP')
  })

  it('install returns 1 when config.toml cannot be parsed', async () => {
    writeFileSync(at(dir, 'codex', 'config.toml'), '= =')
    expect(await run(['install'])).toBe(1)
    expect(readFileSync(at(dir, 'codex', 'config.toml'), 'utf8')).toBe('= =')
  })

  it('--codex-home, --skills-dir and --command are honoured', async () => {
    const other = at(dir, 'other')
    expect(await run(['install', '--codex-home', other, '--skills-dir', at(dir, 's2'), '--command', '/opt/mc'])).toBe(0)
    expect(readFileSync(at(other, 'config.toml'), 'utf8')).toContain('command = "/opt/mc"')
    expect(existsSync(at(dir, 's2', 'mothership', 'SKILL.md'))).toBe(true)
  })

  it('status shows the login of this tool’s own data dir', async () => {
    writeCredentials({ url: 'https://m.example.test', botId: 'zs-codex', token: 'tok-secret', instance: 'i' })
    await run(['status'])
    const text = out.join('\n')
    expect(text).toContain('zs-codex')
    expect(text).toContain(at(dir, 'data'))
    expect(text).not.toContain('tok-secret')
  })

  it('unknown command and bad hook usage are reported', async () => {
    expect(await run(['frobnicate'])).toBe(1)
    expect(err.join('\n')).toContain('不认识的命令')
    err = []
    expect(await run(['hook', 'other'])).toBe(1)
    expect(err.join('\n')).toContain('hook unread')
    err = []
    expect(await run(['login'])).toBe(1)
    expect(err.join('\n')).toContain('母舰地址')
  })

  it('install writes absolute paths (node + bundle) for the MCP server and the hooks; --command overrides', async () => {
    expect(await run(['install'])).toBe(0)
    const cfg = readFileSync(at(dir, 'codex', 'config.toml'), 'utf8')
    expect(cfg).toContain('command = "/fake/bin/node"')
    expect(cfg).toContain('args = ["/fake/pkg/dist/mothership-codex.mjs", "mcp"]')
    expect(readFileSync(at(dir, 'codex', 'hooks.json'), 'utf8')).toContain('/fake/bin/node /fake/pkg/dist/mothership-codex.mjs hook unread --event SessionStart')
    expect(out.join('\n')).not.toContain('当前 PATH 上找不到')
    expect(await run(['uninstall'])).toBe(0)
    out = []
    expect(await run(['install', '--command', '/opt/mc'])).toBe(0)
    expect(readFileSync(at(dir, 'codex', 'config.toml'), 'utf8')).toContain('command = "/opt/mc"\nargs = ["mcp"]')
  })

  it('doctor: Codex-side checks first, then the core checks without the Claude plugin line', async () => {
    await run(['install'])
    out = []
    const code = await run(['doctor'])
    const text = out.join('\n')
    expect(text).toContain('✓ Codex 版本')
    expect(text).toContain('✓ MCP 配置')
    expect(text).toContain('✓ Hooks')
    expect(text).toContain('✗ MCP 启动命令') // 假路径不存在：应该报出来
    expect(text).toContain('✗ 登录') // 核心包的检查：没登录
    expect(text).not.toContain('Claude Code 插件')
    expect(text).toContain('后台接活') // Codex 版的后台检查（没开）
    expect(code).toBe(1)
  })

  it('runner is wired to the Codex adapter and this tool’s data dir', async () => {
    expect(await run(['runner', 'help'])).toBe(0)
    expect(out.join('\n')).toContain('mothership-codex runner') // 核心包的帮助文字，命令名换成了 Codex 的
    out = []
    expect(await run(['runner', 'status'])).toBe(1) // 没登录
    expect(out.join('\n')).toContain('未登录')
  })

  it('logout deletes the credentials of this tool', async () => {
    writeCredentials({ url: 'https://m.example.test', botId: 'b', token: 't', instance: 'i' })
    await run(['logout'])
    expect(existsSync(join(env.MOTHERSHIP_CC_HOME!, 'credentials.json'))).toBe(false)
    out = []
    await run(['logout'])
    expect(out.join('')).toContain('本来就没有登录')
  })
})
