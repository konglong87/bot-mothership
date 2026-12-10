import { createHash, randomBytes } from 'node:crypto'
import { ARTIFACT_TYPES, CollabError, HandoffRoleSchema, SAFE_ID } from './collab/types.ts'
import type { ArtifactType } from './collab/types.ts'
import type { ServiceRow } from './model.ts'
import { StoreConflictError } from './store/types.ts'
import type { MothershipStore } from './store/types.ts'

/** 服务令牌的能力（0.7.0）：report = 上报工作项 / 节点 / 附件 / 心跳；bridge = 读「需要人」的事件流 + 回写动作（钉钉桥用）。 */
export const SERVICE_CAPS = ['report', 'bridge'] as const
export type ServiceCap = (typeof SERVICE_CAPS)[number]

export function parseCaps(raw: readonly string[]): ServiceCap[] {
  const out: ServiceCap[] = []
  for (const c of raw) {
    if (!(SERVICE_CAPS as readonly string[]).includes(c)) throw new CollabError('BAD_CAP', `能力应为 ${SERVICE_CAPS.join(' | ')}，收到：${c}`)
    if (!out.includes(c as ServiceCap)) out.push(c as ServiceCap)
  }
  return out
}

/** 创建 / 轮换令牌时的钩子：persist = 入库之前先把令牌写进文件（失败就整件事不做）；undo = 入库失败时撤销刚写的文件。 */
export interface TokenHooks {
  persist?: (token: string) => void | Promise<void>
  undo?: () => void
  /** 入库成功之后（丢掉备份等）。 */
  done?: () => void
}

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
  async create(name: string, types: string[], roles?: string[], capsRaw: readonly string[] = [], hooks: TokenHooks = {}): Promise<{ service: ServiceRow; token: string }> {
    if (!SAFE_ID.test(name)) throw new CollabError('BAD_ID', `服务名不合法：${name}（字母、数字、点、下划线、短横线）`)
    const caps = parseCaps(capsRaw)
    const unique = [...new Set(types)]
    if (unique.length === 0 && caps.length === 0) throw new CollabError('USAGE', '要用 --types 写明这个服务可以写哪些文件类型（或者给 --report / --bridge 能力）')
    for (const t of unique) if (!(ARTIFACT_TYPES as readonly string[]).includes(t)) throw new CollabError('BAD_TYPE', `文件类型应为 ${ARTIFACT_TYPES.join(' | ')}，收到：${t}`)
    const uniqueRoles = roles === undefined ? unique : [...new Set(roles)]
    if (uniqueRoles.length === 0 && caps.length === 0) throw new CollabError('USAGE', '--roles 不能是空的（不想让它领交接就不要给 --roles 以外的参数，不给时等于 --types）')
    for (const r of uniqueRoles) if (!HandoffRoleSchema.safeParse(r).success) throw new CollabError('BAD_ROLE', `角色应为 ${HandoffRoleSchema.options.join(' | ')}，收到：${r}`)
    // 名字被占（含已吊销的）先报，免得白写一个令牌文件
    if ((await this.store.admin.listServices()).some(s => s.name === name)) throw new CollabError('ALREADY_EXISTS', `服务 ${name} 已经有令牌了（已吊销的名字也不能复用；要换令牌：用 service token rotate，或者用新名字创建）`)
    const token = `${SERVICE_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
    const at = this.now().toISOString()
    await hooks.persist?.(token) // 令牌文件先写好（写不进去就抛，什么都没创建），再入库
    try {
      await this.store.admin.insertService(name, unique, sha256(token), at, roles === undefined ? undefined : uniqueRoles, caps)
      hooks.done?.()
    } catch (error) {
      hooks.undo?.()
      if (error instanceof StoreConflictError) throw new CollabError('ALREADY_EXISTS', `服务 ${name} 已经有令牌了（已吊销的名字也不能复用；要换令牌：用 service token rotate，或者用新名字创建）`)
      throw error
    }
    return { service: { name, types: unique, roles: uniqueRoles, caps, createdAt: at, revokedAt: null }, token }
  }

  /**
   * 同一个名字换新令牌（旧令牌立刻失效；types / roles / caps 不变）。只对有效的服务；已吊销的要用新名字创建。
   * 顺序：先生成、先写令牌文件（hooks.persist，写不进去就抛，旧令牌继续有效），再改库。
   */
  async rotate(name: string, hooks: TokenHooks = {}): Promise<{ service: ServiceRow; token: string }> {
    const cur = (await this.store.admin.listServices()).find(s => s.name === name)
    if (!cur) throw new CollabError('UNKNOWN_SERVICE', `没有这个服务：${name}`)
    if (cur.revokedAt) throw new CollabError('REVOKED', `服务 ${name} 已经吊销了，不能轮换；用新名字创建一个`)
    const token = `${SERVICE_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
    await hooks.persist?.(token)
    let ok = false
    try {
      ok = await this.store.admin.rotateService(name, sha256(token))
    } catch (error) {
      hooks.undo?.() // 数据库抛错（比如 SQLITE_BUSY）：令牌文件恢复成旧的，旧令牌继续有效
      throw error
    }
    if (!ok) {
      hooks.undo?.()
      throw new CollabError('UNKNOWN_SERVICE', `没有这个服务（或刚被吊销）：${name}`)
    }
    hooks.done?.()
    return { service: cur, token }
  }

  /** 加 / 去能力（不换令牌）。返回改完的清单。 */
  async changeCaps(name: string, add: readonly string[], remove: readonly string[]): Promise<ServiceCap[]> {
    const cur = (await this.store.admin.listServices()).find(s => s.name === name && !s.revokedAt)
    if (!cur) throw new CollabError('UNKNOWN_SERVICE', `没有这个服务（或已经吊销）：${name}`)
    const adding = parseCaps(add)
    const removing = parseCaps(remove)
    const next = parseCaps([...cur.caps.filter(c => !removing.includes(c as ServiceCap)), ...adding])
    if (next.length === 0 && cur.types.length === 0) throw new CollabError('USAGE', `${name} 没有可写的文件类型，去掉最后一个能力后它就什么都不能做了；要停用请 revoke`)
    await this.store.admin.setServiceCaps(name, next)
    return next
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

  static hasCap(service: ServiceRow, cap: ServiceCap): boolean {
    return service.caps.includes(cap)
  }

  /** 这个服务的令牌允许写这个类型吗（只看令牌自己的清单；配置里的 serviceWriters 由文件层另外把关）。 */
  static mayWrite(service: ServiceRow, type: ArtifactType): boolean {
    return service.types.includes(type)
  }
}
