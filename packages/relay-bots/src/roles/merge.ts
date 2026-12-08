import type { GitHost } from '../adapters/githost.ts'
import { isSafeBranchName, protectedMatcher } from '../adapters/githost.ts'
import type { HandoffContext, RoleHandler } from '../framework.ts'
import { MrContentSchema, ReviewContentSchema, oneLine, sameSha } from '../types.ts'
import type { ArtifactOut, MergeContent, MrContent } from '../types.ts'
import { loadLatest, staleRef } from './common.ts'

export interface MergeRoleOptions {
  host: GitHost
  /** 仓库名 → 测试分支。永远不能是正式分支（配置加载时就拒绝，这里再核对一次）。 */
  repos: Record<string, { testBranch: string }>
  protectedBranches?: string[]
  /** 本服务在母舰里的名字（令牌名），写进产物的 `by`。 */
  serviceName?: string
}

type Outcome = MergeContent['outcome']

/**
 * 合并 bot（role `merge`）：
 *   核对条件（当前 sha 的 review 是 pass、sha 就是当前 mr 的 sha、源分支头没动）→ 合进测试分支 → 交 merge 产物（方案 9.5 的格式）。
 *   「关卡已确认」由母舰保证，这里不重复。
 */
export function mergeRole(o: MergeRoleOptions): RoleHandler {
  const isProtected = protectedMatcher(o.protectedBranches)
  const by = o.serviceName ?? 'relay-merge'

  const out = (outcome: Outcome, mr: Pick<MrContent, 'mr' | 'sha' | 'repo'>, targetBranch: string, extra: { reason: string; code?: string; mergedSha?: string; reviewRef?: string }): ArtifactOut => ({
    type: 'merge',
    ref: { repo: mr.repo, mrId: mr.mr, sourceSha: mr.sha },
    content: {
      outcome,
      reason: oneLine(extra.reason, 400),
      ...(extra.code ? { code: extra.code } : {}),
      mr: mr.mr,
      by,
      ...(targetBranch ? { targetBranch } : {}),
      sourceSha: mr.sha,
      ...(extra.mergedSha ? { mergedSha: extra.mergedSha } : {}),
      ...(extra.reviewRef ? { reviewRef: extra.reviewRef } : {})
    }
  })

  return {
    role: 'merge',

    async handle(ctx) {
      const { handoff, client, log } = ctx
      const mrL = await loadLatest(client, handoff, 'mr', MrContentSchema)
      // 连 mr 都读不到，没有 sha 可填：交不了合格的产物，如实报失败
      if (!mrL.ok) throw new Error(mrL.why)
      const mr = mrL.data
      const target0 = o.repos[mr.repo]?.testBranch ?? ''
      const blocked = (code: string, reason: string, target = target0, reviewRef?: string): ArtifactOut => {
        log({ ev: 'merge.blocked', workItem: handoff.workItem, code, reason })
        return out('blocked', mr, target, { reason, code, ...(reviewRef ? { reviewRef } : {}) })
      }

      const repoCfg = o.repos[mr.repo]
      if (!repoCfg) return blocked('REPO_NOT_CONFIGURED', `本机没有配置仓库 ${mr.repo} 的测试分支`)
      const target = repoCfg.testBranch
      if (isProtected(target) || !isSafeBranchName(target)) return blocked('PROTECTED_BRANCH', `配置的测试分支 ${target} 是正式分支或不合法，拒绝合并`, target)
      if (handoff.testBranch && handoff.testBranch !== target) return blocked('BRANCH_MISMATCH', `交接里的测试分支 ${handoff.testBranch} 和本机配置的 ${target} 不一致`, target)
      if (!isSafeBranchName(mr.sourceBranch)) return blocked('BAD_SOURCE_BRANCH', `源分支名不合法：${oneLine(mr.sourceBranch, 60)}`, target)
      if (isProtected(mr.sourceBranch)) return blocked('PROTECTED_BRANCH', `源分支 ${mr.sourceBranch} 是正式分支，不从它合并`, target)

      const stale = staleRef(handoff, 'mr', mrL.version)
      if (stale) return blocked('STALE_HANDOFF', `这份交接已过时：${stale}`, target)

      const rv = await loadLatest(client, handoff, 'review', ReviewContentSchema)
      if (!rv.ok) return blocked('NO_REVIEW', `找不到可用的审核结论：${rv.why}`, target)
      const reviewRef = `${handoff.workItem}/review@v${rv.version}`
      if (!sameSha(rv.data.sha, mr.sha)) return blocked('STALE_SHA', `审核结论针对旧提交 ${rv.data.sha.slice(0, 12)}，当前提交是 ${mr.sha.slice(0, 12)}，不能拿旧结论合并`, target, reviewRef)
      if (rv.data.verdict !== 'pass') return blocked('REVIEW_NOT_PASS', `审核结论是 ${rv.data.verdict}，不是 pass`, target, reviewRef)

      const head = await o.host.branchHead(mr.repo, mr.sourceBranch)
      if (!head) return blocked('SOURCE_BRANCH_MISSING', `源分支 ${mr.sourceBranch} 在仓库 ${mr.repo} 里不存在`, target, reviewRef)
      if (!sameSha(head, mr.sha)) return blocked('SOURCE_MOVED', `源分支 ${mr.sourceBranch} 的头已经是 ${head.slice(0, 12)}，不是审核过的 ${mr.sha.slice(0, 12)}`, target, reviewRef)

      const r = await o.host.merge({ repo: mr.repo, sourceBranch: mr.sourceBranch, sourceSha: mr.sha, targetBranch: target, message: `Merge ${mr.mr} (${handoff.workItem}) into ${target}`, signal: ctx.signal })
      log({ ev: 'merge.result', workItem: handoff.workItem, kind: r.kind })
      if (r.kind === 'merged') return out('merged', mr, target, { reason: r.note ?? `已合并到 ${target}`, mergedSha: r.mergedSha, reviewRef })
      if (r.kind === 'conflict') return out('conflict', mr, target, { reason: r.detail, code: 'CONFLICT', reviewRef })
      return blocked('HOST_REFUSED', r.reason, target, reviewRef)
    },

    async failureArtifact(ctx, reason) {
      // 读得到 mr 才能交合格的产物（要 mr 编号和 sha）；读不到就交不了
      const mrL = await loadLatest(ctx.client, ctx.handoff, 'mr', MrContentSchema).catch(() => undefined)
      if (!mrL?.ok) return undefined
      return out('blocked', mrL.data, o.repos[mrL.data.repo]?.testBranch ?? '', { reason: `合并 bot 出错：${reason}`, code: 'BOT_ERROR' })
    }
  }
}
