import type { RelayConfig } from './config.ts'

/**
 * `relay-bot card export`：把主机上现有的 merge / deploy / test 三份配置按仓库合成交付卡（导入母舰后台用）。
 * 只读这几份文件，不连母舰、不读令牌；令牌、接入点、组织 ID、命令行本身都不会出现在输出里。
 * 拿不准的地方（命令部署、多个代码源）写进 warnings，由人在后台补。
 */
export function exportCards(configs: RelayConfig[]): { cards: Array<Record<string, unknown>>; warnings: string[] } {
  const merge = configs.find(c => c.role === 'merge')?.merge
  const deploy = configs.find(c => c.role === 'deploy')?.deploy
  const test = configs.find(c => c.role === 'test')?.test
  const repos = [...new Set([...Object.keys(merge?.repos ?? {}), ...Object.keys(deploy?.repos ?? {}), ...Object.keys(test?.repos ?? {})])].sort()
  const cards: Array<Record<string, unknown>> = []
  const warnings: string[] = []
  for (const repo of repos) {
    const m = merge?.repos[repo]
    const env = deploy?.repos[repo]?.env ?? test?.repos[repo]?.env
    const card: Record<string, unknown> = { repo }
    if (m) card.testBranch = m.testBranch
    else warnings.push(`${repo}：merge 配置里没有这个仓库，testBranch 要在后台补`)
    if (env) card.env = env
    if (m?.repositoryId || m?.projectId) card.codeup = { ...(m.repositoryId ? { repositoryId: m.repositoryId } : {}), ...(m.projectId ? { projectId: m.projectId } : {}) }
    const e = env ? deploy?.envs[env] : undefined
    if (e?.flow) {
      const urls = Object.entries(e.flow.branches ?? {})
      const source = urls.length === 1 ? urls[0]![0] : undefined
      if (urls.length > 1) warnings.push(`${repo}：流水线配了 ${urls.length} 个代码源，sourceUrl 要在后台选一个`)
      if (urls.length === 0) warnings.push(`${repo}：流水线没有配 flow.branches，卡上没有 sourceUrl：Flow 部署必须写，导入后在后台补上（不然校验会挡）`)
      card.deploy = { kind: 'flow', pipelineId: e.flow.pipelineId, ...(source ? { sourceUrl: source } : {}), ...(e.flow.versionVar ? { versionVar: e.flow.versionVar } : {}), ...(e.flow.timeoutMs && e.flow.timeoutMs >= 60_000 ? { timeoutMs: Math.min(e.flow.timeoutMs, 3_600_000) } : {}) }
    } else if (e?.command && env) {
      card.deploy = { kind: 'command', name: env }
      warnings.push(`${repo}：环境 ${env} 用本机命令部署：要把它的命令挪到 deploy.json 的 deploy.commands.${env} 里，卡上只写名字`)
    } else if (deploy) warnings.push(`${repo}：deploy 配置里没有这个仓库的部署方式`)
    if (e?.verify) card.verify = { url: e.verify.url, ...(e.verify.waitMs !== undefined ? { waitMs: e.verify.waitMs } : {}) }
    const t = env ? test?.envs[env] : undefined
    if (t) card.test = { baseUrl: t.baseUrl, ...(t.versionPath ? { versionPath: t.versionPath } : {}) }
    else warnings.push(`${repo}：test 配置里没有环境 ${env ?? '?'} 的地址，test.baseUrl 要在后台补`)
    cards.push(card)
  }
  return { cards, warnings }
}
