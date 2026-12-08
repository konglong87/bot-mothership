/**
 * 接力实况图：把接口给的点和线（`relayGraph` / `relay/live` 的 items）画成手写的 SVG，不用任何库。
 * 圆点 = 环节，菱形 = 关卡；灰（没到）、蓝色呼吸（进行中）、绿（通过）、红（失败）、黄（等人）、紫（排队等环境锁）；
 * 走过的线是绿色实线，正在进行的一段是流动的虚线，没到的是灰色虚线；打回是红色弧线回到「开发」，写「第 N / M 轮 · 原因」。
 * 颜色、动画都在 style.css（页面的内容安全策略不放行内联样式）；`prefers-reduced-motion` 下动画关掉。
 */
import { fmtTime, h } from './dom.js'
import { isDialogOpen } from './ui.js'

const SVG_NS = 'http://www.w3.org/2000/svg'
const NODE_NAMES = { dev: '开发', review: '审核', merge_gate: '合并关卡', merge: '合并', deploy_gate: '部署关卡', deploy: '部署', test: '测试', done: '完成' }
const NODE_ORDER = ['dev', 'review', 'merge_gate', 'merge', 'deploy_gate', 'deploy', 'test', 'done']
export const relayNodeName = id => NODE_NAMES[id] ?? String(id)
export const relayNodeStateLabel = state => ({ not_reached: '还没到', in_progress: '进行中', passed: '通过', failed: '失败', waiting_human: '等人', queued: '排队等环境' })[state] ?? String(state ?? '—')
export const relayRunStateLabel = state => ({ running: '进行中', waiting_human: '等人处理', queued: '排队等环境', done: '已验收' })[state] ?? String(state ?? '—')
const GLYPH = { passed: '✓', failed: '✕', waiting_human: '!', queued: '…' }

/** 用时（毫秒）→「45s」「1m12s」「3m」「1h05m」。 */
export function fmtDur(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return ''
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return s % 60 ? `${m}m${String(s % 60).padStart(2, '0')}s` : `${m}m`
  const hr = Math.floor(m / 60)
  return m % 60 ? `${hr}h${String(m % 60).padStart(2, '0')}m` : `${hr}h`
}

const clip = (text, n) => {
  const chars = [...String(text ?? '')]
  return chars.length > n ? `${chars.slice(0, n - 1).join('')}…` : chars.join('')
}

function svgEl(tag, attrs, ...children) {
  const el = document.createElementNS(SVG_NS, tag)
  for (const [k, v] of Object.entries(attrs ?? {})) if (v !== undefined && v !== null && v !== false) el.setAttribute(k, String(v))
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)))
  return el
}
const svgText = (cls, x, y, text, extra) => svgEl('text', { class: cls, x, y, 'text-anchor': 'middle', ...extra }, text)

let uid = 0
/** 有没有提示框开着（鼠标放在点上）：开着的时候定时刷新先不重画，免得提示被刷没。直接看页面上有没有显示着的提示框，不记数，换页时不会留下脏状态。 */
export const isGraphTipOpen = () => Boolean(document.querySelector('.rg-tip:not([hidden])'))

const FULL = { dx: 104, x0: 58, r: 15, gate: 18, labelDy: 38, subDy: 55, arcBase: 26, arcStep: 27, labelMax: 30, font: 13, bottom: 70 }
const COMPACT = { dx: 56, x0: 30, r: 8, gate: 10, labelDy: 24, subDy: 0, arcBase: 14, arcStep: 14, labelMax: 0, font: 10, bottom: 34 }

/** 提示框里的内容：谁、什么时候、对应的文件（点了去「共享空间」按工作项筛）。 */
function nodeTip(n, workItem) {
  const who = n.assignee ? `${n.assignee.label}${n.assignee.kind === 'service' ? '（服务）' : n.assignee.kind === 'bot' ? '（bot）' : n.assignee.kind === 'person' ? '（人）' : ''}` : '—'
  const dur = n.durationMs === null || n.durationMs === undefined ? '' : ` · 用时 ${fmtDur(n.durationMs)}`
  return h(
    'div',
    { class: 'rg-tip-body' },
    h('strong', null, `${relayNodeName(n.id)} · ${relayNodeStateLabel(n.state)}`),
    h('div', null, `谁：${who}`),
    h('div', null, `开始：${n.startedAt ? fmtTime(n.startedAt) : '—'}`),
    h('div', null, `结束：${n.endedAt ? fmtTime(n.endedAt) : n.startedAt && ['in_progress', 'waiting_human', 'queued'].includes(n.state) ? '还没结束' : '—'}${dur}`),
    n.note ? h('div', { class: 'rg-tip-note' }, n.note) : null,
    n.gate ? h('div', null, '关卡：', h('code', null, n.gate), ' ', h('a', { href: '#/gates' }, '去处理关卡')) : null,
    n.artifacts?.length ? h('div', { class: 'rg-tip-refs' }, '文件：', n.artifacts.map(ref => h('a', { href: `#/artifacts/${encodeURIComponent(workItem)}`, title: '到共享空间看这个工作项的文件' }, h('code', null, ref)))) : null
  )
}

