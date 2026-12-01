import { h, fmtTime, timeAbs, timeEl } from '../dom.js'
import { endReasonLabel, fmtDuration, roleLabel, scopeLabel, trustLabel } from '../labels.js'
import { asyncPanel, badge, button, dataTable, emptyState, section } from '../ui.js'
import { healthCell, tokenCell } from './bots.js'
import { openKillDialog } from './kill.js'
import { viewMessageBody } from './shared.js'

const GROUPS = [
  ['', '全部'],
  ['message', '消息'],
  ['handoff', '交接'],
  ['artifact', '产物'],
  ['memory', '团队记忆'],
  ['presence', '连上 / 断开'],
  ['admin', '管理员操作']
]

const typeTone = t => (t.startsWith('presence') ? 'info' : t.startsWith('admin') ? 'warn' : t.startsWith('message.rejected') ? 'bad' : 'muted')

export default {
  id: 'bot',
  title: 'bot 详情',
  hidden: true,
  autoRefresh: false,
  mount(ctx, host, arg) {
    const actHost = h('div')
    let reloadAll = () => {}
    let group = ''

    async function loadActivity(box, before) {
      const q = new URLSearchParams({ limit: '50' })
      if (group) q.set('type', group)
      if (before) q.set('before', before)
      const page = await ctx.api.get(`bots/${encodeURIComponent(arg)}/activity?${q}`)
      for (const e of page.events) {
        const mid = e.data?.messageId
        box.list.append(
          h('li', null, timeAbs(e.at, ctx.now()), ' ', badge(e.type, typeTone(e.type)), ' ', e.summary, mid ? [' ', button('看正文…', { onclick: () => viewMessageBody(ctx, { id: mid, sender: e.data.from ?? arg, recipient: e.data.to ?? arg, kind: '' }) })] : null)
        )
      }
      box.more.replaceChildren(page.next ? button('更早的…', { onclick: () => { box.more.replaceChildren(); void loadActivity(box, page.next).catch(err => ctx.toast(err.message, 'bad')) } }) : h('span', { class: 'muted small-text' }, box.list.children.length ? '没有更早的了' : ''))
    }

    const activityPanel = () => {
      const box = { list: h('ul', { class: 'timeline' }), more: h('div', { class: 'more' }) }
      const sel = h('select', { 'aria-label': '活动类型', onchange: e => { group = e.target.value; box.list.replaceChildren(); void loadActivity(box).catch(err => ctx.toast(err.message, 'bad')) } }, GROUPS.map(([v, t]) => h('option', { value: v, selected: v === group }, t)))
      void loadActivity(box).catch(err => ctx.toast(err.message, 'bad'))
      return section('活动轨迹', { actions: sel, intro: '按时间从新到旧：连上 / 断开、发出和收到的消息、交接推进、写的产物、提议的记忆、被唤醒后领取。消息正文默认不显示。' }, box.list, box.more)
    }

    reloadAll = asyncPanel(host, async () => {
      const d = await ctx.api.get(`bots/${encodeURIComponent(arg)}`)
      const b = d.bot
      const maxDay = Math.max(1, ...d.presence.daily.map(x => x.activeSeconds))
      return h(
        'div',
        null,
        h('p', null, h('a', { href: '#/bots' }, '← 回到 bot 名录')),
        h(
          'div',
          { class: 'panel' },
          h('div', { class: 'panel-head' }, h('h2', null, b.displayName || b.id, ' ', h('code', null, b.id)), h('div', { class: 'row-actions' }, b.status === 'active' ? button('发周知…', { tone: 'primary', onclick: () => ctx.navigate(`broadcasts/${encodeURIComponent(b.id)}`) }) : null, b.status === 'revoked' ? null : button('紧急停止', { tone: 'danger-outline', onclick: async () => (await openKillDialog(ctx, { scope: 'bot', target: b.id, on: true })) && reloadAll({ silent: true }) }))),
          h('div', { class: 'badges' }, b.status === 'revoked' ? badge('已吊销', 'bad') : b.status === 'disabled' ? badge('已停用', 'warn') : b.online ? badge('在线', 'ok') : badge('离线', 'muted'), b.paused ? badge(`已紧急停止（${scopeLabel(b.paused.scope)}）`, 'bad', b.paused.reason) : null),
          b.description ? h('p', { class: 'muted' }, b.description) : null,
          h(
            'dl',
            { class: 'facts' },
            h('dt', null, '主人 / 角色'), h('dd', null, `${b.owner} · ${roleLabel(b.role)} · ${trustLabel(b.trust)}`),
            h('dt', null, '令牌'), h('dd', null, `创建 ${fmtTime(d.token.createdAt)} · `, d.token.expiresAt ? ['到期 ', tokenCell(ctx, d.token.expiresAt)] : '长期有效', ` · ${d.token.status === 'active' ? '有效' : d.token.status === 'disabled' ? '已停用' : '已吊销'}`),
            h('dt', null, '租约'), h('dd', null, b.lease ? `${Date.parse(b.lease.expiresAt) < ctx.now() ? '已过期' : '有效（自动续期）'} · 实例 ${b.lease.instance}` : '无'),
            h('dt', null, '客户端'), h('dd', null, b.client ? `${b.client.name} ${b.client.version}` : '—'),
            h('dt', null, '健康'), h('dd', null, healthCell(ctx, b)),
            h('dt', null, '消息'), h('dd', null, `发出 ${d.stats.sent} · 收到 ${d.stats.received}${d.stats.dead ? ` · 死信 ${d.stats.dead}` : ''}`)
          )
        ),
        section(
          '在线情况',
          { intro: d.presence.connectedSince ? `现在连着（从 ${fmtTime(d.presence.connectedSince)} 起）。` : d.presence.lastDisconnectAt ? `现在没连着，上次断开 ${fmtTime(d.presence.lastDisconnectAt)}。` : '还没有连接记录。' },
          h('h3', null, '最近 14 天每天在线时长'),
          h('table', { class: 'daily' }, h('tbody', null, d.presence.daily.map(x => h('tr', null, h('th', { scope: 'row' }, x.date.slice(5)), h('td', null, h('meter', { min: 0, max: maxDay, value: x.activeSeconds, 'aria-label': `${x.date} 在线 ${fmtDuration(x.activeSeconds)}` })), h('td', { class: 'num' }, x.activeSeconds ? fmtDuration(x.activeSeconds) : '—'))))),
          h('h3', null, '连接记录（最近 20 段）'),
          dataTable(
            [
              { label: '连上', render: s => timeAbs(s.from, ctx.now()), cls: 'nowrap' },
              { label: '断开', render: s => (s.to ? timeAbs(s.to, ctx.now()) : badge('还连着', 'ok')), cls: 'nowrap' },
              { label: '时长', render: s => fmtDuration(s.seconds), cls: 'nowrap' },
              { label: '实例', render: s => h('code', null, s.instance) },
              { label: '结束原因', render: s => (s.endReason ? endReasonLabel(s.endReason) : '—') }
            ],
            d.presence.sessions,
            { empty: '还没有连接记录' }
          )
        ),
        activityPanel()
      )
    })
    return { refresh: opts => reloadAll(opts) }
  }
}
