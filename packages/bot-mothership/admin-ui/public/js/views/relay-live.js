import { h, timeEl } from '../dom.js'
import { relayLaneSvg, relayRunStateLabel, startLivePoll } from '../relay-graph.js'
import { asyncPanel, badge, button, emptyState } from '../ui.js'
import { showWorkItemDetail } from './board.js'

const TONE = { running: 'info', waiting_human: 'warn', queued: 'warn', done: 'ok' }
const STEP_NAME = { deploy: '部署', test: '测试' }

/** 顶上一条：每个测试环境现在被谁占着、几个关卡在等你、今天打回了几次。 */
function strip(data) {
  const s = data.summary ?? {}
  const env = l =>
    h(
      'li',
      { class: 'rl-env', 'data-env': l.env },
      h('strong', null, `环境 ${l.env}`),
      l.heldBy ? h('span', { class: 'rl-env-held' }, `${l.heldBy} 占着（${STEP_NAME[l.step] ?? l.step}）`, l.since ? [' · ', timeEl(l.since)] : null) : h('span', { class: 'muted' }, '空闲'),
      l.queue?.length ? h('span', { class: 'rl-env-queue' }, `排队 ${l.queue.length}：${l.queue.map(q => q.workItem).join('、')}`) : null
    )
  return h(
    'div',
    { class: 'rl-strip', role: 'group', 'aria-label': '接力概况' },
    h('ul', { class: 'rl-envs' }, data.locks?.length ? data.locks.map(env) : h('li', { class: 'muted' }, '还没有仓库启用接力')),
    h(
      'div',
      { class: 'rl-counts' },
      h('a', { class: `rl-count${s.waitingGates ? ' warn' : ''}`, href: '#/gates', 'data-count': 'gates' }, h('b', null, s.waitingGates ?? 0), '个关卡等你确认'),
      h('span', { class: `rl-count${s.waitingHuman ? ' warn' : ''}`, 'data-count': 'human' }, h('b', null, s.waitingHuman ?? 0), '个转人处理'),
      h('span', { class: `rl-count${s.bouncesToday ? ' bad' : ''}`, 'data-count': 'bounces' }, h('b', null, s.bouncesToday ?? 0), '次打回（今天）'),
      h('span', { class: 'rl-count', 'data-count': 'active' }, h('b', null, s.active ?? 0), '个在跑')
    )
  )
}

export default {
  id: 'relay-live',
  title: '接力实况',
  // 这一页自己每 3 秒刷新（页面看得见的时候），不跟外壳的 12 秒走
  autoRefresh: false,
  mount(ctx, host) {
    const body = h('div', { class: 'rl-body' })
    const row = g =>
      h(
        'article',
        {
          class: `rl-row st-${g.state}`,
          'data-work-item': g.workItem,
          'data-state': g.state,
          tabindex: '0',
          role: 'button',
          'aria-label': `${g.workItem} ${g.title}，点开看详情`,
          onclick: e => {
            if (!e.target.closest('a, .rg-tip')) void open(g)
          },
          onkeydown: e => {
            if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
              e.preventDefault()
              void open(g)
            }
          }
        },
        h(
          'div',
          { class: 'rl-meta' },
          h('div', { class: 'rl-id' }, h('code', null, g.workItem), badge(relayRunStateLabel(g.state), TONE[g.state] ?? 'muted'), g.round > 1 ? h('span', { class: 'bc-rework', title: '打回开发后重新走的第几轮 / 轮数上限' }, `第 ${g.round} / ${g.maxRounds} 轮`) : null),
          g.title && g.title !== g.workItem ? h('div', { class: 'rl-title', title: g.title }, g.title) : null, // 没有需求标题时标题就是编号，不重复写
          h('div', { class: 'rl-sub muted' }, g.repo, ' · ', g.state === 'done' ? ['验收于 ', timeEl(g.finishedAt, ctx.now())] : ['更新于 ', timeEl(g.updatedAt, ctx.now())])
        ),
        h('div', { class: 'rl-lane' }, relayLaneSvg(g))
      )
    const open = g => showWorkItemDetail(ctx, { workItem: g.workItem, title: g.title })

    const reload = asyncPanel(body, async () => {
      const data = await ctx.api.get('relay/live')
      const items = Array.isArray(data.items) ? data.items : []
      const active = items.filter(g => g.state !== 'done')
      const finished = items.filter(g => g.state === 'done')
      return h(
        'div',
        null,
        strip(data),
        items.length === 0 ? emptyState('现在没有在跑的接力，最近 24 小时也没有结束的', '启用了接力的仓库里，开发交了 mr 之后，这个工作项的链路会出现在这里，一行一条，3 秒刷新一次。') : null,
        active.length ? h('section', { class: 'rl-group' }, h('h2', { class: 'rl-group-title' }, `在跑（${active.length}）`), active.map(row)) : null,
        finished.length ? h('section', { class: 'rl-group' }, h('h2', { class: 'rl-group-title' }, `最近 24 小时验收的（${finished.length}）`), finished.map(row)) : null
      )
    })
    host.append(h('p', { class: 'muted small-text' }, '一行一个接力工作项：圆点是环节、菱形是关卡；点一行看大图和时间线。页面开着、看得见的时候每 3 秒刷新一次；完成的留 24 小时。'), h('div', { class: 'filter-actions rl-actions' }, button('刷新', { onclick: () => reload() })), body)
    startLivePoll(ctx, body, () => reload({ silent: true }), { skipWhenDialog: true })
    return { refresh: opts => reload(opts) }
  }
}
