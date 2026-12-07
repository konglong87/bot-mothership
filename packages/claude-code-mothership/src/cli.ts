import { clearCredentials, readCredentials } from './credentials.ts'
import { ccHome } from './home.ts'
import { LoginError, deviceLogin, fetchRoles } from './login.ts'
import { HttpFailure, RevokedError } from './client.ts'
import { PLUGIN_VERSION } from './version.ts'

class UsageError extends Error {}

const HELP = `mothership-cc ${PLUGIN_VERSION} — Claude Code 接入母舰 / Connect Claude Code to a mothership

用法：mothership-cc <命令> [选项]
  login  [--url <母舰地址>] [--name <名字>] [--role <角色>] [--description <说明>] [--as <母舰 bot id>]
                          设备码登录：打印登录码，等管理员批准；令牌直接存进 credentials.json，不显示。
  logout                  删掉本机的登录凭据。
  status                  看登录状态和母舰连通情况。
  mcp                     本机 stdio MCP 服务（Claude Code 的插件会自动启动它，一般不用手动运行）。
  hook <unread>           给 Claude Code 的 hook 用：查未读，有就输出一段提示（任何错误都静默）。
  memory <add|backup|restore|sync|status>
                          团队记忆和个人记忆备份（memory help 看详细）。
  runner <install|uninstall|status|enable|disable|run>
                          后台接活（macOS launchd 常驻，runner help 看详细）；默认只读，要改文件需单独打开。
  doctor                  自检：登录、令牌、母舰连通、插件、后台接活是否装好。
  version                 版本号。

环境变量：MOTHERSHIP_CC_HOME（默认 ${ccHome()}）、MOTHERSHIP_URL（login 默认母舰地址）。
`

interface Parsed {
  cmd: string | undefined
  rest: string[]
  flags: Map<string, string | true>
}

function parse(argv: string[]): Parsed {
  const flags = new Map<string, string | true>()
  const rest: string[] = []
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!
    if (a.startsWith('--')) {
      const eq = a.indexOf('=')
      if (eq > 0) flags.set(a.slice(2, eq), a.slice(eq + 1))
      else if (argv[i + 1] !== undefined && !argv[i + 1]!.startsWith('--')) flags.set(a.slice(2), argv[++i]!)
      else flags.set(a.slice(2), true)
    } else rest.push(a)
  }
  return { cmd: rest.shift(), rest, flags }
}

export interface CliIo {
  out: (line: string) => void
  err: (line: string) => void
}

export async function runCli(argv: string[], io: CliIo = { out: l => console.log(l), err: l => console.error(l) }): Promise<number> {
  const { cmd, rest, flags } = parse(argv)
  const str = (name: string): string | undefined => {
    const v = flags.get(name)
    return typeof v === 'string' && v.trim() ? v.trim() : undefined
  }
  try {
    if (!cmd || cmd === 'help' || flags.has('help')) {
      io.out(HELP)
      return 0
    }
    if (cmd === 'version' || cmd === '--version') {
      io.out(PLUGIN_VERSION)
      return 0
    }
    if (cmd === 'login') {
      const url = str('url') ?? process.env.MOTHERSHIP_URL ?? readCredentials()?.url
      if (!url) throw new UsageError('要给母舰地址：mothership-cc login --url https://mothership.example.com（或设环境变量 MOTHERSHIP_URL）')
      const role = str('role')
      if (role) {
        const roles = await fetchRoles(url)
        if (roles.length > 0 && !roles.some(r => r.key === role)) throw new UsageError(`角色「${role}」不在团队的角色清单里（现有：${roles.map(r => r.key).join(' | ')}）`)
      }
      const abort = new AbortController()
      process.once('SIGINT', () => abort.abort())
      const c = await deviceLogin({ url, displayName: str('name') ?? str('display') ?? `${process.env.USER ?? '成员'} 的 Claude Code`, ...(role ? { role } : {}), ...(str('description') ? { description: str('description')! } : {}), ...(str('as') ? { wantBotId: str('as')! } : {}), print: io.out, signal: abort.signal })
      io.out(`登录成功：母舰 bot = ${c.botId}，凭据已存到 ${ccHome()}/credentials.json（令牌不会显示）。`)
      return 0
    }
    if (cmd === 'logout') {
      io.out(clearCredentials() ? '已退出登录（凭据文件已删除）。' : '本来就没有登录。')
      return 0
    }
    if (cmd === 'status') {
      const c = readCredentials()
      if (!c) {
        io.out('未登录：运行 mothership-cc login')
        return 1
      }
      io.out(`母舰：${c.url}\nbot：${c.botId}\n令牌到期：${c.expiresAt ?? '不过期'}`)
      return 0
    }
    if (cmd === 'mcp') return (await import('./mcp-proxy.ts')).runMcp()
    if (cmd === 'hook') {
      if (rest[0] !== 'unread') throw new UsageError('hook 目前只有 unread：mothership-cc hook unread --event SessionStart')
      return (await import('./hook.ts')).runHook(argv)
    }
    if (cmd === 'memory') return (await import('./memory/cli.ts')).runMemoryCommand(argv.slice(argv.indexOf('memory') + 1), io)
    if (cmd === 'runner') return (await import('./runner/launchd.ts')).runRunnerCommand(argv.slice(argv.indexOf('runner') + 1), io)
    if (cmd === 'doctor') return (await import('./doctor.ts')).runDoctor(io.out)
    throw new UsageError(`不认识的命令：${cmd}（mothership-cc help 看用法）`)
  } catch (error) {
    if (error instanceof UsageError) io.err(error.message)
    else if (error instanceof LoginError || error instanceof RevokedError) io.err(error.message)
    else if (error instanceof HttpFailure) io.err(`母舰回答：${error.message}`)
    else io.err(`出错了：${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}
