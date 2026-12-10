import { append, clear, h, timeAbs, timeEl } from '../dom.js'
import { BOARD_KINDS, relayStepLabel, clientKindLabel, BOARD_STAGES, actorLabel, artifactTypeLabel, boardBadgeLabel, boardKindFallbackReason, boardKindFilterLabel, boardStageLabel, boardWaitHint, handoffStateLabel, reportStageLabel, personLabel, reportStateLabel, roleLabel, sourceLabel, timelineKindLabel } from '../labels.js'
import { reasonField, runAction } from '../actions.js'
import { relayGraphBlock, startLivePoll } from '../relay-graph.js'
import { asyncPanel, badge, button, emptyState } from '../ui.js'
import { confirmArtifactDialog } from './artifacts.js'
import { openGateFromCard } from './gates.js'
import { workItemBlock } from './req-gate.js'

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
    /** 窄屏下每一列是否折叠：用户点过的按用户的；没点过的，空列和完成列默认折叠。宽屏不折叠。 */
    const collapsed = new Map()
    let reload = () => {}

    // ---------- 顶部：搜索、承办 bot、状态筛选条 ----------
    const search = h('input', { id: 'board-q', name: 'q', type: 'text', placeholder: '标题或编号', autocomplete: 'off' })
    const botSelect = h('select', { id: 'board-bot', name: 'bot' }, h('option', { value: '' }, '全部'))
    const sourceSelect = h('select', { id: 'board-source', name: 'source' }, h('option', { value: '' }, '全部'), ...['auto-fix', 'wish', 'team'].map(v => h('option', { value: v }, sourceLabel(v))), h('option', { value: 'none' }, '母舰内'))
    const repoSelect = h('select', { id: 'board-repo', name: 'repo' }, h('option', { value: '' }, '全部'))
    const typeSelect = h('select', { id: 'board-type', name: 'type' }, h('option', { value: '' }, '全部'), h('option', { value: 'bug' }, 'Bug'), h('option', { value: 'requirement' }, '需求'))
    const meSelect = h('select', { id: 'board-me', name: 'me' }, h('option', { value: '' }, '（选一个人）'))
    const mineBox = h('input', { id: 'board-mine', name: 'mine', type: 'checkbox' })
    const oldBox = h('input', { id: 'board-old', name: 'old', type: 'checkbox' })
    const chips = h('div', { class: 'board-chips', role: 'group', 'aria-label': '按状态筛选' })
    const boardHost = h('div', { class: 'results' })
    const toolbar = h(
      'div',
      { class: 'filter-bar board-toolbar' },
      h('label', { class: 'filter', for: 'board-q' }, h('span', null, '搜索'), search),
      h('label', { class: 'filter', for: 'board-bot' }, h('span', null, '承办 bot'), botSelect),
      h('label', { class: 'filter', for: 'board-source' }, h('span', null, '来源'), sourceSelect),
      h('label', { class: 'filter', for: 'board-repo' }, h('span', null, '仓库'), repoSelect),
      h('label', { class: 'filter', for: 'board-type' }, h('span', null, '类型'), typeSelect),
      h('label', { class: 'filter', for: 'board-me' }, h('span', null, '我是'), meSelect),
      h(
        'div',
        { class: 'filter-toggles' },
        h('label', { class: 'filter-check', for: 'board-mine' }, mineBox, h('span', null, '只看等我处理')),
        h('label', { class: 'filter-check', for: 'board-old', title: '默认只显示 7 天内结束的' }, oldBox, h('span', null, '含更早已结束的'))
      ),
      h('div', { class: 'filter-actions' }, button('刷新', { onclick: () => reload() }))
    )

    const matchesQuery = it => {
      const q = query.trim().toLowerCase()
      return !q || String(it.title ?? '').toLowerCase().includes(q) || String(it.workItem ?? '').toLowerCase().includes(q)
    }
    const matchesBot = it => !botFilter || it.assignee?.id === botFilter
    const matchesWork = it => (!sourceFilter || (sourceFilter === 'none' ? !it.source : it.source === sourceFilter)) && (!repoFilter || it.repo === repoFilter) && (!kindFilterWork || it.kind === kindFilterWork) && (!onlyMine || (me && it.waitingOn?.includes(me)))
    /** 搜索、承办 bot、来源、仓库、类型、「等我处理」筛过的一批；状态筛选条上的数字按这一批算，再按状态筛出要显示的。 */
    const scoped = () => items.filter(it => matchesQuery(it) && matchesBot(it) && matchesWork(it))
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
    }

    function syncBotOptions() {
      const ids = new Map()
      for (const it of items) if (it.assignee?.kind === 'bot' && it.assignee.id) ids.set(it.assignee.id, ctx.botName(it.assignee.id))
      if (botFilter && !ids.has(botFilter)) ids.set(botFilter, ctx.botName(botFilter))
      botSelect.replaceChildren(h('option', { value: '' }, '全部'), ...[...ids].sort((a, b) => a[0].localeCompare(b[0])).map(([id, name]) => h('option', { value: id }, name === id ? id : `${name}（${id}）`)))
      botSelect.value = botFilter
    }

    function paintChips() {
      const base = scoped()
      const count = kind => (kind ? base.filter(it => kindOf(it) === kind).length : base.length)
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
      } }, h('span', { class: 'bc-col-name' }, boardStageLabel(stage)), h('span', { class: 'board-count', title: filtering() ? `符合筛选 ${list.length} 张，共 ${total} 张` : undefined }, list.length))
      return h('section', { class: `board-col${isCollapsed ? ' collapsed' : ''}`, 'data-stage': stage }, h('h2', { class: 'board-col-head' }, toggle), body)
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
        h('div', { class: 'board' }, BOARD_STAGES.map(stage => column(stage, known.filter(it => it.stage === stage).sort(byUpdated), all.filter(it => it.stage === stage).length)))
      )
    }

    function repaint() {
      paintChips()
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
    oldBox.addEventListener('change', () => {
      showOldFinished = oldBox.checked
      reload()
    })

    reload = asyncPanel(boardHost, async () => {
      const r = await ctx.api.get(`work-items?limit=500${showOldFinished ? '&finished=1' : ''}`)
      items = Array.isArray(r.items) ? r.items : []
      loaded = true
      syncBotOptions()
      syncWorkOptions()
      paintChips()
      return buildBoard()
    })
    paintChips()
    host.append(toolbar, chips, boardHost)
    return { refresh: opts => reload(opts) }
  }
}
