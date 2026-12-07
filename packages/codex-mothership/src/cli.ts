import { existsSync } from 'node:fs'
import { clearCredentials, readCredentials } from 'claude-code-mothership/src/credentials.ts'
import { ccHome } from 'claude-code-mothership/src/home.ts'
import { setIdentity } from 'claude-code-mothership/src/identity.ts'
import { LoginError, fetchRoles } from 'claude-code-mothership/src/login.ts'
import { HttpFailure, RevokedError } from 'claude-code-mothership/src/client.ts'
import { detectCodexVersion, findCodexBinary } from './codex-bin.ts'
import type { Version } from './codex-bin.ts'
import { runDoctor } from 'claude-code-mothership/src/doctor.ts'
import { runMemoryCommand } from 'claude-code-mothership/src/memory/cli.ts'
import { runRunnerCommand } from 'claude-code-mothership/src/runner/launchd.ts'
import { codexChecks, codexRunnerChecks, MARK, onPath } from './doctor.ts'
import { installAll, statusAll, uninstallAll } from './install.ts'
import { resolveLauncher } from './launcher.ts'
import { codexLogin } from './login.ts'
import { codexMemoryConfig } from './memory-files.ts'
import { createCodexAdapter } from './runner-codex.ts'
import { codexHome, ensureDataHomeEnv, userSkillsDir } from './paths.ts'
import { CODEX_PACKAGE_VERSION } from './version.ts'

class UsageError extends Error {}

const HELP = `mothership-codex ${CODEX_PACKAGE_VERSION} — Codex 接入母舰 / Connect Codex to a mothership

用法：mothership-codex <命令> [选项]
  install [--command <命令或绝对路径>] [--force]
                          把母舰接进 Codex：往 config.toml 加 MCP 配置、往 hooks.json 加两个 hook、装技能。
                          命令默认写绝对路径（当前 node + 打包好的 dist 单文件），不依赖 Codex 的 PATH。
                          改之前先备份，只加自己那一段；Codex 版本不在核实范围时只装 MCP（--force 强制全装）。
  uninstall               原样去掉 install 加的东西（登录凭据不动）。
  status                  看装了什么、登录状态、Codex 版本。
  login  [--url <母舰地址>] [--name <名字>] [--role <角色>] [--description <说明>] [--as <母舰 bot id>]
                          设备码登录（客户端类型 codex）：打印登录码，等管理员批准；令牌直接存进凭据文件，不显示。
  logout                  删掉本机的登录凭据。
  mcp                     本机 stdio MCP 服务（Codex 自动启动它，一般不用手动运行）。
  hook unread --event SessionStart|UserPromptSubmit
                          给 Codex 的 hook 用：查未读 + 放团队记忆目录，输出限 2 KB（任何错误都静默）。
  memory <子命令>         团队记忆：add <内容> / backup on|off|status / restore / sync / status。
  runner <install|uninstall|status|enable|disable|run>
                          后台接活（macOS launchd 常驻，用桌面端自带的 codex app-server；默认只读）。
  doctor                  自检：Codex 版本、安装状态、登录、母舰连通。
  version                 版本号。

通用选项：--codex-home <目录>（默认 $CODEX_HOME 或 ~/.codex）、--skills-dir <目录>（默认 ~/.agents/skills）。
环境变量：MOTHERSHIP_CC_HOME（凭据和状态目录，默认 ~/.config/mothership-codex，和 Claude Code 分开）、
         MOTHERSHIP_URL（login 默认母舰地址）、MOTHERSHIP_CODEX_BIN（Codex 命令行的位置）。
`

interface Parsed {
  cmd: string | undefined
  rest: string[]
  flags: Map<string, string | true>
}

const BOOLEAN_FLAGS = new Set(['force', 'help'])

function parse(argv: string[]): Parsed {
  const flags = new Map<string, string | true>()
  const rest: string[] = []
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!
    if (a.startsWith('--')) {
      const eq = a.indexOf('=')
      if (eq > 0) flags.set(a.slice(2, eq), a.slice(eq + 1))
      else if (!BOOLEAN_FLAGS.has(a.slice(2)) && argv[i + 1] !== undefined && !argv[i + 1]!.startsWith('--')) flags.set(a.slice(2), argv[++i]!)
      else flags.set(a.slice(2), true)
    } else rest.push(a)
  }
  return { cmd: rest.shift(), rest, flags }
}

export interface CliIo {
  out: (line: string) => void
  err: (line: string) => void
}

export interface CliDeps {
  env?: NodeJS.ProcessEnv
  /** 找 Codex 命令行并查版本；测试里换成假的。 */
  detect?: () => Promise<{ bin: string | null; version: Version | null }>
  /** 启动命令前缀；测试里换成固定值（默认按当前运行的入口解析绝对路径）。 */
  launcher?: () => string[]
}

async function defaultDetect(env: NodeJS.ProcessEnv): Promise<{ bin: string | null; version: Version | null }> {
  const bin = findCodexBinary({ env })
  return { bin, version: bin ? await detectCodexVersion(bin) : null }
}

