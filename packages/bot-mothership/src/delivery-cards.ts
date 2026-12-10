import { createHash } from 'node:crypto'
import type { MothershipAudit } from './audit.ts'
import type { Collab } from './collab/collab.ts'
import { relayRepos } from './collab/relay.ts'
import { CollabError } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import { CARD_CHECK_ROLES, CARD_REPO_RE, CardCheckItemSchema, HIGH_RISK_FIELDS, checkCardStatic, diffCards } from './delivery-card.ts'
import type { CardCheckItem, CardCheckRole, CardProblem, DeliveryCardContent } from './delivery-card.ts'
import { StoreConflictError } from './store/types.ts'
import type { DeliveryCardRow, MothershipStore } from './store/types.ts'
import { quoteFinder, squash } from './vendor/req-gate/index.ts'

/**
 * 仓库交付卡（0.9.0，方案 docs/plans/delivery-card.md）：
 *   草稿（后台表单 / 导入 / 交付助手 bot）→ 静态校验（不过就不收）→ checking（等主机上的 relay-bots 交只读在线校验结果）
 *   → ready / failed → 负责人确认 → active（上一版 retired）。回滚 = 把旧版本内容复制成新版本，直接生效，之后照样校验。
 * 自然语言永远不直接生效：bot 只能交草稿，没有确认、回滚的工具。每次改动写审计。
 */

export type CardStatus = DeliveryCardRow['status']
export type CheckRecord = CardCheckItem & { role: 'mothership' | CardCheckRole; at: string }
export interface CardMeta {
  author: { kind: 'admin' | 'bot' | 'service'; id: string }
  via: 'admin_form' | 'import' | 'mcp' | 'rollback'
  reason?: string
  /** 走 bot：指导 bot 的人、每个字段对应的人的原话。 */
  instructor?: string
  sources?: Record<string, string>
  /** 校验：静态检查的提醒 + 各角色交回来的结果。 */
  checks: CheckRecord[]
  check: { startedAt: string; done: Partial<Record<CardCheckRole, string>>; pending: boolean; post?: boolean }
  /** 回滚之后的校验没过（卡已生效，只标红、通知负责人）。 */
  postCheckFailed?: boolean
  decided?: { by: string; at: string; onBehalfOf?: string; reason?: string }
  /** 新流水线由人逐个确认（把编号再敲一遍，方案 §5.3.1）。 */
  pipelineAck?: { pipelineId: string; by: string; at: string }
  rolledBackFrom?: number
}

const OPEN: readonly CardStatus[] = ['checking', 'ready', 'failed']
const err = (code: string, message: string) => new CollabError(code, message)
const chars = (s: string) => [...s.trim()].length

export interface CardEventSink {
  cardEvent(e: { type: 'card.pending' | 'card.post_check_failed'; repo: string; rev: number; person: string; text: string; detail: Record<string, unknown> }): Promise<void>
}

export interface DeliveryCardsDeps {
  store: MothershipStore
  collab: Collab
  audit: MothershipAudit
  now: () => Date
  /** 「需要人」的事件（钉钉桥）。没装就只写审计。 */
  events?: CardEventSink
  /** 负责人要是母舰里已有的人。没装就不查。 */
  personExists?: (id: string) => Promise<boolean>
}

export class DeliveryCards {
  private readonly d: DeliveryCardsDeps
  /** 生效卡的测试分支 / 环境（给接力引擎）：改动后清掉重算。 */
  private activeCache: Record<string, { testBranch: string; env: string }> | undefined

  constructor(d: DeliveryCardsDeps) {
    this.d = d
  }

  private get cfg() {
    return this.d.collab.config.deliveryCards
  }
  private iso(): string {
    return this.d.now().toISOString()
  }
  private meta(row: DeliveryCardRow): CardMeta {
    return row.meta as unknown as CardMeta
  }

  // ---------- 读 ----------

  /** 给接力引擎：生效卡上的测试分支和测试环境。 */
  async activeBranches(): Promise<Record<string, { testBranch: string; env: string }>> {
    if (!this.activeCache) {
      const out: Record<string, { testBranch: string; env: string }> = {}
      for (const r of await this.d.store.deliveryCards.listByStatus(['active'])) {
        const c = r.content as DeliveryCardContent
        out[r.repo] = { testBranch: c.testBranch, env: c.env }
      }
      this.activeCache = out
    }
    return this.activeCache
  }

  /**
   * 负责人：**当前生效版本**上的 owner → 接力设置的 people.lead → 没有（只有管理员能确认，算本人确认）。
   * 不看草稿里写的 owner：否则谁起草谁就能把自己写成负责人、绕过代确认的理由。草稿改 owner 算高风险改动，要原负责人确认（或代确认写理由）。
   */
  async ownerOf(repo: string): Promise<string | undefined> {
    const active = (await this.d.store.deliveryCards.listRepo(repo)).find(r => r.status === 'active')
    return (active?.content as DeliveryCardContent | undefined)?.owner ?? (await relayRepos(this.d.collab))[repo]?.people?.lead
  }