function bounceTip(b) {
  return h(
    'div',
    { class: 'rg-tip-body' },
    h('strong', null, b.human ? '转人' : b.round ? `打回开发 · 第 ${b.round} / ${b.maxRounds} 轮` : '回到开发'),
    h('div', null, `从：${relayNodeName(b.from)}`),
    b.at ? h('div', null, `时间：${fmtTime(b.at)}`) : null,
    b.reason ? h('div', { class: 'rg-tip-note' }, b.reason) : null
  )
}

/** 副标题（点下面那行小字）：用时，或「自动」「已确认」「转人」这样的说明。 */
function subText(n) {
  const dur = fmtDur(n.durationMs)
  if (n.state === 'not_reached') return ''
  if (n.id === 'dev' && n.state === 'waiting_human') return '转人'
  if (n.kind === 'gate') {
    if (n.state === 'passed') return n.assignee?.kind === 'system' ? '自动' : '已确认'
    if (n.state === 'waiting_human') return `等你确认 ${dur}`.trim()
    if (n.state === 'failed') return '已驳回'
  }
  if (n.state === 'queued') return `排队 ${dur}`.trim()
  if (n.state === 'waiting_human') return `等人 ${dur}`.trim()
  if (n.state === 'failed') return `失败 ${dur}`.trim()
  return dur
}

/**
 * 画一次尝试（run：nodes + edges）。返回 { el, svg }；el 是带提示框的容器。
 * opts: { compact, workItem, faded }。
 */
