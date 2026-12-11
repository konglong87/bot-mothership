import { reasonBody, reasonField, runAction } from '../actions.js'
import { clear, h, timeAbs, timeEl } from '../dom.js'
import { actorLabel, boardBadgeLabel, handoffStateLabel, roleLabel } from '../labels.js'
import { fmtDur, relayLaneSvg } from '../relay-graph.js'
import { asyncPanel, badge, button, emptyState } from '../ui.js'
import { showWorkItemDetail } from './board.js'

/**
 * 交接页：按「任务」（工作项）分组，一个任务一个可折叠的分组，交接在组里按链路顺序排成时间线。
 *   组头：编号 + 标题、任务状态、现在停在哪一步、第几轮、交接数；接力的任务右边是那条小链路图。
 *   组内：每个交接一行（步骤、承办、状态、用时、最后一句原因、文件引用）；接力的按开发提交（sha）分段，打回后新提交就是新的一段。
 * 数据是现有的三个接口：交接、工作项（标题和状态）、接力实况（小图，取不到就没有图）。只在页面里分组，不加新接口。
 */

const GROUP_LIMIT = 30
const TASK_TONE = { active: 'info', clarifying: 'warn', waiting_human: 'warn', stuck: 'bad', failed: 'bad', done: 'ok', cancelled: 'muted' }
const DOT = { done: 'done', in_progress: 'running', routed: 'running', needs_review: 'running', in_review: 'running', blocked: 'warn', failed: 'bad', cancelled: 'idle', new: 'idle' }
const RELAY_STEP = { dev: '返工', review: '审核', merge: '合并', deploy: '部署', test: '测试' }
const OPEN_STATES = ['new', 'routed', 'in_progress', 'needs_review', 'in_review', 'blocked']

/** 筛选条上的四类（按任务状态）：要处理 = 等人 / 卡住 / 失败。 */
const CATEGORIES = [
  ['', '全部'],
  ['attention', '要处理'],
  ['running', '进行中'],
  ['done', '已完成']
]
const categoryOf = kind => (kind === 'waiting_human' || kind === 'stuck' || kind === 'failed' ? 'attention' : kind === 'done' || kind === 'cancelled' ? 'done' : 'running')
const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text)
const noOf = id => Number(/-([0-9]+)$/.exec(id)?.[1] ?? 0)

/** 这个交接做的是哪一步：接力的看 relay.step，其余看承办的角色。 */
const stepName = ho => (ho.relay ? (ho.assignee.kind === 'person' && ho.relay.humanFor ? `${RELAY_STEP[ho.relay.step] ?? ho.relay.step}（转人）` : (RELAY_STEP[ho.relay.step] ?? ho.relay.step)) : ho.assignee.role ? roleLabel(ho.assignee.role) : '交接')

/** 一个任务没有看板卡片时，用它的交接自己判断状态。 */
const kindFromHandoffs = list => {
  const open = list.filter(x => OPEN_STATES.includes(x.state))
  if (open.some(x => x.assignee.kind === 'person' && x.relay?.humanFor)) return 'waiting_human'
  if (open.length) return 'active'
  if (list.at(-1)?.state === 'failed') return 'failed'
  return list.at(-1)?.state === 'cancelled' ? 'cancelled' : 'done'
}

/** 组内分段：接力的按开发提交（relay.sha）分，别的按轮次分；只有一段就不写段头。 */
function segmentsOf(list) {
  const segs = []
  for (const ho of list) {
    const key = ho.relay ? ho.relay.sha.slice(0, 8) : `r${ho.round}`
    let seg = segs.find(s => s.key === key)
    if (!seg) {
      seg = { key, label: ho.relay ? `第 ${segs.length + 1} 次提交 · ${key}` : `第 ${ho.round} 轮`, items: [] }
      segs.push(seg)
    }
    seg.items.push(ho)
  }
  return segs
}

