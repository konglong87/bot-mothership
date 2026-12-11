import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AuditLog } from './audit.ts'
import { readJson, withLock, writeFileAtomic } from './fs-util.ts'
import { checkLink } from './links.ts'
import type { ArtifactLink } from './links.ts'
import { TranscriptSchema } from '../vendor/req-gate/index.ts'
import type { TranscriptTurn } from '../vendor/req-gate/index.ts'
import {
  ARTIFACT_TYPES,
  HUMAN_DECIDED_TYPES,
  ArtifactTypeSchema,
  CollabError,
  DeployContentSchema,
  ManifestSchema,
  MergeContentSchema,
  MrRefSchema,
  REF_TYPES,
  ReviewContentSchema,
  SAFE_ID,
  TestContentSchema,
  formatRef,
  parseRef
} from './types.ts'
import type { ArtifactFormat, ArtifactStatus, ArtifactType, Ctx, Manifest, MrRef } from './types.ts'

/** 内联内容（存在母舰的）最大 64 KB：大内容请用链接（link）。 */
export const MAX_CONTENT_BYTES = 64 * 1024
/** 内容副本（link 的 Markdown 内容副本）单独的上限 256 KB；超过请拆成几份分别分享。 */
export const MAX_SNAPSHOT_BYTES = 256 * 1024
export const MAX_SUMMARY_CHARS = 500
const SNAPSHOT_FILE = 'snapshot.md'
const TRANSCRIPT_FILE = 'transcript.json'
/** 对话记录最多 256 KB（和内容副本一样）。 */
export const MAX_TRANSCRIPT_BYTES = 256 * 1024
const MAX_SOURCE_TITLE = 100

/** 内容副本：读得到文档的人在分享时抓下来的 Markdown。必须和 link（来源）一起给。 */
export interface SnapshotInput {
  content: string
  /** 抓取时间（ISO）；不给 = 母舰收到的时间。 */
  capturedAt?: string
  sourceTitle?: string
  format?: 'markdown'
}

export interface PutInput {
  project: string
  workItem: string
  type: ArtifactType
  /** 内联内容（≤ 64 KB）。和 link 二选一。 */
  content?: string
  /** 链接：内容在别处，母舰只记 url 和登记时间，不会去抓取。review 和 merge 要机器校验，必须内联。 */
  link?: ArtifactLink
  /** 内容副本：和 link 配套的 Markdown 内容副本（≤ 256 KB）。读不到内容就不要给。 */
  snapshot?: SnapshotInput
  /** ≤ 500 字的摘要。 */
  summary?: string
  format?: ArtifactFormat
  round?: number
  parentVersion?: number
  ref?: MrRef
  /** 仅 requirement / design / plan：工作项做在哪个仓库（见 Manifest.repo）。 */
  repo?: string
  /** 仅 requirement（需求门禁）：指示人（人的编号）。没有指示人的需求不开关卡、直接转人。 */
  instructor?: string
  /** 仅 requirement（需求门禁）：写这份需求时的对话记录，母舰用它核对「人的原话」。 */
  transcript?: TranscriptTurn[]
  /** 仅 memory：谁能读（不给 = private）。 */
  visibility?: 'private' | 'team'
  /** 仅 memory：快照的日期（YYYY-MM-DD）。只有记忆快照接口（memory-snapshots.ts）会给；通用的写文件接口给不了，所以 memory 只能经由它写。 */
  memoryDate?: string
}

export interface ListFilter {
  project?: string
  workItem?: string
  type?: ArtifactType
  status?: ArtifactStatus
  round?: number
}

export type Selector = { version: number } | { latest: true } | { latestConfirmed: true }

/** 要机器校验的类型：必须内联 JSON，不能只给链接。 */
const MACHINE_JSON_TYPES: readonly ArtifactType[] = ['review', 'merge', 'deploy', 'test']
const defaultFormat = (type: ArtifactType): ArtifactFormat => (MACHINE_JSON_TYPES.includes(type) ? 'json' : 'md')
const CONTENT_SCHEMAS = { review: ReviewContentSchema, merge: MergeContentSchema, deploy: DeployContentSchema, test: TestContentSchema } as const

