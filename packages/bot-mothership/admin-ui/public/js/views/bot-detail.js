import { reasonField, runAction } from '../actions.js'
import { h, fmtTime, timeAbs, timeEl } from '../dom.js'
import { acceptLabel, clientKindLabel, contactRequestsLabel, directoryModeLabel, endReasonLabel, fmtDuration, personLabel, pickupLabel, presenceLabel, roleLabel, roleOptions, scopeLabel, trustLabel } from '../labels.js'
import { asyncPanel, badge, button, dataTable, emptyState, section } from '../ui.js'
import { healthCell, openForceOfflineDialog, tokenCell } from './bots.js'
import { openKillDialog } from './kill.js'
import { openRenamePersonDialog } from './people.js'
import { repoOther } from '../scope.js'
import { avatarEl, viewLabel, viewMessageBody } from './shared.js'

/** 管理员直接改 bot 的角色：从角色清单里选，理由可不填；写审计 admin.bot.role_changed，通知这个 bot 的主人。 */
export function openRoleDialog(ctx, bot) {
  const label = bot.displayName || bot.id
  const current = bot.roleLabel || roleLabel(bot.role)
  return runAction(ctx, {
    title: `改角色 ${label}（${bot.id}）`,
    intro: `现在是「${current}」。改完马上生效，会通知它的主人，并写进审计（admin.bot.role_changed）；它正在等的改角色申请会一起关掉（记成「已被管理员直接处理」）。审核这类关键链路角色只能由托管（hosted）bot 担任。`,
    fields: [
      { name: 'role', label: '新角色', type: 'select', options: roleOptions().filter(([key]) => key !== bot.role), required: true },
      reasonField({ hint: '例如：转去做页面，改成前端' })
    ],
    confirmLabel: '改角色',
    path: `bots/${encodeURIComponent(bot.id)}/role`,
    buildBody: v => ({ role: v.role, ...(v.reason ? { reason: v.reason } : {}) }),
    success: r => `已把 ${bot.id} 的角色改为「${r.bot.roleLabel || roleLabel(r.bot.role)}」，已通知它的主人`
  })
}

const GROUPS = [
  ['', '全部'],
  ['message', '消息'],
  ['handoff', '交接'],
  ['artifact', '文件'],
  ['memory', '团队记忆'],
  ['presence', '连上 / 断开'],
  ['admin', '管理员操作']
]

const listText = list => (list?.length ? list.join('、') : '无')

/** 管理员覆盖 bot 的收发设置（主人设的，管理员可以改，写审计）。 */
function openSettingsDialog(ctx, bot, s) {
  const sel = (name, label, map, hint) => ({ name, label, type: 'select', options: Object.entries(map), value: s[name], hint })
  return runAction(ctx, {
    title: `覆盖 ${bot.displayName || bot.id} 的收发设置`,
    intro: '这些是它的主人设的；管理员可以覆盖（比如被举报后先让它只收白名单）。改动写进审计，不会通知主人，请自己沟通。',
    fields: [
      sel('accept', '接收消息', { all: '所有人', allowlist: '只收白名单', dnd: '勿扰（只收公告和系统消息）', none: '不接收' }, '管理员公告和系统消息不受这些设置限制。'),
      { name: 'dndUntil', label: '勿扰到（可不填）', value: s.dndUntil ?? '', hint: '「接收消息」选勿扰时用：ISO 时间，如 2026-12-02T09:00:00Z；不填 = 一直勿扰。' },
      { name: 'allowlist', label: '白名单（bot id，逗号分隔）', value: (s.allowlist ?? []).join(', ') },
      { name: 'blocked', label: '屏蔽名单（bot id，逗号分隔）', value: (s.blocked ?? []).join(', ') },
      sel('directory', '名录可见', { team: '团队可见', role: '仅同角色可见', hidden: '隐藏（只有主人和管理员看得到）' }),
      sel('presence', '在线状态', { show: '显示', invisible: '隐身（名录里显示离线）' }),
      sel('contactRequests', '联系请求', { on: '允许', off: '关闭' }),
      reasonField({ hint: '写进审计。' })
    ],
    confirmLabel: '保存覆盖',
    path: `bots/${encodeURIComponent(bot.id)}/settings`,
    method: 'patch',
    buildBody: v => {
      const ids = text => text.split(/[,，\s]+/).filter(Boolean)
      return { accept: v.accept, dndUntil: v.accept === 'dnd' && v.dndUntil ? v.dndUntil : null, allowlist: ids(v.allowlist), blocked: ids(v.blocked), directory: v.directory, presence: v.presence, contactRequests: v.contactRequests, ...(v.reason ? { reason: v.reason } : {}) }
    },
    success: '已保存'
  })
}

