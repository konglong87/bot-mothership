import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, startEnv, waitFor } from './helpers.mjs'

/**
 * 0.4.7：侧栏上线后留下的三个样式问题（窄屏设置页溢出、名录列表太挤、暗色紧急停止横幅对比度低）。
 * jsdom 没有排版，这里读样式表、查 DOM 里的类名来守住。
 */
let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
})
afterEach(async () => {
  window.localStorage.clear()
  await env.close()
})

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../public/style.css'), 'utf8')

/** 取所有 `@media (条件) {` 开头的整块（花括号配平）。 */
function mediaBlocks(cond) {
  const out = []
  let from = 0
  for (;;) {
    const at = css.indexOf(`@media (${cond}) {`, from)
    if (at < 0) return out
    let depth = 0
    let end = css.indexOf('{', at)
    for (let i = end; i < css.length; i++) {
      if (css[i] === '{') depth++
      if (css[i] === '}' && --depth === 0) {
        end = i
        break
      }
    }
    out.push({ at, text: css.slice(at, end + 1) })
    from = end
  }
}
const lum = hex => {
  const [r, g, b] = [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)

describe('侧栏遗留：窄屏设置页、名录列表挤、暗色横幅', () => {
  it('设置页 390px 不横向溢出：新 bot 默认值和会话日志表单的三列写法，窄屏下也被改成两列（排在它们后面才压得过去）', () => {
    const narrow = mediaBlocks('max-width: 760px').filter(b => b.text.includes('.newbot-form .setting-row'))
    expect(narrow).toHaveLength(1)
    expect(narrow[0].text).toContain('.promptlog-form .setting-row')
    expect(narrow[0].text).toMatch(/grid-template-columns:\s*1fr auto/)
    expect(narrow[0].at).toBeGreaterThan(css.indexOf('.promptlog-form .setting-row {'))
    expect(narrow[0].at).toBeGreaterThan(css.indexOf('.newbot-form .setting-row {'))
    // 这两条三列写法各带 160px 的最小列宽，加起来超过 390 的屏宽——这是溢出的来源
    expect(css).toMatch(/\.newbot-form \.setting-row \{\s*grid-template-columns: minmax\(160px/)
  })

  it('名录「列表」视图：bot / 主人 / 操作三列带最小宽度（761px 以上），放不下就在表格外框里横向滚动', async () => {
    window.localStorage.setItem('mothership-admin-bots-view', 'list')
    await env.view('bots')
    await waitFor(() => $('table.data'))
    const ths = $$('table.data thead th')
    expect(ths.find(th => th.textContent === 'bot').classList.contains('col-bot')).toBe(true)
    expect(ths.find(th => th.textContent === '主人 / 角色').classList.contains('col-owner')).toBe(true)
    expect(ths.find(th => th.textContent === '操作').classList.contains('col-actions')).toBe(true)
    expect($('table.data tbody tr td.col-bot')).not.toBeNull()
    const wide = mediaBlocks('min-width: 761px').find(b => b.text.includes('td.col-bot'))
    expect(wide).toBeTruthy()
    expect(wide.text).toMatch(/td\.col-bot\s*\{\s*min-width:\s*2\d\dpx/)
    expect(css).toMatch(/\.table-wrap \{\s*overflow-x: auto/)
  })

  it('暗色下紧急停止横幅：白字压深红底，对比度 ≥ 4.5（AA）；浅色保持原来的 --bad', () => {
    const dark = mediaBlocks('prefers-color-scheme: dark').filter(b => /\.kill-banner \{/.test(b.text))
    expect(dark).toHaveLength(1)
    const bg = /\.kill-banner \{\s*background:\s*(#[0-9a-f]{6})/.exec(dark[0].text)?.[1]
    expect(bg).toBeTruthy()
    expect(contrast('#ffffff', bg)).toBeGreaterThanOrEqual(4.5)
    // 修之前：暗色下 --bad 是 #ff8b82，白字压在上面的对比度
    expect(contrast('#ffffff', '#ff8b82')).toBeLessThan(3)
    expect(/\.kill-banner \{\s*padding[^}]*background: var\(--bad\)/.test(css)).toBe(true)
  })
})
