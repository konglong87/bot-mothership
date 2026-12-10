import { describe, expect, it } from 'vitest'
import { confirmAndRoute, routeAfterPut } from '../../src/collab/collab.ts'
import type { Collab } from '../../src/collab/collab.ts'
import { checkBrief, decideRequirementGate, recheckRequirement, reqGateGateView, reqGateView, submitCheck, waiveProblem } from '../../src/collab/req-gate.ts'
import { decideGate } from '../../src/collab/relay.ts'
import type { Ctx } from '../../src/collab/types.ts'
import { GATE_SAMPLES } from '../../src/vendor/req-gate/index.ts'
import { bot, makeCollab, person } from './helpers.ts'

const good = GATE_SAMPLES.find(s => s.name === '合格')!
const WI = 'REQ-G001'
const reply = (problems: unknown[] = [], extra: Record<string, unknown> = {}): string => '```json\n' + JSON.stringify({ problems, conflict_check: { status: 'checked', note: '已核对' }, summary: '一句话', ...extra }) + '\n```'
const CLEAN = reply()
const AMBIGUOUS = { kind: 'ambiguity', quotes: ['文件名为「订单列表_年月日.xlsx」'], explanation: '格式没说清', fix: '写明' }

interface Note { to: string; text: string; workItem: string }

function rig(over: Record<string, unknown> = {}) {
  const c = makeCollab({ bots: { requirement: ['product-bot'], design: ['figma-bot'], dev: ['dev-bot'], review: ['review-bot'], req_review: ['checker-bot'] }, owners: { [WI]: 'alice' }, reqGate: { enabled: true }, ...over } as never)
  const notes: Note[] = []
  c.reqGate.notify = async (to, text, workItem) => void notes.push({ to: `${to.kind}:${to.id}`, text, workItem })
  return { c, notes }
}

const put = (c: Collab, over: Record<string, unknown> = {}, author: Ctx = bot('product-bot')) =>
  c.store.put(author, { project: 'proj', workItem: WI, type: 'requirement', content: good.text, instructor: 'alice', transcript: good.transcript, ...over } as never)

/** 提交 → 母舰派检查 → 返回检查交接和检查记录。 */
async function submit(c: Collab, over: Record<string, unknown> = {}, author?: Ctx) {
  const m = await put(c, over, author)
  const route = await routeAfterPut(c, bot('product-bot'), m)
  return { m, route, ref: `${WI}/requirement@v${m.version}` }
}

const handoffOf = async (c: Collab) => (await c.handoffs.list({ workItem: WI })).filter(h => h.reqCheck).at(-1)!

describe('需求门禁：没启用 / 没有指示人', () => {
  it('没启用：提交没有任何门禁动作，确认和以前完全一样', async () => {
    const { c } = rig({ reqGate: { enabled: false } })
    const { route, ref } = await submit(c)
    expect(route).toBeUndefined()
    expect(await c.handoffs.list({ workItem: WI })).toEqual([])
    expect((await c.store.confirm(person('alice'), ref)).status).toBe('confirmed')
  })

  it('没有指示人：不开关卡、不派检查，直接转人；人可以按老办法确认', async () => {
    const { c, notes } = rig()
    const { route, ref } = await submit(c, { instructor: undefined, transcript: undefined })
    expect(route?.reqGate).toMatchObject({ result: 'human' })
    expect(await c.handoffs.list({ workItem: WI })).toEqual([])
    expect(notes).toEqual([{ to: 'person:alice', text: expect.stringContaining('没有指示人'), workItem: WI }])
    expect((await c.store.confirm(person('alice'), ref)).status).toBe('confirmed')
  })

  it('instructor / transcript 只有 requirement 能带，格式要对', async () => {
    const { c } = rig()
    await expect(c.store.put(bot('product-bot'), { project: 'proj', workItem: WI, type: 'design', content: 'x', instructor: 'alice' })).rejects.toMatchObject({ code: 'BAD_CONTENT' })
    await expect(put(c, { instructor: 'a b' })).rejects.toMatchObject({ code: 'BAD_INPUT' })
    await expect(put(c, { transcript: [{ speaker: 'human' }] })).rejects.toMatchObject({ code: 'BAD_INPUT' })
  })
})

