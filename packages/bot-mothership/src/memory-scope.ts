/**
 * 团队记忆的适用范围（scope）。没有 scope（或三项都空）= 全队。
 *  - repos：仓库名（接力设置里的仓库，如 group/example-app）；tags：「端」标签（仓库在接力设置里带的标签，如 backend / web / app / client）；roles：角色 key。
 *  - 匹配：repos 和 tags 合起来算「仓库维度」（命中任何一个仓库、或命中带任一标签的仓库，就算这一维命中）；
 *    仓库维度和角色维度之间取「并且」，同一类里取「或者」；没填的那一维不限制。
 */

export interface MemoryScope {
  repos?: string[]
  tags?: string[]
  roles?: string[]
}

export const MAX_SCOPE_ITEMS = 10
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/
const TAG_RE = /^[a-z0-9][a-z0-9_-]{0,19}$/
const ROLE_RE = /^[A-Za-z0-9_-]{1,64}$/

export class ScopeError extends Error {}

const list = (raw: unknown, name: string, re: RegExp): string[] | undefined => {
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) throw new ScopeError(`scope.${name} 要是数组`)
  const out = [...new Set(raw.map(v => (typeof v === 'string' ? v.trim() : v)))]
  if (out.length > MAX_SCOPE_ITEMS) throw new ScopeError(`scope.${name} 最多 ${MAX_SCOPE_ITEMS} 项`)
  for (const v of out) {
    if (typeof v !== 'string' || !re.test(v) || v.includes('..')) throw new ScopeError(`scope.${name} 里有不合规的值：${typeof v === 'string' ? v.slice(0, 40) : String(v)}`)
  }
  return out.length ? (out as string[]).sort() : undefined
}

/** 整理一个 scope：去重、排序、去掉空的项；全空返回 null（= 全队）。不合法抛 ScopeError。 */
export function parseScope(raw: unknown): MemoryScope | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new ScopeError('scope 要是对象：{ repos?, tags?, roles? }')
  const o = raw as Record<string, unknown>
  for (const k of Object.keys(o)) if (k !== 'repos' && k !== 'tags' && k !== 'roles') throw new ScopeError(`scope 里不认识的项：${k}`)
  const repos = list(o.repos, 'repos', REPO_RE)
  const tags = list(o.tags, 'tags', TAG_RE)
  const roles = list(o.roles, 'roles', ROLE_RE)
  if (!repos && !tags && !roles) return null
  return { ...(repos ? { repos } : {}), ...(tags ? { tags } : {}), ...(roles ? { roles } : {}) }
}

/** 数据库里存的 JSON → scope（读不出来就当全队，不让一条坏数据拦住整个下发）。 */
export function scopeFromJson(json: string | null | undefined): MemoryScope | null {
  if (!json) return null
  try {
    return parseScope(JSON.parse(json))
  } catch {
    return null
  }
}

export const scopeToJson = (scope: MemoryScope | null | undefined): string | null => (scope ? JSON.stringify(scope) : null)

/** 一个 bot 现在的「上下文」：它的角色、它适用的仓库、这些仓库带的标签。 */
export interface BotScopeContext {
  role: string
  repos: ReadonlySet<string>
  /** 仓库 → 它的「端」标签（接力设置里配的）。 */
  repoTags: ReadonlyMap<string, readonly string[]>
}

export const isGlobal = (scope: MemoryScope | null | undefined): boolean => !scope

/** 这条记忆（scope）适用于这个 bot 吗？ */
export function scopeMatches(scope: MemoryScope | null | undefined, ctx: BotScopeContext): boolean {
  if (!scope) return true
  const repoDim = scope.repos || scope.tags
  if (repoDim) {
    const byRepo = (scope.repos ?? []).some(r => ctx.repos.has(r))
    const byTag = (scope.tags ?? []).some(t => [...ctx.repos].some(r => ctx.repoTags.get(r)?.includes(t)))
    if (!byRepo && !byTag) return false
  }
  if (scope.roles && !scope.roles.includes(ctx.role)) return false
  return true
}

/** 给人看的一句话：「全队」「仓库 a、b」「端 backend」「角色 开发」，几项之间用「 · 」。roleLabel 把角色 key 换成显示名。 */
export function scopeLabel(scope: MemoryScope | null | undefined, roleLabel: (key: string) => string = k => k): string {
  if (!scope) return '全队'
  const parts: string[] = []
  if (scope.repos) parts.push(`仓库 ${scope.repos.join('、')}`)
  if (scope.tags) parts.push(`端 ${scope.tags.join('、')}`)
  if (scope.roles) parts.push(`角色 ${scope.roles.map(roleLabel).join('、')}`)
  return parts.join(' · ')
}

/** 同步进本机的条目文字前面带的一行条件：「【适用：仓库 a / 端 backend / 角色 dev】」；全队没有。 */
export function scopePrefix(scope: MemoryScope | null | undefined, roleLabel: (key: string) => string = k => k): string {
  if (!scope) return ''
  return `【适用：${scopeLabel(scope, roleLabel).replaceAll(' · ', ' / ')}】`
}
