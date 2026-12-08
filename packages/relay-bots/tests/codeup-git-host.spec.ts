import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CodeupGitHost } from '../src/adapters/codeup-git-host.ts'
import { YunxiaoClient, readYunxiaoToken } from '../src/adapters/yunxiao-http.ts'
import { ServiceClient } from '../src/client.ts'
import { createBot } from '../src/framework.ts'
import { mergeRole } from '../src/roles/merge.ts'
import { startFakeMothership } from './fake-mothership.ts'
import type { FakeMothership } from './fake-mothership.ts'
import { ORG, PROJECT_ID, REPO, TOKEN, startFakeYunxiao } from './fake-yunxiao.ts'
import type { FakeYunxiao } from './fake-yunxiao.ts'
import { TOKEN as MS_TOKEN, collectLog, mrArtifact, reviewArtifact, setupMothership, tmp } from './helpers.ts'

const FEATURE = 'f1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2'
const TEST_HEAD = '1111111111111111111111111111111111111111'
let y: FakeYunxiao
beforeEach(async () => {
  y = await startFakeYunxiao()
  y.branches['feature/x'] = FEATURE
  y.branches['dev-test'] = TEST_HEAD
  y.branches.main = '2222222222222222222222222222222222222222'
})
afterEach(() => y.close())

function host(extra: { token?: string; conflictPollMs?: number; conflictWaitMs?: number; timeoutMs?: number; repos?: Record<string, { projectId?: number }> } = {}): CodeupGitHost {
  const client = new YunxiaoClient({ baseUrl: y.url, token: () => extra.token ?? TOKEN, ...(extra.timeoutMs ? { timeoutMs: extra.timeoutMs } : {}) })
  return new CodeupGitHost({ client, organizationId: ORG, repos: extra.repos ?? { [REPO]: {} }, conflictPollMs: extra.conflictPollMs ?? 1, conflictWaitMs: extra.conflictWaitMs ?? 2000 })
}
const req = (o: Partial<Parameters<CodeupGitHost['merge']>[0]> = {}): Parameters<CodeupGitHost['merge']>[0] => ({ repo: REPO, sourceBranch: 'feature/x', sourceSha: FEATURE, targetBranch: 'dev-test', message: 'Merge mr-7 (WI-1) into dev-test', ...o })
const calls = (): string[] => y.requests.map(r => `${r.method} ${r.path.replace(/^\/oapi\/v1\/codeup\/organizations\/org123/, '')}`)

describe('CodeupGitHost：读分支', () => {
  it('branchHead：读到头；分支不存在 → undefined；没配置的仓库 → undefined', async () => {
    expect(await host().branchHead(REPO, 'feature/x')).toBe(FEATURE)
    expect(await host().branchHead(REPO, 'nope')).toBeUndefined()
    expect(await host().branchHead('Other/repo', 'main')).toBeUndefined()
    // 路径：组织 ID/仓库路径 整体 URL 编码；分支名里的 / 也编码；令牌在请求头
    expect(y.requests[0]).toMatchObject({ method: 'GET', path: `/oapi/v1/codeup/organizations/${ORG}/repositories/${encodeURIComponent(`${ORG}/${REPO}`)}/branches/feature%2Fx`, token: TOKEN })
  })
})

