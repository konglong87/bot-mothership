import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { entryFileName, entryTitle, pullTeamMemory, readLocalEntries, refreshProposals, teamMemoryIndex } from '../src/memory/team.ts'
import { proposeTeamMemoryText } from '../src/memory/propose.ts'
import { readMemoryState } from '../src/memory/state.ts'
import { FakeClient, entry, put, sandbox } from './memory-fixtures.ts'
import type { Sandbox } from './memory-fixtures.ts'

let sb: Sandbox
let c: FakeClient
beforeEach(() => {
  sb = sandbox()
  c = new FakeClient()
})
afterEach(() => sb.restore())

const pull = () => pullTeamMemory({ client: c.asClient(), config: sb.config })
const dir = () => join(sb.home, 'team-memory')

describe('团队记忆 母舰 → 本机', () => {
  it('按游标增量拉：第二轮只取新的，游标存在 state.json 的 memory 键', async () => {
    c.entries = [entry(1, 'M-1', '发布前必须跑完全部测试'), entry(2, 'M-2', '提交说明用英文')]
    const r1 = await pull()
    expect(r1).toMatchObject({ applied: 2, cursor: 2 })
    expect(c.teamMemory).toHaveBeenLastCalledWith(0, 200)
    expect(readdirSync(dir()).sort()).toEqual(['INDEX.md', 'M-1.md', 'M-2.md'])
    const state = JSON.parse(readFileSync(join(sb.home, 'state.json'), 'utf8')) as { memory: { cursor: number } }
    expect(state.memory.cursor).toBe(2)

    c.entries.push(entry(3, 'M-3', '数据库迁移先在测试库演练'))
    const r2 = await pull()
    expect(c.teamMemory).toHaveBeenLastCalledWith(2, 200)
    expect(r2).toMatchObject({ applied: 1, cursor: 3 })
  })

  it('不动 state.json 里别的模块的键', async () => {
    put(join(sb.home, 'state.json'), JSON.stringify({ duty: { x: 1 }, hook: { y: 2 } }))
    c.entries = [entry(1, 'M-1', 'a')]
    await pull()
    const state = JSON.parse(readFileSync(join(sb.home, 'state.json'), 'utf8')) as Record<string, unknown>
    expect(state.duty).toEqual({ x: 1 })
    expect(state.hook).toEqual({ y: 2 })
    expect(state.memory).toBeTruthy()
  })

  it('修改和删除都同步：replace 改文件，remove 删文件，INDEX 跟着变', async () => {
    c.entries = [entry(1, 'M-1', '旧规则'), entry(2, 'M-2', '要被删的规则')]
    await pull()
    c.entries.push({ seq: 3, op: 'replace', key: 'M-1', text: '新规则' }, { seq: 4, op: 'remove', key: 'M-2' })
    const r = await pull()
    expect(r).toMatchObject({ applied: 1, removed: 1 })
    expect(readFileSync(join(dir(), 'M-1.md'), 'utf8')).toContain('新规则')
    expect(readFileSync(join(dir(), 'M-1.md'), 'utf8')).not.toContain('旧规则')
    expect(existsSync(join(dir(), 'M-2.md'))).toBe(false)
    const index = readFileSync(join(dir(), 'INDEX.md'), 'utf8')
    expect(index).toContain('新规则')
    expect(index).not.toContain('要被删的规则')
  })

  it('删一条本来就不存在的：不报错', async () => {
    c.entries = [{ seq: 1, op: 'remove', key: 'M-9' }]
    await expect(pull()).resolves.toMatchObject({ removed: 0, cursor: 1 })
  })

  it('一条一个 md 文件：正文原样，元数据在开头', async () => {
    c.entries = [entry(5, 'M-5', '第一行\n第二行', { topic: '发布', approvedBy: 'admin' })]
    await pull()
    const text = readFileSync(join(dir(), 'M-5.md'), 'utf8')
    expect(text).toBe('---\nkey: M-5\nseq: 5\ntopic: 发布\nby: alice\napprovedBy: admin\n---\n第一行\n第二行\n')
    expect(readLocalEntries(sb.home)[0]).toMatchObject({ key: 'M-5', topic: '发布', text: '第一行\n第二行' })
  })

  it('INDEX.md 只放标题（长标题截断、方括号去掉），不放正文', async () => {
    c.entries = [entry(1, 'M-1', `# ${'很长的标题'.repeat(30)}\n这里是正文细节不该出现在目录里`, { topic: '约定' }), entry(2, 'M-2', '带 [方括号] 的标题')]
    await pull()
    const index = readFileSync(join(dir(), 'INDEX.md'), 'utf8')
    expect(index).not.toContain('正文细节')
    expect(index).toContain('【约定】')
    expect(index).toContain('- [带 方括号 的标题](M-2.md)')
    expect(entryTitle({ text: '很长'.repeat(100) }).length).toBeLessThanOrEqual(50)
  })

  it('文件名安全：key 带路径分隔符 / .. 也只会写在团队记忆目录里，且两个 key 不撞名', async () => {
    c.entries = [entry(1, '../../evil', 'x'), entry(2, 'a/b', 'y'), entry(3, 'a_b', 'z'), entry(4, 'INDEX', 'w')]
    await pull()
    const names = readdirSync(dir())
    expect(names.filter(n => n !== 'INDEX.md' && n !== 'proposals.md')).toHaveLength(4)
    for (const n of names) expect(n).toMatch(/^[A-Za-z0-9._-]+$/)
    expect(entryFileName('a/b')).not.toBe(entryFileName('a_b'))
    expect(readFileSync(join(dir(), 'INDEX.md'), 'utf8')).toContain('共 4 条')
    expect(existsSync(join(sb.home, '..', 'evil.md'))).toBe(false)
  })

  it('不改用户自己的 CLAUDE.md', async () => {
    const mine = join(sb.claude, 'CLAUDE.md')
    put(mine, '我自己的规则\n')
    const before = statSync(mine).mtimeMs
    c.entries = [entry(1, 'M-1', '团队规则')]
    await pull()
    expect(readFileSync(mine, 'utf8')).toBe('我自己的规则\n')
    expect(statSync(mine).mtimeMs).toBe(before)
  })

  it('多页：满页时继续取，直到取完', async () => {
    c.entries = Array.from({ length: 450 }, (_, i) => entry(i + 1, `M-${i + 1}`, `规则 ${i + 1}`))
    const r = await pull()
    expect(r).toMatchObject({ applied: 450, cursor: 450 })
    expect(c.teamMemory.mock.calls.map(x => x[0])).toEqual([0, 200, 400])
  })

  it('没有新条目：游标不动，不重写已有文件', async () => {
    c.entries = [entry(1, 'M-1', 'a')]
    await pull()
    const m = statSync(join(dir(), 'M-1.md')).mtimeMs
    const r = await pull()
    expect(r).toMatchObject({ applied: 0, cursor: 1 })
    expect(statSync(join(dir(), 'M-1.md')).mtimeMs).toBe(m)
  })

  it('坏条目（缺 key、未知 op）跳过，不挡后面的', async () => {
    c.entries = [{ seq: 1, op: 'weird', key: 'x', text: 't' } as never, { seq: 2, op: 'add', text: 'no key' } as never, entry(3, 'M-3', '好的')]
    const r = await pull()
    expect(r.applied).toBe(1)
    expect(r.cursor).toBe(3)
  })
})

