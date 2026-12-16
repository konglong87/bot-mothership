import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseBranding } from './branding.ts'
import type { Brand } from './branding.ts'
import { SECRET_NAME, defaultSecretName, discoverApiUrl } from './dsfiles.ts'

/**
 * 插件配置（profile 的 cordis.patch.yml 里 `mothership` 这一行的 config）。全部可以不写：不写 mothershipUrl 和 bindings 时，
 * 成员在「接入母舰」页面里接入（接入结果存在 stateDir 里）；写了就以这里为准。其余项都有默认值。
 *
 *   mothershipUrl: https://mothership.example.com
 *   stateDir: ~/.dsh/mothership            # 默认 $DSH_HOME/mothership（没设 DSH_HOME 就是 ~/.dsh/mothership）
 *   dsBot:
 *     home: ~/.dsh/bot                     # DS Bot 数据目录（journal、secrets.json、state.json 在这里）；默认 $DSH_HOME/bot
 *     apiUrl: http://127.0.0.1:17830       # DS Bot 本机 API
 *     apiTokenEnv: DS_BOT_API_TOKEN        # 令牌来源二选一：环境变量名 …
 *     apiTokenFile: ~/.dsh/mothership/ds-bot-api.token   # … 或文件（默认这个）。需要 read、message、memory:write 三个权限
 *   bindings:
 *     - localBotId: 审核员                 # DS Bot 里的 bot（id 或名字）
 *       motherBotId: review-alice          # 母舰里的 bot id
 *       tokenSecret: MOTHERSHIP_TOKEN_REVIEW_ALICE   # 可选。令牌在 DS Bot Secrets 里的名字（能力里写 ${DSH_SECRET_<名字>}）；默认 MOTHERSHIP_TOKEN_<母舰 bot id 大写>，和 login 命令的默认值一致
 *       capability: mothership             # 可选，默认 mothership。能力名 = 模型看到的工具前缀 mcp__mothership__*；多个绑定要不同
 *   teamBinding: 审核员                    # 哪个绑定负责团队记忆同步（默认第一个）
 *   branding:                              # 可选：放进成员对话里的产品名和对 bot 的叫法。不写就取母舰的 GET /v1/branding，再没有就用默认（母舰 / 助手）
 *     name: 星河                           # 「母舰公告」里的「母舰」
 *     botTerm: 小伙伴                      # 「向你的助手提了一个问题」里的「助手」
 *   logFile: ~/.dsh/mothership/plugin.log  # 插件日志（JSON 行，超过 2 MB 轮转成 .1）；false = 不写文件
 *   promptLog:                             # 会话日志（成员亲手打的字和 AI 的最终回复上传母舰；AI 回复要母舰支持且管理员开着；周总结只用成员的话）
 *     enabled: true                        # 默认开；设成 false = 这台电脑完全不读不传（成员也可在「接入母舰」页面自己关）
 *     intervalMs: 30000                    # 多久读一次会话文件
 *   wake / memory / token / janitor / push  见 DEFAULT_SETTINGS
 */

export interface BindingConfig {
  localBotId: string
  motherBotId: string
  tokenSecret: string
  capability: string
}

