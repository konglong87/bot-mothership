import { runAction } from '../actions.js'
import { h, timeEl } from '../dom.js'
import { authorLabel, opLabel } from '../labels.js'
import { loadScopeOptions, scopeChips, scopeEditor, scopeIsGlobal, scopeText } from '../scope.js'
import { asyncPanel, badge, button, dataTable, emptyCard, pageHead, statTiles } from '../ui.js'

const KINDS = [
  ['', '全部'],
  ['global', '全队'],
  ['repo', '仓库'],
  ['tag', '端'],
  ['role', '角色']
]
const SCOPE_KEY = { repo: 'repos', tag: 'tags', role: 'roles' }

/** 第二个下拉的选项：现有条目里出现过的每一个仓库 / 端 / 角色。 */
function valueOptions(kind, current) {
  const seen = new Map()
  for (const e of current) {
    for (const v of e.scope?.[SCOPE_KEY[kind]] ?? []) seen.set(v, kind === 'repo' ? v : scopeText({ [SCOPE_KEY[kind]]: [v] }).replace(/^(端|角色) /, ''))
  }
  return [['', `全部${KINDS.find(([k]) => k === kind)[1]}`], ...[...seen].sort(([a], [b]) => a.localeCompare(b))]
}

/** filter: { kind, value }；kind 空 = 不筛；global = 只看全队的；repo / tag / role = 限了这一类的（再选了具体的值就只要含它的）。 */
const matches = (e, f) => {
  if (!f.kind) return true
  if (f.kind === 'global') return scopeIsGlobal(e.scope)
  const list = e.scope?.[SCOPE_KEY[f.kind]] ?? []
  return f.value ? list.includes(f.value) : list.length > 0
}

const WEEK_MS = 7 * 86_400_000

/** 变更历史一条的摘要（只写摘要，不写正文）：改了什么。older = 同一编号更早的一版。 */
function summaryOf(e, older) {
  if (e.op === 'add') return `新增 ${e.key}「${e.topic}」· 适用 ${scopeText(e.scope)}`
  if (e.op === 'remove') return `删除 ${e.key}「${e.topic}」`
  if (older && JSON.stringify(older.scope ?? null) !== JSON.stringify(e.scope ?? null)) return `修改 ${e.key}「${e.topic}」· 范围：${scopeText(older.scope)} → ${scopeText(e.scope)}`
  return `修改 ${e.key}「${e.topic}」${older && older.topic !== e.topic ? `· 主题改了（原来「${older.topic}」）` : '· 内容有修改'}`
}
const OP_ICON = { add: '＋', replace: '✎', remove: '✕' }