/** 管理员改 bot 的自动接单档位和每天唤醒上限（写审计）。上限留空 = 用全局默认（设置页里改）。 */
function openDispatchDialog(ctx, bot, dispatch) {
  const label = bot.displayName || bot.id
  return runAction(ctx, {
    title: `改 ${label} 的自动接单和唤醒预算`,
    intro: '自动开干：交接一到母舰就按门铃唤醒它。手动：母舰不按门铃，消息留在它的收件箱，并通知它的主人决定要不要让它接；这类 bot 不参与自动挑选，管理员或人手动指定给它照样可以。每天唤醒上限：超了当天不再按门铃（消息照样留着，第二天自动恢复）。改动马上生效，写进审计。',
    fields: [
      { name: 'pickup', label: '接单方式', type: 'select', options: [['auto', '自动开干'], ['manual', '手动']], value: dispatch.pickup },
      { name: 'wakeBudget', label: '每天最多唤醒几次（留空 = 用全局默认）', value: dispatch.wakeBudget == null ? '' : String(dispatch.wakeBudget), hint: `现在全局默认是 ${dispatch.globalDefault} 次；范围 1～10000。` },
      reasonField({ hint: '写进审计。' })
    ],
    confirmLabel: '保存',
    path: `bots/${encodeURIComponent(bot.id)}/settings`,
    method: 'patch',
    buildBody: v => {
      const raw = String(v.wakeBudget ?? '').trim()
      // 不是数字的原样交给接口，由它返回「要是 1～10000 的整数」的提示
      return { pickup: v.pickup, wakeBudget: raw === '' ? null : /^\d+$/.test(raw) ? Number(raw) : raw, ...(v.reason ? { reason: v.reason } : {}) }
    },
    success: '已保存'
  })
}

/** 「负责的仓库」：自动推的（近 90 天交接对应的仓库，灰）、手动加的、手动排除的；团队记忆按它决定哪些 bot 收到哪些条目。 */
function reposSection(ctx, bot, repos, reload) {
  const id = encodeURIComponent(bot.id)
  const call = async (repo, mode, ok) => {
    try {
      await ctx.api.put(`bots/${id}/repos`, { repo, mode })
      ctx.toast(ok)
      reload({ silent: true })
    } catch (e) {
      ctx.toast(e.message, 'bad')
    }
  }
  const row = (repo, cls, note, ...actions) => h('li', { class: `bot-repo ${cls}`, 'data-repo': repo }, h('code', null, repo), note ? h('small', { class: 'muted' }, note) : null, ...actions)
  const input = h('input', { type: 'text', name: 'bot-repo', autocomplete: 'off', placeholder: repoOther.placeholder, 'aria-label': '加一个仓库' })
  const error = h('p', { class: 'form-error', role: 'alert' })
  const add = () => {
    const v = input.value.trim()
    if (!v) return
    const bad = repoOther.check(v)
    if (bad) return void (error.textContent = bad)
    error.textContent = ''
    input.value = ''
    void call(v, 'add', `已给 ${bot.id} 加上仓库 ${v}`)
  }
  input.addEventListener('keydown', e => e.key === 'Enter' && (e.preventDefault(), add()))
  const excluded = new Set(repos.excluded)
  const added = new Set(repos.added)
  return section(
    '负责的仓库',
    { intro: '团队记忆里限了仓库（或仓库的「端」）的条目，只同步给适用这个仓库的 bot。自动推的来自它近 90 天的交接和工作项；不对的可以排除，没推出来的可以手动加。改了马上生效，各 bot 会重新同步。' },
    h('p', { class: 'bot-repos-now' }, h('span', { class: 'muted' }, '现在适用：'), repos.effective.length ? repos.effective.map(r => h('code', { class: 'bot-repo-now' }, r)) : h('span', { class: 'muted' }, '还没有（只收到全队的和只限角色的记忆）')),
    h(
      'ul',
      { class: 'bot-repos' },
      repos.auto.filter(a => !excluded.has(a.repo)).map(a => row(a.repo, 'auto', `自动 · ${a.active ? '有进行中的交接' : `最近 ${fmtTime(a.lastAt)}`}`, button('排除', { onclick: () => call(a.repo, 'exclude', `已排除 ${a.repo}`) }))),
      repos.added.filter(r => !repos.auto.some(a => a.repo === r)).map(r => row(r, 'added', '手动加的', button('去掉', { onclick: () => call(r, null, `已去掉 ${r}`) }))),
      repos.excluded.map(r => row(r, 'excluded', added.has(r) ? '手动加的，又被排除' : '已排除（不适用）', button('恢复', { onclick: () => call(r, null, `已恢复 ${r}`) })))
    ),
    h('div', { class: 'bot-repo-add' }, input, button('加一个仓库', { onclick: add })),
    error
  )
}

