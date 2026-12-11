import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, byText, pageText, startEnv, waitFor } from './helpers.mjs'

let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
})
afterEach(() => env.close())

const rows = (root = document) => $$('tbody tr', root)
const rowOf = code => rows().find(tr => $('code', tr)?.textContent === code)
const card = text => $$('article.item').find(a => a.textContent.includes(text))
const stat = label => $$('.stat').find(c => c.textContent.includes(label))
const select = (name, value) => {
  const el = $(`select[name="${name}"]`)
  el.value = value
  el.dispatchEvent(new Event('change', { bubbles: true }))
}
const search = () => $('.filter-bar button[type="submit"]').click()

describe('九个页面都能加载并显示示例数据', () => {
  it('总览：数字、需要处理的事、导航上的数字', async () => {
    expect($('h1.view-title').textContent).toBe('总览')
    expect(stat('bot 在线').textContent).toContain('3 / 5')
    expect(stat('死信').textContent).toContain('2')
    expect(stat('待批准').textContent).toContain('6')
    expect(stat('紧急停止').textContent).toContain('正常')
    expect(pageText()).toContain('有 6 项待批准')
    expect($('a[data-view="pending"] .nav-badge').textContent).toBe('6')
    expect($('a[data-view="dead"] .nav-badge').textContent).toBe('3')
    expect($('a[data-view="kill"] .nav-badge').hidden).toBe(true)
    expect($('a[data-view="overview"]').getAttribute('aria-current')).toBe('page')
  })

  it('bot 名录：状态、租约、健康（含绑定异常和上报过期）、操作按钮', async () => {
    await env.view('bots')
    expect(rows()).toHaveLength(7)
    const li = rowOf('li-dev')
    expect(li.textContent).toContain('在线')
    expect(li.textContent).toContain('mac-lilei')
    expect(li.textContent).toContain('DS Bot 0.4.3')
    expect(li.textContent).toContain('唤醒 5')
    const wang = rowOf('wang-req')
    expect(wang.textContent).toContain('离线')
    expect(wang.textContent).toContain('绑定异常')
    expect(wang.textContent).toContain('上报已过期')
    expect(rowOf('zhang-design').textContent).toContain('失败 3')
    expect(rowOf('partner-x').textContent).toContain('还剩 20 天')
    expect(rowOf('review-1').textContent).toContain('没有上报')
    const assistant = rowOf('li-assistant')
    expect(assistant.textContent).toContain('已停用')
    expect(byText('button', '启用', assistant)).toBeTruthy()
    expect(byText('button', '停用', assistant)).toBeUndefined()
    const old = rowOf('old-test')
    expect(old.textContent).toContain('已吊销')
    expect($$('button', old)).toHaveLength(0)
  })

  it('bot 名录：按角色、状态筛选会重新向接口查询', async () => {
    await env.view('bots')
    select('role', 'review')
    search()
    await waitFor(() => rows().length === 1)
    expect(rowOf('review-1')).toBeTruthy()
    expect(env.fake.requests.at(-1).path).toContain('role=review')
    select('role', '')
    select('status', 'revoked')
    search()
    await waitFor(() => rows().length === 1 && rowOf('old-test'))
  })

  it('待批准：设备码（含「已存在：换发令牌」提醒）和团队记忆提议（含改动前后对照）', async () => {
    await env.view('pending')
    expect($$('.user-code').map(e => e.textContent).sort()).toEqual(['H4TN-9ZCA', 'KQ7M-2XPD'])
    expect(card('H4TN-9ZCA').textContent).toContain('已存在：批准 = 换发令牌')
    expect(card('KQ7M-2XPD').textContent).not.toContain('已存在')
    expect($$('article.item code').map(e => e.textContent)).toEqual(expect.arrayContaining(['TMP-b1', 'TMP-b2', 'TMP-b3']))
    const diff = card('TMP-b2')
    expect($$('pre', diff)).toHaveLength(2)
    expect($('pre.old', diff).textContent).toContain('工作项-页面-版本」命名')
    expect($('pre.new', diff).textContent).toContain('版本-日期')
    expect(card('TMP-b3').textContent).toContain('将删除这条')
    expect(card('TMP-b1').textContent).toContain('新增')
  })

  it('待批准：切到「包括已处理的」能看到已批准 / 已拒绝 / 已生效的', async () => {
    await env.view('pending')
    const [devSel, , propSel] = $$('.panel-actions select')
    devSel.value = 'all'
    devSel.dispatchEvent(new Event('change'))
    propSel.value = 'all'
    propSel.dispatchEvent(new Event('change'))
    await waitFor(() => $$('.user-code').length === 4 && $$('article.item code').some(e => e.textContent === 'TMP-b4'))
    expect(card('RB3C-77QE').textContent).toContain('已拒绝')
    expect(card('XW2F-A9KL').textContent).toContain('已批准')
    expect(card('TMP-b4').textContent).toContain('已拒绝')
    expect(card('TMP-b4').textContent).toContain('正文已被规则拒绝，不保存')
    expect(card('TMP-b4').textContent).toContain('LOOKS_SECRET')
  })

  it('消息：只有元数据，没有正文；标签只当文字显示', async () => {
    await env.view('messages')
    expect(rows()).toHaveLength(20)
    expect(pageText()).not.toContain('设计稿已出')
    expect(pageText()).not.toContain('onerror')
    expect(rows()[0].textContent).toContain('wang-req')
    expect(rows()[0].textContent).toContain('待投递')
    expect($$('tbody img:not(.avatar)')).toHaveLength(0)
    const dead = rows().find(tr => tr.textContent.includes('收件人 5 次领取都没有确认'))
    expect(dead.textContent).toContain('死信')
  })

  it('消息：按状态、bot、种类筛选', async () => {
    await env.view('messages')
    select('status', 'dead')
    search()
    await waitFor(() => rows().length === 2)
    select('status', '')
    $('input[name="bot"]').value = 'partner-x'
    search()
    await waitFor(() => rows().length === 1)
    expect(rows()[0].textContent).toContain('已过期')
    $('input[name="bot"]').value = ''
    select('kind', 'answer')
    search()
    await waitFor(() => rows().length === 2)
    const last = env.fake.requests.at(-1).path
    expect(last).toContain('kind=answer')
    expect(last).toContain('limit=50')
  })

  it('消息：翻页（加载更多）', async () => {
    const t = new Date().toISOString()
    for (let i = 0; i < 60; i++) {
      env.fake.state.messages.push({ id: `X-${i}`, seq: 100 + i, sender: 'a', recipient: 'b', kind: 'notify', workItem: null, hop: 1, status: 'acked', attempts: 1, createdAt: t, deliveredAt: null, ackedAt: null, deadAt: null, lastError: null, replyTo: null, body: 'x', refs: [] })
    }
    await env.view('messages')
    expect(rows()).toHaveLength(50)
    byText('button', '加载更多').click()
    await waitFor(() => rows().length === 80)
    expect(byText('button', '加载更多')).toBeUndefined()
    expect(pageText()).toContain('共 80 条，没有更多了')
  })

  it('交接：按任务分组、组里一行一个交接、状态历史、按类别筛选', async () => {
    await env.view('handoffs')
    const group = wi => $(`article.ho-group[data-work-item="${wi}"]`)
    expect($$('article.ho-group').map(a => a.dataset.workItem)).toEqual(['BUG-3454', 'REQ-0008', 'REQ-0009']) // 都在「要处理」，最近更新的在前
    expect(group('REQ-0008').textContent).toContain('库存提醒阈值可配置')
    expect(group('REQ-0008').textContent).toContain('共 2 个交接')
    expect($$('li.ho-row', group('REQ-0008')).map(r => r.dataset.handoff)).toEqual(['H-0001', 'H-0002'])
    expect($('li[data-handoff="H-0003"]').textContent).toContain('评审中')
    const h2 = $('li[data-handoff="H-0002"]')
    expect(h2.textContent).toContain('MR !140 已提交')
    expect(h2.textContent).toContain('状态历史（4 步）')
    expect($('ol.history', h2)).toBeNull()
    $('.ho-hist-toggle', h2).click()
    const history = $('ol.history', $('li[data-handoff="H-0002"]'))
    expect(history.textContent).toContain('路由到开发')
    expect(history.textContent).toContain('MR !140 已提交')
    expect($('.board-chip[data-category=""] .board-chip-count').textContent).toBe('3')
    $('.board-chip[data-category="done"]').click()
    expect($$('article.ho-group')).toHaveLength(0)
    expect(pageText()).toContain('没有符合条件的任务')
  })

  it('死信和熔断：两个列表', async () => {
    await env.view('dead')
    const [deadPanel, breakerPanel] = $$('section.panel')
    expect(rows(deadPanel)).toHaveLength(2)
    expect(deadPanel.textContent).toContain('收件人 5 次领取都没有确认')
    expect(rows(breakerPanel)).toHaveLength(1)
    expect(breakerPanel.textContent).toContain('li-dev')
    expect(breakerPanel.textContent).toContain('zhang-design')
    expect(breakerPanel.textContent).toContain('⇄')
    expect(breakerPanel.textContent).toContain('REQ-0009')
  })

  it('团队记忆：当前生效和变更历史', async () => {
    await env.view('memory')
    const [current, history] = $$('section.panel')
    expect(rows(current)).toHaveLength(3)
    expect(current.textContent).toContain('评审只看正确性、安全和测试')
    expect(current.textContent).not.toContain('临时约定')
    expect($$('.timeline-item', history)).toHaveLength(6)
    expect(history.textContent).toContain('删除')
    expect(history.textContent).not.toContain('评审只看正确性') // 变更历史只写摘要，不写正文
  })

  it('审计：列表、事件类型下拉、按类型筛选', async () => {
    await env.view('audit')
    expect(rows().length).toBeGreaterThan(20)
    await waitFor(() => $$('select[name="kind"] option').some(o => o.value === 'device.start'))
    select('kind', 'device.start')
    search()
    await waitFor(() => rows().length === 3)
    expect(rows().every(tr => tr.textContent.includes('device.start'))).toBe(true)
    expect(rows()[0].textContent).toContain('母舰（系统）')
  })

  it('紧急停止：没有停止时是绿色提示，三个入口都在', async () => {
    await env.view('kill')
    expect($('.kill-status.off').textContent).toContain('没有任何紧急停止')
    expect(byText('button', '全局紧急停止…')).toBeTruthy()
    expect($('#kill-owner').options.length).toBeGreaterThan(1)
    expect($('#kill-bot').options.length).toBe(6) // 吊销的不在里面
    expect(byText('button', '停止这个 bot…')).toBeTruthy()
  })
})

