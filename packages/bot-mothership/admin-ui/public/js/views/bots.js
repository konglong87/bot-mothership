import { reasonBody, reasonField, runAction } from '../actions.js'
import { fmtTime, h, timeEl } from '../dom.js'
import { ROLES, TRUSTS, bindingLabel, roleLabel, scopeLabel, trustLabel } from '../labels.js'
import { asyncPanel, badge, button, dataTable, filterBar } from '../ui.js'
import { openKillDialog } from './kill.js'

const STALE_HEALTH_MS = 15 * 60_000

function statusBadges(bot) {
  const out = []
  if (bot.status === 'revoked') out.push(badge('已吊销', 'bad'))
  else if (bot.status === 'disabled') out.push(badge('已停用', 'warn'))
  else out.push(bot.online ? badge('在线', 'ok') : badge('离线', 'muted'))
  if (bot.paused) out.push(badge(`已紧急停止（${scopeLabel(bot.paused.scope)}）`, 'bad', bot.paused.reason))
  return out
}

export function healthCell(ctx, bot) {
  const hl = bot.health
  if (!hl) return h('span', { class: 'muted' }, '没有上报')
  const stale = ctx.now() - Date.parse(hl.reportedAt) > STALE_HEALTH_MS
  return h(
    'div',
    { class: 'health' },
    h('div', null, `插件 ${hl.plugin ?? '?'} · DSH ${hl.dsh ?? '?'} · DS Bot ${hl.dsBot ?? '?'}`),
    h('div', null, badge(bindingLabel(hl.binding), hl.binding === 'bound' ? 'ok' : 'warn'), ' ', `最近 1 小时：唤醒 ${hl.wakeups1h ?? 0}`, ' · ', hl.failures1h ? badge(`失败 ${hl.failures1h}`, 'bad') : '失败 0', hl.usage?.tokens1h != null ? ` · 用量 ${hl.usage.tokens1h} tokens` : ''),
    h('div', { class: 'muted' }, '上报于 ', timeEl(hl.reportedAt, ctx.now()), stale ? [' ', badge('上报已过期', 'warn', '超过 15 分钟没有收到健康上报')] : '')
  )
}

export default {
  id: 'bots',
  title: 'bot 名录',
  autoRefresh: false,
  mount(ctx, host) {
    let reload = () => {}
    const resultHost = h('div', { class: 'results' })

    const afterAction = () => {
      reload({ silent: true })
    }

    function actions(bot) {
      const a = []
      const label = bot.displayName || bot.id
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
          { label: 'bot', render: b => h('div', null, h('a', { class: 'strong-link', href: `#/bot/${encodeURIComponent(b.id)}` }, b.displayName || b.id), h('div', null, h('code', null, b.id)), b.description ? h('div', { class: 'muted' }, b.description) : null) },
          { label: '主人 / 角色', render: b => h('div', null, b.owner, h('div', { class: 'muted' }, `${roleLabel(b.role)} · ${trustLabel(b.trust)}`)) },
          { label: '状态', render: b => h('div', { class: 'badges' }, statusBadges(b), h('div', { class: 'muted' }, '最后在线 ', timeEl(b.lastSeenAt, ctx.now()))) },
          { label: '租约', render: b => (b.lease ? h('div', null, b.lease.instance, h('div', { class: 'muted' }, '到期 ', timeEl(b.lease.expiresAt, ctx.now()))) : h('span', { class: 'muted' }, '无')) },
          { label: '令牌到期', render: b => (b.expiresAt ? h('span', { title: fmtTime(b.expiresAt) }, timeEl(b.expiresAt, ctx.now())) : h('span', { class: 'muted' }, '不过期')) },
          { label: '健康', render: b => healthCell(ctx, b) },
          { label: '操作', render: actions }
        ],
        bots,
        { empty: '没有符合条件的 bot' }
      )
    })
    return { refresh: opts => reload(opts) }
  }
}