export default {
  id: 'handoffs',
  title: '交接',
  autoRefresh: true,
  mount(ctx, host) {
    let groups = []
    let loaded = false
    let category = ''
    let query = ''
    let botFilter = ''
    let showAll = false
    /** 用户自己点开 / 折起过的组（刷新后不被默认值冲掉）。 */
    const userOpen = new Map()
    const expandedHistory = new Set()
    let reload = () => {}

    const search = h('input', { id: 'ho-q', name: 'q', type: 'text', placeholder: '任务编号、标题、承办或交接编号', autocomplete: 'off' })
    const botSelect = h('select', { id: 'ho-bot', name: 'bot' }, h('option', { value: '' }, '全部'))
    const chips = h('div', { class: 'board-chips', role: 'group', 'aria-label': '按任务状态筛选' })
    const body = h('div', { class: 'results' })
    const toolbar = h('div', { class: 'filter-bar board-toolbar' }, h('label', { class: 'filter', for: 'ho-q' }, h('span', null, '搜索'), search), h('label', { class: 'filter', for: 'ho-bot' }, h('span', null, '承办'), botSelect), h('div', { class: 'filter-actions' }, button('刷新', { onclick: () => reload() })))

    const matches = g => {
      const q = query.trim().toLowerCase()
      if (botFilter && !g.handoffs.some(x => x.assignee.id === botFilter)) return false
      return !q || g.workItem.toLowerCase().includes(q) || g.title.toLowerCase().includes(q) || g.handoffs.some(x => x.id.toLowerCase().includes(q) || x.assignee.id.toLowerCase().includes(q))
    }
    const scoped = () => groups.filter(matches)
    const visible = () => scoped().filter(g => !category || g.category === category)

    function paintChips() {
      const base = scoped()
      clear(chips).append(...CATEGORIES.map(([key, label]) => h('button', { type: 'button', class: 'board-chip', 'data-category': key, 'aria-pressed': String(category === key), onclick: () => { category = key; repaint() } }, label, ' ', h('span', { class: 'board-chip-count' }, key ? base.filter(g => g.category === key).length : base.length))))
    }

    function syncBots() {
      const ids = new Map()
      for (const g of groups) for (const x of g.handoffs) if (x.assignee.kind !== 'person') ids.set(x.assignee.id, x.assignee.kind === 'bot' ? ctx.botName(x.assignee.id) : x.assignee.id)
      botSelect.replaceChildren(h('option', { value: '' }, '全部'), ...[...ids].sort((a, b) => a[0].localeCompare(b[0])).map(([id, name]) => h('option', { value: id }, name === id ? id : `${name}（${id}）`)))
      botSelect.value = ids.has(botFilter) ? botFilter : ''
    }

    function row(ho, g) {
      const last = ho.history.at(-1)
      const end = OPEN_STATES.includes(ho.state) ? ctx.now() : Date.parse(ho.updatedAt)
      const dur = Math.max(0, end - Date.parse(ho.createdAt))
      const dotKind = ho.relay?.queued && ho.state === 'new' ? 'queued' : (DOT[ho.state] ?? 'idle')
      const refs = (ho.artifactRefs ?? []).map(ref => h('a', { href: `#/artifacts/${encodeURIComponent(ho.workItem)}`, class: 'ho-ref', title: '到共享空间看这个工作项的文件' }, h('code', null, ref.replace(`${ho.workItem}/`, ''))))
      const open = expandedHistory.has(ho.id)
      return h(
        'li',
        { class: `ho-row st-${ho.state}`, 'data-handoff': ho.id, 'data-state': ho.state },
        h('span', { class: `ho-dot ${dotKind}`, 'aria-hidden': 'true' }),
        h(
          'div',
          { class: 'ho-main' },
          h(
            'div',
            { class: 'ho-line' },
            h('strong', { class: 'ho-step' }, stepName(ho)),
            h('span', { class: 'ho-who' }, ho.assignee.kind === 'bot' ? ctx.botName(ho.assignee.id) : actorLabel(ho.assignee)),
            badge(handoffStateLabel(ho.state), ho.state === 'done' ? 'ok' : ho.state === 'failed' ? 'bad' : ho.state === 'blocked' ? 'warn' : ho.state === 'cancelled' ? 'muted' : 'info'),
            h('span', { class: 'ho-dur muted', title: `创建于 ${new Date(ho.createdAt).toLocaleString()}` }, fmtDur(dur)),
            h('span', { class: 'ho-time muted' }, timeEl(ho.updatedAt, ctx.now())),
            h('code', { class: 'ho-id muted' }, ho.id)
          ),
          last?.reason ? h('div', { class: 'ho-reason', title: last.reason }, clip(ho.relay?.humanFor ?? last.reason, 140)) : null,
          h(
            'div',
            { class: 'ho-refs' },
            refs,
            ho.memories ? h('span', { class: 'ho-memories', 'data-memories': String(ho.memories.keys.length), title: `领取时母舰附上的团队记忆：${ho.memories.keys.join('、')}（接手的 bot 用 team_memory_get 读全文）` }, `附了 ${ho.memories.keys.length} 条记忆，已读 ${ho.memories.read} 条`) : null,
            h(
              'button',
              { type: 'button', class: 'ho-hist-toggle', 'aria-expanded': String(open), onclick: () => { if (open) expandedHistory.delete(ho.id); else expandedHistory.add(ho.id); repaint() } },
              `状态历史（${ho.history.length} 步）`
            ),
            ho.state === 'done' || ho.state === 'cancelled' ? null : button('取消…', { title: `取消交接 ${ho.id}（要写理由；只改这个交接，不会转人）`, onclick: async () => { if (await runAction(ctx, { title: `取消交接 ${ho.id}`, intro: '取消后这个交接不再有人处理。只改这个交接的状态，不会再开新的人工交接；理由会写进审计和交接历史。要重新处理，请让来源系统重新提交。', fields: [reasonField({ required: true, label: '取消理由' })], confirmLabel: '取消这个交接', danger: true, path: `handoffs/${encodeURIComponent(ho.id)}/cancel`, buildBody: reasonBody, success: `${ho.id} 已取消` })) reload() } })
          ),
          open ? h('ol', { class: 'history' }, ho.history.map(t => h('li', null, timeAbs(t.at, ctx.now()), ' ', t.from ? `${handoffStateLabel(t.from)} → ` : '创建 → ', h('strong', null, handoffStateLabel(t.to)), ` · ${actorLabel(t.by)} · ${t.reason}`, t.artifactRefs?.length ? h('span', { class: 'muted' }, ` · ${t.artifactRefs.join('、')}`) : null))) : null
        )
      )
    }

    function group(g) {
      const isOpen = userOpen.has(g.workItem) ? userOpen.get(g.workItem) : g.category !== 'done'
      const running = g.handoffs.filter(x => OPEN_STATES.includes(x.state)).length
      const segs = segmentsOf(g.handoffs)
      const stepText = g.card?.relay?.label || g.card?.status?.label || ''
      return h(
        'article',
        { class: `ho-group cat-${g.category}`, 'data-work-item': g.workItem, 'data-open': String(isOpen), 'data-category': g.category },
        h(
          'div',
          { class: 'ho-head' },
          h('button', { type: 'button', class: 'ho-toggle', 'aria-expanded': String(isOpen), 'aria-label': `${isOpen ? '折起' : '展开'} ${g.workItem}`, onclick: () => { userOpen.set(g.workItem, !isOpen); repaint() } }, h('span', { class: 'ho-chevron', 'aria-hidden': 'true' })),
          h(
            'div',
            { class: 'ho-title' },
            h('div', { class: 'ho-title-line' }, h('button', { type: 'button', class: 'ho-open-detail', title: '打开工作项详情（图、时间线）', onclick: () => void showWorkItemDetail(ctx, { workItem: g.workItem, title: g.title }) }, h('code', null, g.workItem)), badge(g.card ? boardBadgeLabel(g.card.status) : handoffStateLabel(g.handoffs.at(-1).state), TASK_TONE[g.kind] ?? 'muted'), g.rounds > 1 ? h('span', { class: 'bc-rework', title: '打回开发后重新走的第几轮' }, `第 ${g.rounds} 轮`) : null),
            g.title && g.title !== g.workItem ? h('div', { class: 'ho-name', title: g.title }, g.title) : null,
            h('div', { class: 'ho-meta muted' }, [stepText, `共 ${g.handoffs.length} 个交接${running ? ` · 进行中 ${running}` : ''}`].filter(Boolean).join(' · '), ' · 更新于 ', timeEl(g.updatedAt, ctx.now()))
          ),
          g.graph ? h('div', { class: 'ho-graph' }, relayLaneSvg(g.graph)) : null
        ),
        isOpen
          ? h(
              'div',
              { class: 'ho-body' },
              segs.map(seg => h('section', { class: 'ho-seg' }, segs.length > 1 ? h('h4', { class: 'ho-seg-title' }, seg.label) : null, h('ol', { class: 'ho-tl' }, seg.items.map(x => row(x, g)))))
            )
          : null
      )
    }

    function build() {
      if (groups.length === 0) return emptyState('还没有交接', '需求、设计、开发、评审之间的交接推进以后，会按任务分组列在这里；接力的任务还带一条小链路图。')
      const list = visible()
      if (list.length === 0) return emptyState('没有符合条件的任务', '换个筛选条件，或清掉搜索框试试。')
      const shown = showAll ? list : list.slice(0, GROUP_LIMIT)
      return h('div', { class: 'ho-groups' }, shown.map(group), list.length > shown.length ? button(`展开其余 ${list.length - shown.length} 个任务`, { onclick: () => { showAll = true; repaint() } }) : null)
    }

    function repaint() {
      paintChips()
      if (!loaded) return
      clear(body).append(build())
    }
    search.addEventListener('input', () => { query = search.value; repaint() })
    botSelect.addEventListener('change', () => { botFilter = botSelect.value; repaint() })

    reload = asyncPanel(body, async () => {
      const [hos, wis, live] = await Promise.all([ctx.api.get('handoffs'), ctx.api.get('work-items?limit=500'), ctx.api.get('relay/live').catch(() => ({ items: [] }))])
      const cards = new Map((wis.items ?? []).map(c => [c.workItem, c]))
      const graphs = new Map((live.items ?? []).map(g => [g.workItem, g]))
      const byItem = new Map()
      for (const ho of hos.handoffs ?? []) byItem.set(ho.workItem, [...(byItem.get(ho.workItem) ?? []), ho])
      groups = [...byItem].map(([workItem, list]) => {
        const handoffs = [...list].sort((a, b) => noOf(a.id) - noOf(b.id))
        const card = cards.get(workItem)
        const kind = card?.status?.kind ?? kindFromHandoffs(handoffs)
        return {
          workItem,
          handoffs,
          card,
          graph: graphs.get(workItem),
          title: card?.title ?? workItem,
          kind,
          category: categoryOf(kind),
          rounds: Math.max(card?.round ?? 1, ...handoffs.map(x => x.round)),
          updatedAt: handoffs.reduce((m, x) => (x.updatedAt > m ? x.updatedAt : m), '')
        }
      })
      // 要处理的靠前，然后进行中，最后完成的；同一类里最近更新的在前
      const rank = g => ({ attention: 0, running: 1, done: 2 })[g.category]
      groups.sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt) || a.workItem.localeCompare(b.workItem))
      loaded = true
      syncBots()
      paintChips()
      return build()
    })
    paintChips()
    host.append(toolbar, chips, body)
    return { refresh: opts => reload(opts) }
  }
}
