import { describe, expect, it } from 'vitest'
import { connect, startRig } from './helpers.ts'

/** 用户在输入框里直接打「@bot01 帮我……」（或从 @ 菜单里选了成员）：bot 靠 MCP 说明里的步骤找到人、再派活。这里走真的 HTTP MCP，模拟模型照说明做的每一步。 */
async function setup() {
  const rig = await startRig()
  await rig.add('zhang-dev', 'dev', 'local', 'zhangsan')
  await rig.add('bot01', 'dev', 'local', 'lisi')
  const zhang = await connect(rig, rig.tokens.get('zhang-dev')!)
  return { rig, zhang }
}

describe('「@名字 帮我……」：bot 能按 MCP 说明找到人并派活', () => {
  it('MCP 说明在连接时就下发给 bot，写了：先用 bot_directory 的 name 找人；name 可以是显示名、编号、主人名或角色名；重名不要猜；说清楚交给了谁', async () => {
    const { zhang } = await setup()
    const text = zhang.client.getInstructions() ?? ''
    expect(text).toContain('怎么 @ 别人派活')
    expect(text).toContain('bot_directory({ name:')
    expect(text).toContain('编号')
    expect(text).toContain('不要猜')
    expect(text).toContain('handoff_create')
  })

  it('直接写 bot 编号：@bot01（带 @、大小写不敏感）命中唯一的一位', async () => {
    const { zhang } = await setup()
    for (const name of ['@bot01', 'bot01', '@Bot01 ']) {
      const r = await zhang.call('bot_directory', { name })
      expect(r.isError, name).toBe(false)
      expect(r.data, name).toMatchObject({ status: 'match', match: { id: 'bot01' } })
    }
  })

  it('工具说明里也写了可以按编号找；找到以后照说明派活：先写一份 doc，再 handoff_create 交给他', async () => {
    const { rig, zhang } = await setup()
    const tools = (await zhang.client.listTools()).tools
    expect(tools.find(t => t.name === 'bot_directory')?.description).toContain('编号')
    const found = (await zhang.call('bot_directory', { name: '@bot01' })).data
    const put = await zhang.call('artifact_put', { project: 'tasks', workItem: 'TK-1', type: 'doc', content: '帮我测一下登录页的验证码' })
    expect(put.isError).toBe(false)
    const handoff = await zhang.call('handoff_create', { workItem: 'TK-1', trigger: 'instant', to: { kind: 'bot', id: found.match.id }, artifactRefs: [put.data.ref] })
    expect(handoff.isError).toBe(false)
    expect((await rig.m.collab.handoffs.get(handoff.data.id)).assignee).toMatchObject({ kind: 'bot', id: 'bot01' })
  })

  it('说明的规则：看到「@名字」就直接办不用再问；分清派活（handoff_create）、传话要回答（ask，回答后转述）、不用回答（notify）；发完马上告诉用户；说明里没有写死的真名', async () => {
    const { zhang } = await setup()
    const text = zhang.client.getInstructions() ?? ''
    expect(text).toContain('不用再问')
    expect(text).toMatch(/handoff_create/)
    expect(text).toMatch(/\bask\b/)
    expect(text).toMatch(/\bnotify\b/)
    expect(text).toContain('转述')
    expect(text).toContain('收到请回复')
    expect(text).toContain('已转给')
    expect(text).not.toMatch(/zhang-dev/i)
  })

  it('两条路都走得通：「@名字 收到请回复」→ ask，对方 answer 后回答回到我；「@名字 去改登录页」→ handoff_create。（这里验证工具链路和说明文字，不是模型的判断）', async () => {
    const { rig, zhang } = await setup()
    const bot01 = await connect(rig, rig.tokens.get('bot01')!)
    const found = (await zhang.call('bot_directory', { name: '@bot01' })).data
    expect(found.status).toBe('match')
    const ask = await zhang.call('ask', { to: found.match.id, body: '收到请回复' })
    expect(ask.isError).toBe(false)
    const got = (await bot01.call('inbox_pull', { limit: 5 })).data.messages.find((m: { kind: string }) => m.kind === 'ask')
    expect(got).toMatchObject({ kind: 'ask', from: 'bot:zhang-dev', body: '收到请回复' })
    await bot01.call('answer', { replyTo: got.id, body: '收到' })
    const back = (await zhang.call('inbox_pull', { limit: 5 })).data.messages.find((m: { kind: string }) => m.kind === 'answer')
    expect(back).toMatchObject({ from: 'bot:bot01', body: '收到' })
    const doc = await zhang.call('artifact_put', { project: 'tasks', workItem: 'TK-2', type: 'doc', content: '把登录页的校验改一下' })
    const h = await zhang.call('handoff_create', { workItem: 'TK-2', trigger: 'instant', to: { kind: 'bot', id: found.match.id }, artifactRefs: [doc.data.ref] })
    expect(h.isError).toBe(false)
    const n = await zhang.call('notify', { to: found.match.id, body: '今晚发版' })
    expect(n.isError).toBe(false)
  })

  it('三种情况的说明：完全一致直接办；只写了一部分但唯一命中也直接办、发完说「不对就说一声」；重名或找不到先问用户', async () => {
    const { zhang } = await setup()
    const text = zhang.client.getInstructions() ?? ''
    expect(text).toContain('完全一样')
    expect(text).toContain('不对就说一声')
    expect(text).toContain('已转给')
    expect(text).toMatch(/重名.*none|none.*重名/s)
    expect(text).toContain('不要猜')
  })

  it('三种情况的名录结果：完全一致 → match；只写一部分且唯一 → match（名字和全名不一样，说明里要求说一声）；重名 → ambiguous 带多位候选；找不到 → none', async () => {
    const { rig, zhang } = await setup()
    await rig.add('assist-a', 'dev', 'local', 'wangwu')
    await rig.add('assist-b', 'qa', 'local', 'zhaoliu')
    const exact = (await zhang.call('bot_directory', { name: 'bot01' })).data
    expect(exact).toMatchObject({ status: 'match', match: { id: 'bot01' } })
    const partial = (await zhang.call('bot_directory', { name: '@bot0' })).data
    expect(partial).toMatchObject({ status: 'match', match: { id: 'bot01' } })
    expect(partial.match.id).not.toBe('bot0') // 用户写的和全名不一样
    const dup = (await zhang.call('bot_directory', { name: 'assist' })).data
    expect(dup.status).toBe('ambiguous')
    expect(dup.candidates.length).toBe(2)
    expect((await zhang.call('bot_directory', { name: '没有这个人' })).data.status).toBe('none')
  })
})
