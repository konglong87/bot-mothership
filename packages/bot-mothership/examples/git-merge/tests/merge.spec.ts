import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Collab } from '../../../src/collab/collab.ts'
import { confirmPhrase, mergeCommand } from '../merge.ts'
import { bot, makeCollab, makeRepo, person, reviewJson } from '../../../tests/collab/helpers.ts'

interface Env {
  c: Collab
  repo: string
  sha: string
  git: (...args: string[]) => string
}

/** 工作项 REQ-P001（负责人 alice，合并人名单 merger1）+ 本地测试仓库（MR 分支 mr/mr-1）+ 一个 mr 产物。 */
async function setup(over: Record<string, unknown> = {}): Promise<Env> {
  const { repo, sha, git } = makeRepo('mr-1')
  const c = makeCollab({ repoPath: repo, ...over })
  await c.store.put(bot('wish-dev'), { project: 'proj', workItem: 'REQ-P001', type: 'mr', content: '# MR', ref: { repo, mrId: 'mr-1', sourceSha: sha } })
  return { c, repo, sha, git }
}

const putReview = (e: Env, over: Parameters<typeof reviewJson>[0] = {}) =>
  e.c.store.put(bot('review-bot'), { project: 'proj', workItem: 'REQ-P001', type: 'review', content: reviewJson({ sourceSha: e.sha, ...over }) })

const yes = (typed?: string) => ({ confirm: async ({ expected }: { expected: string; summary: string }) => typed ?? expected })
const neverAsked = { confirm: async () => { throw new Error('不该走到二次确认') } }

const merge = (e: Env, by: string, deps = yes(), mrRef = 'mr-1') => mergeCommand(e.c, { workItem: 'REQ-P001', mrRef, by }, deps)

async function lastAudit(c: Collab) {
  return (await c.audit.read()).at(-1)!
}