export async function runCli(argv: string[], io: CliIo = { out: l => console.log(l), err: l => console.error(l) }, deps: CliDeps = {}): Promise<number> {
  const env = deps.env ?? process.env
  const { cmd, rest, flags } = parse(argv)
  const str = (name: string): string | undefined => {
    const v = flags.get(name)
    return typeof v === 'string' && v.trim() ? v.trim() : undefined
  }
  const detect = deps.detect ?? (() => defaultDetect(env))
  /** 启动命令前缀：--command 指定的，否则 [当前 node, dist 单文件] 的绝对路径。 */
  const launcherFor = (): string[] => (str('command') ? [str('command')!] : (deps.launcher ?? resolveLauncher)())
  const launcher = (): string[] => (deps.launcher ?? resolveLauncher)()
  const home = (): string => str('codex-home') ?? codexHome(env)
  const skills = (): string => str('skills-dir') ?? userSkillsDir(env)
  try {
    setIdentity({ cli: 'mothership-codex', product: 'Codex', kind: 'codex' }) // 核心包的提示、健康上报里用 Codex 的命令名和客户端类型
    if (env === process.env) ensureDataHomeEnv() // 核心包的 ccHome() 读这个变量：默认指到 Codex 自己的目录
    if (!cmd || cmd === 'help' || flags.has('help')) {
      io.out(HELP)
      return 0
    }
    if (cmd === 'version' || cmd === '--version') {
      io.out(CODEX_PACKAGE_VERSION)
      return 0
    }
    if (cmd === 'install') {
      const d = await detect()
      const launcher = launcherFor()
      const r = installAll({ codexHome: home(), skillsDir: skills(), launcher, version: d.version, force: flags.has('force') })
      for (const l of r.lines) io.out(l)
      if (r.ok && launcher.length === 1 && !onPath(launcher[0]!, env, p => existsSync(p))) io.out(`! 注意：当前 PATH 上找不到 ${launcher[0]}。Codex（尤其桌面端）启动 MCP 服务和 hook 时找不到它就会失败；去掉 --command 让安装写绝对路径，或把它放进系统 PATH。`)
      return r.ok ? 0 : 1
    }
    if (cmd === 'uninstall') {
      const r = uninstallAll({ codexHome: home(), skillsDir: skills() })
      for (const l of r.lines) io.out(l)
      return r.ok ? 0 : 1
    }
    if (cmd === 'status') {
      const d = await detect()
      for (const l of statusAll({ codexHome: home(), skillsDir: skills(), version: d.version, bin: d.bin }).lines) io.out(l)
      const c = readCredentials()
      io.out(c ? `登录：母舰 ${c.url}，bot ${c.botId}，令牌到期 ${c.expiresAt ?? '不过期'}（数据目录 ${ccHome()}）` : `登录：还没有（运行 mothership-codex login --url <母舰地址>；数据目录 ${ccHome()}）`)
      return 0
    }
    if (cmd === 'login') {
      const url = str('url') ?? env.MOTHERSHIP_URL ?? readCredentials()?.url
      if (!url) throw new UsageError('要给母舰地址：mothership-codex login --url https://mothership.example.com（或设环境变量 MOTHERSHIP_URL）')
      const role = str('role')
      if (role) {
        const roles = await fetchRoles(url)
        if (roles.length > 0 && !roles.some(r => r.key === role)) throw new UsageError(`角色「${role}」不在团队的角色清单里（现有：${roles.map(r => r.key).join(' | ')}）`)
      }
      const abort = new AbortController()
      process.once('SIGINT', () => abort.abort())
      const c = await codexLogin({ url, ...(str('name') ? { displayName: str('name')! } : {}), ...(role ? { role } : {}), ...(str('description') ? { description: str('description')! } : {}), ...(str('as') ? { wantBotId: str('as')! } : {}), print: io.out, signal: abort.signal })
      io.out(`登录成功：母舰 bot = ${c.botId}，凭据已存到 ${ccHome()}/credentials.json（令牌不会显示）。`)
      return 0
    }
    if (cmd === 'logout') {
      io.out(clearCredentials() ? '已退出登录（凭据文件已删除）。' : '本来就没有登录。')
      return 0
    }
    if (cmd === 'mcp') return (await import('./mcp.ts')).runCodexMcp()
    if (cmd === 'hook') {
      if (rest[0] !== 'unread') throw new UsageError('hook 目前只有 unread：mothership-codex hook unread --event SessionStart')
      return (await import('./hook.ts')).runHook(argv)
    }
    if (cmd === 'memory') return runMemoryCommand(argv.slice(argv.indexOf('memory') + 1), io, { config: codexMemoryConfig() }) // 带上 --topic 这类选项：交给记忆模块自己解析
    if (cmd === 'runner') return runRunnerCommand(argv.slice(argv.indexOf('runner') + 1), io, { adapter: () => createCodexAdapter(), program: launcher(), claudeBin: undefined })
    if (cmd === 'doctor') {
      const d = await detect()
      io.out(`mothership-codex doctor（Codex 配置目录 ${home()}，数据目录 ${ccHome()}）`)
      const checks = codexChecks({ codexHome: home(), skillsDir: skills(), bin: d.bin, version: d.version, env })
      for (const c of checks) io.out(`${MARK[c.level]} ${c.name}：${c.detail}`)
      const mine = checks.some(c => c.level === 'fail') ? 1 : 0
      // 核心包的自检：登录、令牌、母舰连通；Claude Code 插件那一项和 Claude 版后台检查换成 Codex 自己的
      const core = await runDoctor(io.out, { pluginCheck: () => null, runnerChecks: () => codexRunnerChecks(), title: 'mothership-codex 登录和母舰连通' })
      const code = mine || core
      return code
    }
    throw new UsageError(`不认识的命令：${cmd}（mothership-codex help 看用法）`)
  } catch (error) {
    if (error instanceof UsageError) io.err(error.message)
    else if (error instanceof LoginError || error instanceof RevokedError) io.err(error.message)
    else if (error instanceof HttpFailure) io.err(`母舰回答：${error.message}`)
    else io.err(`出错了：${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}