  async list(): Promise<{ repos: Array<Record<string, unknown>> }> {
    await this.sweep()
    const out: Array<Record<string, unknown>> = []
    for (const repo of await this.d.store.deliveryCards.repos()) {
      const rows = await this.d.store.deliveryCards.listRepo(repo)
      const active = rows.find(r => r.status === 'active')
      const open = rows.find(r => OPEN.includes(r.status))
      out.push({ repo, active: active ? this.brief(active) : null, open: open ? this.brief(open) : null, owner: (await this.ownerOf(repo)) ?? null })
    }
    return { repos: out }
  }

  private brief(r: DeliveryCardRow) {
    const m = this.meta(r)
    return { rev: r.rev, status: r.status, at: r.updatedAt, via: m.via, author: m.author, blocked: m.checks.filter(c => c.level === 'block' && !c.ok).length, ...(m.postCheckFailed ? { postCheckFailed: true } : {}) }
  }

  async repoView(repo: string): Promise<Record<string, unknown>> {
    await this.sweep()
    const rows = await this.d.store.deliveryCards.listRepo(repo)
    if (rows.length === 0) throw err('CARD_NOT_FOUND', `仓库 ${repo} 还没有交付卡`)
    const active = rows.find(r => r.status === 'active')
    const open = rows.find(r => OPEN.includes(r.status))
    return {
      repo,
      owner: (await this.ownerOf(repo)) ?? null,
      active: active ? await this.full(active) : null,
      open: open ? await this.full(open) : null,
      history: rows.map(r => this.brief(r))
    }
  }

  async revView(repo: string, rev: number): Promise<Record<string, unknown>> {
    await this.sweep()
    return this.full(await this.must(repo, rev))
  }

  private async full(r: DeliveryCardRow): Promise<Record<string, unknown>> {
    const base = r.baseRev ? await this.d.store.deliveryCards.get(r.repo, r.baseRev) : undefined
    const diff = diffCards(base?.content, r.content)
    const m = this.meta(r)
    return { repo: r.repo, rev: r.rev, status: r.status, baseRev: r.baseRev, content: r.content, meta: m, createdAt: r.createdAt, updatedAt: r.updatedAt, diff: diff.map(x => ({ ...x, highRisk: (HIGH_RISK_FIELDS as readonly string[]).includes(x.field) })), needsPipelineAck: this.needsAck(r, base) }
  }

  private async must(repo: string, rev: number): Promise<DeliveryCardRow> {
    if (typeof repo !== 'string' || !CARD_REPO_RE.test(repo) || !Number.isInteger(rev)) throw err('BAD_INPUT', '要给 repo（仓库名）和 rev（版本号，整数）')
    const r = await this.d.store.deliveryCards.get(repo, rev)
    if (!r) throw err('CARD_NOT_FOUND', `找不到交付卡 ${repo} r${rev}`)
    return r
  }

  // ---------- 写草稿 ----------

