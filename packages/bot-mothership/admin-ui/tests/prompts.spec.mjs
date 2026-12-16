import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, dialogCancel, dialogOk, lastAudit, pageText, startEnv, type, waitFor } from './helpers.mjs'

let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
  await env.view('prompts')
})
afterEach(() => env.close())

const body = () => $('.view-body[data-view="prompts"]')
const promptRows = () => $$('.log-item', body())
const summaryRows = () => $$('.summary-latest, .summary-item', body())
const posts = path => env.fake.requests.filter(r => r.method === 'POST' && r.path.includes(path))
const gets = () => env.fake.requests.filter(r => r.method === 'GET' && /\/prompts(\?|$)/.test(r.path))
const closed = () => waitFor(() => !dialog())
const select = (name, value) => {
  const el = $(`select[name="${name}"]`, body())
  el.value = value
  el.dispatchEvent(new Event('change', { bubbles: true }))
}
const apply = () => $('.filter-bar button[type="submit"]', body()).click()

describe('会话日志页：只有元数据，看正文要写理由', () => {
  it('导航里有「会话日志」；说明写清楚：成员打的字和 AI 的回复（精简版）、周报不含 AI 回复、看正文要理由并写审计', async () => {
    expect($('a[data-view="prompts"]').textContent).toContain('会话日志')
    expect(document.title).toContain('会话日志')
    const intro = body().textContent
    expect(intro).toContain('AI 的回复')
    expect(intro).toContain('已脱敏')
    expect(intro).toContain('不含思考过程和工具输出')
    expect(intro).toContain('理由')
    expect(intro).toContain('admin.prompts.viewed')
    expect($('.page-head .page-title', body()).textContent).toBe('会话日志')
    expect($$('.card-title h3', body()).map(e => e.textContent)).toEqual(['每周总结'])
  })

  it('列表：谁、哪个 bot、什么时候、多少字；正文一个字都不出现；按人统计的条数', async () => {
    expect(promptRows()).toHaveLength(8)
    const first = promptRows()[0]
    expect(first.textContent).toContain('wangwu')
    expect(first.textContent).toContain('wang-req')
    expect(first.textContent).toMatch(/\d+ 字/)
    expect(byText('button', '看正文…', first)).toBeTruthy()
    for (const secret of ['迁移脚本', '设计评审模板', '订单表', '需求拆分', '登录页']) expect(pageText()).not.toContain(secret)
    const owners = $$('select[name="owner"] option', body()).map(o => o.textContent)
    expect(owners[0]).toContain('全部')
    expect(owners.some(t => t.includes('lilei'))).toBe(true)
    expect(pageText()).toContain('共 8 条')
  })

  it('按人筛选：下拉选人；请求里带 owner', async () => {
    select('owner', 'lilei')
    apply()
    await waitFor(() => promptRows().length === 4)
    expect(gets().some(r => r.path.includes('owner=lilei'))).toBe(true)
    expect(promptRows().every(tr => tr.textContent.includes('lilei'))).toBe(true)
    select('owner', '')
    apply()
    await waitFor(() => promptRows().length === 8)
    select('owner', 'zhangsan')
    apply()
    await waitFor(() => promptRows().length === 2)
    expect($('select[name="owner"]', body()).value).toBe('zhangsan')
  })

  it('按时间筛选：最近 24 小时只剩一条；请求里带 since', async () => {
    select('window', '24h')
    apply()
    await waitFor(() => promptRows().length === 1)
    expect(gets().some(r => /since=/.test(r.path))).toBe(true)
    select('window', '')
    apply()
    await waitFor(() => promptRows().length === 8)
  })

  it('单条「看正文…」：弹窗要填理由（少于 2 个字确认键灰着）；取消不发请求；填了才发，正文显示在页面里，写审计（有理由，没有正文）', async () => {
    byText('button', '看正文…', promptRows()[3]).click()
    await waitFor(() => dialog())
    expect($('textarea[name="reason"]', dialog())).toBeTruthy()
    expect(dialog().textContent).toContain('admin.prompts.viewed')
    expect(dialogOk().disabled).toBe(true)
    type($('textarea[name="reason"]', dialog()), '看')
    expect(dialogOk().disabled).toBe(true)
    dialogCancel().click()
    await closed()
    expect(posts('/prompts/view')).toHaveLength(0)
    for (const secret of ['迁移脚本', '设计评审模板']) expect(pageText()).not.toContain(secret)

    byText('button', '看正文…', promptRows()[3]).click()
    await waitFor(() => dialog())
    type($('textarea[name="reason"]', dialog()), '做每周总结前核对')
    expect(dialogOk().disabled).toBe(false)
    dialogOk().click()
    await closed()
    await waitFor(() => $('.prompt-bodies', body()))
    expect(posts('/prompts/view')).toHaveLength(1)
    const sent = JSON.parse(posts('/prompts/view')[0].body)
    expect(sent.reason).toBe('做每周总结前核对')
    expect(typeof sent.id).toBe('number')
    expect($$('.prompt-bodies article', body())).toHaveLength(1)
    const text = $('.prompt-bodies pre.body-text', body()).textContent
    expect(text.length).toBeGreaterThan(5)
    const audit = lastAudit(env.fake, 'admin.prompts.viewed')
    expect(audit).toMatchObject({ admin: 'demo-admin', reason: '做每周总结前核对', count: 1, promptId: sent.id })
    expect(JSON.stringify(audit)).not.toContain(text)
  })

  it('「查看当前筛选的正文…」：带上人、时间、关键词；显示这批正文；每次查看一条审计；关键词只进请求，不进审计', async () => {
    select('owner', 'lilei')
    type($('input[name="q"]', body()), '迁移')
    byText('button', '查看当前筛选的正文…', body()).click()
    await waitFor(() => dialog())
    expect(dialog().textContent).toContain('lilei')
    expect(dialog().textContent).toContain('迁移')
    type($('textarea[name="reason"]', dialog()), '核对迁移相关的提问')
    dialogOk().click()
    await closed()
    await waitFor(() => $$('.prompt-bodies article', body()).length === 2)
    const sent = JSON.parse(posts('/prompts/view')[0].body)
    expect(sent).toMatchObject({ owner: 'lilei', q: '迁移', reason: '核对迁移相关的提问' })
    expect($$('.prompt-bodies pre.body-text', body()).map(e => e.textContent).every(t => t.includes('迁移'))).toBe(true)
    expect(JSON.stringify(env.fake.state.audit)).not.toContain('"迁移"')
    expect(lastAudit(env.fake, 'admin.prompts.viewed')).toMatchObject({ owner: 'lilei', hasKeyword: true, keywordChars: 2, count: 2 })

    // 再看一遍 = 再写一条审计
    byText('button', '查看当前筛选的正文…', body()).click()
    await waitFor(() => dialog())
    type($('textarea[name="reason"]', dialog()), '又看一次')
    dialogOk().click()
    await closed()
    await waitFor(() => posts('/prompts/view').length === 2)
    expect(env.fake.state.audit.filter(e => e.kind === 'admin.prompts.viewed')).toHaveLength(2)
  })

  it('正文里的 HTML 标签只当文字显示（不会变成元素）', async () => {
    select('owner', 'lilei')
    type($('input[name="q"]', body()), '订单表')
    byText('button', '查看当前筛选的正文…', body()).click()
    await waitFor(() => dialog())
    type($('textarea[name="reason"]', dialog()), '检查标签显示')
    dialogOk().click()
    await closed()
    await waitFor(() => $('.prompt-bodies pre.body-text', body()))
    expect($('.prompt-bodies pre.body-text', body()).textContent).toContain('<b>订单表</b>')
    expect($('.prompt-bodies b', body())).toBeNull()
  })

  it('没有符合条件的：写「没有符合条件的会话日志」', async () => {
    select('owner', 'zhangsan')
    select('window', '24h')
    apply()
    await waitFor(() => !promptRows().length && body().textContent.includes('没有符合条件的会话日志'))
    // 空状态：图标 + 一句说明 + 去做什么的按钮
    expect($('.empty-card svg', body())).toBeTruthy()
    expect(byText('a', '去设置页看总开关', body()).getAttribute('href')).toBe('#/settings')
  })
})

