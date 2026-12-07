import { reasonBody, reasonField, runAction } from '../actions.js'
import { fmtSpan, fmtTime, h, timeEl } from '../dom.js'
import { TRUSTS, bindingLabel, clientKindLabel, personLabel, roleLabel, roleOptions, scopeLabel, toolsNotice, trustLabel } from '../labels.js'
import { asyncPanel, badge, button, dataTable, filterBar } from '../ui.js'
import { openKillDialog } from './kill.js'
import { filterMatcher, renderSeats } from './bots-seats.js'
import { invitesTable, openInviteDialog } from './invites.js'
import { avatarEl } from './shared.js'

const VIEW_KEY = 'mothership-admin-bots-view'
const LAYOUT_KEY = 'mothership-admin-bots-layout'
/** 页面上的两个小偏好（座位 / 列表、平铺 / 按职能）记在本机；读写失败就用默认值。 */
const readPref = (key, allowed, fallback) => {
  try {
    const v = window.localStorage.getItem(key)
    return allowed.includes(v) ? v : fallback
  } catch {
    return fallback
  }
}
const savePref = (key, value) => {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    /* 存不了就只在这个页面里有效 */
  }
}

const STALE_HEALTH_MS = 15 * 60_000
/** 令牌 7 天内到期标黄。 */
const SOON_MS = 7 * 86_400_000

/** 在线：「在线 · 已连接 N 分钟」；离线才显示最后在线时间。 */
function statusCell(ctx, bot) {
  const out = []
  if (bot.status === 'revoked') out.push(badge('已吊销', 'bad'))
  else if (bot.status === 'disabled') out.push(badge('已停用', 'warn'))
  else if (bot.online) out.push(badge(bot.connectedSince ? `在线 · 已连接 ${fmtSpan(ctx.now() - Date.parse(bot.connectedSince))}` : '在线', 'ok', bot.connectedSince ? `从 ${fmtTime(bot.connectedSince)} 起` : '最近有过请求'))
  else out.push(badge('离线', 'muted'))
  if (bot.paused) out.push(bot.paused.by === 'system' ? badge('系统自动隔离', 'bad', bot.paused.reason) : badge(`已紧急停止（${scopeLabel(bot.paused.scope)}）`, 'bad', bot.paused.reason))
  if (bot.dispatch?.pickup === 'manual') out.push(badge('手动', 'warn', '手动接单：母舰不按门铃唤醒它，交接留在收件箱，并通知主人决定要不要让它接'))
  const online = bot.status === 'active' && bot.online
  return h('div', { class: 'badges' }, out, online ? null : h('div', { class: 'muted' }, '最后在线 ', timeEl(bot.lastSeenAt, ctx.now())))
}

/** 租约：有效（自动续期）/ 已过期；实例编号收起来，悬停或展开才看。 */
function leaseCell(ctx, bot) {
  if (!bot.lease) return h('span', { class: 'muted' }, '无')
  const expired = Date.parse(bot.lease.expiresAt) < ctx.now()
  return h('div', null, expired ? badge('已过期', 'warn', '连接断了，租约没有续上') : badge('有效（自动续期）', 'ok', `实例 ${bot.lease.instance}`), h('details', { class: 'lease-instance' }, h('summary', { class: 'muted' }, '实例'), h('code', null, bot.lease.instance)))
}

/** 令牌：长期有效 / 还剩多久（7 天内标黄，过期标红）。 */
export function tokenCell(ctx, expiresAt) {
  if (!expiresAt) return h('span', null, '长期有效')
  const left = Date.parse(expiresAt) - ctx.now()
  if (left <= 0) return h('span', null, badge('已过期', 'bad'), ' ', timeEl(expiresAt, ctx.now()))
  return h('span', { class: left < SOON_MS ? 'warn-text' : '', title: fmtTime(expiresAt) }, left < SOON_MS ? [badge('快到期', 'warn'), ' '] : null, timeEl(expiresAt, ctx.now()))
}

