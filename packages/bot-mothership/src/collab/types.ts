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

/**
 * memory = 每日记忆快照（每个 bot 一个工作项 MEM-<bot>，每天一份；不进看板，读权限看 visibility，见 memory-snapshots.ts）。
 * doc = 资料：分享出去的文档（来源链接 + 可选内容副本），不需要确认，bot 之间直接用。
 * deploy / test 是接力链路（合并 → 部署测试环境 → 端到端测试）里服务参与方交的结论，和 review / merge 一样内联、机器校验。
 */
export const ARTIFACT_TYPES = ['requirement', 'design', 'plan', 'mr', 'review', 'merge', 'deploy', 'test', 'doc', 'memory'] as const
export const ArtifactTypeSchema = z.enum(ARTIFACT_TYPES)
export type ArtifactType = z.infer<typeof ArtifactTypeSchema>

/** 这三类的内容由人拍板，交给 bot 之前必须已确认；mr / review / merge / deploy / test 是机器产出、doc 是分享的资料，都不要求确认。 */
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
  /** 仅 memory：快照谁能读。private（默认，不写就是它）= 作者的 bot、作者的主人、管理员（要理由、留审计）；team = 全队成员的 bot 和成员本人。 */
  visibility: z.enum(['private', 'team']).optional(),
  /** requirement / design / plan 可以带：这个工作项做在哪个仓库。该仓库开了接力（relay.repos.<repo>.enabled），确认后就按接力路由，不依赖全局 autoRoute.onConfirm。 */
  repo: z.string().min(1).max(200).optional(),
  /** 接力：新提交（新 sha）到来后，针对旧提交的 review / merge / deploy / test 被标成 superseded，这里记是哪份 mr 取代了它们。 */
  supersededByRef: z.string().optional(),
  /** 链接文件：内容在别处（在线文档、claude.ai artifact……），母舰只记 url 和登记时间；sha256 是 url 的哈希，不是内容的。没有 link = 内容存在母舰（内联）。 */
  link: z.object({ url: z.string(), title: z.string().optional(), registeredAt: z.string() }).optional(),
  /**
   * 内容副本：能读到文档的人（或 bot）在分享那一刻抓下来的 Markdown 内容，和 link（来源）配套。母舰只记哈希和大小，内容副本单独存（snapshot.md），
   * 只有作者、作者的主人、被交接或被消息引用到的 bot 和管理员（要理由 + 审计）读得到；别人只看到这份 manifest（标题、摘要、来源链接、内容副本大小和时间）。
   */
  snapshot: z.object({ format: z.literal('markdown'), sha256: z.string().length(64), bytes: z.number().int().min(1), capturedAt: z.string(), sourceTitle: z.string().optional() }).optional(),
  /** 需求门禁：仅 requirement。指示人 = 指导 bot 写这份需求的人（人的编号）；没有指示人的需求不开关卡、直接转人。 */
  instructor: SafeId.optional(),
  /** 需求门禁：被检查的正文（内联内容或内容副本）的 sha256；需求改一个字就变，关卡和确认都绑它。 */
  contentHash: z.string().length(64).optional(),
  /** 需求门禁：写需求时的对话记录（只存哈希和大小，内容在 transcript.json，只有后台和程序核对用）。 */
  transcript: z.object({ sha256: z.string().length(64), turns: z.number().int().min(1), bytes: z.number().int().min(1) }).optional()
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

