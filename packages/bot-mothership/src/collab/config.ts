import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { GateConfigSchema } from '../vendor/req-gate/index.ts'
import { templateProblem } from '../mr-links.ts'
import { ArtifactTypeSchema, CollabError, ROLES, SAFE_ID } from './types.ts'
import type { Role } from './types.ts'

const SafeIds = z.array(z.string().regex(SAFE_ID))

/** 链接模板（https，占位符只能用 allowed 里的）：后台用它把 MR 号 / 提交号变成可点的链接。 */
const urlTemplate = (allowed: readonly string[]) => z.string().superRefine((v, ctx) => {
  const problem = templateProblem(v, allowed)
  if (problem) ctx.addIssue({ code: 'custom', message: problem })
})

/** 生产环境的常见名字：接力链路里永远不能出现。 */
const PROD_ENV = /^(prod|production|prd|live|release|online)$/i

/**
 * 接力链路（mr → review → 关卡 → merge → 关卡 → deploy → test）按仓库设置。`enabled` 默认 false：没启用的仓库完全按原来的规则走。
 * 键是仓库名（Codeup 路径，如 group/example-app；演练里写裸仓库名）。后台「接力设置」页改的存在数据库里，优先于这里。
 */
export const RelayRepoSchema = z.object({
  enabled: z.boolean().default(false),
  /** 合并进哪个测试分支。 */
  testBranch: z.string().min(1).default('dev-test'),
  /** 部署到哪个测试环境（环境锁按它算）。生产环境永远不在链里。 */
  env: z.string().regex(SAFE_ID).refine(v => !PROD_ENV.test(v), '生产环境（prod / production / live）永远不在接力链路里，请填测试环境的名字').default('test'),
  /** 关卡：merge 默认要人确认（可设 auto），deploy 默认自动（可设 human）。 */
  gates: z.object({ merge: z.enum(['human', 'auto']).default('human'), deploy: z.enum(['auto', 'human']).default('auto') }).default(() => ({ merge: 'human' as const, deploy: 'auto' as const })),
  /** 轮数：按「工作项 + 循环类型」计，超了交给人。review 不填 = 用 maxReviewRounds（老配置不用改）；test 默认 3。 */
  rounds: z.object({ review: z.number().int().min(1).optional(), test: z.number().int().min(1).default(3) }).default(() => ({ test: 3 })),
  /** 这个仓库的接力交接多少秒没人领取 / 没做完算超时；不填 = 用全局 relay.timeoutMinutes。 */
  routedTimeoutSec: z.number().int().min(1).optional(),
  /** 每个角色的主人 / 备份人（合并人、测试负责人、上线负责人）和仓库负责人（0.7.0）。没写 = 按 ownerOf() 找人，备份人和负责人也是同一个人。 */
  people: z
    .object({
      merge: z.object({ owner: z.string().regex(SAFE_ID), backup: z.string().regex(SAFE_ID).optional() }).optional(),
      test: z.object({ owner: z.string().regex(SAFE_ID), backup: z.string().regex(SAFE_ID).optional() }).optional(),
      release: z.object({ owner: z.string().regex(SAFE_ID), backup: z.string().regex(SAFE_ID).optional() }).optional(),
      lead: z.string().regex(SAFE_ID).optional()
    })
    .optional(),
  /** 提醒和升级：第一次提醒的等待、之后每隔多久、同一级最多提醒几次、最后一次提醒后再等多久升到下一级（分钟）。 */
  reminders: z
    .object({
      firstAfterMin: z.number().int().min(1).default(30),
      repeatEveryMin: z.number().int().min(1).default(60),
      maxPerLevel: z.number().int().min(1).default(3),
      escalateAfterMin: z.number().int().min(1).default(120)
    })
    .optional(),
  /** 主人开了「无人值守」时，合并 / 部署关卡能不能自动放行（默认可以，条件见契约 7.7）。 */
  unattended: z.object({ autoRelease: z.boolean().default(true) }).optional(),
  /** MR 页面地址模板（后台把 MR 号变成可点的链接），例：https://codeup.example.com/{repo}/merge_requests/{mrId}。母舰不访问它。 */
  mrUrlTemplate: urlTemplate(['repo', 'mrId']).optional(),
  /** 提交页面地址模板，例：https://codeup.example.com/{repo}/commit/{sha}。 */
  commitUrlTemplate: urlTemplate(['repo', 'sha']).optional(),
  /** 仓库的「端」标签（backend / web / app / client……，自己写也行）：团队记忆的适用范围可以按标签选，给仓库加标签就自动生效。 */
  tags: z.array(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,19}$/, '标签只含小写字母、数字、下划线、连字符，最长 20')).max(10).optional()
})
export type RelayRepoConfig = z.infer<typeof RelayRepoSchema>