export function relayRunSvg(run, { compact = false, workItem = '', faded = false } = {}) {
  const g = compact ? COMPACT : FULL
  const id = ++uid
  const nodes = NODE_ORDER.map(nid => run.nodes.find(n => n.id === nid)).filter(Boolean)
  const xOf = nodeId => g.x0 + NODE_ORDER.indexOf(nodeId) * g.dx
  const bounces = run.edges.filter(e => e.kind === 'bounce')
  const topM = (bounces.length ? g.arcBase + bounces.length * g.arcStep + 26 : 22) + g.gate
  const y = topM
  const vbW = g.x0 * 2 + (NODE_ORDER.length - 1) * g.dx
  const vbH = y + g.bottom
  const title = `接力链路：${nodes.map(n => `${relayNodeName(n.id)}${relayNodeStateLabel(n.state)}`).join('，')}${bounces.length ? `；打回 ${bounces.length} 次` : ''}${faded ? '（已被新提交取代）' : ''}`

  const svg = svgEl(
    'svg',
    { class: `rg-svg${compact ? ' compact' : ''}`, viewBox: `0 0 ${vbW} ${vbH}`, role: 'img', 'aria-label': title, preserveAspectRatio: 'xMinYMin meet' },
    svgEl('title', null, title),
    svgEl(
      'defs',
      null,
      ['bad', 'warn'].map(tone => svgEl('marker', { id: `rg-arrow-${tone}-${id}`, viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: compact ? 6 : 7, markerHeight: compact ? 6 : 7, orient: 'auto-start-reverse' }, svgEl('path', { class: `rg-arrowhead ${tone}`, d: 'M 0 0 L 10 5 L 0 10 z' })))
    )
  )
  const tip = h('div', { class: 'rg-tip', role: 'tooltip', hidden: true })
  const wrap = h('div', { class: `rg-wrap${faded ? ' rg-old' : ''}${compact ? ' compact' : ''}` }, h('div', { class: 'rg-scroll' }, svg), tip)

  // ---- 提示框：鼠标放上去 / 键盘聚焦显示，移开稍等一下再收（让人有时间点里面的文件链接）----
  let hideTimer = null
  const show = (target, cx, content) => {
    clearTimeout(hideTimer)
    tip.replaceChildren(content)
    tip.hidden = false
    tip.style.left = `${Math.min(Math.max((cx / vbW) * 100, 8), 92)}%`
    tip.style.top = `${((y + g.r + 10) / vbH) * 100}%`
  }
  const hide = () => {
    clearTimeout(hideTimer)
    hideTimer = setTimeout(() => {
      tip.hidden = true
    }, 180)
  }
  tip.addEventListener('mouseenter', () => clearTimeout(hideTimer))
  tip.addEventListener('mouseleave', hide)
  const hoverable = (el, cx, content) => {
    el.setAttribute('tabindex', '0')
    el.addEventListener('mouseenter', () => show(el, cx, content()))
    el.addEventListener('focus', () => show(el, cx, content()))
    el.addEventListener('mouseleave', hide)
    el.addEventListener('blur', hide)
  }
  // ---- 直线 ----
  for (const e of run.edges.filter(x => x.kind === 'forward')) {
    const ext = nodeId => (nodes.find(n => n.id === nodeId)?.kind === 'gate' ? g.gate : g.r) + 2
    const x1 = xOf(e.from) + ext(e.from)
    const x2 = xOf(e.to) - ext(e.to)
    svg.append(svgEl('line', { class: `rg-edge ${e.state}`, x1, y1: y, x2, y2: y, 'data-from': e.from, 'data-to': e.to, 'data-state': e.state }))
  }

  // ---- 打回弧线（按时间从内到外叠起来）----
  const sorted = [...bounces].sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')))
  sorted.forEach((b, k) => {
    const xs = xOf(b.from)
    const x0 = xOf('dev')
    const apex = g.arcBase + k * g.arcStep
    const ctl = apex / 0.75
    const y0 = y - (b.from === 'merge_gate' || b.from === 'deploy_gate' ? g.gate : g.r) - 3
    const y1 = y - g.r - 3
    const tone = b.human ? 'warn' : 'bad'
    const text = b.round ? `第 ${b.round} / ${b.maxRounds} 轮${b.human ? ' · 转人' : b.reason ? ` · ${clip(b.reason, g.labelMax || 10)}` : ''}` : `转人${b.reason ? ` · ${clip(b.reason, g.labelMax || 10)}` : ''}`
    const label = compact ? (b.round ? `${b.round}/${b.maxRounds}` : '转人') : text
    const grp = svgEl(
      'g',
      { class: `rg-bounce ${tone}`, 'data-from': b.from, 'data-round': b.round ?? '', 'data-human': b.human ? 'true' : 'false', role: 'img', 'aria-label': `打回：${text}` },
      svgEl('path', { class: 'rg-bounce-line', d: `M ${xs} ${y0} C ${xs} ${y0 - ctl} ${x0} ${y1 - ctl} ${x0} ${y1}`, 'marker-end': `url(#rg-arrow-${tone}-${id})` }),
      svgText('rg-bounce-label', (xs + x0) / 2, y - g.r - 3 - apex - 4, label)
    )
    hoverable(grp, (xs + x0) / 2, () => bounceTip(b))
    svg.append(grp)
  })

  // ---- 点 ----
  for (const n of nodes) {
    const cx = xOf(n.id)
    const isGate = n.kind === 'gate'
    const shape = isGate
      ? svgEl('polygon', { class: 'rg-shape', points: `${cx},${y - g.gate} ${cx + g.gate},${y} ${cx},${y + g.gate} ${cx - g.gate},${y}` })
      : svgEl('circle', { class: 'rg-shape', cx, cy: y, r: g.r })
    const grp = svgEl('g', { class: `rg-node st-${n.state} ${isGate ? 'gate' : n.kind === 'end' ? 'end' : 'step'}`, 'data-node': n.id, 'data-state': n.state, role: 'img', 'aria-label': `${relayNodeName(n.id)}：${relayNodeStateLabel(n.state)}` })
    if (n.state === 'in_progress' || n.state === 'queued' || n.state === 'waiting_human') grp.append(isGate ? svgEl('polygon', { class: 'rg-halo', points: `${cx},${y - g.gate} ${cx + g.gate},${y} ${cx},${y + g.gate} ${cx - g.gate},${y}` }) : svgEl('circle', { class: 'rg-halo', cx, cy: y, r: g.r }))
    grp.append(shape)
    if (n.kind === 'end') grp.append(svgEl('circle', { class: 'rg-ring', cx, cy: y, r: g.r - 4 }))
    const glyph = GLYPH[n.state]
    if (glyph) grp.append(svgText('rg-glyph', cx, y + (compact ? 3.5 : 5), glyph, { 'font-size': compact ? 10 : 14 }))
    grp.append(svgText('rg-label', cx, y + g.labelDy, relayNodeName(n.id), { 'font-size': g.font }))
    if (!compact) {
      const sub = subText(n)
      if (sub) grp.append(svgText('rg-sub', cx, y + g.subDy, sub, { 'font-size': 11 }))
    }
    hoverable(grp, cx, () => nodeTip(n, workItem))
    svg.append(grp)
  }
  return { el: wrap, svg }
}

