import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CodeupFlowPipeline } from '../src/adapters/codeup-flow-pipeline.ts'
import type { CodeupFlowPipelineOptions } from '../src/adapters/codeup-flow-pipeline.ts'
import { YunxiaoClient } from '../src/adapters/yunxiao-http.ts'
import { ServiceClient } from '../src/client.ts'
import { createBot } from '../src/framework.ts'
import { deployRole } from '../src/roles/deploy.ts'
import { startFakeMothership } from './fake-mothership.ts'
import type { FakeMothership } from './fake-mothership.ts'
import { ORG, TOKEN, startFakeYunxiao } from './fake-yunxiao.ts'
import type { FakeYunxiao } from './fake-yunxiao.ts'
import { TOKEN as MS_TOKEN, collectLog, mrArtifact, setupMothership, tmp } from './helpers.ts'

const SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
const MERGED = '9f8e7d6c5b4a9f8e7d6c5b4a9f8e7d6c5b4a9f8e'
let y: FakeYunxiao
beforeEach(async () => {
  y = await startFakeYunxiao()
})
afterEach(() => y.close())

function pipe(extra: Partial<CodeupFlowPipelineOptions> & { token?: string; timeoutMs?: number; clientTimeoutMs?: number } = {}): CodeupFlowPipeline {
  const { token, clientTimeoutMs, ...rest } = extra
  const client = new YunxiaoClient({ baseUrl: y.url, token: () => token ?? TOKEN, ...(clientTimeoutMs ? { timeoutMs: clientTimeoutMs } : {}) })
  return new CodeupFlowPipeline({ client, organizationId: ORG, pipelineId: '777', pollMs: 1, timeoutMs: 5000, ...rest })
}
const run = (p: CodeupFlowPipeline, o: Partial<Parameters<CodeupFlowPipeline['run']>[0]> = {}) => p.run({ env: 'test', version: MERGED, workItems: ['WI-1'], log: () => {}, ...o })

/** 跑 n 次轮询后变成指定结果的运行详情。 */
const finishAfter = (n: number, final: Record<string, unknown>) => (i: number): Record<string, unknown> => (i < n ? { status: 'RUNNING' } : final)
const failedRun = (jobName: string, stageName = '阶段') => ({
  status: 'FAIL',
  stages: [
    { name: '代码源', stageInfo: { name: '代码源', status: 'SUCCESS', jobs: [{ id: 1, name: '检出', status: 'SUCCESS' }] } },
    { name: stageName, stageInfo: { name: stageName, status: 'FAIL', jobs: [{ id: 2, name: jobName, status: 'FAIL' }] } }
  ]
})

describe('CodeupFlowPipeline：触发和等待', () => {
  it('成功：带运行变量触发（RELAY_VERSION = 合并后的提交号），轮询到 SUCCESS，给运行页链接', async () => {
    y.runState = finishAfter(3, { status: 'SUCCESS' })
    const r = await run(pipe())
    expect(r).toEqual({ ok: true, pipelineUrl: 'https://flow.aliyun.com/pipelines/777/builds/101', logUrl: 'https://flow.aliyun.com/pipelines/777/builds/101' })
    const trig = y.requests.find(x => x.method === 'POST')!
    expect(trig.path).toBe(`/oapi/v1/flow/organizations/${ORG}/pipelines/777/runs`)
    expect(trig.token).toBe(TOKEN)
    // params 是 JSON 字符串；envs 里有版本、环境、工作项
    expect(JSON.parse(trig.body.params)).toEqual({ envs: { RELAY_VERSION: MERGED, RELAY_ENV: 'test', RELAY_WORK_ITEMS: 'WI-1' } })
    expect(y.requests.filter(x => x.method === 'GET').length).toBe(3)
    expect(y.requests.filter(x => x.method === 'POST').length).toBe(1)
  })

  it('可改变量名、加固定变量、改运行页地址；Region 版（不写组织 ID）走不带组织的路径', async () => {
    y.override.push(r => (r.path === '/oapi/v1/flow/pipelines/777/runs' ? { body: 5 } : r.path === '/oapi/v1/flow/pipelines/777/runs/5' ? { body: { status: 'SUCCESS' } } : undefined))
    const r = await run(pipe({ organizationId: undefined, versionVar: 'DEPLOY_SHA', extraEnvs: { TARGET: 'test-box' }, runUrlTemplate: 'https://flow.example.invalid/p/{pipelineId}/r/{runId}' }))
    expect(r).toMatchObject({ ok: true, pipelineUrl: 'https://flow.example.invalid/p/777/r/5' })
    expect(JSON.parse(y.requests[0]!.body.params).envs).toEqual({ TARGET: 'test-box', DEPLOY_SHA: MERGED, RELAY_ENV: 'test', RELAY_WORK_ITEMS: 'WI-1' })
  })

  it('版本不是提交号：不触发', async () => {
    const r = await run(pipe(), { version: 'main; rm -rf /' })
    expect(r.ok).toBe(false)
    expect(y.requests).toHaveLength(0)
  })

  it('偶尔查不到状态（502）：容忍，继续等', async () => {
    let n = 0
    y.override.push(r => (r.method === 'GET' && /runs\/\d+$/.test(r.path) && ++n === 2 ? { status: 502, body: { errorMessage: 'bad gateway' } } : undefined))
    y.runState = finishAfter(3, { status: 'SUCCESS' })
    expect((await run(pipe())).ok).toBe(true)
  })

  it('连续查不到状态：按 infra 失败返回，不抛', async () => {
    y.override.push(r => (r.method === 'GET' ? { status: 503, body: {} } : undefined))
    const r = await run(pipe())
    expect(r).toMatchObject({ ok: false, failureKind: 'infra' })
    if (!r.ok) expect(r.reason).toContain('连续')
  })
})

