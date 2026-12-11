import { CollabError } from './collab/types.ts'
import { LEGACY_ROLES } from './model.ts'
import type { BotRow } from './model.ts'
import type { Registry } from './registry.ts'
import type { BotSettingsService } from './settings.ts'

export interface DirectoryEntry {
  id: string
  /** 没填显示名就用 id。 */
  displayName: string
  /** 头像：https 链接或 data:image；没设 = null。 */
  avatar: string | null
  owner: string
  /** 主人的显示名（没设过 = 等于编号）。 */
  ownerName: string
  /** 角色清单里的 key 和显示名。 */
  role: { key: string; label: string }
  trust: BotRow['trust']
  /** 客户端类型：ds-bot | claude-code | codex | other。 */
  clientKind: BotRow['clientKind']
  description: string
  online: boolean
  lastSeenAt: string | null
}

export interface DirectoryFilter {
  role?: string | undefined
  owner?: string | undefined
  /** 在 id、显示名、说明、主人里找（不分大小写）。 */
  q?: string | undefined
}

const MAX_RESULTS = 200
const MAX_NAME = 100
/** 按名字找人最多给几个候选。 */
const MAX_CANDIDATES = 10

/** 按名字找人的结果：match 只在「唯一、不会认错」时给；否则让 bot 带着 candidates 去问人，不要猜。 */
export interface DirectoryFindResult {
  /** match = 找到唯一的一个；ambiguous = 有重名 / 都不精确，要问人；none = 没找到。 */
  status: 'match' | 'ambiguous' | 'none'
  match?: DirectoryEntry
  /** 排好序的候选：精确的在前，同分在线的在前，再按显示名。最多 10 个。 */
  candidates: DirectoryEntry[]
  /** 给 bot 看的下一步提示。 */
  message: string
}

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, '')

/** 一个名字和一个字段的匹配分：精确 > 前缀 > 包含；没命中 0。字段权重：显示名 / 编号 > 主人 > 角色。 */
function fieldScore(query: string, value: string, weight: { exact: number; prefix: number; sub: number }): { score: number; exact: boolean } {
  const v = norm(value)
  if (v === '') return { score: 0, exact: false }
  if (v === query) return { score: weight.exact, exact: true }
  if (v.startsWith(query)) return { score: weight.prefix, exact: false }
  if (v.includes(query)) return { score: weight.sub, exact: false }
  return { score: 0, exact: false }
}
const NAME_W = { exact: 100, prefix: 60, sub: 50 }
const OWNER_W = { exact: 90, prefix: 55, sub: 45 }
const ROLE_W = { exact: 70, prefix: 40, sub: 30 }

/**
 * 名录：谁在、是谁的、干什么的、在不在线。
 * 看不到已吊销和令牌已过期的（它们收不到消息，列出来只会误导）。
 * external（接入方自己的客户端）第一版只看到自己和 hosted bot：内部成员的 bot 和主人名字不对外。
 */
export class Directory {
  private readonly registry: Registry
  private readonly settings: BotSettingsService | undefined

  constructor(registry: Registry, settings?: BotSettingsService) {
    this.registry = registry
    this.settings = settings
  }