export default {
  id: 'memory',
  title: '团队记忆',
  autoRefresh: false,
  mount(ctx, host) {
    const holder = h('div')
    const filter = { kind: '', value: '' }
    let data = null
    let pendingCount = 0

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
      const [team, proposals] = await Promise.all([ctx.api.get('memory/team'), ctx.api.get('memory/proposals').catch(() => ({ proposals: [] }))])
      data = team
      pendingCount = proposals.proposals.length
      return render()
    })

    const repaint = () => holder.replaceChildren(render())

    function segmented() {
      return h(
        'div',
        { class: 'segmented', role: 'radiogroup', 'aria-label': '按范围筛选' },
        KINDS.map(([k, text]) =>
          h(
            'button',
            {
              type: 'button',
              role: 'radio',
              class: 'seg-btn',
              'data-seg': 'scope',
              'data-value': k,
              'aria-checked': String(k === filter.kind),
              onclick: () => {
                filter.kind = k
                filter.value = ''
                repaint()
              }
            },
            text
          )
        )
      )
    }

    function render() {
      const { current, history } = data
      const shown = current.filter(e => matches(e, filter))
      const canEdit = ctx.admin?.canApproveMemory
      const nowMs = ctx.now()
      const weekChanges = history.filter(e => nowMs - Date.parse(e.at) <= WEEK_MS).length
      const valueSelect =
        filter.kind && filter.kind !== 'global'
          ? h(
              'select',
              {
                'aria-label': '具体的仓库 / 端 / 角色',
                onchange: ev => {
                  filter.value = ev.target.value
                  repaint()
                }
              },
              valueOptions(filter.kind, current).map(([v, t]) => h('option', { value: v, selected: v === filter.value }, t))
            )
          : null

      const tiles = statTiles([
        { label: '生效中', value: current.length },
        { label: '待批准', value: pendingCount, href: '#/pending', tone: pendingCount ? 'warn' : '', title: '点了去「待批准」页处理' },
        { label: '本周变更', value: weekChanges }
      ])

      const list = current.length
        ? shown.length
          ? dataTable(
              [
                { label: '编号', render: e => h('code', null, e.key), cls: 'nowrap' },
                { label: '标题', render: e => h('div', null, h('strong', null, e.topic), h('div', { class: 'memory-cell muted small-text clamp-2', title: e.text }, e.text)) },
                { label: '范围', render: e => scopeChips(e.scope) },
                { label: '谁、什么时候改的', render: e => h('div', null, authorLabel(e.by), h('div', { class: 'muted small-text' }, timeEl(e.at, ctx.now()))) },
                { label: '操作', cls: 'nowrap', render: e => button('改范围…', { disabled: !canEdit, title: canEdit ? undefined : '你不在团队记忆审批人名单里，不能改范围', onclick: () => editScope(e) }) }
              ],
              shown
            )
          : emptyCard({
              icon: 'memory',
              text: '没有适用范围是这个的团队记忆',
              hint: '换一个范围看看。',
              actionLabel: '看全部',
              onAction: () => {
                filter.kind = ''
                filter.value = ''
                repaint()
              }
            })
        : emptyCard({ icon: 'memory', text: '还没有团队记忆', hint: '成员写入、或你批准了 bot 的提议以后，生效的条目会出现在这里，按适用范围同步给各成员的 bot。', actionLabel: pendingCount ? `去批准（${pendingCount} 条待批准）` : '去「待批准」看看', href: '#/pending' })

      const timeline = history.length
        ? h(
            'ol',
            { class: 'timeline' },
            history.map((e, i) => {
              const older = history.slice(i + 1).find(x => x.key === e.key && x.op !== 'remove')
              return h(
                'li',
                { class: `timeline-item ${e.op}`, 'data-op': e.op },
                h('span', { class: 'timeline-icon', 'aria-label': opLabel(e.op), title: opLabel(e.op) }, OP_ICON[e.op] ?? '·'),
                h('div', { class: 'timeline-body' }, h('div', { class: 'timeline-text' }, badge(opLabel(e.op), e.op === 'remove' ? 'bad' : e.op === 'replace' ? 'warn' : 'info'), ' ', summaryOf(e, older)), h('div', { class: 'muted small-text' }, authorLabel(e.by), e.via ? ` · 经 ${e.via}` : '', ` · 批准：${e.approvedBy} · `, timeEl(e.at, ctx.now()), ` · #${e.seq}`))
              )
            })
          )
        : emptyCard({ icon: 'memory', text: '还没有变更' })

      return h(
        'div',
        null,
        tiles,
        h(
          'section',
          { class: 'panel' },
          h('div', { class: 'panel-head' }, h('h2', null, `当前生效（${shown.length}${shown.length === current.length ? '' : ` / ${current.length}`} 条）`), h('div', { class: 'panel-actions' }, h('span', { class: 'panel-actions-row' }, segmented(), valueSelect))),
          h('p', { class: 'muted intro' }, '各成员的 bot 已经同步到的团队记忆。每一条有「适用范围」：全队的所有 bot 都有；限了仓库 / 端 / 角色的，只同步给适用的 bot。新的内容在「待批准」里批准后才会出现在这里。'),
          list
        ),
        h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h2', null, '变更历史')), h('p', { class: 'muted intro' }, '每次新增、修改（包括改范围）、删除都是一条，从新到旧（最多 200 条）；这里只写摘要，不写正文。'), timeline)
      )
    }
    host.append(pageHead({ title: '团队记忆', intro: '全队共享的规则和约定，按适用范围同步给各成员的 bot。', actions: button('刷新', { onclick: () => reload() }) }), holder)
    return { refresh: opts => reload(opts) }
  }
}