describe('需求门禁：提交即检查', () => {
  it('提交 → 强制派 req_review 角色的检查员；草稿它读得到；说明里有清单和写死的规则，没有对话记录', async () => {
    const { c } = rig()
    const { route, m } = await submit(c)
    expect(route).toMatchObject({ result: 'created', reqGate: { result: 'created' } })
    const h = await handoffOf(c)
    expect(h).toMatchObject({ state: 'routed', assignee: { kind: 'bot', id: 'checker-bot', role: 'req_review' }, artifactRefs: [`${WI}/requirement@v1`] })
    expect(h.reqCheck).toMatchObject({ ref: `${WI}/requirement@v1`, contentHash: m.contentHash })
    // 草稿本来不能交给 bot，这里是例外；检查员凭交接里的引用读得到终稿
    const { readArtifact } = await import('../../src/collab/collab.ts')
    expect((await readArtifact(c, bot('checker-bot'), WI, 'requirement', { version: 1 })).content).toBe(good.text)
    const brief = await checkBrief(c, bot('checker-bot'), h.id)
    expect(brief.instructions).toContain('固定规则（不可修改）')
    expect(brief.instructions).toContain('conflict_check')
    expect(brief.input).toContain(good.text.split('\n')[0]!)
    expect(JSON.stringify(brief)).not.toContain('老板在饭桌上') // 对话记录不给检查员
    expect(brief.input).not.toContain(good.transcript[0]!.text)
  })

  it('只有被派到的那个 bot 能领说明、交结果', async () => {
    const { c } = rig()
    await submit(c)
    const h = await handoffOf(c)
    await expect(checkBrief(c, bot('review-bot'), h.id)).rejects.toMatchObject({ code: 'NOT_ALLOWED' })
    await expect(submitCheck(c, bot('product-bot'), h.id, CLEAN)).rejects.toMatchObject({ code: 'NOT_ALLOWED' })
    await expect(checkBrief(c, person('alice'), h.id)).rejects.toMatchObject({ code: 'NOT_ALLOWED' })
    await expect(checkBrief(c, bot('checker-bot'), (await c.handoffs.list({ workItem: WI }))[0]!.id.replace(/\d+$/, '99'))).rejects.toBeDefined()
  })

  it('检查员只能是 hosted 的：有候选但都不是 hosted → 没有检查员，需求不能确认，装上后可以重新检查', async () => {
    const { c, notes } = rig()
    c.handoffs.dispatch = { roster: async () => ({ req_review: [{ id: 'checker-bot', online: true, hosted: false }] }) }
    const { route, ref } = await submit(c)
    expect(route?.reqGate).toMatchObject({ result: 'blocked' })
    expect(notes.map(n => n.to).sort()).toEqual(['bot:product-bot', 'person:alice'])
    await expect(c.store.confirm(person('alice'), ref)).rejects.toMatchObject({ code: 'REQ_GATE_REQUIRED' })
    expect((await c.reqGate.checks.listIn('proj', WI))[0]).toMatchObject({ state: 'no_checker' })
    c.handoffs.dispatch = { roster: async () => ({ req_review: [{ id: 'checker-bot', online: true, hosted: true }] }) }
    expect(await recheckRequirement(c, person('alice'), WI)).toMatchObject({ result: 'created' })
    expect((await handoffOf(c)).assignee.id).toBe('checker-bot')
    await expect(recheckRequirement(c, bot('checker-bot'), WI)).rejects.toMatchObject({ code: 'NOT_ALLOWED' })
  })

  it('0.8.0 的「没有可派的 bot 就派给服务」不适用于检查：配置了 req_review 服务也不派，当作没有检查员', async () => {
    const { c } = rig({ services: { req_review: ['some-service'] } })
    c.handoffs.dispatch = { roster: async () => ({ req_review: [{ id: 'checker-bot', online: true, hosted: false }] }) }
    const { route } = await submit(c)
    expect(route?.reqGate).toMatchObject({ result: 'blocked' })
    expect((await c.reqGate.checks.listIn('proj', WI))[0]).toMatchObject({ state: 'no_checker' })
    expect(await c.handoffs.list({ workItem: WI })).toEqual([])
  })

  it('只有链接、没有内容副本：没有可检查的正文，也不能确认', async () => {
    const { c } = rig()
    const m = await c.store.put(bot('product-bot'), { project: 'proj', workItem: WI, type: 'requirement', link: { url: 'https://docs.example.com/a' }, instructor: 'alice' })
    expect(await routeAfterPut(c, bot('product-bot'), m)).toMatchObject({ reqGate: { result: 'blocked' } })
    await expect(c.store.confirm(person('alice'), `${WI}/requirement@v1`)).rejects.toMatchObject({ code: 'REQ_GATE_REQUIRED' })
    // 附上内容副本就能检查（检查的是副本）
    const m2 = await c.store.put(bot('product-bot'), { project: 'proj', workItem: WI, type: 'requirement', link: { url: 'https://docs.example.com/a' }, snapshot: { content: good.text }, instructor: 'alice', transcript: good.transcript })
    expect(await routeAfterPut(c, bot('product-bot'), m2)).toMatchObject({ reqGate: { result: 'created' } })
  })
})

