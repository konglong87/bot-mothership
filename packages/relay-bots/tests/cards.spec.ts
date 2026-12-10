import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, readFileSync, statSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_PROTECTED_BRANCHES } from '../src/adapters/githost.ts'
import { checkCard, runCardChecks } from '../src/card-checks.ts'
import { exportCards } from '../src/card-export.ts'
import { CardSource, applyCards, dynamicHandler, insideGitWorkTree } from '../src/cards.ts'
import type { CardEntry, CardSnapshot } from '../src/cards.ts'
import { runCli } from '../src/cli.ts'
import { ConfigSchema, loadConfig } from '../src/config.ts'
import type { RelayConfig } from '../src/config.ts'
import type { HandoffContext, RoleHandler } from '../src/framework.ts'
import { looksLikeProd as roleLooksLikeProd } from '../src/roles/deploy.ts'
import { PROTECTED_BRANCHES, looksLikeProd } from '../src/vendor/delivery-card.ts'
import { ORG, REPO, TOKEN as YX_TOKEN, startFakeYunxiao } from './fake-yunxiao.ts'
import type { FakeYunxiao } from './fake-yunxiao.ts'
import { TOKEN, collectLog, mrArtifact, setupMothership, tmp } from './helpers.ts'
import { startFakeMothership } from './fake-mothership.ts'
import { buildHandler } from '../src/build.ts'
import { ServiceClient } from '../src/client.ts'
import { createBot } from '../src/framework.ts'

// 例子全部是假数据
const SRC = 'https://codeup.example.com/acme/demo-app.git'
const content = (over: Record<string, unknown> = {}) => ({
  repo: 'acme/demo-app',
  testBranch: 'dev-test',
  env: 'acme-test',
  deploy: { kind: 'flow', pipelineId: '123456', sourceUrl: SRC },
  verify: { url: 'https://test.example.com/version' },
  test: { baseUrl: 'https://test.example.com' },
  ...over
})
const entry = (over: Record<string, unknown> = {}, rev = 1, extra: Partial<CardEntry> = {}): CardEntry => ({ repo: (over.repo as string) ?? 'acme/demo-app', rev, content: content(over) as CardEntry['content'], ...extra })
const snap = (...cards: CardEntry[]): CardSnapshot => ({ etag: '"e1"', cards })
const cfg = (body: Record<string, unknown>): RelayConfig => ConfigSchema.parse({ mothership: { url: 'http://127.0.0.1:1' }, ...body })
const codeup = { organizationId: 'org-x', tokenFile: '/dev/null' }

describe('两个包共用的卡定义一致', () => {
  it('relay-bots 的 vendor/delivery-card.ts 和母舰的母本逐字相同', () => {
    const here = readFileSync(new URL('../src/vendor/delivery-card.ts', import.meta.url), 'utf8')
    const master = readFileSync(new URL('../../bot-mothership/src/delivery-card.ts', import.meta.url), 'utf8')
    expect(here).toBe(master)
  })
  it('正式分支清单、looksLikeProd 和合并 / 部署 bot 自己用的一样', () => {
    expect([...PROTECTED_BRANCHES]).toEqual(DEFAULT_PROTECTED_BRANCHES)
    for (const n of ['prod', 'production', 'prod-1', 'a-prod', 'a.production.b', 'live', 'online-x', 'release', 'main', 'master', 'test', 'acme-test', 'product', 'producer', 'staging', 'pre']) expect(looksLikeProd(n)).toBe(roleLooksLikeProd(n))
  })
})

