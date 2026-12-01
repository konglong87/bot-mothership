import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { canRead, listArtifacts, readArtifact } from '../../src/collab/collab.ts'
import { CollabError, ManifestSchema, formatRef, parseRef, tryParseRef } from '../../src/collab/types.ts'
import { bot, makeCollab, person, putConfirmed, reviewJson } from './helpers.ts'

const put = (c: ReturnType<typeof makeCollab>, over: Record<string, unknown> = {}) =>
  c.store.put(bot('requirement-bot'), { project: 'proj', workItem: 'REQ-P001', type: 'requirement', content: '# 需求\n', ...over } as never)

describe('引用', () => {
  it('解析和格式化互为逆运算', () => {
    expect(parseRef('REQ-P001/requirement@v2')).toEqual({ workItem: 'REQ-P001', type: 'requirement', version: 2 })
    expect(formatRef('REQ-P001', 'design', 3)).toBe('REQ-P001/design@v3')
  })
  it.each(['REQ-P001/requirement', 'REQ-P001/requirement@2', 'REQ-P001/other@v1', '../x/requirement@v1', 'REQ/requirement@v0'])('拒绝 %s', text => {
    expect(tryParseRef(text)).toBeUndefined()
    expect(() => parseRef(text)).toThrow(CollabError)
  })
})

