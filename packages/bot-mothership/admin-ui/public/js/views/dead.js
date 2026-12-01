import { runAction } from '../actions.js'
import { h, timeEl } from '../dom.js'
import { kindLabel } from '../labels.js'
import { asyncPanel, button, dataTable, section } from '../ui.js'
import { botTag } from './shared.js'

export default {
  id: 'dead',
  title: '死信和熔断',
  badge: 'dead',
  autoRefresh: true,
  mount(ctx, host) {
    const deadHost = h('div')
    const breakerHost = h('div')
    let reloadDead = () => {}
    let reloadBreakers = () => {}
    const refreshAll = () => {
      reloadDead({ silent: true })
      reloadBreakers({ silent: true })
    }

    reloadDead = asyncPanel(deadHost, async () => {
      const { deadLetters } = await ctx.api.get('dead-letters')
      return dataTable(
        [
          { label: '消息', render: m => h('div', null, h('code', null, m.id), h('div', { class: 'muted' }, kindLabel(m.kind), m.workItem ? ` · ${m.workItem}` : '')) },
          { label: '谁 → 谁', render: m => h('div', null, botTag(ctx, m.sender), ' → ', botTag(ctx, m.recipient)) },
          { label: '领取次数', render: m => String(m.attempts), cls: 'num' },
          { label: '原因', render: m => m.lastError ?? h('span', { class: 'muted' }, '—') },
          { label: '进入死信', render: m => timeEl(m.deadAt, ctx.now()) },
          {
            label: '操作',
            render: m =>
              button('重新投递…', {
                onclick: async () => {
                  const done = await runAction(ctx, { title: `重新投递 ${m.id}`, intro: `把这条消息放回收件人（${m.recipient}）的队列，领取次数清零。收件人如果还是处理不了，会再次变成死信。`, confirmLabel: '重新投递', path: `dead-letters/${encodeURIComponent(m.id)}/redeliver`, success: `${m.id} 已放回队列` })
                  if (done) refreshAll()
                }
              })
          }
        ],
        deadLetters,
        { empty: '没有死信 ✓', hint: '消息重试多次仍然没人处理成功才会进到这里，不会丢。' }
      )
    })

    reloadBreakers = asyncPanel(breakerHost, async () => {
      const { breakers } = await ctx.api.get('breakers')
      return dataTable(
        [
          { label: '来回的两个 bot', render: b => h('div', null, b.pairKey.split('|').map((p, i) => [i ? ' ⇄ ' : null, botTag(ctx, p.replace(/^bot:/, ''))])) },
          { label: '工作项', render: b => b.workItem },
          { label: '熔断于', render: b => timeEl(b.openedAt, ctx.now()) },
          {
            label: '操作',
            render: b =>
              button('重置熔断…', {
                onclick: async () => {
                  const done = await runAction(ctx, { title: '重置熔断', intro: `「${b.pairKey}」在 ${b.workItem} 上来回消息太多被熔断了。重置后它们可以继续互发；请先确认不是在死循环。`, confirmLabel: '重置熔断', path: `breakers/${encodeURIComponent(b.id)}/reset`, success: '熔断已重置' })
                  if (done) refreshAll()
                }
              })
          }
        ],
        breakers,
        { empty: '没有熔断 ✓', hint: '两个 bot 在同一个工作项上来回太多次，母体会自动熔断并出现在这里。' }
      )
    })

    host.append(section('死信', { intro: '重试多次仍然没人处理成功的消息，放在这里不会丢。' }, deadHost), section('熔断', { intro: '两个 bot 在同一个工作项上来回太多次，母体自动停掉了它们之间的消息。' }, breakerHost))
    return { refresh: opts => { reloadDead(opts); reloadBreakers(opts) } }
  }
}
