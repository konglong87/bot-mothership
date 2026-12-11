import type { DsBotClient } from './dsbot.ts'
import { entryText, journalSize, readJournalSince, sharedJournalPath, topicOf } from './journal.ts'
import type { MothershipClient } from './mothership.ts'
import { stripScopePrefix, withScopePrefix } from './scope.ts'
import { fingerprint } from './store.ts'
import type { BindingState, PluginStore } from './store.ts'
import { HttpFailure, RevokedError } from './types.ts'
import type { DsMemoryEntry, JournalRow, Log, TeamEntry, TeamProposal, TeamProposalResult } from './types.ts'

/**
 * 团队记忆（DS Bot 的 team 范围）双向同步：
 *   母舰 → 本机  收到门铃 `event: memory`（或启动时、定时兜底）：GET /v1/memory/team?after=<游标>，按序号写进本机 DS Bot 的团队记忆
 *                （/v1/team/memory），并记下「母舰 key ↔ 本机条目」。
 *   本机 → 母舰  扫共享 journal 里 scope = team 的新行 → POST /v1/memory/team/proposals。人写的母舰直接生效（applied），bot 写的要人批准（pending）。
 *
 * 防回环（本机 API 写记忆的 actor 是 user，journal 里和人手写的一模一样，所以不能靠 actor 区分）：
 *   ① 往本机 DS Bot 写之前，先在登记簿里登记指纹（操作 + 正文）；扫 journal 时遇到登记过的行就消耗一条登记、跳过，不当成新提议。
 *      登记在写之前、写失败就撤销：崩溃在两步之间也不会漏登记。
 *   ② 对照表里已有同样正文的条目（母舰给的），本机又出现同样的 add 行 → 当作已共享，不再提议。
 *   ③ 母舰 add 时本机已经有同样正文（比如这条本来就是本机提议上去的），只记对照，不重复写。
 *   ④（12-01 补充）本机刚提议的那条记下 proposalId；提议响应里的 key 立刻写进对照表；母舰下发时 entry 带 proposalId / key，对得上就只更新对照，不再写本机。
 *
 * bot 写的提议是「待批准」。被审批人拒绝时母舰不会下发任何条目，所以提议方要自己查：有待决提议时按 proposalId 问母舰
 * （GET /v1/memory/team/proposals?ids=…，checkProposals），查到 rejected 就把本机那条撤掉（add 删掉、replace 改回旧正文、remove 加回去），
 * 同样走防回环登记，再通过 onRejected 让 bot 告诉主人。applied 的不用管（照旧靠门铃 + 拉取）。
 *
 * 适用范围（scope，母舰 docs/reference.zh.md）：母舰已经按这个 bot 过滤后下发（全队的 + 范围命中它的）。本机的团队记忆没有「范围」概念，
 * 所以同步进本机的文字前面带一行「【适用：仓库 … / 端 … / 角色 …】」（全队的不带），本机改了再提议上去时先去掉这一行。
 * 响应里的 scopeEpoch 变了 = 这个 bot 的范围变了（接了新仓库、仓库加了标签……）：从头整份重拉，拉完把本机有、整份里没有的撤掉。
 * 范围改窄时母舰会发一条合成的 remove（和普通 remove 一样处理）；replace 的 key 本机没有就当新增。老母舰没有 scopeEpoch，照旧增量。
 * 同一个 DS Bot 只有一个「团队记忆承载者」（配置里选一个绑定），否则两个绑定会重复写同一份团队记忆。
 */

export interface TeamDeps {
  store: PluginStore
  stateKey: string
  motherBotId: string
  owner: string
  dsHome: string
  ds: DsBotClient
  /** DS Bot 内部 bot id（判断 journal 里 actor 是不是这个绑定的 bot）。 */
  dsBotId: () => Promise<string>
  mothership: MothershipClient
  getToken: () => string
  /** 首次启动时要不要把本机已有的团队记忆历史也提议上去（默认不要：只管之后新增的）。 */
  proposeExisting: boolean
  /** 提议被拒绝、本机已处理后的回调（binding 用它在 bot 和主人的对话里说一声）。 */
  onRejected?: (info: RejectedInfo) => void
  /** 待批准的提议被批准后的回调（人写的、当场生效的不算）。 */
  onApproved?: (info: ApprovedInfo) => void
  log?: Log
}

