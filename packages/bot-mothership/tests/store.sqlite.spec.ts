import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MIGRATIONS, SqliteStore } from '../src/store/sqlite.ts'
import { describeStoreContract } from './store-contract.ts'

describeStoreContract('SQLite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'store-test-'))
  return { store: new SqliteStore(join(dir, 'm.db')), cleanup: () => rmSync(dir, { recursive: true, force: true }) }
})

describe('SQLite 实现自己的事', () => {
  it('数据在重新打开后还在；版本号记在 user_version；旧试验库（没有版本号）给出明确提示', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'store-test-'))
    try {
      const path = join(dir, 'm.db')
      const first = new SqliteStore(path)
      await first.leases.put({ botId: 'a', instance: 'i1', acquiredAt: '2026-12-01T00:00:00.000Z', expiresAt: 1 })
      await first.close()
      const second = new SqliteStore(path)
      expect((await second.leases.get('a'))?.instance).toBe('i1')
      await second.close()

      const { DatabaseSync } = await import('node:sqlite')
      const old = join(dir, 'old.db')
      const db = new DatabaseSync(old)
      db.exec('CREATE TABLE bots (id TEXT)')
      db.close()
      expect(() => new SqliteStore(old)).toThrow(/旧版试验/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('已有的第 1 版数据库（试点用过的）升级到第 2 版：老 bot 和令牌原样保留，新字段为空，新表可用', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'store-test-'))
    try {
      const path = join(dir, 'v1.db')
      const { DatabaseSync } = await import('node:sqlite')
      const old = new DatabaseSync(path)
      old.exec(MIGRATIONS[0]!.sql)
      old.exec('PRAGMA user_version = 1')
      old.prepare("INSERT INTO bots (id, owner, role, trust, token_hash, status, created_at) VALUES ('old-bot', 'lilei', 'dev', 'local', 'hash-old', 'active', '2026-11-30T00:00:00.000Z')").run()
      old.close()

      const store = new SqliteStore(path)
      expect(await store.bots.getByTokenHash('hash-old')).toMatchObject({ id: 'old-bot', owner: 'lilei', displayName: null, description: null })
      expect(await store.bots.replaceToken('old-bot', 'hash-new', { expectedHash: 'hash-old', retireOldUntil: '2026-12-01T00:05:00.000Z', expiresAt: null, nowIso: '2026-12-01T00:00:00.000Z' })).toBe(true)
      expect((await store.bots.getByRetiredTokenHash('hash-old', '2026-12-01T00:01:00.000Z'))?.id).toBe('old-bot')
      expect(await store.teamMemory.maxSeq('team')).toBe(0)
      expect(await store.devices.countOpen('2026-12-01T00:00:00.000Z')).toBe(0)
      await store.close()
      const user = new DatabaseSync(path)
      expect(Number((user.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.version)
      user.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
