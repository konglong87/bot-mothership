/** 团队记忆的适用范围：小标签、勾选组、编辑器（团队记忆页 / 待批准 / 接力设置 / bot 详情共用）。 */
import { h } from './dom.js'
import { roleLabel, roleOptions } from './labels.js'

/** 常用的「端」标签（存的是 key，页面上给中文名）；自己写别的也行。 */
export const TAG_SUGGESTIONS = [
  ['backend', '后端'],
  ['web', 'Web 端'],
  ['app', 'App 端'],
  ['client', '客户端']
]
const TAG_NAMES = new Map(TAG_SUGGESTIONS)
export const tagLabel = key => TAG_NAMES.get(key) ?? key

export const scopeIsGlobal = s => !s || (!s.repos?.length && !s.tags?.length && !s.roles?.length)

/** 一行小标签：「全队」，或「仓库 g/app」「端 后端」「角色 开发」几枚（同一类里多个用「或」，类和类之间是「并且」）。 */
export function scopeChips(scope) {
  if (scopeIsGlobal(scope)) return h('span', { class: 'scope-chips' }, h('span', { class: 'scope-chip global', title: '没有限制，所有 bot 都会同步到' }, '全队'))
  const chip = (kind, cls, text) => h('span', { class: `scope-chip ${cls}`, title: kind }, h('i', null, kind), text)
  return h(
    'span',
    { class: 'scope-chips', 'data-scope': 'limited' },
    (scope.repos ?? []).map(r => chip('仓库', 'repo', r)),
    (scope.tags ?? []).map(t => chip('端', 'tag', tagLabel(t))),
    (scope.roles ?? []).map(r => chip('角色', 'role', roleLabel(r)))
  )
}

/** 一句话（筛选下拉、提示用）。 */
export function scopeText(scope) {
  if (scopeIsGlobal(scope)) return '全队'
  return [scope.repos?.length ? `仓库 ${scope.repos.join('、')}` : '', scope.tags?.length ? `端 ${scope.tags.map(tagLabel).join('、')}` : '', scope.roles?.length ? `角色 ${scope.roles.map(roleLabel).join('、')}` : ''].filter(Boolean).join(' · ')
}

/**
 * 一组可多选的小方块（复选框）。options: [[值, 显示]]；selected: 已选的值（不在 options 里的也会列出来）；
 * other：给了就多一个「其他…」输入框 + 添加按钮（addLabel），自己写的值马上变成一个选中的方块，check(值) 返回 null 才接受，否则返回错误文字。
 * 返回 { el, values() }。
 */
export function chipPicker({ name, options, selected = [], other, ariaLabel }) {
  const list = h('div', { class: 'chip-picker', role: 'group', 'aria-label': ariaLabel })
  const have = new Set()
  const add = (value, text, checked) => {
    if (have.has(value)) return
    have.add(value)
    const input = h('input', { type: 'checkbox', name, value })
    input.checked = checked
    list.insertBefore(h('label', { class: 'chip-check' }, input, h('span', null, text)), addRow ?? null)
  }
  let addRow = null
  let error = null
  if (other) {
    const id = `cp-${name}-${Math.random().toString(36).slice(2, 7)}`
    const input = h('input', { id, type: 'text', class: 'chip-add-input', autocomplete: 'off', placeholder: other.placeholder, 'aria-label': other.label })
    error = h('p', { class: 'chip-error', role: 'alert' })
    const commit = () => {
      const v = other.normalize ? other.normalize(input.value) : input.value.trim()
      if (!v) return
      const bad = other.check?.(v)
      if (bad) return void (error.textContent = bad)
      error.textContent = ''
      if (have.has(v)) {
        const box = [...list.querySelectorAll('input[type=checkbox]')].find(i => i.value === v)
        if (box) box.checked = true
      } else add(v, other.display ? other.display(v) : v, true)
      input.value = ''
      list.dispatchEvent(new Event('change', { bubbles: true }))
    }
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault()
        commit()
      }
    })
    addRow = h('span', { class: 'chip-add' }, input, h('button', { type: 'button', class: 'btn small', onclick: commit }, other.addLabel ?? '添加'))
    list.append(addRow)
  }
  for (const [value, text] of options) add(value, text, selected.includes(value))
  for (const value of selected) add(value, other?.display ? other.display(value) : value, true)
  const el = error ? h('div', { class: 'chip-picker-wrap' }, list, error) : list
  return { el, values: () => [...list.querySelectorAll('input[type=checkbox]')].filter(i => i.checked).map(i => i.value) }
}

