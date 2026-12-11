/** 团队记忆的适用范围（母舰按 bot 过滤后下发；这里只负责把条件写在字面上，见母舰 docs/reference.zh.md「适用范围 scope」）。 */

export interface MemoryScope {
  repos?: string[]
  tags?: string[]
  roles?: string[]
}

/** 「【适用：仓库 a、b / 端 backend / 角色 dev】」；全队（没有范围）没有前缀。和母舰 scopePrefix 一致。 */
export function scopePrefix(scope: MemoryScope | null | undefined): string {
  if (!scope) return ''
  const parts: string[] = []
  if (scope.repos?.length) parts.push(`仓库 ${scope.repos.join('、')}`)
  if (scope.tags?.length) parts.push(`端 ${scope.tags.join('、')}`)
  if (scope.roles?.length) parts.push(`角色 ${scope.roles.join('、')}`)
  return parts.length ? `【适用：${parts.join(' / ')}】` : ''
}

const PREFIX_RE = /^【适用：[^】\n]*】\n?/

/** 同步进本机的文字：前缀单独一行放在正文前面。 */
export const withScopePrefix = (text: string, scope: MemoryScope | null | undefined): string => {
  const prefix = scopePrefix(scope)
  return prefix ? `${prefix}\n${text}` : text
}

/** 去掉开头的前缀（本机的条目被人或 bot 改了再提议上去时，前缀不是正文的一部分）。 */
export const stripScopePrefix = (text: string): string => text.replace(PREFIX_RE, '')
