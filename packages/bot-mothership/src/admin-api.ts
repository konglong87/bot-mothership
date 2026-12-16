import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'
import { ARTIFACT_TYPES, CollabError, HUMAN_DECIDED_TYPES, SAFE_ID, formatRef } from './collab/types.ts'
import type { ArtifactType, Handoff, Manifest } from './collab/types.ts'
import { confirmAndRoute } from './collab/collab.ts'
import { decideGate, ownerOf, relayAfterCancel, relayFacts, relayGraphFacts, relayRepo, relayRepos } from './collab/relay.ts'
import { decideRequirementGate, recheckRequirement, reqGateCardFacts, reqGateEnabled, reqGateGateView, reqGateView, waiveProblem } from './collab/req-gate.ts'
import { deriveEnvLocks, deriveRelayGraph } from './collab/relay-graph.ts'
import type { RelayGraph } from './collab/relay-graph.ts'
import { GATE_KINDS, GATE_STATES } from './collab/relay-gates.ts'
import type { RelayHub } from './relay-hub.ts'
import type { Attachments } from './attachments.ts'
import type { Heartbeats } from './heartbeats.ts'
import type { JoinSettings } from './join-settings.ts'
import type { TaskService } from './collab/tasks.ts'
import { adminTasksRoute } from './collab/task-tools.ts'
import { adminTemplatesRoute } from './collab/template-settings.ts'
import type { TemplateSettings } from './collab/template-settings.ts'
import type { RelaySettings } from './relay-settings.ts'
import type { DeliveryCards } from './delivery-cards.ts'
import type { Collab } from './collab/collab.ts'
import type { AuditEntry } from './collab/audit.ts'
import type { Ctx } from './collab/types.ts'
import type { AdminTokens } from './admin-auth.ts'
import { explicitMrUrl, fillTemplate } from './mr-links.ts'
import { logoOrigin } from './branding.ts'
import type { Broadcasts } from './broadcast.ts'
import { ANONYMOUS } from './audit.ts'
import type { MothershipAudit } from './audit.ts'
import type { DeviceLogin } from './device-login.ts'
import type { LimitSettings } from './limit-settings.ts'
import type { NewBotDefaults } from './new-bot-defaults.ts'
import { FREE_REASON } from './view-settings.ts'
import type { ViewSettings } from './view-settings.ts'
import { DIAG_PULL_ACTION, DIAG_RETENTION_DAYS } from './diagnostics.ts'
import type { Diagnostics } from './diagnostics.ts'
import type { BrandingSettings } from './branding-settings.ts'
import { parsePersonName } from './people.ts'
import type { People } from './people.ts'
import { Invites } from './invites.ts'
import { pausedIn } from './kill.ts'
import { DEFAULT_SETTINGS } from './settings.ts'
import type { KillSwitch } from './kill.ts'
import type { Mailbox } from './mailbox.ts'
import { WORK_STAGES, WORK_STATUS_KINDS, buildTimeline, deriveWorkItem, readContentFacts } from './collab/work-items.ts'
import type { WorkItemBot, WorkItemCard, WorkItemMessage, WorkStep } from './collab/work-items.ts'
import type { Profiles } from './profile.ts'
import { isSessionId, parseAdminFilter } from './prompt-log.ts'
import type { PromptLog } from './prompt-log.ts'
import type { PromptSummaries } from './prompt-summary.ts'
import type { Social } from './social.ts'
import type { BotRole, BotRow, HealthRow, MessageRecord, PresenceRow, Trust } from './model.ts'
import { onlineOf, type Registry } from './registry.ts'
import type { MothershipStore } from './store/types.ts'
import type { TeamMemory } from './team-memory.ts'
import type { BotRepos } from './bot-repos.ts'

/** 接口的具体形状见 admin-ui/API.md；tests 里的 describeAdminContract 是同一份约定的自动检查。 */

export interface AdminDeps {
  /** 请求的来源地址（可信代理后面取 X-Forwarded-For，见 client-ip.ts）；不给就是连接的对端地址。 */
  clientIp?: (req: IncomingMessage) => string
  store: MothershipStore
  registry: Registry
  mailbox: Mailbox
  broadcasts: Broadcasts
  profiles: Profiles
  social: Social
  deviceLogin: DeviceLogin
  teamMemory: TeamMemory
  botRepos: BotRepos
  kill: KillSwitch
  adminTokens: AdminTokens
  collab: Collab
  /** 把注册表里各环节的 bot 名单刷新进协作层配置（路由挑 bot 用）；自动开棒前调一次，免得用到上次 bot 请求时的旧名单。 */
  refreshRoles?: () => Promise<void>
  audit: MothershipAudit
  limitSettings: LimitSettings
  relaySettings: RelaySettings
  relayHub: RelayHub
  /** 仓库交付卡（0.9.1）。 */
  deliveryCards: DeliveryCards
  attachments: Attachments
  heartbeats: Heartbeats
  promptLog: PromptLog
  promptSummaries: PromptSummaries
  newBotDefaults: NewBotDefaults
  viewSettings: ViewSettings
  /** 插件诊断（1.4.0）：成员插件上传的运行日志，每个 bot 最近一份；全局开关。 */
  diagnostics: Diagnostics
  /** 品牌名（后台「设置」页可改，存数据库，优先于配置文件）。 */
  brandingSettings: BrandingSettings
  joinSettings: JoinSettings
  /** 任务树（总管、子任务）和流程模板（内置 + 后台覆盖）。 */
  tasks: TaskService
  templateSettings: TemplateSettings
  people: People
  invites: Invites
  /** 对外的母舰地址（邀请链接用）；不填就按请求的 Host 推出来。 */
  publicUrl?: string
  memoryApprovers: string[]
  now: () => Date
  /** 管理页面所在目录（admin-ui/public）；不存在就不提供 /admin/ 页面。 */
  webDir: string
  /** 允许把管理页面嵌进来的网页来源（例如 DSH 管理面板插件所在的 http://127.0.0.1:3911）；默认空 = 谁都不能嵌（防点击劫持）。 */
  frameAncestors?: string[]
}

/** 路由返回它 = 用 201 回复（创建成功）。 */
class Created {
  readonly body: unknown
  constructor(body: unknown) {
    this.body = body
  }
}

class ApiFail extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}
const bad = (message: string) => new ApiFail(400, 'bad_request', message)
const notFound = (message: string) => new ApiFail(404, 'not_found', message)

/** 业务错误码 → HTTP 状态。没列出的 CollabError 当作 400（参数或规则不允许），其余才是 500。 */
const CODE_STATUS: Record<string, [number, string]> = {
  UNKNOWN_BOT: [404, 'not_found'],
  UNKNOWN_OWNER: [404, 'not_found'],
  UNKNOWN_PERSON: [404, 'not_found'],
  BOT_ID_TAKEN: [409, 'conflict'],
  UNKNOWN_CODE: [404, 'not_found'],
  UNKNOWN_PROPOSAL: [404, 'not_found'],
  UNKNOWN_REQUEST: [404, 'not_found'],
  ROLE_EXISTS: [409, 'conflict'],
  ROLE_IN_USE: [409, 'conflict'],
  NOT_FOUND: [404, 'not_found'],
  NOT_APPROVER: [403, 'not_approver'],
  NOT_PENDING: [409, 'conflict'],
  NOT_DEAD: [409, 'conflict'],
  NOT_DRAFT: [409, 'conflict'],
  NEWER_CONFIRMED: [409, 'conflict'],
  BOT_REVOKED: [409, 'conflict'],
  CODE_EXPIRED: [409, 'conflict'],
  KEY_NOT_FOUND: [409, 'conflict'],
  BAD_SCOPE: [400, 'bad_request'],
  GATE_NOT_FOUND: [404, 'not_found'],
  GATE_NOT_PENDING: [409, 'gate_not_pending'],
  GATE_DENIED: [403, 'forbidden'],
  GATE_NO_AUTO: [403, 'forbidden'],
  REQ_GATE_REQUIRED: [409, 'req_gate_required'],
  REQ_GATE_OFF: [409, 'conflict'],
  CHECK_NOT_FOUND: [404, 'not_found'],
  PROBLEM_NOT_FOUND: [404, 'not_found'],
  REVISION_CONFLICT: [409, 'conflict'],
  NOT_AWAITING: [409, 'conflict'],
  NOT_CANCELLABLE: [409, 'conflict'],
  STALE_SHA: [409, 'stale_sha'], // 针对旧提交，结论已作废
  CARD_NOT_FOUND: [404, 'not_found'],
  CARD_MANAGED: [409, 'card_managed'],
  CARD_CONFLICT: [409, 'card_conflict'],
  CARD_NOT_READY: [409, 'card_not_ready'],
  CARD_BAD_CONTENT: [400, 'card_bad_content'],
  PIPELINE_ACK_REQUIRED: [409, 'pipeline_ack_required'],
  NOT_CHECKABLE: [409, 'conflict'],
  REASON_REQUIRED: [400, 'reason_required'],
  TEMPLATE_NOT_FOUND: [404, 'not_found'],
  TEMPLATE_CONFLICT: [409, 'conflict'],
  TEMPLATE_EXISTS: [409, 'conflict'],
  TEMPLATE_BUILTIN: [409, 'conflict'],
  TEMPLATE_CUSTOM: [409, 'conflict'],
  RATE_LIMITED: [429, 'rate_limited']
}

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' }
const csp = (frameAncestors: readonly string[] = [], imgOrigin?: string) =>
  `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:${imgOrigin ? ` ${imgOrigin}` : ''}; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors ${frameAncestors.length ? frameAncestors.join(' ') : "'none'"}`
const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': csp()
}
const send = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY })
  res.end(JSON.stringify(value))
}
const startOfToday = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString()
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > 64 * 1024) throw new ApiFail(413, 'payload_too_large', '请求体太大')
    chunks.push(c as Buffer)
  }
  if (chunks.length === 0) return {}
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('not object')
    return v as Record<string, unknown>
  } catch {
    throw bad('请求体不是合法的 JSON 对象')
  }
}

