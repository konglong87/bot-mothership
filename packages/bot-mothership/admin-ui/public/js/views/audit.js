import { fmtTime, h, qs } from '../dom.js'
import { actorLabel } from '../labels.js'
import { asyncPanel, badge, button, dataTable, filterBar } from '../ui.js'

const SKIP = new Set(['at', 'kind', 'actor', 'admin', 'client'])
const WINDOWS = [
  ['', '全部时间'],
  ['1h', '最近 1 小时'],
  ['today', '今天'],
  ['24h', '最近 24 小时'],
  ['7d', '最近 7 天']
]

/** 审计条目里除了固定字段之外的内容，压成一行 key=value，给人扫一眼。 */
export function detailText(entry) {
  const parts = []
  for (const [k, v] of Object.entries(entry)) {
    if (SKIP.has(k)) continue
    parts.push(`${k}=${typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)}`)
  }
  return parts.join('  ')
}

export default {
  id: 'audit',
  title: '审计',
  autoRefresh: false,
  mount(ctx, host, arg) {
    const resultHost = h('div', { class: 'results' })
    let reload = () => {}
    let kinds = []
    let filters
    // #/audit/settings：设置页的「修改历史」，事件类型一开始就选在「设置的改动」
    const presetKind = arg === 'settings' ? 'admin.settings.updated' : ''
    let pending = presetKind

    const sinceOf = key => {
      const nowMs = ctx.now()
      if (key === '1h') return new Date(nowMs - 3_600_000).toISOString()
      if (key === '24h') return new Date(nowMs - 86_400_000).toISOString()
      if (key === '7d') return new Date(nowMs - 7 * 86_400_000).toISOString()
      if (key === 'today') return ctx.overview?.today?.since ?? new Date(new Date(nowMs).setHours(0, 0, 0, 0)).toISOString()
      return ''
    }

    const build = () => {
      const keepKind = filters?.values().kind ?? ''
      const next = filterBar(
        [
          { name: 'actor', label: 'bot / 人 / 管理员', placeholder: '名字或 id' },
          { name: 'kind', label: '事件类型', type: 'select', options: [['', '全部'], ...kinds.map(k => [k, k])], value: keepKind },
          { name: 'window', label: '时间', type: 'select', options: WINDOWS },
          { name: 'limit', label: '最多显示', type: 'select', options: [['100', '100 条'], ['200', '200 条'], ['500', '500 条']] }
        ],
        () => reload(),
        { extra: button('刷新', { onclick: () => reload() }) }
      )
      if (filters) filters.el.replaceWith(next.el)
      filters = next
      return next.el
    }

    host.append(build(), resultHost)
    reload = asyncPanel(resultHost, async () => {
      const v = filters.values()
      const { entries, kinds: got } = await ctx.api.get(`audit${qs({ actor: v.actor, kind: v.kind || pending, since: sinceOf(v.window), limit: v.limit || 100 })}`)
      const seen = presetKind && !got.includes(presetKind) ? [...got, presetKind].sort() : got
      if (JSON.stringify(seen) !== JSON.stringify(kinds)) {
        // 事件类型下拉要用库里出现过的类型；换了就重建筛选条（保留已选的）
        const keep = filters.values()
        if (pending && !keep.kind) keep.kind = pending
        kinds = seen
        build()
        const form = filters.el
        for (const [name, value] of Object.entries(keep)) {
          const input = form.querySelector(`[name="${name}"]`)
          if (input) input.value = value
        }
      }
      pending = ''
      return h(
        'div',
        null,
        dataTable(
          [
            { label: '时间', render: e => h('span', { title: e.at }, fmtTime(e.at)), cls: 'nowrap' },
            { label: '事件', render: e => (e.kind.startsWith('admin.') ? badge(e.kind, 'warn') : h('code', null, e.kind)) },
            { label: '发起人', render: e => actorLabel(e.actor) },
            { label: '管理员', render: e => e.admin ?? h('span', { class: 'muted' }, '—') },
            { label: '详情', render: e => h('div', { class: 'audit-detail', title: detailText(e) }, detailText(e)) }
          ],
          entries,
          { empty: '没有符合条件的审计记录', hint: '放宽时间范围，或清掉 bot / 事件类型的筛选再查。管理员的每个操作都会记在这里。' }
        ),
        entries.length ? h('p', { class: 'muted foot' }, `显示了最近 ${entries.length} 条。`) : null
      )
    })
    return { refresh: opts => reload(opts) }
  }
}
