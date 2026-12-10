import { EnvBusyError, withEnvLock } from '../adapters/env-lock.ts'
import type { Pipeline } from '../adapters/pipeline.ts'
import { probeVersion } from '../adapters/version-probe.ts'
import type { HandoffContext, RoleHandler } from '../framework.ts'
import { MergeContentSchema, MrContentSchema, oneLine, sameSha } from '../types.ts'
import type { ArtifactOut } from '../types.ts'
import { loadLatest, staleRef } from './common.ts'

/** 环境名像正式环境的一律不碰：正式环境永远由人，不在 bot 链路里（方案 6.2）。 */
export const looksLikeProd = (env: string): boolean => /^(prod|production|online|live|release|master|main)(\b|[-_.]|$)/i.test(env.trim()) || /(^|[-_.])(prod|production)([-_.]|$)/i.test(env.trim())

export interface DeployRoleOptions {
  pipeline: Pipeline
  /** 仓库名 → 测试环境名。 */
  repos: Record<string, { env: string }>
  /** 锁文件目录（同一环境同一时刻只跑一个）。 */
  lockDir: string
  /** 等环境锁的最长时间（默认 10 分钟）。 */
  lockWaitMs?: number
  /**
   * 部署后核对：流水线成功后，反复 GET 这个地址（返回 `{"sha"|"commit"|"version": …}`），直到等于这次的合并提交；
   * `waitMs` 内一直对不上 → 交 failed / infra（部署的不是这个提交：流水线部署了分支头，而分支头在合并后又动了；或服务没重启成功）。
   */
  verify?: Record<string, { url: string; waitMs?: number; pollMs?: number }>
  /** 交付卡：按仓库的核对设置（优先于按环境的 verify）。 */
  verifyByRepo?: Record<string, { url: string; waitMs?: number; pollMs?: number } | null>
  /** 交付卡：仓库 → 测试分支。合并产物的 targetBranch 和它不一样 = 卡在合并之后改了测试分支，不部署。 */
  testBranches?: Record<string, string>
  fetch?: typeof fetch
}

