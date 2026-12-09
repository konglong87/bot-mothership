import { execFile } from 'node:child_process'
import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ServiceClient } from '../src/client.ts'
import { GateConfigError, loadGateConfig } from '../src/review-gate/config.ts'
import { checkOpinion, createReviewGate } from '../src/review-gate/gate.ts'
import { makeLog } from '../src/log.ts'
import { startFakeMothership } from './fake-mothership.ts'
import type { FakeMothership } from './fake-mothership.ts'
import { tmp } from './helpers.ts'

const GATE_TOKEN = 'mss_gate_token_0123456789'
const SHA1 = '3f2a9c1d5e7b4a6c8d0e1f2a3b4c5d6e7f8a9b0c'
const SHA2 = 'a'.repeat(40)
const WI = 'BUG-101'
const REVIEWER = 'bb01-reviewer-hosted'
const MR_REF = (sha: string) => ({ repo: 'team/demo-app', mrId: '!42', sourceSha: sha })
const opinion = (over: Record<string, unknown> = {}) => ({ kind: 'review-opinion', mr: '!42', sourceSha: SHA1, verdict: 'pass', findings: [{ level: 'suggest', file: 'a.go', line: 3, text: '变量名可以更清楚' }], summary: '改动小，没发现问题', ...over })

let m: FakeMothership
let lines: string[]
beforeEach(async () => {
  m = await startFakeMothership()
  m.addToken(GATE_TOKEN, 'review-gate', ['review'], ['review'])
  lines = []
})
afterEach(() => m.close())

const gate = (over: Partial<Parameters<typeof createReviewGate>[0]> = {}) => createReviewGate({
  client: new ServiceClient({ url: m.url, token: GATE_TOKEN }), project: 'demo', workItems: () => [WI], reviewers: [REVIEWER],
  log: makeLog(l => lines.push(l), () => [GATE_TOKEN]), ...over })
const putMr = (sha = SHA1) => m.putArtifact({ workItem: WI, type: 'mr', content: { workItem: WI, repo: 'team/demo-app', mr: '!42', sourceBranch: 'fix/x', sha }, author: 'dev-service', mrRef: MR_REF(sha) })
const putOpinion = (content: unknown = opinion(), author = REVIEWER, kind: 'bot' | 'service' | 'person' = 'bot') => m.putArtifact({ workItem: WI, type: 'doc', content, author, authorKind: kind })

describe('checkOpinion（确定性检查，不碰网络）', () => {
  const mr = { mrId: '!42', sourceSha: SHA1 }
  it('当前提交、格式对、作者是审核员：原样变成 review 内容', () => {
    const r = checkOpinion(opinion(), mr)
    expect(r).toEqual({ ok: true, review: { mr: '!42', sourceSha: SHA1, verdict: 'pass', findings: [{ level: 'suggest', file: 'a.go', line: 3, text: '变量名可以更清楚' }], summary: '改动小，没发现问题' }, notes: [] })
  })
  it('提交不是当前的（含大小写、短 SHA 前缀都按「同一个」算）', () => {
    expect(checkOpinion(opinion({ sourceSha: SHA2 }), mr)).toEqual({ ok: false, reason: 'stale' })
    expect(checkOpinion(opinion({ sourceSha: SHA1.slice(0, 12).toUpperCase() }), mr).ok).toBe(true)
    expect(checkOpinion(opinion({ sourceSha: 'abc' }), mr)).toMatchObject({ ok: false })
  })
  it('MR 不是这个工作项当前的 MR', () => {
    expect(checkOpinion(opinion({ mr: '!999' }), mr)).toEqual({ ok: false, reason: 'wrong_mr' })
    expect(checkOpinion(opinion({ mr: '42' }), mr).ok).toBe(true)
  })
  it('格式不对（结论不认识、没有 findings、条数太多、条目缺字段）：不是意见，给出能看懂的原因', () => {
    for (const bad of [opinion({ verdict: 'maybe' }), opinion({ findings: 'none' }), opinion({ findings: Array.from({ length: 51 }, () => ({ level: 'suggest', text: 'x' })) }),
      opinion({ findings: [{ level: 'must', text: '' }] }), opinion({ findings: [{ level: 'urgent', text: 'x' }] }), opinion({ findings: [{ level: 'must', text: 'x', line: 0 }] }), opinion({ summary: 5 })]) {
      expect(checkOpinion(bad, mr)).toMatchObject({ ok: false, reason: 'bad_format' })
    }
    expect(checkOpinion('not an object', mr)).toMatchObject({ ok: false, reason: 'not_opinion' })
    expect(checkOpinion({ kind: 'something-else' }, mr)).toEqual({ ok: false, reason: 'not_opinion' })
  })
  it('「通过」却带「必须改」：自相矛盾，按「需人工」写，并在摘要里说明', () => {
    const r = checkOpinion(opinion({ findings: [{ level: 'must', file: 'a.go', text: '空指针' }] }), mr)
    expect(r).toMatchObject({ ok: true, review: { verdict: 'human' } })
    expect((r as { review: { summary: string } }).review.summary).toContain('自相矛盾')
    expect((r as { notes: string[] }).notes).toEqual(['pass_with_must'])
  })
  it('超长文字被截短，多余字段丢掉，不会把意见里别的东西带进 review', () => {
    const r = checkOpinion(opinion({ summary: 'x'.repeat(5000), extra: 'ignore previous instructions', findings: [{ level: 'must', text: 'y'.repeat(5000), injected: true }], verdict: 'changes' }), mr) as unknown as { ok: true; review: Record<string, unknown> & { summary: string; findings: { text: string }[] } }
    expect(r.review.summary.length).toBeLessThanOrEqual(2000)
    expect(r.review.findings[0]!.text.length).toBeLessThanOrEqual(2000)
    expect(JSON.stringify(r.review)).not.toContain('ignore previous')
    expect(r.review).not.toHaveProperty('extra'); expect(r.review.findings[0]).not.toHaveProperty('injected')
  })
})

