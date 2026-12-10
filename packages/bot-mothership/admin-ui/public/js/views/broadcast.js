import { runAction } from '../actions.js'
import { fmtTime, h, timeEl } from '../dom.js'
import { personLabel, priorityLabel, targetLabel } from '../labels.js'
import { asyncPanel, badge, button, dataTable, section } from '../ui.js'
import { STAT_TONE, recipientStatusText, statsLine } from './broadcasts.js'
import { botTag } from './shared.js'

/** 一次周知的详情：内容、进度、每个 bot 的状态（排队 / 已送达 / 已读 / 过期 / 死信 / 因紧急停止跳过），能重发。 */
export default {
  id: 'broadcast',
  title: '周知详情',
  hidden: true,
  autoRefresh: true,
  mount(ctx, host, arg) {
    const reload = asyncPanel(host, async () => {
      const d = await ctx.api.get(`broadcasts/${encodeURIComponent(arg)}`)
      const b = d.broadcast
      const s = d.stats
      const bots = d.recipients
      return h(
        'div',
        null,
        h('p', null, h('a', { href: '#/broadcasts' }, '← 回到周知列表')),
        h(
          'div',
          { class: 'panel' },
          h('div', { class: 'panel-head' }, h('h2', null, b.title || '（没有标题）', ' ', b.priority === 'important' ? badge('重要', 'warn') : null), h('div', { class: 'row-actions' }, s.undelivered > 0
            ? button('重发给未送达的…', {
                tone: 'primary',
                onclick: async () => {
                  const done = await runAction(ctx, {
                    title: '重发给还没送达的 bot',
                    intro: `现在有 ${s.undelivered} 个 bot 还没送达：排队的会重新响铃，过期和死信的放回队列，已经恢复的（原来被紧急停止的）补发。已送达、已读的不会重发。`,
                    confirmLabel: '重发',
                    path: `broadcasts/${encodeURIComponent(b.id)}/resend`,
                    success: r => (r.resent ? `已重发 ${r.resent} 个${r.stillPaused ? `，${r.stillPaused} 个仍被紧急停止` : ''}` : r.stillPaused ? `没有可重发的：${r.stillPaused} 个仍被紧急停止` : '没有需要重发的')
                  })
                  if (done) reload({ silent: true })
                }
              })
            : null)),
          h(
            'dl',
            { class: 'facts' },
            h('dt', null, '发给'), h('dd', null, targetLabel(b.target)),
            h('dt', null, '发送'), h('dd', null, botTag(ctx, `admin:${b.createdBy}`), ' · ', timeEl(b.createdAt, ctx.now()), h('span', { class: 'muted' }, ` （${fmtTime(b.createdAt)}）`)),
            h('dt', null, '重要程度'), h('dd', null, priorityLabel(b.priority)),
            h('dt', null, '要求已读'), h('dd', null, b.requireAck ? '要（插件确认后才算已读）' : '不要（领取了就算送达）'),
            h('dt', null, '进度'), h('dd', null, statsLine(s, b.requireAck))
          ),
          h('pre', { class: 'body-text' }, b.body)
        ),
        section(
          '每个 bot 的状态',
          { intro: '排队中：还没被领取（门铃会按退避重发）；已送达：bot 的插件领取了（没要求已读的周知，领取了就算送达，写「已送达（无需确认）」，不会有「已读」）；已读：要求已读的周知，插件确认了才算；因紧急停止跳过：发的时候这个 bot 被停了，恢复后点「重发」。' },
          dataTable(
            [
              { label: 'bot', render: r => h('div', null, botTag(ctx, r.botId), r.owner ? h('div', { class: 'muted small-text' }, `主人 ${personLabel(r.owner, r.ownerName)}`) : null) },
              { label: '状态', render: r => badge(recipientStatusText(b.requireAck, r.status), STAT_TONE[r.status] ?? 'muted', r.skippedReason ? '发的时候被紧急停止' : undefined) },
              { label: '送达', render: r => timeEl(r.deliveredAt, ctx.now()), cls: 'nowrap' },
              { label: '已读', render: r => (!r.ackedAt && b.requireAck === false && r.status === 'delivered' ? h('span', { class: 'muted' }, '无需确认') : timeEl(r.ackedAt, ctx.now())), cls: 'nowrap' },
              { label: '领取次数', render: r => String(r.attempts), cls: 'num' },
              { label: '备注', render: r => r.lastError ?? (r.skippedReason ? '被紧急停止，没有发出' : h('span', { class: 'muted' }, '—')) }
            ],
            bots,
            { empty: '没有收件人' }
          )
        )
      )
    })
    return { refresh: opts => reload(opts) }
  }
}
