import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { memoryBlock } from '../src/hook.ts'
import { proposeTeamMemoryText } from '../src/memory/propose.ts'
import { listedIn, normalizeScope, repoFromRemote, scopePrefix, stripScopePrefix, withScopePrefix } from '../src/memory/scope.ts'
import { readMemoryState } from '../src/memory/state.ts'
import { entryTitle, parseEntryFile, pullTeamMemory, readLocalEntries, teamMemoryIndex } from '../src/memory/team.ts'
import { runMemoryCommand } from '../src/memory/cli.ts'
import { FakeClient, entry, sandbox } from './memory-fixtures.ts'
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
const files = () => readdirSync(dir()).filter(f => f.endsWith('.md') && f !== 'INDEX.md' && f !== 'proposals.md').sort()

describe('范围的小工具', () => {
  it('前缀：全队没有，同类用顿号、类之间斜杠；strip 只去开头那一行；normalizeScope 去重去空', () => {
    expect(scopePrefix(undefined)).toBe('')
    expect(scopePrefix({ repos: ['g/a', 'g/b'], tags: ['backend'], roles: ['dev'] })).toBe('【适用：仓库 g/a、g/b / 端 backend / 角色 dev】')
    expect(withScopePrefix('正文', { roles: ['dev'] })).toBe('【适用：角色 dev】\n正文')
    expect(stripScopePrefix('【适用：角色 dev】\n正文')).toBe('正文')
    expect(stripScopePrefix('正文【适用：x】')).toBe('正文【适用：x】')
    expect(normalizeScope({ repos: ['g/a', 'g/a', ' '], tags: [], roles: 'x' })).toEqual({ repos: ['g/a'] })
    expect(normalizeScope({})).toBeUndefined()
    expect(normalizeScope('x')).toBeUndefined()
  })

  it('当前仓库：从 git remote 取路径（scp 写法、https、ssh 带端口、带 .git）；认不出是 null', () => {
    expect(repoFromRemote('git@git.example.com:group/app.git\n')).toBe('group/app')
    expect(repoFromRemote('https://git.example.com/group/sub/app')).toBe('group/sub/app')
    expect(repoFromRemote('ssh://git@git.example.com:22/group/app.git')).toBe('group/app')
    expect(repoFromRemote('')).toBeNull()
    expect(repoFromRemote('file:///')).toBeNull()
  })

  it('目录里要不要列：全队、只限角色、带端标签的一律列；限了仓库的要当前仓库在里面，认不出当前仓库就不列', () => {
    expect(listedIn(undefined, null)).toBe(true)
    expect(listedIn({ roles: ['dev'] }, null)).toBe(true)
    expect(listedIn({ tags: ['web'] }, 'g/a')).toBe(true)
    expect(listedIn({ repos: ['g/a'] }, 'g/a')).toBe(true)
    expect(listedIn({ repos: ['g/a'] }, 'g/b')).toBe(false)
    expect(listedIn({ repos: ['g/a'] }, null)).toBe(false)
    expect(listedIn({ repos: ['g/a'], tags: ['web'] }, 'g/b')).toBe(true) // 仓库或标签任一命中；标签这边判断不了，先列
  })
})

