import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, dialogCancel, dialogOk, lastAudit, pageText, posts, startEnv, type, waitFor } from './helpers.mjs'

let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
})
afterEach(() => env.close())

const rows = (root = document) => $$('tbody tr', root)
const selectMode = value => {
  const el = $('#bc-mode')
  el.value = value
  el.dispatchEvent(new Event('change', { bubbles: true }))
}
const check = (name, value) => {
  const box = $$(`input[name="${name}"]`).find(i => i.value === value)
  box.checked = true
  box.dispatchEvent(new Event('change', { bubbles: true }))
}
const preview = () => $('.preview').textContent
const go = async (hash, selector) => {
  location.hash = hash
  await waitFor(() => $(selector) && !$('.loading', $(selector)))
}

describe('周知页：写一条周知', () => {
  it('选「全部」：先显示收件人数；正文为空发不了；发送要二次确认，取消不发请求', async () => {
    await env.view('broadcasts')
    await waitFor(() => preview().includes('将发给 5 个 bot'))
    const send = byText('button', '发送…')
    expect(send.disabled).toBe(true) // 正文还是空的
    type($('#bc-body'), '今晚 8 点发版')
    expect($('.counter').textContent).toBe('8 / 1000')
    await waitFor(() => !send.disabled)

    send.click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('确认发送周知')
    expect(dialog().textContent).toContain('全部 bot')
    expect(dialog().textContent).toContain('共 5 个 bot')
    expect(dialog().textContent).toContain('今晚 8 点发版')
    dialogCancel().click()
    await waitFor(() => !dialog())
    expect(posts(env.fake)).not.toContain('/admin/v1/broadcasts')
  })

  it('发送：带标题、重要程度、要求已读；发出后跳到详情页，每个 bot 都在排队；写审计', async () => {
    await env.view('broadcasts')
    await waitFor(() => preview().includes('5 个 bot'))
    type($('#bc-title'), '发版通知')
    type($('#bc-body'), '今晚 8 点发版，请提前提交')
    $('#bc-ack').checked = true
    const pr = $('#bc-priority')
    pr.value = 'important'
    pr.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => !byText('button', '发送…').disabled)
    byText('button', '发送…').click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('重要')
    expect(dialog().textContent).toContain('要（插件确认后才算已读')
    dialogOk().click()
    await waitFor(() => $('.view-body[data-view="broadcast"]') && !$('.loading', $('.view-body[data-view="broadcast"]')))
    expect(pageText()).toContain('发版通知')
    expect(rows()).toHaveLength(5)
    expect(rows().every(r => r.textContent.includes('排队中'))).toBe(true)
    expect(pageText()).toContain('收件 5')
    expect(lastAudit(env.fake, 'admin.broadcast.send')).toMatchObject({ admin: 'demo-admin', recipients: 5, requireAck: true, priority: 'important' })
    expect(JSON.stringify(lastAudit(env.fake, 'admin.broadcast.send'))).not.toContain('今晚 8 点发版') // 审计里没有正文
  })

  it('按角色：勾选后人数变化；一个都没勾发不了', async () => {
    await env.view('broadcasts')
    selectMode('roles')
    await waitFor(() => preview() === '还没选对象')
    type($('#bc-body'), '开发请注意')
    expect(byText('button', '发送…').disabled).toBe(true)
    check('role', 'backend')
    await waitFor(() => preview().includes('将发给 1 个 bot')) // li-dev
    check('role', 'frontend')
    await waitFor(() => preview().includes('将发给 2 个 bot')) // li-dev、partner-x
    expect(byText('button', '发送…').disabled).toBe(false)
  })

  it('按主人、勾选 bot；被紧急停止的 bot 在预览里说明会跳过', async () => {
    await env.view('broadcasts')
    selectMode('owners')
    await waitFor(() => $$('input[name="owner"]').length > 0)
    check('owner', 'lilei')
    await waitFor(() => preview().includes('将发给 2 个 bot')) // li-dev、review-1（停用和吊销的不算）
    env.fake.state.kill.bots.push({ target: 'li-dev', reason: '排查', by: 'x', at: new Date().toISOString() })
    selectMode('bots')
    await waitFor(() => $$('input[name="bot"]').length >= 5)
    check('bot', 'li-dev')
    await waitFor(() => preview().includes('现在被紧急停止，这次会跳过'))
  })

  it('从 bot 名录点「发周知…」：对象已经选好是那个 bot', async () => {
    await env.view('bots')
    const row = $$('tbody tr').find(tr => $('code', tr)?.textContent === 'zhang-design')
    byText('button', '发周知…', row).click()
    await waitFor(() => $('.view-body[data-view="broadcasts"]') && $('#bc-mode')?.value === 'bots')
    await waitFor(() => preview().includes('将发给 1 个 bot'))
    expect($$('input[name="bot"]').filter(i => i.checked).map(i => i.value)).toEqual(['zhang-design'])
  })

  it('接口拒绝时错误留在确认弹窗里', async () => {
    await env.view('broadcasts')
    await waitFor(() => preview().includes('5 个 bot'))
    type($('#bc-body'), '会失败')
    await waitFor(() => !byText('button', '发送…').disabled)
    byText('button', '发送…').click()
    await waitFor(dialog)
    env.fake.inject.failNext = { status: 400, error: 'bad_request', message: '没有符合条件的 bot，没有发出' }
    dialogOk().click()
    await waitFor(() => dialog()?.textContent.includes('没有符合条件的 bot'))
  })
})

