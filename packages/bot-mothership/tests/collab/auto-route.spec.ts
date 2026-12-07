import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { describe, expect, it } from 'vitest'
import { autoRoute, confirmAndRoute } from '../../src/collab/collab.ts'
import type { Collab } from '../../src/collab/collab.ts'
import { runCli } from '../../src/collab/cli.ts'
import { createMcpServer } from '../../src/collab/mcp-tools.ts'
import type { ToolKitOptions } from '../../src/collab/mcp-tools.ts'
import { bot, makeCollab, makeConfig, person, reviewJson } from './helpers.ts'

const WI = 'REQ-P001'
const ON = { autoRoute: { onConfirm: true, onMachineArtifact: true } }

const draft = async (c: Collab, type: 'requirement' | 'design' | 'plan', workItem = WI) => {
  const m = await c.store.put(bot('requirement-bot'), { project: 'proj', workItem, type, content: `# ${type}` })
  return `${workItem}/${type}@v${m.version}`
}
const kinds = async (c: Collab, prefix = 'route.auto') => (await c.audit.read()).filter(e => e.kind.startsWith(prefix)).map(e => e.kind)

async function connect(c: Collab, actor: string, opts: ToolKitOptions = {}) {
  const server = createMcpServer(c, actor, opts)
  const client = new Client({ name: 'ds-bot-test', version: '9.9.9' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  return async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> }
    return { isError: !!r.isError, data: JSON.parse(r.content[0]!.text) as any }
  }
}

describe('配置默认值', () => {
  it('autoRoute 代码默认两项都是关', () => {
    expect(makeConfig().autoRoute).toEqual({ onConfirm: false, onMachineArtifact: false })
  })
  it('只写一项，另一项仍然是关', () => {
    expect(makeConfig({ autoRoute: { onConfirm: true } }).autoRoute).toEqual({ onConfirm: true, onMachineArtifact: false })
  })
})

