/** 极简 DOM 工具：所有文字都走 textContent / createTextNode，不拼 HTML，所以数据里的标签只会被当文字显示。 */

/**
 * h('div', { class: 'x', onclick: fn, 'data-label': '…', disabled: true }, 子节点…)
 * 子节点可以是字符串、数字、Node、数组（会摊平）、null / false（忽略）。
 */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === undefined || value === null || value === false) continue
    if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value)
    else if (key === 'class') el.className = value
    else if (value === true) el.setAttribute(key, '')
    else el.setAttribute(key, String(value))
  }
  append(el, children)
  return el
}

export function append(el, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue
    if (Array.isArray(child)) append(el, child)
    else el.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return el
}

export function clear(el) {
  el.replaceChildren()
  return el
}

const pad = n => String(n).padStart(2, '0')

/** 2026-12-01T08:00:00Z → 「12-01 16:00:00」（本机时区）。 */
export function fmtTime(iso) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso)
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** 相对现在：「刚刚 / 3 分钟前 / 2 小时前 / 5 天前」；未来的是「还剩 8 分钟」。 */
export function fmtRel(iso, nowMs = Date.now()) {
  if (!iso) return '—'
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return String(iso)
  const diff = nowMs - t
  const abs = Math.abs(diff)
  const unit = abs < 60_000 ? null : abs < 3_600_000 ? [Math.round(abs / 60_000), '分钟'] : abs < 86_400_000 ? [Math.round(abs / 3_600_000), '小时'] : [Math.round(abs / 86_400_000), '天']
  if (!unit) return diff < 0 ? '马上' : '刚刚'
  return diff < 0 ? `还剩 ${unit[0]} ${unit[1]}` : `${unit[0]} ${unit[1]}前`
}

/** 一个 <time>：显示相对时间，鼠标放上去看完整时间。 */
export function timeEl(iso, nowMs = Date.now()) {
  if (!iso) return h('span', { class: 'muted' }, '—')
  return h('time', { datetime: iso, title: fmtTime(iso) }, fmtRel(iso, nowMs))
}

/** 绝对时间（列表里按时间排查时用）：显示「12-01 16:00:00」，鼠标放上去看相对时间。 */
export function timeAbs(iso, nowMs = Date.now()) {
  if (!iso) return h('span', { class: 'muted' }, '—')
  return h('time', { datetime: iso, title: fmtRel(iso, nowMs) }, fmtTime(iso))
}

/** 查询字符串：空值不带。 */
export function qs(params) {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined && v !== null && String(v).trim() !== '') q.set(k, String(v).trim())
  const s = q.toString()
  return s ? `?${s}` : ''
}

/** 「时:分:秒」（本机时区），顶栏「已更新于」用。 */
export function fmtClock(ms) {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** 一段时间（毫秒）→ 「3 分钟」「2 小时 5 分」「4 天」；小于 1 分钟是「不到 1 分钟」。 */
export function fmtSpan(ms) {
  const m = Math.floor(ms / 60_000)
  if (m < 1) return '不到 1 分钟'
  if (m < 60) return `${m} 分钟`
  const hr = Math.floor(m / 60)
  if (hr < 24) return m % 60 ? `${hr} 小时 ${m % 60} 分` : `${hr} 小时`
  return `${Math.floor(hr / 24)} 天`
}
