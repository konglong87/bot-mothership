import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, startEnv } from './helpers.mjs'

/**
 * 侧栏打磨（选中态、文字、背景、圆角、底部）。jsdom 没有排版，这里读样式表：规则写没写、颜色对比度够不够、
 * 底部信息区的布局声明对不对；真实排版另用浏览器截图看（docs/plans 里的复验截图）。
 */
let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
})
afterEach(() => env.close())

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../public/style.css'), 'utf8')

/** 花括号配平地取出 `@media (条件) {` 开头的所有块。 */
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
    out.push(css.slice(at, end + 1))
    from = end
  }
}
const wide = mediaBlocks('min-width: 761px').find(b => b.includes('.sidebar')) ?? ''
const rule = (block, selector) => new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(block)?.[1] ?? ''
const rootTokens = /:root \{([^}]*)\}/.exec(css)?.[1] ?? ''
const darkTokens = /@media \(prefers-color-scheme: dark\) \{\s*:root \{([^}]*)\}/.exec(css)?.[1] ?? ''
const token = (block, name) => new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(block)?.[1]
const lum = hex => {
  const [r, g, b] = [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)

describe('侧栏：配色令牌（浅色、暗色各一套，颜色都是实色，对比度可以量）', () => {
  const NAMES = ['side-bg', 'side-fg', 'side-title', 'side-hover', 'side-active-bg', 'side-active-fg', 'side-border']
  it.each([
    ['浅色', rootTokens],
    ['暗色', darkTokens]
  ])('%s：七个令牌都有', (_n, block) => {
    for (const n of NAMES) expect(token(block, n), `--${n}`).toBeTruthy()
  })

  it.each([
    ['浅色', rootTokens],
    ['暗色', darkTokens]
  ])('%s：条目文字、分组标题、选中文字对比度都 ≥ 4.5', (_n, block) => {
    const bg = token(block, 'side-bg')
    expect(contrast(token(block, 'side-fg'), bg)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(token(block, 'side-title'), bg)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(token(block, 'side-active-fg'), token(block, 'side-active-bg'))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(token(block, 'side-fg'), token(block, 'side-hover'))).toBeGreaterThanOrEqual(4.5)
  })

  it('侧栏底色和内容区底色不是同一个颜色（侧栏有自己的层次）', () => {
    for (const block of [rootTokens, darkTokens]) {
      expect(token(block, 'bg')).toBeTruthy()
      expect(token(block, 'side-bg')).toBeTruthy()
      expect(token(block, 'side-bg')).not.toBe(token(block, 'bg'))
    }
  })
})

describe('侧栏：选中态、文字、圆角', () => {
  it('选中态是整块圆角胶囊：不再用贴边的 border-left；底色和文字来自令牌；左侧小竖条画在胶囊里面（::before）', () => {
    const active = rule(wide, '.sidebar .nav a.active')
    expect(active).toContain('var(--side-active-bg)')
    expect(active).toContain('var(--side-active-fg)')
    expect(active).toMatch(/font-weight:\s*600/)
    expect(active).not.toContain('border-left')
    const bar = rule(wide, '.sidebar .nav a.active::before')
    expect(bar).toMatch(/width:\s*3px/)
    expect(bar).toMatch(/border-radius:\s*2px/)
  })

  it('条目：14px、四角都是 10px 圆角、图标和文字横排（间距 10px）、左右留外边距，不贴边；悬停用令牌色、有过渡且尊重「减少动态效果」', () => {
    const item = rule(wide, '.sidebar .nav a')
    expect(item).toMatch(/font-size:\s*14px/)
    expect(item).toMatch(/border-radius:\s*10px(;|\s*$)/)
    expect(item).not.toMatch(/border-radius:\s*0 10px 10px 0/)
    expect(item).toMatch(/display:\s*flex/)
    expect(item).toMatch(/gap:\s*10px/)
    expect(css).toMatch(/\.nav-icon \{[^}]*order:\s*-1/) // 图标在 DOM 里排最后（名字要是第一个子节点），靠 order 挪到最左
    expect(item).toContain('var(--side-fg)')
    expect(rule(wide, '.sidebar .nav a:hover')).toContain('var(--side-hover)')
    expect(rule(wide, '.sidebar .nav')).toMatch(/padding:\s*12px 8px/)
    const motion = mediaBlocks('min-width: 761px) and (prefers-reduced-motion: no-preference').find(b => b.includes('.sidebar .nav a'))
    expect(motion).toMatch(/transition:[^;]*120ms/)
  })

  it('分组标题：12px 以内、用标题令牌色、上方留白比条目大', () => {
    const title = rule(wide, '.nav-group-title')
    expect(title).toMatch(/font-size:\s*(11|12)px/)
    expect(title).toContain('var(--side-title)')
    expect(title).toMatch(/padding:\s*14px/)
  })

  it('侧栏底色、边框来自令牌；品牌下方的分隔线去掉了', () => {
    const side = rule(wide, '.sidebar')
    expect(side).toContain('var(--side-bg)')
    expect(side).toContain('var(--side-border)')
    expect(rule(wide, '.sidebar .brand')).not.toContain('border-bottom')
  })
})

describe('侧栏：底部遮挡', () => {
  it('导航滚动区上下有渐隐（看得出还能滚），滚动条是常驻的细条', () => {
    const nav = rule(wide, '.sidebar .nav')
    expect(nav).toMatch(/mask-image:\s*linear-gradient/)
    expect(nav).toMatch(/scrollbar-width:\s*thin/)
    expect(nav).toMatch(/padding:\s*12px 8px 24px/) // 上下 padding 盖住渐隐区，第一项和最后一项滚到头时不被渐隐吃掉
  })

  it('高度用 dvh（手机浏览器地址栏伸缩时底部不被盖），前面留一行 vh 当旧浏览器的兜底', () => {
    const side = rule(wide, '.sidebar')
    const heights = [...side.matchAll(/height:\s*calc\((\d+d?vh) - var\(--banner-h, 0px\)\)/g)].map(m => m[1])
    expect(heights).toEqual(['100vh', '100dvh'])
  })

  it('管理员信息区：名字独占一行（不再被「退出」按钮挤掉），下面一行左边「已更新于」、右边「退出」（两列网格）；名字单行省略', () => {
    const who = rule(wide, '.sidebar .who')
    expect(who).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) auto/)
    expect(who).toMatch(/align-items:\s*center/)
    const name = rule(wide, '.sidebar .admin-name')
    expect(name).toMatch(/grid-column:\s*1 \/ -1/)
    expect(rule(wide, '.sidebar .updated')).not.toMatch(/grid-column/)
    expect(name).toContain('text-overflow: ellipsis')
    expect(name).toContain('white-space: nowrap')
  })

  it('名字被省略时悬停能看到全名：admin-name 带 title', () => {
    const el = $('.sidebar .admin-name')
    expect(el.textContent).toContain('管理员：demo-admin')
    expect(el.getAttribute('title')).toBe(el.textContent)
  })

  it('窄屏（≤760px）仍是原来的顶部标签：侧栏令牌只出现在宽屏块里', () => {
    const narrow = mediaBlocks('max-width: 760px').join('\n')
    expect(narrow).not.toContain('--side-')
  })
})

