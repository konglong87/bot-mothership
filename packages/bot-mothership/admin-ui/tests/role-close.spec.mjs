import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, dialogOk, lastAudit, startEnv, waitFor } from './helpers.mjs'

let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
})
afterEach(() => env.close())

const closed = () => waitFor(() => !dialog())
const requestCards = () => $$('article.item').filter(a => a.textContent.includes('RR-0001'))

describe('管理员直接改角色：bot 正在等的改角色申请一起关掉', () => {
  it('zhang-design 有一条在等的申请（改成前端）：管理员直接改成「测试」后，待批准里不再显示、数字减 1；「包括已处理的」里写着「已被管理员直接处理」；主人的通知里有说明', async () => {
    await env.view('pending')
    expect(requestCards()).toHaveLength(1)
    const before = Number($('a[data-view="pending"] .nav-badge').textContent)

    location.hash = '#/bot/zhang-design'
    await waitFor(() => $('.view-body[data-view="bot"] h2 code')?.textContent === 'zhang-design' && !$('.loading', $('.view-body[data-view="bot"]')))
    byText('button', '改角色…').click()
    await waitFor(dialog)
    const select = $('select[name="role"]', dialog())
    select.value = 'qa'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    dialogOk().click()
    await closed()

    expect(env.fake.state.roleRequests.find(r => r.id === 'RR-0001')).toMatchObject({ status: 'rejected', decidedBy: 'demo-admin', decisionReason: expect.stringContaining('已被管理员直接处理') })
    expect(lastAudit(env.fake, 'admin.bot.role_changed')).toMatchObject({ botId: 'zhang-design', to: 'qa', closedRequest: 'RR-0001' })
    expect(lastAudit(env.fake, 'role.request.closed')).toMatchObject({ request: 'RR-0001', bot: 'zhang-design', via: 'admin-direct' })
    expect(env.fake.state.inbox.at(-1).body).toContain('你的申请（想改成「前端」）已由管理员直接处理')

    await env.view('pending')
    expect(requestCards()).toHaveLength(0) // 待批准里不再显示
    await waitFor(() => Number($('a[data-view="pending"] .nav-badge').textContent) === before - 1)

    // 「包括已处理的」里能看到处理结果
    const sel = $('select', $$('section.panel').find(p => $('h2', p)?.textContent === '改角色申请'))
    sel.value = 'all'
    sel.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => requestCards().length === 1)
    expect(requestCards()[0].textContent).toContain('已被管理员直接处理')
  })

  it('改成的正好是它想要的角色（前端）：申请记成已批准', async () => {
    location.hash = '#/bot/zhang-design'
    await waitFor(() => $('.view-body[data-view="bot"] h2 code')?.textContent === 'zhang-design' && !$('.loading', $('.view-body[data-view="bot"]')))
    byText('button', '改角色…').click()
    await waitFor(dialog)
    const select = $('select[name="role"]', dialog())
    select.value = 'frontend'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    dialogOk().click()
    await closed()
    expect(env.fake.state.roleRequests.find(r => r.id === 'RR-0001')).toMatchObject({ status: 'approved', decisionReason: expect.stringContaining('已被管理员直接处理') })
  })
})
