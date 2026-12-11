/** 页面共用的小组件：徽标、表格、加载 / 出错面板、筛选条、弹窗。 */
import { append, clear, h } from './dom.js'
import { navIcon } from './icons.js'

export function badge(text, tone = 'muted', title) {
  return h('span', { class: `badge ${tone}`, title }, text)
}

/** 空状态：一句说明，加一句「接下来可以做什么」的引导（hint 可以是文字或节点）。 */
export const emptyState = (text, hint) => h('p', { class: 'empty' }, text, hint ? h('span', { class: 'empty-hint' }, hint) : null)

/** 页头：左边标题加一句说明，右边是这页的主按钮。 */
export const pageHead = ({ title, intro, actions }) =>
  h('header', { class: 'page-head' }, h('div', { class: 'page-head-text' }, h('h2', { class: 'page-title' }, title), intro ? h('p', { class: 'muted' }, intro) : null), actions ? h('div', { class: 'page-head-actions' }, actions) : null)

/** 一排小数字：[{ label, value, tone?, href?, title? }]；有 href 的整块能点。 */
export const statTiles = items =>
  h(
    'div',
    { class: 'stat-tiles' },
    items.map(i => h(i.href ? 'a' : 'div', { class: `stat-tile${i.tone ? ` ${i.tone}` : ''}`, ...(i.href ? { href: i.href } : {}), title: i.title }, h('strong', { class: 'stat-value' }, String(i.value)), h('span', { class: 'stat-label' }, i.label)))
  )

/** 空状态：图标 + 一句说明 + 去做什么的按钮（action 是 button 的 onclick，或 href）。 */
export const emptyCard = ({ icon, text, hint, actionLabel, onAction, href }) =>
  h(
    'div',
    { class: 'empty-card' },
    icon ? navIcon(icon) : null,
    h('p', { class: 'empty-card-text' }, text),
    hint ? h('p', { class: 'muted small-text' }, hint) : null,
    actionLabel ? (href ? h('a', { class: 'btn primary small', href }, actionLabel) : button(actionLabel, { tone: 'primary', onclick: onAction })) : null
  )

let panelHook = null
/** 外壳登记：任何面板成功加载 / 刷新后调用一次（顶栏「已更新于」靠它）。 */
export const onPanelLoaded = fn => {
  panelHook = fn
}

export function section(title, { actions, intro } = {}, ...children) {
  return h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h2', null, title), actions ? h('div', { class: 'panel-actions' }, actions) : null), intro ? h('p', { class: 'muted intro' }, intro) : null, ...children)
}

/** columns: [{ label, render(row, index) → 节点 | 文字, cls }]；窄屏时每行变成一张卡片，td 的 data-label 当小标题。 */
export function dataTable(columns, rows, { empty = '没有数据', hint } = {}) {
  if (rows.length === 0) return emptyState(empty, hint)
  return h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      { class: 'data' },
      h('thead', null, h('tr', null, columns.map(c => h('th', { class: c.cls }, c.label)))),
      h('tbody', null, rows.map((row, i) => h('tr', null, columns.map(c => h('td', { class: c.cls, 'data-label': c.label }, c.render(row, i))))))
    )
  )
}

export function button(label, { onclick, tone = '', small = true, title, disabled } = {}) {
  return h('button', { type: 'button', class: `btn ${tone} ${small ? 'small' : ''}`.trim(), onclick, title, disabled }, label)
}

export function errorPanel(error, onRetry) {
  return h('div', { class: 'error-panel', role: 'alert' }, h('p', null, error?.message ?? String(error)), onRetry ? button('重试', { onclick: onRetry }) : null)
}

