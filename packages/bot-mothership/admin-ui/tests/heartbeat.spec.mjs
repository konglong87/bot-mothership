import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { $, $$, startEnv, waitFor } from './helpers.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const LAYOUT_KEY = 'mothership-admin-bots-layout'

let env
afterEach(async () => {
  await env?.close()
  env = undefined
})

async function open(layout = 'flat') {
  env = await startEnv({ botsView: null, fake: { seats: true } })
  window.localStorage.setItem(LAYOUT_KEY, layout)
  await env.login()
  await env.view('bots')
}
const seat = id => $(`.seat[data-bot-id="${id}"]`)

describe('座位格：在线心跳点', () => {
  it('在线的座位右上角是一个绿色心跳点（没有字、aria-hidden）；离线没有圆点；停止 / 隔离 / 停用 / 吊销用各自的小图标；文字信息仍在 aria-label 里', async () => {
    await open()
    const live = $$('.seat-mark.live')
    expect(live).toHaveLength(11) // 在线 11 个
    for (const m of live) {
      expect(m.textContent).toBe('')
      expect(m.getAttribute('aria-hidden')).toBe('true')
      expect(m.closest('.seat').dataset.state).toBe('online')
    }
    for (const id of ['wang-req', 'zhou-fe', 'hu-qa']) {
      expect(seat(id).dataset.state).toBe('offline')
      expect($('.seat-mark', seat(id)), id).toBeNull()
      expect(seat(id).getAttribute('aria-label')).toContain('离线')
    }
    const icon = id => $('.seat-mark', seat(id)).textContent
    expect([icon('zheng-be'), icon('ma-be'), icon('he-ui'), icon('old-test')]).toEqual(['■', '⚠', '⊘', '✕'])
    for (const id of ['zheng-be', 'ma-be', 'he-ui', 'old-test']) expect($('.seat-mark.live', seat(id))).toBeNull()
    expect(seat('li-dev').getAttribute('aria-label')).toContain('在线')
    expect(seat('zheng-be').getAttribute('aria-label')).toContain('紧急停止')
    // 每个座位最多一个状态标记；离线的 5 个没有
    for (const s of $$('.seat')) expect($$('.seat-mark', s).length).toBeLessThanOrEqual(1)
    expect($$('.seat-mark')).toHaveLength(21 - 5)
  })

  it('平铺和按职能一样；有待批准的黄点在左上角，不和右上角的状态标记抢位置', async () => {
    for (const layout of ['flat', 'grouped']) {
      await open(layout)
      expect($$('.seat-mark.live')).toHaveLength(11)
      expect($('.seat-dot[data-pending]', seat('li-dev'))).toBeTruthy()
      expect($('.seat-mark.live', seat('li-dev'))).toBeTruthy()
      await env.close()
      env = undefined
    }
  })

  it('图例里在线的标记是实心圆点；状态变化时圆点跟着变（在线 → 停止）', async () => {
    await open()
    expect($('.seat-key[data-state="online"] .seat-swatch').textContent).toBe('●')
    env.fake.state.kill.bots.push({ target: 'chen-fe', reason: '测试', by: 'lilei', at: new Date().toISOString() })
    $('.filter-bar button.btn:not(.primary)').click()
    await waitFor(() => seat('chen-fe')?.dataset.state === 'killed')
    expect($('.seat-mark', seat('chen-fe')).textContent).toBe('■')
    expect($('.seat-mark.live', seat('chen-fe'))).toBeNull()
  })

  it('动画：约 1.5 秒放大缩回，只在「没有要求减少动态效果」时才有；减少动态效果时不动、只常亮', () => {
    const css = readFileSync(join(here, '../public/style.css'), 'utf8')
    const uses = [...css.matchAll(/animation:\s*seat-heartbeat[^;]*;/g)]
    expect(uses).toHaveLength(1)
    expect(uses[0][0]).toContain('1.5s')
    expect(uses[0][0]).toContain('infinite')
    expect(css).toContain('@keyframes seat-heartbeat')
    // 这条动画声明在 @media (prefers-reduced-motion: no-preference) 块里面：从块开头到声明之间，花括号还没配平
    const at = css.indexOf(uses[0][0])
    const open = css.lastIndexOf('@media (prefers-reduced-motion: no-preference)', at)
    expect(open).toBeGreaterThan(-1)
    const between = css.slice(open, at)
    const depth = [...between].reduce((n, c) => n + (c === '{' ? 1 : c === '}' ? -1 : 0), 0)
    expect(depth).toBeGreaterThan(0)
    // 圆点的基础样式（不在 @media 里）没有任何会动的属性
    const base = css.slice(css.indexOf('.seat-mark.live {'), css.indexOf('@keyframes seat-heartbeat'))
    expect(base).not.toMatch(/animation|transition/)
    // 座位自己的悬停动效也只在没有要求减少动态效果时才有
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.seat \{\s*transition/)
  })
})
