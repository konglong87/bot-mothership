import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { MothershipClient, ccHome, readCredentials, writeCredentials } from '../client.ts'
import { createLog, ensureHome, logsDir } from '../home.ts'
import type { RunnerAdapter } from './adapter.ts'
import { createClaudeAdapter } from './claude.ts'
import { isDirectory, readRunnerConfig, runnerConfigPath, tooBroadToWrite, writeRunnerConfig } from './config.ts'
import { dutyMarkerPath, isDutyActive } from '../duty/marker.ts'
import { startRunner } from './index.ts'
import { cliName } from '../identity.ts'

/**
 * `mothership-cc runner install | uninstall | status | run | enable | disable`
 * launchd 常驻：每个 bot（= 每个凭据目录）一个，标签里带凭据目录的哈希，Codex 包的 bot 也能各装一个，互不覆盖。
 */

export const LABEL_PREFIX = 'com.mothership.runner'

/** 标签：前缀 + 凭据目录路径的哈希（前 10 位）。 */
export const labelFor = (home: string): string => `${LABEL_PREFIX}.${createHash('sha256').update(resolve(home)).digest('hex').slice(0, 10)}`

export const launchAgentsDir = (): string => join(homedir(), 'Library', 'LaunchAgents')

const xml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export interface PlistInput {
  label: string
  /** 启动命令（含参数），例如 [node, bin/mothership-cc, 'runner', 'run']。 */
  program: string[]
  home: string
  /** 额外的环境变量（PATH、claude 的位置）。 */
  env?: Record<string, string>
}

/** 生成 plist 文本。日志写在 `<home>/logs/`；崩溃了 30 秒后拉起；令牌不进 plist（凭据在 home 里）。 */
export function renderPlist(i: PlistInput): string {
  const env: Record<string, string> = { MOTHERSHIP_CC_HOME: i.home, ...(i.env ?? {}) }
  const logs = join(i.home, 'logs')
  const args = i.program.map(a => `    <string>${xml(a)}</string>`).join('\n')
  const envs = Object.entries(env)
    .map(([k, v]) => `    <key>${xml(k)}</key>\n    <string>${xml(v)}</string>`)
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(i.label)}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${envs}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>${xml(join(logs, 'runner.out.log'))}</string>
  <key>StandardErrorPath</key>
  <string>${xml(join(logs, 'runner.err.log'))}</string>
</dict>
</plist>
`
}

// ---------- 命令 ----------
export interface RunnerIo {
  out: (line: string) => void
  err: (line: string) => void
}

export interface RunnerCommandDeps {
  /** 叫醒适配器；默认 Claude。Codex 包传自己的。 */
  adapter?: () => RunnerAdapter
  /** 命令前缀（出现在 plist 里的启动命令）；默认 = 当前 Node + 当前入口脚本。 */
  program?: string[]
  /** 测试用：不真的调 launchctl。 */
  launchctl?: (args: string[]) => Promise<{ code: number; stdout: string }>
  agentsDir?: string
  /** claude 可执行文件的完整路径（写进 plist，launchd 的 PATH 很短）；默认在 PATH 里找。 */
  claudeBin?: string | undefined
  uid?: number
}

const realLaunchctl = (args: string[]): Promise<{ code: number; stdout: string }> =>
  new Promise(resolvePromise => {
    execFile('launchctl', args, (error, stdout) => resolvePromise({ code: error ? ((error as { code?: unknown }).code as number) || 1 : 0, stdout: String(stdout) }))
  })

function findInPath(name: string): string | undefined {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    const p = join(dir, name)
    if (dir && existsSync(p)) return p
  }
  return undefined
}

interface Flags {
  rest: string[]
  flags: Map<string, string | true>
}
function parse(argv: string[]): Flags {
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
  return { rest, flags }
}

export const runnerHelp = (): string => `用法：${cliName()} runner <命令>
  install [--cwd <工作目录>] [--allow-writes]   装成 launchd 常驻（每个 bot 一个）并打开开关；默认只读
  uninstall                                      卸载常驻，保留 runner.json
  status                                         看开关、常驻和值班状态
  enable | disable                               只改开关（runner.json），不动 launchd
  run                                            前台运行（launchd 就是调这个）
