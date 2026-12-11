import { reasonField } from '../actions.js'
import { fmtTime, h, qs, timeAbs } from '../dom.js'
import { personLabel } from '../labels.js'
import { asyncPanel, badge, button, dataTable, emptyState, filterBar, section } from '../ui.js'
import { botTag, reasonFree } from './shared.js'

const WINDOWS = [
  ['', '全部时间'],
  ['24h', '最近 24 小时'],
  ['7d', '最近 7 天'],
  ['30d', '最近 30 天'],
  ['lastweek', '上一个自然周']
]
const methodLabel = m => (m === 'ai' ? 'AI 总结' : '统计摘要')
const day = iso => fmtTime(iso).slice(0, 5)

/** 会话日志：成员亲手对自己 bot 打的字（不含 AI 的回答）。列表只有元数据；看正文要写理由，每次查看写审计（审计里没有正文和关键词）。 */
export default {
  id: 'prompts',
  title: '会话日志',
  autoRefresh: false,
  mount(ctx, host) {
    const summaryHost = h('div', { class: 'results' })
    const promptHost = h('div', { class: 'results' })
    const bodiesHost = h('div', { class: 'prompt-bodies-host' })
    // 页面上当前的筛选（点「查询」或点人名才更新）
    const state = { owner: '', window: '', q: '' }
    let reloadSummaries = () => {}
    let reloadPrompts = () => {}
    let bar = null

    /** 时间窗口 → since / until（本地时间）。 */
    const range = key => {
      const nowMs = ctx.now()
      if (key === '24h') return { since: new Date(nowMs - 86_400_000).toISOString() }
      if (key === '7d') return { since: new Date(nowMs - 7 * 86_400_000).toISOString() }
      if (key === '30d') return { since: new Date(nowMs - 30 * 86_400_000).toISOString() }
      if (key === 'lastweek') {
        const d = new Date(nowMs)
        const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7))
        return { since: new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - 7).toISOString(), until: monday.toISOString() }
      }
      return {}
    }
    const current = () => {
      const v = bar ? bar.values() : state
      return { owner: v.owner, window: v.window, q: v.q }
    }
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
      showBodies(done.result, { id, filter: f, offset })
    }

    function showBodies(r, { id, filter, offset }) {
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
          { class: 'prompt-bodies' },
          h('h3', null, `正文（${r.count} 条）`),
          h('p', { class: 'muted small-text' }, '这次查看已写入审计。只有成员亲手打的字，不含 AI 的回答。'),
          items.length ? h('div', { class: 'items' }, items) : emptyState('没有符合条件的会话日志'),
          h(
            'div',
            { class: 'row-actions' },
            r.next !== null ? button('看后面的…', { onclick: () => viewBodies({ ...(id ? { id } : {}), filter, offset: r.next }) }) : null,
            button('收起', { onclick: () => bodiesHost.replaceChildren() })
          )
        )
      )
      bodiesHost.scrollIntoView?.({ block: 'nearest' })
    }

    // ---------- 每周总结 ----------
    async function openSummary(week) {
      const { summary: s } = await ctx.api.get(`prompts/summaries/${encodeURIComponent(week)}`)
      await ctx.infoDialog({
        title: `会话日志周报 ${s.week}`,
        intro: `${day(s.weekStart)} ～ ${day(new Date(Date.parse(s.weekEnd) - 3_600_000).toISOString())} · ${methodLabel(s.method)} · 共 ${s.promptCount} 条。只有成员亲手打的字，不含 AI 的回答。`,
        content: h(
          'div',
          { class: 'summary-detail' },
          h('h3', null, '全队概览'),
          h('p', { class: 'summary-text' }, s.overview),
          s.people.map(p => h('article', { class: 'card item' }, h('div', { class: 'item-head' }, h('strong', null, personLabel(p.owner, p.ownerName)), h('span', { class: 'muted' }, `${p.count} 条 · 活跃 ${p.activeDays} 天`)), h('p', { class: 'summary-text' }, p.summary)))
        )
      })
    }

    reloadSummaries = asyncPanel(summaryHost, async () => {
      const { summaries } = await ctx.api.get('prompts/summaries')
      const generate = button('生成上一周的总结', {
        title: '平时每周一早上自动生成；错过了或想现在就看，点这里补一份（这一周已经生成过的不会重复）',
        onclick: async e => {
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
      })
      return h(
        'div',
        null,
        h('div', { class: 'row-actions' }, generate),
        h('div', { class: 'summary-table' }, dataTable(
          [
            { label: '周（周一～周日）', render: s => h('div', null, h('strong', null, s.week), h('div', { class: 'muted small-text' }, `${day(s.weekStart)} ～ ${day(new Date(Date.parse(s.weekEnd) - 3_600_000).toISOString())}`)), cls: 'nowrap' },
            { label: '生成方式', render: s => badge(methodLabel(s.method), s.method === 'ai' ? 'ok' : 'info', s.method === 'ai' ? '用模型接口总结的' : '没有用 AI：每人条数、活跃天数、高频词、最近几条') },
            { label: '会话日志', render: s => `${s.promptCount} 条`, cls: 'nowrap' },
            { label: '人数', render: s => `${s.people} 人`, cls: 'nowrap' },
            { label: '生成时间', render: s => timeAbs(s.createdAt, ctx.now()), cls: 'nowrap' },
            { label: '周报', render: s => button('看周报', { onclick: () => openSummary(s.week).catch(err => ctx.toast(err.message, 'bad')) }), cls: 'nowrap' }
          ],
          summaries,
          { empty: '还没有周报', hint: '每周一早上会自动对上一周的会话日志出一份（放进管理员收件箱，这里也能看）；上一周没有会话日志就不出。' }
        ))
      )
    })

    /** 正文预览：前 140 字，长的能原地展开 / 收起。 */
    function previewCell(text) {
      const chars = [...text]
      if (chars.length <= 140) return h('div', { class: 'prompt-text' }, text)
      const body = h('div', { class: 'prompt-text' }, `${chars.slice(0, 140).join('')}…`)
      const toggle = button('展开', {
        onclick: () => {
          const open = toggle.textContent === '展开'
          body.textContent = open ? text : `${chars.slice(0, 140).join('')}…`
          toggle.textContent = open ? '收起' : '展开'
        }
      })
      return h('div', null, body, toggle)
    }

    // ---------- 会话日志列表（要理由时只有元数据；测试期免理由时带正文） ----------
    reloadPrompts = asyncPanel(promptHost, async () => {
      const f = current()
      Object.assign(state, f)
      const base = { ...filterOf(f), limit: 50 }
      // 测试期免填理由：列表直接带正文（走 POST prompts/view，每次加载写一条审计）、能按关键词搜；要理由时列表只有元数据
      const free = reasonFree(ctx)
      const page = offset => (free ? ctx.api.post('prompts/view', { ...base, ...(f.q ? { q: f.q } : {}), ...(offset ? { offset } : {}) }) : ctx.api.get(`prompts${qs({ ...base, ...(offset ? { offset } : {}) })}`))
      const first = await page(0)
      const all = [...first.prompts]
      let next = first.next
      const people = free ? (await ctx.api.get(`prompts${qs({ ...filterOf(f), limit: 1 })}`)).people : first.people

      bar = filterBar(
        [
          { name: 'owner', label: '人', type: 'select', options: [['', `全部（${people.length} 人）`], ...people.map(p => [p.owner, personLabel(p.owner, p.ownerName)]), ...(f.owner && !people.some(p => p.owner === f.owner) ? [[f.owner, personLabel(f.owner)]] : [])], value: f.owner },
          { name: 'window', label: '时间', type: 'select', options: WINDOWS, value: f.window },
          { name: 'q', label: free ? '关键词（搜正文）' : '关键词（搜正文，要填理由）', placeholder: free ? '例如：迁移、REQ-0008' : '只在「查看正文」时用', value: f.q }
        ],
        () => reloadPrompts(),
        { extra: [button('刷新', { onclick: () => reloadPrompts() }), free ? null : button('查看当前筛选的正文…', { tone: 'primary', onclick: () => viewBodies({}) })].filter(Boolean) }
      )

      const chips = h(
        'div',
        { class: 'people-filter' },
        people.length ? h('span', { class: 'muted small-text' }, '按人：') : null,
        people.map(p =>
          button(`${personLabel(p.owner, p.ownerName)} · ${p.count} 条`, {
            tone: 'person-chip',
            title: `最近一条：${fmtTime(p.lastAt)}`,
            onclick: () => {
              bar.el.querySelector('select[name="owner"]').value = p.owner
              reloadPrompts()
            }
          })
        )
      )

      const wrap = h('div')
      const paint = () => {
        const table = dataTable(
          [
            { label: '时间', render: p => timeAbs(p.at, ctx.now()), cls: 'nowrap' },
            { label: '人', render: p => personLabel(p.owner, p.ownerName) },
            { label: 'bot', render: p => botTag(ctx, p.botId) },
            { label: '对话', render: p => h('span', { class: 'muted small-text' }, `${p.conversation} #${p.seq}`) },
            { label: '字数', render: p => `${p.chars ?? [...p.text].length} 字`, cls: 'num' },
            free
              ? { label: '正文', render: p => previewCell(p.text), cls: 'prompt-text-col' }
              : { label: '正文', render: p => button('看正文…', { onclick: () => viewBodies({ id: p.id, filter: f, label: `${personLabel(p.owner, p.ownerName)} 在 ${fmtTime(p.at)} 的一条会话日志（${p.chars} 字）` }) }), cls: 'nowrap' }
          ],
          all,
          { empty: '没有符合条件的会话日志', hint: '换个筛选条件试试；成员的插件开着「会话日志」、对自己的 bot 说话以后，这里就会出现（如果管理员关了团队总开关就不会有新的）。' }
        )
        const tail = next !== null ? h('div', { class: 'more' }, button('加载更多', { onclick: loadMore })) : all.length ? h('p', { class: 'muted foot' }, free ? `共 ${all.length} 条，没有更多了。` : `共 ${all.length} 条，没有更多了。列表里只有元数据，看正文要填理由。`) : null
        wrap.replaceChildren(...[h('div', { class: 'prompt-table' }, table), tail].filter(Boolean))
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
      return h('div', null, bar.el, people.length ? chips : null, wrap)
    })

    host.append(
      h('p', { class: 'muted intro' }, '这里是成员亲手对自己 bot 打的字（不含 AI 的回答、不含工具输出），由成员电脑上的插件脱敏、截断后上传，用来做每周总结。要不要填理由看「设置 → 查看正文」：测试期默认不用填，列表里直接带正文、能按关键词搜；关掉以后列表只显示谁、什么时候、多少字，看正文要写理由。每次查看都会写进审计（admin.prompts.viewed），审计里不带正文。成员能在插件的「接入母舰」页随时关掉「同步会话日志」；团队总开关和保留天数在「设置」页。'),
      section('每周总结', { intro: '每周一早上对上一个自然周自动出：每人一段「这周主要在做什么 / 问了哪些问题」，加一段全队概览，同时放进管理员收件箱。' }, summaryHost),
      section('会话日志', {}, promptHost, bodiesHost)
    )
    return {
      refresh: opts => {
        reloadSummaries(opts)
        reloadPrompts(opts)
      }
    }
  }
}