describe('产物写入', () => {
  it('按 <root>/<project>/<workItem>/round-<n>/<type>/v<k>/ 存放 content 和 manifest', async () => {
    const c = makeCollab()
    const m = await put(c)
    const dir = join(c.config.root, 'proj', 'REQ-P001', 'round-1', 'requirement', 'v1')
    expect(readFileSync(join(dir, 'content.md'), 'utf8')).toBe('# 需求\n')
    const onDisk = ManifestSchema.parse(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')))
    expect(onDisk).toEqual(m)
    expect(m).toMatchObject({ id: 'REQ-P001/requirement', project: 'proj', workItem: 'REQ-P001', type: 'requirement', version: 1, round: 1, status: 'draft', author: { kind: 'bot', id: 'requirement-bot' } })
    expect(m.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(m.parentVersion).toBeUndefined()
  })

  it('版本只增不改：每次写都是新版本，旧内容不动，parentVersion 指向上一版', async () => {
    const c = makeCollab()
    await put(c, { content: 'v1 内容' })
    const m2 = await put(c, { content: 'v2 内容' })
    expect(m2.version).toBe(2)
    expect(m2.parentVersion).toBe(1)
    expect(await c.store.content(await c.store.findByRef('REQ-P001/requirement@v1'))).toBe('v1 内容')
  })

  it('版本号跨轮次连续，轮次默认取当前最大轮次，也可以指定', async () => {
    const c = makeCollab()
    await put(c)
    const m2 = await put(c, { round: 2 })
    expect(m2).toMatchObject({ version: 2, round: 2 })
    const m3 = await put(c)
    expect(m3).toMatchObject({ version: 3, round: 2 })
    expect(readFileSync(join(c.config.root, 'proj', 'REQ-P001', 'round-2', 'requirement', 'v3', 'content.md'), 'utf8')).toBe('# 需求\n')
  })

  it('并发写同一类型不会撞版本号', async () => {
    const c = makeCollab()
    const all = await Promise.all(Array.from({ length: 8 }, (_, i) => put(c, { content: `c${i}` })))
    expect(all.map(m => m.version).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  it('新产物永远是 draft；工作项不能跨项目；路径不安全的编号被拒绝', async () => {
    const c = makeCollab()
    await put(c)
    await expect(put(c, { project: 'other' })).rejects.toMatchObject({ code: 'PROJECT_MISMATCH' })
    await expect(put(c, { workItem: '../evil' })).rejects.toMatchObject({ code: 'BAD_ID' })
    await expect(put(c, { content: '  ' })).rejects.toMatchObject({ code: 'EMPTY_CONTENT' })
    await expect(put(c, { parentVersion: 9 })).rejects.toMatchObject({ code: 'BAD_PARENT' })
  })

  it('mr 必须带 ref，其他类型不能带；review 必须是合法 JSON 且格式正确', async () => {
    const c = makeCollab()
    await expect(c.store.put(bot('autofix'), { project: 'proj', workItem: 'REQ-P001', type: 'mr', content: 'x' })).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    const mr = await c.store.put(bot('autofix'), { project: 'proj', workItem: 'REQ-P001', type: 'mr', content: '# MR', ref: { repo: 'r', mrId: 'mr-1', sourceSha: 'abcdef1' } })
    expect(mr.ref).toEqual({ repo: 'r', mrId: 'mr-1', sourceSha: 'abcdef1' })
    await expect(put(c, { ref: { repo: 'r', mrId: '1', sourceSha: 'abcdef1' } })).rejects.toMatchObject({ code: 'BAD_CONTENT' })

    const rv = (content: string) => c.store.put(bot('review-bot'), { project: 'proj', workItem: 'REQ-P001', type: 'review', content })
    await expect(rv('不是 json')).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    await expect(rv(JSON.stringify({ mr: 'mr-1' }))).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    await expect(rv(reviewJson({ verdict: 'maybe' }))).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    await expect(rv(reviewJson({ findings: [{ level: 'blocker', text: 'x' }] }))).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    // review 可以带 ref（MR + sourceSha），但必须和正文一致
    const withRef = (ref: Record<string, string>) => c.store.put(bot('review-bot'), { project: 'proj', workItem: 'REQ-P001', type: 'review', content: reviewJson(), ref } as never)
    await expect(withRef({ repo: 'r', mrId: 'mr-2', sourceSha: 'abcdef1234567' })).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    await expect(withRef({ repo: 'r', mrId: 'mr-1', sourceSha: 'ffffffff' })).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    expect((await withRef({ repo: 'r', mrId: '!mr-1', sourceSha: 'ABCDEF1234567' })).ref?.mrId).toBe('!mr-1')
    const ok = await rv(reviewJson({ verdict: 'changes', findings: [{ level: 'must', file: 'a.ts', line: 3, text: '空指针' }, { level: 'suggest', text: '命名' }] }))
    expect(ok.format).toBe('json')
  })
})

describe('确认规则', () => {
  it('只有 person 能确认，bot 被拒绝并写进审计', async () => {
    const c = makeCollab()
    await put(c)
    await expect(c.store.confirm(bot('requirement-bot'), 'REQ-P001/requirement@v1')).rejects.toMatchObject({ code: 'CONFIRM_DENIED' })
    expect((await c.store.findByRef('REQ-P001/requirement@v1')).status).toBe('draft')
    const audit = await c.audit.read()
    expect(audit.at(-1)).toMatchObject({ kind: 'artifact.confirm.denied', actor: { kind: 'bot', id: 'requirement-bot' } })
  })

  it('人确认后记录 confirmedBy，状态变 confirmed；不能重复确认', async () => {
    const c = makeCollab()
    await put(c)
    const m = await c.store.confirm(person('alice'), 'REQ-P001/requirement@v1')
    expect(m).toMatchObject({ status: 'confirmed', confirmedBy: 'alice' })
    expect(m.confirmedAt).toBeTruthy()
    await expect(c.store.confirm(person('alice'), 'REQ-P001/requirement@v1')).rejects.toMatchObject({ code: 'NOT_DRAFT' })
  })

  it('新版本确认后，旧的已确认版本变成 superseded', async () => {
    const c = makeCollab()
    await put(c)
    await put(c)
    await c.store.confirm(person('alice'), 'REQ-P001/requirement@v1')
    await c.store.confirm(person('alice'), 'REQ-P001/requirement@v2')
    expect((await c.store.findByRef('REQ-P001/requirement@v1'))).toMatchObject({ status: 'superseded', supersededBy: 2 })
    expect((await c.store.findByRef('REQ-P001/requirement@v2')).status).toBe('confirmed')
    expect((await c.store.find('REQ-P001', 'requirement', { latestConfirmed: true })).version).toBe(2)
    const kinds = (await c.audit.read()).map(e => e.kind)
    expect(kinds).toContain('artifact.supersede')
  })

  it('已有更新的已确认版本时，不能回头确认旧版本；已被取代的也不能确认', async () => {
    const c = makeCollab()
    await put(c)
    await put(c)
    await c.store.confirm(person('alice'), 'REQ-P001/requirement@v2')
    await expect(c.store.confirm(person('alice'), 'REQ-P001/requirement@v1')).rejects.toMatchObject({ code: 'NEWER_CONFIRMED' })
    await put(c)
    await c.store.confirm(person('alice'), 'REQ-P001/requirement@v3')
    await expect(c.store.confirm(person('alice'), 'REQ-P001/requirement@v2')).rejects.toMatchObject({ code: 'NOT_DRAFT' })
  })

  it('没有已确认版本时取最新已确认会报找不到；不同类型互不影响', async () => {
    const c = makeCollab()
    await put(c)
    await expect(c.store.find('REQ-P001', 'requirement', { latestConfirmed: true })).rejects.toMatchObject({ code: 'ARTIFACT_NOT_FOUND' })
    await putConfirmed(c, 'REQ-P001', 'design')
    expect((await c.store.find('REQ-P001', 'design', { latestConfirmed: true })).status).toBe('confirmed')
    expect((await c.store.findByRef('REQ-P001/requirement@v1')).status).toBe('draft')
  })
})

describe('读权限：下游只读已确认的版本', () => {
  it('草稿只有作者和被交接授权的 bot 能读，人和已确认版本不受限', async () => {
    const c = makeCollab()
    const draft = await put(c)
    const ref = 'REQ-P001/requirement@v1'
    expect(await canRead(c, bot('requirement-bot'), draft)).toBe(true) // 作者
    expect(await canRead(c, person('alice'), draft)).toBe(true)
    expect(await canRead(c, bot('figma-bot'), draft)).toBe(false)
    await expect(readArtifact(c, bot('figma-bot'), 'REQ-P001', 'requirement', { version: 1 })).rejects.toMatchObject({ code: 'NOT_VISIBLE' })
    expect(await listArtifacts(c, bot('figma-bot'), { workItem: 'REQ-P001' })).toEqual([])

    await c.store.confirm(person('alice'), ref)
    expect((await readArtifact(c, bot('figma-bot'), 'REQ-P001', 'requirement', { latestConfirmed: true })).content).toBe('# 需求\n')
    expect(await listArtifacts(c, bot('figma-bot'), { workItem: 'REQ-P001' })).toHaveLength(1)
  })

  it('mr 草稿通过交接授权给 review bot', async () => {
    const c = makeCollab()
    const mr = await c.store.put(bot('autofix'), { project: 'proj', workItem: 'REQ-P001', type: 'mr', content: '# MR', ref: { repo: 'r', mrId: 'mr-1', sourceSha: 'abcdef1' } })
    await expect(readArtifact(c, bot('review-bot'), 'REQ-P001', 'mr', { version: 1 })).rejects.toMatchObject({ code: 'NOT_VISIBLE' })
    await c.handoffs.create(bot('autofix'), { workItem: 'REQ-P001', trigger: 'template', source: formatRef('REQ-P001', 'mr', mr.version) })
    expect((await readArtifact(c, bot('review-bot'), 'REQ-P001', 'mr', { version: 1 })).manifest.version).toBe(1)
    expect(await readArtifact(c, bot('wish-dev'), 'REQ-P001', 'mr', { version: 1 }).catch(e => e.code)).toBe('NOT_VISIBLE')
  })
})

describe('审计', () => {
  it('写入和确认都进审计，带上调用方身份和客户端名', async () => {
    const c = makeCollab()
    await c.store.put({ actor: { kind: 'bot', id: 'requirement-bot' }, client: { name: 'ds-bot', version: '0.4.3' } }, { project: 'proj', workItem: 'REQ-P001', type: 'requirement', content: 'x' })
    await c.store.confirm(person('alice'), 'REQ-P001/requirement@v1')
    const audit = await c.audit.read()
    expect(audit.map(e => e.kind)).toEqual(['artifact.put', 'artifact.confirm'])
    expect(audit[0]).toMatchObject({ actor: { kind: 'bot', id: 'requirement-bot' }, client: { name: 'ds-bot', version: '0.4.3' }, ref: 'REQ-P001/requirement@v1' })
    expect(audit[1]).toMatchObject({ actor: { kind: 'person', id: 'alice' } })
  })

  it('JSONL 只追加：每行一条，旧行不变', async () => {
    const c = makeCollab()
    await put(c)
    const before = readFileSync(c.config.auditPath, 'utf8')
    await put(c)
    const after = readFileSync(c.config.auditPath, 'utf8')
    expect(after.startsWith(before)).toBe(true)
    expect(after.trim().split('\n')).toHaveLength(2)
  })
})
