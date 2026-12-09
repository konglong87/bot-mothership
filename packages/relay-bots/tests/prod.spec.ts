import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CodeupFlowPipeline } from '../src/adapters/codeup-flow-pipeline.ts'
import { probeVersion, versionFromBody } from '../src/adapters/version-probe.ts'
import { YunxiaoClient } from '../src/adapters/yunxiao-http.ts'
import { screenshotUploader, sniffImage } from '../src/build.ts'
import { ApiError, ServiceClient } from '../src/client.ts'
import { ConfigError, loadConfig } from '../src/config.ts'
import { createBot } from '../src/framework.ts'
import { createHeartbeat } from '../src/heartbeat.ts'
import type { HeartbeatStats } from '../src/heartbeat.ts'
import { deployRole } from '../src/roles/deploy.ts'
import { testRole } from '../src/roles/test.ts'
import { FakeDriver } from './fake-driver.ts'
import { startFakeMothership } from './fake-mothership.ts'
import type { FakeMothership } from './fake-mothership.ts'
import { ORG, TOKEN as YX_TOKEN, startFakeYunxiao } from './fake-yunxiao.ts'
import type { FakeYunxiao } from './fake-yunxiao.ts'
import { TOKEN, collectLog, mrArtifact, setupMothership, tmp } from './helpers.ts'
import { startToySite } from './toy-site.ts'
import type { ToySite } from './toy-site.ts'

const SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
const MERGED = '9f8e7d6c5b4a9f8e7d6c5b4a9f8e7d6c5b4a9f8e'
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-png-body-fake-png-body')])

let m: FakeMothership
let dir: string
beforeEach(async () => {
  m = await startFakeMothership()
  setupMothership(m)
  dir = tmp('relay-prod-')
})
afterEach(() => m.close())

const client = (): ServiceClient => new ServiceClient({ url: m.url, token: TOKEN })
const stats = (o: Partial<HeartbeatStats> = {}): HeartbeatStats => ({ handled: 0, failed: 0, consecutiveFailures: 0, ...o })

describe('心跳（契约 7.8）', () => {
  it('start 立刻报一次：实例、角色、版本、状态、仓库、统计；母舰只收到一份，不带令牌', async () => {
    const { log } = collectLog()
    const hb = createHeartbeat({ client: client(), role: 'merge', instance: 'merge-1', version: '0.7.0', repos: ['grp/app'], log, stats: () => stats({ handled: 3, failed: 1, lastHandoffAt: '2026-12-09T01:00:00.000Z' }) })
    await hb.beat()
    expect(m.heartbeats).toHaveLength(1)
    expect(m.heartbeats[0]).toMatchObject({ instance: 'merge-1', role: 'merge', version: '0.7.0', state: 'ok', repos: ['grp/app'], stats: { handled: 3, failed: 1, lastHandoffAt: '2026-12-09T01:00:00.000Z' } })
    expect(JSON.stringify(m.heartbeats[0])).not.toContain(TOKEN)
    expect(typeof m.heartbeats[0]!.startedAt).toBe('string')
  })

  it('连续 3 次交接失败 → degraded 并写原因；stop 再报一次 draining', async () => {
    const { log } = collectLog()
    let s = stats({ failed: 3, consecutiveFailures: 3 })
    const hb = createHeartbeat({ client: client(), role: 'deploy', instance: 'deploy-1', version: '0.7.0', log, stats: () => s })
    await hb.beat()
    expect(m.heartbeats.at(-1)).toMatchObject({ state: 'degraded', note: '连续 3 次交接失败' })
    s = stats()
    await hb.beat()
    expect(m.heartbeats.at(-1)).toMatchObject({ state: 'ok' })
    hb.start()
    await hb.stop()
    expect(m.heartbeats.at(-1)).toMatchObject({ state: 'draining' })
  })

  it('母舰是旧版（404）：静默，只记一行；不抛、不影响 bot', async () => {
    m.noHeartbeat = true
    const { log, lines } = collectLog()
    const hb = createHeartbeat({ client: client(), role: 'test', instance: 'test-1', version: '0.7.0', log, stats: () => stats() })
    await hb.beat()
    await hb.beat()
    expect(m.heartbeats).toHaveLength(0)
    expect(lines.filter(l => l.includes('heartbeat.unsupported'))).toHaveLength(1)
    await hb.stop() // 旧版母舰不发 draining
    expect(m.heartbeats).toHaveLength(0)
  })

  it('母舰抖动（503）：只在第一次失败和恢复时各记一行，不抛', async () => {
    m.failNext.set('POST /v1/service/heartbeat', 2)
    const { log, lines } = collectLog()
    const hb = createHeartbeat({ client: client(), role: 'merge', instance: 'merge-1', version: '0.7.0', log, stats: () => stats() })
    await hb.beat()
    await hb.beat()
    await hb.beat()
    expect(lines.filter(l => l.includes('heartbeat.failed'))).toHaveLength(1)
    expect(lines.filter(l => l.includes('heartbeat.ok'))).toHaveLength(1)
    expect(m.heartbeats).toHaveLength(1)
  })

  it('框架统计：做完一个交接 handled+1，失败的交接 failed+1 并累计连续失败', async () => {
    const { log } = collectLog()
    const bad = { role: 'deploy', handle: async () => { throw new Error('boom') } }
    const bot = createBot({ client: client(), handler: bad, log, tuning: { retryMs: 1 } })
    m.addHandoff({ role: 'deploy', workItem: 'WI-1' })
    m.addHandoff({ role: 'deploy', workItem: 'WI-2' })
    await bot.tick()
    await bot.tick()
    expect(bot.stats()).toMatchObject({ handled: 2, failed: 2, consecutiveFailures: 2 })
    expect(typeof bot.stats().lastHandoffAt).toBe('string')
  })
})

