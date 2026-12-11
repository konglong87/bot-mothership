import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { boardBadgeLabel, boardWaitHint } from '../public/js/labels.js'
import { $, $$, byText, dialog, dialogOk, lastAudit, pageText, startEnv, type, waitFor } from './helpers.mjs'

let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
})
afterEach(() => env.close())

const field = name => $(`[name="${name}"]`, dialog())
const closed = () => waitFor(() => !dialog())
const go = async (hash, selector) => {
  location.hash = hash
  await waitFor(() => $(selector) && !$('.loading', $(selector)))
}
const lastRequest = (method, includes) => env.fake.requests.filter(r => r.method === method && r.path.includes(includes)).at(-1)
const facts = () => $('dl[data-section="dispatch"]')

describe('名录：手动接单的 bot 标「手动」', () => {
  it('列表里手动档的 bot 有「手动」标签，自动开干的没有', async () => {
    await env.view('bots')
    const row = id => $$('tbody tr').find(tr => $('code', tr)?.textContent === id)
    expect(byText('span.badge', '手动', row('wang-req'))).toBeTruthy()
    expect(byText('span.badge', '手动', row('li-dev'))).toBeUndefined()
  })
})

describe('bot 详情：自动接单与唤醒预算', () => {
  it('显示接单方式、今天被唤醒 N / 上限、每天上限的来源（单独设的 / 全局默认）', async () => {
    await go('#/bot/li-assistant', '.view-body[data-view="bot"]')
    await waitFor(facts)
    expect(pageText()).toContain('自动接单与唤醒预算')
    expect(facts().textContent).toContain('自动开干')
    expect(facts().textContent).toContain('17 / 20 次')
    expect(facts().textContent).toContain('20 次（单独设的，全局默认是 30 次）')
    await go('#/bot/zhang-design', '.view-body[data-view="bot"]')
    await waitFor(() => facts()?.textContent.includes('6 / 30 次'))
    expect(facts().textContent).toContain('30 次（全局默认）')
    await go('#/bot/wang-req', '.view-body[data-view="bot"]')
    await waitFor(() => facts()?.textContent.includes('手动（母舰不按门铃，通知主人决定）'))
  })

  it('用完了显示「已用完」', async () => {
    env.fake.state.wakes['li-assistant'] = 20
    await go('#/bot/li-assistant', '.view-body[data-view="bot"]')
    await waitFor(facts)
    expect(facts().textContent).toContain('20 / 20 次')
    expect(byText('span.badge', '已用完', facts())).toBeTruthy()
  })

  it('改档位和上限：弹窗里改完保存，写审计，页面马上显示新值；上限留空 = 回到全局默认', async () => {
    await go('#/bot/zhang-design', '.view-body[data-view="bot"]')
    await waitFor(facts)
    byText('button', '改…', facts().closest('.panel')).click()
    await waitFor(dialog)
    expect(field('pickup').value).toBe('auto')
    expect(field('wakeBudget').value).toBe('')
    type(field('pickup'), 'manual')
    type(field('wakeBudget'), '8')
    type(field('reason'), '先让主人把关')
    dialogOk().click()
    await closed()
    expect(JSON.parse(lastRequest('PATCH', 'bots/zhang-design/settings').body)).toMatchObject({ pickup: 'manual', wakeBudget: 8, reason: '先让主人把关' })
    expect(lastAudit(env.fake, 'admin.bot.settings')).toMatchObject({ botId: 'zhang-design', reason: '先让主人把关' })
    await waitFor(() => facts().textContent.includes('手动（母舰不按门铃，通知主人决定）'))
    expect(facts().textContent).toContain('6 / 8 次')
    expect(facts().textContent).toContain('8 次（单独设的，全局默认是 30 次）')
    byText('button', '改…', facts().closest('.panel')).click()
    await waitFor(dialog)
    type(field('wakeBudget'), '')
    dialogOk().click()
    await closed()
    await waitFor(() => facts().textContent.includes('30 次（全局默认）'))
  })

  it('上限填了不是数字：接口拒绝，错误显示在弹窗里', async () => {
    await go('#/bot/zhang-design', '.view-body[data-view="bot"]')
    await waitFor(facts)
    byText('button', '改…', facts().closest('.panel')).click()
    await waitFor(dialog)
    type(field('wakeBudget'), '很多')
    dialogOk().click()
    await waitFor(() => dialog()?.textContent.includes('1～10000'))
    expect(dialog()).toBeTruthy()
  })
})

describe('设置页：派单与唤醒预算（全局默认）', () => {
  beforeEach(async () => {
    await env.view('settings')
    $('.settings-nav [data-group="send"]').click()
  })
  const input = () => $('input[name="dailyDefault"]')
  const row = () => $('.setting-row[data-key="dailyDefault"]')
  const card = () => $('.setting-group[data-card="wake"]')
  const bar = () => $('.save-bar')
  const save = () => byText('button', '保存', bar())

  it('显示全局默认 30、范围、没改过；写清超了会怎样', async () => {
    expect($$('.setting-group h3').map(e => e.textContent)).toContain('每天唤醒上限')
    expect(input().value).toBe('30')
    expect(row().textContent).toContain('默认 30 次 · 范围 1～10000')
    expect($('.badge.warn', row())).toBeNull()
    expect(card().textContent).toContain('第二天自动恢复')
    expect(bar().hidden).toBe(true)
  })

  it('改成 50：保存后马上显示「已修改」、写审计；恢复默认回到 30', async () => {
    type(input(), '50')
    expect(bar().hidden).toBe(false)
    type($('input[name="reason"]', bar()), '团队变大了')
    save().click()
    await waitFor(dialog)
    dialogOk().click()
    await closed()
    await waitFor(() => row().classList.contains('overridden'))
    expect(input().value).toBe('50')
    expect(lastAudit(env.fake, 'admin.settings.updated')).toMatchObject({ section: 'wake-budget', before: { dailyDefault: 30 }, after: { dailyDefault: 50 }, reason: '团队变大了' })
    $('.restore-link', row()).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('单个 bot 单独设的上限不变')
    dialogOk().click()
    await closed()
    await waitFor(() => input().value === '30')
  })

  it('不合法（0、超大、不是数字）在页面上就提示，不发请求', async () => {
    const count = () => env.fake.requests.filter(r => r.method === 'PATCH' && r.path.includes('settings/wake')).length
    const before = count()
    for (const bad of ['0', '10001', 'abc', '2.5']) {
      type(input(), bad)
      save().click()
      await waitFor(() => $('.set-error', row())?.textContent.includes('1～10000'))
    }
    expect(count()).toBe(before)
  })
})

describe('看板：等主人手动接单（waitingFor = pickup）', () => {
  it('状态标签写「等人处理」（不是等确认），卡上有一行提示', () => {
    expect(boardBadgeLabel({ kind: 'waiting_human', waitingFor: 'pickup' })).toBe('等人处理')
    expect(boardWaitHint('pickup')[0]).toContain('主人决定')
  })
})
