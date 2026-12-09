import { describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import { api, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

/** 0.7.0 契约 7.0 / 7.2：令牌能力、info、上报工作项和节点。 */
const setup = async () => {
  const rig = await startRig()
  const report = (await rig.m.serviceTokens.create('auto-fix', [], undefined, ['report'])).token
  return { rig, report }
}
const put = (rig: Rig, token: string | undefined, id: string, body: unknown) => api(rig, 'PUT', `/v1/service/work-items/${id}`, { ...(token ? { token } : {}), body })
const status = (rig: Rig, token: string | undefined, id: string, body: unknown) => api(rig, 'POST', `/v1/service/work-items/${id}/status`, { ...(token ? { token } : {}), body })
const BUG = { title: '预约弹窗错字', kind: 'bug', source: 'auto-fix', repo: 'Server/review_test', owner: 'konglong', externalId: 'IHHY-3308', externalUrl: 'https://projex.example.com/IHHY-3308' }

describe('令牌能力和 info（7.0）', () => {
  it('report 令牌可以没有 types / roles；info 返回版本、契约号和这把令牌的能力', async () => {
    const { rig, report } = await setup()
    const r = await api(rig, 'GET', '/v1/service/info', { token: report })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ contract: 1, caps: ['report'] })
    expect(typeof r.body.mothership).toBe('string')
    expect((await api(rig, 'GET', '/v1/service/info')).status).toBe(401)
  })

  it('没有 --types 也没有能力：创建被拒；未知能力被拒', async () => {
    const { rig } = await setup()
    await expect(rig.m.serviceTokens.create('x', [])).rejects.toMatchObject({ code: 'USAGE' })
    await expect(rig.m.serviceTokens.create('x', [], undefined, ['admin'])).rejects.toMatchObject({ code: 'BAD_CAP' })
  })

  it('没有 report 能力的服务令牌调上报接口：403 CAP_REQUIRED；类型清单的令牌不受影响', async () => {
    const { rig } = await setup()
    const gate = (await rig.m.serviceTokens.create('review-gate', ['review'])).token
    const r = await put(rig, gate, 'IHHY-3308', BUG)
    expect(r.status).toBe(403)
    expect(r.body).toMatchObject({ code: 'CAP_REQUIRED' })
    expect((await api(rig, 'GET', '/v1/service/info', { token: gate })).body.caps).toEqual([])
  })

  it('命令行：给已有令牌加 / 去能力，令牌不变；list 显示能力', async () => {
    const rig = await startRig()
    const gate = (await rig.m.serviceTokens.create('auto-fix', ['mr'], ['dev'])).token
    expect((await api(rig, 'GET', '/v1/service/info', { token: gate })).body.caps).toEqual([])
    await rig.m.serviceTokens.changeCaps('auto-fix', ['report'], [])
    expect((await api(rig, 'GET', '/v1/service/info', { token: gate })).body.caps).toEqual(['report'])
    expect((await put(rig, gate, 'IHHY-1', BUG)).status).toBe(200)
    await rig.m.serviceTokens.changeCaps('auto-fix', [], ['report'])
    expect((await put(rig, gate, 'IHHY-1', BUG)).status).toBe(403)
    await expect(rig.m.serviceTokens.changeCaps('nobody', ['report'], [])).rejects.toMatchObject({ code: 'UNKNOWN_SERVICE' })
  })
})

const join_ = (d: string) => `${d}/mothership.db`

