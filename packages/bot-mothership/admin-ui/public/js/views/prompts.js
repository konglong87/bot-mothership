import { reasonField } from '../actions.js'
import { fmtTime, h, qs, timeAbs } from '../dom.js'
import { personLabel } from '../labels.js'
import { asyncPanel, badge, button, emptyCard, filterBar, pageHead, statTiles } from '../ui.js'
import { avatarEl, botTag, reasonFree } from './shared.js'

const WINDOWS = [
  ['', '全部时间'],
  ['24h', '最近 24 小时'],
  ['7d', '最近 7 天'],
  ['30d', '最近 30 天'],
  ['lastweek', '上一个自然周']
]
const methodLabel = m => (m === 'ai' ? 'AI 总结' : '统计摘要')
const day = iso => fmtTime(iso).slice(0, 5)
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
/** 一条的日期分组：本机时区的「12-11 周四」。 */
const dayKey = iso => `${fmtTime(iso).slice(0, 5)} ${WEEKDAYS[new Date(iso).getDay()]}`
const mondayOf = nowMs => {
  const d = new Date(nowMs)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7))
}

/** 会话日志：成员亲手对自己 bot 打的字（不含 AI 的回答）。列表只有元数据；看正文要写理由，每次查看写审计（审计里没有正文和关键词）。 */
export default {
  id: 'prompts',
  title: '会话日志',
  autoRefresh: false,
  mount(ctx, host) {
    const tilesHost = h('div')
    const summaryHost = h('div', { class: 'results' })
    const listHost = h('div', { class: 'results' })
    const bodiesHost = h('div', { class: 'prompt-bodies-host' })
    // 页面上当前的筛选（点「查询」才更新）
    const state = { owner: '', bot: '', window: '', q: '' }
    let reloadSummaries = () => {}
    let reloadPrompts = () => {}
    let reloadTiles = () => {}
    let bar = null

    /** 时间窗口 → since / until（本地时间）。 */
    const range = key => {
      const nowMs = ctx.now()
      if (key === '24h') return { since: new Date(nowMs - 86_400_000).toISOString() }
      if (key === '7d') return { since: new Date(nowMs - 7 * 86_400_000).toISOString() }
      if (key === '30d') return { since: new Date(nowMs - 30 * 86_400_000).toISOString() }
      if (key === 'lastweek') {
        const monday = mondayOf(nowMs)
        return { since: new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - 7).toISOString(), until: monday.toISOString() }
      }
      return {}
    }
    const current = () => {
      const v = bar ? bar.values() : state
      return { owner: v.owner, bot: v.bot, window: v.window, q: v.q }
    }
    // bot 只在已经加载的列表里筛（母舰的列表接口按人和时间筛）
    const filterOf = f => ({ ...(f.owner ? { owner: f.owner } : {}), ...range(f.window) })
    const describe = f => [f.owner ? `人：${personLabel(f.owner)}` : '所有人', WINDOWS.find(([k]) => k === f.window)?.[1] ?? '全部时间', f.q ? `关键词「${f.q}」` : null].filter(Boolean).join('，')

    // ---------- 看正文：先填理由（至少 2 个字），母舰写审计 admin.prompts.viewed，再把正文显示在页面里 ----------
    async function viewBodies({ id, offset = 0, filter, label }) {
      const f = filter ?? current()
      const done = await ctx.openDialog({
        title: id ? '查看这条会话日志的正文' : '查看这批会话日志的正文',
        intro: h('p', { class: 'intro' }, `${label ?? describe(f)}。会话日志正文默认不显示；查看会写进审计（admin.prompts.viewed），记下是哪位管理员、什么理由；审计里不带正文${f.q ? '和关键词' : ''}。`),
        fields: [reasonField({ required: true, hint: '例如：做每周总结前核对一下' })],
        confirmLabel: '查看正文',
        submit: v => ctx.api.post('prompts/view', { reason: v.reason, ...(id ? { id } : { ...filterOf(f), ...(f.q ? { q: f.q } : {}) }), limit: 200, ...(offset ? { offset } : {}) })
      })
      if (!done) return
      showBodies(done.result, { id, filter: f })
    }

    function showBodies(r, { id, filter }) {
      const items = r.prompts.map(p =>
        h(
          'article',
          { class: 'card item prompt-item' },
          h('div', { class: 'item-head' }, h('strong', null, personLabel(p.owner, p.ownerName)), botTag(ctx, p.botId), h('span', { class: 'muted' }, timeAbs(p.at, ctx.now())), h('span', { class: 'muted small-text' }, `${p.conversation} #${p.seq} · ${p.chars} 字`)),
          h('pre', { class: 'body-text' }, p.text)
        )
      )
      bodiesHost.replaceChildren(
        h(
          'section',
          { class: 'prompt-bodies card-block' },
          h('h3', null, `正文（${r.count} 条）`),
          h('p', { class: 'muted small-text' }, '这次查看已写入审计。只有成员亲手打的字，不含 AI 的回答。'),
          items.length ? h('div', { class: 'items' }, items) : emptyCard({ icon: 'prompts', text: '没有符合条件的会话日志' }),
          h('div', { class: 'row-actions' }, r.next !== null ? button('看后面的…', { onclick: () => viewBodies({ ...(id ? { id } : {}), filter, offset: r.next }) }) : null, button('收起', { onclick: () => bodiesHost.replaceChildren() }))
        )
      )
      bodiesHost.scrollIntoView?.({ block: 'nearest' })
    }

    // ---------- 顶部一排小数字 ----------
    reloadTiles = asyncPanel(tilesHost, async () => {
      const since = mondayOf(ctx.now()).toISOString()
      const [week, people, switchView] = await Promise.all([ctx.api.get(`prompts${qs({ since, limit: 1 })}`), ctx.api.get('people'), ctx.api.get('settings/prompt-log')])
      const active = week.people.length
      const total = people.people.filter(p => p.bots > 0).length
      const on = switchView.settings.find(s => s.key === 'enabled')?.value !== false
      return statTiles([
        { label: '本周条数', value: week.people.reduce((n, p) => n + p.count, 0) },
        { label: '在用的成员', value: active, title: '这周有会话日志上传的成员数' },
        on ? { label: '本周没有记录', value: Math.max(0, total - active), title: '成员自己在插件里关了，或者这周没怎么用 bot；母舰分不出来' } : { label: '团队总开关', value: '已关', tone: 'bad', title: '在「设置 → 会话日志」里打开' }
      ])
    })

    // ---------- 每周总结：最新一份放在卡片里，往期折起来 ----------
    async function openSummary(week) {
      const { summary: s } = await ctx.api.get(`prompts/summaries/${encodeURIComponent(week)}`)
      await ctx.infoDialog({
        title: `会话日志周报 ${s.week}`,
        intro: `${rangeText(s)} · ${methodLabel(s.method)} · 共 ${s.promptCount} 条。只有成员亲手打的字，不含 AI 的回答。`,
        content: h(
          'div',
          { class: 'summary-detail' },
          h('h3', null, '全队概览'),
          h('p', { class: 'summary-text' }, s.overview),
          s.people.map(p => h('article', { class: 'card item' }, h('div', { class: 'item-head' }, h('strong', null, personLabel(p.owner, p.ownerName)), h('span', { class: 'muted' }, `${p.count} 条 · 活跃 ${p.activeDays} 天`)), h('p', { class: 'summary-text' }, p.summary)))
        )
      })
    }
    const rangeText = s => `${day(s.weekStart)} ～ ${day(new Date(Date.parse(s.weekEnd) - 3_600_000).toISOString())}`

    reloadSummaries = asyncPanel(summaryHost, async () => {
      const { summaries } = await ctx.api.get('prompts/summaries')
      const generate = async e => {
        e.currentTarget.disabled = true
        try {
          const r = await ctx.api.post('prompts/summaries/generate', {})
          ctx.toast(r.summary === null ? '上一周没有会话日志，没有生成' : r.created ? `已生成 ${r.summary.week} 的总结，并放进管理员收件箱` : `${r.summary.week} 的总结已经有了，不会重复生成`)
          reloadSummaries({ silent: true })
        } catch (err) {
          ctx.toast(err.message, 'bad')
          e.currentTarget.disabled = false
        }
      }
      if (!summaries.length) return emptyCard({ icon: 'prompts', text: '还没有周报', hint: '每周一早上会自动对上一周的会话日志出一份（放进管理员收件箱，这里也能看）；上一周没有会话日志就不出。想现在就看，可以补生成一份。', actionLabel: '生成上一周的总结', onAction: generate })
      const [latest, ...older] = summaries
      const generateButton = button('生成上一周的总结', { title: '平时每周一早上自动生成；错过了或想现在就看，点这里补一份（这一周已经生成过的不会重复）', onclick: generate })
      return h(
        'div',
        { class: 'summary-card-body' },
        h(
          'div',
          { class: 'summary-latest' },
          h('div', { class: 'summary-meta' }, h('strong', null, latest.week), h('span', { class: 'muted small-text' }, rangeText(latest)), badge(methodLabel(latest.method), latest.method === 'ai' ? 'ok' : 'info', latest.method === 'ai' ? '用模型接口总结的' : '没有用 AI：每人条数、活跃天数、高频词、最近几条'), h('span', { class: 'muted small-text' }, `${latest.promptCount} 条 · ${latest.people} 人`)),
          h('p', { class: 'muted small-text' }, '周报的内容点「看周报」才显示（和以前一样）。'),
          h('div', { class: 'row-actions' }, button('看周报', { onclick: () => openSummary(latest.week).catch(err => ctx.toast(err.message, 'bad')) }), generateButton)
        ),
        older.length
          ? h(
              'details',
              { class: 'fold summary-table' },
              h('summary', null, `往期周报（${older.length}）`),
              h('ul', { class: 'summary-older' }, older.map(s => h('li', { class: 'summary-item' }, h('strong', null, s.week), h('span', { class: 'muted small-text' }, rangeText(s)), badge(methodLabel(s.method), s.method === 'ai' ? 'ok' : 'info'), h('span', { class: 'muted small-text' }, `${s.promptCount} 条 · ${s.people} 人`), button('看周报', { onclick: () => openSummary(s.week).catch(err => ctx.toast(err.message, 'bad')) }))))
            )
          : null
      )
    })

    // ---------- 会话日志列表：按天分组（要理由时只有元数据；测试期免理由时带正文，默认露两行，点开看全文） ----------
    reloadPrompts = asyncPanel(listHost, async () => {
      const f = current()
      Object.assign(state, f)
      const base = { ...filterOf(f), limit: 50 }
      const free = reasonFree(ctx)
      const page = offset => (free ? ctx.api.post('prompts/view', { ...base, ...(f.q ? { q: f.q } : {}), ...(offset ? { offset } : {}) }) : ctx.api.get(`prompts${qs({ ...base, ...(offset ? { offset } : {}) })}`))
      const first = await page(0)
      const all = [...first.prompts]
      let next = first.next
      const people = free ? (await ctx.api.get(`prompts${qs({ ...filterOf(f), limit: 1 })}`)).people : first.people

      const botIds = [...new Set(all.map(p => p.botId))].sort()
      const botOptions = [['', `全部 bot（${botIds.length}）`], ...botIds.map(id => [id, ctx.hasBotName(id) ? `${ctx.botName(id)}（${id}）` : id]), ...(f.bot && !botIds.includes(f.bot) ? [[f.bot, f.bot]] : [])]
      bar = filterBar(
        [
          { name: 'owner', label: '成员', type: 'select', options: [['', `全部（${people.length} 人）`], ...people.map(p => [p.owner, personLabel(p.owner, p.ownerName)]), ...(f.owner && !people.some(p => p.owner === f.owner) ? [[f.owner, personLabel(f.owner)]] : [])], value: f.owner },
          { name: 'bot', label: 'bot', type: 'select', options: botOptions, value: f.bot },
          { name: 'window', label: '时间', type: 'select', options: WINDOWS, value: f.window },
          { name: 'q', label: free ? '搜索（搜正文）' : '搜索（搜正文，要填理由）', placeholder: free ? '例如：迁移、REQ-0008' : '只在「查看正文」时用', value: f.q }
        ],
        () => reloadPrompts()
      )

      const wrap = h('div', { class: 'log-list' })
      const paint = () => {
        const shown = f.bot ? all.filter(p => p.botId === f.bot) : all
        if (!shown.length) {
          wrap.replaceChildren(emptyCard({ icon: 'prompts', text: '没有符合条件的会话日志', hint: '换个筛选条件试试；成员的插件开着「同步会话日志」、对自己的 bot 说话以后，这里就会出现（如果管理员关了团队总开关就不会有新的）。', actionLabel: '去设置页看总开关', href: '#/settings' }))
          return
        }
        const groups = []
        for (const p of shown) {
          const key = dayKey(p.at)
          if (groups.at(-1)?.key !== key) groups.push({ key, items: [] })
          groups.at(-1).items.push(p)
        }
        const nodes = groups.map(g => h('section', { class: 'log-day' }, h('h3', { class: 'log-day-title' }, g.key, h('span', { class: 'muted small-text' }, ` · ${g.items.length} 条`)), g.items.map(item)))
        const tail = next !== null ? h('div', { class: 'more' }, button('加载更多', { onclick: loadMore })) : h('p', { class: 'muted foot' }, free ? `共 ${all.length} 条，没有更多了。` : `共 ${all.length} 条，没有更多了。列表里只有元数据，看正文要填理由。`)
        wrap.replaceChildren(...nodes, tail)
      }
      function item(p) {
        const who = personLabel(p.owner, p.ownerName)
        const head = h('div', { class: 'log-head' }, avatarEl(null, who), h('strong', { class: 'log-owner' }, who), botTag(ctx, p.botId), h('span', { class: 'log-time muted small-text' }, timeAbs(p.at, ctx.now())), h('span', { class: 'muted small-text log-conv' }, `${p.conversation} #${p.seq} · ${p.chars ?? [...p.text].length} 字`))
        if (!free) return h('article', { class: 'log-item' }, head, button('看正文…', { onclick: () => viewBodies({ id: p.id, filter: f, label: `${who} 在 ${fmtTime(p.at)} 的一条会话日志（${p.chars} 字）` }) }))
        const body = h('div', { class: 'log-text prompt-text clamp-2' }, p.text)
        const long = [...p.text].length > 80 || p.text.includes('\n')
        const toggle = long
          ? button('展开', {
              onclick: () => {
                const folded = body.classList.toggle('clamp-2')
                toggle.textContent = folded ? '展开' : '收起'
              }
            })
          : null
        return h('article', { class: 'log-item' }, head, body, toggle)
      }
      async function loadMore(e) {
        e.currentTarget.disabled = true
        try {
          const more = await page(all.length)
          all.push(...more.prompts)
          next = more.next
        } catch (err) {
          ctx.toast(err.message, 'bad')
        }
        paint()
      }
      paint()
      return h('div', null, bar.el, wrap)
    })

    const refreshAll = opts => {
      reloadTiles(opts)
      reloadSummaries(opts)
      reloadPrompts(opts)
    }
    const actions = [button('刷新', { onclick: () => refreshAll() }), reasonFree(ctx) ? null : button('查看当前筛选的正文…', { tone: 'primary', onclick: () => viewBodies({}) })].filter(Boolean)
    host.append(
      pageHead({ title: '会话日志', intro: '成员亲手对自己 bot 打的字，用来做每周总结。', actions }),
      h('p', { class: 'notice', role: 'note' }, '只记成员亲手打的字，不含 AI 的回答；成员可以在插件里关掉；保留 90 天。'),
      h(
        'details',
        { class: 'fold notice-more' },
        h('summary', null, '详细说明'),
        h('p', { class: 'muted small-text' }, '由成员电脑上的插件脱敏、截断后上传（不含 AI 的回答、不含工具输出）。要不要填理由看「设置 → 查看正文」：测试期默认不用填，列表里直接带正文、能按关键词搜；关掉以后列表只显示谁、什么时候、多少字，看正文要写理由。每次查看都会写进审计（admin.prompts.viewed），审计里不带正文。成员能在插件的「接入母舰」页随时关掉「同步会话日志」；团队总开关和保留天数在「设置」页。')
      ),
      tilesHost,
      h('section', { class: 'card-block' }, h('div', { class: 'card-title' }, h('h3', null, '每周总结'), h('span', { class: 'muted small-text' }, '每周一早上对上一个自然周自动出：每人一段，加一段全队概览，同时放进管理员收件箱。')), summaryHost),
      h('section', { class: 'card-block' }, listHost),
      bodiesHost
    )
    return { refresh: refreshAll }
  }
}
