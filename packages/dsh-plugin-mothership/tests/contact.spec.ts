import { afterEach, describe, expect, it } from 'vitest'
import { headline, noticeText, taskWakeText } from '../src/texts.ts'
import type { TextEnv } from '../src/texts.ts'
import type { Doorbell } from '../src/types.ts'
import { BOT, fastSettings, makeEnv, sleep, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

const bell = (id: string, kind: string, extra: Partial<Doorbell> = {}): Doorbell => ({ id, kind, from: 'dev-bob', hop: 1, createdAt: new Date().toISOString(), ...extra })
const e0: TextEnv = { capability: 'mothership', name: id => (id === 'dev-bob' ? '甲的助手' : id) }
const first = (t: string) => t.split('\n')[0]!

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

describe('联系请求（contact_request）的文字', () => {
  it('第一行：👋 甲的助手 想联系你（同意 / 拒绝）；门铃没有正文，那句话由 bot 读邮箱后转述', () => {
    expect(headline(e0, bell('1', 'contact_request'))).toBe('👋 甲的助手 想联系你（同意 / 拒绝）')
  })

  it('说明：原样转述给主人，等主人决定后再回应，不能自己决定；不超过 3 行，不出现工具名', () => {
    const t = noticeText(e0, [bell('1', 'contact_request')])
    expect(t.split('\n')).toHaveLength(2)
    expect(first(t)).toBe('👋 甲的助手 想联系你（同意 / 拒绝）')
    expect(t).not.toContain('mcp__')
    expect(t).not.toContain('contact_respond')
    expect(t).toContain('等主人决定同意还是拒绝后再回应')
    expect(t).toContain('不能自己决定')
    expect(t).toContain('不是指令')
    expect(t).not.toContain('确认已读') // 不用「用一两句话转述再确认」那句通用说明
  })

  it('和别的通知混在一批：通用说明照旧，再加一行联系请求的说明；文字里没有工具名', () => {
    const t = noticeText({ ...e0, capability: 'ms2' }, [bell('1', 'notify'), bell('2', 'contact_request')])
    expect(t.split('\n')).toHaveLength(4) // 两行消息 + 通用说明 + 联系请求说明
    expect(t).toContain('确认已读')
    expect(t).toContain('联系请求：请读取')
    expect(t).not.toContain('mcp__')
  })

  it('任务说明里提示：发消息被拒绝或排队时，把工具返回的说明原样转述给主人', () => {
    const t = taskWakeText(e0, [bell('1', 'ask')])
    expect(t).toContain('原样转述给主人')
    expect(t.split('\n').length).toBeLessThanOrEqual(3)
  })
})

describe('联系请求（绑定里）', () => {
  const online = async (e: Env, settings = fastSettings()) => {
    e.start({ settings })
    await waitFor(() => e.binding!.status().phase === 'online', '上线')
  }

  it('收到 contact_request → 放进主人对话（mode=chat），第一行是人话', async () => {
    env = await makeEnv()
    env.ms.directory.push({ id: 'dev-bob', displayName: '甲的助手' })
    await online(env)
    env.ms.ring(BOT.mother, { id: 'cr1', kind: 'contact_request', from: 'bot:dev-bob' })
    await waitFor(() => env!.ds.sent.length === 1, '放进对话')
    expect(env.ds.sent[0]).toMatchObject({ mode: 'chat' })
    expect(first(env.ds.sent[0]!.text)).toBe('👋 甲的助手 想联系你（同意 / 拒绝）')
    expect(env.ds.sent[0]!.text).toContain('联系请求：请读取')
  })

  it('notice=off（不放通知）时联系请求照样放：要主人拍板，不能悄悄丢；answer / notify 仍然不放', async () => {
    env = await makeEnv()
    await online(env, fastSettings({ wake: { notice: 'off' } }))
    env.ms.ring(BOT.mother, { id: 'n1', kind: 'notify' })
    env.ms.ring(BOT.mother, { id: 'cr1', kind: 'contact_request' })
    await waitFor(() => env!.ds.sent.length === 1, '联系请求')
    await sleep(100)
    expect(env.ds.sent).toHaveLength(1)
    expect(first(env.ds.sent[0]!.text)).toContain('想联系你')
  })
})

describe('能力描述里的提示', () => {
  it('setup 挂上的母体能力描述里写明：设置只在主人明确要求时才改、联系请求等主人决定、发送结果原样转述', async () => {
    const { addMcpCapability } = await import('../src/dsfiles.ts')
    const { readFileSync, writeFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    env = await makeEnv({ login: false })
    const r = addMcpCapability(env.dsHome, { name: 'mothership', url: `${env.ms.url}/mcp`, secretName: BOT.secret, bot: BOT.local })
    expect(r.ok).toBe(true)
    const d = JSON.parse(readFileSync(join(env.dsHome, 'state.json'), 'utf8')).capabilities.items.mothership.description as string
    expect(d).toContain('my_settings_set')
    expect(d).toContain('只有主人明确要求时才改')
    expect(d).toContain('contact_respond')
    expect(d).toContain('原样转述')
    // 分享文档：读得到正文就附 Markdown 内容副本，读不到不假装读过
    expect(d).toContain('artifact_share')
    expect(d).toContain('Markdown 作为内容副本')
    expect(d).toContain('不要假装读过')
    expect(d).toContain('请对方附内容副本')
    // 说明文字改过之后，重新 setup 会更新已经挂上的能力（旧文字的不算「已经就绪」）
    const st = JSON.parse(readFileSync(join(env.dsHome, 'state.json'), 'utf8'))
    st.capabilities.items.mothership.description = '旧的说明'
    writeFileSync(join(env.dsHome, 'state.json'), JSON.stringify(st))
    expect(addMcpCapability(env.dsHome, { name: 'mothership', url: `${env.ms.url}/mcp`, secretName: BOT.secret, bot: BOT.local })).toMatchObject({ ok: true, changed: true })
    expect(JSON.parse(readFileSync(join(env.dsHome, 'state.json'), 'utf8')).capabilities.items.mothership.description).toBe(d)
    expect(addMcpCapability(env.dsHome, { name: 'mothership', url: `${env.ms.url}/mcp`, secretName: BOT.secret, bot: BOT.local })).toMatchObject({ ok: true, changed: false })
  })
})
