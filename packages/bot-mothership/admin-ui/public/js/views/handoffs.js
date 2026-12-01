import { h, qs, timeEl } from '../dom.js'
import { HANDOFF_STATES, actorLabel, handoffStateLabel, roleLabel } from '../labels.js'
import { asyncPanel, badge, button, emptyState, filterBar } from '../ui.js'

const tone = s => ({ done: 'ok', failed: 'bad', blocked: 'warn', cancelled: 'muted', needs_review: 'info', in_review: 'info' })[s] ?? 'info'

export default {
  id: 'handoffs',
  title: '交接',
  autoRefresh: false,
  mount(ctx, host) {
    let reload = () => {}
    const resultHost = h('div', { class: 'results' })
    const filters = filterBar(
      [
        { name: 'workItem', label: '工作项', placeholder: '例如 REQ-0008' },
        { name: 'state', label: '状态', type: 'select', options: [['', '全部'], ...HANDOFF_STATES.map(s => [s, handoffStateLabel(s)])] }
      ],
      () => reload(),
      { extra: button('刷新', { onclick: () => reload() }) }
    )

    reload = asyncPanel(resultHost, async () => {
      const { handoffs } = await ctx.api.get(`handoffs${qs(filters.values())}`)
      if (!handoffs.length) return emptyState('没有符合条件的交接', '需求、设计、开发、评审之间的交接推进以后会列在这里；换个筛选条件试试。')
      return h(
        'div',
        { class: 'items' },
        handoffs.map(ho =>
          h(
            'article',
            { class: 'card item' },
            h('div', { class: 'item-head' }, h('code', null, ho.id), badge(handoffStateLabel(ho.state), tone(ho.state)), h('strong', null, ho.workItem), h('span', { class: 'muted' }, `第 ${ho.round} 轮 · 更新于 `), timeEl(ho.updatedAt, ctx.now())),
            h(
              'dl',
              { class: 'facts' },
              h('dt', null, '承办'),
              h('dd', null, `${actorLabel(ho.assignee)}${ho.assignee.role ? `（${roleLabel(ho.assignee.role)}）` : ''}`),
              h('dt', null, '发起'),
              h('dd', null, actorLabel(ho.createdBy), ' · ', timeEl(ho.createdAt, ctx.now())),
              ho.mr ? [h('dt', null, 'MR'), h('dd', null, ho.mr)] : null
            ),
            h(
              'details',
              null,
              h('summary', null, `状态历史（${ho.history.length} 步）`),
              h('ol', { class: 'history' }, ho.history.map(t => h('li', null, timeEl(t.at, ctx.now()), ' ', t.from ? `${handoffStateLabel(t.from)} → ` : '创建 → ', h('strong', null, handoffStateLabel(t.to)), ` · ${actorLabel(t.by)} · ${t.reason}`, t.artifactRefs?.length ? h('span', { class: 'muted' }, ` · ${t.artifactRefs.join('、')}`) : null)))
            )
          )
        )
      )
    })
    host.append(filters.el, resultHost)
    return { refresh: opts => reload(opts) }
  }
}
