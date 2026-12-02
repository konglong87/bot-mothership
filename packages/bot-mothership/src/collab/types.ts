import { z } from 'zod'

// ---------- 基础 ----------

export class CollabError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'CollabError'
    this.code = code
  }
}

/** 项目名、工作项编号、bot id 都会变成路径的一段，所以只允许安全字符。 */
export const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const SafeId = z.string().regex(SAFE_ID, '只能包含字母、数字、点、下划线、连字符，且以字母或数字开头')

/** bot：母舰里的 bot；person：真人（命令行）；service：服务身份（用 `service token create` 发的令牌，例如审核服务）。 */
export const ActorSchema = z.object({ kind: z.enum(['bot', 'person', 'service']), id: SafeId })
export type Actor = z.infer<typeof ActorSchema>

/** 每次调用都带着「谁在调」，审计日志据此记录。client 是 MCP 客户端自报的名字（仅供参考）。 */
export interface Ctx {
  actor: Actor
  client?: { name: string; version?: string }
}

// ---------- 文件 ----------

/** doc = 资料：分享出去的文档（来源链接 + 可选内容副本），不需要确认，bot 之间直接用。 */
export const ARTIFACT_TYPES = ['requirement', 'design', 'plan', 'mr', 'review', 'merge', 'doc'] as const
export const ArtifactTypeSchema = z.enum(ARTIFACT_TYPES)
export type ArtifactType = z.infer<typeof ArtifactTypeSchema>

/** 这三类的内容由人拍板，交给 bot 之前必须已确认；mr / review / merge 是机器产出、doc 是分享的资料，都不要求确认。 */
export const HUMAN_DECIDED_TYPES: readonly ArtifactType[] = ['requirement', 'design', 'plan']

export const ArtifactStatusSchema = z.enum(['draft', 'confirmed', 'superseded'])
export type ArtifactStatus = z.infer<typeof ArtifactStatusSchema>

export const ArtifactFormatSchema = z.enum(['md', 'json'])
export type ArtifactFormat = z.infer<typeof ArtifactFormatSchema>

export const MrRefSchema = z.object({
  repo: z.string().min(1),
  mrId: z.string().min(1),
  sourceSha: z.string().regex(/^[0-9a-f]{7,64}$/i, '需要 7～64 位十六进制 SHA')
})
export type MrRef = z.infer<typeof MrRefSchema>

export const ManifestSchema = z.object({
  id: z.string(), // 例：REQ-P001/requirement
  project: SafeId,
  workItem: SafeId,
  type: ArtifactTypeSchema,
  version: z.number().int().min(1),
  round: z.number().int().min(1),
  status: ArtifactStatusSchema,
  format: ArtifactFormatSchema,
  author: ActorSchema,
  confirmedBy: SafeId.optional(),
  confirmedAt: z.string().optional(),
  supersededBy: z.number().int().min(1).optional(),
  createdAt: z.string(),
  sha256: z.string().length(64),
  parentVersion: z.number().int().min(1).optional(),
  ref: MrRefSchema.optional(),
  /** ≤500 字的摘要（给人和 bot 一眼看出这份文件是什么）。 */
  summary: z.string().max(500).optional(),
  /** 链接文件：内容在别处（在线文档、claude.ai artifact……），母舰只记 url 和登记时间；sha256 是 url 的哈希，不是内容的。没有 link = 内容存在母舰（内联）。 */
  link: z.object({ url: z.string(), title: z.string().optional(), registeredAt: z.string() }).optional(),
  /**
   * 内容副本：能读到文档的人（或 bot）在分享那一刻抓下来的 Markdown 内容，和 link（来源）配套。母舰只记哈希和大小，内容副本单独存（snapshot.md），
   * 只有作者、作者的主人、被交接或被消息引用到的 bot 和管理员（要理由 + 审计）读得到；别人只看到这份 manifest（标题、摘要、来源链接、内容副本大小和时间）。
   */
  snapshot: z.object({ format: z.literal('markdown'), sha256: z.string().length(64), bytes: z.number().int().min(1), capturedAt: z.string(), sourceTitle: z.string().optional() }).optional()
})
export type Manifest = z.infer<typeof ManifestSchema>

