import { isSafeBranchName, protectedMatcher } from './githost.ts'
import type { GitHost, MergeOutcome, MergeRequest } from './githost.ts'
import { YunxiaoError, sleep, withRetry } from './yunxiao-http.ts'
import type { YunxiaoClient } from './yunxiao-http.ts'
import { oneLine, sameSha } from '../types.ts'

export interface CodeupRepoOptions {
  /** 代码库 ID（数字）。不写就用「组织 ID/仓库路径」的 URL 编码全路径，并在第一次用时查出数字 ID。 */
  repositoryId?: string | undefined
  /** 数字 ID（创建合并请求要）。不写就用 GetRepository 查。 */
  projectId?: number | undefined
}

export interface CodeupGitHostOptions {
  client: YunxiaoClient
  organizationId: string
  /** 仓库名（MR 产物里的 repo，Codeup 路径如 `Server/review_test`）→ 可选的 ID。键必须出现，没配置的仓库一律拒绝。 */
  repos: Record<string, CodeupRepoOptions>
  /** 在内置清单之外再加的正式分支。 */
  protectedBranches?: string[] | undefined
  /** 等冲突检测的轮询间隔（默认 2 秒）和最长等待（默认 60 秒）。 */
  conflictPollMs?: number
  conflictWaitMs?: number
}

/** 云效合并请求（只取用到的字段）。 */
interface ChangeRequest {
  localId?: number
  status?: string
  sourceBranch?: string
  targetBranch?: string
  sourceProjectId?: number
  targetProjectId?: number
  conflictCheckStatus?: string
  allRequirementsPass?: boolean
  mergedRevision?: string
  ahead?: number
  webUrl?: string
  detailUrl?: string
}

const CONFLICT_WORDS = /conflict|冲突/i

/**
 * 云效 Codeup 的合并适配器（`GitHost`）。做法：另开一个「源分支 → 测试分支」的合并请求并合并它，Codeup 上留有记录。
 *   1. 读源分支头，必须等于审核过的 sha（GetBranch）；
 *   2. 找同一对分支的已打开合并请求（上一轮留下的，复用），没有就创建（CreateChangeRequest）；
 *   3. 等冲突检测出结果（GetChangeRequest.conflictCheckStatus）；有冲突 → conflict，不合并；
 *   4. 合并（MergeChangeRequest，普通合并 no-fast-forward，不删源分支），返回合并提交号 mergedRevision。
 * 令牌的账号需要：对仓库有合并请求「读写」权限，并且是测试分支允许的合并人。**测试分支以外的分支永远不会作为目标。**
 * 冲突时合并请求保持打开：开发推新提交后同一个合并请求会重新检测，下一轮直接复用。
 */
export class CodeupGitHost implements GitHost {
  private readonly o: CodeupGitHostOptions
  private readonly isProtected: (b: string) => boolean
  private readonly projectIds = new Map<string, number>()

  constructor(o: CodeupGitHostOptions) {
    this.o = o
    this.isProtected = protectedMatcher(o.protectedBranches)
  }

  private repoPath(repo: string): string {
    const id = this.o.repos[repo]?.repositoryId
    return `/oapi/v1/codeup/organizations/${encodeURIComponent(this.o.organizationId)}/repositories/${id ? encodeURIComponent(id) : encodeURIComponent(`${this.o.organizationId}/${repo}`)}`
  }

  async branchHead(repo: string, branch: string): Promise<string | undefined> {
    if (!this.o.repos[repo] || !isSafeBranchName(branch)) return undefined
    try {
      const b = await withRetry(() => this.o.client.request<{ commit?: { id?: string } }>('GET', `${this.repoPath(repo)}/branches/${encodeURIComponent(branch)}`))
      return typeof b?.commit?.id === 'string' ? b.commit.id : undefined
    } catch (error) {
      if (error instanceof YunxiaoError && error.isNotFound) return undefined
      throw error
    }
  }

  private async projectId(repo: string): Promise<number> {
    const configured = this.o.repos[repo]?.projectId
    if (configured !== undefined) return configured
    const cached = this.projectIds.get(repo)
    if (cached !== undefined) return cached
    const r = await withRetry(() => this.o.client.request<{ id?: number }>('GET', this.repoPath(repo)))
    if (typeof r?.id !== 'number') throw new Error(`云效没有返回仓库 ${repo} 的数字 ID`)
    this.projectIds.set(repo, r.id)
    return r.id
  }

