import { RelayRepoSchema } from './collab/config.ts'
import type { RelayRepoConfig } from './collab/config.ts'
import type { Collab } from './collab/collab.ts'
import { relayRepos } from './collab/relay.ts'
import { CollabError } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import type { MothershipAudit } from './audit.ts'
import type { MothershipStore } from './store/types.ts'

/**
 * 后台「接力设置」：每个仓库的 enabled / 测试分支 / 环境 / 关卡 / 轮数。改动存进数据库（`system_settings`，键 `relay.repos`，只存改过的仓库），
 * 马上生效（接力引擎每次现读），不用改配置文件、不用重启；配置文件里 relay.repos 只是默认值，后台改过的仓库整份覆盖它。每次改动写审计。
 */
const SETTING_KEY = 'relay.repos'
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/
const bad = (message: string) => new CollabError('BAD_INPUT', message)

export interface RelayRepoView extends RelayRepoConfig {
  repo: string
  /** config = 只在配置文件里；admin = 后台改过（覆盖配置文件）。 */
  source: 'config' | 'admin'
}

export class RelaySettings {
  private readonly store: MothershipStore
  private readonly collab: Collab
  private readonly audit: MothershipAudit
  private readonly now: () => Date
  /** 仓库的「端」标签改了（或仓库被恢复默认）：团队记忆据此通知各 bot 重新同步。 */
  onTagsChange: (() => void) | undefined
  private overrides: Record<string, RelayRepoConfig> = {}
  private updatedAt: string | null = null
  private updatedBy: string | null = null

  constructor(store: MothershipStore, collab: Collab, audit: MothershipAudit, now: () => Date) {
    this.store = store
    this.collab = collab
    this.audit = audit
    this.now = now
  }

  /** 启动时调用：读库里的覆盖值（不合法的仓库忽略），并装到协作层的钩子上。 */
  async load(): Promise<void> {
    const row = await this.store.systemSettings.get(SETTING_KEY)
    this.overrides = {}
    if (row?.value && typeof row.value === 'object') {
      for (const [repo, raw] of Object.entries(row.value as Record<string, unknown>)) {
        const parsed = RelayRepoSchema.safeParse(raw)
        if (REPO_RE.test(repo) && parsed.success) this.overrides[repo] = parsed.data
      }
    }
    this.updatedAt = row?.updatedAt ?? null
    this.updatedBy = row?.updatedBy ?? null
    this.collab.relay.settings = async () => ({ ...this.overrides })
  }

  async view(): Promise<{ repos: RelayRepoView[]; timeoutMinutes: number; updatedAt: string | null; updatedBy: string | null }> {
    const all = await relayRepos(this.collab)
    return {
      repos: Object.entries(all).sort(([a], [b]) => a.localeCompare(b)).map(([repo, cfg]) => ({ repo, ...cfg, source: this.overrides[repo] ? ('admin' as const) : ('config' as const) })),
      timeoutMinutes: this.collab.config.relay.timeoutMinutes,
      updatedAt: this.updatedAt,
      updatedBy: this.updatedBy
    }
  }

  /** 一个仓库现在生效的设置；没有设置过 = 默认值（enabled: false），source 是 default。 */
  async get(repo: string): Promise<RelayRepoView | { repo: string; source: 'default' } & RelayRepoConfig> {
    const cfg = (await relayRepos(this.collab))[repo]
    if (cfg) return { repo, ...cfg, source: this.overrides[repo] ? 'admin' : 'config' }
    return { repo, ...RelayRepoSchema.parse({}), source: 'default' }
  }

