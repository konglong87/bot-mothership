import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, byText, pageText, startEnv, waitFor } from './helpers.mjs'

let env
afterEach(async () => {
  await env.close()
})

const panel = () => [...document.querySelectorAll('section.panel')].find(s => s.querySelector('h2')?.textContent === '插件日志')

describe('bot 详情：插件日志区块（1.4.0）', () => {
  beforeEach(async () => {
    env = await startEnv()
    await env.login()
  })

  it('显示最近上报时间、插件版本、团队名没取到的原因、warn / error 计数和事件列表', async () => {
    location.hash = '#/bot/li-dev'
    await waitFor(() => panel()?.textContent.includes('brand.fetch-failed'))
    const t = panel().textContent
    expect(t).toContain('1.4.0')
    expect(t).toContain('没取到')
    expect(t).toContain('连母舰超时')
    expect(t).toContain('警告 1')
    expect(t).toContain('错误 1')
    expect(t).toContain('reason=timeout')
    expect(t).toContain('不含对话内容和令牌')
  })

  it('没上报过：写明老版本不上传；点「拉取日志」→ 给在线的 bot 响门铃；开关关着时按钮不可点并提示', async () => {
    location.hash = '#/bot/wang-req'
    await waitFor(() => panel())
    expect(panel().textContent).toContain('还没有收到')
    location.hash = '#/bot/li-dev'
    await waitFor(() => panel()?.textContent.includes('brand.fetch-failed'))
    byText('button', '拉取日志', panel()).click()
    await waitFor(() => pageText().includes('已通知插件上传日志'))
    const res = await fetch(`${env.fake.url}/admin/v1/settings/diagnostics`, { method: 'PATCH', headers: { authorization: `Bearer ${env.fake.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ values: { enabled: false } }) })
    expect(res.status).toBe(200)
    byText('button', '刷新', panel()).click()
    await waitFor(() => panel().textContent.includes('全局开关关着'))
    expect(byText('button', '拉取日志', panel()).disabled).toBe(true)
  })
})

describe('设置页：插件诊断开关', () => {
  beforeEach(async () => {
    env = await startEnv()
    await env.login()
  })

  it('有「插件诊断」卡片，默认开；说明里写明不含对话内容和令牌、只有管理员能看', async () => {
    await env.view('settings')
    const card = $('[data-card="diagnostics"]')
    expect(card).toBeTruthy()
    expect(card.textContent).toContain('插件诊断')
    expect(card.textContent).toContain('已开启')
    expect(card.textContent).toContain('不含对话内容和令牌')
  })
})
