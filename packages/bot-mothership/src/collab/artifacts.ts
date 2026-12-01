import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AuditLog } from './audit.ts'
import { readJson, withLock, writeFileAtomic } from './fs-util.ts'
import {
  ARTIFACT_TYPES,
  ArtifactTypeSchema,
  CollabError,
  ManifestSchema,
  MergeContentSchema,
  MrRefSchema,
  ReviewContentSchema,
  SAFE_ID,
  formatRef,
  parseRef
} from './types.ts'
import type { ArtifactFormat, ArtifactStatus, ArtifactType, Ctx, Manifest, MrRef } from './types.ts'

const MAX_CONTENT_BYTES = 1024 * 1024

export interface PutInput {
  project: string
  workItem: string
  type: ArtifactType
  content: string
  format?: ArtifactFormat
  round?: number
  parentVersion?: number
  ref?: MrRef
}

export interface ListFilter {
  project?: string
  workItem?: string
  type?: ArtifactType
  status?: ArtifactStatus
  round?: number
}

export type Selector = { version: number } | { latest: true } | { latestConfirmed: true }

const defaultFormat = (type: ArtifactType): ArtifactFormat => (type === 'review' || type === 'merge' ? 'json' : 'md')

/** 校验内容：review / merge 必须是符合格式的 JSON；mr 必须带 ref；json 格式必须能解析。 */
function validateContent(type: ArtifactType, format: ArtifactFormat, content: string, ref: MrRef | undefined): void {
  if (Buffer.byteLength(content, 'utf8') > MAX_CONTENT_BYTES) throw new CollabError('CONTENT_TOO_LARGE', '内容超过 1 MB')
  if (content.trim() === '') throw new CollabError('EMPTY_CONTENT', '内容不能为空')
  if ((type === 'review' || type === 'merge') && format !== 'json') throw new CollabError('BAD_CONTENT', `${type} 的内容必须是 JSON`)
  if (type === 'mr' && !ref) throw new CollabError('BAD_CONTENT', 'mr 产物必须带 ref：{repo, mrId, sourceSha}')
  if (type !== 'mr' && type !== 'review' && ref) throw new CollabError('BAD_CONTENT', '只有 mr 和 review 产物可以带 ref')
  if (format === 'json') {
    let parsed: unknown
    try {
      parsed = JSON.parse(content)
    } catch {
      throw new CollabError('BAD_CONTENT', '内容不是合法 JSON')
    }
    const schema = type === 'review' ? ReviewContentSchema : type === 'merge' ? MergeContentSchema : undefined
    const result = schema?.safeParse(parsed)
    if (result && !result.success) throw new CollabError('BAD_CONTENT', `${type} 内容格式不对：${result.error.message}`)
    // review 带 ref 时，ref 必须和内容里的 MR、sourceSha 一致（ref 是给人和别的 bot 快速看的，不能和正文说两样的话）
    if (type === 'review' && ref && result?.success) {
      const review = result.data as { mr: string; sourceSha: string }
      const norm = (mr: string) => mr.trim().replace(/^!/, '')
      if (norm(ref.mrId) !== norm(review.mr) || ref.sourceSha.toLowerCase() !== review.sourceSha.toLowerCase()) {
        throw new CollabError('BAD_CONTENT', 'review 的 ref（mrId、sourceSha）和内容里的 mr、sourceSha 不一致')
      }
    }
  }
}

export class ArtifactStore {
  readonly root: string
  private readonly audit: AuditLog
  private readonly now: () => Date
  private readonly serviceWriters: Partial<Record<ArtifactType, readonly string[]>>

  constructor(root: string, audit: AuditLog, now: () => Date = () => new Date(), serviceWriters: Partial<Record<ArtifactType, readonly string[]>> = {}) {
    this.root = root
    this.audit = audit
    this.now = now
    this.serviceWriters = serviceWriters
  }

  workItemDir(project: string, workItem: string): string {
    return join(this.root, project, workItem)
  }

