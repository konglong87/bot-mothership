import { ServiceClient } from '../client.ts'
import { makeLog } from '../log.ts'
import { GateConfigError, loadGateConfig, readGateToken } from './config.ts'
import { createHeartbeat } from '../heartbeat.ts'
import { packageVersion } from '../version.ts'
import { createReviewGate } from './gate.ts'

export const GATE_HELP = `relay-bot gate — 审核闸门：读审核员 bot 的意见，核对后用服务令牌写 review（影子：不发 MR 评论、不发钉钉）

用法：
  relay-bot gate run   --config <gate.json>   持续运行（pollMs，默认 15 秒）
  relay-bot gate once  --config <gate.json>   只处理一轮后退出
  relay-bot gate check --config <gate.json>   只检查配置和令牌格式，不连母舰
令牌：环境变量 RELAY_BOT_TOKEN（或配置里的 mothership.tokenFile，权限 0600），服务令牌，mss_ 开头，只需要能写 review。
`

const arg = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

export async function runGateCli(args: string[], io: { out: (s: string) => void; err: (s: string) => void }): Promise<number> {
  const [cmd] = args
  if (cmd !== 'run' && cmd !== 'once' && cmd !== 'check') {
    io.err(`${cmd ? `不认识的命令：gate ${cmd}\n` : ''}${GATE_HELP}`)
    return 1
  }
  const cfgPath = arg(args, '--config')
  if (!cfgPath) {
    io.err('要给 --config <文件>')
    return 1
  }
  try {
    const { config, dir, workItems } = loadGateConfig(cfgPath)
    const token = readGateToken(config, dir)
    if (cmd === 'check') {
      io.out(`配置 OK：project=${config.project}，审核员 ${config.reviewers.join('、')}，盯 ${workItems().length} 个工作项，母舰 ${config.mothership.url}`)
      return 0
    }
    const log = makeLog(line => process.stderr.write(line + '\n'), () => [token])
    const client = new ServiceClient({ url: config.mothership.url, token })
    const gate = createReviewGate({ client, project: config.project, workItems, reviewers: config.reviewers, discover: config.discover, log })
    if (cmd === 'once') {
      const results = await gate.tick()
      for (const r of results) io.out(`${r.workItem} ${r.result}${r.ref ? ` ${r.ref}` : ''}${r.verdict ? ` ${r.verdict}` : ''}${r.code ? ` ${r.code}` : ''}`)
      if (results.length === 0) io.out('idle')
      return results.some(r => r.result === 'error') ? 1 : 0
    }
    const stop = new AbortController()
    process.once('SIGINT', () => stop.abort())
    process.once('SIGTERM', () => stop.abort())
    const beat = config.heartbeat ? createHeartbeat({ client, role: 'review-gate', instance: config.instance ?? 'review-gate-1', version: packageVersion(), log, stats: () => gate.stats() }) : undefined
    beat?.start()
    await gate.loop(stop.signal, config.pollMs)
    await beat?.stop()
    return 0
  } catch (error) {
    if (error instanceof GateConfigError) {
      io.err(error.message)
      return 2
    }
    throw error
  }
}