  /**
   * 改一个仓库的设置：patch 里给了哪项就改哪项（gates、rounds 里也是逐项合并），没有这个仓库就新建（enabled 默认 false）。
   * 整份过一遍 RelayRepoSchema，不合法就整个拒绝。
   */
  async update(admin: string, repo: unknown, patch: unknown, reason: string | undefined, ctx: Ctx): Promise<RelayRepoView> {
    if (typeof repo !== 'string' || !REPO_RE.test(repo) || repo.includes('..')) throw bad('repo 要写仓库名（Codeup 路径，例如 group/example-app），只含字母、数字、点、下划线、斜杠、连字符')
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw bad('settings 要是对象：{ "enabled": true, "testBranch": "dev-test", "env": "test", "gates": { "merge": "human", "deploy": "auto" }, "rounds": { "review": 3, "test": 3 } }')
    const p = patch as Record<string, unknown>
    const known = new Set(['enabled', 'testBranch', 'env', 'gates', 'rounds', 'routedTimeoutSec', 'people', 'reminders', 'unattended', 'mrUrlTemplate', 'commitUrlTemplate', 'tags'])
    for (const k of Object.keys(p)) if (!known.has(k)) throw bad(`不认识的设置项：${k}`)
    // 有生效交付卡的仓库：测试分支 / 环境归卡管，这里不收（改卡去「仓库交付设置」）；算合并基础时也不套卡，免得把卡上的值写进覆盖里
    if ((await this.collab.relay.cards?.())?.[repo] && ('testBranch' in p || 'env' in p)) throw new CollabError('CARD_MANAGED', `仓库 ${repo} 有生效的交付卡：测试分支和测试环境在「仓库交付设置」里改，这里不收`)
    const current: Record<string, unknown> = { ...((await relayRepos(this.collab, { cards: false }))[repo] ?? {}) }
    const merged: Record<string, unknown> = { ...current }
    for (const [k, v] of Object.entries(p)) {
      if ((k === 'gates' || k === 'rounds' || k === 'people' || k === 'reminders' || k === 'unattended') && v && typeof v === 'object' && !Array.isArray(v)) merged[k] = { ...(current[k] as object | undefined), ...(v as object) }
      else if (v === null && (k === 'people' || k === 'reminders' || k === 'unattended' || k === 'mrUrlTemplate' || k === 'commitUrlTemplate' || k === 'tags')) delete merged[k]
      else merged[k] = v
    }
    if (p.rounds && typeof p.rounds === 'object' && (p.rounds as { review?: unknown }).review === null) delete (merged.rounds as Record<string, unknown>).review // review: null = 回到 maxReviewRounds
    if (p.routedTimeoutSec === null) delete merged.routedTimeoutSec // null = 回到全局 timeoutMinutes
    const parsed = RelayRepoSchema.safeParse(merged)
    if (!parsed.success) throw bad(`设置不合法：${parsed.error.issues.map(i => `${i.path.join('.') || '(根)'}：${i.message}`).join('；')}`)
    const before = (await relayRepos(this.collab, { cards: false }))[repo]
    this.overrides = { ...this.overrides, [repo]: parsed.data }
    await this.commit(admin)
    if (JSON.stringify(before?.tags ?? []) !== JSON.stringify(parsed.data.tags ?? [])) this.onTagsChange?.()
    await this.audit.append('admin.relay.update', ctx, { admin, repo, before: before ?? null, after: parsed.data, ...(reason ? { reason } : {}) })
    return { repo, ...parsed.data, source: 'admin' }
  }

  /** 恢复默认：删掉后台改的，回到配置文件里的值（配置文件里也没有这个仓库 = 这个仓库就没有设置了）。 */
  async reset(admin: string, repo: unknown, reason: string | undefined, ctx: Ctx): Promise<void> {
    if (typeof repo !== 'string' || !this.overrides[repo]) throw new CollabError('NOT_FOUND', `后台没有改过仓库 ${String(repo)} 的接力设置`)
    const before = this.overrides[repo]
    const next = { ...this.overrides }
    delete next[repo]
    this.overrides = next
    await this.commit(admin)
    if (before.tags?.length) this.onTagsChange?.()
    await this.audit.append('admin.relay.reset', ctx, { admin, repo, before, ...(reason ? { reason } : {}) })
  }

  private async commit(admin: string): Promise<void> {
    this.updatedAt = this.now().toISOString()
    this.updatedBy = admin
    if (Object.keys(this.overrides).length === 0) await this.store.systemSettings.delete(SETTING_KEY)
    else await this.store.systemSettings.put({ key: SETTING_KEY, value: this.overrides, updatedAt: this.updatedAt, updatedBy: admin })
  }
}