  /**
   * 建草稿：静态检查不过就整份拒收（CARD_BAD_CONTENT，附问题清单，不入库）；baseRev 不是当前生效版本 = CARD_CONFLICT。
   * 同一个仓库没走完的草稿变 superseded。新草稿直接进 checking，等 relay-bots 交在线校验结果。
   */
  async draft(input: { repo: unknown; content: unknown; baseRev?: unknown; reason?: unknown; author: CardMeta['author']; via: CardMeta['via']; instructor?: string; sources?: Record<string, string> }, ctx: Ctx): Promise<{ repo: string; rev: number; status: CardStatus; warnings: CheckRecord[] }> {
    const repo = input.repo
    if (typeof repo !== 'string' || !CARD_REPO_RE.test(repo) || repo.includes('..')) throw err('BAD_INPUT', 'repo 要写仓库名（Codeup 路径，例如 acme/demo-app）')
    const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 300) : ''
    const { content, problems } = checkCardStatic(input.content)
    if (!content) throw cardBad(problems)
    if (content.repo !== repo) throw cardBad([{ id: 'S1', field: 'repo', text: `卡里的 repo（${content.repo}）和要改的仓库 ${repo} 不一致` }])
    if (content.owner && this.d.personExists && !(await this.d.personExists(content.owner))) throw cardBad([{ id: 'S1', field: 'owner', text: `负责人 ${content.owner} 不是母舰里已有的人` }])
    const rows = await this.d.store.deliveryCards.listRepo(repo)
    const active = rows.find(r => r.status === 'active')
    const baseRev = input.baseRev === undefined || input.baseRev === null ? (active?.rev ?? null) : input.baseRev
    if (baseRev !== (active?.rev ?? null)) throw err('CARD_CONFLICT', `这份草稿是在 r${String(baseRev)} 上改的，但现在生效的是 ${active ? `r${active.rev}` : '（没有）'}：请在最新的版本上重新改`)
    const at = this.iso()
    const warnings = await this.staticWarnings(repo, content, active)
    const meta: CardMeta = { author: input.author, via: input.via, ...(reason ? { reason } : {}), ...(input.instructor ? { instructor: input.instructor } : {}), ...(input.sources ? { sources: input.sources } : {}), checks: warnings, check: { startedAt: at, done: {}, pending: true } }
    let created: DeliveryCardRow
    let superseded: number | undefined
    try {
      created = await this.d.store.transaction(async tx => {
        const open = (await tx.deliveryCards.listRepo(repo)).find(r => OPEN.includes(r.status))
        if (open) {
          if (!(await tx.deliveryCards.update(repo, open.rev, open.status, { status: 'superseded', updatedAt: at }))) throw err('CARD_CONFLICT', '有人同时在改这个仓库的卡，请刷新后再试')
          superseded = open.rev
        }
        return tx.deliveryCards.insert({ repo, status: 'checking', baseRev: active?.rev ?? null, content, meta: meta as unknown as Record<string, unknown>, createdAt: at, updatedAt: at })
      })
    } catch (error) {
      if (error instanceof StoreConflictError) throw err('CARD_CONFLICT', '有人同时在改这个仓库的卡，请刷新后再试')
      throw error
    }
    if (superseded) await this.d.audit.append('card.superseded', ctx, { repo, rev: superseded, by: created.rev })
    await this.d.audit.append('card.draft', ctx, { repo, rev: created.rev, baseRev: created.baseRev, via: input.via, author: input.author, ...(input.instructor ? { instructor: input.instructor } : {}), diff: diffCards(active?.content, content), ...(reason ? { reason } : {}) })
    return { repo, rev: created.rev, status: created.status, warnings }
  }

  /** S6：别的仓库的生效卡用了同一个环境但部署 / 地址不同；S7：改了高风险字段。 */
  private async staticWarnings(repo: string, c: DeliveryCardContent, active: DeliveryCardRow | undefined): Promise<CheckRecord[]> {
    const at = this.iso()
    const out: CheckRecord[] = []
    for (const other of await this.d.store.deliveryCards.listByStatus(['active'])) {
      const o = other.content as DeliveryCardContent
      if (other.repo === repo || o.env !== c.env) continue
      if (JSON.stringify(o.deploy) !== JSON.stringify(c.deploy) || o.test.baseUrl !== c.test.baseUrl) out.push({ id: 'S6', level: 'warn', ok: false, role: 'mothership', at, text: `仓库 ${other.repo} 的生效卡也用环境 ${c.env}，但部署方式或测试地址不一样：同一个环境一次只部署一个工作项，确认它们真的是同一个环境` })
    }
    const risky = diffCards(active?.content, c).filter(x => (HIGH_RISK_FIELDS as readonly string[]).includes(x.field) && active)
    if (risky.length) out.push({ id: 'S7', level: 'warn', ok: false, role: 'mothership', at, text: `高风险改动：${risky.map(x => `${x.field}：${x.before ?? '（无）'} → ${x.after ?? '（无）'}`).join('；')}` })
    return out
  }

  // ---------- 在线校验（relay-bots） ----------

  /** 某个角色要做的校验：还没交过这个角色结果的 checking 草稿、和回滚后在补校验的生效版本。 */
  async checkJobs(role: CardCheckRole): Promise<Array<{ repo: string; rev: number; content: unknown }>> {
    await this.sweep()
    if (!this.cfg.checkRoles.includes(role)) return []
    return (await this.d.store.deliveryCards.listByStatus(['checking', 'active']))
      .filter(r => {
        const m = this.meta(r)
        return m.check.pending && !m.check.done[role]
      })
      .map(r => ({ repo: r.repo, rev: r.rev, content: r.content }))
  }

  /** 交校验结果：只收待校验的版本、只收自己角色的、每个角色一次；改不了卡的内容。交齐了就出结论。 */
  async submitChecks(service: string, serviceRoles: readonly string[], body: unknown, ctx: Ctx): Promise<{ ok: true; status: CardStatus; replayed?: true }> {
    const b = (body ?? {}) as { repo?: unknown; rev?: unknown; role?: unknown; items?: unknown }
    const role = b.role as CardCheckRole
    if (!(CARD_CHECK_ROLES as readonly string[]).includes(role as string)) throw err('BAD_INPUT', `role 要是 ${CARD_CHECK_ROLES.join(' / ')}`)
    if (!serviceRoles.includes(role)) throw err('NOT_PERMITTED', `服务 ${service} 的令牌没有 ${role} 角色，不能交 ${role} 的校验结果`)
    if (!Array.isArray(b.items) || b.items.length === 0 || b.items.length > 30) throw err('BAD_INPUT', 'items 要是 1～30 条校验结果')
    const items: CardCheckItem[] = []
    for (const raw of b.items) {
      const p = CardCheckItemSchema.safeParse(raw)
      if (!p.success) throw err('BAD_INPUT', `校验结果格式不对：${p.error.issues[0]?.message ?? ''}`)
      items.push(p.data)
    }
    const row = await this.must(b.repo as string, b.rev as number)
    const m = this.meta(row)
    if (!m.check.pending || !(row.status === 'checking' || row.status === 'active')) throw err('NOT_CHECKING', `r${row.rev} 现在是 ${row.status}，不在等校验结果`)
    if (m.check.done[role]) return { ok: true, status: row.status, replayed: true }
    if (!this.cfg.checkRoles.includes(role)) throw err('NOT_PERMITTED', `母舰没有要求 ${role} 交校验结果`)
    const at = this.iso()
    const next: CardMeta = { ...m, checks: [...m.checks, ...items.map(i => ({ ...i, role, at }))], check: { ...m.check, done: { ...m.check.done, [role]: at } } }
    if (!(await this.d.store.deliveryCards.update(row.repo, row.rev, row.status, { meta: next as unknown as Record<string, unknown>, updatedAt: at }))) throw err('CARD_CONFLICT', '这个版本刚刚变了，请重新领校验任务')
    await this.d.audit.append('card.check', ctx, { repo: row.repo, rev: row.rev, role, service, failed: items.filter(i => !i.ok && i.level === 'block').map(i => i.id) })
    return { ok: true, status: await this.settle(row.repo, row.rev) }
  }

  /** 交齐了（或超时了）就出结论：checking → ready / failed；回滚的生效版本只标红。 */
  private async settle(repo: string, rev: number, timedOut = false): Promise<CardStatus> {
    const row = (await this.d.store.deliveryCards.get(repo, rev))!
    const m = this.meta(row)
    if (!m.check.pending) return row.status
    const missing = this.cfg.checkRoles.filter(r => !m.check.done[r])
    if (missing.length && !timedOut) return row.status
    const at = this.iso()
    const checks = [...m.checks, ...missing.map(r => ({ id: 'X1', level: 'block' as const, ok: false, role: 'mothership' as const, at, text: `relay-${r} 在 ${this.cfg.checkTimeoutSec} 秒内没有交校验结果（服务不在线？）：它负责的检查都没核对` }))]
    const failed = checks.some(c => c.level === 'block' && !c.ok)
    const next: CardMeta = { ...m, checks, check: { ...m.check, pending: false } }
    if (row.status === 'active') {
      next.postCheckFailed = failed
      if (!(await this.d.store.deliveryCards.update(repo, rev, 'active', { meta: next as unknown as Record<string, unknown>, updatedAt: at }))) return row.status
      await this.d.audit.append('card.post_check', { actor: { kind: 'bot', id: 'router' } }, { repo, rev, failed })
      if (failed) await this.emit('card.post_check_failed', row, `${repo} 回滚到的 r${rev} 已生效，但补做的校验没过，请看后台`, next)
      return 'active'
    }
    const status: CardStatus = failed ? 'failed' : 'ready'
    if (!(await this.d.store.deliveryCards.update(repo, rev, 'checking', { status, meta: next as unknown as Record<string, unknown>, updatedAt: at }))) return (await this.d.store.deliveryCards.get(repo, rev))!.status
    await this.d.audit.append(failed ? 'card.failed' : 'card.ready', { actor: { kind: 'bot', id: 'router' } }, { repo, rev, ...(failed ? { blocked: checks.filter(c => c.level === 'block' && !c.ok).map(c => c.id) } : {}) })
    await this.emit('card.pending', row, failed ? `${repo} 交付卡 r${rev} 校验没过：${checks.filter(c => c.level === 'block' && !c.ok).map(c => c.id).join('、')}，请看后台` : `${repo} 交付卡 r${rev} 校验通过，等你在后台确认生效`, next)
    return status
  }

  private async emit(type: 'card.pending' | 'card.post_check_failed', row: DeliveryCardRow, text: string, m: CardMeta): Promise<void> {
    if (!this.d.events) return
    const person = (await this.ownerOf(row.repo)) ?? ''
    try {
      await this.d.events.cardEvent({ type, repo: row.repo, rev: row.rev, person, text, detail: { repo: row.repo, rev: row.rev, blocked: m.checks.filter(c => c.level === 'block' && !c.ok).map(c => ({ id: c.id, text: c.text })) } })
    } catch {
      // 通知失败不影响卡本身
    }
  }

  /** 超时扫描：checking 超过 checkTimeoutSec 还没交齐的，缺的角色记「未核对」。服务器定时调，读之前也调。 */
  async sweep(): Promise<void> {
    const limit = this.d.now().getTime() - this.cfg.checkTimeoutSec * 1000
    for (const r of await this.d.store.deliveryCards.listByStatus(['checking', 'active'])) {
      const m = this.meta(r)
      if (m.check.pending && Date.parse(m.check.startedAt) <= limit) await this.settle(r.repo, r.rev, true)
    }
  }

  /** 重新校验：ready / failed → checking，清掉各角色的结果（静态提醒留着）。 */
  async recheck(repo: string, rev: number, ctx: Ctx): Promise<{ ok: true; status: CardStatus }> {
    const row = await this.must(repo, rev)
    if (row.status !== 'ready' && row.status !== 'failed') throw err('NOT_CHECKABLE', `r${rev} 现在是 ${row.status}，只有校验过的草稿能重新校验`)
    const m = this.meta(row)
    const at = this.iso()
    const next: CardMeta = { ...m, checks: m.checks.filter(c => c.role === 'mothership' && c.id !== 'X1'), check: { startedAt: at, done: {}, pending: true } }
    if (!(await this.d.store.deliveryCards.update(repo, rev, row.status, { status: 'checking', meta: next as unknown as Record<string, unknown>, updatedAt: at }))) throw err('CARD_CONFLICT', '这个版本刚刚变了，请刷新')
    await this.d.audit.append('card.recheck', ctx, { repo, rev })
    return { ok: true, status: 'checking' }
  }

  // ---------- 人：确认、驳回、回滚 ----------

  /** 新流水线 = relay-deploy 说不在主机 deploy.json 的已知流水线里（D8 没过），并且上一个生效版本没有对同一个编号的逐个确认。 */
  private needsAck(row: DeliveryCardRow, base: DeliveryCardRow | undefined): boolean {
    const c = row.content as DeliveryCardContent
    if (c.deploy.kind !== 'flow') return false
    const known = this.meta(row).checks.some(x => x.id === 'D8' && x.role === 'deploy' && x.ok)
    if (known) return false
    const prev = base ? this.meta(base).pipelineAck : undefined
    return !(prev && prev.pipelineId === c.deploy.pipelineId)
  }

  /** 谁在确认：本人（负责人自己，或者没有负责人时的管理员）还是代人确认（理由至少 5 个字）。 */
  private async decider(repo: string, admin: string, reasonRaw: unknown): Promise<CardMeta['decided']> {
    const owner = await this.ownerOf(repo)
    const reason = typeof reasonRaw === 'string' ? reasonRaw.trim().slice(0, 300) : ''
    const at = this.iso()
    if (owner && owner !== admin) {
      if (chars(reason) < 5) throw err('REASON_REQUIRED', `这张卡的负责人是 ${owner}：替他确认要写理由（至少 5 个字，写清楚怎么联系上他的）`)
      return { by: admin, at, onBehalfOf: owner, reason }
    }
    return { by: admin, at, ...(reason ? { reason } : {}) }
  }

  async confirm(input: { repo?: unknown; rev?: unknown; reason?: unknown; ackPipelineId?: unknown }, admin: string, ctx: Ctx): Promise<{ ok: true; repo: string; rev: number; retired: number | null }> {
    await this.sweep()
    const row = await this.must(input.repo as string, input.rev as number)
    if (row.status !== 'ready') throw err('CARD_NOT_READY', row.status === 'checking' ? `r${row.rev} 还在校验，等结果出来再确认` : row.status === 'failed' ? `r${row.rev} 校验没过，不能确认：改好重交，或者「重新校验」` : `r${row.rev} 现在是 ${row.status}，不能确认`)
    const content = row.content as DeliveryCardContent
    const rows = await this.d.store.deliveryCards.listRepo(row.repo)
    const active = rows.find(r => r.status === 'active')
    if ((active?.rev ?? null) !== row.baseRev) throw err('CARD_CONFLICT', `r${row.rev} 是在 r${String(row.baseRev)} 上改的，但现在生效的是 ${active ? `r${active.rev}` : '（没有）'}：请在最新的版本上重新改`)
    const decided = await this.decider(row.repo, admin, input.reason)
    const m = this.meta(row)
    let pipelineAck = m.pipelineAck
    let acked = false
    const base = row.baseRev ? rows.find(r => r.rev === row.baseRev) : undefined
    if (content.deploy.kind === 'flow' && this.needsAck(row, base)) {
      if (typeof input.ackPipelineId !== 'string' || input.ackPipelineId.trim() !== content.deploy.pipelineId) throw err('PIPELINE_ACK_REQUIRED', `流水线 ${content.deploy.pipelineId} 不在主机 deploy.json 已知的流水线里，是新流水线：确认前请把流水线编号再输入一遍（ackPipelineId），表示你核对过它不是正式环境的流水线`)
      pipelineAck = { pipelineId: content.deploy.pipelineId, by: admin, at: decided!.at }
      acked = true
    } else if (content.deploy.kind === 'flow' && base && this.meta(base).pipelineAck?.pipelineId === content.deploy.pipelineId) {
      pipelineAck = this.meta(base).pipelineAck // 同一条流水线：沿用上一版的逐个确认
    }
    const next: CardMeta = { ...m, decided, ...(pipelineAck ? { pipelineAck } : {}) }
    try {
      await this.d.store.transaction(async tx => {
        if (active && !(await tx.deliveryCards.update(row.repo, active.rev, 'active', { status: 'retired', updatedAt: decided!.at }))) throw err('CARD_CONFLICT', '生效版本刚刚变了，请刷新')
        if (!(await tx.deliveryCards.update(row.repo, row.rev, 'ready', { status: 'active', meta: next as unknown as Record<string, unknown>, updatedAt: decided!.at }))) throw err('CARD_CONFLICT', `r${row.rev} 刚刚变了，请刷新`)
      })
    } catch (error) {
      if (error instanceof StoreConflictError) throw err('CARD_CONFLICT', '生效版本刚刚变了，请刷新')
      throw error
    }
    this.activeCache = undefined
    if (acked && pipelineAck) await this.d.audit.append('card.pipeline_ack', ctx, { repo: row.repo, rev: row.rev, pipelineId: pipelineAck.pipelineId, by: admin })
    await this.d.audit.append('card.confirm', ctx, { repo: row.repo, rev: row.rev, retired: active?.rev ?? null, by: admin, ...(decided?.onBehalfOf ? { onBehalfOf: decided.onBehalfOf, reason: decided.reason } : {}), diff: diffCards(active?.content, content) })
    return { ok: true, repo: row.repo, rev: row.rev, retired: active?.rev ?? null }
  }

  async reject(input: { repo?: unknown; rev?: unknown; reason?: unknown }, admin: string, ctx: Ctx): Promise<{ ok: true }> {
    const row = await this.must(input.repo as string, input.rev as number)
    const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 300) : ''
    if (chars(reason) < 2) throw err('REASON_REQUIRED', '驳回要写理由（至少 2 个字）')
    if (!OPEN.includes(row.status)) throw err('CARD_NOT_READY', `r${row.rev} 现在是 ${row.status}，不能驳回`)
    const m = this.meta(row)
    const at = this.iso()
    if (!(await this.d.store.deliveryCards.update(row.repo, row.rev, row.status, { status: 'rejected', meta: { ...m, decided: { by: admin, at, reason } } as unknown as Record<string, unknown>, updatedAt: at }))) throw err('CARD_CONFLICT', '这个版本刚刚变了，请刷新')
    await this.d.audit.append('card.reject', ctx, { repo: row.repo, rev: row.rev, by: admin, reason })
    return { ok: true }
  }

  /**
   * 回到上一版：把 toRev（不给 = 最近一个 retired 版本）的内容复制成新版本，直接生效（救急，不等校验），连同它的逐个确认；
   * 之后照样跑一遍在线校验，不过就标红、通知负责人，不会再自动回滚。没走完的草稿作废（它的 baseRev 已经过时）。
   */
  async rollback(input: { repo?: unknown; toRev?: unknown; reason?: unknown }, admin: string, ctx: Ctx): Promise<{ ok: true; repo: string; rev: number; from: number }> {
    const repo = input.repo as string
    if (typeof repo !== 'string' || !CARD_REPO_RE.test(repo)) throw err('BAD_INPUT', '要给 repo')
    const rows = await this.d.store.deliveryCards.listRepo(repo)
    const active = rows.find(r => r.status === 'active')
    if (!active) throw err('CARD_NOT_FOUND', `仓库 ${repo} 没有生效的卡，没有可回滚的`)
    const target = input.toRev === undefined || input.toRev === null ? rows.find(r => r.status === 'retired') : rows.find(r => r.rev === input.toRev)
    if (!target || target.status !== 'retired') throw err('CARD_NOT_FOUND', input.toRev ? `r${String(input.toRev)} 不是以前生效过的版本，不能回滚到它` : `仓库 ${repo} 没有以前生效过的版本`)
    const content = target.content as DeliveryCardContent
    const decided = await this.decider(repo, admin, input.reason)
    if (chars(decided?.reason ?? '') < 2) throw err('REASON_REQUIRED', '回滚要写理由（至少 2 个字）')
    const at = decided!.at
    const tm = this.meta(target)
    const meta: CardMeta = { author: { kind: 'admin', id: admin }, via: 'rollback', reason: decided!.reason!, rolledBackFrom: target.rev, checks: [], check: { startedAt: at, done: {}, pending: true, post: true }, decided, ...(tm.pipelineAck ? { pipelineAck: tm.pipelineAck } : {}) }
    let created: DeliveryCardRow
    let supersededByRollback: number | undefined
    try {
      created = await this.d.store.transaction(async tx => {
        const open = (await tx.deliveryCards.listRepo(repo)).find(r => OPEN.includes(r.status))
        if (open && (await tx.deliveryCards.update(repo, open.rev, open.status, { status: 'superseded', updatedAt: at }))) supersededByRollback = open.rev
        if (!(await tx.deliveryCards.update(repo, active.rev, 'active', { status: 'retired', updatedAt: at }))) throw err('CARD_CONFLICT', '生效版本刚刚变了，请刷新')
        return tx.deliveryCards.insert({ repo, status: 'active', baseRev: active.rev, content, meta: meta as unknown as Record<string, unknown>, createdAt: at, updatedAt: at })
      })
    } catch (error) {
      if (error instanceof StoreConflictError) throw err('CARD_CONFLICT', '生效版本刚刚变了，请刷新')
      throw error
    }
    this.activeCache = undefined
    if (supersededByRollback) await this.d.audit.append('card.superseded', ctx, { repo, rev: supersededByRollback, by: created.rev, via: 'rollback' })
    await this.d.audit.append('card.rollback', ctx, { repo, rev: created.rev, from: target.rev, retired: active.rev, by: admin, ...(decided?.onBehalfOf ? { onBehalfOf: decided.onBehalfOf } : {}), reason: decided!.reason })
    return { ok: true, repo, rev: created.rev, from: target.rev }
  }

  /** 批量导入（relay-bot card export 的输出）：每张卡建一份草稿，逐个返回结果。 */
  async importCards(raw: unknown, admin: string, ctx: Ctx): Promise<{ results: Array<{ repo: string; ok: boolean; rev?: number; error?: string; problems?: CardProblem[] }> }> {
    const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as { cards?: unknown }).cards) ? (raw as { cards: unknown[] }).cards : undefined
    if (!list || list.length === 0 || list.length > 50) throw err('BAD_INPUT', 'cards 要是 1～50 张卡（relay-bot card export 的输出）')
    const results: Array<{ repo: string; ok: boolean; rev?: number; error?: string; problems?: CardProblem[] }> = []
    for (const c of list) {
      const repo = c && typeof c === 'object' && typeof (c as { repo?: unknown }).repo === 'string' ? (c as { repo: string }).repo : '(没写 repo)'
      try {
        const r = await this.draft({ repo, content: c, author: { kind: 'admin', id: admin }, via: 'import' }, ctx)
        results.push({ repo, ok: true, rev: r.rev })
      } catch (error) {
        results.push({ repo, ok: false, error: (error as Error).message, ...(error instanceof CardBadContent ? { problems: error.problems } : {}) })
      }
    }
    return { results }
  }

  // ---------- 服务（relay-bots）读卡 ----------

  /** 生效的卡（ETag = 所有「仓库@版本」的哈希：生效版本一变就变，版本本身不改）。 */
  async serviceCards(): Promise<{ etag: string; cards: Array<{ repo: string; rev: number; content: unknown; pipelineAck?: CardMeta['pipelineAck'] }> }> {
    const rows = await this.d.store.deliveryCards.listByStatus(['active'])
    const cards = rows.map(r => ({ repo: r.repo, rev: r.rev, content: r.content, ...(this.meta(r).pipelineAck ? { pipelineAck: this.meta(r).pipelineAck } : {}) }))
    const etag = `"dc-${createHash('sha256').update(cards.map(c => `${c.repo}@${c.rev}`).join(',')).digest('hex').slice(0, 16)}"`
    return { etag, cards }
  }

  async serviceRev(repo: string, rev: number): Promise<{ repo: string; rev: number; status: CardStatus; content: unknown; pipelineAck?: CardMeta['pipelineAck'] }> {
    const r = await this.must(repo, rev)
    if (r.status !== 'active' && r.status !== 'retired') throw err('CARD_NOT_FOUND', `r${rev} 没有生效过`)
    return { repo: r.repo, rev: r.rev, status: r.status, content: r.content, ...(this.meta(r).pipelineAck ? { pipelineAck: this.meta(r).pipelineAck } : {}) }
  }

  // ---------- 交付助手（MCP，第二期） ----------

  /** bot 读卡：生效版本、没走完的草稿和校验结果。没有任何令牌。 */
  async botView(repo: unknown): Promise<Record<string, unknown>> {
    if (typeof repo !== 'string' || !CARD_REPO_RE.test(repo)) throw err('BAD_INPUT', 'repo 要写仓库名')
    await this.sweep()
    const rows = await this.d.store.deliveryCards.listRepo(repo)
    const active = rows.find(r => r.status === 'active')
    const open = rows.find(r => OPEN.includes(r.status)) ?? rows.find(r => r.status === 'rejected' && (!active || r.rev > active.rev))
    const pick = (r: DeliveryCardRow) => ({ rev: r.rev, status: r.status, content: r.content, checks: this.meta(r).checks.map(c => ({ id: c.id, level: c.level, ok: c.ok, text: c.text })), ...(this.meta(r).decided?.reason && r.status === 'rejected' ? { rejectReason: this.meta(r).decided!.reason } : {}) })
    return { repo, active: active ? pick(active) : null, draft: open ? pick(open) : null, note: '只读。卡要负责人在后台确认才生效；你不能确认、不能回滚。' }
  }

  /**
   * bot 交草稿：关键字段必须附人的原话，原话要能在人说的话（humanText）里逐字找到，字段的值要逐字出现在原话里；
   * 缺了或对不上 = ASK_HUMAN（列出要问人的问题，不入库）。没写核对版本的网址也要问过人（sources.verify）。
   */
  async draftFromBot(bot: string, input: { repo?: unknown; content?: unknown; instructor?: unknown; humanText?: unknown; sources?: unknown; baseRev?: unknown }, personExists: (id: string) => Promise<boolean>, ctx: Ctx): Promise<Record<string, unknown>> {
    if (typeof input.instructor !== 'string' || !(await personExists(input.instructor))) throw err('BAD_INPUT', 'instructor 要写指导你的那个人（母舰里已有的人）')
    if (typeof input.humanText !== 'string' || chars(input.humanText) < 4 || input.humanText.length > 8000) throw err('BAD_INPUT', 'humanText 要原样贴上人说的话（指导你改卡的那几句，≤ 8000 字）')
    const sources = input.sources && typeof input.sources === 'object' && !Array.isArray(input.sources) ? (input.sources as Record<string, unknown>) : {}
    const { content, problems } = checkCardStatic(input.content)
    if (!content) throw cardBad(problems)
    const found = quoteFinder(input.humanText)
    const questions: Array<{ field: string; question: string }> = []
    const flat: Array<[string, string | undefined]> = [
      ['testBranch', content.testBranch],
      ['env', content.env],
      ...(content.deploy.kind === 'flow' ? ([['deploy.pipelineId', content.deploy.pipelineId], ['deploy.sourceUrl', content.deploy.sourceUrl]] as Array<[string, string | undefined]>) : ([['deploy.name', content.deploy.name]] as Array<[string, string | undefined]>)),
      ['verify.url', content.verify?.url],
      ['test.baseUrl', content.test.baseUrl],
      ['test.versionPath', content.test.versionPath],
      ['codeup.repositoryId', content.codeup?.repositoryId],
      ['owner', content.owner],
      ['codeup.projectId', content.codeup?.projectId === undefined ? undefined : String(content.codeup.projectId)]
    ]
    for (const [field, value] of flat) {
      if (value === undefined) continue
      const q = sources[field]
      if (typeof q !== 'string' || !q.trim()) questions.push({ field, question: `${field} = ${value}：人没说过这个值（没有附原话）。请问人这一项应该填什么，不要自己推断。` })
      else if (!found(q)) questions.push({ field, question: `${field} 附的原话在人说的话里找不到（要逐字摘抄，至少 4 个字）。请重新摘抄，或者再问一次人。` })
      else if (!squash(q).includes(squash(value))) questions.push({ field, question: `${field} = ${value}，但人的原话「${q.slice(0, 80)}」里没有这个值：可能理解错了，请和人核对。` })
    }
    if (!content.verify) {
      const q = sources.verify
      if (typeof q !== 'string' || !found(q)) questions.push({ field: 'verify', question: '没写部署后核对版本的网址：请问人要不要核对（要的话网址是什么；不要的话把人说「不用核对」的原话附在 sources.verify）。' })
    }
    if (questions.length) return { error: 'ASK_HUMAN', message: '有字段要先问人，不能猜。草稿没有提交。', questions }
    const kept = Object.fromEntries(Object.entries(sources).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k.slice(0, 60), (v as string).slice(0, 300)]))
    const r = await this.draft({ repo: content.repo, content, baseRev: input.baseRev, author: { kind: 'bot', id: bot }, via: 'mcp', instructor: input.instructor, sources: kept }, ctx)
    return { ...r, note: '草稿已提交，正在做只读校验（约 1～3 分钟）。之后用 delivery_card_get 看结果，告诉人；生效要负责人在后台确认。' }
  }
}

export class CardBadContent extends CollabError {
  readonly problems: CardProblem[]
  constructor(problems: CardProblem[]) {
    super('CARD_BAD_CONTENT', `卡的内容不合格：${problems.map(p => p.text).join('；')}`)
    this.problems = problems
  }
}
const cardBad = (problems: CardProblem[]) => new CardBadContent(problems)