describe('合并命令：拒绝路径（按检查顺序）', () => {
  it('① 不在合并人名单、也不是负责人 → NOT_AUTHORIZED（即使 review 通过了）', async () => {
    const e = await setup()
    await putReview(e)
    const r = await merge(e, 'mallory', neverAsked)
    expect(r).toMatchObject({ ok: false, outcome: 'rejected', code: 'NOT_AUTHORIZED' })
    expect(e.git('log', '--oneline', 'main')).not.toContain('Merge')
  })

  it('① 名单为空且没有负责人时，谁都不能合并', async () => {
    const e = await setup({ mergers: [], owners: {} })
    await putReview(e)
    expect((await merge(e, 'alice', neverAsked)).code).toBe('NOT_AUTHORIZED')
  })

  it('② 没有 review 产物 → NO_REVIEW', async () => {
    const e = await setup()
    expect(await merge(e, 'merger1', neverAsked)).toMatchObject({ ok: false, code: 'NO_REVIEW' })
  })

  it('② review 是别的 MR 的 → NO_REVIEW', async () => {
    const e = await setup()
    await putReview(e, { mr: 'mr-9' })
    expect((await merge(e, 'merger1', neverAsked)).code).toBe('NO_REVIEW')
  })

  it.each(['changes', 'human'])('② verdict=%s → VERDICT_NOT_PASS', async verdict => {
    const e = await setup()
    await putReview(e, { verdict })
    expect(await merge(e, 'merger1', neverAsked)).toMatchObject({ ok: false, code: 'VERDICT_NOT_PASS' })
  })

  it('② 只看最新一版 review：先 pass 后 changes，就是 changes', async () => {
    const e = await setup()
    await putReview(e)
    await putReview(e, { verdict: 'changes', findings: [{ level: 'must', text: 'x' }] })
    expect((await merge(e, 'merger1', neverAsked)).code).toBe('VERDICT_NOT_PASS')
  })

  it('② review 的 sourceSha 和 MR 当前 SHA 不一致（MR 又有新提交）→ SHA_MISMATCH', async () => {
    const e = await setup()
    await putReview(e)
    e.git('checkout', '-q', 'mr/mr-1')
    e.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', '又一个提交')
    e.git('checkout', '-q', 'main')
    const r = await merge(e, 'merger1', neverAsked)
    expect(r).toMatchObject({ ok: false, code: 'SHA_MISMATCH' })
    expect(r.reason).toContain('审核已过期')
  })

  it('② MR 分支不存在 → MR_NOT_FOUND', async () => {
    const e = await setup()
    await putReview(e, { mr: 'mr-404' })
    expect((await merge(e, 'merger1', neverAsked, 'mr-404')).code).toBe('MR_NOT_FOUND')
  })

  it('② 没配仓库路径 → REPO_NOT_CONFIGURED', async () => {
    const e = await setup()
    await putReview(e)
    const c = makeCollab()
    await c.store.put(bot('review-bot'), { project: 'proj', workItem: 'REQ-P001', type: 'review', content: reviewJson({ sourceSha: e.sha }) })
    expect((await mergeCommand(c, { workItem: 'REQ-P001', mrRef: 'mr-1', by: 'merger1' }, neverAsked)).code).toBe('REPO_NOT_CONFIGURED')
  })

  it('③ pass 了却还留着 must → UNRESOLVED_MUST；只有 suggest 不挡', async () => {
    const e = await setup()
    await putReview(e, { findings: [{ level: 'must', file: 'a.ts', line: 1, text: '没处理' }, { level: 'suggest', text: '可选' }] })
    expect(await merge(e, 'merger1', neverAsked)).toMatchObject({ ok: false, code: 'UNRESOLVED_MUST' })
    await putReview(e, { findings: [{ level: 'suggest', text: '可选' }] })
    expect((await merge(e, 'merger1')).ok).toBe(true)
  })

  it('二次确认输错 → CONFIRM_MISMATCH，不合并', async () => {
    const e = await setup()
    await putReview(e)
    for (const typed of ['确认合并', '确认合并 mr-2', 'yes', '']) {
      const r = await merge(e, 'merger1', yes(typed))
      expect(r).toMatchObject({ ok: false, code: 'CONFIRM_MISMATCH' })
    }
    expect(e.git('log', '--oneline', 'main')).not.toContain('Merge')
  })

  it('确认等待期间 MR 有了新提交 → SHA_MISMATCH，不合并', async () => {
    const e = await setup()
    await putReview(e)
    const r = await merge(e, 'merger1', {
      confirm: async ({ expected }) => {
        e.git('checkout', '-q', 'mr/mr-1')
        e.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', '趁确认时偷偷提交')
        e.git('checkout', '-q', 'main')
        return expected
      }
    })
    expect(r).toMatchObject({ ok: false, code: 'SHA_MISMATCH' })
    expect(e.git('log', '--oneline', 'main')).not.toContain('Merge')
  })

  it('本地仓库有未提交改动 → REPO_DIRTY', async () => {
    const e = await setup()
    await putReview(e)
    const { writeFileSync } = await import('node:fs')
    writeFileSync(`${e.repo}/README.md`, '脏了\n')
    expect((await merge(e, 'merger1', neverAsked)).code).toBe('REPO_DIRTY')
  })

  it('合并冲突 → MERGE_CONFLICT，已回滚', async () => {
    const e = await setup()
    // 在 main 上改同一个文件，制造冲突：MR 分支新增 feature.txt，main 也新增同名不同内容
    const { writeFileSync } = await import('node:fs')
    writeFileSync(`${e.repo}/feature.txt`, 'main 的版本\n')
    e.git('add', '.')
    e.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'main 抢先')
    await putReview(e)
    const before = e.git('rev-parse', 'main')
    const r = await merge(e, 'merger1')
    expect(r).toMatchObject({ ok: false, code: 'MERGE_CONFLICT' })
    expect(e.git('rev-parse', 'main')).toBe(before)
    expect(e.git('status', '--porcelain')).toBe('')
  })

  it('工作项不存在 → WORK_ITEM_NOT_FOUND（只留审计，没有产物）', async () => {
    const e = await setup()
    const r = await mergeCommand(e.c, { workItem: 'REQ-NOPE', mrRef: 'mr-1', by: 'merger1' }, neverAsked)
    expect(r).toMatchObject({ ok: false, code: 'WORK_ITEM_NOT_FOUND' })
    expect(r.artifactRef).toBeUndefined()
    expect(await lastAudit(e.c)).toMatchObject({ kind: 'merge.rejected', code: 'WORK_ITEM_NOT_FOUND' })
  })

  it('操作人名字不合法直接报错', async () => {
    const e = await setup()
    await expect(mergeCommand(e.c, { workItem: 'REQ-P001', mrRef: 'mr-1', by: '../x' }, neverAsked)).rejects.toMatchObject({ code: 'BAD_ID' })
  })
})

