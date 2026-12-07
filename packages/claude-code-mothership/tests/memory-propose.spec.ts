import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createMemory } from '../src/memory/index.ts'
import { proposalKey, proposeTeamMemoryText } from '../src/memory/propose.ts'
import { redact } from '../src/memory/redact.ts'
import { readMemoryState } from '../src/memory/state.ts'
import { pullTeamMemory } from '../src/memory/team.ts'
import { FakeClient, entry, sandbox } from './memory-fixtures.ts'
import type { Sandbox } from './memory-fixtures.ts'

let sb: Sandbox
let c: FakeClient
beforeEach(() => {
  sb = sandbox()
  c = new FakeClient()
})
afterEach(() => sb.restore())

const propose = (text: string, source: 'person' | 'bot' = 'bot', topic?: string) => proposeTeamMemoryText({ client: c.asClient(), config: sb.config, text, source, topic })

describe('提议团队记忆', () => {
  it('来源原样交给母舰：人写 = person（直接生效），模型 = bot（待批准）', async () => {
    const p = await propose('人写的规则', 'person', '发布')
    expect(p).toMatchObject({ ok: true, status: 'applied' })
    expect(c.proposeTeamMemory.mock.calls[0]![0]).toEqual({ text: '人写的规则', topic: '发布', source: 'person' })
    const b = await propose('模型提议的规则', 'bot')
    expect(b).toMatchObject({ ok: true, status: 'pending' })
    expect(c.proposeTeamMemory.mock.calls[1]![0]).toMatchObject({ source: 'bot' })
    expect(readMemoryState().proposals['P-2']).toMatchObject({ source: 'bot', status: 'pending' })
  })

  it('幂等键：同一个来源、同样正文（忽略大小写和空白）键一样；来源不同键不同', () => {
    expect(proposalKey('b', 'bot', 'Hello  World')).toBe(proposalKey('b', 'bot', ' hello world '))
    expect(proposalKey('b', 'bot', 'x')).not.toBe(proposalKey('b', 'person', 'x'))
    expect(proposalKey('b', 'bot', 'x')).not.toBe(proposalKey('b2', 'bot', 'x'))
  })

  it('去重：本机团队记忆里已经有同样内容 → 不提交', async () => {
    c.entries = [entry(1, 'M-1', '提交说明用英文')]
    await pullTeamMemory({ client: c.asClient(), config: sb.config })
    const r = await propose('  提交说明用英文 ')
    expect(r).toMatchObject({ ok: false, reason: 'exists' })
    expect(c.proposeTeamMemory).not.toHaveBeenCalled()
  })

  it('去重：同样内容已经提议过（待批准 / 已生效）→ 不再提交；被拒绝的提示理由', async () => {
    await propose('重复的提议')
    const again = await propose('重复的提议')
    expect(again).toMatchObject({ ok: false, reason: 'already-proposed' })
    expect(c.proposeTeamMemory).toHaveBeenCalledTimes(1)
    c.nextProposal = { proposalId: 'P-9', status: 'pending' }
    await propose('会被拒绝的提议')
    const { updateMemoryState } = await import('../src/memory/state.ts')
    await updateMemoryState(s => {
      s.proposals['P-9']!.status = 'rejected'
      s.proposals['P-9']!.reason = '太笼统'
    })
    expect(await propose('会被拒绝的提议')).toMatchObject({ ok: false, reason: 'rejected', message: expect.stringContaining('太笼统') })
  })

  it('母舰当场拒绝（比如超限或像密钥）：返回失败并记下', async () => {
    c.nextProposal = { proposalId: 'P-3', status: 'rejected', reason: 'QUOTA_EXCEEDED' }
    const r = await propose('一条规则')
    expect(r).toMatchObject({ ok: false, reason: 'rejected' })
    expect(readMemoryState().proposals['P-3']?.status).toBe('rejected')
  })

  it('本机先脱敏检查：含手机号 / 密码 / 卡号的内容不提交，也不被悄悄改写', async () => {
    for (const bad of ['联系 13800138000 处理', '数据库 password=demo-value-123 要记住', '测试卡 4111 1111 1111 1111']) {
      const r = await propose(bad)
      expect(r).toMatchObject({ ok: false, reason: 'sensitive' })
    }
    expect(c.proposeTeamMemory).not.toHaveBeenCalled()
    expect(redact('联系 13800138000')).toBe('联系 [已隐藏]')
  })

  it('空内容、过长内容、主题过长', async () => {
    expect(await propose('   ')).toMatchObject({ ok: false, reason: 'empty' })
    expect(await propose('长'.repeat(501))).toMatchObject({ ok: false, reason: 'too-long' })
    expect(await propose('长'.repeat(500))).toMatchObject({ ok: true })
    expect(await propose('正常', 'bot', '题'.repeat(61))).toMatchObject({ ok: false, reason: 'topic-too-long' })
  })

  it('本地工具 team_memory_propose_local：来源记为 bot，结果文字给模型', async () => {
    const tools = createMemory(sb.config).tools()
    expect(tools.map(t => t.name)).toEqual(['team_memory_propose_local'])
    const out = await tools[0]!.handler({ text: '模型想共享的约定', topic: '流程' }, { client: c.asClient(), signal: new AbortController().signal })
    expect(out.text).toContain('等管理员批准')
    expect(c.proposeTeamMemory.mock.calls[0]![0]).toEqual({ text: '模型想共享的约定', topic: '流程', source: 'bot' })
    const dup = await tools[0]!.handler({ text: '模型想共享的约定' }, { client: c.asClient(), signal: new AbortController().signal })
    expect(dup.text).toContain('已经提议过')
    expect(c.proposeTeamMemory).toHaveBeenCalledTimes(1)
  })
})