describe('截图上传（契约 7.9）', () => {
  it('sniffImage 按文件头认类型', () => {
    expect(sniffImage(PNG)?.contentType).toBe('image/png')
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))?.contentType).toBe('image/jpeg')
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeUndefined()
  })

  it('uploader：原始字节 POST，返回 att:<id>；JPEG 写在 .png 名字下也按真实类型声明、改扩展名', async () => {
    const up = screenshotUploader(client())
    const f = join(dir, 'a.png')
    writeFileSync(f, PNG)
    expect(await up({ workItem: 'WI-1', name: 'a.png', file: f })).toBe('att:att_0001')
    const j = join(dir, 'b.png')
    writeFileSync(j, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]))
    expect(await up({ workItem: 'WI-1', name: 'b.png', file: j })).toMatch(/^att:att_/)
    expect(m.attachments).toMatchObject([{ workItem: 'WI-1', name: 'a.png', contentType: 'image/png' }, { workItem: 'WI-1', name: 'b.jpg', contentType: 'image/jpeg' }])
    expect(m.requests.filter(r => r.path.startsWith('/v1/service/attachments')).every(r => r.auth === `Bearer ${TOKEN}`)).toBe(true)
  })

  it('不是图片 / 太大 / 母舰拒绝（令牌没有 test 类型）：抛错', async () => {
    const up = screenshotUploader(client())
    const t = join(dir, 'x.png')
    writeFileSync(t, 'not an image at all')
    await expect(up({ workItem: 'WI-1', name: 'x.png', file: t })).rejects.toThrow('不是 png')
    const big = join(dir, 'big.png')
    writeFileSync(big, Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]))
    await expect(up({ workItem: 'WI-1', name: 'big.png', file: big })).rejects.toThrow('2 MiB')
    m.addToken('mss_no_test_token_000000', 'nope', [], ['merge'])
    const c = new ServiceClient({ url: m.url, token: 'mss_no_test_token_000000' })
    await expect(screenshotUploader(c)({ workItem: 'WI-1', name: 'a.png', file: join(dir, 'x.png') })).rejects.toBeInstanceOf(Error)
    writeFileSync(join(dir, 'ok.png'), PNG)
    await expect(screenshotUploader(c)({ workItem: 'WI-1', name: 'ok.png', file: join(dir, 'ok.png') })).rejects.toMatchObject({ status: 403, code: 'CAP_REQUIRED' })
  })
})

