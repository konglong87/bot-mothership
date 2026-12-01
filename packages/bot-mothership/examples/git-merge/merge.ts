import { z } from 'zod'
import type { Collab } from '../../src/collab/collab.ts'
import { runGates } from '../../src/collab/gates.ts'
import type { Gate } from '../../src/collab/gates.ts'
import { sameMr } from '../../src/collab/router.ts'
import { CollabError, ReviewContentSchema, SAFE_ID, formatRef, tryParseRef } from '../../src/collab/types.ts'
import type { Actor, Ctx, MergeContent, Manifest, ReviewContent } from '../../src/collab/types.ts'
import { git } from './git.ts'

/** 合并命令自己的设置，放在协作层配置文件的同一个 JSON 里（核心的配置模式会原样保留不认识的键）。 */
export const MergeSettingsSchema = z.object({
  /** 合并人名单。 */
  mergers: z.array(z.string().regex(SAFE_ID)).default([]),
  /** 试点用的本地测试 git 仓库。 */
  repoPath: z.string().optional(),
  /** 合并进哪个分支。 */
  targetBranch: z.string().default('main'),
  /** MR 的源分支 = mrBranchPrefix + mrId。 */
  mrBranchPrefix: z.string().default('mr/')
})
export type MergeSettings = z.infer<typeof MergeSettingsSchema>

export const mergeSettings = (config: object): MergeSettings => MergeSettingsSchema.parse(config)

export interface MergeRequest {
  workItem: string
  /** MR 引用：可以是 mr 产物引用（REQ-P001/mr@v1），也可以直接是 MR 编号（试点里 = 本地仓库里的分支 mr/<编号>）。 */
  mrRef: string
  by: string
}

export interface MergeDeps {
  /** 二次确认：把要输入的原文和摘要给人看，返回人输入的内容。 */
  confirm: (prompt: { expected: string; summary: string }) => Promise<string>
}

export interface MergeResult {
  ok: boolean
  outcome: 'merged' | 'rejected'
  code?: string
  reason: string
  mrId: string
  artifactRef?: string
  mergedSha?: string
}

export const confirmPhrase = (mrId: string) => `确认合并 ${mrId}`

/** 检查链在各步之间传递的东西。 */
interface Check {
  workItem: string
  by: string
  mrId: string
  branch: string
  project: string
  settings: MergeSettings
  owners: Record<string, string>
  c: Collab
  review?: ReviewContent
  reviewRef?: string
  head?: string
}

type MergeGate = Gate<Check, Partial<MergeContent>>

/** ① 谁在下命令 */
const authorized: MergeGate = ({ by, workItem, settings, owners }) =>
  settings.mergers.includes(by) || owners[workItem] === by ? undefined : { code: 'NOT_AUTHORIZED', reason: `${by} 不在合并人名单里，也不是工作项 ${workItem} 的负责人` }

/** ② review 产物：取这个 MR 最新的一版，结论必须是 pass */
const reviewPassed: MergeGate = async x => {
  const reviews: Array<{ manifest: Manifest; content: ReviewContent }> = []
  for (const m of await x.c.store.list({ project: x.project, workItem: x.workItem, type: 'review' })) {
    const content = ReviewContentSchema.parse(JSON.parse(await x.c.store.content(m)))
    if (sameMr(content.mr, x.mrId)) reviews.push({ manifest: m, content })
  }
  const latest = reviews.sort((a, b) => a.manifest.version - b.manifest.version).at(-1)
  if (!latest) return { code: 'NO_REVIEW', reason: `MR ${x.mrId} 还没有审核产物` }
  x.reviewRef = formatRef(latest.manifest.workItem, 'review', latest.manifest.version)
  x.review = latest.content
  if (x.review.verdict !== 'pass') return { code: 'VERDICT_NOT_PASS', reason: `最新审核 ${x.reviewRef} 的结论是 ${x.review.verdict}，不是 pass`, extra: { reviewRef: x.reviewRef } }
  return undefined
}

