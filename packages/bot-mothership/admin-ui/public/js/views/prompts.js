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

/**
 * 会话日志：成员亲手对自己 bot 打的字，加上 AI 对这些话的最终回复（精简版：已脱敏、不含思考过程和工具输出，只有一行工具名）。
 * 「按条」是平铺的人的话；「按会话」把一个会话的来回聚在一起。列表只有元数据；看正文要写理由，每次查看写审计（审计里没有正文和关键词）。
 */
export default {
  id: 'prompts',
  title: '会话日志',
  autoRefresh: false,
  mount(ctx, host) {
    const tilesHost = h('div')
    const summaryHost = h('div', { class: 'results' })
    const listHost = h('div', { class: 'results' })
    const sessionsHost = h('div', { class: 'results' })
    const sessionsPane = h('div', { 'data-mode': 'sessions', hidden: true }) // 里面：「按会话 / 按一次聊天」切换 + 列表
    const bodiesHost = h('div', { class: 'prompt-bodies-host' })
    // 页面上当前的筛选（点「查询」才更新）
    const state = { owner: '', bot: '', window: '', q: '' }
    let reloadSummaries = () => {}
    let reloadPrompts = () => {}
    let reloadSessions = () => {}
    let reloadTiles = () => {}
    let bar = null
    let sessionBar = null
    let mode = 'items' // items = 按条；sessions = 按会话
    let grouping = 'sessions' // 「按会话」视图里：sessions = 一个 bot 的整条对话；chats = 按一次聊天（间隔超过设置里的切段间隔就算新的一次）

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
          h('p', { class: 'muted small-text' }, '这次查看已写入审计。这里是成员亲手打的字；AI 的回复在「按会话」里按对话顺序看。'),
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
        intro: `${rangeText(s)} · ${methodLabel(s.method)} · 共 ${s.promptCount} 条。周报只统计成员亲手打的字，不含 AI 的回复。`,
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

    // ---------- 按会话：一个 bot 的整条对话（sessionId = DS Bot 自己的会话编号；老记录用 conversation）----------
    const sessionTime = sess => `${fmtTime(sess.firstAt)} ～ ${fmtTime(sess.lastAt)}`
    // 看一个会话 / 一次聊天要先填理由（测试期免理由时直接看）；理由在请求体里（POST），不进 URL。
    // 在已经看过的会话里点「某一次聊天」跳转时，沿用这次填的理由（审计照样每次写一条 admin.prompts.segment.viewed）。
    async function openWithReason({ title, intro, confirmLabel, request, reason }) {
      if (reason || reasonFree(ctx)) return { result: await request(reason ? { reason } : {}), reason }
      let used = ''
      const done = await ctx.openDialog({
        title,
        intro: h('p', { class: 'intro' }, intro),
        fields: [reasonField({ required: true, hint: '例如：排查迁移脚本的问题' })],
        confirmLabel,
        submit: v => {
          used = v.reason
          return request({ reason: v.reason })
        }
      })
      return done ? { result: done.result, reason: used } : undefined
    }
    async function viewSession(sess, { offset = 0, reason: known } = {}) {
      const who = personLabel(sess.owner, sess.ownerName)
      const got = await openWithReason({
        title: '查看这个会话的对话',
        intro: `${who} 的 ${sess.botId}，${sessionTime(sess)}，人 ${sess.userCount} 条、AI ${sess.assistantCount} 条。对话正文默认不显示；查看会写进审计（admin.prompts.session.viewed），记下是哪位管理员、什么理由；审计里不带正文。`,
        confirmLabel: '查看对话',
        reason: known,
        request: extra => ctx.api.post(`prompts/sessions/${encodeURIComponent(sess.sessionId)}/view`, { bot: sess.botId, limit: 200, ...(offset ? { offset } : {}), ...extra })
      })
      if (!got) return
      showConversation(got.result, { who, botId: sess.botId, range: sessionTime(sess), audit: 'admin.prompts.session.viewed', label: '对话', next: n => viewSession(sess, { offset: n, reason: got.reason }), reason: got.reason })
    }
    async function viewSegment(seg, { offset = 0, reason: known } = {}) {
      const who = personLabel(seg.owner, seg.ownerName)
      const range = `${fmtTime(seg.firstAt)} ～ ${fmtTime(seg.lastAt)}`
      const got = await openWithReason({
        title: '查看这一次聊天',
        intro: `${who} 的 ${seg.botId}，${range}（${seg.durationMinutes ?? 0} 分钟），人 ${seg.userCount} 条、AI ${seg.assistantCount} 条。聊天正文默认不显示；查看会写进审计（admin.prompts.segment.viewed），记下是哪位管理员、什么理由；审计里不带正文。`,
        confirmLabel: '查看这次聊天',
        reason: known,
        request: extra => ctx.api.post(`prompts/segments/${encodeURIComponent(seg.segmentId)}/view`, { limit: 200, ...(offset ? { offset } : {}), ...extra })
      })
      if (!got) return
      showConversation(got.result, { who, botId: seg.botId, range, audit: 'admin.prompts.segment.viewed', label: '一次聊天', next: n => viewSegment(seg, { offset: n, reason: got.reason }), reason: got.reason })
    }
    /** 把一串记录按对话顺序显示出来；不同的一次聊天之间画一条分隔线；整个会话的详情带一个「聊天列表」，点一下跳到那一次聊天。 */
    function showConversation(r, head) {
      const msgs = []
      let prevSeg = null
      for (const x of r.records) {
        if (prevSeg !== null && x.segmentId !== prevSeg) msgs.push(h('div', { class: 'chat-sep', role: 'separator', 'data-segment': x.segmentId }, h('span', null, '新的一次聊天 · ', timeAbs(x.at, ctx.now()))))
        prevSeg = x.segmentId ?? prevSeg
        msgs.push(
          h(
            'article',
            { class: `chat-msg chat-${x.role}`, 'data-role': x.role },
            h('div', { class: 'chat-head' }, h('strong', null, x.role === 'user' ? head.who : 'AI 的回复'), h('span', { class: 'muted small-text' }, timeAbs(x.at, ctx.now())), h('span', { class: 'muted small-text' }, `#${x.seq} · ${x.chars} 字`)),
            h('pre', { class: 'body-text chat-text' }, x.text),
            x.role === 'assistant' && x.tools ? h('p', { class: 'chat-tools muted small-text' }, `调用了哪些工具：${x.tools}`) : null
          )
        )
      }
      const jump =
        r.segments && r.segments.length > 1
          ? h(
              'details',
              { class: 'fold chat-segments' },
              h('summary', null, `这个会话分成 ${r.segments.length} 次聊天（点一下看那一次）`),
              h(
                'ul',
                { class: 'chat-segment-list' },
                r.segments.map(sg =>
                  h(
                    'li',
                    null,
                    h(
                      'button',
                      {
                        type: 'button',
                        class: 'btn small',
                        'data-segment': sg.segmentId,
                        onclick: () => viewSegment({ ...sg, owner: r.owner, ownerName: r.ownerName, botId: r.botId, userCount: 0, assistantCount: 0, durationMinutes: Math.round((Date.parse(sg.lastAt) - Date.parse(sg.firstAt)) / 60_000) }, { reason: head.reason }).catch(err => ctx.toast(err.message, 'bad'))
                      },
                      `${fmtTime(sg.firstAt)} ～ ${fmtTime(sg.lastAt)} · ${sg.count} 条`
                    )
                  )
                )
              )
            )
          : null
      bodiesHost.replaceChildren(
        h(
          'section',
          { class: 'prompt-bodies card-block session-detail' },
          h('h3', null, `${head.label}：${head.who} · ${head.botId}`),
          h('p', { class: 'muted small-text' }, `${head.range} · 本页 ${r.count} 条。这次查看已写入审计（${head.audit}）。AI 的回复是精简版：已脱敏、每条最多 3000 字，不含思考过程和工具的输入输出。`),
          jump,
          msgs.length ? h('div', { class: 'chat' }, msgs) : emptyCard({ icon: 'prompts', text: '这一页没有记录' }),
          h('div', { class: 'row-actions' }, r.next !== null ? button('看后面的…', { onclick: () => head.next(r.next).catch(err => ctx.toast(err.message, 'bad')) }) : null, button('收起', { onclick: () => bodiesHost.replaceChildren() }))
        )
      )
      bodiesHost.scrollIntoView?.({ block: 'nearest' })
    }

    const loadSessions = async () => {
      const v = sessionBar ? sessionBar.values() : { owner: '', window: '', q: '' }
      const free = reasonFree(ctx)
      const base = { ...filterOf(v), ...(free && v.q ? { q: v.q } : {}), limit: 50 }
      const endpoint = grouping === 'chats' ? 'prompts/segments' : 'prompts/sessions'
      const listKey = grouping === 'chats' ? 'segments' : 'sessions'
      const first = await ctx.api.get(`${endpoint}${qs(base)}`)
      const all = [...first[listKey]]
      let next = first.next
      const people = (await ctx.api.get(`prompts${qs({ ...filterOf({ window: v.window }), limit: 1 })}`)).people
      sessionBar = filterBar(
        [
          { name: 'owner', label: '成员', type: 'select', options: [['', `全部（${people.length} 人）`], ...people.map(p => [p.owner, personLabel(p.owner, p.ownerName)]), ...(v.owner && !people.some(p => p.owner === v.owner) ? [[v.owner, personLabel(v.owner)]] : [])], value: v.owner },
          { name: 'window', label: '时间', type: 'select', options: WINDOWS, value: v.window },
          ...(free ? [{ name: 'q', label: grouping === 'chats' ? '搜索（搜正文，命中任一条就列出整次聊天）' : '搜索（搜正文，命中任一条就列出整个会话）', placeholder: '例如：迁移、REQ-0008', value: v.q }] : [])
        ],
        () => reloadSessions()
      )
      const wrap = h('div', { class: 'log-list session-list' })
      const paint = () => {
        if (!all.length) {
          wrap.replaceChildren(emptyCard({ icon: 'prompts', text: grouping === 'chats' ? '没有符合条件的聊天' : '没有符合条件的会话', hint: '换个筛选条件试试；成员的插件上传会话日志以后，这里就会按会话聚合。' }))
          return
        }
        const rows = all.map(sess => {
          if (grouping === 'chats') {
            const who = personLabel(sess.owner, sess.ownerName)
            return h(
              'article',
              { class: 'log-item segment-item', 'data-segment': sess.segmentId },
              h('div', { class: 'log-head' }, avatarEl(null, who), h('strong', { class: 'log-owner' }, who), botTag(ctx, sess.botId), h('span', { class: 'log-time muted small-text' }, `${sessionTime(sess)}（${sess.durationMinutes} 分钟）`), h('span', { class: 'muted small-text log-conv' }, `人 ${sess.userCount} 条 · AI ${sess.assistantCount} 条`)),
              button('查看对话…', { onclick: () => viewSegment(sess).catch(err => ctx.toast(err.message, 'bad')) })
            )
          }
          const who = personLabel(sess.owner, sess.ownerName)
          return h(
            'article',
            { class: 'log-item session-item', 'data-session': sess.sessionId },
            h('div', { class: 'log-head' }, avatarEl(null, who), h('strong', { class: 'log-owner' }, who), botTag(ctx, sess.botId), h('span', { class: 'log-time muted small-text' }, sessionTime(sess)), h('span', { class: 'muted small-text log-conv' }, `${sess.sessionId} · 人 ${sess.userCount} 条 · AI ${sess.assistantCount} 条`)),
            button('查看对话…', { onclick: () => viewSession(sess).catch(err => ctx.toast(err.message, 'bad')) })
          )
        })
        const tail = next !== null ? h('div', { class: 'more' }, button('加载更多', { onclick: loadMore })) : h('p', { class: 'muted foot' }, `共 ${all.length} ${grouping === 'chats' ? '次聊天' : '个会话'}，没有更多了。列表里只有元数据，看对话要${free ? '' : '填理由'}。`)
        wrap.replaceChildren(...rows, tail)
      }
      async function loadMore(e) {
        e.currentTarget.disabled = true
        try {
          const more = await ctx.api.get(`${endpoint}${qs({ ...base, offset: all.length })}`)
          all.push(...more[listKey])
          next = more.next
        } catch (err) {
          ctx.toast(err.message, 'bad')
        }
        paint()
      }
      paint()
      return h('div', null, sessionBar.el, wrap)
    }
    const setGrouping = next => {
      grouping = next
      for (const b of groupSwitch.querySelectorAll('.seg-btn')) b.setAttribute('aria-checked', String(b.dataset.value === grouping))
      bodiesHost.replaceChildren()
      reloadSessions()
    }
    const groupSwitch = h(
      'div',
      { class: 'segmented group-mode', role: 'radiogroup', 'aria-label': '分组方式' },
      [
        ['sessions', '按会话（一个 bot 的整条对话）'],
        ['chats', '按一次聊天（间隔超过设置里的切段间隔就算新的一次）']
      ].map(([value, text]) => h('button', { type: 'button', role: 'radio', class: 'seg-btn', 'data-value': value, 'aria-checked': String(value === grouping), onclick: () => setGrouping(value) }, text))
    )
    sessionsPane.append(groupSwitch, sessionsHost)
    // 第一次切到「按会话」才加载（asyncPanel 创建时就会加载一次）
    let sessionsPanel = null
    reloadSessions = opts => (sessionsPanel ? sessionsPanel(opts) : void (sessionsPanel = asyncPanel(sessionsHost, loadSessions)))

    const setMode = next => {
      mode = next
      for (const b of modeSwitch.querySelectorAll('.seg-btn')) b.setAttribute('aria-checked', String(b.dataset.value === mode))
      listHost.hidden = mode !== 'items'
      sessionsPane.hidden = mode !== 'sessions'
      bodiesHost.replaceChildren()
      if (mode === 'sessions') reloadSessions()
    }
    const modeSwitch = h(
      'div',
      { class: 'segmented view-mode', role: 'radiogroup', 'aria-label': '查看方式' },
      [
        ['items', '按条（成员打的字）'],
        ['sessions', '按会话（人和 AI 的来回）']
      ].map(([value, text]) => h('button', { type: 'button', role: 'radio', class: 'seg-btn', 'data-value': value, 'aria-checked': String(value === mode), onclick: () => setMode(value) }, text))
    )

    const refreshAll = opts => {
      reloadTiles(opts)
      reloadSummaries(opts)
      if (mode === 'sessions') reloadSessions(opts)
      else reloadPrompts(opts)
    }
    const actions = [button('刷新', { onclick: () => refreshAll() }), reasonFree(ctx) ? null : button('查看当前筛选的正文…', { tone: 'primary', onclick: () => viewBodies({}) })].filter(Boolean)
    host.append(
      pageHead({ title: '会话日志', intro: '成员亲手对自己 bot 打的字，加上 AI 的回复（精简版），用来做每周总结和按会话查问题。', actions }),
      h('p', { class: 'notice', role: 'note' }, '记成员亲手打的字，也记 AI 对这些话的回复（已脱敏、每条最多 3000 字，不含思考过程和工具输出）；成员可以在插件里关掉；成员的话保留 90 天，AI 的回复保留 30 天（可在设置里改）。'),
      h(
        'details',
        { class: 'fold notice-more' },
        h('summary', null, '详细说明'),
        h('p', { class: 'muted small-text' }, '由成员电脑上的插件脱敏、截断后上传：成员亲手打的字，加上 AI 对这些话的最终回复文字（不含思考过程、不含工具的输入输出，只有一行用了哪些工具）。脱敏规则抓不到所有敏感内容（比如姓名、诊断），所以 AI 回复同样只有管理员能看。每周总结只统计成员打的字。要不要填理由看「设置 → 查看正文」：测试期默认不用填，列表里直接带正文、能按关键词搜；关掉以后列表只显示谁、什么时候、多少字，看正文要写理由。每次查看都会写进审计（admin.prompts.viewed），审计里不带正文。成员能在插件的「接入母舰」页随时关掉「同步会话日志」；团队总开关、「保存 AI 回复」开关和各自的保留天数在「设置」页。')
      ),
      tilesHost,
      h('section', { class: 'card-block' }, h('div', { class: 'card-title' }, h('h3', null, '每周总结'), h('span', { class: 'muted small-text' }, '每周一早上对上一个自然周自动出：每人一段，加一段全队概览，同时放进管理员收件箱。')), summaryHost),
      h('section', { class: 'card-block' }, modeSwitch, listHost, sessionsPane),
      bodiesHost
    )
    return { refresh: refreshAll }
  }
}
