import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, dialogOk, pageText, startEnv, type, waitFor } from './helpers.mjs'

/** 设置页「团队」组里的品牌名这一项。 */
let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
  await env.view('settings')
})
afterEach(() => env.close())

const row = () => $('.setting-row[data-key="name"]')
const name = () => $('input[name="name"]', row())
const bar = () => $('.save-bar')
const save = () => byText('button', '保存', bar())
const restore = () => $('.restore-link', row())
const patches = () => env.fake.requests.filter(r => r.method === 'PATCH' && r.path.includes('/settings/branding')).map(r => ({ ...r, body: typeof r.body === 'string' ? JSON.parse(r.body) : r.body }))
const confirm = async () => {
  save().click()
  await waitFor(dialog)
  dialogOk().click()
  await waitFor(() => !dialog())
}

describe('设置页：品牌名', () => {
  it('默认：输入框里是默认名字，没改过没有「已修改」，保存栏没出现，没有恢复默认；控件有标签', () => {
    expect(name().value).toBe('母舰')
    expect($('.badge.warn', row())).toBeNull()
    expect(bar().hidden).toBe(true)
    expect(restore().hidden).toBe(true)
    expect(row().querySelector(`label[for="${name().id}"]`)).toBeTruthy()
    expect(pageText()).toContain('还没有人改过')
  })

  it('改名保存：只发 name（带理由），马上显示「已修改」和最近一次修改；名字不能空、不能超过 40 字（不发请求）', async () => {
    const before = patches().length
    for (const bad of ['', '   ', 'x'.repeat(41)]) {
      type(name(), bad)
      save().click()
      await waitFor(() => $('.set-error', row()).textContent.includes('1～40'))
    }
    expect(patches().length).toBe(before)
    type(name(), '星河协作台')
    type($('input[name="reason"]', bar()), '统一叫法')
    await confirm()
    await waitFor(() => $('.badge.warn', row()))
    expect(patches().at(-1).body).toEqual({ values: { name: '星河协作台' }, reason: '统一叫法' })
    expect(name().value).toBe('星河协作台')
    expect(pageText()).toContain('最近一次修改：demo-admin')
  })

  it('恢复默认：弹确认框，确认后名字回到默认、「已修改」消失', async () => {
    type(name(), '星河协作台')
    await confirm()
    await waitFor(() => $('.badge.warn', row()))
    restore().click()
    await waitFor(() => dialog())
    expect(dialog().textContent).toContain('星河协作台 → 母舰')
    dialogOk().click()
    await waitFor(() => !$('.badge.warn', row()))
    expect(name().value).toBe('母舰')
  })

  it('品牌名在「团队」组里，说明写着改完约半分钟内各成员插件跟着变', () => {
    expect($('.settings-pane[data-pane="team"]').contains(row())).toBe(true)
    expect($$('.setting-group h3', $('.settings-pane[data-pane="team"]')).map(e => e.textContent)).toContain('品牌名')
    expect(row().textContent).toContain('约半分钟内各成员插件跟着变')
  })
})
