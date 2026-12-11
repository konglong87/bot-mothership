import type { Collab } from './collab/collab.ts'
import { decideGate, openReworkHandoffs, relayFacts, relayRepo, relayRetry, relayState, rolePeople } from './collab/relay.ts'
import type { RelayEmit, RelayRole, RelayStep } from './collab/relay.ts'
import { CollabError, SAFE_ID } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import type { MessageRecord, RelayEventRow } from './model.ts'
import type { Mailbox } from './mailbox.ts'
import type { MothershipStore } from './store/types.ts'

/**
 * 母舰 0.7.0 的「需要人」中枢（契约 7.3～7.7）：
 *  - 事件流：接力引擎发出的事件补全（负责人、备份人、链接、收件人）后落库，钉钉桥按游标拉；
 *  - 提醒 / 升级：主人 → 备份人 → 仓库负责人；主人开了无人值守就不等他；
 *  - 夜间规则：非紧急的事件夜里不进事件流，攒到早上发一条汇总；
 *  - 回写动作：确认 / 驳回 / 重试 / 申诉 / 裁决 / 已上线 / 无人值守开关，每个动作记「代表谁」。
 * 持久化只用 system_settings 里的几个键，没有新表（事件日志除外）。
 */

const KEY_GLOBAL = 'relay.global'
const KEY_TRACK = 'relay.tracking'
const KEY_HELD = 'relay.held'
const KEY_APPEALS = 'relay.appeals'
const KEY_LIVE = 'relay.live'
const KEY_ACTIONS = 'relay.actions'
const RETENTION_MS = 30 * 86_400_000
const MAX_ACTION_KEYS = 500
const ROLE_LABEL: Record<RelayRole, string> = { merge: '合并人', test: '测试负责人', release: '上线负责人' }
const LEVELS = ['owner', 'backup', 'lead'] as const
type Level = (typeof LEVELS)[number]

/** 这些类型要人去做点什么：开着就跟踪（提醒 / 升级）。 */
const ACTIONABLE = new Set(['ask.pending', 'gate.pending', 'human.required', 'rounds.exceeded', 'repeat.failure', 'merge.conflict', 'deploy.failed', 'handoff.timeout', 'test.passed', 'appeal.pending'])
/** 紧急（夜里也发）：固定，不可配（契约 7.6）。 */
const ALWAYS_URGENT = new Set(['rounds.exceeded', 'repeat.failure', 'service.offline'])

export interface Quiet {
  from: string
  to: string
  tz: string
}
export interface Presence {
  unattended: boolean
  since?: string
}
interface Global {
  quiet: Quiet
  presence: Record<string, Presence>
  /** 全局负责人（不设 = 配置里的 defaultPerson）：服务离线 / 恢复的收件人，和没配 people 的仓库的最后一级。 */
  lead?: string
}
const DEFAULT_GLOBAL: Global = { quiet: { from: '22:00', to: '08:00', tz: 'Asia/Shanghai' }, presence: {} }

interface Track {
  eventId: string
  type: string
  repo: string
  workItem: string
  role: RelayRole
  level: Level
  reminders: number
  levelSince: string
  lastAt: string
  urgent: boolean
  gateId?: string
  /** ask.pending：被问的 ask 消息编号和被问的人。 */
  askId?: string
  to?: string
  step?: string
  stuck?: boolean
  /** 夜里攒着的：早上汇总时才开始计时。 */
  heldUntilDigest?: boolean
}
export interface Appeal {
  state: 'pending' | 'ruled'
  kind: 'not_a_bug' | 'test_wrong'
  reason: string
  by: string
  at: string
  ofRound?: number
  ruling?: string
  ruledBy?: string
  ruledAt?: string
  ruledReason?: string
}

export interface OnBehalfOf {
  channel: string
  actor: string
  person: string
  displayName?: string
}
export interface ActionInput {
  action: string
  target?: { gate?: string; workItem?: string; step?: string; event?: string; ask?: string }
  /** answer：回答的正文。 */
  text?: string
  reason?: string
  then?: string
  ruling?: string
  kind?: string
  ofRound?: number
  unattended?: boolean
  onBehalfOf: OnBehalfOf
  idempotencyKey: string
}

const bad = (message: string) => new CollabError('BAD_INPUT', message)
const hhmm = (v: string): number => {
  const m = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(v)
  if (!m) throw bad(`时间要写成 HH:MM：${v}`)
  return Number(m[1]) * 60 + Number(m[2])
}

export class RelayHub {
  private readonly store: MothershipStore
  private readonly collab: Collab
  private readonly audit: MothershipAudit
  private readonly now: () => Date
  private readonly publicUrl: string
  private readonly mailbox: Mailbox | undefined
  private g: Global = DEFAULT_GLOBAL

  constructor(opts: { store: MothershipStore; collab: Collab; audit: MothershipAudit; now: () => Date; publicUrl?: string; mailbox?: Mailbox }) {
    this.mailbox = opts.mailbox
    this.store = opts.store
    this.collab = opts.collab
    this.audit = opts.audit
    this.now = opts.now
    this.publicUrl = (opts.publicUrl ?? '').replace(/\/+$/, '')
  }

