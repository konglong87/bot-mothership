import { CodeupGitHost } from './adapters/codeup-git-host.ts'
import { YunxiaoClient, YunxiaoError } from './adapters/yunxiao-http.ts'
import { codeupOf, readCodeupToken } from './config.ts'
import type { RelayConfig } from './config.ts'
import { oneLine } from './types.ts'

/**
 * `relay-bot check --online`：对真实云效做只读检查（不创建、不合并、不触发任何东西），帮你在第一次真跑之前确认令牌权限和配置对不对。
 * 合并 bot：令牌能读每个仓库的测试分支（GetBranch）、能列出合并请求（ListChangeRequests）。
 * 部署 bot：令牌能列出流水线最近的运行并读详情（ListPipelineRuns / GetPipelineRun），并核对 `flow.branches` 的仓库地址是不是流水线代码源里真有的。
 * 输出里没有令牌；返回每条检查的结果行，`ok=false` 表示有一条没过。
 */
export async function onlineCheck(config: RelayConfig, dir: string, opts: { fetch?: typeof fetch } = {}): Promise<{ ok: boolean; lines: string[] }> {
  const lines: string[] = []
  let ok = true
  const say = (good: boolean, s: string): void => {
    if (!good) ok = false
    lines.push(`${good ? '✓' : '✗'} ${s}`)
  }
  const cfg = codeupOf(config)
  if (!cfg) return { ok: true, lines: ['（这份配置没有用云效接口，没有可检查的）'] }
  try {
    readCodeupToken(cfg, dir)
  } catch (error) {
    return { ok: false, lines: [`✗ 云效令牌：${(error as Error).message}`] }
  }
  const client = new YunxiaoClient({ ...(cfg.baseUrl ? { baseUrl: cfg.baseUrl } : {}), ...(cfg.timeoutMs ? { timeoutMs: cfg.timeoutMs } : {}), ...(opts.fetch ? { fetch: opts.fetch } : {}), token: () => readCodeupToken(cfg, dir) })
  const why = (e: unknown): string => (e instanceof YunxiaoError ? `${e.status ?? '网络'}${e.code ? ` ${e.code}` : ''}：${oneLine(e.message, 160)}${e.isAuth ? '（令牌无效或权限不够）' : ''}` : oneLine((e as Error).message, 160))

  if (config.role === 'merge' && config.merge && cfg.organizationId) {
    const m = config.merge
    const host = new CodeupGitHost({ client, organizationId: cfg.organizationId, repos: Object.fromEntries(Object.entries(m.repos).map(([k, v]) => [k, { repositoryId: v.repositoryId, projectId: v.projectId }])) })
    for (const [repo, r] of Object.entries(m.repos)) {
      try {
        const sha = await host.branchHead(repo, r.testBranch)
        say(sha !== undefined, sha ? `${repo}：测试分支 ${r.testBranch} 存在（头 ${sha.slice(0, 12)}）` : `${repo}：测试分支 ${r.testBranch} 不存在（要先建）`)
      } catch (e) {
        say(false, `${repo}：读测试分支失败：${why(e)}`)
        continue
      }
      try {
        await client.request('GET', `/oapi/v1/codeup/organizations/${encodeURIComponent(cfg.organizationId)}/changeRequests`, { query: { ...(r.projectId ? { projectIds: r.projectId } : {}), state: 'opened', perPage: 1 } })
        say(true, `${repo}：合并请求接口可读`)
      } catch (e) {
        say(false, `${repo}：读合并请求列表失败：${why(e)}`)
      }
    }
  }
  if (config.role === 'deploy' && config.deploy) {
    const org = cfg.organizationId
    for (const [env, e] of Object.entries(config.deploy.envs)) {
      if (!e.flow) continue
      const base = `/oapi/v1/flow/${org ? `organizations/${encodeURIComponent(org)}/` : ''}pipelines/${encodeURIComponent(e.flow.pipelineId)}`
      try {
        const list = await client.request<unknown>('GET', `${base}/runs`, { query: { perPage: 1, page: 1 } })
        const items = Array.isArray(list) ? list : Array.isArray((list as { items?: unknown })?.items) ? ((list as { items: unknown[] }).items) : []
        const first = items[0] as { pipelineRunId?: number | string } | undefined
        if (first?.pipelineRunId === undefined) {
          say(true, `${env}：流水线 ${e.flow.pipelineId} 可读，但没有历史运行（没法核对代码源地址）`)
          continue
        }
        const run = await client.request<{ sources?: Array<{ data?: { repo?: string; branch?: string }; name?: string }> }>('GET', `${base}/runs/${first.pipelineRunId}`)
        const sources = (run.sources ?? []).map(s => ({ repo: s.data?.repo, branch: s.data?.branch })).filter(s => s.repo)
        say(true, `${env}：流水线 ${e.flow.pipelineId} 可读，最近一次运行 ${first.pipelineRunId}；代码源：${sources.map(s => `${s.repo}（默认分支 ${s.branch ?? '?'}）`).join('；') || '读不到'}`)
        for (const url of Object.keys(e.flow.branches ?? {})) {
          const norm = (u: string): string => u.replace(/\.git$/, '').replace(/\/+$/, '').toLowerCase()
          const hit = sources.some(s => norm(s.repo!) === norm(url))
          say(hit || sources.length === 0, `${env}：flow.branches 的仓库地址 ${url}${hit ? ' 在流水线代码源里' : sources.length === 0 ? '（没法核对）' : ' **不在**流水线代码源里：运行时选分支会不生效，请改成上面的地址'}`)
        }
      } catch (err) {
        say(false, `${env}：读流水线 ${e.flow.pipelineId} 失败：${why(err)}`)
      }
    }
  }
  return { ok, lines }
}