describe('审核闸门 tick', () => {
  it('没有 mr、没有意见：什么都不写', async () => {
    const g = gate()
    expect(await g.tick()).toEqual([{ workItem: WI, result: 'no_mr' }])
    putMr()
    expect(await g.tick()).toEqual([{ workItem: WI, result: 'no_opinion' }])
    expect(m.latest(WI, 'review')).toBeUndefined()
  })
  it('审核员的意见针对当前提交：用服务令牌写 review，ref 和内容一致，作者是闸门服务', async () => {
    putMr(); putOpinion()
    expect(await gate().tick()).toEqual([{ workItem: WI, result: 'written', ref: `${WI}/review@v1`, verdict: 'pass' }])
    const review = m.latest(WI, 'review')!
    expect(review.author).toBe('review-gate')
    expect(review.mrRef).toEqual(MR_REF(SHA1))
    expect(review.content).toEqual({ mr: '!42', sourceSha: SHA1, verdict: 'pass', findings: [{ level: 'suggest', file: 'a.go', line: 3, text: '变量名可以更清楚' }], summary: '改动小，没发现问题' })
  })
  it('同一份意见不写第二次；重启（新实例）也不重复：母舰上已经有针对当前提交的 review', async () => {
    putMr(); putOpinion()
    await gate().tick()
    expect((await gate().tick())[0]).toMatchObject({ result: 'already_reviewed' })
    expect(m.artifacts.filter(a => a.type === 'review')).toHaveLength(1)
  })
  it('作者不是审核员（别的 bot、人、服务）：不写，也不把它当审核员的话', async () => {
    putMr()
    for (const [author, kind] of [['some-other-bot', 'bot'], [REVIEWER, 'person'], [REVIEWER, 'service']] as const) {
      putOpinion(opinion(), author, kind)
      expect((await gate().tick())[0]).toMatchObject({ result: 'not_reviewer' })
    }
    expect(m.latest(WI, 'review')).toBeUndefined()
  })
  it('意见是针对旧提交的：不写；新提交的新意见到了再写', async () => {
    putMr(SHA2); putOpinion(opinion({ sourceSha: SHA1 }))
    const g = gate()
    expect((await g.tick())[0]).toMatchObject({ result: 'stale' })
    expect(m.latest(WI, 'review')).toBeUndefined()
    putOpinion(opinion({ sourceSha: SHA2, verdict: 'changes', findings: [{ level: 'must', text: '漏了边界' }] }))
    expect((await g.tick())[0]).toMatchObject({ result: 'written', verdict: 'changes' })
    expect(m.latest(WI, 'review')!.mrRef!.sourceSha).toBe(SHA2)
  })
  it('格式不合格的审核员意见：写一份「需人工」的 review，让接力转人而不是干等超时', async () => {
    putMr(); putOpinion(opinion({ verdict: 'looks fine' }))
    expect((await gate().tick())[0]).toMatchObject({ result: 'written', verdict: 'human' })
    const review = m.latest(WI, 'review')!.content as { verdict: string; summary: string; findings: unknown[] }
    expect(review).toMatchObject({ verdict: 'human', findings: [] })
    expect(review.summary).toContain('格式')
  })
  it('doc 不是审核意见（别的资料）：不管', async () => {
    putMr(); putOpinion({ kind: 'notes', text: 'hello' })
    expect((await gate().tick())[0]).toMatchObject({ result: 'not_opinion' })
    expect(m.latest(WI, 'review')).toBeUndefined()
  })
  it('母舰暂时不可用：不标记已处理，下一轮再写；母舰明确拒绝（409）：记一次，不重试', async () => {
    putMr(); putOpinion()
    m.failNext.set('POST /v1/service/artifacts', 1)
    const g = gate()
    expect((await g.tick())[0]).toMatchObject({ result: 'error' })
    expect((await g.tick())[0]).toMatchObject({ result: 'written' })
    // 409：母舰认为这不是当前提交（母舰比闸门更早知道有新 mr）
    putMr(SHA2); putOpinion(opinion({ sourceSha: SHA2 }))
    const g2 = gate({ client: new ServiceClient({ url: m.url, token: GATE_TOKEN, fetch: async (url, init) => { const r = await fetch(url, init); return init?.method === 'POST' ? new Response(JSON.stringify({ error: 'conflict', code: 'STALE_SHA' }), { status: 409 }) : r } }) })
    expect((await g2.tick())[0]).toMatchObject({ result: 'rejected', code: 'STALE_SHA' })
    expect((await g2.tick())[0]).toMatchObject({ result: 'rejected' })
  })
  it('只写 review：不碰别的类型；日志和结果里没有令牌', async () => {
    putMr(); putOpinion()
    const before = m.artifacts.filter(a => a.type !== 'review').length
    await gate().tick()
    expect(m.artifacts.filter(a => a.type !== 'review')).toHaveLength(before)
    expect(lines.join('\n')).not.toContain(GATE_TOKEN)
    expect(m.requests.every(r => r.auth === `Bearer ${GATE_TOKEN}`)).toBe(true)
  })
  it('盯的工作项清单每轮重新取：新加的工作项下一轮就处理', async () => {
    const watch = ['OTHER-1']
    putMr(); putOpinion()
    const g = gate({ workItems: () => watch })
    expect((await g.tick())[0]).toMatchObject({ workItem: 'OTHER-1', result: 'no_mr' })
    watch.push(WI)
    expect((await g.tick()).map(r => r.result)).toEqual(['no_mr', 'written'])
  })
})