describe('周知：列表和详情', () => {
  it('列表：标题、对象、要求已读、进度（收件 / 已送达 / 已读 / 未送达）、谁发的', async () => {
    await env.view('broadcasts')
    await waitFor(() => rows().length === 2)
    const first = rows().find(r => r.textContent.includes('周五晚上 8 点发版'))
    expect(first.textContent).toContain('重要')
    expect(first.textContent).toContain('全部 bot')
    expect(first.textContent).toContain('收件 5')
    expect(first.textContent).toContain('已送达 3')
    expect(first.textContent).toContain('已读 2')
    expect(first.textContent).toContain('未送达 2')
    const second = rows().find(r => r.textContent.includes('令牌下周三到期'))
    expect(second.textContent).toContain('指定 bot：li-dev')
    expect(second.textContent).toContain('不要')
  })

  /** 没要求已读的周知：li-dev 领取了（自动记成已送达）、zhang-design 领取后自己确认过、review-1 还在排队。 */
  const noAckCast = () => ({
    id: 'BC-noack001', title: '查看电脑配置', body: '请各位把电脑配置发给我。', priority: 'normal', requireAck: false, target: { all: true }, createdBy: 'lilei', createdAt: new Date().toISOString(),
    recipients: [
      { botId: 'li-dev', status: 'delivered', messageId: 'M-na-1', skippedReason: null, attempts: 1, deliveredAt: new Date().toISOString(), ackedAt: null, lastError: null },
      { botId: 'zhang-design', status: 'read', messageId: 'M-na-2', skippedReason: null, attempts: 1, deliveredAt: new Date().toISOString(), ackedAt: new Date().toISOString(), lastError: null },
      { botId: 'review-1', status: 'queued', messageId: 'M-na-3', skippedReason: null, attempts: 0, deliveredAt: null, ackedAt: null, lastError: null }
    ]
  })

  it('没要求已读的周知：列表写「已送达（无需确认）」，和 bot 自己确认的「已读」分开数；要求已读的写法不变', async () => {
    env.fake.state.broadcasts.push(noAckCast())
    await env.view('broadcasts')
    await waitFor(() => rows().length === 3)
    const noAck = rows().find(r => r.textContent.includes('查看电脑配置'))
    expect(noAck.textContent).toContain('收件 3')
    expect(noAck.textContent).toContain('已送达（无需确认）1')
    expect(noAck.textContent).toContain('已读 1（bot 自己确认的）')
    expect(noAck.textContent).toContain('未送达 1')
    const ack = rows().find(r => r.textContent.includes('周五晚上 8 点发版'))
    expect(ack.textContent).toContain('已送达 3')
    expect(ack.textContent).toContain('已读 2')
    expect(ack.textContent).not.toContain('无需确认')
    // 没有人确认过的没要求已读的周知：不出现「已读」
    const plain = rows().find(r => r.textContent.includes('令牌下周三到期'))
    expect(plain.textContent).toContain('已送达（无需确认）1')
    expect(plain.textContent).not.toContain('已读')
  })

  it('没要求已读的周知详情：领取了的 bot 状态是「已送达（无需确认）」、已读列写「无需确认」；自己确认过的才是已读', async () => {
    env.fake.state.broadcasts.push(noAckCast())
    await go('#/broadcast/BC-noack001', '.view-body[data-view="broadcast"]')
    const rowOf = id => rows().find(tr => $('.bot-id', tr)?.textContent === id)
    expect(rowOf('li-dev').textContent).toContain('已送达（无需确认）')
    expect($$('td', rowOf('li-dev')).some(td => td.textContent === '无需确认')).toBe(true)
    expect(rowOf('zhang-design').textContent).toContain('已读（bot 自己确认的）')
    expect(rowOf('zhang-design').textContent).not.toContain('无需确认')
    expect(rowOf('review-1').textContent).toContain('排队中')
    // 要求已读的周知详情不变
    await go('#/broadcast/BC-7a1c0001', '.view-body[data-view="broadcast"]')
    expect(rows().find(tr => $('.bot-id', tr)?.textContent === 'review-1').textContent).not.toContain('无需确认')
  })

  it('详情：每个 bot 的状态（已读 / 已送达 / 排队 / 过期）；有未送达的才有「重发」；重发要确认并写审计', async () => {
    await go('#/broadcast/BC-7a1c0001', '.view-body[data-view="broadcast"]')
    const rowOf = id => rows().find(tr => $('.bot-id', tr)?.textContent === id)
    expect(rowOf('li-dev').textContent).toContain('已读')
    expect(rowOf('review-1').textContent).toContain('已送达')
    expect(rowOf('wang-req').textContent).toContain('排队中')
    expect(rowOf('partner-x').textContent).toContain('已过期')
    expect(rowOf('partner-x').textContent).toContain('超过保留期')
    expect(pageText()).toContain('今晚 8 点发版')

    byText('button', '重发给未送达的…').click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('2 个 bot 还没送达')
    dialogCancel().click()
    await waitFor(() => !dialog())
    expect(posts(env.fake).some(p => p.endsWith('/resend'))).toBe(false)

    byText('button', '重发给未送达的…').click()
    await waitFor(dialog)
    dialogOk().click()
    await waitFor(() => !dialog())
    expect(posts(env.fake).some(p => p.includes('BC-7a1c0001/resend'))).toBe(true)
    expect(lastAudit(env.fake, 'admin.broadcast.resend')).toMatchObject({ admin: 'demo-admin', resent: 2 })
    await waitFor(() => rowOf('partner-x').textContent.includes('排队中')) // 过期的放回了队列
  })

  it('全部送达以后没有「重发」按钮；没有这次广播显示错误', async () => {
    await go('#/broadcast/BC-7a1c0002', '.view-body[data-view="broadcast"]')
    expect(byText('button', '重发给未送达的…')).toBeUndefined()
    expect(pageText()).toContain('指定 bot：li-dev')
    await go('#/broadcast/BC-nope', '.view-body[data-view="broadcast"]')
    await waitFor(() => $('.error-panel'))
    expect($('.error-panel').textContent).toContain('没有这次广播')
  })

  it('空状态有引导文字', async () => {
    env.fake.state.broadcasts.splice(0)
    await env.view('broadcasts')
    await waitFor(() => $('.empty'))
    expect($('.empty').textContent).toContain('还没有发过周知')
    expect($('.empty-hint').textContent).toContain('点「发送」')
  })
})

