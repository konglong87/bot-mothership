import { reasonField, runAction } from '../actions.js'
import { h, timeEl } from '../dom.js'
import { personLabel, scopeLabel } from '../labels.js'
import { asyncPanel, badge, button, section } from '../ui.js'

const INTRO = {
  global: '全局停止会暂停所有 bot 之间的消息：任何 bot 都发不出、也收不到（返回 PAUSED）。管理后台不受影响；bot 在成员电脑上和主人的对话、本地做的事也不受影响。',
  owner: target => `会暂停「${personLabel(target)}」名下全部 bot 的收发：它们发不出、也收不到（返回 PAUSED）。`,
  bot: target => `会暂停 bot「${target}」的收发：它发不出、也收不到（返回 PAUSED）。`
}

/**
 * 紧急停止 / 恢复的弹窗（总览之外，bot 名录里也用）。
 * scope: global / owner / bot；on: true 停止，false 恢复。全局停止要输入「全部停止」才能确认。
 */
export function openKillDialog(ctx, { scope, target, on }) {
  const who = scope === 'global' ? '全部 bot 之间的消息' : scope === 'owner' ? `${personLabel(target)} 名下的全部 bot` : `bot ${target}`
  return runAction(ctx, {
    title: on ? `紧急停止：${who}` : `恢复：${who}`,
    intro: on ? (scope === 'global' ? INTRO.global : INTRO[scope](target)) : `恢复后 ${who} 重新可以收发消息。`,
    fields: [reasonField({ required: true, value: on ? '' : '已排查，恢复', hint: '写进审计，之后可以查到。' })],
    confirmLabel: on ? '紧急停止' : '恢复',
    danger: on,
    typeToConfirm: on && scope === 'global' ? '全部停止' : undefined,
    path: 'kill',
    buildBody: values => ({ scope, ...(scope === 'global' ? {} : { target }), on, reason: values.reason }),
    success: on ? `已紧急停止：${who}` : `已恢复：${who}`
  })
}

export default {
  id: 'kill',
  title: '紧急停止',
  badge: 'kill',
  autoRefresh: false, // 页面上有下拉选择，自动刷新会把选好的冲掉；顶栏的红条会自己轮询
  mount(ctx, host) {
    let reload = () => {}
    const afterAction = () => reload({ silent: true })

    function activeRows(kill) {
      const rows = []
      if (kill.global) rows.push({ scope: 'global', target: null, ...kill.global })
      for (const o of kill.owners) rows.push({ scope: 'owner', ...o })
      for (const b of kill.bots) rows.push({ scope: 'bot', ...b })
      return rows
    }

    reload = asyncPanel(host, async () => {
      const [{ kill }, { bots }] = await Promise.all([ctx.api.get('overview'), ctx.api.get('bots')])
      const rows = activeRows(kill)
      const live = bots.filter(b => b.status !== 'revoked')
      const ownerNames = new Map(live.map(b => [b.owner, b.ownerName]))
      const owners = [...ownerNames.keys()].sort()

      const statusPanel = rows.length
        ? h(
            'div',
            { class: 'kill-status on', role: 'status' },
            h('h2', null, '⚠ 紧急停止生效中'),
            h(
              'ul',
              { class: 'kill-list' },
              rows.map(r =>
                h(
                  'li',
                  null,
                  h('div', null, badge(scopeLabel(r.scope), 'bad'), ' ', r.by === 'system' ? badge('系统自动隔离', 'bad', '限速 / 刷屏 / 群发命中，系统按暂停处理') : null, ' ', h('strong', null, r.scope === 'global' ? '全部 bot 之间的消息' : r.scope === 'owner' ? personLabel(r.target, r.targetName) : r.target), ' ', h('span', { class: 'muted' }, r.by === 'system' ? '· 系统于 ' : `· ${r.by} 于 `), timeEl(r.at, ctx.now())),
                  h('div', { class: 'muted' }, `理由：${r.reason}`),
                  button('恢复', { tone: 'primary', onclick: async () => (await openKillDialog(ctx, { scope: r.scope, target: r.target, on: false })) && afterAction() })
                )
              )
            )
          )
        : h('div', { class: 'kill-status off', role: 'status' }, h('h2', null, '✓ 没有任何紧急停止'), h('p', null, '所有 bot 之间的消息正常收发。'))

      const ownerSelect = h('select', { id: 'kill-owner', 'aria-label': '选择主人' }, owners.map(o => h('option', { value: o }, personLabel(o, ownerNames.get(o)))))
      const botSelect = h('select', { id: 'kill-bot', 'aria-label': '选择 bot' }, live.map(b => h('option', { value: b.id }, `${b.displayName || b.id}（${b.id}）`)))

      const controls = h(
        'div',
        { class: 'kill-controls' },
        h('div', { class: 'card danger-card' }, h('h3', null, '全局停止'), h('p', { class: 'muted' }, '暂停所有 bot 之间的消息。管理后台不受影响。'), button(kill.global ? '已在全局停止中' : '全局紧急停止…', { tone: 'danger', small: false, disabled: Boolean(kill.global), onclick: async () => (await openKillDialog(ctx, { scope: 'global', on: true })) && afterAction() })),
        h(
          'div',
          { class: 'card' },
          h('h3', null, '停某个人名下的全部 bot'),
          h('label', { for: 'kill-owner', class: 'sr-only' }, '主人'),
          ownerSelect,
          button('停止这个人的全部 bot…', { tone: 'danger-outline', small: false, disabled: owners.length === 0, onclick: async () => ownerSelect.value && (await openKillDialog(ctx, { scope: 'owner', target: ownerSelect.value, on: true })) && afterAction() })
        ),
        h(
          'div',
          { class: 'card' },
          h('h3', null, '停某一个 bot'),
          h('label', { for: 'kill-bot', class: 'sr-only' }, 'bot'),
          botSelect,
          button('停止这个 bot…', { tone: 'danger-outline', small: false, disabled: live.length === 0, onclick: async () => botSelect.value && (await openKillDialog(ctx, { scope: 'bot', target: botSelect.value, on: true })) && afterAction() })
        )
      )
      return h('div', null, statusPanel, section('停止', {}, controls), h('p', { class: 'muted foot' }, '「系统自动隔离」是母舰发现某个 bot 刷屏或群发后自动按暂停处理的（会通知它的主人和管理员收件箱）；确认没问题后点「恢复」。被停的 bot 发不出也收不到（返回 PAUSED），它的插件会收到通知并停止唤醒；恢复后自动继续。停止和恢复都会写审计，记下是哪位管理员。'))
    })
    return { refresh: opts => reload(opts) }
  }
}