describe('合成生效配置：卡和主机 JSON 谁说了算（方案 §5.3）', () => {
  const mergeCfg = (extra: Record<string, unknown> = {}) => cfg({ role: 'merge', merge: { codeup, repos: { 'acme/demo-app': { testBranch: 'old-test' } }, ...extra } })
  const deployCfg = (extra: Record<string, unknown> = {}, cards: Record<string, unknown> = {}) => cfg({ role: 'deploy', cards, deploy: { codeup, repos: { 'acme/demo-app': { env: 'old-env' } }, envs: { 'old-env': { flow: { pipelineId: '123456' } } }, ...extra } })

  it('有卡用卡（整份替换这个仓库）；没卡的仓库照旧', () => {
    const c = cfg({ role: 'merge', merge: { codeup, repos: { 'acme/demo-app': { testBranch: 'old-test' }, 'acme/shop-web': { testBranch: 'shop-test' } } } })
    const e = applyCards(c, snap(entry({ codeup: { repositoryId: '1001' } })))
    expect(e.config.merge!.repos).toEqual({ 'acme/demo-app': { testBranch: 'dev-test', repositoryId: '1001' }, 'acme/shop-web': { testBranch: 'shop-test' } })
    expect(e.used).toEqual({ 'acme/demo-app': 1 })
    expect(c.merge!.repos['acme/demo-app']!.testBranch).toBe('old-test') // 原配置不被改
  })

  it('pin 的仓库强制用主机 JSON；cards.enabled = false 完全不读卡', () => {
    expect(applyCards(mergeCfg(), snap(entry())).config.merge!.repos['acme/demo-app']!.testBranch).toBe('dev-test')
    expect(applyCards(cfg({ role: 'merge', cards: { pin: ['acme/demo-app'] }, merge: { codeup, repos: { 'acme/demo-app': { testBranch: 'old-test' } } } }), snap(entry())).config.merge!.repos['acme/demo-app']!.testBranch).toBe('old-test')
    expect(applyCards(cfg({ role: 'merge', cards: { enabled: false }, merge: { codeup, repos: { 'acme/demo-app': { testBranch: 'old-test' } } } }), snap(entry())).used).toEqual({})
  })

  it('防线：主机加的正式分支（merge.protectedBranches）卡改不掉 —— 卡被拒，退回主机 JSON', () => {
    const e = applyCards(mergeCfg({ protectedBranches: ['dev-*'] }), snap(entry()))
    expect(e.rejected[0]!.why).toContain('正式分支')
    expect(e.config.merge!.repos['acme/demo-app']!.testBranch).toBe('old-test')
  })

  it('防线：主机禁用清单 denyPipelineIds 里的流水线，有人逐个确认过也不用', () => {
    const e = applyCards(deployCfg({}, { denyPipelineIds: ['123457'] }), snap(entry({ deploy: { kind: 'flow', pipelineId: '123457', sourceUrl: SRC } }, 2, { pipelineAck: { pipelineId: '123457', by: 'bob', at: 'x' } })))
    expect(e.rejected[0]!.why).toContain('禁用清单')
    expect(e.config.deploy!.repos['acme/demo-app']).toEqual({ env: 'old-env' })
  })

  it('默认安全做法（§5.3.1）：新流水线没有人逐个确认 = 不用；确认的编号对不上也不用；主机已知的流水线不用确认', () => {
    const fresh = entry({ deploy: { kind: 'flow', pipelineId: '123457', sourceUrl: SRC } })
    expect(applyCards(deployCfg(), snap(fresh)).rejected[0]!.why).toContain('没有人逐个确认')
    expect(applyCards(deployCfg(), snap({ ...fresh, pipelineAck: { pipelineId: '123458', by: 'bob', at: 'x' } })).rejected).toHaveLength(1)
    const acked = applyCards(deployCfg(), snap({ ...fresh, pipelineAck: { pipelineId: '123457', by: 'bob', at: 'x' } }))
    expect(acked.rejected).toEqual([])
    expect(acked.deployByRepo['acme/demo-app']!.flow).toEqual({ pipelineId: '123457', branches: { [SRC]: 'dev-test' } })
    // Flow 没写 sourceUrl：本机就不用（不切分支会跑流水线的默认分支）
    expect(applyCards(deployCfg(), snap(entry({ deploy: { kind: 'flow', pipelineId: '123456' } }))).rejected[0]!.why).toContain('sourceUrl')
    expect(applyCards(deployCfg(), snap(entry())).rejected).toEqual([]) // 123456 在主机 deploy.json 里
  })

  it('部署：sourceUrl 变成「运行时把它切到测试分支」；核对网址、测试分支按仓库；command 只能用主机登记过的', () => {
    const e = applyCards(deployCfg({ commands: { 'demo-deploy': { command: ['true'] } } }), snap(entry({ deploy: { kind: 'flow', pipelineId: '123456', sourceUrl: 'https://codeup.example.com/acme/demo-app.git' } })))
    expect(e.deployByRepo['acme/demo-app']).toEqual({ flow: { pipelineId: '123456', branches: { 'https://codeup.example.com/acme/demo-app.git': 'dev-test' } }, verify: { url: 'https://test.example.com/version' } })
    expect(e.config.deploy!.repos['acme/demo-app']).toEqual({ env: 'acme-test' })
    expect(e.testBranches).toEqual({ 'acme/demo-app': 'dev-test' })
    expect(applyCards(deployCfg({ commands: { 'demo-deploy': { command: ['true'] } } }), snap(entry({ deploy: { kind: 'command', name: 'demo-deploy' } }))).deployByRepo['acme/demo-app']!.command).toEqual({ command: ['true'] })
    expect(applyCards(deployCfg(), snap(entry({ deploy: { kind: 'command', name: 'nope' } }))).rejected[0]!.why).toContain('没有在本机')
  })

  it('卡上没写 verify = 这个仓库不核对版本（不退回主机同名环境的 verify）', () => {
    const c = deployCfg({ envs: { 'old-env': { flow: { pipelineId: '123456' } }, 'acme-test': { flow: { pipelineId: '123456' }, verify: { url: 'https://host-only.example.com/version' } } } })
    expect(applyCards(c, snap(entry({ verify: undefined }))).deployByRepo['acme/demo-app']!.verify).toBeNull()
  })

  it('纯 git 合并：卡里没有仓库地址，主机 merge.json 里也没有 → 不用这张卡', () => {
    const e = applyCards(cfg({ role: 'merge', merge: { repos: {} } }), snap(entry()))
    expect(e.rejected[0]!.why).toContain('纯 git 合并')
    const ok = applyCards(cfg({ role: 'merge', merge: { repos: { 'acme/demo-app': { url: 'https://codeup.example.com/acme/demo-app.git', testBranch: 'old' } } } }), snap(entry()))
    expect(ok.config.merge!.repos['acme/demo-app']).toEqual({ url: 'https://codeup.example.com/acme/demo-app.git', testBranch: 'dev-test' })
  })

  it('测试：按仓库的地址', () => {
    const e = applyCards(cfg({ role: 'test', test: { cardSpecRoot: '/srv/specs' } }), snap(entry({ test: { baseUrl: 'https://test.example.com', versionPath: '/version' } })))
    expect(e.config.test!.repos['acme/demo-app']).toEqual({ env: 'acme-test', specRoot: '/srv/specs' })
    expect(e.testByRepo['acme/demo-app']).toEqual({ baseUrl: 'https://test.example.com', versionPath: '/version' })
  })
})

