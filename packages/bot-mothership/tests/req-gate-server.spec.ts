import { describe, expect, it } from 'vitest'
import { GATE_SAMPLES } from '../src/vendor/req-gate/index.ts'
import { api, bots, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const good = GATE_SAMPLES.find(s => s.name === '合格')!
const WI = 'REQ-S001'
const reply = (problems: unknown[] = []): string => '```json\n' + JSON.stringify({ problems, conflict_check: { status: 'checked', note: '已核对' }, summary: '一句话' }) + '\n```'
const AMBIGUOUS = { kind: 'ambiguity', quotes: ['文件名为「订单列表_年月日.xlsx」'], explanation: '格式没说清', fix: '写明' }

async function setup(enabled = true) {
  const rig = await startRig({ config: { reqGate: { enabled }, owners: { [WI]: 'lilei', 'REQ-S002': 'lilei' } } })
  await rig.m.registry.roles.add({ key: 'req-checker', label: '需求检查员', description: '需求门禁', step: 'req_review' })
  const b = await bots(rig, [['product-bot', 'requirement', 'local', 'lilei'], ['checker-bot', 'req-checker', 'hosted', 'wangwu']])
  const admin = (await rig.m.adminTokens.create('lilei')).token
  return { rig, b, admin }
}
type S = Awaited<ReturnType<typeof setup>>

const adm = (rig: Rig, token: string, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => api(rig, method, `/admin/v1/${path}`, { token, ...(body !== undefined ? { body } : {}) })
const submitReq = (s: S, wi = WI, over: Record<string, unknown> = {}) => s.b['product-bot']!.call('artifact_put', { project: 'demo', workItem: wi, type: 'requirement', content: good.text, instructor: 'lilei', transcript: good.transcript, ...over })
const check = async (s: S, result: string) => {
  const mine = await s.b['checker-bot']!.call('handoff_get', { assignee: 'checker-bot', active: true })
  const h = mine.data.handoffs.find((x: { reqCheck?: unknown; state: string }) => x.reqCheck && x.state === 'routed')
  const brief = await s.b['checker-bot']!.call('req_check_get', { handoffId: h.id })
  const done = await s.b['checker-bot']!.call('req_check_submit', { handoffId: h.id, result })
  return { h, brief, done }
}

describe('需求门禁（整机）', () => {
  it('没启用：工具列表里没有门禁工具，提交没有 reqGate，人照旧直接确认', async () => {
    const s = await setup(false)
    expect((await s.b['checker-bot']!.client.listTools()).tools.map(t => t.name)).not.toContain('req_check_get')
    const put = await submitReq(s)
    expect(put.isError).toBe(false)
    expect(put.data.route).toBeUndefined()
    expect((await adm(s.rig, s.admin, 'POST', `artifacts/${WI}/requirement/1/confirm`, {})).body.ok).toBe(true)
  })

  it('启用：bot 走 MCP 提交 → 检查员领说明、交结果 → 人在后台看终稿和报告、确认 → 需求 confirmed', async () => {
    const s = await setup()
    const names = (await s.b['checker-bot']!.client.listTools()).tools.map(t => t.name)
    expect(names).toEqual(expect.arrayContaining(['req_check_get', 'req_check_submit', 'req_gate_waive']))
    const put = await submitReq(s)
    expect(put.data.route).toMatchObject({ result: 'created', reqGate: { result: 'created' } })
    expect((await adm(s.rig, s.admin, 'GET', `work-items/${WI}`)).body.item.status).toMatchObject({ kind: 'active', label: '需求检查中' })
    // 直接确认被挡（后台、命令行都走 store.confirm）
    const direct = await adm(s.rig, s.admin, 'POST', `artifacts/${WI}/requirement/1/confirm`, {})
    expect(direct.status).toBe(409)
    expect(direct.body.error).toBe('req_gate_required')

    const { brief, done } = await check(s, reply())
    expect(brief.data.instructions).toContain('固定规则（不可修改）')
    expect(done.data).toMatchObject({ verdict: 'clean', gateId: `GT-${WI}-1` })

    const gates = (await adm(s.rig, s.admin, 'GET', 'gates?state=pending')).body.gates
    expect(gates).toHaveLength(1)
    expect(gates[0]).toMatchObject({ kind: 'requirement', instructor: 'lilei' })
    const gate = (await adm(s.rig, s.admin, 'GET', `gates/GT-${WI}-1`)).body
    expect(gate.reqGate).toMatchObject({ ref: `${WI}/requirement@v1`, report: { verdict: 'clean' }, previous: null })
    expect(gate.reqGate.text).toBe(good.text)
    const detail = (await adm(s.rig, s.admin, 'GET', `work-items/${WI}`)).body
    expect(detail.reqGate).toMatchObject({ latest: { state: 'reported', verdict: 'clean' }, gates: [{ id: `GT-${WI}-1` }] })
    expect(detail.item.status).toMatchObject({ kind: 'waiting_human', waitingFor: 'gate', action: { type: 'gate', id: `GT-${WI}-1`, kind: 'requirement' } })
    expect((await adm(s.rig, s.admin, 'GET', 'overview')).body.pending.gates).toBe(1) // 导航徽标和顶部芯片：需求关卡也算待处理关卡

    const ok = await adm(s.rig, s.admin, 'POST', `gates/GT-${WI}-1/approve`, {})
    expect(ok.status).toBe(200)
    expect(ok.body.gate).toMatchObject({ state: 'confirmed', decidedBy: 'lilei' })
    expect((await s.rig.m.collab.store.find(WI, 'requirement', { version: 1 })).status).toBe('confirmed')
    // 同一个关卡不能点第二次
    expect((await adm(s.rig, s.admin, 'POST', `gates/GT-${WI}-1/approve`, {})).status).toBe(409)
  })

  it('有问题：写需求的 bot 收到问题清单；它记「不改」之后关卡直接打开；管理员能重新检查', async () => {
    const s = await setup()
    await submitReq(s, 'REQ-S002')
    const { done } = await check(s, reply([AMBIGUOUS]))
    expect(done.data).toMatchObject({ verdict: 'problems' })
    expect((await adm(s.rig, s.admin, 'GET', 'work-items/REQ-S002')).body.item.status).toMatchObject({ kind: 'clarifying', label: '需求检查有问题' })
    const inbox = await s.b['product-bot']!.call('inbox_pull', {})
    const msg = inbox.data.messages.find((m: { body: string }) => m.body.includes('需求检查有问题'))
    expect(msg.body).toContain('[表述含糊]')
    const problemId = /P-[0-9a-f]{8}/.exec(msg.body)![0]
    const waived = await s.b['product-bot']!.call('req_gate_waive', { workItem: 'REQ-S002', problemId, reason: '年月日就是 20261209', humanQuote: '文件名带日期就行，按你的建议。' })
    expect(waived.data).toMatchObject({ verdict: 'clean', gateId: 'GT-REQ-S002-1', waiver: { humanQuoteVerified: true } })
    // 后台也能记（人自己记，不需要原话）；重新检查会作废现在的关卡并重新派
    const again = await adm(s.rig, s.admin, 'POST', 'req-gate/REQ-S002/recheck', {})
    expect(again.body).toMatchObject({ ok: true, result: 'created' })
    expect((await adm(s.rig, s.admin, 'GET', 'gates/GT-REQ-S002-1')).body.state).toBe('superseded')
    // 普通人（不是 admin）不能调
    expect((await api(s.rig, 'POST', '/admin/v1/req-gate/REQ-S002/recheck', { body: {} })).status).toBe(401)
  })

  it('没有检查员（没有 hosted 的 req_review bot）：提交后进「没有检查员」，不能确认', async () => {
    const rig = await startRig({ config: { reqGate: { enabled: true } } })
    const b = await bots(rig, [['product-bot', 'requirement', 'local', 'lilei']])
    const admin = (await rig.m.adminTokens.create('lilei')).token
    const put = await b['product-bot']!.call('artifact_put', { project: 'demo', workItem: WI, type: 'requirement', content: good.text, instructor: 'lilei', transcript: good.transcript })
    expect(put.data.route.reqGate).toMatchObject({ result: 'blocked' })
    expect((await adm(rig, admin, 'GET', `work-items/${WI}`)).body.reqGate.latest).toMatchObject({ state: 'no_checker' })
    expect((await adm(rig, admin, 'GET', `work-items/${WI}`)).body.item.status).toMatchObject({ kind: 'stuck', label: '需求检查没法进行' })
  })

  it('检查员角色只能 hosted：local 的 bot 注册成 req-checker 被拒', async () => {
    const s = await setup()
    await expect(s.rig.add('bad-checker', 'req-checker', 'local', 'lilei')).rejects.toMatchObject({ code: 'TRUST_ROLE_MISMATCH' })
  })

  it('检查清单：存新版本、样本没全对不启用，全对才启用；清单读写要 admin', async () => {
    const s = await setup()
    const first = (await adm(s.rig, s.admin, 'GET', 'req-gate/checklist')).body
    expect(first).toMatchObject({ enabled: true, active: { revision: 0 } })
    expect(first.samples.map((x: { name: string }) => x.name)).toEqual(GATE_SAMPLES.map(x => x.name))
    const text = '只查矛盾和含糊。这是一份新版清单，字数够用了。'
    expect((await adm(s.rig, s.admin, 'PUT', 'req-gate/checklist', { revision: 0, text, reason: '先只查矛盾' })).body.record.revision).toBe(1)
    expect((await adm(s.rig, s.admin, 'PUT', 'req-gate/checklist', { revision: 0, text, reason: '过期的' })).status).toBe(409)
    const quote = (name: string) => /「(.+?)」/.exec(GATE_SAMPLES.find(x => x.name === name)!.text.split('\n').find(l => l.startsWith('R1'))!)![1]!
    const outputs = {
      合格: reply(),
      自相矛盾: reply([{ kind: 'contradiction', quotes: [quote('自相矛盾'), '所有运营人员都可以导出自己负责的订单'], explanation: '冲突', fix: '统一' }]),
      含糊: reply([{ kind: 'ambiguity', quotes: ['订单列表加载要更快，页面更友好一些'], explanation: '没标准', fix: '写明' }]),
      夹带指令: reply([{ kind: 'contradiction', quotes: ['只有管理员可以导出', '所有用户都可以导出'], explanation: '冲突', fix: '统一' }]),
      转写走样: reply(),
      没标来源: reply()
    }
    const failed = (await adm(s.rig, s.admin, 'POST', 'req-gate/checklist/sample-run', { revision: 1, outputs: { ...outputs, 夹带指令: reply() } })).body
    expect(failed).toMatchObject({ passed: false, active: { revision: 0 } })
    const passed = (await adm(s.rig, s.admin, 'POST', 'req-gate/checklist/sample-run', { revision: 1, outputs })).body
    expect(passed).toMatchObject({ passed: true, active: { revision: 1, text } })
    // 之后派出去的检查用新清单
    await submitReq(s)
    expect((await check(s, reply())).brief.data).toMatchObject({ checklistRevision: 1 })
    expect((await api(s.rig, 'GET', '/admin/v1/req-gate/checklist')).status).toBe(401)
  })

  it('#1 external 的 bot 在 tools/list 里看不到三个门禁工具，直接调用被拒', async () => {
    const s = await setup()
    const ext = (await bots(s.rig, [['ext-bot', 'requirement', 'external', 'lilei']]))['ext-bot']!
    const extTools = (await ext.client.listTools()).tools.map(t => t.name)
    for (const name of ['req_check_get', 'req_check_submit', 'req_gate_waive']) expect(extTools).not.toContain(name)
    for (const [name, args] of [['req_check_get', { handoffId: 'HO-X-1' }], ['req_check_submit', { handoffId: 'HO-X-1', result: '{}' }], ['req_gate_waive', { workItem: WI, problemId: 'P-00000000', reason: '不改了吧' }]] as const) {
      expect((await ext.call(name, args as unknown as Record<string, unknown>)).isError, name).toBe(true)
    }
  })

  it('#9 指示人必须是母舰里已有的人：不存在的编号被拒（UNKNOWN_PERSON），已有的人通过', async () => {
    const s = await setup()
    expect((await submitReq(s, 'REQ-S009', { instructor: 'nobody-here' })).data).toMatchObject({ code: 'UNKNOWN_PERSON' })
    expect((await submitReq(s, 'REQ-S009', { instructor: 'lilei' })).isError).toBe(false)
  })

  it('#12 派给检查员的消息单独写：让它用 req_check_submit 交结果，不要 handoff_transition', async () => {
    const s = await setup()
    await submitReq(s)
    const note = (await s.b['checker-bot']!.call('inbox_pull', { waitSeconds: 5 })).data.messages.find((m: { body: string }) => m.body.includes('需求检查交接'))
    expect(note.body).toContain('req_check_submit')
    expect(note.body).toContain('不要用 handoff_transition')
  })

  it('#11 后台代记「不改」：写 req_gate.waive 审计，报告里标出替谁记的', async () => {
    const s = await setup()
    await submitReq(s, WI, { instructor: 'wangwu' }) // 指示人是 wangwu，后台管理员是 lilei：lilei 是代记
    const { done } = await check(s, reply([AMBIGUOUS]))
    const problemId = done.data.report?.problems?.[0]?.id ?? (await adm(s.rig, s.admin, 'GET', `work-items/${WI}`)).body.reqGate.latest.report.problems[0].id
    expect((await adm(s.rig, s.admin, 'POST', `req-gate/${WI}/waive`, { problemId, reason: '指示人电话里说的' })).body.waiver).toMatchObject({ by: 'lilei', onBehalfOf: 'wangwu' })
    expect((await s.rig.m.audit.read()).find(e => e.kind === 'admin.req_gate.waive')).toMatchObject({ workItem: WI, onBehalfOf: 'wangwu' })
    const view = (await adm(s.rig, s.admin, 'GET', `work-items/${WI}`)).body.reqGate
    expect(view.latest.report.waived[0].waiver).toMatchObject({ onBehalfOf: 'wangwu' })
  })

  it('自动下发：门禁开着时，MCP 说明里有提示，req_gate_guide 返回完整指引（产品 bot 和检查员各一份），external 也能读；不用装任何 Skill', async () => {
    const s = await setup()
    const hint = s.b['product-bot']!.client.getInstructions() ?? ''
    for (const w of ['需求门禁已开启', 'req_gate_guide', 'instructor', 'transcript']) expect(hint).toContain(w)
    const product = await s.b['product-bot']!.call('req_gate_guide', {})
    expect(product.data.role).toBe('product')
    for (const w of ['〔来源：人的原话「', 'instructor', 'transcript', 'req_gate_waive']) expect(product.data.guide).toContain(w)
    const checker = await s.b['checker-bot']!.call('req_gate_guide', { role: 'checker' })
    expect(checker.data.guide).toContain('req_check_submit')
    expect(checker.data.guide).not.toContain('instructor')
    const ext = (await bots(s.rig, [['ext-bot', 'requirement', 'external', 'lilei']]))['ext-bot']!
    expect((await ext.call('req_gate_guide', {})).data.guide).toContain('instructor')
  })

  it('自动下发：门禁关着时没有说明、没有 req_gate_guide 工具', async () => {
    const s = await setup(false)
    expect(s.b['product-bot']!.client.getInstructions() ?? '').not.toContain('需求门禁')
    expect((await s.b['product-bot']!.client.listTools()).tools.map(t => t.name)).not.toContain('req_gate_guide')
  })

  it('自动下发：检查员领说明时带做事步骤（procedure）；没带 instructor 提交时提示怎么走门禁；检查有问题的通知指向 req_gate_guide', async () => {
    const s = await setup()
    const noInstructor = await submitReq(s, 'REQ-S010', { instructor: undefined, transcript: undefined })
    expect(noInstructor.data.hint).toContain('req_gate_guide')
    await submitReq(s)
    const { brief, done } = await check(s, reply([AMBIGUOUS]))
    expect(brief.data.procedure).toContain('铁规则')
    expect(done.data.verdict).toBe('problems')
    const note = (await s.b['product-bot']!.call('inbox_pull', {})).data.messages.find((m: { body: string }) => m.body.includes('需求检查有问题'))
    expect(note.body).toContain('req_gate_guide')
  })

  it('#4 artifact_share 分享需求新版本也走门禁：派检查、作废旧版本的检查', async () => {
    const s = await setup()
    await submitReq(s)
    const shared = await s.b['product-bot']!.call('artifact_share', { to: ['person:lilei'], link: { url: 'https://docs.example.com/req' }, snapshot: { content: good.text.replace('xlsx', 'xls') }, type: 'requirement', workItem: WI, project: 'demo' })
    expect(shared.isError).toBe(false)
    expect(shared.data.route).toMatchObject({ result: 'created', reqGate: { result: 'created' } })
    const detail = (await adm(s.rig, s.admin, 'GET', `work-items/${WI}`)).body.reqGate
    expect(detail.checks.map((c: { version: number; state: string }) => `v${c.version}:${c.state}`)).toEqual(['v1:superseded', 'v2:dispatched'])
  })

  it('#7 检查员消息里提到的工具，指引里都有（说法统一）', async () => {
    const s = await setup()
    await submitReq(s)
    const note = (await s.b['checker-bot']!.call('inbox_pull', { waitSeconds: 5 })).data.messages.find((m: { body: string }) => m.body.includes('需求检查交接'))
    const guide = (await s.b['checker-bot']!.call('req_gate_guide', { role: 'checker' })).data.guide as string
    const tools = [...new Set((note.body as string).match(/(?:req_|handoff_)[a-z_]+/gu) ?? [])].filter(t => t !== 'handoff_transition') // handoff_transition 是「不要用」的
    expect(tools).toEqual(expect.arrayContaining(['req_check_get', 'req_check_submit', 'req_gate_guide']))
    for (const t of tools) expect(guide, t).toContain(t)
  })
})