describe('确认后自动开棒（onConfirm）', () => {
  it('需求确认后自动开设计交接：派给规则表选的 bot，记 route.auto', async () => {
    const c = makeCollab({ autoRoute: { onConfirm: true } })
    const ref = await draft(c, 'requirement')
    const r = await confirmAndRoute(c, person('alice'), ref)
    expect(r.manifest).toMatchObject({ status: 'confirmed', confirmedBy: 'alice' })
    expect(r.route).toMatchObject({ result: 'created', handoffId: `HO-${WI}-1` })
    const hs = await c.handoffs.list({ workItem: WI })
    expect(hs).toHaveLength(1)
    expect(hs[0]).toMatchObject({ state: 'routed', assignee: { kind: 'bot', id: 'figma-bot', role: 'design' }, trigger: 'template', artifactRefs: [ref] })
    const auto = (await c.audit.read()).find(e => e.kind === 'route.auto')!
    expect(auto).toMatchObject({ actor: { kind: 'person', id: 'alice' }, workItem: WI, ref, via: 'confirm', handoffId: `HO-${WI}-1` })
  })

  it('一路自动：需求确认 → 设计 → 设计确认 → 开发', async () => {
    const c = makeCollab({ autoRoute: { onConfirm: true } })
    await confirmAndRoute(c, person('alice'), await draft(c, 'requirement'))
    const design = await c.store.put(bot('figma-bot'), { project: 'proj', workItem: WI, type: 'design', content: '# 设计' })
    const r = await confirmAndRoute(c, person('alice'), `${WI}/design@v${design.version}`)
    expect(r.route).toMatchObject({ result: 'created', handoffId: `HO-${WI}-2` })
    expect((await c.handoffs.get(`HO-${WI}-2`)).assignee).toMatchObject({ id: 'wish-dev', role: 'dev' })
  })

  it('开关关闭（默认）：确认照常，不开交接，返回里没有 route，审计里没有 route.auto*', async () => {
    const c = makeCollab()
    const ref = await draft(c, 'requirement')
    const r = await confirmAndRoute(c, person('alice'), ref)
    expect(r).toEqual({ manifest: expect.objectContaining({ status: 'confirmed' }) })
    expect('route' in r).toBe(false)
    expect(await c.handoffs.list({})).toEqual([])
    expect(await kinds(c)).toEqual([])
    // 和直接调 store.confirm 留下的审计一样
    const base = makeCollab()
    await base.store.confirm(person('alice'), await draft(base, 'requirement'))
    expect((await c.audit.read()).map(e => e.kind)).toEqual((await base.audit.read()).map(e => e.kind))
  })

  it('onMachineArtifact 打开、onConfirm 关着：确认不开棒', async () => {
    const c = makeCollab({ autoRoute: { onMachineArtifact: true } })
    const r = await confirmAndRoute(c, person('alice'), await draft(c, 'requirement'))
    expect(r.route).toBeUndefined()
    expect(await c.handoffs.list({})).toEqual([])
  })

  it('重复确认：第二次确认被协作层拒绝（NOT_DRAFT），不会再开一单', async () => {
    const c = makeCollab(ON)
    const ref = await draft(c, 'requirement')
    await confirmAndRoute(c, person('alice'), ref)
    await expect(confirmAndRoute(c, person('alice'), ref)).rejects.toMatchObject({ code: 'NOT_DRAFT' })
    expect(await c.handoffs.list({ workItem: WI })).toHaveLength(1)
  })

  it('同一个来源文件再触发一次：沿用交接的防重，记 skipped，不重复开', async () => {
    const c = makeCollab(ON)
    const ref = await draft(c, 'requirement')
    await confirmAndRoute(c, person('alice'), ref)
    // 设计交接做到「已提交审核」之后，同环节检查不再拦，只剩交接自己的防重（同一文件同一承办人）
    const h = (await c.handoffs.list({ workItem: WI }))[0]!
    await c.handoffs.transition(bot('figma-bot'), h.id, 'in_progress', '开始')
    await c.handoffs.transition(bot('figma-bot'), h.id, 'needs_review', '做完了', [await draft(c, 'design')])
    const again = await autoRoute(c, person('alice'), ref, 'confirm')
    expect(again).toMatchObject({ result: 'skipped' })
    expect(again.reason).toContain('已经有一个进行中的交接')
    expect(await c.handoffs.list({ workItem: WI })).toHaveLength(1)
    expect(await kinds(c)).toEqual(['route.auto', 'route.auto.skipped'])
  })

  it('同一工作项已有进行中的同环节交接：跳过并记 route.auto.skipped（design 和 plan 都确认，不给开发派两单）', async () => {
    const c = makeCollab({ autoRoute: { onConfirm: true } })
    const design = await draft(c, 'design')
    const plan = await draft(c, 'plan')
    const first = await confirmAndRoute(c, person('alice'), design)
    const second = await confirmAndRoute(c, person('alice'), plan)
    expect(first.route).toMatchObject({ result: 'created' })
    expect(second.route).toMatchObject({ result: 'skipped' })
    expect(second.route!.reason).toContain('进行中的 dev 环节交接')
    expect(second.manifest.status).toBe('confirmed') // 确认本身不受影响
    expect(await c.handoffs.list({ workItem: WI })).toHaveLength(1)
    expect((await c.audit.read()).find(e => e.kind === 'route.auto.skipped')).toMatchObject({ workItem: WI, ref: plan, via: 'confirm' })
  })

  it('同环节的交接已提交审核（needs_review）时不拦：返工 / 下一份确认可以开新交接', async () => {
    const c = makeCollab({ autoRoute: { onConfirm: true } })
    await confirmAndRoute(c, person('alice'), await draft(c, 'design'))
    const h = (await c.handoffs.list({ workItem: WI }))[0]!
    await c.handoffs.transition(bot('wish-dev'), h.id, 'in_progress', '开始')
    const mr = await c.store.put(bot('wish-dev'), { project: 'proj', workItem: WI, type: 'mr', content: '# mr', ref: { repo: 'r', mrId: 'mr-1', sourceSha: 'abcdef1234567' } })
    await c.handoffs.transition(bot('wish-dev'), h.id, 'needs_review', '提交审核', [`${WI}/mr@v${mr.version}`])
    const r = await confirmAndRoute(c, person('alice'), await draft(c, 'plan'))
    expect(r.route).toMatchObject({ result: 'created' })
    expect(await c.handoffs.list({ workItem: WI })).toHaveLength(2)
  })

  it('不同工作项互不影响', async () => {
    const c = makeCollab({ autoRoute: { onConfirm: true } })
    const a = await confirmAndRoute(c, person('alice'), await draft(c, 'design', 'REQ-A'))
    const b = await confirmAndRoute(c, person('alice'), await draft(c, 'design', 'REQ-B'))
    expect([a.route?.result, b.route?.result]).toEqual(['created', 'created'])
  })

  it('规则表没有可派的 bot：沿用现有逻辑转人（工作项负责人）', async () => {
    const c = makeCollab({ autoRoute: { onConfirm: true }, bots: { requirement: [], design: [], dev: [], review: [] } })
    const r = await confirmAndRoute(c, person('alice'), await draft(c, 'requirement'))
    expect(r.route).toMatchObject({ result: 'created' })
    const h = await c.handoffs.get(r.route!.handoffId!)
    expect(h.assignee).toMatchObject({ kind: 'person', id: 'alice', role: 'design' })
    expect(h.routing[0]).toMatchObject({ ruleId: 'requirement-confirmed-no-bot' })
  })

  it('自动开棒失败不影响确认：确认已落盘，返回 failed + 原因，只写 route.auto.failed', async () => {
    const c = makeCollab(ON)
    const ref = await draft(c, 'requirement')
    c.handoffs.create = async () => {
      throw new Error('磁盘写不进去')
    }
    const r = await confirmAndRoute(c, person('alice'), ref)
    expect(r.manifest).toMatchObject({ status: 'confirmed' })
    expect(r.route).toEqual({ result: 'failed', reason: '磁盘写不进去' })
    expect((await c.store.findByRef(ref)).status).toBe('confirmed')
    const failed = (await c.audit.read()).filter(e => e.kind === 'route.auto.failed')
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({ workItem: WI, ref, reason: '磁盘写不进去', via: 'confirm' })
    expect(await kinds(c, 'route.auto')).toEqual(['route.auto.failed'])
  })

  it('路由本身出错（规则读不出内容）也只记 failed，不抛', async () => {
    const c = makeCollab(ON)
    const ref = await draft(c, 'requirement')
    c.handoffs.peek = async () => {
      throw new Error('路由失败')
    }
    const r = await confirmAndRoute(c, person('alice'), ref)
    expect(r.manifest.status).toBe('confirmed')
    expect(r.route).toMatchObject({ result: 'failed', reason: '路由失败' })
  })

  it('审计写不进去也不影响确认', async () => {
    const c = makeCollab(ON)
    const ref = await draft(c, 'requirement')
    const real = c.audit.append.bind(c.audit)
    c.handoffs.peek = async () => {
      throw new Error('x')
    }
    c.audit.append = async (kind, ctx, data) => {
      if (kind.startsWith('route.auto')) throw new Error('审计坏了')
      return real(kind, ctx, data)
    }
    const r = await confirmAndRoute(c, person('alice'), ref)
    expect(r.manifest.status).toBe('confirmed')
    expect(r.route?.result).toBe('failed')
  })

  it('bot 不能确认：照旧被拒绝，不会开棒', async () => {
    const c = makeCollab(ON)
    const ref = await draft(c, 'requirement')
    await expect(confirmAndRoute(c, bot('requirement-bot'), ref)).rejects.toMatchObject({ code: 'CONFIRM_DENIED' })
    expect(await c.handoffs.list({})).toEqual([])
  })

  it('doc 这类不需要人确认的类型，即使被确认也不开棒', async () => {
    const c = makeCollab(ON)
    const m = await c.store.put(bot('wish-dev'), { project: 'proj', workItem: WI, type: 'doc', content: '资料' })
    expect((await confirmAndRoute(c, person('alice'), `${WI}/doc@v${m.version}`)).route).toBeUndefined()
    expect(await c.handoffs.list({})).toEqual([])
  })
})