const TAG_RE = /^[a-z0-9][a-z0-9_-]{0,19}$/
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/
export const tagOther = { label: '其他端标签', placeholder: '自己写一个，例如 ios', addLabel: '加标签', normalize: v => v.trim().toLowerCase(), check: v => (TAG_RE.test(v) ? null : '标签只含小写字母、数字、下划线、连字符，最长 20 个字'), display: tagLabel }
export const repoOther = { label: '其他仓库', placeholder: '仓库名，例如 group/example-app', addLabel: '加仓库', check: v => (REPO_RE.test(v) && !v.includes('..') ? null : '仓库名只含字母、数字、点、下划线、斜杠、连字符') }

/** 接力设置里选了哪些「端」标签用的输入（卡片里的一个字段）：常用的 + 自己写。 */
export const tagsInput = (selected, name = 'tags') => chipPicker({ name, options: TAG_SUGGESTIONS, selected, other: tagOther, ariaLabel: '仓库的端标签' })

/** 弹窗里选 / 加载可选项：接力设置里的仓库和标签。拿不到也不影响（只是少一些现成的方块）。 */
export async function loadScopeOptions(ctx) {
  let repos = []
  let tags = []
  try {
    const data = await ctx.api.get('settings/relay')
    repos = data.repos.map(r => r.repo)
    tags = [...new Set(data.repos.flatMap(r => r.tags ?? []))]
  } catch {
    /* 没有也行：可以直接写 */
  }
  await ctx.loadRoles?.()
  return { repos, tags }
}

/**
 * 适用范围编辑器：「全队」一个开关；关掉以后分仓库 / 端 / 角色三组勾选（同一组里选中任一个就算，组和组之间是「并且」）。
 * value：现有范围（null = 全队）；options：{ repos, tags }（loadScopeOptions 的结果）。
 * 返回 { el, value() }：value() 是 null（全队）或 { repos?, tags?, roles? }。
 */
export function scopeEditor({ value, options = {} }) {
  const cur = value ?? {}
  const global = h('input', { type: 'checkbox', name: 'scope-global' })
  global.checked = scopeIsGlobal(value)
  const repos = chipPicker({ name: 'scope-repos', options: (options.repos ?? []).map(r => [r, r]), selected: cur.repos ?? [], other: repoOther, ariaLabel: '适用的仓库' })
  const tagOptions = [...TAG_SUGGESTIONS, ...(options.tags ?? []).filter(t => !TAG_NAMES.has(t)).map(t => [t, t])]
  const tags = chipPicker({ name: 'scope-tags', options: tagOptions, selected: cur.tags ?? [], other: tagOther, ariaLabel: '适用的端' })
  const roles = chipPicker({ name: 'scope-roles', options: roleOptions(), selected: cur.roles ?? [], ariaLabel: '适用的角色' })
  const group = (title, hint, picker) => h('fieldset', { class: 'scope-group' }, h('legend', null, title, h('small', { class: 'muted' }, hint)), picker.el)
  const groups = h(
    'div',
    { class: 'scope-groups' },
    group('仓库', '选中任一个就算', repos),
    h('p', { class: 'scope-and muted' }, '并且'),
    group('端', '仓库带这个标签就算（标签在「接力设置」里给仓库加）', tags),
    h('p', { class: 'scope-and muted' }, '并且'),
    group('角色', '选中任一个就算', roles)
  )
  const el = h(
    'div',
    { class: 'scope-editor' },
    h('label', { class: 'scope-global' }, global, h('span', null, h('b', null, '全队'), h('small', { class: 'muted' }, '不限制：所有 bot 都会同步到这一条'))),
    groups,
    h('p', { class: 'muted small-text scope-help' }, '「仓库」和「端」合起来算一组条件（命中其中任何一个仓库、或带任一标签的仓库）；它和「角色」之间是「并且」。哪一类都不选 = 全队。没填的一类不限制。')
  )
  const sync = () => {
    groups.hidden = global.checked
  }
  global.addEventListener('change', sync)
  sync()
  return {
    el,
    value() {
      if (global.checked) return null
      const out = {}
      const r = repos.values()
      const t = tags.values()
      const ro = roles.values()
      if (r.length) out.repos = r
      if (t.length) out.tags = t
      if (ro.length) out.roles = ro
      return Object.keys(out).length ? out : null
    }
  }
}