export function healthCell(ctx, bot) {
  const hl = bot.health
  if (!hl) return h('span', { class: 'muted' }, '没有上报')
  const stale = ctx.now() - Date.parse(hl.reportedAt) > STALE_HEALTH_MS
  const ver = v => v ?? '未上报'
  const tools = toolsNotice(hl)
  return h(
    'div',
    { class: 'health' },
    h('div', null, `插件 ${ver(hl.plugin)} · DSH ${hl.dsh ?? '未知'} · DS Bot ${ver(hl.dsBot)}`), // DSH 版本：插件拿不到可靠来源时报 null，写「未知」，不猜
    tools ? h('div', { class: 'warn-text' }, tools) : null,
    h('div', null, badge(bindingLabel(hl.binding), hl.binding === 'bound' ? 'ok' : 'warn'), ' ', `最近 1 小时：唤醒 ${hl.wakeups1h ?? 0}`, ' · ', hl.failures1h ? badge(`失败 ${hl.failures1h}`, 'bad') : '失败 0', hl.usage?.tokens1h != null ? ` · 用量 ${hl.usage.tokens1h} tokens` : ''),
    h('div', { class: stale ? 'warn-text' : 'muted' }, '上报于 ', timeEl(hl.reportedAt, ctx.now()), stale ? [' ', badge('上报已过期', 'warn', '超过 15 分钟没有收到健康上报')] : '')
  )
}

/** 强制下线：一键停用令牌 + 断开推送 + 释放租约，可选撤回它发出的还没人领取的消息，通知主人。要写理由，并原样输入 bot id 确认。 */
export function openForceOfflineDialog(ctx, bot) {
  const label = bot.displayName || bot.id
  return runAction(ctx, {
    title: `强制下线 ${label}（${bot.id}）`,
    intro: '会先通知它的插件「停止一切动作」，然后马上停用令牌、断开推送连接、释放租约，它就发不出也收不到了；之后管理员可以在名录里「启用」它。通知它的主人。',
    fields: [
      reasonField({ required: true, hint: '写进审计，也会告诉它的主人和它的插件。' }),
      { name: 'withdraw', label: '撤回它发出的、对方还没领取的消息', type: 'select', options: [['yes', '撤回（推荐：刷屏、被盗用时用）'], ['no', '不撤回，让对方照常收到']], value: 'yes' }
    ],
    confirmLabel: '强制下线',
    danger: true,
    typeToConfirm: bot.id,
    path: `bots/${encodeURIComponent(bot.id)}/force-offline`,
    buildBody: v => ({ reason: v.reason, withdraw: v.withdraw === 'yes' }),
    success: r => `已强制下线 ${bot.id}${r.withdrawn ? `，撤回了 ${r.withdrawn} 条消息` : ''}`
  })
}