export interface ApprovedInfo {
  proposalId: string
  op: 'add' | 'replace' | 'remove'
  text: string | undefined
  /** 批准人（母舰告知的）；不知道是 null。 */
  by: string | null
}

export interface RejectedInfo {
  proposalId: string
  op: 'add' | 'replace' | 'remove'
  text: string | undefined
  reason: string | null
  /** removed = 把本机那条删了；restored = 改回旧正文 / 把旧条目加回来；unchanged = 本机找不到对应的条目，没动。 */
  outcome: 'removed' | 'restored' | 'unchanged'
}

const sameTopic = (a: string | null | undefined, b: string | null | undefined) => (a ?? null) === (b ?? null)

const PROPOSALS_KEEP = 200

export class TeamMemorySync {
  private chain: Promise<unknown> = Promise.resolve()
  /** 母舰回 429（每天提议超限）后到这个时刻之前不再提议（拉取不受影响）。 */
  private proposeBlockedUntil = 0
  private readonly log: Log
  private readonly d: TeamDeps

  constructor(d: TeamDeps) {
    this.d = d
    this.log = d.log ?? (() => {})
  }

  /** 拉取和提议排成一队：不会同时改对照表和游标。 */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn)
    this.chain = run.catch(() => {})
    return run
  }

  pull(): Promise<number> {
    return this.serial(() => this.doPull())
  }

  propose(): Promise<number> {
    return this.serial(() => this.doPropose())
  }

  /** 查待决提议的结果（被拒绝的撤掉本机那条）。没有待决提议就什么都不做、不发请求。 */
  checkProposals(): Promise<number> {
    return this.serial(() => this.doCheck())
  }

  /**
   * 定时检查用这个（带退避）：有提议在 5 分钟内提交的就按 proposalCheckMs 的节奏查；提议都比 5 分钟老（可能要等人批好几天）就降到每 5 分钟一次。
   * 每次团队记忆拉取之后的检查走 checkProposals，不受退避限制。
   */
  checkProposalsBackedOff(now: number = Date.now()): Promise<number> {
    return this.serial(async () => {
      const recs = Object.values(this.d.store.loadState(this.d.stateKey).teamProposals).filter(r => r.status !== 'applied')
      if (recs.length === 0) return 0
      const youngest = Math.max(...recs.map(r => Date.parse(r.at) || 0))
      if (now - youngest > 300_000 && now - this.lastBackedOffCheck < 300_000) return 0
      this.lastBackedOffCheck = now
      return this.doCheck()
    })
  }
  private lastBackedOffCheck = 0

  /** 先拉再提议，最后查待决提议。 */
  sync(): Promise<void> {
    return this.serial(async () => {
      await this.doPull()
      await this.doPropose()
      await this.doCheck()
    })
  }

  // ---------------------------------------------------------------- 母舰 → 本机

  private async doPull(): Promise<number> {
    const { store, stateKey, mothership, ds } = this.d
    const state = store.loadState(stateKey)
    let applied = 0
    let resync = false
    let checked = false
    let epoch: string | undefined
    const seen = new Set<string>() // 整份重拉时母舰给到的 key
    try {
      for (;;) {
        const page = await mothership.teamPull(this.d.getToken(), state.teamSeq, 200)
        if (!checked) {
          checked = true
          epoch = page.scopeEpoch
          // 范围变了（或者这是第一次见到 scopeEpoch、本机却已经按老母舰的「全部」同步过）：从头整份重拉
          if (epoch !== undefined && epoch !== state.teamEpoch && (state.teamEpoch !== undefined || state.teamSeq > 0)) {
            resync = true
            state.teamSeq = 0
            store.saveState(stateKey, state)
            this.log({ ev: 'memory.team.resync', from: state.teamEpoch ?? null, to: epoch })
            continue
          }
        }
        const entries = [...page.entries].sort((a, b) => a.seq - b.seq)
        if (entries.length === 0) {
          state.teamSeq = Math.max(state.teamSeq, page.next ?? 0)
          break
        }
        const local = await ds.teamMemory()
        for (const e of entries) {
          try {
            if (await this.apply(state, local, e)) applied += 1
          } catch (error) {
            if (error instanceof HttpFailure && error.permanent) this.log({ ev: 'memory.team.skip', seq: e.seq, key: e.key, op: e.op, error: error.message }) // 这条写不进本机（例如超长），跳过，别卡住后面的
            else throw error
          }
          if (e.op === 'remove') seen.delete(e.key)
          else seen.add(e.key)
          state.teamSeq = e.seq
        }
        state.teamSeq = Math.max(state.teamSeq, page.next ?? 0)
        store.saveState(stateKey, state)
        if (entries.length < 200) break
      }
      if (resync) {
        // 整份里没有的 = 现在不适用了：本机撤掉（和母舰发 remove 一样处理）
        const local = await ds.teamMemory()
        for (const key of Object.keys(state.teamMap)) {
          if (seen.has(key)) continue
          if (await this.apply(state, local, { seq: state.teamSeq, op: 'remove', key })) applied += 1
        }
      }
      if (epoch !== undefined) state.teamEpoch = epoch
    } finally {
      store.saveState(stateKey, state)
    }
    if (applied > 0) this.log({ ev: 'memory.team.pull', applied, seq: state.teamSeq })
    return applied
  }

  private findLocal(local: DsMemoryEntry[], text: string, topic: string | null | undefined): DsMemoryEntry | undefined {
    const hits = local.filter(x => x.text === text)
    return hits.find(x => sameTopic(x.topic, topic)) ?? hits[0]
  }

  /** 往本机团队记忆写一次：写之前登记防回环指纹，失败就撤销。 */
  private async writeLocal<T>(op: 'add' | 'replace' | 'remove', text: string, write: () => Promise<T>): Promise<T> {
    const fp = fingerprint('team', op, text)
    this.d.store.echoAdd(this.d.stateKey, fp)
    try {
      return await write()
    } catch (error) {
      this.d.store.echoUndo(this.d.stateKey, fp)
      throw error
    }
  }

  /** 应用母舰的一条记录。返回有没有真的写本机。 */
  private async apply(state: BindingState, local: DsMemoryEntry[], e: TeamEntry): Promise<boolean> {
    const { ds } = this.d
    const text = e.op === 'remove' ? (e.text ?? '') : withScopePrefix(e.text ?? '', e.scope) // 条件写在字面上：本机文字前面带「【适用：…】」
    const topic = e.topic ?? null
    const refresh = async () => {
      local.splice(0, local.length, ...(await ds.teamMemory()))
    }
    // 这条是不是我们自己提议的：proposalId 对得上就从「待下发」里划掉
    const rec = e.proposalId ? state.teamProposals[e.proposalId] : undefined
    if (e.proposalId) delete state.teamProposals[e.proposalId]
    if (rec && rec.status !== 'applied') this.d.onApproved?.({ proposalId: e.proposalId!, op: rec.op as ApprovedInfo['op'], text: rec.text, by: e.approvedBy ?? null }) // 拉取比「查提议结果」先到：待批准的条目被下发 = 批准了
    if (e.op === 'add' || e.op === 'replace') {
      if (!e.text) return false
      const known = state.teamMap[e.key]
      if (e.op === 'add' && known?.text === text) return false // 已经对照过（提议响应里的 key 立刻对上了，或者母舰重复下发）
      if (rec && rec.text !== undefined) {
        const mine = this.findLocal(local, rec.text, rec.topic) // 本机提议的版本（提议之后可能又被改过，所以按提议时的正文找）
        if (mine) {
          state.teamMap[e.key] = { topic, text: mine.text, localId: mine.id } // 本机已经有这条：只更新对照，不再写一遍
          return false
        }
      }
      const hit = this.findLocal(local, text, topic)
      if (hit) {
        state.teamMap[e.key] = { topic, text, localId: hit.id } // 本机已经是这个正文：只记对照
        return false
      }
      const old = e.op === 'replace' ? state.teamMap[e.key] : undefined
      const oldHit = old ? this.findLocal(local, old.text, old.topic) : undefined
      if (oldHit && sameTopic(old!.topic, topic)) {
        await this.writeLocal('replace', text, () => ds.teamMemoryEdit(oldHit.id, text))
        await refresh() // 改了正文条目 id 就变了
        state.teamMap[e.key] = { topic, text, ...(this.findLocal(local, text, topic) ? { localId: this.findLocal(local, text, topic)!.id } : {}) }
        return true
      }
      if (oldHit) {
        await this.writeLocal('remove', oldHit.text, () => ds.teamMemoryDelete(oldHit.id)) // 主题变了：删旧的，下面加新的
        await refresh()
      }
      const created = await this.writeLocal('add', text, () => ds.teamMemoryAdd(text, topic))
      state.teamMap[e.key] = { topic, text, ...(created ? { localId: created.id } : {}) }
      local.push(created ?? { id: '', scope: 'team', topic, text })
      return true
    }
    // remove
    const old = state.teamMap[e.key]
    const target = old ? this.findLocal(local, old.text, old.topic) : e.text ? this.findLocal(local, e.text, topic) : undefined
    delete state.teamMap[e.key]
    if (!target) return false
    await this.writeLocal('remove', target.text, () => ds.teamMemoryDelete(target.id))
    local.splice(local.indexOf(target), 1)
    return true
  }

  // ---------------------------------------------------------------- 提议的结果（被拒绝的撤掉本机那条）

  private async doCheck(): Promise<number> {
    const { store, stateKey, mothership } = this.d
    const state = store.loadState(stateKey)
    const ids = Object.entries(state.teamProposals).filter(([, r]) => r.status !== 'applied').map(([id]) => id).slice(0, 50)
    if (ids.length === 0) return 0
    const { proposals } = await mothership.teamProposalStatus(this.d.getToken(), ids)
    const byId = new Map(proposals.map(p => [p.proposalId, p]))
    let undone = 0
    try {
      for (const id of ids) {
        const rec = state.teamProposals[id]!
        const got = byId.get(id)
        if (!got) {
          delete state.teamProposals[id] // 母舰不认识这条提议（库被重置之类）：不用再查
          this.log({ ev: 'memory.team.proposal-unknown', proposalId: id })
        } else if (got.status === 'applied') {
          if (rec.status !== 'applied') this.d.onApproved?.({ proposalId: id, op: rec.op as ApprovedInfo['op'], text: rec.text, by: got.decidedBy })
          rec.status = 'applied' // 条目由门铃 + 拉取下发，拉到时按 proposalId 对上
        } else if (got.status === 'rejected') {
          const outcome = await this.undoRejected(state, rec)
          delete state.teamProposals[id]
          state.rejected.push({ at: new Date().toISOString(), localRef: id, reason: got.reason ?? '' })
          state.rejected = state.rejected.slice(-20)
          undone += 1
          this.log({ ev: 'memory.team.proposal-rejected', proposalId: id, op: rec.op, outcome, ...(got.reason ? { reason: got.reason } : {}) })
          this.d.onRejected?.({ proposalId: id, op: rec.op as RejectedInfo['op'], text: rec.text, reason: got.reason, outcome })
        }
      }
    } finally {
      store.saveState(stateKey, state)
    }
    return undone
  }

  /** 把一条被拒绝的提议在本机撤掉。找不到对应的本机条目（人已经改了或删了）就不动。 */
  private async undoRejected(state: BindingState, rec: BindingState['teamProposals'][string]): Promise<RejectedInfo['outcome']> {
    const { ds } = this.d
    const local = await ds.teamMemory()
    const old = rec.key ? state.teamMap[rec.key] : undefined // 母舰那边现在认的旧版本（add 没有）
    if (rec.op === 'add') {
      const mine = rec.text !== undefined ? this.findLocal(local, rec.text, rec.topic) : undefined
      if (!mine) return 'unchanged'
      await this.writeLocal('remove', mine.text, () => ds.teamMemoryDelete(mine.id))
      return 'removed'
    }
    if (rec.op === 'replace') {
      const mine = rec.text !== undefined ? this.findLocal(local, rec.text, rec.topic) : undefined
      if (!mine || !old) return 'unchanged'
      await this.writeLocal('replace', old.text, () => ds.teamMemoryEdit(mine.id, old.text))
      const fresh = this.findLocal(await ds.teamMemory(), old.text, old.topic)
      state.teamMap[rec.key!] = { topic: old.topic, text: old.text, ...(fresh ? { localId: fresh.id } : {}) }
      return 'restored'
    }
    // remove：bot 在本机删了一条共享的，母舰不同意 → 把旧条目加回来
    if (!old || this.findLocal(local, old.text, old.topic)) return 'unchanged'
    const created = await this.writeLocal('add', old.text, () => ds.teamMemoryAdd(old.text, old.topic))
    state.teamMap[rec.key!] = { topic: old.topic, text: old.text, ...(created ? { localId: created.id } : {}) }
    return 'restored'
  }

  // ---------------------------------------------------------------- 本机 → 母舰

  private keyByText(state: BindingState, text: string): string | undefined {
    return Object.entries(state.teamMap).find(([, m]) => m.text === text)?.[0]
  }

  private async toProposal(state: BindingState, row: JournalRow, dsBotId: string): Promise<TeamProposal | undefined> {
    const after = entryText(row.after)
    const before = entryText(row.before)
    const topic = topicOf(row.file)
    const source: TeamProposal['source'] = row.actor === 'user' ? { kind: 'person', id: this.d.owner } : { kind: 'bot', id: row.actor === dsBotId ? this.d.motherBotId : `local:${row.actorName ?? row.actor ?? 'unknown'}` }
    const base = { space: 'team' as const, source, localRef: row.id }
    if (row.op === 'add') {
      if (!after || this.keyByText(state, after)) return undefined // ②已经是共享的内容
      return { ...base, op: 'add', ...(topic ? { topic } : {}), text: stripScopePrefix(after) }
    }
    if (row.op === 'replace') {
      if (!after || this.keyByText(state, after)) return undefined
      const key = this.keyByText(state, before)
      const sent = stripScopePrefix(after) // 前缀是同步时加的，不是正文的一部分
      return key ? { ...base, op: 'replace', key, ...(topic ? { topic } : {}), text: sent } : { ...base, op: 'add', ...(topic ? { topic } : {}), text: sent } // 旧条目不是共享的：当新增
    }
    if (row.op === 'remove') {
      const key = this.keyByText(state, before)
      return key ? { ...base, op: 'remove', key } : undefined // 母舰从没有过这条：不用提议
    }
    return undefined // move、archive 等：不提议
  }

  /** 记下提议的结果：rejected 记原因；其余记 proposalId，生效的立刻按响应里的 key 更新对照表。 */
  private recordProposal(state: BindingState, p: TeamProposal, r: TeamProposalResult, rowId: string, localText: string | undefined): void {
    if (r.status === 'rejected') {
      state.rejected.push({ at: new Date().toISOString(), localRef: rowId, reason: r.reason ?? '' })
      state.rejected = state.rejected.slice(-20)
      return
    }
    const key = r.key ?? p.key ?? null
    state.teamProposals[r.proposalId] = { op: p.op, ...(localText !== undefined ? { text: localText } : {}), topic: p.topic ?? null, key, at: new Date().toISOString(), status: r.status === 'applied' ? 'applied' : 'pending' }
    for (const id of Object.keys(state.teamProposals).slice(0, -PROPOSALS_KEEP)) delete state.teamProposals[id]
    if (r.status !== 'applied' || !key) return
    if (p.op === 'remove') delete state.teamMap[key]
    else if (localText !== undefined) state.teamMap[key] = { topic: p.topic ?? null, text: localText, ...(state.teamMap[key]?.localId ? { localId: state.teamMap[key]!.localId! } : {}) }
  }

  private async doPropose(): Promise<number> {
    if (Date.now() < this.proposeBlockedUntil) return 0
    const { store, stateKey, mothership } = this.d
    const state = store.loadState(stateKey)
    const path = sharedJournalPath(this.d.dsHome)
    if (state.teamCursor === undefined) {
      state.teamCursor = this.d.proposeExisting ? 0 : journalSize(path) // 首次：默认只管之后新增的
      store.saveState(stateKey, state)
    }
    const dsBotId = await this.d.dsBotId()
    const echoes = store.echoLoad(stateKey)
    let proposed = 0
    for (;;) {
      const from = state.teamCursor
      const chunk = readJournalSince(path, from)
      const consumed: string[] = []
      for (const row of chunk.rows) {
        if (row.scope !== 'team') continue
        const fp = fingerprint('team', row.op, entryText(row.op === 'remove' ? row.before : row.after))
        const left = echoes.get(fp) ?? 0
        if (left > 0) {
          echoes.set(fp, left - 1)
          consumed.push(fp)
          this.log({ ev: 'memory.team.echo-skipped', row: row.id, op: row.op })
          continue
        }
        const proposal = await this.toProposal(state, row, dsBotId)
        if (!proposal) continue
        try {
          const r = await mothership.teamPropose(this.d.getToken(), proposal, `team-${this.d.motherBotId}-${row.id}`)
          proposed += 1
          this.log({ ev: 'memory.team.proposal', row: row.id, op: proposal.op, status: r.status, ...(r.key ? { key: r.key } : {}), ...(r.duplicate ? { duplicate: true } : {}), ...(r.reason ? { reason: r.reason } : {}) })
          const localText = row.op === 'remove' ? undefined : entryText(row.after) // 本机那条的原文（可能带前缀）：对照表、找本机条目都按它
          this.recordProposal(state, proposal, r, row.id, localText)
          // bot 写的被规则当场拒绝（超长、像密钥…）：本机那条留着会和母舰不一致，和被人拒绝一样撤掉并通知
          if (r.status === 'rejected' && proposal.source.kind === 'bot') {
            const rec = { op: proposal.op, ...(localText !== undefined ? { text: localText } : {}), topic: proposal.topic ?? null, key: proposal.key ?? null, at: new Date().toISOString() }
            const outcome = await this.undoRejected(state, rec)
            this.log({ ev: 'memory.team.proposal-rejected', proposalId: r.proposalId, op: proposal.op, outcome, ...(r.reason ? { reason: r.reason } : {}) })
            this.d.onRejected?.({ proposalId: r.proposalId, op: proposal.op, text: proposal.text, reason: r.reason ?? null, outcome })
          }
        } catch (error) {
          if (error instanceof RevokedError) throw error
          if (error instanceof HttpFailure && error.status === 429) {
            // 超限（每天提议数上限）或被限速：退避，不重试；游标不动，等窗口过去再从这个块重来（拉取不受影响）
            this.proposeBlockedUntil = Date.now() + (error.retryAfterMs ?? 60_000)
            this.log({ ev: 'memory.team.proposal-rate-limited', waitMs: this.proposeBlockedUntil - Date.now() })
            store.echoConsume(stateKey, consumed)
            store.saveState(stateKey, state)
            return proposed
          }
          if (error instanceof HttpFailure && error.permanent) {
            this.log({ ev: 'memory.team.proposal-failed', row: row.id, error: error.message })
            state.rejected.push({ at: new Date().toISOString(), localRef: row.id, reason: error.message })
            state.rejected = state.rejected.slice(-20)
            continue
          }
          throw error // 网络或 5xx：游标不动，下次从这个块重来（同一个 Idempotency-Key，母舰不会重复收）
        }
      }
      state.teamCursor = chunk.next
      store.saveState(stateKey, state)
      store.echoConsume(stateKey, consumed)
      if (chunk.next === from || chunk.next >= chunk.size) break
    }
    return proposed
  }
}