  /** 工作项编号在所有项目里唯一；找不到返回 undefined，重名则报错。 */
  async findProject(workItem: string, hint?: string): Promise<string | undefined> {
    if (!SAFE_ID.test(workItem)) throw new CollabError('BAD_ID', `工作项编号不合法：${workItem}`)
    if (hint) return (await exists(this.workItemDir(hint, workItem))) ? hint : undefined
    let projects: string[]
    try {
      projects = (await readdir(this.root, { withFileTypes: true })).filter(e => e.isDirectory() && SAFE_ID.test(e.name)).map(e => e.name)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    const hits: string[] = []
    for (const project of projects) if (await exists(this.workItemDir(project, workItem))) hits.push(project)
    if (hits.length > 1) throw new CollabError('AMBIGUOUS_WORK_ITEM', `工作项 ${workItem} 同时出现在多个项目：${hits.join('、')}，请指定 project`)
    return hits[0]
  }

  async requireProject(workItem: string, hint?: string): Promise<string> {
    const project = await this.findProject(workItem, hint)
    if (!project) throw new CollabError('WORK_ITEM_NOT_FOUND', `找不到工作项：${workItem}`)
    return project
  }

  /** 一个工作项下所有版本的 manifest，按 版本号 升序。 */
  async manifestsOf(project: string, workItem: string): Promise<Manifest[]> {
    const dir = this.workItemDir(project, workItem)
    const out: Manifest[] = []
    for (const round of await subdirs(dir, /^round-[1-9][0-9]*$/)) {
      for (const type of await subdirs(join(dir, round), new RegExp(`^(${ARTIFACT_TYPES.join('|')})$`))) {
        for (const v of await subdirs(join(dir, round, type), /^v[1-9][0-9]*$/)) {
          const manifest = await readJson<unknown>(join(dir, round, type, v, 'manifest.json'))
          if (manifest) out.push(ManifestSchema.parse(manifest))
        }
      }
    }
    return out.sort((a, b) => a.version - b.version || a.id.localeCompare(b.id))
  }

  /** 当前最大轮次（没有产物时为 1）。 */
  async currentRound(project: string, workItem: string): Promise<number> {
    const all = await this.manifestsOf(project, workItem)
    return all.reduce((max, m) => Math.max(max, m.round), 1)
  }

  async put(ctx: Ctx, input: PutInput): Promise<Manifest> {
    const type = ArtifactTypeSchema.parse(input.type)
    await this.checkWriter(ctx, type, input)
    if (!SAFE_ID.test(input.project)) throw new CollabError('BAD_ID', `项目名不合法：${input.project}`)
    if (!SAFE_ID.test(input.workItem)) throw new CollabError('BAD_ID', `工作项编号不合法：${input.workItem}`)
    const format = input.format ?? defaultFormat(type)
    const ref = input.ref ? MrRefSchema.parse(input.ref) : undefined
    validateContent(type, format, input.content, ref)

    const existing = await this.findProject(input.workItem)
    if (existing && existing !== input.project) {
      throw new CollabError('PROJECT_MISMATCH', `工作项 ${input.workItem} 已属于项目 ${existing}，不能写进 ${input.project}`)
    }
    const dir = this.workItemDir(input.project, input.workItem)
    await mkdir(dir, { recursive: true })

    const manifest = await withLock(join(dir, '.lock'), async () => {
      const all = await this.manifestsOf(input.project, input.workItem)
      const sameType = all.filter(m => m.type === type)
      const version = sameType.reduce((max, m) => Math.max(max, m.version), 0) + 1
      const round = input.round ?? all.reduce((max, m) => Math.max(max, m.round), 1)
      if (!Number.isInteger(round) || round < 1) throw new CollabError('BAD_ROUND', 'round 必须是正整数')
      if (input.parentVersion !== undefined && !sameType.some(m => m.version === input.parentVersion)) {
        throw new CollabError('BAD_PARENT', `parentVersion v${input.parentVersion} 不存在`)
      }
      const parentVersion = input.parentVersion ?? (version > 1 ? version - 1 : undefined)
      const vDir = join(dir, `round-${round}`, type, `v${version}`)
      await mkdir(vDir, { recursive: true })
      const m: Manifest = {
        id: `${input.workItem}/${type}`,
        project: input.project,
        workItem: input.workItem,
        type,
        version,
        round,
        status: 'draft',
        format,
        author: ctx.actor,
        createdAt: this.now().toISOString(),
        sha256: createHash('sha256').update(input.content, 'utf8').digest('hex'),
        ...(parentVersion ? { parentVersion } : {}),
        ...(ref ? { ref } : {})
      }
      await writeFile(join(vDir, `content.${format}`), input.content, { encoding: 'utf8', flag: 'wx' })
      await writeFileAtomic(join(vDir, 'manifest.json'), `${JSON.stringify(m, null, 2)}\n`)
      return m
    })
    await this.audit.append('artifact.put', ctx, { ref: formatRef(manifest.workItem, manifest.type, manifest.version), project: manifest.project, round: manifest.round, sha256: manifest.sha256 })
    return manifest
  }

  /** 配置里列为「只能由服务身份写」的类型：不是名单里的服务一律拒绝并记审计（包括 bot 和人）。 */
  private async checkWriter(ctx: Ctx, type: ArtifactType, input: PutInput): Promise<void> {
    const allowed = this.serviceWriters[type]
    if (!allowed) return
    if (ctx.actor.kind === 'service' && allowed.includes(ctx.actor.id)) return
    await this.audit.append('artifact.put.denied', ctx, { type, workItem: input.workItem, project: input.project, allowedServices: allowed, reason: 'service_only' })
    throw new CollabError('SERVICE_ONLY', `${type} 产物只能由服务身份（${allowed.join('、') || '无'}）写入，${ctx.actor.kind}:${ctx.actor.id} 不行`)
  }

  async find(workItem: string, type: ArtifactType, selector: Selector, project?: string): Promise<Manifest> {
    const proj = await this.requireProject(workItem, project)
    const sameType = (await this.manifestsOf(proj, workItem)).filter(m => m.type === type)
    let hit: Manifest | undefined
    if ('version' in selector) hit = sameType.find(m => m.version === selector.version)
    else if ('latestConfirmed' in selector) hit = sameType.filter(m => m.status === 'confirmed').at(-1)
    else hit = sameType.at(-1)
    if (!hit) {
      const what = 'version' in selector ? `v${selector.version}` : 'latestConfirmed' in selector ? '最新已确认版本' : '最新版本'
      throw new CollabError('ARTIFACT_NOT_FOUND', `找不到产物：${workItem}/${type} 的${what}`)
    }
    return hit
  }

  async findByRef(refText: string): Promise<Manifest> {
    const ref = parseRef(refText)
    return this.find(ref.workItem, ref.type, { version: ref.version })
  }

  async content(m: Manifest): Promise<string> {
    const path = join(this.workItemDir(m.project, m.workItem), `round-${m.round}`, m.type, `v${m.version}`, `content.${m.format}`)
    return readFile(path, 'utf8')
  }

  async list(filter: ListFilter = {}): Promise<Manifest[]> {
    const items: Array<{ project: string; workItem: string }> = []
    if (filter.workItem) {
      const project = await this.findProject(filter.workItem, filter.project)
      if (project) items.push({ project, workItem: filter.workItem })
    } else {
      const projects = filter.project ? [filter.project] : await subdirs(this.root, SAFE_ID)
      for (const project of projects) for (const workItem of await subdirs(join(this.root, project), SAFE_ID)) items.push({ project, workItem })
    }
    const out: Manifest[] = []
    for (const { project, workItem } of items) {
      for (const m of await this.manifestsOf(project, workItem)) {
        if (filter.type && m.type !== filter.type) continue
        if (filter.status && m.status !== filter.status) continue
        if (filter.round && m.round !== filter.round) continue
        out.push(m)
      }
    }
    return out
  }

  /**
   * 确认。只有 person 能做。新版本确认后，同类型下旧的已确认版本变成 superseded。
   * 已经有更新的已确认版本时，不能回头确认旧版本。
   */
  async confirm(ctx: Ctx, refText: string): Promise<Manifest> {
    const ref = parseRef(refText)
    if (ctx.actor.kind !== 'person') {
      await this.audit.append('artifact.confirm.denied', ctx, { ref: refText, reason: '只有人能确认产物' })
      throw new CollabError('CONFIRM_DENIED', `只有人能确认产物，${ctx.actor.kind}:${ctx.actor.id} 不行`)
    }
    const project = await this.requireProject(ref.workItem)
    const dir = this.workItemDir(project, ref.workItem)
    const superseded: Manifest[] = []
    const confirmed = await withLock(join(dir, '.lock'), async () => {
      const sameType = (await this.manifestsOf(project, ref.workItem)).filter(m => m.type === ref.type)
      const target = sameType.find(m => m.version === ref.version)
      if (!target) throw new CollabError('ARTIFACT_NOT_FOUND', `找不到产物：${refText}`)
      if (target.status !== 'draft') throw new CollabError('NOT_DRAFT', `${refText} 当前是 ${target.status}，只有草稿能确认`)
      const newer = sameType.find(m => m.status === 'confirmed' && m.version > target.version)
      if (newer) throw new CollabError('NEWER_CONFIRMED', `已有更新的已确认版本 v${newer.version}，不能确认旧版本 v${target.version}`)
      for (const old of sameType.filter(m => m.status === 'confirmed')) {
        const next: Manifest = { ...old, status: 'superseded', supersededBy: target.version }
        await this.writeManifest(next)
        superseded.push(next)
      }
      const next: Manifest = { ...target, status: 'confirmed', confirmedBy: ctx.actor.id, confirmedAt: this.now().toISOString() }
      await this.writeManifest(next)
      return next
    })
    await this.audit.append('artifact.confirm', ctx, { ref: refText, project, confirmedBy: confirmed.confirmedBy })
    for (const old of superseded) {
      await this.audit.append('artifact.supersede', ctx, { ref: formatRef(old.workItem, old.type, old.version), supersededBy: formatRef(old.workItem, old.type, confirmed.version) })
    }
    return confirmed
  }

  private async writeManifest(m: Manifest): Promise<void> {
    const path = join(this.workItemDir(m.project, m.workItem), `round-${m.round}`, m.type, `v${m.version}`, 'manifest.json')
    await writeFileAtomic(path, `${JSON.stringify(m, null, 2)}\n`)
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function subdirs(dir: string, pattern: RegExp): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter(e => e.isDirectory() && pattern.test(e.name)).map(e => e.name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}
