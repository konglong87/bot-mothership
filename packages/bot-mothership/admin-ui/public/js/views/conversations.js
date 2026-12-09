import { clear, h, qs, timeAbs, timeEl } from '../dom.js'
import { kindLabel, messageStatusLabel } from '../labels.js'
import { asyncPanel, badge, button, emptyState, filterBar } from '../ui.js'
import { botTag, bodyToggle, reasonFree } from './shared.js'

const tone = s => ({ pending: 'warn', claimed: 'info', acked: 'ok', dead: 'bad', expired: 'muted' })[s] ?? 'muted'
const PREVIEW_ROWS = 12 // 免理由时，列表只给最前面这几个对话取「最后一句」的正文预览（每取一条写一条审计）
const clip = (text, n) => {
  const line = String(text).replace(/\s+/g, ' ').trim()
  return line.length > n ? `${line.slice(0, n - 1)}…` : line
}
const problemOf = c => c.deadCount > 0 || c.pendingCount > 0

/**
 * 对话列表：bot 和 bot 之间经过母舰的消息，按工作项或按两个 bot 串成对话。一行一个对话：标题（工作项编号和标题 / 两个 bot）、
 * 最后一句的预览、条数和死信 / 待处理徽标、最后时间；有问题的在前，「没有工作项」的往来放最后。
 * 成员和自己 bot 的私人聊天不上传母舰，这里没有。
 */
export const conversations = {
  id: 'conversations',
  title: '对话',
  autoRefresh: false,
  mount(ctx, host) {
    let reload = () => {}
    let list = []
    let titles = new Map()
    let problemsOnly = false
    const previews = new Map() // 消息编号 → 正文（只在页面里，不落盘）
    const resultHost = h('div', { class: 'results' })
    const chips = h('div', { class: 'board-chips', role: 'group', 'aria-label': '按状态筛选' })
    const rowsHost = h('div', { class: 'cv-list' })
    const filters = filterBar(
      [
        { name: 'group', label: '怎么串', type: 'select', options: [['workItem', '按工作项'], ['pair', '按两个 bot']] },
        { name: 'bot', label: 'bot', placeholder: 'bot id' },
        { name: 'workItem', label: '工作项', placeholder: '例如 REQ-0008' }
      ],
      () => reload(),
      { extra: button('刷新', { onclick: () => reload() }) }
    )

    const titleOf = c => (c.group === 'workItem' ? (c.workItem ? h('span', { class: 'cv-title-text' }, h('code', null, c.workItem), titles.get(c.workItem) ? ` ${titles.get(c.workItem)}` : '') : h('span', { class: 'cv-title-text muted' }, '没有工作项的往来')) : h('span', { class: 'cv-title-text' }, c.bots.map((b, i) => [i ? ' ⇄ ' : null, botTag(ctx, b)])))
    const noItem = c => c.group === 'workItem' && !c.workItem
    const sorted = () => [...list].sort((a, b) => Number(noItem(a)) - Number(noItem(b)) || Number(problemOf(b)) - Number(problemOf(a)) || b.lastAt.localeCompare(a.lastAt)) // 没有工作项的放最后，有问题的在前，同类里最近的在前
    const visible = () => sorted().filter(c => !problemsOnly || problemOf(c))

    function previewText(c) {
      const who = c.lastSender ? ctx.botName(c.lastSender) : ''
      if (reasonFree(ctx) && c.lastMessageId && previews.has(c.lastMessageId)) return `${who}：${clip(previews.get(c.lastMessageId), 90)}`
      return c.lastMessageId ? `${who} · ${kindLabel(c.lastKind)} · ${c.lastBodyChars} 字` : ''
    }

    function paintChips() {
      clear(chips).append(
        h('button', { type: 'button', class: 'board-chip', 'data-category': '', 'aria-pressed': String(!problemsOnly), onclick: () => { problemsOnly = false; repaint() } }, '全部 ', h('span', { class: 'board-chip-count' }, list.length)),
        h('button', { type: 'button', class: 'board-chip', 'data-category': 'problem', 'aria-pressed': String(problemsOnly), onclick: () => { problemsOnly = true; repaint() } }, '有死信或待处理 ', h('span', { class: 'board-chip-count' }, list.filter(problemOf).length))
      )
    }

    function row(c) {
      const preview = h('div', { class: 'cv-preview muted', 'data-preview': c.id }, previewText(c))
      return h(
        'a',
        { class: `cv-row${problemOf(c) ? ' problem' : ''}`, href: `#/conversation/${encodeURIComponent(c.id)}`, 'data-id': c.id, 'data-problem': String(problemOf(c)) },
        h('div', { class: 'cv-head' }, titleOf(c), h('span', { class: 'cv-badges' }, badge(`${c.messageCount} 条`, 'info'), c.deadCount ? badge(`死信 ${c.deadCount}`, 'bad') : null, c.pendingCount ? badge(`待处理 ${c.pendingCount}`, 'warn') : null), h('span', { class: 'cv-time muted' }, timeEl(c.lastAt, ctx.now()))),
        h('div', { class: 'cv-sub muted' }, c.group === 'workItem' ? ['参与的 bot：', c.bots.map((b, i) => [i ? '、' : null, botTag(ctx, b)])] : `涉及的工作项：${c.workItems.length ? c.workItems.join('、') : '（无）'}`),
        preview
      )
    }

    /** 免理由（测试期）：给最前面几个对话取最后一句的正文做预览；取一条写一条审计。 */
    async function loadPreviews(rows) {
      if (!reasonFree(ctx)) return
      for (const c of rows.slice(0, PREVIEW_ROWS)) {
        if (!c.lastMessageId || previews.has(c.lastMessageId)) continue
        try {
          const b = await ctx.api.post(`messages/${encodeURIComponent(c.lastMessageId)}/body`, {})
          previews.set(c.lastMessageId, b.body)
        } catch {
          continue
        }
        const el = [...rowsHost.querySelectorAll('[data-preview]')].find(e => e.dataset.preview === c.id)
        if (el) el.textContent = previewText(c)
      }
    }

    function repaint() {
      paintChips()
      const rows = visible()
      clear(rowsHost)
      if (rows.length === 0) rowsHost.append(emptyState('没有符合条件的对话', '换个筛选条件试试。'))
      else rowsHost.append(...rows.map(row))
      void loadPreviews(rows)
    }

    reload = asyncPanel(resultHost, async () => {
      const [{ conversations: got }, wis] = await Promise.all([ctx.api.get(`conversations${qs(filters.values())}`), ctx.api.get('work-items?limit=500').catch(() => ({ items: [] }))])
      list = got
      titles = new Map((wis.items ?? []).map(c => [c.workItem, c.title]))
      if (!list.length) return emptyState('没有符合条件的对话', '有 bot 之间经过母舰的来往（问询、交接、通知）才会出现；换个筛选条件试试。')
      repaint()
      return h('div', null, chips, rowsHost)
    })
    host.append(filters.el, resultHost)
    return { refresh: opts => reload(opts) }
  }
}

