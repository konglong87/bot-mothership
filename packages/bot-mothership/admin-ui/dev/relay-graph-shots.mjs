/**
 * 给「接力实况」截图：连上一个跑着的后台（假接口 `node dev/fake-admin.mjs --relay`，或本机真母舰），登录，把「接力实况」页和工作项详情顶部的大图存成 PNG。
 * 不是后台的依赖：需要自己装好 playwright-core 和一个 Chromium / Chrome（PLAYWRIGHT_CORE 指到 playwright-core 的目录，CHROME 指到浏览器可执行文件；都不给就用系统里的 playwright-core 和 macOS 的 Google Chrome）。
 *
 *   ADMIN_TOKEN=… node dev/relay-graph-shots.mjs --base http://127.0.0.1:18701/admin/ --out ./shots \
 *     --live live.png --detail REQ-0030=detail-forward.png --detail REQ-0031=detail-bounce.png [--width 1280] [--height 1500] [--wait-ms 800]
 *
 * 令牌只从环境变量读，不打印。--detail 可以给多次；--live 不给就不截实况页。
 */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const args = process.argv.slice(2)
const one = name => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const many = name => args.flatMap((a, i) => (a === `--${name}` ? [args[i + 1]] : []))

const base = one('base')
const token = process.env.ADMIN_TOKEN
const out = one('out')
if (!base || !token || !out) {
  console.error('用法：ADMIN_TOKEN=… node relay-graph-shots.mjs --base <后台地址，如 http://127.0.0.1:18701/admin/> --out <目录> [--live 文件名] [--detail 工作项=文件名 …] [--width 1280] [--height 1500] [--wait-ms 800]')
  process.exit(2)
}
const width = Number(one('width') ?? 1280)
const height = Number(one('height') ?? 1500) // 详情弹窗很长（时间线），视口矮了会被截掉
const waitMs = Number(one('wait-ms') ?? 800)

const core = process.env.PLAYWRIGHT_CORE ? pathToFileURL(join(process.env.PLAYWRIGHT_CORE, 'index.js')).href : 'playwright-core'
const mod = await import(core)
const chromium = mod.chromium ?? mod.default.chromium // playwright-core 是 CommonJS，具名导出有时在 default 里
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
try {
  await mkdir(out, { recursive: true })
  const page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, locale: 'zh-CN', reducedMotion: 'reduce' })).newPage()
  await page.goto(base)
  await page.fill('input[name="token"]', token)
  await page.click('.login-card button[type="submit"]')
  await page.waitForSelector('.topbar')

  const live = one('live')
  if (live) {
    await page.goto(`${base}#/relay-live`)
    await page.waitForSelector('.rl-row')
    await page.waitForTimeout(waitMs)
    await page.screenshot({ path: join(out, live), fullPage: true })
    console.log('已存', join(out, live))
  }
  for (const spec of many('detail')) {
    const [workItem, file] = spec.split('=')
    await page.goto(`${base}#/relay-live`)
    await page.waitForSelector(`.rl-row[data-work-item="${workItem}"]`)
    await page.click(`.rl-row[data-work-item="${workItem}"]`)
    await page.waitForSelector('.dialog .rg-block')
    await page.waitForTimeout(waitMs)
    await page.locator('.dialog').screenshot({ path: join(out, file) })
    console.log('已存', join(out, file))
    await page.keyboard.press('Escape')
  }
} finally {
  await browser.close()
}
