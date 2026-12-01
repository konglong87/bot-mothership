import { h, qs, timeAbs } from '../dom.js'
import { KINDS, MESSAGE_STATUSES, kindLabel, messageStatusLabel } from '../labels.js'
import { asyncPanel, badge, button, dataTable, filterBar } from '../ui.js'
import { botTag, viewMessageBody } from './shared.js'

const tone = s => ({ pending: 'warn', claimed: 'info', acked: 'ok', dead: 'bad', expired: 'muted' })[s] ?? 'muted'

const WINDOWS = [
  ['', '全部时间'],
  ['1h', '最近 1 小时'],
  ['today', '今天'],
  ['24h', '最近 24 小时'],
  ['7d', '最近 7 天']
]

export default {
  id: 'messages',
  title: '消息',
  autoRefresh: false,
  mount(ctx, host) {
    const resultHost = h('div', { class: 'results' })
    const botList = h('datalist', { id: 'msg-bots' })
    let reload = () => {}

    const sinceOf = key => {
      const nowMs = ctx.now()
      if (key === '1h') return new Date(nowMs - 3_600_000).toISOString()
      if (key === '24h') return new Date(nowMs - 86_400_000).toISOString()
      if (key === '7d') return new Date(nowMs - 7 * 86_400_000).toISOString()
      if (key === 'today') return ctx.overview?.today?.since ?? new Date(new Date(nowMs).setHours(0, 0, 0, 0)).toISOString()
      return ''
    }

    const filters = filterBar(
      [
        { name: 'bot', label: 'bot（发或收）', placeholder: 'bot id', list: 'msg-bots' },
        { name: 'workItem', label: '工作项', placeholder: '例如 REQ-0008' },
        { name: 'kind', label: '种类', type: 'select', options: [['', '全部'], ...KINDS.map(k => [k, kindLabel(k)])] },
        { name: 'status', label: '状态', type: 'select', options: [['', '全部'], ...MESSAGE_STATUSES.map(s => [s, messageStatusLabel(s)])] },
        { name: 'window', label: '时间', type: 'select', options: WINDOWS }
      ],
      () => reload(),
      { extra: button('刷新', { onclick: () => reload() }) }
    )

    const viewBody = m => viewMessageBody(ctx, m)

    const rowsTable = rows =>
      dataTable(
        [
          { label: '时间', render: m => h('div', null, timeAbs(m.createdAt, ctx.now()), h('div', { class: 'muted small-text' }, m.id)), cls: 'nowrap' },
          { label: '谁 → 谁', render: m => h('div', null, botTag(ctx, m.sender), ' → ', botTag(ctx, m.recipient)) },
          { label: '种类', render: m => kindLabel(m.kind), cls: 'nowrap' },
          { label: '工作项', render: m => m.workItem ?? h('span', { class: 'muted' }, '—'), cls: 'nowrap' },
          { label: '跳数', render: m => String(m.hop), cls: 'num' },
          { label: '状态', render: m => h('div', null, badge(messageStatusLabel(m.status), tone(m.status)), m.lastError ? h('div', { class: 'muted small-text' }, m.lastError) : null) },
          { label: '投递', render: m => `${m.attempts} 次`, cls: 'nowrap' },
          { label: '正文', render: m => h('div', { class: 'row-actions' }, button('看正文…', { onclick: () => viewBody(m) }), h('span', { class: 'muted small-text' }, `${m.bodyChars} 字`)), cls: 'nowrap' }
        ],
        rows,
        { empty: '没有符合条件的消息', hint: '换个筛选条件试试；bot 之间有来往（问询、交接、通知）或你发了周知以后，这里就会出现。' }
      )

    reload = asyncPanel(resultHost, async () => {
      const v = filters.values()
      const base = { bot: v.bot, workItem: v.workItem, kind: v.kind, status: v.status, since: sinceOf(v.window), limit: 50 }
      const all = []
      let next = null
      const first = await ctx.api.get(`messages${qs(base)}`)
      all.push(...first.messages)
      next = first.next
      const wrap = h('div')
      const paint = () => {
        const tail = next !== null ? h('div', { class: 'more' }, button('加载更多', { onclick: loadMore })) : all.length ? h('p', { class: 'muted foot' }, `共 ${all.length} 条，没有更多了。列表里只有元数据，看正文要填理由。`) : null
        wrap.replaceChildren(...[rowsTable(all), tail].filter(Boolean)) // replaceChildren(null) 会把 null 当文字显示出来
      }
      async function loadMore(e) {
        e.currentTarget.disabled = true
        try {
          const page = await ctx.api.get(`messages${qs({ ...base, before: next })}`)
          all.push(...page.messages)
          next = page.next
        } catch (err) {
          ctx.toast(err.message, 'bad')
        }
        paint()
      }
      paint()
      return wrap
    })

    // 名录里的 bot id 做成输入提示（拿不到就算了）
    ctx.api.get('bots').then(({ bots }) => botList.append(...bots.map(b => h('option', { value: b.id }, b.displayName || b.id)))).catch(() => {})

    host.append(filters.el, botList, resultHost)
    return { refresh: opts => reload(opts) }
  }
}
