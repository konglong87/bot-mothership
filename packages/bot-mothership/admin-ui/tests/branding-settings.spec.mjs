import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { brandingSettingsForm } from '../public/js/views/branding-settings.js'
import { $, $$, byText, dialog, dialogOk, pageText, startEnv, type, waitFor } from './helpers.mjs'

/** 「品牌名」卡片：挂在设置页下面单独测。 */
let env
let host
beforeEach(async () => {
  env = await startEnv()
  await env.login()
  await env.view('settings')
  host = document.createElement('div')
  host.className = 'brand-host'
  $('.settings-page').append(host)
  await mount()
})
afterEach(() => env.close())

async function mount() {
  const data = await env.app.ctx.api.get('settings/branding')
  host.replaceChildren(brandingSettingsForm(env.app.ctx, data, () => mount()))
}
const name = () => $('input[name="name"]', host)
const save = () => byText('button', '保存', host)
const restore = () => byText('button', '恢复默认', host)
const patches = () => env.fake.requests.filter(r => r.method === 'PATCH' && r.path.includes('/settings/branding')).map(r => ({ ...r, body: typeof r.body === 'string' ? JSON.parse(r.body) : r.body }))

describe('设置页：品牌名卡片', () => {
  it('默认：输入框里是默认名字，没改过没有「已修改」，保存和恢复默认都灰着；控件有标签', () => {
    expect(name().value).toBe('母舰')
    expect($$('.badge', host)).toHaveLength(0)
    expect(save().disabled).toBe(true)
    expect(restore().disabled).toBe(true)
    expect(host.querySelector('label[for="' + name().id + '"]')).toBeTruthy()
    expect(host.textContent).toContain('还没有人改过')
  })

  it('改名保存：只发 name（带理由），马上显示「已修改」和最近一次修改；名字不能空、不能超过 40 字（不发请求）', async () => {
    const before = patches().length
    for (const bad of ['', '   ', 'x'.repeat(41)]) {
      type(name(), bad)
      save().click()
      await waitFor(() => $('.form-error', host).textContent.includes('1～40'))
    }
    expect(patches().length).toBe(before)
    type(name(), '星河协作台')
    type($('input[name="reason"]', host), '统一叫法')
    save().click()
    await waitFor(() => $$('.badge', host).length === 1)
    expect(patches().at(-1).body).toEqual({ values: { name: '星河协作台' }, reason: '统一叫法' })
    expect(name().value).toBe('星河协作台')
    expect(pageText()).toContain('最近一次修改：demo-admin')
  })

  it('恢复默认：弹确认框，确认后名字回到默认、「已修改」消失', async () => {
    type(name(), '星河协作台')
    save().click()
    await waitFor(() => $$('.badge', host).length === 1)
    restore().click()
    await waitFor(() => dialog())
    dialogOk().click()
    await waitFor(() => $$('.badge', host).length === 0)
    expect(name().value).toBe('母舰')
  })

  it('说明里写的是「约半分钟内跟着变 / 点面板刷新马上变」，不说要重启或下次刷新；保存后的提示也一样', async () => {
    const text = host.textContent
    expect(text).toContain('约半分钟')
    expect(text).toContain('刷新')
    expect(text).not.toContain('下次刷新')
    expect(text).not.toMatch(/需要重启|要重启|重启后/)
    type(name(), '星河协作台')
    save().click()
    await waitFor(() => $('.toasts') && $('.toasts').textContent.includes('约半分钟'))
    expect($('.toasts').textContent).toContain('点面板的刷新马上变')
  })

  it('设置页本身挂了这张卡片（标题「品牌名」）', async () => {
    await env.view('settings')
    expect(pageText()).toContain('品牌名')
    expect($('input[name="name"]')).toBeTruthy()
  })
})
