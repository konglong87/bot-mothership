import { execFileSync } from 'node:child_process'

/**
 * 团队记忆的适用范围（母舰 docs/reference.zh.md「适用范围 scope」）。母舰已经按这个 bot 过滤后下发（全队的 + 范围命中它的），
 * 这里只做两件事：把条件写在字面上（同步进本机的文字前面带一行「【适用：…】」），和 SessionStart 时按「当前所在仓库」再收窄目录。
 */

export interface MemoryScope {
  repos?: string[]
  tags?: string[]
  roles?: string[]
}

/** 收一个 scope：只认 repos / tags / roles 三个字符串数组，空的去掉；全空 = undefined（全队）。不合法的项原样丢掉（母舰才是裁判）。 */
export function normalizeScope(raw: unknown): MemoryScope | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>
  const list = (v: unknown): string[] | undefined => {
    if (!Array.isArray(v)) return undefined
    const out = [...new Set(v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map(x => x.trim()))]
    return out.length ? out : undefined
  }
  const repos = list(o.repos)
  const tags = list(o.tags)
  const roles = list(o.roles)
  if (!repos && !tags && !roles) return undefined
  return { ...(repos ? { repos } : {}), ...(tags ? { tags } : {}), ...(roles ? { roles } : {}) }
}

/** 「【适用：仓库 a、b / 端 backend / 角色 dev】」；全队没有。和母舰 scopePrefix 一致。 */
export function scopePrefix(scope: MemoryScope | undefined): string {
  if (!scope) return ''
  const parts: string[] = []
  if (scope.repos?.length) parts.push(`仓库 ${scope.repos.join('、')}`)
  if (scope.tags?.length) parts.push(`端 ${scope.tags.join('、')}`)
  if (scope.roles?.length) parts.push(`角色 ${scope.roles.join('、')}`)
  return parts.length ? `【适用：${parts.join(' / ')}】` : ''
}

const PREFIX_RE = /^【适用：[^】\n]*】\n?/
export const withScopePrefix = (text: string, scope: MemoryScope | undefined): string => {
  const p = scopePrefix(scope)
  return p ? `${p}\n${text}` : text
}
export const stripScopePrefix = (text: string): string => text.replace(PREFIX_RE, '')

/**
 * 这条记忆在「当前所在仓库」里要不要列在目录里。母舰已经判断过它对这个 bot 适用，这里只在能确定「不是这个仓库的」时才藏：
 *  - 全队的、只限角色的、带「端」标签的（客户端不知道哪个仓库带哪个标签）：一律列；
 *  - 限了仓库的：当前仓库在里面才列；认不出当前仓库（不在 git 仓库里、没有 origin）就不列。
 */
export function listedIn(scope: MemoryScope | undefined, repo: string | null | undefined): boolean {
  if (!scope?.repos?.length) return true
  if (scope.tags?.length) return true // 仓库或标签任一命中就算，标签这边客户端判断不了
  return !!repo && scope.repos.includes(repo)
}

/** `git@host:group/repo.git`、`https://host/group/repo`、`ssh://git@host:22/group/repo.git` → `group/repo`。认不出返回 null。 */
export function repoFromRemote(url: string): string | null {
  const u = url.trim()
  if (!u) return null
  let path: string
  const scp = /^[^/@\s]+@[^/:\s]+:(.+)$/.exec(u)
  if (scp) path = scp[1]!
  else {
    try {
      path = new URL(u).pathname
    } catch {
      return null
    }
  }
  path = path.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/, '')
  return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(path) && !path.includes('..') ? path : null
}

/** 当前目录所在 git 仓库的 origin 对应的仓库名；任何失败都是 null（不能影响 hook）。 */
export function currentRepo(cwd: string = process.cwd()): string | null {
  try {
    const url = execFileSync('git', ['-C', cwd, 'remote', 'get-url', 'origin'], { encoding: 'utf8', timeout: 500, stdio: ['ignore', 'pipe', 'ignore'] })
    return repoFromRemote(url)
  } catch {
    return null
  }
}