describe('侧栏：选中项在侧栏高度变化后仍然露出来（横幅晚到、窗口变矮）', () => {
  let env2
  const callbacks = []
  const observed = []
  afterEach(async () => {
    await env2?.close()
    delete globalThis.ResizeObserver
    callbacks.length = 0
    observed.length = 0
  })

  it('导航区被监听尺寸；尺寸变了就把选中项重新滚进渐隐区之外（以前只在切页时滚一次）', async () => {
    globalThis.ResizeObserver = class {
      constructor(cb) {
        callbacks.push(cb)
      }
      observe(el) {
        observed.push(el)
      }
      disconnect() {}
      unobserve() {}
    }
    env2 = await startEnv()
    await env2.login()
    const nav = $('.sidebar .nav')
    expect(observed).toContain(nav)
    const active = $('.sidebar .nav a.active')
    // 排版是假的：导航框 100–500，选中项落在 480–520（压在底部渐隐区里、甚至超出）
    const rect = (top, bottom) => ({ top, bottom, left: 0, right: 200, width: 200, height: bottom - top, x: 0, y: top, toJSON() {} })
    nav.getBoundingClientRect = () => rect(100, 500)
    active.getBoundingClientRect = () => rect(480, 520)
    nav.scrollTop = 0
    for (const cb of callbacks) cb([])
    // 选中项底边要落在导航框底边往上 28px 以外（渐隐区 24px + 余量）：480→ 要上移 520-(500-28)=48
    expect(nav.scrollTop).toBe(48)
  })
})
