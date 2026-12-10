import { CodeupGitHost } from './adapters/codeup-git-host.ts'
import { LocalGitHost } from './adapters/local-git-host.ts'
import { versionFromBody } from './adapters/version-probe.ts'
import { YunxiaoClient, YunxiaoError } from './adapters/yunxiao-http.ts'
import { hostPipelineIds } from './cards.ts'
import type { ServiceClient } from './client.ts'
import { readCodeupToken, resolveIn } from './config.ts'
import type { RelayConfig } from './config.ts'
import type { Log } from './log.ts'
import { oneLine } from './types.ts'
import { checkCardStatic, isProtectedBranch, looksLikeProd } from './vendor/delivery-card.ts'
import type { DeliveryCardContent } from './vendor/delivery-card.ts'

/**
 * 交付卡的只读在线校验（方案 §7）：在主机上、用主机上的令牌做，只发 GET（云效、核对版本的网址、测试环境），不创建、不合并、不触发。
 * 结果交回母舰（只是检查项，改不了卡）。不把主机上的任何编号、令牌、地址发给母舰：D8 只说「在不在已知清单里」。
 */
export type Item = { id: string; level: 'block' | 'warn' | 'info'; ok: boolean; text: string }

/** 流水线名字像正式环境：整个名字，或按空格 / 符号切开的任何一段像，或者带「正式 / 生产 / 线上」。 */
export const nameLooksProd = (name: string): boolean => looksLikeProd(name) || name.split(/[^A-Za-z0-9]+/).some(t => t !== '' && looksLikeProd(t)) || /(正式|生产|线上)/.test(name)

const why = (e: unknown): string => (e instanceof YunxiaoError ? `${e.status ?? '网络'}${e.code ? ` ${e.code}` : ''}：${oneLine(e.message, 120)}${e.isAuth ? '（令牌无效或权限不够）' : ''}` : oneLine((e as Error).message, 120))

async function getJson(url: string, f: typeof fetch): Promise<{ status: number; json?: unknown }> {
  const res = await f(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: { accept: 'application/json' } })
  const text = await res.text().catch(() => '')
  let json: unknown
  try {
    json = text ? JSON.parse(text) : undefined
  } catch {
    json = undefined
  }
  return { status: res.status, json }
}

export interface CheckDeps {
  dir: string
  fetch?: typeof fetch
}

export async function checkCard(config: RelayConfig, content: unknown, deps: CheckDeps): Promise<Item[]> {
  const items: Item[] = []
  const f = deps.fetch ?? fetch
  const { content: c, problems } = checkCardStatic(content, config.merge?.protectedBranches ?? [])
  if (!c) return [{ id: 'L1', level: 'block', ok: false, text: `本机检查不过：${oneLine(problems.map(p => p.text).join('；'), 300)}` }]
  const codeup = config.role === 'merge' ? config.merge?.codeup : config.role === 'deploy' ? config.deploy?.codeup : undefined
  const yx = codeup ? new YunxiaoClient({ ...(codeup.baseUrl ? { baseUrl: codeup.baseUrl } : {}), ...(codeup.timeoutMs ? { timeoutMs: codeup.timeoutMs } : {}), ...(deps.fetch ? { fetch: deps.fetch } : {}), token: () => readCodeupToken(codeup, deps.dir) }) : undefined

  if (config.role === 'merge') await checkMerge(config, c, yx, deps, items)
  if (config.role === 'deploy') await checkDeploy(config, c, yx, f, items)
  if (config.role === 'test') await checkTest(c, f, items)
  return items
}

async function checkMerge(config: RelayConfig, c: DeliveryCardContent, yx: YunxiaoClient | undefined, deps: CheckDeps, items: Item[]): Promise<void> {
  const m = config.merge!
  let head: string | undefined
  try {
    if (m.codeup && yx) {
      const host = new CodeupGitHost({ client: yx, organizationId: m.codeup.organizationId!, repos: { [c.repo]: { repositoryId: c.codeup?.repositoryId, projectId: c.codeup?.projectId } } })
      head = await host.branchHead(c.repo, c.testBranch)
    } else {
      const r = m.repos[c.repo]
      if (!r?.path && !r?.url) {
        items.push({ id: 'M1', level: 'block', ok: false, text: `纯 git 合并：本机 merge.json 里没有仓库 ${c.repo} 的地址（地址只能写在主机上）` })
        return
      }
      head = await new LocalGitHost({ repos: { [c.repo]: r.url ? { url: r.url } : { path: resolveIn(deps.dir, r.path!) } } }).branchHead(c.repo, c.testBranch)
    }
    items.push({ id: 'M1', level: 'block', ok: true, text: `合并 bot 读得到仓库 ${c.repo}` })
  } catch (e) {
    items.push({ id: 'M1', level: 'block', ok: false, text: `合并 bot 读不了仓库 ${c.repo}：${why(e)}` })
    return
  }
  items.push(head ? { id: 'M2', level: 'block', ok: true, text: `测试分支 ${c.testBranch} 存在（头 ${head.slice(0, 12)}）` } : { id: 'M2', level: 'block', ok: false, text: `测试分支 ${c.testBranch} 在仓库里不存在（要先建）` })
  if (m.codeup && yx) {
    try {
      await yx.request('GET', `/oapi/v1/codeup/organizations/${encodeURIComponent(m.codeup.organizationId!)}/changeRequests`, { query: { ...(c.codeup?.projectId ? { projectIds: c.codeup.projectId } : {}), state: 'opened', perPage: 1 } })
      items.push({ id: 'M3', level: 'block', ok: true, text: '合并请求接口可读' })
    } catch (e) {
      items.push({ id: 'M3', level: 'block', ok: false, text: `读合并请求列表失败：${why(e)}` })
    }
  }
}

