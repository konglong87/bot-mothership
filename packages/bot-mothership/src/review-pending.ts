import { shaMatches } from './collab/artifacts.ts'
import type { Collab } from './collab/collab.ts'
import { ReviewContentSchema, formatRef } from './collab/types.ts'
import type { Manifest } from './collab/types.ts'

/**
 * 审核闸门用的只读发现接口（契约 7.15-12）：哪些工作项「当前提交有审核交接、还没有 review 结论」。
 * 口径：当前（未作废）mr 的提交上有一个 step = review 的交接（routed / in_progress / done 都算，cancelled 不算），并且这个提交还没有 review 产物。
 * 只读、不含正文、最多 100 条；opinionRef 是最新的 doc（审核员意见）的引用，可能没有。闸门拿到后仍按自己的规则核对，所以这里只是「发现」，不改信任边界。
 */
export interface ReviewPendingItem {
  workItem: string
  project: string
  repo: string
  mrRef: string
  sourceSha: string
  handoffId: string
  opinionRef: string | null
}

const MAX_ITEMS = 100

export async function reviewPending(collab: Collab): Promise<ReviewPendingItem[]> {
  const out = new Map<string, ReviewPendingItem>()
  const handoffs = (await collab.handoffs.list({})).filter(h => h.relay?.step === 'review' && h.state !== 'cancelled')
  for (const h of handoffs.sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    if (out.has(h.workItem)) continue
    const manifests = await collab.store.manifestsOf(h.project, h.workItem)
    const mr = manifests.filter(m => m.type === 'mr' && m.ref && m.status !== 'superseded').sort((a, b) => b.version - a.version)[0]
    if (!mr?.ref || !shaMatches(h.relay!.sha, mr.ref.sourceSha)) continue
    if (await hasReview(collab, manifests, mr.ref.sourceSha)) continue
    const doc = manifests.filter(m => m.type === 'doc').sort((a, b) => b.version - a.version)[0]
    out.set(h.workItem, { workItem: h.workItem, project: h.project, repo: mr.ref.repo, mrRef: formatRef(mr.workItem, 'mr', mr.version), sourceSha: mr.ref.sourceSha, handoffId: h.id, opinionRef: doc ? formatRef(doc.workItem, 'doc', doc.version) : null })
    if (out.size >= MAX_ITEMS) break
  }
  return [...out.values()]
}

/** 这个提交上已经有 review 产物（没作废的；ref 里的提交，没有 ref 就看内容里的 sourceSha）。 */
async function hasReview(collab: Collab, manifests: readonly Manifest[], sha: string): Promise<boolean> {
  for (const m of manifests.filter(x => x.type === 'review' && x.status !== 'superseded')) {
    if (m.ref?.sourceSha) {
      if (shaMatches(m.ref.sourceSha, sha)) return true
      continue
    }
    try {
      const parsed = ReviewContentSchema.safeParse(JSON.parse(await collab.store.content(m)))
      if (parsed.success && shaMatches(parsed.data.sourceSha, sha)) return true
    } catch {
      // 读不出来就当没有
    }
  }
  return false
}