describe('bot 提交 mr / review 后自动路由（onMachineArtifact）', () => {
  const mrArgs = { project: 'proj', workItem: WI, type: 'mr', content: '# MR', ref: { repo: 'r', mrId: 'mr-1', sourceSha: 'abcdef1234567' } }

  it('提交 mr → 自动给审核 bot 开交接，返回里带 route', async () => {
    const c = makeCollab({ autoRoute: { onMachineArtifact: true } })
    const call = await connect(c, 'wish-dev')
    const r = await call('artifact_put', mrArgs)
    expect(r.isError).toBe(false)
    expect(r.data.route).toMatchObject({ result: 'created', handoffId: `HO-${WI}-1` })
    const h = await c.handoffs.get(`HO-${WI}-1`)
    expect(h).toMatchObject({ state: 'routed', assignee: { id: 'review-bot', role: 'review' }, createdBy: { kind: 'bot', id: 'wish-dev' }, mr: 'mr-1' })
    expect((await c.audit.read()).find(e => e.kind === 'route.auto')).toMatchObject({ actor: { kind: 'bot', id: 'wish-dev' }, via: 'artifact_put', ref: `${WI}/mr@v1` })
  })

  it('审核 changes → 退回开发（轮次 +1）；pass → 交给人下合并命令', async () => {
    const c = makeCollab({ autoRoute: { onMachineArtifact: true } })
    const review = await connect(c, 'review-bot')
    const changes = await review('artifact_put', { project: 'proj', workItem: WI, type: 'review', format: 'json', content: reviewJson({ verdict: 'changes', findings: [{ level: 'must', text: '改一下' }] }) })
    expect(changes.data.route).toMatchObject({ result: 'created' })
    expect(await c.handoffs.get(changes.data.route.handoffId)).toMatchObject({ assignee: { id: 'wish-dev', role: 'dev' }, round: 2 })
    const pass = await review('artifact_put', { project: 'proj', workItem: WI, type: 'review', format: 'json', content: reviewJson({ verdict: 'pass' }) })
    expect(pass.data.route).toMatchObject({ result: 'created' })
    const h = await c.handoffs.get(pass.data.route.handoffId)
    expect(h.assignee).toMatchObject({ kind: 'person', id: 'alice' })
    expect(h.routing[0]).toMatchObject({ ruleId: 'review-pass', awaiting: 'merge_command' })
  })

  it('开关关闭（默认）：提交 mr 的返回和以前一样（没有 route），不开交接', async () => {
    const c = makeCollab()
    const call = await connect(c, 'wish-dev')
    const r = await call('artifact_put', mrArgs)
    expect(Object.keys(r.data).sort()).toEqual(['manifest', 'ref'])
    expect(await c.handoffs.list({})).toEqual([])
    expect(await kinds(c)).toEqual([])
  })

  it('只开 onConfirm、没开 onMachineArtifact：提交 mr 不路由', async () => {
    const c = makeCollab({ autoRoute: { onConfirm: true } })
    const call = await connect(c, 'wish-dev')
    expect((await call('artifact_put', mrArgs)).data.route).toBeUndefined()
    expect(await c.handoffs.list({})).toEqual([])
  })

  it('requirement / design / plan / doc 的提交不路由（要等人确认）', async () => {
    const c = makeCollab(ON)
    const call = await connect(c, 'requirement-bot')
    for (const type of ['requirement', 'design', 'plan', 'doc']) {
      const r = await call('artifact_put', { project: 'proj', workItem: WI, type, content: '# x' })
      expect(r.isError).toBe(false)
      expect(r.data.route).toBeUndefined()
    }
    expect(await c.handoffs.list({})).toEqual([])
  })

  it('提交 mr 之后路由失败：提交本身仍然成功，只写 route.auto.failed', async () => {
    const c = makeCollab({ autoRoute: { onMachineArtifact: true } })
    c.handoffs.create = async () => {
      throw new Error('开棒失败')
    }
    const call = await connect(c, 'wish-dev')
    const r = await call('artifact_put', mrArgs)
    expect(r.isError).toBe(false)
    expect(r.data.ref).toBe(`${WI}/mr@v1`)
    expect(r.data.route).toEqual({ result: 'failed', reason: '开棒失败' })
    expect((await c.store.findByRef(`${WI}/mr@v1`)).type).toBe('mr')
    expect(await kinds(c)).toEqual(['route.auto.failed'])
  })

  it('同一个 mr 同一个审核 bot 再提交一次相同来源：沿用防重（这里是新版本，已有同环节在进行 → 跳过）', async () => {
    const c = makeCollab({ autoRoute: { onMachineArtifact: true } })
    const call = await connect(c, 'wish-dev')
    await call('artifact_put', mrArgs)
    const second = await call('artifact_put', { ...mrArgs, content: '# MR v2' })
    expect(second.data.route).toMatchObject({ result: 'skipped' })
    expect(second.data.route.reason).toContain('进行中的 review 环节交接')
    expect(await c.handoffs.list({ workItem: WI })).toHaveLength(1)
  })

  it('不能创建交接的 bot（external）提交 mr：不会替它开棒', async () => {
    const c = makeCollab({ autoRoute: { onMachineArtifact: true } })
    const call = await connect(c, 'wish-dev', { allow: name => name !== 'handoff_create' })
    const r = await call('artifact_put', mrArgs)
    expect(r.isError).toBe(false)
    expect(r.data.route).toBeUndefined()
    expect(await c.handoffs.list({})).toEqual([])
  })
})

