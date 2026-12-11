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
const promptRows = () => $$('.prompt-table tbody tr', body())
const summaryRows = () => $$('.summary-table tbody tr', body())
const posts = path => env.fake.requests.filter(r => r.method === 'POST' && r.path.includes(path))
const gets = () => env.fake.requests.filter(r => r.method === 'GET' && /\/prompts(\?|$)/.test(r.path))
const closed = () => waitFor(() => !dialog())
const select = (name, value) => {
  const el = $(`select[name="${name}"]`, body())
  el.value = value
  el.dispatchEvent(new Event('change', { bubbles: true }))
}
const apply = () => $('.filter-bar button[type="submit"]', body()).click()

describe('提示词记录页：只有元数据，看正文要写理由', () => {
  it('导航里有「提示词记录」；说明写清楚：只有成员打的字、不含 AI 回答、看正文要理由并写审计', async () => {
    expect($('a[data-view="prompts"]').textContent).toContain('提示词记录')
    expect(document.title).toContain('提示词记录')
    const intro = body().textContent
    expect(intro).toContain('不含 AI 的回答')
    expect(intro).toContain('理由')
    expect(intro).toContain('admin.prompts.viewed')
    expect($$('.panel-head h2', body()).map(e => e.textContent)).toEqual(['每周总结', '提示词'])
  })

  it('列表：谁、哪个 bot、什么时候、多少字；正文一个字都不出现；按人统计的条数', async () => {
    expect(promptRows()).toHaveLength(8)
    const first = promptRows()[0]
    expect(first.textContent).toContain('wangwu')
    expect(first.textContent).toContain('wang-req')
    expect(first.textContent).toMatch(/\d+ 字/)
    expect(byText('button', '看正文…', first)).toBeTruthy()
    for (const secret of ['迁移脚本', '设计评审模板', '订单表', '需求拆分', '登录页']) expect(pageText()).not.toContain(secret)
    const chips = $$('.person-chip', body()).map(b => b.textContent)
    expect(chips.some(t => t.includes('lilei') && t.includes('4 条'))).toBe(true)
    expect(chips.some(t => t.includes('zhangsan') && t.includes('2 条'))).toBe(true)
    expect(pageText()).toContain('共 8 条')
  })

  it('按人筛选：下拉选人、点人名条数都行；请求里带 owner', async () => {
    select('owner', 'lilei')
    apply()
    await waitFor(() => promptRows().length === 4)
    expect(gets().some(r => r.path.includes('owner=lilei'))).toBe(true)
    expect(promptRows().every(tr => tr.textContent.includes('lilei'))).toBe(true)
    select('owner', '')
    apply()
    await waitFor(() => promptRows().length === 8)
    $$('.person-chip', body()).find(b => b.textContent.includes('zhangsan')).click()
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

  it('没有符合条件的：写「没有符合条件的提示词」', async () => {
    select('owner', 'zhangsan')
    select('window', '24h')
    apply()
    await waitFor(() => !promptRows().length && body().textContent.includes('没有符合条件的提示词'))
  })
})

describe('每周总结', () => {
  it('列表：周、生成方式（AI 总结 / 统计摘要）、条数、人数；点「看周报」弹出全队概览和每人一段', async () => {
    expect(summaryRows()).toHaveLength(2)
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

describe('设置页：提示词记录', () => {
  beforeEach(async () => {
    await env.view('settings')
  })
  const form = () => $('.promptlog-form')
  const save = () => byText('button', '保存', form())

  it('有「提示词记录」一节：团队总开关（默认开）、保留天数（默认 90）、每周总结怎么生成', async () => {
    expect($$('.panel-head h2').map(e => e.textContent)).toEqual(['限流与熔断', '新 bot 默认值', '查看正文（测试期）', '派单与唤醒预算', '提示词记录', '品牌名', '新 bot 自动接入', '主人的显示名'])
    expect($('input[name="enabled"]', form()).checked).toBe(true)
    expect($('input[name="retentionDays"]', form()).value).toBe('90')
    expect(form().textContent).toContain('默认 90 天 · 范围 1～3650')
    expect(form().textContent).toContain('不含 AI 的回答')
    expect(form().textContent).toContain('统计摘要') // 没配置模型接口
    expect(form().textContent).toContain('周一 08:00')
    expect($$('.badge', form())).toHaveLength(0)
    expect(save().disabled).toBe(true)
    for (const el of $$('input', form())) expect($(`label[for="${el.id}"]`)).toBeTruthy()
  })

  it('关掉总开关并改保留天数：保存后显示「已修改」，写审计（改前改后 + 理由）；关着时写清楚「成员的 bot 不会再上传」', async () => {
    const cb = $('input[name="enabled"]', form())
    cb.checked = false
    cb.dispatchEvent(new Event('change', { bubbles: true }))
    type($('input[name="retentionDays"]', form()), '30')
    expect(save().disabled).toBe(false)
    type($('input[name="reason"]', form()), '合规要求')
    save().click()
    await waitFor(() => $$('.badge', form()).length === 2)
    const patch = env.fake.requests.filter(r => r.method === 'PATCH' && r.path.includes('/settings/prompt-log'))
    expect(patch).toHaveLength(1)
    expect(JSON.parse(patch[0].body)).toMatchObject({ values: { enabled: false, retentionDays: 30 }, reason: '合规要求' })
    expect(lastAudit(env.fake, 'admin.settings.updated')).toMatchObject({ section: 'prompt-log', before: { enabled: true, retentionDays: 90 }, after: { enabled: false, retentionDays: 30 }, reason: '合规要求' })
    expect($('.toasts').textContent).toContain('已保存')
    expect(form().textContent).toContain('已关闭')
    expect(form().textContent).toContain('不会再上传')
    expect(save().disabled).toBe(true)
    // 恢复默认
    byText('button', '全部恢复默认', form()).click()
    await waitFor(() => dialog())
    dialogOk().click()
    await closed()
    await waitFor(() => $$('.badge', form()).length === 0)
    expect($('input[name="enabled"]', form()).checked).toBe(true)
    expect($('input[name="retentionDays"]', form()).value).toBe('90')
  })

  it('保留天数不是 1～3650 的整数：不发请求，在表单里提示', async () => {
    for (const bad of ['0', '4000', 'abc', '3.5']) {
      type($('input[name="retentionDays"]', form()), bad)
      save().click()
      await waitFor(() => $('.form-error', form()).textContent.includes('1～3650'))
      $('.form-error', form()).textContent = ''
    }
    expect(env.fake.requests.filter(r => r.method === 'PATCH' && r.path.includes('/settings/prompt-log'))).toHaveLength(0)
  })
})
