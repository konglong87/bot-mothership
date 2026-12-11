import { afterEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, dialogOk, lastAudit, pageText, startEnv, type, waitFor } from './helpers.mjs'

/** 测试期免填理由：看消息正文 / 文件内容 / 会话日志正文不弹理由窗，审计照写（理由记「免理由（测试期）」）。 */
let env
afterEach(async () => {
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  for (let i = 0; i < 5 && dialog(); i++) (byText('button', '关闭', dialog()) ?? byText('button', '取消', dialog()))?.click()
  await env?.close()
  env = undefined
})

const open = async (view, fake = { viewReasonOptional: true }) => {
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  env = await startEnv({ fake })
  await env.login()
  await env.view(view)
}
const rows = () => $$('tbody tr')
const msgRow = id => rows().find(tr => tr.textContent.includes(id))
const FREE = '免理由（测试期）'

describe('测试期免填理由：消息', () => {
  it('消息页：点「展开正文」原地展开，不弹窗；再点收起；每次展开写一条审计（理由「免理由（测试期）」，不带正文）', async () => {
    await open('messages')
    expect($('a[data-view="messages"]')).toBeTruthy()
    const m = env.fake.state.messages.find(x => x.body.includes('设计稿已出'))
    expect(pageText()).not.toContain('设计稿已出')
    expect(byText('button', '看正文…', msgRow(m.id))).toBeUndefined()
    byText('button', '展开正文', msgRow(m.id)).click()
    await waitFor(() => $('.body-inline .body-text', msgRow(m.id)))
    expect(dialog()).toBeNull()
    expect($('.body-inline .body-text', msgRow(m.id)).textContent).toBe(m.body)
    expect($('.body-inline', msgRow(m.id)).textContent).not.toContain('null') // 没有引用时不能多出「null」
    const audit = lastAudit(env.fake, 'admin.body.viewed')
    expect(audit).toMatchObject({ messageId: m.id, reason: FREE, reasonFree: true })
    expect(JSON.stringify(audit)).not.toContain('设计稿已出')
    byText('button', '收起正文', msgRow(m.id)).click()
    expect($('.body-inline', msgRow(m.id)).hidden).toBe(true)
    byText('button', '展开正文', msgRow(m.id)).click()
    await waitFor(() => !$('.body-inline', msgRow(m.id)).hidden)
    expect(env.fake.state.audit.filter(e => e.kind === 'admin.body.viewed')).toHaveLength(2)
  })

  it('对话页：气泡里原地展开正文', async () => {
    await open('conversations')
    $('select[name="group"]').value = 'workItem'
    $('.filter-bar button[type="submit"]').click()
    await waitFor(() => $$('a.cv-row').some(a => a.textContent.includes('REQ-0008')))
    $$('a.cv-row').find(a => a.textContent.includes('REQ-0008')).click()
    await waitFor(() => $('.view-body[data-view="conversation"] .thread'))
    const bubble = $$('.bubble').find(b => b.textContent.includes('li-dev → zhang-design'))
    byText('button', '展开正文', bubble).click()
    await waitFor(() => $('.body-inline .body-text', bubble))
    expect(dialog()).toBeNull()
    expect($('.body-inline .body-text', bubble).textContent.length).toBeGreaterThan(2)
  })
})

describe('测试期免填理由：文件内容', () => {
  it('共享空间：「看内容」（没有省略号）直接弹出内容，不问理由，审计照写', async () => {
    await open('artifacts')
    const ref = 'REQ-0008/requirement@v2'
    const content = env.fake.state.artifacts.find(a => a.ref === ref).content
    const row = $(`article.artifact-card[data-ref="${ref}"]`)
    expect(byText('button', '看内容…', row)).toBeUndefined()
    byText('button', '看内容', row).click()
    await waitFor(() => $('.body-text'))
    expect(dialog().textContent).not.toContain('理由')
    expect($('.body-text').textContent).toBe(content)
    const audit = lastAudit(env.fake, 'admin.artifact.viewed')
    expect(audit).toMatchObject({ ref: 'REQ-0008/requirement@v2', reason: FREE, reasonFree: true })
    expect(JSON.stringify(audit)).not.toContain(content)
  })
})

describe('测试期免填理由：会话日志', () => {
  it('列表直接带正文，能按关键词搜；每次加载写一条审计（不带正文和关键词）；没有「查看当前筛选的正文」按钮', async () => {
    await open('prompts')
    const body = $('.view-body[data-view="prompts"]')
    await waitFor(() => $$('.log-item', body).length === 8)
    expect(body.textContent).toContain('迁移脚本')
    expect(byText('button', '查看当前筛选的正文…', body)).toBeUndefined()
    expect(byText('button', '看正文…', body)).toBeUndefined()
    const before = env.fake.state.audit.filter(e => e.kind === 'admin.prompts.viewed').length
    expect(before).toBeGreaterThan(0)
    expect(lastAudit(env.fake, 'admin.prompts.viewed')).toMatchObject({ reason: FREE, reasonFree: true })
    type($('input[name="q"]', body), '迁移脚本')
    $('.filter-bar button[type="submit"]', body).click()
    await waitFor(() => $$('.log-item', body).length > 0 && $$('.log-item', body).length < 8)
    expect(body.textContent).toContain('迁移脚本')
    const audit = lastAudit(env.fake, 'admin.prompts.viewed')
    expect(audit).toMatchObject({ hasKeyword: true, reason: FREE, reasonFree: true })
    expect(JSON.stringify(audit)).not.toContain('迁移脚本')
  })
})

describe('设置页开关', () => {
  it('默认（假接口关）：消息页还是「看正文…」弹理由窗', async () => {
    await open('messages', {})
    const m = env.fake.state.messages.find(x => x.body.includes('设计稿已出'))
    byText('button', '看正文…', msgRow(m.id)).click()
    await waitFor(() => dialog())
    expect($('textarea[name="reason"]', dialog())).toBeTruthy()
  })

  it('设置页有「查看正文（测试期）」：显示当前值，勾掉保存后马上生效，消息页回到要理由；恢复默认', async () => {
    await open('settings')
    $('.settings-nav [data-group="privacy"]').click()
    const row = $('.setting-row[data-key="reasonOptional"]')
    expect(row).toBeTruthy()
    const box = $('#setting-viewing-reasonOptional')
    expect(box.checked).toBe(true)
    expect(pageText()).toContain('审计照写')
    expect($('.save-bar').hidden).toBe(true)
    box.checked = false
    box.dispatchEvent(new Event('change', { bubbles: true }))
    expect($('.save-bar').hidden).toBe(false)
    type($('.save-bar input[name="reason"]'), '正式使用了')
    byText('button', '保存', $('.save-bar')).click()
    await waitFor(() => dialog())
    expect(dialog().textContent).toContain('开 → 关')
    dialogOk().click()
    await waitFor(() => env.fake.state.audit.some(e => e.kind === 'admin.settings.updated' && e.section === 'viewing'))
    expect(lastAudit(env.fake, 'admin.settings.updated')).toMatchObject({ section: 'viewing', before: { reasonOptional: true }, after: { reasonOptional: false }, reason: '正式使用了' })
    await waitFor(() => $('.setting-row[data-key="reasonOptional"].overridden'))
    await waitFor(() => env.app.ctx.overview.viewing.reasonOptional === false)
    await env.view('messages')
    const m = env.fake.state.messages.find(x => x.body.includes('设计稿已出'))
    byText('button', '看正文…', msgRow(m.id)).click()
    await waitFor(() => dialog())
    expect($('textarea[name="reason"]', dialog())).toBeTruthy()
  })
})