  /** 启动时：读全局设置，把钩子装到接力引擎上。 */
  async load(): Promise<void> {
    const row = await this.store.systemSettings.get(KEY_GLOBAL)
    const v = (row?.value ?? {}) as Partial<Global>
    this.g = { quiet: { ...DEFAULT_GLOBAL.quiet, ...(v.quiet ?? {}) }, presence: v.presence ?? {}, ...(v.lead ? { lead: v.lead } : {}) }
    this.collab.relay.emit = (e, ctx) => this.emit(e, ctx)
    this.collab.relay.presence = async person => this.g.presence[person]?.unattended === true
    this.collab.relay.appealPending = async wi => (await this.appeals())[wi]?.state === 'pending'
    if (this.mailbox) this.mailbox.afterAsk = m => this.askPending(m)
  }

  // ---------- 设置 ----------

  global(): Global & { lead: string } {
    return { ...this.g, lead: this.lead() }
  }

  /** 全局负责人：relay.global.lead，没设就是 defaultPerson。 */
  lead(): string {
    return this.g.lead ?? this.collab.config.defaultPerson
  }

  async setLead(admin: string, lead: string | null, ctx: Ctx): Promise<string> {
    if (lead !== null && !SAFE_ID.test(lead)) throw bad(`人编号不合法：${lead}`)
    const { lead: _old, ...rest } = this.g
    this.g = lead === null ? rest : { ...rest, lead }
    await this.saveGlobal(admin)
    await this.audit.append('admin.relay.lead', ctx, { admin, lead })
    return this.lead()
  }

