import { reasonBody, reasonField, runAction } from '../actions.js'
import { h, timeEl } from '../dom.js'
import { TRUSTS, authorLabel, deviceStatusLabel, opLabel, personLabel, proposalStatusLabel, roleLabel, roleOptions, roleRequestStatusLabel, setOwnerName, trustLabel } from '../labels.js'
import { asyncPanel, badge, button, emptyState, section } from '../ui.js'
import { avatarEl } from './shared.js'

const statusTone = s => ({ pending: 'warn', approved: 'ok', applied: 'ok', denied: 'bad', rejected: 'bad', expired: 'muted' })[s] ?? 'muted'
const DEFAULT_ROLE = 'frontend'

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
    let roleStatus = 'pending'
    const devHost = h('div')
    const propHost = h('div')
    const roleHost = h('div')
    let reloadDevices = () => {}
    let reloadProposals = () => {}
    let reloadRoleRequests = () => {}

    const refreshAll = () => {
      reloadDevices({ silent: true })
      reloadProposals({ silent: true })
      reloadRoleRequests({ silent: true })
    }

    // ---------- 设备码登录 ----------
    async function approveDevice(device, botsById) {
      await ctx.loadRoles()
      const existing = botsById.get(device.wantBotId ?? device.localBotId)
      const roles = roleOptions()
      if (existing && !roles.some(([k]) => k === existing.role)) roles.push([existing.role, roleLabel(existing.role)]) // 旧版写死的角色不在清单里，但已有的 bot 还在用
      // 已经存在的人（编号 → 显示名）：填的主人是他们时预填显示名；读不到就不预填
      const peopleNames = new Map()
      try {
        for (const p of (await ctx.api.get('people')).people) peopleNames.set(p.id, p.displayName)
      } catch {
        /* 读不到就不预填 */
      }
      const done = runAction(ctx, {
        title: `批准设备码登录 ${device.userCode}`,
        intro: existing ? `「${existing.id}」已经存在：批准 = 给它换发新令牌，旧令牌立即作废；主人、角色、信任等级必须和现有的一致。` : '批准后这个 bot 当场注册，设备拿到令牌后就能接入母体。',
        fields: [
          { name: 'botId', label: 'bot id', value: device.wantBotId ?? device.localBotId, required: true, hint: '小写字母、数字、短横线。由你决定，设备想要的 id 只是建议。' },
          { name: 'owner', label: '主人（编号）', value: existing?.owner ?? '', required: true, hint: 'bot 的责任人，必须填；编号是唯一标识，建好以后不会变。' },
          { name: 'ownerName', label: '主人显示名（可不填）', value: existing ? (peopleNames.get(existing.owner) ?? '') : '', maxLength: 32, hint: '给人看的名字，1～32 个字，后台各处显示「显示名（编号）」。这个人已经存在时会预填现有的显示名；留空 = 不改（新的人就和编号一样）。' },
          { name: 'role', label: '角色', type: 'select', options: roles, value: existing?.role ?? device.role ?? roles.find(([k]) => k === DEFAULT_ROLE)?.[0] ?? roles[0]?.[0], hint: device.role ? `成员申请的是「${roleLabel(device.role)}」；你可以改。` : '成员没有选角色，由你定。' },
          { name: 'trust', label: '信任等级', type: 'select', options: TRUSTS.map(t => [t, trustLabel(t)]), value: existing?.trust ?? 'local', hint: '审核（review）角色只能选「托管」。外部接入方选「外部」。' }
        ],
        confirmLabel: existing ? '批准并换发令牌' : '批准',
        path: `devices/${encodeURIComponent(device.userCode)}/approve`,
        buildBody: v => ({ botId: v.botId, owner: v.owner, ...(v.ownerName ? { ownerName: v.ownerName } : {}), role: v.role, trust: v.trust }),
        success: r => (r.replaced ? `已批准，${r.botId} 的令牌已换发，旧令牌作废` : `已批准，${r.botId} 已注册`)
      })
      // 填的主人编号是已经存在的人，就把他现有的显示名预填进「主人显示名」（你自己改过就不覆盖）
      const dlg = document.querySelector('.overlay .dialog')
      const ownerInput = dlg?.querySelector('input[name="owner"]')
      const nameInput = dlg?.querySelector('input[name="ownerName"]')
      if (ownerInput && nameInput) {
        let touched = false
        nameInput.addEventListener('input', () => { touched = true })
        ownerInput.addEventListener('input', () => {
          const known = peopleNames.get(ownerInput.value.trim())
          if (!touched && known !== undefined) {
            nameInput.value = known
            nameInput.dispatchEvent(new Event('input', { bubbles: true }))
            touched = false
          }
        })
      }
      return done
    }

    function deviceCard(device, botsById) {
      const isPending = device.status === 'pending'
      return h(
        'article',
        { class: 'card item' },
        h('div', { class: 'item-head' }, avatarEl(device.avatar, device.displayName), h('span', { class: 'user-code' }, device.userCode), badge(deviceStatusLabel(device.status), statusTone(device.status)), h('span', { class: 'muted' }, '发起 ', timeEl(device.createdAt, ctx.now()), isPending ? [' · 过期 ', timeEl(device.expiresAt, ctx.now())] : '')),
        h(
          'dl',
          { class: 'facts' },
          h('dt', null, '显示名'),
          h('dd', null, device.displayName),
          h('dt', null, '想要的 id'),
          h('dd', null, device.wantBotId ?? device.localBotId, ' ', device.wantBotExists ? badge('已存在：批准 = 换发令牌', 'warn') : null),
          device.description ? [h('dt', null, '说明'), h('dd', null, device.description)] : null,
          h('dt', null, '想要的角色'),
          h('dd', null, device.role ? roleLabel(device.role) : h('span', { class: 'muted' }, '没选（批准时由你定）')),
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

    // ---------- 改角色申请 ----------
    function roleRequestCard(r) {
      const isPending = r.status === 'pending'
      return h(
        'article',
        { class: 'card item' },
        h('div', { class: 'item-head' }, h('code', null, r.id), badge(roleRequestStatusLabel(r.status), statusTone(r.status)), h('span', { class: 'muted' }, `${r.displayName || r.botId} · 主人 ${personLabel(r.owner, r.ownerName)} · `), timeEl(r.createdAt, ctx.now())),
        h('p', null, h('strong', null, roleLabel(r.fromRole)), ' → ', h('strong', null, r.toRoleLabel), ' ', h('code', null, r.botId), r.trust && r.trust !== 'hosted' && r.toRole === 'review' ? badge('审核只能由托管 bot 担任', 'warn') : null),
        r.reason ? h('p', { class: 'muted' }, `理由：${r.reason}`) : null,
        r.decidedBy ? h('p', { class: 'muted' }, `处理：${r.decidedBy} · `, timeEl(r.decidedAt, ctx.now()), r.decisionReason ? ` · ${r.decisionReason}` : '') : null,
        isPending
          ? h(
              'div',
              { class: 'row-actions' },
              button('批准…', { tone: 'primary', onclick: async () => (await runAction(ctx, { title: `批准改角色 ${r.botId} → ${r.toRoleLabel}`, intro: '角色影响「按角色交接给谁」和名录分组，批准后立即生效，并通知它的主人。', fields: [reasonField({ label: '备注' })], confirmLabel: '批准', path: `role-requests/${encodeURIComponent(r.id)}/approve`, buildBody: v => (v.reason ? { note: v.reason } : {}), success: `已批准，${r.botId} 现在是「${r.toRoleLabel}」` })) && (await ctx.loadRoles(true), refreshAll()) }),
              button('拒绝…', { onclick: async () => (await runAction(ctx, { title: `拒绝改角色 ${r.botId} → ${r.toRoleLabel}`, intro: '拒绝后角色不变，会通知它的主人。', fields: [reasonField({ required: true })], confirmLabel: '拒绝', danger: true, path: `role-requests/${encodeURIComponent(r.id)}/reject`, buildBody: v => ({ reason: v.reason }), success: '已拒绝' })) && refreshAll() })
            )
          : null
      )
    }
    reloadRoleRequests = asyncPanel(roleHost, async () => {
      const { requests } = await ctx.api.get(`role-requests?status=${roleStatus}`)
      return requests.length ? h('div', { class: 'items' }, requests.map(roleRequestCard)) : emptyState(roleStatus === 'pending' ? '没有待批准的改角色申请' : '没有改角色申请记录', '成员想换角色（会影响按角色交接）时，申请会出现在这里。')
    })

    host.append(
      section('设备码登录', { actions: statusSelect(devStatus, v => { devStatus = v; reloadDevices() }), intro: '成员的 DS Bot 插件第一次接入（或换电脑）时发起。核对短码和显示名是不是你认识的人，再批准。' }, devHost),
      section('改角色申请', { actions: statusSelect(roleStatus, v => { roleStatus = v; reloadRoleRequests() }), intro: '成员想换角色。角色会影响「按角色交接给谁」，所以要你批准；昵称、头像、简介他们自己改，不用批准。' }, roleHost),
      section('团队记忆提议', { actions: statusSelect(propStatus, v => { propStatus = v; reloadProposals() }), intro: 'bot 想写进团队记忆的内容。批准后所有成员的 bot 都会同步到。' }, propHost)
    )
    return { refresh: opts => { reloadDevices(opts); reloadProposals(opts); reloadRoleRequests(opts) } }
  }
}
