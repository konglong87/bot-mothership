import { append, clear, h, timeAbs, timeEl } from '../dom.js'
import { BOARD_KINDS, relayStepLabel, clientKindLabel, BOARD_STAGES, actorLabel, artifactTypeLabel, boardBadgeLabel, boardKindFallbackReason, boardKindFilterLabel, boardStageLabel, boardWaitHint, handoffStateLabel, reportStageLabel, personLabel, reportStateLabel, roleLabel, sourceLabel, timelineKindLabel } from '../labels.js'
import { reasonField, runAction } from '../actions.js'
import { relayGraphBlock, startLivePoll } from '../relay-graph.js'
import { asyncPanel, badge, button, emptyState } from '../ui.js'
import { confirmArtifactDialog } from './artifacts.js'
import { openGateFromCard } from './gates.js'
import { workItemBlock } from './req-gate.js'

const SVG_NS = 'http://www.w3.org/2000/svg'
/** 16×16 的线条小图标（描边跟文字色）。 */
function icon(path, cls) {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', cls)
  const p = document.createElementNS(SVG_NS, 'path')
  p.setAttribute('d', path)
  p.setAttribute('fill', 'none')
  p.setAttribute('stroke', 'currentColor')
  p.setAttribute('stroke-width', '1.6')
  p.setAttribute('stroke-linecap', 'round')
  p.setAttribute('stroke-linejoin', 'round')
  svg.append(p)
  return svg
}

/** 完成列默认只显示最近这么多张，其余折叠。 */
const DONE_LIMIT = 10
/** 详情时间线默认显示最近这么多条，其余折叠。 */
const TIMELINE_LIMIT = 5

const TONE = { active: 'info', waiting_human: 'warn', clarifying: 'warn', stuck: 'bad', done: 'ok', failed: 'bad', cancelled: 'muted' }

/** 「REQ-0012/design@v2」→ 确认接口要的几项；不是这个格式就是 null（卡上不出按钮）。 */
function parseRef(ref) {
  const m = /^([^/\s]+)\/([a-z]+)@v([1-9][0-9]*)$/.exec(String(ref ?? ''))
  return m ? { ref: m[0], workItem: m[1], type: m[2], version: m[3] } : null
}

const kindOf = it => it.status?.kind
const byUpdated = (a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''))
/** 列内排序：要人处理的在前（等人 → 卡住），然后进行中、等澄清，最后完成、失败、已取消；同一状态里最近有动静的在前。 */
const KIND_RANK = { waiting_human: 0, stuck: 1, active: 2, clarifying: 3, done: 4, failed: 5, cancelled: 6 }
const byKindThenUpdated = (a, b) => (KIND_RANK[kindOf(a)] ?? 9) - (KIND_RANK[kindOf(b)] ?? 9) || byUpdated(a, b)

/** 工作项详情（弹窗）：接力的工作项顶部是实况图，下面是原来的时间线等；弹窗开着时每 3 秒刷新一次（页面看不见时不刷）。看板和「接力实况」页共用。 */
export async function showWorkItemDetail(ctx, it) {
  let d
  try {
    d = await ctx.api.get(`work-items/${encodeURIComponent(it.workItem)}`)
  } catch (e) {
    ctx.toast(e.message, 'bad')
    return
  }
  const body = h('div', { class: 'board-detail-live' })
  let stamp = d.relayGraph?.updatedAt
  const paint = data => body.replaceChildren(detailContent(ctx, data.item ?? it, data))
  paint(d)
  // 接力的工作项：弹窗开着时每 3 秒只取实况图（很轻）；图背后的数据变了（updatedAt 不同），再取一次完整的详情把时间线等一起刷新
  const stop = d.relayGraph
    ? startLivePoll(ctx, body, async () => {
        const { relayGraph } = await ctx.api.get(`work-items/${encodeURIComponent(it.workItem)}?only=graph`)
        if (!relayGraph) return
        if (relayGraph.updatedAt !== stamp) {
          const full = await ctx.api.get(`work-items/${encodeURIComponent(it.workItem)}`)
          stamp = full.relayGraph?.updatedAt ?? relayGraph.updatedAt
          paint(full)
        } else body.querySelector('.rg-block')?.replaceWith(relayGraphBlock(relayGraph))
      })
    : () => {}
  const title = `${(d.item ?? it).workItem} · ${(d.item ?? it).title || (d.item ?? it).workItem}`
  await ctx.infoDialog({ title, content: body })
  stop()
}

