import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { vi } from 'vitest'
import type { MothershipClient } from '../src/client.ts'
import { claudeCodeSources, defaultMemoryConfig } from '../src/memory/config.ts'
import type { MemoryConfig } from '../src/memory/config.ts'
import { tmp } from './helpers/fake-mothership.ts'

/** 记忆测试共用：临时家目录 + 临时 ~/.claude + 一个内存里的假母舰客户端（不走网络）。 */

export interface Sandbox {
  home: string
  claude: string
  config: MemoryConfig
  restore: () => void
}

export function sandbox(over: Partial<MemoryConfig> = {}): Sandbox {
  const home = tmp()
  const claude = tmp()
  const before = process.env.MOTHERSHIP_CC_HOME
  process.env.MOTHERSHIP_CC_HOME = home
  return {
    home,
    claude,
    config: defaultMemoryConfig({ home: () => home, backupSources: () => claudeCodeSources(claude), ...over }),
    restore: () => {
      if (before === undefined) delete process.env.MOTHERSHIP_CC_HOME
      else process.env.MOTHERSHIP_CC_HOME = before
    }
  }
}

export function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

export const memFile = (claude: string, project: string, name: string): string => join(claude, 'projects', project, 'memory', name)

export interface ServerEntry {
  seq: number
  op: 'add' | 'replace' | 'remove'
  key: string
  topic?: string
  text?: string
  by?: string
  approvedBy?: string
  proposalId?: string
  scope?: { repos?: string[]; tags?: string[]; roles?: string[] }
}

export class FakeClient {
  botId = 'bot-1'
  entries: ServerEntry[] = []
  /** 当前的 scopeEpoch；不设 = 像老母舰那样不返回。 */
  epoch: string | undefined
  /** 模拟「按 bot 过滤」：返回 false 的条目不下发。 */
  visible: ((e: ServerEntry) => boolean) | undefined
  journal: Array<Record<string, unknown> & { seq: number }> = []
  proposalStatus = new Map<string, Record<string, unknown>>()
  nextProposal: Record<string, unknown> | undefined
  proposalSeq = 0
  teamMemory = vi.fn(async (after: number, limit: number) => {
    const scanned = this.entries.filter(x => x.seq > after).slice(0, limit)
    const e = scanned.filter(x => this.visible?.(x) ?? true)
    return { entries: e as unknown[], next: scanned.length ? scanned[scanned.length - 1]!.seq : after, ...(this.epoch !== undefined ? { scopeEpoch: this.epoch } : {}) }
  })
  proposeTeamMemory = vi.fn(async (_p: { text: string; topic?: string; scope?: { repos?: string[]; tags?: string[]; roles?: string[] }; source: 'person' | 'bot' }, _key: string): Promise<unknown> => {
    if (this.nextProposal) return this.nextProposal
    this.proposalSeq += 1
    return { proposalId: `P-${this.proposalSeq}`, status: _p.source === 'person' ? 'applied' : 'pending' }
  })
  teamMemoryProposals = vi.fn(async (ids: string[]) => ({ proposals: ids.flatMap(id => (this.proposalStatus.has(id) ? [{ proposalId: id, ...this.proposalStatus.get(id) }] : [])) }))
  pushJournal = vi.fn(async (rows: unknown[]) => {
    let accepted = 0
    let duplicates = 0
    for (const r of rows as Array<Record<string, unknown>>) {
      if (this.journal.some(j => j.id === r.id)) duplicates += 1
      else {
        this.journal.push({ ...r, seq: this.journal.length + 1 })
        accepted += 1
      }
    }
    return { accepted, duplicates, rejected: [] as unknown[] }
  })
  pullJournal = vi.fn(async (since: number) => {
    const rows = this.journal.filter(j => j.seq > since).slice(0, 500)
    return { rows, last: rows.length ? rows[rows.length - 1]!.seq : since }
  })
  asClient(): MothershipClient {
    return this as unknown as MothershipClient
  }
}

export const entry = (seq: number, key: string, text: string, extra: Partial<ServerEntry> = {}): ServerEntry => ({ seq, op: 'add', key, text, by: 'alice', ...extra })