/** 往 host 里加载内容：先显示「加载中」，成功换成 loader() 返回的节点，失败显示错误和「重试」。返回 reload()。 */
export function asyncPanel(host, loader, { quiet = false } = {}) {
  let seq = 0
  async function reload({ silent = false } = {}) {
    const mine = ++seq
    if (!silent && !quiet) clear(host).append(h('p', { class: 'loading', role: 'status' }, '加载中…'))
    try {
      const content = await loader()
      if (mine !== seq) return
      clear(host)
      append(host, [content])
      panelHook?.()
    } catch (error) {
      if (mine !== seq) return
      if (silent) return // 静默刷新失败就保留旧内容，下一次再试
      clear(host).append(errorPanel(error, () => reload()))
    }
  }
  reload()
  return reload
}

/**
 * 筛选条：fields = [{ name, label, type?: 'text' | 'select', options?: [[值, 文字]], value?, placeholder?, list? }]
 * onApply(values) 在点「查询」或回车时调用。返回 { el, values() }。
 */
export function filterBar(fields, onApply, { extra } = {}) {
  const controls = fields.map(f => {
    const id = `f-${f.name}-${Math.random().toString(36).slice(2, 7)}`
    const input =
      f.type === 'select'
        ? h('select', { id, name: f.name }, f.options.map(([value, text]) => h('option', { value }, text)))
        : h('input', { id, name: f.name, type: 'text', placeholder: f.placeholder, autocomplete: 'off', list: f.list })
    if (f.value !== undefined) input.value = f.value
    return { f, input, el: h('label', { class: 'filter', for: id }, h('span', null, f.label), input) }
  })
  const values = () => Object.fromEntries(controls.map(c => [c.f.name, c.input.value.trim()]))
  const el = h(
    'form',
    {
      class: 'filter-bar',
      onsubmit: e => {
        e.preventDefault()
        onApply(values())
      }
    },
    controls.map(c => c.el),
    h('div', { class: 'filter-actions' }, h('button', { type: 'submit', class: 'btn primary small' }, '查询'), extra)
  )
  return { el, values }
}

// ---------- 弹窗 ----------

let openCount = 0
export const isDialogOpen = () => openCount > 0

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]):not([data-sel-native]), textarea:not([disabled])'

function mount(dialogEl, { onCancel }) {
  const previous = document.activeElement
  const overlay = h('div', { class: 'overlay' }, dialogEl)
  overlay.addEventListener('mousedown', e => {
    if (e.target === overlay) onCancel()
  })
  overlay.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      onCancel()
    } else if (e.key === 'Tab') {
      const items = [...dialogEl.querySelectorAll(FOCUSABLE)]
      if (items.length === 0) return
      const first = items[0]
      const last = items[items.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
  })
  document.body.append(overlay)
  openCount++
  return () => {
    overlay.remove()
    openCount--
    if (previous instanceof HTMLElement) previous.focus()
  }
}

/**
 * 表单弹窗。
 * fields: [{ name, label, type?: 'text'|'textarea'|'select', value?, required?, minLength?, options?: [[值, 文字]], hint?, showWhen?: values => boolean }]
 * showWhen：根据别的字段的值决定这一项显不显示；不显示的不检查必填，提交时是空字符串。
 * typeToConfirm: 要求管理员原样输入这段字才能点确认（危险操作的二次确认）。
 * submit(values)：确认后调用；抛错会把错误显示在弹窗里（弹窗不关，可以改了再试）。
 * 返回 Promise：成功是 `{ result }`（result 是 submit 的返回值），取消是 `null`。
 */