export interface Settings {
  wake: { coalesceMs: number; maxPerMinute: number; waitSeconds: number; rewakeCooldownMs: number; maxWakesPerMessage: number; maxNoticeWakesPerMessage: number; notice: 'chat' | 'off'; broadcast: 'chat' | 'off' }
  memory: { personal: boolean; team: boolean; intervalMs: number; teamPullIntervalMs: number; proposalCheckMs: number; proposeExisting: boolean }
  /** refreshBeforeMs = null：自动（剩下的寿命不到 1/3 或不到 7 天，取小的那个）。 */
  token: { refreshBeforeMs: number | null; checkIntervalMs: number }
  janitor: { intervalMs: number; staleRunMs: number }
  /**
   * 健康上报：intervalMs = 定时多久一次；activityMs = 每次唤醒 / 通知之后多久内补报一次（去抖，一段时间里的多次只报一次）。
   * 版本号自动取：DSH 先看 DSH_VERSION 环境变量，再读它自己的 package.json；ds-bot 先问本机 API 的 /v1/health，再读 profile 里 node_modules/ds-bot 的 package.json；
   * 读不到才用配置里的 dsh / dsBot（不填就上报空）。
   */
  health: { intervalMs: number; settleMs: number; activityMs: number; dsh: string; dsBot: string }
  push: { backoffInitialMs: number; backoffMaxMs: number; leaseHeldWaitMs: number }
  /**
   * 启动时等 DS Bot 本机 API 可用（插件常比它先起来）：从 retryInitialMs 起指数退避、单次最长 retryMaxMs，总共最多等 waitMs；
   * 等待期间不报 error、不算失败，API 一可用就把记忆同步等补跑一次。等满了还连不上才按真的出错处理。
   */
  dsApi: { retryInitialMs: number; retryMaxMs: number; waitMs: number }
  /** 名录资料同步：连上母舰时和之后每 intervalMs 比较一次 DS Bot 里的名字 / 头像 / 说明，变了就同步到母舰（不需要审批）。 */
  profile: { intervalMs: number }
  /**
   * 会话日志：把成员亲手对 bot 打的字、以及 AI 对这些话的最终回复（精简版）上传到母舰，供管理员做周总结和按会话排查问题。enabled 默认 true（成员可在「接入母舰」页面自己关）；
   * intervalMs = 多久读一次会话文件；sessionsDir 空 = <DSH_HOME>/sessions。只在验证过的 DS Bot 版本上读（VERIFIED_DS_BOT）。
   */
  promptLog: { enabled: boolean; intervalMs: number; sessionsDir: string }
  /**
   * 诊断上报（1.4.0，见 diagnostics.ts）：把插件运行日志里的 warn / error 事件上传给母舰，仅管理员可见，后台可以全局关。
   * minIntervalMs = 同一个 bot 两次自动上传之间最少隔多久（默认 10 分钟）。这里没有「关闭」开关：关闭由母舰管理员在后台统一设置。
   */
  diagnostics: { minIntervalMs: number }
  credentialPollMs: number
  mirrorCheckMs: number
  /** DS Bot 本机 API 还没起来时，隔多久再试着把令牌写进 Secrets。 */
  mirrorRetryMs: number
}

export const DEFAULT_SETTINGS: Settings = {
  wake: { coalesceMs: 80, maxPerMinute: 6, waitSeconds: 60, rewakeCooldownMs: 45_000, maxWakesPerMessage: 5, maxNoticeWakesPerMessage: 1, notice: 'chat', broadcast: 'chat' },
  memory: { personal: true, team: true, intervalMs: 30_000, teamPullIntervalMs: 300_000, proposalCheckMs: 10_000, proposeExisting: false },
  token: { refreshBeforeMs: null, checkIntervalMs: 60_000 },
  janitor: { intervalMs: 600_000, staleRunMs: 1_800_000 },
  health: { intervalMs: 300_000, settleMs: 20_000, activityMs: 30_000, dsh: '', dsBot: '' },
  push: { backoffInitialMs: 500, backoffMaxMs: 30_000, leaseHeldWaitMs: 15_000 },
  dsApi: { retryInitialMs: 1_000, retryMaxMs: 15_000, waitMs: 180_000 },
  profile: { intervalMs: 600_000 },
  promptLog: { enabled: true, intervalMs: 30_000, sessionsDir: '' },
  diagnostics: { minIntervalMs: 600_000 },
  credentialPollMs: 5_000,
  mirrorCheckMs: 600_000,
  mirrorRetryMs: 5_000
}

export interface ResolvedConfig {
  /** 配置（cordis.patch.yml）里写了 mothershipUrl 和 bindings = true；都没写 = false：等成员在「接入母舰」页面里接入（接入结果存在 stateDir 里）。 */
  configured: boolean
  /** 没配置时是空串。 */
  mothershipUrl: string
  stateDir: string
  dsHome: string
  /** apiUrlGiven：配置里明写了 apiUrl（没写就由运行时按 DS Bot 数据目录里的 api-endpoint.json 找，找不到才用默认）。 */
  dsBot: { apiUrl: string; apiUrlGiven: boolean; /** 现在该用的地址：明写的就用明写的，否则每次按 DS Bot 数据目录里的 api-endpoint.json 找（DS Bot 比插件晚起来、端口换了都跟得上），找不到用默认。 */ apiUrlNow: () => string; apiTokenGiven: boolean; apiToken: () => string }
  bindings: BindingConfig[]
  teamBinding: string | undefined
  /** 配置里写的品牌文字（可以是空对象）。 */
  branding: Brand
  /** 插件自己的日志文件（JSON 行）；null = 不写文件。 */
  logFile: string | null
  settings: Settings
}