async function checkDeploy(config: RelayConfig, c: DeliveryCardContent, yx: YunxiaoClient | undefined, f: typeof fetch, items: Item[]): Promise<void> {
  const d = config.deploy!
  if (c.deploy.kind === 'command') {
    items.push(d.commands[c.deploy.name] ? { id: 'D6', level: 'block', ok: true, text: `部署命令 ${c.deploy.name} 在本机登记过` } : { id: 'D6', level: 'block', ok: false, text: `部署命令 ${c.deploy.name} 没有在本机 deploy.json 的 deploy.commands 里登记` })
  } else if (!yx) {
    items.push({ id: 'D1', level: 'block', ok: false, text: '本机 deploy.json 没有 codeup 段（令牌、接入点），读不了流水线' })
  } else await checkFlow(config, c, yx, items)
  if (c.verify) {
    try {
      const r = await getJson(c.verify.url, f)
      items.push(r.status >= 200 && r.status < 300 && versionFromBody(r.json) ? { id: 'D7', level: 'block', ok: true, text: '核对版本的网址能打开，返回了提交号' } : { id: 'D7', level: 'block', ok: false, text: `核对版本的网址返回 HTTP ${r.status}${r.status < 300 ? '，但没有 {"sha"|"commit"|"version": "<提交号>"}' : ''}` })
    } catch (e) {
      items.push({ id: 'D7', level: 'block', ok: false, text: `核对版本的网址打不开：${oneLine((e as Error).message, 100)}` })
    }
  } else items.push({ id: 'D7', level: 'info', ok: true, text: '卡上没写核对版本的网址：部署后不核对版本' })
}

