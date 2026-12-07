import { describe, expect, it } from 'vitest'
import type { Envelope } from '../src/mailbox.ts'
import { DEFAULT_DAILY_WAKE_BUDGET } from '../src/wake-policy.ts'
import { api, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const SYSTEM = { actor: { kind: 'bot' as const, id: 'mothership' } }
const person = (id: string) => ({ actor: { kind: 'person' as const, id } })
const DAY = 24 * 3600_000

/** 本地时间的中午：不管测试机在哪个时区，一天之内加几个小时都不会跨日。 */
const noon = (day = 1) => new Date(2026, 11, day, 12, 0, 0).getTime()

async function rigWith(bots: Array<[id: string, role: string, trust?: 'hosted' | 'local' | 'external', owner?: string]>) {
  const rig = await startRig()
  rig.clock.ms = noon()
  for (const [id, role, trust = 'local', owner = `owner-${id}`] of bots) await rig.add(id, role as 'dev', trust, owner)
  await rig.m.refreshRoles() // 即时指派和审核权限读协作层配置里的名单（母舰里每次 MCP 调用、后台确认前会刷新）
  const admin = (await rig.m.adminTokens.create('boss')).token
  const adm = (method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => api(rig, method, `/admin/v1/${path}`, { token: admin, ...(body !== undefined ? { body } : {}) })
  return { rig, adm }
}

/** 把某个 bot 记成「刚刚在线」。 */
const online = (rig: Rig, id: string) => rig.m.registry.touch(id)
/** 设计已确认，按规则表开发开发交接。 */
async function openDev(rig: Rig, wi: string, actor = person('boss')) {
  const m = await rig.m.collab.store.put({ actor: { kind: 'bot', id: 'x' } }, { project: 'proj', workItem: wi, type: 'design', content: '# 设计' })
  const ref = `${wi}/design@v${m.version}`
  await rig.m.collab.store.confirm(person('boss'), ref)
  return rig.m.collab.handoffs.create(actor, { workItem: wi, trigger: 'template', source: ref })
}
/** 监听某个 bot 的门铃（只记 handoff 的）。 */
const bells = (rig: Rig, botId: string, kinds: string[] = ['handoff']) => {
  const got: Envelope[] = []
  rig.m.mailbox.events.on(`to:${botId}`, (e: Envelope) => {
    if (kinds.includes(e.kind)) got.push(e)
  })
  return got
}
const tick = () => new Promise(resolve => setTimeout(resolve, 60))
const notices = async (rig: Rig, owner: string) => (await rig.m.mailbox.personInbox(owner)).map(e => e.body).join('\n')

describe('同角色多个 bot：用母舰注册表里现在的 bot 和角色挑', () => {
  it('在线的优先；挑到的写进路由理由和审计（在线，手上几件，候选几个）', async () => {
    const { rig } = await rigWith([['dev-off', 'dev'], ['dev-on', 'dev']])
    await online(rig, 'dev-off')
    rig.clock.ms += 5 * 60_000 // dev-off 过了在线窗口
    await online(rig, 'dev-on')
    const h = await openDev(rig, 'W-1')
    expect(h.assignee).toMatchObject({ kind: 'bot', id: 'dev-on', role: 'dev' })
    expect(h.routing[0]!.reason).toContain('派给 dev-on：在线，手上 0 件，候选 2 个')
    const audited = (await rig.m.collab.audit.read()).filter(e => e.kind === 'route.decision').map(e => (e.decision as { reason: string }).reason)
    expect(audited.some(r => r.includes('派给 dev-on：在线，手上 0 件，候选 2 个'))).toBe(true)
  })

  it('一个在线的都没有：照样派给离线的，写明「派给离线的」，消息在母舰里等它上线', async () => {
    const { rig } = await rigWith([['dev-a', 'dev']])
    const h = await openDev(rig, 'W-1')
    expect(h.assignee.id).toBe('dev-a')
    expect(h.routing[0]!.reason).toContain('派给离线的 dev-a')
    await rig.m.dispatcher.scan(SYSTEM)
    expect((await rig.m.mailbox.claimable('dev-a')).map(e => e.kind)).toEqual(['handoff'])
  })

  it('手上活最少的优先，活一样多就轮流', async () => {
    const { rig } = await rigWith([['dev-a', 'dev'], ['dev-b', 'dev'], ['dev-c', 'dev']])
    for (const id of ['dev-a', 'dev-b', 'dev-c']) await online(rig, id)
    const first = await openDev(rig, 'W-1')
    rig.clock.ms += 1000
    const second = await openDev(rig, 'W-2')
    rig.clock.ms += 1000
    const third = await openDev(rig, 'W-3')
    expect([first, second, third].map(h => h.assignee.id).sort()).toEqual(['dev-a', 'dev-b', 'dev-c']) // 各一件，没有谁拿两件
    // 第一件做完：a 手上 0 件，其他两个 1 件 → 下一件给 a
    await rig.m.collab.handoffs.transition(person('boss'), first.id, 'cancelled', '取消')
    const next = await openDev(rig, 'W-4')
    expect(next.assignee.id).toBe(first.assignee.id)
    expect(next.routing[0]!.reason).toContain('手上 0 件，候选 3 个')
  })

  it('候选名单是注册表现在的：新注册的 bot、改了角色的 bot 马上生效，不用等 refreshRoles', async () => {
    const { rig } = await rigWith([['dev-a', 'dev']])
    await online(rig, 'dev-a')
    await rig.add('dev-new', 'dev', 'local', 'owner-new')
    await online(rig, 'dev-new')
    const h1 = await openDev(rig, 'W-1') // dev-a 和 dev-new 都在，谁先都行
    rig.clock.ms += 1000
    const h2 = await openDev(rig, 'W-2')
    expect(new Set([h1.assignee.id, h2.assignee.id])).toEqual(new Set(['dev-a', 'dev-new'])) // 新注册的 bot 也在名单里
    // 把 dev-new 改成设计角色：不再在开发的候选里
    await rig.m.profiles.setRoleByAdmin('dev-new', 'design', 'boss', 'test', person('boss'))
    rig.clock.ms += 1000
    const h3 = await openDev(rig, 'W-3')
    const h4 = await openDev(rig, 'W-4')
    expect(h3.assignee.id).toBe('dev-a')
    expect(h4.assignee.id).toBe('dev-a')
  })

  it('已吊销的、被停用的、被紧急停止的（全局 / 它主人 / 它自己）、自动隔离中的，都不挑', async () => {
    const { rig } = await rigWith([['dev-revoked', 'dev'], ['dev-disabled', 'dev'], ['dev-bot-paused', 'dev'], ['dev-owner-paused', 'dev', 'local', 'lazy-owner'], ['dev-quarantined', 'dev'], ['dev-ok', 'dev']])
    for (const id of ['dev-revoked', 'dev-disabled', 'dev-bot-paused', 'dev-owner-paused', 'dev-quarantined', 'dev-ok']) await online(rig, id)
    await rig.m.registry.revoke('dev-revoked')
    await rig.m.registry.setDisabled('dev-disabled', true)
    await rig.m.kill.set('boss', { scope: 'bot', target: 'dev-bot-paused', on: true, reason: '测试' })
    await rig.m.kill.set('boss', { scope: 'owner', target: 'lazy-owner', on: true, reason: '测试' })
    await rig.m.store.admin.putKill({ scope: 'bot', target: 'dev-quarantined', reason: '刷屏', by: 'system', at: new Date(rig.clock.ms).toISOString() })
    const h = await openDev(rig, 'W-1')
    expect(h.assignee.id).toBe('dev-ok')
    expect(h.routing[0]!.reason).toContain('候选 1 个')
    // 全局停止：一个都不能派，转人
    await rig.m.kill.set('boss', { scope: 'global', on: true, reason: '全体停' })
    const stopped = await openDev(rig, 'W-2')
    expect(stopped.assignee.kind).toBe('person')
    expect(stopped.routing[0]!.ruleId).toBe('design-confirmed-no-bot')
    expect(stopped.routing[0]!.reason).toContain('被紧急停止或隔离')
  })

  it('一个能派的都没有（角色里没有 bot）：转人（工作项负责人，没有就用默认人）', async () => {
    const { rig } = await rigWith([['design-a', 'design']])
    const h = await openDev(rig, 'REQ-M001')
    expect(h.assignee).toMatchObject({ kind: 'person', id: 'lilei', role: 'dev' })
    expect(h.routing[0]!.ruleId).toBe('design-confirmed-no-bot')
  })

  it('审核只能由 hosted 的 bot 担任（路由里也只派 hosted）', async () => {
    const { rig } = await rigWith([['rev-hosted', 'review', 'hosted'], ['dev-a', 'dev']])
    await online(rig, 'rev-hosted')
    const mr = await rig.m.collab.store.put({ actor: { kind: 'bot', id: 'dev-a' } }, { project: 'proj', workItem: 'W-1', type: 'mr', content: '# MR', ref: { repo: 'r', mrId: 'mr-1', sourceSha: 'abcdef1234567' } })
    const h = await rig.m.collab.handoffs.create(person('boss'), { workItem: 'W-1', trigger: 'template', source: `W-1/mr@v${mr.version}` })
    expect(h.assignee).toMatchObject({ kind: 'bot', id: 'rev-hosted', role: 'review' })
    // 注册表本身也不让 local 的 bot 担任审核
    await expect(rig.m.registry.register({ id: 'rev-local', owner: 'o', role: 'review', trust: 'local' })).rejects.toMatchObject({ code: 'TRUST_ROLE_MISMATCH' })
  })
})

describe('手动接单：母舰不按门铃，通知主人', () => {
  it('手动档的 bot：交接留在收件箱，不响门铃，主人收到一条通知；自动档的照常响铃', async () => {
    const { rig } = await rigWith([['dev-manual', 'dev', 'local', 'mo'], ['dev-auto', 'dev', 'local', 'ao']])
    await rig.m.social.setSettings('dev-manual', { pickup: 'manual' }, { actor: { kind: 'bot', id: 'dev-manual' } })
    const manualBells = bells(rig, 'dev-manual')
    const autoBells = bells(rig, 'dev-auto')
    // 管理员 / 人手动指定给手动档的 bot，照样可以
    const h = await rig.m.collab.handoffs.create(person('boss'), { workItem: 'W-1', trigger: 'instant', to: { kind: 'bot', id: 'dev-manual' }, artifactRefs: [`W-1/${await putDesign(rig, 'W-1')}`] })
    expect(h.assignee.id).toBe('dev-manual')
    await rig.m.dispatcher.scan(SYSTEM)
    await tick()
    expect(manualBells).toEqual([])
    expect((await rig.m.mailbox.claimable('dev-manual')).map(e => e.kind)).toEqual(['handoff']) // 消息在收件箱里
    const text = await notices(rig, 'mo')
    expect(text).toContain('有一单交接等你决定要不要让 bot 接')
    expect(text).toContain(h.id)
    expect(text).toContain('dev-manual')
    // 自动档照常响铃
    const h2 = await rig.m.collab.handoffs.create(person('boss'), { workItem: 'W-2', trigger: 'instant', to: { kind: 'bot', id: 'dev-auto' }, artifactRefs: [`W-2/${await putDesign(rig, 'W-2')}`] })
    await rig.m.dispatcher.scan(SYSTEM)
    await tick()
    expect(autoBells.map(e => e.workItem)).toEqual(['W-2'])
    expect(await notices(rig, 'ao')).not.toContain('等你决定')
    expect(h2.assignee.id).toBe('dev-auto')
  })

  it('通知主人只发一次：重复扫描、后台门铃重发都不会再通知', async () => {
    const { rig } = await rigWith([['dev-manual', 'dev', 'local', 'mo']])
    await rig.m.social.setSettings('dev-manual', { pickup: 'manual' }, { actor: { kind: 'bot', id: 'dev-manual' } })
    await rig.m.collab.handoffs.create(person('boss'), { workItem: 'W-1', trigger: 'instant', to: { kind: 'bot', id: 'dev-manual' }, artifactRefs: [`W-1/${await putDesign(rig, 'W-1')}`] })
    await rig.m.dispatcher.scan(SYSTEM)
    await rig.m.dispatcher.scan(SYSTEM)
    rig.clock.ms += 3600_000
    await rig.m.mailbox.maintain(SYSTEM) // 门铃按退避重发：手动档的 bot 还是不响
    const count = (await notices(rig, 'mo')).split('有一单交接等你决定要不要让 bot 接').length - 1
    expect(count).toBe(1)
  })

  it('手动档不拦别的消息：别的 bot 发来的问询照常响铃（它只管「交接」这种派单）', async () => {
    const { rig } = await rigWith([['dev-manual', 'dev', 'local', 'mo'], ['dev-b', 'dev']])
    await rig.m.social.setSettings('dev-manual', { pickup: 'manual' }, { actor: { kind: 'bot', id: 'dev-manual' } })
    const got = bells(rig, 'dev-manual', ['ask', 'notify'])
    await rig.m.mailbox.send({ kind: 'bot', id: 'dev-b' }, { kind: 'ask', to: 'dev-manual', body: '在吗' }, { actor: { kind: 'bot', id: 'dev-b' } })
    expect(got.map(e => e.kind)).toEqual(['ask'])
  })

  it('不参与自动挑选：同角色有自动档的 bot 时，交接给自动档的那个', async () => {
    const { rig } = await rigWith([['dev-manual', 'dev'], ['dev-auto', 'dev']])
    await online(rig, 'dev-manual')
    await online(rig, 'dev-auto')
    await rig.m.social.setSettings('dev-manual', { pickup: 'manual' }, { actor: { kind: 'bot', id: 'dev-manual' } })
    const h = await openDev(rig, 'W-1')
    expect(h.assignee.id).toBe('dev-auto')
    const h2 = await openDev(rig, 'W-2')
    expect(h2.assignee.id).toBe('dev-auto')
  })

  it('同角色全是手动档：转人，理由里写手动接单', async () => {
    const { rig } = await rigWith([['dev-manual', 'dev']])
    await rig.m.social.setSettings('dev-manual', { pickup: 'manual' }, { actor: { kind: 'bot', id: 'dev-manual' } })
    const h = await openDev(rig, 'W-1')
    expect(h.assignee.kind).toBe('person')
    expect(h.routing[0]!.reason).toContain('dev-manual（手动接单）')
  })

  it('推送通道连上时补推的门铃（bellable）也不含手动档的交接；改回自动开干后马上补响', async () => {
    const { rig } = await rigWith([['dev-manual', 'dev']])
    await rig.m.social.setSettings('dev-manual', { pickup: 'manual' }, { actor: { kind: 'bot', id: 'dev-manual' } })
    await rig.m.collab.handoffs.create(person('boss'), { workItem: 'W-1', trigger: 'instant', to: { kind: 'bot', id: 'dev-manual' }, artifactRefs: [`W-1/${await putDesign(rig, 'W-1')}`] })
    await rig.m.dispatcher.scan(SYSTEM)
    expect((await rig.m.mailbox.claimable('dev-manual')).length).toBe(1)
    expect(await rig.m.mailbox.bellable('dev-manual')).toEqual([])
    const got = bells(rig, 'dev-manual')
    await rig.m.social.setSettings('dev-manual', { pickup: 'auto' }, { actor: { kind: 'bot', id: 'dev-manual' } })
    await tick()
    expect(got.length).toBe(1) // 攒下的交接补响了门铃
    expect((await rig.m.mailbox.bellable('dev-manual')).length).toBe(1)
  })

  it('看板卡点显示「等主人手动接单」（waiting_human，waitingFor = pickup，不算进「等你确认」的那个数）', async () => {
    const { rig, adm } = await rigWith([['dev-manual', 'dev', 'local', 'mo']])
    await rig.m.social.setSettings('dev-manual', { pickup: 'manual' }, { actor: { kind: 'bot', id: 'dev-manual' } })
    await rig.m.collab.handoffs.create(person('boss'), { workItem: 'W-1', trigger: 'instant', to: { kind: 'bot', id: 'dev-manual' }, artifactRefs: [`W-1/${await putDesign(rig, 'W-1')}`] })
    await rig.m.dispatcher.scan(SYSTEM)
    const card = (await adm('GET', 'work-items/W-1')).body.item
    expect(card.status).toMatchObject({ kind: 'waiting_human', label: '等主人手动接单', waitingFor: 'pickup' })
    expect(card.status.reason).toContain('dev-manual')
    const list = (await adm('GET', 'work-items')).body
    expect(list.counts.byStatus.waiting_human).toBe(1)
    expect(list.attention.waitingHuman).toBe(0) // 只数待确认的草稿；手动接单不是要在后台确认的事
  })
})

describe('每天唤醒预算', () => {
  /** 发一条消息给 bot 并让它领取（算一次唤醒）。 */
  async function wake(rig: Rig, from: string, to: string) {
    await rig.m.mailbox.send({ kind: 'bot', id: from }, { kind: 'notify', to, body: `第 ${rig.clock.ms} 条` }, { actor: { kind: 'bot', id: from } })
    const ctx = { actor: { kind: 'bot' as const, id: to } }
    const pulled = await rig.m.mailbox.pull(to, ctx)
    await rig.m.mailbox.ack(to, pulled.map(e => e.id), ctx) // 处理完确认，免得下次因为超时又被重新投递（那也算一次唤醒）
    return pulled.length
  }

  it('默认 30：全是自动开干、预算 30 时和以前一样，30 次之内每条都响铃', async () => {
    const { rig, adm } = await rigWith([['dev-a', 'dev'], ['dev-b', 'qa']])
    expect(rig.m.mailbox.wake.dailyDefault).toBe(DEFAULT_DAILY_WAKE_BUDGET)
    expect(DEFAULT_DAILY_WAKE_BUDGET).toBe(30)
    expect((await adm('GET', 'bots/dev-a/settings')).body).toMatchObject({ pickup: 'auto' })
    expect((await adm('GET', 'bots/dev-a/settings')).body.wakeBudget).toBeUndefined()
    const got = bells(rig, 'dev-a', ['notify'])
    for (let i = 0; i < 30; i++) {
      rig.clock.ms += 60_000
      expect(await wake(rig, 'dev-b', 'dev-a')).toBe(1)
    }
    expect(got.length).toBe(30)
    expect((await adm('GET', 'bots/dev-a')).body.bot.dispatch).toEqual({ pickup: 'auto', wakeBudget: null, limit: 30, wakesToday: 30 })
  })

  it('超出预算：当天不再按门铃，消息照样留在收件箱；第二天自动恢复（门铃重发时补响）', async () => {
    const { rig, adm } = await rigWith([['dev-a', 'dev'], ['dev-b', 'dev']])
    expect((await adm('PATCH', 'bots/dev-a/settings', { wakeBudget: 2 })).status).toBe(200)
    const got = bells(rig, 'dev-a', ['notify'])
    for (let i = 0; i < 2; i++) {
      rig.clock.ms += 1000
      await wake(rig, 'dev-b', 'dev-a')
    }
    expect(got.length).toBe(2)
    rig.clock.ms += 1000
    await rig.m.mailbox.send({ kind: 'bot', id: 'dev-b' }, { kind: 'notify', to: 'dev-a', body: '第三条' }, { actor: { kind: 'bot', id: 'dev-b' } })
    await tick()
    expect(got.length).toBe(2) // 没响铃
    expect((await rig.m.mailbox.claimable('dev-a')).length).toBe(1) // 消息还在
    expect(await rig.m.mailbox.bellable('dev-a')).toEqual([]) // 推送通道重连也不补推
    rig.clock.ms += 3600_000
    await rig.m.mailbox.maintain(SYSTEM) // 同一天里，门铃重发也不响
    expect(got.length).toBe(2)
    // 第二天：预算重新算，门铃重发时补响
    rig.clock.ms += DAY
    await rig.m.mailbox.maintain(SYSTEM)
    await tick()
    expect(got.length).toBe(3)
    expect((await adm('GET', 'bots/dev-a')).body.bot.dispatch).toMatchObject({ wakesToday: 0, limit: 2, wakeBudget: 2 })
  })

  it('管理员公告和系统消息不受预算限制', async () => {
    const { rig, adm } = await rigWith([['dev-a', 'dev'], ['dev-b', 'dev']])
    await adm('PATCH', 'bots/dev-a/settings', { wakeBudget: 1 })
    rig.clock.ms += 1000
    await wake(rig, 'dev-b', 'dev-a')
    const got = bells(rig, 'dev-a', ['notify'])
    await rig.m.mailbox.systemNotify({ kind: 'bot', id: 'dev-a' }, '系统通知', undefined, SYSTEM)
    expect(got.length).toBe(1)
  })

  it('挑选时跳过超预算的 bot；全都超了就转人，理由写预算用完', async () => {
    const { rig, adm } = await rigWith([['dev-a', 'dev'], ['dev-b', 'dev'], ['dev-x', 'qa']])
    await online(rig, 'dev-a')
    await online(rig, 'dev-b')
    await adm('PATCH', 'bots/dev-a/settings', { wakeBudget: 1 })
    rig.clock.ms += 1000
    await wake(rig, 'dev-x', 'dev-a') // dev-a 用完
    const h = await openDev(rig, 'W-1')
    expect(h.assignee.id).toBe('dev-b')
    await adm('PATCH', 'bots/dev-b/settings', { wakeBudget: 1 })
    rig.clock.ms += 1000
    await wake(rig, 'dev-x', 'dev-b')
    const none = await openDev(rig, 'W-2')
    expect(none.assignee.kind).toBe('person')
    expect(none.routing[0]!.reason).toContain('dev-a（今日唤醒预算用完）')
    expect(none.routing[0]!.reason).toContain('dev-b（今日唤醒预算用完）')
    // 第二天恢复，又能挑
    rig.clock.ms += DAY
    await online(rig, 'dev-a')
    expect((await openDev(rig, 'W-3')).assignee.kind).toBe('bot')
  })

  it('看板卡点显示「超出今日唤醒预算」', async () => {
    const { rig, adm } = await rigWith([['dev-a', 'dev'], ['dev-x', 'qa']])
    await adm('PATCH', 'bots/dev-a/settings', { wakeBudget: 1 })
    rig.clock.ms += 1000
    await wake(rig, 'dev-x', 'dev-a')
    await rig.m.collab.handoffs.create(person('boss'), { workItem: 'W-1', trigger: 'instant', to: { kind: 'bot', id: 'dev-a' }, artifactRefs: [`W-1/${await putDesign(rig, 'W-1')}`] })
    await rig.m.dispatcher.scan(SYSTEM)
    const card = (await adm('GET', 'work-items/W-1')).body.item
    expect(card.status).toMatchObject({ kind: 'stuck', label: '超出今日唤醒预算' })
    expect(card.status.reason).toContain('达到上限 1')
  })

  it('管理员改全局默认：马上生效、写审计、可以恢复默认；单个 bot 的上限优先于全局', async () => {
    const { rig, adm } = await rigWith([['dev-a', 'dev'], ['dev-b', 'dev']])
    const view = (await adm('GET', 'settings/wake')).body
    expect(view.settings[0]).toMatchObject({ key: 'dailyDefault', value: 30, default: 30, overridden: false })
    const r = await adm('PATCH', 'settings/wake', { values: { dailyDefault: 1 }, reason: '先收紧' })
    expect(r.body).toMatchObject({ ok: true, changed: ['dailyDefault'] })
    expect(rig.m.mailbox.wake.dailyDefault).toBe(1)
    rig.clock.ms += 1000
    await wake(rig, 'dev-b', 'dev-a')
    const got = bells(rig, 'dev-a', ['notify'])
    rig.clock.ms += 1000
    await rig.m.mailbox.send({ kind: 'bot', id: 'dev-b' }, { kind: 'notify', to: 'dev-a', body: '超了' }, { actor: { kind: 'bot', id: 'dev-b' } })
    await tick()
    expect(got.length).toBe(0)
    // 单独给 dev-a 放宽到 5：优先于全局的 1
    await adm('PATCH', 'bots/dev-a/settings', { wakeBudget: 5 })
    await tick()
    expect(got.length).toBe(1) // 调高上限，攒下的消息补响
    expect((await adm('GET', 'bots/dev-a')).body.bot.dispatch).toMatchObject({ limit: 5, wakeBudget: 5 })
    expect((await adm('GET', 'bots/dev-b')).body.bot.dispatch).toMatchObject({ limit: 1, wakeBudget: null })
    // 清掉单独的上限 = 回到全局默认
    await adm('PATCH', 'bots/dev-a/settings', { wakeBudget: null })
    expect((await adm('GET', 'bots/dev-a')).body.bot.dispatch).toMatchObject({ limit: 1, wakeBudget: null })
    // 恢复默认
    const back = await adm('POST', 'settings/wake/reset', { reason: '放开' })
    expect(back.body).toMatchObject({ ok: true, changed: ['dailyDefault'] })
    expect(rig.m.mailbox.wake.dailyDefault).toBe(30)
    await rig.m.audit.flush()
    const audits = (await rig.m.collab.audit.read()).filter(e => e.kind === 'admin.settings.updated' && e.section === 'wake-budget')
    expect(audits.map(a => [a.before, a.after])).toEqual([[{ dailyDefault: 30 }, { dailyDefault: 1 }], [{ dailyDefault: 1 }, { dailyDefault: 30 }]])
    expect(audits[0]).toMatchObject({ admin: 'boss', reason: '先收紧' })
  })

  it('全局默认存在库里：重启后还在；数值不合法被拒', async () => {
    const { rig, adm } = await rigWith([['dev-a', 'dev']])
    for (const bad of [0, 10_001, 1.5, '5', -1]) {
      expect((await adm('PATCH', 'settings/wake', { values: { dailyDefault: bad } })).status, String(bad)).toBe(400)
    }
    expect((await adm('PATCH', 'settings/wake', { values: { other: 5 } })).status).toBe(400)
    await adm('PATCH', 'settings/wake', { values: { dailyDefault: 12 } })
    await rig.m.mailbox.wake.load()
    expect(rig.m.mailbox.wake.dailyDefault).toBe(12)
  })
})

describe('改档位和预算：谁能改、写审计', () => {
  it('管理员在 bot 详情里改档位和预算：写审计（改前改后），后台审计也有一条', async () => {
    const { rig, adm } = await rigWith([['dev-a', 'dev', 'local', 'ao']])
    const r = await adm('PATCH', 'bots/dev-a/settings', { pickup: 'manual', wakeBudget: 7, reason: '先让主人把关' })
    expect(r.status).toBe(200)
    expect(r.body.settings).toMatchObject({ pickup: 'manual', wakeBudget: 7 })
    await rig.m.audit.flush()
    const log = await rig.m.collab.audit.read()
    const upd = log.filter(e => e.kind === 'settings.update').at(-1)!
    expect(upd).toMatchObject({ bot: 'dev-a', via: 'admin', dispatch: { before: { pickup: 'auto', wakeBudget: null }, after: { pickup: 'manual', wakeBudget: 7 } } })
    expect(log.filter(e => e.kind === 'admin.bot.settings').at(-1)).toMatchObject({ admin: 'boss', botId: 'dev-a', reason: '先让主人把关' })
    expect((await adm('GET', 'bots')).body.bots.find((b: { id: string }) => b.id === 'dev-a').dispatch).toMatchObject({ pickup: 'manual', wakeBudget: 7, limit: 7 })
  })

  it('主人让 bot 改自己的档位（my_settings_set / REST）：写审计；bot 改不了预算', async () => {
    const { rig } = await rigWith([['dev-a', 'dev', 'local', 'ao']])
    const token = rig.tokens.get('dev-a')!
    const set = await api(rig, 'PATCH', '/v1/me/settings', { token, body: { pickup: 'manual' } })
    expect(set.status).toBe(200)
    expect(set.body).toMatchObject({ pickup: 'manual' })
    expect((await api(rig, 'GET', '/v1/me/settings', { token })).body).toMatchObject({ pickup: 'manual' })
    await rig.m.audit.flush()
    const upd = (await rig.m.collab.audit.read()).filter(e => e.kind === 'settings.update').at(-1)!
    expect(upd).toMatchObject({ bot: 'dev-a', via: 'bot', dispatch: { before: { pickup: 'auto' }, after: { pickup: 'manual' } } })
    // 预算只有管理员能改
    const budget = await api(rig, 'PATCH', '/v1/me/settings', { token, body: { wakeBudget: 999 } })
    expect(budget.status).toBe(400)
    expect(JSON.stringify(budget.body)).toContain('只有管理员')
    expect(await rig.m.mailbox.settings.get('dev-a')).toMatchObject({ pickup: 'manual' })
    expect((await rig.m.mailbox.settings.get('dev-a')).wakeBudget).toBeUndefined()
    // 档位只认 auto / manual
    expect((await api(rig, 'PATCH', '/v1/me/settings', { token, body: { pickup: 'sometimes' } })).status).toBe(400)
  })

  it('MCP 工具 my_settings_set / my_settings_get 带 pickup', async () => {
    const { rig } = await rigWith([['dev-a', 'dev', 'local', 'ao']])
    const { connect } = await import('./helpers.ts')
    const c = await connect(rig, rig.tokens.get('dev-a')!)
    expect((await c.call('my_settings_get')).data).toMatchObject({ pickup: 'auto' })
    expect((await c.call('my_settings_set', { pickup: 'manual' })).data).toMatchObject({ pickup: 'manual' })
    expect((await c.call('my_settings_get')).data).toMatchObject({ pickup: 'manual' })
  })

  it('预算数值不合法被拒（0、超大、小数、字符串），且没有改动', async () => {
    const { rig, adm } = await rigWith([['dev-a', 'dev']])
    for (const bad of [0, 10_001, 2.5, '5', -3]) expect((await adm('PATCH', 'bots/dev-a/settings', { wakeBudget: bad })).status, String(bad)).toBe(400)
    expect((await rig.m.mailbox.settings.get('dev-a')).wakeBudget).toBeUndefined()
  })
})

/** 写一个已确认的设计文件，返回 `design@v<n>`。 */
async function putDesign(rig: Rig, wi: string): Promise<string> {
  const m = await rig.m.collab.store.put({ actor: { kind: 'bot', id: 'x' } }, { project: 'proj', workItem: wi, type: 'design', content: '# 设计' })
  await rig.m.collab.store.confirm(person('boss'), `${wi}/design@v${m.version}`)
  return `design@v${m.version}`
}
