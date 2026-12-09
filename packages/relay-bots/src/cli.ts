import { ServiceClient } from './client.ts'
import { buildHandler } from './build.ts'
import { ConfigError, codeupOf, loadConfig, readCodeupToken, readToken } from './config.ts'
import { createBot } from './framework.ts'
import { onlineCheck } from './online-check.ts'
import { createHeartbeat } from './heartbeat.ts'
import { packageVersion } from './version.ts'
import { makeLog } from './log.ts'
import { GATE_HELP, runGateCli } from './review-gate/cli.ts'

const HELP = `relay-bot — 母舰接力链路的服务 bot（合并 / 部署 / 测试）

用法：
  relay-bot run   --config <relay-bot.json>   持续运行（15 秒轮询，配置里 push=true 时加门铃）
  relay-bot once  --config <relay-bot.json>   只处理一轮（最多 1 个交接）后退出，演练脚本用
  relay-bot check --config <relay-bot.json>   只检查配置和令牌格式，不连母舰
  relay-bot check --online --config <文件>    另外对真实云效做只读检查（读分支 / 合并请求列表 / 流水线运行；不创建、不合并、不触发）
  relay-bot gate  run|once|check --config <gate.json>   审核闸门（见 relay-bot gate --help）
令牌：环境变量 RELAY_BOT_TOKEN（或配置里的 mothership.tokenFile），服务令牌，mss_ 开头。
`

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

export async function runCli(args: string[], io: { out: (s: string) => void; err: (s: string) => void } = { out: s => console.log(s), err: s => console.error(s) }): Promise<number> {
  const [cmd] = args
  if (cmd === 'gate') return args[1] === '--help' || args[1] === '-h' ? (io.out(GATE_HELP), 0) : runGateCli(args.slice(1), io)
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    io.out(HELP)
    return cmd ? 0 : 1
  }
  if (cmd !== 'run' && cmd !== 'once' && cmd !== 'check') {
    io.err(`不认识的命令：${cmd}\n${HELP}`)
    return 1
  }
  const cfgPath = arg(args, '--config')
  if (!cfgPath) {
    io.err('要给 --config <文件>')
    return 1
  }
  try {
    const { config, dir } = loadConfig(cfgPath)
    const token = readToken(config, dir)
    const codeup = codeupOf(config)
    const codeupSecret = codeup ? readCodeupToken(codeup, dir) : undefined
    if (cmd === 'check') {
      io.out(`配置 OK：role=${config.role}，母舰 ${config.mothership.url}`)
      if (args.includes('--online')) {
        const r = await onlineCheck(config, dir)
        for (const l of r.lines) io.out(l)
        return r.ok ? 0 : 1
      }
      return 0
    }
    const log = makeLog(line => process.stderr.write(line + '\n'), () => (codeupSecret ? [token, codeupSecret] : [token]))
    const client = new ServiceClient({ url: config.mothership.url, token })
    const bot = createBot({ client, handler: buildHandler(config, dir, { client }), log, push: config.push, tuning: { pollMs: config.pollMs, timeoutMs: config.timeoutMs } })
    if (cmd === 'once') {
      const r = await bot.tick()
      io.out(r)
      return r === 'error' ? 1 : 0
    }
    const repos = Object.keys((config[config.role] as { repos?: Record<string, unknown> } | undefined)?.repos ?? {})
    const beat = config.heartbeat ? createHeartbeat({ client, role: config.role, instance: config.instance ?? `${config.role}-1`, version: packageVersion(), ...(repos.length > 0 ? { repos } : {}), log, stats: () => bot.stats() }) : undefined
    bot.start()
    beat?.start()
    await new Promise<void>(resolve => {
      const stop = (): void => resolve()
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
    })
    await bot.stop()
    await beat?.stop()
    return 0
  } catch (error) {
    if (error instanceof ConfigError) {
      io.err(error.message)
      return 2
    }
    throw error
  }
}
