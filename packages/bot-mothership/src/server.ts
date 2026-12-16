import { createReadStream, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { LATEST_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/sdk/types.js'
import { createCollab } from './collab/collab.ts'
import type { Collab } from './collab/collab.ts'
import type { CollabConfig } from './collab/config.ts'
import { canRead, readArtifact, routeAfterPut } from './collab/collab.ts'
import { relayAfterTransition, relayGuardLate, relaySweep } from './collab/relay.ts'
import { ArtifactFormatSchema, ArtifactTypeSchema, CollabError, HandoffStateSchema, MrRefSchema, ROLES, tryParseRef } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import { dirname, join as joinPath, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { AdminTokens } from './admin-auth.ts'
import { makeClientIp } from './client-ip.ts'
import type { BootstrapAdmin } from './admin-auth.ts'
import { createAdminHandler } from './admin-api.ts'
import { Broadcasts } from './broadcast.ts'
import type { Branding } from './branding.ts'
import { ANONYMOUS, MothershipAudit } from './audit.ts'
import { DeviceLogin } from './device-login.ts'
import type { DeviceLimits } from './device-login.ts'
import { Directory } from './directory.ts'
import { HandoffDispatcher } from './dispatcher.ts'
import { dispatchFacts } from './dispatch.ts'
import { JournalStore, MAX_ROWS_PER_PUSH } from './journal-store.ts'
import { KillSwitch, pausedOf } from './kill.ts'
import type { KillChange } from './kill.ts'
import { LimitSettings } from './limit-settings.ts'
import { NewBotDefaults } from './new-bot-defaults.ts'
import { ViewSettings } from './view-settings.ts'
import { DIAG_MAX_BODY, Diagnostics, DiagnosticsError, sanitizeReport } from './diagnostics.ts'
import { BrandingSettings, DEFAULT_BRAND_NAME } from './branding-settings.ts'
import { Invites } from './invites.ts'
import type { InviteLimits } from './invites.ts'
import { JOIN_ASSETS, JOIN_CSP, JOIN_PATH, pluginPackage, readJoinAsset, renderJoinPage } from './join-page.ts'
import { People } from './people.ts'
import { Mailbox } from './mailbox.ts'
import { Profiles } from './profile.ts'
import { DEFAULT_MINE_LIMIT, MAX_MINE_LIMIT, PromptLog } from './prompt-log.ts'
import { PromptSummaries, summaryConfigFromEnv } from './prompt-summary.ts'
import type { SummaryConfig } from './prompt-summary.ts'
import { Social } from './social.ts'
import type { Limits } from './mailbox.ts'
import { buildMcpServer, toolsFor } from './mcp.ts'
import { MemorySnapshots, handleMemorySnapshotRequest, splitSettingsPatch } from './memory-snapshots.ts'
import { JoinSettings } from './join-settings.ts'
import { createPanel, registerPanelAction } from './panel.ts'
import type { FormSpec } from './panel.ts'
import { configurePanelActions, readableSummary, setLeadTaskCreator } from './panel-actions.ts'
import { TaskService } from './collab/tasks.ts'
import { LEAD_TOOL_NAMES, candidatesFromDispatch, isLeadBot, leadsFromRegistry, taskPanelActions } from './collab/task-tools.ts'
import { TemplateSettings } from './collab/template-settings.ts'
import { reposFromRelayTags } from './task-repos.ts'
import { CAPABILITY_HEALTH } from './model.ts'
import type { BotRow, CapabilityHealth, HealthReport } from './model.ts'
import { Registry, TOKEN_GRACE_MS } from './registry.ts'
import { RelaySettings } from './relay-settings.ts'
import { DeliveryCards } from './delivery-cards.ts'
import { ServiceTokens } from './service-auth.ts'
import type { ServiceCap } from './service-auth.ts'
import { WorkItemReports } from './reports.ts'
import { RelayHub } from './relay-hub.ts'
import { Attachments, attachmentRefs } from './attachments.ts'
import { Heartbeats } from './heartbeats.ts'
import { reviewPending } from './review-pending.ts'
import type { ActionInput } from './relay-hub.ts'
import { SqliteStore } from './store/sqlite.ts'
import type { MothershipStore } from './store/types.ts'
import { BotRepos } from './bot-repos.ts'
import { TeamMemory } from './team-memory.ts'
import { WakeReports } from './wake-report.ts'
import type { TeamMemoryLimits } from './team-memory.ts'

export interface MothershipOptions {
  /** SQLite 文件：令牌表、租约、邮箱、熔断、记忆同步都在这一个文件里。给了 store 就不用这个。 */
  dbPath?: string
  /** 自己提供存储实现（以后换 MySQL 就从这里传进来）。 */
  store?: MothershipStore
  /** 协作层配置（产物目录、审计路径、负责人、合并人名单、测试仓库）。其中 bots 名单会被注册表覆盖。 */
  collab: CollabConfig
  /** 0 = 随机端口（测试用）。 */
  port?: number
  /** 监听地址，默认 127.0.0.1（只有本机能连）。放进容器或要给别的机器用时才改，前面要有做 TLS 的反向代理（令牌是明文 Bearer）。 */
  host?: string
  /** 除 127.0.0.1:端口 和 localhost:端口 之外还接受的 Host 头（挡 DNS 重绑定）。 */
  extraHosts?: string[]
  /** 可信代理（单个 IP 或 CIDR；配置文件 mothership.trustProxy / 环境变量 MOTHERSHIP_TRUST_PROXY）：对端在列表里才读 X-Forwarded-For / X-Real-IP 当来源地址。默认空 = 不信任，来源就是连接的对端。 */
  trustProxy?: string[]
  now?: () => Date
  /** 租约有效期，常驻实例要在这之内续租（推送通道的心跳会自动续）。 */
  leaseTtlMs?: number
  heartbeatMs?: number
  scanIntervalMs?: number
  /** 接力环节超时扫描并在后台维护循环里（周期 = sweepIntervalMs，默认 5 秒）；0 = 不扫（测试里手动调 relaySweep）。 */
  relaySweepMs?: number
  /** 「需要人」的提醒 / 升级 / 早间汇总扫描的间隔（毫秒，默认 30 秒）。 */
  hubSweepMs?: number
  sweepIntervalMs?: number
  /** 会话日志的后台维护（清理过期的、到点生成周报）多久看一次，默认 60 秒；0 = 不跑（测试里手动调）。 */
  promptMaintainMs?: number
  /** 任务树后台扫描间隔（毫秒，默认 10 秒）。 */
  taskTickMs?: number
  /** 每周总结用的模型接口（OpenAI 兼容）。不给就读环境变量 MOTHERSHIP_SUMMARY_BASE_URL / _API_KEY / _MODEL；false = 不用模型（只出统计摘要）。密钥不会进日志、审计、周报。 */
  promptSummary?: SummaryConfig | false
  /** 总结用的 fetch（测试里注入）。 */
  promptSummaryFetch?: typeof fetch
  /** 周一几点（服务器本地时间）出上周的总结，默认 8。 */
  promptSummaryHour?: number
  limits?: Partial<Limits>
  /** 管理员收件箱：举报、自动隔离这类要管理员看的通知发给谁（人的名字，默认 admin；配置文件 mothership.adminInbox）。 */
  adminInbox?: string
  /** 设备码登录的期限和限速（测试里改小）。 */
  deviceLimits?: Partial<DeviceLimits>
  /** 邀请码兑换的限速（测试里改小）。 */
  inviteLimits?: Partial<InviteLimits>
  /** 对外的母舰地址（邀请链接 `<地址>/join/<code>` 用）；不填就按请求的 Host 推出来。放在反向代理后面、用域名访问时填，例如 https://mothership.example.com */
  publicUrl?: string
  /** 「下载插件」：本地插件包（.tgz）的路径（配置文件 mothership.pluginPackagePath）；配了且文件在，/join 页就有「下载插件」按钮，GET /join/plugin.tgz 提供下载。 */
  pluginPackagePath?: string
  /** 团队记忆审批人（配置文件 mothership.memoryApprovers）：只有他们能在命令行批准 / 拒绝 bot 写的提议。命令行批准那一边自己读配置，服务这边只在这里用来展示和校验。 */
  memoryApprovers?: string[]
  teamMemory?: Partial<TeamMemoryLimits>
  /** 品牌（配置文件 mothership.branding）：bot 用 GET /v1/branding 读，管理后台按它显示名字、logo、主色调。不填 = 空对象 = 现在的样子。 */
  branding?: Branding
  /** 新 bot 默认的名录可见范围（配置文件 mothership.newBotDirectory；管理员在后台改的优先）。 */
  newBotDirectory?: 'team' | 'role' | 'hidden'
  /** 管理员看消息正文 / 文件内容 / 会话日志正文要不要填理由（配置文件 mothership.viewReasonOptional；后台「设置」里改的优先）。默认 true = 测试期免填，审计照写。 */
  viewReasonOptional?: boolean
  /** 管理页面目录（默认包内的 admin-ui/public）；目录不存在就没有 /admin/ 页面，但 /admin/v1 接口照常。 */
  adminWebDir?: string
  /** 允许嵌入管理页面的网页来源（见 admin-api 的 frameAncestors）。 */
  adminFrameAncestors?: string[]
  /** 每个请求一行日志（方法、路径、协议版本头、JSON-RPC 方法、状态码、认证的 bot），排查客户端协商用；不记请求体和令牌。 */
  trace?: (line: string) => void
  /** 首次启动建管理员（环境变量 MOTHERSHIP_BOOTSTRAP_ADMIN_*，命令行读好传进来）：库里还没有管理员才建，之后忽略。 */
  bootstrapAdmin?: BootstrapAdmin
  /** 启动时的一次性说明（建了管理员、忽略了引导变量）；不给就不输出。 */
  log?: (line: string) => void
}

export interface Mothership {
  url: string
  port: number
  collab: Collab
  store: MothershipStore
  registry: Registry
  mailbox: Mailbox
  broadcasts: Broadcasts
  profiles: Profiles
  social: Social
  journal: JournalStore
  promptLog: PromptLog
  promptSummaries: PromptSummaries
  audit: MothershipAudit
  dispatcher: HandoffDispatcher
  deviceLogin: DeviceLogin
  directory: Directory
  teamMemory: TeamMemory
  wakeReports: WakeReports
  kill: KillSwitch
  adminTokens: AdminTokens
  serviceTokens: ServiceTokens
  relaySettings: RelaySettings
  botRepos: BotRepos
  relayHub: RelayHub
  /** 仓库交付卡（0.9.1）。 */
  deliveryCards: DeliveryCards
  attachments: Attachments
  heartbeats: Heartbeats
  tasks: TaskService
  /** 把注册表里各角色的 bot 同步进协作层配置（路由和交接权限都读它）。 */
  refreshRoles: () => Promise<void>
  close: () => Promise<void>
}

/** 管理页面默认位置：包目录下的 admin-ui/public（从 src/ 直接跑和从 lib/ 跑，相对位置一样）。 */
const defaultAdminWebDir = (): string => resolvePath(dirname(fileURLToPath(import.meta.url)), '..', 'admin-ui', 'public')

const PACKAGE_VERSION = ((): string => {
  try {
    return (JSON.parse(readFileSync(resolvePath(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')) as { version?: string }).version ?? 'unknown'
  } catch {
    return 'unknown'
  }
})()

/** 门铃（SSE）心跳间隔：要明显小于常见反向代理的 60 秒读超时（nginx proxy_read_timeout 默认 60 秒）。 */
export const DEFAULT_HEARTBEAT_MS = 15_000
const MAX_BODY_BYTES = 1_000_000
/** 没登录就能调的接口（设备码）只收很小的请求体。 */
const MAX_PUBLIC_BODY_BYTES = 16_384
/** 登录请求带头像（data:image，解码后最大 64 KB，base64 后约 87 KB）：放宽到 128 KB。 */
const MAX_DEVICE_START_BYTES = 131_072
/** 会话日志上传：一次最多 200 条、每条最多 2000 字（汉字 3 字节），比普通请求体大一点。 */
const MAX_PROMPTS_BODY_BYTES = 2_500_000
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{1,100}$/

/** 业务错误码 → HTTP 状态和 error 字符串（给新增的 REST 接口用；其余错误还是 500）。 */
const API_ERRORS: Record<string, { status: number; error: string }> = {
  BAD_INPUT: { status: 400, error: 'bad_request' },
  UNSUPPORTED_SPACE: { status: 400, error: 'unsupported_space' },
  NOT_ALLOWED: { status: 403, error: 'forbidden' },
  RATE_LIMITED: { status: 429, error: 'rate_limited' },
  INVITE_INVALID: { status: 404, error: 'invalid_invite' },
  INVITE_USED: { status: 410, error: 'invite_used' },
  INVITE_EXPIRED: { status: 410, error: 'invite_expired' },
  INVITE_REVOKED: { status: 410, error: 'invite_revoked' },
  PERSON_NAME_REQUIRED: { status: 400, error: 'person_name_required' },
  APPLY_DISABLED: { status: 403, error: 'apply_disabled' },
  APPLY_FULL: { status: 429, error: 'apply_full' },
  BOT_ID_TAKEN: { status: 409, error: 'bot_id_taken' },
  QUOTA_EXCEEDED: { status: 429, error: 'quota_exceeded' },
  IDEMPOTENCY_CONFLICT: { status: 409, error: 'idempotency_conflict' },
  BAD_ROLE: { status: 400, error: 'bad_request' },
  PROMPT_LOG_DISABLED: { status: 403, error: 'prompt_log_disabled' },
  UNKNOWN_BOT: { status: 404, error: 'not_found' },
  TRUST_ROLE_MISMATCH: { status: 400, error: 'bad_request' }
}
const INSTANCE_RE = /^[A-Za-z0-9._-]{1,64}$/
const SYSTEM: Ctx = { actor: { kind: 'bot', id: 'mothership' } }

class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function readBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > maxBytes) throw new HttpError(413, '请求体太大')
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

const json = (res: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(value))
}

async function readBytes(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > maxBytes) throw new HttpError(413, '请求体太大')
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

async function readJson(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  try {
    return JSON.parse(await readBody(req, maxBytes))
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, '请求体不是合法的 JSON')
  }
}

const bearer = (req: IncomingMessage): string | undefined => {
  const header = req.headers.authorization
  const m = typeof header === 'string' ? /^Bearer +(\S+)$/i.exec(header) : null
  return m?.[1]
}

export async function startMothership(opts: MothershipOptions): Promise<Mothership> {
  const now = opts.now ?? (() => new Date())
  const clientIp = makeClientIp(opts.trustProxy)
  const store = opts.store ?? new SqliteStore(opts.dbPath ?? ':memory:')
  const registry = new Registry(store, now)
  if (opts.newBotDirectory) registry.baseNewBotDirectory = opts.newBotDirectory
  const collab = createCollab(opts.collab, now)
  collab.access = {
    ownerOf: async botId => (await registry.get(botId))?.owner,
    trustOf: async botId => (await registry.get(botId))?.trust, // external 的接入方不在「全队」里，读不到团队可见的记忆快照
    sentTo: (authorBotId, recipientBotId, ref) => store.messages.referencedTo(`bot:${authorBotId}`, `bot:${recipientBotId}`, ref)
  }
  const audit = new MothershipAudit(collab.audit)
  const mailbox = new Mailbox(store, registry, audit, now, { ...(opts.adminInbox ? { adminInbox: opts.adminInbox } : {}), ...opts.limits })
  const broadcasts = new Broadcasts(store, registry, mailbox, audit, now)
  const profiles = new Profiles(store, registry, mailbox, audit, now)
  const journal = new JournalStore(store, audit, now)
  const promptLog = new PromptLog(store, audit, now)
  await promptLog.load() // 管理员在后台改过的团队总开关和保留天数（存在库里），启动时读进来
  const summaryConfig = opts.promptSummary === false ? undefined : (opts.promptSummary ?? summaryConfigFromEnv(process.env))
  const dispatcher = new HandoffDispatcher(collab, mailbox, registry)
  collab.handoffs.dispatch = dispatchFacts({ store, registry, mailbox }) // 同角色多个 bot 时按在线、手上的活、轮流来挑（见 collab/router.ts pickAssignee）
  collab.handoffs.knownBot = async id => { const b = await registry.getUsable(id); return !!b && b.trust !== 'external' } // 没有环节的角色（assistant、qa、lead）的 bot 也能被即时指派；吊销、停用、令牌过期、external 的不行
  // 接力引擎给负责人的通知（测试环境已验收、关卡待确认、转人……）进后台收件箱
  collab.relay.notify = async (person, text, workItem, ctx) => {
    await mailbox.systemNotify({ kind: 'person', id: person }, text, workItem, ctx)
  }
  // 需求门禁给人或 bot 的通知（检查有问题、关卡待确认、被驳回……）进收件箱；门禁没启用就不会用到
  collab.reqGate.personExists = async id => !!(await store.people.get(id))
  collab.reqGate.notify = async (to, text, workItem, ctx) => {
    await mailbox.systemNotify({ kind: to.kind, id: to.id }, text, workItem, ctx)
  }
  const deviceLogin = new DeviceLogin(store, registry, audit, now, opts.deviceLimits)
  deviceLogin.notifyAdmin = text => mailbox.systemNotify({ kind: 'person', id: mailbox.limits.adminInbox }, text, undefined, SYSTEM)
  const invites = new Invites(store, registry, audit, now, deviceLogin, opts.inviteLimits)
  const directory = new Directory(registry, mailbox.settings)
  const social = new Social(store, registry, mailbox, audit, now)
  const botRepos = new BotRepos(store, collab, audit, now)
  const teamMemory = new TeamMemory(store, registry, audit, mailbox, { approvers: opts.memoryApprovers ?? [], botRepos, ...(opts.teamMemory ? { limits: opts.teamMemory } : {}) }, now)
  teamMemory.events.setMaxListeners(200)
  botRepos.events.on('change', () => void teamMemory.rescope())
  // 交接领取时附上这个工作项适用的团队记忆（编号 + 标题，现算、不存）
  mailbox.handoffMemories = async (botId, workItem) => {
    const bot = await registry.get(botId)
    return bot ? teamMemory.forHandoff(bot, workItem) : []
  }
  const wakeReports = new WakeReports(store, collab.handoffs, audit, now)
  const kill = new KillSwitch(store, registry, audit, now)
  kill.events.setMaxListeners(200)
  const adminTokens = new AdminTokens(store, now)
  if (opts.bootstrapAdmin) {
    if (await adminTokens.bootstrap(opts.bootstrapAdmin)) {
      await audit.append('admin.bootstrap', { actor: { kind: 'person', id: opts.bootstrapAdmin.name } }, { admin: opts.bootstrapAdmin.name, via: 'env' })
      opts.log?.(`已用 MOTHERSHIP_BOOTSTRAP_ADMIN_* 建出第一个管理员 ${opts.bootstrapAdmin.name}（库里只存令牌的哈希）；之后可以把这两个变量删掉。`)
    } else {
      opts.log?.('库里已经有管理员，忽略 MOTHERSHIP_BOOTSTRAP_ADMIN_*（可以把这两个变量删掉）。')
    }
  }
  const limitSettings = new LimitSettings(store, mailbox, audit, now)
  const newBotDefaults = new NewBotDefaults(store, registry, audit, now)
  const viewSettings = new ViewSettings(store, audit, now)
  const diagnostics = new Diagnostics(store, audit, now)
  if (opts.viewReasonOptional !== undefined) viewSettings.base = opts.viewReasonOptional
  const brandingSettings = new BrandingSettings(store, audit, now)
  brandingSettings.base = opts.branding ?? {}
  const people = new People(store, audit, now)
  await limitSettings.load() // 管理员在后台改过的限流与熔断（存在库里），启动时套上
  const relaySettings = new RelaySettings(store, collab, audit, now)
  relaySettings.onTagsChange = () => void teamMemory.rescope()
  const attachments = new Attachments(joinPath(dirname(collab.config.root), 'attachments'), now)
  const heartbeats = new Heartbeats(now)
  const relayHub = new RelayHub({ store, collab, audit, now, mailbox, ...(opts.publicUrl ? { publicUrl: opts.publicUrl } : {}) })
  await relayHub.load() // 「需要人」的事件、提醒、升级、无人值守（0.7.0）
  await relaySettings.load() // 管理员在后台改过的接力设置（存在库里），启动时装到接力引擎上
  const deliveryCards = new DeliveryCards({ store, collab, audit, now, events: relayHub, personExists: async id => !!(await store.people.get(id)) })
  collab.relay.cards = () => deliveryCards.activeBranches() // 生效卡上的测试分支 / 环境盖过接力设置
  const serviceTokens = new ServiceTokens(store, now)
  const workReports = new WorkItemReports(store, audit, now, wi => collab.store.findProject(wi))
  const promptSummaries = new PromptSummaries({ store, audit, now, notify: text => mailbox.systemNotify({ kind: 'person', id: mailbox.limits.adminInbox }, text, undefined, SYSTEM), ownerNames: () => registry.ownerNames(), ...(summaryConfig ? { config: summaryConfig } : {}), ...(opts.promptSummaryFetch ? { fetch: opts.promptSummaryFetch } : {}), ...(opts.promptSummaryHour !== undefined ? { hour: opts.promptSummaryHour } : {}), ...(opts.log ? { log: opts.log } : { log: line => console.error(line) }) })
  const memorySnapshots = new MemorySnapshots({ collab, store, audit, now })
  const joinSettings = new JoinSettings(store, audit, now)
  if (!(store instanceof SqliteStore)) throw new Error('任务树要用母舰自己的 SQLite 库（SqliteStore）')
  const templateSettings: TemplateSettings = new TemplateSettings({ store, audit, now, usage: () => tasks.templateUsage() }) // tasks 在下面马上建好，用到时才调
  const tasks: TaskService = new TaskService({
    db: store.rawDb,
    collab,
    now,
    candidates: candidatesFromDispatch(dispatchFacts({ store, registry, mailbox })),
    notify: (to, text, workItem) => mailbox.systemNotify({ kind: to.kind, id: to.id }, text, workItem, SYSTEM).then(() => undefined),
    repos: reposFromRelayTags(relaySettings), // 「端」标签：接力设置里给仓库加的 backend / web / app
    templates: () => templateSettings.effective(),
    exclusive: fn => store.runExclusive(fn) // 任务服务的数据库写入和母舰的事务排同一条队
  })
  const adminHandler = createAdminHandler({ clientIp, joinSettings, tasks, templateSettings, promptLog, promptSummaries, store, registry, mailbox, broadcasts, profiles, social, deviceLogin, teamMemory, botRepos, kill, adminTokens, collab, refreshRoles: () => refreshRoles(), audit, limitSettings, relaySettings, relayHub, deliveryCards, attachments, heartbeats, newBotDefaults, viewSettings, diagnostics, brandingSettings, people, invites, ...(opts.publicUrl ? { publicUrl: opts.publicUrl } : {}), memoryApprovers: opts.memoryApprovers ?? [], now, webDir: opts.adminWebDir ?? defaultAdminWebDir(), frameAncestors: opts.adminFrameAncestors ?? [] })
  // 右侧栏：成员 / 任务视图和按钮动作（动作登记写在各自的文件里，import 即登记；这里接上协作层和任务服务）
  const panel = createPanel({
    registry,
    directory,
    audit,
    boardCards: () => adminHandler.boardCards(),
    activeHandoffs: () => collab.handoffs.list({ active: true }),
    handoffsOf: id => collab.handoffs.list({ assignee: id }),
    summaryOf: (workItem, botId) => readableSummary(collab, botId, workItem),
    reposOf: async id => (await botRepos.view(id)).effective,
    taskOf: async workItem => {
      const t = await tasks.get(workItem)
      if (!t) return undefined
      return {
        id: t.id,
        title: t.title,
        parentId: t.parentId,
        state: t.state,
        createdBy: t.createdBy,
        ...(t.parentId ? {} : { progress: await tasks.progress(t.id) }),
        plan: t.plan ? { ...(t.plan.summary ? { summary: t.plan.summary } : {}), steps: (t.plan.steps ?? []).map(st => ({ title: st.title, role: st.role })) } : null
      }
    },
    now
  })
  configurePanelActions({ collab, mailbox, now })
  // 右侧栏的按钮是成员自己的 bot 在点：本机 bot 代表它的主人（任务的创建人才能确认 / 驳回；管理员走后台）；托管 bot（总管自己）不行，总管不能批准自己交的计划。
  // 右侧栏没有计划详情页，所以确认的是「点的这一刻」的那一版计划（planHash 由这里取现在的）；要逐条看计划的，在后台「任务」页确认。
  type PanelTaskMeta = { label: string; confirm?: string; form?: FormSpec; when: (t: Awaited<ReturnType<TaskService['get']>>) => boolean }
  const panelTask: Record<string, PanelTaskMeta> = {
    'task.plan.confirm': { label: '确认计划', confirm: '确认以后母舰就按这份计划派活。要先看计划，请到后台「任务」页。', when: (t: Awaited<ReturnType<TaskService['get']>>) => t?.state === 'awaiting_confirm' && !t.parentId },
    'task.plan.reject': { label: '驳回计划', form: { fields: [{ id: 'reason', label: '驳回理由', type: 'textarea' as const, required: true }] }, when: (t: Awaited<ReturnType<TaskService['get']>>) => t?.state === 'awaiting_confirm' && !t.parentId },
    'task.gate.confirm': { label: '放行', confirm: '放行以后后面的步骤会接着派出去。', when: (t: Awaited<ReturnType<TaskService['get']>>) => !!t?.parentId && t.state === 'running' && t.plan?.step?.gate === 'human' },
    'task.child.retry': { label: '重试', when: (t: Awaited<ReturnType<TaskService['get']>>) => !!t?.parentId && (t.state === 'failed' || t.state === 'cancelled') }
  }
  for (const [id, fn] of Object.entries(taskPanelActions(tasks))) {
    const meta = panelTask[id]!
    registerPanelAction(
      id,
      async ({ bot, item, input }) => {
        const t = item ? await tasks.get(item) : undefined
        const merged: Record<string, unknown> = { ...input }
        if (id === 'task.plan.confirm' && item && !merged.planHash) merged.planHash = t?.plan?.hash
        if (id === 'task.child.retry' && t?.parentId) merged.taskId = t.parentId
        return { ok: true, data: await fn({ actor: bot.trust === 'local' ? { kind: 'person', id: bot.owner } : { kind: 'bot', id: bot.id }, ...(item ? { item } : {}), input: merged }) }
      },
      { view: 'tasks', label: meta.label, ...(meta.form ? { form: meta.form } : {}), ...(meta.confirm ? { confirm: meta.confirm } : {}), when: async it => meta.when(await tasks.get(it.id)) }
    )
  }
  setLeadTaskCreator(async ({ title, text, link, bot }) => {
    try {
      const t = await tasks.createForLead({ title, text, ...(link ? { link } : {}), createdBy: `person:${bot.owner}`, leads: await leadsFromRegistry(registry)() })
      return { ok: true, message: `已交给总管 ${t.leadBot}，任务 ${t.id}`, data: { taskId: t.id, lead: t.leadBot } }
    } catch (error) {
      if (error instanceof CollabError && error.code.toLowerCase() === 'no_lead') return { ok: false, code: 'no_lead', message: error.message }
      throw error
    }
  })
  panel.start()
  await teamMemory.initAnnounce()
  await mailbox.settings.load()
  await mailbox.wake.load() // 管理员改过的全局每天唤醒上限（存在库里）
  // 自动隔离（限速 / 刷屏 / 群发命中）：和管理员紧急停止走同一条路，推 paused 和 admin 门铃（by: system）
  mailbox.events.on('quarantine', (c: KillChange) => kill.events.emit('change', c))
  // 紧急停止解除：停止期间发不出的交接消息马上补发（不用等调度器的退避期，也不用重启母舰）
  kill.events.on('change', (c: KillChange) => {
    if (c.on) return
    dispatcher.resume()
    void dispatcher.scan(SYSTEM).catch(error => console.error(`[mothership] 调度器：${(error as Error).message}`))
  })
  const leaseTtlMs = opts.leaseTtlMs ?? 45_000
  const heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS

  const refreshRoles = async () => {
    for (const step of ROLES) collab.config.bots[step] = await registry.botsInStep(step)
  }
  await refreshRoles()

  const pushConns = new Map<string, { instance: string; res: ServerResponse }>()
  /** 推送连接结束的原因（记在上线历史里）；没特别说明的就是对方自己关了。 */
  const endReasons = new WeakMap<ServerResponse, string>()
  // 母舰上一次是不是正常停的不知道：没有记「断开」的连接，在这里补一条，免得上线历史里一直「在线」
  for (const last of await store.admin.lastPresencePerBot()) {
    if (last.event === 'connect') await store.admin.addPresence({ botId: last.botId, instance: last.instance, event: 'disconnect', at: now().toISOString(), reason: 'mothership-restart' })
  }

  /** 记 lastSeenAt 只是顺手的事：写库失败只记日志，不能让请求本身（或推送连接）跟着失败。 */
  const seenFailed = (id: string) => (error: unknown) => console.error(`[mothership] 记最后在线时间失败（${id}）：${(error as Error).message}`)
  const markSeen = (id: string): Promise<void> => registry.seen(id).catch(seenFailed(id))

  async function handleMcp(req: IncomingMessage, res: ServerResponse, bot: BotRow): Promise<void> {
    if (req.method !== 'POST') {
      // 无状态：没有服务器主动发起的流（推送走 /v1/push），GET/DELETE 一律不支持
      res.writeHead(405, { allow: 'POST', 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: '只支持 POST（无状态模式）' }, id: null }))
      return
    }
    let body: unknown
    try {
      body = JSON.parse(await readBody(req))
    } catch (error) {
      if (error instanceof HttpError) throw error
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null }))
      return
    }
    const calls = (Array.isArray(body) ? body : [body]) as Array<{ method?: string; params?: { protocolVersion?: string; clientInfo?: { name?: string; version?: string }; name?: string } } | null>
    ;(req as IncomingMessage & { _rpc?: string })._rpc = calls.map(c => `${c?.method ?? '?'}${c?.params?.name ? `(${c.params.name})` : ''}`).join(',')
    const init = calls.find(c => c?.method === 'initialize')
    if (init) {
      const requested = init.params?.protocolVersion
      const negotiated = requested && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_PROTOCOL_VERSION
      await registry.touch(bot.id, { ...(init.params?.clientInfo?.name ? { name: init.params.clientInfo.name } : {}), ...(init.params?.clientInfo?.version ? { version: init.params.clientInfo.version } : {}), protocolVersion: negotiated }).catch(seenFailed(bot.id)) // 和 markSeen 一样：写失败只记日志
      void audit.append('client.initialize', { actor: { kind: 'bot', id: bot.id } }, { client: init.params?.clientInfo, requestedProtocol: requested, negotiatedProtocol: negotiated })
    } else {
      await registry.touch(bot.id).catch(seenFailed(bot.id))
    }
    const fresh = await registry.mustGet(bot.id)
    const client = fresh.clientName ? { name: fresh.clientName, ...(fresh.clientVersion ? { version: fresh.clientVersion } : {}) } : undefined
    const allowed = [...toolsFor(fresh.trust), ...(isLeadBot(fresh) ? LEAD_TOOL_NAMES : [])]
    for (const c of calls) {
      if (c?.method === 'tools/call' && c.params?.name && !allowed.includes(c.params.name)) {
        void audit.append('tool.denied', { actor: { kind: 'bot', id: bot.id }, ...(client ? { client } : {}) }, { tool: c.params.name, trust: fresh.trust })
      }
    }

    await refreshRoles()
    const server = buildMcpServer({ collab, mailbox, directory, social, profiles, registry, teamMemory, tasks, deliveryCards, personExists: async id => !!(await store.people.get(id)) }, fresh, client)
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => {
      void transport.close()
      void server.close()
    })
    await server.connect(transport as never)
    await transport.handleRequest(req, res, body)
    // 交接是协作层的文件；有人调过工具，就让调度器立刻扫一遍，不用等定时
    if (calls.some(c => c?.method === 'tools/call')) void dispatcher.scan(SYSTEM)
  }

  async function handlePush(req: IncomingMessage, res: ServerResponse, bot: BotRow): Promise<void> {
    const raw = req.headers['x-bot-instance']
    const instance = typeof raw === 'string' ? raw : ''
    if (!INSTANCE_RE.test(instance)) {
      json(res, 400, { code: 'BAD_INSTANCE', message: '要带 X-Bot-Instance 头（这个常驻实例自己生成的编号，1～64 个字母数字点横线）' })
      return
    }
    const lease = await registry.acquireLease(bot.id, instance, leaseTtlMs)
    const who: Ctx = { actor: { kind: 'bot', id: bot.id } }
    if (!lease.ok) {
      void audit.append('lease.denied', who, { instance, heldBy: lease.heldBy, expiresInMs: lease.expiresInMs })
      json(res, 409, { code: 'LEASE_HELD', message: `${bot.id} 已经有一个常驻实例在线（${lease.heldBy}），同一个 bot 同一时间只允许一个；租约 ${Math.ceil(lease.expiresInMs / 1000)} 秒后到期，或让主人用命令行释放`, heldBy: lease.heldBy })
      return
    }
    if (!lease.renewed) void audit.append('lease.acquire', who, { instance, via: 'push' })
    const prev = pushConns.get(bot.id)
    if (prev) {
      pushConns.delete(bot.id)
      endReasons.set(prev.res, 'replaced')
      prev.res.end() // 同一个实例重连：关掉旧连接
      await store.admin.addPresence({ botId: bot.id, instance: prev.instance, event: 'disconnect', at: now().toISOString(), reason: 'replaced' })
    }
    await store.admin.addPresence({ botId: bot.id, instance, event: 'connect', at: now().toISOString(), reason: null })
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' }) // x-accel-buffering：经过 nginx 反向代理时不缓冲，门铃才能即时到达
    pushConns.set(bot.id, { instance, res })
    // 推送只是「门铃」：不带正文，bot 收到后用 inbox_pull 读（读取才会写投递审计、才受 hop/信任等级约束）
    let paused = await pausedOf(store.admin, bot)
    type Bell = { id: string; kind: string; from: string; workItem?: string; hop: number; createdAt: string; refs?: string[]; title?: string; priority?: string; requireAck?: boolean }
    const self: Ctx = { actor: { kind: 'bot', id: bot.id } }
    /** 消息带的产物引用 → 门铃里的 { ref, title?, link? }：只给这个 bot 看得到 manifest 的（草稿没授权的、找不到的不给），不含正文。 */
    const bellRefs = async (refs: readonly string[] | undefined) => {
      const out: Array<{ ref: string; title?: string; link?: string }> = []
      for (const ref of refs ?? []) {
        if (!tryParseRef(ref)) continue
        try {
          const m = await collab.store.findByRef(ref)
          if (!(await canRead(collab, self, m))) continue
          const title = m.snapshot?.sourceTitle ?? m.link?.title ?? m.summary?.split(/\r?\n/).find(l => l.trim())?.trim().slice(0, 100)
          out.push({ ref, ...(title ? { title } : {}), ...(m.link ? { link: m.link.url } : {}) })
        } catch {
          /* 找不到 / 读不了：门铃里不带这个引用，bot 用 inbox_pull 照常能看到原始的 refs */
        }
      }
      return out
    }
    // 门铃要按到达顺序写；带引用的要先去查 manifest（异步），所以排一条队，保证顺序不乱
    let bellChain: Promise<void> = Promise.resolve()
    const ring = async (e: Bell) => {
      if (paused) return
      // 周知（kind = broadcast）多带 title / priority / requireAck；正文仍然只能 inbox_pull 读
      const extra = e.kind === 'broadcast' ? { title: e.title, priority: e.priority, requireAck: e.requireAck } : {}
      const refs = e.kind === 'broadcast' ? [] : await bellRefs(e.refs)
      if (paused || res.writableEnded) return
      res.write(`id: ${e.id}\nevent: message\ndata: ${JSON.stringify({ id: e.id, kind: e.kind, from: e.from, workItem: e.workItem, hop: e.hop, createdAt: e.createdAt, ...extra, ...(refs.length ? { refs } : {}) })}\n\n`)
    }
    const send = (e: Bell) => {
      bellChain = bellChain.then(() => ring(e)).catch(() => {})
    }
    res.write(`event: ready\ndata: ${JSON.stringify({ bot: bot.id, instance, serverTime: now().toISOString() })}\n\n`)
    // 紧急停止：被停的 bot 不推消息门铃，只推 paused / resumed（连上时先告诉它现在的状态，母舰重启后也是）
    if (paused) res.write(`event: paused\ndata: ${JSON.stringify({ scope: paused.scope, reason: paused.reason, by: paused.by })}\n\n`)
    // 先订阅再补推：两者之间到达的消息不会漏（可能重复，桥接按消息 id 去重）
    mailbox.events.on(`to:${bot.id}`, send)
    // 团队记忆有新条目生效：只推「门铃」（space + 最新 seq），插件收到后自己拉 GET /v1/memory/team。external 不看团队记忆，也不推。
    const sendMemory = (e: { space: string; seq: number; rescope?: true }) => res.write(`event: memory\ndata: ${JSON.stringify({ space: e.space, seq: e.seq, ...(e.rescope ? { rescope: true } : {}) })}\n\n`)
    if (bot.trust !== 'external') teamMemory.events.on('memory', sendMemory)
    // 右侧栏的视图变了：只推「哪个视图、新的 rev」，数据由插件自己再取
    const sendView = (e: { id: string; rev: string }) => res.write(`event: view\ndata: ${JSON.stringify({ id: e.id, rev: e.rev })}\n\n`)
    panel.events.on('view', sendView)
    // 管理员对这个 bot 做的操作（暂停 / 恢复 / 停用 / 启用）：推一条 admin 事件，插件据此在成员对话里说一句
    const sendAdmin = (e: { action: string; reason?: string; by: string; scope?: string }) => res.write(`event: admin\ndata: ${JSON.stringify({ action: e.action, ...(e.reason ? { reason: e.reason } : {}), by: e.by, ...(e.scope ? { scope: e.scope } : {}) })}\n\n`)
    mailbox.events.on(`admin:${bot.id}`, sendAdmin)
    const onKill = (c: KillChange) => {
      if (!c.affected.includes(bot.id)) return
      void (async () => {
        const now2 = await pausedOf(store.admin, bot)
        if (now2 && !paused) {
          // 先推 admin（带管理员名字），再推旧的 paused（data 里也带 by、reason）：插件按状态变化去重，只显示先到的那条
          sendAdmin({ action: 'pause', reason: c.reason, by: c.by, scope: c.scope })
          res.write(`event: paused\ndata: ${JSON.stringify({ scope: now2.scope, reason: now2.reason, by: c.by })}\n\n`)
        } else if (!now2 && paused) {
          sendAdmin({ action: 'resume', reason: c.reason, by: c.by, scope: c.scope })
          res.write(`event: resumed\ndata: ${JSON.stringify({ by: c.by, ...(c.reason ? { reason: c.reason } : {}) })}\n\n`)
          paused = null
          for (const e of await mailbox.bellable(bot.id)) send(e) // 恢复后把停止期间攒下的消息重新响铃（手动接单的交接、预算用完以后的不补）
        }
        paused = now2
      })().catch(() => res.end())
    }
    kill.events.on('change', onKill)
    // 强制下线：管理接口先推了 admin 事件，这里立刻断开（不等下一次心跳）
    const onDisconnect = (reason: string) => {
      endReasons.set(res, reason)
      res.end()
    }
    mailbox.events.on(`disconnect:${bot.id}`, onDisconnect)
    if (!paused) for (const e of await mailbox.bellable(bot.id)) send(e)
    const timer = setInterval(() => {
      void (async () => {
        // 令牌可能在命令行里被吊销（另一个进程改了数据库）：心跳时重新核对，吊销或过期就断开
        const current = await registry.get(bot.id)
        if (!current || current.status !== 'active' || current.disabledAt || (current.expiresAt && Date.parse(current.expiresAt) <= now().getTime())) {
          endReasons.set(res, 'revoked-or-disabled')
          res.end()
          return
        }
        res.write(': ping\n\n')
        await registry.acquireLease(bot.id, instance, leaseTtlMs)
        await markSeen(bot.id)
      })().catch(() => res.end())
    }, heartbeatMs)
    timer.unref()
    req.on('close', () => {
      clearInterval(timer)
      mailbox.events.off(`to:${bot.id}`, send)
      mailbox.events.off(`admin:${bot.id}`, sendAdmin)
      teamMemory.events.off('memory', sendMemory)
      panel.events.off('view', sendView)
      kill.events.off('change', onKill)
      mailbox.events.off(`disconnect:${bot.id}`, onDisconnect)
      if (pushConns.get(bot.id)?.res === res) {
        void store.admin.addPresence({ botId: bot.id, instance, event: 'disconnect', at: now().toISOString(), reason: endReasons.get(res) ?? 'closed' }).catch(() => {})
        pushConns.delete(bot.id)
        void registry.releaseLease(bot.id, instance).then(released => {
          if (released) void audit.append('lease.release', who, { instance, via: 'push-closed' })
        })
      }
    })
  }

  async function handleLease(req: IncomingMessage, res: ServerResponse, bot: BotRow): Promise<void> {
    const who: Ctx = { actor: { kind: 'bot', id: bot.id } }
    const header = req.headers['x-bot-instance']
    let instance = typeof header === 'string' ? header : ''
    if (req.method === 'POST') {
      const text = await readBody(req)
      if (!instance && text) instance = String((JSON.parse(text) as { instance?: string }).instance ?? '')
      if (!INSTANCE_RE.test(instance)) return json(res, 400, { code: 'BAD_INSTANCE', message: '要给 instance（X-Bot-Instance 头或 JSON 里）' })
      const lease = await registry.acquireLease(bot.id, instance, leaseTtlMs)
      if (!lease.ok) {
        void audit.append('lease.denied', who, { instance, heldBy: lease.heldBy, expiresInMs: lease.expiresInMs })
        return json(res, 409, { code: 'LEASE_HELD', message: `${bot.id} 已经有一个常驻实例在线（${lease.heldBy}）`, heldBy: lease.heldBy })
      }
      if (!lease.renewed) void audit.append('lease.acquire', who, { instance, via: 'api' })
      return json(res, 200, { ok: true, renewed: lease.renewed, ttlMs: leaseTtlMs })
    }
    if (req.method === 'DELETE') {
      if (!INSTANCE_RE.test(instance)) return json(res, 400, { code: 'BAD_INSTANCE', message: '要带 X-Bot-Instance 头' })
      const released = await registry.releaseLease(bot.id, instance)
      if (released) void audit.append('lease.release', who, { instance, via: 'api' })
      return json(res, 200, { ok: true, released })
    }
    json(res, 405, { code: 'METHOD_NOT_ALLOWED', message: 'POST（拿/续租约）或 DELETE（释放）' }, { allow: 'POST, DELETE' })
  }

  /** 记忆同步：POST 推送（只有持有租约的实例能写，保证只有一个写入方），GET 恢复（按令牌只能读自己的）。 */
  async function handleSync(req: IncomingMessage, res: ServerResponse, bot: BotRow, url: URL): Promise<void> {
    const who: Ctx = { actor: { kind: 'bot', id: bot.id } }
    if (req.method === 'GET') {
      const since = Number(url.searchParams.get('since') ?? 0)
      const limit = Number(url.searchParams.get('limit') ?? MAX_ROWS_PER_PUSH)
      return json(res, 200, await journal.since(bot.id, Number.isFinite(since) ? since : 0, Number.isFinite(limit) ? limit : MAX_ROWS_PER_PUSH))
    }
    if (req.method !== 'POST') return json(res, 405, { code: 'METHOD_NOT_ALLOWED', message: 'GET（恢复）或 POST（推送）' }, { allow: 'GET, POST' })
    const header = req.headers['x-bot-instance']
    const instance = typeof header === 'string' ? header : ''
    const held = await registry.leaseOf(bot.id)
    if (!held || held.instance !== instance) {
      void audit.append('sync.denied', who, { instance, heldBy: held?.instance ?? null })
      return json(res, 409, { code: 'LEASE_REQUIRED', message: '只有持有租约的常驻实例才能推送记忆（先 POST /v1/lease）；同一个 bot 同一时间只有一个写入方，就不会有合并冲突' })
    }
    let rows: unknown
    try {
      rows = (JSON.parse(await readBody(req)) as { rows?: unknown }).rows
    } catch (error) {
      if (error instanceof HttpError) throw error
      return json(res, 400, { code: 'BAD_JSON', message: '请求体不是合法的 JSON' })
    }
    if (!Array.isArray(rows) || rows.length > MAX_ROWS_PER_PUSH) return json(res, 400, { code: 'BAD_ROWS', message: `rows 要是数组，一次最多 ${MAX_ROWS_PER_PUSH} 行` })
    await registry.acquireLease(bot.id, instance, leaseTtlMs) // 推送也算一次续租
    json(res, 200, await journal.append(bot.id, rows, who, instance))
  }

  /** 会话日志：POST 上传成员亲手打的字（和记忆同步一样，只有持有租约的实例能写、只能写自己）。团队总开关关着 → 403 prompt_log_disabled。 */
  async function handlePrompts(req: IncomingMessage, res: ServerResponse, bot: BotRow): Promise<void> {
    if (req.method !== 'POST') return json(res, 405, { code: 'METHOD_NOT_ALLOWED', message: 'POST（上传）；看自己上传了什么用 GET /v1/me/prompts' }, { allow: 'POST' })
    const who: Ctx = { actor: { kind: 'bot', id: bot.id } }
    if (!promptLog.enabled()) throw new CollabError('PROMPT_LOG_DISABLED', '管理员关闭了会话日志（团队总开关），母舰不收这类上传')
    const header = req.headers['x-bot-instance']
    const instance = typeof header === 'string' ? header : ''
    const held = await registry.leaseOf(bot.id)
    if (!held || held.instance !== instance) {
      void audit.append('sync.denied', who, { instance, heldBy: held?.instance ?? null, via: 'prompts' })
      return json(res, 409, { code: 'LEASE_REQUIRED', message: '只有持有租约的常驻实例才能上传（先 POST /v1/lease）；同一个 bot 同一时间只有一个写入方' })
    }
    let body: unknown
    try {
      body = JSON.parse(await readBody(req, MAX_PROMPTS_BODY_BYTES))
    } catch (error) {
      if (error instanceof HttpError) throw error
      return json(res, 400, { error: 'bad_request', code: 'BAD_JSON', message: '请求体不是合法的 JSON' })
    }
    const result = await promptLog.append(bot, body, who, instance)
    await registry.acquireLease(bot.id, instance, leaseTtlMs) // 上传也算一次续租
    json(res, 200, result)
  }

  /** 成员看自己最近被上传了什么（只有自己 bot 的）。 */
  async function handleMyPrompts(req: IncomingMessage, res: ServerResponse, bot: BotRow, url: URL): Promise<void> {
    if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET' })
    const raw = url.searchParams.get('limit')
    const limit = raw === null ? DEFAULT_MINE_LIMIT : /^\d+$/.test(raw) ? Number(raw) : Number.NaN
    if (!Number.isInteger(limit) || limit < 1) return json(res, 400, { error: 'bad_request', message: 'limit 要是 ≥ 1 的整数' })
    const role = url.searchParams.get('role') ?? 'user'
    if (role !== 'user' && role !== 'assistant' && role !== 'all') return json(res, 400, { error: 'bad_request', message: 'role 要是 user（默认）、assistant 或 all' })
    json(res, 200, { items: await promptLog.mine(bot.id, Math.min(limit, MAX_MINE_LIMIT), role) })
  }

  /** 没登录就能调的两个接口：设备码登录（start 发起，token 轮询领令牌）。 */
  async function handleDevice(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' })
    const remote = clientIp(req)
    const noStore = { 'cache-control': 'no-store' }
    if (url.pathname === '/v1/device/start') {
      return json(res, 200, await deviceLogin.start(await readJson(req, MAX_DEVICE_START_BYTES), remote), noStore)
    }
    const body = (await readJson(req, MAX_PUBLIC_BODY_BYTES)) as { deviceCode?: unknown } | null
    const r = await deviceLogin.poll(body?.deviceCode, remote)
    if (r.status === 'pending') return json(res, 428, { error: 'authorization_pending', message: '还没有批准，请按 interval 继续轮询' }, noStore)
    if (r.status === 'denied') return json(res, 403, { error: 'access_denied', message: r.reason ? `管理员拒绝了这次申请：${r.reason}` : '管理员拒绝了这次登录', ...(r.reason ? { reason: r.reason } : {}) }, noStore)
    if (r.status === 'expired') return json(res, 410, { error: 'expired_token', message: '登录请求已过期（或不存在），请重新发起' }, noStore)
    if (r.status === 'delivered') return json(res, 410, { error: 'already_delivered', message: '令牌已经交付过一次，不会再给第二次；要重新登录请重新发起' }, noStore)
    return json(res, 200, { token: r.token, botId: r.bot.id, owner: r.bot.owner, ownerName: (await registry.ownerNames()).get(r.bot.owner) ?? r.bot.owner, role: r.bot.role, trust: r.bot.trust, expiresAt: r.bot.expiresAt }, noStore)
  }

  /**
   * 兑换邀请码（插件调，不用令牌）：成功的返回体和设备码领令牌成功时完全一样。
   * 错误：404 invalid_invite、410 invite_used / invite_expired / invite_revoked、409 bot_id_taken、429 rate_limited、400 bad_request。
   */
  async function handleRedeem(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' })
    const remote = clientIp(req)
    const r = await invites.redeem(await readJson(req, MAX_DEVICE_START_BYTES), remote, { actor: { kind: 'bot', id: 'mothership' } })
    if (r.approval) return json(res, 202, { deviceCode: r.result.deviceCode, interval: r.result.interval, expiresIn: r.result.expiresIn }, { 'cache-control': 'no-store' })
    json(res, 200, { token: r.token, botId: r.bot.id, owner: r.bot.owner, ownerName: r.ownerName, role: r.bot.role, trust: r.bot.trust, expiresAt: r.bot.expiresAt }, { 'cache-control': 'no-store' })
  }

  /** 邀请链接的地址：配置了 publicUrl 就用它，否则按请求的 Host 和 X-Forwarded-Proto 推出来（和后台生成邀请时一样）。 */
  const baseUrl = (req: IncomingMessage): string => {
    const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]!.trim() || 'http'
    return (opts.publicUrl ?? `${proto}://${req.headers.host ?? 'localhost'}`).replace(/\/+$/, '')
  }

  /**
   * 给人看的邀请页：三步图文说明怎么接入。不管 code 对不对都是同一页（不透露邀请是否有效、属于谁）。
   * /join/assets/<图片或脚本>、/join/plugin.tgz（配置了 pluginPackagePath 才有）也在这里。
   */
  function joinPage(req: IncomingMessage, res: ServerResponse, url: URL): void {
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET, HEAD' })
    const head = req.method === 'HEAD'
    const plugin = pluginPackage(opts.pluginPackagePath)
    if (url.pathname.startsWith('/join/assets/')) {
      const name = url.pathname.slice('/join/assets/'.length)
      const body = readJoinAsset(name)
      if (!body) return json(res, 404, { error: 'not found' })
      res.writeHead(200, { 'content-type': JOIN_ASSETS[name]!, 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" })
      return void res.end(head ? undefined : body)
    }
    if (url.pathname === '/join/plugin.tgz') {
      if (!plugin) return json(res, 404, { error: 'not found' })
      const headers = { 'content-type': 'application/gzip', 'content-disposition': `attachment; filename="${plugin.filename}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
      if (head) {
        res.writeHead(200, headers)
        return void res.end()
      }
      res.writeHead(200, { ...headers, 'content-length': String(statSync(plugin.path).size) })
      return void createReadStream(plugin.path).on('error', () => res.destroy()).pipe(res)
    }
    const link = JOIN_PATH.test(url.pathname) ? `${baseUrl(req)}${url.pathname}` : null
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow', 'content-security-policy': JOIN_CSP })
    res.end(head ? undefined : renderJoinPage({ link, download: !!plugin }))
  }

  /** 公开信息（不用令牌）：插件在接入页先问这个，知道这个母舰叫什么、有哪些角色、开不开放申请。只有这四项，没有 bot、没有人。 */
  async function handlePublicInfo(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET' })
    json(res, 200, { name: (await brandingSettings.effective()).name ?? DEFAULT_BRAND_NAME, roles: (await registry.roles.list()).map(({ key, label }) => ({ key, label })), applyEnabled: deviceLogin.limits.applyEnabled, promptLog: promptLog.enabled(), promptAiReplies: promptLog.aiRepliesEnabled(), version: PACKAGE_VERSION, features: ['panel', 'memory-snapshot', 'auto-join', 'tasks'] }, { 'cache-control': 'no-store' })
  }

  /** 令牌续期：换一个新令牌，旧令牌再认 5 分钟。只有当前令牌能续（宽限期里的旧令牌不行：它是被换下来的）。 */
  async function handleRefresh(req: IncomingMessage, res: ServerResponse, bot: BotRow, viaGrace: boolean): Promise<void> {
    if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' })
    const superseded = () => json(res, 409, { error: 'token_superseded', message: '这个令牌已经被换发过了，请用新令牌（拿不到了就重新走设备码登录）' })
    if (viaGrace) return superseded()
    const rotated = await registry.rotateToken(bot.id, { graceMs: TOKEN_GRACE_MS, expectedToken: bearer(req)! })
    if (!rotated) return superseded() // 两个并发的续期，另一个先成功了
    void audit.append('token.refresh', { actor: { kind: 'bot', id: bot.id } }, { bot: bot.id, oldValidUntil: new Date(now().getTime() + TOKEN_GRACE_MS).toISOString(), expiresAt: rotated.bot.expiresAt })
    json(res, 200, { token: rotated.token, expiresAt: rotated.bot.expiresAt }, { 'cache-control': 'no-store' })
  }

  function intParam(url: URL, name: string, min: number): number | undefined {
    const raw = url.searchParams.get(name)
    if (raw === null) return undefined
    const n = Number(raw)
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < min) throw new HttpError(400, `${name} 要是 ≥ ${min} 的整数`)
    return n
  }

  async function handleDirectory(req: IncomingMessage, res: ServerResponse, bot: BotRow, url: URL): Promise<void> {
    if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET' })
    const p = url.searchParams
    json(res, 200, await directory.list(bot, { role: p.get('role') ?? undefined, owner: p.get('owner') ?? undefined, q: p.get('q') ?? undefined }))
  }

  /** 门铃对应的消息现在还要不要提醒（插件放进主人对话前问一次）：GET /v1/inbox/status?ids=a,b → { messages: [{ id, status, open }] }。 */
  async function handleInboxStatus(req: IncomingMessage, res: ServerResponse, bot: BotRow, url: URL): Promise<void> {
    if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET' })
    const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean)
    if (ids.length === 0 || ids.length > 50 || ids.some(id => id.length > 100)) throw new HttpError(400, 'ids 要给 1～50 个消息 id，用逗号隔开')
    json(res, 200, { messages: await mailbox.statusOf(bot.id, ids) })
  }

  /**
   * 收件箱摘要（只看不领）：GET /v1/inbox/summary?limit=10 → { unread, items: [{ id, kind, from: { id, displayName }, preview, createdAt }] }。
   * 和 inbox_pull 同一套可见规则；不会把消息标成处理中，也不写投递审计。preview ≤ 80 字，按时间从新到旧。
   */
  async function handleInboxSummary(req: IncomingMessage, res: ServerResponse, bot: BotRow, url: URL): Promise<void> {
    if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET' })
    const limit = intParam(url, 'limit', 1) ?? 10
    json(res, 200, await mailbox.summary(bot.id, Math.min(limit, 50)), { 'cache-control': 'no-store' })
  }

  /** 唤醒结果上报：POST /v1/me/wakes，body = { event, messageIds?, handoffId?, detail? }；校验、限流（每 bot 每分钟 30 次）、写审计 wake.reported，后台工作项时间线能看到。 */
  async function handleWakeReport(req: IncomingMessage, res: ServerResponse, bot: BotRow): Promise<void> {
    if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' })
    json(res, 200, await wakeReports.report(bot, await readJson(req, 8192), { actor: { kind: 'bot', id: bot.id } }))
  }

  /** 角色清单（给 bot 看，登录后选角色、申请改角色用）。 */
  async function handleRoles(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET' })
    json(res, 200, { roles: (await registry.roles.list()).map(({ key, label, description }) => ({ key, label, description })) })
  }

  /** 品牌：名字、「bot」的叫法、logo、主色调；没配置就是空对象。 */
  async function handleBranding(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET' })
    json(res, 200, await brandingSettings.effective())
  }

  /** 收发设置：GET 看、PATCH 改（只改自己的；管理员在后台可以覆盖）。 */
  async function handleSettings(req: IncomingMessage, res: ServerResponse, bot: BotRow): Promise<void> {
    const withSnapshot = async (base: unknown) => ({ ...(base as object), snapshot: await memorySnapshots.settings(bot.id) })
    if (req.method === 'GET') return json(res, 200, await withSnapshot(await social.getSettings(bot.id)))
    if (req.method !== 'PATCH') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET, PATCH' })
    const ctx = { actor: { kind: 'bot' as const, id: bot.id } }
    const { snapshot, rest } = splitSettingsPatch(await readJson(req, MAX_PUBLIC_BODY_BYTES))
    if (snapshot !== undefined) await memorySnapshots.patchSettings(bot.id, snapshot, ctx) // 不合法 → CollabError BAD_INPUT → 400
    const hasRest = rest !== null && typeof rest === 'object' && Object.keys(rest as object).length > 0
    json(res, 200, await withSnapshot(hasRest || snapshot === undefined ? await social.setSettings(bot.id, rest, ctx) : await social.getSettings(bot.id)))
  }

  /** 成员改自己的昵称、头像、简介：直接生效、写审计，不用批准。 */
  async function handleProfile(req: IncomingMessage, res: ServerResponse, bot: BotRow): Promise<void> {
    if (req.method !== 'PATCH') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'PATCH' })
    const updated = await profiles.update(bot, await readJson(req, MAX_DEVICE_START_BYTES), { actor: { kind: 'bot', id: bot.id } })
    json(res, 200, { ok: true, displayName: updated.displayName ?? updated.id, avatar: updated.avatar, description: updated.description ?? '' })
  }

  /** 申请改角色（影响路由，要管理员批准；批准后通知主人）。 */
  async function handleRoleRequest(req: IncomingMessage, res: ServerResponse, bot: BotRow): Promise<void> {
    if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' })
    const r = await profiles.requestRole(bot, await readJson(req, MAX_PUBLIC_BODY_BYTES), { actor: { kind: 'bot', id: bot.id } })
    json(res, 200, { ok: true, requestId: r.id, status: r.status, role: r.role, message: '已提交，等管理员批准；批准后会通知你的主人' })
  }

  async function handleTeamMemory(req: IncomingMessage, res: ServerResponse, bot: BotRow, url: URL): Promise<void> {
    if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET' })
    json(res, 200, await teamMemory.entries(bot, { space: url.searchParams.get('space') ?? undefined, after: intParam(url, 'after', 0), limit: intParam(url, 'limit', 1) }))
  }

  async function handleProposals(req: IncomingMessage, res: ServerResponse, bot: BotRow, url: URL): Promise<void> {
    if (req.method === 'GET') {
      const ids = (url.searchParams.get('ids') ?? '').split(',').map(s => s.trim()).filter(Boolean)
      return json(res, 200, await teamMemory.proposalStatuses(bot, ids))
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET, POST' })
    const header = req.headers['idempotency-key']
    if (header !== undefined && (typeof header !== 'string' || !IDEMPOTENCY_KEY_RE.test(header))) throw new HttpError(400, 'Idempotency-Key 要是 1～100 个字母、数字或 . _ : -')
    json(res, 200, await teamMemory.propose(bot, await readJson(req), header, { actor: { kind: 'bot', id: bot.id } }))
  }

  /** 插件诊断上报（1.4.0）：母舰再脱敏、限量一遍，按 bot 只存最近一份；全局开关关着就不存（照常 200）。 */
  async function handleDiagnostics(req: IncomingMessage, res: ServerResponse, bot: BotRow): Promise<void> {
    if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' })
    const body = await readJson(req, DIAG_MAX_BODY)
    let clean: ReturnType<typeof sanitizeReport>
    try {
      clean = sanitizeReport(body)
    } catch (error) {
      if (error instanceof DiagnosticsError) throw new HttpError(400, error.message)
      throw error
    }
    const row = await diagnostics.put(bot.id, clean.report)
    json(res, 200, row ? { ok: true, enabled: true, stored: clean.report.events.length, dropped: clean.dropped } : { ok: true, enabled: false })
  }

  /** 插件健康上报：版本、绑定状态、最近一小时唤醒和失败次数；只记最新一份，名录里显示。 */
  async function handleHealth(req: IncomingMessage, res: ServerResponse, bot: BotRow): Promise<void> {
    if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' })
    const b = (await readJson(req, 8192)) as Record<string, unknown> | null
    const text = (v: unknown, name: string, max = 60): string | null => {
      if (v === undefined || v === null) return null
      if (typeof v !== 'string' || v.length > max || /[\u0000-\u001f]/.test(v)) throw new HttpError(400, `${name} 要是 ${max} 个字以内的文字`)
      return v
    }
    const count = (v: unknown, name: string): number => {
      if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 1_000_000) throw new HttpError(400, `${name} 要是 0～1000000 的整数`)
      return v as number
    }
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, '请求体要是 JSON 对象')
    if (b.binding !== 'bound' && b.binding !== 'unbound' && b.binding !== 'error') throw new HttpError(400, 'binding 要是 bound / unbound / error')
    const report: HealthReport = { plugin: text(b.plugin, 'plugin'), dsh: text(b.dsh, 'dsh'), dsBot: text(b.dsBot, 'dsBot'), binding: b.binding, wakeups1h: count(b.wakeups1h ?? 0, 'wakeups1h'), failures1h: count(b.failures1h ?? 0, 'failures1h') }
    if (b.capability !== undefined && b.capability !== null) {
      if (typeof b.capability !== 'string' || !(CAPABILITY_HEALTH as readonly string[]).includes(b.capability)) throw new HttpError(400, 'capability 要是 ready / pending-restart / missing / error')
      report.capability = b.capability as CapabilityHealth
      const note = text(b.capabilityNote, 'capabilityNote', 120)
      if (note) report.capabilityNote = note
    }
    if (b.usage !== undefined) {
      if (!b.usage || typeof b.usage !== 'object' || Array.isArray(b.usage)) throw new HttpError(400, 'usage 要是 { 名字: 数字 } 对象')
      const usage: Record<string, number> = {}
      for (const [k, v] of Object.entries(b.usage).slice(0, 10)) {
        if (!/^[A-Za-z0-9_]{1,30}$/.test(k) || typeof v !== 'number' || !Number.isFinite(v)) throw new HttpError(400, 'usage 要是 { 名字: 数字 } 对象')
        usage[k] = v
      }
      report.usage = usage
    }
    await store.admin.putHealth({ botId: bot.id, reportedAt: now().toISOString(), ...report })
    json(res, 200, { ok: true })
  }


  /**
   * 服务身份的接口（/v1/service/*）：用 `service token create` 发的令牌（mss_ 开头），不是 bot 令牌。
   * 目前只有产物：POST 写入（类型要在令牌的清单里，配置里 serviceWriters 列了名单的类型还要在名单里）、GET 读取。
   */
  const ServicePut = z.object({ project: z.string(), workItem: z.string(), type: ArtifactTypeSchema, content: z.string(), format: ArtifactFormatSchema.optional(), round: z.number().int().min(1).optional(), parentVersion: z.number().int().min(1).optional(), ref: MrRefSchema.optional(), repo: z.string().max(200).optional() })
  const SERVICE_ERRORS: Record<string, { status: number; error: string }> = {
    SERVICE_ONLY: { status: 403, error: 'forbidden' },
    BAD_INPUT: { status: 400, error: 'bad_request' },
    BAD_ID: { status: 400, error: 'bad_request' },
    BAD_REF: { status: 400, error: 'bad_request' },
    BAD_CONTENT: { status: 400, error: 'bad_request' },
    EMPTY_CONTENT: { status: 400, error: 'bad_request' },
    CONTENT_TOO_LARGE: { status: 400, error: 'bad_request' },
    BAD_ROUND: { status: 400, error: 'bad_request' },
    BAD_PARENT: { status: 400, error: 'bad_request' },
    PROJECT_MISMATCH: { status: 409, error: 'conflict' },
    AMBIGUOUS_WORK_ITEM: { status: 409, error: 'conflict' },
    ARTIFACT_NOT_FOUND: { status: 404, error: 'not_found' },
    WORK_ITEM_NOT_FOUND: { status: 404, error: 'not_found' },
    STALE_SHA: { status: 409, error: 'conflict' },
    NO_GATE: { status: 409, error: 'conflict' },
    NO_REVIEW: { status: 409, error: 'conflict' },
    NOT_ALLOWED: { status: 403, error: 'forbidden' },
    HANDOFF_NOT_FOUND: { status: 404, error: 'not_found' },
    HANDOFF_CANCELLED: { status: 409, error: 'conflict' },
    ILLEGAL_TRANSITION: { status: 409, error: 'conflict' },
    STATE_CHANGED: { status: 409, error: 'conflict' },
    BAD_STATE: { status: 400, error: 'bad_request' },
    BAD_REASON: { status: 400, error: 'bad_request' },
    BAD_CAP: { status: 400, error: 'bad_request' },
    CAP_REQUIRED: { status: 403, error: 'forbidden' },
    NOT_OWNER: { status: 403, error: 'forbidden' },
    KIND_LOCKED: { status: 409, error: 'conflict' },
    SOURCE_LOCKED: { status: 409, error: 'conflict' },
    TOO_MANY_NODES: { status: 409, error: 'conflict' },
    RATE_LIMITED: { status: 429, error: 'rate_limited' },
    NOT_PERMITTED: { status: 403, error: 'forbidden' },
    REASON_REQUIRED: { status: 400, error: 'bad_request' },
    GATE_SUPERSEDED: { status: 409, error: 'conflict' },
    GATE_NOT_PENDING: { status: 409, error: 'conflict' },
    NOT_AWAITING: { status: 409, error: 'conflict' },
    CURSOR_EXPIRED: { status: 410, error: 'gone' },
    NOT_FOUND: { status: 404, error: 'not_found' },
    GATE_NOT_FOUND: { status: 404, error: 'not_found' },
    BAD_ATTACHMENT: { status: 400, error: 'bad_request' },
    TOO_LARGE: { status: 413, error: 'too_large' },
    TOO_MANY: { status: 409, error: 'conflict' },
    QUOTA: { status: 507, error: 'quota' },
    TYPE_NOT_ALLOWED: { status: 403, error: 'forbidden' },
    NOT_YOUR_ASK: { status: 409, error: 'conflict' },
    ALREADY_ANSWERED: { status: 409, error: 'conflict' },
    ASK_EXPIRED: { status: 409, error: 'conflict' },
    CARD_NOT_FOUND: { status: 404, error: 'not_found' },
    CARD_CONFLICT: { status: 409, error: 'conflict' },
    NOT_CHECKING: { status: 409, error: 'conflict' }
  }
  async function handleService(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const service = await serviceTokens.authenticate(bearer(req))
    if (!service) {
      void audit.append('auth.denied', ANONYMOUS, { reason: 'bad_service_token', path: url.pathname, remote: clientIp(req) })
      return json(res, 401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer realm="mothership-service"' })
    }
    const who: Ctx = { actor: { kind: 'service', id: service.name } }
    const needCap = (cap: ServiceCap) => {
      if (!ServiceTokens.hasCap(service, cap)) throw new CollabError('CAP_REQUIRED', `服务 ${service.name} 的令牌没有 ${cap} 能力（用 service token caps --name ${service.name} --add ${cap} 加上）`)
    }
    try {
      if (url.pathname === '/v1/service/info') {
        if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET' })
        return json(res, 200, { mothership: PACKAGE_VERSION, contract: 1, caps: service.caps, features: ['report', 'events', 'actions', 'heartbeat', 'attachments', 'review-pending', 'delivery-cards'] })
      }
      if (url.pathname === '/v1/service/heartbeat') {
        if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' })
        const r = heartbeats.report(service.name, await readJson(req))
        return json(res, 200, { ok: true, nextInSec: r.nextInSec, staleAfterSec: r.staleAfterSec })
      }
      if (url.pathname === '/v1/service/attachments' || url.pathname.startsWith('/v1/service/attachments/')) {
        const id = url.pathname.slice('/v1/service/attachments/'.length)
        if (req.method === 'POST' && url.pathname === '/v1/service/attachments') {
          if (!ServiceTokens.hasCap(service, 'report') && !ServiceTokens.mayWrite(service, 'test')) throw new CollabError('CAP_REQUIRED', `服务 ${service.name} 的令牌需要 report 能力，或者能写 test 产物`)
          const wi = url.searchParams.get('workItem') ?? ''
          const meta = attachments.put(service.name, wi, url.searchParams.get('name') ?? 'screenshot', String(req.headers['content-type'] ?? ''), await readBytes(req, 2 * 1024 * 1024 + 1))
          void audit.append('attachment.put', who, { workItem: wi, attachment: meta.id, bytes: meta.bytes, contentType: meta.contentType })
          return json(res, 200, { id: meta.id, bytes: meta.bytes, sha256: meta.sha256, contentType: meta.contentType, workItem: meta.workItem })
        }
        if (req.method === 'GET' && id) {
          const got = attachments.read(decodeURIComponent(id))
          const item = got ? await store.reports.getItem(got.meta.workItem) : undefined
          const mine = got ? (await collab.handoffs.listForService(service.name, service.roles, {})).some(h => h.workItem === got.meta.workItem) : false
          if (!got || !(ServiceTokens.hasCap(service, 'bridge') || item?.reportedBy === service.name || got.meta.by === service.name || mine)) return json(res, 404, { error: 'not_found' })
          res.writeHead(200, { 'content-type': got.meta.contentType, 'x-content-type-options': 'nosniff', 'content-security-policy': 'sandbox', 'cache-control': 'private, max-age=3600' })
          return void res.end(got.bytes)
        }
        return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET, POST' })
      }
      if (url.pathname === '/v1/service/review-pending') {
        if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET' })
        if (!ServiceTokens.mayWrite(service, 'review')) throw new CollabError('TYPE_NOT_ALLOWED', `服务 ${service.name} 的令牌不能写 review，不能看待审核清单`)
        return json(res, 200, { items: await reviewPending(collab) })
      }
      if (url.pathname === '/v1/service/relay-events') {
        needCap('bridge')
        if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET' })
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 50) || 50, 1), 200)
        const types = (url.searchParams.get('types') ?? '').split(',').map(t => t.trim()).filter(Boolean)
        return json(res, 200, await relayHub.list(url.searchParams.get('after') ?? undefined, limit, types.length ? types : undefined))
      }
      if (url.pathname === '/v1/service/relay-pending') {
        needCap('bridge')
        if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET' })
        return json(res, 200, { items: await relayHub.pending(url.searchParams.get('person') ?? '') })
      }
      if (url.pathname === '/v1/service/relay-actions') {
        if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' })
        const body = (await readJson(req)) as Partial<ActionInput> | null
        if (!body || typeof body !== 'object' || typeof body.action !== 'string') return json(res, 400, { error: 'bad_request', code: 'BAD_INPUT', message: '要给 action' })
        if (ServiceTokens.hasCap(service, 'bridge')) return json(res, 200, await relayHub.act(body as ActionInput, service.name))
        // 来源系统（report 能力）只能申诉自己上报的工作项
        needCap('report')
        const wi = body.target?.workItem
        const item = wi ? await store.reports.getItem(wi) : undefined
        if (body.action !== 'appeal' || !wi || !item || item.reportedBy !== service.name) throw new CollabError('NOT_OWNER', '只有 bridge 令牌能做这个动作；report 令牌只能申诉自己上报的工作项（action: appeal）')
        const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
        if (!reason) throw new CollabError('REASON_REQUIRED', '申诉必须带理由')
        const kind = body.kind === 'not_a_bug' ? 'not_a_bug' : body.kind === 'test_wrong' ? 'test_wrong' : undefined
        if (!kind) throw new CollabError('BAD_INPUT', 'kind 要是 not_a_bug 或 test_wrong')
        const r = await relayHub.fileAppeal(wi, kind, reason, `service:${service.name}`, null, body.ofRound, who)
        return json(res, 200, { ok: true, action: 'appeal', result: r, replayed: false })
      }
      // 仓库交付卡（0.9.1）：relay-bots 读生效的卡（只读，ETag）、领只读在线校验任务、交校验结果（改不了卡的内容和状态）
      if (url.pathname === '/v1/service/delivery-cards' || url.pathname === '/v1/service/delivery-cards/rev' || url.pathname === '/v1/service/delivery-card-checks') {
        const relayRoles = service.roles.filter(r => r === 'merge' || r === 'deploy' || r === 'test')
        if (relayRoles.length === 0) throw new CollabError('NOT_PERMITTED', `服务 ${service.name} 的令牌没有 merge / deploy / test 角色，不能读交付卡`)
        if (url.pathname === '/v1/service/delivery-cards') {
          if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET' })
          const r = await deliveryCards.serviceCards()
          if (req.headers['if-none-match'] === r.etag) {
            res.writeHead(304, { etag: r.etag, 'cache-control': 'no-store' })
            return void res.end()
          }
          return json(res, 200, r, { etag: r.etag })
        }
        if (url.pathname === '/v1/service/delivery-cards/rev') {
          if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET' })
          return json(res, 200, await deliveryCards.serviceRev(url.searchParams.get('repo') ?? '', Number(url.searchParams.get('rev'))))
        }
        if (req.method === 'GET') {
          const role = url.searchParams.get('role') ?? ''
          if (!(relayRoles as string[]).includes(role)) throw new CollabError('NOT_PERMITTED', `服务 ${service.name} 的令牌没有 ${role || '(空)'} 角色`)
          return json(res, 200, { jobs: await deliveryCards.checkJobs(role as 'merge' | 'deploy' | 'test') })
        }
        if (req.method === 'POST') return json(res, 200, await deliveryCards.submitChecks(service.name, relayRoles, await readJson(req), who))
        return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET, POST' })
      }
      const reportPath = /^\/v1\/service\/work-items\/([^/]+)(\/status)?$/.exec(url.pathname)
      if (reportPath) {
        needCap('report')
        const id = decodeURIComponent(reportPath[1]!)
        if (req.method === 'PUT' && !reportPath[2]) {
          const r = await workReports.putItem(service.name, id, await readJson(req), who)
          return json(res, 200, { workItem: r.workItem, created: r.created, reportedBy: r.reportedBy })
        }
        if (req.method === 'POST' && reportPath[2]) return json(res, 200, await workReports.addStatus(service.name, id, await readJson(req), who))
        return json(res, 405, { error: 'method_not_allowed' }, { allow: reportPath[2] ? 'POST' : 'PUT' })
      }
      const handoffPath = /^\/v1\/service\/handoffs(?:\/([^/]+)(?:\/(claim|transition))?)?$/.exec(url.pathname)
      if (handoffPath) return await handleServiceHandoffs(req, res, url, service, who, handoffPath[1] ? decodeURIComponent(handoffPath[1]) : undefined, handoffPath[2])
      if (url.pathname !== '/v1/service/artifacts') return json(res, 404, { error: 'not found' })
      if (req.method === 'POST') {
        const parsed = ServicePut.safeParse(await readJson(req))
        if (!parsed.success) return json(res, 400, { error: 'bad_request', code: 'BAD_INPUT', message: parsed.error.message })
        const input = parsed.data
        if (!ServiceTokens.mayWrite(service, input.type)) {
          void audit.append('service.denied', who, { type: input.type, workItem: input.workItem, reason: 'type_not_in_token', allowedTypes: service.types })
          return json(res, 403, { error: 'forbidden', code: 'TYPE_NOT_ALLOWED', message: `服务 ${service.name} 的令牌不能写 ${input.type}（它的清单：${service.types.join('、')}）` })
        }
        if (input.type === 'test') {
          for (const attId of attachmentRefs(input.content)) if (attachments.meta(attId)?.workItem !== input.workItem) throw new CollabError('BAD_ATTACHMENT', `附件 ${attId} 不存在，或不属于工作项 ${input.workItem}（先 POST /v1/service/attachments 上传）`)
        }
        const m = await collab.store.put(who, { project: input.project, workItem: input.workItem, type: input.type, content: input.content, ...(input.format ? { format: input.format } : {}), ...(input.round ? { round: input.round } : {}), ...(input.parentVersion ? { parentVersion: input.parentVersion } : {}), ...(input.ref ? { ref: input.ref } : {}), ...(input.repo !== undefined ? { repo: input.repo } : {}) })
        // 接力仓库：结论交上来，引擎按规则开下一棒（返回里带 route，说明开了哪一棒、停在哪个关卡）；没启用接力的仓库没有 route
        const route = await routeAfterPut(collab, who, m, { legacy: false })
        return json(res, 200, { ref: `${m.workItem}/${m.type}@v${m.version}`, manifest: m, ...(route ? { route } : {}) })
      }
      if (req.method === 'GET') {
        const p = url.searchParams
        const type = ArtifactTypeSchema.safeParse(p.get('type'))
        const workItem = p.get('workItem')
        if (!type.success || !workItem) return json(res, 400, { error: 'bad_request', code: 'BAD_INPUT', message: '要给 workItem 和 type（可选 version，或 which=latest|latest_confirmed）' })
        const version = intParam(url, 'version', 1)
        const selector = version ? { version } : p.get('which') === 'latest' ? { latest: true as const } : { latestConfirmed: true as const }
        const r = await readArtifact(collab, who, workItem, type.data, selector, p.get('project') ?? undefined)
        return json(res, 200, { ref: `${r.manifest.workItem}/${r.manifest.type}@v${r.manifest.version}`, manifest: r.manifest, content: r.content, ...(r.readable !== undefined ? { readable: r.readable } : {}) })
      }
      json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET, POST' })
    } catch (error) {
      if (!(error instanceof CollabError)) throw error
      const api = SERVICE_ERRORS[error.code] ?? { status: 400, error: 'bad_request' }
      json(res, api.status, { error: api.error, code: error.code, message: error.message }, error.code === 'RATE_LIMITED' ? { 'retry-after': '60' } : {})
    }
  }

  /**
   * 服务参与方的交接通道（接力）：
   *   GET  /v1/service/handoffs?role=merge&state=routed   领待办（只看得到「派给它有的角色」和「派给它本人」的）
   *   GET  /v1/service/handoffs/:id                       读一个
   *   POST /v1/service/handoffs/:id/claim                 领取（routed → in_progress，承办方记成它）
   *   POST /v1/service/handoffs/:id/transition {to, reason, artifactRefs?}   汇报：done / failed / blocked
   * 做完交产物（POST /v1/service/artifacts）时引擎已经给这一棒结案了，之后再 transition 到 done 是幂等的（返回 200，不报错）。
   */
  const ServiceTransition = z.object({ to: z.string(), reason: z.string(), artifactRefs: z.array(z.string()).optional() })
  async function handleServiceHandoffs(req: IncomingMessage, res: ServerResponse, url: URL, service: { name: string; roles: string[] }, who: Ctx, id: string | undefined, action: string | undefined): Promise<void> {
    const visible = async (hid: string) => {
      const h = await collab.handoffs.get(hid)
      const role = h.assignee.role
      const ok = h.assignee.kind === 'service' && (h.assignee.id === service.name || (h.assignee.id === `role:${role}` && !!role && service.roles.includes(role)))
      if (!ok) throw new CollabError('HANDOFF_NOT_FOUND', `找不到交接：${hid}`) // 看不到的当作不存在，不透露别人的交接
      return h
    }
    if (!id) {
      if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET' })
      const role = url.searchParams.get('role') ?? undefined
      const state = url.searchParams.get('state') ?? undefined
      if (state && !HandoffStateSchema.safeParse(state).success) return json(res, 400, { error: 'bad_request', code: 'BAD_STATE', message: `未知状态：${state}` })
      return json(res, 200, { handoffs: await collab.handoffs.listForService(service.name, service.roles, { ...(role ? { role } : {}), ...(state ? { state: state as never } : {}) }) })
    }
    if (!action) {
      if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET' })
      return json(res, 200, await visible(id))
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' })
    if (action === 'claim') {
      await visible(id)
      return json(res, 200, await collab.handoffs.claim(who, id, service.roles))
    }
    const parsed = ServiceTransition.safeParse(await readJson(req))
    if (!parsed.success) return json(res, 400, { error: 'bad_request', code: 'BAD_INPUT', message: parsed.error.message })
    const to = HandoffStateSchema.safeParse(parsed.data.to)
    if (!to.success) return json(res, 400, { error: 'bad_request', code: 'BAD_STATE', message: `未知状态：${parsed.data.to}` })
    const cur = await visible(id)
    if (cur.state === to.data) return json(res, 200, { ...cur, note: '已经是这个状态' }) // 幂等：引擎在产物到达时已经结案
    await relayGuardLate(collab, who, cur) // 已被取消（超时 / 被人取消）的交接，迟到的汇报不再接收
    const updated = await collab.handoffs.transition(who, id, to.data, parsed.data.reason, parsed.data.artifactRefs ?? [])
    // 服务自己说做不了（failed / blocked）：没有产物可路由，引擎转人（blocked 的原交接随之结案成 failed，环境锁放开）；取消：放锁
    const route = await relayAfterTransition(collab, who, updated, to.data, parsed.data.reason)
    return json(res, 200, { ...(route ? await collab.handoffs.get(id) : updated), ...(route ? { route } : {}) })
  }

  const hosts = new Set<string>(opts.extraHosts ?? [])
  if (opts.publicUrl) hosts.add(new URL(opts.publicUrl).host.toLowerCase()) // 对外地址的 host 自动算允许的 Host（反向代理后面用域名访问）
  const http: Server = createServer((req, res) => {
    if (opts.trace) {
      const t0 = Date.now()
      res.on('finish', () => {
        const rpc = (req as IncomingMessage & { _rpc?: string })._rpc
        opts.trace!(`${new Date().toISOString()} ${req.method} ${req.url} proto=${req.headers['mcp-protocol-version'] ?? '-'} ua=${req.headers['user-agent'] ?? '-'} rpc=${rpc ?? '-'} -> ${res.statusCode} ${Date.now() - t0}ms`)
      })
    }
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', 'http://mothership')
        if (url.pathname === '/healthz') return json(res, 200, { ok: true })
        // 只接受发给本机地址的请求；带 Origin 的（浏览器页面发来的）一律不要
        const host = (req.headers.host ?? '').toLowerCase()
        // 管理页面自己发的请求带同源的 Origin（POST 会带），放行；别的来源一律不要（防别的网页借管理员的浏览器发请求）
        const sameOrigin = url.pathname.startsWith('/admin') && (req.headers.origin === `http://${host}` || req.headers.origin === `https://${host}`)
        if (!hosts.has(host) || (req.headers.origin && !sameOrigin)) {
          void audit.append('host.denied', ANONYMOUS, { host: req.headers.host, origin: req.headers.origin })
          return json(res, 403, { error: 'forbidden' })
        }
        if (await adminHandler(req, res, url)) return
        if (url.pathname === '/v1/device/start' || url.pathname === '/v1/device/token') return await handleDevice(req, res, url)
        if (url.pathname === '/v1/invites/redeem') return await handleRedeem(req, res)
        if (url.pathname.startsWith('/join/') || url.pathname === '/join') return joinPage(req, res, url)
        if (url.pathname === '/v1/public/info') return await handlePublicInfo(req, res)
        if (url.pathname.startsWith('/v1/service/')) return await handleService(req, res, url)
        const auth = await registry.authenticate(bearer(req))
        if (!auth.ok) {
          // 原因（没带 / 不存在 / 已吊销 / 已过期）只写审计，不告诉调用方
          void audit.append('auth.denied', ANONYMOUS, { reason: auth.reason, path: url.pathname, remote: clientIp(req) })
          return json(res, 401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer realm="mothership"' })
        }
        const bot = auth.bot
        if (url.pathname !== '/mcp') await markSeen(bot.id) // /mcp 自己会 touch（还要记客户端信息）
        if (url.pathname === '/mcp') return await handleMcp(req, res, bot)
        if (url.pathname === '/v1/push' && req.method === 'GET') return await handlePush(req, res, bot)
        if (url.pathname === '/v1/lease') return await handleLease(req, res, bot)
        if (url.pathname === '/v1/sync/journal') return await handleSync(req, res, bot, url)
        if (url.pathname === '/v1/prompts') return await handlePrompts(req, res, bot)
        if (url.pathname === '/v1/me/prompts') return await handleMyPrompts(req, res, bot, url)
        if (url.pathname === '/v1/token/refresh') return await handleRefresh(req, res, bot, auth.viaGrace)
        if (url.pathname === '/v1/health') return await handleHealth(req, res, bot)
        if (url.pathname === '/v1/diagnostics') return await handleDiagnostics(req, res, bot)
        if (url.pathname === '/v1/directory') return await handleDirectory(req, res, bot, url)
        if (url.pathname === '/v1/memory/team') return await handleTeamMemory(req, res, bot, url)
        if (url.pathname === '/v1/memory/team/proposals') return await handleProposals(req, res, bot, url)
        if (url.pathname === '/v1/inbox/status') return await handleInboxStatus(req, res, bot, url)
        if (url.pathname === '/v1/inbox/summary') return await handleInboxSummary(req, res, bot, url)
        if (url.pathname === '/v1/roles') return await handleRoles(req, res)
        if (url.pathname === '/v1/branding') return await handleBranding(req, res)
        if (url.pathname === '/v1/me/settings') return await handleSettings(req, res, bot)
        if (url.pathname.startsWith('/v1/me/memory-snapshots/')) {
          const r = await handleMemorySnapshotRequest({ snapshots: memorySnapshots }, { method: req.method ?? 'GET', path: url.pathname, bot, body: req.method === 'PUT' ? await readJson(req, 160 * 1024) : undefined })
          if (r) return json(res, r.status, r.body)
        }
        if (await panel.handle(req, res, url, bot)) return
        if (url.pathname === '/v1/me/wakes') return await handleWakeReport(req, res, bot)
        if (url.pathname === '/v1/me/profile') return await handleProfile(req, res, bot)
        if (url.pathname === '/v1/me/role-request') return await handleRoleRequest(req, res, bot)
        if (url.pathname === '/v1/me' && req.method === 'GET') {
          const lease = await registry.leaseOf(bot.id)
          return json(res, 200, { id: bot.id, owner: bot.owner, ownerName: (await registry.ownerNames()).get(bot.owner) ?? bot.owner, role: bot.role, trust: bot.trust, displayName: bot.displayName ?? bot.id, avatar: bot.avatar, description: bot.description ?? '', expiresAt: bot.expiresAt, online: await registry.isOnline(bot), lease: lease ? { instance: lease.instance } : null, tools: toolsFor(bot.trust), promptLog: promptLog.enabled(), promptAiReplies: promptLog.aiRepliesEnabled() })
        }
        json(res, 404, { error: 'not found' })
      } catch (error) {
        if (res.headersSent) return void res.end()
        const api = error instanceof CollabError ? API_ERRORS[error.code] : undefined
        if (api) return json(res, api.status, { error: api.error, message: (error as Error).message })
        const status = error instanceof HttpError ? error.status : 500
        json(res, status, { error: status === 500 ? 'internal error' : (error as Error).message })
        if (status === 500) console.error(`[mothership] ${(error as Error).stack}`)
      }
    })()
  })

  await new Promise<void>(resolve => http.listen(opts.port ?? 0, opts.host ?? '127.0.0.1', resolve))
  const port = (http.address() as AddressInfo).port
  hosts.add(`127.0.0.1:${port}`).add(`localhost:${port}`)

  let lastHubSweep = 0
  const timers = [
    setInterval(() => void dispatcher.scan(SYSTEM).catch(error => console.error(`[mothership] 调度器：${(error as Error).message}`)), opts.scanIntervalMs ?? 500),
    setInterval(() => void mailbox.maintain(SYSTEM).catch(error => console.error(`[mothership] 后台维护：${(error as Error).message}`)), opts.sweepIntervalMs ?? 5000),
    // 设备码清理 + 团队记忆门铃（命令行批准的条目是另一个进程写的库，靠这里的扫描响铃）
    setInterval(
      () =>
        void (async () => {
          await deviceLogin.maintain()
          await teamMemory.announce()
          if (opts.relaySweepMs !== 0) await relaySweep(collab)
          if (opts.relaySweepMs !== 0 && now().getTime() - lastHubSweep >= (opts.hubSweepMs ?? 30_000)) {
            lastHubSweep = now().getTime()
            await relayHub.sweep()
            await relayHub.purge()
            await deliveryCards.sweep() // 交付卡：在线校验超时没交齐的，记「未核对」
            attachments.purge()
            const tr = heartbeats.transitions()
            for (const r of tr.offline) {
              await relayHub.serviceEvent('service.offline', r)
              heartbeats.mark(r.service, r.instance, true)
            }
            for (const r of tr.recovered) {
              await relayHub.serviceEvent('service.recovered', r)
              heartbeats.mark(r.service, r.instance, false)
            }
          } // 接力超时：每个维护周期（默认 5 秒）扫一遍，所以超时秒数的精度约 5 秒
        })().catch(error => console.error(`[mothership] 后台维护：${(error as Error).message}`)),
      opts.sweepIntervalMs ?? 5000
    )
  ]
  // 接力环节超时：bot 改派、服务转人（见 collab/relay.ts relaySweep）
  // 任务树：派发到点的子任务、门铃、卡住检测
  timers.push(setInterval(() => void tasks.tick().catch(error => console.error(`[mothership] 任务：${(error as Error).message}`)), opts.taskTickMs ?? 10_000))
  if ((opts.promptMaintainMs ?? 60_000) > 0) timers.push(setInterval(() => void Promise.all([promptLog.maintain(), promptSummaries.maintain()]).catch(error => console.error(`[mothership] 会话日志后台维护：${(error as Error).message}`)), opts.promptMaintainMs ?? 60_000))
  for (const t of timers) t.unref()

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    collab,
    store,
    registry,
    mailbox,
    broadcasts,
    profiles,
    social,
    journal,
    promptLog,
    promptSummaries,
    audit,
    dispatcher,
    deviceLogin,
    directory,
    teamMemory,
    wakeReports,
    kill,
    adminTokens,
    serviceTokens,
    relaySettings,
    botRepos,
    relayHub,
    deliveryCards,
    attachments,
    heartbeats,
    tasks,
    refreshRoles,
    close: async () => {
      for (const t of timers) clearInterval(t)
      panel.close()
      for (const c of pushConns.values()) {
        endReasons.set(c.res, 'mothership-stop')
        c.res.end()
      }
      pushConns.clear()
      http.closeAllConnections()
      await new Promise<void>(resolve => http.close(() => resolve()))
      await audit.flush()
      await registry.close()
    }
  }
}