const dayLabel = iso => new Date(iso).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' })
const dayKey = iso => new Date(iso).toDateString()

/** 一个对话的时间线：顶上一条摘要，气泡按发件人左右排开、按日期分隔；正文默认不显示（免理由时点「展开正文」原地展开）。 */
export const conversation = {
  id: 'conversation',
  title: '对话',
  hidden: true,
  autoRefresh: false,
  mount(ctx, host, arg) {
    const reload = asyncPanel(host, async () => {
      const { conversation: c, messages } = await ctx.api.get(`conversations/${encodeURIComponent(arg)}`)
      const side = id => (c.bots.indexOf(id) % 2 === 0 ? 'left' : 'right')
      const thread = []
      let lastDay = ''
      for (const m of messages) {
        const key = dayKey(m.createdAt)
        if (key !== lastDay) {
          thread.push(h('div', { class: 'cv-day', role: 'separator' }, h('span', null, dayLabel(m.createdAt))))
          lastDay = key
        }
        thread.push(
          h(
            'div',
            { class: `bubble ${side(m.sender)}` },
            h('div', { class: 'bubble-head' }, botTag(ctx, m.sender), ' → ', botTag(ctx, m.recipient), ' · ', kindLabel(m.kind), m.workItem && c.group === 'pair' ? ` · ${m.workItem}` : '', ' ', badge(messageStatusLabel(m.status), tone(m.status))),
            m.lastError ? h('div', { class: 'muted small-text' }, m.lastError) : null,
            h('div', { class: 'bubble-foot' }, timeAbs(m.createdAt, ctx.now()), h('span', { class: 'muted' }, ` · 第 ${m.hop} 跳 · 投递 ${m.attempts} 次 · ${m.bodyChars} 字`), ' ', bodyToggle(ctx, m))
          )
        )
      }
      return h(
        'div',
        null,
        h('p', null, h('a', { href: '#/conversations' }, '← 回到对话列表')),
        h(
          'div',
          { class: 'panel cv-summary' },
          h('h2', null, c.group === 'workItem' ? `工作项 ${c.workItem ?? '（无）'}` : c.bots.join(' ⇄ ')),
          h('p', { class: 'muted' }, `${c.messageCount} 条消息 · 参与的 bot：${c.bots.join('、')} · ${timeAbs(c.firstAt, ctx.now()).textContent} 起`),
          h('div', { class: 'cv-stats' }, badge(`${c.messageCount} 条`, 'info'), c.deadCount ? badge(`死信 ${c.deadCount}`, 'bad') : badge('没有死信', 'ok'), c.pendingCount ? badge(`待处理 ${c.pendingCount}`, 'warn') : null)
        ),
        h('div', { class: 'thread' }, thread),
        h('p', { class: 'muted foot' }, '这里只有 bot 和 bot 之间经过母舰的消息；成员和自己 bot 的私人聊天不上传母舰，看不到。')
      )
    })
    return { refresh: opts => reload(opts) }
  }
}
