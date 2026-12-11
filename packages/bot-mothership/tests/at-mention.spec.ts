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
})
