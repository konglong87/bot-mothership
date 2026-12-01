import { h, timeEl } from '../dom.js'
import { authorLabel, opLabel } from '../labels.js'
import { asyncPanel, badge, button, dataTable, section } from '../ui.js'

export default {
  id: 'memory',
  title: '团队记忆',
  autoRefresh: false,
  mount(ctx, host) {
    const holder = h('div')
    const reload = asyncPanel(holder, async () => {
      const { current, history } = await ctx.api.get('memory/team')
      return h(
        'div',
        null,
        section(
          `当前生效（${current.length} 条）`,
          { intro: '各成员的 bot 已经同步到的团队记忆。新的内容在「待批准」里批准后才会出现在这里。', actions: button('刷新', { onclick: () => reload() }) },
          dataTable(
            [
              { label: '编号', render: e => h('code', null, e.key) },
              { label: '主题', render: e => h('strong', null, e.topic) },
              { label: '内容', render: e => h('div', { class: 'memory-cell' }, e.text) },
              { label: '作者', render: e => authorLabel(e.by) },
              { label: '批准', render: e => e.approvedBy },
              { label: '时间', render: e => timeEl(e.at, ctx.now()) }
            ],
            current,
            { empty: '还没有团队记忆', hint: '成员写入、或你批准了 bot 的提议以后，生效的条目会出现在这里，所有成员的 bot 都会同步到。' }
          )
        ),
        section(
          '变更历史',
          { intro: '每次新增、修改、删除都是一行，从新到旧（最多 200 条）。' },
          dataTable(
            [
              { label: '#', render: e => String(e.seq), cls: 'num' },
              { label: '操作', render: e => badge(opLabel(e.op), e.op === 'remove' ? 'bad' : e.op === 'replace' ? 'warn' : 'info') },
              { label: '编号 / 主题', render: e => h('div', null, h('code', null, e.key), h('div', { class: 'muted' }, e.topic)) },
              { label: '内容', render: e => (e.op === 'remove' ? h('span', { class: 'muted' }, '（已删除）') : h('div', { class: 'memory-cell' }, e.text)) },
              { label: '提议 / 批准', render: e => h('div', null, authorLabel(e.by), e.via ? h('div', { class: 'muted' }, `经 ${e.via}`) : null, h('div', { class: 'muted' }, `批准：${e.approvedBy}`)) },
              { label: '时间', render: e => timeEl(e.at, ctx.now()) }
            ],
            history,
            { empty: '还没有变更' }
          )
        )
      )
    })
    host.append(holder)
    return { refresh: opts => reload(opts) }
  }
}
