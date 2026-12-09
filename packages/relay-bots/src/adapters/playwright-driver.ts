import { writeFile } from 'node:fs/promises'
import type { Browser, Locator, Page } from 'playwright-core'
import { looksUnreachable, resolveUrl } from './api-step.ts'
import type { BrowserSession, StepDriver, StepOutcome } from './driver.ts'
import type { UiExpect, UiStep } from './test-spec.ts'
import { oneLine } from '../types.ts'

const SHOT_MAX = 1_900_000

export interface PlaywrightDriverOptions {
  headless?: boolean
  /** 本机已有的 Chromium / Chrome 可执行文件；不填就用 Playwright 自己装的那个。 */
  executablePath?: string
  /** 加 --no-sandbox：只在内核不允许 Chromium 的命名空间沙箱时用（服务器上 systemd 单元自己已经收紧了权限）。 */
  noSandbox?: boolean
}

/** 第一期的浏览器驱动：Playwright（playwright-core）+ Chromium。 */
export class PlaywrightDriver implements StepDriver {
  private readonly o: PlaywrightDriverOptions

  constructor(o: PlaywrightDriverOptions = {}) {
    this.o = o
  }

  async open(): Promise<BrowserSession> {
    const { chromium } = await import('playwright-core')
    const browser: Browser = await chromium.launch({ headless: this.o.headless ?? true, ...(this.o.noSandbox ? { chromiumSandbox: false, args: ['--no-sandbox'] } : {}), ...(this.o.executablePath ? { executablePath: this.o.executablePath } : {}) })
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN' })
    const page = await context.newPage()
    return {
      runUi: (step, baseUrl, timeoutMs) => runUi(page, step, baseUrl, timeoutMs),
      screenshot: async path => {
        // 母舰单张图片 ≤ 2 MiB（契约 7.9）：先整页 PNG，太大就换整页 JPEG，再大就只截可见区域的 JPEG。文件头决定真实类型，上传时按它声明。
        let buf = await page.screenshot({ fullPage: true })
        if (buf.length > SHOT_MAX) buf = await page.screenshot({ fullPage: true, type: 'jpeg', quality: 70 })
        if (buf.length > SHOT_MAX) buf = await page.screenshot({ type: 'jpeg', quality: 50 })
        await writeFile(path, buf)
      },
      close: async () => {
        await browser.close().catch(() => {})
      }
    }
  }
}

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

async function texts(loc: Locator): Promise<string[]> {
  return (await loc.allTextContents()).map(t => t.trim())
}

/** 等一条 expect 成立（每 100 毫秒看一次，最多 timeoutMs）；返回 undefined = 成立，否则返回最后一次看到的情况。 */
async function waitExpect(page: Page, e: UiExpect, defaultTimeoutMs: number): Promise<string | undefined> {
  const deadline = Date.now() + (e.timeoutMs ?? defaultTimeoutMs)
  const loc = page.locator(e.selector)
  for (;;) {
    const n = await loc.count()
    const ts = n > 0 ? await texts(loc) : []
    let seen: string | undefined
    if (e.count !== undefined && n !== e.count) seen = `期望 ${e.count} 个，实际 ${n} 个`
    else if (e.text !== undefined && !ts.includes(e.text.trim())) seen = `期望文字等于「${oneLine(e.text, 80)}」，实际：${n === 0 ? '没有匹配的元素' : ts.map(t => `「${oneLine(t, 60)}」`).slice(0, 5).join('、')}`
    else if (e.containsText !== undefined && !ts.some(t => t.includes(e.containsText!))) seen = `期望文字包含「${oneLine(e.containsText, 80)}」，实际：${n === 0 ? '没有匹配的元素' : ts.map(t => `「${oneLine(t, 60)}」`).slice(0, 5).join('、')}`
    else if (e.count === undefined && e.text === undefined && e.containsText === undefined && n === 0) seen = '没有匹配的元素'
    if (!seen) return undefined
    if (Date.now() >= deadline) return `${e.selector}：${seen}`
    await sleep(100)
  }
}

async function runUi(page: Page, step: UiStep, baseUrl: string, defaultTimeoutMs: number): Promise<StepOutcome> {
  try {
    for (const a of step.do) {
      if ('goto' in a) {
        const res = await page.goto(resolveUrl(baseUrl, a.goto), { waitUntil: 'load', timeout: Math.max(defaultTimeoutMs, 5000) })
        if (res && res.status() >= 400) return { ok: false, detail: `打开 ${oneLine(a.goto, 80)} 返回 HTTP ${res.status()}` }
      } else if ('fill' in a) await page.locator(a.fill.selector).first().fill(a.fill.text, { timeout: defaultTimeoutMs })
      else if ('click' in a) await page.locator(a.click).first().click({ timeout: defaultTimeoutMs })
      else await sleep(a.wait)
    }
    for (const e of step.expect) {
      const bad = await waitExpect(page, e, defaultTimeoutMs)
      if (bad) return { ok: false, detail: bad }
    }
    return { ok: true }
  } catch (error) {
    const msg = (error as Error).message
    return { ok: false, detail: oneLine(msg.split('\n')[0] ?? msg, 240), ...(looksUnreachable(error) || /net::ERR_(CONNECTION_REFUSED|CONNECTION_RESET|CONNECTION_TIMED_OUT|NAME_NOT_RESOLVED|ADDRESS_UNREACHABLE|INTERNET_DISCONNECTED|CONNECTION_CLOSED|EMPTY_RESPONSE|TIMED_OUT)/.test(msg) ? { unreachable: true } : {}) }
  }
}