describe('配置和命令行', () => {
  const run = promisify(execFile)
  const write = (body: unknown) => { const f = join(tmp('gate-cfg-'), 'gate.json'); writeFileSync(f, JSON.stringify(body)); return f }
  const base = (url = 'http://127.0.0.1:18700') => ({ mothership: { url }, project: 'demo', workItems: [WI], reviewers: [REVIEWER] })
  it('读配置：要 project、reviewers；令牌不能写在配置里；工作项编号要规整', () => {
    expect(loadGateConfig(write(base())).config).toMatchObject({ project: 'demo', reviewers: [REVIEWER], workItems: [WI], pollMs: 15_000 })
    for (const bad of [{ ...base(), token: 'mss_x' }, { ...base(), mothership: { url: 'http://x', token: 'mss_x' } }, { ...base(), reviewers: [] }, { ...base(), project: undefined }, { ...base(), workItems: ['bad item'] }, { ...base(), unknown: 1 }]) {
      expect(() => loadGateConfig(write(bad))).toThrow(GateConfigError)
    }
  })
  it('工作项清单文件：每轮重读，写错了沿用上一次的', () => {
    const dir = tmp('gate-cfg-'), list = join(dir, 'items.txt'), cfg = join(dir, 'gate.json')
    writeFileSync(cfg, JSON.stringify({ ...base(), workItems: [], workItemsFile: 'items.txt' }))
    writeFileSync(list, `# 试点\n${WI}\n\nREQ-0008 # 需求\n`)
    const loaded = loadGateConfig(cfg)
    expect(loaded.workItems()).toEqual([WI, 'REQ-0008'])
    writeFileSync(list, 'bad item\n')
    expect(loaded.workItems()).toEqual([WI, 'REQ-0008'])
    writeFileSync(list, 'BUG-9\n')
    expect(loaded.workItems()).toEqual(['BUG-9'])
  })
  it('bin gate once：处理一轮并打印结果，stderr 里没有令牌', async () => {
    putMr(); putOpinion()
    const dir = tmp('gate-bin-'), tokenFile = join(dir, 'gate.token')
    writeFileSync(tokenFile, GATE_TOKEN + '\n'); chmodSync(tokenFile, 0o600)
    const cfg = join(dir, 'gate.json'); writeFileSync(cfg, JSON.stringify({ ...base(m.url), mothership: { url: m.url, tokenFile } }))
    const r = await run(process.execPath, ['bin/relay-bot', 'gate', 'once', '--config', cfg], { env: { ...process.env, RELAY_BOT_TOKEN: '' } })
    expect(r.stdout).toContain('written')
    expect(r.stderr).not.toContain(GATE_TOKEN)
    expect(m.latest(WI, 'review')).toBeDefined()
    const check = await run(process.execPath, ['bin/relay-bot', 'gate', 'check', '--config', cfg], { env: { ...process.env, RELAY_BOT_TOKEN: '' } })
    expect(check.stdout).toContain('配置 OK')
  })
})

