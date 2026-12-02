import { h, qs, timeAbs, timeEl } from '../dom.js'
import { kindLabel, messageStatusLabel } from '../labels.js'
import { asyncPanel, badge, button, emptyState, filterBar } from '../ui.js'
import { botTag, viewMessageBody } from './shared.js'

const tone = s => ({ pending: 'warn', claimed: 'info', acked: 'ok', dead: 'bad', expired: 'muted' })[s] ?? 'muted'

/** 对话列表：bot 和 bot 之间经过母舰的消息，按工作项或按两个 bot 串起来。成员和自己 bot 的私人聊天不上传母舰，这里没有。 */
export const conversations = {
  id: 'conversations',
  title: '对话',
  autoRefresh: false,
  mount(ctx, host) {
    let reload = () => {}
    const resultHost = h('div', { class: 'results' })
    const filters = filterBar(
      [
        { name: 'group', label: '怎么串', type: 'select', options: [['workItem', '按工作项'], ['pair', '按两个 bot']] },
        { name: 'bot', label: 'bot', placeholder: 'bot id' },
        { name: 'workItem', label: '工作项', placeholder: '例如 REQ-0008' }
      ],
      () => reload(),
      { extra: button('刷新', { onclick: () => reload() }) }
    )
    reload = asyncPanel(resultHost, async () => {
      const { conversations: list } = await ctx.api.get(`conversations${qs(filters.values())}`)
      if (!list.length) return emptyState('没有符合条件的对话', '有 bot 之间经过母舰的来往（问询、交接、通知）才会出现；换个筛选条件试试。')
      return h(
        'div',
        { class: 'items' },
        list.map(c =>
          h(
            'article',
            { class: 'card item' },
            h('div', { class: 'item-head' }, h('strong', null, c.group === 'workItem' ? (c.workItem ?? '（没有工作项）') : c.bots.map((b, i) => [i ? ' ⇄ ' : null, botTag(ctx, b)])), badge(`${c.messageCount} 条`, 'info'), c.deadCount ? badge(`死信 ${c.deadCount}`, 'bad') : null, c.pendingCount ? badge(`待处理 ${c.pendingCount}`, 'warn') : null, h('span', { class: 'muted' }, '最后 ', timeEl(c.lastAt, ctx.now()))),
            h('p', { class: 'muted' }, c.group === 'workItem' ? ['参与的 bot：', c.bots.map((b, i) => [i ? '、' : null, botTag(ctx, b)])] : `涉及的工作项：${c.workItems.length ? c.workItems.join('、') : '（无）'}`),
            h('div', { class: 'row-actions' }, h('a', { class: 'btn small primary', href: `#/conversation/${encodeURIComponent(c.id)}` }, '查看对话'))
          )
        )
      )
    })
    host.append(filters.el, resultHost)
    return { refresh: opts => reload(opts) }
  }
}

/** 一个对话的时间线：气泡按发件人左右排开；正文默认不显示，看要填理由。 */
export const conversation = {
  id: 'conversation',
  title: '对话',
  hidden: true,
  autoRefresh: false,
  mount(ctx, host, arg) {
    const reload = asyncPanel(host, async () => {
      const { conversation: c, messages } = await ctx.api.get(`conversations/${encodeURIComponent(arg)}`)
      const side = id => (c.bots.indexOf(id) % 2 === 0 ? 'left' : 'right')
      return h(
        'div',
        null,
        h('p', null, h('a', { href: '#/conversations' }, '← 回到对话列表')),
        h('div', { class: 'panel' }, h('h2', null, c.group === 'workItem' ? `工作项 ${c.workItem ?? '（无）'}` : c.bots.join(' ⇄ ')), h('p', { class: 'muted' }, `${c.messageCount} 条消息 · 参与的 bot：${c.bots.join('、')} · ${timeAbs(c.firstAt, ctx.now()).textContent} 起`)),
        h(
          'div',
          { class: 'thread' },
          messages.map(m =>
            h(
              'div',
              { class: `bubble ${side(m.sender)}` },
              h('div', { class: 'bubble-head' }, botTag(ctx, m.sender), ' → ', botTag(ctx, m.recipient), ' · ', kindLabel(m.kind), m.workItem && c.group === 'pair' ? ` · ${m.workItem}` : '', ' ', badge(messageStatusLabel(m.status), tone(m.status))),
              m.lastError ? h('div', { class: 'muted small-text' }, m.lastError) : null,
              h('div', { class: 'bubble-foot' }, timeAbs(m.createdAt, ctx.now()), h('span', { class: 'muted' }, ` · 第 ${m.hop} 跳 · 投递 ${m.attempts} 次 · ${m.bodyChars} 字`), ' ', button('看正文…', { onclick: () => viewMessageBody(ctx, m) }))
            )
          )
        ),
        h('p', { class: 'muted foot' }, '这里只有 bot 和 bot 之间经过母舰的消息；成员和自己 bot 的私人聊天不上传母舰，看不到。')
      )
    })
    return { refresh: opts => reload(opts) }
  }
}