describe('teamMemoryIndex（给 SessionStart hook）', () => {
  it('没有团队记忆返回空串', () => {
    expect(teamMemoryIndex(sb.home)).toBe('')
  })

  it('不超限原样返回', async () => {
    c.entries = [entry(1, 'M-1', '短规则')]
    await pull()
    const t = teamMemoryIndex(sb.home)
    expect(t).toContain('短规则')
    expect(t).not.toContain('没列出')
  })

  it('超过 2 KB 在整行处截断，并说明还有多少条没列', async () => {
    c.entries = Array.from({ length: 100 }, (_, i) => entry(i + 1, `M-${i + 1}`, `第 ${i + 1} 条团队规则：这是一个相当长的标题用来撑大目录`))
    await pull()
    const t = teamMemoryIndex(sb.home)
    expect(Buffer.byteLength(t)).toBeLessThanOrEqual(2048)
    const shown = t.split('\n').filter(l => l.startsWith('- [')).length
    expect(shown).toBeGreaterThan(5)
    expect(shown).toBeLessThan(100)
    expect(t).toContain(`还有 ${100 - shown} 条没列出`)
    for (const l of t.split('\n').filter(x => x.startsWith('- ['))) expect(l).toMatch(/\(M-\d+\.md\)$/) // 没有切到半行
  })

  it('maxBytes 可调', async () => {
    c.entries = Array.from({ length: 30 }, (_, i) => entry(i + 1, `M-${i + 1}`, `规则 ${i + 1}`))
    await pull()
    expect(Buffer.byteLength(teamMemoryIndex(sb.home, 400))).toBeLessThanOrEqual(400)
    expect(teamMemoryIndex(sb.home, 100000)).not.toContain('没列出')
  })
})

