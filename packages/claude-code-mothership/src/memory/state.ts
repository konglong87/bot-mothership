import { createHash } from 'node:crypto'
import { readStateKey, updateStateKey } from '../home.ts'

/** state.json 的 `memory` 键：本模块所有游标和登记簿都放这里（读改写由 updateStateKey 加锁）。 */

export interface ProposalRecord {
  /** 正文前 300 字（只用来在 proposals.md 里认出是哪条）。 */
  text: string
  topic?: string
  source: 'person' | 'bot'
  status: 'pending' | 'applied' | 'rejected'
  reason?: string
  decidedBy?: string
  at: string
  /** 正文指纹：本机去重用。 */
  fp: string
}

export interface MemoryState {
  /** 团队记忆拉取游标（母舰的 seq）。 */
  cursor: number
  /** 母舰上次告诉我们的 scopeEpoch（这个 bot 的角色 + 仓库集合 + 仓库标签的摘要）；变了就整份重拉。老母舰没有，就一直没有。 */
  epoch?: string
  /** 个人记忆备份开关；默认关。 */
  backup: boolean
  /** 备份：本机文件名（备份里的名字）→ 已上传内容的指纹；也是「恢复刚写下的文件」的防回环登记。 */
  shas: Record<string, string>
  /** 提议：提议编号 → 记录。 */
  proposals: Record<string, ProposalRecord>
}

const EMPTY = (): MemoryState => ({ cursor: 0, backup: false, shas: {}, proposals: {} })

export function normalizeState(v: unknown): MemoryState {
  const s = EMPTY()
  if (!v || typeof v !== 'object') return s
  const o = v as Partial<MemoryState>
  if (typeof o.cursor === 'number' && Number.isFinite(o.cursor) && o.cursor >= 0) s.cursor = o.cursor
  if (typeof o.epoch === 'string' && o.epoch) s.epoch = o.epoch
  if (o.backup === true) s.backup = true
  if (o.shas && typeof o.shas === 'object') s.shas = { ...o.shas }
  if (o.proposals && typeof o.proposals === 'object') s.proposals = { ...o.proposals }
  return s
}

export const readMemoryState = (): MemoryState => normalizeState(readStateKey('memory'))

export function updateMemoryState(fn: (s: MemoryState) => MemoryState | void): Promise<MemoryState> {
  return updateStateKey<MemoryState>('memory', cur => {
    const s = normalizeState(cur)
    return fn(s) ?? s
  })
}

export const sha = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 24)

/** 去重用的正文指纹：忽略大小写、首尾空白、连续空白。 */
export const normalizeText = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
export const textFp = (text: string): string => sha(normalizeText(text))
