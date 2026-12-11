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
  it('导航里有「会话日志」；说明写清楚：只有成员打的字、不含 AI 回答、看正文要理由并写审计', async () => {
    expect($('a[data-view="prompts"]').textContent).toContain('会话日志')
    expect(document.title).toContain('会话日志')
    const intro = body().textContent
    expect(intro).toContain('不含 AI 的回答')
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
    expect(card().textContent).toContain('不含 AI 的回答')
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
    expect($('.notice', body()).textContent).toBe('只记成员亲手打的字，不含 AI 的回答；成员可以在插件里关掉；保留 90 天。')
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
