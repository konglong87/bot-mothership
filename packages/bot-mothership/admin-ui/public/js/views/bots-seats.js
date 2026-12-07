/** bot 名录的「座位」视图：每个 bot 一个小方格，按角色分排；颜色 + 小图标 + 文字标签一起表示状态（颜色不是唯一信号）。 */
import { fmtRel, fmtSpan, fmtTime, h } from '../dom.js'
import { bindingLabel, clientKindLabel, personLabel, roleLabel, roleOptions, toolsNotice, trustLabel } from '../labels.js'
import { emptyState } from '../ui.js'

/** 状态（一个 bot 只算一种，按这个顺序挑第一个符合的）。 */
export const SEAT_STATES = [
  { key: 'revoked', label: '已吊销', short: '吊销', icon: '✕' },
  { key: 'disabled', label: '已停用', short: '停用', icon: '⊘' },
  { key: 'quarantine', label: '自动隔离', short: '隔离', icon: '⚠' },
  { key: 'killed', label: '紧急停止', short: '停止', icon: '■' },
  { key: 'online', label: '在线', short: '在线', icon: '●' },
  { key: 'offline', label: '离线', short: '离线', icon: '○' }
]
const STATE = Object.fromEntries(SEAT_STATES.map(s => [s.key, s]))

export function seatState(bot) {
  if (bot.status === 'revoked') return 'revoked'
  if (bot.status === 'disabled') return 'disabled'
  if (bot.paused) return bot.paused.by === 'system' ? 'quarantine' : 'killed'
  return bot.online ? 'online' : 'offline'
}

/** 等管理员批准的事（设备码、改角色、记忆提议）：旧接口没有这个字段就当没有。 */
export function pendingItems(bot) {
  const p = bot.pending ?? {}
  const items = []
  if (p.devices > 0) items.push(`设备码 ${p.devices}`)
  if (p.roleRequests > 0) items.push(`改角色申请 ${p.roleRequests}`)
  if (p.proposals > 0) items.push(`记忆提议 ${p.proposals}`)
  return items
}

const nameOf = bot => bot.displayName || bot.id

/** 一句话说状态（悬停卡片和读屏用）。 */
function stateText(ctx, bot, state) {
  const last = bot.lastSeenAt ? `最后在线 ${fmtRel(bot.lastSeenAt, ctx.now())}` : '没有在线记录'
  switch (state) {
    case 'revoked':
      return '已吊销（令牌作废，不可恢复）'
    case 'disabled':
      return `已停用 · ${last}`
    case 'quarantine':
      return `系统自动隔离${bot.paused.reason ? `：${bot.paused.reason}` : ''}`
    case 'killed':
      return `已紧急停止${bot.paused.reason ? `：${bot.paused.reason}` : ''}`
    case 'online':
      return bot.connectedSince ? `在线 · 已连接 ${fmtSpan(ctx.now() - Date.parse(bot.connectedSince))}（${fmtTime(bot.connectedSince)} 起）` : '在线 · 最近有过请求'
    default:
      return `离线 · ${last}`
  }
}

function healthText(bot) {
  const hl = bot.health
  if (!hl) return '没有上报'
  const tools = toolsNotice(hl)
  return `插件 ${hl.plugin ?? '未上报'} · ${bindingLabel(hl.binding)} · 最近 1 小时唤醒 ${hl.wakeups1h ?? 0}，失败 ${hl.failures1h ?? 0}${tools ? ` · ${tools}` : ''}`
}

const ariaLabel = (bot, state) => [nameOf(bot), STATE[state].label, ...(bot.dispatch?.pickup === 'manual' ? ['手动接单'] : []), ...pendingItems(bot).map(t => `有待批准：${t}`)].join('，')

function seatFace(bot) {
  if (bot.avatar?.startsWith('data:image/')) return h('img', { class: 'seat-img', src: bot.avatar, alt: '', width: 40, height: 40 })
  return h('span', { class: 'seat-letter', 'aria-hidden': 'true' }, [...nameOf(bot)][0])
}

/** 平铺里：不符合筛选的座位变淡但留在原位（像空座），不能聚焦、不显示卡片、不进详情。 */
function seatEl(bot, state, pending, dim = false) {
  return h(
    'a',
    {
      class: `seat seat-${state}${dim ? ' seat-dim' : ''}`,
      href: `#/bot/${encodeURIComponent(bot.id)}`,
      'data-bot-id': bot.id,
      'data-state': state,
      'data-dim': dim ? 'true' : null,
      tabindex: dim ? '-1' : null,
      'aria-hidden': dim ? 'true' : null,
      'aria-label': ariaLabel(bot, state)
    },
    seatFace(bot),
    // 右上角的状态标记：在线 = 绿色心跳点（没有字，轻轻放大缩回）；离线没有标记；停止 / 隔离 / 停用 / 吊销用各自的小图标。文字信息在 aria-label 里
    state === 'offline' ? null : h('span', { class: `seat-mark${state === 'online' ? ' live' : ''}`, 'data-mark': state, 'aria-hidden': 'true' }, state === 'online' ? null : STATE[state].icon),
    pending ? h('span', { class: 'seat-dot', 'aria-hidden': 'true', 'data-pending': 'true' }, '!') : null
  )
}