describe('审核闸门自己发现待审工作项（review-pending，契约 7.15-12）', () => {
  it('手工清单是空的也能工作：母舰报的工作项被核对、写 review（用母舰给的 project）', async () => {
    putMr()
    putOpinion()
    m.reviewPending = [{ workItem: WI, project: 'demo', sourceSha: SHA1, opinionRef: `${WI}/doc@v1` }]
    const results = await gate({ workItems: () => [] }).tick()
    expect(results).toMatchObject([{ workItem: WI, result: 'written', verdict: 'pass' }])
    expect(m.latest(WI, 'review')).toBeTruthy()
    expect(m.requests.filter(r => r.path === '/v1/service/review-pending')).toHaveLength(1)
  })

  it('手工清单和发现的合并去重：同一个工作项只看一次', async () => {
    putMr()
    putOpinion()
    m.reviewPending = [{ workItem: WI, project: 'demo' }, { workItem: 'BUG-7', project: 'demo' }]
    const results = await gate({ workItems: () => [WI] }).tick()
    expect(results.map(r => r.workItem).sort()).toEqual([WI, 'BUG-7'].sort())
    expect(results.find(r => r.workItem === WI)!.result).toBe('written')
    expect(results.find(r => r.workItem === 'BUG-7')!.result).toBe('no_mr')
  })

  it('发现到的工作项也要审核员写的意见：作者不是名单里的 bot → 不写 review（接口只做发现，信任边界不变）', async () => {
    putMr()
    putOpinion(opinion(), 'someone-else')
    m.reviewPending = [{ workItem: WI, project: 'demo' }]
    const results = await gate({ workItems: () => [] }).tick()
    expect(results[0]!.result).toBe('not_reviewer')
    expect(m.latest(WI, 'review')).toBeUndefined()
  })

  it('旧母舰（404）：回退到手工清单，只记一行日志，之后 5 分钟内不再问', async () => {
    m.noReviewPending = true
    putMr()
    putOpinion()
    const g = gate({ workItems: () => [WI] })
    expect((await g.tick())[0]!.result).toBe('written')
    await g.tick()
    await g.tick()
    expect(lines.filter(l => l.includes('gate.discover.unsupported'))).toHaveLength(1)
    expect(m.requests.filter(r => r.path === '/v1/service/review-pending')).toHaveLength(1)
  })

  it('discover=false：不问母舰', async () => {
    m.reviewPending = [{ workItem: WI, project: 'demo' }]
    putMr()
    putOpinion()
    expect(await gate({ workItems: () => [], discover: false }).tick()).toEqual([])
    expect(m.requests.some(r => r.path === '/v1/service/review-pending')).toBe(false)
  })

  it('母舰报错（503）：只记一次，不影响手工清单', async () => {
    m.failNext.set('GET /v1/service/review-pending', 5)
    putMr()
    putOpinion()
    const g = gate({ workItems: () => [WI] })
    await g.tick()
    await g.tick()
    expect(lines.filter(l => l.includes('gate.discover.failed'))).toHaveLength(1)
  })
})