/** 部署 bot（role `deploy`）：核对合并产物 → 触发流水线 → 等结果 → 交 deploy 产物（ok / failed + failureKind）。 */
export function deployRole(o: DeployRoleOptions): RoleHandler {
  const out = (ctx: HandoffContext, head: { repo: string; sha: string; mr: string }, env: string, version: string, extra: { verdict: 'ok' | 'failed'; pipelineUrl?: string; logUrl?: string; failureKind?: 'build' | 'infra' | 'unknown'; reason?: string }): ArtifactOut => ({
    type: 'deploy',
    ref: { repo: head.repo, mrId: head.mr, sourceSha: head.sha },
    content: {
      verdict: extra.verdict,
      workItem: ctx.handoff.workItem,
      repo: head.repo,
      sha: head.sha,
      env,
      version,
      workItems: [ctx.handoff.workItem],
      ...(extra.pipelineUrl ? { pipelineUrl: extra.pipelineUrl } : {}),
      ...(extra.logUrl ? { logUrl: extra.logUrl } : {}),
      ...(extra.verdict === 'failed' ? { failureKind: extra.failureKind ?? 'unknown' } : {}),
      ...(extra.reason ? { reason: oneLine(extra.reason, 400) } : {})
    }
  })

  return {
    role: 'deploy',

    async handle(ctx) {
      const { handoff, client, log } = ctx
      const mrL = await loadLatest(client, handoff, 'mr', MrContentSchema)
      if (!mrL.ok) throw new Error(mrL.why)
      const mr = mrL.data
      const head = { repo: mr.repo, sha: mr.sha, mr: mr.mr }
      const envName = o.repos[mr.repo]?.env ?? ''
      const fail = (reason: string, kind: 'build' | 'infra' | 'unknown' = 'unknown', extra: { pipelineUrl?: string; logUrl?: string } = {}, version = ''): ArtifactOut => {
        log({ ev: 'deploy.failed', workItem: handoff.workItem, kind, reason })
        return out(ctx, head, envName || '(unknown)', version || '(none)', { verdict: 'failed', failureKind: kind, reason, ...extra })
      }

      if (!envName) return fail(`本机没有配置仓库 ${mr.repo} 的测试环境`)
      if (looksLikeProd(envName)) return fail(`环境 ${envName} 看起来是正式环境，bot 不部署正式环境`)
      if (handoff.env && handoff.env !== envName) return fail(`交接里的环境 ${handoff.env} 和本机配置的 ${envName} 不一致`)

      const mg = await loadLatest(client, handoff, 'merge', MergeContentSchema)
      if (!mg.ok) return fail(`找不到合并产物：${mg.why}`)
      const stale = staleRef(handoff, 'merge', mg.version)
      if (stale) return fail(`这份交接已过时：${stale}`)
      const cardBranch = o.testBranches?.[mr.repo]
      if (cardBranch && mg.data.targetBranch && mg.data.targetBranch !== cardBranch) return fail(`合并进的是 ${mg.data.targetBranch}，但交付卡现在的测试分支是 ${cardBranch}：交付卡在合并之后改了测试分支，请重新走一遍`)
      if (mg.data.outcome !== 'merged' || !mg.data.mergedSha) return fail(`合并产物的结论是 ${mg.data.outcome}，没有可部署的版本`)
      if (!mg.data.sourceSha || !sameSha(mg.data.sourceSha, mr.sha)) return fail(`合并产物针对的提交（${mg.data.sourceSha?.slice(0, 12) ?? '未写'}）不是当前提交 ${mr.sha.slice(0, 12)}`, 'unknown', {}, mg.data.mergedSha)

      const version = mg.data.mergedSha
      // 版本和工作项编号会进部署命令（环境变量、{version} 占位符）：只放行安全字符
      if (!/^[0-9a-f]{7,64}$/i.test(version)) return fail(`合并产物的 mergedSha 不是合法的提交号：${oneLine(version, 40)}`)
      if (!/^[A-Za-z0-9._-]+$/.test(handoff.workItem)) return fail(`工作项编号含不安全字符：${oneLine(handoff.workItem, 40)}`)
      let result
      try {
        result = await withEnvLock(o.lockDir, envName, { waitMs: o.lockWaitMs ?? 10 * 60_000, signal: ctx.signal }, () => o.pipeline.run({ env: envName, repo: mr.repo, version, workItems: [handoff.workItem], signal: ctx.signal, log }))
      } catch (error) {
        if (error instanceof EnvBusyError) return fail(error.message, 'infra', {}, version)
        throw error // 适配器自己出错：交给框架如实报 failed
      }
      const links = { ...(result.pipelineUrl ? { pipelineUrl: result.pipelineUrl } : {}), ...(result.logUrl ? { logUrl: result.logUrl } : {}) }
      if (result.ok) {
        const v = o.verifyByRepo && mr.repo in o.verifyByRepo ? o.verifyByRepo[mr.repo] : o.verify?.[envName] // 交付卡的仓库只看卡（null = 不核对）
        if (v) {
          const deadline = Date.now() + (v.waitMs ?? 120_000)
          let last = await probeVersion(v.url, version, { ...(o.fetch ? { fetch: o.fetch } : {}), signal: ctx.signal })
          while (!last.ok && Date.now() < deadline && !ctx.signal.aborted) {
            await new Promise(r => setTimeout(r, v.pollMs ?? 5000))
            last = await probeVersion(v.url, version, { ...(o.fetch ? { fetch: o.fetch } : {}), signal: ctx.signal })
          }
          if (!last.ok) return fail(`流水线成功了，但部署后核对版本对不上：${last.reason}`, 'infra', links, version)
          log({ ev: 'deploy.verified', workItem: handoff.workItem, sha: last.sha.slice(0, 12) })
        }
        return out(ctx, head, envName, version, { verdict: 'ok', ...links })
      }
      return fail(result.reason, result.failureKind, links, version)
    },

    async failureArtifact(ctx, reason, kind) {
      const mrL = await loadLatest(ctx.client, ctx.handoff, 'mr', MrContentSchema).catch(() => undefined)
      if (!mrL?.ok) return undefined
      const env = o.repos[mrL.data.repo]?.env ?? '(unknown)'
      return out(ctx, { repo: mrL.data.repo, sha: mrL.data.sha, mr: mrL.data.mr }, env, '(none)', { verdict: 'failed', failureKind: kind === 'timeout' ? 'infra' : 'unknown', reason: `部署 bot ${kind === 'timeout' ? '超时' : '出错'}：${reason}` })
    }
  }
}