describe('测试 bot 把截图存进母舰', () => {
  let site: ToySite
  beforeEach(async () => {
    site = await startToySite(MERGED)
  })
  afterEach(() => site.close())

  const SPEC = { version: 1, steps: [{ name: '首页', type: 'ui', do: [{ goto: '/' }], expect: [], screenshot: true }, { name: '点保存', type: 'ui', do: [{ click: '#save' }], expect: [{ selector: '#msg', text: 'Saved' }] }] }
  function run(opts: { driver: FakeDriver; uploader?: (a: { workItem: string; name: string; file: string }) => Promise<string>; spec?: unknown }) {
    const root = join(dir, 'repo')
    mkdirSync(join(root, 'relay-tests'), { recursive: true })
    writeFileSync(join(root, 'relay-tests', 'WI-1.json'), JSON.stringify(opts.spec ?? SPEC))
    mrArtifact(m, { sha: SHA })
    m.putArtifact({ workItem: 'WI-1', type: 'deploy', content: { verdict: 'ok', workItem: 'WI-1', repo: 'toy', sha: SHA, env: 'test', version: MERGED, workItems: ['WI-1'] } })
    m.addHandoff({ role: 'test', workItem: 'WI-1' })
    const { log } = collectLog()
    const handler = testRole({ driver: opts.driver, repos: { toy: { env: 'test', specRoot: root } }, envs: { test: { baseUrl: site.url } }, artifactsDir: join(dir, 'shots'), stepTimeoutMs: 2000, ...(opts.uploader ? { uploader: opts.uploader } : {}) })
    return createBot({ client: client(), handler, log, tuning: { retryMs: 1 } }).tick()
  }
  const out = (): Record<string, any> => m.latest('WI-1', 'test')!.content as Record<string, any>

  it('通过：标了 screenshot 的步骤 + 最终页面各一张，产物里是 att:<id>（母舰只收到图片字节）', async () => {
    const d = new FakeDriver()
    d.shot = PNG
    await run({ driver: d, uploader: screenshotUploader(client()) })
    expect(out().verdict).toBe('pass')
    expect(m.attachments).toHaveLength(2)
    expect(out().links).toEqual(m.attachments.map(a => `att:${a.id}`))
    expect(out().steps[0].screenshot).toBe(`att:${m.attachments[0]!.id}`)
    expect(out().steps[1].screenshot).toBe(`att:${m.attachments[1]!.id}`)
    expect(out().steps.every((s: { screenshot?: string }) => s.screenshot === undefined || s.screenshot.startsWith('att:'))).toBe(true)
  })

  it('失败的 ui 步骤也截图上传；整套没通过就没有最终页面那张', async () => {
    const d = new FakeDriver((step, i) => (i === 1 ? { ok: false, detail: '没出现 Saved' } : { ok: true }))
    d.shot = PNG
    await run({ driver: d, uploader: screenshotUploader(client()) })
    expect(out().verdict).toBe('fail')
    expect(m.attachments).toHaveLength(2) // 第 1 步留证 + 第 2 步失败截图
    expect(out().steps[1]).toMatchObject({ ok: false, screenshot: `att:${m.attachments[1]!.id}` })
  })

  it('上传失败：不挂链接、测试结论不变，unverified 写明；不是本机路径', async () => {
    const d = new FakeDriver()
    d.shot = PNG
    await run({ driver: d, uploader: async () => { throw new ApiError(507, 'QUOTA', 'full') } })
    expect(out().verdict).toBe('pass')
    expect(out().links).toEqual([])
    expect(out().unverified).toContain('验收截图没能上传到母舰')
    expect(JSON.stringify(out())).not.toContain('file://')
  })

  it('没有 uploader（本机演练）：仍是 file:// 链接', async () => {
    const d = new FakeDriver()
    d.shot = PNG
    await run({ driver: d })
    expect(out().links.every((l: string) => l.startsWith('file://'))).toBe(true)
  })

  it('只有 api 步骤：不开浏览器，没有截图', async () => {
    const d = new FakeDriver()
    await run({ driver: d, uploader: screenshotUploader(client()), spec: { steps: [{ name: 'home', type: 'api', request: { path: '/' } }] } })
    expect(out().verdict).toBe('pass')
    expect(d.opened).toBe(0)
    expect(m.attachments).toHaveLength(0)
  })
})