runner.json（<凭据目录>/runner.json）：enabled、cwd、allowWrites。改了不用重启。`

/** 命令入口：由总控接到 cli.ts（`mothership-cc runner ...`）。返回退出码。 */
export async function runRunnerCommand(argv: string[], io: RunnerIo, deps: RunnerCommandDeps = {}): Promise<number> {
  const { rest, flags } = parse(argv)
  const sub = rest[0]
  const home = ccHome()
  const label = labelFor(home)
  const plist = join(deps.agentsDir ?? launchAgentsDir(), `${label}.plist`)
  const launchctl = deps.launchctl ?? realLaunchctl
  const domain = `gui/${deps.uid ?? process.getuid?.() ?? 501}`
  const str = (n: string) => (typeof flags.get(n) === 'string' ? (flags.get(n) as string) : undefined)

  if (!sub || sub === 'help' || flags.has('help')) {
    io.out(runnerHelp())
    return 0
  }

  if (sub === 'install') {
    const cred = readCredentials()
    if (!cred) {
      io.err(`还没登录：先运行 ${cliName()} login`)
      return 1
    }
    const cfg = readRunnerConfig(home)
    const cwd = str('cwd') ? resolve(str('cwd')!) : cfg.cwd
    if (!cwd || !isDirectory(cwd)) {
      io.err(`要登记一个已存在的工作目录：${cliName()} runner install --cwd /你的/项目`)
      return 1
    }
    const allowWrites = flags.has('allow-writes') ? true : flags.has('no-writes') ? false : cfg.allowWrites
    if (allowWrites && tooBroadToWrite(cwd, home)) {
      io.err('允许改文件的目录不能是根目录、用户主目录或母舰配置目录，请登记具体的项目目录')
      return 1
    }
    ensureHome()
    writeRunnerConfig(home, { enabled: true, cwd, allowWrites })
    const claude = 'claudeBin' in deps ? deps.claudeBin : process.env.MOTHERSHIP_CC_CLAUDE_BIN ?? findInPath('claude')
    const program = deps.program ?? [process.execPath, process.argv[1] ?? 'mothership-cc']
    const path = [...new Set([dirname(process.execPath), ...(claude ? [dirname(claude)] : []), join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'])].join(':')
    mkdirSync(dirname(plist), { recursive: true })
    mkdirSync(logsDir(), { recursive: true, mode: 0o700 })
    writeFileSync(plist, renderPlist({ label, program: [...program, 'runner', 'run'], home, env: { PATH: path, ...(claude ? { MOTHERSHIP_CC_CLAUDE_BIN: claude } : {}) } }), { mode: 0o644 })
    await launchctl(['bootout', `${domain}/${label}`]) // 已经装过就先卸掉；没装过的错误忽略
    const r = await launchctl(['bootstrap', domain, plist])
    if (r.code !== 0) {
      io.err(`launchctl bootstrap 失败（退出码 ${r.code}）。plist 已写到 ${plist}，可以手动检查。`)
      return 1
    }
    io.out(`已安装并启动：${label}\n工作目录：${cwd}（${allowWrites ? '允许改文件' : '只读'}）\n日志：${logsDir()}/runner.*.log`)
    return 0
  }

  if (sub === 'uninstall') {
    await launchctl(['bootout', `${domain}/${label}`])
    try {
      unlinkSync(plist)
      io.out(`已卸载：${label}（runner.json 保留）`)
    } catch {
      io.out('本来就没有装。')
    }
    return 0
  }

  if (sub === 'enable' || sub === 'disable') {
    const cfg = readRunnerConfig(home)
    if (sub === 'enable' && (!cfg.cwd || !isDirectory(cfg.cwd))) {
      io.err(`还没登记工作目录：用 ${cliName()} runner install --cwd <目录>`)
      return 1
    }
    writeRunnerConfig(home, { ...cfg, enabled: sub === 'enable' })
    io.out(sub === 'enable' ? '已打开后台接活。' : '已关闭后台接活（常驻进程还在，只是不开工）。')
    return 0
  }

  if (sub === 'status') {
    const cred = readCredentials()
    const cfg = readRunnerConfig(home)
    const loaded = (await launchctl(['print', `${domain}/${label}`])).code === 0
    io.out(
      [
        `bot：${cred ? cred.botId : '未登录'}`,
        `开关：${cfg.enabled ? '开' : '关'}（${runnerConfigPath(home)}）`,
        `工作目录：${cfg.cwd ?? '未登记'}${cfg.cwd && !isDirectory(cfg.cwd) ? '（目录不存在）' : ''}`,
        `改文件：${cfg.allowWrites ? '允许（仅工作目录内）' : '不允许（只读）'}`,
        `launchd：${existsSync(plist) ? (loaded ? '已装并在运行' : '已装但没加载') : '未安装'}（${label}）`,
        `值班会话：${isDutyActive(home) ? '正在值班，后台不接活' : '没有'}（${dutyMarkerPath(home)}）`
      ].join('\n')
    )
    return cred ? 0 : 1
  }

  if (sub === 'run') {
    const cred = readCredentials()
    if (!cred) {
      io.err(`还没登录：先运行 ${cliName()} login`)
      return 1
    }
    return await runForeground((deps.adapter ?? (() => createClaudeAdapter({ home })))(), io)
  }

  io.err(`不认识的 runner 命令：${sub}\n${runnerHelp()}`)
  return 1
}

/** 前台运行直到收到 SIGINT / SIGTERM。Codex 包的 `runner run` 也可以直接用它。 */
export async function runForeground(adapter: RunnerAdapter, io: RunnerIo): Promise<number> {
  const home = ensureHome()
  const cred = readCredentials()
  if (!cred) {
    io.err(`还没登录：先运行 ${cliName()} login`)
    return 1
  }
  const client = new MothershipClient({ credentials: cred, onTokenRefreshed: writeCredentials, reloadCredentials: readCredentials })
  const log = createLog('runner')
  const runner = startRunner({ adapter, home, client, log })
  log({ ev: 'runner.started', kind: adapter.kind, bot: cred.botId })
  io.out(`后台接活已启动（${adapter.kind}，bot ${cred.botId}），Ctrl-C 停止。`)
  await new Promise<void>(done => {
    process.once('SIGINT', done)
    process.once('SIGTERM', done)
  })
  await runner.stop()
  log({ ev: 'runner.stopped' })
  return 0
}

/** 最小的「命令注册表」：C1 的 cli.ts 手写解析，总控合并时把 `runner` 子命令接到这里即可。 */
export interface RunnerProgram {
  command(name: string, handler: (args: string[], io: RunnerIo) => Promise<number>): void
}

export function registerRunnerCommands(program: RunnerProgram, deps: RunnerCommandDeps = {}): void {
  program.command('runner', (args, io) => runRunnerCommand(args, io, deps))
}
