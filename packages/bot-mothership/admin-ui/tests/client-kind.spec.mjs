import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clientKindLabel, timelineKindLabel } from '../public/js/labels.js'
import { $, $$, dialog, startEnv, waitFor } from './helpers.mjs'

let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
})
afterEach(() => env.close())

const text = el => el?.textContent ?? ''

describe('客户端类型：名录、座位、详情、看板、待批准都标出来', () => {
  it('标签', () => {
    expect(clientKindLabel('ds-bot')).toBe('DS Bot')
    expect(clientKindLabel('claude-code')).toBe('Claude Code')
    expect(clientKindLabel('codex')).toBe('Codex')
    expect(clientKindLabel('other')).toBe('其他客户端')
    expect(timelineKindLabel('wake.reported')).toBe('唤醒上报')
  })

  it('bot 列表：每个 bot 下一行「客户端：…」；Claude Code 的显示 Claude Code，老的显示 DS Bot', async () => {
    await env.view('bots')
    const row = id => $$('tbody tr').find(tr => $('code', tr)?.textContent === id)
    expect(text(row('zhang-design'))).toContain('客户端：Claude Code')
    expect(text(row('li-dev'))).toContain('客户端：DS Bot')
  })

  it('bot 详情：客户端一行先写类型', async () => {
    location.hash = '#/bot/zhang-design'
    await waitFor(() => $('.view-body[data-view="bot"]') && !$('.loading', $('.view-body[data-view="bot"]')))
    await waitFor(() => text($('.view-body[data-view="bot"]')).includes('Claude Code · claude-code-mothership 0.1.0'))
  })

  it('看板：Claude Code 的承办人旁边标出来，详情时间线里有唤醒上报', async () => {
    await env.view('board')
    await waitFor(() => env.app.ctx.hasBotName('zhang-design'))
    const card = () => $('.board-card[data-work-item="REQ-0011"]')
    await waitFor(() => card() && text(card()).includes('Claude Code'))
    expect(text($('.bc-who', card()))).toContain('Claude Code')
    expect(text($('.bc-who', $('.board-card[data-work-item="REQ-0009"]')))).not.toContain('Claude Code')
    $('.bc-title-btn', card()).click()
    await waitFor(() => dialog())
    const rows = $$('ul.timeline > li', dialog()).map(li => text(li))
    expect(rows.filter(r => r.includes('唤醒上报')).map(r => r.replace(/^.*唤醒上报/, ''))).toEqual([expect.stringContaining('处理完成'), expect.stringContaining('等待批准：要确认设计稿里的配色'), expect.stringContaining('开始处理')])
  })

  it('待批准的设备码：来源写出 Claude Code', async () => {
    await env.view('pending')
    await waitFor(() => text($('.view-body[data-view="pending"]')).includes('KQ7M-2XPD'))
    expect($$('dd', $('.view-body[data-view="pending"]')).some(dd => text(dd).startsWith('Claude Code · claude-code-mothership 0.1.0'))).toBe(true)
  })
})
