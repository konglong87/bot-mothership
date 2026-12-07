import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, byText, pageText, startEnv, waitFor } from './helpers.mjs'

let env
afterEach(async () => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  await env.close()
})

const rows = () => $$('tbody tr')
const rowOf = code => rows().find(tr => $('code.bot-id', tr)?.textContent === code)
const botState = id => env.fake.state.bots.find(b => b.id === id)
const DAY = 86_400_000

describe('名录里的状态、租约、令牌、健康', () => {
  beforeEach(async () => {
    env = await startEnv()
    await env.login()
  })

  it('在线：「在线 · 已连接 N」，不再显示最后在线；离线才显示最后在线时间', async () => {
    await env.view('bots')
    const li = rowOf('li-dev')
    expect(li.textContent).toContain('在线 · 已连接 2 小时')
    expect(li.textContent).not.toContain('最后在线')
    const wang = rowOf('wang-req')
    expect(wang.textContent).toContain('离线')
    expect(wang.textContent).toContain('最后在线')
    expect(wang.textContent).not.toContain('已连接')
    expect(rowOf('li-assistant').textContent).toContain('最后在线') // 停用的也显示最后在线
  })

  it('租约：「有效（自动续期）」/「已过期」；实例编号收起来（展开才看）', async () => {
    botState('zhang-design').lease.expiresAt = new Date(Date.now() - 60_000).toISOString()
    await env.view('bots')
    const li = rowOf('li-dev')
    expect(li.textContent).toContain('有效（自动续期）')
    expect(li.textContent).not.toContain('马上')
    const details = $('details.lease-instance', li)
    expect(details.open).toBe(false)
    expect($('code', details).textContent).toBe('mac-lilei')
    expect($('.badge', li.querySelector('td[data-label="租约"]')).title).toContain('mac-lilei') // 悬停也能看
    expect(rowOf('zhang-design').textContent).toContain('已过期')
    expect(rowOf('wang-req').querySelector('td[data-label="租约"]').textContent).toBe('无')
  })

  it('令牌：长期有效；7 天内到期标黄「快到期」；过期标红', async () => {
    botState('partner-x').expiresAt = new Date(Date.now() + 3 * DAY).toISOString()
    botState('wang-req').expiresAt = new Date(Date.now() - DAY).toISOString()
    await env.view('bots')
    const tokenOf = id => rowOf(id).querySelector('td[data-label="令牌"]')
    expect(tokenOf('li-dev').textContent).toBe('长期有效')
    expect(tokenOf('li-dev').textContent).not.toContain('不过期')
    expect(tokenOf('partner-x').textContent).toContain('快到期')
    expect($('.warn-text', tokenOf('partner-x'))).toBeTruthy()
    expect(tokenOf('partner-x').textContent).toContain('还剩 3 天')
    expect(tokenOf('wang-req').textContent).toContain('已过期')
    expect($('.badge.bad', tokenOf('wang-req'))).toBeTruthy()
    botState('partner-x').expiresAt = new Date(Date.now() + 20 * DAY).toISOString()
    await env.view('bots')
    expect(rowOf('partner-x').querySelector('td[data-label="令牌"]').textContent).not.toContain('快到期')
  })

  it('健康：取不到的版本显示「未上报」（DSH 是「未知」）而不是「?」；上报超过 15 分钟标黄', async () => {
    botState('li-dev').health.dsBot = null
    botState('li-dev').health.dsh = null
    await env.view('bots')
    const li = rowOf('li-dev')
    expect(li.textContent).toContain('DSH 未知')
    expect(li.textContent).toContain('DS Bot 未上报')
    expect(li.textContent).not.toContain('?')
    expect($('.health .warn-text', li)).toBeNull() // 刚上报，不黄
    const wang = rowOf('wang-req') // 3 小时前上报
    expect($('.health .warn-text', wang).textContent).toContain('上报于')
    expect(wang.textContent).toContain('上报已过期')
    expect(rowOf('review-1').textContent).toContain('没有上报')
  })

  it('健康：bot 工具状态——就绪（或旧插件没报）不显示；等重开 App / 缺失 / 出错各有一句话；详情页也显示', async () => {
    const tools = id => $('.health .warn-text', rowOf(id))?.textContent ?? null
    await env.view('bots')
    expect(tools('li-dev')).toBeNull() // 旧插件没报 capability
    botState('li-dev').health.capability = 'ready'
    await env.view('bots')
    expect(tools('li-dev')).toBeNull()
    botState('li-dev').health.capability = 'pending-restart'
    botState('zhang-design').health.capability = 'missing'
    botState('zhang-design').health.capabilityNote = '这个 bot 里没有母舰工具，请在「接入母舰」页点「再试一次」'
    botState('partner-x').health = { ...botState('li-dev').health, capability: 'error' }
    await env.view('bots')
    expect(tools('li-dev')).toBe('bot 工具未就绪：等主人重开 App')
    expect(tools('zhang-design')).toBe('bot 工具未就绪：这个 bot 里没有母舰工具，请在「接入母舰」页点「再试一次」')
    expect(tools('partner-x')).toContain('母舰工具出错了') // 没有 note 用默认说法
    location.hash = '#/bot/li-dev'
    await waitFor(() => $('.view-body[data-view="bot"]') && pageText().includes('收发设置'))
    expect(pageText()).toContain('bot 工具未就绪：等主人重开 App')
  })

  it('显示名为主、id 为辅（小字）；相对时间悬停看完整时间', async () => {
    await env.view('bots')
    const li = rowOf('li-dev')
    expect($('.strong-link', li).textContent).toBe('李雷的开发 bot')
    expect($('code.bot-id', li).textContent).toBe('li-dev')
    const t = $$('time', li).find(x => x.textContent.includes('前') || x.textContent.includes('刚刚'))
    expect(t.title).toMatch(/^\d\d-\d\d \d\d:\d\d:\d\d$/)

    await env.view('messages')
    await waitFor(() => $$('tbody tr').length > 0)
    const first = $$('tbody tr')[0]
    expect($('.bot-tag', first)).toBeTruthy()
    expect($('.bot-tag small.bot-id', first).textContent).toMatch(/^[a-z-]+$/)
  })

  it('没有 bot 时有引导文字', async () => {
    env.fake.state.bots.splice(0)
    await env.view('bots')
    await waitFor(() => $('.empty'))
    expect($('.empty-hint').textContent).toContain('设备码登录')
  })
})