  async merge(req: MergeRequest): Promise<MergeOutcome> {
    if (!this.o.repos[req.repo]) return { kind: 'blocked', reason: `没有配置仓库 ${req.repo}` }
    // 第二道防线：就算调用方漏了，这里也不会往正式分支合
    if (this.isProtected(req.targetBranch)) return { kind: 'blocked', reason: `${req.targetBranch} 是正式分支，不允许合并` }
    if (!isSafeBranchName(req.targetBranch)) return { kind: 'blocked', reason: `分支名不合法：${oneLine(req.targetBranch, 60)}` }
    if (!isSafeBranchName(req.sourceBranch) || this.isProtected(req.sourceBranch)) return { kind: 'blocked', reason: `源分支不合法或是正式分支：${oneLine(req.sourceBranch, 60)}` }
    if (!/^[0-9a-f]{7,64}$/i.test(req.sourceSha)) return { kind: 'blocked', reason: 'sha 格式不对' }

    try {
      return await this.doMerge(req)
    } catch (error) {
      if (error instanceof YunxiaoError && error.isAuth) return { kind: 'blocked', reason: `云效拒绝访问（${error.status}）：令牌无效或权限不够——需要仓库的合并请求读写权限，并且是 ${req.targetBranch} 的合并人。${error.message}` }
      if (error instanceof YunxiaoError && error.status !== undefined && error.status < 500 && error.status !== 429) return { kind: 'blocked', reason: `云效拒绝：${error.message}` }
      throw error // 网络 / 5xx：程序侧的问题，交给框架如实报失败
    }
  }

  private async doMerge(req: MergeRequest): Promise<MergeOutcome> {
    const { client } = this.o
    const base = this.repoPath(req.repo)
    const signal = req.signal

    // 1. 源分支头必须还是审核过的那个提交
    const head = await this.branchHead(req.repo, req.sourceBranch)
    if (!head) return { kind: 'blocked', reason: `源分支 ${req.sourceBranch} 在 ${req.repo} 里不存在` }
    if (!sameSha(head, req.sourceSha)) return { kind: 'blocked', reason: `源分支 ${req.sourceBranch} 的头已经是 ${head.slice(0, 12)}，不是 ${req.sourceSha.slice(0, 12)}` }
    if ((await this.branchHead(req.repo, req.targetBranch)) === undefined) return { kind: 'blocked', reason: `测试分支 ${req.targetBranch} 在 ${req.repo} 里不存在` }

    // 2. 复用已打开的同一对分支的合并请求，没有就创建
    const projectId = await this.projectId(req.repo)
    let mr = await this.findOpen(req, projectId)
    if (!mr) {
      mr = await client.request<ChangeRequest>('POST', `${base}/changeRequests`, {
        signal,
        body: {
          title: oneLine(req.message, 250),
          description: `由合并 bot 创建：把审核通过的提交 ${req.sourceSha} 合进测试分支 ${req.targetBranch}。`,
          sourceBranch: req.sourceBranch,
          sourceProjectId: projectId,
          targetBranch: req.targetBranch,
          targetProjectId: projectId
        }
      })
    }
    if (typeof mr?.localId !== 'number') throw new Error('云效创建合并请求后没有返回 localId')
    const localId = mr.localId
    const mrUrl = mr.webUrl ?? mr.detailUrl

    // 源分支已经全在测试分支里（没有新提交）：不用合
    if (mr.ahead === 0) {
      await this.close(base, localId, signal)
      const targetHead = await this.branchHead(req.repo, req.targetBranch)
      return targetHead ? { kind: 'merged', mergedSha: targetHead, note: '该提交已在测试分支里，没有新增合并提交' } : { kind: 'blocked', reason: '该提交已在测试分支里，但读不到测试分支头' }
    }

    // 3. 等冲突检测
    const wait = this.o.conflictWaitMs ?? 60_000
    const pollMs = this.o.conflictPollMs ?? 2000
    const deadline = Date.now() + wait
    let cur: ChangeRequest = mr
    for (;;) {
      cur = await withRetry(() => client.request<ChangeRequest>('GET', `${base}/changeRequests/${localId}`, { signal }), { signal })
      if (cur.status === 'MERGED' && cur.mergedRevision) return { kind: 'merged', mergedSha: cur.mergedRevision, note: `合并请求已经是合并状态${mrUrl ? `：${mrUrl}` : ''}` }
      if (cur.status === 'CLOSED') return { kind: 'blocked', reason: `合并请求 ${localId} 已被关闭${mrUrl ? `：${mrUrl}` : ''}` }
      if (cur.conflictCheckStatus !== 'CHECKING') break
      if (Date.now() >= deadline) return { kind: 'blocked', reason: `等了 ${Math.round(wait / 1000)} 秒，云效还没检测完合并冲突${mrUrl ? `：${mrUrl}` : ''}` }
      await sleep(pollMs, signal)
    }
    if (cur.conflictCheckStatus === 'HAS_CONFLICT') return { kind: 'conflict', files: [], detail: `合并 ${req.sourceBranch}（${req.sourceSha.slice(0, 12)}）到 ${req.targetBranch} 有冲突（云效检测）${mrUrl ? `：${mrUrl}` : ''}` }
    if (cur.conflictCheckStatus === 'FAILED') return { kind: 'blocked', reason: `云效冲突检测失败${mrUrl ? `：${mrUrl}` : ''}` }
    if (cur.allRequirementsPass === false) return { kind: 'blocked', reason: `合并请求有未通过的卡点（评审 / 检查）${mrUrl ? `：${mrUrl}` : ''}` }

    // 4. 合并。POST 不能盲目重试；出现网络错误就回头查合并请求有没有已经合上
    let merged: ChangeRequest
    try {
      merged = await client.request<ChangeRequest>('POST', `${base}/changeRequests/${localId}/merge`, { signal, body: { mergeMessage: oneLine(req.message, 250), mergeType: 'no-fast-forward', removeSourceBranch: false } })
    } catch (error) {
      if (error instanceof YunxiaoError && error.isTransient) {
        const again = await this.get(base, localId, signal).catch(() => undefined)
        if (again?.status === 'MERGED' && again.mergedRevision) return { kind: 'merged', mergedSha: again.mergedRevision }
      }
      if (error instanceof YunxiaoError && error.status !== undefined && error.status < 500 && !error.isAuth && CONFLICT_WORDS.test(error.message)) return { kind: 'conflict', files: [], detail: `合并有冲突：${error.message}${mrUrl ? `（${mrUrl}）` : ''}` }
      throw error
    }
    if (merged.status !== 'MERGED') merged = await this.get(base, localId, signal)
    if (merged.status !== 'MERGED') return { kind: 'blocked', reason: `合并请求没有合上（状态 ${merged.status ?? '未知'}）${mrUrl ? `：${mrUrl}` : ''}` }
    if (!merged.mergedRevision || !/^[0-9a-f]{7,64}$/i.test(merged.mergedRevision)) return { kind: 'blocked', reason: `合并请求已合并，但云效没有返回合并提交号${mrUrl ? `：${mrUrl}` : ''}` }
    return { kind: 'merged', mergedSha: merged.mergedRevision, note: `已合并到 ${req.targetBranch}${mrUrl ? `（合并请求 ${mrUrl}）` : ''}` }
  }