describe('命令行 artifact confirm', () => {
  const run = async (c: Collab, ref: string) => {
    const lines: string[] = []
    const io = { out: (l: string) => lines.push(l), err: (l: string) => lines.push(l), ask: async () => '' }
    const code = await runCli(['artifact', 'confirm', ref, '--by', 'alice'], io, { config: c.config })
    return { code, out: lines.join('\n') }
  }

  it('开关打开：确认后自动开棒，输出里带 route', async () => {
    const c = makeCollab({ autoRoute: { onConfirm: true } })
    const ref = await draft(c, 'requirement')
    const { code, out } = await run(c, ref)
    expect(code).toBe(0)
    expect(JSON.parse(out)).toMatchObject({ ref, status: 'confirmed', confirmedBy: 'alice', route: { result: 'created', handoffId: `HO-${WI}-1` } })
    // 命令行另起了一个协作层实例，读同一份磁盘
    expect((await c.handoffs.list({ workItem: WI }))[0]).toMatchObject({ assignee: { id: 'figma-bot' } })
  })

  it('开关关闭（默认）：输出和以前一样，不开交接', async () => {
    const c = makeCollab()
    const ref = await draft(c, 'requirement')
    const { code, out } = await run(c, ref)
    expect(code).toBe(0)
    expect(JSON.parse(out)).toEqual({ ref, status: 'confirmed', confirmedBy: 'alice' })
    expect(await c.handoffs.list({})).toEqual([])
  })
})

