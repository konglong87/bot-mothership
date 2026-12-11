import { h } from '../dom.js'
import { ARTIFACT_LABEL, ROLE_LABEL } from './task-template-model.js'

/**
 * 流程图：一份模板的步骤画成图。
 *   miniFlow：列表卡片上的一行小图（「测试用例 → 技术方案 → 方案评审 → 按仓库开发」，按仓库拆的步骤画成两路分叉）。
 *   flowGraph：编辑页右边的实时图，按「要等」关系分层（没有要等的在最上面一层，要等别人的在别人的下一层），人工关卡用菱形和醒目的颜色标出来。
 */

export const SAMPLE_REPOS = ['示例仓库 A', '示例仓库 B']

const NODE_W = 156
const NODE_H = 44
const GAP_X = 18
const GAP_Y = 38
const PAD = 12

/**
 * 排版（纯计算，测试直接用）：每步一个节点；按仓库拆的步骤展开成每个仓库一个。
 * 层 = 它要等的步骤里最深的那层 + 1；同一层的节点左右并排。连线规则和母舰展开计划时一致：
 * 按仓库拆的步骤要等「按仓库拆的前一步」时，只连同一个仓库那一路；其余都连到对方的每一个节点上。
 * 返回 { nodes: [{ key, stepId, title, layer, col, x, y, w, h, gate, required, perRepo, repo?, role, artifact }], edges: [{ from, to }], width, height }。
 */
export function layoutFlow(steps, repos = SAMPLE_REPOS) {
  const layerOf = new Map()
  const known = new Set()
  for (const s of steps) {
    const deps = (s.after ?? []).filter(a => known.has(a))
    layerOf.set(s.id, deps.length ? Math.max(...deps.map(a => layerOf.get(a))) + 1 : 0)
    known.add(s.id)
  }
  const nodes = []
  const keysOf = new Map()
  for (const s of steps) {
    const keys = []
    for (const repo of s.perRepo ? repos : [undefined]) {
      const key = repo ? `${s.id}@${repo}` : s.id
      keys.push(key)
      nodes.push({ key, stepId: s.id, title: s.title || s.id, layer: layerOf.get(s.id), gate: s.gate, required: !!s.required, perRepo: !!s.perRepo, ...(repo ? { repo } : {}), role: s.role, artifact: s.artifact, col: 0, x: 0, y: 0, w: NODE_W, h: NODE_H })
    }
    keysOf.set(s.id, keys)
  }
  const layers = Math.max(0, ...nodes.map(n => n.layer)) + 1
  const perLayer = Array.from({ length: layers }, () => 0)
  for (const n of nodes) n.col = perLayer[n.layer]++
  const widest = Math.max(1, ...perLayer)
  const innerW = widest * NODE_W + (widest - 1) * GAP_X
  for (const n of nodes) {
    const count = perLayer[n.layer]
    const rowW = count * NODE_W + (count - 1) * GAP_X
    n.x = PAD + (innerW - rowW) / 2 + n.col * (NODE_W + GAP_X)
    n.y = PAD + n.layer * (NODE_H + GAP_Y)
  }
  const edges = []
  const byId = new Map(steps.map(s => [s.id, s]))
  for (const s of steps) {
    for (const a of s.after ?? []) {
      if (!known.has(a) || !byId.has(a)) continue
      for (const to of keysOf.get(s.id)) {
        const repo = to.includes('@') ? to.slice(to.indexOf('@') + 1) : undefined
        for (const from of keysOf.get(a)) {
          const fromRepo = from.includes('@') ? from.slice(from.indexOf('@') + 1) : undefined
          if (repo && fromRepo && repo !== fromRepo) continue
          edges.push({ from, to })
        }
      }
    }
  }
  return { nodes, edges, width: innerW + PAD * 2, height: PAD * 2 + layers * NODE_H + (layers - 1) * GAP_Y }
}