describe('CodeupFlowPipeline：失败归类', () => {
  it.each([
    ['构建任务失败（任务名）', failedRun('Java 构建'), '', 'build'],
    ['单测失败', failedRun('单元测试', '测试'), '', 'build'],
    ['部署任务失败（任务名）', failedRun('主机部署', '部署'), '', 'infra'],
    ['名字看不出，日志是编译错误', failedRun('执行命令'), 'src/a.ts(3,1): error TS2322: bad', 'build'],
    ['名字看不出，日志是连不上', failedRun('执行命令'), 'ssh: connect ECONNREFUSED 10.0.0.1:22', 'infra'],
    ['名字和日志都看不出', failedRun('执行命令'), 'something odd', 'unknown'],
    ['名字两边都命中（部署到测试环境）→ 看日志', failedRun('部署到测试环境'), 'Module not found: x', 'build'],
    ['只有 FAIL 没有失败任务', { status: 'FAIL', stages: [] }, '', 'unknown'],
    ['被取消', { status: 'CANCELED', stages: [] }, '', 'unknown']
  ])('%s → %s', async (_n, state, log, kind) => {
    y.runState = () => state
    y.jobLog = log
    const r = await run(pipe())
    expect(r).toMatchObject({ ok: false, failureKind: kind, pipelineUrl: expect.stringContaining('/builds/101') })
    if (!r.ok && log) expect(r.reason).toContain('日志末尾')
  })

  it('可以改分类的名字规则', async () => {
    y.runState = () => failedRun('跑脚本')
    expect(await run(pipe({ buildNamePattern: '跑脚本' }))).toMatchObject({ failureKind: 'build' })
    expect(await run(pipe({ infraNamePattern: '跑脚本' }))).toMatchObject({ failureKind: 'infra' })
  })

  it('取不到失败任务日志：照样归类（按名字）', async () => {
    y.runState = () => failedRun('Java 构建')
    y.override.push(r => (r.path.endsWith('/log') ? { status: 500, body: {} } : undefined))
    expect(await run(pipe())).toMatchObject({ ok: false, failureKind: 'build' })
  })
})