describe('每周总结', () => {
  it('列表：周、生成方式（AI 总结 / 统计摘要）、条数、人数；点「看周报」弹出全队概览和每人一段', async () => {
    expect(summaryRows()).toHaveLength(2) // 最新一份放在卡片里，往期折在下面
    expect(summaryRows()[0].textContent).toContain('AI 总结')
    expect(summaryRows()[1].textContent).toContain('统计摘要')
    expect(summaryRows()[0].textContent).toMatch(/7 条/)
    expect(summaryRows()[0].textContent).toMatch(/2 人/)
    byText('button', '看周报', summaryRows()[0]).click()
    await waitFor(() => dialog() || $('.dialog'))
    const d = $('.dialog')
    expect(d.textContent).toContain('全队概览')
    expect(d.textContent).toContain('全队这周主要在做数据库迁移和设计评审')
    expect(d.textContent).toContain('lilei')
    expect(d.textContent).toContain('推进订单表的迁移脚本')
    expect(d.textContent).toContain('AI 总结')
    expect(d.textContent).toContain('不含 AI')
    byText('button', '关闭', d).click()
    await waitFor(() => !$('.dialog'))
  })

  it('「生成上一周的总结」：调手动生成接口；这一周已经有了就说一声，不重复', async () => {
    byText('button', '生成上一周的总结', body()).click()
    await waitFor(() => posts('/prompts/summaries/generate').length === 1)
    await waitFor(() => $('.toasts').textContent.includes('已经有了'))
    expect(lastAudit(env.fake, 'admin.prompts.summary.generate')).toBeTruthy()
  })
})

