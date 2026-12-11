/**
 * 给「流程模板」页截图：本机起一个假后台（dev/fake-admin.mjs，示例数据），先改出几种状态（自建、已修改、已停用），
 * 再用 playwright-core + 本机 Chrome 拍列表页和编辑页，亮色、暗色、窄屏各一张。
 * 不是后台的依赖：自己装好 playwright-core 和 Chrome（PLAYWRIGHT_CORE 指到 playwright-core 目录，CHROME 指到浏览器可执行文件）。
 *
 *   node dev/templates-shots.mjs --out ./shots
 */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { startFakeAdmin } from './fake-admin.mjs'

const args = process.argv.slice(2)
const out = args[args.indexOf('--out') + 1]
if (!out || !args.includes('--out')) {
  console.error('用法：node templates-shots.mjs --out <目录>')
  process.exit(2)
}

const fake = await startFakeAdmin({ token: 'shots-token' })
const call = (method, path, body) => fetch(`${fake.url}/admin/v1/${path}`, { method, headers: { authorization: `Bearer ${fake.token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(r => r.json())
const step = (id, title, role, artifact, required, gate, extra = {}) => ({ id, title, role, artifact, required, gate, ...extra })

// 示例状态：一个自建的（带说明）、一个内置里改过的、一个停用的
await call('PUT', 'task-templates/security-review', {
  name: '安全评审流程',
  description: '涉及登录、权限、支付的改动走这条：先出方案，安全评审通过再开发。',
  steps: [step('design', '设计方案', 'design', 'plan', true, 'human'), step('sec', '安全评审', 'review', 'doc', true, 'human', { after: ['design'] }), step('dev', '按仓库开发', 'dev', 'mr', true, 'auto', { perRepo: true, after: ['sec'] }), step('verify', '回归验证', 'dev', 'doc', false, 'auto', { after: ['dev'] })],
  baseUpdatedAt: null
})
const list = (await call('GET', 'task-templates')).templates
const bug = list.find(t => t.id === 'bugfix')
await call('PUT', 'task-templates/bugfix', { ...bug, steps: bug.steps.map(s => (s.id === 'analysis' ? { ...s, required: true, title: '定位分析（必做）' } : s)), baseUpdatedAt: null, reason: '定位分析改成必做' })
await call('POST', 'task-templates/research/disable', {})

const core = process.env.PLAYWRIGHT_CORE ? pathToFileURL(join(process.env.PLAYWRIGHT_CORE, 'index.js')).href : 'playwright-core'
const mod = await import(core)
const chromium = mod.chromium ?? mod.default.chromium
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
const base = fake.adminUrl
try {
  await mkdir(out, { recursive: true })
  const sizes = [
    ['light', { width: 1280, height: 900 }, 'light'],
    ['dark', { width: 1280, height: 900 }, 'dark'],
    ['narrow', { width: 390, height: 900 }, 'light']
  ]
  for (const [name, viewport, scheme] of sizes) {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, locale: 'zh-CN', colorScheme: scheme, reducedMotion: 'reduce' })
    const page = await ctx.newPage()
    await page.goto(base)
    await page.fill('input[name="token"]', fake.token)
    await page.click('.login-card button[type="submit"]')
    await page.waitForSelector('.topbar')

    // 列表页
    await page.goto(`${base}#/task-templates`)
    await page.waitForSelector('.tpl-card')
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(out, `templates-list-${name}.png`), fullPage: true })
    console.log('已存', `templates-list-${name}.png`)

    // 编辑页：改一改（换名称、加一步、故意留一处不合法），让保存栏和红字都出来
    await page.goto(`${base}#/task-templates/security-review`)
    await page.waitForSelector('.tpl-step')
    await page.fill('#tpl-name', '安全评审流程（加强版）')
    await page.click('button:has-text("＋ 加一步")')
    await page.waitForTimeout(100)
    await page.screenshot({ path: join(out, `templates-edit-error-${name}.png`), fullPage: true })
    console.log('已存', `templates-edit-error-${name}.png`)
    await page.fill('.tpl-step:last-child [data-field="title"]', '上线后观察')
    await page.fill('.save-bar input[name="reason"]', '补一步上线观察')
    await page.waitForTimeout(150)
    await page.screenshot({ path: join(out, `templates-edit-${name}.png`), fullPage: true })
    console.log('已存', `templates-edit-${name}.png`)

    // 保存前的确认框
    await page.click('.save-bar [data-act="save"]')
    await page.waitForSelector('.dialog .change-list')
    await page.waitForTimeout(150)
    await page.screenshot({ path: join(out, `templates-confirm-${name}.png`) })
    console.log('已存', `templates-confirm-${name}.png`)
    await ctx.close()
    // 下一轮从头来：撤销刚才的修改（假接口还没保存，不用管）
  }
} finally {
  await browser.close()
  await fake.close()
}