/** 顶上一行：图例 + 各状态的数量。 */
function legendEl(counts, pendingBots) {
  const keys = ['online', 'offline', 'killed', 'quarantine', 'disabled', ...(counts.revoked ? ['revoked'] : [])]
  const items = keys.map(k => h('span', { class: 'seat-key', 'data-state': k }, h('span', { class: `seat-swatch seat-${k}`, 'aria-hidden': 'true' }, STATE[k].icon), ` ${STATE[k].short} `, h('b', null, counts[k])))
  const parts = items.flatMap((el, i) => (i ? [' · ', el] : [el]))
  return h(
    'div',
    { class: 'seat-legend', role: 'group', 'aria-label': '图例和数量' },
    h('div', { class: 'seat-counts' }, parts),
    h('span', { class: 'seat-key seat-key-pending' }, h('span', { class: 'seat-dot static', 'aria-hidden': 'true' }, '!'), ` 有待批准的事 `, h('b', null, pendingBots))
  )
}

/** 排：角色清单里的顺序 → 清单里没有的角色 → 最后「未分角色」。 */
function groupByRole(bots) {
  const known = roleOptions().map(([key]) => key)
  const rows = new Map()
  const put = (key, label, bot) => {
    if (!rows.has(key)) rows.set(key, { key, label, bots: [] })
    rows.get(key).bots.push(bot)
  }
  for (const b of bots) put(b.role || '', b.role ? b.roleLabel || roleLabel(b.role) : '未分角色', b)
  const order = key => (key === '' ? Infinity : known.includes(key) ? known.indexOf(key) : known.length)
  return [...rows.values()].sort((a, b) => order(a.key) - order(b.key))
}

/** 和接口一样的「全部相等」筛选（主人、角色、信任等级、状态），平铺视图在本地用它决定哪些座位变淡。 */
export const filterMatcher = (v = {}) => b => (!v.owner || b.owner === v.owner) && (!v.role || b.role === v.role) && (!v.trust || b.trust === v.trust) && (!v.status || b.status === v.status)