describe('上报工作项（7.2 PUT）', () => {
  it('第一次建、再报就是补丁更新；kind / source 锁定；别的服务不能改', async () => {
    const { rig, report } = await setup()
    expect((await put(rig, report, 'IHHY-3308', BUG)).body).toEqual({ workItem: 'IHHY-3308', created: true, reportedBy: 'auto-fix' })
    const again = await put(rig, report, 'IHHY-3308', { title: '预约弹窗错字（改）' })
    expect(again.status).toBe(200)
    expect(again.body.created).toBe(false)
    expect((await rig.m.store.reports.getItem('IHHY-3308'))).toMatchObject({ title: '预约弹窗错字（改）', repo: 'Server/review_test', kind: 'bug' })
    expect((await put(rig, report, 'IHHY-3308', { kind: 'requirement' })).body).toMatchObject({ code: 'KIND_LOCKED' })
    expect((await put(rig, report, 'IHHY-3308', { source: 'wish' })).body).toMatchObject({ code: 'SOURCE_LOCKED' })
    const other = (await rig.m.serviceTokens.create('wish', [], undefined, ['report'])).token
    const r = await put(rig, other, 'IHHY-3308', { title: 'x' })
    expect(r.status).toBe(403)
    expect(r.body).toMatchObject({ code: 'NOT_OWNER' })
  })

  it('严格校验：未知字段、超长、非 https、坏编号、缺必填都是 400', async () => {
    const { rig, report } = await setup()
    expect((await put(rig, report, 'IHHY-1', { ...BUG, body: '需求正文' })).status).toBe(400)
    expect((await put(rig, report, 'IHHY-1', { ...BUG, title: 'x'.repeat(201) })).status).toBe(400)
    expect((await put(rig, report, 'IHHY-1', { ...BUG, externalUrl: 'http://x.example.com' })).status).toBe(400)
    expect((await put(rig, report, 'IHHY-1', { title: 'x' })).body.message).toContain('第一次上报')
    expect((await put(rig, report, '.bad', BUG)).body).toMatchObject({ code: 'BAD_ID' })
    expect((await put(rig, report, 'IHHY-1', { ...BUG, links: Array.from({ length: 6 }, () => ({ title: 't', url: 'https://x.example.com' })) })).status).toBe(400)
  })

  it('产物已经在别的 project 里：上报不同 project → 409 PROJECT_MISMATCH', async () => {
    const { rig, report } = await setup()
    await rig.m.collab.store.put({ actor: { kind: 'person', id: 'konglong' } }, { project: 'review-test', workItem: 'IHHY-9', type: 'plan', content: '# x' })
    const r = await put(rig, report, 'IHHY-9', { ...BUG, project: 'other' })
    expect(r.status).toBe(409)
    expect(r.body.code).toBe('PROJECT_MISMATCH')
    expect((await put(rig, report, 'IHHY-9', { ...BUG, project: 'review-test' })).status).toBe(200)
  })
})