describe('需求门禁：交结果、出报告', () => {
  it('没问题：开 requirement 关卡等指示人；直接确认不行；bot、服务、桥、自动放行都不行', async () => {
    const { c, notes } = rig()
    const { ref } = await submit(c)
    const h = await handoffOf(c)
    const out = await submitCheck(c, bot('checker-bot'), h.id, CLEAN)
    expect(out).toMatchObject({ verdict: 'clean', gateId: `GT-${WI}-1` })
    expect((await c.handoffs.get(h.id)).state).toBe('done')
    const gate = await c.relay.gates.get(`GT-${WI}-1`)
    expect(gate).toMatchObject({ kind: 'requirement', state: 'pending', auto: false, instructor: 'alice', requirementRef: ref, sha: (await c.store.findByRef(ref)).contentHash })
    expect(notes.at(-1)).toMatchObject({ to: 'person:alice', text: expect.stringContaining('GT-REQ-G001-1') })
    // 检查员不能重复交
    await expect(submitCheck(c, bot('checker-bot'), h.id, CLEAN)).rejects.toMatchObject({ code: 'CHECK_NOT_ACTIVE' })
    // 关卡没过之前不能直接确认
    await expect(c.store.confirm(person('alice'), ref)).rejects.toMatchObject({ code: 'REQ_GATE_REQUIRED' })
    await expect(confirmAndRoute(c, person('alice'), ref)).rejects.toMatchObject({ code: 'REQ_GATE_REQUIRED' })
    // 只有人、只有指示人本人
    await expect(decideRequirementGate(c, bot('product-bot'), gate.id, 'approve')).rejects.toMatchObject({ code: 'GATE_DENIED' })
    await expect(decideRequirementGate(c, { actor: { kind: 'service', id: 'bridge' } }, gate.id, 'approve')).rejects.toMatchObject({ code: 'GATE_DENIED' })
    await expect(decideRequirementGate(c, person('alice'), gate.id, 'approve', undefined, { via: { service: 'dingtalk', channel: 'dingtalk', actor: 'alice' } })).rejects.toMatchObject({ code: 'GATE_DENIED' })
    await expect(decideGate(c, person('alice'), gate.id, 'approve')).rejects.toMatchObject({ code: 'GATE_DENIED' }) // 接力的关卡通道（桥）不能确认
    // 永远不能自动放行：无人值守规则、系统身份都拒绝
    await expect(c.relay.gates.decide(gate.id, { state: 'confirmed', decidedBy: 'auto:unattended', autoRule: 'unattended' })).rejects.toMatchObject({ code: 'GATE_NO_AUTO' })
    await expect(c.relay.gates.decide(gate.id, { state: 'confirmed', decidedBy: 'router' })).rejects.toMatchObject({ code: 'GATE_NO_AUTO' })
    expect((await c.relay.gates.get(gate.id)).state).toBe('pending')
  })

  it('指示人确认 → 关卡 confirmed、需求 confirmed、走现有路由交给设计；别人代确认要写理由', async () => {
    const { c } = rig({ autoRoute: { onConfirm: true } })
    await submit(c)
    await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, CLEAN)
    await expect(decideRequirementGate(c, person('bob'), `GT-${WI}-1`, 'approve')).rejects.toMatchObject({ code: 'REASON_REQUIRED' })
    const out = await decideRequirementGate(c, person('alice'), `GT-${WI}-1`, 'approve')
    expect(out.gate).toMatchObject({ state: 'confirmed', decidedBy: 'alice' })
    expect(out.manifest).toMatchObject({ status: 'confirmed', confirmedBy: 'alice' })
    expect(out.route).toMatchObject({ result: 'created' })
    expect((await c.handoffs.list({ workItem: WI })).find(h => h.assignee.role === 'design')).toBeDefined()
    await expect(decideRequirementGate(c, person('alice'), `GT-${WI}-1`, 'approve')).rejects.toMatchObject({ code: 'GATE_NOT_PENDING' })
  })

  it('别人（管理员）代指示人确认：写了理由就行，记进关卡和审计', async () => {
    const { c } = rig()
    await submit(c)
    await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, CLEAN)
    const out = await decideRequirementGate(c, person('root'), `GT-${WI}-1`, 'approve', '指示人出差，电话里确认过')
    expect(out.gate).toMatchObject({ decidedBy: 'root', reason: '代指示人 alice：指示人出差，电话里确认过' })
    expect((await c.audit.read()).find(e => e.kind === 'reqgate.gate.approve')).toMatchObject({ onBehalfOf: 'alice' })
  })

  it('驳回要写理由，理由交回写需求的 bot；需求保持草稿', async () => {
    const { c, notes } = rig()
    const { ref } = await submit(c)
    await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, CLEAN)
    await expect(decideRequirementGate(c, person('alice'), `GT-${WI}-1`, 'reject')).rejects.toMatchObject({ code: 'REASON_REQUIRED' })
    await decideRequirementGate(c, person('alice'), `GT-${WI}-1`, 'reject', '权限那条还要再想想')
    expect(notes.at(-1)).toMatchObject({ to: 'bot:product-bot', text: expect.stringContaining('权限那条还要再想想') })
    expect((await c.store.findByRef(ref)).status).toBe('draft')
  })

  it('有问题：引用对上原文的留下，对不上的丢掉；交回写需求的 bot；不开关卡', async () => {
    const { c, notes } = rig()
    await submit(c)
    const fake = { kind: 'contradiction', quotes: ['原文里没有的一句话'], explanation: '编的', fix: '' }
    const out = await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, reply([AMBIGUOUS, fake]))
    expect(out).toMatchObject({ verdict: 'problems', report: { dropped: 1, problems: [{ kind: 'ambiguity' }] } })
    expect(out.gateId).toBeUndefined()
    expect(await c.relay.gates.listIn('proj', WI)).toEqual([])
    const toBot = notes.find(n => n.to === 'bot:product-bot')!
    expect(toBot.text).toContain('[表述含糊]')
    expect(toBot.text).toContain(out.report.problems[0]!.id)
    expect(notes.find(n => n.to === 'person:alice')!.text).toContain('逐条问你')
  })

  it('检查员的结果读不出来：报错让它重发，检查还在等；重发对了就出报告', async () => {
    const { c } = rig()
    await submit(c)
    const h = await handoffOf(c)
    await expect(submitCheck(c, bot('checker-bot'), h.id, '我觉得没问题')).rejects.toMatchObject({ code: 'BAD_RESULT' })
    expect((await c.reqGate.checks.listIn('proj', WI))[0]?.state).toBe('dispatched')
    expect((await submitCheck(c, bot('checker-bot'), h.id, CLEAN)).verdict).toBe('clean')
  })

  it('程序检查：转写走样（原话在对话里找不到）的需求，检查员说没问题也过不了', async () => {
    const { c } = rig()
    const forged = good.text.replace('人的原话「导出当前筛选条件下的全部订单」', '人的原话「老板在饭桌上说过全部导出」')
    await submit(c, { content: forged })
    const out = await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, CLEAN)
    expect(out.verdict).toBe('problems')
    expect(out.report.program.map(p => p.code)).toEqual(['source_quote_not_found'])
    expect(out.gateId).toBeUndefined()
  })

  it('程序检查：没附对话记录，标了「人的原话」的核对不了', async () => {
    const { c } = rig()
    await submit(c, { transcript: undefined })
    const out = await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, CLEAN)
    expect(out.report.program.map(p => p.code)).toContain('no_transcript')
  })
})