/** 加入母舰的先后：注册时间早的在前（同一时刻按 id），所以同一个 bot 的位置固定。 */
export const byJoinOrder = (a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || a.id.localeCompare(b.id)

/**
 * 座位格。layout：'flat' 平铺（默认）= 顶上一条「银幕」，所有 bot 连成一片、按加入先后排，bots 是全部 bot，
 * matches 之外的座位变淡；'grouped' 按职能 = 按角色分排，bots 就是筛选后的结果。
 * 点击进详情（座位本身就是链接，所以 Tab / 回车直接可用）；
 * 悬停或键盘聚焦显示详细卡片；触屏上第一次轻点显示卡片（卡片里有「进入详情」），再点同一个才进详情。
 */
export function renderSeats(ctx, bots, { layout = 'flat', matches = () => true, empty, hint } = {}) {
  if (bots.length === 0) return emptyState(empty, hint)
  const flat = layout === 'flat'
  const counts = Object.fromEntries(SEAT_STATES.map(s => [s.key, 0]))
  let pendingBots = 0
  let matched = 0
  const info = new Map()
  for (const b of bots) {
    const state = seatState(b)
    const pending = pendingItems(b).length > 0
    const dim = flat && !matches(b)
    if (!dim) {
      counts[state] += 1
      matched += 1
      if (pending) pendingBots += 1
    }
    info.set(b.id, { state, pending, dim })
  }
  const seatOf = b => h('li', null, seatEl(b, info.get(b.id).state, info.get(b.id).pending, info.get(b.id).dim))

  // 平铺：银幕 + 一整片座位（每排居中、按宽度换行）
  const online = bots.filter(b => seatState(b) === 'online').length
  const screen = h('div', { class: 'seat-screen', 'data-online': online, 'data-total': bots.length }, `母舰 · 在线 ${online} / 共 ${bots.length}`)
  const flatRows = [h('section', { class: 'seat-row seat-flat', 'aria-label': '全部 bot，按加入母舰的先后排' }, h('ul', { class: 'seat-list' }, [...bots].sort(byJoinOrder).map(seatOf)))]

  const groupedRows = groupByRole(bots).map((row, i) => {
    const headId = `seat-row-${i}`
    return h(
      'section',
      { class: 'seat-row', 'aria-labelledby': headId, 'data-role': row.key },
      h('h3', { class: 'seat-row-head', id: headId }, row.label, h('small', { class: 'muted' }, ` ${row.bots.length} 人`)),
      h('ul', { class: 'seat-list' }, row.bots.map(seatOf))
    )
  })

  const card = h('div', { class: 'seat-card', role: 'tooltip', id: `seat-card-${Math.random().toString(36).slice(2, 7)}`, hidden: true })
  const none = flat && matched === 0 ? emptyState(empty, '座位都变淡了：没有 bot 符合上面的筛选。把筛选条件清掉就能看到全部。') : null
  const grid = h('div', { class: `seat-grid seat-layout-${flat ? 'flat' : 'grouped'}` }, legendEl(counts, pendingBots), none, flat ? screen : null, h('div', { class: 'seat-rows' }, flat ? flatRows : groupedRows), card)
  const byId = new Map(bots.map(b => [b.id, b]))
  let shownFor = null
  let touchMode = false
  let lastPointer = 'mouse'

  const hide = () => {
    if (shownFor) shownFor.removeAttribute('aria-describedby')
    shownFor = null
    card.hidden = true
    document.removeEventListener('pointerdown', onOutside, true)
    window.removeEventListener('scroll', hide)
  }
  function onOutside(e) {
    if (!grid.isConnected || !e.target.closest?.('.seat, .seat-card')) hide()
  }

  function show(seatNode, touch) {
    const bot = byId.get(seatNode.dataset.botId)
    if (!bot) return
    if (shownFor && shownFor !== seatNode) shownFor.removeAttribute('aria-describedby')
    shownFor = seatNode
    touchMode = touch
    const { state } = info.get(bot.id)
    const pend = pendingItems(bot)
    const line = (k, v) => [h('dt', null, k), h('dd', null, v)]
    card.replaceChildren(
      ...[
        h('p', { class: 'seat-card-title' }, h('strong', null, nameOf(bot)), ' ', h('span', { class: `badge seat-badge seat-${state}` }, STATE[state].icon, ' ', STATE[state].label)),
        h(
          'dl',
          null,
          line('昵称', bot.displayName || '（没有设置）'),
          line('id', h('code', { class: 'bot-id' }, bot.id)),
          line('主人', personLabel(bot.owner, bot.ownerName)),
          line('角色', `${bot.role ? bot.roleLabel || roleLabel(bot.role) : '未分角色'} · ${trustLabel(bot.trust)}`),
          line('客户端', clientKindLabel(bot.clientKind ?? 'ds-bot')),
          line('状态', stateText(ctx, bot, state)),
          line('健康', healthText(bot)),
          line('接单', bot.dispatch?.pickup === 'manual' ? '手动（母舰不按门铃，通知主人）' : '自动开干'),
          pend.length ? line('待批准', pend.join(' · ')) : null
        ),
        touch ? h('a', { class: 'btn small primary seat-card-go', href: seatNode.getAttribute('href') }, '进入详情 →') : null
      ].filter(Boolean)
    )
    card.hidden = false
    seatNode.setAttribute('aria-describedby', card.id)
    document.addEventListener('pointerdown', onOutside, true)
    window.addEventListener('scroll', hide, { passive: true })
    place(seatNode)
  }

  /** 卡片放在座位下面（放不下就放上面），不超出窗口。位置用 CSSOM 设置（页面的内容安全策略不允许内联 style 属性）。 */
  function place(seatNode) {
    const r = seatNode.getBoundingClientRect()
    const w = card.offsetWidth || 280
    const hgt = card.offsetHeight || 160
    const vw = document.documentElement.clientWidth || window.innerWidth
    const vh = window.innerHeight
    const left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, vw - w - 8))
    const top = r.bottom + 8 + hgt > vh && r.top - 8 - hgt > 0 ? r.top - 8 - hgt : r.bottom + 8
    card.style.left = `${left}px`
    card.style.top = `${top}px`
  }

  grid.addEventListener('pointerdown', e => {
    lastPointer = e.pointerType || 'mouse'
  })
  grid.addEventListener('pointerover', e => {
    const s = e.target.closest?.('.seat')
    if (s && e.pointerType !== 'touch' && !(shownFor === s && !touchMode)) show(s, false)
  })
  grid.addEventListener('pointerout', e => {
    const s = e.target.closest?.('.seat')
    if (s && shownFor === s && !touchMode && !s.contains(e.relatedTarget) && document.activeElement !== s) hide()
  })
  grid.addEventListener('focusin', e => {
    const s = e.target.closest?.('.seat')
    if (s && !(touchMode && shownFor === s)) show(s, false)
  })
  grid.addEventListener('focusout', e => {
    const s = e.target.closest?.('.seat')
    if (s && shownFor === s && !touchMode) hide()
  })
  grid.addEventListener('keydown', e => {
    lastPointer = 'key'
    if (e.key === 'Escape' && shownFor) hide()
  })
  grid.addEventListener('click', e => {
    const s = e.target.closest?.('.seat')
    if (!s || lastPointer !== 'touch') return
    // 触屏：第一次轻点只看信息，卡片已经在这个座位上了再点才进详情
    if (shownFor !== s || !touchMode) {
      e.preventDefault()
      show(s, true)
    }
  })
  return grid
}
