import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { fmtDur } from '../public/js/relay-graph.js'
import { NAV_GROUPS, views } from '../public/js/views/index.js'
import { $, $$, byText, dialog, startEnv, waitFor } from './helpers.mjs'

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public')
let env
afterEach(async () => {
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  while (dialog()) byText('button', '关闭', dialog())?.click() // 弹窗开着没关的话，模块里的「弹窗开着」计数会带到下一个测试
  await env?.close()
  env = undefined
})

const visible = () => Object.defineProperty(document, 'hidden', { value: false, configurable: true }) // jsdom 默认当页面看不见
const open = async (id, { app, fake = { relay: true } } = {}) => {
  visible()
  env = await startEnv({ fake, ...(app ? { app } : {}) })
  await env.login()
  await env.view(id)
}
const row = id => $(`.rl-row[data-work-item="${id}"]`)
const node = (root, id) => $(`.rg-node[data-node="${id}"]`, root)
const states = root => $$('.rg-node', root).map(n => n.dataset.state)
const edges = root => $$('.rg-edge', root).map(e => e.dataset.state)
const graphOf = wi => env.fake.state.relayGraphs.find(g => g.workItem === wi)
const live = () => env.fake.requests.filter(r => r.path.startsWith('/admin/v1/relay/live'))
const sleep = ms => new Promise(r => setTimeout(r, ms))
const openRow = async wi => {
  row(wi).click()
  await waitFor(() => dialog() && $('.rg-block', dialog()))
  return dialog()
}

describe('导航：接力实况', () => {
  it('在「协作」组里，紧挨着「接力设置」前面；这一页自己 3 秒刷新，不跟外壳的 12 秒走', async () => {
    await open('overview')
    const group = NAV_GROUPS.find(g => g.title === '协作').ids
    expect(group.indexOf('relay-live')).toBe(group.indexOf('relay') - 1)
    const labels = $$('nav.nav a').map(a => a.firstChild.textContent)
    expect(labels.indexOf('接力实况')).toBe(labels.indexOf('接力设置') - 1)
    expect(views.find(v => v.id === 'relay-live')).toMatchObject({ title: '接力实况', autoRefresh: false })
    expect(views.find(v => v.id === 'board').autoRefresh).toBe(true) // 其他页面还是外壳的 12 秒
  })

  it('刷新间隔：默认外壳 12 秒、实况 3 秒；pollMs 是 0（测试 / 不刷新）时实况也不刷；可以单独设', async () => {
    await open('overview', { app: { pollMs: 12000 } })
    expect(env.app.ctx.livePollMs).toBe(3000)
    await env.close()
    await open('overview')
    expect(env.app.ctx.livePollMs).toBe(0)
    await env.close()
    await open('overview', { app: { livePollMs: 250 } })
    expect(env.app.ctx.livePollMs).toBe(250)
  })
})

