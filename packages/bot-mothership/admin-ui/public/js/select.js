import { h } from './dom.js'

/**
 * 下拉框：原生 <select> 的弹出列表在 macOS 等系统上没法用样式改，所以页面上所有单选的 <select> 都换成自绘的下拉——
 * 一个按钮（带细线箭头）+ 弹出层（圆角、阴影、悬停高亮、选中打勾；选项多时有搜索框；可以滚动）。
 *
 * 原生 <select> 还在页面里，只是看不见：它仍然是值的来源，页面上现有的逻辑（读 .value、监听 change、
 * 程序里改 .value / 重建 <option> / 设 disabled）一行都不用改，自绘的这一层跟着它走。
 * 想保留原生外观的，给 <select> 加 data-native；多选（multiple）和 size > 1 的不换。
 *
 * 键盘：打开前上下键 / 回车 / 空格打开；打开后上下键移动、Home / End、回车选定、Esc 关闭（只关下拉，不会把外面的弹窗也关了）、
 * Tab 关闭并继续往下走、直接打字跳到匹配的选项。读屏：按钮是 combobox，弹出层是 role=listbox，选项是 role=option（aria-selected）。
 */

const SKIP = 'select[multiple], select[data-native], select[size]:not([size="1"]):not([size="0"])'
const SEARCH_FROM = 10 // 选项多于这个数，弹出层顶上多一个搜索框
const MAX_HEIGHT = 300
const enhanced = new Map() // select → { wrap, destroy }（页面重画时 sweep 清掉已经不在页面上的）
let seq = 0

const SVG_NS = 'http://www.w3.org/2000/svg'
function svg(path, cls) {
  const el = document.createElementNS(SVG_NS, 'svg')
  el.setAttribute('viewBox', '0 0 12 12')
  el.setAttribute('width', '12')
  el.setAttribute('height', '12')
  el.setAttribute('aria-hidden', 'true')
  el.setAttribute('class', cls)
  const p = document.createElementNS(SVG_NS, 'path')
  p.setAttribute('d', path)
  p.setAttribute('fill', 'none')
  p.setAttribute('stroke', 'currentColor')
  p.setAttribute('stroke-width', '1.6')
  p.setAttribute('stroke-linecap', 'round')
  p.setAttribute('stroke-linejoin', 'round')
  el.append(p)
  return el
}
const chevron = () => svg('M2.5 4.5 6 8l3.5-3.5', 'sel-arrow')
const tick = () => svg('M2.5 6.5 5 9l4.5-5.5', 'sel-tick')

/** 这个下拉框叫什么（读屏用）：aria-label，或者它的 <label> 里除了下拉框本身以外的文字。 */
function nameOf(select) {
  const aria = select.getAttribute('aria-label')
  if (aria) return aria
  const label = select.labels?.[0]
  if (!label) return ''
  const copy = label.cloneNode(true)
  for (const el of copy.querySelectorAll('select, .sel, button')) el.remove() // 胶囊里的「×」清除按钮也不算名字
  return copy.textContent.replace(/\s+/g, ' ').trim()
}