  private get(base: string, localId: number, signal?: AbortSignal): Promise<ChangeRequest> {
    return withRetry(() => this.o.client.request<ChangeRequest>('GET', `${base}/changeRequests/${localId}`, { signal }), { signal })
  }

  /** 这个仓库里、同一对源 → 目标分支的已打开合并请求。 */
  private async findOpen(req: MergeRequest, projectId: number): Promise<ChangeRequest | undefined> {
    const list = await withRetry(() =>
      this.o.client.request<unknown>('GET', `/oapi/v1/codeup/organizations/${encodeURIComponent(this.o.organizationId)}/changeRequests`, { query: { projectIds: projectId, state: 'opened', perPage: 100 }, signal: req.signal })
    )
    const items: ChangeRequest[] = Array.isArray(list) ? list : Array.isArray((list as { result?: unknown })?.result) ? (list as { result: ChangeRequest[] }).result : Array.isArray((list as { data?: unknown })?.data) ? (list as { data: ChangeRequest[] }).data : []
    return items.find(m => m.sourceBranch === req.sourceBranch && m.targetBranch === req.targetBranch && m.sourceProjectId === projectId && m.targetProjectId === projectId && typeof m.localId === 'number')
  }

  /** 尽力关闭（失败不影响结果）。 */
  private async close(base: string, localId: number, signal?: AbortSignal): Promise<void> {
    try {
      await this.o.client.request('POST', `${base}/changeRequests/${localId}/close`, { signal })
    } catch {
      // 留着一个空的合并请求，人可以手动关
    }
  }
}
