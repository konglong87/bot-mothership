import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PlaywrightDriver } from '../src/adapters/playwright-driver.ts'
import type { StepWriter } from '../src/adapters/step-writer.ts'
import { newRand, specNames, substitute } from '../src/adapters/test-spec.ts'
import { ServiceClient } from '../src/client.ts'
import { createBot } from '../src/framework.ts'
import { testRole } from '../src/roles/test.ts'
import type { StepDriver } from '../src/adapters/driver.ts'
import { FakeDriver } from './fake-driver.ts'
import { startFakeMothership } from './fake-mothership.ts'
import type { FakeMothership } from './fake-mothership.ts'
import { TOKEN, collectLog, mrArtifact, setupMothership, tmp } from './helpers.ts'
import { startToySite } from './toy-site.ts'
import type { ToySite } from './toy-site.ts'

const SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
const MERGED = '9f8e7d6c5b4a9f8e7d6c5b4a9f8e7d6c5b4a9f8e'
let m: FakeMothership
let site: ToySite
let dir: string
beforeEach(async () => {
  m = await startFakeMothership()
  setupMothership(m)
  site = await startToySite(MERGED)
  dir = tmp('relay-testbot-')
})
afterEach(async () => {
  await m.close()
  await site.close()
})

function deployed(o: { verdict?: string; sha?: string; env?: string } = {}): string {
  return m.putArtifact({ workItem: 'WI-1', type: 'deploy', content: { verdict: o.verdict ?? 'ok', workItem: 'WI-1', repo: 'toy', sha: o.sha ?? SHA, env: o.env ?? 'test', version: MERGED, workItems: ['WI-1'] } }).ref
}
function writeSpec(spec: unknown, name = 'WI-1'): string {
  const root = join(dir, 'repo')
  mkdirSync(join(root, 'relay-tests'), { recursive: true })
  writeFileSync(join(root, 'relay-tests', `${name}.json`), typeof spec === 'string' ? spec : JSON.stringify(spec))
  return root
}

interface BotOpts { specRoot?: string; env?: string; stepWriter?: StepWriter; timeoutMs?: number; baseUrl?: string; versionPath?: string; publicBaseUrl?: string }
function bot(driver: StepDriver, o: BotOpts = {}) {
  const { log, lines } = collectLog()
  const env = o.env ?? 'test'
  const handler = testRole({
    driver,
    repos: { toy: { env, ...(o.specRoot ? { specRoot: o.specRoot } : {}) } },
    envs: { [env]: { baseUrl: o.baseUrl ?? site.url, ...(o.versionPath ? { versionPath: o.versionPath } : {}) } },
    artifactsDir: join(dir, 'shots'),
    stepTimeoutMs: 2000,
    ...(o.publicBaseUrl ? { publicBaseUrl: o.publicBaseUrl } : {}),
    ...(o.stepWriter ? { stepWriter: o.stepWriter } : {})
  })
  return { bot: createBot({ client: new ServiceClient({ url: m.url, token: TOKEN }), handler, log, tuning: { retryMs: 1, timeoutMs: o.timeoutMs ?? 20_000 } }), lines }
}
const out = (): Record<string, any> => m.latest('WI-1', 'test')!.content as Record<string, any>
const prep = (): void => void (mrArtifact(m, { sha: SHA }), deployed())
const go = async (driver: StepDriver, o: BotOpts = {}) => {
  prep()
  const h = m.addHandoff({ role: 'test', workItem: 'WI-1' })
  await bot(driver, o).bot.tick()
  return h
}

const reading = (value: number, status: number, name: string) => ({ name, type: 'api', request: { method: 'POST', path: '/api/readings', json: { value, note: '{{rand}}' } }, expect: { status } })
const SPEC = {
  version: 1,
  expectation: '超出 0..100 的读数被拒绝，正常读数被接受',
  steps: [
    reading(150, 400, '150 被拒绝'),
    reading(97, 201, '97 被接受'),
    { name: '点保存后提示已保存', type: 'ui', do: [{ goto: '/' }, { click: '#save' }], expect: [{ selector: '#msg', text: 'Saved' }] }
  ]
}

describe('规格工具', () => {
  it('工作项带「.」时回退到第一个「.」前的名字；{{rand}} 整份规格用同一个串', () => {
    expect(specNames('TOY-1.a.k3f9')).toEqual(['TOY-1.a.k3f9', 'TOY-1'])
    expect(specNames('TOY-1')).toEqual(['TOY-1'])
    const r = newRand()
    expect(r).toMatch(/^[0-9a-f]{10}$/)
    expect(substitute({ a: ['x-{{rand}}', { b: '{{rand}}{{rand}}' }], n: 3 }, 'Z9')).toEqual({ a: ['x-Z9', { b: 'Z9Z9' }], n: 3 })
  })
})

