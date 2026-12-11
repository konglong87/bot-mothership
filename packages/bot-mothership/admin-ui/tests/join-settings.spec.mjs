import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { joinSettingsForm } from '../public/js/views/join-settings.js'
import { $, $$, byText, dialog, dialogOk, pageText, startEnv, type, waitFor } from './helpers.mjs'

/** 「新 bot 自动接入」卡片：挂进页面的那一行由集成加，这里自己把卡片挂在设置页下面测。 */
let env
let host
beforeEach(async () => {
  env = await startEnv()
  await env.login()
  await env.view('settings')
  host = document.createElement('div')
  host.className = 'join-host'
  $('.settings-page').append(host)
  await mount()
})
afterEach(() => env.close())

async function mount() {
  const data = await env.app.ctx.api.get('settings/join')
  host.replaceChildren(joinSettingsForm(env.app.ctx, data, () => mount()))
}
const policy = () => $('select[name="sameOwnerPolicy"]', host)
const max = () => $('input[name="sameOwnerMax"]', host)
const save = () => byText('button', '保存', host)
const restore = () => byText('button', '恢复默认', host)
const patches = () => env.fake.requests.filter(r => r.method === 'PATCH' && r.path.includes('/settings/join')).map(r => ({ ...r, body: typeof r.body === 'string' ? JSON.parse(r.body) : r.body }))
const rowOf = key => $(`.setting-row[data-key="${key}"]`, host)

describe('设置页：新 bot 自动接入卡片', () => {
  it('默认：自动批准、每人 10 个；没改过没有「已修改」；保存和恢复默认都灰着；说明里写了审计', () => {
    expect(policy().value).toBe('auto')
    expect(max().value).toBe('10')
    expect($$('.badge', host)).toHaveLength(0)
    expect(save().disabled).toBe(true)
    expect(restore().disabled).toBe(true)
    expect(host.textContent).toContain('join.auto_approved')
    expect(host.textContent).toContain('现在是「自动批准」：每人最多 10 个 bot')
    expect(host.textContent).toContain('还没有人改过')
    for (const el of $$('select, input[type="text"]', host)) expect(host.querySelector('label[for="' + el.id + '"]')).toBeTruthy() // 每个控件都有标签
  })

  it('改成管理员审批：保存后马上显示「已修改」、摘要跟着变；只发改了的那一项（带理由）；写审计', async () => {
    policy().value = 'manual'
    policy().dispatchEvent(new Event('change', { bubbles: true }))
    expect(save().disabled).toBe(false)
    type($('input[name="reason"]', host), '先人工把关')
    save().click()
    await waitFor(() => rowOf('sameOwnerPolicy').classList.contains('overridden'))
    expect(patches().at(-1).body).toEqual({ values: { sameOwnerPolicy: 'manual' }, reason: '先人工把关' })
    expect(host.textContent).toContain('现在是「管理员审批」')
    expect(policy().value).toBe('manual')
    expect(rowOf('sameOwnerMax').classList.contains('overridden')).toBe(false)
    expect(pageText()).toContain('最近一次修改：demo-admin')
  })

  it('每人上限：必须是 1～1000 的整数，不对就在卡片里提示、不发请求；改对了保存', async () => {
    const before = patches().length
    for (const bad of ['0', '1001', 'abc', '2.5', '']) {
      type(max(), bad)
      save().click()
      await waitFor(() => $('.form-error', host).textContent.includes('1～1000'))
    }
    expect(patches().length).toBe(before)
    type(max(), '3')
    save().click()
    await waitFor(() => rowOf('sameOwnerMax').classList.contains('overridden'))
    expect(patches().at(-1).body.values).toEqual({ sameOwnerMax: 3 })
    expect(host.textContent).toContain('每人最多 3 个 bot')
  })

  it('恢复默认：弹确认框（理由可不填），确认后两项都回到默认、「已修改」消失', async () => {
    policy().value = 'manual'
    policy().dispatchEvent(new Event('change', { bubbles: true }))
    type(max(), '2')
    save().click()
    await waitFor(() => rowOf('sameOwnerMax').classList.contains('overridden'))
    restore().click()
    await waitFor(() => dialog())
    dialogOk().click()
    await waitFor(() => !$('.setting-row.overridden', host))
    expect(policy().value).toBe('auto')
    expect(max().value).toBe('10')
    expect(host.textContent).toContain('现在是「自动批准」')
  })
})