export const DEFAULT_DS_API = 'http://127.0.0.1:17830'

export class ConfigError extends Error {
  constructor(message: string) {
    super(`母舰插件配置有误：${message}`)
    this.name = 'ConfigError'
  }
}

export const expandHome = (p: string): string => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p)

/** 状态目录和 DS Bot 数据目录的默认位置。 */
export function defaultDirs(env: NodeJS.ProcessEnv, overrides: { stateDir?: string; dsHome?: string } = {}): { stateDir: string; dsHome: string } {
  const dshHome = env.DSH_HOME ? expandHome(env.DSH_HOME) : join(homedir(), '.dsh')
  return { stateDir: expandHome(overrides.stateDir ?? join(dshHome, 'mothership')), dsHome: expandHome(overrides.dsHome ?? join(dshHome, 'bot')) }
}

export function tokenReader(opts: { env?: string; file?: string }, envVars: NodeJS.ProcessEnv): () => string {
  return () => {
    const value = opts.env ? envVars[opts.env] : readFileSync(expandHome(opts.file!), 'utf8')
    const token = (value ?? '').trim()
    if (!token) throw new Error(opts.env ? `环境变量 ${opts.env} 是空的（DS Bot 本机 API 令牌）` : `${opts.file} 是空的（DS Bot 本机 API 令牌）`)
    return token
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function section<K extends keyof Settings>(raw: unknown, key: K, base: Settings[K]): Settings[K] {
  const given = isObj(raw) ? raw[key] : undefined
  if (given === undefined) return base
  if (!isObj(given)) throw new ConfigError(`${String(key)} 要是一个对象`)
  const merged: Record<string, unknown> = { ...(base as object) }
  for (const [k, v] of Object.entries(given)) {
    if (!(k in merged)) throw new ConfigError(`${String(key)}.${k} 不是认识的选项（有：${Object.keys(merged).join('、')}）`)
    const want = merged[k] === null ? 'number' : typeof merged[k]
    if (typeof v !== want && !(merged[k] === null && v === null)) throw new ConfigError(`${String(key)}.${k} 要是 ${want}`)
    merged[k] = v
  }
  return merged as Settings[K]
}

export function parseConfig(raw: unknown, env: NodeJS.ProcessEnv = process.env): ResolvedConfig {
  if (!isObj(raw)) throw new ConfigError('config 要是一个对象')
  const mothershipUrl = typeof raw.mothershipUrl === 'string' ? raw.mothershipUrl.trim().replace(/\/+$/, '') : ''
  // 两项都没写 = 还没接入，不报错：进入「待接入」，由「接入母舰」页面写入；只写了一项才是配置有误
  const configured = raw.mothershipUrl !== undefined || raw.bindings !== undefined
  if (configured && !/^https?:\/\//.test(mothershipUrl)) throw new ConfigError('mothershipUrl 要写成 http(s)://…')
  const dirs = defaultDirs(env, { ...(typeof raw.stateDir === 'string' ? { stateDir: raw.stateDir } : {}) })
  const ds = isObj(raw.dsBot) ? raw.dsBot : {}
  const dsHome = expandHome(typeof ds.home === 'string' ? ds.home : dirs.dsHome)
  const apiTokenEnv = typeof ds.apiTokenEnv === 'string' ? ds.apiTokenEnv : undefined
  const apiTokenFile = typeof ds.apiTokenFile === 'string' ? ds.apiTokenFile : join(dirs.stateDir, 'ds-bot-api.token')
  if (configured && (!Array.isArray(raw.bindings) || raw.bindings.length === 0)) throw new ConfigError('bindings 至少要有一个：[{ localBotId, motherBotId }]')
  const bindings = (configured ? (raw.bindings as unknown[]) : []).map((b, i): BindingConfig => {
    if (!isObj(b)) throw new ConfigError(`bindings[${i}] 要是一个对象`)
    for (const f of ['localBotId', 'motherBotId'] as const) if (typeof b[f] !== 'string' || !(b[f] as string).trim()) throw new ConfigError(`bindings[${i}].${f} 必填`)
    const tokenSecret = typeof b.tokenSecret === 'string' ? b.tokenSecret : defaultSecretName((b.motherBotId as string).trim())
    if (!SECRET_NAME.test(tokenSecret)) throw new ConfigError(`bindings[${i}].tokenSecret「${tokenSecret}」不合法：要 A-Z 开头，只含大写字母数字下划线，最长 64`)
    const capability = typeof b.capability === 'string' ? b.capability : 'mothership'
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(capability)) throw new ConfigError(`bindings[${i}].capability「${capability}」不合法：[A-Za-z0-9_-]{1,32}`)
    return { localBotId: (b.localBotId as string).trim(), motherBotId: (b.motherBotId as string).trim(), tokenSecret, capability }
  })
  for (const [field, label] of [['localBotId', '本机 bot'], ['motherBotId', '母舰 bot'], ['tokenSecret', 'tokenSecret'], ['capability', '能力名']] as const) {
    const seen = new Set<string>()
    for (const b of bindings) {
      if (seen.has(b[field])) throw new ConfigError(`${label}「${b[field]}」在多个绑定里重复了${field === 'capability' ? '（一个 DS Bot 里能力名是全局唯一的：多个绑定要给不同的 capability）' : ''}`)
      seen.add(b[field])
    }
  }
  const teamBinding = typeof raw.teamBinding === 'string' ? raw.teamBinding : bindings[0]?.localBotId
  if (configured && !bindings.some(b => b.localBotId === teamBinding)) throw new ConfigError(`teamBinding「${teamBinding}」不在 bindings 里`)
  const settings: Settings = {
    wake: section(raw, 'wake', DEFAULT_SETTINGS.wake),
    memory: section(raw, 'memory', DEFAULT_SETTINGS.memory),
    token: section(raw, 'token', DEFAULT_SETTINGS.token),
    janitor: section(raw, 'janitor', DEFAULT_SETTINGS.janitor),
    health: section(raw, 'health', DEFAULT_SETTINGS.health),
    push: section(raw, 'push', DEFAULT_SETTINGS.push),
    profile: section(raw, 'profile', DEFAULT_SETTINGS.profile),
    dsApi: section(raw, 'dsApi', DEFAULT_SETTINGS.dsApi),
    promptLog: section(raw, 'promptLog', DEFAULT_SETTINGS.promptLog),
    diagnostics: section(raw, 'diagnostics', DEFAULT_SETTINGS.diagnostics),
    credentialPollMs: typeof raw.credentialPollMs === 'number' ? raw.credentialPollMs : DEFAULT_SETTINGS.credentialPollMs,
    mirrorCheckMs: typeof raw.mirrorCheckMs === 'number' ? raw.mirrorCheckMs : DEFAULT_SETTINGS.mirrorCheckMs,
    mirrorRetryMs: typeof raw.mirrorRetryMs === 'number' ? raw.mirrorRetryMs : DEFAULT_SETTINGS.mirrorRetryMs
  }
  if (settings.wake.notice !== 'chat' && settings.wake.notice !== 'off') throw new ConfigError('wake.notice 只能是 chat 或 off')
  if (settings.wake.broadcast !== 'chat' && settings.wake.broadcast !== 'off') throw new ConfigError('wake.broadcast 只能是 chat 或 off')
  const apiUrlText = (typeof ds.apiUrl === 'string' ? ds.apiUrl : DEFAULT_DS_API).replace(/\/+$/, '')
  return {
    configured,
    mothershipUrl,
    stateDir: dirs.stateDir,
    dsHome,
    dsBot: { apiUrl: (typeof ds.apiUrl === 'string' ? ds.apiUrl : DEFAULT_DS_API).replace(/\/+$/, ''), apiUrlGiven: typeof ds.apiUrl === 'string', apiUrlNow: () => (typeof ds.apiUrl === 'string' ? apiUrlText : (discoverApiUrl(dsHome) ?? apiUrlText)), apiTokenGiven: apiTokenEnv !== undefined || typeof ds.apiTokenFile === 'string', apiToken: tokenReader({ ...(apiTokenEnv ? { env: apiTokenEnv } : { file: apiTokenFile }) }, env) },
    bindings,
    teamBinding,
    branding: parseBranding(raw.branding),
    logFile: raw.logFile === false ? null : expandHome(typeof raw.logFile === 'string' ? raw.logFile : join(dirs.stateDir, 'plugin.log')),
    settings
  }
}
