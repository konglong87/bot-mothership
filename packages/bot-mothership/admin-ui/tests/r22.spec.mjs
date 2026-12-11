import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, dialogOk, lastAudit, pageText, startEnv, type, waitFor } from './helpers.mjs'

let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
})
afterEach(() => env.close())

const closed = () => waitFor(() => !dialog())
const go = async (hash, selector) => {
  location.hash = hash
  await waitFor(() => $(selector) && !$('.loading', $(selector)))
}

describe('设置页：新 bot 默认值（名录可见范围）', () => {
  beforeEach(() => env.view('settings'))
  const row = () => $('.setting-row[data-key="directory"]')
  const bar = () => $('.save-bar')
  const saveButton = () => byText('button', '保存', bar())
  const restoreLink = () => $('.restore-link', row())
  const picked = () => $('.segmented[data-key="directory"] [aria-checked="true"]').dataset.value
  const choose = value => $(`.segmented[data-key="directory"] .seg-btn[data-value="${value}"]`).click()
  const confirmSave = async () => {
    saveButton().click()
    await waitFor(dialog)
    dialogOk().click()
    await closed()
  }

  it('显示一项「新 bot 默认名录可见范围」：三个选项、当前值、默认值；写清只影响之后新注册的 bot，已有的不变', () => {
    expect($$('.setting-group h3').map(e => e.textContent)).toContain('新 bot 默认值')
    expect($('.set-name', row()).textContent).toBe('新 bot 默认名录可见范围')
    expect($$('.seg-btn', row()).map(b => [b.dataset.value, b.textContent])).toEqual([['team', '团队可见'], ['role', '只给同角色'], ['hidden', '隐藏']])
    expect(picked()).toBe('team')
    expect(row().textContent).toContain('默认「团队可见」')
    expect(row().textContent).toContain('只影响之后新注册的 bot；已有的 bot 不变')
    expect($('.badge.warn', row())).toBeNull()
    expect(bar().hidden).toBe(true)
    expect(restoreLink().hidden).toBe(true)
    expect(pageText()).toContain('还没有人改过')
  })

  it('改成「只给同角色」：保存才发请求；马上显示「已修改」；写审计（改前改后 + 理由 + 管理员）；已有 bot 的设置不动', async () => {
    choose('role')
    expect(bar().hidden).toBe(false)
    type($('input[name="reason"]', bar()), '先收紧')
    await confirmSave()
    await waitFor(() => $('.badge.warn', row()))
    expect(env.fake.requests.filter(r => r.method === 'PATCH' && r.path.endsWith('/settings/new-bot'))).toHaveLength(1)
    expect(picked()).toBe('role')
    expect($('.badge.warn', row()).textContent).toBe('已修改')
    expect(restoreLink().hidden).toBe(false)
    expect(bar().hidden).toBe(true)
    expect($('.toasts').textContent).toContain('已保存')
    expect(pageText()).toContain('最近一次修改：demo-admin')
    expect(lastAudit(env.fake, 'admin.settings.updated')).toMatchObject({ admin: 'demo-admin', section: 'new-bot', before: { directory: 'team' }, after: { directory: 'role' }, reason: '先收紧' })
    expect(env.fake.state.settings['li-dev']).toBeUndefined() // 已有 bot 不变
  })

  it('改回原值不算改动；之后新批准的设备码 bot 按默认值设，已有的不变；恢复默认以后再批准的就不存了', async () => {
    choose('hidden')
    choose('team')
    expect(bar().hidden).toBe(true)
    choose('hidden')
    await confirmSave()
    await waitFor(() => $('.badge.warn', row()))
    const approve = async (code, botId) => {
      const res = await fetch(`${env.fake.url}/admin/v1/devices/${code}/approve`, { method: 'POST', headers: { authorization: `Bearer ${env.fake.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ botId, owner: 'wangwu', role: 'backend', trust: 'local' }) })
      expect(res.status).toBe(200)
    }
    await approve('KQ7M-2XPD', 'wang-dev')
    expect(env.fake.state.settings['wang-dev']).toMatchObject({ directory: 'hidden' })
    expect(env.fake.state.settings['li-dev']).toBeUndefined()
    restoreLink().click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('已有的 bot 不变')
    dialogOk().click()
    await closed()
    await waitFor(() => !$('.badge.warn', row()))
    expect(picked()).toBe('team')
    expect(env.fake.state.settings['wang-dev']).toMatchObject({ directory: 'hidden' }) // 先注册的不跟着变
    expect(lastAudit(env.fake, 'admin.settings.updated')).toMatchObject({ before: { directory: 'hidden' }, after: { directory: 'team' } })
  })

  it('取消「恢复默认」不发请求；接口出错时错误显示在这一项上、选择不丢', async () => {
    choose('role')
    await confirmSave()
    await waitFor(() => $('.badge.warn', row()))
    restoreLink().click()
    await waitFor(dialog)
    byText('button', '取消', dialog()).click()
    await closed()
    expect(env.fake.requests.some(r => r.path.endsWith('/settings/new-bot/reset'))).toBe(false)
    choose('hidden')
    env.fake.inject.failNext = { status: 500, error: 'internal_error', message: '母舰出错了：数据库忙' }
    await confirmSave()
    await waitFor(() => $('.set-error', row()).textContent)
    expect($('.set-error', row()).textContent).toContain('数据库忙')
    expect(picked()).toBe('hidden')
    expect(bar().hidden).toBe(false)
  })
})

describe('bot 详情：管理员直接改角色', () => {
  const open = async id => {
    await go(`#/bot/${id}`, '.view-body[data-view="bot"]')
    await waitFor(() => $('.view-body[data-view="bot"] h2 code')?.textContent === id)
  }
  const dialogSelect = () => $('select[name="role"]', dialog())

  it('「改角色…」在主人 / 角色那一行；已吊销的 bot 没有', async () => {
    await open('li-dev')
    expect(byText('button', '改角色…', $('.facts'))).toBeTruthy()
    expect($('.facts').textContent).toContain('后端')
    await open('old-test')
    expect(byText('button', '改角色…')).toBeUndefined()
  })

  it('从角色清单选（不含现在的角色），理由可不填；成功后马上显示新角色、提示、审计 admin.bot.role_changed，并通知主人', async () => {
    await open('li-dev')
    byText('button', '改角色…').click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('现在是「后端」')
    expect(dialog().textContent).toContain('通知它的主人')
    const options = $$('option', dialogSelect()).map(o => o.value)
    expect(options).toEqual(expect.arrayContaining(['product', 'ui-design', 'frontend', 'qa', 'review', 'assistant']))
    expect(options).not.toContain('backend')
    expect(dialogOk().disabled).toBe(false) // 理由可选
    dialogSelect().value = 'frontend'
    dialogSelect().dispatchEvent(new Event('change', { bubbles: true }))
    type($('textarea[name="reason"]', dialog()), '转去做页面')
    dialogOk().click()
    await closed()
    await waitFor(() => $('.facts').textContent.includes('前端'))
    expect($('.facts').textContent).not.toContain('后端')
    expect($('.toasts').textContent).toContain('已把 li-dev 的角色改为「前端」，已通知它的主人')
    expect(env.fake.requests.filter(r => r.method === 'POST' && r.path.endsWith('/bots/li-dev/role'))).toHaveLength(1)
    expect(lastAudit(env.fake, 'admin.bot.role_changed')).toMatchObject({ admin: 'demo-admin', botId: 'li-dev', from: 'backend', to: 'frontend', reason: '转去做页面' })
    expect(env.fake.state.bots.find(b => b.id === 'li-dev').role).toBe('frontend')
    const note = env.fake.state.inbox.at(-1)
    expect(note).toMatchObject({ person: 'lilei', from: 'system' })
    expect(note.body).toContain('从「后端」改为「前端」')
    expect(note.body).toContain('转去做页面')
  })

  it('不填理由也能改；取消不发请求；关键链路角色给非托管 bot 时接口拒绝，错误显示在弹窗里（弹窗不关）', async () => {
    await open('li-dev')
    byText('button', '改角色…').click()
    await waitFor(dialog)
    byText('button', '取消', dialog()).click()
    await closed()
    expect(env.fake.requests.some(r => r.path.endsWith('/bots/li-dev/role'))).toBe(false)
    byText('button', '改角色…').click()
    await waitFor(dialog)
    dialogSelect().value = 'review'
    dialogSelect().dispatchEvent(new Event('change', { bubbles: true }))
    dialogOk().click()
    await waitFor(() => $('.form-error', dialog())?.textContent)
    expect($('.form-error', dialog()).textContent).toContain('hosted')
    expect(dialog()).toBeTruthy()
    dialogSelect().value = 'qa'
    dialogSelect().dispatchEvent(new Event('change', { bubbles: true }))
    dialogOk().click()
    await closed()
    await waitFor(() => $('.facts').textContent.includes('测试'))
    const e = lastAudit(env.fake, 'admin.bot.role_changed')
    expect(e).toMatchObject({ botId: 'li-dev', to: 'qa' })
    expect('reason' in e).toBe(false)
  })

  it('改完以后名录里的角色也跟着变', async () => {
    await open('li-dev')
    byText('button', '改角色…').click()
    await waitFor(dialog)
    dialogSelect().value = 'qa'
    dialogSelect().dispatchEvent(new Event('change', { bubbles: true }))
    dialogOk().click()
    await closed()
    await env.view('bots')
    const row = $$('tbody tr').find(tr => $('code', tr)?.textContent === 'li-dev')
    expect(row.textContent).toContain('测试')
    expect(pageText()).toContain('li-dev')
  })
})
