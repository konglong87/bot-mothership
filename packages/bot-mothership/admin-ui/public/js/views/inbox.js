import { runAction } from '../actions.js'
import { h, timeEl } from '../dom.js'
import { kindLabel, personLabel } from '../labels.js'
import { asyncPanel, badge, button, emptyState } from '../ui.js'
import { botTag } from './shared.js'

/** 管理员收件箱：发给「人」的消息（熔断通知、提议结果、问询到期、bot 发给某个人的通知）。看全部，按人筛选，标记已读。 */
export default {
  id: 'inbox',
  title: '收件箱',
  badge: 'inbox',
  autoRefresh: false, // 页面上有下拉选择；顶栏和导航上的未读数会自己轮询
  mount(ctx, host) {
    let person = ''
    let unreadOnly = false
    let reload = () => {}

    reload = asyncPanel(host, async () => {
      const q = new URLSearchParams()
      if (person) q.set('person', person)
      if (unreadOnly) q.set('unread', '1')
      const d = await ctx.api.get(`inbox${q.size ? `?${q}` : ''}`)
      const names = new Map(d.people.map(p => [p.person, p.personName]))
      const personSelect = h('select', { name: 'person', 'aria-label': '看谁的', onchange: e => { person = e.target.value; reload() } }, [h('option', { value: '' }, `全部（${d.people.length} 人）`), ...d.people.map(p => h('option', { value: p.person, selected: p.person === person }, `${personLabel(p.person, p.personName)}${p.unread ? `（未读 ${p.unread}）` : ''}`))])
      if (person && !d.people.some(p => p.person === person)) personSelect.append(h('option', { value: person, selected: true }, person))
      personSelect.value = person
      const only = h('input', { type: 'checkbox', name: 'unread', onchange: e => { unreadOnly = e.target.checked; reload() } })
      only.checked = unreadOnly
      const unreadHere = d.messages.filter(m => !m.read)
      const markAll =
        person && unreadHere.length
          ? button(`把 ${personLabel(person, names.get(person))} 的未读全部标为已读…`, {
              onclick: async () => {
                const done = await runAction(ctx, { title: `把 ${personLabel(person, names.get(person))} 的未读全部标为已读`, intro: `${personLabel(person, names.get(person))} 一共有 ${d.people.find(p => p.person === person)?.unread ?? unreadHere.length} 条未读。标记已读只是记一下「已经有人看过了」，不会删除消息。`, confirmLabel: '全部标为已读', path: 'inbox/read', buildBody: () => ({ person }), success: r => `已标记 ${r.marked} 条` })
                if (done) reload({ silent: true })
              }
            })
          : null

      const toolbar = h('div', { class: 'filter-bar' }, h('label', { class: 'filter' }, h('span', null, '看谁的'), personSelect), h('label', { class: 'check' }, only, h('span', null, '只看未读')), h('div', { class: 'filter-actions' }, button('刷新', { onclick: () => reload() }), markAll), h('span', { class: 'muted small-text' }, `共 ${d.unread} 条未读`))

      const list = d.messages.length
        ? h(
            'div',
            { class: 'items' },
            d.messages.map(m =>
              h(
                'article',
                { class: `card item${m.read ? '' : ' unread'}` },
                h('div', { class: 'item-head' }, badge(`给 ${personLabel(m.person, names.get(m.person))}`, 'info'), h('span', null, '来自 ', botTag(ctx, m.from)), badge(kindLabel(m.kind), 'muted'), m.workItem ? h('code', null, m.workItem) : null, m.read ? badge('已读', 'ok') : badge('未读', 'warn'), h('span', { class: 'muted' }, timeEl(m.createdAt, ctx.now()))),
                h('pre', { class: 'body-text' }, m.body),
                m.read ? h('p', { class: 'muted small-text' }, '标记已读于 ', timeEl(m.readAt, ctx.now())) : h('div', { class: 'row-actions' }, button('标记已读', {
                  onclick: async e => {
                    e.currentTarget.disabled = true
                    try {
                      await ctx.api.post('inbox/read', { ids: [m.id] })
                      ctx.refreshOverview()
                      reload({ silent: true })
                    } catch (err) {
                      ctx.toast(err.message, 'bad')
                      e.currentTarget.disabled = false
                    }
                  }
                }))
              )
            )
          )
        : emptyState(unreadOnly || person ? '没有符合条件的消息' : '收件箱是空的', '熔断通知、记忆提议的结果、问询到期、bot 发给某个人的通知都会出现在这里；平时没有就说明一切顺利。')

      return h('div', null, h('p', { class: 'muted intro' }, '这里是发给「人」的消息，原来只能在命令行里看。查看这里会写进审计（admin.inbox.viewed）。'), toolbar, list)
    })
    return { refresh: opts => reload(opts) }
  }
}
