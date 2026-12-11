import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import type { Collab } from './collab/collab.ts'
import { relayRepos, repoOfManifests } from './collab/relay.ts'
import { CollabError, TERMINAL_STATES } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import type { BotScopeContext } from './memory-scope.ts'
import type { BotRow } from './model.ts'
import type { MothershipStore } from './store/types.ts'

/** 自动推「这个 bot 适用哪些仓库」看多久以内的交接。 */
export const AUTO_REPO_DAYS = 90
const CACHE_MS = 60_000
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/

export interface AutoRepo {
  repo: string
  /** 最近一次交接的时间。 */
  lastAt: string
  /** 现在有没有进行中的交接。 */
  active: boolean
}

export interface BotRepoView {
  /** 从交接 / 工作项历史里自动推出来的（近 90 天）。 */
  auto: AutoRepo[]
  added: string[]
  excluded: string[]
  /** 实际生效：自动 + 手动加 − 手动排除。 */
  effective: string[]
}

/**
 * 每个 bot「适用哪些仓库」：自动推（近 90 天交接对应的仓库，来自接力记录、工作项的文件和来源系统上报）+ 管理员手动加 − 管理员手动排除。
 * 团队记忆按它过滤下发。自动推的结果缓存 1 分钟（要扫所有工作项的交接）；手动改了马上失效。
 */
export class BotRepos {
  /** `change`：{ botId } 某个 bot 的仓库集合手动改过了，团队记忆据此响门铃，让客户端重新同步。 */
  readonly events = new EventEmitter()
  private readonly store: MothershipStore
  private readonly collab: Collab
  private readonly audit: MothershipAudit
  private readonly now: () => Date
  private cache: { at: number; byBot: Map<string, Map<string, AutoRepo>> } | undefined

  constructor(store: MothershipStore, collab: Collab, audit: MothershipAudit, now: () => Date) {
    this.store = store
    this.collab = collab
    this.audit = audit
    this.now = now
  }

  private async scan(): Promise<Map<string, Map<string, AutoRepo>>> {
    const nowMs = this.now().getTime()
    if (this.cache && nowMs - this.cache.at < CACHE_MS) return this.cache.byBot
    const since = new Date(nowMs - AUTO_REPO_DAYS * 86_400_000).toISOString()
    const repoOfItem = new Map<string, string | null>()
    const reports = new Map((await this.store.reports.listItems()).map(i => [i.workItem, i.repo]))
    const byBot = new Map<string, Map<string, AutoRepo>>()
    for (const h of await this.collab.handoffs.list()) {
      if (h.assignee.kind !== 'bot' || h.createdAt < since || h.reqCheck) continue
      const key = `${h.project}/${h.workItem}`
      let repo = h.relay?.repo ?? repoOfItem.get(key)
      if (repo === undefined) {
        repo = repoOfManifests(await this.collab.store.manifestsOf(h.project, h.workItem)) ?? reports.get(h.workItem) ?? null
        repoOfItem.set(key, repo)
      }
      if (!repo || !REPO_RE.test(repo)) continue
      const mine = byBot.get(h.assignee.id) ?? new Map<string, AutoRepo>()
      const at = h.updatedAt > h.createdAt ? h.updatedAt : h.createdAt
      const active = !TERMINAL_STATES.includes(h.state)
      const prev = mine.get(repo)
      mine.set(repo, { repo, lastAt: prev && prev.lastAt > at ? prev.lastAt : at, active: active || !!prev?.active })
      byBot.set(h.assignee.id, mine)
    }
    this.cache = { at: nowMs, byBot }
    return byBot
  }

  /** 让自动推的缓存失效（测试和手动改动用）。 */
  invalidate(): void {
    this.cache = undefined
  }

  async view(botId: string): Promise<BotRepoView> {
    const auto = [...((await this.scan()).get(botId)?.values() ?? [])].sort((a, b) => Number(b.active) - Number(a.active) || b.lastAt.localeCompare(a.lastAt) || a.repo.localeCompare(b.repo))
    const overrides = await this.store.botRepos.list(botId)
    const added = overrides.filter(o => o.mode === 'add').map(o => o.repo)
    const excluded = overrides.filter(o => o.mode === 'exclude').map(o => o.repo)
    const effective = [...new Set([...auto.map(a => a.repo), ...added])].filter(r => !excluded.includes(r)).sort()
    return { auto, added, excluded, effective }
  }

  /** 一个工作项做在哪个仓库：它的文件里第一份带仓库的，没有就看来源系统的上报；不知道 = null。 */
  async repoOfWorkItem(workItem: string): Promise<string | null> {
    try {
      const project = await this.collab.store.findProject(workItem)
      const fromFiles = project ? repoOfManifests(await this.collab.store.manifestsOf(project, workItem)) : undefined
      const repo = fromFiles ?? (await this.store.reports.getItem(workItem))?.repo ?? null
      return repo && REPO_RE.test(repo) ? repo : null
    } catch {
      return null
    }
  }

  /** 这个仓库在接力设置里带的「端」标签。 */
  async tagsOf(repo: string): Promise<readonly string[]> {
    return (await relayRepos(this.collab))[repo]?.tags ?? []
  }

  /** 这个 bot 现在在做的活所在的仓库（有进行中的交接；多个取最近的）；没有 = 纯聊天，没有仓库上下文。 */
  async currentRepo(botId: string): Promise<string | null> {
    const mine = [...((await this.scan()).get(botId)?.values() ?? [])].filter(a => a.active).sort((a, b) => b.lastAt.localeCompare(a.lastAt))
    const repo = mine[0]?.repo
    if (!repo) return null
    return (await this.store.botRepos.list(botId)).some(o => o.mode === 'exclude' && o.repo === repo) ? null : repo
  }

  /** 团队记忆过滤用的上下文：角色、仓库集合、这些仓库的「端」标签。 */
  async context(bot: BotRow): Promise<BotScopeContext & { epoch: string }> {
    const { effective } = await this.view(bot.id)
    const cfg = await relayRepos(this.collab)
    const repoTags = new Map<string, readonly string[]>()
    for (const r of effective) {
      const tags = cfg[r]?.tags
      if (tags?.length) repoTags.set(r, tags)
    }
    const epoch = createHash('sha256').update(JSON.stringify([bot.role, effective, [...repoTags].sort(([a], [b]) => a.localeCompare(b))])).digest('hex').slice(0, 12)
    return { role: bot.role, repos: new Set(effective), repoTags, epoch }
  }

  /** 管理员手动改：mode = add / exclude；null = 去掉这一项（回到自动）。 */
  async set(admin: string, botId: string, repo: unknown, mode: 'add' | 'exclude' | null, ctx: Ctx): Promise<BotRepoView> {
    if (typeof repo !== 'string' || !REPO_RE.test(repo) || repo.includes('..')) throw new CollabError('BAD_INPUT', 'repo 要写仓库名（例如 group/example-app），只含字母、数字、点、下划线、斜杠、连字符')
    if (!(await this.store.bots.get(botId))) throw new CollabError('UNKNOWN_BOT', `没有这个 bot：${botId}`)
    if (mode === null) await this.store.botRepos.remove(botId, repo)
    else await this.store.botRepos.set({ botId, repo, mode, by: admin, at: this.now().toISOString() })
    this.invalidate()
    await this.audit.append('admin.bot.repos', ctx, { admin, bot: botId, repo, mode })
    this.events.emit('change', { botId })
    return this.view(botId)
  }
}