/** 校验内容：review / merge / deploy / test 必须是符合格式的 JSON；mr（以及 deploy / test）必须带 ref；json 格式必须能解析。 */
function validateContent(type: ArtifactType, format: ArtifactFormat, content: string, ref: MrRef | undefined): void {
  if (Buffer.byteLength(content, 'utf8') > MAX_CONTENT_BYTES) throw new CollabError('CONTENT_TOO_LARGE', `内联内容最多 ${MAX_CONTENT_BYTES / 1024} KB，大内容请放在文档里，用 link（链接）登记 / Inline content is limited to ${MAX_CONTENT_BYTES / 1024} KB; for large content register a link instead`)
  if (content.trim() === '') throw new CollabError('EMPTY_CONTENT', '内容不能为空')
  if (MACHINE_JSON_TYPES.includes(type) && format !== 'json') throw new CollabError('BAD_CONTENT', `${type} 的内容必须是 JSON`)
  if ((type === 'mr' || type === 'deploy' || type === 'test') && !ref) throw new CollabError('BAD_CONTENT', `${type} 文件必须带 ref：{repo, mrId, sourceSha}（repo 是仓库，sourceSha 是开发提交）`)
  if (!REF_TYPES.includes(type) && ref) throw new CollabError('BAD_CONTENT', '只有 mr、review、merge、deploy、test 文件可以带 ref')
  if (format === 'json') {
    let parsed: unknown
    try {
      parsed = JSON.parse(content)
    } catch {
      throw new CollabError('BAD_CONTENT', '内容不是合法 JSON')
    }
    const schema = (CONTENT_SCHEMAS as Partial<Record<ArtifactType, { safeParse: (v: unknown) => { success: boolean; data?: unknown; error?: { message: string } } }>>)[type]
    const result = schema?.safeParse(parsed)
    if (result && !result.success) throw new CollabError('BAD_CONTENT', `${type} 内容格式不对：${result.error?.message}`)
    // review 带 ref 时，ref 必须和内容里的 MR、sourceSha 一致（ref 是给人和别的 bot 快速看的，不能和内容说两样的话）
    if (type === 'review' && ref && result?.success) {
      const review = result.data as { mr: string; sourceSha: string }
      const norm = (mr: string) => mr.trim().replace(/^!/, '')
      if (norm(ref.mrId) !== norm(review.mr) || ref.sourceSha.toLowerCase() !== review.sourceSha.toLowerCase()) {
        throw new CollabError('BAD_CONTENT', 'review 的 ref（mrId、sourceSha）和内容里的 mr、sourceSha 不一致')
      }
    }
    // merge 带 ref 又在内容里写了 sourceSha：两处必须一致
    if (type === 'merge' && ref && result?.success) {
      const merge = result.data as { sourceSha?: string }
      if (merge.sourceSha && !shaMatches(ref.sourceSha, merge.sourceSha)) throw new CollabError('BAD_CONTENT', 'merge 的 ref.sourceSha 和内容里的 sourceSha 不一致')
    }
  }
}

/** 两个提交 SHA 是不是同一个（大小写不分；一个是另一个的前缀也算，至少 7 位）。 */
export function shaMatches(a: string, b: string): boolean {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()]
  if (x.length < 7 || y.length < 7) return false
  return x.startsWith(y) || y.startsWith(x)
}

/** 确认前的检查钩子：需求门禁装上它，要求带指示人的 requirement 先过门禁。抛 CollabError 就是不让确认。 */
export type ConfirmGuard = (ctx: Ctx, m: Manifest) => Promise<void>

/** 需求门禁检查的正文：内联内容，或链接的内容副本；只有链接没有副本就没有可检查的正文。 */
export async function gateTextOf(store: ArtifactStore, m: Manifest): Promise<string | undefined> {
  if (!m.link) return store.content(m)
  return store.snapshotContent(m)
}

/** 写入前的检查钩子：接力引擎装上它，拒绝针对旧提交的结论（STALE_SHA）。不改写内容，只会抛 CollabError。 */
export type PutGuard = (ctx: Ctx, input: PutInput) => Promise<void>

