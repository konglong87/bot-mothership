// 仓库交付卡：字段定义和静态检查（母舰和 relay-bots 共用）。
// 母本在 packages/bot-mothership/src/delivery-card.ts；relay-bots 的 src/vendor/delivery-card.ts 必须逐字相同（两边的测试都会比对）。
// 只依赖 zod，不依赖任何一个包里的其它文件。
import { z } from 'zod'

/** 永远不能当测试分支的分支（精确名或 glob，`*` 不跨 `/`，`**` 跨）。和 relay-bots 的 DEFAULT_PROTECTED_BRANCHES 一致（有测试比对）。 */
export const PROTECTED_BRANCHES = ['main', 'master', 'trunk', 'prod', 'production', 'stable', 'release', 'release/**', 'releases/**', 'hotfix/**', 'online', 'live'] as const

const globToRegExp = (g: string): RegExp =>
  new RegExp('^' + g.split('**').map(part => part.split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*') + '$', 'i')

/** 内置清单一直生效，extra 只能往里加。 */
export function isProtectedBranch(branch: string, extra: readonly string[] = []): boolean {
  const b = branch.trim().replace(/^refs\/heads\//, '')
  return [...PROTECTED_BRANCHES, ...extra].map(globToRegExp).some(r => r.test(b))
}

/** 分支名只允许常规字符，不能以 `-` 开头。 */
export const isSafeBranchName = (b: string): boolean => /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(b) && !b.includes('..') && !b.endsWith('/') && !b.endsWith('.lock')

/** 名字像正式环境（环境名、流水线名都用它）。和 relay-bots 的 looksLikeProd 一致（有测试比对）。 */
export const looksLikeProd = (name: string): boolean => /^(prod|production|online|live|release|master|main)(\b|[-_.]|$)/i.test(name.trim()) || /(^|[-_.])(prod|production)([-_.]|$)/i.test(name.trim())

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
export const CARD_REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/

const Url = z.string().min(1).max(500)

export const DeliveryCardContentSchema = z.strictObject({
  /** 仓库名 = MR 产物里的 repo（Codeup 路径）。 */
  repo: z.string().regex(CARD_REPO_RE, '仓库名只含字母、数字、点、下划线、斜杠、连字符').refine(v => !v.includes('..'), '仓库名不能含 ..'),
  /** 合并进哪个测试分支。 */
  testBranch: z.string().min(1).max(200),
  /** 测试环境名，也是环境锁的名字。 */
  env: z.string().regex(SAFE_ID, '环境名只能用字母、数字、. _ -'),
  /** 合并 bot 接 Codeup 接口时用；不写就按「组织 ID/仓库路径」查。 */
  codeup: z.strictObject({ repositoryId: z.string().regex(/^[A-Za-z0-9%._/-]{1,200}$/).optional(), projectId: z.number().int().positive().optional() }).optional(),
  /** 怎么部署：云效 Flow 流水线，或主机上登记过的命令（只填名字）。 */
  deploy: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('flow'),
      pipelineId: z.string().regex(/^\d{1,20}$/, '流水线编号是数字'),
      /** 流水线代码源的仓库地址：运行时把它切到 testBranch。 */
      sourceUrl: Url.optional(),
      versionVar: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/).optional(),
      timeoutMs: z.number().int().min(60_000).max(3_600_000).optional()
    }),
    z.strictObject({ kind: z.literal('command'), name: z.string().regex(SAFE_ID, '命令名只能用字母、数字、. _ -') })
  ]),
  /** 部署后核对版本：反复 GET，返回 {sha|commit|version} 等于这次合并的提交才算成功。 */
  verify: z.strictObject({ url: Url, waitMs: z.number().int().min(0).max(1_800_000).optional() }).optional(),
  /** 测试 bot 去哪测。 */
  test: z.strictObject({ baseUrl: Url, versionPath: z.string().startsWith('/').max(200).optional() }),
  /** 负责人（确认这张卡的人）。 */
  owner: z.string().regex(SAFE_ID).optional(),
  note: z.string().max(300).optional()
})
export type DeliveryCardContent = z.infer<typeof DeliveryCardContentSchema>

export interface CardProblem {
  /** S1 字段 / S2 分支 / S3 环境 / S4 网址 / S1 像令牌 */
  id: string
  field?: string
  text: string
}

