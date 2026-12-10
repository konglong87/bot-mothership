import { runAction } from '../actions.js'
import { h, timeEl } from '../dom.js'
import { authorLabel, opLabel } from '../labels.js'
import { loadScopeOptions, scopeChips, scopeEditor, scopeIsGlobal, scopeText } from '../scope.js'
import { asyncPanel, badge, button, dataTable, section } from '../ui.js'

/** 筛选下拉的选项：全部 / 只看全队 / 现有条目里出现过的每一个仓库、端、角色。 */
function filterOptions(current) {
  const seen = new Map()
  for (const e of current) {
    for (const r of e.scope?.repos ?? []) seen.set(`repo:${r}`, `仓库 ${r}`)
    for (const t of e.scope?.tags ?? []) seen.set(`tag:${t}`, scopeText({ tags: [t] }))
    for (const r of e.scope?.roles ?? []) seen.set(`role:${r}`, scopeText({ roles: [r] }))
  }
  return [['', '全部范围'], ['global', '只看全队的'], ...[...seen].sort(([a], [b]) => a.localeCompare(b))]
}

const matchesFilter = (e, f) => {
  if (!f) return true
  if (f === 'global') return scopeIsGlobal(e.scope)
  const [kind, value] = [f.slice(0, f.indexOf(':')), f.slice(f.indexOf(':') + 1)]
  return (e.scope?.[kind === 'repo' ? 'repos' : kind === 'tag' ? 'tags' : 'roles'] ?? []).includes(value)
}

export default {
  id: 'memory',
  title: '团队记忆',
  autoRefresh: false,
  mount(ctx, host) {
    const holder = h('div')
    let filter = ''
    let data = null

    async function editScope(e) {
      const options = await loadScopeOptions(ctx)
      const editor = scopeEditor({ value: e.scope ?? null, options })
      const done = await runAction(ctx, {
        title: `改 ${e.key} 的适用范围`,
        intro: '范围改窄以后，原来适用、现在不适用的 bot 会把这一条撤掉；改宽以后，新适用的 bot 会同步到。正文不变，会记一次修改（新的序号）。',
        content: h('div', { class: 'dialog-summary' }, h('p', null, h('strong', null, e.topic), ' ', h('code', null, e.key)), h('p', { class: 'memory-cell' }, e.text), editor.el),
        confirmLabel: '保存范围',
        path: `memory/entries/${encodeURIComponent(e.key)}`,
        method: 'patch',
        buildBody: () => ({ scope: editor.value() }),
        success: '已改，各 bot 会重新同步'
      })
      if (done) reload({ silent: true })
    }

    const reload = asyncPanel(holder, async () => {
      data = await ctx.api.get('memory/team')
      return render()
    })

    function render() {
      const { current, history } = data
      const shown = current.filter(e => matchesFilter(e, filter))
      const canEdit = ctx.admin?.canApproveMemory
      const filterSelect = h(
        'select',
        {
          'aria-label': '按适用范围筛选',
          onchange: ev => {
            filter = ev.target.value
            holder.replaceChildren(render())
          }
        },
        filterOptions(current).map(([v, t]) => h('option', { value: v, selected: v === filter }, t))
      )
      return h(
        'div',
        null,
        section(
          `当前生效（${shown.length}${shown.length === current.length ? '' : ` / ${current.length}`} 条）`,
          {
            intro: '各成员的 bot 已经同步到的团队记忆。每一条有「适用范围」：全队的所有 bot 都有；限了仓库 / 端 / 角色的，只同步给适用的 bot。新的内容在「待批准」里批准后才会出现在这里。',
            actions: h('span', { class: 'panel-actions-row' }, filterSelect, button('刷新', { onclick: () => reload() }))
          },
          dataTable(
            [
              { label: '编号', render: e => h('code', null, e.key), cls: 'nowrap' },
              { label: '主题', render: e => h('strong', null, e.topic) },
              { label: '适用范围', render: e => scopeChips(e.scope) },
              { label: '内容', render: e => h('div', { class: 'memory-cell' }, e.text) },
              { label: '作者', render: e => authorLabel(e.by) },
              { label: '批准', render: e => e.approvedBy },
              { label: '时间', render: e => timeEl(e.at, ctx.now()), cls: 'nowrap' },
              { label: '操作', cls: 'nowrap', render: e => button('改范围…', { disabled: !canEdit, title: canEdit ? undefined : '你不在团队记忆审批人名单里，不能改范围', onclick: () => editScope(e) }) }
            ],
            shown,
            { empty: filter ? '没有适用范围是这个的团队记忆' : '还没有团队记忆', hint: filter ? '换一个筛选看看。' : '成员写入、或你批准了 bot 的提议以后，生效的条目会出现在这里，按适用范围同步给各成员的 bot。' }
          )
        ),
        section(
          '变更历史',
          { intro: '每次新增、修改（包括改范围）、删除都是一行，从新到旧（最多 200 条）。' },
          dataTable(
            [
              { label: '#', render: e => String(e.seq), cls: 'num' },
              { label: '操作', render: e => badge(opLabel(e.op), e.op === 'remove' ? 'bad' : e.op === 'replace' ? 'warn' : 'info') },
              { label: '编号 / 主题', cls: 'nowrap', render: e => h('div', null, h('code', null, e.key), h('div', { class: 'muted' }, e.topic)) },
              { label: '适用范围', render: e => (e.op === 'remove' ? h('span', { class: 'muted' }, '—') : scopeChips(e.scope)) },
              { label: '内容', render: e => (e.op === 'remove' ? h('span', { class: 'muted' }, '（已删除）') : h('div', { class: 'memory-cell' }, e.text)) },
              { label: '提议 / 批准', render: e => h('div', null, authorLabel(e.by), e.via ? h('div', { class: 'muted' }, `经 ${e.via}`) : null, h('div', { class: 'muted' }, `批准：${e.approvedBy}`)) },
              { label: '时间', render: e => timeEl(e.at, ctx.now()) }
            ],
            history,
            { empty: '还没有变更' }
          )
        )
      )
    }
    host.append(holder)
    return { refresh: opts => reload(opts) }
  }
}