describe('本机提议的结果 → proposals.md', () => {
  const propose = (text: string, source: 'person' | 'bot' = 'bot') => proposeTeamMemoryText({ client: c.asClient(), config: sb.config, text, source })

  it('待批准 → 被拒绝：写进 proposals.md，带理由', async () => {
    const r = await propose('提议一条规则')
    expect(r).toMatchObject({ ok: true, status: 'pending' })
    expect(readFileSync(join(dir(), 'proposals.md'), 'utf8')).toContain('待批准')
    c.proposalStatus.set('P-1', { status: 'rejected', reason: '太笼统', decidedBy: 'admin' })
    await refreshProposals({ client: c.asClient(), config: sb.config })
    const md = readFileSync(join(dir(), 'proposals.md'), 'utf8')
    expect(md).toContain('已拒绝')
    expect(md).toContain('理由：太笼统')
    expect(readMemoryState().proposals['P-1']?.status).toBe('rejected')
  })

  it('待批准 → 被批准：状态变已生效；之后不再查', async () => {
    await propose('提议二')
    c.proposalStatus.set('P-1', { status: 'applied', decidedBy: 'admin' })
    await refreshProposals({ client: c.asClient(), config: sb.config })
    expect(readFileSync(join(dir(), 'proposals.md'), 'utf8')).toContain('已生效')
    c.teamMemoryProposals.mockClear()
    await refreshProposals({ client: c.asClient(), config: sb.config })
    expect(c.teamMemoryProposals).not.toHaveBeenCalled()
  })

  it('批准后条目被下发：按正文对上，提议标记为已生效', async () => {
    await propose('下发时对上的规则')
    c.entries = [entry(1, 'M-1', '下发时对上的规则', { approvedBy: 'admin' })]
    await pull()
    expect(readMemoryState().proposals['P-1']).toMatchObject({ status: 'applied', decidedBy: 'admin' })
  })

  it('按提议编号对上（正文被管理员改过也行）', async () => {
    await propose('原文')
    c.entries = [entry(1, 'M-1', '管理员改写后的文字', { proposalId: 'P-1' })]
    await pull()
    expect(readMemoryState().proposals['P-1']?.status).toBe('applied')
  })

  it('母舰没有查询接口（404）时不报错', async () => {
    await propose('又一条')
    const { HttpFailure } = await import('../src/client.ts')
    c.teamMemoryProposals.mockRejectedValueOnce(new HttpFailure('x', 404, undefined))
    await expect(refreshProposals({ client: c.asClient(), config: sb.config })).resolves.toBeUndefined()
  })
})