describe('拉卡：轮询、快照文件、兜底（方案 §5.1–5.2）', () => {
  let dir: string
  beforeEach(() => {
    dir = tmp('relay-cards-')
  })
  const stub = () => {
    const calls: Array<string | undefined> = []
    let next: () => Promise<any> = async () => ({ status: 'ok', etag: '"e1"', cards: [{ repo: 'acme/demo-app', rev: 1, content: content() }] })
    return { calls, set: (f: () => Promise<any>) => (next = f), client: { getCards: async (etag?: string) => (calls.push(etag), next()) } }
  }

  it('拉到新卡：存快照（0600）；带 ETag 再拉，没变 = same；母舰出错 = 保持上一份；重启从快照恢复', async () => {
    const s = stub()
    const { log, lines } = collectLog()
    const file = join(dir, 'state', 'cards.json')
    const src = new CardSource({ client: s.client, file, log })
    expect(await src.refresh()).toBe('changed')
    expect(src.current().cards.map(c => `${c.repo}@${c.rev}`)).toEqual(['acme/demo-app@1'])
    expect(statSync(file).mode & 0o777).toBe(0o600)
    s.set(async () => ({ status: 'same' }))
    expect(await src.refresh()).toBe('same')
    expect(s.calls).toEqual([undefined, '"e1"'])
    s.set(async () => {
      throw new Error('connect ECONNREFUSED')
    })
    expect(await src.refresh()).toBe('error')
    expect(src.current().cards).toHaveLength(1)
    expect(lines.join('\n')).toContain('cards.error')
    const again = new CardSource({ client: s.client, file, log })
    expect(again.current()).toMatchObject({ etag: '"e1"', cards: [{ repo: 'acme/demo-app', rev: 1 }] })
  })

  it('母舰回 404（旧版本或者正在重启）：这段时间只用主机 JSON（快照文件留着）、不领校验任务；10 分钟后再试，恢复了就接着用卡', async () => {
    const s = stub()
    const clock = { ms: 0 }
    let checks = 0
    let features = ['report', 'delivery-cards']
    const client = { ...s.client, serviceFeatures: async () => features }
    // 404 但母舰说有交付卡接口（正在重启）：当出错处理，继续用快照
    const keep = new CardSource({ client, file: join(dir, 'k.json'), log: collectLog().log })
    await keep.refresh()
    s.set(async () => ({ status: 'unsupported' }))
    expect(await keep.refresh()).toBe('error')
    expect(keep.current().cards).toHaveLength(1)
    // features 也问不到：同样当出错
    const noInfo = new CardSource({ client: { ...s.client, serviceFeatures: async () => { throw new Error('502') } }, file: join(dir, 'n.json'), log: collectLog().log })
    expect(await noInfo.refresh()).toBe('error')
    s.set(async () => ({ status: 'ok', etag: '"e1"', cards: [{ repo: 'acme/demo-app', rev: 1, content: content() }] }))
    features = ['report'] // 真是旧母舰
    s.calls.length = 0
    const src = new CardSource({ client, file: join(dir, 'c.json'), log: collectLog().log, now: () => clock.ms, afterPoll: async () => void checks++ })
    await src.refresh()
    expect(src.current().cards).toHaveLength(1)
    s.set(async () => ({ status: 'unsupported' }))
    expect(await src.refresh()).toBe('unsupported')
    expect(src.current().cards).toEqual([]) // 只用主机 JSON
    expect(existsSync(join(dir, 'c.json'))).toBe(true)
    expect(await src.refresh()).toBe('unsupported')
    expect(s.calls).toHaveLength(2) // 10 分钟内不再问
    await (src as unknown as { tick(): Promise<void> }).tick()
    expect(checks).toBe(0) // 也不领校验任务
    clock.ms += 10 * 60_000 + 1
    s.set(async () => ({ status: 'ok', etag: '"e3"', cards: [{ repo: 'acme/demo-app', rev: 2, content: content() }] }))
    expect(await src.refresh()).toBe('changed')
    expect(src.current().cards.map(c => c.rev)).toEqual([2])
  })

  it('格式不对 / 过不了静态检查的卡丢掉，别的照用', async () => {
    const s = stub()
    s.set(async () => ({ status: 'ok', etag: '"e2"', cards: [{ repo: 'acme/demo-app', rev: 1, content: content({ testBranch: 'main' }) }, { repo: 'acme/shop-web', rev: 3, content: content({ repo: 'acme/shop-web' }) }] }))
    const src = new CardSource({ client: s.client, file: join(dir, 'c.json'), log: collectLog().log })
    await src.refresh()
    expect(src.current().cards.map(c => c.repo)).toEqual(['acme/shop-web'])
  })

  it('防泄漏：快照文件在 git 工作区里就不写（日志记 persist_failed）', async () => {
    mkdirSync(join(dir, 'repo', '.git'), { recursive: true })
    const file = join(dir, 'repo', 'state', 'cards.json')
    const { log, lines } = collectLog()
    const src = new CardSource({ client: stub().client, file, log })
    expect(await src.refresh()).toBe('changed')
    expect(existsSync(file)).toBe(false)
    expect(lines.join('\n')).toContain('cards.persist_failed')
    expect(insideGitWorkTree(join(dir, 'repo', 'state'))).toBe(join(dir, 'repo'))
  })
})