describe('接力实况页：顶上一条和一行一条的泳道', () => {
  it('顶部：谁占着环境、排队的、等你确认的关卡、转人、今天的打回、在跑的', async () => {
    await open('relay-live')
    const strip = $('.rl-strip')
    expect($('.rl-env[data-env="test"]', strip).textContent).toContain('REQ-0031 占着（测试）')
    expect($('.rl-env-queue', strip).textContent).toBe('排队 1：REQ-0033')
    const count = k => $(`[data-count="${k}"] b`, strip).textContent
    expect([count('gates'), count('human'), count('active')]).toEqual(['1', '1', '4'])
    const apiSays = (await (await fetch(`${env.fake.url}/admin/v1/relay/live`, { headers: { authorization: `Bearer ${env.fake.token}` } })).json()).summary.bouncesToday
    expect(count('bounces')).toBe(String(apiSays))
    expect($('[data-count="gates"]', strip).getAttribute('href')).toBe('#/gates')
  })

  it('每个接力工作项一行：在跑的在前、完成的另起一组；一行里 8 个点（圆点 + 菱形关卡）和 7 段线', async () => {
    await open('relay-live')
    expect($$('.rl-row').map(r => r.dataset.workItem).sort()).toEqual(['REQ-0030', 'REQ-0031', 'REQ-0032', 'REQ-0033', 'REQ-0034'])
    const titles = $$('.rl-group-title').map(t => t.textContent)
    expect(titles).toEqual(['在跑（4）', '最近 24 小时验收的（1）'])
    expect($$('.rl-group')[1].contains(row('REQ-0032'))).toBe(true)
    const r = row('REQ-0030')
    expect($$('.rg-node', r).map(n => n.dataset.node)).toEqual(['dev', 'review', 'merge_gate', 'merge', 'deploy_gate', 'deploy', 'test', 'done'])
    expect($$('.rg-node.gate polygon.rg-shape', r)).toHaveLength(2) // 关卡是菱形
    expect($$('.rg-node.step circle.rg-shape', r).length).toBe(5)
    expect($$('.rg-edge', r)).toHaveLength(7)
    expect(r.dataset.state).toBe('waiting_human')
  })

  it('颜色：顺向走到关卡 = 绿绿黄 + 灰；线 = 绿实线、一段流动的虚线、灰虚线', async () => {
    await open('relay-live')
    const r = row('REQ-0030')
    expect(states(r)).toEqual(['passed', 'passed', 'waiting_human', 'not_reached', 'not_reached', 'not_reached', 'not_reached', 'not_reached'])
    expect(edges(r)).toEqual(['done', 'active', 'pending', 'pending', 'pending', 'pending', 'pending']) // 开发→审核走过了；审核→合并关卡是停着等人的那一段
    expect($('.rg-halo', node(r, 'merge_gate'))).toBeTruthy() // 等人的点有一圈呼吸
    expect($('.rg-halo', node(r, 'dev'))).toBeNull()
    // 全绿：已验收
    const done = row('REQ-0032')
    expect(new Set(states(done))).toEqual(new Set(['passed']))
    expect(new Set(edges(done))).toEqual(new Set(['done']))
    expect($$('.rg-bounce', done)).toHaveLength(0)
  })

  it('打回再顺向（REQ-0031）：一条红色弧线从「测试」回到「开发」，写「1/3」；测试在进行（蓝）；整行没有灰掉', async () => {
    await open('relay-live')
    const r = row('REQ-0031')
    expect(states(r).at(-2)).toBe('in_progress')
    expect($('.rg-halo', node(r, 'test'))).toBeTruthy()
    const arcs = $$('.rg-bounce', r)
    expect(arcs).toHaveLength(1)
    expect(arcs[0].dataset).toMatchObject({ from: 'test', round: '1', human: 'false' })
    expect(arcs[0].classList.contains('bad')).toBe(true)
    expect($('.rg-bounce-label', arcs[0]).textContent).toBe('1/3')
    expect($('path.rg-bounce-line', arcs[0]).getAttribute('marker-end')).toMatch(/^url\(#rg-arrow-bad-\d+\)$/)
    expect($('.rg-old', r)).toBeNull()
    expect($('.bc-rework', r).textContent).toBe('第 2 / 3 轮')
  })

  it('三轮转人（REQ-0034）：测试红、开发黄写「转人」；三条弧线，第三条是黄色「转人」', async () => {
    await open('relay-live')
    const r = row('REQ-0034')
    expect(node(r, 'test').dataset.state).toBe('failed')
    expect(node(r, 'dev').dataset.state).toBe('waiting_human')
    expect($('.rg-sub', node(r, 'dev')) ?? null).toBeNull() // 泳道里的小图不写小字，大图里才写
    const arcs = $$('.rg-bounce', r)
    expect(arcs.map(a => a.dataset.round)).toEqual(['1', '2', '3'])
    expect(arcs.map(a => a.classList.contains('warn'))).toEqual([false, false, true])
    expect(arcs[2].dataset.human).toBe('true')
  })

  it('排队（REQ-0033）：部署点是紫色「排队」，通向它的那段在动', async () => {
    await open('relay-live')
    const r = row('REQ-0033')
    expect(node(r, 'deploy').dataset.state).toBe('queued')
    expect(edges(r)[4]).toBe('active')
    expect(r.dataset.state).toBe('queued')
  })

  it('没有接力工作项：空状态，顶上仍列出环境', async () => {
    await open('relay-live', { fake: {} })
    expect($('.empty').textContent).toContain('现在没有在跑的接力')
    expect($$('.rl-row')).toHaveLength(0)
  })
})

describe('工作项详情顶部的大图', () => {
  it('点一行打开详情：顶部是实况图（第 2 / 3 轮），弧线上写「第 1 / 3 轮 · 原因」，更早的一次整条灰，下面仍有时间线', async () => {
    await open('relay-live')
    const dlg = await openRow('REQ-0031')
    const block = $('.rg-block', dlg)
    expect(dlg.querySelector('.board-detail').firstElementChild).toBe(block) // 图在最上面
    expect($('.rg-round', block).textContent).toBe('第 2 / 3 轮')
    expect($('.rg-state', block).textContent).toBe('进行中')
    expect(block.textContent).toContain('环境 test：这个工作项占着')
    expect($('.rg-bounce-label', block).textContent).toBe('第 1 / 3 轮 · 登录页扫码按钮点了没反应')
    // 点下面的小字：用时（流转的线、点、小字都画了）
    expect($$('.rg-sub', node(block, 'review').parentElement).length).toBeGreaterThan(0)
    expect($('.rg-sub', node(block, 'deploy')).textContent).toBe('11m')
    expect($('.rg-sub', node(block, 'deploy_gate')).textContent).toBe('自动')
    expect($('.rg-sub', node(block, 'merge_gate')).textContent).toBe('已确认')
    expect($('.rg-sub', node(block, 'test')).textContent).toBe('7m')
    // 更早的一次：灰
    const earlier = $('.rg-earlier', block)
    expect(earlier.textContent).toContain('更早的 1 次尝试')
    expect($('.rg-old', earlier)).toBeTruthy()
    expect(states(earlier).at(-2)).toBe('failed')
    // 原来的内容还在
    expect(dlg.textContent).toContain('时间线')
    expect($$('dt', dlg).map(d => d.textContent)).toEqual(expect.arrayContaining(['阶段', '状态', '承办', '接力']))
  })

  it('三轮转人：开发点的小字写「转人」，三条弧线', async () => {
    await open('relay-live')
    const dlg = await openRow('REQ-0034')
    const block = $('.rg-block', dlg)
    expect($('.rg-sub', node(block, 'dev')).textContent).toBe('转人')
    expect($$('.rg-bounce-label', $('.rg-wrap', block)).map(l => l.textContent)).toEqual(['第 1 / 3 轮 · 保存无效', '第 2 / 3 轮 · 保存后刷新丢失', '第 3 / 3 轮 · 转人'])
    expect($('.rg-human', block).textContent).toContain('转人：端到端测试已不通过 3 轮')
    expect($('.rg-round', block).textContent).toBe('第 3 / 3 轮')
  })

  it('看板上的卡也能打开：接力的工作项有图，不是接力的没有', async () => {
    await open('board')
    await waitFor(() => $('.board-card[data-work-item="REQ-0031"]'))
    $('.board-card[data-work-item="REQ-0031"]').click()
    await waitFor(() => dialog() && $('.rg-block', dialog()))
    expect($('.rg-bounce', dialog())).toBeTruthy()
    byText('button', '关闭', dialog()).click()
    await waitFor(() => !dialog())
    $('.board-card[data-work-item="REQ-0012"]').click()
    await waitFor(() => dialog() && dialog().textContent.includes('时间线'))
    expect($('.rg-block', dialog())).toBeNull()
  })

  it('提示框：鼠标放到点上显示谁、开始和结束时间、文件链接（点了去共享空间按工作项筛）；移开收起', async () => {
    await open('relay-live')
    const dlg = await openRow('REQ-0031')
    const n = node($('.rg-block', dlg), 'merge')
    const tip = $('.rg-tip', dlg)
    expect(tip.hidden).toBe(true)
    n.dispatchEvent(new MouseEvent('mouseenter'))
    expect(tip.hidden).toBe(false)
    expect(tip.textContent).toContain('合并 · 通过')
    expect(tip.textContent).toContain('谁：merge-bot（服务）')
    expect(tip.textContent).toMatch(/开始：\d\d-\d\d \d\d:\d\d:\d\d/)
    expect(tip.textContent).toMatch(/用时 2m/)
    const link = $('.rg-tip-refs a', tip)
    expect(link.getAttribute('href')).toBe('#/artifacts/REQ-0031')
    expect(link.textContent).toBe('REQ-0031/merge@v2')
    n.dispatchEvent(new MouseEvent('mouseleave'))
    await waitFor(() => tip.hidden)
    // 弧线也有提示：原因和时间
    const arc = $('.rg-bounce', dlg)
    arc.dispatchEvent(new MouseEvent('mouseenter'))
    expect(tip.textContent).toContain('打回开发 · 第 1 / 3 轮')
    expect(tip.textContent).toContain('登录页扫码按钮点了没反应')
    // 关卡的提示：关卡编号
    node($('.rg-block', dlg), 'merge_gate').dispatchEvent(new MouseEvent('focus'))
    expect(tip.textContent).toContain('GT-REQ-0031-3')
  })

  it('文件链接到共享空间，并按工作项筛好', async () => {
    await open('artifacts')
    location.hash = '#/artifacts/REQ-0031'
    await waitFor(() => $('input[name="workItem"]')?.value === 'REQ-0031')
    await waitFor(() => env.fake.requests.some(r => r.path.includes('/artifacts?') && r.path.includes('workItem=REQ-0031')))
  })
})

describe('每 3 秒刷新，只在页面看得见的时候', () => {
  it('「接力实况」页：图跟着数据变（关卡过了、测试通过），不用手动刷新', async () => {
    await open('relay-live', { app: { livePollMs: 40 } })
    expect(states(row('REQ-0030'))[2]).toBe('waiting_human')
    // 假后台里让 REQ-0030 的合并关卡过了，合并进行中
    const g = graphOf('REQ-0030')
    g.nodes[2] = { ...g.nodes[2], state: 'passed', note: '已确认', endedAt: new Date().toISOString() }
    g.nodes[3] = { ...g.nodes[3], state: 'in_progress', startedAt: new Date().toISOString() }
    g.edges = g.edges.map(e => (e.to === 'merge_gate' ? { ...e, state: 'done' } : e.to === 'merge' ? { ...e, state: 'active' } : e))
    g.state = 'running'
    await waitFor(() => states(row('REQ-0030'))[2] === 'passed' && states(row('REQ-0030'))[3] === 'in_progress')
    expect(edges(row('REQ-0030'))[2]).toBe('active') // 合并关卡 → 合并
    expect($('[data-count="gates"] b').textContent).toBe('0')
    // 再来一次：测试打回，出现一条新弧线，轮数变化
    g.edges.push({ from: 'test', to: 'dev', kind: 'bounce', state: 'done', round: 1, maxRounds: 3, reason: '新的失败', at: new Date().toISOString(), loop: 'test' })
    await waitFor(() => $$('.rg-bounce', row('REQ-0030')).length === 1)
  })

  it('页面看不见（切到别的标签页）时不请求；看得见了立刻补一次', async () => {
    await open('relay-live', { app: { livePollMs: 30 } })
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    await sleep(60)
    const n = live().length
    await sleep(200)
    expect(live().length).toBe(n)
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() => live().length > n)
  })

  it('离开这一页就停（不再请求 relay/live）', async () => {
    await open('relay-live', { app: { livePollMs: 30 } })
    await waitFor(() => live().length >= 3)
    await env.view('overview')
    await sleep(80)
    const n = live().length
    await sleep(200)
    expect(live().length).toBe(n)
  })

  it('提示框开着（鼠标在点上）时这一轮不重画，免得提示被刷没', async () => {
    await open('relay-live', { app: { livePollMs: 30 } })
    const n = node(row('REQ-0031'), 'test')
    n.dispatchEvent(new MouseEvent('mouseenter'))
    const tip = $('.rg-tip:not([hidden])')
    expect(tip).toBeTruthy()
    const before = live().length
    await sleep(200)
    expect(live().length).toBe(before)
    expect(tip.isConnected).toBe(true)
    n.dispatchEvent(new MouseEvent('mouseleave'))
    await waitFor(() => live().length > before)
  })

  it('详情弹窗里的图也每 3 秒刷新：只取轻量的 ?only=graph，数据变了才重取整份详情；关掉弹窗就停', async () => {
    await open('relay-live', { app: { livePollMs: 30 } })
    const dlg = await openRow('REQ-0031')
    const only = () => env.fake.requests.filter(r => r.path.includes('/work-items/REQ-0031?only=graph'))
    await waitFor(() => only().length >= 2)
    const full = () => env.fake.requests.filter(r => r.path === '/admin/v1/work-items/REQ-0031')
    const fullBefore = full().length // 数据没变，不会重取整份
    await sleep(100)
    expect(full().length).toBe(fullBefore)
    // 测试通过了：updatedAt 变了 → 重取整份详情，图整个更新
    const g = graphOf('REQ-0031')
    g.nodes[6] = { ...g.nodes[6], state: 'passed', endedAt: new Date().toISOString() }
    g.nodes[7] = { ...g.nodes[7], state: 'passed' }
    g.edges = g.edges.map(e => (e.kind === 'forward' ? { ...e, state: 'done' } : e))
    g.state = 'done'
    g.finishedAt = new Date().toISOString()
    g.updatedAt = new Date().toISOString()
    await waitFor(() => $('.rg-state', dialog())?.textContent === '已验收')
    expect(full().length).toBeGreaterThan(fullBefore)
    expect(states($('.rg-wrap', $('.rg-block', dialog()))).at(-1)).toBe('passed')
    // 关掉弹窗：不再请求
    byText('button', '关闭', dlg).click()
    await waitFor(() => !dialog())
    await sleep(80)
    const n = only().length
    await sleep(200)
    expect(only().length).toBe(n)
  })
})

describe('样式：减弱动画、颜色', () => {
  const css = readFileSync(join(PUBLIC, 'style.css'), 'utf8')
  it('prefers-reduced-motion 下呼吸和流动的虚线都停', () => {
    const block = /@media \(prefers-reduced-motion: reduce\) \{\s*\.rg-halo,\s*\.rg-edge\.active \{\s*animation: none;/.exec(css)
    expect(block).toBeTruthy()
    expect(css).toMatch(/@keyframes rg-pulse/)
    expect(css).toMatch(/@keyframes rg-flow/)
  })

  it('六种颜色：灰 蓝 绿 红 黄 紫，亮色和暗色都有；页面里的样式不是内联的（内容安全策略）', () => {
    for (const v of ['--rg-grey', '--rg-blue', '--rg-green', '--rg-red', '--rg-amber', '--rg-purple']) expect(css.match(new RegExp(`${v}:`, 'g'))?.length).toBeGreaterThanOrEqual(2)
    const js = readFileSync(join(PUBLIC, 'js/relay-graph.js'), 'utf8')
    expect(js).not.toMatch(/setAttribute\('style'|style="/)
  })
})

describe('用时的写法', () => {
  it('45s / 1m12s / 3m / 1h05m；没有就是空', () => {
    expect([45_000, 72_000, 180_000, 3_900_000, 7_200_000, 0].map(fmtDur)).toEqual(['45s', '1m12s', '3m', '1h05m', '2h', '0s'])
    expect([null, undefined, Number.NaN].map(fmtDur)).toEqual(['', '', ''])
  })
})
