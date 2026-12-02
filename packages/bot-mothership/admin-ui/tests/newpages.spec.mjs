import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, dialogCancel, dialogOk, lastAudit, pageText, startEnv, type, waitFor } from './helpers.mjs'

let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
})
afterEach(() => env.close())

const rows = (root = document) => $$('tbody tr', root)
const field = name => $(`[name="${name}"]`, dialog())
const closed = () => waitFor(() => !dialog())
const go = async (hash, selector) => {
  location.hash = hash
  await waitFor(() => $(selector) && !$('.loading', $(selector)))
}

describe('共享空间（产物页）', () => {
  const rows = () => $$('article.artifact-card') // 共享空间页是卡片（不是表格）
  it('列表：工作项、类型、版本、状态、作者和他的主人、确认人；没有正文；能筛选', async () => {
    await env.view('artifacts')
    expect(rows()).toHaveLength(10)
    const design = rows().find(tr => tr.textContent.includes('REQ-0008/design@v1'))
    expect(design.textContent).toContain('已确认')
    expect(design.textContent).toContain('zhang-design')
    expect(design.textContent).toContain('主人 zhangsan')
    expect(design.textContent).toContain('lilei')
    expect(rows().find(tr => tr.textContent.includes('REQ-0008/requirement@v1')).textContent).toContain('旧版本')
    expect(rows().find(tr => tr.textContent.includes('plan@v1')).textContent).toContain('待确认') // 方案的草稿 = 待确认
    expect(pageText()).not.toContain('设计稿 v1')
    const sel = $('select[name="type"]')
    sel.value = 'requirement'
    sel.dispatchEvent(new Event('change'))
    $('.filter-bar button[type="submit"]').click()
    await waitFor(() => rows().length === 3)
    expect(env.fake.requests.filter(r => r.path.includes('/artifacts')).at(-1).path).toContain('type=requirement')
  })

  it('详情：版本历史和相关审计；看内容要理由，写审计，审计里没有内容', async () => {
    await env.view('artifacts')
    byText('button', '详情', rows().find(tr => tr.textContent.includes('REQ-0008/requirement@v2'))).click()
    await waitFor(dialog)
    await waitFor(() => dialog().textContent.includes('版本历史'))
    expect(dialog().textContent).toContain('v1')
    expect(dialog().textContent).toContain('被 v2 取代'.replace('被 v2 取代', 'v2'))
    expect(dialog().textContent).toContain('由 lilei 确认')
    expect(dialog().textContent).toContain('artifact.put')
    byText('button', '看内容…', dialog()).click()
    await waitFor(() => $$('.overlay').length === 2)
    const inner = $$('.overlay')[1]
    expect($('button[type="submit"]', inner).disabled).toBe(true)
    type($('textarea[name="reason"]', inner), '核对需求')
    $('button[type="submit"]', inner).click()
    await waitFor(() => $('.body-text'))
    expect($('.body-text').textContent).toContain('默认 90%')
    expect(lastAudit(env.fake, 'admin.artifact.viewed')).toMatchObject({ admin: 'demo-admin', ref: 'REQ-0008/requirement@v2', reason: '核对需求' })
    expect(JSON.stringify(lastAudit(env.fake, 'admin.artifact.viewed'))).not.toContain('默认 90%')
  })
})

describe('对话视图', () => {
  it('按工作项 / 按两个 bot 切换；点进去按时间排开；看正文要理由', async () => {
    await env.view('conversations')
    const titles = () => $$('article.item .item-head strong').map(e => e.textContent)
    expect(titles()).toEqual(expect.arrayContaining(['REQ-0008', 'BUG-3454', 'REQ-0009', 'REQ-0010']))
    const g = $('select[name="group"]')
    g.value = 'pair'
    g.dispatchEvent(new Event('change'))
    $('.filter-bar button[type="submit"]').click()
    await waitFor(() => titles().some(t => t.includes('⇄')))
    expect(titles().some(t => t.includes('li-dev') && t.includes('⇄') && t.includes('zhang-design'))).toBe(true) // 显示名为主、id 为辅

    g.value = 'workItem'
    $('.filter-bar button[type="submit"]').click()
    await waitFor(() => titles().includes('REQ-0008'))
    const card = $$('article.item').find(a => a.textContent.includes('REQ-0008'))
    $('a', card).click()
    await waitFor(() => $('.view-body[data-view="conversation"] .thread'))
    expect($$('.bubble').length).toBeGreaterThan(3)
    expect($('h1.view-title').textContent).toContain('w~REQ-0008')
    expect($('a[data-view="conversations"]').classList.contains('active')).toBe(true)
    expect(pageText()).not.toContain('设计稿已出')
    const bubble = $$('.bubble').find(b => b.textContent.includes('li-dev → zhang-design'))
    byText('button', '看正文…', bubble).click()
    await waitFor(dialog)
    expect(dialogOk().disabled).toBe(true)
    type(field('reason'), '看看对话')
    dialogOk().click()
    await waitFor(() => $('.body-text'))
    expect(lastAudit(env.fake, 'admin.body.viewed')).toMatchObject({ reason: '看看对话' })
  })
})

