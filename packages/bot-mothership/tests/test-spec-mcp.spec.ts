import { describe, expect, it } from 'vitest'
import { connect, startRig } from './helpers.ts'

const content = JSON.stringify({
  kind: 'test-spec',
  workItem: 'TOY-9',
  confirmed: true,
  confirmedBy: 'alice',
  spec: { expectation: '能下单', steps: [{ type: 'api', request: { method: 'POST', path: '/orders' }, expect: { status: 201 } }] }
})

describe('artifact_get 返回测试规格时多一个 readable', () => {
  it('原 content 不变，readable 是中文清单；其他文件没有 readable；工具说明提到 readable', async () => {
    const rig = await startRig()
    const c = await connect(rig, await rig.add('writer-bot', 'product'))
    expect((await c.call('artifact_put', { project: 'proj', workItem: 'TOY-9', type: 'doc', format: 'json', content })).isError).toBe(false)
    expect((await c.call('artifact_put', { project: 'proj', workItem: 'TOY-8', type: 'doc', content: '# 普通文档' })).isError).toBe(false)
    const got = await c.call('artifact_get', { workItem: 'TOY-9', type: 'doc' })
    expect(got.data.content).toBe(content)
    expect(got.data.readable).toBe('要验证：能下单\n第 1 步｜接口｜POST /orders｜期望：状态码 201\n确认人：alice')
    expect('readable' in (await c.call('artifact_get', { workItem: 'TOY-8', type: 'doc' })).data).toBe(false)
    const tool = (await c.client.listTools()).tools.find(t => t.name === 'artifact_get')!
    expect(tool.description).toContain('readable')
  })
})
