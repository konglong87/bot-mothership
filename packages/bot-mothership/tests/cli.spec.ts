import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AuditLog } from '../src/collab/audit.ts'
import { MothershipAudit } from '../src/audit.ts'
import { runCli } from '../src/cli.ts'
import { Mailbox } from '../src/mailbox.ts'
import { Registry } from '../src/registry.ts'
import { SqliteStore } from '../src/store/sqlite.ts'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

async function cli(dir: string, ...args: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = []
  const code = await runCli([...args, '--db', join(dir, 'm.db'), '--config', join(dir, 'config.json'), '--by', 'admin1'], line => lines.push(line))
  return { code, out: lines.join('\n') }
}

describe('命令行（给人用）', () => {
  it('注册（令牌写进 0600 文件、不打印）→ 列出 → 吊销；队列统计；死信列出并重新投递', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-test-'))
    dirs.push(dir)
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ root: join(dir, 'artifacts') }))
    const tokenFile = join(dir, 'a.token')

    const reg = await cli(dir, 'register', '--id', 'bot-a', '--owner', 'owner-a', '--role', 'dev', '--trust', 'local', '--token-file', tokenFile)
    expect(reg.code).toBe(0)
    expect(reg.out).toContain('已写入')
    expect(reg.out).not.toContain(readFileSync(tokenFile, 'utf8').trim()) // 令牌不进输出
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600)
    await cli(dir, 'register', '--id', 'bot-b', '--owner', 'owner-b', '--role', 'dev', '--trust', 'local', '--token-file', join(dir, 'b.token'))
    expect((await cli(dir, 'register', '--id', 'rev', '--owner', 'x', '--role', 'review', '--trust', 'local', '--token-file', join(dir, 'c.token'))).code).toBe(1) // review 只能托管
    expect((await cli(dir, 'list')).out).toMatch(/bot-a .*主人=owner-a .*active/)

    // 造一条死信：领取 5 次都没确认
    const store = new SqliteStore(join(dir, 'm.db'))
    let now = Date.parse('2026-12-01T00:00:00.000Z')
    const registry = new Registry(store, () => new Date(now))
    const mailbox = new Mailbox(store, registry, new MothershipAudit(new AuditLog(join(dir, 'audit.jsonl'))), () => new Date(now))
    const sent = await mailbox.send({ kind: 'bot', id: 'bot-a' }, { kind: 'notify', to: 'bot-b', body: '一直处理不了' }, { actor: { kind: 'bot', id: 'bot-a' } })
    for (let i = 0; i < 6; i += 1) {
      await mailbox.pull('bot-b', { actor: { kind: 'bot', id: 'bot-b' } })
      now += 61_000
    }
    await store.close()

    expect(JSON.parse((await cli(dir, 'queue')).out)).toMatchObject({ dead: 1, pending: 1 }) // 一条死信 + 一条给 owner-b 的通知
    expect((await cli(dir, 'dead', 'list')).out).toMatch(new RegExp(`${sent.id}.*已领取 5 次`))
    expect((await cli(dir, 'inbox', 'owner-b')).out).toContain('死信')
    expect((await cli(dir, 'dead', 'requeue', sent.id)).out).toContain('已重新放回队列')
    expect((await cli(dir, 'dead', 'list')).out).toContain('没有死信')
    expect((await cli(dir, 'dead', 'requeue', sent.id)).code).toBe(1) // 已经不是死信

    expect((await cli(dir, 'revoke', 'bot-a')).out).toContain('已吊销')
    expect((await cli(dir, 'list')).out).toMatch(/bot-a .*revoked/)
  })
})