/** 附件一行：名字、大小、id，加「查看」按钮——带管理员令牌取回图片，转成 data: 地址内嵌显示（令牌不进地址，也不用放宽内容安全策略）。 */
function attachmentRow(ctx, a) {
  const li = h('li', null, `${a.name} · ${Math.round(a.bytes / 1024)} KB · ${a.contentType} · `, h('code', null, a.id), ' ')
  const view = button('查看', {
    onclick: async () => {
      view.disabled = true
      try {
        const blob = await ctx.api.blob(`attachments/${encodeURIComponent(a.id)}`)
        const url = await new Promise((resolve, reject) => {
          const r = new FileReader()
          r.onload = () => resolve(String(r.result))
          r.onerror = () => reject(new Error('读不出图片'))
          r.readAsDataURL(blob)
        })
        li.append(h('div', null, h('img', { class: 'att-img', src: url, alt: a.name })))
        view.remove()
      } catch (e) {
        view.disabled = false
        ctx.toast(e.message, 'bad')
      }
    }
  })
  li.append(view)
  return li
}

function assigneeText(ctx, a) {
  if (!a) return '未指派'
  if (a.kind !== 'bot') return actorLabel(a)
  const name = ctx.botName(a.id)
  return [name === a.id ? a.id : `${name}（${a.id}）`, a.role ? ` · ${roleLabel(a.role)}` : '', a.ownerName || a.owner ? ` · 主人 ${a.ownerName || a.owner}` : '', a.clientKind && a.clientKind !== 'ds-bot' ? ` · ${clientKindLabel(a.clientKind)}` : '', a.online === false ? ' · 离线' : ''].join('')
}

