import { reasonBody, reasonField, runAction } from '../actions.js'
import { fmtSpan, fmtTime, h, timeEl } from '../dom.js'
import { ROLES, TRUSTS, bindingLabel, roleLabel, scopeLabel, trustLabel } from '../labels.js'
import { asyncPanel, badge, button, dataTable, filterBar } from '../ui.js'
import { openKillDialog } from './kill.js'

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
  if (bot.paused) out.push(badge(`已紧急停止（${scopeLabel(bot.paused.scope)}）`, 'bad', bot.paused.reason))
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
  return h(
    'div',
    { class: 'health' },
    h('div', null, `插件 ${ver(hl.plugin)} · DSH ${ver(hl.dsh)} · DS Bot ${ver(hl.dsBot)}`),
    h('div', null, badge(bindingLabel(hl.binding), hl.binding === 'bound' ? 'ok' : 'warn'), ' ', `最近 1 小时：唤醒 ${hl.wakeups1h ?? 0}`, ' · ', hl.failures1h ? badge(`失败 ${hl.failures1h}`, 'bad') : '失败 0', hl.usage?.tokens1h != null ? ` · 用量 ${hl.usage.tokens1h} tokens` : ''),
    h('div', { class: stale ? 'warn-text' : 'muted' }, '上报于 ', timeEl(hl.reportedAt, ctx.now()), stale ? [' ', badge('上报已过期', 'warn', '超过 15 分钟没有收到健康上报')] : '')
  )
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
              const done = await runAction(ctx, { title: `启用 ${label}（${bot.id}）`, intro: '启用后它可以重新连接母体。', fields: [reasonField()], confirmLabel: '启用', path: `bots/${encodeURIComponent(bot.id)}/enable`, buildBody: reasonBody, success: `已启用 ${bot.id}` })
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

    const filters = filterBar(
      [
        { name: 'owner', label: '主人', placeholder: '主人的名字' },
        { name: 'role', label: '角色', type: 'select', options: [['', '全部'], ...ROLES.map(r => [r, roleLabel(r)])] },
        { name: 'trust', label: '信任等级', type: 'select', options: [['', '全部'], ...TRUSTS.map(t => [t, trustLabel(t)])] },
        { name: 'status', label: '状态', type: 'select', options: [['', '全部'], ['active', '正常'], ['disabled', '已停用'], ['revoked', '已吊销']] }
      ],
      () => reload(),
      { extra: button('刷新', { onclick: () => reload() }) }
    )

    host.append(filters.el, resultHost)
    reload = asyncPanel(resultHost, async () => {
      const v = filters.values()
      const params = new URLSearchParams()
      for (const [k, val] of Object.entries(v)) if (val) params.set(k, val)
      const { bots } = await ctx.api.get(`bots${params.size ? `?${params}` : ''}`)
      return dataTable(
        [
          { label: 'bot', render: b => h('div', null, h('a', { class: 'strong-link', href: `#/bot/${encodeURIComponent(b.id)}` }, b.displayName || b.id), h('div', null, h('code', { class: 'bot-id' }, b.id)), b.description ? h('div', { class: 'muted' }, b.description) : null) },
          { label: '主人 / 角色', render: b => h('div', null, b.owner, h('div', { class: 'muted' }, `${roleLabel(b.role)} · ${trustLabel(b.trust)}`)) },
          { label: '状态', render: b => statusCell(ctx, b) },
          { label: '租约', render: b => leaseCell(ctx, b) },
          { label: '令牌', render: b => tokenCell(ctx, b.expiresAt), cls: 'nowrap' },
          { label: '健康', render: b => healthCell(ctx, b) },
          { label: '操作', render: actions }
        ],
        bots,
        { empty: '没有符合条件的 bot', hint: '成员在自己的 DS Bot 里装好母体插件、发起设备码登录后，到「待批准」页批准，bot 就会出现在这里。' }
      )
    })
    return { refresh: opts => reload(opts) }
  }
}
