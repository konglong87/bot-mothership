import { h } from '../dom.js'
import { badge, asyncPanel } from '../ui.js'

function stat({ href, value, label, sub, tone = '' }) {
  return h('a', { class: `card stat ${tone}`.trim(), href }, h('span', { class: 'stat-value' }, value), h('span', { class: 'stat-label' }, label), sub ? h('span', { class: 'stat-sub muted' }, sub) : null)
}

export default {
  id: 'overview',
  title: '总览',
  autoRefresh: true,
  mount(ctx, host) {
    const reload = asyncPanel(host, async () => {
      const o = await ctx.api.get('overview')
      const k = o.kill
      const killOn = Boolean(k.global || k.owners.length || k.bots.length)
      const todo = []
      const roleReq = o.pending.roleRequests ?? 0
      const pendingTotal = o.pending.devices + o.pending.proposals + roleReq
      if (pendingTotal > 0) todo.push(h('li', null, h('a', { href: '#/pending' }, `有 ${pendingTotal} 项待批准`), `（设备码登录 ${o.pending.devices}，团队记忆提议 ${o.pending.proposals}，改角色申请 ${roleReq}）`))
      if (o.deadLetters > 0) todo.push(h('li', null, h('a', { href: '#/dead' }, `有 ${o.deadLetters} 条死信`), '，可以看原因后重新投递'))
      if (o.breakers > 0) todo.push(h('li', null, h('a', { href: '#/dead' }, `有 ${o.breakers} 个熔断中的来回消息`), '，确认没问题后可以重置'))
      if (o.inbox?.unread > 0) todo.push(h('li', null, h('a', { href: '#/inbox' }, `收件箱有 ${o.inbox.unread} 条未读`), '（熔断通知、记忆提议结果、bot 发给人的通知）'))
      if (killOn) todo.push(h('li', null, h('a', { href: '#/kill' }, '紧急停止正在生效'), '，处理完记得恢复'))
      return h(
        'div',
        null,
        h(
          'div',
          { class: 'cards' },
          stat({ href: '#/bots', value: `${o.bots.online} / ${o.bots.active}`, label: 'bot 在线 / 正常', sub: `共 ${o.bots.total} 个 · 停用 ${o.bots.disabled} · 吊销 ${o.bots.revoked}` }),
          stat({ href: '#/messages', value: String(o.today.messages), label: '今天的消息' }),
          stat({ href: '#/messages', value: String(o.today.wakeups), label: '今天的唤醒（投递）' }),
          stat({ href: '#/pending', value: String(pendingTotal), label: '待批准', sub: `设备码 ${o.pending.devices} · 记忆提议 ${o.pending.proposals} · 改角色 ${roleReq}`, tone: pendingTotal ? 'warn' : '' }),
          stat({ href: '#/dead', value: String(o.deadLetters), label: '死信', tone: o.deadLetters ? 'warn' : '' }),
          stat({ href: '#/dead', value: String(o.breakers), label: '熔断', tone: o.breakers ? 'warn' : '' }),
          stat({ href: '#/inbox', value: String(o.inbox?.unread ?? 0), label: '收件箱未读', tone: o.inbox?.unread ? 'warn' : '' }),
          stat({ href: '#/kill', value: killOn ? '生效中' : '正常', label: '紧急停止', sub: killOn ? [k.global ? '全局' : null, k.owners.length ? `按人 ${k.owners.length}` : null, k.bots.length ? `按 bot ${k.bots.length}` : null].filter(Boolean).join(' · ') : '没有任何停止', tone: killOn ? 'bad' : 'ok' })
        ),
        h('section', { class: 'panel' }, h('h2', null, '需要你处理'), todo.length ? h('ul', { class: 'todo' }, todo) : h('p', { class: 'empty' }, ['一切正常，没有要处理的事 ', badge('✓', 'ok'), h('span', { class: 'empty-hint' }, '有待批准、死信、熔断、收件箱未读或紧急停止时，会列在这里。想通知全体 bot，去「周知」页。')])),
        h('p', { class: 'muted foot' }, '这里只看得到经过母舰的事（注册、消息、交接、团队记忆）。成员电脑上 bot 本地做的事（本地文件、工具、和主人的聊天、模型花费）看不到，也管不了，这是有意的设计。')
      )
    })
    return { refresh: opts => reload(opts) }
  }
}