describe('热更新：每个交接开始时取一份 handler', () => {
  it('交接 A 跑到一半卡变了：A 仍用旧的（包括出错后交失败产物），下一个交接用新的', async () => {
    const used: string[] = []
    const mk = (name: string, fail = false): RoleHandler => ({
      role: 'deploy',
      handle: async () => {
        used.push(`${name}:start`)
        await new Promise(r => setTimeout(r, 30))
        if (fail) throw new Error('boom')
        return { type: 'deploy', ref: { repo: 'r', mrId: 'm', sourceSha: 's' }, content: { by: name } }
      },
      failureArtifact: async () => (used.push(`${name}:failure`), undefined)
    })
    let cur = mk('old', true)
    const h = dynamicHandler('deploy', () => cur)
    const ctx = (id: string) => ({ handoff: { id }, client: {}, signal: new AbortController().signal, log: () => {} }) as unknown as HandoffContext
    const a = h.handle(ctx('A'))
    cur = mk('new')
    await expect(a).rejects.toThrow('boom')
    await h.failureArtifact!(ctx('A'), 'boom', 'error')
    expect((await h.handle(ctx('B'))).content).toEqual({ by: 'new' })
    expect(used).toEqual(['old:start', 'old:failure', 'new:start'])
  })
})

describe('只读在线校验（方案 §7）', () => {
  let y: FakeYunxiao
  let dir: string
  let web: { url: string; close: () => Promise<void>; routes: Record<string, { status: number; body: unknown }> }
  beforeEach(async () => {
    y = await startFakeYunxiao()
    dir = tmp('relay-cardcheck-')
    writeFileSync(join(dir, 'cp.token'), `${YX_TOKEN}\n`, { mode: 0o600 })
    const routes: Record<string, { status: number; body: unknown }> = {}
    const server = createServer((req, res) => {
      const r = routes[req.url ?? '/']
      res.statusCode = r?.status ?? 404
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(r?.body ?? {}))
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    web = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, routes, close: () => new Promise<void>(r => server.close(() => r())) }
  })
  afterEach(async () => {
    await y.close()
    await web.close()
  })
  const flow = `/oapi/v1/flow/organizations/${ORG}/pipelines/777`
  const yxCodeup = () => ({ baseUrl: y.url, organizationId: ORG, tokenFile: join(dir, 'cp.token') })
  const deployConfig = (extra: Record<string, unknown> = {}) => cfg({ role: 'deploy', deploy: { codeup: yxCodeup(), repos: {}, envs: {} }, ...extra })
  const pipeline = (name: string, sources: Array<{ repo: string; branch: string }>) =>
    y.override.push(r => (r.method === 'GET' && r.path === flow ? { body: { name } } : r.method === 'GET' && r.path === `${flow}/runs` ? { body: [{ pipelineRunId: 31 }] } : r.method === 'GET' && r.path === `${flow}/runs/31` ? { body: { status: 'SUCCESS', sources: sources.map(s => ({ data: s })) } } : undefined))
  const card = (over: Record<string, unknown> = {}) => content({ repo: REPO, deploy: { kind: 'flow', pipelineId: '777', sourceUrl: SRC }, verify: { url: `${web.url}/version` }, test: { baseUrl: web.url, versionPath: '/version' }, ...over })
  const byId = (items: Array<{ id: string; ok: boolean; level: string; text: string }>) => Object.fromEntries(items.map(i => [i.id, i]))

  it('部署：顺利时 D1/D2/D3/D7 过，D5 是提醒，D8 说是新流水线；全程只发 GET', async () => {
    web.routes['/version'] = { status: 200, body: { sha: 'a'.repeat(40) } }
    pipeline('acme 测试环境', [{ repo: 'https://codeup.example.com/acme/demo-app.git', branch: 'dev-test' }])
    const items = byId(await checkCard(deployConfig(), card(), { dir }))
    expect(items.D1!.ok && items.D2!.ok && items.D3!.ok && items.D7!.ok).toBe(true)
    expect(items.D5).toMatchObject({ level: 'warn', ok: false })
    expect(items.D8).toMatchObject({ level: 'info', ok: false })
    expect(y.requests.every(q => q.method === 'GET')).toBe(true)
  })

  it('防线：流水线名字像正式环境 → D2 挡', async () => {
    pipeline('acme-prod 发布', [{ repo: 'https://codeup.example.com/acme/demo-app.git', branch: 'dev-test' }])
    expect(byId(await checkCard(deployConfig(), card({ verify: undefined }), { dir })).D2).toMatchObject({ ok: false, level: 'block' })
    y.override.length = 0
    pipeline('acme 正式环境', [])
    expect(byId(await checkCard(deployConfig(), card({ verify: undefined }), { dir })).D2!.ok).toBe(false)
  })

  it('防线：主机禁用清单 → D2 挡；主机已知的流水线 → D8 过', async () => {
    pipeline('acme 测试', [{ repo: 'https://codeup.example.com/acme/demo-app.git', branch: 'dev-test' }])
    expect(byId(await checkCard(deployConfig({ cards: { denyPipelineIds: ['777'] } }), card({ verify: undefined }), { dir })).D2).toMatchObject({ ok: false, level: 'block', text: expect.stringContaining('在本机的正式流水线禁用清单里') })
    const known = cfg({ role: 'deploy', deploy: { codeup: yxCodeup(), repos: {}, envs: { 'acme-test': { flow: { pipelineId: '777' } } } } })
    expect(byId(await checkCard(known, card({ verify: undefined }), { dir })).D8!.ok).toBe(true)
  })

  const noSrc = { kind: 'flow', pipelineId: '777' }
  it('防线：代码源默认分支是正式分支、卡上又没写 sourceUrl → D4 挡；没写 sourceUrl 一律挡（最近一次运行的分支不一定是默认分支），并列出代码源；读不到运行记录也挡；sourceUrl 不在代码源里 → D3 挡', async () => {
    pipeline('acme 测试', [{ repo: 'https://codeup.example.com/acme/demo-app.git', branch: 'master' }])
    expect(byId(await checkCard(deployConfig(), card({ verify: undefined, deploy: noSrc }), { dir })).D4).toMatchObject({ ok: false, level: 'block' })
    y.override.length = 0
    pipeline('acme 测试', [{ repo: 'https://codeup.example.com/acme/demo-app.git', branch: 'dev-test' }]) // 最近一次是切过分支的运行：照样要写 sourceUrl
    expect(byId(await checkCard(deployConfig(), card({ verify: undefined, deploy: noSrc }), { dir })).D3).toMatchObject({ ok: false, level: 'block' })
    y.override.length = 0
    y.override.push(r => (r.method === 'GET' && r.path === flow ? { body: { name: 'acme 测试' } } : r.method === 'GET' && r.path === `${flow}/runs` ? { body: [] } : undefined)) // 没有历史运行
    expect(byId(await checkCard(deployConfig(), card({ verify: undefined, deploy: noSrc }), { dir })).D3).toMatchObject({ ok: false, level: 'block' })
    y.override.length = 0
    pipeline('acme 测试', [{ repo: 'https://codeup.example.com/acme/a.git', branch: 'dev-test' }, { repo: 'https://codeup.example.com/acme/b.git', branch: 'dev-test' }])
    const two = byId(await checkCard(deployConfig(), card({ verify: undefined, deploy: noSrc }), { dir })).D3!
    expect(two.ok).toBe(false)
    expect(two.text).toContain('acme/b.git')
    expect(byId(await checkCard(deployConfig(), card({ verify: undefined, deploy: { kind: 'flow', pipelineId: '777', sourceUrl: 'https://codeup.example.com/acme/c.git' } }), { dir })).D3!.ok).toBe(false)
  })

  it('写了 sourceUrl、但读运行记录出错：D3 挡（核对不了，切分支可能悄悄不生效）', async () => {
    y.override.push(r => (r.method === 'GET' && r.path === flow ? { body: { name: 'acme 测试' } } : r.method === 'GET' && r.path === `${flow}/runs` ? { status: 500, body: { errorCode: 'Internal', errorMessage: 'boom' } } : undefined))
    expect(byId(await checkCard(deployConfig(), card({ verify: undefined }), { dir })).D3).toMatchObject({ ok: false, level: 'block', text: expect.stringContaining('读流水线代码源失败') })
  })

  it('令牌无效 → D1 挡并说明；核对版本的网址打不开 / 没有提交号 → D7 挡', async () => {
    writeFileSync(join(dir, 'cp.token'), 'pt-wrong-token-000000\n', { mode: 0o600 })
    web.routes['/version'] = { status: 200, body: { ok: true } }
    const items = byId(await checkCard(deployConfig(), card(), { dir }))
    expect(items.D1!.text).toContain('令牌无效或权限不够')
    expect(items.D7!.ok).toBe(false)
  })

  it('合并：测试分支不在 → M2 挡；在 → M1/M2/M3 过', async () => {
    const mc = cfg({ role: 'merge', merge: { codeup: yxCodeup(), repos: {} } })
    expect(byId(await checkCard(mc, card(), { dir })).M2!.ok).toBe(false)
    y.branches['dev-test'] = 'b'.repeat(40)
    const items = byId(await checkCard(mc, card(), { dir }))
    expect(items.M1!.ok && items.M2!.ok && items.M3!.ok).toBe(true)
  })

  it('测试：地址能开、版本接口有提交号 → T1/T2 过；版本接口 500 → T2 挡', async () => {
    web.routes['/'] = { status: 200, body: {} }
    web.routes['/version'] = { status: 200, body: { commit: 'c'.repeat(40) } }
    const tc = cfg({ role: 'test', test: {} })
    const items = byId(await checkCard(tc, card(), { dir }))
    expect(items.T1!.ok && items.T2!.ok).toBe(true)
    web.routes['/version'] = { status: 500, body: {} }
    expect(byId(await checkCard(tc, card(), { dir })).T2!.ok).toBe(false)
  })

  it('防 SSRF：卡里的域名解析到元数据 / 链路本地 / IPv4 映射地址，不去请求', async () => {
    let fetched = 0
    const f = (async () => (fetched++, new Response('{}'))) as unknown as typeof fetch
    for (const ip of ['169.254.169.254', '100.100.100.200', '::ffff:a9fe:a9fe']) {
      const items = byId(await checkCard(cfg({ role: 'test', test: {} }), card({ test: { baseUrl: 'https://test.example.com' } }), { dir, fetch: f, lookup: async () => [ip] }))
      expect(items.T1).toMatchObject({ ok: false, text: expect.stringContaining('元数据或链路本地') })
    }
    expect(fetched).toBe(0)
  })

  it('runCardChecks：领任务、逐个交结果；校验出错的那张交「本机出错」', async () => {
    const submitted: unknown[] = []
    const client = { cardCheckJobs: async () => [{ repo: 'acme/demo-app', rev: 2, content: content({ test: { baseUrl: web.url } }) }, { repo: 'acme/x', rev: 1, content: { bad: true } }], submitCardChecks: async (b: unknown) => void submitted.push(b) }
    web.routes['/'] = { status: 200, body: {} }
    expect(await runCardChecks(client, cfg({ role: 'test', test: {} }), { dir, log: collectLog().log })).toBe(2)
    expect(submitted).toEqual([{ repo: 'acme/demo-app', rev: 2, role: 'test', items: [expect.objectContaining({ id: 'T1', ok: true })] }, { repo: 'acme/x', rev: 1, role: 'test', items: [expect.objectContaining({ id: 'L1', ok: false })] }])
  })
})