  async list(requester: BotRow, filter: DirectoryFilter = {}): Promise<{ bots: DirectoryEntry[] }> {
    if (filter.role !== undefined && !(await this.registry.roles.has(filter.role))) throw new CollabError('BAD_INPUT', `role 应为角色清单里的 key：${(await this.registry.roles.list()).map(r => r.key).join(' | ')}`)
    if (filter.owner !== undefined && (filter.owner.length === 0 || filter.owner.length > 64)) throw new CollabError('BAD_INPUT', 'owner 要是 1～64 个字符')
    if (filter.q !== undefined && filter.q.length > 100) throw new CollabError('BAD_INPUT', 'q 最多 100 个字符')
    const q = filter.q?.trim().toLowerCase()
    const visible = (await this.registry.listUsable()).filter(b => requester.trust !== 'external' || b.id === requester.id || b.trust === 'hosted')
    const labels = new Map((await this.registry.roles.list()).map(r => [r.key, r.label]))
    const names = await this.registry.ownerNames()
    const bots: DirectoryEntry[] = []
    for (const b of visible) {
      // 收发设置（18.2）：隐藏的只有主人名下的 bot 和自己看得到；「仅同角色」的只有同角色和主人名下的看得到；隐身的显示离线
      const mine = b.id === requester.id || b.owner === requester.owner
      const theirs = this.settings ? await this.settings.get(b.id) : undefined
      if (theirs && !mine && (theirs.directory === 'hidden' || (theirs.directory === 'role' && b.role !== requester.role))) continue
      const invisible = !!theirs && !mine && theirs.presence === 'invisible'
      if (filter.role && b.role !== filter.role) continue
      if (filter.owner && b.owner !== filter.owner) continue
      if (q && ![b.id, b.displayName ?? '', b.description ?? '', b.owner, names.get(b.owner) ?? ''].some(v => v.toLowerCase().includes(q))) continue
      bots.push({ id: b.id, displayName: b.displayName ?? b.id, avatar: b.avatar, owner: b.owner, ownerName: names.get(b.owner) ?? b.owner, role: { key: b.role, label: labels.get(b.role) ?? LEGACY_ROLES[b.role] ?? b.role }, trust: b.trust, clientKind: b.clientKind, description: b.description ?? '', online: invisible ? false : await this.registry.isOnline(b), lastSeenAt: invisible ? null : b.lastSeenAt })
      if (bots.length >= MAX_RESULTS) break
    }
    return { bots }
  }

  /**
   * 按名字找人（「做完了 @李四 测一下」）：在显示名、编号、主人名、角色名里模糊匹配。
   * 可见范围和 list 一样（external 只看到自己和 hosted bot；隐藏的看不到），并且不把发起人自己算进去（不能交给自己）。
   * 精确命中的只有一个 → match；没有精确的、但总共只有一个候选 → match；其余（重名、都是模糊的）→ ambiguous，不猜；没有 → none。
   */
  async find(requester: BotRow, name: string): Promise<DirectoryFindResult> {
    const query = norm(name.trim().replace(/^@+/, ''))
    if (query === '' || name.length > MAX_NAME) throw new CollabError('BAD_INPUT', `name 要是 1～${MAX_NAME} 个字符（显示名、主人名或角色名）`)
    const scored: Array<{ entry: DirectoryEntry; score: number; exact: boolean }> = []
    for (const entry of (await this.list(requester)).bots) {
      if (entry.id === requester.id) continue
      const hits = [fieldScore(query, entry.displayName, NAME_W), fieldScore(query, entry.id, NAME_W), fieldScore(query, entry.ownerName, OWNER_W), fieldScore(query, entry.owner, OWNER_W), fieldScore(query, entry.role.label, ROLE_W), fieldScore(query, entry.role.key, ROLE_W)]
      const score = Math.max(...hits.map(h => h.score))
      if (score > 0) scored.push({ entry, score, exact: hits.some(h => h.exact) })
    }
    scored.sort((a, b) => b.score - a.score || Number(b.entry.online) - Number(a.entry.online) || a.entry.displayName.localeCompare(b.entry.displayName) || a.entry.id.localeCompare(b.entry.id))
    const candidates = scored.slice(0, MAX_CANDIDATES).map(s => s.entry)
    if (scored.length === 0) return { status: 'none', candidates: [], message: `没找到叫「${name.trim()}」的 bot（只看显示名、主人名、角色名；external 只能看见自己和 hosted bot）。请问用户是哪一位，或换个名字再试；不要猜。` }
    const exact = scored.filter(s => s.exact)
    const pick = exact.length === 1 ? exact[0] : exact.length === 0 && scored.length === 1 ? scored[0] : undefined
    if (pick) return { status: 'match', match: pick.entry, candidates, message: `找到了：${pick.entry.displayName}（${pick.entry.id}，主人 ${pick.entry.ownerName}，${pick.entry.role.label}，${pick.entry.online ? '在线' : '离线'}）。` }
    const list = candidates.map(c => `${c.displayName}（${c.id}，主人 ${c.ownerName}，${c.role.label}）`).join('；')
    return { status: 'ambiguous', candidates, message: `有 ${scored.length} 个都对得上「${name.trim()}」：${list}。不要猜：把这几位列给用户，问他要的是哪一位，得到明确答复再用 handoff_create 派活。` }
  }
}