describe('设置页：会话日志', () => {
  beforeEach(async () => {
    await env.view('settings')
    $('.settings-nav [data-group="privacy"]').click()
  })
  const card = () => $('.setting-group[data-card="promptlog"]')
  const bar = () => $('.save-bar')
  const save = () => byText('button', '保存', bar())

  it('有「会话日志」一节：团队总开关（默认开）、保留天数（默认 90）、每周总结怎么生成', async () => {
    expect($$('.setting-group h3').map(e => e.textContent)).toContain('会话日志')
    expect($('input[name="enabled"]', card()).checked).toBe(true)
    expect($('input[name="retentionDays"]', card()).value).toBe('90')
    expect(card().textContent).toContain('默认 90 天 · 范围 1～3650')
    expect(card().textContent).toContain('不含思考过程和工具输出')
    expect(card().textContent).toContain('不含 AI 的回复') // 周报只统计成员打的字
    expect(card().textContent).toContain('统计摘要') // 没配置模型接口
    expect(card().textContent).toContain('周一 08:00')
    expect($('.badge.warn', card())).toBeNull()
    expect(bar().hidden).toBe(true)
    for (const el of $$('input', card())) expect($(`label[for="${el.id}"]`)).toBeTruthy()
  })

  it('关掉总开关并改保留天数：保存后显示「已修改」，写审计（改前改后 + 理由）；关着时写清楚「成员的 bot 不会再上传」', async () => {
    const cb = $('input[name="enabled"]', card())
    cb.checked = false
    cb.dispatchEvent(new Event('change', { bubbles: true }))
    type($('input[name="retentionDays"]', card()), '30')
    expect(bar().hidden).toBe(false)
    type($('input[name="reason"]', bar()), '合规要求')
    save().click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('开 → 关')
    expect(dialog().textContent).toContain('90 天 → 30 天')
    dialogOk().click()
    await closed()
    await waitFor(() => $$('.badge.warn', card()).length === 2)
    const patch = env.fake.requests.filter(r => r.method === 'PATCH' && r.path.includes('/settings/prompt-log'))
    expect(patch.map(p => JSON.parse(p.body))).toEqual(expect.arrayContaining([{ values: { enabled: false }, reason: '合规要求' }, { values: { retentionDays: 30 }, reason: '合规要求' }]))
    expect(env.fake.state.audit.filter(e => e.kind === 'admin.settings.updated' && e.section === 'prompt-log').map(e => [e.before, e.after])).toEqual(expect.arrayContaining([[{ enabled: true }, { enabled: false }], [{ retentionDays: 90 }, { retentionDays: 30 }]]))
    expect($('.toasts').textContent).toContain('已保存')
    expect(card().textContent).toContain('已关闭')
    expect(card().textContent).toContain('不会再上传')
    expect(bar().hidden).toBe(true)
    // 恢复默认（本卡）
    byText('button', '恢复本卡默认', card()).click()
    await waitFor(() => dialog())
    dialogOk().click()
    await closed()
    await waitFor(() => $$('.badge.warn', card()).length === 0)
    expect($('input[name="enabled"]', card()).checked).toBe(true)
    expect($('input[name="retentionDays"]', card()).value).toBe('90')
  })

  it('保留天数不是 1～3650 的整数：不发请求，在这一项上提示', async () => {
    for (const bad of ['0', '4000', 'abc', '3.5']) {
      type($('input[name="retentionDays"]', card()), bad)
      save().click()
      await waitFor(() => $('.set-error', $('.setting-row[data-key="retentionDays"]')).textContent.includes('1～3650'))
    }
    expect(env.fake.requests.filter(r => r.method === 'PATCH' && r.path.includes('/settings/prompt-log'))).toHaveLength(0)
  })
})