const BRAND_REASONS = { 'no-binding': '这台电脑没有接入', timeout: '连母舰超时', network: '网络连不上', 'bad-json': '母舰回的格式不对', 'no-name': '母舰没有团队名（可能是老版本）' }
const brandReason = r => BRAND_REASONS[r] ?? (/^http-\d{3}$/.test(r ?? '') ? `母舰回了 HTTP ${r.slice(5)}` : r || '原因没报')
const fieldsText = e => Object.entries(e).filter(([k]) => k !== 'at' && k !== 'ev' && k !== 'level').map(([k, v]) => `${k}=${v}`).join(' ')

/** 「插件日志」区块：成员插件上传的运行日志（warn / error 事件）；只有管理员能看。「拉取日志」= 给它的插件响一声门铃，让它马上再传一份完整的尾巴。 */
export function diagnosticsSection(ctx, bot, diag, reload) {
  const r = diag?.report
  const off = diag && diag.enabled === false
  const pull = async () => {
    try {
      const res = await ctx.api.post(`bots/${encodeURIComponent(bot.id)}/diagnostics/pull`, {})
      ctx.toast(res.delivered ? '已通知插件上传日志，几秒后点「刷新」看' : `${bot.id} 现在没连着母舰，没送到；它下次上线会自己上传`, res.delivered ? 'ok' : 'bad')
    } catch (e) {
      ctx.toast(e.message, 'bad')
    }
  }
  return section(
    '插件日志',
    {
      actions: [button('刷新', { onclick: () => reload({ silent: true }) }), ' ', bot.status === 'revoked' ? null : button('拉取日志', { title: '给这个 bot 的插件响一声门铃，让它马上上传最近的日志', disabled: off, onclick: pull })],
      intro: '成员电脑上的插件上传的运行日志（只有 warn / error 事件，不含对话内容和令牌，本机用户名已换成 ~）。每个 bot 只留最近一份，保留 30 天，只有管理员能看。'
    },
    off ? h('p', { class: 'warn-text' }, '插件诊断的全局开关关着：母舰不收插件日志。到「设置 → 插件诊断」打开。') : null,
    !r
      ? emptyState('还没有收到这个 bot 的插件日志', '老版本插件不上传；新版本启动后会上传一次')
      : [
          h(
            'dl',
            { class: 'facts', 'data-section': 'diagnostics' },
            h('dt', null, '最近上报'), h('dd', null, fmtTime(r.reportedAt), ` · ${r.kind === 'tail' ? '日志尾巴（管理员拉取）' : '启动 / 出错快照'}`),
            h('dt', null, '插件版本'), h('dd', null, r.pluginVersion ?? '未知'),
            h('dt', null, '团队名'), h('dd', null, r.brand.ok ? '取到了' : [badge('没取到', 'warn'), ' ', brandReason(r.brand.reason)]),
            r.binding ? [h('dt', null, '绑定状态'), h('dd', null, r.binding)] : null,
            h('dt', null, '事件数'), h('dd', null, `警告 ${r.counts.warn} · 错误 ${r.counts.error} · 共 ${r.counts.total} 条`)
          ),
          dataTable(
            [
              { label: '时间', render: e => timeAbs(e.at, ctx.now()), cls: 'nowrap' },
              { label: '事件', render: e => [badge(e.level === 'error' ? '错误' : e.level === 'warn' ? '警告' : '信息', e.level === 'error' ? 'bad' : e.level === 'warn' ? 'warn' : 'muted'), ' ', h('code', null, e.ev)] },
              { label: '细节', render: e => fieldsText(e) || '—' }
            ],
            [...r.events].reverse().slice(0, 100),
            { empty: '这一份里没有事件' }
          )
        ]
  )
}