describe('需求门禁：人说「不改」', () => {
  async function withProblem() {
    const t = rig()
    await submit(t.c)
    const out = await submitCheck(t.c, bot('checker-bot'), (await handoffOf(t.c)).id, reply([AMBIGUOUS]))
    return { ...t, problemId: out.report.problems[0]!.id }
  }

  it('产品 bot 转述：要附人的原话，对话里核对；记完没有别的问题，关卡直接打开，不用交新版本', async () => {
    const { c, problemId } = await withProblem()
    await expect(waiveProblem(c, bot('product-bot'), { workItem: WI, problemId, reason: '年月日就是 20261209' })).rejects.toMatchObject({ code: 'HUMAN_QUOTE_REQUIRED' })
    await expect(waiveProblem(c, bot('other-bot'), { workItem: WI, problemId, reason: '年月日就是 20261209', humanQuote: '按建议就行' })).rejects.toMatchObject({ code: 'NOT_ALLOWED' })
    await expect(waiveProblem(c, bot('product-bot'), { workItem: WI, problemId: 'P-00000000', reason: '年月日就是 20261209', humanQuote: '按建议就行' })).rejects.toMatchObject({ code: 'PROBLEM_NOT_FOUND' })
    const out = await waiveProblem(c, bot('product-bot'), { workItem: WI, problemId, reason: '年月日就是 20261209', humanQuote: '文件名带日期就行，按你的建议。' })
    expect(out).toMatchObject({ verdict: 'clean', gateId: `GT-${WI}-1`, waiver: { via: 'bot', humanQuoteVerified: true } })
    const view = (await reqGateView(c, 'proj', WI)) as { latest: { report: { waived: Array<{ waiver: { reason: string } }> } } }
    expect(view.latest.report.waived[0]?.waiver.reason).toBe('年月日就是 20261209')
  })

  it('人的原话在对话里找不到：照记，但报告里标「没核对上」，人确认时看得到', async () => {
    const { c, problemId } = await withProblem()
    const out = await waiveProblem(c, bot('product-bot'), { workItem: WI, problemId, reason: '先不管', humanQuote: '这句话对话里没有' })
    expect(out.waiver.humanQuoteVerified).toBe(false)
  })

  it('人自己记：不需要原话；下一个版本里同一个问题（引用片段短一点也认得）不再提，理由还在报告里', async () => {
    const { c, problemId } = await withProblem()
    await waiveProblem(c, person('alice'), { workItem: WI, problemId, reason: '就这样' })
    await decideRequirementGate(c, person('alice'), `GT-${WI}-1`, 'reject', '再改一处')
    await submit(c, { content: `${good.text}\n补充说明：无。` })
    const out = await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, reply([{ ...AMBIGUOUS, quotes: ['订单列表_年月日.xlsx'] }]))
    expect(out.verdict).toBe('clean')
    expect(out.report.waived).toHaveLength(1)
  })

  it('程序检查的问题不能说「不改」（要改文档）', async () => {
    const t = rig()
    await submit(t.c, { transcript: undefined })
    await submitCheck(t.c, bot('checker-bot'), (await handoffOf(t.c)).id, CLEAN)
    await expect(waiveProblem(t.c, person('alice'), { workItem: WI, problemId: 'P-abcdef12', reason: '不改了吧' })).rejects.toMatchObject({ code: 'PROBLEM_NOT_FOUND' })
  })

  it('不设轮数上限：改了又检、检了又改，一直可以', async () => {
    const { c } = rig()
    for (let i = 0; i < 6; i++) {
      await submit(c, { content: `${good.text}\n第 ${i + 1} 次补充：无。` })
      const out = await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, reply([{ ...AMBIGUOUS, quotes: [`第 ${i + 1} 次补充：无。`] }]))
      expect(out.verdict).toBe('problems')
    }
    expect((await c.reqGate.checks.listIn('proj', WI)).filter(k => k.report)).toHaveLength(6) // 旧版本的检查变成「已作废」，报告还留着
  })
})