/** ② 审核针对的提交必须就是 MR 分支现在的提交 */
const shaMatches: MergeGate = async x => {
  const { repoPath } = x.settings
  if (!repoPath) return { code: 'REPO_NOT_CONFIGURED', reason: '没有配置试点用的本地仓库路径（repoPath）', extra: { reviewRef: x.reviewRef! } }
  const head = await git(repoPath, ['rev-parse', '--verify', `refs/heads/${x.branch}^{commit}`])
  if (!head.ok) return { code: 'MR_NOT_FOUND', reason: `仓库里没有 MR 分支 ${x.branch}`, extra: { reviewRef: x.reviewRef! } }
  x.head = head.stdout
  if (head.stdout.toLowerCase() !== x.review!.sourceSha.toLowerCase()) {
    return { code: 'SHA_MISMATCH', reason: `审核针对的提交是 ${short(x.review!.sourceSha)}，MR 当前是 ${short(head.stdout)}，审核已过期，需要重新审核`, extra: { reviewRef: x.reviewRef!, sourceSha: head.stdout } }
  }
  return undefined
}

/** ③ 没有未处理的 must（最新审核里还留着 must 就算未处理；处理的办法是改完重新审核） */
const noMust: MergeGate = x => {
  const musts = x.review!.findings.filter(f => f.level === 'must')
  return musts.length > 0 ? { code: 'UNRESOLVED_MUST', reason: `最新审核 ${x.reviewRef} 里还有 ${musts.length} 条必须改的意见`, extra: { reviewRef: x.reviewRef!, sourceSha: x.head! } } : undefined
}

/** 仓库状态：干净、目标分支在 */
const repoReady: MergeGate = async x => {
  const repo = x.settings.repoPath!
  const extra = { reviewRef: x.reviewRef!, sourceSha: x.head! }
  const dirty = await git(repo, ['status', '--porcelain'])
  if (!dirty.ok || dirty.stdout) return { code: 'REPO_DIRTY', reason: '本地仓库有未提交的改动，先清理再合并', extra }
  if (!(await git(repo, ['rev-parse', '--verify', `refs/heads/${x.settings.targetBranch}`])).ok) return { code: 'TARGET_NOT_FOUND', reason: `仓库里没有目标分支 ${x.settings.targetBranch}`, extra }
  return undefined
}

export const MERGE_GATES: readonly MergeGate[] = [authorized, reviewPassed, shaMatches, noMust, repoReady]

/**
 * 合并命令，全部是确定的代码，不经过模型。
 * 检查顺序：① 人 ② review 产物（通过 + SHA 对得上）③ 没有 must；全过了才二次确认，再合并。
 * 成功或拒绝都写审计，并产出一个 merge 产物（成功：已确认；拒绝：草稿，只是记录）。
 */