export function openDialog({ title, intro, content, fields = [], confirmLabel = '确认', cancelLabel = '取消', danger = false, typeToConfirm, submit }) {
  return new Promise(resolve => {
    const titleId = `dlg-${Math.random().toString(36).slice(2, 8)}`
    const inputs = fields.map(f => {
      const id = `${titleId}-${f.name}`
      let input
      if (f.type === 'select') input = h('select', { id, name: f.name }, f.options.map(([value, text]) => h('option', { value }, text)))
      else if (f.type === 'textarea') input = h('textarea', { id, name: f.name, rows: 3, maxlength: f.maxLength ?? 500 })
      else input = h('input', { id, name: f.name, type: 'text', autocomplete: 'off', maxlength: f.maxLength ?? 200 })
      if (f.value !== undefined) input.value = f.value
      return { f, input, el: h('div', { class: 'field' }, h('label', { for: id }, f.label, f.required ? h('b', { class: 'req', title: '必填' }, ' *') : null), input, f.hint ? h('small', { class: 'muted' }, f.hint) : null) }
    })
    const confirmInput = typeToConfirm ? h('input', { id: `${titleId}-confirm`, name: '__confirm', type: 'text', autocomplete: 'off' }) : null
    const error = h('p', { class: 'form-error', role: 'alert' })
    const okButton = h('button', { type: 'submit', class: `btn ${danger ? 'danger' : 'primary'}` }, confirmLabel)
    const cancelButton = h('button', { type: 'button', class: 'btn' }, cancelLabel)

    const raw = () => Object.fromEntries(inputs.map(i => [i.f.name, i.input.value.trim()]))
    const shown = i => !i.f.showWhen || i.f.showWhen(raw())
    const values = () => Object.fromEntries(inputs.map(i => [i.f.name, shown(i) ? i.input.value.trim() : '']))
    const valid = () => {
      for (const i of inputs) {
        if (!shown(i)) continue
        const { f, input } = i
        const v = input.value.trim()
        if (f.required && v === '') return false
        if (f.minLength && [...v].length < f.minLength) return false
      }
      return !confirmInput || confirmInput.value.trim() === typeToConfirm
    }
    const refresh = () => {
      for (const i of inputs) if (i.f.showWhen) i.el.hidden = !shown(i)
      okButton.disabled = !valid()
    }

    let busy = false
    const form = h(
      'form',
      {
        class: 'dialog-form',
        novalidate: true,
        onsubmit: async e => {
          e.preventDefault()
          if (busy || !valid()) return
          busy = true
          okButton.disabled = true
          okButton.textContent = '处理中…'
          error.textContent = ''
          try {
            const result = submit ? await submit(values()) : values()
            close()
            resolve({ result })
          } catch (err) {
            error.textContent = err?.message ?? String(err)
            okButton.textContent = confirmLabel
            busy = false
            refresh()
          }
        }
      },
      inputs.map(i => i.el),
      confirmInput ? h('div', { class: 'field confirm-field' }, h('label', { for: confirmInput.id }, '请输入「', h('b', null, typeToConfirm), '」确认'), confirmInput) : null,
      error,
      h('div', { class: 'actions' }, cancelButton, okButton)
    )
    form.addEventListener('input', refresh)
    form.addEventListener('change', refresh)

    const dialogEl = h(
      'div',
      { class: `dialog ${danger ? 'danger' : ''}`.trim(), role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      h('h2', { id: titleId }, title),
      intro ? (typeof intro === 'string' ? h('p', { class: 'intro' }, intro) : intro) : null,
      content ?? null,
      form
    )
    const cancel = () => {
      if (busy) return
      close()
      resolve(null)
    }
    const close = mount(dialogEl, { onCancel: cancel })
    cancelButton.addEventListener('click', cancel)
    refresh()
    ;(inputs[0]?.input ?? confirmInput ?? okButton).focus()
  })
}

/** 只读弹窗（看消息正文、操作结果）。 */
export function infoDialog({ title, intro, content, closeLabel = '关闭' }) {
  return new Promise(resolve => {
    const titleId = `dlg-${Math.random().toString(36).slice(2, 8)}`
    const closeButton = h('button', { type: 'button', class: 'btn primary' }, closeLabel)
    const dialogEl = h('div', { class: 'dialog wide', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId }, h('h2', { id: titleId }, title), intro ? h('p', { class: 'intro' }, intro) : null, content ?? null, h('div', { class: 'actions' }, closeButton))
    const done = () => {
      close()
      resolve()
    }
    const close = mount(dialogEl, { onCancel: done })
    closeButton.addEventListener('click', done)
    closeButton.focus()
  })
}