describe('上报节点（7.2 status）', () => {
  it('同一 (stage, state, round) 只记一次，note 不覆盖；新的键新记；round 区分返工', async () => {
    const { rig, report } = await setup()
    await put(rig, report, 'IHHY-3308', BUG)
    const a = await status(rig, report, 'IHHY-3308', { stage: 'dev', state: 'in_progress', note: '第一次' })
    expect(a.body).toMatchObject({ recorded: true })
    const b = await status(rig, report, 'IHHY-3308', { stage: 'dev', state: 'in_progress', note: '第二次' })
    expect(b.body).toEqual({ recorded: false, duplicate: true, seq: a.body.seq })
    expect((await status(rig, report, 'IHHY-3308', { stage: 'dev', state: 'in_progress', round: 2 })).body.recorded).toBe(true)
    expect((await status(rig, report, 'IHHY-3308', { stage: 'dev', state: 'done' })).body.recorded).toBe(true)
    const nodes = await rig.m.store.reports.listNodes('IHHY-3308')
    expect(nodes.map(n => `${n.stage}/${n.state}/${n.round}`)).toEqual(['dev/in_progress/1', 'dev/in_progress/2', 'dev/done/1'].sort((x, y) => nodes.findIndex(n => `${n.stage}/${n.state}/${n.round}` === x) - nodes.findIndex(n => `${n.stage}/${n.state}/${n.round}` === y)))
    expect(nodes.find(n => n.round === 1 && n.state === 'in_progress')!.note).toBe('第一次')
  })

  it('按 at 排时间线；迟到的老节点排在前面；at 不能超前 5 分钟', async () => {
    const { rig, report } = await setup()
    await put(rig, report, 'IHHY-1', BUG)
    const base = rig.clock.ms
    await status(rig, report, 'IHHY-1', { stage: 'dev', state: 'in_progress', at: new Date(base - 60_000).toISOString() })
    await status(rig, report, 'IHHY-1', { stage: 'intake', state: 'done', at: new Date(base - 3_600_000).toISOString() })
    expect((await rig.m.store.reports.listNodes('IHHY-1')).map(n => n.stage)).toEqual(['intake', 'dev'])
    const future = new Date(rig.clock.ms + 10 * 60_000).toISOString()
    expect((await status(rig, report, 'IHHY-1', { stage: 'mr', state: 'done', at: future })).status).toBe(400)
  })

  it('stage done / dropped 只能配 state done；未知 stage / state 是 400', async () => {
    const { rig, report } = await setup()
    await put(rig, report, 'IHHY-1', BUG)
    expect((await status(rig, report, 'IHHY-1', { stage: 'done', state: 'failed' })).status).toBe(400)
    expect((await status(rig, report, 'IHHY-1', { stage: 'dropped', state: 'in_progress' })).status).toBe(400)
    expect((await status(rig, report, 'IHHY-1', { stage: 'dropped', state: 'done', note: '无效缺陷' })).status).toBe(200)
    expect((await status(rig, report, 'IHHY-1', { stage: 'nope', state: 'done' })).status).toBe(400)
    expect((await status(rig, report, 'IHHY-1', { stage: 'dev', state: 'nope' })).status).toBe(400)
  })

  it('没报过的工作项：没带 item → 404；带 item 一次建好；别的服务 → 403', async () => {
    const { rig, report } = await setup()
    const miss = await status(rig, report, 'IHHY-5', { stage: 'intake', state: 'in_progress' })
    expect(miss.status).toBe(404)
    expect(miss.body.code).toBe('WORK_ITEM_NOT_FOUND')
    const ok = await status(rig, report, 'IHHY-5', { stage: 'intake', state: 'in_progress', item: BUG })
    expect(ok.body).toMatchObject({ recorded: true, created: true })
    const other = (await rig.m.serviceTokens.create('wish', [], undefined, ['report'])).token
    expect((await status(rig, other, 'IHHY-5', { stage: 'dev', state: 'in_progress' })).body).toMatchObject({ code: 'NOT_OWNER' })
  })

  it('限速：每令牌每分钟 120 次，超了 429 带 retry-after；一分钟后恢复', async () => {
    const { rig, report } = await setup()
    await put(rig, report, 'IHHY-1', BUG)
    let last = await put(rig, report, 'IHHY-1', { title: 't0' })
    for (let i = 0; i < 125 && last.status === 200; i += 1) last = await put(rig, report, 'IHHY-1', { title: `t${i + 1}` })
    expect(last.status).toBe(429)
    expect(last.headers.get('retry-after')).toBe('60')
    rig.clock.ms += 61_000
    expect((await status(rig, report, 'IHHY-1', { stage: 'dev', state: 'done' })).status).toBe(200)
  })

  it('审计：第一次上报和字段变化记 work-item.report，不记节点正文', async () => {
    const { rig, report } = await setup()
    await put(rig, report, 'IHHY-1', BUG)
    await put(rig, report, 'IHHY-1', { title: '新标题' })
    await put(rig, report, 'IHHY-1', { title: '新标题' })
    const all = await rig.m.audit.read()
    const kinds = all.filter(e => e.kind === 'work-item.report')
    expect(kinds.length).toBe(2)
    expect(kinds[1]).toMatchObject({ changed: ['title'] })
  })
})