const NS = 'http://www.w3.org/2000/svg'
function svg(tag, attrs, ...children) {
  const el = document.createElementNS(NS, tag)
  for (const [k, v] of Object.entries(attrs ?? {})) if (v !== undefined && v !== null && v !== false) el.setAttribute(k, String(v))
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)))
  return el
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** 实时流程图（SVG）：点不了、只看；人工关卡节点带菱形标记和黄色边，可选步骤用虚线边。 */
export function flowGraph(steps, repos = SAMPLE_REPOS) {
  const g = layoutFlow(steps, repos)
  const byKey = new Map(g.nodes.map(n => [n.key, n]))
  const marker = svg('marker', { id: 'tpl-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, svg('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: 'tpl-g-arrow' }))
  const edgeEls = g.edges.map(e => {
    const a = byKey.get(e.from)
    const b = byKey.get(e.to)
    const x1 = a.x + a.w / 2
    const y1 = a.y + a.h
    const x2 = b.x + b.w / 2
    const y2 = b.y
    const my = (y1 + y2) / 2
    return svg('path', { d: `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2 - 1}`, class: 'tpl-g-edge', 'marker-end': 'url(#tpl-arrow)', 'data-from': e.from, 'data-to': e.to })
  })
  const nodeEls = g.nodes.map(n => {
    const human = n.gate === 'human'
    const sub = `${ROLE_LABEL[n.role] ?? n.role} · ${ARTIFACT_LABEL[n.artifact] ?? n.artifact}${n.repo ? ` · ${n.repo}` : ''}`
    return svg(
      'g',
      { class: `tpl-g-node${human ? ' human' : ''}${n.required ? '' : ' optional'}${n.perRepo ? ' per-repo' : ''}`, 'data-key': n.key, 'data-step': n.stepId, transform: `translate(${n.x} ${n.y})` },
      svg('title', null, `${n.title}（${n.stepId}）\n${sub}\n${human ? '人工确认后才放行' : '自动放行'}${n.required ? '' : '；可选步骤'}`),
      svg('rect', { class: 'tpl-g-box', width: n.w, height: n.h, rx: 8 }),
      svg('text', { class: 'tpl-g-title', x: 12, y: 19 }, clip(n.title, 11)),
      svg('text', { class: 'tpl-g-sub', x: 12, y: 35 }, clip(sub, 20)),
      human ? svg('path', { class: 'tpl-g-diamond', d: `M ${n.w - 16} 6 l 9 9 l -9 9 l -9 -9 z` }) : null
    )
  })
  return svg('svg', { class: 'tpl-graph', viewBox: `0 0 ${g.width} ${g.height}`, width: g.width, height: g.height, role: 'img', 'aria-label': `流程图：${steps.length} 个步骤` }, svg('defs', null, marker), ...edgeEls, ...nodeEls)
}

/** 卡片上的一行小图：步骤按顺序排，箭头连着；按仓库拆的步骤画成上下两路（示例仓库）。 */
export function miniFlow(steps) {
  const parts = []
  steps.forEach((s, i) => {
    if (i > 0) parts.push(h('span', { class: 'tpl-mini-arrow', 'aria-hidden': 'true' }, '→'))
    const cls = `tpl-mini-step${s.gate === 'human' ? ' human' : ''}${s.required ? '' : ' optional'}`
    parts.push(
      s.perRepo
        ? h('span', { class: 'tpl-mini-fork', title: `${s.title}：每个仓库开一路` }, h('span', { class: cls }, s.title, h('i', { class: 'tpl-mini-repo' }, ' · 仓库 A')), h('span', { class: cls }, s.title, h('i', { class: 'tpl-mini-repo' }, ' · 仓库 B')))
        : h('span', { class: cls, title: `${ROLE_LABEL[s.role] ?? s.role} · ${ARTIFACT_LABEL[s.artifact] ?? s.artifact}${s.gate === 'human' ? ' · 人工确认' : ''}` }, s.title)
    )
  })
  return h('div', { class: 'tpl-mini', role: 'img', 'aria-label': `流程：${steps.map(s => s.title).join('、')}` }, parts)
}