describe('relay-bot card export', () => {
  const host = () => [
    cfg({ role: 'merge', merge: { codeup: { organizationId: 'org-x', tokenFile: '/etc/x/merge.token' }, repos: { 'acme/demo-app': { testBranch: 'dev-test', repositoryId: '1001' } } } }),
    cfg({ role: 'deploy', deploy: { codeup: { organizationId: 'org-x', tokenFile: '/etc/x/deploy.token' }, repos: { 'acme/demo-app': { env: 'acme-test' } }, envs: { 'acme-test': { flow: { pipelineId: '123456', branches: { 'https://codeup.example.com/acme/demo-app.git': 'dev-test' }, timeoutMs: 1_200_000 }, verify: { url: 'https://test.example.com/version', waitMs: 180_000 } } } } }),
    cfg({ role: 'test', test: { repos: { 'acme/demo-app': { env: 'acme-test' } }, envs: { 'acme-test': { baseUrl: 'https://test.example.com' } } } })
  ]

  it('三份配置合成一张卡；没有令牌、接入点、组织 ID；合成的卡能过静态检查', () => {
    const { cards, warnings } = exportCards(host())
    expect(cards).toEqual([{ repo: 'acme/demo-app', testBranch: 'dev-test', env: 'acme-test', codeup: { repositoryId: '1001' }, deploy: { kind: 'flow', pipelineId: '123456', sourceUrl: 'https://codeup.example.com/acme/demo-app.git', timeoutMs: 1_200_000 }, verify: { url: 'https://test.example.com/version', waitMs: 180_000 }, test: { baseUrl: 'https://test.example.com' } }])
    expect(warnings).toEqual([])
    expect(JSON.stringify(cards)).not.toMatch(/token|org-x|organizationId/)
  })

  it('流水线没配 flow.branches：导出的卡没有 sourceUrl，给出提醒', () => {
    const [m, d, t] = host()
    const noBranches = cfg({ role: 'deploy', deploy: { ...d!.deploy!, envs: { 'acme-test': { flow: { pipelineId: '123456' } } } } })
    expect(exportCards([m!, noBranches, t!]).warnings.join('\n')).toContain('没有配 flow.branches')
  })

  it('--out 指到 git 工作区里：拒绝写', async () => {
    const d = tmp('relay-export-')
    mkdirSync(join(d, 'repo', '.git'), { recursive: true })
    const files = ['merge', 'deploy', 'test'].map((r, i) => {
      const f = join(d, `${r}.json`)
      writeFileSync(f, JSON.stringify({ mothership: { url: 'http://127.0.0.1:1' }, ...[{ role: 'merge', merge: { repos: { 'acme/demo-app': { url: 'https://codeup.example.com/acme/demo-app.git', testBranch: 'dev-test' } } } }, { role: 'deploy', deploy: { repos: { 'acme/demo-app': { env: 'acme-test' } }, envs: { 'acme-test': { command: ['true'] } } } }, { role: 'test', test: { repos: { 'acme/demo-app': { env: 'acme-test' } }, envs: { 'acme-test': { baseUrl: 'https://test.example.com' } } } }][i] }))
      return f
    })
    loadConfig(files[0]!)
    const out: string[] = []
    const err: string[] = []
    const code = await runCli(['card', 'export', ...files.flatMap(f => ['--config', f]), '--out', join(d, 'repo', 'cards.json')], { out: s => out.push(s), err: s => err.push(s) })
    expect(code).toBe(1)
    expect(err.join('\n')).toContain('git 工作区')
    expect(existsSync(join(d, 'repo', 'cards.json'))).toBe(false)
    // 不给 --out：打到标准输出；命令部署给出提醒
    expect(await runCli(['card', 'export', ...files.flatMap(f => ['--config', f])], { out: s => out.push(s), err: s => err.push(s) })).toBe(0)
    expect(JSON.parse(out.at(-1)!)[0]).toMatchObject({ deploy: { kind: 'command', name: 'acme-test' } })
    expect(err.join('\n')).toContain('deploy.commands.acme-test')
  })
})

