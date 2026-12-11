import type { RepoCatalog } from './collab/tasks.ts'

/**
 * 挑仓库：用接力设置里给仓库加的「端」标签（backend / web / app ……）挑。
 * 不给标签（空数组）= 所有开了接力的仓库；给了标签 = 开了接力、并且带其中任一标签的仓库。
 */
export function reposFromRelayTags(settings: { view(): Promise<{ repos: ReadonlyArray<{ repo: string; enabled: boolean; tags?: readonly string[] }> }> }): RepoCatalog {
  return {
    reposForTags: async tags => {
      const want = new Set(tags.map(t => t.toLowerCase()))
      return (await settings.view()).repos.filter(r => r.enabled && (want.size === 0 || (r.tags ?? []).some(t => want.has(t.toLowerCase())))).map(r => r.repo)
    }
  }
}