describe('管理员收件箱', () => {
  const rowsOf = () => $$('.ib-item')
  const item = id => $(`.ib-item[data-id="${id}"]`)

  it('列出发给人的消息（一行一条），按人筛选、按类别筛选；点开一条自动标已读，未读数下降（导航、状态条同步）', async () => {
    expect($('a[data-view="inbox"] .nav-badge').textContent).toBe('2')
    await env.view('inbox')
    expect(rowsOf()).toHaveLength(3)
    expect(pageText()).toContain('熔断：bot:li-dev')
    expect(rowsOf().filter(r => r.dataset.read === 'false')).toHaveLength(2)
    expect($('.board-chip[data-category="unread"] .board-chip-count').textContent).toBe('2')

    const person = $('select[name="person"]')
    person.value = 'zhangsan'
    person.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => rowsOf().length === 1)
    expect(env.fake.requests.at(-1).path).toContain('person=zhangsan')
    expect(rowsOf()[0].dataset.read).toBe('true')

    $('select[name="person"]').value = ''
    $('select[name="person"]').dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => rowsOf().length === 3)
    $('.board-chip[data-category="unread"]').click()
    expect(rowsOf()).toHaveLength(2)

    item('P-0001').click() // 点开 = 右边显示正文 + 自动标已读
    await waitFor(() => $('a[data-view="inbox"] .nav-badge').textContent === '1')
    expect($('.ib-detail').textContent).toContain('熔断：bot:li-dev')
    expect(lastAudit(env.fake, 'admin.inbox.read')).toMatchObject({ admin: 'demo-admin', marked: 1 })
    expect($('.status-bar').textContent).toContain('1 条收件箱未读')
  })

  it('搜索正文；选中某个人后能「全部标为已读」（要确认）', async () => {
    await env.view('inbox')
    type($('#ib-q'), '联调环境')
    expect(rowsOf().map(r => r.dataset.id)).toEqual(['P-0002'])
    type($('#ib-q'), '')
    const person = $('select[name="person"]')
    person.value = 'lilei'
    person.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => rowsOf().length === 2)
    byText('button', '把 lilei 的未读全部标为已读…').click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('2 条未读')
    dialogOk().click()
    await waitFor(() => !dialog())
    await waitFor(() => rowsOf().length === 2 && rowsOf().every(r => r.dataset.read === 'true'))
    await waitFor(() => $('a[data-view="inbox"] .nav-badge').hidden)
  })

  it('空状态有引导文字', async () => {
    env.fake.state.inbox.splice(0)
    await env.view('inbox')
    await waitFor(() => $('.empty'))
    expect($('.empty').textContent).toContain('收件箱是空的')
    expect($('.empty-hint').textContent).toContain('熔断通知')
  })
})