function detailContent(ctx, x, d) {
  const st = x.status ?? {}
  const timeline = [...(d.timeline ?? [])].sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')))
  const row = e =>
    h('li', null, timeAbs(e.at, ctx.now()), ' ', badge(timelineKindLabel(e.kind), 'info'), ' ', actorLabel(e.actor), e.summary ? ` · ${e.summary}` : '', e.ref ? [' ', h('code', null, e.ref)] : null)
  const arts = Object.entries(x.artifacts ?? {}).filter(([, v]) => v)
  return h(
    'div',
    { class: 'board-detail' },
    d.relayGraph ? relayGraphBlock(d.relayGraph) : null,
    workItemBlock(d.reqGate, { onWaive: async p => { if (await runAction(ctx, { title: `记「不改」${p.id}`, intro: '指示人说这条问题不改：写一句理由，下一轮检查不再提它，理由会写进检查报告（并记下是谁记的）。要是除此之外没有别的问题了，关卡会直接打开。', fields: [reasonField({ required: true, label: '不改的理由' })], confirmLabel: '记下', path: `req-gate/${encodeURIComponent(x.workItem)}/waive`, buildBody: v => ({ problemId: p.id, reason: v.reason }), success: `${p.id} 已记「不改」` })) ctx.toast('已记下，重新打开详情可以看到最新报告') } }),
    h(
      'dl',
      { class: 'facts' },
      h('dt', null, '阶段'), h('dd', null, boardStageLabel(x.stage)),
      x.source ? [h('dt', null, '来源'), h('dd', null, sourceLabel(x.source), x.kind ? ` · ${x.kind === 'bug' ? 'Bug' : '需求'}` : '', x.externalId ? [' · ', x.externalUrl ? h('a', { href: x.externalUrl, target: '_blank', rel: 'noopener noreferrer' }, x.externalId) : x.externalId] : null, x.adminUrl ? [' · ', h('a', { href: x.adminUrl, target: '_blank', rel: 'noopener noreferrer' }, '来源系统里看')] : null)] : null,
      x.repo ? [h('dt', null, '仓库'), h('dd', null, h('code', null, x.repo))] : null,
      x.reported ? [h('dt', null, '上报节点'), h('dd', null, `${reportStageLabel(x.reported.stage)} · ${reportStateLabel(x.reported.state)}${x.reported.note ? ` · ${x.reported.note}` : ''}`)] : null,
      x.waitingOn?.length ? [h('dt', null, '等待'), h('dd', null, x.waitingOn.map(id => personLabel(id)).join('、'))] : null,
      x.liveAt ? [h('dt', null, '已上线'), h('dd', null, timeAbs(x.liveAt, ctx.now()), x.liveBy ? ` · ${x.liveBy}` : '')] : null,
      h('dt', null, '状态'), h('dd', null, badge(boardBadgeLabel(st), TONE[st.kind] ?? 'muted'), st.label ? ` ${st.label}` : ''),
      st.reason ? [h('dt', null, '卡点'), h('dd', null, st.reason)] : null,
      h('dt', null, '承办'), h('dd', null, assigneeText(ctx, x.assignee)),
      x.participants?.length ? [h('dt', null, '参与'), h('dd', null, x.participants.map(p => `${p.id}${p.roles?.length ? `（${p.roles.map(roleLabel).join('、')}）` : ''}`).join('、'))] : null,
      x.round ? [h('dt', null, '轮次'), h('dd', null, x.round > 1 ? `返工 · 第 ${x.round} 轮` : `第 ${x.round} 轮`)] : null,
      arts.length ? [h('dt', null, '文件'), h('dd', null, arts.map(([type, ref]) => h('div', null, `${artifactTypeLabel(type)}：`, h('code', null, ref))))] : null,
      x.relay ? [h('dt', null, '接力'), h('dd', null, `${relayStepLabel(x.relay.step)}${x.relay.label ? ` · ${x.relay.label}` : ''}${x.relay.env ? ` · 环境 ${x.relay.env}` : ''}`, x.relay.gate ? [' · 关卡 ', h('code', null, x.relay.gate)] : null)] : null,
      x.handoff ? [h('dt', null, '交接'), h('dd', null, h('code', null, x.handoff.id), ` · ${handoffStateLabel(x.handoff.state)}`)] : null,
      x.manual ? [h('dt', null, '处理方式'), h('dd', null, '有人用命令行处理过（人工处理）')] : null
    ),
    x.stage === 'done' && !x.liveAt ? h('p', null, button('标已上线…', { tone: 'primary', title: '人上线之后在这里标记；只有测试环境已验收的才能标', onclick: async () => { if (await runAction(ctx, { title: `标记 ${x.workItem} 已上线`, intro: '确认这个工作项已经由人上线了。卡片会进「已上线」列，等你的提醒会停。', confirmLabel: '已上线', path: `work-items/${encodeURIComponent(x.workItem)}/live`, buildBody: () => ({}), success: `${x.workItem} 已标记上线` })) ctx.toast('已标记，刷新看板可以看到') } })) : null,
    d.attachments?.length ? [h('h3', null, `截图和附件（${d.attachments.length}）`), h('ul', { class: 'timeline' }, d.attachments.map(a => attachmentRow(ctx, a)))] : null,
    h('h3', null, `时间线（${timeline.length} 条，最新在前）`),
    timeline.length ? h('ul', { class: 'timeline' }, timeline.slice(0, TIMELINE_LIMIT).map(row)) : h('p', { class: 'muted' }, '还没有记录'),
    timeline.length > TIMELINE_LIMIT ? h('details', null, h('summary', null, `更早的 ${timeline.length - TIMELINE_LIMIT} 条`), h('ul', { class: 'timeline' }, timeline.slice(TIMELINE_LIMIT).map(row))) : null,
    h('p', { class: 'muted small-text' }, '这里只有消息的元数据（谁发给谁、什么时候），没有正文；要看文件内容请去「共享空间」，消息正文去「消息」页，都要填理由并写审计。')
  )
}

