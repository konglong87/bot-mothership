import { reasonBody, reasonField, runAction } from '../actions.js'
import { clear, h, timeEl } from '../dom.js'
import { TRUSTS, authorLabel, clientKindLabel, deviceStatusLabel, opLabel, personLabel, proposalStatusLabel, roleLabel, roleOptions, roleRequestStatusLabel, setOwnerName, trustLabel } from '../labels.js'
import { asyncPanel, badge, button, section } from '../ui.js'
import { loadScopeOptions, scopeChips, scopeEditor } from '../scope.js'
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
    // 每块待批准的条数（null = 还没加载）；汇总栏和折叠状态都看它
    const counts = { dev: null, role: null, prop: null }
    const sections = {}
    const summary = h('div', { class: 'pending-summary', role: 'status' })
    const SECTION_NAMES = { dev: '加入申请', role: '改角色申请', prop: '团队记忆提议' }
    const drawSummary = () => {
      const known = Object.values(counts).every(n => n !== null)
      const total = known ? Object.values(counts).reduce((a, b) => a + b, 0) : 0
      summary.classList.toggle('has', total > 0)
      clear(summary)
      if (!known) return summary.append(h('span', { class: 'muted' }, '加载中…'))
      if (total === 0) return summary.append(h('span', { class: 'pending-ok' }, '✓'), h('span', { class: 'total' }, '没有待批准的事'))
      summary.append(h('span', { class: 'total' }, `${total} 项待批准`), ...Object.keys(SECTION_NAMES).map(k => h('button', { type: 'button', class: `count-chip${counts[k] ? ' warn' : ''}`, onclick: () => sections[k]?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }, `${SECTION_NAMES[k]} ${counts[k]}`)))
    }
    /** 一块加载完：记下待批准条数；「只看待批准」且没有 = 折叠成一行；有待批准的左边加一条色带。 */
    const settle = (key, items, status) => {
      counts[key] = items.filter(i => i.status === 'pending').length
      sections[key]?.classList.toggle('is-empty', status === 'pending' && items.length === 0)
      sections[key]?.classList.toggle('has-items', counts[key] > 0)
      drawSummary()
    }
    /** 「待批准 / 包括已处理的」选择；重画选择框，让「查看历史」能改它。 */
    const statusToggle = (get, set, reload) => {
      const box = h('div', { class: 'pending-toggle' })
      const draw = () => clear(box).append(statusSelect(get(), v => { set(v); draw(); reload() }))
      draw()
      return { box, showAll: () => { set('all'); draw(); reload() } }
    }
    const noneRow = showAll => h('p', { class: 'pending-none' }, '没有待批准', h('button', { type: 'button', class: 'link-btn', onclick: showAll }, '查看历史'))
    const devHost = h('div')
    const propHost = h('div')
    const roleHost = h('div')
    let reloadDevices = () => {}
    let reloadProposals = () => {}
    let reloadRoleRequests = () => {}

    const devToggle = statusToggle(() => devStatus, v => { devStatus = v }, () => reloadDevices())
    const roleToggle = statusToggle(() => roleStatus, v => { roleStatus = v }, () => reloadRoleRequests())
    const propToggle = statusToggle(() => propStatus, v => { propStatus = v }, () => reloadProposals())

    const refreshAll = () => {
      reloadDevices({ silent: true })
      reloadProposals({ silent: true })
      reloadRoleRequests({ silent: true })
    }

    // ---------- 设备码登录 ----------
    async function approveDevice(device, botsById) {
      await ctx.loadRoles()
      const apply = device.mode === 'apply'
      const sug = device.suggested
      // 加入申请的 localBotId 只是对方电脑上的编号，不拿它去找母舰里的 bot
      const existing = botsById.get(apply ? (device.wantBotId ?? '') : (device.wantBotId ?? device.localBotId))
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
        title: apply ? `批准加入申请 ${device.userCode}` : `批准设备码登录 ${device.userCode}`,
        intro: existing ? `「${existing.id}」已经存在：批准 = 给它换发新令牌，旧令牌立即作废；主人、角色、信任等级必须和现有的一致。` : apply ? '批准后这个 bot 当场注册，申请人的插件几秒钟内就会自动收到令牌，不用他再做什么。下面都是按申请人的名字自动填好的，可以改。' : '批准后这个 bot 当场注册，设备拿到令牌后就能接入母舰。',
        fields: [
          { name: 'botId', label: 'bot id', value: sug?.botId ?? device.wantBotId ?? device.localBotId, required: true, hint: '小写字母、数字、短横线。由你决定，设备想要的 id 只是建议。' },
          { name: 'owner', label: '主人（编号）', value: existing?.owner ?? sug?.owner ?? '', required: true, hint: apply ? 'bot 的责任人。已按申请人的名字自动取好（英文名转小写，中文名给一个短编号）；编号是唯一标识，建好以后不会变。如果这位同事已经有编号（换电脑），改成他原来的编号。' : 'bot 的责任人，必须填；编号是唯一标识，建好以后不会变。' },
          { name: 'ownerName', label: '主人显示名（可不填）', value: existing ? (peopleNames.get(existing.owner) ?? '') : (sug?.ownerName ?? ''), maxLength: 32, hint: '给人看的名字，1～32 个字，后台各处显示「显示名（编号）」。这个人已经存在时会预填现有的显示名；留空 = 不改（新的人就和编号一样）。' },
          { name: 'role', label: '角色', type: 'select', options: roles, value: existing?.role ?? sug?.role ?? device.role ?? (device.defaultRole && roles.some(([k]) => k === device.defaultRole) ? device.defaultRole : null) ?? roles.find(([k]) => k === DEFAULT_ROLE)?.[0] ?? roles[0]?.[0], hint: device.role ? `成员申请的是「${roleLabel(device.role)}」；你可以改。` : apply ? '申请里没选角色，先填了默认角色；你可以改。' : '成员没有选角色，由你定。' },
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

    /** 加入申请一键批准：按建议的编号、显示名、角色直接批准（卡片上写明会建什么）；不满意点「改一改再批准…」。 */
    async function quickApprove(device) {
      const s = device.suggested
      const role = s.role ?? device.defaultRole
      try {
        const r = await ctx.api.post(`devices/${encodeURIComponent(device.userCode)}/approve`, { botId: s.botId, owner: s.owner, ownerName: s.ownerName, role, trust: 'local' })
        ctx.toast(`已批准，${r.botId} 已注册，对方的插件几秒钟内会自动接入`)
        ctx.refreshOverview()
        return true
      } catch (err) {
        ctx.toast(err?.message ?? String(err), 'bad')
        return false
      }
    }

    function denyDevice(device) {
      const apply = device.mode === 'apply'
      return runAction(ctx, { title: apply ? `拒绝加入申请 ${device.userCode}` : `拒绝设备码登录 ${device.userCode}`, intro: apply ? '拒绝后申请人的插件会提示「被拒绝」，并显示你写的理由（可不填）。他可以重新申请。' : '拒绝后设备会收到「被拒绝」，要登录得重新发起。', fields: [reasonField()], confirmLabel: '拒绝', danger: true, path: `devices/${encodeURIComponent(device.userCode)}/deny`, buildBody: reasonBody, success: '已拒绝' })
    }

    /** 加入申请卡片：申请人、电脑、bot 名字、想要的角色、来源（直接申请 / 哪个群邀请）、时间；批准后会建什么写在卡片上。 */
    function applyCard(device, botsById) {
      const isPending = device.status === 'pending'
      const s = device.suggested
      const role = s ? (s.role ?? device.defaultRole) : null
      return h(
        'article',
        { class: 'card item apply-card' },
        h('div', { class: 'item-head' }, avatarEl(device.avatar, device.displayName), h('strong', { class: 'applicant' }, device.applicantName), badge(device.inviteId ? '群邀请' : '申请加入', 'info'), h('span', { class: 'user-code' }, device.userCode), badge(deviceStatusLabel(device.status), statusTone(device.status)), h('span', { class: 'muted' }, '申请于 ', timeEl(device.createdAt, ctx.now()), isPending ? [' · 过期 ', timeEl(device.expiresAt, ctx.now())] : '')),
        h(
          'dl',
          { class: 'facts' },
          h('dt', null, '申请人'),
          h('dd', null, device.applicantName),
          h('dt', null, '电脑'),
          h('dd', null, device.machine ?? h('span', { class: 'muted' }, '没填')),
          h('dt', null, 'bot 名字'),
          h('dd', null, device.displayName),
          device.description ? [h('dt', null, '说明'), h('dd', null, device.description)] : null,
          h('dt', null, '想要的角色'),
          h('dd', null, device.role ? roleLabel(device.role) : h('span', { class: 'muted' }, '没选（先按默认角色）')),
          h('dt', null, '来自'),
          h('dd', null, device.inviteId ? ['群邀请 ', h('code', null, device.inviteId), device.inviteNote ? `（${device.inviteNote}）` : ''] : '直接申请（没有邀请）'),
          h('dt', null, '来源'),
          h('dd', null, `${device.clientKind && device.clientKind !== 'ds-bot' ? `${clientKindLabel(device.clientKind)} · ` : ''}${device.clientName ?? '?'} ${device.clientVersion ?? ''} · ${device.remote ?? '?'}`),
          device.status === 'denied' && device.denyReason ? [h('dt', null, '拒绝理由'), h('dd', null, device.denyReason)] : null,
          device.decidedBy ? [h('dt', null, '处理'), h('dd', null, `${device.decidedBy} · `, timeEl(device.decidedAt, ctx.now()), device.botId ? ` · bot ${device.botId}` : '')] : null
        ),
        isPending && s
          ? h('p', { class: 'apply-plan' }, '批准后会建：', h('strong', null, personLabel(s.owner, s.ownerName)), ' 的 bot ', h('code', null, s.botId), `，角色「${roleLabel(role)}」。`, s.sameNameOwners.length ? h('span', { class: 'warn-text' }, ` 已经有同名的人（编号 ${s.sameNameOwners.join('、')}）；如果是同一位同事换电脑，请点「改一改再批准…」，把主人编号改成他原来的。`) : null)
          : null,
        isPending ? h('p', { class: 'muted apply-tip' }, '看一眼申请人和电脑是不是你认识的人：认识就批准，不认识就拒绝。') : null,
        isPending
          ? h(
              'div',
              { class: 'row-actions' },
              button('批准', { tone: 'primary', onclick: async () => (await quickApprove(device)) && refreshAll() }),
              button('改一改再批准…', { onclick: async () => (await approveDevice(device, botsById)) && refreshAll() }),
              button('拒绝…', { onclick: async () => (await denyDevice(device)) && refreshAll() })
            )
          : null
      )
    }

    function deviceCard(device, botsById) {
      if (device.mode === 'apply' && device.applicantName) return applyCard(device, botsById)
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
          h('dd', null, `${device.clientKind && device.clientKind !== 'ds-bot' ? `${clientKindLabel(device.clientKind)} · ` : ''}${device.clientName ?? '?'} ${device.clientVersion ?? ''} · ${device.remote ?? '?'}`),
          device.decidedBy ? [h('dt', null, '处理'), h('dd', null, `${device.decidedBy} · `, timeEl(device.decidedAt, ctx.now()), device.botId ? ` · bot ${device.botId}` : '')] : null
        ),
        isPending
          ? h('div', { class: 'row-actions' }, button('批准…', { tone: 'primary', onclick: async () => (await approveDevice(device, botsById)) && refreshAll() }), button('拒绝…', { onclick: async () => (await denyDevice(device)) && refreshAll() }))
          : null
      )
    }

    const devicesPanel = asyncPanel(devHost, async () => {
      const [{ devices }, { bots }] = await Promise.all([ctx.api.get(`devices?status=${devStatus}`), ctx.api.get('bots')])
      const botsById = new Map(bots.map(b => [b.id, b]))
      settle('dev', devices, devStatus)
      return devices.length ? h('div', { class: 'items' }, devices.map(d => deviceCard(d, botsById))) : devStatus === 'pending' ? noneRow(devToggle.showAll) : h('p', { class: 'empty' }, '没有加入申请和设备码登录的记录')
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

    /** 提议的适用范围一行：bot 没写范围时母舰按它当时做的仓库默认（没有仓库上下文 = 全队）。 */
    const scopeLine = p => (p.op === 'remove' || p.status === 'rejected' ? null : h('p', { class: 'scope-line' }, h('span', { class: 'muted' }, '适用范围 '), scopeChips(p.scope)))

    function proposalCard(p) {
      const isPending = p.status === 'pending'
      const summary = h('div', null, h('p', null, badge(opLabel(p.op), p.op === 'remove' ? 'bad' : 'info'), ' ', h('strong', null, p.topic || '（无主题）'), p.key ? h('span', { class: 'muted' }, ` · ${p.key}`) : null), proposalBody(p))
      return h(
        'article',
        { class: 'card item' },
        h('div', { class: 'item-head' }, h('code', null, p.id), badge(proposalStatusLabel(p.status), statusTone(p.status)), h('span', { class: 'muted' }, `提议人 ${authorLabel(p.by)}${p.via && p.via !== p.by.replace(/^\w+:/, '') ? `（经 ${p.via}）` : ''} · `), timeEl(p.createdAt, ctx.now())),
        summary,
        scopeLine(p),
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
                  // 能改的只有「适用范围」：删除没有范围；其余的批准前可以改范围（不改就用提议里的）
                  const editor = p.op === 'remove' ? null : scopeEditor({ value: p.scope ?? null, options: await loadScopeOptions(ctx) })
                  const content = h('div', { class: 'dialog-summary' }, summary.cloneNode(true), editor ? h('h3', { class: 'scope-title' }, '适用范围（可以改了再批准）') : null, editor?.el ?? null)
                  const done = await runAction(ctx, { title: `批准团队记忆提议 ${p.id}`, intro: editor ? '批准后进入团队记忆，只有适用范围里的 bot 会同步到这一条。' : '批准后这一条从团队记忆里删掉，已经同步到它的 bot 会撤掉。', content, fields: [reasonField({ label: '备注' })], confirmLabel: '批准', path: `memory/proposals/${encodeURIComponent(p.id)}/approve`, buildBody: v => ({ ...(editor ? { scope: editor.value() } : {}), ...(v.reason ? { note: v.reason } : {}) }), success: '已批准，记忆已生效' })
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
      settle('prop', proposals, propStatus)
      return proposals.length ? h('div', { class: 'items' }, proposals.map(proposalCard)) : propStatus === 'pending' ? noneRow(propToggle.showAll) : h('p', { class: 'empty' }, '没有团队记忆提议记录')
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
      settle('role', requests, roleStatus)
      return requests.length ? h('div', { class: 'items' }, requests.map(roleRequestCard)) : roleStatus === 'pending' ? noneRow(roleToggle.showAll) : h('p', { class: 'empty' }, '没有改角色申请记录')
    })

    sections.dev = section('加入申请', { actions: devToggle.box, intro: '同事在自己的 DS Bot 里申请加入（含群邀请链接和老的设备码登录）。' }, devHost)
    sections.role = section('改角色申请', { actions: roleToggle.box, intro: '成员想换角色；角色影响「按角色交接给谁」，所以要你批准。' }, roleHost)
    sections.prop = section('团队记忆提议', { actions: propToggle.box, intro: 'bot 想写进团队记忆的内容，批准后所有成员的 bot 都会同步。' }, propHost)
    for (const el of Object.values(sections)) el.classList.add('pending-section')
    drawSummary()
    host.append(summary, sections.dev, sections.role, sections.prop)
    return { refresh: opts => { reloadDevices(opts); reloadProposals(opts); reloadRoleRequests(opts) } }
  }
}