describe('部署 bot 按卡部署（整机，假母舰）', () => {
  const SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
  const MERGED = '9f8e7d6c5b4a9f8e7d6c5b4a9f8e7d6c5b4a9f8e'
  let m: Awaited<ReturnType<typeof startFakeMothership>>
  beforeEach(async () => {
    m = await startFakeMothership()
    setupMothership(m)
  })
  afterEach(() => m.close())

  async function run(targetBranch: string, hostEnvs: Record<string, unknown> = {}) {
    const dir = tmp('relay-carddeploy-')
    const seen = join(dir, 'seen.txt')
    const config = cfg({ role: 'deploy', stateDir: join(dir, 'state'), deploy: { repos: {}, envs: hostEnvs, commands: { 'demo-deploy': { command: [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(seen)}, process.env.RELAY_ENV + '|' + process.env.RELAY_VERSION)`] } } } })
    const eff = applyCards(config, snap(entry({ repo: 'toy', deploy: { kind: 'command', name: 'demo-deploy' }, verify: undefined })))
    expect(eff.rejected).toEqual([])
    mrArtifact(m, { sha: SHA })
    m.putArtifact({ workItem: 'WI-1', type: 'merge', content: { outcome: 'merged', reason: 'ok', mr: 'mr-7', by: 'relay-merge', sourceSha: SHA, targetBranch, mergedSha: MERGED } })
    m.addHandoff({ role: 'deploy', workItem: 'WI-1' })
    const bot = createBot({ client: new ServiceClient({ url: m.url, token: TOKEN }), handler: buildHandler(eff.config, dir, { eff }), log: collectLog().log, tuning: { retryMs: 1 } })
    expect(await bot.tick()).toBe('handled')
    return { out: m.latest('WI-1', 'deploy')!.content as Record<string, unknown>, seen }
  }

  it('主机 deploy.json 里没有这个仓库，只靠卡：用登记过的命令部署到卡上的环境', async () => {
    const { out, seen } = await run('dev-test')
    expect(out).toMatchObject({ verdict: 'ok', env: 'acme-test', version: MERGED })
    expect(readFileSync(seen, 'utf8')).toBe(`acme-test|${MERGED}`)
  })

  it('卡上没写 verify：不核对版本，不退回主机同名环境的 verify（那个地址打不开，用了就会失败）', async () => {
    const { out } = await run('dev-test', { 'acme-test': { command: ['true'], verify: { url: 'http://127.0.0.1:1/version', waitMs: 0 } } })
    expect(out).toMatchObject({ verdict: 'ok' })
  })

  it('合并进的分支和卡上现在的测试分支不一样（卡在合并之后改了）：不部署', async () => {
    const { out, seen } = await run('old-test')
    expect(out).toMatchObject({ verdict: 'failed' })
    expect(String(out.reason)).toContain('交付卡在合并之后改了测试分支')
    expect(existsSync(seen)).toBe(false)
  })
})