describe('需求门禁：内容变了，旧的作废', () => {
  it('新版本到了：旧检查作废、旧交接取消、待确认的旧关卡作废；旧关卡不能再确认；检查员交旧版本的结果被拒', async () => {
    const { c } = rig()
    await submit(c)
    const h1 = await handoffOf(c)
    await submit(c, { content: `${good.text}\n补充说明：无。` })
    expect((await c.handoffs.get(h1.id)).state).toBe('cancelled')
    await expect(submitCheck(c, bot('checker-bot'), h1.id, CLEAN)).rejects.toMatchObject({ code: expect.stringMatching(/CHECK_SUPERSEDED|ILLEGAL|CHECK_NOT_ACTIVE/) })
    const [k1, k2] = await c.reqGate.checks.listIn('proj', WI)
    expect([k1?.state, k2?.state]).toEqual(['superseded', 'dispatched'])
    // 第二版出了关卡，第三版再来，第二版的关卡作废
    await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, CLEAN)
    expect((await c.relay.gates.get(`GT-${WI}-1`)).state).toBe('pending')
    await submit(c, { content: `${good.text}\n再补充一句：无。` })
    expect(await c.relay.gates.get(`GT-${WI}-1`)).toMatchObject({ state: 'superseded', reason: '需求已更新到 v3' })
    await expect(decideRequirementGate(c, person('alice'), `GT-${WI}-1`, 'approve')).rejects.toMatchObject({ code: 'STALE_SHA' })
  })

  it('已确认的需求改了一个字：新版本提交后，旧的确认作废（superseded），要重新检查、重新确认', async () => {
    const { c } = rig()
    await submit(c)
    await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, CLEAN)
    await decideRequirementGate(c, person('alice'), `GT-${WI}-1`, 'approve')
    expect((await c.store.find(WI, 'requirement', { version: 1 })).status).toBe('confirmed')
    const { ref } = await submit(c, { content: good.text.replace('xlsx', 'xls') })
    expect((await c.store.find(WI, 'requirement', { version: 1 })).status).toBe('superseded')
    expect((await c.store.find(WI, 'requirement', { version: 1 })).supersededByRef).toBe(ref)
    await expect(c.store.confirm(person('alice'), ref)).rejects.toMatchObject({ code: 'REQ_GATE_REQUIRED' })
    // 上一版的关卡（针对旧内容）不能拿来确认新版本
    expect((await c.relay.gates.get(`GT-${WI}-1`)).state).toBe('confirmed')
  })

  it('关卡绑内容哈希：关卡的哈希和需求现在的哈希对不上就不让确认', async () => {
    const { c } = rig()
    await submit(c)
    await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, CLEAN)
    // 模拟关卡被篡改：把关卡的 sha 改成别的
    const gate = await c.relay.gates.get(`GT-${WI}-1`)
    const { writeFile } = await import('node:fs/promises')
    const { join } = await import('node:path')
    await writeFile(join(c.store.workItemDir('proj', WI), 'gates', `${gate.id}.json`), JSON.stringify({ ...gate, sha: 'f'.repeat(64) }))
    await expect(decideRequirementGate(c, person('alice'), gate.id, 'approve')).rejects.toMatchObject({ code: 'STALE_SHA' })
  })
})

describe('需求门禁：后台看的', () => {
  it('工作项详情的检查记录；关卡详情有终稿、和上一版的差异、报告', async () => {
    const { c } = rig()
    await submit(c)
    await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, reply([AMBIGUOUS]))
    await submit(c, { content: good.text.replace('xlsx', 'xls') })
    await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, CLEAN)
    const view = (await reqGateView(c, 'proj', WI)) as { checks: Array<{ state: string; verdict: string | null }>; latest: { version: number } }
    expect(view.checks.map(k => `${k.state}/${k.verdict}`)).toEqual(['superseded/problems', 'reported/clean']) // 旧版本的检查作废了，报告还留着
    expect(view.latest.version).toBe(2)
    const g = (await reqGateGateView(c, await c.relay.gates.get(`GT-${WI}-1`)))!
    expect(g).toMatchObject({ ref: `${WI}/requirement@v2`, instructor: 'alice', transcript: { turns: good.transcript.length }, previous: { ref: `${WI}/requirement@v1` } })
    expect((g.diff as Array<{ op: string; text: string }>).filter(l => l.op !== 'same').map(l => l.op)).toEqual(['del', 'add'])
    expect(g.text).toContain('xls')
    expect((g.report as { verdict: string }).verdict).toBe('clean')
    expect(await reqGateGateView(c, { ...(await c.relay.gates.get(`GT-${WI}-1`)), kind: 'merge' })).toBeUndefined()
  })

  it('对话记录不通过读接口给 bot：manifest 只带哈希和大小', async () => {
    const { c } = rig()
    const { m } = await submit(c)
    expect(m.transcript).toMatchObject({ turns: good.transcript.length })
    expect(JSON.stringify(m)).not.toContain(good.transcript[0]!.text)
    expect((await c.store.transcriptOf(m))?.[0]?.text).toBe(good.transcript[0]!.text)
  })
})

describe('需求门禁：看板卡片不受检查交接影响', () => {
  it('检查交接不算任何环节的活', async () => {
    const { deriveWorkItem } = await import('../../src/collab/work-items.ts')
    const { c } = rig()
    await submit(c)
    const handoffs = await c.handoffs.list({ workItem: WI })
    const manifests = await c.store.manifestsOf('proj', WI)
    const card = deriveWorkItem({ now: new Date(), project: 'proj', workItem: WI, manifests, handoffs, messages: [], bots: new Map(), stepOf: () => null } as never)
    expect(card.handoff).toBeNull()
    expect(card.assignee).toBeNull()
  })
})

describe('需求门禁和接力同在一个工作项', () => {
  it('需求关卡绑内容、不绑开发提交：接力里来了新提交，不会把待确认的需求关卡作废', async () => {
    const { REPO, SHA1, SHA2, putMr } = await import('./relay-helpers.ts')
    const { c } = rig({ relay: { repos: { [REPO]: { enabled: true } } } })
    await submit(c, { repo: REPO })
    await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, CLEAN)
    await putMr(c, WI, SHA1)
    await putMr(c, WI, SHA2)
    expect((await c.relay.gates.get(`GT-${WI}-1`)).state).toBe('pending')
  })
})