export default {
  id: 'bots',
  title: 'bot 名录',
  autoRefresh: true,
  mount(ctx, host) {
    let reload = () => {}
    const resultHost = h('div', { class: 'results' })

    const afterAction = () => {
      reload({ silent: true })
    }

    function actions(bot) {
      const a = []
      const label = bot.displayName || bot.id
      if (bot.status === 'active') a.push(button('发周知…', { tone: 'primary', title: `只给 ${label} 发一条周知`, onclick: () => ctx.navigate(`broadcasts/${encodeURIComponent(bot.id)}`) }))
      if (bot.status === 'active')
        a.push(
          button('停用', {
            onclick: async () => {
              const done = await runAction(ctx, {
                title: `停用 ${label}（${bot.id}）`,
                intro: '停用后它的令牌暂时不被认可，租约释放，发不出也收不到消息。之后可以再「启用」。',
                fields: [reasonField()],
                confirmLabel: '停用',
                path: `bots/${encodeURIComponent(bot.id)}/disable`,
                buildBody: reasonBody,
                success: `已停用 ${bot.id}`
              })
              if (done) afterAction()
            }
          })
        )
      if (bot.status === 'disabled')
        a.push(
          button('启用', {
            tone: 'primary',
            onclick: async () => {
              const done = await runAction(ctx, { title: `启用 ${label}（${bot.id}）`, intro: '启用后它可以重新连接母舰。', fields: [reasonField()], confirmLabel: '启用', path: `bots/${encodeURIComponent(bot.id)}/enable`, buildBody: reasonBody, success: `已启用 ${bot.id}` })
              if (done) afterAction()
            }
          })
        )
      if (bot.status !== 'revoked' && bot.lease)
        a.push(
          button('释放租约', {
            onclick: async () => {
              const done = await runAction(ctx, {
                title: `强制释放 ${bot.id} 的租约`,
                intro: `现在占着租约的是实例「${bot.lease.instance}」。释放后它下次心跳会重新拿租约；用来处理「实例已经死了但租约还占着」的情况。`,
                fields: [reasonField()],
                confirmLabel: '释放租约',
                path: `bots/${encodeURIComponent(bot.id)}/lease/release`,
                buildBody: reasonBody,
                success: `已释放 ${bot.id} 的租约`
              })
              if (done) afterAction()
            }
          })
        )
      if (bot.status !== 'revoked') a.push(button('强制下线…', { tone: 'danger-outline', title: '停用令牌、断开推送、释放租约，可撤回它没送达的消息', onclick: async () => (await openForceOfflineDialog(ctx, bot)) && afterAction() }))
      if (bot.status !== 'revoked')
        a.push(button('紧急停止', { tone: 'danger-outline', onclick: async () => (await openKillDialog(ctx, { scope: 'bot', target: bot.id, on: true })) && afterAction() }))
      if (bot.status !== 'revoked')
        a.push(
          button('吊销', {
            tone: 'danger',
            onclick: async () => {
              const done = await runAction(ctx, {
                title: `吊销 ${label}（${bot.id}）的令牌`,
                intro: '吊销后令牌立即作废，不可恢复，这个 id 以后也不能再用。要让它回来，只能用新的 id 重新走设备码登录。',
                fields: [reasonField()],
                confirmLabel: '吊销令牌',
                danger: true,
                typeToConfirm: bot.id,
                path: `bots/${encodeURIComponent(bot.id)}/revoke`,
                buildBody: reasonBody,
                success: `已吊销 ${bot.id} 的令牌`
              })
              if (done) afterAction()
            }
          })
        )
      return a.length ? h('div', { class: 'row-actions' }, a) : h('span', { class: 'muted' }, '—')
    }

    // 筛选：平铺视图里「点查询」只是换一组变淡的座位，不用再向接口要数据，所以要记住「已应用」的那一组
    let applied = {}
    const applyFilters = () => {
      applied = filters.values()
      if (wantAll() && dataParams === '' && lastBots) resultHost.replaceChildren(render(lastBots))
      else reload()
    }
    const filters = filterBar(
      [
        { name: 'owner', label: '主人', placeholder: '主人的编号' },
        { name: 'role', label: '角色', type: 'select', options: [['', '全部'], ...roleOptions()] },
        { name: 'trust', label: '信任等级', type: 'select', options: [['', '全部'], ...TRUSTS.map(t => [t, trustLabel(t)])] },
        { name: 'status', label: '状态', type: 'select', options: [['', '全部'], ['active', '正常'], ['disabled', '已停用'], ['revoked', '已吊销']] }
      ],
      applyFilters,
      { extra: button('刷新', { onclick: () => { applied = filters.values(); reload() } }) }
    )

    // 座位 / 列表（默认座位）和 座位下的 平铺 / 按职能（默认平铺）：选择记在本机（localStorage），共用上面的筛选和刷新
    let mode = readPref(VIEW_KEY, ['seats', 'list'], 'seats')
    let layout = readPref(LAYOUT_KEY, ['flat', 'grouped'], 'flat')
    let lastBots = null
    /** 平铺要拿全部 bot（不符合筛选的座位只变淡、不移位），其余视图让接口按筛选返回。dataParams = 手上这批数据是用什么查询串要来的。 */
    let dataParams = null
    const wantAll = () => mode === 'seats' && layout === 'flat'
    const wantedParams = () => {
      const params = new URLSearchParams()
      if (!wantAll()) for (const [k, val] of Object.entries(filters.values())) if (val) params.set(k, val)
      return params.toString()
    }
    const empty = { empty: '没有符合条件的 bot', hint: '成员在自己的 DS Bot 里装好母舰插件、发起设备码登录后，到「待批准」页批准，bot 就会出现在这里。' }
    const toggle = (label, items, get, set) => {
      const buttons = items.map(([key, text, title]) => h('button', { type: 'button', class: 'btn small', 'data-mode': key, title, onclick: () => set(key) }, text))
      const sync = () => {
        for (const b of buttons) {
          const on = b.dataset.mode === get()
          b.classList.toggle('primary', on)
          b.setAttribute('aria-pressed', String(on))
        }
      }
      sync()
      return { el: h('div', { class: 'view-switch', role: 'group', 'aria-label': label }, buttons), sync }
    }
    const modeSwitch = toggle('名录显示方式', [['seats', '座位', '像电影院座位一样，一个 bot 一个方格'], ['list', '列表', '详细的列表，带操作按钮']], () => mode, next => change(() => (mode = next), VIEW_KEY, next))
    const layoutSwitch = toggle('座位排列方式', [['flat', '平铺', '所有 bot 连成一片，按加入母舰的先后排'], ['grouped', '按职能', '按角色分排']], () => layout, next => change(() => (layout = next), LAYOUT_KEY, next))
    const render = bots => {
      if (mode === 'list') return dataTable(listColumns(), bots, empty)
      return renderSeats(ctx, bots, { layout, matches: filterMatcher(applied), ...empty })
    }
    /** 切换视图 / 排列：存下来；要的数据和手上的不一样（全部 vs 筛选后）就重新向接口要，否则直接用手上的重画。 */
    function change(assign, key, value) {
      assign()
      savePref(key, value)
      modeSwitch.sync()
      layoutSwitch.sync()
      layoutSwitch.el.hidden = mode !== 'seats'
      applied = filters.values()
      if (!lastBots || dataParams !== wantedParams()) reload()
      else resultHost.replaceChildren(render(lastBots))
    }
    layoutSwitch.el.hidden = mode !== 'seats'

    // 邀请：「邀请同事…」生成一次性链接；下面的邀请列表看谁还没用、可以作废
    const invitesHost = h('div', { class: 'invites-host' })
    let reloadInvites = () => {}
    const inviteBtn = button('邀请同事…', { tone: 'primary', title: '生成一个一次性链接，发给同事，他的 DS Bot 就自己接入', onclick: async () => (await openInviteDialog(ctx)) && reloadInvites({ silent: true }) })
    inviteBtn.classList.add('invite-btn')
    host.append(h('div', { class: 'bots-head' }, inviteBtn, layoutSwitch.el, modeSwitch.el), filters.el, resultHost, invitesHost)
    reloadInvites = asyncPanel(
      invitesHost,
      async () => {
        const { invites } = await ctx.api.get('invites')
        const pending = invites.filter(i => i.status === 'pending').length
        const details = h('details', { class: 'invites-panel', ...(pending > 0 ? { open: true } : {}) }, h('summary', null, `邀请（${invites.length} 个${pending ? `，${pending} 个还没用` : ''}）`), invitesTable(ctx, invites, () => reloadInvites({ silent: true })))
        return details
      },
      { quiet: true }
    )
    const syncRoleOptions = () => {
      const sel = filters.el.querySelector('select[name="role"]')
      const cur = sel.value
      sel.replaceChildren(...[['', '全部'], ...roleOptions()].map(([v, t]) => h('option', { value: v }, t)))
      sel.value = cur
    }
    const listColumns = () => [
      { label: 'bot', cls: 'col-bot', render: b => h('div', { class: 'bot-cell' }, avatarEl(b.avatar, b.displayName || b.id), h('div', null, h('a', { class: 'strong-link', href: `#/bot/${encodeURIComponent(b.id)}` }, b.displayName || b.id), h('div', null, h('code', { class: 'bot-id' }, b.id)), b.description ? h('div', { class: 'muted' }, b.description) : null)) },
      { label: '主人 / 角色', cls: 'col-owner', render: b => h('div', null, personLabel(b.owner, b.ownerName), h('div', { class: 'muted' }, `${b.roleLabel || roleLabel(b.role)} · ${trustLabel(b.trust)}`), h('div', { class: 'muted' }, `客户端：${clientKindLabel(b.clientKind ?? 'ds-bot')}`)) },
      { label: '状态', render: b => statusCell(ctx, b) },
      { label: '租约', render: b => leaseCell(ctx, b) },
      { label: '令牌', render: b => tokenCell(ctx, b.expiresAt), cls: 'nowrap' },
      { label: '健康', render: b => healthCell(ctx, b) },
      { label: '操作', cls: 'col-actions', render: actions }
    ]
    reload = asyncPanel(resultHost, async () => {
      await ctx.loadRoles()
      syncRoleOptions()
      const query = wantedParams()
      const { bots } = await ctx.api.get(`bots${query ? `?${query}` : ''}`)
      lastBots = bots
      dataParams = query
      // 静默刷新会重建座位：键盘正聚焦在某个座位上的话，重建后把焦点放回去
      const focused = resultHost.contains(document.activeElement) ? document.activeElement?.dataset?.botId : null
      if (focused) setTimeout(() => [...resultHost.querySelectorAll('.seat')].find(el => el.dataset.botId === focused)?.focus(), 0)
      return render(bots)
    })
    return {
      refresh: opts => {
        reload(opts)
        reloadInvites(opts)
      }
    }
  }
}