/** 7.2「上报状态和产物 / 交接冲突时，以产物 / 交接为准」和 7.10 看板。 */
describe('看板：上报的工作项（7.2 / 7.10）', () => {
  const adm = (rig: Rig, token: string, path: string) => api(rig, 'GET', `/admin/v1/${path}`, { token })
  const board = async () => {
    const { rig, report } = await setup()
    const admin = (await rig.m.adminTokens.create('lilei')).token
    return { rig, report, admin }
  }
  const find = (body: { items: Array<{ workItem: string }> }, id: string) => body.items.find(i => i.workItem === id) as Record<string, any>

  it('只有上报：接单 / 澄清 / 定位 / 待确认在「接单」列，开发 / 验证 / 提 MR 在「开发」列，完成 / 放弃在「完成」列；卡片带来源、外部编号、仓库', async () => {
    const { rig, report, admin } = await board()
    const stages: Array<[string, string, string]> = [['A-1', 'clarify', 'intake'], ['A-2', 'locate', 'intake'], ['A-3', 'confirm', 'intake'], ['A-4', 'dev', 'dev'], ['A-5', 'verify', 'dev'], ['A-6', 'mr', 'dev']]
    for (const [id, stage] of stages) {
      await put(rig, report, id, { ...BUG, externalId: id })
      await status(rig, report, id, { stage, state: 'in_progress' })
    }
    await put(rig, report, 'A-7', BUG)
    await status(rig, report, 'A-7', { stage: 'done', state: 'done' })
    await put(rig, report, 'A-8', BUG)
    await status(rig, report, 'A-8', { stage: 'dropped', state: 'done', note: '无效缺陷' })
    const list = (await adm(rig, admin, 'work-items')).body
    for (const [id, , col] of stages) expect(find(list, id).stage, id).toBe(col)
    expect(find(list, 'A-7')).toMatchObject({ stage: 'done', status: { kind: 'done' } })
    expect(find(list, 'A-8')).toMatchObject({ stage: 'done', status: { kind: 'cancelled', label: '放弃' } })
    expect(find(list, 'A-1')).toMatchObject({ source: 'auto-fix', kind: 'bug', externalId: 'A-1', repo: 'Server/review_test', title: '预约弹窗错字', project: 'src-auto-fix', reported: { stage: 'clarify', state: 'in_progress', by: 'auto-fix' } })
    expect(list.counts.byStage).toMatchObject({ intake: 3, dev: 3, done: 2 })
  })

  it('等人：waiting_human 的上报在卡上标「等人」，waitingOn 是负责人；?waiting= 只留等这个人的', async () => {
    const { rig, report, admin } = await board()
    await put(rig, report, 'B-1', BUG)
    await status(rig, report, 'B-1', { stage: 'confirm', state: 'waiting_human', note: '修复前确认' })
    await put(rig, report, 'B-2', BUG)
    await status(rig, report, 'B-2', { stage: 'dev', state: 'in_progress' })
    const all = (await adm(rig, admin, 'work-items')).body
    expect(find(all, 'B-1')).toMatchObject({ waitingOn: ['konglong'], status: { kind: 'waiting_human' } })
    expect(find(all, 'B-2').waitingOn).toEqual([])
    const mine = (await adm(rig, admin, 'work-items?waiting=konglong')).body
    expect(mine.items.map((i: { workItem: string }) => i.workItem)).toEqual(['B-1'])
    expect((await adm(rig, admin, 'work-items?waiting=nobody')).body.items).toEqual([])
  })

  it('筛选：source / kind / repo；非法值 400', async () => {
    const { rig, report, admin } = await board()
    const wish = (await rig.m.serviceTokens.create('wish', [], undefined, ['report'])).token
    await put(rig, report, 'IHHY-1', BUG)
    await put(rig, wish, 'REQ-0001', { title: '新需求', kind: 'requirement', source: 'wish', repo: 'Web/huyu-web' })
    const ids = async (q: string) => ((await adm(rig, admin, `work-items?${q}`)).body.items as Array<{ workItem: string }>).map(i => i.workItem)
    expect(await ids('source=wish')).toEqual(['REQ-0001'])
    expect(await ids('source=auto-fix')).toEqual(['IHHY-1'])
    expect(await ids('kind=requirement')).toEqual(['REQ-0001'])
    expect(await ids('repo=Server/review_test')).toEqual(['IHHY-1'])
    expect(await ids('q=IHHY')).toEqual(['IHHY-1'])
    expect((await adm(rig, admin, 'work-items?source=x')).status).toBe(400)
    expect((await adm(rig, admin, 'work-items?kind=x')).status).toBe(400)
  })

  it('有产物就以产物为准：上报说「完成」也不改列；上报的字段（来源、外部编号）仍叠到卡上；上报只进时间线', async () => {
    const { rig, report, admin } = await board()
    await rig.m.collab.store.put({ actor: { kind: 'person', id: 'konglong' } }, { project: 'review-test', workItem: 'IHHY-9', type: 'plan', content: '# 方案' })
    await put(rig, report, 'IHHY-9', { ...BUG, externalId: 'IHHY-9' })
    await status(rig, report, 'IHHY-9', { stage: 'done', state: 'done' })
    const card = find((await adm(rig, admin, 'work-items')).body, 'IHHY-9')
    expect(card.stage).toBe('dev') // 方案草稿 → 开发列，不是「完成」
    expect(card).toMatchObject({ source: 'auto-fix', externalId: 'IHHY-9', reported: { stage: 'done' } })
    const detail = (await adm(rig, admin, 'work-items/IHHY-9')).body
    expect(detail.timeline.some((t: { kind: string; summary: string }) => t.kind === 'report' && t.summary.includes('自动修复 · 完成'))).toBe(true)
  })

  it('只有上报的工作项详情能打开，时间线里有上报节点（含轮数和备注）', async () => {
    const { rig, report, admin } = await board()
    await put(rig, report, 'C-1', BUG)
    await status(rig, report, 'C-1', { stage: 'dev', state: 'in_progress', round: 2, note: '第 2 轮返工开始' })
    const d = (await adm(rig, admin, 'work-items/C-1')).body
    expect(d.item).toMatchObject({ workItem: 'C-1', stage: 'dev' })
    expect(d.timeline.map((t: { summary: string }) => t.summary)).toEqual(['自动修复 · 开发 · 进行中（第 2 轮） · 第 2 轮返工开始'])
    expect((await adm(rig, admin, 'work-items/NOPE')).status).toBe(404)
  })

  it('已上线：卡片进「已上线」列，等人清空；完成超过 7 天的默认不返回，finished=1 才有，finished=0 全不要', async () => {
    const { rig, report, admin } = await board()
    await put(rig, report, 'D-1', BUG)
    await status(rig, report, 'D-1', { stage: 'done', state: 'done', at: new Date(rig.clock.ms - 1000).toISOString() })
    await put(rig, report, 'D-2', BUG)
    await status(rig, report, 'D-2', { stage: 'dev', state: 'in_progress' })
    const ids = async (q: string) => ((await adm(rig, admin, `work-items${q}`)).body.items as Array<{ workItem: string }>).map(i => i.workItem).sort()
    expect(await ids('')).toEqual(['D-1', 'D-2'])
    expect(await ids('?finished=0')).toEqual(['D-2'])
    rig.clock.ms += 8 * 86_400_000
    expect(await ids('')).toEqual(['D-2'])
    expect(await ids('?finished=1')).toEqual(['D-1', 'D-2'])
    expect((await adm(rig, admin, 'work-items?finished=x')).status).toBe(400)
    const item = (await rig.m.store.reports.getItem('D-2'))!
    await rig.m.store.reports.putItem({ ...item, liveAt: new Date(rig.clock.ms).toISOString(), liveBy: 'konglong' })
    const live = find((await adm(rig, admin, 'work-items')).body, 'D-2')
    expect(live).toMatchObject({ stage: 'live', waitingOn: [], liveBy: 'konglong', status: { kind: 'done', label: '已上线' } })
  })
})
