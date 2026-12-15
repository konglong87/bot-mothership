import { readFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { z } from 'zod'
import { isSafeBranchName, protectedMatcher } from './adapters/githost.ts'
import { YunxiaoTokenError, readYunxiaoToken } from './adapters/yunxiao-http.ts'
import { looksLikeProd } from './roles/deploy.ts'

const envName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, '环境名只能用字母、数字、. _ -')

/** 云效接入（Codeup 代码管理 / Flow 流水线共用）。令牌只从环境变量或 0600 文件来，不能写在配置里。 */
const CodeupCfg = z.object({
  /** 服务接入点。默认中心版 https://openapi-rdc.aliyuncs.com；Region 版写实例域名。 */
  baseUrl: z.url().optional(),
  /** 组织 ID。合并 bot 必填；部署 bot 中心版必填，Region 版不写。 */
  organizationId: z.string().min(1).optional(),
  /** 令牌文件（一行，权限 0600）。 */
  tokenFile: z.string().optional(),
  /** 令牌环境变量名，默认 CODEUP_TOKEN（优先于文件）。 */
  tokenEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).optional(),
  timeoutMs: z.number().int().min(1000).optional()
})
export type CodeupConfig = z.infer<typeof CodeupCfg>

const MergeCfg = z.object({
  /**
   * 仓库名（MR 产物里的 repo）→ 测试分支，以及：
   * 本机演练：`path` = 本机裸仓库路径；纯 git 接远端（Codeup 等）：`url` = 远端 git 地址（不要带用户名密码，凭据交给 git 的凭据助手 / ssh；只推测试分支，不用云效令牌）；
   * 接 Codeup 接口（配了 `codeup` 段）：不用 path / url，可选写 `repositoryId` / `projectId`（不写就按路径查）。
   */
  repos: z.record(z.string(), z.object({ path: z.string().min(1).optional(), url: z.string().min(1).optional(), testBranch: z.string().min(1), repositoryId: z.string().min(1).optional(), projectId: z.number().int().positive().optional() })).default({}),
  /** 有这一段就用云效 Codeup 合并（另开 源分支 → 测试分支 的合并请求并合并）；没有就用本机裸仓库。 */
  codeup: CodeupCfg.optional(),
  /** 在内置正式分支清单之外再加的（只能加，不能删内置的）。 */
  protectedBranches: z.array(z.string()).default([]),
  committer: z.object({ name: z.string(), email: z.string() }).optional()
})

const FlowCfg = z.object({
  pipelineId: z.string().regex(/^\d+$/, '流水线 ID 是数字'),
  versionVar: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).optional(),
  extraEnvs: z.record(z.string(), z.string()).optional(),
  /** 运行时选分支：流水线代码源的仓库地址 → 分支（只能是测试分支，正式分支名配置直接被拒）。 */
  branches: z.record(z.string().min(1), z.string().min(1)).optional(),
  runUrlTemplate: z.string().optional(),
  pollMs: z.number().int().min(100).optional(),
  timeoutMs: z.number().int().min(1000).optional(),
  buildNamePattern: z.string().optional(),
  infraNamePattern: z.string().optional(),
  buildPattern: z.string().optional(),
  infraPattern: z.string().optional()
})