/** 一次尝试在泳道里的小图。 */
export const relayLaneSvg = (graph, opts = {}) => relayRunSvg(graph, { compact: true, workItem: graph.workItem, ...opts }).el

const shortSha = sha => String(sha ?? '').slice(0, 8)

/** 工作项详情顶部的大图：主图 + 一行说明 + 色例 + 更早的几次（灰）。 */
export function relayGraphBlock(graph) {
  const lock = graph.lock ?? {}
  const lockText = lock.queuePosition ? `环境 ${graph.env}：排队第 ${lock.queuePosition} 位${lock.heldBy ? `，${lock.heldBy} 占着` : ''}` : lock.heldBy ? `环境 ${graph.env}：${lock.heldBy === graph.workItem ? '这个工作项占着' : `${lock.heldBy} 占着`}` : `环境 ${graph.env}：空闲`
  const head = h(
    'p',
    { class: 'rg-head' },
    h('strong', { class: 'rg-round' }, `第 ${graph.round} / ${graph.maxRounds} 轮`),
    h('span', { class: `rg-state st-${graph.state}` }, relayRunStateLabel(graph.state)),
    graph.sha ? h('span', { class: 'muted' }, ['提交 ', h('code', null, shortSha(graph.sha))]) : h('span', { class: 'muted' }, '等开发交新提交'),
    h('span', { class: 'muted' }, lockText),
    graph.human ? h('span', { class: 'rg-human' }, `转人：${clip(graph.human.reason, 60)}`) : null
  )
  const main = relayRunSvg(graph, { workItem: graph.workItem })
  const legend = h(
    'ul',
    { class: 'rg-legend', 'aria-label': '色例' },
    [['not_reached', '没到'], ['in_progress', '进行中'], ['passed', '通过'], ['failed', '失败'], ['waiting_human', '等人'], ['queued', '排队']].map(([st, text]) => h('li', { class: `st-${st}` }, h('i', { class: 'rg-dot', 'aria-hidden': 'true' }), text)),
    h('li', { class: 'rg-legend-note' }, '圆点 = 环节，菱形 = 关卡；红色弧线 = 打回开发')
  )
  const earlier = graph.earlier ?? []
  return h(
    'section',
    { class: 'rg-block', 'aria-label': '接力实况图', 'data-work-item': graph.workItem },
    head,
    main.el,
    legend,
    earlier.length
      ? h('details', { class: 'rg-earlier' }, h('summary', null, `更早的 ${earlier.length} 次尝试（已被新的取代，灰色）`), earlier.map((run, i) => h('div', { class: 'rg-earlier-run' }, h('p', { class: 'muted small-text' }, `第 ${i + 1} 次${run.sha ? ` · 提交 ${shortSha(run.sha)}` : ''}`), relayRunSvg(run, { workItem: graph.workItem, faded: true, compact: true }).el)))
      : null
  )
}

/**
 * 只在页面开着、看得见的时候定时刷新：host 被页面换掉（切页、关弹窗）就自己停；标签页看不见就跳过，看得见了立刻补一次；
 * 提示框开着（鼠标在点上）时这一轮不重画。fn 是异步的，没做完不会叠着发。返回 stop()。
 */
export function startLivePoll(ctx, host, fn, { skipWhenDialog = false } = {}) {
  const ms = ctx.livePollMs ?? 3000
  if (!ms) return () => {}
  let stopped = false
  let busy = false
  let timer = null
  const stop = () => {
    stopped = true
    clearInterval(timer)
    document.removeEventListener('visibilitychange', onVisible)
  }
  const tick = async () => {
    if (stopped) return
    if (!host.isConnected) return stop()
    if (document.hidden || busy || isGraphTipOpen() || (skipWhenDialog && isDialogOpen())) return
    busy = true
    try {
      await fn()
    } catch {
      /* 这一轮失败就等下一轮 */
    } finally {
      busy = false
    }
  }
  function onVisible() {
    if (!document.hidden) void tick()
  }
  timer = setInterval(() => void tick(), ms)
  document.addEventListener('visibilitychange', onVisible)
  return stop
}
