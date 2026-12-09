import { beforeEach, afterEach, describe, expect, it } from 'vitest'
import { mothershipStepWriter, SpecFromMothershipError } from '../src/adapters/mothership-step-writer.ts'
import { ServiceClient } from '../src/client.ts'
import { startFakeMothership } from './fake-mothership.ts'
import type { FakeMothership } from './fake-mothership.ts'
import { TOKEN, setupMothership } from './helpers.ts'

let m: FakeMothership
beforeEach(async () => {
  m = await startFakeMothership()
  setupMothership(m)
})
afterEach(() => m.close())

const input = { workItem: 'WI-1', repo: 'toy', sha: 'a'.repeat(40), env: 'test', baseUrl: 'https://test.example.invalid/app' }
const writer = (authors = ['bb03-testcase-hosted']) => mothershipStepWriter({ client: new ServiceClient({ url: m.url, token: TOKEN }), authors })
const SPEC = { steps: [{ name: 'home', type: 'api', request: { path: '/version' } }, { name: 'ui', type: 'ui', do: [{ goto: '/' }], expect: [] }], expectation: 'ok' }
const put = (content: Record<string, unknown>, o: { author?: string; kind?: 'bot' | 'service' | 'person' } = {}) => m.putArtifact({ workItem: 'WI-1', type: 'doc', content, author: o.author ?? 'bb03-testcase-hosted', authorKind: o.kind ?? 'bot' })
const doc = (extra: Record<string, unknown> = {}) => ({ kind: 'test-spec', workItem: 'WI-1', confirmed: true, confirmedBy: 'owner', spec: SPEC, ...extra })

describe('测试用例助手写的步骤（母舰里的 test-spec 文档）', () => {
  it('没有 doc / 最新的 doc 不是测试步骤（比如审核意见）→ undefined（回内置冒烟）', async () => {
    expect(await writer().write(input)).toBeUndefined()
    put({ kind: 'review-opinion' })
    expect(await writer().write(input)).toBeUndefined()
  })

  it('已确认、作者对、地址都在被测环境 → 返回规格', async () => {
    put(doc())
    expect(await writer().write(input)).toEqual(SPEC)
  })

  it('还没有负责人确认（confirmed 不是 true，或没写 confirmedBy）→ undefined，不跑', async () => {
    put(doc({ confirmed: false }))
    expect(await writer().write(input)).toBeUndefined()
    put(doc({ confirmedBy: undefined }))
    expect(await writer().write(input)).toBeUndefined()
  })

  it('作者不是配置里的助手（母舰记的作者，不看内容自称）/ 不是 bot → 抛错', async () => {
    put(doc({ author: 'bb03-testcase-hosted' }), { author: 'someone-else' })
    await expect(writer().write(input)).rejects.toBeInstanceOf(SpecFromMothershipError)
    put(doc(), { kind: 'person' })
    await expect(writer().write(input)).rejects.toThrow('作者')
  })

  it('工作项对不上 / 格式不对 → 抛错', async () => {
    put(doc({ workItem: 'WI-2' }))
    await expect(writer().write(input)).rejects.toThrow('WI-2')
    put(doc({ spec: { steps: [] } }))
    await expect(writer().write(input)).rejects.toThrow('格式不对')
  })

  it.each([
    ['api 步骤写了别的地址', { steps: [{ name: 'x', type: 'api', request: { path: 'http://169.254.169.254/latest/meta-data/' } }] }],
    ['ui goto 别的域名', { steps: [{ name: 'x', type: 'ui', do: [{ goto: 'https://evil.example.invalid/' }], expect: [] }] }],
    ['协议相对地址', { steps: [{ name: 'x', type: 'api', request: { path: '//evil.example.invalid/x' } }] }]
  ])('%s → 抛错，不执行', async (_n, spec) => {
    put(doc({ spec }))
    await expect(writer().write(input)).rejects.toThrow('被测环境以外')
  })
})