// ---------- 0.4.7：确认时把产出方的旧交接结案 ----------

describe('确认时给产出方的旧交接结案（onConfirm 打开时）', () => {
  /** 需求确认、开设计交接 → 设计 bot 接单、提交设计、交接 needs_review；返回设计文件的引用和设计交接。 */
  async function designSubmitted(c: Collab) {
    const reqRef = await draft(c, 'requirement')
    await c.store.confirm(person('alice'), reqRef) // 不经过 confirmAndRoute：开关开着关着，这一步都一样
    const h = await c.handoffs.create(person('alice'), { workItem: WI, trigger: 'template', source: reqRef })
    await c.handoffs.transition(bot('figma-bot'), h.id, 'in_progress', '开始')
    const d = await c.store.put(bot('figma-bot'), { project: 'proj', workItem: WI, type: 'design', content: '# 设计' })
    const ref = `${WI}/design@v${d.version}`
    await c.handoffs.transition(bot('figma-bot'), h.id, 'needs_review', '设计做完了', [ref])
    return { ref, id: h.id }
  }

  it('人确认设计：产出设计的旧交接（needs_review）由确认人推进到 done，写审计；同时照常开开发交接', async () => {
    const c = makeCollab(ON)
    const { ref, id } = await designSubmitted(c)
    const r = await confirmAndRoute(c, person('alice'), ref)
    expect(r.route).toMatchObject({ result: 'created', handoffId: `HO-${WI}-2` })
    const old = await c.handoffs.get(id)
    expect(old.state).toBe('done')
    expect(old.history.slice(-1)[0]!.reason.startsWith('自动结案：')).toBe(true) // 看板据此不把它算成人工处理
    expect(old.history.slice(-2).map(t => [t.from, t.to, t.by])).toEqual([
      ['needs_review', 'in_review', { kind: 'person', id: 'alice' }],
      ['in_review', 'done', { kind: 'person', id: 'alice' }]
    ])
    const audit = await c.audit.read()
    expect(audit.filter(e => e.kind === 'route.auto.closed')).toEqual([expect.objectContaining({ actor: { kind: 'person', id: 'alice' }, workItem: WI, ref, handoffId: id, via: 'confirm' })])
    expect(audit.filter(e => e.kind === 'handoff.transition' && e.handoffId === id && e.to === 'done')).toHaveLength(1)
    // bot 的 handoff_get(active) 里不再有已经做完的活：只剩新开的开发交接
    expect((await c.handoffs.list({ workItem: WI })).filter(h => !['done', 'cancelled'].includes(h.state)).map(h => h.id)).toEqual([`HO-${WI}-2`])
  })

  it('停在 in_review 的也结案（只差最后一步）', async () => {
    const c = makeCollab(ON)
    const { ref, id } = await designSubmitted(c)
    await c.handoffs.transition(person('lead'), id, 'in_review', '人开始看')
    await confirmAndRoute(c, person('alice'), ref)
    const old = await c.handoffs.get(id)
    expect(old.state).toBe('done')
    expect(old.history.slice(-1)[0]).toMatchObject({ from: 'in_review', to: 'done', by: { kind: 'person', id: 'alice' } })
  })

  it('方案同理：开发交接提交的产出是 plan，确认 plan 后它也结案', async () => {
    const c = makeCollab(ON)
    await confirmAndRoute(c, person('alice'), await draft(c, 'design'))
    const h = (await c.handoffs.list({ workItem: WI }))[0]!
    await c.handoffs.transition(bot('wish-dev'), h.id, 'in_progress', '开始')
    const plan = await draft(c, 'plan')
    await c.handoffs.transition(bot('wish-dev'), h.id, 'needs_review', '方案写好了', [plan])
    await confirmAndRoute(c, person('alice'), plan)
    expect((await c.handoffs.get(h.id)).state).toBe('done')
  })

  it('不相干的交接不动：别的工作项上同样停在 needs_review 的设计交接', async () => {
    const c = makeCollab(ON)
    const { ref, id } = await designSubmitted(c)
    await confirmAndRoute(c, person('alice'), await draft(c, 'requirement', 'REQ-X'))
    const hx = (await c.handoffs.list({ workItem: 'REQ-X' }))[0]!
    await c.handoffs.transition(bot('figma-bot'), hx.id, 'in_progress', '开始')
    const dx = await c.store.put(bot('figma-bot'), { project: 'proj', workItem: 'REQ-X', type: 'design', content: '# 设计 X' })
    await c.handoffs.transition(bot('figma-bot'), hx.id, 'needs_review', '做完了', [`REQ-X/design@v${dx.version}`])
    await confirmAndRoute(c, person('alice'), ref)
    expect((await c.handoffs.get(id)).state).toBe('done')
    expect((await c.handoffs.get(hx.id)).state).toBe('needs_review')
  })

  it('确认的是 plan：开发提交 mr 后停在 needs_review 的交接（产出里没有这份 plan）不会被结案', async () => {
    const c = makeCollab(ON)
    await confirmAndRoute(c, person('alice'), await draft(c, 'design'))
    const h = (await c.handoffs.list({ workItem: WI }))[0]!
    await c.handoffs.transition(bot('wish-dev'), h.id, 'in_progress', '开始')
    const mr = await c.store.put(bot('wish-dev'), { project: 'proj', workItem: WI, type: 'mr', content: '# mr', ref: { repo: 'r', mrId: 'mr-1', sourceSha: 'abcdef1234567' } })
    await c.handoffs.transition(bot('wish-dev'), h.id, 'needs_review', '提交审核', [`${WI}/mr@v${mr.version}`])
    await confirmAndRoute(c, person('alice'), await draft(c, 'plan'))
    expect((await c.handoffs.get(h.id)).state).toBe('needs_review')
    expect((await c.audit.read()).filter(e => e.kind === 'route.auto.closed')).toEqual([])
  })

  it('开关关着：行为和 0.4.6 一样——旧交接留在 needs_review，不写任何 route.auto*，审计和直接 store.confirm 一致', async () => {
    const c = makeCollab() // 默认两项都关
    const { ref, id } = await designSubmitted(c)
    const auditBefore = (await c.audit.read()).length
    const r = await confirmAndRoute(c, person('alice'), ref)
    expect('route' in r).toBe(false)
    expect((await c.handoffs.get(id)).state).toBe('needs_review')
    const added = (await c.audit.read()).slice(auditBefore).map(e => e.kind)
    expect(added).toEqual(['artifact.confirm'])
  })

  it('只开 onMachineArtifact、onConfirm 关着：同样不结案', async () => {
    const c = makeCollab({ autoRoute: { onMachineArtifact: true } })
    const { ref, id } = await designSubmitted(c)
    await confirmAndRoute(c, person('alice'), ref)
    expect((await c.handoffs.get(id)).state).toBe('needs_review')
  })

  it('结案失败只写审计 route.auto.close.failed，确认本身和开下一棒都不受影响', async () => {
    const c = makeCollab(ON)
    const { ref, id } = await designSubmitted(c)
    const real = c.handoffs.transition.bind(c.handoffs)
    c.handoffs.transition = async (ctx, hid, to, reason, refs) => {
      if (hid === id && to === 'in_review') throw new Error('磁盘写不进去')
      return real(ctx, hid, to, reason, refs)
    }
    const r = await confirmAndRoute(c, person('alice'), ref)
    expect(r.manifest).toMatchObject({ status: 'confirmed' })
    expect(r.route).toMatchObject({ result: 'created' })
    expect((await c.handoffs.get(id)).state).toBe('needs_review')
    const failed = (await c.audit.read()).filter(e => e.kind === 'route.auto.close.failed')
    expect(failed).toEqual([expect.objectContaining({ workItem: WI, ref, handoffId: id, reason: '磁盘写不进去', via: 'confirm' })])
  })

  it('审计也写不进去时，确认照常成功', async () => {
    const c = makeCollab(ON)
    const { ref, id } = await designSubmitted(c)
    const realT = c.handoffs.transition.bind(c.handoffs)
    c.handoffs.transition = async (ctx, hid, to, reason, refs) => {
      if (hid === id) throw new Error('坏了')
      return realT(ctx, hid, to, reason, refs)
    }
    const realA = c.audit.append.bind(c.audit)
    c.audit.append = async (kind, ctx, data) => {
      if (kind === 'route.auto.close.failed') throw new Error('审计坏了')
      return realA(kind, ctx, data)
    }
    const r = await confirmAndRoute(c, person('alice'), ref)
    expect(r.manifest.status).toBe('confirmed')
  })
})