describe('会话日志页：1.1 新版式（页头、小数字、按天分组、bot 筛选）', () => {
  it('页头：左边标题加一句说明，右边是主按钮（刷新）；隐私说明缩成一条小提示', async () => {
    expect($('.page-head .page-title', body()).textContent).toBe('会话日志')
    expect($('.page-head-text p', body()).textContent).toContain('每周总结')
    expect(byText('button', '刷新', $('.page-head-actions', body()))).toBeTruthy()
    expect($('.notice', body()).textContent).toBe('记成员亲手打的字，也记 AI 对这些话的回复（已脱敏、每条最多 3000 字，不含思考过程和工具输出）；成员可以在插件里关掉；成员的话保留 90 天，AI 的回复保留 30 天（可在设置里改）。')
  })

  it('顶部一排小数字：本周条数、在用的成员、本周没有记录', async () => {
    await waitFor(() => $$('.stat-tile', body()).length === 3)
    const tiles = $$('.stat-tile', body()).map(t => [$('.stat-label', t).textContent, $('.stat-value', t).textContent])
    expect(tiles.map(t => t[0])).toEqual(['本周条数', '在用的成员', '本周没有记录'])
    for (const [, v] of tiles) expect(v).toMatch(/^\d+$/)
  })

  it('列表按天分组：每天一个标题（「12-11 周四 · n 条」），每条有头像、成员、bot、时间', async () => {
    const titles = $$('.log-day-title', body())
    expect(titles.length).toBeGreaterThan(0)
    expect(titles[0].textContent).toMatch(/^\d\d-\d\d 周[一二三四五六日] · \d+ 条$/)
    const first = promptRows()[0]
    expect($('.avatar', first)).toBeTruthy()
    expect($('.log-owner', first).textContent.length).toBeGreaterThan(0)
    expect($('time', first)).toBeTruthy()
    const total = titles.map(t => Number(/(\d+) 条$/.exec(t.textContent)[1])).reduce((a, b) => a + b, 0)
    expect(total).toBe(promptRows().length)
  })

  it('筛选条：成员、bot、时间、搜索；选一个 bot 只留下它的（在已加载的列表里筛）', async () => {
    expect($$('.filter-bar label.filter > span:first-child', body()).map(e => e.textContent).slice(0, 3)).toEqual(['成员', 'bot', '时间'])
    expect($$('.filter-bar label.filter > span:first-child', body())[3].textContent).toContain('搜索')
    const before = promptRows().length
    const options = [...$('select[name="bot"]', body()).options].map(o => o.value).filter(Boolean)
    expect(options.length).toBeGreaterThan(1)
    select('bot', options[0])
    apply()
    await waitFor(() => promptRows().length > 0 && promptRows().length < before)
    expect(promptRows().every(el => el.textContent.includes(options[0]))).toBe(true)
  })

  it('每周总结在最上面的卡片里：最新一份带「看周报」，往期折叠在「往期周报」里；页面上没有旧叫法', async () => {
    const card = $('.summary-latest', body())
    expect(card.textContent).toContain('AI 总结')
    expect(byText('button', '看周报', card)).toBeTruthy()
    expect(byText('button', '生成上一周的总结', card)).toBeTruthy()
    expect($('details.summary-table summary', body()).textContent).toBe('往期周报（1）')
    expect(body().textContent).not.toContain('提示词')
  })
})