describe('测试 bot（假浏览器 + 本地小站点）', () => {
  it('顺利：api + ui 步骤全过 → pass，产物字段齐全，只在有 ui 步骤时才开浏览器', async () => {
    const driver = new FakeDriver()
    const h = await go(driver, { specRoot: writeSpec(SPEC) })
    expect(out()).toMatchObject({ verdict: 'pass', env: 'test', version: MERGED, sha: SHA, workItem: 'WI-1', repo: 'toy', verified: ['超出 0..100 的读数被拒绝，正常读数被接受'] })
    expect(out().links).toHaveLength(1) // 整套通过后开过浏览器：一张最终页面截图
    expect(out().links[0]).toMatch(/-final-final\.png$/)
    expect(out().steps.map((s: { name: string; ok: boolean }) => [s.name, s.ok])).toEqual([['150 被拒绝', true], ['97 被接受', true], ['点保存后提示已保存', true]])
    expect(out().suspectUnrelated).toBeUndefined()
    expect(site.readings).toHaveLength(1) // 97 被收，150 被拒
    expect(driver.opened).toBe(1)
    expect(driver.closed).toBe(1)
    expect(h.state).toBe('done')
    expect(m.latest('WI-1', 'test')!.mrRef).toEqual({ repo: 'toy', mrId: 'mr-7', sourceSha: SHA })
  })

  it('{{rand}}：同一次运行里每处都换成同一个串，不同运行不同', async () => {
    const spec = { steps: [reading(1, 201, 'a'), reading(2, 201, 'b')] }
    await go(new FakeDriver(), { specRoot: writeSpec(spec) })
    const [a, b] = site.readings
    expect(a!.note).toMatch(/^[0-9a-f]{10}$/)
    expect(b!.note).toBe(a!.note)
    m.addHandoff({ role: 'test', workItem: 'WI-1' })
    await bot(new FakeDriver(), { specRoot: join(dir, 'repo') }).bot.tick()
    expect(site.readings[2]!.note).not.toBe(a!.note)
  })

  it('只有 api 步骤：不开浏览器', async () => {
    const driver = new FakeDriver()
    await go(driver, { specRoot: writeSpec({ steps: [reading(50, 201, 'ok')] }) })
    expect(out().verdict).toBe('pass')
    expect(driver.opened).toBe(0)
  })

  it('工作项 TOY-1.a.k3f9 用 TOY-1.json；_smoke.json 每次先跑', async () => {
    mrArtifact(m, { workItem: 'TOY-1.a.k3f9', sha: SHA })
    m.putArtifact({ workItem: 'TOY-1.a.k3f9', type: 'deploy', content: { verdict: 'ok', workItem: 'TOY-1.a.k3f9', repo: 'toy', sha: SHA, env: 'test', version: MERGED, workItems: ['TOY-1.a.k3f9'] } })
    m.addHandoff({ role: 'test', workItem: 'TOY-1.a.k3f9' })
    const root = writeSpec({ steps: [reading(150, 400, '150 被拒绝')] }, 'TOY-1')
    writeSpec({ title: 'smoke', steps: [{ name: '健康检查', type: 'api', request: { method: 'GET', path: '/healthz' }, expect: { status: 200 } }] }, '_smoke')
    await bot(new FakeDriver(), { specRoot: root }).bot.tick()
    const c = m.latest('TOY-1.a.k3f9', 'test')!.content as Record<string, any>
    expect(c.verdict).toBe('pass')
    expect(c.steps.map((s: { name: string }) => s.name)).toEqual(['健康检查', '150 被拒绝'])
  })

  it('api 步骤不通过：fail，说明状态码，没有截图，后面的步骤记为未验证', async () => {
    const driver = new FakeDriver()
    const spec = { steps: [reading(150, 201, '150 应该被接受（故意写错）'), { name: '后面的 ui 步骤', type: 'ui', do: [{ goto: '/' }], expect: [] }] }
    await go(driver, { specRoot: writeSpec(spec) })
    const c = out()
    expect(c.verdict).toBe('fail')
    expect(c.steps).toHaveLength(1)
    expect(c.steps[0]).toMatchObject({ ok: false })
    expect(c.steps[0].detail).toContain('HTTP 400')
    expect(c.steps[0].screenshot).toBeUndefined()
    expect(c.links).toHaveLength(1) // 没有截图时，请求和响应摘录当证据（契约 7.5-5）
    expect(c.links[0]).toMatch(/^evidence: 第 \d 步/)
    expect(c.unverified).toContain('未执行：后面的 ui 步骤')
    expect(driver.opened).toBe(0)
  })

  it('bodyContains 和默认状态码（< 400）', async () => {
    const spec = { steps: [{ name: '错误信息对', type: 'api', request: { method: 'POST', path: '/api/readings', json: { value: 150 } }, expect: { status: 400, bodyContains: 'between 0 and 100' } }, { name: '首页默认 < 400', type: 'api', request: { path: '/' } }] }
    await go(new FakeDriver(), { specRoot: writeSpec(spec) })
    expect(out().verdict).toBe('pass')
    m.addHandoff({ role: 'test', workItem: 'WI-1' })
    writeSpec({ steps: [{ name: 'broken', type: 'api', request: { path: '/broken' } }] })
    await bot(new FakeDriver(), { specRoot: join(dir, 'repo') }).bot.tick()
    expect(out().verdict).toBe('fail')
    expect(out().steps[0].detail).toContain('HTTP 500')
  })

  it('ui 步骤不通过：失败那步存截图文件并作为链接，浏览器关掉', async () => {
    const driver = new FakeDriver(() => ({ ok: false, detail: '#msg：期望文字等于「Saved」，实际：「」' }))
    await go(driver, { specRoot: writeSpec(SPEC) })
    const c = out()
    expect(c.verdict).toBe('fail')
    expect(c.summary).toContain('第 3 步')
    expect(c.steps[2]).toMatchObject({ name: '点保存后提示已保存', ok: false })
    const link: string = c.steps[2].screenshot
    expect(link).toMatch(/^file:\/\/.*\.png$/)
    expect(c.links).toEqual([link])
    expect(existsSync(new URL(link))).toBe(true)
    expect(driver.closed).toBe(1)
  })

  it('截图可以用对外地址做链接前缀', async () => {
    await go(new FakeDriver(() => ({ ok: false, detail: 'x' })), { specRoot: writeSpec(SPEC), publicBaseUrl: 'https://shots.example.com/relay/' })
    expect(out().links[0]).toMatch(/^https:\/\/shots\.example\.com\/relay\/WI-1\/a1b2c3d-03-.*\.png$/)
  })

  it('_smoke.json 的步骤失败：fail 且 suspectUnrelated（可能不是本次改动引起的）', async () => {
    const root = writeSpec({ steps: [reading(1, 201, 'item')] })
    writeSpec({ steps: [{ name: '冒烟：坏页面', type: 'api', request: { path: '/broken' } }] }, '_smoke')
    await go(new FakeDriver(), { specRoot: root })
    expect(out()).toMatchObject({ verdict: 'fail', suspectUnrelated: true })
    expect(out().steps).toHaveLength(1)
    expect(out().unverified).toContain('未执行：item')
  })

  it('工作项自己的步骤失败：不标 suspectUnrelated', async () => {
    writeSpec({ steps: [{ name: '冒烟', type: 'api', request: { path: '/healthz' } }] }, '_smoke')
    await go(new FakeDriver(), { specRoot: writeSpec({ steps: [reading(150, 201, 'wrong')] }) })
    expect(out().verdict).toBe('fail')
    expect(out().suspectUnrelated).toBeUndefined()
  })

  it('环境连不上（api）：human，不冤枉开发', async () => {
    const dead = await startToySite()
    const url = dead.url
    await dead.close()
    await go(new FakeDriver(), { specRoot: writeSpec(SPEC), baseUrl: url })
    expect(out().verdict).toBe('human')
    expect(out().summary).toContain('连不上')
    expect(out().unverified.join()).toContain('环境不通')
  })

  it('环境连不上（ui）：human', async () => {
    const driver = new FakeDriver(() => ({ ok: false, detail: 'net::ERR_CONNECTION_REFUSED', unreachable: true }))
    await go(driver, { specRoot: writeSpec({ steps: [{ name: 'ui', type: 'ui', do: [{ goto: '/' }], expect: [] }] }) })
    expect(out().verdict).toBe('human')
  })

  it('没有规格文件：回退到内置通用冒烟（GET / < 400）', async () => {
    await go(new FakeDriver(), { specRoot: join(dir, 'empty-repo') })
    expect(out().verdict).toBe('pass')
    expect(out().summary).toContain('内置通用冒烟')
    expect(out().steps).toHaveLength(1)
  })

  it('StepWriter 扩展点：工作项没有规格文件时才问它', async () => {
    const seen: unknown[] = []
    const writer: StepWriter = { write: async i => (seen.push(i), { steps: [{ name: '模型写的步骤', type: 'api', request: { path: '/healthz' }, expect: { status: 200 } }] }) }
    await go(new FakeDriver(), { stepWriter: writer })
    expect(seen).toEqual([{ workItem: 'WI-1', repo: 'toy', sha: SHA, env: 'test', baseUrl: site.url }])
    expect(out().steps[0].name).toBe('模型写的步骤')

    m.addHandoff({ role: 'test', workItem: 'WI-1' })
    seen.length = 0
    await bot(new FakeDriver(), { specRoot: writeSpec(SPEC), stepWriter: writer }).bot.tick()
    expect(seen).toEqual([]) // 有规格文件就不问
  })

  it('StepWriter 写出的步骤格式不对：human', async () => {
    const writer: StepWriter = { write: async () => ({ steps: [{ action: 'teleport' }] } as never) }
    await go(new FakeDriver(), { stepWriter: writer })
    expect(out().verdict).toBe('human')
    expect(out().summary).toContain('StepWriter')
  })

  it('规格文件坏了（JSON / 格式）：human，说明哪里不对', async () => {
    await go(new FakeDriver(), { specRoot: writeSpec({ steps: [{ name: 'x', type: 'dance' }] }) })
    expect(out().verdict).toBe('human')
    expect(out().summary).toContain('格式不对')
    m.addHandoff({ role: 'test', workItem: 'WI-1' })
    writeSpec('{ not json')
    await bot(new FakeDriver(), { specRoot: join(dir, 'repo') }).bot.tick()
    expect(out().summary).toContain('不是合法 JSON')
  })

  describe('版本核对（env 配了 versionPath）', () => {
    it('环境报告的 sha 就是部署的版本：继续测', async () => {
      await go(new FakeDriver(), { specRoot: writeSpec({ steps: [reading(1, 201, 'a')] }), versionPath: '/version' })
      expect(out().verdict).toBe('pass')
    })
    it('不一样（部署错版本 / 被别人覆盖）：human，一步都不跑', async () => {
      site.sha = 'ffffffffffffffffffffffffffffffffffffffff'
      await go(new FakeDriver(), { specRoot: writeSpec({ steps: [reading(1, 201, 'a')] }), versionPath: '/version' })
      expect(out().verdict).toBe('human')
      expect(out().summary).toContain('不是刚部署的')
      expect(site.readings).toHaveLength(0)
    })
    it('版本接口没有返回 sha：human', async () => {
      await go(new FakeDriver(), { specRoot: writeSpec({ steps: [reading(1, 201, 'a')] }), versionPath: '/broken' })
      expect(out().verdict).toBe('human')
      expect(out().summary).toContain('没有返回')
    })
    it('没配 versionPath 就不核对', async () => {
      site.sha = 'ffffffffffffffffffffffffffffffffffffffff'
      await go(new FakeDriver(), { specRoot: writeSpec({ steps: [reading(1, 201, 'a')] }) })
      expect(out().verdict).toBe('pass')
    })
  })

  it('部署产物针对旧提交：human，不拿旧版本测', async () => {
    mrArtifact(m, { sha: SHA })
    deployed({ sha: 'ffffffffffffffffffffffffffffffffffffffff' })
    m.addHandoff({ role: 'test', workItem: 'WI-1' })
    await bot(new FakeDriver()).bot.tick()
    expect(out().verdict).toBe('human')
    expect(out().summary).toContain('旧提交')
  })

  it('部署失败 / 没有部署产物：human', async () => {
    mrArtifact(m, { sha: SHA })
    m.addHandoff({ role: 'test', workItem: 'WI-1' })
    await bot(new FakeDriver()).bot.tick()
    expect(out().verdict).toBe('human')
    expect(out().summary).toContain('部署产物')

    deployed({ verdict: 'failed' })
    m.addHandoff({ role: 'test', workItem: 'WI-1' })
    await bot(new FakeDriver()).bot.tick()
    expect(out().summary).toContain('没有可测的版本')
  })

  it('环境像正式环境：拒绝', async () => {
    await go(new FakeDriver(), { env: 'prod' })
    expect(out().verdict).toBe('human')
    expect(out().summary).toContain('正式环境')
  })

  it('浏览器起不来（有 ui 步骤时）：human', async () => {
    const driver = new FakeDriver()
    driver.openError = new Error("Executable doesn't exist")
    await go(driver, { specRoot: writeSpec(SPEC) })
    expect(out().verdict).toBe('human')
    expect(out().summary).toContain('浏览器启动失败')
  })

  it('测试超时：交 human 产物，交接 failed，浏览器关掉', async () => {
    const real = new FakeDriver()
    const slow: StepDriver = { open: async () => ({ ...(await real.open()), runUi: () => new Promise(() => {}) }) }
    const h = await go(slow, { specRoot: writeSpec(SPEC), timeoutMs: 400 })
    expect(out().verdict).toBe('human')
    expect(out().summary).toContain('超时')
    expect(h.state).toBe('failed')
    expect(m.latest('WI-1', 'test')!.mrRef).toEqual({ repo: 'toy', mrId: 'mr-7', sourceSha: SHA })
  })
})