export const ReviewContentSchema = z.object({
  mr: z.string().min(1),
  sourceSha: z.string().regex(/^[0-9a-f]{7,64}$/i),
  verdict: z.enum(['pass', 'changes', 'human']),
  findings: z.array(
    z.object({
      level: z.enum(['must', 'suggest']),
      file: z.string().optional(),
      line: z.number().int().min(1).optional(),
      text: z.string().min(1)
    })
  ),
  summary: z.string()
})
export type ReviewContent = z.infer<typeof ReviewContentSchema>

export const MergeContentSchema = z.object({
  outcome: z.enum(['merged', 'rejected']),
  code: z.string().optional(),
  reason: z.string(),
  mr: z.string(),
  by: z.string(),
  targetBranch: z.string().optional(),
  sourceSha: z.string().optional(),
  mergedSha: z.string().optional(),
  reviewRef: z.string().optional()
})
export type MergeContent = z.infer<typeof MergeContentSchema>

// ---------- 引用：REQ-P001/requirement@v2 ----------

const REF_RE = new RegExp(`^([A-Za-z0-9][A-Za-z0-9._-]*)/(${ARTIFACT_TYPES.join('|')})@v([1-9][0-9]*)$`)

export interface ParsedRef {
  workItem: string
  type: ArtifactType
  version: number
}

export function formatRef(workItem: string, type: ArtifactType, version: number): string {
  return `${workItem}/${type}@v${version}`
}

export function tryParseRef(text: string): ParsedRef | undefined {
  const m = REF_RE.exec(text)
  if (!m) return undefined
  return { workItem: m[1]!, type: m[2] as ArtifactType, version: Number(m[3]) }
}

export function parseRef(text: string): ParsedRef {
  const parsed = tryParseRef(text)
  if (!parsed) throw new CollabError('BAD_REF', `文件引用格式应为 <工作项>/<类型>@v<版本>，收到：${text}`)
  return parsed
}

export const RefSchema = z.string().regex(REF_RE, '文件引用格式应为 <工作项>/<类型>@v<版本>，例如 REQ-P001/requirement@v2')

// ---------- 交接 ----------

export const HANDOFF_STATES = [
  'new',
  'routed',
  'in_progress',
  'needs_review',
  'in_review',
  'done',
  'blocked',
  'failed',
  'cancelled'
] as const
export const HandoffStateSchema = z.enum(HANDOFF_STATES)
export type HandoffState = z.infer<typeof HandoffStateSchema>

export const ROLES = ['requirement', 'design', 'dev', 'review'] as const
export const RoleSchema = z.enum(ROLES)
export type Role = z.infer<typeof RoleSchema>

export const TRIGGERS = ['instant', 'template', 'scheduled'] as const
export const TriggerSchema = z.enum(TRIGGERS)
export type Trigger = z.infer<typeof TriggerSchema>

export const AssigneeSchema = z.object({ kind: z.enum(['bot', 'person']), id: z.string().min(1), role: RoleSchema.optional() })
export type Assignee = z.infer<typeof AssigneeSchema>

export const RouteDecisionSchema = z.object({
  id: z.string(),
  at: z.string(),
  trigger: TriggerSchema,
  workItem: z.string(),
  source: z.string().optional(), // 触发路由的文件引用
  ruleId: z.string(),
  target: AssigneeSchema.nullable(), // null = 这一步没有下游
  round: z.number().int().min(1),
  awaiting: z.enum(['merge_command']).optional(),
  reason: z.string()
})
export type RouteDecision = z.infer<typeof RouteDecisionSchema>

export const TransitionSchema = z.object({
  from: HandoffStateSchema.nullable(), // 创建那一条的 from 是 null
  to: HandoffStateSchema,
  by: ActorSchema,
  reason: z.string().min(1).max(200),
  at: z.string(),
  artifactRefs: z.array(RefSchema)
})
export type Transition = z.infer<typeof TransitionSchema>

export const HandoffSchema = z.object({
  id: z.string(),
  project: SafeId,
  workItem: SafeId,
  trigger: TriggerSchema,
  createdAt: z.string(),
  createdBy: ActorSchema,
  assignee: AssigneeSchema,
  round: z.number().int().min(1),
  mr: z.string().optional(),
  artifactRefs: z.array(RefSchema), // 交接时给到下游的输入，只有引用，没有内容
  state: HandoffStateSchema,
  history: z.array(TransitionSchema),
  routing: z.array(RouteDecisionSchema),
  updatedAt: z.string()
})
export type Handoff = z.infer<typeof HandoffSchema>

export const TERMINAL_STATES: readonly HandoffState[] = ['done', 'cancelled']