/** Flow 流水线的只读检查（D1–D5、D8）。读不了流水线就只报 D1，后面的不做。 */
async function checkFlow(config: RelayConfig, c: DeliveryCardContent, yx: YunxiaoClient, items: Item[]): Promise<void> {
  const d = config.deploy!
  const flow = c.deploy as Extract<DeliveryCardContent['deploy'], { kind: 'flow' }>
  const org = d.codeup?.organizationId
  const base = `/oapi/v1/flow/${org ? `organizations/${encodeURIComponent(org)}/` : ''}pipelines/${encodeURIComponent(flow.pipelineId)}`
  let name: string | undefined
  try {
    const p = await yx.request<{ name?: unknown; pipelineName?: unknown }>('GET', base)
    name = typeof p?.name === 'string' ? p.name : typeof p?.pipelineName === 'string' ? p.pipelineName : undefined
    items.push({ id: 'D1', level: 'block', ok: true, text: `流水线 ${flow.pipelineId} 存在，部署令牌读得到` })
  } catch (e) {
    items.push({ id: 'D1', level: 'block', ok: false, text: `读不了流水线 ${flow.pipelineId}：${why(e)}` })
    return
  }
  const denied = config.cards.denyPipelineIds.includes(flow.pipelineId)
  if (denied) items.push({ id: 'D2', level: 'block', ok: false, text: `流水线 ${flow.pipelineId} 在本机的正式流水线禁用清单里` })
  else if (name === undefined) items.push({ id: 'D2', level: 'block', ok: false, text: '读不到流水线的名字，没法确认它不是正式环境的流水线' })
  else if (nameLooksProd(name)) items.push({ id: 'D2', level: 'block', ok: false, text: `流水线名字「${oneLine(name, 60)}」像正式环境的流水线` })
  else items.push({ id: 'D2', level: 'block', ok: true, text: `流水线名字「${oneLine(name, 60)}」不像正式环境，也不在禁用清单里` })

  // 代码源：从最近一次运行里读（和 check --online 一样的办法）
  let sources: Array<{ repo: string; branch?: string }> | undefined
  try {
    const list = await yx.request<unknown>('GET', `${base}/runs`, { query: { perPage: 1, page: 1 } })
    const arr = Array.isArray(list) ? list : Array.isArray((list as { items?: unknown })?.items) ? (list as { items: unknown[] }).items : []
    const first = arr[0] as { pipelineRunId?: number | string } | undefined
    if (first?.pipelineRunId !== undefined) {
      const run = await yx.request<{ sources?: Array<{ data?: { repo?: string; branch?: string } }> }>('GET', `${base}/runs/${first.pipelineRunId}`)
      sources = (run.sources ?? []).flatMap(s => (s.data?.repo ? [{ repo: s.data.repo, ...(s.data.branch ? { branch: s.data.branch } : {}) }] : []))
    }
  } catch (e) {
    items.push({ id: 'D3', level: 'warn', ok: false, text: `读流水线代码源失败：${why(e)}` })
  }
  const norm = (u: string): string => u.replace(/\.git$/, '').replace(/\/+$/, '').toLowerCase()
  if (flow.sourceUrl) {
    if (!sources || sources.length === 0) items.push({ id: 'D3', level: 'warn', ok: false, text: '流水线没有历史运行，没法核对代码源地址：第一次真跑时请看分支切对了没有' })
    else items.push(sources.some(s => norm(s.repo) === norm(flow.sourceUrl!)) ? { id: 'D3', level: 'block', ok: true, text: '代码源地址在流水线的代码源里' } : { id: 'D3', level: 'block', ok: false, text: `代码源地址不在流水线的代码源里（流水线的代码源：${sources.map(s => s.repo).join('；')}）` })
  } else if (sources && sources.length > 0) {
    const protectedDefault = sources.find(s => s.branch && isProtectedBranch(s.branch, config.merge?.protectedBranches ?? []))
    if (protectedDefault) items.push({ id: 'D4', level: 'block', ok: false, text: `流水线代码源 ${protectedDefault.repo} 的默认分支是正式分支 ${protectedDefault.branch}，卡上又没写 sourceUrl（运行时不切分支，会部署正式分支）：请在卡上写 sourceUrl` })
    else if (sources.length === 1 && sources[0]!.branch === c.testBranch) items.push({ id: 'D3', level: 'block', ok: true, text: `流水线只有一个代码源，默认分支就是 ${c.testBranch}` })
    else items.push({ id: 'D3', level: 'block', ok: false, text: `卡上没写 sourceUrl，流水线的代码源是：${sources.map(s => `${s.repo}（默认分支 ${s.branch ?? '?'}）`).join('；')}。请让人选一个写进 sourceUrl，运行时把它切到 ${c.testBranch}` })
  } else {
    items.push({ id: 'D3', level: 'warn', ok: false, text: '读不到流水线的代码源（没有历史运行）：没写 sourceUrl 时会用流水线默认分支，第一次真跑时请核对' })
  }
  items.push({ id: 'D5', level: 'warn', ok: false, text: '令牌能不能运行这条流水线：只读检查做不到（触发就是真跑），第一次真跑时才知道' })
  const known = hostPipelineIds(config).has(flow.pipelineId)
  items.push({ id: 'D8', level: 'info', ok: known, text: known ? '流水线在本机 deploy.json 已知的流水线里' : '这是新流水线（不在本机 deploy.json 已知的流水线里）：确认时要把流水线编号再输入一遍' })
}

async function checkTest(c: DeliveryCardContent, f: typeof fetch, items: Item[]): Promise<void> {
  try {
    const r = await getJson(c.test.baseUrl, f)
    items.push(r.status >= 200 && r.status < 400 ? { id: 'T1', level: 'block', ok: true, text: `测试地址能打开（HTTP ${r.status}）` } : { id: 'T1', level: 'block', ok: false, text: `测试地址返回 HTTP ${r.status}` })
  } catch (e) {
    items.push({ id: 'T1', level: 'block', ok: false, text: `测试地址打不开：${oneLine((e as Error).message, 100)}` })
  }
  if (c.test.versionPath) {
    try {
      const r = await getJson(new URL(c.test.versionPath, c.test.baseUrl).toString(), f)
      items.push(r.status >= 200 && r.status < 300 && versionFromBody(r.json) ? { id: 'T2', level: 'block', ok: true, text: '测试环境的版本接口返回了提交号' } : { id: 'T2', level: 'block', ok: false, text: `测试环境的版本接口返回 HTTP ${r.status}，没有提交号` })
    } catch (e) {
      items.push({ id: 'T2', level: 'block', ok: false, text: `测试环境的版本接口打不开：${oneLine((e as Error).message, 100)}` })
    }
  }
}

/** 领本角色的校验任务，一张张做完交回母舰。出错的那张交一条「本机出错」的挡路项，不影响别的。 */
export async function runCardChecks(client: Pick<ServiceClient, 'cardCheckJobs' | 'submitCardChecks'>, config: RelayConfig, deps: CheckDeps & { log: Log }): Promise<number> {
  const jobs = await client.cardCheckJobs(config.role)
  for (const job of jobs.slice(0, 10)) {
    let items: Item[]
    try {
      items = await checkCard(config, job.content, deps)
    } catch (e) {
      items = [{ id: 'L2', level: 'block', ok: false, text: `relay-${config.role} 做校验时出错：${oneLine((e as Error).message, 200)}` }]
    }
    await client.submitCardChecks({ repo: job.repo, rev: job.rev, role: config.role, items: items.slice(0, 30) })
    deps.log({ ev: 'card.checked', repo: job.repo, rev: job.rev, failed: items.filter(i => !i.ok && i.level === 'block').map(i => i.id) })
  }
  return jobs.length
}
