import { ArtifactStore } from './artifacts.ts'
import type { ListFilter, Selector } from './artifacts.ts'
import { AuditLog } from './audit.ts'
import type { CollabConfig } from './config.ts'
import { HandoffService } from './handoffs.ts'
import { CollabError, formatRef } from './types.ts'
import type { ArtifactType, Ctx, Manifest } from './types.ts'

export interface Collab {
  config: CollabConfig
  audit: AuditLog
  store: ArtifactStore
  handoffs: HandoffService
  now: () => Date
}

export function createCollab(config: CollabConfig, now: () => Date = () => new Date()): Collab {
  const audit = new AuditLog(config.auditPath, now)
  const store = new ArtifactStore(config.root, audit, now, config.serviceWriters, config.artifacts?.linkAllowlist ?? [])
  return { config, audit, store, handoffs: new HandoffService(store, audit, config, now), now }
}

/**
 * 读权限：人都能读；已确认（含后来被取代）的所有人能读；
 * 草稿只有作者本人、以及被交接授权的 bot（产物引用出现在派给它的交接里）能读。
 */
export async function canRead(c: Collab, ctx: Ctx, m: Manifest): Promise<boolean> {
  if (ctx.actor.kind !== 'bot') return true // 人和服务身份（服务是受信的基础设施）都能读
  if (m.status !== 'draft') return true
  if (m.author.kind === ctx.actor.kind && m.author.id === ctx.actor.id) return true
  const granted = await c.handoffs.grantedRefs(m.project, m.workItem, ctx.actor.id)
  return granted.has(formatRef(m.workItem, m.type, m.version))
}

export async function readArtifact(
  c: Collab,
  ctx: Ctx,
  workItem: string,
  type: ArtifactType,
  selector: Selector,
  project?: string
): Promise<{ manifest: Manifest; content: string }> {
  const manifest = await c.store.find(workItem, type, selector, project)
  if (!(await canRead(c, ctx, manifest))) {
    throw new CollabError('NOT_VISIBLE', `${formatRef(workItem, type, manifest.version)} 是未确认的草稿，只有作者或被交接授权的 bot 能读`)
  }
  return { manifest, content: await c.store.content(manifest) }
}

export async function listArtifacts(c: Collab, ctx: Ctx, filter: ListFilter): Promise<Manifest[]> {
  const all = await c.store.list(filter)
  const out: Manifest[] = []
  for (const m of all) if (await canRead(c, ctx, m)) out.push(m)
  return out
}