describe('合并命令：成功路径', () => {
  it('合并人名单里的人：检查全过 → 二次确认 → 合并，产出已确认的 merge 产物，写审计', async () => {
    const e = await setup()
    const rv = await putReview(e)
    let seen: { expected: string; summary: string } | undefined
    const r = await merge(e, 'merger1', { confirm: async p => ((seen = p), p.expected) })
    expect(seen?.expected).toBe(confirmPhrase('mr-1'))
    expect(seen?.expected).toBe('确认合并 mr-1')
    expect(seen?.summary).toContain('REQ-P001/review@v1')
    expect(r).toMatchObject({ ok: true, outcome: 'merged', mrId: 'mr-1', artifactRef: 'REQ-P001/merge@v1' })

    // 仓库：main 上多了一个合并提交，包含 MR 的提交，作者是下命令的人
    expect(e.git('log', '-1', '--format=%s|%an', 'main')).toBe('Merge MR mr-1 (REQ-P001), confirmed by merger1|merger1')
    expect(e.git('rev-parse', 'main')).toBe(r.mergedSha)
    expect(e.git('merge-base', '--is-ancestor', e.sha, 'main') === '').toBe(true)
    expect(readFileSync(`${e.repo}/feature.txt`, 'utf8')).toBe('feature\n')

    // merge 产物：已确认，确认人是下命令的人，内容记录前因后果
    const m = await e.c.store.find('REQ-P001', 'merge', { latest: true })
    expect(m).toMatchObject({ status: 'confirmed', confirmedBy: 'merger1', author: { kind: 'person', id: 'merger1' } })
    expect(JSON.parse(await e.c.store.content(m))).toMatchObject({ outcome: 'merged', mr: 'mr-1', by: 'merger1', targetBranch: 'main', sourceSha: e.sha, mergedSha: r.mergedSha, reviewRef: `REQ-P001/review@v${rv.version}` })

    const audit = await lastAudit(e.c)
    expect(audit).toMatchObject({ kind: 'merge.merged', actor: { kind: 'person', id: 'merger1' }, workItem: 'REQ-P001', mr: 'mr-1', mergedSha: r.mergedSha })
  })

  it('工作项负责人（不在名单里）也能合并；用 mr 产物引用也行', async () => {
    const e = await setup({ mergers: [] })
    await putReview(e)
    const r = await merge(e, 'alice', yes(), 'REQ-P001/mr@v1')
    expect(r).toMatchObject({ ok: true, mrId: 'mr-1' })
  })

  it('MR 编号带 ! 前缀、review 里的 mr 写 !1 也能对上', async () => {
    const e = await setup()
    await putReview(e, { mr: '!mr-1' })
    expect((await merge(e, 'merger1', yes(), '!mr-1')).ok).toBe(true)
  })

  it('拒绝也产出 merge 产物：草稿，只是记录，不会被当成已合并', async () => {
    const e = await setup()
    const r = await merge(e, 'merger1', neverAsked)
    expect(r).toMatchObject({ ok: false, code: 'NO_REVIEW', artifactRef: 'REQ-P001/merge@v1' })
    const m = await e.c.store.find('REQ-P001', 'merge', { latest: true })
    expect(m.status).toBe('draft')
    expect(JSON.parse(await e.c.store.content(m))).toMatchObject({ outcome: 'rejected', code: 'NO_REVIEW', by: 'merger1' })
    expect(await e.c.store.find('REQ-P001', 'merge', { latestConfirmed: true }).catch(x => x.code)).toBe('ARTIFACT_NOT_FOUND')
    expect(await lastAudit(e.c)).toMatchObject({ kind: 'merge.rejected', code: 'NO_REVIEW', actor: { id: 'merger1' } })
  })

  it('每一种拒绝都进审计，且 bot 不能通过 artifact_put 伪造 merge（由 MCP 层挡，见 mcp.spec）', async () => {
    const e = await setup()
    await merge(e, 'mallory', neverAsked)
    await putReview(e, { verdict: 'human' })
    await merge(e, 'merger1', neverAsked)
    const kinds = (await e.c.audit.read()).filter(x => x.kind === 'merge.rejected').map(x => x.code)
    expect(kinds).toEqual(['NOT_AUTHORIZED', 'VERDICT_NOT_PASS'])
  })
})