describe('CodeupFlowPipeline：触发不了 / 超时', () => {
  it('权限不足（403）：infra 失败，写出需要的权限，不泄露令牌', async () => {
    y.override.push(r => (r.method === 'POST' ? { status: 403, body: { errorCode: 'Forbidden', errorMessage: `no access ${TOKEN}` } } : undefined))
    const r = await run(pipe())
    expect(r).toMatchObject({ ok: false, failureKind: 'infra' })
    if (!r.ok) {
      expect(r.reason).toContain('流水线运行实例')
      expect(r.reason).not.toContain(TOKEN)
    }
  })

  it('令牌错（401）/ 流水线不存在（404）：infra 失败', async () => {
    expect(await run(pipe({ token: 'pt-wrong-token-000000' }))).toMatchObject({ ok: false, failureKind: 'infra' })
    y.override.push(r => (r.method === 'POST' ? { status: 404, body: { errorMessage: 'pipeline not found' } } : undefined))
    const r = await run(pipe())
    expect(r).toMatchObject({ ok: false, failureKind: 'infra' })
    if (!r.ok) expect(r.reason).toContain('pipelineId')
  })

  it('触发时云效 500：infra 失败，不重试（避免触发两次）', async () => {
    y.override.push(r => (r.method === 'POST' ? { status: 500, body: {} } : undefined))
    expect(await run(pipe())).toMatchObject({ ok: false, failureKind: 'infra' })
    expect(y.requests.filter(x => x.method === 'POST')).toHaveLength(1)
  })

  it('触发后没拿到运行 ID：infra 失败', async () => {
    y.override.push(r => (r.method === 'POST' ? { body: { oops: true } } : undefined))
    expect(await run(pipe())).toMatchObject({ ok: false, failureKind: 'infra' })
  })

  it('超时：终止这次运行（PUT），按 infra 失败返回，带运行页链接', async () => {
    y.runState = () => ({ status: 'RUNNING' })
    const r = await run(pipe({ timeoutMs: 80 }))
    expect(r).toMatchObject({ ok: false, failureKind: 'infra', pipelineUrl: expect.stringContaining('/builds/101') })
    if (!r.ok) expect(r.reason).toContain('没有结束')
    expect(y.stopped).toEqual(['101'])
  })

  it('请求本身超时（云效不回）：infra 失败，不抛', async () => {
    y.override.push(r => (r.method === 'POST' ? { delayMs: 400, body: 1 } : undefined))
    expect(await run(pipe({ clientTimeoutMs: 100 }))).toMatchObject({ ok: false, failureKind: 'infra' })
  })

  it('被中止（母舰那边超时 / 停机）：终止运行，返回失败', async () => {
    y.runState = () => ({ status: 'RUNNING' })
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 60)
    const r = await run(pipe(), { signal: ac.signal })
    expect(r).toMatchObject({ ok: false })
    expect(y.stopped).toEqual(['101'])
  })
})

describe('部署 bot + CodeupFlowPipeline 端到端（假母舰 + 假云效）', () => {
  let m: FakeMothership
  let dir: string
  beforeEach(async () => {
    m = await startFakeMothership()
    setupMothership(m)
    dir = tmp('relay-flow-')
  })
  afterEach(() => m.close())

  const setup = (): void => {
    mrArtifact(m, { sha: SHA })
    m.putArtifact({ workItem: 'WI-1', type: 'merge', content: { outcome: 'merged', reason: 'ok', mr: 'mr-7', by: 'relay-merge', sourceSha: SHA, targetBranch: 'dev-test', mergedSha: MERGED } })
    m.addHandoff({ role: 'deploy', workItem: 'WI-1' })
  }
  const bot = (p: CodeupFlowPipeline) => {
    const { log, lines } = collectLog()
    return { lines, bot: createBot({ client: new ServiceClient({ url: m.url, token: MS_TOKEN }), handler: deployRole({ pipeline: p, repos: { toy: { env: 'test' } }, lockDir: join(dir, 'locks'), lockWaitMs: 2000 }), log, tuning: { retryMs: 1, timeoutMs: 20_000 } }) }
  }

  it('成功：交 deploy ok 产物，版本是合并后的提交，带流水线链接', async () => {
    setup()
    y.runState = finishAfter(2, { status: 'SUCCESS' })
    const b = bot(pipe())
    expect(await b.bot.tick()).toBe('handled')
    expect(m.latest('WI-1', 'deploy')!.content).toMatchObject({ verdict: 'ok', env: 'test', version: MERGED, pipelineUrl: expect.stringContaining('flow.aliyun.com') })
    expect(JSON.parse(y.requests.find(x => x.method === 'POST')!.body.params).envs.RELAY_VERSION).toBe(MERGED)
    expect(b.lines.join('\n')).not.toContain(TOKEN)
  })

  it('构建失败：交 failed + failureKind=build（母舰据此打回开发）', async () => {
    setup()
    y.runState = () => failedRun('Java 构建')
    await bot(pipe()).bot.tick()
    expect(m.latest('WI-1', 'deploy')!.content).toMatchObject({ verdict: 'failed', failureKind: 'build', version: MERGED })
  })
})