// ---- 真浏览器（有本机 Chromium 才跑）----
function findChromium(): string | undefined {
  const fromEnv = process.env.RELAY_TEST_CHROMIUM
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  const cache = join(homedir(), 'Library/Caches/ms-playwright')
  if (!existsSync(cache)) return undefined
  for (const d of readdirSync(cache).filter(x => /^chromium-\d+$/.test(x)).sort().reverse()) {
    const p = join(cache, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')
    if (existsSync(p)) return p
  }
  return undefined
}
const chromium = findChromium()

describe.skipIf(!chromium)('测试 bot（真 Playwright）', () => {
  const real = () => new PlaywrightDriver({ executablePath: chromium! })
  const ui = (name: string, doing: unknown[], expecting: unknown[]) => ({ name, type: 'ui', do: doing, expect: expecting })

  it('text / containsText / count / 自动等待 → pass', async () => {
    const spec = {
      steps: [
        ui('首页标题', [{ goto: '/' }], [{ selector: 'h1', text: 'Stock log' }, { selector: '#list li', count: 2 }, { selector: '#list li', containsText: 'b' }]),
        ui('点保存', [{ click: '#save' }, { wait: 50 }], [{ selector: '#msg', text: 'Saved', timeoutMs: 1500 }])
      ]
    }
    await go(real(), { specRoot: writeSpec(spec) })
    expect(out().verdict).toBe('pass')
    expect(out().steps.every((s: { ok: boolean }) => s.ok)).toBe(true)
  })

  it('页面行为不对 → fail + 真截图（PNG 文件）+ 说明实际看到什么', async () => {
    await go(real(), { specRoot: writeSpec({ steps: [ui('提示应是 Done', [{ goto: '/' }, { click: '#save' }], [{ selector: '#msg', text: 'Done', timeoutMs: 400 }])] }) })
    expect(out().verdict).toBe('fail')
    expect(out().steps[0].detail).toContain('Saved')
    const png = readFileSync(new URL(out().steps[0].screenshot))
    expect(png.subarray(1, 4).toString()).toBe('PNG')
  })

  it('count 不对 / 找不到元素 / 页面 500 → fail', async () => {
    await go(real(), { specRoot: writeSpec({ steps: [ui('数量', [{ goto: '/' }], [{ selector: '#list li', count: 5, timeoutMs: 300 }])] }) })
    expect(out().steps[0].detail).toContain('实际 2 个')
    m.addHandoff({ role: 'test', workItem: 'WI-1' })
    writeSpec({ steps: [ui('不存在', [{ goto: '/' }], [{ selector: '#nope', containsText: 'x', timeoutMs: 300 }])] })
    await bot(real(), { specRoot: join(dir, 'repo') }).bot.tick()
    expect(out().steps[0].detail).toContain('没有匹配的元素')
    m.addHandoff({ role: 'test', workItem: 'WI-1' })
    writeSpec({ steps: [ui('坏页面', [{ goto: '/broken' }], [])] })
    await bot(real(), { specRoot: join(dir, 'repo') }).bot.tick()
    expect(out().verdict).toBe('fail')
    expect(out().steps[0].detail).toContain('HTTP 500')
  })

  it('环境没起来 → human', async () => {
    const dead = await startToySite()
    const url = dead.url
    await dead.close()
    await go(real(), { baseUrl: url, specRoot: writeSpec({ steps: [ui('首页', [{ goto: '/' }], [])] }) })
    expect(out().verdict).toBe('human')
  })
})