/** 把一个 <select> 换成自绘的下拉（已经换过、多选、带 data-native 的跳过）。 */
export function enhanceSelect(select) {
  if (!(select instanceof HTMLSelectElement) || enhanced.has(select) || select.matches(SKIP) || !select.parentNode) return
  const uid = `sel-${++seq}`
  const label = h('span', { class: 'sel-label' })
  const btn = h('button', { type: 'button', class: 'sel-btn', role: 'combobox', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'aria-controls': `${uid}-list` }, label, chevron())
  const wrap = h('span', { class: 'sel' }, btn)
  select.after(wrap)
  select.classList.add('sel-native')
  select.setAttribute('data-sel-native', '')
  select.setAttribute('tabindex', '-1')
  select.setAttribute('aria-hidden', 'true')
  const hadFocus = document.activeElement === select

  let pop = null // 打开时才有：{ el, list, search, items: [{ li, option, text }] }
  let active = -1 // 在 items 里的下标（键盘 / 悬停的那一项）
  let typed = ''
  let typedTimer = 0

  const optionsOf = () => [...select.options]
  const current = () => select.options[select.selectedIndex] ?? null

  function sync() {
    const opt = current()
    label.textContent = opt ? opt.textContent : ''
    btn.title = label.textContent
    wrap.classList.toggle('is-empty', !opt || opt.value === '')
    btn.disabled = select.disabled
    wrap.hidden = select.hidden
    const name = nameOf(select)
    if (name) btn.setAttribute('aria-label', name)
    else btn.removeAttribute('aria-label')
    if (pop) buildItems()
  }

  // ---- 弹出层
  function buildItems(filter = pop?.search?.value ?? '') {
    const q = filter.trim().toLowerCase()
    const sel = current()
    pop.list.replaceChildren()
    pop.items = []
    let group = null
    for (const child of select.children) {
      const opts = child.tagName === 'OPTGROUP' ? [...child.children].filter(o => o.tagName === 'OPTION') : child.tagName === 'OPTION' ? [child] : []
      const shown = opts.filter(o => !q || o.textContent.toLowerCase().includes(q))
      if (!shown.length) continue
      if (child.tagName === 'OPTGROUP' && group !== child) {
        group = child
        pop.list.append(h('li', { class: 'sel-group', role: 'presentation' }, child.label))
      }
      for (const option of shown) {
        const li = h('li', { class: 'sel-opt', role: 'option', id: `${uid}-o${pop.items.length}`, 'aria-selected': String(option === sel), 'aria-disabled': option.disabled ? 'true' : null }, tick(), h('span', { class: 'sel-opt-text' }, option.textContent))
        const index = pop.items.length
        li.addEventListener('mousemove', () => option.disabled || setActive(index, false))
        li.addEventListener('mousedown', e => e.preventDefault()) // 不抢走搜索框 / 按钮的焦点
        li.addEventListener('click', () => !option.disabled && choose(option))
        pop.items.push({ li, option, text: option.textContent })
        pop.list.append(li)
      }
    }
    if (!pop.items.length) pop.list.append(h('li', { class: 'sel-empty', role: 'presentation' }, '没有匹配的选项'))
    const at = pop.items.findIndex(it => it.option === sel && !it.option.disabled)
    setActive(at >= 0 ? at : pop.items.findIndex(it => !it.option.disabled), true)
  }

  function setActive(i, scroll) {
    active = i
    pop.items.forEach((it, n) => it.li.classList.toggle('active', n === i))
    const id = i >= 0 ? pop.items[i].li.id : null
    for (const el of [btn, pop.search]) {
      if (!el) continue
      if (id) el.setAttribute('aria-activedescendant', id)
      else el.removeAttribute('aria-activedescendant')
    }
    if (scroll && i >= 0) pop.items[i].li.scrollIntoView?.({ block: 'nearest' })
  }

  function move(step) {
    const n = pop.items.length
    if (!n) return
    let i = active
    for (let k = 0; k < n; k++) {
      i = (i + step + n) % n
      if (!pop.items[i].option.disabled) return setActive(i, true)
    }
  }

  function place() {
    if (!pop) return
    const r = btn.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const below = vh - r.bottom - 8
    const above = r.top - 8
    const up = below < 180 && above > below
    const room = Math.max(120, Math.min(MAX_HEIGHT, up ? above : below))
    const s = pop.el.style
    s.minWidth = `${Math.round(r.width)}px`
    s.maxWidth = `${Math.max(160, vw - 16)}px`
    s.maxHeight = `${room}px`
    const width = pop.el.offsetWidth
    s.left = `${Math.max(8, Math.min(r.left, vw - width - 8))}px`
    if (up) {
      s.top = ''
      s.bottom = `${Math.round(vh - r.top + 4)}px`
    } else {
      s.bottom = ''
      s.top = `${Math.round(r.bottom + 4)}px`
    }
  }

  const onDocDown = e => {
    if (pop && !pop.el.contains(e.target) && !btn.contains(e.target)) close(false)
  }
  const onScroll = e => {
    if (pop && !pop.el.contains(e.target)) place()
  }
  const onResize = () => close(false)

  function open() {
    if (pop || btn.disabled) return
    const list = h('ul', { class: 'sel-list', role: 'listbox', id: `${uid}-list` })
    const name = nameOf(select)
    if (name) list.setAttribute('aria-label', name)
    const search = optionsOf().length > SEARCH_FROM ? h('input', { type: 'text', class: 'sel-search', placeholder: '搜索…', autocomplete: 'off', 'aria-label': '搜索选项', 'aria-controls': `${uid}-list` }) : null
    const el = h('div', { class: 'sel-pop' }, search, list)
    pop = { el, list, search, items: [] }
    document.body.append(el)
    buildItems('')
    btn.setAttribute('aria-expanded', 'true')
    wrap.classList.add('open')
    place()
    document.addEventListener('mousedown', onDocDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    if (search) {
      search.addEventListener('input', () => buildItems())
      search.addEventListener('keydown', onKey)
      search.focus()
    }
    pop.items[active]?.li.scrollIntoView?.({ block: 'nearest' })
  }

  function close(refocus) {
    if (!pop) return
    document.removeEventListener('mousedown', onDocDown, true)
    window.removeEventListener('scroll', onScroll, true)
    window.removeEventListener('resize', onResize)
    pop.el.remove()
    pop = null
    active = -1
    btn.setAttribute('aria-expanded', 'false')
    btn.removeAttribute('aria-activedescendant')
    wrap.classList.remove('open')
    if (refocus) btn.focus()
  }

  function choose(option) {
    const changed = select.value !== option.value
    select.value = option.value // 走下面改过的 setter，自绘的这一层同步
    close(true)
    if (changed) {
      select.dispatchEvent(new Event('input', { bubbles: true }))
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
  }

  function onKey(e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const k = e.key
    if (!pop) {
      if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Enter' || k === ' ') {
        e.preventDefault()
        open()
      }
      return
    }
    if (k === 'Escape') {
      e.preventDefault()
      e.stopPropagation() // 只关下拉，不把外面的弹窗也关了
      close(true)
    } else if (k === 'ArrowDown') {
      e.preventDefault()
      move(1)
    } else if (k === 'ArrowUp') {
      e.preventDefault()
      move(-1)
    } else if (k === 'Home' || k === 'End') {
      if (e.target === pop.search) return
      e.preventDefault()
      const list = pop.items.map((it, i) => (it.option.disabled ? -1 : i)).filter(i => i >= 0)
      if (list.length) setActive(k === 'Home' ? list[0] : list.at(-1), true)
    } else if (k === 'Enter' || (k === ' ' && e.target !== pop.search)) {
      e.preventDefault()
      const it = pop.items[active]
      if (it) choose(it.option)
    } else if (k === 'Tab') {
      // 焦点在弹层里的搜索框时，弹层一关搜索框就没了：先把焦点放回按钮，再让这次 Tab 照常往下走，免得焦点掉到 body、跑出弹窗
      close(e.target === pop.search)
    } else if (k.length === 1 && e.target !== pop.search) {
      // 直接打字：跳到以这些字开头的选项
      e.preventDefault()
      clearTimeout(typedTimer)
      typed += k.toLowerCase()
      typedTimer = setTimeout(() => (typed = ''), 700)
      const from = Math.max(active, 0)
      const order = [...pop.items.keys()].map(n => (from + (typed.length > 1 ? 0 : 1) + n) % pop.items.length)
      const hit = order.find(i => !pop.items[i].option.disabled && pop.items[i].text.toLowerCase().startsWith(typed))
      if (hit !== undefined) setActive(hit, true)
    }
  }

  btn.addEventListener('click', () => (pop ? close(true) : open()))
  btn.addEventListener('keydown', onKey)
  select.addEventListener('focus', () => btn.focus()) // 点 <label for> 之类会聚焦到原生下拉：转给自绘的按钮
  select.addEventListener('change', sync)

  // 程序里直接改 .value / .selectedIndex（不会触发 change）也要同步
  const proto = Object.getPrototypeOf(select)
  for (const prop of ['value', 'selectedIndex']) {
    const d = Object.getOwnPropertyDescriptor(proto, prop)
    if (d?.get && d.set)
      Object.defineProperty(select, prop, {
        configurable: true,
        get: () => d.get.call(select),
        set: v => {
          d.set.call(select, v)
          sync()
        }
      })
  }
  // 选项被重建、被禁用 / 隐藏
  const mo = new MutationObserver(sync)
  mo.observe(select, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'aria-label', 'label', 'selected'] })

  sync()
  if (hadFocus) btn.focus() // 弹窗一打开就把焦点给了原生下拉：转给按钮，免得键盘在看不见的原生下拉上乱选

  enhanced.set(select, {
    wrap,
    destroy() {
      close(false)
      mo.disconnect()
      wrap.remove()
      enhanced.delete(select)
    }
  })
}

/**
 * 盯着 root 下面的 <select>：现有的、之后新出现的（页面重画、弹窗）都换成自绘下拉；被删掉的把自绘的那一层也清掉。
 * 返回停止函数（顺便关掉打开着的弹出层）。
 */
export function watchSelects(root = document.body) {
  const scan = node => {
    if (!(node instanceof Element)) return
    if (node.matches('select')) enhanceSelect(node)
    for (const s of node.querySelectorAll('select')) enhanceSelect(s)
  }
  const sweep = () => {
    for (const [select, info] of [...enhanced]) if (!select.isConnected) info.destroy()
  }
  scan(root)
  const mo = new MutationObserver(records => {
    for (const r of records) for (const n of r.addedNodes) scan(n)
    if (records.some(r => r.removedNodes.length)) sweep()
  })
  mo.observe(root, { childList: true, subtree: true })
  return () => {
    mo.disconnect()
    for (const info of [...enhanced.values()]) info.destroy()
    document.querySelectorAll('.sel-pop').forEach(el => el.remove())
  }
}
