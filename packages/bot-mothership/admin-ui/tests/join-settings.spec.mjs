import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, dialogOk, pageText, startEnv, type, waitFor } from './helpers.mjs'

/** 设置页「团队」组里的「新 bot 自动接入」卡片（自动批准还是管理员审批、每人最多几个）。 */
let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
  await env.view('settings')
})
afterEach(() => env.close())

const card = () => $('.setting-group[data-card="join"]')
const rowOf = key => $(`.setting-row[data-key="${key}"]`)
const max = () => $('input[name="sameOwnerMax"]')
const picked = () => $('.segmented[data-key="sameOwnerPolicy"] [aria-checked="true"]').dataset.value
const choose = v => $(`.segmented[data-key="sameOwnerPolicy"] .seg-btn[data-value="${v}"]`).click()
const bar = () => $('.save-bar')
const save = () => byText('button', '保存', bar())
const patches = () => env.fake.requests.filter(r => r.method === 'PATCH' && r.path.includes('/settings/join')).map(r => ({ ...r, body: typeof r.body === 'string' ? JSON.parse(r.body) : r.body }))
const confirm = async () => {
  save().click()
  await waitFor(dialog)
  dialogOk().click()
  await waitFor(() => !dialog())
}

describe('设置页：新 bot 自动接入卡片', () => {
  it('默认：自动批准、每人 10 个；没改过没有「已修改」；保存栏没出现；说明里写了审计', () => {
    expect(picked()).toBe('auto')
    expect(max().value).toBe('10')
    expect($('.badge.warn', card())).toBeNull()
    expect(bar().hidden).toBe(true)
    expect(card().textContent).toContain('join.auto_approved')
    expect(card().textContent).toContain('现在是「自动批准」：每人最多 10 个 bot')
    expect(pageText()).toContain('还没有人改过')
    expect($(`label[for="${max().id}"]`)).toBeTruthy()
  })

  it('改成管理员审批：保存后马上显示「已修改」、摘要跟着变；只发改了的那一项（带理由）；写审计', async () => {
    choose('manual')
    expect(bar().hidden).toBe(false)
    type($('input[name="reason"]', bar()), '先人工把关')
    await confirm()
    await waitFor(() => rowOf('sameOwnerPolicy').classList.contains('overridden'))
    expect(patches().at(-1).body).toEqual({ values: { sameOwnerPolicy: 'manual' }, reason: '先人工把关' })
    expect(card().textContent).toContain('现在是「管理员审批」')
    expect(picked()).toBe('manual')
    expect(rowOf('sameOwnerMax').classList.contains('overridden')).toBe(false)
    expect(pageText()).toContain('最近一次修改：demo-admin')
  })

  it('每人上限：必须是 1～1000 的整数，不对就在这一项上提示、不发请求；改对了保存', async () => {
    const before = patches().length
    for (const bad of ['0', '1001', 'abc', '2.5', '']) {
      type(max(), bad)
      save().click()
      await waitFor(() => $('.set-error', rowOf('sameOwnerMax')).textContent.includes('1～1000'))
    }
    expect(patches().length).toBe(before)
    type(max(), '3')
    await confirm()
    await waitFor(() => rowOf('sameOwnerMax').classList.contains('overridden'))
    expect(patches().at(-1).body.values).toEqual({ sameOwnerMax: 3 })
    expect(card().textContent).toContain('每人最多 3 个 bot')
  })

  it('本卡恢复默认：弹确认框（理由可不填），确认后两项都回到默认、「已修改」消失', async () => {
    choose('manual')
    type(max(), '2')
    await confirm()
    await waitFor(() => rowOf('sameOwnerMax').classList.contains('overridden') && rowOf('sameOwnerPolicy').classList.contains('overridden'))
    byText('button', '恢复本卡默认', card()).click()
    await waitFor(() => dialog())
    expect($$('.change-list li', dialog())).toHaveLength(2)
    dialogOk().click()
    await waitFor(() => !$('.setting-row.overridden', card()))
    expect(picked()).toBe('auto')
    expect(max().value).toBe('10')
    expect(card().textContent).toContain('现在是「自动批准」')
  })
})
