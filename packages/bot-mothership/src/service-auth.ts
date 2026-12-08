import { createHash, randomBytes } from 'node:crypto'
import { ARTIFACT_TYPES, CollabError, HandoffRoleSchema, SAFE_ID } from './collab/types.ts'
import type { ArtifactType } from './collab/types.ts'
import type { ServiceRow } from './model.ts'
import { StoreConflictError } from './store/types.ts'
import type { MothershipStore } from './store/types.ts'

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/** 服务令牌的前缀和 bot 令牌（mst_）、管理员令牌（msa_）都不同；三种令牌存在不同的表里，互相不认。 */
export const SERVICE_TOKEN_PREFIX = 'mss_'

/**
 * 服务身份：给「审核服务」这类受信的后端用，不是 bot。命令行创建，只存哈希，明文只显示一次。
 * 每个令牌带一份「可写的文件类型」清单；和配置里的 serviceWriters 一起，决定它能不能写某个类型。
 */
export class ServiceTokens {
  private readonly store: MothershipStore
  private readonly now: () => Date

  constructor(store: MothershipStore, now: () => Date = () => new Date()) {
    this.store = store
    this.now = now
  }

  /** roles = 能领哪类交接（merge / deploy / test / dev / review 等）；不给 = 等于 types（合并 bot `--types merge`，就能领 merge 交接）。 */
  async create(name: string, types: string[], roles?: string[]): Promise<{ service: ServiceRow; token: string }> {
    if (!SAFE_ID.test(name)) throw new CollabError('BAD_ID', `服务名不合法：${name}（字母、数字、点、下划线、短横线）`)
    const unique = [...new Set(types)]
    if (unique.length === 0) throw new CollabError('USAGE', '要用 --types 写明这个服务可以写哪些文件类型')
    for (const t of unique) if (!(ARTIFACT_TYPES as readonly string[]).includes(t)) throw new CollabError('BAD_TYPE', `文件类型应为 ${ARTIFACT_TYPES.join(' | ')}，收到：${t}`)
    const uniqueRoles = roles === undefined ? unique : [...new Set(roles)]
    if (uniqueRoles.length === 0) throw new CollabError('USAGE', '--roles 不能是空的（不想让它领交接就不要给 --roles 以外的参数，不给时等于 --types）')
    for (const r of uniqueRoles) if (!HandoffRoleSchema.safeParse(r).success) throw new CollabError('BAD_ROLE', `角色应为 ${HandoffRoleSchema.options.join(' | ')}，收到：${r}`)
    const token = `${SERVICE_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
    const at = this.now().toISOString()
    try {
      await this.store.admin.insertService(name, unique, sha256(token), at, roles === undefined ? undefined : uniqueRoles)
    } catch (error) {
      if (error instanceof StoreConflictError) throw new CollabError('ALREADY_EXISTS', `服务 ${name} 已经有令牌了（要换令牌：先 revoke，再用新名字创建）`)
      throw error
    }
    return { service: { name, types: unique, roles: uniqueRoles, createdAt: at, revokedAt: null }, token }
  }

  async revoke(name: string): Promise<void> {
    if (!(await this.store.admin.revokeService(name, this.now().toISOString()))) throw new CollabError('UNKNOWN_SERVICE', `没有这个服务（或已经吊销）：${name}`)
  }

  list(): Promise<ServiceRow[]> {
    return this.store.admin.listServices()
  }

  /** 令牌 → 服务；不认识、已吊销都返回 undefined。 */
  authenticate(token: string | undefined): Promise<ServiceRow | undefined> {
    if (!token || !token.startsWith(SERVICE_TOKEN_PREFIX)) return Promise.resolve(undefined)
    return this.store.admin.getServiceByTokenHash(sha256(token))
  }

  /** 这个服务的令牌允许写这个类型吗（只看令牌自己的清单；配置里的 serviceWriters 由文件层另外把关）。 */
  static mayWrite(service: ServiceRow, type: ArtifactType): boolean {
    return service.types.includes(type)
  }
}
