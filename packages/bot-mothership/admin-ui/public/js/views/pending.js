import { reasonBody, reasonField, runAction } from '../actions.js'
import { h, timeEl } from '../dom.js'
import { ROLES, TRUSTS, authorLabel, deviceStatusLabel, opLabel, proposalStatusLabel, roleLabel, trustLabel } from '../labels.js'
import { asyncPanel, badge, button, emptyState, section } from '../ui.js'

const statusTone = s => ({ pending: 'warn', approved: 'ok', applied: 'ok', denied: 'bad', rejected: 'bad', expired: 'muted' })[s] ?? 'muted'

const statusSelect = (value, onChange) =>
  h('select', { 'aria-label': '显示哪些', onchange: e => onChange(e.target.value) }, [['pending', '只看待批准'], ['all', '包括已处理的']].map(([v, t]) => h('option', { value: v, selected: v === value }, t)))

export default {
  id: 'pending',
  title: '待批准',
  badge: 'pending',
  autoRefresh: true,
  mount(ctx, host) {
    let devStatus = 'pending'
    let propStatus = 'pending'
    const devHost = h('div')
    const propHost = h('div')
    let reloadDevices = () => {}
    let reloadProposals = () => {}

    const refreshAll = () => {
      reloadDevices({ silent: true })
      reloadProposals({ silent: true })
    }

    // ---------- 设备码登录 ----------
    function approveDevice(device, botsById) {
      const existing = botsById.get(device.wantBotId ?? device.localBotId)
      return runAction(ctx, {
        title: `批准设备码登录 ${device.userCode}`,
        intro: existing ? `「${existing.id}」已经存在：批准 = 给它换发新令牌，旧令牌立即作废；主人、角色、信任等级必须和现有的一致。` : '批准后这个 bot 当场注册，设备拿到令牌后就能接入母体。',
        fields: [
          { name: 'botId', label: 'bot id', value: device.wantBotId ?? device.localBotId, required: true, hint: '小写字母、数字、短横线。由你决定，设备想要的 id 只是建议。' },
          { name: 'owner', label: '主人', value: existing?.owner ?? '', required: true, hint: 'bot 的责任人，必须填。' },
          { name: 'role', label: '角色', type: 'select', options: ROLES.map(r => [r, roleLabel(r)]), value: existing?.role ?? 'dev' },
          { name: 'trust', label: '信任等级', type: 'select', options: TRUSTS.map(t => [t, trustLabel(t)]), value: existing?.trust ?? 'local', hint: '评审（review）角色只能选「托管」。外部接入方选「外部」。' }
        ],
        confirmLabel: existing ? '批准并换发令牌' : '批准',
        path: `devices/${encodeURIComponent(device.userCode)}/approve`,
        buildBody: v => ({ botId: v.botId, owner: v.owner, role: v.role, trust: v.trust }),
        success: r => (r.replaced ? `已批准，${r.botId} 的令牌已换发，旧令牌作废` : `已批准，${r.botId} 已注册`)
      })
    }

    function deviceCard(device, botsById) {
      const isPending = device.status === 'pending'
      return h(
        'article',
        { class: 'card item' },
        h('div', { class: 'item-head' }, h('span', { class: 'user-code' }, device.userCode), badge(deviceStatusLabel(device.status), statusTone(device.status)), h('span', { class: 'muted' }, '发起 ', timeEl(device.createdAt, ctx.now()), isPending ? [' · 过期 ', timeEl(device.expiresAt, ctx.now())] : '')),
        h(
          'dl',
          { class: 'facts' },
          h('dt', null, '显示名'),
          h('dd', null, device.displayName),
          h('dt', null, '想要的 id'),
          h('dd', null, device.wantBotId ?? device.localBotId, ' ', device.wantBotExists ? badge('已存在：批准 = 换发令牌', 'warn') : null),
          device.description ? [h('dt', null, '说明'), h('dd', null, device.description)] : null,
          h('dt', null, '来源'),
          h('dd', null, `${device.clientName ?? '?'} ${device.clientVersion ?? ''} · ${device.remote ?? '?'}`),
          device.decidedBy ? [h('dt', null, '处理'), h('dd', null, `${device.decidedBy} · `, timeEl(device.decidedAt, ctx.now()), device.botId ? ` · bot ${device.botId}` : '')] : null
        ),
        isPending
          ? h('div', { class: 'row-actions' }, button('批准…', { tone: 'primary', onclick: async () => (await approveDevice(device, botsById)) && refreshAll() }), button('拒绝…', {
              onclick: async () => {
                const done = await runAction(ctx, { title: `拒绝设备码登录 ${device.userCode}`, intro: '拒绝后设备会收到「被拒绝」，要登录得重新发起。', fields: [reasonField()], confirmLabel: '拒绝', danger: true, path: `devices/${encodeURIComponent(device.userCode)}/deny`, buildBody: reasonBody, success: '已拒绝' })
                if (done) refreshAll()
              }
            }))
          : null
      )
    }

    const devicesPanel = asyncPanel(devHost, async () => {
      const [{ devices }, { bots }] = await Promise.all([ctx.api.get(`devices?status=${devStatus}`), ctx.api.get('bots')])
      const botsById = new Map(bots.map(b => [b.id, b]))
      return devices.length ? h('div', { class: 'items' }, devices.map(d => deviceCard(d, botsById))) : emptyState(devStatus === 'pending' ? '没有待批准的设备码登录' : '没有设备码登录记录', '成员在自己的 DS Bot 里装好母体插件并发起登录后，申请会出现在这里。')
    })
    reloadDevices = devicesPanel

    // ---------- 团队记忆提议 ----------
    const canApprove = () => ctx.admin.canApproveMemory
    const noApproverHint = '你不在团队记忆审批人名单里，不能批准或拒绝'

    function proposalBody(p) {
      if (p.op === 'add') return h('pre', { class: 'memory-text' }, p.text ?? '（正文已被规则拒绝，不保存）')
      if (p.op === 'remove') return h('div', null, h('p', { class: 'muted' }, '将删除这条：'), h('pre', { class: 'memory-text old' }, p.current?.text ?? '（条目已经不存在）'))
      return h('div', { class: 'diff' }, h('div', null, h('p', { class: 'muted' }, '改动前'), h('pre', { class: 'memory-text old' }, p.current?.text ?? '（条目已经不存在）')), h('div', null, h('p', { class: 'muted' }, '改动后'), h('pre', { class: 'memory-text new' }, p.text ?? '')))
    }

    function proposalCard(p) {
      const isPending = p.status === 'pending'
      const summary = h('div', null, h('p', null, badge(opLabel(p.op), p.op === 'remove' ? 'bad' : 'info'), ' ', h('strong', null, p.topic || '（无主题）'), p.key ? h('span', { class: 'muted' }, ` · ${p.key}`) : null), proposalBody(p))
      return h(
        'article',
        { class: 'card item' },
        h('div', { class: 'item-head' }, h('code', null, p.id), badge(proposalStatusLabel(p.status), statusTone(p.status)), h('span', { class: 'muted' }, `提议人 ${authorLabel(p.by)}${p.via && p.via !== p.by.replace(/^\w+:/, '') ? `（经 ${p.via}）` : ''} · `), timeEl(p.createdAt, ctx.now())),
        summary,
        p.decidedBy ? h('p', { class: 'muted' }, `处理：${p.decidedBy} · `, timeEl(p.decidedAt, ctx.now()), p.reason ? ` · 理由：${p.reason}` : '') : null,
        isPending
          ? h(
              'div',
              { class: 'row-actions' },
              button('批准…', {
                tone: 'primary',
                disabled: !canApprove(),
                title: canApprove() ? undefined : noApproverHint,
                onclick: async () => {
                  const done = await runAction(ctx, { title: `批准团队记忆提议 ${p.id}`, intro: '批准后进入团队记忆，所有成员的 bot 会同步到这一条。', content: h('div', { class: 'dialog-summary' }, summary.cloneNode(true)), fields: [reasonField({ label: '备注' })], confirmLabel: '批准', path: `memory/proposals/${encodeURIComponent(p.id)}/approve`, buildBody: v => (v.reason ? { note: v.reason } : {}), success: '已批准，记忆已生效' })
                  if (done) refreshAll()
                }
              }),
              button('拒绝…', {
                disabled: !canApprove(),
                title: canApprove() ? undefined : noApproverHint,
                onclick: async () => {
                  const done = await runAction(ctx, { title: `拒绝团队记忆提议 ${p.id}`, intro: '拒绝后这条不会进入团队记忆；提议的 bot 的插件会撤掉本机那条。', content: h('div', { class: 'dialog-summary' }, summary.cloneNode(true)), fields: [reasonField({ required: true })], confirmLabel: '拒绝', danger: true, path: `memory/proposals/${encodeURIComponent(p.id)}/reject`, buildBody: v => ({ reason: v.reason }), success: '已拒绝' })
                  if (done) refreshAll()
                }
              }),
              canApprove() ? null : h('span', { class: 'muted' }, noApproverHint)
            )
          : null
      )
    }

    const proposalsPanel = asyncPanel(propHost, async () => {
      const { proposals } = await ctx.api.get(`memory/proposals?status=${propStatus}`)
      return proposals.length ? h('div', { class: 'items' }, proposals.map(proposalCard)) : emptyState(propStatus === 'pending' ? '没有待批准的团队记忆提议' : '没有团队记忆提议记录', 'bot 想往团队记忆里写东西时，提议会出现在这里等你批准。')
    })
    reloadProposals = proposalsPanel

    host.append(
      section('设备码登录', { actions: statusSelect(devStatus, v => { devStatus = v; reloadDevices() }), intro: '成员的 DS Bot 插件第一次接入（或换电脑）时发起。核对短码和显示名是不是你认识的人，再批准。' }, devHost),
      section('团队记忆提议', { actions: statusSelect(propStatus, v => { propStatus = v; reloadProposals() }), intro: 'bot 想写进团队记忆的内容。批准后所有成员的 bot 都会同步到。' }, propHost)
    )
    return { refresh: opts => { reloadDevices(opts); reloadProposals(opts) } }
  }
}
