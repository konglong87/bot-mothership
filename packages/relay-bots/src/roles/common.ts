import type { z } from 'zod'
import type { ServiceClient } from '../client.ts'
import { parseRef } from '../types.ts'
import type { Handoff } from '../types.ts'

export type Loaded<T> = { ok: true; data: T; version: number } | { ok: false; why: string }

/** 读某类产物的最新版并按格式校验。读不到 / 格式不对都返回原因，由各角色决定怎么交代。 */
export async function loadLatest<S extends z.ZodType>(client: ServiceClient, handoff: Handoff, type: string, schema: S): Promise<Loaded<z.output<S>>> {
  const r = await client.getArtifact(handoff.workItem, type, { latest: true }, handoff.project)
  if (!r) return { ok: false, why: `工作项 ${handoff.workItem} 还没有 ${type} 产物` }
  if (typeof r.content !== 'object' || r.content === null) return { ok: false, why: `${type} 产物不是 JSON` }
  const p = schema.safeParse(r.content)
  if (!p.success) return { ok: false, why: `${type} 产物格式不对：${p.error.issues.slice(0, 2).map(i => `${i.path.join('.') || '(根)'} ${i.message}`).join('；')}` }
  return { ok: true, data: p.data, version: r.version }
}

/** 交接里引用了某类产物的某个版本、但已经有更新的版本 = 这份交接是旧的。 */
export function staleRef(handoff: Handoff, type: string, latestVersion: number): string | undefined {
  for (const raw of handoff.artifactRefs) {
    const r = parseRef(raw)
    if (r && r.type === type && r.version < latestVersion) return `交接引用的是 ${raw}，但已有 ${type}@v${latestVersion}`
  }
  return undefined
}