export class ArtifactStore {
  /** 接力引擎装上；没装 = 和以前完全一样。 */
  guard?: PutGuard
  /** 需求门禁装上；没装 = 和以前完全一样。 */
  confirmGuard?: ConfirmGuard
  /** 需求门禁现在开着吗（母舰装上）。关着时不存对话记录和内容哈希，之后打开也不会让关着时写的草稿被拦住。 */
  reqGateOn?: () => boolean
  readonly root: string
  private readonly audit: AuditLog
  private readonly now: () => Date
  private readonly serviceWriters: Partial<Record<ArtifactType, readonly string[]>>
  private readonly linkAllowlist: readonly string[]

  constructor(root: string, audit: AuditLog, now: () => Date = () => new Date(), serviceWriters: Partial<Record<ArtifactType, readonly string[]>> = {}, linkAllowlist: readonly string[] = []) {
    this.root = root
    this.audit = audit
    this.now = now
    this.serviceWriters = serviceWriters
    this.linkAllowlist = linkAllowlist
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

  /** 当前最大轮次（没有文件时为 1）。 */
  async currentRound(project: string, workItem: string): Promise<number> {
    const all = await this.manifestsOf(project, workItem)
    return all.reduce((max, m) => Math.max(max, m.round), 1)
  }

  async put(ctx: Ctx, input: PutInput): Promise<Manifest> {
    const type = ArtifactTypeSchema.parse(input.type)
    await this.checkWriter(ctx, type, input)
    if (!SAFE_ID.test(input.project)) throw new CollabError('BAD_ID', `项目名不合法：${input.project}`)
    if (!SAFE_ID.test(input.workItem)) throw new CollabError('BAD_ID', `工作项编号不合法：${input.workItem}`)
    const ref = input.ref ? MrRefSchema.parse(input.ref) : undefined
    if (type === 'memory') this.checkMemory(ctx, input)
    else if (input.project === 'memory' || input.workItem.startsWith('MEM-')) throw new CollabError('BAD_CONTENT', '项目 memory 和以 MEM- 开头的工作项是记忆快照专用的，别的类型不能写进去')
    else if (input.visibility !== undefined || input.memoryDate !== undefined) throw new CollabError('BAD_CONTENT', 'visibility 只有 memory（记忆快照）能带')
    if (input.repo !== undefined && (!HUMAN_DECIDED_TYPES.includes(type) || typeof input.repo !== 'string' || input.repo.trim() === '' || input.repo.length > 200)) throw new CollabError('BAD_CONTENT', 'repo 只有 requirement / design / plan 能带，是仓库名（≤200 字）；mr 等文件的仓库写在 ref 里')
    if ((input.content === undefined) === (input.link === undefined)) throw new CollabError('BAD_INPUT', '内容二选一：content（内联，≤ 64 KB）或 link（链接，大内容用这个）')
    if (input.summary !== undefined && ([...input.summary].length > MAX_SUMMARY_CHARS || input.summary.trim() === '')) throw new CollabError('BAD_INPUT', `summary 要是 1～${MAX_SUMMARY_CHARS} 个字`)
    if ((input.instructor !== undefined || input.transcript !== undefined) && type !== 'requirement') throw new CollabError('BAD_CONTENT', 'instructor 和 transcript（需求门禁用）只有 requirement 能带')
    if (input.instructor !== undefined && !SAFE_ID.test(input.instructor)) throw new CollabError('BAD_INPUT', 'instructor 要是人的编号（字母、数字、点、下划线、连字符）')
    const gateOn = !!this.reqGateOn?.()
    let transcript: Manifest['transcript']
    let transcriptJson: string | undefined
    if (input.transcript !== undefined && gateOn) { // 门禁关着：参数收下但不存
      const parsed = TranscriptSchema.safeParse(input.transcript)
      if (!parsed.success) throw new CollabError('BAD_INPUT', `transcript 要是 [{speaker: 'human' | 'bot', text}]（1～2000 条）：${parsed.error.message}`)
      transcriptJson = JSON.stringify(parsed.data)
      const bytes = Buffer.byteLength(transcriptJson, 'utf8')
      if (bytes > MAX_TRANSCRIPT_BYTES) throw new CollabError('TRANSCRIPT_TOO_LARGE', `对话记录最多 ${MAX_TRANSCRIPT_BYTES / 1024} KB（这份 ${Math.ceil(bytes / 1024)} KB），请只附和这份需求有关的部分`)
      transcript = { sha256: createHash('sha256').update(transcriptJson, 'utf8').digest('hex'), turns: parsed.data.length, bytes }
    }
    let snapshot: Manifest['snapshot']
    if (input.snapshot !== undefined) {
      if (input.link === undefined) throw new CollabError('BAD_INPUT', '内容副本要和 link（来源链接）一起给：snapshot 是那个链接内容的 Markdown 副本')
      snapshot = this.checkSnapshot(input.snapshot)
    }
    let link: { url: string; title?: string; registeredAt: string } | undefined
    if (input.link !== undefined) {
      // review / merge / deploy / test 的内容要机器校验（合并规则要看结论和 SHA），只给链接没法验：必须内联
      if (MACHINE_JSON_TYPES.includes(type)) throw new CollabError('LINK_NOT_ALLOWED', `${type} 要机器校验，必须内联（content），不能只给链接`)
      if (type === 'mr' && !ref) throw new CollabError('BAD_CONTENT', 'mr 文件必须带 ref：{repo, mrId, sourceSha}')
      if (type !== 'mr' && ref) throw new CollabError('BAD_CONTENT', '只有 mr 文件（和 review、merge、deploy、test 内联的）可以带 ref')
      link = { ...checkLink(input.link, this.linkAllowlist), registeredAt: this.now().toISOString() }
    }
    const format = link ? 'md' : (input.format ?? defaultFormat(type))
    const content = input.content
    if (content !== undefined) validateContent(type, format, content, ref)

    if (this.guard) await this.guard(ctx, { ...input, type, ...(ref ? { ref } : {}) })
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
      const instructor = input.instructor ?? (type === 'requirement' && gateOn ? sameType.filter(x => x.instructor).at(-1)?.instructor : undefined)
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
        // 链接文件的 sha256 是链接地址的哈希（母舰看不到链接那头的内容）
        sha256: createHash('sha256').update(content ?? link!.url, 'utf8').digest('hex'),
        ...(parentVersion ? { parentVersion } : {}),
        ...(ref ? { ref } : {}),
        ...(input.repo ? { repo: input.repo.trim() } : {}),
        ...(input.summary ? { summary: input.summary.trim() } : {}),
        ...(type === 'memory' ? { visibility: input.visibility ?? 'private' } : {}),
        ...(link ? { link } : {}),
        ...(snapshot ? { snapshot } : {}),
        // 带指示人的需求一直带着：同一个工作项里出现过指示人，后面的版本自动继承，不能靠去掉指示人绕开门禁
        ...(instructor ? { instructor } : {}),
        // 内容哈希只在门禁开着时写：有它 = 这个版本是在门禁开着时写的，确认守卫只管这样的版本
        ...(type === 'requirement' && gateOn && (content !== undefined || input.snapshot || link) ? { contentHash: createHash('sha256').update(content ?? input.snapshot?.content ?? link!.url, 'utf8').digest('hex') } : {}),
        ...(transcript ? { transcript } : {})
      }
      if (content !== undefined) await writeFile(join(vDir, `content.${format}`), content, { encoding: 'utf8', flag: 'wx' })
      if (input.snapshot) await writeFile(join(vDir, SNAPSHOT_FILE), input.snapshot.content, { encoding: 'utf8', flag: 'wx' })
      if (transcriptJson) await writeFile(join(vDir, TRANSCRIPT_FILE), transcriptJson, { encoding: 'utf8', flag: 'wx' })
      await writeFileAtomic(join(vDir, 'manifest.json'), `${JSON.stringify(m, null, 2)}\n`)
      return m
    })
    await this.audit.append('artifact.put', ctx, { ref: formatRef(manifest.workItem, manifest.type, manifest.version), project: manifest.project, round: manifest.round, sha256: manifest.sha256, ...(manifest.link ? { link: manifest.link.url } : {}), ...(manifest.snapshot ? { snapshotSha256: manifest.snapshot.sha256, snapshotBytes: manifest.snapshot.bytes } : {}) })
    return manifest
  }

  /** memory 只能是 bot 写自己的快照（project = memory，workItem = MEM-<自己>），内联 Markdown，带日期和「日期 · N 条」的摘要。 */
  private checkMemory(ctx: Ctx, input: PutInput): void {
    const bad = (message: string) => new CollabError('BAD_CONTENT', message)
    if (ctx.actor.kind !== 'bot') throw bad('memory（记忆快照）只能由 bot 写自己的')
    if (input.project !== 'memory' || input.workItem !== `MEM-${ctx.actor.id}`) throw bad(`memory 只能写进 project = memory、workItem = MEM-${ctx.actor.id}（自己的）`)
    if (input.memoryDate === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(input.memoryDate)) throw bad('memory 要通过记忆快照接口写（PUT /v1/me/memory-snapshots/<日期>），不能用通用的写文件')
    if (input.link !== undefined || input.snapshot !== undefined || input.ref !== undefined || input.repo !== undefined) throw bad('memory 只有内联的 Markdown 正文')
    if (input.format !== undefined && input.format !== 'md') throw bad('memory 的内容是 Markdown')
    if (input.visibility !== undefined && input.visibility !== 'private' && input.visibility !== 'team') throw bad('visibility 要是 private 或 team')
    if (!input.summary?.startsWith(`${input.memoryDate} · `)) throw bad('memory 的摘要要以「日期 · 」开头')
  }

  private checkSnapshot(s: SnapshotInput): NonNullable<Manifest['snapshot']> {
    if (!s || typeof s !== 'object' || typeof s.content !== 'string') throw new CollabError('BAD_INPUT', 'snapshot 要是 { content, capturedAt?, sourceTitle? }，content 是 Markdown 内容')
    if (s.format !== undefined && s.format !== 'markdown') throw new CollabError('BAD_INPUT', '内容副本目前只支持 markdown')
    if (s.content.trim() === '') throw new CollabError('EMPTY_CONTENT', '内容副本不能为空；读不到内容就不要给内容副本，只给链接，并告诉主人需要导出成 Markdown / PDF 发给你')
    const bytes = Buffer.byteLength(s.content, 'utf8')
    if (bytes > MAX_SNAPSHOT_BYTES) throw new CollabError('SNAPSHOT_TOO_LARGE', `内容副本最多 ${MAX_SNAPSHOT_BYTES / 1024} KB（这份 ${Math.ceil(bytes / 1024)} KB），请拆成几份（例如按章节）分别分享 / A snapshot is limited to ${MAX_SNAPSHOT_BYTES / 1024} KB; split it into several parts (e.g. by chapter) and share them separately`)
    let capturedAt = this.now().toISOString()
    if (s.capturedAt !== undefined) {
      const t = Date.parse(s.capturedAt)
      if (Number.isNaN(t)) throw new CollabError('BAD_INPUT', 'snapshot.capturedAt 要是 ISO 时间，例如 2026-12-01T08:00:00Z')
      capturedAt = new Date(t).toISOString()
    }
    const title = s.sourceTitle?.trim()
    if (title !== undefined && ([...title].length > MAX_SOURCE_TITLE || /[\u0000-\u001f\u007f-\u009f]/.test(title))) throw new CollabError('BAD_INPUT', `snapshot.sourceTitle 最多 ${MAX_SOURCE_TITLE} 个字`)
    return { format: 'markdown', sha256: createHash('sha256').update(s.content, 'utf8').digest('hex'), bytes, capturedAt, ...(title ? { sourceTitle: title } : {}) }
  }

  /** 内容副本；没有内容副本返回 undefined。调用方先过读权限（canReadSnapshot）。 */
  async snapshotContent(m: Manifest): Promise<string | undefined> {
    if (!m.snapshot) return undefined
    return readFile(join(this.workItemDir(m.project, m.workItem), `round-${m.round}`, m.type, `v${m.version}`, SNAPSHOT_FILE), 'utf8')
  }

  /** 写需求时的对话记录；没有就是 undefined。只有需求门禁的程序核对和后台用，不对 bot 开放。 */
  async transcriptOf(m: Manifest): Promise<TranscriptTurn[] | undefined> {
    if (!m.transcript) return undefined
    return TranscriptSchema.parse(JSON.parse(await readFile(join(this.workItemDir(m.project, m.workItem), `round-${m.round}`, m.type, `v${m.version}`, TRANSCRIPT_FILE), 'utf8')))
  }

  /** 配置里列为「只能由服务身份写」的类型：不是名单里的服务一律拒绝并记审计（包括 bot 和人）。 */
  private async checkWriter(ctx: Ctx, type: ArtifactType, input: PutInput): Promise<void> {
    const allowed = this.serviceWriters[type]
    if (!allowed) return
    if (ctx.actor.kind === 'service' && allowed.includes(ctx.actor.id)) return
    await this.audit.append('artifact.put.denied', ctx, { type, workItem: input.workItem, project: input.project, allowedServices: allowed, reason: 'service_only' })
    throw new CollabError('SERVICE_ONLY', `${type} 文件只能由服务身份（${allowed.join('、') || '无'}）写入，${ctx.actor.kind}:${ctx.actor.id} 不行`)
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
      throw new CollabError('ARTIFACT_NOT_FOUND', `找不到文件：${workItem}/${type} 的${what}`)
    }
    return hit
  }

  async findByRef(refText: string): Promise<Manifest> {
    const ref = parseRef(refText)
    return this.find(ref.workItem, ref.type, { version: ref.version })
  }

  /** 内联内容；链接文件没有内联内容，返回空串（链接在 manifest.link 里）。 */
  async content(m: Manifest): Promise<string> {
    if (m.link) return ''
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
      await this.audit.append('artifact.confirm.denied', ctx, { ref: refText, reason: '只有人能确认文件' })
      throw new CollabError('CONFIRM_DENIED', `只有人能确认文件，${ctx.actor.kind}:${ctx.actor.id} 不行`)
    }
    if (this.confirmGuard && ref.type === 'requirement') await this.confirmGuard(ctx, await this.findByRef(refText))
    const project = await this.requireProject(ref.workItem)
    const dir = this.workItemDir(project, ref.workItem)
    const superseded: Manifest[] = []
    const confirmed = await withLock(join(dir, '.lock'), async () => {
      const sameType = (await this.manifestsOf(project, ref.workItem)).filter(m => m.type === ref.type)
      const target = sameType.find(m => m.version === ref.version)
      if (!target) throw new CollabError('ARTIFACT_NOT_FOUND', `找不到文件：${refText}`)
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

  /**
   * 接力：新提交到来后，把针对旧提交的 review / merge / deploy / test 标成 superseded（只增不改内容，只改状态），记是哪份 mr 取代了它。
   * 已经是 superseded 的原样返回。
   */
  async supersede(ctx: Ctx, m: Manifest, byRef: string, reason: string): Promise<Manifest> {
    if (m.status === 'superseded') return m
    const dir = this.workItemDir(m.project, m.workItem)
    const next = await withLock(join(dir, '.lock'), async () => {
      const cur = (await this.manifestsOf(m.project, m.workItem)).find(x => x.type === m.type && x.version === m.version)
      if (!cur || cur.status === 'superseded') return cur ?? m
      const updated: Manifest = { ...cur, status: 'superseded', supersededByRef: byRef }
      await this.writeManifest(updated)
      return updated
    })
    await this.audit.append('artifact.supersede', ctx, { ref: formatRef(m.workItem, m.type, m.version), supersededByRef: byRef, reason })
    return next
  }

  /** 删掉一个 memory 版本（记忆快照的保留期限用）。只删 memory 类型；别的文件是共享空间的记录，不能删。 */
  async pruneMemory(ctx: Ctx, m: Manifest, reason: string): Promise<void> {
    if (m.type !== 'memory') throw new CollabError('BAD_CONTENT', '只有记忆快照能按保留期限删除')
    const dir = this.workItemDir(m.project, m.workItem)
    await withLock(join(dir, '.lock'), async () => {
      await rm(join(dir, `round-${m.round}`, m.type, `v${m.version}`), { recursive: true, force: true })
    })
    await this.audit.append('artifact.pruned', ctx, { ref: formatRef(m.workItem, m.type, m.version), project: m.project, reason })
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