describe('CodeupGitHost：合并', () => {
  it('顺利：另开 源 → 测试 的合并请求并合并；返回合并提交号；不删源分支，用普通合并', async () => {
    const r = await host().merge(req())
    expect(r).toMatchObject({ kind: 'merged', mergedSha: y.mergeSha })
    const create = y.requests.find(x => x.method === 'POST' && x.path.endsWith('/changeRequests'))!
    expect(create.body).toMatchObject({ sourceBranch: 'feature/x', targetBranch: 'dev-test', sourceProjectId: PROJECT_ID, targetProjectId: PROJECT_ID, title: 'Merge mr-7 (WI-1) into dev-test' })
    const merge = y.requests.find(x => x.path.endsWith('/merge'))!
    expect(merge.body).toEqual({ mergeMessage: 'Merge mr-7 (WI-1) into dev-test', mergeType: 'no-fast-forward', removeSourceBranch: false })
    expect(y.mrs.get(1)?.status).toBe('MERGED')
    expect(y.branches['dev-test']).toBe(y.mergeSha)
    // 永远没有往 main 碰
    expect(calls().filter(c => c.includes('/merge') || c.includes('/changeRequests')).join('\n')).not.toContain('main')
  })

  it('配置了数字 ID：不再调查询代码库', async () => {
    await host({ repos: { [REPO]: { projectId: PROJECT_ID } } }).merge(req())
    expect(calls()).not.toContain(`GET /repositories/${encodeURIComponent(`${ORG}/${REPO}`)}`)
  })

  it('冲突检测要等几次才出结果：轮询等到再合', async () => {
    y.checkingPolls = 3
    expect((await host().merge(req())).kind).toBe('merged')
    expect(y.requests.filter(x => x.method === 'GET' && /changeRequests\/1$/.test(x.path)).length).toBeGreaterThanOrEqual(3)
  })

  it('冲突：返回 conflict，不调合并；合并请求保持打开，下一轮复用同一个', async () => {
    y.conflict = true
    const r = await host().merge(req())
    expect(r.kind).toBe('conflict')
    if (r.kind === 'conflict') expect(r.detail).toContain('冲突')
    expect(y.requests.some(x => x.path.endsWith('/merge'))).toBe(false)
    expect(y.mrs.get(1)?.status).toBe('TO_BE_MERGED')
    // 开发推了新提交、冲突解决后再来：复用 MR 1，不新建
    y.conflict = false
    expect((await host().merge(req())).kind).toBe('merged')
    expect(y.mrs.size).toBe(1)
    expect(y.requests.filter(x => x.method === 'POST' && x.path.endsWith('/changeRequests')).length).toBe(1)
  })

  it('合并接口自己报冲突（检测没发现）：也算 conflict', async () => {
    y.override.push(r => (r.path.endsWith('/merge') ? { status: 400, body: { errorCode: 'MergeConflict', errorMessage: '存在冲突' } } : undefined))
    expect((await host().merge(req())).kind).toBe('conflict')
  })

  it('权限不足（403）：blocked，原因里写需要什么权限，不泄露令牌', async () => {
    y.override.push(r => (r.method === 'POST' && r.path.endsWith('/merge') ? { status: 403, body: { errorCode: 'Forbidden', errorMessage: `no permission for ${TOKEN}` } } : undefined))
    const r = await host().merge(req())
    expect(r.kind).toBe('blocked')
    if (r.kind === 'blocked') {
      expect(r.reason).toContain('权限')
      expect(r.reason).not.toContain(TOKEN)
    }
  })

  it('令牌错（401）：blocked', async () => {
    const r = await host({ token: 'pt-wrong-token-000000' }).merge(req())
    expect(r.kind).toBe('blocked')
    if (r.kind === 'blocked') expect(r.reason).toMatch(/401|令牌/)
  })

  it('有未通过的卡点（allRequirementsPass=false）：blocked，不合并', async () => {
    y.override.push(r => (r.method === 'GET' && /changeRequests\/\d+$/.test(r.path) ? { body: { localId: 1, status: 'TO_BE_MERGED', conflictCheckStatus: 'NO_CONFLICT', allRequirementsPass: false } } : undefined))
    const r = await host().merge(req())
    expect(r.kind).toBe('blocked')
    expect(y.requests.some(x => x.path.endsWith('/merge'))).toBe(false)
  })

  it('合并被云效其他规则拒绝（400）：blocked，带云效的原话', async () => {
    y.override.push(r => (r.path.endsWith('/merge') ? { status: 400, body: { errorCode: 'ReviewRequired', errorMessage: 'review required before merge' } } : undefined))
    const r = await host().merge(req())
    expect(r).toMatchObject({ kind: 'blocked' })
    if (r.kind === 'blocked') expect(r.reason).toContain('review required')
  })

  it('源分支头不是审核过的提交：blocked，不创建合并请求', async () => {
    y.branches['feature/x'] = '9999999999999999999999999999999999999999'
    const r = await host().merge(req())
    expect(r.kind).toBe('blocked')
    expect(y.mrs.size).toBe(0)
  })

  it('源分支 / 测试分支不存在：blocked', async () => {
    expect((await host().merge(req({ sourceBranch: 'ghost' }))).kind).toBe('blocked')
    expect((await host().merge(req({ targetBranch: 'ghost-test' }))).kind).toBe('blocked')
    expect(y.mrs.size).toBe(0)
  })

  it.each(['main', 'master', 'release/1.0', 'hotfix/x', 'production'])('目标是正式分支 %s：不发任何请求就拒绝', async b => {
    const r = await host().merge(req({ targetBranch: b }))
    expect(r.kind).toBe('blocked')
    expect(y.requests).toHaveLength(0)
  })

  it('源分支是 main：拒绝；sha / 分支名不合法：拒绝；没配置的仓库：拒绝', async () => {
    for (const bad of [req({ sourceBranch: 'main' }), req({ sourceSha: 'zzz' }), req({ targetBranch: '-evil' }), req({ repo: 'Other/repo' })]) expect((await host().merge(bad)).kind).toBe('blocked')
    expect(y.requests).toHaveLength(0)
  })

  it('已经全在测试分支里（ahead = 0）：不合并，关掉空的合并请求，返回测试分支头', async () => {
    y.ahead = 0
    const r = await host().merge(req())
    expect(r).toEqual({ kind: 'merged', mergedSha: TEST_HEAD, note: expect.stringContaining('已在测试分支') })
    expect(y.mrs.get(1)?.status).toBe('CLOSED')
    expect(y.requests.some(x => x.path.endsWith('/merge'))).toBe(false)
  })

  it('冲突检测一直不出结果：超时后 blocked', async () => {
    y.checkingPolls = 1_000
    const r = await host({ conflictWaitMs: 60 }).merge(req())
    expect(r.kind).toBe('blocked')
    if (r.kind === 'blocked') expect(r.reason).toContain('冲突')
  })

  it('合并请求没返回合并提交号：blocked，不编一个出来', async () => {
    y.override.push(r => (r.method === 'POST' && r.path.endsWith('/merge') ? { body: { localId: 1, status: 'MERGED' } } : undefined))
    const r = await host().merge(req())
    expect(r.kind).toBe('blocked')
  })

  it('合并 POST 网络出错但其实合上了：回头查到已合并就算成功，不重复提交', async () => {
    let first = true
    y.override.push(r => {
      if (r.method === 'POST' && r.path.endsWith('/merge') && first) {
        first = false
        const mr = y.mrs.get(1)!
        mr.status = 'MERGED'
        mr.mergedRevision = y.mergeSha
        return { status: 502, body: { errorMessage: 'bad gateway' } }
      }
      return undefined
    })
    const r = await host().merge(req())
    expect(r).toMatchObject({ kind: 'merged', mergedSha: y.mergeSha })
    expect(y.requests.filter(x => x.path.endsWith('/merge')).length).toBe(1)
  })

  it('云效 5xx（没合上）：抛错，交给框架如实报失败；超时同理', async () => {
    y.override.push(r => (r.method === 'POST' && r.path.endsWith('/merge') ? { status: 500, body: { errorMessage: 'boom' } } : undefined))
    await expect(host().merge(req())).rejects.toThrow(/500/)
    y.override.length = 0
    y.override.push(r => (r.method === 'GET' && /branches/.test(r.path) ? { delayMs: 400, body: {} } : undefined))
    await expect(host({ timeoutMs: 100 }).merge(req())).rejects.toThrow(/超时/)
  })

  it('请求被重定向：不跟随（令牌不会被带走）', async () => {
    y.override.push(() => ({ status: 302, raw: '' }))
    await expect(host().branchHead(REPO, 'feature/x')).rejects.toThrow(/重定向/)
  })
})