describe('页面切换', () => {
  it('地址栏 #/页面名 能直接定位；不认识的回到总览；导航高亮当前页', async () => {
    location.hash = '#/kill'
    await waitFor(() => $('.view-body[data-view="kill"]'))
    expect($('a[data-view="kill"]').classList.contains('active')).toBe(true)
    expect(document.title).toContain('紧急停止')
    expect($$('.nav a.active')).toHaveLength(1)
    for (const h of ['#/messages', '#/conversations', '#/handoffs', '#/bot/li-dev']) {
      location.hash = h
      await waitFor(() => $('.view-body') && location.hash === h && $$('.nav a.active').length === 1)
    }
    location.hash = '#/nonsense'
    await waitFor(() => $('.view-body[data-view="overview"]'))
    expect($('h1.view-title').textContent).toBe('总览')
  })
})

describe('自动刷新', () => {
  it('另一位管理员触发紧急停止后，不用点任何东西，顶栏红条和导航红点自己出现', async () => {
    await env.close()
    env = await startEnv({ app: { pollMs: 40 } })
    await env.login()
    expect($('.kill-banner')).toBeNull()
    env.fake.state.kill.global = { reason: '别处触发', by: 'other', at: new Date().toISOString() }
    await waitFor(() => $('.kill-banner'))
    expect($('.kill-banner').textContent).toContain('紧急停止生效中')
    expect($('a[data-view="kill"] .nav-badge').textContent).toBe('!')
  })
})

describe('数据里的标签只当文字', () => {
  it('bot 的显示名里有 HTML 标签，页面上不会变成真的标签', async () => {
    env.fake.state.bots[0].displayName = '<b id="pwn">加粗</b><img src=x onerror=alert(1)>'
    await env.view('bots')
    expect($('#pwn')).toBeNull()
    expect($$('tbody img:not(.avatar)')).toHaveLength(0)
    expect(rowOf('li-dev').textContent).toContain('<b id="pwn">加粗</b>')
  })
})
