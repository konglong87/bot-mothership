import { runAction } from '../actions.js'
import { clear, h, timeAbs, timeEl } from '../dom.js'
import { kindLabel, personLabel } from '../labels.js'
import { asyncPanel, badge, button, emptyState } from '../ui.js'
import { botTag } from './shared.js'
import { showWorkItemDetail } from './board.js'

/**
 * 管理员收件箱：发给「人」的消息（熔断通知、提议结果、问询到期、加入申请、bot 发给某个人的通知）。
 * 邮箱式两栏：左边一行一条（未读点、发件方、一句话摘要、时间），右边是点中那条的完整正文；窄屏退成单栏。
 * 分类（加入申请 / 熔断 / 任务相关 / 其他）按正文和工作项在页面里算，没有新接口；点开一条自动标已读。
 */

const CATEGORIES = [
  ['', '全部'],
  ['unread', '未读'],
  ['apply', '加入申请'],
  ['fuse', '熔断'],
  ['task', '任务相关'],
  ['other', '其他']
]
const catOf = m => (/加入申请|申请加入/.test(m.body) ? 'apply' : /熔断/.test(m.body) ? 'fuse' : m.workItem ? 'task' : 'other')
const catLabel = key => CATEGORIES.find(([k]) => k === key)?.[1] ?? key
const clip = (text, n) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > n ? `${line.slice(0, n - 1)}…` : line
}