describe('云效客户端 / 令牌', () => {
  it('非 https 的非本机地址：拒绝；本机 http 允许', () => {
    expect(() => new YunxiaoClient({ baseUrl: 'http://example.com', token: () => 't' })).toThrow(/https/)
    expect(() => new YunxiaoClient({ baseUrl: 'http://127.0.0.1:1', token: () => 't' })).not.toThrow()
    expect(() => new YunxiaoClient({ token: () => 't' })).not.toThrow() // 默认中心版接入点
  })

  it('令牌：环境变量优先；文件必须 0600；每次现读', () => {
    const dir = tmp('relay-token-')
    const f = join(dir, 'codeup.token')
    writeFileSync(f, 'pt-from-file-123456\n')
    chmodSync(f, 0o644)
    expect(() => readYunxiaoToken({ tokenFile: f }, p => p, {})).toThrow(/0600/)
    chmodSync(f, 0o600)
    expect(readYunxiaoToken({ tokenFile: f }, p => p, {})).toBe('pt-from-file-123456')
    expect(readYunxiaoToken({ tokenFile: f }, p => p, { CODEUP_TOKEN: 'pt-from-env-123456' })).toBe('pt-from-env-123456')
    expect(readYunxiaoToken({ tokenEnv: 'MY_TOKEN' }, p => p, { MY_TOKEN: 'pt-mine-1234567' })).toBe('pt-mine-1234567')
    expect(() => readYunxiaoToken({}, p => p, {})).toThrow(/没有云效令牌/)
    writeFileSync(f, 'pt-rotated-1234567\n')
    expect(readYunxiaoToken({ tokenFile: f }, p => p, {})).toBe('pt-rotated-1234567')
    // 读不到文件时报错信息里不带文件内容
    expect(() => readYunxiaoToken({ tokenFile: join(dir, 'nope') }, p => p, {})).toThrow(/读不了/)
  })
})