export default {
  id: 'board',
  title: '看板',
  autoRefresh: true,
  /** arg：从顶部「N 个需求等你确认」芯片进来是 waiting_human，直接筛「等人」。 */
  mount(ctx, host, arg) {
    let items = []
    let loaded = false
    let status = BOARD_KINDS.includes(arg) ? arg : ''
    let botFilter = ''
    let query = ''
    let showAllDone = false
    let sourceFilter = ''
    let repoFilter = ''
    let kindFilterWork = ''
    let me = ''
    let onlyMine = false
    let showOldFinished = false
    /** 已取消的卡默认不显示（和进行中的混在一起看不清）；打开「显示已取消」或点状态按钮「已取消」才出现。 */
    let showCancelled = false
    /** 窄屏下每一列是否折叠：用户点过的按用户的；没点过的，空列和完成列默认折叠。宽屏不折叠。 */
    const collapsed = new Map()
    let reload = () => {}

    // ---------- 顶部：一张筛选卡片（搜索 + 筛选胶囊 + 视图选项 + 刷新；已筛反馈；状态按钮） ----------
    const search = h('input', { id: 'board-q', name: 'q', type: 'text', placeholder: '搜索标题或编号（按 / 聚焦）', autocomplete: 'off', 'aria-label': '搜索标题或编号' })
    const botSelect = h('select', { id: 'board-bot', name: 'bot' }, h('option', { value: '' }, '全部'))
    const sourceSelect = h('select', { id: 'board-source', name: 'source' }, h('option', { value: '' }, '全部'), ...['auto-fix', 'wish', 'team'].map(v => h('option', { value: v }, sourceLabel(v))), h('option', { value: 'none' }, '母舰内'))
    const repoSelect = h('select', { id: 'board-repo', name: 'repo' }, h('option', { value: '' }, '全部'))
    const typeSelect = h('select', { id: 'board-type', name: 'type' }, h('option', { value: '' }, '全部'), h('option', { value: 'bug' }, 'Bug'), h('option', { value: 'requirement' }, '需求'))
    const meSelect = h('select', { id: 'board-me', name: 'me' }, h('option', { value: '' }, '（选一个人）'))
    const mineBox = h('input', { id: 'board-mine', name: 'mine', type: 'checkbox', class: 'vh' })
    const oldBox = h('input', { id: 'board-old', name: 'old', type: 'checkbox' })
    const cancelledBox = h('input', { id: 'board-cancelled', name: 'cancelled', type: 'checkbox' })
    const chips = h('div', { class: 'board-chips', role: 'group', 'aria-label': '按状态筛选' })
    const boardHost = h('div', { class: 'results' })
    let loadedAt = 0

    const setSelect = (select, value) => {
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
    /** 筛选胶囊：标题写在胶囊里（「来源：全部 ▾」），选了值变主色浅底，带 × 一点清掉。 */
    const pills = []
    function pill(title, select, get, { clearable = true } = {}) {
      const x = clearable ? h('button', { type: 'button', class: 'bt-pill-x', title: '清除', 'aria-label': `清除「${title}」`, onclick: e => {
        e.preventDefault()
        setSelect(select, '')
      } }, '×') : null
      const el = h('label', { class: 'bt-pill', for: select.id }, h('span', { class: 'bt-pill-title' }, title), select, x)
      pills.push({ el, get })
      return el
    }
    const mePill = pill('我是', meSelect, () => '', { clearable: false })
    const mineToggle = h('label', { class: 'bt-pill bt-toggle', for: 'board-mine', title: '只看等你处理的工作项' }, mineBox, icon('M3 8.5 6.5 12 13 4.5', 'bt-toggle-tick'), h('span', null, '等我处理'))

    const clearSearch = h('button', { type: 'button', class: 'bt-search-x', title: '清空搜索', 'aria-label': '清空搜索', hidden: true, onclick: () => {
      search.value = ''
      query = ''
      repaint()
      search.focus()
    } }, '×')
    const searchBox = h('div', { class: 'bt-search' }, icon('M7 12.5a5.5 5.5 0 1 1 0-11 5.5 5.5 0 0 1 0 11Zm4 0 3.5 3', 'bt-search-ico'), search, clearSearch)

    // 视图选项：次要开关收进小弹层，按钮上显示选中了几个
    const viewCount = h('span', { class: 'bt-count', hidden: true })
    const viewPop = h('div', { class: 'bt-pop', hidden: true, role: 'group', 'aria-label': '视图选项' },
      h('label', { class: 'bt-opt', for: 'board-cancelled', title: '默认不显示已取消的' }, cancelledBox, h('span', null, '显示已取消')),
      h('label', { class: 'bt-opt', for: 'board-old', title: '默认只显示 7 天内结束的' }, oldBox, h('span', null, '含更早已结束的')))
    const viewBtn = h('button', { type: 'button', class: 'btn small bt-view', 'aria-haspopup': 'true', 'aria-expanded': 'false' }, '视图', viewCount, icon('M3.5 6 8 10.5 12.5 6', 'bt-chev'))
    const onViewDown = e => {
      if (!viewWrap.contains(e.target)) closeView()
    }
    const onViewKey = e => {
      if (e.key === 'Escape') {
        closeView()
        viewBtn.focus()
      }
    }
    function closeView() {
      viewPop.hidden = true
      viewBtn.setAttribute('aria-expanded', 'false')
      document.removeEventListener('mousedown', onViewDown, true)
      document.removeEventListener('keydown', onViewKey)
    }
    viewBtn.addEventListener('click', () => {
      if (!viewPop.hidden) return closeView()
      viewPop.hidden = false
      viewBtn.setAttribute('aria-expanded', 'true')
      document.addEventListener('mousedown', onViewDown, true)
      document.addEventListener('keydown', onViewKey)
    })
    const viewWrap = h('div', { class: 'bt-view-wrap' }, viewBtn, viewPop)

    const refreshBtn = h('button', { type: 'button', class: 'btn small bt-refresh', title: '刷新', onclick: () => reload() }, icon('M13.5 8a5.5 5.5 0 1 1-1.7-4M13.5 2.5v3h-3', 'bt-refresh-ico'), h('span', { class: 'vh' }, '刷新'))
    refreshBtn.addEventListener('pointerenter', () => {
      refreshBtn.title = loadedAt ? `刷新（${Math.max(0, Math.round((ctx.now() - loadedAt) / 1000))} 秒前更新）` : '刷新'
    })

    // 窄屏：筛选收进「筛选（n）」按钮，点开是纵向的一整块
    const filterCount = h('span', { class: 'bt-count', hidden: true })
    const filterToggle = h('button', { type: 'button', class: 'btn small bt-filter-toggle', 'aria-expanded': 'false', onclick: () => {
      const open = bar.classList.toggle('bt-open')
      filterToggle.setAttribute('aria-expanded', String(open))
    } }, '筛选', filterCount)
    const activeBar = h('div', { class: 'bt-active', hidden: true, role: 'status' })

    const bar = h(
      'section',
      { class: 'board-bar', 'aria-label': '筛选和状态' },
      h(
        'div',
        { class: 'bt-row' },
        searchBox,
        filterToggle,
        h('div', { class: 'bt-filters' }, pill('承办 bot', botSelect, () => botFilter), pill('来源', sourceSelect, () => sourceFilter), pill('仓库', repoSelect, () => repoFilter), pill('类型', typeSelect, () => kindFilterWork), h('div', { class: 'bt-me' }, mineToggle, mePill)),
        h('div', { class: 'bt-tools' }, viewWrap, refreshBtn)
      ),
      activeBar,
      chips
    )

    const matchesQuery = it => {
      const q = query.trim().toLowerCase()
      return !q || String(it.title ?? '').toLowerCase().includes(q) || String(it.workItem ?? '').toLowerCase().includes(q)
    }
    const matchesBot = it => !botFilter || it.assignee?.id === botFilter
    const matchesWork = it => (!sourceFilter || (sourceFilter === 'none' ? !it.source : it.source === sourceFilter)) && (!repoFilter || it.repo === repoFilter) && (!kindFilterWork || it.kind === kindFilterWork) && (!onlyMine || (me && it.waitingOn?.includes(me)))
    /** 搜索、承办 bot、来源、仓库、类型、「等我处理」筛过的一批；状态筛选条上的数字按这一批算，再按状态筛出要显示的。 */
    const scopedAll = () => items.filter(it => matchesQuery(it) && matchesBot(it) && matchesWork(it))
    const hidesCancelled = () => !showCancelled && status !== 'cancelled'
    const scoped = () => scopedAll().filter(it => !(hidesCancelled() && kindOf(it) === 'cancelled'))
    const visible = () => scoped().filter(it => !status || kindOf(it) === status)
    const filtering = () => Boolean(status || botFilter || query.trim() || sourceFilter || repoFilter || kindFilterWork || onlyMine)

    function syncWorkOptions() {
      const repos = [...new Set(items.map(it => it.repo).filter(Boolean))].sort()
      if (repoFilter && !repos.includes(repoFilter)) repos.push(repoFilter)
      repoSelect.replaceChildren(h('option', { value: '' }, '全部'), ...repos.map(r => h('option', { value: r }, r)))
      repoSelect.value = repoFilter
      const people = [...new Set([me, ...items.flatMap(it => it.waitingOn ?? [])].filter(Boolean))].sort()
      if (!me && people.length === 1) me = people[0]
      meSelect.replaceChildren(h('option', { value: '' }, '（选一个人）'), ...people.map(p => h('option', { value: p }, personLabel(p))))
      meSelect.value = me
      mePill.hidden = people.length <= 1 // 只有一个人时自动选中，不用再显示「我是」
    }

    function syncBotOptions() {
      const ids = new Map()
      for (const it of items) if (it.assignee?.kind === 'bot' && it.assignee.id) ids.set(it.assignee.id, ctx.botName(it.assignee.id))
      if (botFilter && !ids.has(botFilter)) ids.set(botFilter, ctx.botName(botFilter))
      botSelect.replaceChildren(h('option', { value: '' }, '全部'), ...[...ids].sort((a, b) => a[0].localeCompare(b[0])).map(([id, name]) => h('option', { value: id }, name === id ? id : `${name}（${id}）`)))
      botSelect.value = botFilter
    }

    function paintChips() {
      const base = scopedAll() // 「已取消」按钮上的数字始终是真实数量，哪怕现在没显示
      const count = kind => (kind ? base.filter(it => kindOf(it) === kind).length : scoped().length)
      const chip = (kind, label) => h('button', { type: 'button', class: 'board-chip', 'data-status': kind, 'aria-pressed': String(status === kind), onclick: () => setStatus(kind) }, label, ' ', h('span', { class: 'board-chip-count' }, count(kind)))
      clear(chips).append(chip('', '全部'), ...BOARD_KINDS.map(k => chip(k, boardKindFilterLabel(k))))
    }

    function setStatus(kind) {
      status = kind
      repaint()
    }

    const showDetail = it => showWorkItemDetail(ctx, it)
    async function confirm(ref) {
      const done = await confirmArtifactDialog(ctx, ref)
      if (done) reload({ silent: true })
    }

    // ---------- 卡片和列 ----------
    const mineWaiting = it => Boolean(me && it.waitingOn?.includes(me))
    function card(it, stage) {
      const st = it.status ?? {}
      const kind = st.kind
      const confirmRef = st.action?.type === 'confirm' ? parseRef(st.action.ref) : null
      const gateId = st.action?.type === 'gate' ? st.action.id : null
      const headline = st.label || boardKindFallbackReason(kind)
      const reasonText = [headline, st.reason].filter(Boolean).join(' · ')
      const a = it.assignee
      const who = !a ? '未指派' : a.kind === 'bot' ? ctx.botName(a.id) : actorLabel(a)
      const owner = (a?.kind === 'bot' && (a.ownerName || a.owner) ? ` · 主人 ${a.ownerName || a.owner}` : '') + (a?.kind === 'bot' && a.clientKind && a.clientKind !== 'ds-bot' ? ` · ${clientKindLabel(a.clientKind)}` : '')
      const when = st.since ?? it.updatedAt
      const hint = kind === 'waiting_human' ? boardWaitHint(st.waitingFor) : null
      return h(
        'article',
        {
          class: `board-card kind-${kind ?? 'unknown'}${mineWaiting(it) ? ' waiting-me' : ''}`,
          'data-work-item': it.workItem,
          'data-kind': kind,
          onclick: e => {
            if (!e.target.closest('.bc-foot .btn')) void showDetail(it)
          }
        },
        h('div', { class: 'bc-id' }, h('code', null, it.workItem), it.source ? h('span', { class: 'bc-source', title: `来源：${sourceLabel(it.source)}${it.kind ? ` · ${it.kind === 'bug' ? 'Bug' : '需求'}` : ''}` }, sourceLabel(it.source)) : null, it.externalId && it.externalId !== it.workItem ? (it.externalUrl ? h('a', { class: 'bc-ext', href: it.externalUrl, target: '_blank', rel: 'noopener noreferrer', onclick: e => e.stopPropagation() }, it.externalId) : h('span', { class: 'bc-ext' }, it.externalId)) : it.externalUrl ? h('a', { class: 'bc-ext', href: it.externalUrl, target: '_blank', rel: 'noopener noreferrer', onclick: e => e.stopPropagation() }, '外部链接') : null, mineWaiting(it) ? h('span', { class: 'bc-me', title: '等你处理' }, '等你') : null, it.round > 1 ? h('span', { class: 'bc-rework', title: '审核要求修改，退回开发后的第几轮' }, `返工 · 第 ${it.round} 轮`) : null),
        h('h3', { class: 'bc-title' }, h('button', { type: 'button', class: 'bc-title-btn', title: it.title || it.workItem }, it.title || it.workItem)),
        h('div', { class: 'bc-status' }, badge(boardBadgeLabel(st), TONE[kind] ?? 'muted'), it.manual ? badge('人工处理', 'muted', '有人用命令行处理过，不是异常') : null, it.relay || it.stage === 'live' ? (it.stage === 'live' ? badge('已上线', 'ok') : null) : badge(boardStageLabel(it.stage), 'muted'), it.relay ? badge(it.relay.label || relayStepLabel(it.relay.step), it.relay.step === 'human' ? 'warn' : 'info', `接力：${relayStepLabel(it.relay.step)}${it.relay.env ? ` · 环境 ${it.relay.env}` : ''}`) : null),
        h('div', { class: 'bc-who', title: assigneeText(ctx, a) }, who, owner, a?.kind === 'bot' && a.online === false ? h('span', { class: 'bc-offline' }, ' · 离线') : null),
        h('div', { class: 'bc-reason', title: reasonText }, reasonText),
        hint ? h('div', { class: 'bc-hint', title: hint[1] }, hint[0]) : null,
        h('div', { class: 'bc-foot' }, h('span', { class: 'bc-time muted' }, stage === 'done' || stage === 'live' ? (stage === 'live' ? '上线于 ' : '完成于 ') : '开始于 ', timeEl(when, ctx.now())), confirmRef ? button('确认…', { tone: 'primary', title: `确认 ${confirmRef.ref}`, onclick: () => confirm(confirmRef) }) : gateId ? button('确认关卡…', { tone: 'primary', title: `确认 ${gateId}`, onclick: () => openGateFromCard(ctx, gateId, () => reload({ silent: true })) }) : null)
      )
    }
    function column(stage, list, total) {
      const doneFold = (stage === 'done' || stage === 'live') && list.length > DONE_LIMIT
      const shown = doneFold && !showAllDone ? list.slice(0, DONE_LIMIT) : list
      const isCollapsed = collapsed.has(stage) ? collapsed.get(stage) : stage === 'done' || stage === 'live' || total === 0
      const body = h('div', { class: 'board-cards' })
      if (shown.length === 0) {
        body.append(h('p', { class: 'board-empty muted' }, filtering() ? '没有符合筛选的卡片' : `现在没有需求在「${boardStageLabel(stage)}」阶段`))
      } else append(body, shown.map(it => card(it, stage)))
      if (doneFold) {
        body.append(h('button', { type: 'button', class: 'btn small board-more', onclick: () => {
          showAllDone = !showAllDone
          repaint()
        } }, showAllDone ? '收起，只看最近 10 张' : `展开其余 ${list.length - DONE_LIMIT} 张`))
      }
      const toggle = h('button', { type: 'button', class: 'board-col-toggle', 'aria-expanded': String(!isCollapsed), onclick: e => {
        const el = e.currentTarget.closest('.board-col')
        const now = !el.classList.contains('collapsed')
        el.classList.toggle('collapsed', now)
        e.currentTarget.setAttribute('aria-expanded', String(!now))
        collapsed.set(stage, now)
      } }, h('span', { class: 'bc-col-no', 'aria-hidden': 'true' }, String(BOARD_STAGES.indexOf(stage) + 1)), h('span', { class: 'bc-col-name' }, boardStageLabel(stage)), h('span', { class: 'board-count', title: filtering() ? `符合筛选 ${list.length} 张，共 ${total} 张` : undefined }, list.length))
      return h('section', { class: `board-col${isCollapsed ? ' collapsed' : ''}${list.length === 0 ? ' is-empty' : ''}`, 'data-stage': stage }, h('h2', { class: 'board-col-head' }, toggle), body)
    }

    function buildBoard() {
      if (items.length === 0) return emptyState('还没有工作项', '需求、设计、方案等文件在共享空间里提交以后，一个工作项一张卡片，会按阶段排在这里。')
      const shown = visible()
      const all = scoped()
      const known = shown.filter(it => BOARD_STAGES.includes(it.stage))
      const unknown = shown.length - known.length
      return h(
        'div',
        null,
        unknown ? h('p', { class: 'muted small-text' }, `有 ${unknown} 张卡片的阶段这个页面不认识（接口版本比页面新？），没有显示；选「全部」以外的状态也不会出现。`) : null,
        h('div', { class: 'board' }, BOARD_STAGES.map(stage => column(stage, known.filter(it => it.stage === stage).sort(byKindThenUpdated), all.filter(it => it.stage === stage).length)))
      )
    }

    /** 现在筛了什么：每个有值的筛选 + 怎么清掉它；给「已筛」那一行和「筛选（n）」按钮用。 */
    function activeFilters() {
      const list = []
      const unmine = () => {
        mineBox.checked = false
        onlyMine = false
        repaint()
      }
      if (query.trim()) list.push(['搜索', query.trim(), () => clearSearch.click()])
      if (status) list.push(['状态', boardKindFilterLabel(status), () => setStatus('')])
      if (botFilter) list.push(['承办', ctx.botName(botFilter), () => setSelect(botSelect, '')])
      if (sourceFilter) list.push(['来源', sourceFilter === 'none' ? '母舰内' : sourceLabel(sourceFilter), () => setSelect(sourceSelect, '')])
      if (repoFilter) list.push(['仓库', repoFilter, () => setSelect(repoSelect, '')])
      if (kindFilterWork) list.push(['类型', kindFilterWork === 'bug' ? 'Bug' : '需求', () => setSelect(typeSelect, '')])
      if (onlyMine) list.push(['只看', '等我处理', unmine])
      return list
    }
    function clearAll() {
      for (const select of [botSelect, sourceSelect, repoSelect, typeSelect]) select.value = ''
      botFilter = sourceFilter = repoFilter = kindFilterWork = status = ''
      search.value = ''
      query = ''
      mineBox.checked = false
      onlyMine = false
      repaint()
    }
    /** 筛选卡片的动态部分：胶囊的选中态、搜索框的 ×、「视图」和「筛选」按钮上的数、已筛那一行。 */
    function paintBar() {
      for (const { el, get } of pills) el.classList.toggle('active', Boolean(get()))
      mineToggle.classList.toggle('active', onlyMine)
      clearSearch.hidden = search.value === ''
      const view = Number(showCancelled) + Number(showOldFinished)
      viewCount.hidden = view === 0
      viewCount.textContent = String(view)
      viewBtn.classList.toggle('on', view > 0)
      const list = activeFilters()
      const n = list.filter(([k]) => k !== '状态' && k !== '搜索').length
      filterCount.hidden = n === 0
      filterCount.textContent = String(n)
      activeBar.hidden = list.length === 0 || !loaded
      if (activeBar.hidden) return
      clear(activeBar).append(
        h('span', { class: 'bt-active-count' }, `显示 ${visible().length} / ${scoped().length} 个`),
        ...list.map(([k, v, fn]) => h('button', { type: 'button', class: 'bt-tag', title: '点一下清除这一项', 'aria-label': `清除${k}：${v}`, onclick: fn }, `${k} = ${v}`, h('span', { 'aria-hidden': 'true' }, ' ×'))),
        h('button', { type: 'button', class: 'bt-clear-all', onclick: clearAll }, '清除全部')
      )
    }

    function repaint() {
      paintChips()
      paintBar()
      if (!loaded) return
      clear(boardHost).append(buildBoard())
    }

    search.addEventListener('input', () => {
      query = search.value
      repaint()
    })
    botSelect.addEventListener('change', () => {
      botFilter = botSelect.value
      repaint()
    })
    sourceSelect.addEventListener('change', () => {
      sourceFilter = sourceSelect.value
      repaint()
    })
    repoSelect.addEventListener('change', () => {
      repoFilter = repoSelect.value
      repaint()
    })
    typeSelect.addEventListener('change', () => {
      kindFilterWork = typeSelect.value
      repaint()
    })
    meSelect.addEventListener('change', () => {
      me = meSelect.value
      repaint()
    })
    mineBox.addEventListener('change', () => {
      onlyMine = mineBox.checked
      repaint()
    })
    cancelledBox.addEventListener('change', () => {
      showCancelled = cancelledBox.checked
      repaint()
    })
    oldBox.addEventListener('change', () => {
      showOldFinished = oldBox.checked
      paintBar()
      reload()
    })
    // 键盘：在页面上按 / 聚焦搜索；搜索框里按 Esc 清空
    search.addEventListener('keydown', e => {
      if (e.key === 'Escape' && search.value) {
        e.preventDefault()
        clearSearch.click()
      }
    })
    const onSlash = e => {
      if (!host.isConnected) return document.removeEventListener('keydown', onSlash) // 页面换掉了就自己拆掉
      const t = e.target
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || t?.closest?.('input, textarea, select, [contenteditable], .overlay')) return
      e.preventDefault()
      search.focus()
    }
    document.addEventListener('keydown', onSlash)

    reload = asyncPanel(boardHost, async () => {
      refreshBtn.classList.add('spinning')
      try {
        const r = await ctx.api.get(`work-items?limit=500${showOldFinished ? '&finished=1' : ''}`)
        items = Array.isArray(r.items) ? r.items : []
        loaded = true
        loadedAt = ctx.now()
        syncBotOptions()
        syncWorkOptions()
        paintChips()
        paintBar()
        return buildBoard()
      } finally {
        refreshBtn.classList.remove('spinning')
      }
    })
    paintChips()
    paintBar()
    host.append(bar, boardHost)
    return { refresh: opts => reload(opts) }
  }
}
