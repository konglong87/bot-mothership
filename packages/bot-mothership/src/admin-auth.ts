import { createHash, randomBytes } from 'node:crypto'
import { CollabError, SAFE_ID } from './collab/types.ts'
import type { AdminRow } from './model.ts'
import { StoreConflictError } from './store/types.ts'
import type { MothershipStore } from './store/types.ts'

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/** 管理员令牌的前缀和 bot 令牌（mst_）不同，一眼能分清；两种令牌存在不同的表里，互相不认。 */
export const ADMIN_TOKEN_PREFIX = 'msa_'

/** 管理员令牌：命令行创建，只存哈希，明文只显示一次。 */
export class AdminTokens {
  private readonly store: MothershipStore
  private readonly now: () => Date

  constructor(store: MothershipStore, now: () => Date = () => new Date()) {
    this.store = store
    this.now = now
  }

  async create(name: string): Promise<{ admin: AdminRow; token: string }> {
    if (!SAFE_ID.test(name)) throw new CollabError('BAD_ID', `管理员名字不合法：${name}（字母、数字、点、下划线、短横线）`)
    const token = `${ADMIN_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
    const at = this.now().toISOString()
    try {
      await this.store.admin.insertAdmin(name, sha256(token), at)
    } catch (error) {
      if (error instanceof StoreConflictError) throw new CollabError('ALREADY_EXISTS', `管理员 ${name} 已经有令牌了（要换令牌：先 revoke 再用新名字或同名重建不被允许，请换一个名字）`)
      throw error
    }
    return { admin: { name, createdAt: at, revokedAt: null }, token }
  }

  async revoke(name: string): Promise<void> {
    if (!(await this.store.admin.revokeAdmin(name, this.now().toISOString()))) throw new CollabError('UNKNOWN_ADMIN', `没有这个管理员（或已经吊销）：${name}`)
  }

  list(): Promise<AdminRow[]> {
    return this.store.admin.listAdmins()
  }

  /** 令牌 → 管理员；不认识、已吊销都返回 undefined。 */
  authenticate(token: string | undefined): Promise<AdminRow | undefined> {
    if (!token || !token.startsWith(ADMIN_TOKEN_PREFIX)) return Promise.resolve(undefined)
    return this.store.admin.getAdminByTokenHash(sha256(token))
  }
}