describe('版本核对', () => {
  let srv: Server
  let body: unknown = {}
  let status = 200
  let url = ''
  beforeEach(async () => {
    srv = createServer((req, res) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    })
    await new Promise<void>(r => srv.listen(0, '127.0.0.1', r))
    url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/version`
  })
  afterEach(() => new Promise<void>(r => srv.close(() => r())))

  it('versionFromBody 认 sha / commit / version（要是提交号）', () => {
    expect(versionFromBody({ sha: MERGED })).toBe(MERGED)
    expect(versionFromBody({ commit: MERGED })).toBe(MERGED)
    expect(versionFromBody({ version: '1.2.3' })).toBeUndefined()
    expect(versionFromBody('x')).toBeUndefined()
  })

  it('probeVersion：对得上 / 对不上（带环境上的提交）/ 没有提交号 / 连不上', async () => {
    body = { commit: MERGED }
    expect(await probeVersion(url, MERGED)).toEqual({ ok: true, sha: MERGED })
    body = { commit: 'f'.repeat(40) }
    expect(await probeVersion(url, MERGED)).toMatchObject({ ok: false, sha: 'f'.repeat(40) })
    body = { hello: 1 }
    expect(await probeVersion(url, MERGED)).toMatchObject({ ok: false, reason: expect.stringContaining('没有返回提交号') })
    expect(await probeVersion('http://127.0.0.1:1/version', MERGED, { timeoutMs: 500 })).toMatchObject({ ok: false, reason: expect.stringContaining('连不上') })
  })

  describe('部署 bot：流水线成功后核对版本', () => {
    function deploy(verify: { url: string; waitMs?: number; pollMs?: number }) {
      mrArtifact(m, { sha: SHA })
      m.putArtifact({ workItem: 'WI-1', type: 'merge', content: { outcome: 'merged', reason: 'ok', mr: 'mr-7', by: 'relay-merge', sourceSha: SHA, targetBranch: 'test', mergedSha: MERGED } })
      const h = m.addHandoff({ role: 'deploy', workItem: 'WI-1' })
      const { log, lines } = collectLog()
      const handler = deployRole({ pipeline: { run: async () => ({ ok: true as const, pipelineUrl: 'https://flow.invalid/1' }) }, repos: { toy: { env: 'test' } }, lockDir: join(dir, 'locks'), verify: { test: verify } })
      return { h, lines, tick: () => createBot({ client: client(), handler, log, tuning: { retryMs: 1 } }).tick() }
    }
    const dep = (): Record<string, any> => m.latest('WI-1', 'deploy')!.content as Record<string, any>

    it('一开始对不上（服务还在重启），几秒后对上：ok', async () => {
      body = { commit: 'e'.repeat(40) }
      setTimeout(() => (body = { commit: MERGED }), 150)
      const t = deploy({ url, waitMs: 3000, pollMs: 50 })
      await t.tick()
      expect(dep()).toMatchObject({ verdict: 'ok', version: MERGED, pipelineUrl: 'https://flow.invalid/1' })
      expect(t.lines.some(l => l.includes('deploy.verified'))).toBe(true)
    })

    it('一直对不上：failed / infra，原因里有环境上的提交', async () => {
      body = { commit: 'e'.repeat(40) }
      const t = deploy({ url, waitMs: 200, pollMs: 50 })
      await t.tick()
      expect(dep()).toMatchObject({ verdict: 'failed', failureKind: 'infra' })
      expect(dep().reason).toContain('核对版本对不上')
      expect(dep().reason).toContain('eeeeeeeeeeee')
      expect(dep().pipelineUrl).toBe('https://flow.invalid/1')
    })

    it('核对地址连不上也是 failed / infra', async () => {
      const t = deploy({ url: 'http://127.0.0.1:1/version', waitMs: 100, pollMs: 50 })
      await t.tick()
      expect(dep()).toMatchObject({ verdict: 'failed', failureKind: 'infra' })
    })
  })
})

describe('Flow：运行时选分支', () => {
  let y: FakeYunxiao
  beforeEach(async () => {
    y = await startFakeYunxiao()
  })
  afterEach(() => y.close())
  const REPO_URL = 'https://codeup.aliyun.com/org123/demo-app.git'
  const pipe = (extra: object = {}): CodeupFlowPipeline => new CodeupFlowPipeline({ client: new YunxiaoClient({ baseUrl: y.url, token: () => YX_TOKEN }), organizationId: ORG, pipelineId: '777', pollMs: 1, timeoutMs: 5000, ...extra })

  it('runningBranches 写进 params.runningBranchs（key = 仓库地址）；envs 照旧带提交号', async () => {
    y.runState = () => ({ status: 'SUCCESS' })
    const r = await pipe({ runningBranches: { [REPO_URL]: 'test' } }).run({ env: 'test-env', version: MERGED, workItems: ['WI-1'], log: () => {} })
    expect(r.ok).toBe(true)
    const trig = y.requests.find(x => x.method === 'POST')!
    expect(JSON.parse(trig.body.params)).toEqual({ runningBranchs: { [REPO_URL]: 'test' }, envs: { RELAY_VERSION: MERGED, RELAY_ENV: 'test-env', RELAY_WORK_ITEMS: 'WI-1' } })
    expect(trig.path).toBe(`/oapi/v1/flow/organizations/${ORG}/pipelines/777/runs`)
  })

  it('不写 runningBranches：params 里没有这一项（沿用流水线默认分支）', async () => {
    y.runState = () => ({ status: 'SUCCESS' })
    await pipe().run({ env: 'test-env', version: MERGED, workItems: ['WI-1'], log: () => {} })
    expect(Object.keys(JSON.parse(y.requests.find(x => x.method === 'POST')!.body.params))).toEqual(['envs'])
  })
})

describe('配置', () => {
  const base = (extra: object = {}): string => {
    const f = join(dir, `c-${Math.random().toString(36).slice(2)}.json`)
    writeFileSync(f, JSON.stringify({ mothership: { url: 'http://127.0.0.1:18700' }, role: 'deploy', deploy: { codeup: { organizationId: 'o' }, repos: { 'g/r': { env: 'test-env' } }, envs: { 'test-env': { flow: { pipelineId: '1', branches: { 'https://x.invalid/g/r.git': 'test' } } } } }, ...extra }))
    return f
  }
  it('测试分支 OK；heartbeat 默认开，instance 可选', () => {
    const { config } = loadConfig(base())
    expect(config.heartbeat).toBe(true)
    expect(config.instance).toBeUndefined()
    expect(config.deploy!.envs['test-env']!.flow!.branches).toEqual({ 'https://x.invalid/g/r.git': 'test' })
    expect(loadConfig(base({ heartbeat: false, instance: 'deploy-2' })).config).toMatchObject({ heartbeat: false, instance: 'deploy-2' })
  })
  it.each(['main', 'master', 'release/1.0', 'prod', 'hotfix/x'])('flow.branches 里写正式分支 %s：直接拒绝', branch => {
    const f = join(dir, `bad-${branch.replace('/', '_')}.json`)
    writeFileSync(f, JSON.stringify({ mothership: { url: 'http://127.0.0.1:18700' }, role: 'deploy', deploy: { codeup: { organizationId: 'o' }, repos: { 'g/r': { env: 'test-env' } }, envs: { 'test-env': { flow: { pipelineId: '1', branches: { 'https://x.invalid/g/r.git': branch } } } } } }))
    expect(() => loadConfig(f)).toThrow(ConfigError)
    expect(() => loadConfig(f)).toThrow('正式分支')
  })
  it('仓库地址里带用户名密码：拒绝', () => {
    const f = join(dir, 'cred.json')
    writeFileSync(f, JSON.stringify({ mothership: { url: 'http://127.0.0.1:18700' }, role: 'deploy', deploy: { codeup: { organizationId: 'o' }, repos: { 'g/r': { env: 'test-env' } }, envs: { 'test-env': { flow: { pipelineId: '1', branches: { 'https://user:pw@x.invalid/g/r.git': 'test' } } } } } }))
    expect(() => loadConfig(f)).toThrow('用户名密码')
  })
  it('verify 配置：url 必须是合法地址', () => {
    const f = join(dir, 'v.json')
    writeFileSync(f, JSON.stringify({ mothership: { url: 'http://127.0.0.1:18700' }, role: 'deploy', deploy: { repos: { 'g/r': { env: 'test-env' } }, envs: { 'test-env': { command: 'true', verify: { url: 'not a url' } } } } }))
    expect(() => loadConfig(f)).toThrow(ConfigError)
    readFileSync(f)
  })
})

describe('测试 fail 要带证据（契约 7.5-5）', () => {
  let site: ToySite
  beforeEach(async () => {
    site = await startToySite(MERGED)
  })
  afterEach(() => site.close())
  const run = async (spec: unknown, driver = new FakeDriver()) => {
    const root = join(dir, 'repo')
    mkdirSync(join(root, 'relay-tests'), { recursive: true })
    writeFileSync(join(root, 'relay-tests', 'WI-1.json'), JSON.stringify(spec))
    mrArtifact(m, { sha: SHA })
    m.putArtifact({ workItem: 'WI-1', type: 'deploy', content: { verdict: 'ok', workItem: 'WI-1', repo: 'toy', sha: SHA, env: 'test', version: MERGED, workItems: ['WI-1'] } })
    m.addHandoff({ role: 'test', workItem: 'WI-1' })
    const { log } = collectLog()
    const handler = testRole({ driver, repos: { toy: { env: 'test', specRoot: root } }, envs: { test: { baseUrl: site.url } }, artifactsDir: join(dir, 'shots'), stepTimeoutMs: 2000 })
    await createBot({ client: client(), handler, log, tuning: { retryMs: 1 } }).tick()
    return m.latest('WI-1', 'test')!.content as Record<string, any>
  }

  it('接口步骤失败（没有截图）：links 里有证据摘录，失败步骤的 detail 非空', async () => {
    const c = await run({ steps: [{ name: '读数应该被接受', type: 'api', request: { method: 'POST', path: '/api/readings', json: { value: 150 } }, expect: { status: 201 } }] })
    expect(c.verdict).toBe('fail')
    const bad = c.steps.find((s: { ok: boolean }) => !s.ok)
    expect(bad.detail.length).toBeGreaterThan(0)
    expect(bad.screenshot).toBeUndefined()
    expect(c.links).toHaveLength(1)
    expect(c.links[0]).toMatch(/^evidence: 第 1 步「读数应该被接受」/)
  })

  it('ui 步骤失败（有截图）：不额外加摘录', async () => {
    const d = new FakeDriver(() => ({ ok: false, detail: '没出现 Saved' }))
    const c = await run({ steps: [{ name: '点保存', type: 'ui', do: [{ goto: '/' }], expect: [] }] }, d)
    expect(c.verdict).toBe('fail')
    expect(c.steps[0].screenshot).toBeTruthy()
    expect(c.links.every((l: string) => !l.startsWith('evidence:'))).toBe(true)
  })
})