const DeployEnvCfg = z.object({
  /** 本机脚本（`command`）或云效 Flow 流水线（`flow`），二选一。 */
  command: z.union([z.string().min(1), z.array(z.string()).min(1)]).optional(),
  flow: FlowCfg.optional(),
  cwd: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  timeoutMs: z.number().int().min(1000).optional(),
  buildExitCodes: z.array(z.number().int()).optional(),
  infraExitCodes: z.array(z.number().int()).optional(),
  buildPattern: z.string().optional(),
  infraPattern: z.string().optional(),
  pipelineUrl: z.string().optional(),
  /** 部署后核对版本：反复 GET `url`（返回 {"sha"|"commit"|"version": …}），等于这次合并提交才算成功。 */
  verify: z.object({ url: z.url(), waitMs: z.number().int().min(0).max(30 * 60_000).optional(), pollMs: z.number().int().min(500).optional() }).optional()
})
/** 主机上登记的部署命令（交付卡的 deploy.kind = command 只能按名字引用这里的，卡里写不了命令本身）。 */
const DeployCommandCfg = z.object({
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
export type DeployCommandConfig = z.infer<typeof DeployCommandCfg>
const DeployCfg = z.object({
  repos: z.record(z.string(), z.object({ env: envName })).default({}),
  envs: z.record(envName, DeployEnvCfg).default({}),
  /** 交付卡能引用的部署命令（名字 → 命令）。 */
  commands: z.record(envName, DeployCommandCfg).default({}),
  /** 有环境用 `flow` 时必填（令牌、接入点、组织 ID）。 */
  codeup: CodeupCfg.optional(),
  lockWaitMs: z.number().int().min(0).optional()
})

const TestCfg = z.object({
  repos: z.record(z.string(), z.object({ env: envName, specRoot: z.string().optional() })).default({}),
  envs: z.record(envName, z.object({ baseUrl: z.url(), versionPath: z.string().startsWith('/').optional() })).default({}),
  /** 交付卡来的仓库用哪个目录放 relay-tests/（不写 = 没有仓库里的测试规格，用母舰的或内置冒烟）。 */
  cardSpecRoot: z.string().optional(),
  artifactsDir: z.string().optional(),
  /** 截图上传到母舰存（契约 7.9，0.7.0 起）；false = 只存本机、写 file:// 链接（本机演练）。 */
  uploadScreenshots: z.boolean().default(true),
  /** 仓库里没有测试步骤文件时，用「测试用例助手」写好、负责人确认过的步骤（母舰里的 test-spec 文档）。authors = 允许写步骤的 bot（母舰记的作者）。 */
  specFromMothership: z.object({ authors: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)).min(1).max(10) }).optional(),
  publicBaseUrl: z.string().optional(),
  stepTimeoutMs: z.number().int().min(100).optional(),
  browser: z.object({ headless: z.boolean().default(true), executablePath: z.string().optional(), /** 内核不让普通用户用命名空间（Chromium 沙箱起不来）时才开；systemd 单元自己已经有沙箱。 */ noSandbox: z.boolean().default(false) }).default({ headless: true, noSandbox: false })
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
  /** 母舰不可达时，交产物 / 推进交接最多重试多久（毫秒，指数退避）。默认 5 分钟。 */
  retryBudgetMs: z.number().int().min(0).default(5 * 60_000),
  push: z.boolean().default(false),
  /** 给母舰报心跳（契约 7.8，每 30 秒）。母舰是旧版（没有接口）时自动静默。 */
  heartbeat: z.boolean().default(true),
  /** 心跳里的实例名（同一个服务下唯一，重启后保持不变）。默认 <role>-1。 */
  instance: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/).optional(),
  /** 锁、日志、截图放这里（默认 ./.relay-bot，相对配置文件）。 */
  stateDir: z.string().default('.relay-bot'),
  merge: MergeCfg.optional(),
  deploy: DeployCfg.optional(),
  test: TestCfg.optional(),
  /**
   * 仓库交付卡（母舰 0.9.1）：从母舰读每个仓库的测试分支 / 部署方式 / 测试地址，热更新，不用改这个文件、不用重启。
   * 有生效的卡就用卡；pin 里的仓库强制用本文件；enabled = false 完全不读卡。主机护栏（正式分支、正式环境、denyPipelineIds）卡改不掉。
   */
  cards: z
    .object({
      enabled: z.boolean().default(true),
      pollMs: z.number().int().min(1000).default(30_000),
      pin: z.array(z.string()).default([]),
      /** 正式环境流水线的编号：卡上出现就不用这张卡，校验也挡（有人逐个确认过也不行）。 */
      denyPipelineIds: z.array(z.string().regex(/^\d{1,20}$/)).default([])
    })
    .default({ enabled: true, pollMs: 30_000, pin: [], denyPipelineIds: [] })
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
    if (config.merge.codeup && !config.merge.codeup.organizationId) throw new ConfigError('merge.codeup 要写 organizationId（云效组织 ID）')
    if (!config.merge.codeup) {
      for (const [repo, r] of Object.entries(config.merge.repos)) {
        if (!r.path === !r.url) throw new ConfigError(`仓库 ${repo}：path（本机裸仓库）和 url（远端 git 地址）要写且只写一个；接 Codeup 接口要配 merge.codeup 段`)
        if (r.url && /^[a-z][a-z0-9+.-]*:\/\/[^/@]*:[^/@]*@/i.test(r.url)) throw new ConfigError(`仓库 ${repo} 的 url 里不能带用户名密码：凭据交给 git 的凭据助手或 ssh`)
        if (r.url && /^[-]/.test(r.url)) throw new ConfigError(`仓库 ${repo} 的 url 不合法`)
      }
    }
    const isProtected = protectedMatcher(config.merge.protectedBranches)
    for (const [repo, r] of Object.entries(config.merge.repos)) {
      if (!isSafeBranchName(r.testBranch)) throw new ConfigError(`仓库 ${repo} 的测试分支名不合法：${r.testBranch}`)
      if (isProtected(r.testBranch)) throw new ConfigError(`仓库 ${repo} 的测试分支 ${r.testBranch} 是正式分支（main / master / 发布分支…），合并 bot 永远不合进去`)
    }
  }
  if (config.deploy) {
    const isProtected = protectedMatcher([])
    for (const [env, e] of Object.entries(config.deploy.envs)) {
      for (const [url, branch] of Object.entries(e.flow?.branches ?? {})) {
        if (!isSafeBranchName(branch)) throw new ConfigError(`deploy.envs.${env}.flow.branches 的分支名不合法：${branch}`)
        if (isProtected(branch)) throw new ConfigError(`deploy.envs.${env}.flow.branches：${url} 的分支 ${branch} 是正式分支（main / master / 发布分支…），部署 bot 只部署测试分支`)
        if (/^[a-z][a-z0-9+.-]*:\/\/[^/@]*:[^/@]*@/i.test(url)) throw new ConfigError(`deploy.envs.${env}.flow.branches 的仓库地址里不能带用户名密码`)
      }
      if (!!e.command === !!e.flow) throw new ConfigError(`deploy.envs.${env}：command（本机脚本）和 flow（云效流水线）要写且只写一个`)
      if (e.flow && !config.deploy.codeup) throw new ConfigError(`deploy.envs.${env} 用了 flow，要配 deploy.codeup 段（令牌、接入点）`)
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

/** 云效令牌（只从环境变量或 0600 文件读，每次现读）；缺失 / 权限太宽 → ConfigError。 */
export function readCodeupToken(cfg: CodeupConfig, dir: string, env: NodeJS.ProcessEnv = process.env): string {
  try {
    return readYunxiaoToken({ tokenFile: cfg.tokenFile, tokenEnv: cfg.tokenEnv }, p => resolveIn(dir, p), env)
  } catch (error) {
    if (error instanceof YunxiaoTokenError) throw new ConfigError(error.message)
    throw error
  }
}

/** 这份配置用到的云效接入（没有就空）。 */
export const codeupOf = (config: RelayConfig): CodeupConfig | undefined => (config.role === 'merge' ? config.merge?.codeup : config.role === 'deploy' ? config.deploy?.codeup : undefined)
