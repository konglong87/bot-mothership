import { readFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { z } from 'zod'
import { isSafeBranchName, protectedMatcher } from './adapters/githost.ts'
import { looksLikeProd } from './roles/deploy.ts'

const envName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, '环境名只能用字母、数字、. _ -')

const MergeCfg = z.object({
  /** 仓库名（MR 产物里的 repo）→ 本机裸仓库路径 + 测试分支。 */
  repos: z.record(z.string(), z.object({ path: z.string().min(1), testBranch: z.string().min(1) })),
  /** 在内置正式分支清单之外再加的（只能加，不能删内置的）。 */
  protectedBranches: z.array(z.string()).default([]),
  committer: z.object({ name: z.string(), email: z.string() }).optional()
})

const DeployEnvCfg = z.object({
  command: z.union([z.string().min(1), z.array(z.string()).min(1)]),
  cwd: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  timeoutMs: z.number().int().min(1000).optional(),
  buildExitCodes: z.array(z.number().int()).optional(),
  infraExitCodes: z.array(z.number().int()).optional(),
  buildPattern: z.string().optional(),
  infraPattern: z.string().optional(),
  pipelineUrl: z.string().optional()
})
const DeployCfg = z.object({
  repos: z.record(z.string(), z.object({ env: envName })),
  envs: z.record(envName, DeployEnvCfg),
  lockWaitMs: z.number().int().min(0).optional()
})

const TestCfg = z.object({
  repos: z.record(z.string(), z.object({ env: envName, specRoot: z.string().optional() })),
  envs: z.record(envName, z.object({ baseUrl: z.url(), versionPath: z.string().startsWith('/').optional() })),
  artifactsDir: z.string().optional(),
  publicBaseUrl: z.string().optional(),
  stepTimeoutMs: z.number().int().min(100).optional(),
  browser: z.object({ headless: z.boolean().default(true), executablePath: z.string().optional() }).default({ headless: true })
})

export const ConfigSchema = z.object({
  mothership: z.object({
    url: z.url(),
    /** 令牌文件（一行，mss_ 开头）。优先用环境变量 RELAY_BOT_TOKEN；令牌不写进配置文件。 */
    tokenFile: z.string().optional()
  }),
  role: z.enum(['merge', 'deploy', 'test']),
  /** 本服务在母舰里的名字（服务令牌名），合并产物的 `by` 写它。默认 relay-<role>。 */
  serviceName: z.string().min(1).optional(),
  pollMs: z.number().int().min(1000).default(15_000),
  timeoutMs: z.number().int().min(1000).default(10 * 60_000),
  push: z.boolean().default(false),
  /** 锁、日志、截图放这里（默认 ./.relay-bot，相对配置文件）。 */
  stateDir: z.string().default('.relay-bot'),
  merge: MergeCfg.optional(),
  deploy: DeployCfg.optional(),
  test: TestCfg.optional()
})
export type RelayConfig = z.infer<typeof ConfigSchema>

export class ConfigError extends Error {}

/** 读配置并做静态检查。正式分支 / 正式环境名出现在配置里直接拒绝。 */
export function loadConfig(path: string): { config: RelayConfig; dir: string } {
  const file = resolve(path)
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new ConfigError(`读不了配置文件 ${file}：${(error as Error).message}`)
  }
  if (raw && typeof raw === 'object' && ('token' in raw || 'mothership' in raw && typeof (raw as { mothership?: unknown }).mothership === 'object' && 'token' in ((raw as { mothership: object }).mothership))) {
    throw new ConfigError('配置文件里不能写令牌：用环境变量 RELAY_BOT_TOKEN 或 mothership.tokenFile')
  }
  const parsed = ConfigSchema.safeParse(raw)
  if (!parsed.success) throw new ConfigError(`配置不对：${parsed.error.issues.map(i => `${i.path.join('.') || '(根)'} ${i.message}`).join('；')}`)
  const config = parsed.data
  const section = config[config.role]
  if (!section) throw new ConfigError(`role 是 ${config.role}，但配置里没有 ${config.role} 段`)

  if (config.merge) {
    const isProtected = protectedMatcher(config.merge.protectedBranches)
    for (const [repo, r] of Object.entries(config.merge.repos)) {
      if (!isSafeBranchName(r.testBranch)) throw new ConfigError(`仓库 ${repo} 的测试分支名不合法：${r.testBranch}`)
      if (isProtected(r.testBranch)) throw new ConfigError(`仓库 ${repo} 的测试分支 ${r.testBranch} 是正式分支（main / master / 发布分支…），合并 bot 永远不合进去`)
    }
  }
  for (const [where, envs] of [['deploy', config.deploy && Object.values(config.deploy.repos).map(r => r.env)], ['test', config.test && Object.values(config.test.repos).map(r => r.env)]] as const) {
    for (const e of envs ?? []) if (looksLikeProd(e)) throw new ConfigError(`${where} 段里的环境 ${e} 看起来是正式环境，bot 链路不碰正式环境`)
  }
  return { config, dir: dirname(file) }
}

export const resolveIn = (dir: string, p: string): string => (isAbsolute(p) ? p : resolve(dir, p))

/** 令牌：环境变量 RELAY_BOT_TOKEN 优先，其次 tokenFile。必须是服务令牌（mss_ 开头）。 */
export function readToken(config: RelayConfig, dir: string, env: NodeJS.ProcessEnv = process.env): string {
  let t = env.RELAY_BOT_TOKEN?.trim()
  if (!t && config.mothership.tokenFile) {
    try {
      t = readFileSync(resolveIn(dir, config.mothership.tokenFile), 'utf8').trim()
    } catch (error) {
      throw new ConfigError(`读不了令牌文件：${(error as NodeJS.ErrnoException).code ?? 'error'}`)
    }
  }
  if (!t) throw new ConfigError('没有令牌：设环境变量 RELAY_BOT_TOKEN，或在配置里写 mothership.tokenFile')
  if (!t.startsWith('mss_')) throw new ConfigError('令牌不是服务令牌（应以 mss_ 开头；用 `bot-mothership service token create` 发）')
  return t
}