describe('合并 bot + CodeupGitHost 端到端（假母舰 + 假云效）', () => {
  let m: FakeMothership
  beforeEach(async () => {
    m = await startFakeMothership()
    setupMothership(m)
  })
  afterEach(() => m.close())

  it('审核通过 → 合并 bot 用 Codeup 合进测试分支，交 merged 产物（带合并提交号）', async () => {
    mrArtifact(m, { sha: FEATURE, repo: REPO, branch: 'feature/x' })
    reviewArtifact(m, { sha: FEATURE })
    const h = m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    const { log, lines } = collectLog()
    const handler = mergeRole({ host: host(), repos: { [REPO]: { testBranch: 'dev-test' } } })
    const bot = createBot({ client: new ServiceClient({ url: m.url, token: MS_TOKEN }), handler, log, tuning: { retryMs: 1, timeoutMs: 20_000 } })
    expect(await bot.tick()).toBe('handled')
    expect(m.latest('WI-1', 'merge')!.content).toMatchObject({ outcome: 'merged', mergedSha: y.mergeSha, targetBranch: 'dev-test', sourceSha: FEATURE })
    expect(h.state).toBe('done')
    expect(lines.join('\n')).not.toContain(TOKEN)
  })

  it('云效冲突 → 交 conflict 产物', async () => {
    y.conflict = true
    mrArtifact(m, { sha: FEATURE, repo: REPO, branch: 'feature/x' })
    reviewArtifact(m, { sha: FEATURE })
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    const { log } = collectLog()
    const bot = createBot({ client: new ServiceClient({ url: m.url, token: MS_TOKEN }), handler: mergeRole({ host: host(), repos: { [REPO]: { testBranch: 'dev-test' } } }), log, tuning: { retryMs: 1, timeoutMs: 20_000 } })
    await bot.tick()
    expect(m.latest('WI-1', 'merge')!.content).toMatchObject({ outcome: 'conflict', code: 'CONFLICT' })
  })
})