export async function mergeCommand(c: Collab, req: MergeRequest, deps: MergeDeps): Promise<MergeResult> {
  if (!SAFE_ID.test(req.by)) throw new CollabError('BAD_ID', `操作人不合法：${req.by}`)
  const actor: Actor = { kind: 'person', id: req.by }
  const ctx: Ctx = { actor }
  const settings = mergeSettings(c.config)
  const target = settings.targetBranch

  // --- 先把 mrRef 还原成 MR 编号 ---
  let mrId = req.mrRef.trim().replace(/^!/, '')
  const parsed = tryParseRef(req.mrRef)
  const project = await c.store.findProject(req.workItem)
  let mrManifest: Manifest | undefined
  if (parsed) {
    try {
      mrManifest = parsed.type === 'mr' && parsed.workItem === req.workItem ? await c.store.findByRef(req.mrRef) : undefined
    } catch {
      mrManifest = undefined
    }
    if (!mrManifest?.ref) {
      return reject('MR_NOT_FOUND', `找不到 mr 产物：${req.mrRef}`)
    }
    mrId = mrManifest.ref.mrId.replace(/^!/, '')
  }

  const branch = `${settings.mrBranchPrefix}${mrId}`

  async function reject(code: string, reason: string, extra: Partial<MergeContent> = {}): Promise<MergeResult> {
    const content: MergeContent = { outcome: 'rejected', code, reason, mr: mrId, by: req.by, targetBranch: target, ...extra }
    const artifactRef = await record(content, false)
    await c.audit.append('merge.rejected', ctx, { workItem: req.workItem, mr: mrId, code, reason, ...(artifactRef ? { artifact: artifactRef } : {}) })
    return { ok: false, outcome: 'rejected', code, reason, mrId, ...(artifactRef ? { artifactRef } : {}) }
  }

  async function record(content: MergeContent, confirmed: boolean): Promise<string | undefined> {
    if (!project) return undefined // 工作项根本不存在，没处放产物，只留审计
    const m = await c.store.put(ctx, { project, workItem: req.workItem, type: 'merge', content: JSON.stringify(content, null, 2) })
    const ref = formatRef(m.workItem, m.type, m.version)
    if (confirmed) await c.store.confirm(ctx, ref)
    return ref
  }

  if (!project) return reject('WORK_ITEM_NOT_FOUND', `找不到工作项：${req.workItem}`)

  const check: Check = { workItem: req.workItem, by: req.by, mrId, branch, project, settings, owners: c.config.owners, c }
  const failed = await runGates(MERGE_GATES, check)
  if (failed) return reject(failed.code, failed.reason, failed.extra)
  const repo = settings.repoPath!
  const review = check.review!
  const reviewRef = check.reviewRef!
  const headSha = check.head!

  // 二次确认
  const stat = await git(repo, ['diff', '--shortstat', `${target}...${branch}`])
  const summary = [`MR ${mrId}（工作项 ${req.workItem}）`, `审核 ${reviewRef}：pass，针对 ${short(review.sourceSha)}`, `合并 ${branch} → ${target}${stat.stdout ? `；${stat.stdout}` : ''}`].join('\n')
  const expected = confirmPhrase(mrId)
  const typed = await deps.confirm({ expected, summary })
  if (typed.trim() !== expected) return reject('CONFIRM_MISMATCH', `二次确认没有通过（需要输入「${expected}」）`, { reviewRef, sourceSha: headSha })

  // 等待确认期间 MR 可能又有了新提交：合并前再核对一次
  const again = await git(repo, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`])
  if (!again.ok || again.stdout.toLowerCase() !== review.sourceSha.toLowerCase()) {
    return reject('SHA_MISMATCH', `确认期间 MR 有了新提交（${short(again.stdout)}），审核已过期，没有合并`, { reviewRef, sourceSha: again.stdout })
  }

  const who = { GIT_AUTHOR_NAME: req.by, GIT_AUTHOR_EMAIL: `${req.by}@bot-team-pilot.local`, GIT_COMMITTER_NAME: req.by, GIT_COMMITTER_EMAIL: `${req.by}@bot-team-pilot.local` }
  const checkout = await git(repo, ['checkout', target], who)
  if (!checkout.ok) return reject('MERGE_FAILED', `切到 ${target} 失败：${checkout.stderr}`, { reviewRef, sourceSha: headSha })
  const merged = await git(repo, ['merge', '--no-ff', '-m', `Merge MR ${mrId} (${req.workItem}), confirmed by ${req.by}`, review.sourceSha], who)
  if (!merged.ok) {
    await git(repo, ['merge', '--abort'], who)
    return reject('MERGE_CONFLICT', `合并失败（已回滚）：${merged.stderr || merged.stdout}`, { reviewRef, sourceSha: headSha })
  }
  const mergedSha = (await git(repo, ['rev-parse', 'HEAD'])).stdout

  const content: MergeContent = { outcome: 'merged', reason: '已合并', mr: mrId, by: req.by, targetBranch: target, sourceSha: headSha, mergedSha, reviewRef }
  const artifactRef = await record(content, true)
  await c.audit.append('merge.merged', ctx, { workItem: req.workItem, mr: mrId, reviewRef, sourceSha: headSha, mergedSha, targetBranch: target, ...(artifactRef ? { artifact: artifactRef } : {}) })
  return { ok: true, outcome: 'merged', reason: '已合并', mrId, ...(artifactRef ? { artifactRef } : {}), mergedSha }
}

function short(sha: string): string {
  return sha.slice(0, 8)
}