  async setQuiet(admin: string, quiet: Partial<Quiet>, ctx: Ctx): Promise<Quiet> {
    const next = { ...this.g.quiet, ...quiet }
    hhmm(next.from)
    hhmm(next.to)
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: next.tz })
    } catch {
      throw bad(`不认识的时区：${next.tz}`)
    }
    this.g = { ...this.g, quiet: next }
    await this.saveGlobal(admin)
    await this.audit.append('admin.relay.quiet', ctx, { admin, quiet: next })
    return next
  }

  async setPresence(by: string, person: string, unattended: boolean, ctx: Ctx, via?: string): Promise<Presence> {
    if (!SAFE_ID.test(person)) throw bad(`人编号不合法：${person}`)
    const at = this.now().toISOString()
    const p: Presence = { unattended, ...(unattended ? { since: at } : {}) }
    this.g = { ...this.g, presence: { ...this.g.presence, [person]: p } }
    await this.saveGlobal(by)
    await this.audit.append('presence.set', ctx, { person, unattended, by, ...(via ? { via } : {}) })
    return p
  }

  private async saveGlobal(by: string): Promise<void> {
    await this.store.systemSettings.put({ key: KEY_GLOBAL, value: this.g, updatedAt: this.now().toISOString(), updatedBy: by })
  }

  private async kv<T>(key: string, fallback: T): Promise<T> {
    const row = await this.store.systemSettings.get(key)
    return row?.value !== undefined && row.value !== null ? (row.value as T) : fallback
  }
  private async putKv(key: string, value: unknown, by = 'router'): Promise<void> {
    await this.store.systemSettings.put({ key, value, updatedAt: this.now().toISOString(), updatedBy: by })
  }
  private appeals = (): Promise<Record<string, Appeal>> => this.kv<Record<string, Appeal>>(KEY_APPEALS, {})
  async liveMarks(): Promise<Record<string, { at: string; by: string }>> {
    return this.kv(KEY_LIVE, {})
  }

  // ---------- 夜间 ----------

  /** 现在是不是夜间（按 quiet.tz 的本地时间，from → to，可以跨零点）。 */
  inQuiet(at: Date = this.now()): boolean {
    const { from, to, tz } = this.g.quiet
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at)
    const minutes = Number(parts.find(p => p.type === 'hour')!.value) * 60 + Number(parts.find(p => p.type === 'minute')!.value)
    const a = hhmm(from)
    const b = hhmm(to)
    if (a === b) return false
    return a < b ? minutes >= a && minutes < b : minutes >= a || minutes < b
  }

  // ---------- 发事件 ----------

  private people(role: RelayRole, cfg: Parameters<typeof rolePeople>[1], workItem: string, manifests: Parameters<typeof rolePeople>[3]) {
    return rolePeople(this.collab, cfg, workItem, manifests, role, this.lead())
  }

  private isAway = (person: string): boolean => this.g.presence[person]?.unattended === true

  /** 开始该找谁：主人开了无人值守就不等他，直接备份人；备份人也开了，就负责人（负责人不跳）。 */
  private startLevel(p: { owner: string; backup: string; lead: string }): { level: Level; why: string } {
    if (!this.isAway(p.owner)) return { level: 'owner', why: '' }
    if (!this.isAway(p.backup)) return { level: 'backup', why: 'owner_unattended' }
    return { level: 'lead', why: 'backup_unattended' }
  }

  private recipient(p: { owner: string; backup: string; lead: string }, level: Level, role: RelayRole, why?: string) {
    return { person: p[level], role: level, why: `${ROLE_LABEL[role]}${level === 'owner' ? '' : level === 'backup' ? '（备份人）' : '（仓库负责人）'}${why === 'owner_unattended' ? '：主人无人值守' : why === 'backup_unattended' ? '：备份人也无人值守' : ''}` }
  }

  private async context(workItem: string, repo: string | null) {
    const project = await this.collab.store.findProject(workItem)
    const manifests = project ? await this.collab.store.manifestsOf(project, workItem) : []
    const cfg = repo ? await relayRepo(this.collab, repo) : undefined
    const report = await this.store.reports.getItem(workItem)
    return { manifests, cfg, report }
  }

  /** 接力引擎的钩子：补全事件，落库（夜里的非紧急事件攒着）。永远不抛给引擎。 */
  async emit(e: RelayEmit, _ctx: Ctx): Promise<void> {
    const { manifests, cfg, report } = await this.context(e.workItem, e.repo)
    if (!cfg) return
    const people = this.people(e.role, cfg, e.workItem, manifests)
    const start = this.startLevel(people)
    const urgent = e.urgent === true || ALWAYS_URGENT.has(e.type)
    const body = this.body(e, people, start.level, start.why, report, urgent)
    const at = this.now().toISOString()
    if (!urgent && this.inQuiet()) {
      const held = await this.kv<Array<Record<string, unknown>>>(KEY_HELD, [])
      held.push({ ...body, heldAt: at })
      await this.putKv(KEY_HELD, held.slice(-200))
      if (ACTIONABLE.has(e.type)) await this.track(e, start.level, urgent, '', true)
      return
    }
    const row = await this.store.relayEvents.append({ at, type: e.type, urgency: urgent ? 'urgent' : 'normal', repo: e.repo, workItem: e.workItem, body })
    if (ACTIONABLE.has(e.type)) await this.track(e, start.level, urgent, row.id, false)
  }

  private body(e: RelayEmit, people: { owner: string; backup: string; lead: string }, level: Level, why: string, report: Awaited<ReturnType<RelayHub['context']>>['report'], urgent: boolean): Record<string, unknown> {
    const at = this.now().toISOString()
    return {
      at,
      type: e.type,
      urgency: urgent ? 'urgent' : 'normal',
      repo: e.repo,
      workItem: e.workItem,
      title: report?.title ?? e.workItem,
      kind: report?.kind ?? null,
      source: report?.source ?? null,
      ...(e.round ? { round: e.round } : {}),
      recipients: [this.recipient(people, level, e.role, why)],
      owner: people.owner,
      backup: people.backup,
      lead: people.lead,
      ...(e.gate ? { gate: e.gate } : {}),
      ...(e.mr ? { mr: e.mr } : {}),
      links: { admin: `${this.publicUrl}/admin/#work=${encodeURIComponent(e.workItem)}`, external: report?.externalUrl ?? null },
      text: e.text.slice(0, 300),
      detail: e.detail ?? {},
      ...(e.of ? { of: e.of } : {}),
      actions: e.actions ?? []
    }
  }

  private async track(e: RelayEmit, level: Level, urgent: boolean, eventId: string, held: boolean): Promise<void> {
    const tracks = await this.kv<Record<string, Track>>(KEY_TRACK, {})
    const at = this.now().toISOString()
    const key = eventId || `H-${at}-${e.type}-${e.workItem}`
    tracks[key] = { eventId, type: e.type, repo: e.repo, workItem: e.workItem, role: e.role, level, reminders: 0, levelSince: at, lastAt: at, urgent, ...(e.gate ? { gateId: e.gate.id } : {}), ...(typeof e.detail?.step === 'string' ? { step: e.detail.step } : {}), ...(held ? { heldUntilDigest: true } : {}) }
    await this.putKv(KEY_TRACK, tracks)
  }

  /** bot 问某个人（契约 7.14-7）：发 ask.pending，被问的人可以在聊天里用 answer 动作回答。urgency = normal，提醒规则同 7.6（只提醒被问的人，不升级：只有被问的人能回答）。 */
  async askPending(m: MessageRecord): Promise<void> {
    const to = m.recipient.replace(/^person:/, '')
    const from = m.sender
    const at = this.now().toISOString()
    const question = m.body.slice(0, 1000)
    const quiet = this.inQuiet()
    const body = {
      at,
      type: 'ask.pending',
      urgency: 'normal',
      repo: null,
      workItem: m.workItem,
      title: m.workItem ?? '问询',
      recipients: [{ person: to, role: 'owner', why: `${from} 问了你` }],
      owner: to,
      backup: to,
      lead: this.lead(),
      links: { admin: `${this.publicUrl}/admin/`, external: null },
      text: `${from} 问了你：${question.slice(0, 200)}`,
      detail: { askId: m.id, from, question, to, ...(m.deadline ? { deadline: m.deadline } : {}) },
      actions: ['answer']
    }
    const track = async (eventId: string, held: boolean) => {
      const tracks = await this.kv<Record<string, Track>>(KEY_TRACK, {})
      tracks[eventId || `H-${at}-ask-${m.id}`] = { eventId, type: 'ask.pending', repo: '', workItem: m.workItem ?? '', role: 'merge', level: 'owner', reminders: 0, levelSince: at, lastAt: at, urgent: false, askId: m.id, to, ...(held ? { heldUntilDigest: true } : {}) }
      await this.putKv(KEY_TRACK, tracks)
    }
    if (quiet) {
      const held = await this.kv<Array<Record<string, unknown>>>(KEY_HELD, [])
      held.push({ ...body, heldAt: at })
      await this.putKv(KEY_HELD, held.slice(-200))
      await track('', true)
      return
    }
    const row = await this.store.relayEvents.append({ at, type: 'ask.pending', urgency: 'normal', repo: null, workItem: m.workItem, body })
    await track(row.id, false)
  }

  /** 服务离线 / 恢复（心跳，契约 7.8）：没有仓库，找全局负责人（defaultPerson）；离线是紧急的。 */
  async serviceEvent(type: 'service.offline' | 'service.recovered', beat: { service: string; instance: string; role: string; lastBeatAt: string }): Promise<void> {
    const lead = this.lead()
    const at = this.now().toISOString()
    const urgent = type === 'service.offline'
    const text = type === 'service.offline' ? `服务 ${beat.service}（${beat.instance}，${beat.role}）心跳丢了，最后一次 ${beat.lastBeatAt}` : `服务 ${beat.service}（${beat.instance}）恢复了心跳`
    await this.store.relayEvents.append({ at, type, urgency: urgent ? 'urgent' : 'normal', repo: null, workItem: null, body: { at, type, urgency: urgent ? 'urgent' : 'normal', repo: null, workItem: null, title: beat.service, recipients: [{ person: lead, role: 'lead', why: '服务心跳' }], links: { admin: `${this.publicUrl}/admin/#services`, external: null }, text, detail: { service: beat.service, instance: beat.instance, role: beat.role, lastBeatAt: beat.lastBeatAt }, actions: [] } })
    await this.audit.append('service.heartbeat.state', { actor: { kind: 'bot', id: 'router' } }, { service: beat.service, instance: beat.instance, state: type === 'service.offline' ? 'offline' : 'online' })
  }

  /** 仓库交付卡（0.9.1）：校验出结果、回滚后补校验没过，通知负责人（没有负责人 = 全局负责人）。只发通知和后台链接，钉钉按钮在第三期。 */
  async cardEvent(e: { type: 'card.pending' | 'card.post_check_failed'; repo: string; rev: number; person: string; text: string; detail: Record<string, unknown> }): Promise<void> {
    const person = e.person || this.lead()
    const at = this.now().toISOString()
    const urgent = e.type === 'card.post_check_failed'
    await this.store.relayEvents.append({ at, type: e.type, urgency: urgent ? 'urgent' : 'normal', repo: e.repo, workItem: null, body: { at, type: e.type, urgency: urgent ? 'urgent' : 'normal', repo: e.repo, workItem: null, title: `${e.repo} 交付卡 r${e.rev}`, recipients: [{ person, role: e.person ? 'owner' : 'lead', why: '交付卡负责人' }], links: { admin: `${this.publicUrl}/admin/#/delivery-cards/${encodeURIComponent(e.repo)}`, external: null }, text: e.text.slice(0, 300), detail: e.detail, actions: [] } })
  }

  // ---------- 读 ----------

  async list(afterRaw: string | undefined, limit: number, types?: string[]): Promise<{ events: Array<Record<string, unknown>>; next: string; hasMore: boolean }> {
    const max = await this.store.relayEvents.maxSeq()
    let after: number
    if (afterRaw === 'latest') after = max
    else if (afterRaw === undefined || afterRaw === '0') after = 0
    else if (/^[0-9]+$/.test(afterRaw)) {
      after = Number(afterRaw)
      const min = await this.store.relayEvents.minSeq()
      if (after > max) after = max
      if (min > 0 && after + 1 < min && after !== 0) throw new CollabError('CURSOR_EXPIRED', `游标 ${afterRaw} 太老，事件已经被清理；从 ${Math.max(0, min - 1)} 重新开始（或 after=0）`)
    } else throw bad('after 要是上一次响应里的 next，或 0 / latest')
    const rows = await this.store.relayEvents.list(after, limit + 1, types)
    const page = rows.slice(0, limit)
    const next = page.length ? page[page.length - 1]!.seq : after
    return { events: page.map(r => r.body), next: String(next), hasMore: rows.length > limit }
  }

  /** 事件清理（保留 30 天）。 */
  async purge(): Promise<number> {
    return this.store.relayEvents.purgeBefore(new Date(this.now().getTime() - RETENTION_MS).toISOString())
  }

  // ---------- 提醒 / 升级 / 早间汇总（每分钟一次） ----------

  private async stillOpen(t: Track): Promise<boolean> {
    try {
      if (t.type === 'ask.pending') {
        const m = t.askId ? await this.store.messages.get(t.askId) : undefined
        return !!m && !m.answeredAt && ['pending', 'claimed', 'acked'].includes(m.status)
      }
      if (t.type === 'gate.pending') return !!t.gateId && (await this.collab.relay.gates.get(t.gateId)).state === 'pending'
      if (t.type === 'test.passed') return !(await this.liveMarks())[t.workItem]
      if (t.type === 'appeal.pending') return (await this.appeals())[t.workItem]?.state === 'pending'
      return (await this.collab.handoffs.list({ workItem: t.workItem, active: true })).some(h => h.assignee.kind === 'person' && h.relay?.humanFor)
    } catch {
      return false
    }
  }

  async sweep(): Promise<number> {
    const now = this.now()
    const nowIso = now.toISOString()
    let n = 0
    const quiet = this.inQuiet(now)
    // 早上：把夜里攒的发成一条汇总，攒着的跟踪从现在开始计时
    if (!quiet) {
      const held = await this.kv<Array<Record<string, unknown>>>(KEY_HELD, [])
      const tracks = await this.kv<Record<string, Track>>(KEY_TRACK, {})
      const stuck = Object.values(tracks).filter(t => t.stuck)
      if (held.length > 0 || stuck.length > 0) {
        const items = [...held.map(h => ({ eventId: null, type: String(h.type), workItem: String(h.workItem), text: String(h.text).slice(0, 200), ...((h.gate as { id?: string } | undefined)?.id ? { gateId: (h.gate as { id: string }).id } : {}) })), ...stuck.map(t => ({ eventId: t.eventId || null, type: t.type, workItem: t.workItem, text: `仍然没人处理：${t.type}`, ...(t.gateId ? { gateId: t.gateId } : {}) }))].slice(0, 50)
        const lead = held[0] ? ((held[0].recipients as Array<{ person: string }> | undefined)?.[0]?.person ?? 'unknown') : (stuck[0] ? 'lead' : 'unknown')
        const row = await this.store.relayEvents.append({ at: nowIso, type: 'digest.morning', urgency: 'normal', repo: null, workItem: null, body: { at: nowIso, type: 'digest.morning', urgency: 'normal', repo: null, workItem: null, title: '夜间汇总', recipients: [{ person: lead, role: 'owner', why: '夜间汇总' }], links: { admin: `${this.publicUrl}/admin/`, external: null }, text: `夜间有 ${items.length} 件事没有推给你，汇总如下`, detail: { items }, actions: [] } })
        await this.putKv(KEY_HELD, [])
        for (const t of Object.values(tracks)) if (t.heldUntilDigest) Object.assign(t, { heldUntilDigest: false, levelSince: nowIso, lastAt: nowIso, eventId: t.eventId || row.id })
        await this.putKv(KEY_TRACK, tracks)
        n += 1
      }
    }
    const tracks = await this.kv<Record<string, Track>>(KEY_TRACK, {})
    let changed = false
    for (const [key, t] of Object.entries(tracks)) {
      if (!(await this.stillOpen(t))) {
        delete tracks[key]
        changed = true
        continue
      }
      if (t.heldUntilDigest || t.stuck) continue
      if (quiet && !t.urgent) {
        t.levelSince = nowIso // 夜里暂停计时：早上从头算
        t.lastAt = nowIso
        changed = true
        continue
      }
      const isAsk = t.type === 'ask.pending'
      const { cfg, manifests, report } = isAsk ? { cfg: undefined, manifests: [], report: undefined } : await this.context(t.workItem, t.repo)
      if (!cfg && !isAsk) continue
      const people = isAsk ? { owner: t.to!, backup: t.to!, lead: this.lead() } : this.people(t.role, cfg!, t.workItem, manifests)
      const rem = { firstAfterMin: 30, repeatEveryMin: 60, maxPerLevel: 3, escalateAfterMin: 120, ...(cfg?.reminders ?? {}) }
      const sinceMin = (iso: string) => (now.getTime() - Date.parse(iso)) / 60_000
      const ev = (type: string, extra: Record<string, unknown>, text: string, level: Level, urgent: boolean, why?: string) =>
        this.store.relayEvents.append({ at: nowIso, type, urgency: urgent ? 'urgent' : 'normal', repo: t.repo || null, workItem: t.workItem || null, body: { ...this.body({ type, workItem: t.workItem, repo: t.repo, role: t.role, text, ...(t.gateId ? { gate: { id: t.gateId, kind: 'merge', sha: '', state: 'pending' } } : {}), detail: extra, of: t.eventId, actions: isAsk ? ['answer'] : [] }, people, level, why ?? '', report, urgent), repo: t.repo || null, workItem: t.workItem || null } })
      const ofText = `${t.workItem}（${t.type}）`
      if (t.reminders < rem.maxPerLevel) {
        const due = t.reminders === 0 ? sinceMin(t.levelSince) >= rem.firstAfterMin : sinceMin(t.lastAt) >= rem.repeatEveryMin
        if (due) {
          t.reminders += 1
          t.lastAt = nowIso
          await ev('reminder', { of: t.eventId, n: t.reminders, waitedMin: Math.round(sinceMin(t.levelSince)) }, `提醒（第 ${t.reminders} 次）：${ofText} 还没有人处理`, t.level, false)
          changed = true
          n += 1
        }
      } else if (isAsk) {
        t.stuck = true // 只有被问的人能回答，不升级；提醒用完就不再打扰
        changed = true
      } else if (sinceMin(t.lastAt) >= rem.escalateAfterMin) {
        const nextIdx = LEVELS.indexOf(t.level) + 1
        if (nextIdx >= LEVELS.length) {
          t.stuck = true
          changed = true
          await ev('escalation', { of: t.eventId, from: t.level, to: 'lead', level: 'lead', reason: 'no_reply', stuck: true }, `${ofText} 到了仓库负责人这一级还没有人处理，标为「卡住」，每天早上汇总`, 'lead', true)
          n += 1
        } else {
          const from = t.level
          let level = LEVELS[nextIdx]!
          let why = 'no_reply'
          if (level === 'backup' && this.isAway(people.backup)) {
            level = 'lead'
            why = 'backup_unattended'
          }
          t.level = level
          t.reminders = 0
          t.levelSince = nowIso
          t.lastAt = nowIso
          changed = true
          await ev('escalation', { of: t.eventId, from, to: level, level, reason: why }, `${ofText} 升级给${level === 'backup' ? '备份人' : '仓库负责人'}`, level, level === 'lead', why)
          n += 1
        }
      }
    }
    if (changed) await this.putKv(KEY_TRACK, tracks)
    return n
  }

  // ---------- 等某人处理的列表（给桥） ----------

  async pending(person: string): Promise<Array<Record<string, unknown>>> {
    if (!SAFE_ID.test(person)) throw bad('person 不合法')
    const out: Array<Record<string, unknown>> = []
    const tracks = Object.values(await this.kv<Record<string, Track>>(KEY_TRACK, {}))
    for (const t of tracks) {
      if (!(await this.stillOpen(t))) continue
      if (t.type === 'ask.pending') {
        if (t.to === person) out.push({ workItem: t.workItem || null, repo: null, what: 'ask', askId: t.askId, since: t.levelSince, event: t.eventId || null })
        continue
      }
      const { cfg, manifests } = await this.context(t.workItem, t.repo)
      if (!cfg) continue
      const p = this.people(t.role, cfg, t.workItem, manifests)
      if (![p.owner, p.backup, p.lead].includes(person)) continue
      const what = t.type === 'gate.pending' ? 'gate' : t.type === 'test.passed' ? 'live' : t.type === 'appeal.pending' ? 'appeal' : 'human'
      out.push({ workItem: t.workItem, repo: t.repo, what, ...(t.gateId ? { gateId: t.gateId } : {}), since: t.levelSince, event: t.eventId || null })
    }
    return out
  }

  // ---------- 动作 ----------

  /** 这个人能不能管这个仓库的这个角色（owner / backup / lead 之一）。 */
  private async allowed(person: string, workItem: string, role: RelayRole): Promise<string[]> {
    const rs = await relayState(this.collab, workItem)
    const project = rs?.project ?? (await this.collab.store.findProject(workItem))
    const report = await this.store.reports.getItem(workItem)
    const repo = rs?.repo ?? report?.repo ?? null
    const cfg = rs?.cfg ?? (repo ? await relayRepo(this.collab, repo) : undefined)
    const manifests = rs?.manifests ?? (project ? await this.collab.store.manifestsOf(project, workItem) : [])
    if (!cfg) throw new CollabError('NOT_AWAITING', `${workItem} 不在接力里（仓库没启用接力）`)
    const p = this.people(role, cfg, workItem, manifests)
    const ok = [...new Set([p.owner, p.backup, p.lead])]
    if (!ok.includes(person)) throw new CollabError('NOT_PERMITTED', `${person} 不是 ${workItem} 这件事的${ROLE_LABEL[role]}、备份人或仓库负责人`)
    return ok
  }

  async act(input: ActionInput, service: string): Promise<{ ok: true; action: string; result: Record<string, unknown>; replayed: boolean }> {
    if (!input.idempotencyKey || input.idempotencyKey.length > 200) throw bad('idempotencyKey 必填（≤ 200 字）')
    const seen = await this.kv<Record<string, { at: string; result: Record<string, unknown> }>>(KEY_ACTIONS, {})
    const prev = seen[`${service}:${input.idempotencyKey}`]
    if (prev) return { ok: true, action: input.action, result: prev.result, replayed: true }
    const person = input.onBehalfOf.person
    if (!SAFE_ID.test(person) || !input.onBehalfOf.actor || !input.onBehalfOf.channel) throw bad('onBehalfOf 要有 channel、actor、person')
    const ctx: Ctx = { actor: { kind: 'person', id: person } }
    const via = { service, channel: input.onBehalfOf.channel, actor: input.onBehalfOf.actor }
    const reason = input.reason?.trim()
    let target = input.target ?? {}
    if (target.event && !target.gate && !target.workItem) {
      const m = /^EV-([0-9]+)$/.exec(target.event)
      const row = m ? (await this.store.relayEvents.list(Number(m[1]) - 1, 1))[0] : undefined
      if (!row || row.seq !== Number(m![1])) throw new CollabError('NOT_FOUND', `找不到事件 ${target.event}`)
      const body = row.body as { gate?: { id: string }; workItem?: string }
      target = { ...(body.gate ? { gate: body.gate.id } : {}), ...(body.workItem ? { workItem: body.workItem } : {}) }
    }
    let result: Record<string, unknown>
    switch (input.action) {
      case 'confirm':
      case 'reject': {
        if (!target.gate) throw bad(`${input.action} 要 target.gate`)
        if (input.action === 'reject' && !reason) throw new CollabError('REASON_REQUIRED', '驳回必须带理由')
        const gate = await this.collab.relay.gates.get(target.gate)
        await this.allowed(person, gate.workItem, 'merge')
        if (gate.state === 'superseded') throw new CollabError('GATE_SUPERSEDED', `这个关卡已过期：${gate.reason ?? '有新提交'}`)
        if (gate.state !== 'pending') throw new CollabError('GATE_NOT_PENDING', `${gate.id} 已经是 ${gate.state}（${gate.decidedBy ?? '?'} 于 ${gate.decidedAt ?? '?'}）`)
        const r = await decideGate(this.collab, ctx, gate.id, input.action === 'confirm' ? 'approve' : 'reject', reason, { via: `${input.onBehalfOf.channel}:${input.onBehalfOf.actor}`, decidedVia: via, then: input.action === 'reject' ? (input.then === 'human' ? 'human' : 'rework') : undefined })
        result = { gate: r.gate, ...(r.next ? { next: r.next } : {}) }
        break
      }
      case 'retry': {
        if (!target.workItem || !target.step) throw bad('retry 要 target.workItem 和 target.step')
        const step = target.step as RelayStep
        await this.allowed(person, target.workItem, step === 'test' ? 'test' : 'merge')
        result = { next: await relayRetry(this.collab, ctx, target.workItem, step, reason ? { reason } : {}) }
        break
      }
      case 'appeal': {
        if (!target.workItem) throw bad('appeal 要 target.workItem')
        if (!reason) throw new CollabError('REASON_REQUIRED', '申诉必须带理由')
        const kind = input.kind === 'not_a_bug' ? 'not_a_bug' : input.kind === 'test_wrong' ? 'test_wrong' : undefined
        if (!kind) throw bad('kind 要是 not_a_bug 或 test_wrong')
        result = await this.fileAppeal(target.workItem, kind, reason, `${input.onBehalfOf.channel}:${input.onBehalfOf.actor}`, person, input.ofRound, ctx)
        break
      }
      case 'appeal_rule': {
        if (!target.workItem) throw bad('appeal_rule 要 target.workItem')
        if (!reason) throw new CollabError('REASON_REQUIRED', '裁决必须带理由')
        await this.allowed(person, target.workItem, 'test')
        result = await this.ruleAppeal(target.workItem, input.ruling ?? '', reason, person, ctx)
        break
      }
      case 'mark_live': {
        if (!target.workItem) throw bad('mark_live 要 target.workItem')
        await this.allowed(person, target.workItem, 'release')
        result = await this.markLive(target.workItem, person, `${input.onBehalfOf.channel}:${input.onBehalfOf.actor}`, ctx)
        break
      }
      case 'answer': {
        if (!target.ask) throw bad('answer 要 target.ask')
        const text = (input.text ?? '').trim()
        if (!text) throw new CollabError('REASON_REQUIRED', 'answer 必须带 text')
        if (!this.mailbox) throw bad('这个母舰没有消息功能')
        const ask = await this.store.messages.get(target.ask)
        if (!ask || ask.kind !== 'ask') throw new CollabError('NOT_FOUND', `找不到问询 ${target.ask}`)
        if (ask.recipient !== `person:${person}`) throw new CollabError('NOT_PERMITTED', `这条问询是问 ${ask.recipient} 的，${person} 不能代答`)
        // 复用现有的 answer 逻辑：以这个人的身份回答，提问的 bot 照常收到回复（重复回答 → ALREADY_ANSWERED）
        const env = await this.mailbox.send({ kind: 'person', id: person }, { kind: 'answer', replyTo: ask.id, body: text, idempotencyKey: `act-${input.idempotencyKey}`.slice(0, 100) }, ctx)
        result = { answer: { id: env.id, to: env.to, replyTo: ask.id } }
        break
      }
      case 'presence': {
        if (typeof input.unattended !== 'boolean') throw bad('presence 要 unattended: true | false')
        result = { presence: await this.setPresence(person, person, input.unattended, ctx, `${input.onBehalfOf.channel}:${input.onBehalfOf.actor}`) }
        break
      }
      default:
        throw bad(`不认识的动作：${input.action}（confirm / reject / retry / appeal / appeal_rule / mark_live / answer / presence）`)
    }
    await this.audit.append('relay.action', ctx, { service, channel: input.onBehalfOf.channel, actor: input.onBehalfOf.actor, person, action: input.action, target, ...(reason ? { reason } : {}), idempotencyKey: input.idempotencyKey })
    seen[`${service}:${input.idempotencyKey}`] = { at: this.now().toISOString(), result }
    const keys = Object.keys(seen)
    if (keys.length > MAX_ACTION_KEYS) for (const k of keys.sort((a, b) => seen[a]!.at.localeCompare(seen[b]!.at)).slice(0, keys.length - MAX_ACTION_KEYS)) delete seen[k]
    await this.putKv(KEY_ACTIONS, seen)
    return { ok: true, action: input.action, result, replayed: false }
  }

  /** 来源系统的服务令牌（report 能力）自己申诉时用：只验证它是上报方，由调用方先查。 */
  async fileAppeal(workItem: string, kind: 'not_a_bug' | 'test_wrong', reason: string, by: string, person: string | null, ofRound: number | undefined, ctx: Ctx): Promise<Record<string, unknown>> {
    const rs = await relayState(this.collab, workItem)
    if (!rs) throw new CollabError('NOT_AWAITING', `${workItem} 不在接力里，没有可以申诉的打回`)
    const appeals = await this.appeals()
    if (appeals[workItem]?.state === 'pending') return { appeal: appeals[workItem], note: '已经有一条申诉在等裁决' }
    const a: Appeal = { state: 'pending', kind, reason: reason.slice(0, 300), by, at: this.now().toISOString(), ...(ofRound ? { ofRound } : {}) }
    appeals[workItem] = a
    await this.putKv(KEY_APPEALS, appeals)
    for (const h of await openReworkHandoffs(this.collab, workItem)) if (h.state !== 'blocked') await this.collab.handoffs.force(ctx, h.id, 'blocked', '申诉中，返工暂停')
    await this.audit.append('relay.appeal', ctx, { workItem, kind, by, ...(person ? { person } : {}), reason: a.reason })
    await this.emit({ type: 'appeal.pending', workItem, repo: rs.repo, role: 'test', text: `${workItem} 有一条申诉等你裁决（${kind === 'not_a_bug' ? '不是 Bug' : '测试写错了'}）：${a.reason}`.slice(0, 300), detail: { by, kind, reason: a.reason, ...(ofRound ? { ofRound } : {}) }, actions: ['appeal_rule'], mr: { id: rs.mrId } }, ctx)
    return { appeal: a }
  }

  async ruleAppeal(workItem: string, ruling: string, reason: string, by: string, ctx: Ctx): Promise<Record<string, unknown>> {
    if (!['test_stands', 'test_voided', 'not_a_bug'].includes(ruling)) throw bad('ruling 要是 test_stands / test_voided / not_a_bug')
    const appeals = await this.appeals()
    const a = appeals[workItem]
    if (!a || a.state !== 'pending') throw new CollabError('NOT_AWAITING', `${workItem} 没有待裁决的申诉`)
    const rs = await relayState(this.collab, workItem)
    if (!rs) throw new CollabError('NOT_AWAITING', `${workItem} 不在接力里`)
    appeals[workItem] = { ...a, state: 'ruled', ruling, ruledBy: by, ruledAt: this.now().toISOString(), ruledReason: reason.slice(0, 300) }
    await this.putKv(KEY_APPEALS, appeals)
    const rework = await openReworkHandoffs(this.collab, workItem)
    let next: unknown
    if (ruling === 'test_stands') {
      for (const h of rework) if (h.state === 'blocked') await this.collab.handoffs.force(ctx, h.id, 'routed', `申诉被驳回，继续返工：${reason}`.slice(0, 200))
    } else {
      for (const h of rework) await this.collab.handoffs.force(ctx, h.id, 'cancelled', `申诉裁决：${ruling === 'not_a_bug' ? '不是 Bug，结案' : '测试结论作废'}`)
      if (ruling === 'test_voided') {
        const test = rs.manifests.filter(m => m.type === 'test' && m.status !== 'superseded').at(-1)
        if (test) await this.collab.store.supersede(ctx, test, `${workItem}/appeal`, `申诉裁决：测试结论作废（${reason}）`.slice(0, 200))
        next = await relayRetry(this.collab, ctx, workItem, 'test', { reason: '申诉裁决：测试作废，重测', requireHuman: false })
      }
    }
    await this.audit.append('relay.appeal.rule', ctx, { workItem, ruling, by, reason })
    await this.emit({ type: 'appeal.decided', workItem, repo: rs.repo, role: 'test', text: `${workItem} 的申诉已裁决：${ruling}`, detail: { ruling, by, reason: reason.slice(0, 200) }, actions: [], mr: { id: rs.mrId } }, ctx)
    return { appeal: appeals[workItem], ...(next ? { next } : {}) }
  }

  async markLive(workItem: string, by: string, via: string, ctx: Ctx): Promise<Record<string, unknown>> {
    const marks = await this.liveMarks()
    if (marks[workItem]) return { live: marks[workItem], note: '已经标过了' }
    const facts = await relayFacts(this.collab, workItem)
    const report = await this.store.reports.getItem(workItem)
    const reportDone = !facts && !!report && (await this.store.reports.listNodes(workItem)).some(n => n.stage === 'done')
    if (!facts?.endedAt && !reportDone) throw new CollabError('NOT_AWAITING', `${workItem} 还没有测试环境验收通过，不能标已上线`)
    marks[workItem] = { at: this.now().toISOString(), by }
    await this.putKv(KEY_LIVE, marks)
    await this.audit.append('relay.live', ctx, { workItem, by, via })
    const rs = await relayState(this.collab, workItem)
    if (rs) await this.emit({ type: 'live.marked', workItem, repo: rs.repo, role: 'release', text: `${workItem} 已标记上线（${by}）`, detail: { by, via }, actions: [], mr: { id: rs.mrId } }, ctx)
    return { live: marks[workItem] }
  }
}
