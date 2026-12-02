import { ArtifactStore } from './artifacts.ts'
import type { ListFilter, Selector } from './artifacts.ts'
import { AuditLog } from './audit.ts'
import type { CollabConfig } from './config.ts'
import { HandoffService } from './handoffs.ts'
import { CollabError, formatRef } from './types.ts'
import type { ArtifactType, Ctx, Manifest } from './types.ts'

/** 内容副本读权限要问母体的两件事（协作层自己不知道注册表和邮箱）；单机用法（没有母体）不设，见 canReadSnapshot。 */
export interface SnapshotAccess {
  /** bot 的主人（人）；不存在返回 undefined。 */
  ownerOf(botId: string): Promise<string | undefined>
  /** 作者（bot）有没有发过一条带这个文件引用的消息给这个 bot。 */
  sentTo(authorBotId: string, recipientBotId: string, ref: string): Promise<boolean>
}

export interface Collab {
  config: CollabConfig
  /** 母体启动时装上；没有就是单机用法。 */
  access?: SnapshotAccess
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
 * 读权限：人都能读；已确认（含后来被取代）的所有人能读；资料（doc，带链接或内容副本）的 manifest 所有人能读；
 * 草稿只有作者本人、以及被交接授权的 bot（文件引用出现在派给它的交接里）能读。
 */
export async function canRead(c: Collab, ctx: Ctx, m: Manifest): Promise<boolean> {
  if (ctx.actor.kind !== 'bot') return true // 人和服务身份（服务是受信的基础设施）都能读
  if (m.type === 'doc' && (m.link || m.snapshot)) return true // 资料（分享出来的文档）：manifest 大家都能看，内容副本的读取另有规则
  if (m.snapshot) return true // 带内容副本的文件：manifest（标题、摘要、来源链接、内容副本大小）大家都能看，内容副本的读取另有规则（canReadSnapshot）
  if (m.status !== 'draft') return true
  if (m.author.kind === ctx.actor.kind && m.author.id === ctx.actor.id) return true
  const granted = await c.handoffs.grantedRefs(m.project, m.workItem, ctx.actor.id)
  return granted.has(formatRef(m.workItem, m.type, m.version))
}

/**
 * 内容副本的读权限：作者、作者的主人、被交接授权的 bot、作者发过带这个引用的消息给它的 bot。
 * 草稿 / 已确认都一样（内容副本是来源文档的副本，不因为确认就对全队公开）。管理员走后台（要理由，记审计），不在这里。
 * 没有母体的单机用法：人和服务身份都能读；bot 仍然只有作者和被交接授权的。
 */
export async function canReadSnapshot(c: Collab, ctx: Ctx, m: Manifest): Promise<boolean> {
  if (!m.snapshot) return false
  const { actor } = ctx
  if (m.author.kind === actor.kind && m.author.id === actor.id) return true
  const ref = formatRef(m.workItem, m.type, m.version)
  if (actor.kind === 'bot') {
    if ((await c.handoffs.grantedRefs(m.project, m.workItem, actor.id)).has(ref)) return true
    return m.author.kind === 'bot' && c.access ? c.access.sentTo(m.author.id, actor.id, ref) : false
  }
  if (!c.access) return true
  if (actor.kind === 'person') return m.author.kind === 'bot' && (await c.access.ownerOf(m.author.id)) === actor.id
  return false
}

export interface SnapshotView {
  format: 'markdown'
  bytes: number
  sha256: string
  capturedAt: string
  sourceTitle?: string
  /** false = 你没有读内容副本的权限（只能看到标题、摘要、来源链接）。 */
  available: boolean
  content?: string
  note?: string
}

export async function readArtifact(
  c: Collab,
  ctx: Ctx,
  workItem: string,
  type: ArtifactType,
  selector: Selector,
  project?: string
): Promise<{ manifest: Manifest; content: string; snapshot?: SnapshotView }> {
  const manifest = await c.store.find(workItem, type, selector, project)
  if (!(await canRead(c, ctx, manifest))) {
    throw new CollabError('NOT_VISIBLE', `${formatRef(workItem, type, manifest.version)} 是未确认的草稿，只有作者或被交接授权的 bot 能读`)
  }
  const content = await c.store.content(manifest)
  if (!manifest.snapshot) return { manifest, content }
  const meta = { format: manifest.snapshot.format, bytes: manifest.snapshot.bytes, sha256: manifest.snapshot.sha256, capturedAt: manifest.snapshot.capturedAt, ...(manifest.snapshot.sourceTitle ? { sourceTitle: manifest.snapshot.sourceTitle } : {}) }
  if (!(await canReadSnapshot(c, ctx, manifest))) {
    return { manifest, content, snapshot: { ...meta, available: false, note: '内容副本只有作者、作者的主人、被交接或被消息引用到这份文件的 bot 能读；你能看到标题、摘要和来源链接。 / The snapshot body is only readable by the author, the author\'s owner, and bots the artifact was handed off or sent to.' } }
  }
  return { manifest, content, snapshot: { ...meta, available: true, content: (await c.store.snapshotContent(manifest))! } }
}

export async function listArtifacts(c: Collab, ctx: Ctx, filter: ListFilter): Promise<Manifest[]> {
  const all = await c.store.list(filter)
  const out: Manifest[] = []
  for (const m of all) if (await canRead(c, ctx, m)) out.push(m)
  return out
}