describe('审查发现的漏洞（0.8.1 候选）', () => {
  it('#5 门禁关着时写的草稿：instructor 收下，但不存对话记录和内容哈希；之后打开门禁，这些草稿照旧能直接确认', async () => {
    const { c } = rig({ reqGate: { enabled: false } })
    const { m, ref } = await submit(c)
    expect(m.instructor).toBe('alice')
    expect(m.contentHash).toBeUndefined()
    expect(m.transcript).toBeUndefined()
    expect(await c.store.transcriptOf(m)).toBeUndefined()
    c.config.reqGate.enabled = true
    expect((await c.store.confirm(person('alice'), ref)).status).toBe('confirmed') // 没被确认守卫拦住
  })

  it('#5 链接的需求在门禁开着时也有哈希：没有内容副本时守卫照样拦住（不会因为没有正文就放行）', async () => {
    const { c } = rig()
    const m = await c.store.put(bot('product-bot'), { project: 'proj', workItem: WI, type: 'requirement', link: { url: 'https://docs.example.com/a' }, instructor: 'alice' })
    expect(m.contentHash).toHaveLength(64)
    await expect(c.store.confirm(person('alice'), `${WI}/requirement@v1`)).rejects.toMatchObject({ code: 'REQ_GATE_REQUIRED' })
  })

  it('#9 后面的版本自动继承指示人，去掉指示人绕不开门禁；指示人要是已有的人', async () => {
    const { c } = rig()
    await submit(c)
    const { m } = await submit(c, { instructor: undefined, transcript: undefined, content: `${good.text}\n补充：无。` })
    expect(m.instructor).toBe('alice')
    expect(await c.reqGate.checks.listIn('proj', WI)).toHaveLength(2) // 第二版也派了检查
    expect((await c.store.find(WI, 'requirement', { version: 2 })).instructor).toBe('alice')
    // 另一个工作项没有指示人的需求不受影响
    const other = await c.store.put(bot('product-bot'), { project: 'proj', workItem: 'REQ-G002', type: 'requirement', content: good.text })
    expect(other.instructor).toBeUndefined()
  })

  it('#9 门禁关着时不继承（行为和以前一样）', async () => {
    const { c } = rig({ reqGate: { enabled: false } })
    await submit(c)
    expect((await submit(c, { instructor: undefined, content: `${good.text}\n补充：无。` })).m.instructor).toBeUndefined()
  })

  it('#6 关卡被驳回后，只靠再记一次「不改」不能重开关卡；要交新版本重新检查', async () => {
    const { c } = rig()
    await submit(c)
    const other = { kind: 'ambiguity', quotes: ['数据：列与页面表格一致。'], explanation: '没说清', fix: '' }
    const out = await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, reply([AMBIGUOUS, other]))
    const [p1, p2] = out.report.problems as unknown as [{ id: string }, { id: string }]
    expect((await waiveProblem(c, person('alice'), { workItem: WI, problemId: p1.id, reason: '就这样' })).gateId).toBeUndefined()
    expect((await waiveProblem(c, person('alice'), { workItem: WI, problemId: p2.id, reason: '就这样' })).gateId).toBe(`GT-${WI}-1`)
    await decideRequirementGate(c, person('alice'), `GT-${WI}-1`, 'reject', '还要再想想')
    const again = await waiveProblem(c, person('alice'), { workItem: WI, problemId: p2.id, reason: '换个说法再记一次' })
    expect(again.gateId).toBeUndefined()
    expect((await c.relay.gates.listIn('proj', WI)).filter(g => g.kind === 'requirement')).toHaveLength(1)
  })

  it('#7 并发：两个检查员结果同时交、或两个「不改」同时记，只开出一个关卡', async () => {
    const a = rig()
    await submit(a.c)
    const h = await handoffOf(a.c)
    const results = await Promise.allSettled([submitCheck(a.c, bot('checker-bot'), h.id, CLEAN), submitCheck(a.c, bot('checker-bot'), h.id, CLEAN)])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(r => r.status === 'rejected')).toMatchObject({ reason: { code: 'CHECK_NOT_ACTIVE' } })
    expect((await a.c.relay.gates.listIn('proj', WI)).filter(g => g.kind === 'requirement')).toHaveLength(1)

    const b = rig()
    await submit(b.c)
    const other = { kind: 'ambiguity', quotes: ['数据：列与页面表格一致。'], explanation: '没说清', fix: '' }
    const out = await submitCheck(b.c, bot('checker-bot'), (await handoffOf(b.c)).id, reply([AMBIGUOUS, other]))
    await Promise.all(out.report.problems.map(p => waiveProblem(b.c, person('alice'), { workItem: WI, problemId: p.id, reason: '就这样' })))
    expect((await b.c.relay.gates.listIn('proj', WI)).filter(g => g.kind === 'requirement')).toHaveLength(1)
  })

  it('#10 检查员原文超过 20 KB 也整份存下：记「不改」后重新核对读得出来、关卡照样打开', async () => {
    const { c } = rig()
    await submit(c)
    const junk = Array.from({ length: 29 }, (_, i) => ({ kind: 'ambiguity', quotes: [`原文里没有的第${i}段话语${'话'.repeat(250)}`], explanation: '解'.repeat(299), fix: '改'.repeat(299) }))
    const big = reply([AMBIGUOUS, ...junk])
    expect(big.length).toBeGreaterThan(20_000)
    const out = await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, big)
    expect((await c.reqGate.checks.listIn('proj', WI))[0]?.checkerRaw).toHaveLength(big.length)
    const r = await waiveProblem(c, person('alice'), { workItem: WI, problemId: out.report.problems[0]!.id, reason: '就这样' })
    expect(r).toMatchObject({ verdict: 'clean', gateId: `GT-${WI}-1` })
  })

  it('#11 代确认的理由至少 5 个字；管理员代记「不改」，报告里标出是替谁记的', async () => {
    const { c } = rig()
    await submit(c)
    const out = await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, reply([AMBIGUOUS]))
    const w = await waiveProblem(c, person('root'), { workItem: WI, problemId: out.report.problems[0]!.id, reason: '指示人电话里说的' })
    expect(w.waiver).toMatchObject({ by: 'root', via: 'person', onBehalfOf: 'alice' })
    const view = (await reqGateView(c, 'proj', WI)) as { latest: { report: { waived: Array<{ waiver: { onBehalfOf?: string } }> } } }
    expect(view.latest.report.waived[0]?.waiver.onBehalfOf).toBe('alice')
    await expect(decideRequirementGate(c, person('root'), `GT-${WI}-1`, 'approve', '好')).rejects.toMatchObject({ code: 'REASON_REQUIRED' })
    expect((await decideRequirementGate(c, person('root'), `GT-${WI}-1`, 'approve', '电话里确认过的')).gate.state).toBe('confirmed')
    // 指示人自己记的不标代记
    const own = rig()
    await submit(own.c)
    const o = await submitCheck(own.c, bot('checker-bot'), (await handoffOf(own.c)).id, reply([AMBIGUOUS]))
    expect((await waiveProblem(own.c, person('alice'), { workItem: WI, problemId: o.report.problems[0]!.id, reason: '就这样' })).waiver.onBehalfOf).toBeUndefined()
  })

  it('#12 检查的交接：检查员用 handoff_transition 只能开始 / 卡住 / 失败，不能直接 done 或提交审核；管理员不受限', async () => {
    const { c } = rig()
    await submit(c)
    const h = await handoffOf(c)
    for (const to of ['done', 'needs_review', 'cancelled'] as const) await expect(c.handoffs.transition(bot('checker-bot'), h.id, to, '直接结案')).rejects.toMatchObject({ code: expect.stringMatching(/REQ_CHECK_SUBMIT|ILLEGAL_TRANSITION/) })
    await expect(c.handoffs.transition(bot('checker-bot'), h.id, 'in_progress', '开始')).resolves.toMatchObject({ state: 'in_progress' })
    await expect(c.handoffs.transition(bot('checker-bot'), h.id, 'needs_review', '直接提交审核')).rejects.toMatchObject({ code: 'REQ_CHECK_SUBMIT' })
    await expect(c.handoffs.transition(bot('checker-bot'), h.id, 'blocked', '读不了')).resolves.toMatchObject({ state: 'blocked' })
    await expect(c.handoffs.transition(person('root'), h.id, 'cancelled', '管理员取消')).resolves.toMatchObject({ state: 'cancelled' })
  })

  it('#13 只有 autoRule、「auto」、「auto:」开头才算自动放行；名字恰好以 auto 开头的人（automan）不被误伤', async () => {
    const { c } = rig()
    await submit(c)
    await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, CLEAN)
    for (const decidedBy of ['auto', 'auto:unattended']) await expect(c.relay.gates.decide(`GT-${WI}-1`, { state: 'confirmed', decidedBy })).rejects.toMatchObject({ code: 'GATE_NO_AUTO' })
    await expect(c.relay.gates.decide(`GT-${WI}-1`, { state: 'confirmed', decidedBy: 'x', autoRule: 'unattended' })).rejects.toMatchObject({ code: 'GATE_NO_AUTO' })
    expect((await c.relay.gates.decide(`GT-${WI}-1`, { state: 'confirmed', decidedBy: 'automan' })).state).toBe('confirmed')
  })

  it('#8 接力卡片：需求关卡不会被当成「部署关卡待确认」', async () => {
    const { deriveWorkItem } = await import('../../src/collab/work-items.ts')
    const { c } = rig({ relay: { repos: { 'Toy/relay-toy': { enabled: true } } } })
    await submit(c, { repo: 'Toy/relay-toy' })
    await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, CLEAN)
    const { putMr } = await import('./relay-helpers.ts')
    await putMr(c, WI, 'a1b2c3d4e5f60718')
    const gates = await c.relay.gates.listIn('proj', WI)
    const card = deriveWorkItem({ now: new Date(), project: 'proj', workItem: WI, manifests: await c.store.manifestsOf('proj', WI), handoffs: await c.handoffs.list({ workItem: WI }), messages: [], bots: new Map(), stepOf: () => null, relay: { env: 'test', gates, endedAt: null } } as never)
    expect(gates.some(g => g.kind === 'requirement' && g.state === 'pending')).toBe(true)
    expect(card.relay?.step).not.toBe('deploy_gate')
    expect(card.relay?.gate ?? null).toBeNull()
  })

  it('#2 两个「不改」同时记、关卡查询变慢（listIn 延时 30 ms 强制交错）：只开出一个关卡', async () => {
    const { c } = rig()
    await submit(c)
    const other = { kind: 'ambiguity', quotes: ['数据：列与页面表格一致。'], explanation: '没说清', fix: '' }
    const out = await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, reply([AMBIGUOUS, other]))
    // 两个「不改」都先写好，这样两次重算都算出 clean，同时去开关卡
    for (const p of out.report.problems) await c.reqGate.checks.addWaiver('proj', WI, { problemId: p.id, kind: p.kind, quotes: p.quotes, reason: '就这样', by: 'alice', via: 'person', at: '2026-12-10T00:00:00Z' })
    const real = c.relay.gates.listIn.bind(c.relay.gates)
    c.relay.gates.listIn = async (project, workItem) => {
      const list = await real(project, workItem)
      await new Promise(r => setTimeout(r, 30))
      return list
    }
    await Promise.all(out.report.problems.map(p => waiveProblem(c, person('alice'), { workItem: WI, problemId: p.id, reason: '就这样，再记一次' })))
    c.relay.gates.listIn = real
    expect((await real('proj', WI)).filter(g => g.kind === 'requirement')).toHaveLength(1)
  })

  it('#3 两次并发重算：较早那次算出的旧报告不会盖掉新报告（关卡开着，报告就必须是 clean）', async () => {
    const { c } = rig()
    await submit(c)
    const other = { kind: 'ambiguity', quotes: ['数据：列与页面表格一致。'], explanation: '没说清', fix: '' }
    const out = await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, reply([AMBIGUOUS, other]))
    const [p1, p2] = out.report.problems as unknown as [{ id: string }, { id: string }]
    // 第一次读「不改」清单读到的是旧的，之后才慢慢返回；这期间第二个「不改」写进去并算出 clean
    const real = c.reqGate.checks.waivers.bind(c.reqGate.checks)
    let calls = 0
    c.reqGate.checks.waivers = async (project, workItem) => {
      const list = await real(project, workItem)
      calls += 1
      if (calls === 2) await new Promise(r => setTimeout(r, 120)) // 第 1 次是第一个「不改」写入时读的，第 2 次才是它重算报告时读的：读完先拿着旧清单睡一会儿
      return list
    }
    await Promise.all([waiveProblem(c, person('alice'), { workItem: WI, problemId: p1.id, reason: '就这样' }), (async () => {
      await new Promise(r => setTimeout(r, 30))
      return waiveProblem(c, person('alice'), { workItem: WI, problemId: p2.id, reason: '也这样' })
    })()])
    c.reqGate.checks.waivers = real
    const gates = (await c.relay.gates.listIn('proj', WI)).filter(g => g.kind === 'requirement')
    const check = (await c.reqGate.checks.listIn('proj', WI))[0]!
    expect(gates).toHaveLength(1)
    expect(check.report?.verdict).toBe('clean') // 关卡开着，报告不能还写着「有问题」
    expect(check.report?.waived).toHaveLength(2)
  })

  it('#4 指示人换了：写审计 reqgate.instructor.changed，并通知原来的指示人；没换不通知', async () => {
    const { c, notes } = rig()
    await submit(c)
    await submit(c, { instructor: 'alice', content: `${good.text}\n补充一：无。` })
    expect((await c.audit.read()).some(e => e.kind === 'reqgate.instructor.changed')).toBe(false)
    notes.length = 0
    await submit(c, { instructor: 'bob', content: `${good.text}\n补充二：无。` })
    expect((await c.audit.read()).find(e => e.kind === 'reqgate.instructor.changed')).toMatchObject({ workItem: WI, from: 'alice', to: 'bob' })
    expect(notes.find(n => n.to === 'person:alice')?.text).toContain('指示人从你换成了 bob')
    expect(notes.find(n => n.to === 'person:alice')?.text).toContain('请联系管理员处理') // 他已经不是指示人了，可能没有后台权限
  })

  it('#6 代确认的理由至少 5 个字，并要写清楚是怎么联系上指示人的；指示人本人不受这条限制', async () => {
    const { c } = rig()
    await submit(c)
    await submitCheck(c, bot('checker-bot'), (await handoffOf(c)).id, CLEAN)
    await expect(decideRequirementGate(c, person('root'), `GT-${WI}-1`, 'approve', '电话确认')).rejects.toMatchObject({ code: 'REASON_REQUIRED', message: expect.stringContaining('电话') })
    await expect(decideRequirementGate(c, person('root'), `GT-${WI}-1`, 'reject', '不行')).rejects.toMatchObject({ code: 'REASON_REQUIRED' })
    expect((await decideRequirementGate(c, person('alice'), `GT-${WI}-1`, 'approve')).gate.state).toBe('confirmed') // 指示人本人：理由可不填
  })

  it('#5 新版本到达的瞬间，正在开关卡的旧版本检查不会留下待确认的关卡（开关卡慢了 80 ms，新版本 20 ms 后到）', async () => {
    const { c } = rig()
    await submit(c)
    const h = await handoffOf(c)
    const real = c.relay.gates.listIn.bind(c.relay.gates)
    c.relay.gates.listIn = async (project, workItem) => {
      const list = await real(project, workItem)
      await new Promise(r => setTimeout(r, 80))
      return list
    }
    const finishing = submitCheck(c, bot('checker-bot'), h.id, CLEAN) // 旧版本的检查结果正好交上来，开始开关卡
    await new Promise(r => setTimeout(r, 20))
    await submit(c, { content: `${good.text}\n补充说明：无。` }) // 新版本到了：作废旧检查、旧关卡
    await finishing.catch(() => undefined)
    c.relay.gates.listIn = real
    const pending = (await real('proj', WI)).filter(g => g.kind === 'requirement' && g.state === 'pending' && g.requirementRef === `${WI}/requirement@v1`)
    expect(pending).toEqual([]) // 旧版本不能留着待确认的关卡
    expect((await c.reqGate.checks.listIn('proj', WI))[0]?.state).toBe('superseded')
  })
})
