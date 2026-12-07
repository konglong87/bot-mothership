import { existsSync, readFileSync, readdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { backupOnce, buildRows, latestVersions, resolveRestorePath, restoreMemory } from '../src/memory/backup.ts'
import { codexSources } from '../src/memory/config.ts'
import { updateMemoryState } from '../src/memory/state.ts'
import { FakeClient, memFile, put, sandbox } from './memory-fixtures.ts'
import type { Sandbox } from './memory-fixtures.ts'

let sb: Sandbox
let c: FakeClient
beforeEach(() => {
  sb = sandbox()
  c = new FakeClient()
})
afterEach(() => sb.restore())

const on = () => updateMemoryState(s => void (s.backup = true))
const backup = () => backupOnce({ client: c.asClient(), config: sb.config })
const restore = () => restoreMemory({ client: c.asClient(), config: sb.config })

describe('个人记忆备份', () => {
  it('默认关：什么都不上传', async () => {
    put(join(sb.claude, 'CLAUDE.md'), '我的规则\n')
    const r = await backup()
    expect(r.skipped).toBe('off')
    expect(c.pushJournal).not.toHaveBeenCalled()
  })

  it('开了以后备份配置里的文件：CLAUDE.md + 各项目的 memory/*.md；别的文件不碰', async () => {
    await on()
    put(join(sb.claude, 'CLAUDE.md'), '我的规则\n')
    put(memFile(sb.claude, '-proj-a', 'MEMORY.md'), '- [x](x.md)\n')
    put(memFile(sb.claude, '-proj-a', 'x.md'), '一条记忆\n')
    put(join(sb.claude, 'projects', '-proj-a', 'session.jsonl'), '{"不该备份":1}\n')
    put(join(sb.claude, 'projects', '-proj-a', 'notes.md'), '不在 memory 目录里\n')
    put(join(sb.claude, 'settings.json'), '{}')
    const r = await backup()
    expect(r).toMatchObject({ scanned: 3, uploaded: 3 })
    const files = c.journal.map(j => j.file).sort()
    expect(files).toEqual(['claude/CLAUDE.md', 'claude/projects/-proj-a/memory/MEMORY.md', 'claude/projects/-proj-a/memory/x.md'])
    // 备份里的名字不含本机用户名或绝对路径
    expect(JSON.stringify(c.journal)).not.toContain(sb.claude)
  })

  it('上传前本机脱敏：手机号、卡号、身份证号、密码值都不出本机', async () => {
    await on()
    put(
      join(sb.claude, 'CLAUDE.md'),
      '联系人 13800138000\n测试卡 4111 1111 1111 1111\n身份证 110101200001010000\npassword=demo-value-123\nBearer abcdefgh12345678\n正常的一句话要保留\n'
    )
    await backup()
    const sent = JSON.stringify(c.journal)
    for (const s of ['13800138000', '4111 1111 1111 1111', '110101200001010000', 'demo-value-123', 'abcdefgh12345678']) expect(sent).not.toContain(s)
    expect(sent).toContain('[已隐藏]')
    expect(sent).toContain('正常的一句话要保留')
  })

  it('按内容指纹去重：没变不再传，变了再传', async () => {
    await on()
    const f = join(sb.claude, 'CLAUDE.md')
    put(f, '第一版\n')
    await backup()
    c.pushJournal.mockClear()
    expect(await backup()).toMatchObject({ uploaded: 0, unchanged: 1 })
    expect(c.pushJournal).not.toHaveBeenCalled()
    put(f, '第二版\n')
    expect(await backup()).toMatchObject({ uploaded: 1 })
    expect(c.pushJournal).toHaveBeenCalledTimes(1)
  })

  it('改了内容但脱敏后一样（只是密码换了个值）：不重传', async () => {
    await on()
    const f = join(sb.claude, 'CLAUDE.md')
    put(f, '说明\npassword=demo-value-111\n')
    await backup()
    put(f, '说明\npassword=demo-value-222\n')
    expect(await backup()).toMatchObject({ uploaded: 0, unchanged: 1 })
  })

  it('单文件 ≤ 64 KB：超了跳过并记录，不上传；刚好 64 KB 的照传', async () => {
    await on()
    put(join(sb.claude, 'CLAUDE.md'), 'ab '.repeat(22 * 1024).slice(0, 64 * 1024 + 1))
    put(memFile(sb.claude, 'p', 'ok.md'), 'cd '.repeat(22 * 1024).slice(0, 64 * 1024))
    const logs: Array<Record<string, unknown>> = []
    const r = await backupOnce({ client: c.asClient(), config: sb.config, log: e => logs.push(e) })
    expect(r.tooLarge).toEqual(['claude/CLAUDE.md'])
    expect(r.uploaded).toBe(1)
    expect(c.journal.every(j => j.file !== 'claude/CLAUDE.md')).toBe(true)
    expect(logs.some(l => l.ev === 'memory.backup.too-large')).toBe(true)
  })

  it('大文件切成多行，每行整行 JSON 不超过母舰的 8 KB 上限（含引号、换行、中文）', async () => {
    await on()
    const body = Buffer.from(Array.from({ length: 3000 }, (_, i) => `第 ${i} 行 "引号" 内容\n`).join('')).subarray(0, 60 * 1024).toString('utf8').replace(/\uFFFD+$/, '')
    put(join(sb.claude, 'CLAUDE.md'), body)
    await backup()
    expect(c.journal.length).toBeGreaterThan(5)
    for (const j of c.journal) expect(Buffer.byteLength(JSON.stringify(j))).toBeLessThanOrEqual(8 * 1024)
    for (const j of c.journal) expect(j).toMatchObject({ op: 'add', scope: 'bot:bot-1', actor: 'cc-memory', kind: 'cc-file' })
  })

  it('不跟符号链接，空文件不传', async () => {
    await on()
    put(join(sb.home, 'outside.md'), '链接到外面的内容\n')
    put(memFile(sb.claude, 'p', 'empty.md'), '  \n')
    symlinkSync(join(sb.home, 'outside.md'), memFile(sb.claude, 'p', 'link.md'))
    const r = await backup()
    expect(r.uploaded).toBe(0)
  })

  it('要备份的文件清单可配置（Codex：AGENTS.md）', async () => {
    const codex = sandbox({})
    const cfg = { ...codex.config, backupSources: () => codexSources(codex.claude) }
    await on()
    put(join(codex.claude, 'AGENTS.md'), 'Codex 的全局说明\n')
    put(join(codex.claude, 'CLAUDE.md'), '不在 Codex 清单里\n')
    await backupOnce({ client: c.asClient(), config: cfg })
    expect(c.journal.map(j => j.file)).toEqual(['codex/AGENTS.md'])
    codex.restore()
    sb = sandbox() // 让 afterEach 恢复到原来的环境变量
  })

  it('母舰拒收（密钥形状等）：记下，不会每轮重传', async () => {
    await on()
    put(join(sb.claude, 'CLAUDE.md'), '一些内容\n')
    c.pushJournal.mockResolvedValueOnce({ accepted: 0, duplicates: 0, rejected: [{ id: 'x', reason: 'LOOKS_SECRET' }] })
    const r = await backup()
    expect(r.rejected).toHaveLength(1)
    c.pushJournal.mockClear()
    await backup()
    expect(c.pushJournal).not.toHaveBeenCalled()
  })
})

describe('恢复', () => {
  async function backedUp(files: Record<string, string>): Promise<void> {
    await on()
    for (const [rel, text] of Object.entries(files)) put(join(sb.claude, rel), text)
    await backup()
  }
  const wipe = () => {
    sb.restore()
    sb = sandbox()
  }

  it('换电脑：空位置按原路径写回', async () => {
    await backedUp({ 'CLAUDE.md': '我的规则\n', 'projects/-p/memory/x.md': '一条记忆\n' })
    wipe() // 新电脑：新的家目录、新的 ~/.claude
    const r = await restore()
    expect(r.restored.sort()).toEqual(['claude/CLAUDE.md', 'claude/projects/-p/memory/x.md'])
    expect(readFileSync(join(sb.claude, 'CLAUDE.md'), 'utf8')).toBe('我的规则\n')
    expect(readFileSync(join(sb.claude, 'projects/-p/memory/x.md'), 'utf8')).toBe('一条记忆\n')
  })

  it('不覆盖：同名文件已存在且不一样 → 另存 .restored.md，原文件一字不动', async () => {
    await backedUp({ 'CLAUDE.md': '备份里的版本\n' })
    wipe()
    put(join(sb.claude, 'CLAUDE.md'), '这台电脑上已有的版本\n')
    const r = await restore()
    expect(r.savedAsCopy).toEqual(['claude/CLAUDE.restored.md'])
    expect(readFileSync(join(sb.claude, 'CLAUDE.md'), 'utf8')).toBe('这台电脑上已有的版本\n')
    expect(readFileSync(join(sb.claude, 'CLAUDE.restored.md'), 'utf8')).toBe('备份里的版本\n')
  })

  it('重复恢复不堆文件：内容一样的跳过', async () => {
    await backedUp({ 'CLAUDE.md': '备份里的版本\n' })
    wipe()
    put(join(sb.claude, 'CLAUDE.md'), '已有的\n')
    await restore()
    const r2 = await restore()
    expect(r2.savedAsCopy).toEqual([])
    expect(readdirSync(sb.claude).sort()).toEqual(['CLAUDE.md', 'CLAUDE.restored.md'])
  })

  it('一个文件改过几次：取最新一版', async () => {
    await backedUp({ 'CLAUDE.md': '旧版\n' })
    put(join(sb.claude, 'CLAUDE.md'), '新版\n')
    await backup()
    wipe()
    await restore()
    expect(readFileSync(join(sb.claude, 'CLAUDE.md'), 'utf8')).toBe('新版\n')
  })

  it('防回环：恢复写下的文件，下一轮备份不会再传回母舰', async () => {
    await backedUp({ 'CLAUDE.md': '联系 13800138000\n正文\n', 'projects/-p/memory/x.md': '记忆\n' })
    const count = c.journal.length
    wipe()
    put(join(sb.claude, 'CLAUDE.md'), '别的内容\n') // 逼出一个 .restored.md
    await restore()
    await on()
    c.pushJournal.mockClear()
    const r = await backup()
    expect(r.uploaded).toBe(1) // 只有这台电脑上本来就有的、和备份不同的 CLAUDE.md
    expect(c.journal.every(j => !String(j.file).includes('restored'))).toBe(true)
    expect(c.journal.length).toBeGreaterThanOrEqual(count)
    expect(readFileSync(join(sb.claude, 'projects/-p/memory/x.md'), 'utf8')).toBe('记忆\n')
  })

  it('不在本机清单里的名字、路径里带 .. 的、不是 .md 的：不写', async () => {
    const sources = sb.config.backupSources()
    expect(resolveRestorePath('claude/projects/../../etc/x.md', sources)).toBeNull()
    expect(resolveRestorePath('claude/projects/-p/memory/../../../x.md', sources)).toBeNull()
    expect(resolveRestorePath('claude/projects/-p/memory/x.sh', sources)).toBeNull()
    expect(resolveRestorePath('claude/projects/-p/other/x.md', sources)).toBeNull()
    expect(resolveRestorePath('other/CLAUDE.md', sources)).toBeNull()
    expect(resolveRestorePath('claude/projects//memory/x.md', sources)).toBeNull()
    expect(resolveRestorePath('claude/CLAUDE.md', sources)?.path).toBe(join(sb.claude, 'CLAUDE.md'))
  })

  it('块不齐、指纹对不上的版本不恢复', () => {
    const rows = buildRows({ botId: 'b', key: 'claude/CLAUDE.md', content: 'x'.repeat(30000), now: new Date() }).map((r, i) => ({ ...r, seq: i + 1 }))
    expect(rows.length).toBeGreaterThan(2)
    expect(latestVersions(rows.slice(1)).size).toBe(0) // 缺第一块
    expect(latestVersions(rows.map((r, i) => (i === 1 ? { ...r, after: 'tampered' } : r))).size).toBe(0) // 被改过
    expect(latestVersions(rows).get('claude/CLAUDE.md')?.content).toBe('x'.repeat(30000))
    expect(latestVersions([{ id: 'dsbot-row', op: 'add', scope: 'bot:b', after: '别的内容', seq: 1 }]).size).toBe(0)
  })

  it('备份没开也能恢复（恢复只读母舰上已有的备份）', async () => {
    await backedUp({ 'CLAUDE.md': 'a\n' })
    await updateMemoryState(s => void (s.backup = false))
    wipe()
    const r = await restore()
    expect(r.restored).toEqual(['claude/CLAUDE.md'])
    expect(existsSync(join(sb.claude, 'CLAUDE.md'))).toBe(true)
  })
})