const RelaySchema = z.object({
  repos: z.record(z.string().min(1), RelayRepoSchema).default({}),
  /** 接力环节的交接多久没人领取 / 没做完就当超时（分钟）：bot 改派，没有别的就转人；服务直接转人。 */
  timeoutMinutes: z.number().int().min(1).default(30)
})

const BotsSchema = z.object({
  requirement: SafeIds.default([]),
  design: SafeIds.default([]),
  dev: SafeIds.default([]),
  review: SafeIds.default([]),
  req_review: SafeIds.default([])
})

/**
 * 协作层配置。用 looseObject：不认识的键原样保留，所以业务层（例如 examples/ 里的合并命令）
 * 可以把自己的设置放在同一个 JSON 里，自己再解析，核心不用知道。
 */
export const ConfigSchema = z.looseObject({
  /** 产物根目录。 */
  root: z.string().default(() => join(dataDir(), 'artifacts')),
  /** 审计日志；默认放在 root 的上一级，避免 root 下出现「项目」之外的东西。 */
  auditPath: z.string().optional(),
  /**
   * 每个角色可派的服务参与方（服务令牌的名字，例如 dev: ["auto-fix"]）：角色里没有能派的 bot 时，先派给它们，再转人。
   * 服务走 REST 领交接（令牌的 --roles 要含这个角色），不在注册表里，母舰不知道它在不在线。
   */
  services: z.partialRecord(z.enum(['requirement', 'design', 'dev', 'review', 'req_review', 'merge', 'deploy', 'test']), SafeIds).default({}),
  /** 每个角色可派的 bot，按顺序挑；改派时挑下一个。母舰运行时由注册表覆盖。 */
  bots: BotsSchema.default(() => BotsSchema.parse({})),
  /** 工作项负责人：工作项编号 → 人。转人工时找他。 */
  owners: z.record(z.string(), z.string().regex(SAFE_ID)).default({}),
  /** 转人工时没有负责人就找这个人。 */
  defaultPerson: z.string().regex(SAFE_ID).default('unassigned'),
  /** 同一个 MR 最多审几轮，超过转人。 */
  maxReviewRounds: z.number().int().min(1).default(3),
  /**
   * 只能由「服务身份」写入的产物类型：类型 → 允许写它的服务名单。
   * 写在这里的类型，bot 和人都不能写（拒绝并记审计），只有名单里的服务（用 `service token create` 发的令牌）能写。
   * 例：{ "review": ["review-gate"] } —— 审核结论只有审核服务一个写入方。
   */
  serviceWriters: z.partialRecord(ArtifactTypeSchema, SafeIds).default({}),
  /**
   * 自动开棒（任务看板）：onConfirm = 人确认 requirement / design / plan 之后，按规则表自动开下一棒的交接；
   * onMachineArtifact = bot 通过 MCP 提交 mr / review 之后也自动路由。代码默认都是关：关着就和以前完全一样，线上验证后在配置里打开。
   */
  autoRoute: z
    .object({
      onConfirm: z.boolean().default(false),
      onMachineArtifact: z.boolean().default(false)
    })
    .default(() => ({ onConfirm: false, onMachineArtifact: false })),
  /**
   * 需求门禁（collab/req-gate.ts）：requirement 提交时强制派一次检查，检查没问题再由指示人确认。默认关：关着就和以前完全一样。
   * gate = 检查的设置（字数上限、必须有的段落、敏感词……），公司特有的内容写在这里，不写在代码里。
   */
  reqGate: z
    .object({ enabled: z.boolean().default(false), gate: GateConfigSchema.default(() => GateConfigSchema.parse({})) })
    .default(() => ({ enabled: false, gate: GateConfigSchema.parse({}) })),
  /** 接力引擎：按仓库开关和设置，见 RelayRepoSchema。 */
  relay: RelaySchema.default(() => RelaySchema.parse({})),
  /**
   * 仓库交付卡（0.9.0，src/delivery-cards.ts）：后台和服务接口一直可用（没有卡 = 和以前完全一样）。
   * mcp = 给 hosted / local bot 下发「交付助手」的三个工具和提示（默认关）；checkRoles = 哪些服务要交在线校验结果；checkTimeoutSec = 等多久没交齐就记「未核对」。
   */
  deliveryCards: z
    .object({
      mcp: z.boolean().default(false),
      checkRoles: z.array(z.enum(['merge', 'deploy', 'test'])).min(1).default(['merge', 'deploy', 'test']),
      checkTimeoutSec: z.number().int().min(10).max(3600).default(180)
    })
    .default(() => ({ mcp: false, checkRoles: ['merge', 'deploy', 'test'] as Array<'merge' | 'deploy' | 'test'>, checkTimeoutSec: 180 })),
  /** 产物（18.1）：以链接为主，内联内容只收 ≤ 64 KB 的小东西。 */
  artifacts: z
    .object({
      /** 允许的链接域名：空 = 任何 https 链接都行（开源默认）；写了就只认名单里的（`example.com` 精确，`*.example.com` 含所有子域名），防钓鱼。 */
      linkAllowlist: z.array(z.string().min(1)).default([])
    })
    .default(() => ({ linkAllowlist: [] }))
})
export type CollabConfig = z.infer<typeof ConfigSchema> & { auditPath: string }