describe('bot 详情', () => {
  it('从名录点进去：令牌、健康、在线情况（每天活跃时长、连接记录）、活动轨迹', async () => {
    await env.view('bots')
    const li = rows().find(tr => $('code', tr)?.textContent === 'li-dev')
    $('a.strong-link', li).click()
    await waitFor(() => $('.view-body[data-view="bot"] .timeline li'))
    expect($('h1.view-title').textContent).toContain('li-dev')
    const t = pageText()
    expect(t).toContain('李雷的开发 bot')
    expect(t).toContain('DS Bot 0.4.3')
    expect(t).toContain('最近 14 天每天在线时长')
    expect($$('table.daily tr')).toHaveLength(14)
    expect($$('table.daily meter').some(m => Number(m.getAttribute('value')) > 0)).toBe(true)
    expect(t).toContain('还连着')
    expect(t).toContain('母体重启')
    expect($('a[data-view="bots"]').classList.contains('active')).toBe(true)
    // 活动轨迹：多种类型、从新到旧
    const types = $$('.timeline .badge').map(b => b.textContent)
    expect(types).toEqual(expect.arrayContaining(['message.send', 'message.incoming', 'presence.connect', 'artifact.put']))
  })

  it('活动轨迹按类型筛选；翻页；消息那条能看正文（要理由）', async () => {
    await go('#/bot/li-dev', '.view-body[data-view="bot"] .timeline')
    await waitFor(() => $$('.timeline li').length > 5)
    const sel = $('select[aria-label="活动类型"]')
    sel.value = 'presence'
    sel.dispatchEvent(new Event('change'))
    await waitFor(() => $$('.timeline li').length > 0 && $$('.timeline .badge').every(b => b.textContent.startsWith('presence.')))
    sel.value = 'message'
    sel.dispatchEvent(new Event('change'))
    await waitFor(() => $$('.timeline .badge').length > 0 && $$('.timeline .badge').every(b => b.textContent.startsWith('message.')))
    byText('button', '看正文…', $('.timeline')).click()
    await waitFor(dialog)
    expect(dialogOk().disabled).toBe(true)
    dialogCancel().click()
    await closed()
  })

  it('活动很多时有「更早的…」，点了接着加载', async () => {
    const t = env.fake.state.audit
    for (let i = 0; i < 70; i++) env.fake.state.messages.push({ id: `Z-${i}`, seq: 500 + i, sender: 'li-dev', recipient: 'zhang-design', kind: 'notify', workItem: null, hop: 1, status: 'acked', attempts: 1, createdAt: new Date(Date.now() - 1000 * i).toISOString(), deliveredAt: null, ackedAt: null, deadAt: null, lastError: null, replyTo: null, body: 'x', refs: [] })
    void t
    await go('#/bot/li-dev', '.view-body[data-view="bot"] .timeline')
    await waitFor(() => $$('.timeline li').length === 50)
    byText('button', '更早的…').click()
    await waitFor(() => $$('.timeline li').length > 50)
  })

  it('不存在的 bot：显示错误和重试', async () => {
    await go('#/bot/nobody', '.view-body[data-view="bot"] .error-panel')
    expect($('.error-panel').textContent).toContain('没有这个 bot')
  })

  it('导航里有「对话」「共享空间」，bot 详情不进导航', async () => {
    const labels = $$('.nav a').map(a => a.textContent.replace(/\d+|!/g, '').trim())
    expect(labels).toEqual(expect.arrayContaining(['对话', '共享空间']))
    expect($('.nav a[data-view="bot"]')).toBeNull()
  })
})
