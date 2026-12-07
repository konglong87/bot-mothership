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
}