describe('顶部全局状态条', () => {
  beforeEach(async () => {
    env = await startEnv()
    await env.login()
  })

  it('有待批准、死信、熔断、收件箱未读时列出来，点一下直达对应页面', async () => {
    const chips = () => $$('.status-bar a.chip').map(a => [a.textContent, a.getAttribute('href')])
    expect(chips()).toEqual(
      expect.arrayContaining([
        ['6 项待批准', '#/pending'],
        ['2 条死信', '#/dead'],
        ['1 个熔断', '#/dead'],
        ['2 条收件箱未读', '#/inbox']
      ])
    )
    $$('.status-bar a.chip').find(a => a.textContent.includes('待批准')).click()
    await waitFor(() => location.hash === '#/pending')
  })

  it('紧急停止生效时多一个红色「紧急停止中」，没有任何事要处理时状态条消失', async () => {
    env.fake.state.kill.global = { reason: '演练', by: 'x', at: new Date().toISOString() }
    await env.app.ctx.refreshOverview()
    await waitFor(() => $$('.status-bar a.chip').some(a => a.textContent === '紧急停止中'))
    expect($$('.status-bar a.chip').find(a => a.textContent === '紧急停止中').getAttribute('href')).toBe('#/kill')

    env.fake.state.kill.global = null
    env.fake.state.devices.splice(0)
    env.fake.state.proposals.splice(0)
    env.fake.state.roleRequests.splice(0)
    env.fake.state.messages.splice(0)
    env.fake.state.breakers.splice(0)
    env.fake.state.inbox.splice(0)
    env.fake.state.workItems.cards.splice(0)
    await env.app.ctx.refreshOverview()
    await waitFor(() => !$('.status-bar'))
    expect($('.kill-banner')).toBeNull()
  })
})

describe('自动刷新和「已更新于」', () => {
  it('总览数字自动更新、顶栏显示「已更新于 时:分:秒」；页面不可见时暂停，回来时立刻补一次', async () => {
    env = await startEnv({ app: { pollMs: 40 } })
    await env.login()
    expect($('.updated').textContent).toMatch(/^已更新于 \d\d:\d\d:\d\d$/)
    expect($('a[data-view="pending"] .nav-badge').textContent).toBe('6')
    env.fake.state.devices.push({ userCode: 'ZZZZ-0001', clientName: 'x', clientVersion: '1', localBotId: 'new-bot', displayName: '新来的', description: '', wantBotId: null, remote: '127.0.0.1', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), status: 'pending', decidedBy: null, decidedAt: null, botId: null })
    await waitFor(() => $('a[data-view="pending"] .nav-badge').textContent === '7')

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    await new Promise(r => setTimeout(r, 120)) // 让已经在飞的请求落地
    const before = env.fake.requests.length
    await new Promise(r => setTimeout(r, 250))
    expect(env.fake.requests.length).toBe(before) // 不可见：一个请求都没有

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    document.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() => env.fake.requests.length > before)
  })

  it('名录、待批准页面也跟着自动刷新', async () => {
    env = await startEnv({ app: { pollMs: 40 } })
    await env.login()
    await env.view('bots')
    expect(rows()).toHaveLength(7)
    env.fake.state.bots.find(b => b.id === 'li-assistant').status = 'active'
    await waitFor(() => byText('button', '停用', $$('tbody tr').find(tr => $('code.bot-id', tr)?.textContent === 'li-assistant')))
    await env.view('pending')
    expect(pageText()).toContain('KQ7M-2XPD')
    env.fake.state.devices.find(d => d.userCode === 'KQ7M-2XPD').displayName = '改过名的 bot'
    await waitFor(() => pageText().includes('改过名的 bot'))
  })
})

describe('空列表不会冒出多余的文字', () => {
  it('消息页筛不到任何消息时只有空状态和引导，没有「null」', async () => {
    env = await startEnv()
    await env.login()
    await env.view('messages')
    const input = $('input[name="bot"]')
    input.value = 'nobody-at-all'
    $('.filter-bar button[type="submit"]').click()
    await waitFor(() => $('.empty'))
    expect($('.empty').textContent).toContain('没有符合条件的消息')
    expect($('.view-body').textContent).not.toContain('null')
  })
})
