import { z } from 'zod'

/** 交接（9.4）。母舰还会带别的字段，这里只认用得到的；多余的字段保留但不解释。 */
export const HandoffSchema = z.looseObject({
  id: z.string().min(1),
  project: z.string().min(1),
  workItem: z.string().min(1),
  round: z.number().int().min(1).default(1),
  state: z.string().optional(),
  /** 交接给下游的输入引用，形如 `REQ-1/mr@v2`。 */
  artifactRefs: z.array(z.string()).default([]),
  /** 母舰可以带上仓库设置里的测试分支 / 环境名；带了就必须和本机配置一致（不一致拒绝）。 */
  testBranch: z.string().optional(),
  env: z.string().optional()
})
export type Handoff = z.infer<typeof HandoffSchema>

/** 产物的公共头：每份都带 workItem、repo、sha（9.2）。 */
export interface ArtifactHead {
  workItem: string
  repo: string
  sha: string
}

/** 9.2 写的是 `sha`；母舰现有的 review / mr 引用里叫 `sourceSha`，两个名字都认，统一成 `sha`。 */
const shaAlias = (v: unknown): unknown => {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>
    if (o.sha === undefined && typeof o.sourceSha === 'string') return { ...o, sha: o.sourceSha }
  }
  return v
}

export const MrContentSchema = z.preprocess(
  shaAlias,
  z.looseObject({
    mr: z.string(),
    url: z.string().optional(),
    sourceBranch: z.string().min(1),
    sha: z.string().min(7),
    repo: z.string().min(1)
  })
)
export type MrContent = z.infer<typeof MrContentSchema>

export const ReviewContentSchema = z.preprocess(
  shaAlias,
  z.looseObject({
    verdict: z.enum(['pass', 'changes', 'human']),
    mr: z.string(),
    sha: z.string().min(7),
    items: z.array(z.unknown()).optional()
  })
)
export type ReviewContent = z.infer<typeof ReviewContentSchema>

/** 方案 9.5：沿用母舰现有的 MergeContentSchema，用 `outcome`，没有 `verdict`。 */
export const MergeContentSchema = z.looseObject({
  outcome: z.enum(['merged', 'conflict', 'blocked', 'rejected']),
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

export const DeployContentSchema = z.looseObject({
  verdict: z.enum(['ok', 'failed']),
  env: z.string().min(1),
  version: z.string().min(1),
  workItems: z.array(z.string()),
  pipelineUrl: z.string().optional(),
  logUrl: z.string().optional(),
  failureKind: z.enum(['build', 'infra', 'unknown']).optional(),
  reason: z.string().optional(),
  repo: z.string().min(1),
  sha: z.string().min(7)
})
export type DeployContent = z.infer<typeof DeployContentSchema>

export interface TestStepResult {
  name: string
  ok: boolean
  detail?: string
  /** 失败截图：文件链接（file:// 或配置的对外地址）。 */
  screenshot?: string
}
export interface TestContent {
  verdict: 'pass' | 'fail' | 'human'
  env: string
  version: string
  sha: string
  summary: string
  verified: string[]
  unverified: string[]
  steps: TestStepResult[]
  links: string[]
  suspectUnrelated?: boolean
  workItem: string
  repo: string
}

/** 要交给母舰的产物（内容是对象，框架负责序列化成 JSON 字符串内联）。 */
/** 母舰要求 mr / deploy / test 带 ref（merge 也带，和内容里的 sourceSha 一致）：把产物对到仓库、MR 和开发提交上。 */
export interface ArtifactRef {
  repo: string
  mrId: string
  sourceSha: string
}

export interface ArtifactOut {
  type: 'merge' | 'deploy' | 'test'
  content: Record<string, unknown>
  ref: ArtifactRef
}

export interface Ref {
  workItem: string
  type: string
  version: number
}

/** `REQ-1/mr@v2` → {workItem, type, version}；格式不对返回 undefined。 */
export function parseRef(ref: string): Ref | undefined {
  const m = /^([^/\s@]+)\/([a-z]+)@v(\d+)$/.exec(ref)
  if (!m) return undefined
  return { workItem: m[1]!, type: m[2]!, version: Number(m[3]) }
}

/** SHA 比较：允许一方是缩写（至少 7 位），按前缀比。 */
export function sameSha(a: string, b: string): boolean {
  const x = a.trim().toLowerCase()
  const y = b.trim().toLowerCase()
  if (x.length < 7 || y.length < 7) return false
  return x.startsWith(y) || y.startsWith(x)
}

export const oneLine = (s: string, n = 300): string => s.replace(/\s+/g, ' ').trim().slice(0, n)