export default {
  id: 'inbox',
  title: '收件箱',
  badge: 'inbox',
  autoRefresh: false, // 页面上有输入和选择；顶栏和导航上的未读数会自己轮询
  mount(ctx, host) {
    let person = ''
    let query = ''
    let category = ''
    let selected = ''
    let data = { messages: [], people: [], unread: 0 }
    let names = new Map()
    let reload = () => {}

    const personSelect = h('select', { id: 'ib-person', name: 'person', 'aria-label': '看谁的', onchange: e => { person = e.target.value; selected = ''; reload() } })
    const search = h('input', { id: 'ib-q', name: 'q', type: 'text', placeholder: '搜索正文、发件方、工作项', autocomplete: 'off', 'aria-label': '搜索' })
    const chips = h('div', { class: 'board-chips', role: 'group', 'aria-label': '按类别筛选' })
    const markAll = h('span', { class: 'ib-markall' })
    const listEl = h('ul', { class: 'ib-list', 'aria-label': '消息列表' })
    const detailEl = h('section', { class: 'ib-detail', 'aria-live': 'polite' })
    const shell = h('div', { class: 'ib', 'data-open': 'false' }, listEl, detailEl)
    const toolbar = h('div', { class: 'filter-bar board-toolbar' }, h('label', { class: 'filter', for: 'ib-person' }, h('span', null, '看谁的'), personSelect), h('label', { class: 'filter', for: 'ib-q' }, h('span', null, '搜索'), search), h('div', { class: 'filter-actions' }, button('刷新', { onclick: () => reload() }), markAll))

    const scoped = () => {
      const q = query.trim().toLowerCase()
      return data.messages.filter(m => !q || m.body.toLowerCase().includes(q) || m.from.toLowerCase().includes(q) || (m.workItem ?? '').toLowerCase().includes(q) || ctx.botName(m.from).toLowerCase().includes(q))
    }
    const matchCat = (m, key) => (!key ? true : key === 'unread' ? !m.read : catOf(m) === key)
    // 正在看的那条留在列表里：「未读」筛选下点开它就标了已读，不能让它马上从列表里消失、右边变空
    const visible = () => scoped().filter(m => matchCat(m, category) || m.id === selected)
    const nameOf = p => personLabel(p, names.get(p))

    function paintPeople() {
      personSelect.replaceChildren(h('option', { value: '' }, `全部（${data.people.length} 人）`), ...data.people.map(p => h('option', { value: p.person }, `${personLabel(p.person, p.personName)}${p.unread ? `（未读 ${p.unread}）` : ''}`)))
      if (person && !data.people.some(p => p.person === person)) personSelect.append(h('option', { value: person }, person))
      personSelect.value = person
    }

    function paintChips() {
      const base = scoped()
      clear(chips).append(...CATEGORIES.map(([key, label]) => h('button', { type: 'button', class: 'board-chip', 'data-category': key, 'aria-pressed': String(category === key), onclick: () => { category = key; repaint() } }, label, ' ', h('span', { class: 'board-chip-count' }, base.filter(m => matchCat(m, key)).length))))
    }

    function paintMarkAll() {
      const unread = visible().filter(m => !m.read)
      clear(markAll)
      if (!unread.length) return
      const scope = person ? ` ${nameOf(person)} ` : '当前列表'
      markAll.append(
        button(`把${scope}的未读全部标为已读…`, {
          onclick: async () => {
            const done = await runAction(ctx, { title: `把${scope}的未读全部标为已读`, intro: `${scope.trim()} 一共有 ${unread.length} 条未读。标记已读只是记一下「已经有人看过了」，不会删除消息。`, confirmLabel: '全部标为已读', path: 'inbox/read', buildBody: () => ({ ids: unread.map(m => m.id) }), success: r => `已标记 ${r.marked} 条` })
            if (done) {
              ctx.refreshOverview?.().catch?.(() => {})
              reload({ silent: true })
            }
          }
        })
      )
    }

    async function markRead(m) {
      if (m.read) return
      try {
        await ctx.api.post('inbox/read', { ids: [m.id] })
      } catch (err) {
        ctx.toast(err.message, 'bad')
        return
      }
      m.read = true
      m.readAt = new Date(ctx.now()).toISOString()
      data.unread = Math.max(0, data.unread - 1)
      const p = data.people.find(x => x.person === m.person)
      if (p) p.unread = Math.max(0, p.unread - 1)
      ctx.refreshOverview?.().catch?.(() => {})
      paintPeople()
      repaint()
    }

    function open(m) {
      selected = m.id
      shell.dataset.open = 'true'
      repaint()
      markRead(m)
    }

    function paintList() {
      const list = visible()
      clear(listEl)
      if (!list.length) {
        listEl.append(h('li', { class: 'ib-none muted' }, data.messages.length ? '没有符合条件的消息' : '收件箱是空的'))
        return
      }
      for (const m of list) {
        const mine = person ? null : nameOf(m.person)
        listEl.append(
          h(
            'li',
            { class: 'ib-row' },
            h(
              'button',
              { type: 'button', class: 'ib-item', 'data-id': m.id, 'data-read': String(m.read), 'data-category': catOf(m), 'aria-current': String(selected === m.id), onclick: () => open(m) },
              h('span', { class: 'ib-dot', 'aria-hidden': 'true' }),
              h('span', { class: 'ib-body' }, h('span', { class: 'ib-top' }, h('span', { class: 'ib-from' }, m.from === 'system' ? '母舰（系统）' : ctx.botName(m.from)), h('span', { class: 'ib-time muted' }, timeEl(m.createdAt, ctx.now()))), h('span', { class: 'ib-sum' }, clip(m.body, 80)), h('span', { class: 'ib-tags' }, badge(catLabel(catOf(m)), 'muted'), m.workItem ? h('code', null, m.workItem) : null, mine ? h('span', { class: 'muted' }, `给 ${mine}`) : null, m.read ? null : h('span', { class: 'ib-unread' }, '未读')))
            )
          )
        )
      }
    }

    function paintDetail() {
      const m = data.messages.find(x => x.id === selected)
      shell.dataset.open = m ? shell.dataset.open : 'false'
      clear(detailEl)
      if (!m || !visible().some(x => x.id === m.id)) {
        detailEl.append(h('div', { class: 'ib-placeholder muted' }, '在左边选一条，这里显示完整正文。'))
        return
      }
      detailEl.append(
        h('button', { type: 'button', class: 'btn small ib-back', onclick: () => { shell.dataset.open = 'false'; selected = ''; repaint() } }, '← 回到列表'),
        h('div', { class: 'ib-head' }, h('h2', null, '来自 ', botTag(ctx, m.from)), h('div', { class: 'ib-meta' }, badge(`给 ${nameOf(m.person)}`, 'info'), badge(kindLabel(m.kind), 'muted'), badge(catLabel(catOf(m)), 'muted'), m.workItem ? h('code', null, m.workItem) : null, m.read ? badge('已读', 'ok') : badge('未读', 'warn'), h('span', { class: 'muted' }, timeAbs(m.createdAt, ctx.now())))),
        h('pre', { class: 'body-text ib-text' }, m.body),
        h(
          'div',
          { class: 'row-actions' },
          catOf(m) === 'apply' ? h('a', { class: 'btn small primary', href: '#/pending' }, '去「待批准」处理') : null,
          m.workItem ? button(`打开工作项 ${m.workItem}`, { onclick: () => void showWorkItemDetail(ctx, { workItem: m.workItem, title: m.workItem }) }) : null
        ),
        m.read && m.readAt ? h('p', { class: 'muted small-text' }, '标记已读于 ', timeEl(m.readAt, ctx.now())) : null
      )
    }

    function repaint() {
      paintChips()
      paintMarkAll()
      paintList()
      paintDetail()
    }
    search.addEventListener('input', () => { query = search.value; repaint() })

    const body = h('div', { class: 'results' })
    reload = asyncPanel(body, async () => {
      const q = new URLSearchParams({ limit: '500' })
      if (person) q.set('person', person)
      data = await ctx.api.get(`inbox?${q}`)
      names = new Map(data.people.map(p => [p.person, p.personName]))
      if (selected && !data.messages.some(m => m.id === selected)) selected = ''
      if (!selected && data.messages.length) selected = visible()[0]?.id ?? ''
      paintPeople()
      if (data.messages.length === 0) return emptyState('收件箱是空的', '熔断通知、记忆提议的结果、问询到期、加入申请、bot 发给某个人的通知都会出现在这里；平时没有就说明一切顺利。')
      repaint()
      return h('div', null, chips, shell)
    })
    host.append(h('p', { class: 'muted intro' }, '这里是发给「人」的消息，原来只能在命令行里看。点开一条会自动标已读；查看这里会写进审计（admin.inbox.viewed）。'), toolbar, body)
    return { refresh: opts => reload(opts) }
  }
}
