import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, byText, startEnv, waitFor } from './helpers.mjs'

let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
})
afterEach(() => env.close())

const summary = () => $('.pending-summary')
const sectionOf = title => $$('.pending-section').find(s => $('h2', s).textContent === title)
const emptyAll = () => {
  env.fake.state.devices.splice(0)
  env.fake.state.proposals.splice(0)
  env.fake.state.roleRequests.splice(0)
}

describe('待批准页：汇总栏和空区块折叠', () => {
  it('有待批准的事：汇总栏写总数和每块的数，有内容的块展开、左边有色带', async () => {
    await env.view('pending')
    await waitFor(() => summary().textContent.includes('项待批准'))
    const chips = $$('.count-chip', summary())
    expect(chips.map(c => c.textContent)).toEqual([expect.stringMatching(/^加入申请 \d+$/), expect.stringMatching(/^改角色申请 \d+$/), expect.stringMatching(/^团队记忆提议 \d+$/)])
    const n = chips.map(c => Number(c.textContent.match(/\d+$/)[0]))
    expect(summary().textContent).toContain(`${n[0] + n[1] + n[2]} 项待批准`)
    expect(summary().classList.contains('has')).toBe(true)
    for (const [i, title] of ['加入申请', '改角色申请', '团队记忆提议'].entries()) {
      expect(sectionOf(title).classList.contains('has-items'), title).toBe(n[i] > 0)
      expect(sectionOf(title).classList.contains('is-empty'), title).toBe(n[i] === 0)
    }
  })

  it('加入申请卡片（新版申请）里有一句操作提示，说明认识就批准；操作建议不再放在块的说明里', async () => {
    await env.close()
    env = await startEnv({ fake: { applications: true } })
    await env.login()
    await env.view('pending')
    await waitFor(() => $$('.apply-card', sectionOf('加入申请')).length > 0)
    expect($('.apply-card .apply-tip', sectionOf('加入申请')).textContent).toContain('认识就批准，不认识就拒绝')
    expect($('.intro', sectionOf('加入申请')).textContent).not.toContain('认识')
  })

  it('什么都没有：汇总栏写「没有待批准的事」，三块各折成一行（只有「没有待批准」和「查看历史」），不再有大段说明', async () => {
    emptyAll()
    await env.view('pending')
    await waitFor(() => summary().textContent.includes('没有待批准的事'))
    expect(summary().classList.contains('has')).toBe(false)
    expect($$('.count-chip', summary())).toHaveLength(0)
    for (const title of ['加入申请', '改角色申请', '团队记忆提议']) {
      const s = sectionOf(title)
      expect(s.classList.contains('is-empty'), title).toBe(true)
      expect($('.pending-none', s).textContent).toBe('没有待批准查看历史')
      expect($('article.item', s)).toBeNull()
    }
  })

  it('折叠的块点「查看历史」：展开并切到「包括已处理的」，不再折叠；已处理的记录出现', async () => {
    for (const d of env.fake.state.devices) d.status = 'approved'
    env.fake.state.proposals.splice(0)
    env.fake.state.roleRequests.splice(0)
    await env.view('pending')
    await waitFor(() => sectionOf('加入申请').classList.contains('is-empty'))
    byText('button', '查看历史', sectionOf('加入申请')).click()
    await waitFor(() => !sectionOf('加入申请').classList.contains('is-empty'))
    expect($('select[aria-label="显示哪些"]', sectionOf('加入申请')).value).toBe('all')
    expect($$('article.item', sectionOf('加入申请')).length).toBeGreaterThan(0)
    expect(sectionOf('改角色申请').classList.contains('is-empty')).toBe(true)
  })

  it('汇总栏上的数字按钮：点一下滚到对应的块', async () => {
    await env.view('pending')
    await waitFor(() => $$('.count-chip', summary()).length === 3)
    let scrolled = null
    sectionOf('团队记忆提议').scrollIntoView = () => { scrolled = '团队记忆提议' }
    $$('.count-chip', summary()).find(c => c.textContent.startsWith('团队记忆提议')).click()
    expect(scrolled).toBe('团队记忆提议')
  })
})