/** merged 合并了；conflict 有冲突（接力里退回开发）；blocked 权限或 CI 不满足（转人）；rejected 被拒绝（旧的合并命令用这个，接力里转人）。 */
export const MERGE_OUTCOMES = ['merged', 'conflict', 'blocked', 'rejected'] as const
export const MergeContentSchema = z.object({
  outcome: z.enum(MERGE_OUTCOMES),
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

/** 部署结论：部署 bot 交。version = 部署的版本（合并后的 SHA）；failureKind = build 表示是本次代码编译不过（退回开发），其余转人。 */
export const DeployContentSchema = z.object({
  verdict: z.enum(['ok', 'failed']),
  env: z.string().min(1),
  version: z.string().min(1),
  workItems: z.array(z.string()).optional(),
  pipelineUrl: z.string().optional(),
  logUrl: z.string().optional(),
  failureKind: z.enum(['build', 'infra', 'unknown']).optional(),
  reason: z.string().optional()
})
export type DeployContent = z.infer<typeof DeployContentSchema>

/** 端到端测试结论：测试 bot 交。sha = 被测的开发提交（不给就用文件的 ref.sourceSha）；version = 测试环境里跑的版本。 */
export const TestContentSchema = z.object({
  verdict: z.enum(['pass', 'fail', 'human']),
  env: z.string().min(1),
  version: z.string().min(1),
  sha: z.string().optional(),
  summary: z.string(),
  verified: z.array(z.string()).default([]),
  unverified: z.array(z.string()).default([]),
  steps: z.array(z.object({ name: z.string(), ok: z.boolean(), detail: z.string().optional(), screenshot: z.string().optional() })).default([]),
  links: z.array(z.union([z.string(), z.object({ title: z.string().optional(), url: z.string() })])).default([]),
  suspectUnrelated: z.boolean().optional()
})
export type TestContent = z.infer<typeof TestContentSchema>

/** 带 ref（{repo, mrId, sourceSha}）的文件类型：mr 必须带；其余接力文件带上它，母舰据此把文件对到工作项的仓库和提交上。 */
export const REF_TYPES: readonly ArtifactType[] = ['mr', 'review', 'merge', 'deploy', 'test']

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

/** req_review = 需求检查员（需求门禁，只能 hosted bot 担任，见 collab/req-gate.ts）。 */
export const ROLES = ['requirement', 'design', 'dev', 'review', 'req_review'] as const
export const RoleSchema = z.enum(ROLES)
export type Role = z.infer<typeof RoleSchema>

/** 接力链路里只由服务参与方担任的环节（不在注册表的 bot 角色里，母舰不挑 bot）。 */
export const RELAY_ROLES = ['merge', 'deploy', 'test'] as const
/** 交接承办人的角色：四个 bot 环节 + 三个服务环节。 */
export const HandoffRoleSchema = z.enum([...ROLES, ...RELAY_ROLES])
export type HandoffRole = z.infer<typeof HandoffRoleSchema>

export const TRIGGERS = ['instant', 'template', 'scheduled'] as const
export const TriggerSchema = z.enum(TRIGGERS)
export type Trigger = z.infer<typeof TriggerSchema>

/** service = 服务参与方（合并 / 部署 / 测试 bot、自动修复这类后端程序，用服务令牌走 REST 收发）；id 是服务名，还没人领取时是环节名（任何有这个角色的服务都能领）。 */
export const AssigneeSchema = z.object({ kind: z.enum(['bot', 'person', 'service']), id: z.string().min(1), role: HandoffRoleSchema.optional() })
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
  awaiting: z.enum(['merge_command', 'gate']).optional(),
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

/** 接力引擎开的交接带的上下文：哪个仓库、哪个提交、哪个环节（服务参与方凭它知道要做什么）。 */
export const RELAY_STEPS = ['dev', 'review', 'merge', 'deploy', 'test'] as const
export const RelayInfoSchema = z.object({
  step: z.enum(RELAY_STEPS),
  repo: z.string(),
  sha: z.string(),
  mr: z.string().optional(),
  env: z.string().optional(),
  testBranch: z.string().optional(),
  /** 这个交接是不是排在环境锁后面（还没轮到它，状态是 new）。 */
  queued: z.boolean().optional(),
  /** 转人时的原因（人收到的交接）。 */
  humanFor: z.string().optional(),
  /** 0.7.0（契约 7.5-2）：退回开发的交接带的证据，来源系统（自动修复）领到后据此返工。 */
  evidence: z
    .object({
      loop: z.enum(['test', 'review', 'human']),
      ref: z.string(),
      round: z.number().int().min(1),
      limit: z.number().int().min(1).optional(),
      summary: z.string().optional(),
      failedSteps: z.array(z.object({ name: z.string(), detail: z.string().optional(), screenshot: z.string().optional(), log: z.string().optional() })).optional(),
      findings: z.array(z.object({ level: z.string(), file: z.string().optional(), line: z.number().int().optional(), text: z.string() })).optional(),
      humanReason: z.string().optional()
    })
    .optional()
})
export type RelayInfo = z.infer<typeof RelayInfoSchema>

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
  /** 接力引擎开的交接才有。 */
  relay: RelayInfoSchema.optional(),
  /** 需求门禁开的检查交接才有：对应哪次检查、检查的是哪份需求的哪一版内容。 */
  reqCheck: z.object({ checkId: z.string(), ref: RefSchema, contentHash: z.string().length(64) }).optional(),
  history: z.array(TransitionSchema),
  routing: z.array(RouteDecisionSchema),
  updatedAt: z.string()
})
export type Handoff = z.infer<typeof HandoffSchema>

export const TERMINAL_STATES: readonly HandoffState[] = ['done', 'cancelled']