/** 数据目录：环境变量 MOTHERSHIP_DATA_DIR，没设就是 ~/.bot-mothership。SQLite、产物、审计日志、配置文件默认都放在它下面。 */
export function dataDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.MOTHERSHIP_DATA_DIR || join(homedir(), '.bot-mothership')
}

export function defaultConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(dataDir(env), 'config.json')
}

export interface LoadConfigOptions {
  configPath?: string
  overrides?: Partial<z.input<typeof ConfigSchema>>
  env?: NodeJS.ProcessEnv
  /** 配置文件里没写的键用这些值（`bots` 逐个角色补）。给想要自己默认值的上层用。 */
  defaults?: Partial<z.input<typeof ConfigSchema>>
  /** 没指定配置路径时的默认位置。 */
  defaultPath?: string
}

/**
 * 读配置。优先级：显式参数 > 环境变量 MOTHERSHIP_ROOT > 配置文件 > defaults > MOTHERSHIP_DATA_DIR 下的 artifacts > 内置默认值。
 * 配置文件不存在不算错（全用默认值）；显式指定了（参数或 MOTHERSHIP_CONFIG）却不存在才报错。
 */
export function loadConfig(opts: LoadConfigOptions = {}): CollabConfig {
  const env = opts.env ?? process.env
  const explicit = opts.configPath ?? env.MOTHERSHIP_CONFIG
  const path = explicit ?? opts.defaultPath ?? defaultConfigPath(env)
  let fromFile: Record<string, unknown> = {}
  try {
    fromFile = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new CollabError('BAD_CONFIG', `配置文件读不了：${path}（${(error as Error).message}）`)
    if (explicit) throw new CollabError('BAD_CONFIG', `指定的配置文件不存在：${path}`)
  }
  const envOverrides: Record<string, string> = {}
  if (env.MOTHERSHIP_ROOT) envOverrides.root = env.MOTHERSHIP_ROOT
  const defaults = opts.defaults ?? {}
  const fileBots = (fromFile.bots ?? {}) as object
  const merged = { ...(env.MOTHERSHIP_DATA_DIR ? { root: join(dataDir(env), 'artifacts') } : {}), ...defaults, ...fromFile, ...envOverrides, ...opts.overrides, ...(defaults.bots ? { bots: { ...defaults.bots, ...fileBots, ...opts.overrides?.bots } } : {}) }
  const parsed = ConfigSchema.safeParse(merged)
  if (!parsed.success) throw new CollabError('BAD_CONFIG', `配置不合法：${parsed.error.message}`)
  const config = parsed.data
  return { ...config, auditPath: config.auditPath ?? (env.MOTHERSHIP_DATA_DIR ? join(dataDir(env), 'audit.jsonl') : join(dirname(config.root), 'audit.jsonl')) }
}

export function botsFor(config: CollabConfig, role: Role): string[] {
  return config.bots[role]
}

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value)
}