describe('拉取：范围写进文件', () => {
  it('有范围的条目：frontmatter 存 scope、正文前带一行条件；全队的不带；标题不含前缀', async () => {
    c.entries = [entry(1, 'M-1', '改库要用 Python 连测试库', { scope: { repos: ['g/app'], roles: ['dev'] } }), entry(2, 'M-2', '提交说明写中文')]
    await pull()
    const body = readFileSync(join(dir(), 'M-1.md'), 'utf8')
    expect(body).toContain('scope: {"repos":["g/app"],"roles":["dev"]}')
    expect(body).toContain('【适用：仓库 g/app / 角色 dev】\n改库要用 Python 连测试库')
    expect(readFileSync(join(dir(), 'M-2.md'), 'utf8')).not.toContain('适用')
    const local = readLocalEntries(sb.home)
    expect(local[0]!.scope).toEqual({ repos: ['g/app'], roles: ['dev'] })
    expect(entryTitle(local[0]!)).toBe('改库要用 Python 连测试库')
    expect(parseEntryFile('x.md', body)!.text.startsWith('【适用：')).toBe(true)
  })

  it('INDEX.md 按范围分组：全队在前，其余每组一个小标题', async () => {
    c.entries = [entry(1, 'M-1', '甲', { scope: { repos: ['g/app'] } }), entry(2, 'M-2', '乙'), entry(3, 'M-3', '丙', { scope: { roles: ['dev'] } })]
    await pull()
    const index = readFileSync(join(dir(), 'INDEX.md'), 'utf8')
    expect(index.indexOf('## 全队')).toBeLessThan(index.indexOf('## 适用：仓库 g/app'))
    expect(index).toContain('## 适用：角色 dev')
    expect(index).toMatch(/## 全队\n- \[乙\]\(M-2\.md\)/)
  })

  it('合成的 remove 和 replace 一个本机没有的 key：删掉 / 当新增', async () => {
    c.entries = [entry(1, 'M-1', '甲', { scope: { repos: ['g/app'] } })]
    await pull()
    c.entries.push({ seq: 2, op: 'remove', key: 'M-1' }, { seq: 3, op: 'replace', key: 'M-9', text: '新适用的', scope: { tags: ['web'] } })
    const r = await pull()
    expect(r).toMatchObject({ applied: 1, removed: 1 })
    expect(files()).toEqual(['M-9.md'])
  })
})

describe('scopeEpoch', () => {
  it('第一次见到 scopeEpoch、本机什么都没有：只记下来，不重拉；以后没变一直增量', async () => {
    c.epoch = 'e1'
    c.entries = [entry(1, 'M-1', '甲')]
    await pull()
    expect(readMemoryState().epoch).toBe('e1')
    c.entries.push(entry(2, 'M-2', '乙'))
    await pull()
    expect(c.teamMemory.mock.calls.map(x => x[0])).toEqual([0, 1])
  })

  it('变了：从 0 整份重拉，以前不适用现在适用的写进来，现在不适用的删掉', async () => {
    c.epoch = 'e1'
    c.visible = e => e.key !== 'M-2'
    c.entries = [entry(1, 'M-1', '甲'), entry(2, 'M-2', '乙', { scope: { repos: ['g/new'] } }), entry(3, 'M-3', '丙')]
    await pull()
    expect(files()).toEqual(['M-1.md', 'M-3.md'])
    c.epoch = 'e2'
    c.visible = e => e.key !== 'M-3'
    c.teamMemory.mockClear()
    const r = await pull()
    expect(c.teamMemory.mock.calls.map(x => x[0])).toEqual([3, 0]) // 先按旧游标看到 epoch 变了，再从 0 来
    expect(files()).toEqual(['M-1.md', 'M-2.md'])
    expect(r.removed).toBe(1)
    expect(readMemoryState()).toMatchObject({ epoch: 'e2', cursor: 3 })
    expect(readFileSync(join(dir(), 'INDEX.md'), 'utf8')).not.toContain('丙')
  })

  it('升级前已经按老母舰同步过（游标 > 0、没存过 epoch），母舰开始返回 epoch：重拉一次清掉不适用的', async () => {
    c.entries = [entry(1, 'M-1', '甲'), entry(2, 'M-2', '乙')]
    await pull()
    c.epoch = 'e1'
    c.visible = e => e.key === 'M-1'
    await pull()
    expect(files()).toEqual(['M-1.md'])
  })

  it('老母舰（没有 scopeEpoch）：照旧增量，不会误删', async () => {
    c.entries = [entry(1, 'M-1', '甲')]
    await pull()
    c.entries.push(entry(2, 'M-2', '乙'))
    await pull()
    expect(c.teamMemory.mock.calls.map(x => x[0])).toEqual([0, 1])
    expect(files()).toEqual(['M-1.md', 'M-2.md'])
    expect(readMemoryState().epoch).toBeUndefined()
  })
})

describe('SessionStart 的目录按当前仓库收窄', () => {
  beforeEach(async () => {
    c.entries = [entry(1, 'M-1', '全队规则'), entry(2, 'M-2', 'app 仓库的规则', { scope: { repos: ['g/app'] } }), entry(3, 'M-3', 'web 仓库的规则', { scope: { repos: ['g/web'] } }), entry(4, 'M-4', '评审的规则', { scope: { roles: ['review'] } })]
    await pull()
  })

  it('在 g/app 里：全队的、只限角色的、g/app 的列出来，g/web 的藏起来并说明藏了几条', () => {
    const t = teamMemoryIndex(sb.home, 4096, { repo: 'g/app' })
    expect(t).toContain('全队规则')
    expect(t).toContain('评审的规则')
    expect(t).toContain('app 仓库的规则')
    expect(t).not.toContain('web 仓库的规则')
    expect(t).toContain('另有 1 条限定了其他仓库')
    expect(t).toContain('共 3 条（当前仓库 g/app）')
  })

  it('认不出当前仓库：限了仓库的都不列；不给 opts 就原样放 INDEX.md（老行为）', () => {
    const t = teamMemoryIndex(sb.home, 4096, { repo: null })
    expect(t).toContain('全队规则')
    expect(t).not.toContain('app 仓库的规则')
    expect(t).toContain('另有 2 条')
    expect(teamMemoryIndex(sb.home, 4096)).toContain('web 仓库的规则')
  })

  it('hook 的 memoryBlock 带当前仓库；说明带「适用」的只在对应范围里有效', () => {
    const block = memoryBlock(sb.home, 'g/web')!
    expect(block).toContain('web 仓库的规则')
    expect(block).not.toContain('app 仓库的规则')
    expect(block).toContain('适用')
  })
})

describe('提议带范围', () => {
  it('scope 原样交给母舰；本机目录里复制来的前缀去掉再比较和提交', async () => {
    const r = await proposeTeamMemoryText({ client: c.asClient(), config: sb.config, text: '【适用：仓库 g/app】\n改库要小心', scope: { repos: ['g/app'], tags: [] }, source: 'bot' })
    expect(r.ok).toBe(true)
    expect(c.proposeTeamMemory.mock.calls[0]![0]).toMatchObject({ text: '改库要小心', scope: { repos: ['g/app'] }, source: 'bot' })
  })

  it('已经在目录里的（带前缀存着）再提同样正文：当重复', async () => {
    c.entries = [entry(1, 'M-1', '改库要小心', { scope: { repos: ['g/app'] } })]
    await pull()
    const r = await proposeTeamMemoryText({ client: c.asClient(), config: sb.config, text: '改库要小心', source: 'person' })
    expect(r).toMatchObject({ ok: false, reason: 'exists' })
  })

  it('母舰回 BAD_SCOPE：给一句清楚的话，不当普通拒绝', async () => {
    c.nextProposal = { proposalId: 'P-9', status: 'rejected', reason: 'BAD_SCOPE' }
    const r = await proposeTeamMemoryText({ client: c.asClient(), config: sb.config, text: '甲', scope: { tags: ['Bad Tag'] }, source: 'bot' })
    expect(r).toMatchObject({ ok: false, reason: 'bad-scope' })
  })

  it('命令行 memory add --repo / --tag / --role 拆成 scope', async () => {
    const out: string[] = []
    const code = await runMemoryCommand(['add', '改库要小心', '--repo', 'g/a,g/b', '--tag', 'backend', '--role', 'dev'], { out: l => out.push(l), err: l => out.push(l) }, { client: c.asClient(), config: sb.config })
    expect(code).toBe(0)
    expect(c.proposeTeamMemory.mock.calls[0]![0]).toMatchObject({ scope: { repos: ['g/a', 'g/b'], tags: ['backend'], roles: ['dev'] }, source: 'person' })
    expect(existsSync(dir())).toBe(true)
  })
})