describe('会话日志页：按会话（人和 AI 的来回）', () => {
  const sessionRows = () => $$('.session-item', body())
  const modeButton = value => $(`.view-mode .seg-btn[data-value="${value}"]`, body())
  const sessionGets = () => env.fake.requests.filter(r => r.method === 'GET' && /\/prompts\/sessions(\?|$)/.test(r.path))
  // 详情是 POST，理由在请求体里
  const detailPosts = () => env.fake.requests.filter(r => r.method === 'POST' && /\/prompts\/sessions\/[^/?]+\/view/.test(r.path))
  const detailGets = () => env.fake.requests.filter(r => r.method === 'GET' && /\/prompts\/sessions\/[^?]+/.test(r.path))
  const openSessions = async () => {
    modeButton('sessions').click()
    await waitFor(() => sessionRows().length === 4)
  }
  const viewOf = id => byText('button', '查看对话…', sessionRows().find(el => el.dataset.session === id))
  const sessionsPane = () => $('[data-mode="sessions"]', body())
  const sessionSelect = (name, value) => {
    const el = $(`select[name="${name}"]`, sessionsPane())
    el.value = value
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const sessionApply = () => $('.filter-bar button[type="submit"]', sessionsPane()).click()

  it('默认是「按条」：不加载会话；点「按会话」才加载，列出每个会话：成员、bot、时间范围、人 / AI 条数；没有正文', async () => {
    expect(sessionGets()).toHaveLength(0)
    expect(modeButton('items').getAttribute('aria-checked')).toBe('true')
    await openSessions()
    expect(modeButton('sessions').getAttribute('aria-checked')).toBe('true')
    expect($('[data-mode="sessions"]', body()).hidden).toBe(false)
    const li = sessionRows().find(el => el.dataset.session === 'c-li-1')
    expect(li.textContent).toContain('lilei')
    expect(li.textContent).toContain('li-dev')
    expect(li.textContent).toContain('人 3 条')
    expect(li.textContent).toContain('AI 3 条')
    const old = sessionRows().find(el => el.dataset.session === 'c-wa-1') // 老插件上传的：没有 sessionId，用 conversation 聚合
    expect(old.textContent).toContain('人 2 条')
    expect(old.textContent).toContain('AI 0 条')
    for (const secret of ['迁移脚本', '回滚检查', '订单表', '设计评审模板', 'Read×2']) expect(pageText()).not.toContain(secret)
    expect($('input[name="q"]', $('[data-mode="sessions"]', body()))).toBeNull() // 要填理由时不提供按正文搜
  })

  it('「查看对话…」要填理由（少于 2 个字确认键灰着；取消不发请求）；填了才显示：按对话顺序、区分角色、工具名行、HTML 只当文字；写审计，没有正文', async () => {
    await openSessions()
    viewOf('c-li-1').click()
    await waitFor(() => dialog())
    expect(dialog().textContent).toContain('admin.prompts.session.viewed')
    expect(dialogOk().disabled).toBe(true)
    type($('textarea[name="reason"]', dialog()), '看')
    expect(dialogOk().disabled).toBe(true)
    dialogCancel().click()
    await closed()
    expect(detailPosts()).toHaveLength(0)
    for (const secret of ['迁移脚本', '回滚检查']) expect(pageText()).not.toContain(secret)

    viewOf('c-li-1').click()
    await waitFor(() => dialog())
    type($('textarea[name="reason"]', dialog()), '排查迁移脚本的问题')
    expect(dialogOk().disabled).toBe(false)
    dialogOk().click()
    await closed()
    await waitFor(() => $$('.chat-msg', body()).length === 6)
    const msgs = $$('.chat-msg', body())
    expect(msgs.map(m => m.dataset.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant'])
    expect(msgs[0].textContent).toContain('帮我看看这个迁移脚本')
    expect(msgs[1].textContent).toContain('脚本整体没问题')
    expect(msgs[3].textContent).toContain('调用了哪些工具：Read×2, Edit×1')
    expect(msgs[0].textContent).not.toContain('调用了哪些工具')
    expect(msgs[5].textContent).toContain('<script>alert(1)</script>') // 当文字显示
    expect($('script', body())).toBeNull()
    expect(detailPosts()).toHaveLength(1)
    expect(detailGets()).toHaveLength(0) // 不再有 GET 详情
    expect(JSON.parse(detailPosts()[0].body)).toMatchObject({ reason: '排查迁移脚本的问题', bot: 'li-dev', limit: 200 })
    expect(decodeURIComponent(detailPosts()[0].path)).not.toContain('排查迁移脚本') // 理由不进 URL
    const audit = lastAudit(env.fake, 'admin.prompts.session.viewed')
    expect(audit).toMatchObject({ admin: 'demo-admin', reason: '排查迁移脚本的问题', sessionId: 'c-li-1', count: 6 })
    expect(JSON.stringify(env.fake.state.audit)).not.toContain('迁移脚本"') // 审计里没有正文
    expect(JSON.stringify(audit)).not.toContain('脚本整体没问题')
    expect($('.session-detail', body()).textContent).toContain('已写入审计')
    byText('button', '收起', $('.session-detail', body())).click()
    expect($('.session-detail', body())).toBeNull()
  })

  it('按成员筛；切回「按条」：会话列表收起，按条的列表还在', async () => {
    await openSessions()
    sessionSelect('owner', 'zhangsan')
    sessionApply()
    await waitFor(() => sessionRows().length === 1)
    expect(sessionGets().at(-1).path).toContain('owner=zhangsan')
    modeButton('items').click()
    expect($('[data-mode="sessions"]', body()).hidden).toBe(true)
    expect(promptRows().filter(el => !el.classList.contains('session-item'))).toHaveLength(8)
  })

  it('测试期免理由：点「查看对话…」直接显示（审计照写）；列表里可以按正文搜，只出现在 AI 回复里的词也能找到', async () => {
    await env.close()
    env = await startEnv({ fake: { viewReasonOptional: true } })
    await env.login()
    await env.view('prompts')
    await openSessions()
    viewOf('c-zh-1').click()
    await waitFor(() => $$('.chat-msg', body()).length === 3)
    expect(dialog()).toBeFalsy()
    expect(lastAudit(env.fake, 'admin.prompts.session.viewed')).toMatchObject({ sessionId: 'c-zh-1', reasonFree: true, count: 3 })
    type($('input[name="q"]', sessionsPane()), '回滚检查')
    sessionApply()
    await waitFor(() => sessionRows().length === 1)
    expect(sessionRows()[0].dataset.session).toBe('c-li-1')
    expect(sessionGets().at(-1).path).toContain('q=')
    expect(lastAudit(env.fake, 'admin.prompts.sessions.searched')).toMatchObject({ hasKeyword: true, keywordChars: 4, reasonFree: true })
    expect(JSON.stringify(env.fake.state.audit)).not.toContain('回滚检查')
  })
})

describe('会话日志页：按一次聊天', () => {
  const pane = () => $('[data-mode="sessions"]', body())
  const sessionRows = () => $$('.session-item', body())
  const chatRows = () => $$('.segment-item', body())
  const modeButton = value => $(`.view-mode .seg-btn[data-value="${value}"]`, body())
  const groupButton = value => $(`.group-mode .seg-btn[data-value="${value}"]`, body())
  const segPosts = () => env.fake.requests.filter(r => r.method === 'POST' && /\/prompts\/segments\/[^/?]+\/view/.test(r.path))
  const segGets = () => env.fake.requests.filter(r => r.method === 'GET' && /\/prompts\/segments(\?|$)/.test(r.path))
  const reasonDialog = async reason => {
    await waitFor(() => dialog())
    type($('textarea[name="reason"]', dialog()), reason)
    dialogOk().click()
    await closed()
  }
  const toChats = async () => {
    modeButton('sessions').click()
    await waitFor(() => sessionRows().length === 4)
    groupButton('chats').click()
    await waitFor(() => chatRows().length === 8)
  }

  it('「按会话」里有一个切换「按会话 / 按一次聊天」，默认按会话；切到按一次聊天才请求 prompts/segments', async () => {
    modeButton('sessions').click()
    await waitFor(() => sessionRows().length === 4)
    expect(groupButton('sessions').getAttribute('aria-checked')).toBe('true')
    expect(segGets()).toHaveLength(0)
    groupButton('chats').click()
    await waitFor(() => chatRows().length === 8)
    expect(groupButton('chats').getAttribute('aria-checked')).toBe('true')
    expect(sessionRows()).toHaveLength(0)
    expect(segGets()).toHaveLength(1)
    groupButton('sessions').click()
    await waitFor(() => sessionRows().length === 4)
    expect(chatRows()).toHaveLength(0)
  })

  it('一次聊天的列表：成员、bot、时间范围、持续时间、人 / AI 条数；没有正文', async () => {
    await toChats()
    const first = chatRows()[0]
    expect(first.textContent).toMatch(/\d+ 分钟/)
    expect(first.textContent).toMatch(/人 \d+ 条 · AI \d+ 条/)
    const li = chatRows().filter(el => el.textContent.includes('li-dev'))
    expect(li).toHaveLength(4) // lilei 的 3 + 1
    for (const secret of ['迁移脚本', '回滚检查', '订单表', '设计评审模板', 'Read×2']) expect(pageText()).not.toContain(secret)
    expect($('input[name="q"]', pane())).toBeNull() // 要填理由时不提供按正文搜
  })

  it('点「查看对话…」要填理由；理由在请求体里；显示这一次聊天（没有分隔线，因为只有一次）；写 admin.prompts.segment.viewed，没有正文', async () => {
    await toChats()
    const row = chatRows().find(el => el.textContent.includes('zhang-design') && el.textContent.includes('人 1 条 · AI 1 条'))
    byText('button', '查看对话…', row).click()
    await waitFor(() => dialog())
    expect(dialog().textContent).toContain('admin.prompts.segment.viewed')
    expect(dialogOk().disabled).toBe(true)
    dialogCancel().click()
    await closed()
    expect(segPosts()).toHaveLength(0)
    byText('button', '查看对话…', row).click()
    await reasonDialog('排查设计稿的问题')
    await waitFor(() => $$('.chat-msg', body()).length === 2)
    expect($$('.chat-msg', body()).map(m => m.dataset.role)).toEqual(['user', 'assistant'])
    expect($('.chat-sep', body())).toBeNull()
    expect(segPosts()).toHaveLength(1)
    expect(JSON.parse(segPosts()[0].body)).toMatchObject({ reason: '排查设计稿的问题', limit: 200 })
    expect(decodeURIComponent(segPosts()[0].path)).not.toContain('排查设计评审模板')
    const audit = lastAudit(env.fake, 'admin.prompts.segment.viewed')
    expect(audit).toMatchObject({ admin: 'demo-admin', sessionId: 'c-zh-1', count: 2 })
    expect(JSON.stringify(audit)).not.toContain('评审模板')
    expect($('.session-detail', body()).textContent).toContain('admin.prompts.segment.viewed')
  })

  it('会话详情里不同的一次聊天之间画分隔线「新的一次聊天 · 时间」，并有可点击的聊天列表；点一次聊天沿用这次填的理由，不再弹窗，照样写审计', async () => {
    modeButton('sessions').click()
    await waitFor(() => sessionRows().length === 4)
    byText('button', '查看对话…', sessionRows().find(el => el.dataset.session === 'c-li-1')).click()
    await reasonDialog('看整个会话')
    await waitFor(() => $$('.chat-msg', body()).length === 6)
    const seps = $$('.chat-sep', body())
    expect(seps).toHaveLength(2) // 3 次聊天之间 2 条分隔线
    expect(seps[0].textContent).toContain('新的一次聊天')
    expect(seps[0].textContent).toMatch(/\d{2}:\d{2}/)
    // 分隔线在两次聊天之间：前后各一对（人、AI）
    const kids = [...$('.chat', body()).children].map(el => (el.classList.contains('chat-sep') ? 'sep' : el.dataset.role))
    expect(kids).toEqual(['user', 'assistant', 'sep', 'user', 'assistant', 'sep', 'user', 'assistant'])
    const jumps = $$('.chat-segments button[data-segment]', body())
    expect(jumps).toHaveLength(3)
    expect(jumps[0].textContent).toMatch(/～.*· 2 条/)
    jumps[1].click()
    await waitFor(() => segPosts().length === 1)
    await waitFor(() => $$('.chat-msg', body()).length === 2)
    expect(dialog()).toBeFalsy() // 没有再要一遍理由
    expect(JSON.parse(segPosts()[0].body).reason).toBe('看整个会话')
    expect($('.chat-sep', body())).toBeNull()
    expect(lastAudit(env.fake, 'admin.prompts.segment.viewed')).toMatchObject({ reason: '看整个会话', sessionId: 'c-li-1', count: 2 })
    expect(JSON.stringify(env.fake.state.audit)).not.toContain('回滚步骤怎么写')
  })

  it('测试期免理由：按一次聊天直接看，能按正文搜（命中任一条就列出整次聊天）', async () => {
    await env.close()
    env = await startEnv({ fake: { viewReasonOptional: true } })
    await env.login()
    await env.view('prompts')
    await toChats()
    byText('button', '查看对话…', chatRows()[0]).click()
    await waitFor(() => $$('.chat-msg', body()).length > 0)
    expect(dialog()).toBeFalsy()
    expect(lastAudit(env.fake, 'admin.prompts.segment.viewed')).toMatchObject({ reasonFree: true })
    type($('input[name="q"]', pane()), '回滚检查')
    $('.filter-bar button[type="submit"]', pane()).click()
    await waitFor(() => chatRows().length === 1)
    expect(chatRows()[0].textContent).toContain('li-dev')
    expect(lastAudit(env.fake, 'admin.prompts.segments.searched')).toMatchObject({ hasKeyword: true, keywordChars: 4, reasonFree: true })
    expect(JSON.stringify(env.fake.state.audit)).not.toContain('回滚检查')
  })
})
