import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { ArtifactTypeSchema, CollabError, ROLES, SAFE_ID } from './types.ts'
import type { Role } from './types.ts'

const SafeIds = z.array(z.string().regex(SAFE_ID))

const BotsSchema = z.object({
  requirement: SafeIds.default([]),
  design: SafeIds.default([]),
  dev: SafeIds.default([]),
  review: SafeIds.default([])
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