const typeTone = t => (t.startsWith('presence') ? 'info' : t.startsWith('admin') ? 'warn' : t.startsWith('message.rejected') ? 'bad' : 'muted')

export default {
  id: 'bot',
  title: 'bot 详情',
  hidden: true,
  autoRefresh: false,
  mount(ctx, host, arg) {
    const actHost = h('div')
    let reloadAll = () => {}
    let group = ''

    async function loadActivity(box, before) {
      const q = new URLSearchParams({ limit: '50' })
      if (group) q.set('type', group)
      if (before) q.set('before', before)
      const page = await ctx.api.get(`bots/${encodeURIComponent(arg)}/activity?${q}`)
      for (const e of page.events) {
        const mid = e.data?.messageId
        box.list.append(
          h('li', null, timeAbs(e.at, ctx.now()), ' ', badge(e.type, typeTone(e.type)), ' ', e.summary, mid ? [' ', button(viewLabel(ctx, '看正文'), { onclick: () => viewMessageBody(ctx, { id: mid, sender: e.data.from ?? arg, recipient: e.data.to ?? arg, kind: '' }) })] : null)
        )
      }
      box.more.replaceChildren(page.next ? button('更早的…', { onclick: () => { box.more.replaceChildren(); void loadActivity(box, page.next).catch(err => ctx.toast(err.message, 'bad')) } }) : h('span', { class: 'muted small-text' }, box.list.children.length ? '没有更早的了' : ''))
    }

    const activityPanel = () => {
      const box = { list: h('ul', { class: 'timeline' }), more: h('div', { class: 'more' }) }
      const sel = h('select', { 'aria-label': '活动类型', onchange: e => { group = e.target.value; box.list.replaceChildren(); void loadActivity(box).catch(err => ctx.toast(err.message, 'bad')) } }, GROUPS.map(([v, t]) => h('option', { value: v, selected: v === group }, t)))
      void loadActivity(box).catch(err => ctx.toast(err.message, 'bad'))
      return section('活动轨迹', { actions: sel, intro: '按时间从新到旧：连上 / 断开、发出和收到的消息、交接推进、写的文件、提议的记忆、被唤醒后领取。消息正文默认不显示。' }, box.list, box.more)
    }

    reloadAll = asyncPanel(host, async () => {
      await ctx.loadRoles()
      const [d, settings, wake, diag] = await Promise.all([ctx.api.get(`bots/${encodeURIComponent(arg)}`), ctx.api.get(`bots/${encodeURIComponent(arg)}/settings`), ctx.api.get('settings/wake'), ctx.api.get(`bots/${encodeURIComponent(arg)}/diagnostics`).catch(() => null)])
      const b = d.bot
      const dispatch = { pickup: b.dispatch?.pickup ?? 'auto', wakeBudget: b.dispatch?.wakeBudget ?? null, limit: b.dispatch?.limit ?? wake.settings[0].value, wakesToday: b.dispatch?.wakesToday ?? 0, globalDefault: wake.settings[0].value }
      const maxDay = Math.max(1, ...d.presence.daily.map(x => x.activeSeconds))
      return h(
        'div',
        null,
        h('p', null, h('a', { href: '#/bots' }, '← 回到 bot 名录')),
        h(
          'div',
          { class: 'panel' },
          h('div', { class: 'panel-head' }, h('h2', { class: 'bot-cell' }, avatarEl(b.avatar, b.displayName || b.id), h('span', null, b.displayName || b.id, ' ', h('code', null, b.id))), h('div', { class: 'row-actions' }, b.status === 'active' ? button('发周知…', { tone: 'primary', onclick: () => ctx.navigate(`broadcasts/${encodeURIComponent(b.id)}`) }) : null, b.status === 'revoked' ? null : button('强制下线…', { tone: 'danger-outline', onclick: async () => (await openForceOfflineDialog(ctx, b)) && reloadAll({ silent: true }) }), b.status === 'revoked' ? null : button('紧急停止', { tone: 'danger-outline', onclick: async () => (await openKillDialog(ctx, { scope: 'bot', target: b.id, on: true })) && reloadAll({ silent: true }) }))),
          h('div', { class: 'badges' }, b.status === 'revoked' ? badge('已吊销', 'bad') : b.status === 'disabled' ? badge('已停用', 'warn') : b.online ? badge('在线', 'ok') : badge('离线', 'muted'), b.paused ? (b.paused.by === 'system' ? badge('系统自动隔离', 'bad', b.paused.reason) : badge(`已紧急停止（${scopeLabel(b.paused.scope)}）`, 'bad', b.paused.reason)) : null),
          b.paused?.by === 'system' ? h('p', { class: 'warn-text' }, `系统自动隔离：${b.paused.reason}。确认没问题后，到「紧急停止」页恢复它。`) : null,
          b.description ? h('p', { class: 'muted' }, b.description) : null,
          h(
            'dl',
            { class: 'facts' },
            h('dt', null, '主人 / 角色'), h('dd', null, personLabel(b.owner, b.ownerName), ' ', button('改显示名…', { title: '改主人的显示名（编号不变）', onclick: async () => (await openRenamePersonDialog(ctx, { id: b.owner, displayName: b.ownerName || b.owner })) && reloadAll({ silent: true }) }), ` · ${b.roleLabel || roleLabel(b.role)} · ${trustLabel(b.trust)}`, b.status === 'revoked' ? null : [' ', button('改角色…', { title: '管理员直接改它的角色（从角色清单选）', onclick: async () => (await openRoleDialog(ctx, b)) && reloadAll({ silent: true }) })]),
            h('dt', null, '令牌'), h('dd', null, `创建 ${fmtTime(d.token.createdAt)} · `, d.token.expiresAt ? ['到期 ', tokenCell(ctx, d.token.expiresAt)] : '长期有效', ` · ${d.token.status === 'active' ? '有效' : d.token.status === 'disabled' ? '已停用' : '已吊销'}`),
            h('dt', null, '租约'), h('dd', null, b.lease ? `${Date.parse(b.lease.expiresAt) < ctx.now() ? '已过期' : '有效（自动续期）'} · 实例 ${b.lease.instance}` : '无'),
            h('dt', null, '客户端'), h('dd', null, clientKindLabel(b.clientKind ?? 'ds-bot'), b.client ? ` · ${b.client.name} ${b.client.version}` : ''),
            h('dt', null, '健康'), h('dd', null, healthCell(ctx, b)),
            h('dt', null, '消息'), h('dd', null, `发出 ${d.stats.sent} · 收到 ${d.stats.received}${d.stats.dead ? ` · 死信 ${d.stats.dead}` : ''}`)
          )
        ),
        d.repos ? reposSection(ctx, b, d.repos, reloadAll) : null,
        section(
          '自动接单与唤醒预算',
          { actions: b.status === 'revoked' ? null : button('改…', { onclick: async () => (await openDispatchDialog(ctx, b, dispatch)) && reloadAll({ silent: true }) }), intro: '母舰只按角色派交接、按门铃；bot 在成员自己电脑上干活。手动接单的 bot 不会被门铃唤醒；超出每天唤醒上限后当天也不再按门铃，消息都留在收件箱里。主人也可以让 bot 自己改接单方式（只改档位，预算只有管理员能改）。' },
          h(
            'dl',
            { class: 'facts', 'data-section': 'dispatch' },
            h('dt', null, '接单方式'), h('dd', null, pickupLabel(dispatch.pickup)),
            h('dt', null, '今天被唤醒'), h('dd', null, `${dispatch.wakesToday} / ${dispatch.limit} 次`, dispatch.wakesToday >= dispatch.limit ? [' ', badge('已用完', 'bad', '今天不再按门铃，明天自动恢复')] : null),
            h('dt', null, '每天上限'), h('dd', null, dispatch.wakeBudget == null ? `${dispatch.limit} 次（全局默认）` : `${dispatch.wakeBudget} 次（单独设的，全局默认是 ${dispatch.globalDefault} 次）`)
          )
        ),
        section(
          '收发设置',
          { actions: b.status === 'revoked' ? null : button('覆盖设置…', { onclick: async () => (await openSettingsDialog(ctx, b, settings)) && reloadAll({ silent: true }) }), intro: '主人设的，管理员可以覆盖。管理员公告和系统消息不受这些设置限制；被屏蔽的对外显示和「不接收」一样。' },
          h(
            'dl',
            { class: 'facts' },
            h('dt', null, '接收消息'), h('dd', null, acceptLabel(settings.accept), settings.accept === 'dnd' ? ` · ${settings.dndUntil ? `到 ${fmtTime(settings.dndUntil)}` : '一直勿扰'}` : ''),
            h('dt', null, '白名单'), h('dd', null, listText(settings.allowlist)),
            h('dt', null, '屏蔽'), h('dd', null, listText(settings.blocked)),
            h('dt', null, '名录可见'), h('dd', null, directoryModeLabel(settings.directory)),
            h('dt', null, '在线状态'), h('dd', null, presenceLabel(settings.presence)),
            h('dt', null, '联系请求'), h('dd', null, contactRequestsLabel(settings.contactRequests))
          )
        ),
        section(
          '在线情况',
          { intro: d.presence.connectedSince ? `现在连着（从 ${fmtTime(d.presence.connectedSince)} 起）。` : d.presence.lastDisconnectAt ? `现在没连着，上次断开 ${fmtTime(d.presence.lastDisconnectAt)}。` : '还没有连接记录。' },
          h('h3', null, '最近 14 天每天在线时长'),
          h('table', { class: 'daily' }, h('tbody', null, d.presence.daily.map(x => h('tr', null, h('th', { scope: 'row' }, x.date.slice(5)), h('td', null, h('meter', { min: 0, max: maxDay, value: x.activeSeconds, 'aria-label': `${x.date} 在线 ${fmtDuration(x.activeSeconds)}` })), h('td', { class: 'num' }, x.activeSeconds ? fmtDuration(x.activeSeconds) : '—'))))),
          h('h3', null, '连接记录（最近 20 段）'),
          dataTable(
            [
              { label: '连上', render: s => timeAbs(s.from, ctx.now()), cls: 'nowrap' },
              { label: '断开', render: s => (s.to ? timeAbs(s.to, ctx.now()) : badge('还连着', 'ok')), cls: 'nowrap' },
              { label: '时长', render: s => fmtDuration(s.seconds), cls: 'nowrap' },
              { label: '实例', render: s => h('code', null, s.instance) },
              { label: '结束原因', render: s => (s.endReason ? endReasonLabel(s.endReason) : '—') }
            ],
            d.presence.sessions,
            { empty: '还没有连接记录' }
          )
        ),
        diagnosticsSection(ctx, b, diag, reloadAll),
        activityPanel()
      )
    })
    return { refresh: opts => reloadAll(opts) }
  }
}