export function createAdminHandler(d: AdminDeps) {
  const bots = async () => d.registry.list()
  /** 紧急停止状态里，按人停止的每一项多带 targetName（主人的显示名，没设过 = 编号）。 */
  const withOwnerNames = async <K extends { owners: Array<{ target: string }> }>(k: K): Promise<K & { owners: Array<K['owners'][number] & { targetName: string }> }> => {
    const names = await d.people.names()
    return { ...k, owners: k.owners.map(o => ({ ...o, targetName: names.get(o.target) ?? o.target })) }
  }

  async function botView(b: BotRow, ctx: { leases: Map<string, { instance: string; acquiredAt: string; expiresAt: number }>; kills: Awaited<ReturnType<KillSwitch['list']>>; health: Map<string, HealthRow>; presence: Map<string, PresenceRow>; roleLabels: Map<string, string>; pending: Map<string, { devices: number; roleRequests: number; proposals: number }>; people: Map<string, string>; dispatch: Map<string, { pickup: 'auto' | 'manual'; wakeBudget: number | null; limit: number; wakesToday: number }> }) {
    const lease = ctx.leases.get(b.id)
    const h = ctx.health.get(b.id)
    const paused = pausedIn(ctx.kills, b)
    const online = onlineOf(b, { lease: !!lease, heartbeatAt: h?.reportedAt ?? null }, d.now().getTime())
    return {
      id: b.id,
      displayName: b.displayName ?? '',
      description: b.description ?? '',
      owner: b.owner,
      /** 主人的显示名（没设过 = 等于编号）；页面上统一显示「显示名（编号）」，两者相同只显示一个。 */
      ownerName: ctx.people.get(b.owner) ?? b.owner,
      role: b.role,
      roleLabel: ctx.roleLabels.get(b.role) ?? b.role,
      avatar: b.avatar,
      trust: b.trust,
      /** 客户端类型：ds-bot（DS Bot 插件）| claude-code | codex | other（设备码登录时自报） */
      clientKind: b.clientKind,
      status: b.status === 'revoked' ? 'revoked' : b.disabledAt ? 'disabled' : 'active',
      online,
      lastSeenAt: b.lastSeenAt,
      /** 推送通道这一次连上的时间（现在连着才有，名录里显示「已连接 N 分钟」） */
      connectedSince: online && ctx.presence.get(b.id)?.event === 'connect' ? ctx.presence.get(b.id)!.at : null,
      createdAt: b.createdAt,
      expiresAt: b.expiresAt,
      lease: lease ? { instance: lease.instance, acquiredAt: lease.acquiredAt, expiresAt: new Date(lease.expiresAt).toISOString() } : null,
      paused,
      /** 等管理员批准的事：想换发令牌的设备码、改角色申请、它提交的记忆提议（名录「座位」视图的黄点用） */
      pending: ctx.pending.get(b.id) ?? { devices: 0, roleRequests: 0, proposals: 0 },
      client: b.clientName ? { name: b.clientName, version: b.clientVersion ?? '' } : null,
      /** 自动接单档位（auto 自动开干 | manual 手动）、管理员单独设的每天唤醒上限（null = 用全局默认）、实际上限、今天已被唤醒的次数 */
      dispatch: ctx.dispatch.get(b.id) ?? { pickup: 'auto' as const, wakeBudget: null, limit: d.mailbox.wake.dailyDefault, wakesToday: 0 },
      health: h ? { reportedAt: h.reportedAt, plugin: h.plugin, dsh: h.dsh, dsBot: h.dsBot, binding: h.binding, wakeups1h: h.wakeups1h, failures1h: h.failures1h, ...(h.usage ? { usage: h.usage } : {}), ...(h.capability ? { capability: h.capability, ...(h.capabilityNote ? { capabilityNote: h.capabilityNote } : {}) } : {}) } : null
    }
  }

  async function botViews(filter: Partial<Record<'owner' | 'role' | 'trust' | 'status', string>> = {}) {
    const [all, kills, health, presence, devices, roleRequests, proposals] = await Promise.all([bots(), d.kill.list(), d.store.admin.listHealth(), d.store.admin.lastPresencePerBot(), d.deviceLogin.list(false), d.profiles.listRequests('pending'), d.teamMemory.list('pending')])
    const pending = new Map<string, { devices: number; roleRequests: number; proposals: number }>()
    const bump = (id: string | null | undefined, k: 'devices' | 'roleRequests' | 'proposals') => {
      if (!id) return
      const c = pending.get(id) ?? { devices: 0, roleRequests: 0, proposals: 0 }
      c[k] += 1
      pending.set(id, c)
    }
    for (const v of devices) if (v.state === 'pending') bump(v.request.wantBotId, 'devices')
    for (const r of roleRequests) bump(r.botId, 'roleRequests')
    for (const p of proposals) bump(p.via, 'proposals')
    const leases = new Map<string, { instance: string; acquiredAt: string; expiresAt: number }>()
    for (const b of all) {
      const l = await d.registry.leaseOf(b.id)
      if (l) leases.set(b.id, l)
    }
    const roleLabels = new Map((await d.registry.roles.list()).map(r => [r.key, r.label]))
    const used = await d.mailbox.wake.usedTodayAll()
    const stored = new Map((await d.store.settings.all()).map(r => [r.botId, { ...DEFAULT_SETTINGS, ...r.settings }]))
    const dispatch = new Map(
      all.map(b => {
        const s = stored.get(b.id) ?? DEFAULT_SETTINGS
        return [b.id, { pickup: s.pickup, wakeBudget: s.wakeBudget ?? null, limit: d.mailbox.wake.budgetOf(s), wakesToday: used.get(b.id) ?? 0 }] as const
      })
    )
    const ctx = { leases, kills, health: new Map(health.map(h => [h.botId, h])), presence: new Map(presence.map(p => [p.botId, p])), roleLabels, pending, people: await d.people.names(), dispatch }
    const views = []
    for (const b of all) views.push(await botView(b, ctx))
    return views.filter(v => (!filter.owner || v.owner === filter.owner) && (!filter.role || v.role === filter.role) && (!filter.trust || v.trust === filter.trust) && (!filter.status || v.status === filter.status))
  }

  const messageMeta = (m: MessageRecord) => ({
    id: m.id,
    seq: m.seq,
    sender: m.sender.replace(/^bot:/, ''),
    recipient: m.recipient.replace(/^bot:/, ''),
    kind: m.kind,
    workItem: m.workItem,
    hop: m.hop,
    status: m.status,
    attempts: m.attempts,
    createdAt: m.createdAt,
    deliveredAt: m.deliveredAt,
    ackedAt: m.ackedAt,
    deadAt: m.deadAt,
    lastError: m.lastError,
    replyTo: m.replyTo,
    bodyChars: [...m.body].length
  })

  async function proposalView(p: Awaited<ReturnType<TeamMemory['list']>>[number]) {
    const latest = p.op === 'add' || !p.key ? undefined : await d.store.teamMemory.latestEntry(p.space, p.key)
    return { ...p, ...(latest && latest.op !== 'remove' ? { current: { topic: latest.topic, text: latest.text } } : {}) }
  }

  /**
   * 交接领取时附过的团队记忆（审计 handoff.memories）和接手 bot 之后读过几条（审计 memory.read，只算附过的编号、在附上之后、同一个 bot）。
   * 要读整份审计，缓存 20 秒。返回 交接编号 → { keys, read, attachedAt }。
   */
  let memCache: { at: number; map: Map<string, { keys: string[]; read: number; attachedAt: string }> } | undefined
  async function handoffMemories() {
    const nowMs = d.now().getTime()
    if (memCache && nowMs - memCache.at < 20_000) return memCache.map
    const rows = ((await d.audit.read()) as unknown as AuditRow[]).filter(e => e.kind === 'handoff.memories' || e.kind === 'memory.read')
    const map = new Map<string, { keys: string[]; read: number; attachedAt: string }>()
    const owner = new Map<string, string>()
    for (const e of rows) {
      if (e.kind !== 'handoff.memories' || typeof e.handoffId !== 'string' || !Array.isArray(e.keys)) continue
      const keys = e.keys.filter((k): k is string => typeof k === 'string')
      const prev = map.get(e.handoffId)
      map.set(e.handoffId, { keys: [...new Set([...(prev?.keys ?? []), ...keys])], read: 0, attachedAt: prev?.attachedAt ?? e.at })
      owner.set(e.handoffId, String(e.bot ?? ''))
    }
    for (const [id, m] of map) {
      const readKeys = new Set<string>()
      for (const e of rows) if (e.kind === 'memory.read' && String(e.bot ?? '') === owner.get(id) && e.at >= m.attachedAt && Array.isArray(e.read)) for (const k of e.read) if (m.keys.includes(k as string)) readKeys.add(k as string)
      m.read = readKeys.size
    }
    memCache = { at: nowMs, map }
    return map
  }

  const breakerId = (b: { pairKey: string; workItem: string }) => `${b.pairKey}~${b.workItem}`

  // ---------- 文件 ----------
  const ownerNameOf = (m: Manifest, owners: Map<string, string>, names: Map<string, string>): string | null => {
    const owner = m.author.kind === 'bot' ? (owners.get(m.author.id) ?? null) : m.author.kind === 'service' ? null : m.author.id
    return owner === null ? null : (names.get(owner) ?? owner)
  }
  /** 机器产物（审核 / 合并 / 部署 / 测试）的结论，只取枚举值（pass / fail / merged ……），不含任何正文；读不出（链接文件、JSON 坏了、值不认识）是 null。给列表行显示「通过 / 失败」用，不写审计。 */
  const VERDICT_VALUES: Partial<Record<ArtifactType, { key: string; values: readonly string[] }>> = {
    review: { key: 'verdict', values: ['pass', 'changes', 'human'] },
    merge: { key: 'outcome', values: ['merged', 'conflict', 'blocked', 'rejected'] },
    deploy: { key: 'verdict', values: ['ok', 'failed'] },
    test: { key: 'verdict', values: ['pass', 'fail', 'human'] }
  }
  async function verdictOf(m: Manifest): Promise<string | null> {
    const spec = VERDICT_VALUES[m.type]
    if (!spec || m.link) return null
    try {
      const v = (JSON.parse(await d.collab.store.content(m)) as Record<string, unknown>)[spec.key]
      return typeof v === 'string' && spec.values.includes(v) ? v : null
    } catch {
      return null
    }
  }

  /**
   * MR 和提交的页面链接（给页面把 MR 号、提交号变成可点的链接）：只有带 ref 的文件才有。MR 文件正文里自带了 MR 链接就用它，
   * 否则用这个仓库在接力设置里写的链接模板拼；都没有就是 null（页面只显示 MR 号）。母舰不访问这些链接。
   */
  async function linksOf(m: Manifest): Promise<{ mrUrl: string | null; commitUrl: string | null }> {
    if (!m.ref) return { mrUrl: null, commitUrl: null }
    let cfg: { mrUrlTemplate?: string; commitUrlTemplate?: string } | undefined
    try {
      cfg = (await relayRepos(d.collab))[m.ref.repo]
    } catch {
      cfg = undefined
    }
    let mrUrl: string | null = null
    if (m.type === 'mr' && !m.link) {
      try {
        mrUrl = explicitMrUrl(await d.collab.store.content(m))
      } catch {
        mrUrl = null
      }
    }
    mrUrl ??= fillTemplate(cfg?.mrUrlTemplate, { repo: m.ref.repo, mrId: m.ref.mrId })
    return { mrUrl, commitUrl: fillTemplate(cfg?.commitUrlTemplate, { repo: m.ref.repo, sha: m.ref.sourceSha }) }
  }

  async function artifactView(m: Manifest, owners: Map<string, string>, names: Map<string, string>) {
    const links = await linksOf(m)
    return {
      ref: formatRef(m.workItem, m.type, m.version),
      project: m.project,
      workItem: m.workItem,
      type: m.type,
      version: m.version,
      round: m.round,
      status: m.status,
      /** 要人确认才算数的类型（requirement / design / plan）；doc、mr、review、merge 不用确认。草稿 + needsConfirm = 「待确认」。 */
      needsConfirm: HUMAN_DECIDED_TYPES.includes(m.type),
      format: m.format,
      author: m.author,
      authorOwner: m.author.kind === 'bot' ? (owners.get(m.author.id) ?? null) : m.author.kind === 'service' ? null : m.author.id,
      /** authorOwner 的显示名（没设过 = 等于编号）；没有主人是 null */
      authorOwnerName: ownerNameOf(m, owners, names),
      createdAt: m.createdAt,
      confirmedBy: m.confirmedBy ?? null,
      confirmedAt: m.confirmedAt ?? null,
      supersededBy: m.supersededBy ?? null,
      parentVersion: m.parentVersion ?? null,
      sha256: m.sha256,
      summary: m.summary ?? null,
      /** 机器产物的结论枚举值（review / test：pass、changes / fail、human；merge：merged、conflict、blocked、rejected；deploy：ok、failed）；其它类型和读不出的是 null。只增字段。 */
      verdict: await verdictOf(m),
      /** mr / review / merge / deploy / test 的 { repo, mrId, sourceSha }（MR 号、仓库、开发提交）；其它类型是 null。只增字段。 */
      mrRef: m.ref ? { repo: m.ref.repo, mrId: m.ref.mrId, sourceSha: m.ref.sourceSha } : null,
      /** MR 页面链接（https）：MR 正文里自带的，或按仓库的链接模板拼的；不知道就是 null。母舰不访问它。 */
      mrUrl: links.mrUrl,
      /** 提交页面链接（https），按仓库的提交链接模板拼；没配就是 null。 */
      commitUrl: links.commitUrl,
      /** 链接文件：内容在别处，母舰只记了链接（不会去读）；null = 内容存在母舰里。 */
      link: m.link ?? null,
      /** 有内容副本：{ format, bytes, sha256, capturedAt, sourceTitle? }（只有元数据，内容要「看内容」写理由，记审计）；null = 只有链接 / 内联。 */
      snapshot: m.snapshot ?? null,
      /** 仅 memory（记忆快照）：private | team；其它类型是 null。只增字段。 */
      visibility: m.visibility ?? null
    }
  }
  const ownersMap = async () => new Map((await bots()).map(b => [b.id, b.owner]))

  async function findManifest(workItem: string, type: string, version: string): Promise<Manifest> {
    if (!(ARTIFACT_TYPES as readonly string[]).includes(type) || !/^[1-9][0-9]*$/.test(version) || !SAFE_ID.test(workItem)) throw bad('文件编号不合法')
    try {
      return await d.collab.store.find(workItem, type as ArtifactType, { version: Number(version) })
    } catch {
      throw notFound(`没有这份文件：${workItem}/${type}@v${version}`)
    }
  }

  // ---------- 上线历史 ----------
  const DAY = 86_400_000
  type Session = { instance: string; from: string; to: string | null; seconds: number; endReason: string | null }
  function sessionsOf(events: PresenceRow[], nowMs: number): Session[] {
    const out: Session[] = []
    let open: { instance: string; from: string } | undefined
    const close = (to: string, reason: string | null) => {
      if (!open) return
      out.push({ instance: open.instance, from: open.from, to, seconds: Math.max(0, Math.round((Date.parse(to) - Date.parse(open.from)) / 1000)), endReason: reason })
      open = undefined
    }
    for (const e of events) {
      if (e.event === 'connect') {
        close(e.at, 'superseded')
        open = { instance: e.instance, from: e.at }
      } else close(e.at, e.reason)
    }
    if (open) out.push({ instance: open.instance, from: open.from, to: null, seconds: Math.max(0, Math.round((nowMs - Date.parse(open.from)) / 1000)), endReason: null })
    return out
  }
  /** 每天（本地时间）在线多少秒：把每段连接按零点切开。 */
  function dailyActive(sessions: Session[], nowMs: number, days: number): Array<{ date: string; activeSeconds: number }> {
    const today = new Date(nowMs)
    const start0 = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
    const rows = Array.from({ length: days }, (_, i) => {
      const t = new Date(start0 - (days - 1 - i) * DAY)
      return { t0: new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime(), date: `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`, ms: 0 }
    })
    for (const s of sessions) {
      const a = Date.parse(s.from)
      const b = s.to ? Date.parse(s.to) : nowMs
      for (const r of rows) {
        const t1 = new Date(new Date(r.t0).getFullYear(), new Date(r.t0).getMonth(), new Date(r.t0).getDate() + 1).getTime()
        const overlap = Math.min(b, t1) - Math.max(a, r.t0)
        if (overlap > 0) r.ms += overlap
      }
    }
    return rows.map(r => ({ date: r.date, activeSeconds: Math.round(r.ms / 1000) }))
  }

  // ---------- 活动轨迹 ----------
  type AuditRow = { at: string; kind: string; actor?: { kind?: string; id?: string }; admin?: string; [k: string]: unknown }
  const sv = (v: unknown): string => (typeof v === 'string' ? v.replace(/^bot:/, '') : String(v ?? '?'))
  function describe(e: AuditRow, id: string): { type: string; summary: string; data: Record<string, unknown> } | undefined {
    const mine = e.actor?.kind === 'bot' && e.actor.id === id
    const wi = typeof e.workItem === 'string' ? ` · ${e.workItem}` : ''
    switch (e.kind) {
      case 'message.send':
        if (mine) return { type: e.kind, summary: `发出${String(e.msgKind ?? '消息')} → ${sv(e.to)}${wi}`, data: { messageId: e.id, to: sv(e.to), workItem: e.workItem ?? null } }
        if (e.to === `bot:${id}`) return { type: 'message.incoming', summary: `${sv(e.from)} 发来${String(e.msgKind ?? '消息')}（待领取）${wi}`, data: { messageId: e.id, from: sv(e.from), workItem: e.workItem ?? null } }
        return undefined
      case 'message.deliver':
        return mine ? { type: e.kind, summary: `领取 ${sv(e.from)} 的${String(e.msgKind ?? '消息')}（第 ${String(e.attempt ?? 1)} 次投递；通常是被唤醒后来拉）`, data: { messageId: e.id, from: sv(e.from) } } : undefined
      case 'message.ack':
        return mine ? { type: e.kind, summary: '确认处理完一条消息', data: { messageId: e.id ?? null } } : undefined
      case 'message.nack':
        return mine ? { type: e.kind, summary: `处理失败，退回消息：${String(e.reason ?? '')}`.slice(0, 120), data: {} } : undefined
      case 'message.rejected':
        return mine ? { type: e.kind, summary: `发消息被拒绝：${String(e.code ?? '')}`, data: { code: e.code ?? null } } : undefined
      case 'handoff.create':
      case 'handoff.transition':
        return mine ? { type: e.kind, summary: e.kind === 'handoff.create' ? `创建交接 ${String(e.handoffId ?? '')}` : `交接 ${String(e.handoffId ?? '')}：${String(e.from ?? '?')} → ${String(e.to ?? '?')}`, data: { handoffId: e.handoffId ?? null } } : undefined
      case 'artifact.put':
        return mine ? { type: e.kind, summary: `写文件 ${String(e.ref ?? '')}`, data: { ref: e.ref ?? null } } : undefined
      case 'memory.propose':
        return mine ? { type: e.kind, summary: `提议团队记忆（${String(e.op ?? '')}）`, data: { proposalId: e.proposalId ?? null } } : undefined
      case 'memory.apply':
      case 'memory.apply.self_declared':
        return e.via === id || mine ? { type: e.kind, summary: '团队记忆提议生效', data: { proposalId: e.proposalId ?? null } } : undefined
      case 'memory.reject':
        return mine ? { type: e.kind, summary: '团队记忆提议被拒绝', data: { proposalId: e.proposalId ?? null } } : undefined
      case 'admin.broadcast.deliver':
        return e.botId === id ? { type: e.kind, summary: `收到管理员 ${String(e.admin ?? '?')} 的周知（第 ${String(e.attempt ?? 1)} 次投递）`, data: { broadcastId: e.broadcastId ?? null } } : undefined
      case 'admin.broadcast.read':
        return e.botId === id ? { type: e.kind, summary: `确认已读管理员 ${String(e.admin ?? '?')} 的周知`, data: { broadcastId: e.broadcastId ?? null } } : undefined
      case 'token.refresh':
        return mine ? { type: e.kind, summary: '续期令牌', data: {} } : undefined
      default:
        if (e.kind.startsWith('admin.') && (e.botId === id || e.target === id)) return { type: e.kind, summary: `管理员 ${String(e.admin ?? '?')}：${e.kind}${e.reason ? `（${String(e.reason)}）` : ''}`, data: {} }
        return undefined
    }
  }
  async function activityOf(id: string, q: URLSearchParams) {
    const limit = Math.min(Math.max(Number(q.get('limit') ?? 100) || 100, 1), 500)
    const before = q.get('before')
    const type = q.get('type')
    const all = (await d.audit.read()) as unknown as AuditRow[]
    const events: Array<{ at: string; type: string; summary: string; data: Record<string, unknown> }> = []
    for (const e of all) {
      const x = describe(e, id)
      if (x) events.push({ at: e.at, ...x })
    }
    for (const p of await d.store.admin.listPresence(id)) {
      events.push({ at: p.at, type: `presence.${p.event}`, summary: p.event === 'connect' ? `连上母舰（实例 ${p.instance}）` : `断开（${({ closed: '对方关闭连接', replaced: '同一实例重连', 'revoked-or-disabled': '令牌被吊销或停用', 'mothership-restart': '母舰重启', 'mothership-stop': '母舰停止' } as Record<string, string>)[p.reason ?? ''] ?? p.reason ?? '未知'}）`, data: { instance: p.instance } })
    }
    let list = events.sort((a, b) => b.at.localeCompare(a.at))
    if (type) list = list.filter(e => e.type === type || e.type.startsWith(`${type}.`))
    if (before) list = list.filter(e => e.at < before)
    const page = list.slice(0, limit)
    return { events: page, next: list.length > limit ? page[page.length - 1]!.at : null }
  }

  // ---------- 对话 ----------
  type Conv = { id: string; group: 'workItem' | 'pair'; workItem: string | null; bots: string[]; workItems: string[]; messageCount: number; firstAt: string; lastAt: string; deadCount: number; pendingCount: number; lastMessageId?: string; lastSender?: string; lastKind?: string; lastBodyChars?: number }
  const isBot = (a: string) => a.startsWith('bot:')
  async function botMessages(): Promise<MessageRecord[]> {
    return (await d.store.messages.search({ limit: 20000, order: 'asc' })).filter(m => isBot(m.sender) && isBot(m.recipient))
  }
  function convsOf(msgs: MessageRecord[], group: 'workItem' | 'pair'): Array<Conv & { messages: MessageRecord[] }> {
    const map = new Map<string, Conv & { messages: MessageRecord[] }>()
    for (const m of msgs) {
      const a = m.sender.slice(4)
      const b = m.recipient.slice(4)
      const pair = [a, b].sort()
      const key = group === 'workItem' ? `w~${m.workItem ?? '-'}` : `p~${pair[0]}~${pair[1]}`
      let c = map.get(key)
      if (!c) {
        c = { id: key, group, workItem: group === 'workItem' ? m.workItem : null, bots: [], workItems: [], messageCount: 0, firstAt: m.createdAt, lastAt: m.createdAt, deadCount: 0, pendingCount: 0, messages: [] }
        map.set(key, c)
      }
      for (const x of [a, b]) if (!c.bots.includes(x)) c.bots.push(x)
      if (m.workItem && !c.workItems.includes(m.workItem)) c.workItems.push(m.workItem)
      c.messageCount += 1
      c.lastAt = m.createdAt
      if (m.status === 'dead') c.deadCount += 1
      if (m.status === 'pending' || m.status === 'claimed') c.pendingCount += 1
      c.messages.push(m)
    }
    for (const c of map.values()) c.bots.sort()
    return [...map.values()]
  }
  /** 对话的元数据：多带最后一条消息的编号、发件人、种类、字数（没有正文；页面要预览就用编号去看正文）。 */
  const convMeta = ({ messages, ...c }: Conv & { messages: MessageRecord[] }): Conv => {
    const last = messages.at(-1)
    return last ? { ...c, lastMessageId: last.id, lastSender: last.sender.replace(/^bot:/, ''), lastKind: last.kind, lastBodyChars: [...last.body].length } : c
  }

  // ---------- 任务看板 ----------
  /** 看板一次最多算最近更新的这么多个工作项（按文件的最近变化排序后截断）。 */
  const BOARD_SCAN_MAX = 500
  const HANDOFF_MSG_KEY = /^(HO-.+-[0-9]+):/

  /** 看板每个请求都要的共同输入：bot（在线 / 停止）、人的显示名、角色换环节、未重置的熔断。 */
  async function boardContext() {
    const [views, names, roleRows, breakers] = await Promise.all([botViews(), d.people.names(), d.registry.roles.list(), d.mailbox.openBreakers()])
    const bots = new Map<string, WorkItemBot>(views.map(v => [v.id, { id: v.id, owner: v.owner, ownerName: v.ownerName, role: v.role, clientKind: v.clientKind, online: v.online, lastSeenAt: v.lastSeenAt, paused: v.paused, wake: { manual: v.dispatch.pickup === 'manual', overBudget: v.dispatch.wakesToday >= v.dispatch.limit, used: v.dispatch.wakesToday, limit: v.dispatch.limit } }]))
    const steps = new Map(roleRows.map(r => [r.key, r.step]))
    const stepOf = (role: string): WorkStep | null => (steps.get(role) as WorkStep | null | undefined) ?? (['requirement', 'design', 'dev', 'review'].includes(role) ? (role as WorkStep) : null)
    const breakerBy = new Map<string, Array<{ openedAt: string }>>()
    for (const b of breakers) breakerBy.set(b.workItem, [...(breakerBy.get(b.workItem) ?? []), { openedAt: b.openedAt }])
    return { bots, names, stepOf, breakerBy }
  }
  type BoardContext = Awaited<ReturnType<typeof boardContext>>

  const messageFacts = (m: MessageRecord): WorkItemMessage => ({ id: m.id, sender: m.sender, recipient: m.recipient, kind: m.kind, status: m.status, attempts: m.attempts, createdAt: m.createdAt, answeredAt: m.answeredAt, deadAt: m.deadAt, ...(m.kind === 'handoff' && m.idempotencyKey && HANDOFF_MSG_KEY.test(m.idempotencyKey) ? { handoffId: HANDOFF_MSG_KEY.exec(m.idempotencyKey)![1]! } : {}) })

  /** 派生一个工作项的卡片（只读：文件、交接、消息元数据，不含正文）。 */
  async function deriveBoardItem(bc: BoardContext, project: string, workItem: string, manifests: Manifest[]) {
    const handoffs = await d.collab.handoffs.listIn(project, workItem)
    const messages = (await d.store.messages.search({ workItem, order: 'asc', limit: 1000 })).map(messageFacts)
    const facts = await readContentFacts(d.collab.store, manifests)
    let rf = await relayFacts(d.collab, workItem) // 接力仓库的工作项：看板要知道关卡、环境、有没有测试通过结束；没启用接力 = undefined，按旧规则派生
    const reportItem = await d.store.reports.getItem(workItem)
    const reportNodes = reportItem ? await d.store.reports.listNodes(workItem) : []
    // 只有上报、还没有产物的工作项：仓库开了接力，「来源系统完成」就不算完成（测试通过才算）
    const reportRelay = !rf && reportItem?.repo ? await relayRepo(d.collab, reportItem.repo) : undefined
    const relay = rf ? { env: rf.env, gates: rf.gates, endedAt: rf.endedAt } : reportRelay?.enabled ? { env: reportRelay.env, gates: [], endedAt: null } : undefined
    const reqGate = reqGateEnabled(d.collab) && manifests.some(m => m.type === 'requirement' && m.instructor) ? await reqGateCardFacts(d.collab, project, workItem) : undefined // 需求门禁：带指示人的需求草稿按检查结果派生状态
    const owner = reportItem?.owner ?? ownerOf(d.collab, workItem, manifests)
    const live = (await d.relayHub.liveMarks())[workItem]
    const card = deriveWorkItem({ now: d.now(), project, workItem, manifests, handoffs, messages, ...facts, ...(relay ? { relay } : {}), ...(reqGate ? { reqGate } : {}), ...(reportItem ? { report: { item: reportItem, nodes: reportNodes } } : {}), owner, ...(live ? { live } : {}), breakers: bc.breakerBy.get(workItem) ?? [], bots: bc.bots, stepOf: bc.stepOf, personName: id => bc.names.get(id) ?? id })
    return { card, handoffs, messages, reportItem, reportNodes }
  }

  /** 最近更新的至多 BOARD_SCAN_MAX 个工作项的卡片，按 updatedAt 从新到旧。 */
  async function boardCards(): Promise<WorkItemCard[]> {
    const groups = new Map<string, { project: string; manifests: Manifest[]; recent: string }>()
    for (const m of await d.collab.store.list()) {
      if (m.type === 'memory') continue // 记忆快照不是工作项，不进看板
      const g = groups.get(m.workItem) ?? { project: m.project, manifests: [], recent: '' }
      g.manifests.push(m)
      for (const t of [m.createdAt, m.confirmedAt ?? '']) if (t > g.recent) g.recent = t
      groups.set(m.workItem, g)
    }
    for (const item of await d.store.reports.listItems()) {
      const g = groups.get(item.workItem) ?? { project: item.project ?? `src-${item.source}`, manifests: [], recent: '' }
      if (item.updatedAt > g.recent) g.recent = item.updatedAt
      groups.set(item.workItem, g)
    }
    const picked = [...groups.entries()].sort((a, b) => b[1].recent.localeCompare(a[1].recent)).slice(0, BOARD_SCAN_MAX)
    const bc = await boardContext()
    const cards: WorkItemCard[] = []
    for (const [workItem, g] of picked) {
      const card = (await deriveBoardItem(bc, g.project, workItem, g.manifests)).card
      // 任务树里的工作项：标题用任务标题；父任务带「n / m 个子任务完成」
      const task = await d.tasks.get(workItem)
      if (task) card.title = task.parentId ? task.title : `${task.title}（${(await d.tasks.progress(task.id)).label}）`
      cards.push(card)
    }
    return cards.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.workItem.localeCompare(b.workItem))
  }

  /** 「要人处理」的数：waitingHuman = 等人确认的草稿（有确认按钮的），waitingMerge = 等人下合并命令，stuck = 卡住；「等人开下一棒」不算进这三个。 */
  const attentionOf = (cards: readonly WorkItemCard[]) => ({
    waitingHuman: cards.filter(c => c.status.waitingFor === 'confirm').length,
    waitingMerge: cards.filter(c => c.status.waitingFor === 'merge').length,
    waitingGate: cards.filter(c => c.status.waitingFor === 'gate').length,
    stuck: cards.filter(c => c.status.kind === 'stuck').length
  })
  async function workItemsPending() {
    const a = attentionOf(await boardCards())
    return { workItemsWaiting: a.waitingHuman, workItemsWaitingMerge: a.waitingMerge, gates: a.waitingGate }
  }

  async function workItemsList(q: URLSearchParams) {
    const stage = q.get('stage') || ''
    const status = q.get('status') || ''
    if (stage && !(WORK_STAGES as readonly string[]).includes(stage)) throw bad(`stage 应为 ${WORK_STAGES.join(' / ')}`)
    if (status && !(WORK_STATUS_KINDS as readonly string[]).includes(status)) throw bad(`status 应为 ${WORK_STATUS_KINDS.join(' / ')}`)
    let limit = 200
    if (q.get('limit') !== null && q.get('limit') !== '') {
      limit = Number(q.get('limit'))
      if (!Number.isInteger(limit) || limit < 1) throw bad('limit 应为正整数（最大 500）')
      limit = Math.min(limit, 500)
    }
    const source = q.get('source') || ''
    const kind = q.get('kind') || ''
    const repo = q.get('repo') || ''
    const waiting = q.get('waiting') || ''
    const finished = q.get('finished') // 不给 = 已结束 7 天内的还显示；0 = 已结束的都不要；1 = 全要
    if (source && !['auto-fix', 'wish', 'team', 'none'].includes(source)) throw bad('source 应为 auto-fix / wish / team / none（母舰内）')
    if (kind && !['bug', 'requirement'].includes(kind)) throw bad('kind 应为 bug / requirement')
    if (finished !== null && finished !== '' && finished !== '0' && finished !== '1') throw bad('finished 应为 0 或 1')
    const all = await boardCards()
    const needle = (q.get('q') ?? '').trim().toLowerCase()
    const bot = q.get('bot') ?? ''
    const nowMs = d.now().getTime()
    const ended = (c: WorkItemCard) => c.stage === 'done' || c.stage === 'live' || c.status.kind === 'cancelled'
    const showEnded = (c: WorkItemCard) => finished === '1' || (finished !== '0' && (!c.finishedAt || nowMs - Date.parse(c.finishedAt) <= 7 * 86_400_000))
    const scoped = all.filter(
      c =>
        (!needle || c.workItem.toLowerCase().includes(needle) || c.title.toLowerCase().includes(needle) || (c.externalId ?? '').toLowerCase().includes(needle)) &&
        (!bot || (c.assignee?.kind === 'bot' && c.assignee.id === bot) || c.participants.some(p => p.id === bot)) &&
        (!source || (source === 'none' ? c.source === null : c.source === source)) &&
        (!kind || c.kind === kind) &&
        (!repo || c.repo === repo) &&
        (!waiting || c.waitingOn.includes(waiting)) &&
        (!ended(c) || showEnded(c))
    )
    const byStage = Object.fromEntries(WORK_STAGES.map(s => [s, 0])) as Record<string, number>
    const byStatus = Object.fromEntries(WORK_STATUS_KINDS.map(s => [s, 0])) as Record<string, number>
    for (const c of scoped) {
      byStage[c.stage]! += 1
      byStatus[c.status.kind]! += 1
    }
    const items = scoped.filter(c => (!stage || c.stage === stage) && (!status || c.status.kind === status)).slice(0, limit)
    return { items, counts: { byStage, byStatus }, attention: attentionOf(all) }
  }

  /** 工作项详情；?only=graph 只返回接力实况图（详情弹窗每 3 秒刷新用：不算看板卡片、不读审计和消息，很轻）。 */
  async function workItemDetail(workItem: string, q: URLSearchParams) {
    const reported = await d.store.reports.getItem(workItem)
    const project = (await d.collab.store.findProject(workItem)) ?? (reported ? (reported.project ?? `src-${reported.source}`) : undefined)
    if (!project) throw notFound(`没有这个工作项：${workItem}`)
    const manifests = reported && !(await d.collab.store.findProject(workItem)) ? [] : await d.collab.store.manifestsOf(project, workItem)
    if (q.get('only') === 'graph') {
      const handoffs = await d.collab.handoffs.listIn(project, workItem)
      return { relayGraph: (await relayGraphOf(project, workItem, manifests, handoffs, await relayLocksIfQueued(handoffs))) ?? null }
    }
    const { card, handoffs, messages, reportItem, reportNodes } = await deriveBoardItem(await boardContext(), project, workItem, manifests)
    const timeline = buildTimeline({ workItem, handoffIds: new Set(handoffs.map(h => h.id)), audit: (await d.audit.read()) as unknown as AuditEntry[], messages, ...(reportItem ? { report: { item: reportItem, nodes: reportNodes } } : {}) })
    const gates = await d.collab.relay.gates.listIn(project, workItem) // 接力：这个工作项的所有关卡；gate = 当前待确认的那个（没有 = null）
    // 接力实况图（含全部轮次）：只在这个工作项排着队时才扫所有交接去找谁占着环境，平时只用它自己的交接
    const relayGraph = await relayGraphOf(project, workItem, manifests, handoffs, await relayLocksIfQueued(handoffs))
    return { item: card, timeline, gate: gates.filter(g => g.state === 'pending').at(-1) ?? null, gates, relayGraph: relayGraph ?? null, reqGate: (await reqGateView(d.collab, project, workItem)) ?? null, attachments: d.attachments.listFor(workItem).map(a => ({ id: a.id, name: a.name, contentType: a.contentType, bytes: a.bytes, at: a.at })) }
  }

  /** 这个工作项有部署在排队吗：有才去扫所有交接找谁占着环境（平时只用它自己的交接）。 */
  const relayLocksIfQueued = async (handoffs: Handoff[]) => (handoffs.some(h => h.relay?.queued && h.state === 'new') ? deriveEnvLocks(await d.collab.handoffs.list({ active: true })) : undefined)

  /** 一个接力工作项的实况图（只读：交接、关卡、文件清单，不含正文；仓库没启用接力 = undefined）。 */
  async function relayGraphOf(project: string, workItem: string, manifests: Manifest[], handoffs: Handoff[], locks?: ReturnType<typeof deriveEnvLocks>): Promise<RelayGraph | undefined> {
    const facts = await relayGraphFacts(d.collab, workItem, { project, manifests })
    return facts ? deriveRelayGraph({ now: d.now(), workItem, manifests, handoffs, ...facts, ...(locks ? { locks } : {}) }) : undefined
  }

  /** 「接力实况」：正在跑的接力工作项 + 最近 24 小时结束的，每个一张图；环境锁、等你确认的关卡、今天的打回。每 3 秒会被轮询，所以只读文件清单、交接和关卡，不读正文、不算看板。 */
  async function relayLive() {
    const DAY = 24 * 3_600_000
    const now = d.now()
    const groups = new Map<string, { project: string; manifests: Manifest[] }>()
    for (const m of await d.collab.store.list()) {
      const g = groups.get(m.workItem) ?? { project: m.project, manifests: [] }
      g.manifests.push(m)
      groups.set(m.workItem, g)
    }
    const found: Array<{ project: string; workItem: string; manifests: Manifest[]; handoffs: Handoff[] }> = []
    for (const [workItem, g] of groups) {
      if (!g.manifests.some(m => m.type === 'mr' && m.ref)) continue // 还没有 mr，不在接力里
      found.push({ ...g, workItem, handoffs: await d.collab.handoffs.listIn(g.project, workItem) })
    }
    const locks = deriveEnvLocks(found.flatMap(f => f.handoffs))
    const graphs: RelayGraph[] = []
    for (const f of found) {
      const g = await relayGraphOf(f.project, f.workItem, f.manifests, f.handoffs, locks)
      if (!g) continue
      const live = g.nodes.some(n => n.state === 'in_progress' || n.state === 'waiting_human' || n.state === 'queued')
      const fresh = (iso: string | null) => !!iso && now.getTime() - Date.parse(iso) <= DAY
      if (g.state === 'done' ? fresh(g.finishedAt) : live || fresh(g.updatedAt)) graphs.push(g)
    }
    graphs.sort((a, b) => Number(a.state === 'done') - Number(b.state === 'done') || b.updatedAt.localeCompare(a.updatedAt) || a.workItem.localeCompare(b.workItem))
    const since = startOfToday(now)
    const envs = new Set<string>([...Object.values(await relayRepos(d.collab)).filter(r => r.enabled).map(r => r.env), ...locks.map(l => l.env)])
    const envLocks = [...envs].sort().map(env => locks.find(l => l.env === env) ?? { env, heldBy: null, step: null, since: null, queue: [] })
    const bounces = graphs.flatMap(g => [...g.edges, ...g.earlier.flatMap(r => r.edges)]).filter(e => e.kind === 'bounce')
    return {
      now: now.toISOString(),
      items: graphs,
      locks: envLocks,
      summary: {
        active: graphs.filter(g => g.state !== 'done').length,
        done24h: graphs.filter(g => g.state === 'done').length,
        waitingGates: graphs.filter(g => g.nodes.some(n => n.kind === 'gate' && n.state === 'waiting_human')).length,
        waitingHuman: graphs.filter(g => g.human).length,
        bouncesToday: new Set(bounces.filter(e => e.at && e.at >= since).map(e => `${e.at}|${e.from}|${e.reason ?? ''}`)).size
      }
    }
  }

  async function overview(admin: string) {
    const [all, kills, devices, pending, breakers, dead, unreadPersonMail, roleRequests] = await Promise.all([bots(), d.kill.state(), d.deviceLogin.list(false), d.teamMemory.list('pending'), d.mailbox.openBreakers(), d.store.messages.listByStatus('dead', 1000), d.store.messages.search({ toPerson: true, unread: true, limit: 5000 }), d.profiles.listRequests('pending')])
    const since = startOfToday(d.now())
    const today = await d.store.messages.search({ since, limit: 10000 })
    const views = await botViews()
    return {
      now: d.now().toISOString(),
      admin: { name: admin, canApproveMemory: d.memoryApprovers.includes(admin) },
      bots: { total: all.length, active: views.filter(v => v.status === 'active').length, online: views.filter(v => v.online).length, disabled: views.filter(v => v.status === 'disabled').length, revoked: views.filter(v => v.status === 'revoked').length },
      today: { since, messages: today.length, wakeups: today.reduce((n, m) => n + m.attempts, 0) },
      deadLetters: dead.length,
      breakers: breakers.length,
      inbox: { unread: unreadPersonMail.length },
      pending: { devices: devices.filter(v => v.state === 'pending').length, proposals: pending.length, roleRequests: roleRequests.length, ...(await workItemsPending()) },
      kill: await withOwnerNames(kills),
      viewing: { reasonOptional: await d.viewSettings.reasonOptional() }
    }
  }

  /** 每个管理操作写一条审计，带 admin（管理员名字）。 */
  const audit = (admin: string, kind: string, data: Record<string, unknown>) => void d.audit.append(`admin.${kind}`, { actor: { kind: 'person', id: admin } }, { admin, ...data })

  /**
   * 看正文类操作的理由：测试期开关打开时可以不填（少于 2 个字当没填），审计里记成「免理由（测试期）」，并带 reasonFree: true；
   * 关掉就回到必须写（至少 2 个字）。理由最多 300 个字。
   */
  async function viewReason(raw: unknown, what: string): Promise<{ reason: string; free?: true }> {
    const reason = str(raw)
    if ([...reason].length > 300) throw bad('理由最多 300 个字')
    if ([...reason].length >= 2) return { reason }
    if (await d.viewSettings.reasonOptional()) return { reason: FREE_REASON, free: true }
    throw bad(`${what}要写理由（至少 2 个字）`)
  }

  /** 会话日志的设置页数据。 */
  async function promptSettingsView() {
    return { ...d.promptLog.view(), summary: { configured: d.promptSummaries.configured(), hour: d.promptSummaries.hour } }
  }

  async function route(method: string, path: string, q: URLSearchParams, req: IncomingMessage, admin: string): Promise<unknown> {
    const ctx: Ctx = { actor: { kind: 'person', id: admin } }
    const seg = path.split('/').filter(Boolean).map(decodeURIComponent)
    const body = async () => (method === 'POST' || method === 'PATCH' || method === 'PUT' || method === 'DELETE' ? await readJsonBody(req) : {})
    const is = (m: string, ...parts: string[]) => method === m && seg.length === parts.length && parts.every((p, i) => p === '*' || p === seg[i])

    if (is('GET', 'overview')) return overview(admin)

    if (is('GET', 'bots')) {
      const f: Partial<Record<'owner' | 'role' | 'trust' | 'status', string>> = {}
      for (const k of ['owner', 'role', 'trust', 'status'] as const) if (q.get(k)) f[k] = q.get(k)!
      return { bots: await botViews(f) }
    }
    if (is('POST', 'bots', '*', 'role')) {
      const id = seg[1]!
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      const r = await d.profiles.setRoleByAdmin(id, b.role, admin, reason, ctx)
      audit(admin, 'bot.role_changed', { botId: id, from: r.from, to: r.bot.role, ...(reason ? { reason } : {}), ...(r.closedRequest ? { closedRequest: r.closedRequest.id } : {}) })
      return { ok: true, bot: (await botViews()).find(v => v.id === id) }
    }
    if (is('GET', 'bots', '*')) {
      const id = seg[1]!
      const b = await d.registry.get(id)
      if (!b) throw notFound(`没有这个 bot：${id}`)
      const nowMs = d.now().getTime()
      const view = (await botViews()).find(v => v.id === id)!
      const sessions = sessionsOf(await d.store.admin.listPresence(id), nowMs)
      const msgs = await d.store.messages.search({ bot: id, limit: 20000 })
      const last = sessions[sessions.length - 1]
      return {
        bot: view,
        repos: await d.botRepos.view(id),
        token: { createdAt: b.createdAt, expiresAt: b.expiresAt, status: view.status, revokedAt: b.revokedAt, disabledAt: b.disabledAt },
        presence: {
          online: view.online,
          connectedSince: last && last.to === null ? last.from : null,
          lastDisconnectAt: [...sessions].reverse().find(s => s.to)?.to ?? null,
          sessions: [...sessions].reverse().slice(0, 20),
          daily: dailyActive(sessions, nowMs, 14)
        },
        stats: { sent: msgs.filter(m => m.sender === `bot:${id}`).length, received: msgs.filter(m => m.recipient === `bot:${id}`).length, dead: msgs.filter(m => m.status === 'dead' && (m.sender === `bot:${id}` || m.recipient === `bot:${id}`)).length }
      }
    }
    // bot 适用的仓库：{ repo, mode: 'add' | 'exclude' | null }（null = 去掉手动设置，回到自动推）
    if (is('PUT', 'bots', '*', 'repos')) {
      const id = seg[1]!
      const b = await body()
      if (b.mode !== null && b.mode !== 'add' && b.mode !== 'exclude') throw bad("mode 要是 add / exclude，或 null（去掉手动设置）")
      return { ok: true, repos: await d.botRepos.set(admin, id, b.repo, b.mode, ctx) }
    }
    if (is('GET', 'bots', '*', 'activity')) {
      if (!(await d.registry.get(seg[1]!))) throw notFound(`没有这个 bot：${seg[1]}`)
      return activityOf(seg[1]!, q)
    }

    // ---------- 设置：限流与熔断（存在库里，马上生效；配置文件里的值是默认值） ----------
    if (is('GET', 'settings', 'limits')) return d.limitSettings.view()
    if (is('PATCH', 'settings', 'limits')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      return { ok: true, ...(await d.limitSettings.update(admin, b.values, reason || undefined, ctx)) }
    }
    if (is('POST', 'settings', 'limits', 'reset')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      if (b.keys !== undefined && (!Array.isArray(b.keys) || b.keys.some(k => typeof k !== 'string'))) throw bad('keys 要是设置项名字的数组；不给 = 全部恢复默认')
      return { ok: true, ...(await d.limitSettings.reset(admin, b.keys as string[] | undefined, reason || undefined, ctx)) }
    }

    // ---------- 接力：关卡（等人拍板）和接力设置 ----------
    if (is('GET', 'gates')) {
      const state = q.get('state') || ''
      const kind = q.get('kind') || ''
      if (state && !(GATE_STATES as readonly string[]).includes(state)) throw bad(`state 应为 ${GATE_STATES.join(' / ')}`)
      if (kind && !(GATE_KINDS as readonly string[]).includes(kind)) throw bad(`kind 应为 ${GATE_KINDS.join(' / ')}`)
      const list = await d.collab.relay.gates.list({ ...(state ? { state: state as never } : {}), ...(kind ? { kind: kind as never } : {}), ...(q.get('workItem') ? { workItem: q.get('workItem')! } : {}) })
      return { gates: list.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }
    }
    if (is('GET', 'gates', '*')) {
      const gate = await d.collab.relay.gates.get(seg[1]!)
      const reqGate = await reqGateGateView(d.collab, gate) // 需求关卡：终稿、检查报告、和上一版的差异
      return reqGate ? { ...gate, reqGate } : gate
    }
    if (method === 'POST' && seg[0] === 'gates' && seg.length === 3 && ['approve', 'confirm', 'reject'].includes(seg[2]!)) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      const decision = seg[2] === 'reject' ? 'reject' : 'approve'
      if (decision === 'reject' && !reason) throw bad('驳回关卡必须写理由')
      if ((await d.collab.relay.gates.get(seg[1]!)).kind === 'requirement') {
        // 需求关卡：只有指示人本人能确认（别人代确认要写理由）；确认后需求变成 confirmed，走现有路由
        if (decision === 'approve' && (d.collab.config.autoRoute.onConfirm || Object.values(await relayRepos(d.collab)).some(r => r.enabled))) await d.refreshRoles?.() // 自动开棒要用注册表里现在的 bot 名单
        const r = await decideRequirementGate(d.collab, ctx, seg[1]!, decision, reason || undefined)
        audit(admin, decision === 'approve' ? 'gate.approve' : 'gate.reject', { gateId: seg[1], workItem: r.gate.workItem, kind: 'requirement', ...(reason ? { reason } : {}) })
        return { ok: true, gate: r.gate, ...(r.route ? { route: r.route } : {}) }
      }
      const r = await decideGate(d.collab, ctx, seg[1]!, decision, reason || undefined) // 只有人（管理员）能确认；STALE_SHA = 针对旧提交，已作废
      audit(admin, decision === 'approve' ? 'gate.approve' : 'gate.reject', { gateId: seg[1], workItem: r.gate.workItem, ...(reason ? { reason } : {}) })
      return { ok: true, gate: r.gate, ...(r.next ? { next: r.next } : {}) }
    }
    // ---------- 需求门禁：检查清单、重新检查、记「不改」 ----------
    if (is('GET', 'req-gate', 'checklist')) {
      const record = await d.collab.reqGate.checklist.get()
      return { enabled: reqGateEnabled(d.collab), gate: d.collab.config.reqGate.gate, record, active: await d.collab.reqGate.checklist.active(), samples: d.collab.reqGate.checklist.samples() }
    }
    if (is('PUT', 'req-gate', 'checklist')) {
      const b = await body()
      const reason = str(b.reason)
      if (typeof b.text !== 'string' || !Number.isInteger(b.revision)) throw bad('要给 revision（现在的版本号）和 text（新清单）')
      const record = await d.collab.reqGate.checklist.save({ revision: b.revision as number, text: b.text, reason })
      audit(admin, 'req_gate.checklist.saved', { revision: record.revision, reason })
      return { ok: true, record }
    }
    // 样本结果：{ revision, outputs: { 样本名: 检查员交回的原文 } }；全对才启用这个版本
    if (is('POST', 'req-gate', 'checklist', 'sample-run')) {
      const b = await body()
      if (!Number.isInteger(b.revision) || !b.outputs || typeof b.outputs !== 'object') throw bad('要给 revision 和 outputs（样本名 → 检查员交回的原文）')
      const r = await d.collab.reqGate.checklist.sampleRun(b.revision as number, b.outputs as Record<string, unknown>, d.collab.config.reqGate.gate)
      audit(admin, 'req_gate.checklist.sampled', { revision: b.revision, passed: r.record.lastRun?.passed })
      return { ok: true, passed: r.record.lastRun?.passed ?? false, results: r.results, active: await d.collab.reqGate.checklist.active() }
    }
    if (is('POST', 'req-gate', '*', 'recheck')) {
      const r = await recheckRequirement(d.collab, ctx, seg[1]!)
      audit(admin, 'req_gate.recheck', { workItem: seg[1], result: r.result })
      return { ok: true, ...r }
    }
    if (is('POST', 'req-gate', '*', 'waive')) {
      const b = await body()
      if (typeof b.problemId !== 'string') throw bad('要给 problemId（检查报告里的问题编号）')
      const r = await waiveProblem(d.collab, ctx, { workItem: seg[1]!, problemId: b.problemId, reason: str(b.reason) })
      audit(admin, 'req_gate.waive', { workItem: seg[1], problemId: b.problemId, reason: str(b.reason), ...(r.waiver.onBehalfOf ? { onBehalfOf: r.waiver.onBehalfOf } : {}) })
      return { ok: true, ...r }
    }
    // 读写单个仓库：仓库名是 Codeup 路径，里面有斜杠，可以写成 relay/repos/group/example-app，也可以把斜杠编码成 %2F
    if ((method === 'GET' || method === 'PUT') && seg[0] === 'relay' && seg[1] === 'repos' && seg.length >= 3) {
      const repo = seg.slice(2).join('/')
      if (method === 'GET') return d.relaySettings.get(repo)
      const { reason: r, ...fields } = await body()
      const reason = str(r)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      return { ok: true, repo: await d.relaySettings.update(admin, repo, fields, reason || undefined, ctx) }
    }
    if (is('GET', 'services', 'health')) return { instances: d.heartbeats.list() }
    if (is('GET', 'settings', 'relay-global')) return d.relayHub.global()
    if (is('PATCH', 'settings', 'relay-global')) {
      const b = await body()
      if (b.quiet !== undefined) {
        if (!b.quiet || typeof b.quiet !== 'object') throw bad('quiet 要是 { from, to, tz }')
        await d.relayHub.setQuiet(admin, b.quiet as Record<string, string>, ctx)
      }
      if (b.lead !== undefined) {
        if (b.lead !== null && typeof b.lead !== 'string') throw bad('lead 要是人的编号，或 null（恢复默认 = defaultPerson）')
        await d.relayHub.setLead(admin, b.lead as string | null, ctx)
      }
      if (b.presence !== undefined) {
        const p = b.presence as { person?: unknown; unattended?: unknown } | null
        if (!p || typeof p.person !== 'string' || typeof p.unattended !== 'boolean') throw bad('presence 要是 { person, unattended: true | false }')
        await d.relayHub.setPresence(admin, p.person, p.unattended, ctx, 'admin')
      }
      return { ok: true, ...d.relayHub.global() }
    }
    if (method === 'POST' && seg[0] === 'work-items' && seg.length === 3 && seg[2] === 'live') {
      const r = await d.relayHub.markLive(seg[1]!, admin, 'admin', ctx) // 管理员标已上线（和钉钉里的同一套检查：测试环境已验收之后才行）
      return { ok: true, ...r }
    }
    // ---------- 仓库交付卡（0.9.1）：仓库名有斜杠，一律放在查询参数或请求体里 ----------
    if (is('GET', 'delivery-cards')) return d.deliveryCards.list()
    if (is('GET', 'delivery-cards', 'repo')) return d.deliveryCards.repoView(q.get('repo') ?? '')
    if (is('GET', 'delivery-cards', 'rev')) return d.deliveryCards.revView(q.get('repo') ?? '', Number(q.get('rev')))
    if (is('POST', 'delivery-cards', 'drafts')) {
      const b = await body()
      return { ok: true, ...(await d.deliveryCards.draft({ repo: b.repo, content: b.content, baseRev: b.baseRev, reason: b.reason, author: { kind: 'admin', id: admin }, via: 'admin_form' }, ctx)) }
    }
    if (is('POST', 'delivery-cards', 'recheck')) {
      const b = await body()
      return d.deliveryCards.recheck(b.repo as string, b.rev as number, ctx)
    }
    if (is('POST', 'delivery-cards', 'confirm')) return d.deliveryCards.confirm(await body(), admin, ctx)
    if (is('POST', 'delivery-cards', 'reject')) return d.deliveryCards.reject(await body(), admin, ctx)
    if (is('POST', 'delivery-cards', 'rollback')) return d.deliveryCards.rollback(await body(), admin, ctx)
    if (is('POST', 'delivery-cards', 'import')) return d.deliveryCards.importCards((await body()).cards, admin, ctx)

    if (is('GET', 'settings', 'relay')) {
      // 有生效交付卡的仓库：测试分支 / 环境来自卡（页面上只读），标出卡的版本
      const v = await d.relaySettings.view()
      const cards = new Map((await d.deliveryCards.serviceCards()).cards.map(c => [c.repo, c.rev]))
      return { ...v, repos: v.repos.map(r => ({ ...r, card: cards.has(r.repo) ? { rev: cards.get(r.repo)! } : null })) }
    }
    if (is('PATCH', 'settings', 'relay')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      return { ok: true, repo: await d.relaySettings.update(admin, b.repo, b.settings, reason || undefined, ctx) }
    }
    if (is('POST', 'settings', 'relay', 'reset')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      await d.relaySettings.reset(admin, b.repo, reason || undefined, ctx)
      return { ok: true, ...(await d.relaySettings.view()) }
    }

    // ---------- 设置：会话日志（团队总开关、保留天数；存在库里，马上生效） ----------
    if (is('GET', 'settings', 'prompt-log')) return promptSettingsView()
    if (is('PATCH', 'settings', 'prompt-log')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      const r = await d.promptLog.update(admin, b.values, reason || undefined, ctx)
      return { ok: true, ...(await promptSettingsView()), changed: r.changed }
    }
    if (is('POST', 'settings', 'prompt-log', 'reset')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      if (b.keys !== undefined && (!Array.isArray(b.keys) || b.keys.some(k => typeof k !== 'string'))) throw bad('keys 要是设置项名字的数组；不给 = 全部恢复默认')
      const r = await d.promptLog.reset(admin, b.keys as string[] | undefined, reason || undefined, ctx)
      return { ok: true, ...(await promptSettingsView()), changed: r.changed }
    }

    // ---------- 会话日志：成员亲手对自己 bot 打的字。列表只有元数据；看正文要写理由，每次查看写审计（审计里没有正文和关键词） ----------
    // ---------- 每周总结（周一早上自动出；这里能看历史、也能手动补生成，生成过的周不会重复） ----------
    if (is('GET', 'prompts', 'summaries')) {
      return { summaries: (await d.promptSummaries.list(200)).map(({ overview: _o, people, ...meta }) => ({ ...meta, people: people.length })) }
    }
    if (is('GET', 'prompts', 'summaries', '*')) {
      const row = await d.promptSummaries.get(seg[2]!)
      if (!row) throw notFound(`没有这一周的总结：${seg[2]}`)
      return { summary: row }
    }
    if (is('POST', 'prompts', 'summaries', 'generate')) {
      const b = await body()
      const week = str(b.week)
      const r = await d.promptSummaries.generate(week ? { week } : {})
      audit(admin, 'prompts.summary.generate', { ...(week ? { week } : {}), created: r?.created ?? false, ...(r ? { resultWeek: r.summary.week, method: r.summary.method } : {}) })
      return { created: r?.created ?? false, summary: r?.summary ?? null }
    }

    // ---------- 会话日志：按会话聚合（sessionId = DS Bot 自己的会话编号；老记录没有，用 conversation） ----------
    // 列表只有元数据（成员、bot、起止时间、人 / AI 各几条），免理由；带 q（按正文关键词搜）就要理由并写审计（不然就成了不留痕的正文探测）。
    if (is('GET', 'prompts', 'sessions')) {
      const filter = parseAdminFilter(q)
      if (filter.id || filter.role || filter.session) throw bad('会话列表不支持 id / role / session 筛选')
      const searched = filter.q ? await viewReason(q.get('reason'), '按关键词搜会话') : undefined
      const names = await d.registry.ownerNames()
      const { id: _i, role: _r, session: _s, ...sessionFilter } = filter
      const r = await d.promptLog.adminSessions(sessionFilter)
      if (searched) audit(admin, 'prompts.sessions.searched', { reason: searched.reason, ...(searched.free ? { reasonFree: true } : {}), hasKeyword: true, keywordChars: [...filter.q!].length, ...(filter.owner ? { owner: filter.owner } : {}), ...(filter.bot ? { bot: filter.bot } : {}), ...(filter.since ? { since: filter.since } : {}), ...(filter.until ? { until: filter.until } : {}), count: r.sessions.length })
      return { sessions: r.sessions.map(sess => ({ ...sess, ownerName: names.get(sess.owner) ?? sess.owner })), next: r.next }
    }
    // 整个会话按时间顺序的一串记录（含正文）：要写理由、写审计（审计里没有正文）。POST，理由放在请求体里（不进 URL / 访问日志），规则和「看消息正文」完全一样。
    if (is('POST', 'prompts', 'sessions', '*', 'view')) {
      const sessionId = seg[2]!
      if (!isSessionId(sessionId)) throw bad('会话编号不对')
      const b = await body()
      const { reason, free } = await viewReason(b.reason, '看会话详情')
      let bot: string | undefined
      if (b.bot !== undefined && b.bot !== null && b.bot !== '') {
        if (typeof b.bot !== 'string' || b.bot.length > 100) throw bad('bot 要是 bot 的编号')
        bot = b.bot
      }
      const int = (key: 'limit' | 'offset', min: number, max: number): number | undefined => {
        const v = b[key]
        if (v === undefined || v === null || v === '') return undefined
        if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw bad(`${key} 要是 ${min}～${max} 的整数`)
        return v
      }
      const limit = int('limit', 1, 500) ?? 200
      const offset = int('offset', 0, 1_000_000) ?? 0
      const r = await d.promptLog.adminSession(sessionId, { ...(bot ? { bot } : {}), limit, ...(offset ? { offset } : {}) })
      if (r.rows.length === 0 && !offset) throw notFound(`没有这个会话：${sessionId}`)
      const names = await d.registry.ownerNames()
      audit(admin, 'prompts.session.viewed', { reason, ...(free ? { reasonFree: true } : {}), sessionId, ...(bot ? { bot } : {}), ...(offset ? { offset } : {}), count: r.rows.length })
      const first = r.rows[0]
      return { sessionId, botId: first?.botId ?? bot ?? null, owner: first?.owner ?? null, ownerName: first ? (names.get(first.owner) ?? first.owner) : null, records: r.rows.map(({ receivedAt: _r, sessionId: _s, tools, ...p }) => ({ ...p, ...(tools ? { tools } : {}) })), segments: r.segments, count: r.rows.length, next: r.next }
    }

    // ---------- 「一次聊天」：同一个会话里相邻两条记录间隔不超过 N 分钟（设置里的「聊天切段间隔」，默认 30）的连续记录。按时间算，不存库；segmentId = <会话编号>#<这一段第一条记录的 id>（改了间隔后会变） ----------
    // 列表免理由、不含正文；带 q 要理由并写审计（规矩同会话列表）
    if (is('GET', 'prompts', 'segments')) {
      const filter = parseAdminFilter(q)
      if (filter.id || filter.role || filter.session) throw bad('列表不支持 id / role / session 筛选')
      const searched = filter.q ? await viewReason(q.get('reason'), '按关键词搜聊天') : undefined
      const names = await d.registry.ownerNames()
      const { id: _i, role: _r, session: _s, ...segFilter } = filter
      const r = await d.promptLog.adminSegments(segFilter)
      if (searched) audit(admin, 'prompts.segments.searched', { reason: searched.reason, ...(searched.free ? { reasonFree: true } : {}), hasKeyword: true, keywordChars: [...filter.q!].length, ...(filter.owner ? { owner: filter.owner } : {}), ...(filter.bot ? { bot: filter.bot } : {}), ...(filter.since ? { since: filter.since } : {}), ...(filter.until ? { until: filter.until } : {}), count: r.segments.length })
      return { segments: r.segments.map(seg => ({ ...seg, durationMinutes: Math.round((Date.parse(seg.lastAt) - Date.parse(seg.firstAt)) / 60_000), ownerName: names.get(seg.owner) ?? seg.owner })), next: r.next }
    }
    // 一次聊天里的记录（含正文）：要写理由、写审计 admin.prompts.segment.viewed（没有正文）。理由在请求体里
    if (is('POST', 'prompts', 'segments', '*', 'view')) {
      const segmentId = seg[2]!
      if (!isSessionId(segmentId)) throw bad('聊天编号不对')
      const b = await body()
      const { reason, free } = await viewReason(b.reason, '看聊天详情')
      const int = (key: 'limit' | 'offset', min: number, max: number): number | undefined => {
        const v = b[key]
        if (v === undefined || v === null || v === '') return undefined
        if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw bad(`${key} 要是 ${min}～${max} 的整数`)
        return v
      }
      const limit = int('limit', 1, 500) ?? 200
      const offset = int('offset', 0, 1_000_000) ?? 0
      const r = await d.promptLog.adminSegment(segmentId, { limit, ...(offset ? { offset } : {}) })
      if (!r) throw notFound(`没有这次聊天：${segmentId}（改过切段间隔的话，聊天编号会变，请重新从列表进入）`)
      const names = await d.registry.ownerNames()
      audit(admin, 'prompts.segment.viewed', { reason, ...(free ? { reasonFree: true } : {}), sessionId: r.sessionId, segmentId, ...(offset ? { offset } : {}), count: r.rows.length })
      const first = r.rows[0]
      return { segmentId, sessionId: r.sessionId, botId: r.botId, owner: first?.owner ?? null, ownerName: first ? (names.get(first.owner) ?? first.owner) : null, records: r.rows.map(({ receivedAt: _r, sessionId: _s, tools, ...p }) => ({ ...p, segmentId, ...(tools ? { tools } : {}) })), count: r.rows.length, next: r.next }
    }

    if (is('GET', 'prompts')) {
      const filter = parseAdminFilter(q)
      if (filter.q || filter.id) throw bad('列表只给元数据，不能按关键词或编号查；要搜正文请用「查看正文」（要写理由）')
      const names = await d.registry.ownerNames()
      const r = await d.promptLog.adminList(filter)
      const nameOf = (owner: string) => names.get(owner) ?? owner
      return { prompts: r.rows.map(({ sessionId, ...p }) => ({ ...p, sessionId: sessionId ?? p.conversation, ownerName: nameOf(p.owner) })), people: r.people.map(p => ({ ...p, ownerName: nameOf(p.owner) })), next: r.next }
    }
    if (is('POST', 'prompts', 'view')) {
      const b = await body()
      const { reason, free } = await viewReason(b.reason, '看会话日志正文')
      const filter = parseAdminFilter(b)
      const names = await d.registry.ownerNames()
      const r = await d.promptLog.adminView(filter)
      audit(admin, 'prompts.viewed', { reason, ...(free ? { reasonFree: true } : {}), ...(filter.owner ? { owner: filter.owner } : {}), ...(filter.bot ? { bot: filter.bot } : {}), ...(filter.role ? { role: filter.role } : {}), ...(filter.session ? { sessionId: filter.session } : {}), ...(filter.since ? { since: filter.since } : {}), ...(filter.until ? { until: filter.until } : {}), ...(filter.q ? { hasKeyword: true, keywordChars: [...filter.q].length } : {}), ...(filter.id ? { promptId: filter.id } : {}), ...(filter.offset ? { offset: filter.offset } : {}), count: r.rows.length })
      return { prompts: r.rows.map(({ receivedAt: _r, sessionId, tools, ...p }) => ({ ...p, sessionId: sessionId ?? p.conversation, ...(tools ? { tools } : {}), ownerName: names.get(p.owner) ?? p.owner })), count: r.rows.length, next: r.next }
    }

    // ---------- 设置：每个 bot 每天最多被唤醒几次（全局默认；单个 bot 的上限在 PATCH bots/:id/settings 里改 wakeBudget） ----------
    if (is('GET', 'settings', 'wake')) return d.mailbox.wake.view()
    if (is('PATCH', 'settings', 'wake')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      return { ok: true, ...(await d.mailbox.wake.update(admin, b.values, reason || undefined, ctx)) }
    }
    if (is('POST', 'settings', 'wake', 'reset')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      return { ok: true, ...(await d.mailbox.wake.reset(admin, reason || undefined, ctx)) }
    }

    // ---------- 设置：查看正文要不要填理由（测试期默认免填，审计照写） ----------
    if (is('GET', 'settings', 'viewing')) return d.viewSettings.view()
    if (is('PATCH', 'settings', 'viewing')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      return { ok: true, ...(await d.viewSettings.update(admin, b.values, reason || undefined, ctx)) }
    }
    if (is('POST', 'settings', 'viewing', 'reset')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      return { ok: true, ...(await d.viewSettings.reset(admin, reason || undefined, ctx)) }
    }

    // ---------- 插件诊断（1.4.0）：成员插件上传的运行日志（warn / error 事件），只有管理员能看；全局开关在设置里 ----------
    if (is('GET', 'settings', 'diagnostics')) return d.diagnostics.view()
    if (is('PATCH', 'settings', 'diagnostics')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      return { ok: true, ...(await d.diagnostics.update(admin, b.values, reason || undefined, ctx)) }
    }
    if (is('POST', 'settings', 'diagnostics', 'reset')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      return { ok: true, ...(await d.diagnostics.reset(admin, reason || undefined, ctx)) }
    }
    if (is('GET', 'diagnostics')) {
      const [enabled, rows, all, people] = await Promise.all([d.diagnostics.enabled(), d.diagnostics.list(), bots(), d.people.names()])
      const byId = new Map(all.map(b => [b.id, b]))
      return {
        enabled,
        retentionDays: DIAG_RETENTION_DAYS,
        bots: rows.map(({ events: _events, ...r }) => {
          const b = byId.get(r.botId)
          return { ...r, displayName: b?.displayName ?? r.botId, owner: b?.owner ?? null, ownerName: b ? (people.get(b.owner) ?? b.owner) : null }
        })
      }
    }
    if (is('GET', 'bots', '*', 'diagnostics')) {
      const id = seg[1]!
      if (!(await d.registry.get(id))) throw notFound(`没有这个 bot：${id}`)
      return { enabled: await d.diagnostics.enabled(), botId: id, report: await d.diagnostics.get(id) }
    }
    // 拉取日志：给这个 bot 的推送通道响一声门铃（admin 事件），插件收到后上传一次 kind = tail。bot 没连着就送不到（delivered: false）
    if (is('POST', 'bots', '*', 'diagnostics', 'pull')) {
      const id = seg[1]!
      if (!(await d.registry.get(id))) throw notFound(`没有这个 bot：${id}`)
      if (!(await d.diagnostics.enabled())) throw new ApiFail(409, 'diagnostics_disabled', '插件诊断的全局开关关着：母舰不收插件日志，请先在「设置」里打开')
      const delivered = d.mailbox.events.listenerCount(`admin:${id}`) > 0
      d.mailbox.events.emit(`admin:${id}`, { action: DIAG_PULL_ACTION, by: admin })
      audit(admin, 'diagnostics.pull', { botId: id, delivered })
      return { ok: true, delivered }
    }

    // ---------- 设置：品牌名（团队名） ----------
    if (is('GET', 'settings', 'branding')) return d.brandingSettings.view()
    if (is('PATCH', 'settings', 'branding')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      return { ok: true, ...(await d.brandingSettings.update(admin, b.values, reason || undefined, ctx)) }
    }
    if (is('POST', 'settings', 'branding', 'reset')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      return { ok: true, ...(await d.brandingSettings.reset(admin, reason || undefined, ctx)) }
    }

    // ---------- 设置：新 bot 自动接入 ----------
    if (is('GET', 'settings', 'join')) return d.joinSettings.view()
    if (is('PATCH', 'settings', 'join')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      return { ok: true, ...(await d.joinSettings.update(admin, b.values, reason || undefined, ctx)) }
    }
    if (is('POST', 'settings', 'join', 'reset')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      return { ok: true, ...(await d.joinSettings.reset(admin, reason || undefined, ctx)) }
    }

    // ---------- 任务：任务树、计划确认 / 驳回、流程模板 ----------
    if (seg[0] === 'task-templates') {
      const out = await adminTemplatesRoute(d.templateSettings, method, seg, await body(), admin, ctx)
      if (out !== undefined) return out
    }
    if (seg[0] === 'tasks') {
      const out = await adminTasksRoute(d.tasks, method, path, q, method === 'POST' ? await readJsonBody(req) : undefined, admin)
      if (out !== undefined) return out
    }

    // ---------- 设置：新 bot 默认值（只影响之后新注册的 bot） ----------
    if (is('GET', 'settings', 'new-bot')) return d.newBotDefaults.view()
    if (is('PATCH', 'settings', 'new-bot')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      return { ok: true, ...(await d.newBotDefaults.update(admin, b.values, reason || undefined, ctx)) }
    }
    if (is('POST', 'settings', 'new-bot', 'reset')) {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      return { ok: true, ...(await d.newBotDefaults.reset(admin, reason || undefined, ctx)) }
    }

    // ---------- 人（bot 的主人）：编号不变，显示名可以改 ----------
    if (is('GET', 'people')) {
      const active = new Map<string, number>()
      for (const b of await bots()) if (b.status === 'active') active.set(b.owner, (active.get(b.owner) ?? 0) + 1)
      return { people: (await d.people.list()).map(p => ({ id: p.id, displayName: p.displayName, createdAt: p.createdAt, updatedAt: p.updatedAt, bots: active.get(p.id) ?? 0 })) }
    }
    if (is('PATCH', 'people', '*')) {
      const b = await body()
      const r = await d.people.rename(seg[1]!, b.displayName, admin, ctx)
      const active = (await bots()).filter(x => x.status === 'active' && x.owner === seg[1]!).length
      return { ok: true, changed: r.changed, person: { id: r.person.id, displayName: r.person.displayName, createdAt: r.person.createdAt, updatedAt: r.person.updatedAt, bots: active } }
    }

    // ---------- 邀请码：给同事一个一次性链接，他的 DS Bot 自己接入，不用逐个批准 ----------
    const inviteView = async (list: Awaited<ReturnType<Invites['list']>>) => {
      const names = await d.people.names()
      const labels = new Map((await d.registry.roles.list()).map(r => [r.key, r.label]))
      return list.map(i => ({
        id: i.id,
        status: i.status,
        // 多人邀请（maxUses > 1）没有固定的主人和 bot：owner / ownerName / botId 是 null，每个用的人自己填名字（见 uses）
        owner: i.owner || null,
        // 人已经有（改过的）显示名就用它；还是默认的（= 编号）而邀请里填了显示名，就显示邀请里的（兑换时才会真的用上）
        ownerName: i.owner ? ((n: string | undefined) => (n && n !== i.owner ? n : (i.ownerName ?? n ?? i.owner)))(names.get(i.owner)) : null,
        botId: i.botId || null,
        maxUses: i.maxUses,
        useCount: i.useCount,
        requireApproval: i.requireApproval,
        // 每次使用：填的名字、接入的 bot（要审核的批准之前是 null，pending = true）
        uses: i.uses.map(u => ({ personName: u.personName, botId: u.botId, usedAt: u.usedAt, pending: u.deviceRequestId !== null && u.botId === null })),
        role: i.role,
        roleLabel: labels.get(i.role) ?? i.role,
        trust: i.trust,
        note: i.note,
        createdBy: i.createdBy,
        createdAt: i.createdAt,
        expiresAt: i.expiresAt,
        usedAt: i.usedAt,
        usedBotId: i.usedBotId,
        revokedAt: i.revokedAt,
        revokedBy: i.revokedBy
      }))
    }
    if (is('GET', 'invites')) return { invites: await inviteView(await d.invites.list()) }
    if (is('POST', 'invites')) {
      const b = await body()
      const { invite, code } = await d.invites.create(admin, { owner: b.owner, ownerName: b.ownerName, botId: b.botId, role: b.role, ...(b.trust !== undefined ? { trust: b.trust } : {}), ttlHours: b.ttlHours, note: b.note, maxUses: b.maxUses, requireApproval: b.requireApproval }, ctx)
      const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]!.trim() || 'http'
      const base = (d.publicUrl ?? `${proto}://${req.headers.host ?? 'localhost'}`).replace(/\/+$/, '')
      return new Created({ id: invite.id, link: `${base}/join/${code}`, code, expiresAt: invite.expiresAt })
    }
    if (is('DELETE', 'invites', '*')) {
      await d.invites.revoke(seg[1]!, admin, ctx)
      return { ok: true }
    }

    if (is('GET', 'artifacts')) {
      const filter = { ...(q.get('workItem') ? { workItem: q.get('workItem')! } : {}), ...(q.get('type') ? { type: q.get('type') as ArtifactType } : {}), ...(q.get('status') ? { status: q.get('status') as never } : {}) }
      const owners = await ownersMap()
      let list = await d.collab.store.list(filter)
      if (q.get('author')) list = list.filter(m => m.author.id === q.get('author'))
      list.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.version - a.version)
      const limit = Math.min(Math.max(Number(q.get('limit') ?? 200) || 200, 1), 500)
      const names = await d.people.names()
      const views = []
      for (const m of list.slice(0, limit)) views.push(await artifactView(m, owners, names))
      return { artifacts: views }
    }
    if (is('GET', 'artifacts', '*', '*', '*')) {
      const m = await findManifest(seg[1]!, seg[2]!, seg[3]!)
      const owners = await ownersMap()
      const versions = (await d.collab.store.list({ workItem: m.workItem, type: m.type })).sort((a, b) => a.version - b.version)
      const refs = new Set(versions.map(v => formatRef(v.workItem, v.type, v.version)))
      const events = ((await d.audit.read()) as unknown as AuditRow[]).filter(e => ['artifact.put', 'artifact.confirm', 'artifact.supersede', 'admin.artifact.viewed', 'admin.artifact.confirmed'].includes(e.kind) && refs.has(String(e.ref ?? ''))).reverse().slice(0, 100)
      const names = await d.people.names()
      const mv = []
      for (const v of versions) mv.push(await artifactView(v, owners, names))
      return { artifact: await artifactView(m, owners, names), versions: mv, events }
    }
    if (method === 'POST' && seg[0] === 'artifacts' && seg.length === 5 && seg[4] === 'confirm') {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      const m = await findManifest(seg[1]!, seg[2]!, seg[3]!)
      if (!HUMAN_DECIDED_TYPES.includes(m.type)) throw bad(`${m.type} 不需要确认（只有 ${HUMAN_DECIDED_TYPES.join(' / ')} 要人确认）`)
      const ref = formatRef(m.workItem, m.type, m.version)
      if (d.collab.config.autoRoute.onConfirm || Object.values(await relayRepos(d.collab)).some(r => r.enabled)) await d.refreshRoles?.() // 自动开棒要用注册表里现在的 bot 名单
      const { manifest: confirmed, route } = await confirmAndRoute(d.collab, ctx, ref) // ctx 是管理员（person）；bot 永远不能确认，这条规则在协作层；autoRoute.onConfirm 打开时确认后自动开下一棒（失败不影响确认）
      audit(admin, 'artifact.confirmed', { ref, ...(reason ? { reason } : {}) })
      return { ok: true, artifact: await artifactView(confirmed, await ownersMap(), await d.people.names()), ...(route ? { route } : {}) }
    }
    if (method === 'POST' && seg[0] === 'artifacts' && seg.length === 5 && seg[4] === 'content') {
      const b = await body()
      const { reason, free } = await viewReason(b.reason, '看文件内容')
      const m = await findManifest(seg[1]!, seg[2]!, seg[3]!)
      const ref = formatRef(m.workItem, m.type, m.version)
      const snapshot = await d.collab.store.snapshotContent(m)
      audit(admin, 'artifact.viewed', { ref, reason, ...(free ? { reasonFree: true } : {}), ...(snapshot !== undefined ? { snapshot: true, snapshotBytes: m.snapshot!.bytes } : {}) })
      return { ref, format: m.format, content: await d.collab.store.content(m), link: m.link ?? null, snapshot: snapshot !== undefined ? { ...m.snapshot!, content: snapshot } : null } // 链接文件没有内联内容（content 是空串），看 link
    }

    if (is('GET', 'relay', 'live')) return relayLive()
    if (is('GET', 'work-items')) return workItemsList(q)
    if (is('GET', 'work-items', '*')) return workItemDetail(seg[1]!, q)

    if (is('GET', 'conversations')) {
      const group = q.get('group') === 'pair' ? 'pair' : 'workItem'
      let convs = convsOf(await botMessages(), group)
      if (q.get('bot')) convs = convs.filter(c => c.bots.includes(q.get('bot')!))
      if (q.get('workItem')) convs = convs.filter(c => c.workItems.includes(q.get('workItem')!))
      return { conversations: convs.map(convMeta).sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, 200) }
    }
    if (is('GET', 'conversations', '*')) {
      const id = seg[1]!
      const group = id.startsWith('p~') ? 'pair' : 'workItem'
      const hit = convsOf(await botMessages(), group).find(c => c.id === id)
      if (!hit) throw notFound('没有这个对话')
      return { conversation: convMeta(hit), messages: hit.messages.map(messageMeta) }
    }

    // ---------- 周知（广播） ----------
    if (is('GET', 'broadcasts')) return { broadcasts: await d.broadcasts.list(Math.min(Math.max(Number(q.get('limit') ?? 100) || 100, 1), 500)) }
    if (is('POST', 'broadcasts', 'preview')) return d.broadcasts.preview((await body()).target)
    if (is('POST', 'broadcasts')) return d.broadcasts.send(admin, await body(), ctx)
    if (is('GET', 'broadcasts', '*')) return d.broadcasts.get(seg[1]!)
    if (is('POST', 'broadcasts', '*', 'resend')) {
      const r = await d.broadcasts.resend(admin, seg[1]!, ctx)
      return { ok: true, ...r, ...(await d.broadcasts.get(seg[1]!)) }
    }

    // ---------- 人的收件箱（熔断通知、提议结果、问询到期、bot 发给人的通知） ----------
    if (is('GET', 'inbox')) {
      const person = q.get('person') || undefined
      const unread = q.get('unread') === '1' || q.get('unread') === 'true'
      const limit = Math.min(Math.max(Number(q.get('limit') ?? 200) || 200, 1), 500)
      const rows = await d.store.messages.search({ toPerson: person ?? true, ...(unread ? { unread: true } : {}), limit })
      const everyone = await d.store.messages.search({ toPerson: true, limit: 10000 })
      const personNames = await d.people.names()
      const tally = new Map<string, { person: string; personName: string; unread: number; total: number }>()
      for (const m of everyone) {
        const p = m.recipient.slice('person:'.length)
        const t = tally.get(p) ?? { person: p, personName: personNames.get(p) ?? p, unread: 0, total: 0 }
        t.total += 1
        if (m.status !== 'acked') t.unread += 1
        tally.set(p, t)
      }
      audit(admin, 'inbox.viewed', { ...(person ? { person } : {}), ...(unread ? { unreadOnly: true } : {}), count: rows.length })
      return {
        messages: rows.map(m => ({ id: m.id, person: m.recipient.slice('person:'.length), from: m.sender.replace(/^bot:/, ''), kind: m.kind, workItem: m.workItem, body: m.body, createdAt: m.createdAt, read: m.status === 'acked', readAt: m.ackedAt })),
        unread: [...tally.values()].reduce((n, t) => n + t.unread, 0),
        people: [...tally.values()].sort((a, b) => b.unread - a.unread || a.person.localeCompare(b.person))
      }
    }
    if (is('POST', 'inbox', 'read')) {
      const b = await body()
      let marked: number
      if (Array.isArray(b.ids)) {
        if (b.ids.length === 0 || b.ids.length > 500 || b.ids.some(x => typeof x !== 'string')) throw bad('ids 要是 1～500 个消息编号')
        marked = await d.mailbox.markPersonRead({ ids: b.ids as string[] })
        audit(admin, 'inbox.read', { ids: b.ids, marked })
      } else if (str(b.person)) {
        marked = await d.mailbox.markPersonRead({ person: str(b.person) })
        audit(admin, 'inbox.read', { person: str(b.person), all: true, marked })
      } else throw bad('要给 ids（消息编号数组），或 person（把这个人的未读全部标成已读）')
      return { ok: true, marked }
    }

    // 管理员覆盖 bot 的收发设置（主人设的，管理员可以改）
    if (is('GET', 'bots', '*', 'settings')) {
      await d.registry.mustGet(seg[1]!)
      return await d.social.getSettings(seg[1]!)
    }
    if (is('PATCH', 'bots', '*', 'settings')) {
      const id = seg[1]!
      await d.registry.mustGet(id)
      const b = await body()
      const reason = str(b.reason)
      const { reason: _r, ...patch } = b
      const after = await d.social.setSettings(id, patch, ctx, 'admin')
      audit(admin, 'bot.settings', { botId: id, fields: Object.keys(patch), ...(reason ? { reason } : {}) })
      return { ok: true, settings: after }
    }

    // 强制下线：先推 admin 事件，再停用令牌、断开推送、释放租约，可选撤回它发出的还没人领取的消息，通知主人
    if (is('POST', 'bots', '*', 'force-offline')) {
      const id = seg[1]!
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length < 2) throw bad('强制下线要写理由（至少 2 个字）')
      if ([...reason].length > 300) throw bad('理由最多 300 个字')
      if (b.withdraw !== undefined && typeof b.withdraw !== 'boolean') throw bad('withdraw 要是 true 或 false')
      const cur = await d.registry.mustGet(id)
      if (cur.status === 'revoked') throw new ApiFail(409, 'conflict', `${id} 的令牌已经吊销了`)
      d.mailbox.events.emit(`admin:${id}`, { action: 'disable', reason, by: admin }) // 1. 先告诉插件（连着才收得到）：停止一切动作
      if (!cur.disabledAt) await d.registry.setDisabled(id, true) //                    2. 停用令牌 + 释放租约
      d.mailbox.events.emit(`disconnect:${id}`, 'force-offline') //                       3. 断开推送连接
      const withdrawn = b.withdraw === true ? await d.mailbox.withdrawFrom(id, `${id} 被管理员强制下线：${reason}`, ctx) : []
      audit(admin, 'bot.force-offline', { botId: id, reason, withdraw: b.withdraw === true, withdrawn: withdrawn.length, ...(withdrawn.length ? { withdrawnIds: withdrawn.slice(0, 50).map(m => m.id) } : {}) })
      await d.mailbox.systemNotify({ kind: 'person', id: cur.owner }, `你名下的 bot ${id} 已被管理员 ${admin} 强制下线：${reason}。${b.withdraw === true ? `它发出的、对方还没领取的消息已撤回 ${withdrawn.length} 条。` : ''}要恢复请联系管理员。`, undefined, ctx)
      return { ok: true, withdrawn: withdrawn.length, bot: (await botViews()).find(v => v.id === id) }
    }

    if (method === 'POST' && seg[0] === 'bots' && seg.length >= 3) {
      const id = seg[1]!
      const action = seg.slice(2).join('/')
      const b = await body()
      const reason = str(b.reason)
      const note = reason ? { reason } : {}
      if (action === 'disable') {
        await d.registry.setDisabled(id, true)
        audit(admin, 'bot.disable', { botId: id, ...note })
        d.mailbox.events.emit(`admin:${id}`, { action: 'disable', ...note, by: admin }) // 推给这个 bot 的插件（连着才收得到）
      } else if (action === 'enable') {
        const cur = await d.registry.mustGet(id)
        if (!cur.disabledAt) throw new ApiFail(409, 'conflict', `${id} 现在不是停用状态`)
        await d.registry.setDisabled(id, false)
        audit(admin, 'bot.enable', { botId: id, ...note })
        d.mailbox.events.emit(`admin:${id}`, { action: 'enable', ...note, by: admin })
      } else if (action === 'revoke') {
        const cur = await d.registry.mustGet(id)
        if (cur.status === 'revoked') throw new ApiFail(409, 'conflict', `${id} 已经吊销过了`)
        await d.registry.revoke(id)
        audit(admin, 'bot.revoke', { botId: id, ...note })
      } else if (action === 'lease/release') {
        await d.registry.mustGet(id)
        if (!(await d.registry.releaseLease(id))) throw new ApiFail(409, 'conflict', `${id} 现在没有租约`)
        audit(admin, 'bot.lease.release', { botId: id, ...note })
      } else throw notFound('没有这个接口')
      return { ok: true, bot: (await botViews()).find(v => v.id === id) }
    }

    // ---------- 角色清单、改角色申请 ----------
    if (is('GET', 'roles')) {
      const all = await bots()
      const counts = new Map<string, number>()
      for (const b of all) if (b.status === 'active') counts.set(b.role, (counts.get(b.role) ?? 0) + 1)
      return { roles: (await d.registry.roles.list()).map(r => ({ ...r, bots: counts.get(r.key) ?? 0 })) }
    }
    if (is('POST', 'roles')) {
      const r = await d.registry.roles.add(await body())
      audit(admin, 'role.create', { key: r.key, label: r.label, step: r.step })
      return { ok: true, role: r }
    }
    if (is('PATCH', 'roles', '*')) {
      const r = await d.registry.roles.update(seg[1]!, await body())
      audit(admin, 'role.update', { key: r.key, label: r.label, step: r.step })
      return { ok: true, role: r }
    }
    if (is('DELETE', 'roles', '*')) {
      await d.registry.roles.remove(seg[1]!)
      audit(admin, 'role.delete', { key: seg[1]! })
      return { ok: true }
    }
    if (is('GET', 'role-requests')) {
      const status = q.get('status') || 'pending'
      if (!['pending', 'approved', 'rejected', 'all'].includes(status)) throw bad('status 应为 pending / approved / rejected / all')
      const labels = new Map((await d.registry.roles.list()).map(r => [r.key, r.label]))
      const byId = new Map((await bots()).map(b => [b.id, b]))
      const names = await d.people.names()
      const list = await d.profiles.listRequests(status as 'pending' | 'approved' | 'rejected' | 'all')
      return {
        requests: list
          .map(r => ({ id: r.id, botId: r.botId, displayName: byId.get(r.botId)?.displayName ?? '', owner: byId.get(r.botId)?.owner ?? '', ownerName: names.get(byId.get(r.botId)?.owner ?? '') ?? byId.get(r.botId)?.owner ?? '', trust: byId.get(r.botId)?.trust ?? null, fromRole: byId.get(r.botId)?.role ?? '', toRole: r.role, toRoleLabel: labels.get(r.role) ?? r.role, reason: r.reason, status: r.status, createdAt: r.createdAt, decidedBy: r.decidedBy, decidedAt: r.decidedAt, decisionReason: r.decisionReason }))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      }
    }
    if (method === 'POST' && seg[0] === 'role-requests' && seg.length === 3 && (seg[2] === 'approve' || seg[2] === 'reject')) {
      const b = await body()
      if (seg[2] === 'approve') {
        const r = await d.profiles.approve(seg[1]!, admin, ctx, str(b.note))
        return { ok: true, botId: r.bot.id, role: r.request.role }
      }
      const reason = str(b.reason)
      if (!reason) throw bad('拒绝要写理由')
      const r = await d.profiles.reject(seg[1]!, admin, ctx, reason)
      return { ok: true, botId: r.bot.id }
    }

    if (is('GET', 'devices')) {
      const status = q.get('status') || 'pending'
      const views = (await d.deviceLogin.list(true)).filter(v => status === 'all' || v.state === status)
      const roleList = await d.registry.roles.list()
      const defaultRole = (roleList.find(r => r.step !== 'review') ?? roleList[0])?.key ?? null
      const inviteNotes = new Map((await d.store.invites.list(500)).map(i => [i.id, i.note]))
      const suggestions = new Map<string, Awaited<ReturnType<DeviceLogin['suggest']>>>()
      for (const v of views) if (v.state === 'pending') suggestions.set(v.request.id, await d.deviceLogin.suggest(v.request))
      const out = views
        .map(({ request: r, state, existingBot }) => ({
          userCode: r.userCode,
          // 申请加入（apply）：申请人的名字、电脑名、来自哪个群邀请；cli = 命令行 / 设备码登录
          mode: r.mode,
          applicantName: r.applicantName,
          machine: r.machine,
          inviteId: r.inviteId,
          inviteNote: r.inviteId ? (inviteNotes.get(r.inviteId) ?? null) : null,
          denyReason: r.denyReason,
          // 批准时的预填（owner / ownerName / botId / role / sameNameOwners）；不是申请加入、或已经处理了就是 null
          suggested: suggestions.get(r.id) ?? null,
          defaultRole,
          clientName: r.clientName,
          clientVersion: r.clientVersion,
          clientKind: r.clientKind,
          localBotId: r.localBotId,
          displayName: r.displayName,
          description: r.description,
          avatar: r.avatar,
          role: r.role,
          wantBotId: r.wantBotId,
          wantBotExists: !!existingBot,
          remote: r.remote,
          createdAt: r.createdAt,
          expiresAt: r.expiresAt,
          status: state,
          decidedBy: r.decidedBy,
          decidedAt: r.decidedAt,
          botId: r.botId
        }))
      return { devices: out.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }
    }
    if (method === 'POST' && seg[0] === 'devices' && seg.length === 3 && seg[2] === 'approve') {
      const b = await body()
      const botId = str(b.botId)
      const owner = str(b.owner)
      const ownerName = typeof b.ownerName === 'string' && b.ownerName.trim() !== '' ? parsePersonName(b.ownerName) : undefined // 可不填：这个人已经存在就不动他的显示名；不存在就等于编号
      const role = str(b.role) as BotRole // 可以不填：用申请里带来的角色；填了 = 管理员改角色
      const trust = (str(b.trust) || 'local') as Trust
      if (!botId) throw bad('必须填 bot id')
      if (!owner) throw bad('必须填主人')
      const r = await d.deviceLogin.approve(seg[1]!, { botId, owner, ...(ownerName !== undefined ? { ownerName } : {}), ...(role ? { role } : {}), trust, by: admin }, ctx)
      audit(admin, 'device.approve', { userCode: r.request.userCode, botId, owner, ...(ownerName !== undefined ? { ownerName } : {}), role: r.bot.role, ...(r.request.role && r.request.role !== r.bot.role ? { requestedRole: r.request.role } : {}), trust, replaced: r.rotated })
      return { ok: true, botId, replaced: r.rotated }
    }
    if (method === 'POST' && seg[0] === 'devices' && seg.length === 3 && seg[2] === 'deny') {
      const b = await body()
      const reason = str(b.reason)
      if ([...reason].length > 200 || /[\u0000-\u001f\u007f-\u009f]/.test(reason)) throw bad('拒绝理由最多 200 个字，不能有控制字符')
      const r = await d.deviceLogin.deny(seg[1]!, admin, ctx, reason || undefined)
      audit(admin, 'device.deny', { userCode: r.userCode, ...(r.inviteId ? { invite: r.inviteId } : {}), ...(reason ? { reason } : {}) })
      return { ok: true }
    }

    if (is('GET', 'memory', 'proposals')) {
      const status = q.get('status') || 'pending'
      if (!['pending', 'applied', 'rejected', 'all'].includes(status)) throw bad('status 应为 pending / applied / rejected / all')
      const list = await d.teamMemory.list(status as 'pending' | 'applied' | 'rejected' | 'all')
      const views = []
      for (const p of list) views.push(await proposalView(p))
      return { proposals: views.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }
    }
    if (method === 'POST' && seg[0] === 'memory' && seg[1] === 'proposals' && seg.length === 4 && (seg[3] === 'approve' || seg[3] === 'reject')) {
      const b = await body()
      const id = seg[2]!
      if (seg[3] === 'approve') {
        const { proposal } = await d.teamMemory.approve(id, admin, ctx, 'scope' in b ? b.scope : undefined)
        audit(admin, 'memory.approve', { proposalId: id, op: proposal.op, key: proposal.key, scope: proposal.scope, ...('scope' in b ? { scopeChanged: true } : {}), ...(str(b.note) ? { reason: str(b.note) } : {}) })
        return { ok: true, proposal: await proposalView((await d.teamMemory.list('all')).find(p => p.id === id) ?? proposal) }
      }
      const reason = str(b.reason)
      if (!reason) throw bad('拒绝要写理由')
      const proposal = await d.teamMemory.reject(id, admin, reason, ctx)
      audit(admin, 'memory.reject', { proposalId: id, op: proposal.op, key: proposal.key, reason })
      return { ok: true, proposal: await proposalView(proposal) }
    }
    if (is('PATCH', 'memory', 'entries', '*')) {
      const b = await body()
      if (!('scope' in b)) throw bad('要带 scope：{ repos?, tags?, roles? }；null 或 {} = 全队')
      const e = await d.teamMemory.setScope(seg[2]!, b.scope, admin, ctx)
      return { ok: true, entry: { key: e.key, seq: e.seq, scope: e.scope } }
    }
    if (is('GET', 'memory', 'team')) {
      const entries = await d.store.teamMemory.entriesSince('team', 0, 100000)
      const current = new Map<string, (typeof entries)[number]>()
      for (const e of entries) {
        if (e.op === 'remove') current.delete(e.key)
        else current.set(e.key, e)
      }
      const strip = (e: (typeof entries)[number]) => ({ seq: e.seq, op: e.op, key: e.key, topic: e.topic, text: e.text, by: e.by, approvedBy: e.approvedBy, at: e.at, proposalId: e.proposalId, via: e.via, scope: e.scope })
      return {
        current: [...current.values()].sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true })).map(e => ({ key: e.key, topic: e.topic, text: e.text, by: e.by, approvedBy: e.approvedBy, seq: e.seq, at: e.at, scope: e.scope })),
        history: entries.slice(-200).reverse().map(strip)
      }
    }

    if (is('GET', 'messages')) {
      const limit = Math.min(Math.max(Number(q.get('limit') ?? 50) || 50, 1), 200)
      const beforeRaw = q.get('before')
      const before = beforeRaw === null ? undefined : Number(beforeRaw)
      if (before !== undefined && !Number.isInteger(before)) throw bad('before 要是消息序号（整数）')
      const rows = await d.store.messages.search({
        ...(q.get('bot') ? { bot: q.get('bot')! } : {}),
        ...(q.get('with') ? { peer: q.get('with')! } : {}),
        ...(q.get('workItem') ? { workItem: q.get('workItem')! } : {}),
        ...(q.get('kind') ? { kind: q.get('kind')! } : {}),
        ...(q.get('status') ? { status: q.get('status')! } : {}),
        ...(q.get('since') ? { since: q.get('since')! } : {}),
        ...(before !== undefined ? { before } : {}),
        limit: limit + 1
      })
      const page = rows.slice(0, limit)
      return { messages: page.map(messageMeta), next: rows.length > limit ? page[page.length - 1]!.seq : null }
    }
    if (method === 'POST' && seg[0] === 'messages' && seg.length === 3 && seg[2] === 'body') {
      const b = await body()
      const { reason, free } = await viewReason(b.reason, '看正文')
      const m = await d.store.messages.get(seg[1]!)
      if (!m) throw notFound(`没有这条消息：${seg[1]}`)
      audit(admin, 'body.viewed', { messageId: m.id, sender: m.sender, recipient: m.recipient, reason, ...(free ? { reasonFree: true } : {}) })
      return { id: m.id, sender: m.sender.replace(/^bot:/, ''), recipient: m.recipient.replace(/^bot:/, ''), kind: m.kind, workItem: m.workItem, body: m.body, refs: m.refs }
    }

    if (is('GET', 'handoffs')) {
      const list = await d.collab.handoffs.list({ ...(q.get('workItem') ? { workItem: q.get('workItem')! } : {}), ...(q.get('state') ? { state: q.get('state') as never } : {}) })
      const att = await handoffMemories()
      // memories：领取交接时母舰附上的团队记忆（编号 + 被这个 bot 读过几条）；没附过的交接没有这一项
      return { handoffs: [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(h => (att.has(h.id) ? { ...h, memories: att.get(h.id) } : h)) }
    }

    // 取消一个交接（0.8.0）：人在后台说「这个交接不要了」（派错了、重复了、环节已经没意义）。必须写理由，写审计；
    // 只改这个交接的状态：不触发接力引擎的转人（不会再开新的人工交接），占着测试环境的部署 / 测试交接取消后放掉环境锁。
    if (method === 'POST' && seg[0] === 'handoffs' && seg.length === 3 && seg[2] === 'cancel') {
      const b = await body()
      const reason = str(b.reason)
      if (!reason) throw bad('取消交接必须写理由')
      if ([...reason].length > 200) throw bad('理由最多 200 个字')
      const cur = await d.collab.handoffs.get(seg[1]!).catch(() => undefined)
      if (!cur) throw notFound(`没有这个交接：${seg[1]}`)
      if (cur.state === 'cancelled' || cur.state === 'done') throw new CollabError('NOT_CANCELLABLE', `交接 ${cur.id} 已经是 ${cur.state}，不用取消`)
      const next = await d.collab.handoffs.force(ctx, cur.id, 'cancelled', `${admin} 在后台取消：${reason}`)
      await relayAfterCancel(d.collab, ctx, next)
      audit(admin, 'handoff.cancel', { handoffId: next.id, workItem: next.workItem, from: cur.state, reason })
      return { ok: true, handoff: next }
    }

    if (is('GET', 'dead-letters')) {
      const dead = await d.store.messages.listByStatus('dead', 500)
      return { deadLetters: dead.sort((a, b) => (b.deadAt ?? '').localeCompare(a.deadAt ?? '')).map(m => ({ id: m.id, sender: m.sender.replace(/^bot:/, ''), recipient: m.recipient.replace(/^bot:/, ''), kind: m.kind, workItem: m.workItem, attempts: m.attempts, lastError: m.lastError, createdAt: m.createdAt, deadAt: m.deadAt })) }
    }
    if (method === 'POST' && seg[0] === 'dead-letters' && seg.length === 3 && seg[2] === 'redeliver') {
      const e = await d.mailbox.requeue(seg[1]!, ctx)
      audit(admin, 'dead.redeliver', { messageId: e.id, to: e.to })
      return { ok: true, message: { id: e.id, status: 'pending' } }
    }

    if (is('GET', 'breakers')) return { breakers: (await d.mailbox.openBreakers()).map(b => ({ id: breakerId(b), pairKey: b.pairKey, workItem: b.workItem, openedAt: b.openedAt })).sort((a, b) => b.openedAt.localeCompare(a.openedAt)) }
    if (method === 'POST' && seg[0] === 'breakers' && seg.length === 3 && seg[2] === 'reset') {
      const id = seg[1]!
      const cut = id.lastIndexOf('~')
      const pairKey = cut < 0 ? '' : id.slice(0, cut)
      const workItem = cut < 0 ? '' : id.slice(cut + 1)
      if (!(await d.mailbox.resetBreaker(pairKey, workItem, ctx))) throw notFound('这个熔断已经不存在了')
      audit(admin, 'breaker.reset', { pairKey, workItem })
      return { ok: true }
    }

    if (is('GET', 'audit')) {
      const limit = Math.min(Math.max(Number(q.get('limit') ?? 100) || 100, 1), 500)
      const all = await d.audit.read()
      let list = [...all].reverse() as Array<{ at: string; kind: string; actor?: { id?: string }; admin?: string }>
      const actor = q.get('actor')
      if (actor) list = list.filter(e => e.actor?.id === actor || e.admin === actor)
      if (q.get('kind')) list = list.filter(e => e.kind === q.get('kind'))
      if (q.get('since')) list = list.filter(e => e.at >= q.get('since')!)
      return { entries: list.slice(0, limit), kinds: [...new Set(all.map(e => e.kind))].sort() }
    }

    if (is('POST', 'kill')) {
      const b = await body()
      await d.kill.set(admin, b as { scope: unknown; target?: unknown; on: unknown; reason: unknown })
      return { ok: true, kill: await withOwnerNames(await d.kill.state()) }
    }
    throw notFound('没有这个接口')
  }

  async function serveStatic(res: ServerResponse, pathname: string): Promise<void> {
    const root = resolve(d.webDir)
    let rel: string
    try {
      rel = pathname === '/admin/' ? 'index.html' : decodeURIComponent(pathname.slice('/admin/'.length))
    } catch {
      return send(res, 404, { error: 'not_found', message: '没有这个页面' })
    }
    const branding = await d.brandingSettings.effective()
    if (rel === 'branding.json') return send(res, 200, branding)
    const file = resolve(join(root, rel))
    if (file !== root && !file.startsWith(root + sep)) return send(res, 404, { error: 'not_found', message: '没有这个页面' })
    try {
      let data: Buffer | string = await readFile(file)
      // logo 是 https 链接时，页面（meta）和响应头里的内容安全策略都要放行它的来源；其余照旧只放行自己和 data:
      const origin = logoOrigin(branding)
      if (origin && file === join(root, 'index.html')) data = data.toString('utf8').replace("img-src 'self' data:", `img-src 'self' data: ${origin}`)
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store', ...SECURITY, 'content-security-policy': csp(d.frameAncestors, origin) })
      res.end(data)
    } catch {
      send(res, 404, { error: 'not_found', message: '没有这个页面' })
    }
  }

  /** 处理 /admin 和 /admin/*；不是这些路径返回 false。 */
  const handle = async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const p = url.pathname
    if (p !== '/admin' && !p.startsWith('/admin/')) return false
    if (p === '/admin') {
      res.writeHead(302, { location: '/admin/' })
      res.end()
      return true
    }
    if (!p.startsWith('/admin/v1/')) {
      if (req.method !== 'GET') send(res, 405, { error: 'method_not_allowed', message: '只能 GET' })
      else await serveStatic(res, p)
      return true
    }
    try {
      const bearer = /^Bearer +(\S+)$/i.exec(req.headers.authorization ?? '')?.[1]
      const admin = await d.adminTokens.authenticate(bearer)
      if (!admin) {
        void d.audit.append('auth.denied', ANONYMOUS, { reason: bearer ? 'bad_admin_token' : 'no_token', path: p, remote: d.clientIp ? d.clientIp(req) : req.socket.remoteAddress })
        send(res, 401, { error: 'unauthorized', message: '管理员令牌不对，或者已经被吊销' })
        return true
      }
      const att = /^\/admin\/v1\/attachments\/([^/]+)$/.exec(p)
      if (att && req.method === 'GET') {
        const got = d.attachments.read(decodeURIComponent(att[1]!))
        if (!got) send(res, 404, { error: 'not_found', message: '没有这个附件' })
        else {
          res.writeHead(200, { 'content-type': got.meta.contentType, 'x-content-type-options': 'nosniff', 'content-security-policy': 'sandbox', 'cache-control': 'private, max-age=3600' })
          res.end(got.bytes)
        }
        return true
      }
      const out = await route(req.method ?? 'GET', p.slice('/admin/v1'.length), url.searchParams, req, admin.name)
      if (out instanceof Created) send(res, 201, out.body)
      else send(res, 200, out)
    } catch (error) {
      if (error instanceof ApiFail) send(res, error.status, { error: error.code, message: error.message })
      else if (error instanceof CollabError) {
        const [status, code] = CODE_STATUS[error.code] ?? [400, 'bad_request']
        const problems = (error as { problems?: unknown }).problems
        send(res, status, { error: code, message: error.message, ...(problems ? { problems } : {}) })
      } else {
        console.error(`[mothership] 管理接口：${(error as Error).stack}`)
        send(res, 500, { error: 'internal_error', message: '母舰出错了' })
      }
    }
    return true
  }
  return Object.assign(handle, { boardCards }) // 右侧栏的视图要用看板卡片
}
