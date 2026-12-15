import { ServiceClient } from './client.ts'
import { buildHandler } from './build.ts'
import { ConfigError, codeupOf, loadConfig, readCodeupToken, readToken } from './config.ts'
import { createBot } from './framework.ts'
import { onlineCheck } from './online-check.ts'
import { createHeartbeat } from './heartbeat.ts'
import { packageVersion } from './version.ts'
import { makeLog } from './log.ts'
import { GATE_HELP, runGateCli } from './review-gate/cli.ts'
import { join } from 'node:path'
import { CardSource, applyCards, dynamicHandler, writePrivateFile } from './cards.ts'
import { runCardChecks } from './card-checks.ts'
import { exportCards } from './card-export.ts'
import { resolveIn } from './config.ts'
import type { RelayConfig } from './config.ts'
import type { RoleHandler } from './framework.ts'

const HELP = `relay-bot — 母舰接力链路的服务 bot（合并 / 部署 / 测试）

用法：
  relay-bot run   --config <relay-bot.json>   持续运行（15 秒轮询，配置里 push=true 时加门铃）
  relay-bot once  --config <relay-bot.json>   只处理一轮（最多 1 个交接）后退出，演练脚本用
  relay-bot check --config <relay-bot.json>   只检查配置和令牌格式，不连母舰
  relay-bot check --online --config <文件>    另外对真实云效做只读检查（读分支 / 合并请求列表 / 流水线运行；不创建、不合并、不触发）
  relay-bot gate  run|once|check --config <gate.json>   审核闸门（见 relay-bot gate --help）
  relay-bot card export --config <merge.json> --config <deploy.json> --config <test.json> [--out <文件>]
                                              把现有配置按仓库合成交付卡（JSON），到母舰后台「仓库交付设置 → 导入」；只读文件，不连母舰、不带令牌
令牌：环境变量 RELAY_BOT_TOKEN（或配置里的 mothership.tokenFile），服务令牌，mss_ 开头。
`

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

export async function runCli(args: string[], io: { out: (s: string) => void; err: (s: string) => void } = { out: s => console.log(s), err: s => console.error(s) }): Promise<number> {
  const [cmd] = args
  if (cmd === 'gate') return args[1] === '--help' || args[1] === '-h' ? (io.out(GATE_HELP), 0) : runGateCli(args.slice(1), io)
  if (cmd === 'card') return runCardCli(args.slice(1), io)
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
    // 交付卡：每个交接开始时按「主机 JSON + 当前的卡」取 handler（卡没变就复用），正在跑的交接不受影响
    const state = resolveIn(dir, config.stateDir)
    const cards = config.cards.enabled ? new CardSource({ client, file: join(state, 'cards.json'), log, pollMs: config.cards.pollMs, afterPoll: async () => void (await runCardChecks(client, config, { dir, log })) }) : undefined
    let built: { etag: string | null; handler: RoleHandler } | undefined
    const current = (): RoleHandler => {
      const snap = cards?.current() ?? { etag: null, cards: [] }
      if (!built || built.etag !== snap.etag) {
        const eff = applyCards(config, snap, log)
        built = { etag: snap.etag, handler: buildHandler(eff.config, dir, { client, eff }) }
        if (cards) log({ ev: 'cards.applied', used: eff.used, rejected: eff.rejected.map(r => `${r.repo}@r${r.rev}`) })
        const repos = Object.keys((eff.config[config.role] as { repos?: Record<string, unknown> } | undefined)?.repos ?? {})
        if (repos.length === 0) log({ ev: 'cards.no_repos', note: `本服务现在一个仓库都没有配置（本机 ${config.role} 段的 repos 是空的，也没有能用的交付卡）：检查配置，或者等母舰上的卡生效` })
      }
      return built.handler
    }
    const bot = createBot({ client, handler: dynamicHandler(config.role, current), log, push: config.push, tuning: { pollMs: config.pollMs, timeoutMs: config.timeoutMs, retryBudgetMs: config.retryBudgetMs } })
    if (cmd === 'once') {
      if (cards) {
        if ((await cards.refresh()) !== 'unsupported')
          await runCardChecks(client, config, { dir, log }).catch(error => log({ ev: 'cards.check_error', error: (error as Error).message }))
      }
      const r = await bot.tick()
      io.out(r)
      return r === 'error' ? 1 : 0
    }
    const repos = Object.keys((config[config.role] as { repos?: Record<string, unknown> } | undefined)?.repos ?? {})
    const beat = config.heartbeat ? createHeartbeat({ client, role: config.role, instance: config.instance ?? `${config.role}-1`, version: packageVersion(), ...(repos.length > 0 ? { repos } : {}), log, stats: () => bot.stats() }) : undefined
    cards?.start()
    bot.start()
    beat?.start()
    await new Promise<void>(resolve => {
      const stop = (): void => resolve()
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
    })
    await bot.stop()
    await cards?.stop()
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

/** relay-bot card export：把主机上的三份配置合成交付卡，打到标准输出（或 --out 写文件；文件在 git 工作区里就拒绝）。 */
async function runCardCli(args: string[], io: { out: (s: string) => void; err: (s: string) => void }): Promise<number> {
  if (args[0] !== 'export') {
    io.err('用法：relay-bot card export --config <merge.json> --config <deploy.json> --config <test.json> [--out <文件>]')
    return 1
  }
  const paths = args.flatMap((a, i) => (a === '--config' && args[i + 1] ? [args[i + 1]!] : []))
  if (paths.length === 0) {
    io.err('要给至少一个 --config <文件>')
    return 1
  }
  try {
    const configs: RelayConfig[] = paths.map(p => loadConfig(p).config)
    const { cards, warnings } = exportCards(configs)
    for (const w of warnings) io.err(`提醒：${w}`)
    const text = JSON.stringify(cards, null, 2)
    const out = arg(args, '--out')
    if (out) {
      writePrivateFile(out, text + '\n')
      io.err(`已写到 ${out}（0600）。这是真实配置：不要放进任何 git 仓库，导入后台后删掉。`)
    } else io.out(text)
    return 0
  } catch (error) {
    io.err((error as Error).message)
    return error instanceof ConfigError ? 2 : 1
  }
}