/** 不允许出现的地址：云服务器元数据地址、链路本地地址。 */
/** IPv4 映射的 IPv6 地址（[::ffff:…]）一律不收：URL 会把它规整成十六进制，拦不住里面的元数据地址。 */
const BLOCKED_HOSTS = [/^100\.100\.100\.200$/, /^169\.254\./, /^\[?fe80:/i, /^\[?::ffff:/i, /^\[?0*:0*:0*:0*:0*:ffff:/i, /^metadata(\.|$)/i]

/** 值看起来像令牌 / 密钥：令牌前缀、URL 里的密钥参数。 */
export function looksLikeSecret(value: string): boolean {
  return /(^|[^A-Za-z0-9])(mss_|mst_|msa_|pt-[A-Za-z0-9]{8,})/i.test(value) || /[?&](token|access_token|private_token|secret|password|passwd|sig|signature|key)=/i.test(value)
}

function httpUrlProblem(field: string, raw: string): CardProblem | undefined {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return { id: 'S4', field, text: `${field} 不是合法的网址：${raw.slice(0, 80)}` }
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { id: 'S4', field, text: `${field} 只能是 http(s) 网址` }
  if (u.username || u.password) return { id: 'S4', field, text: `${field} 的网址里不能带用户名密码` }
  if (BLOCKED_HOSTS.some(r => r.test(u.hostname))) return { id: 'S4', field, text: `${field} 不能指向云服务器元数据地址或链路本地地址` }
  return undefined
}

function gitUrlProblem(field: string, raw: string): CardProblem | undefined {
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/@]*@/i.test(raw)) return { id: 'S4', field, text: `${field} 的仓库地址里不能带用户名密码` }
  if (/^https?:\/\//i.test(raw)) return httpUrlProblem(field, raw)
  if (/^(ssh:\/\/|git@)[A-Za-z0-9.-]+[:/][A-Za-z0-9._/-]+$/.test(raw)) return undefined
  return { id: 'S4', field, text: `${field} 要写 https 或 ssh 仓库地址` }
}

function strings(v: unknown, path = ''): Array<[string, string]> {
  if (typeof v === 'string') return [[path, v]]
  if (v && typeof v === 'object') return Object.entries(v as Record<string, unknown>).flatMap(([k, x]) => strings(x, path ? `${path}.${k}` : k))
  return []
}

/**
 * 静态检查（S1–S4）：格式、正式分支、正式环境、网址、像令牌的值。
 * 通过 = 返回 content；不通过 = problems 非空（整份拒收）。extraProtected = 主机加的正式分支（relay-bots 本机核对时用）。
 */
export function checkCardStatic(raw: unknown, extraProtected: readonly string[] = []): { content?: DeliveryCardContent; problems: CardProblem[] } {
  const problems: CardProblem[] = []
  for (const [path, s] of strings(raw)) if (looksLikeSecret(s)) problems.push({ id: 'S1', field: path, text: `${path} 的值看起来像令牌或密钥：令牌只放在主机文件里，不能写进卡` })
  const parsed = DeliveryCardContentSchema.safeParse(raw)
  if (!parsed.success) {
    for (const i of parsed.error.issues.slice(0, 10)) problems.push({ id: 'S1', field: i.path.join('.') || undefined, text: `${i.path.join('.') || '(根)'}：${i.code === 'unrecognized_keys' ? `卡里不能有这些字段：${(i as { keys?: string[] }).keys?.join('、')}` : i.message}` })
    return { problems }
  }
  const c = parsed.data
  if (!isSafeBranchName(c.testBranch)) problems.push({ id: 'S2', field: 'testBranch', text: `测试分支名不合法：${c.testBranch}` })
  else if (isProtectedBranch(c.testBranch, extraProtected)) problems.push({ id: 'S2', field: 'testBranch', text: `测试分支 ${c.testBranch} 是正式分支（main / master / 发布分支…），接力链路永远不合进去` })
  if (looksLikeProd(c.env)) problems.push({ id: 'S3', field: 'env', text: `环境 ${c.env} 看起来是正式环境，接力链路不碰正式环境` })
  for (const [field, url] of [['verify.url', c.verify?.url], ['test.baseUrl', c.test.baseUrl]] as const) {
    const p = url === undefined ? undefined : httpUrlProblem(field, url)
    if (p) problems.push(p)
  }
  if (c.deploy.kind === 'flow' && c.deploy.sourceUrl !== undefined) {
    const p = gitUrlProblem('deploy.sourceUrl', c.deploy.sourceUrl)
    if (p) problems.push(p)
  }
  return problems.length ? { problems } : { content: c, problems }
}

/** 摊平成「字段路径 → 值」，用来逐字段对比。 */
export function flattenCard(v: unknown, path = '', out: Record<string, string> = {}): Record<string, string> {
  if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, x] of Object.entries(v as Record<string, unknown>)) flattenCard(x, path ? `${path}.${k}` : k, out)
  else if (v !== undefined) out[path] = typeof v === 'string' ? v : JSON.stringify(v)
  return out
}

/** 两版卡逐字段的差异（before 没有 = 新建）。 */
export function diffCards(before: unknown, after: unknown): Array<{ field: string; before: string | null; after: string | null }> {
  const a = before ? flattenCard(before) : {}
  const b = flattenCard(after)
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().filter(k => a[k] !== b[k]).map(k => ({ field: k, before: a[k] ?? null, after: b[k] ?? null }))
}

/** 改了这些字段 = 高风险改动（S7），确认页上标红。 */
export const HIGH_RISK_FIELDS = ['testBranch', 'env', 'deploy.kind', 'deploy.pipelineId', 'deploy.name', 'deploy.sourceUrl', 'codeup.repositoryId', 'codeup.projectId', 'owner'] as const

/** 校验项：relay-bots 交回来的格式（母舰也用它记自己的检查）。 */
export const CardCheckItemSchema = z.strictObject({
  id: z.string().regex(/^[A-Z][0-9]{1,2}$/),
  level: z.enum(['block', 'warn', 'info']),
  ok: z.boolean(),
  text: z.string().min(1).max(400)
})
export type CardCheckItem = z.infer<typeof CardCheckItemSchema>
export const CARD_CHECK_ROLES = ['merge', 'deploy', 'test'] as const
export type CardCheckRole = (typeof CARD_CHECK_ROLES)[number]
