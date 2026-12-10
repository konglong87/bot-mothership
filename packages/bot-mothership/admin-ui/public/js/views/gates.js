import { reasonBody, reasonField, runAction } from '../actions.js'
import { h, timeEl } from '../dom.js'
import { artifactTypeLabel, gateKindLabel, gateStateLabel } from '../labels.js'
import { asyncPanel, badge, button, dataTable, section } from '../ui.js'
import { gateContent } from './req-gate.js'

const TONE = { pending: 'warn', confirmed: 'ok', rejected: 'bad', superseded: 'muted' }
const short = sha => String(sha ?? '').slice(0, 8)

/** 关卡说明：这个关卡在等人拍板什么。 */
const introOf = g =>
  g.kind === 'requirement'
    ? `需求检查没有发现要处理的问题。确认后这份需求（${g.requirementRef}）变成已确认，交给设计 / 开发；只有指示人 ${g.instructor ?? ''} 本人能确认，不是他要写理由，也永远不会自动放行。需求改一个字，这个关卡就作废、要重新检查。`
    : g.kind === 'merge'
    ? `审核已通过。确认后母舰派「合并」交接，把 ${g.repo} 的 MR ${g.mr}（提交 ${short(g.sha)}）合并到 ${g.testBranch ?? '测试分支'}；驳回要写理由，驳回后交给负责人，不会自动退回开发。`
    : `已合并到 ${g.testBranch ?? '测试分支'}。确认后母舰派「部署」交接，把版本 ${short(g.mergedSha ?? g.sha)} 部署到测试环境 ${g.env ?? ''}（同一个环境一次只部署一个工作项，后面的排队）；驳回要写理由，驳回后交给负责人。`

/** 需求关卡：先读终稿、检查报告和和上一版的差异（弹窗里），再确认或驳回。 */
const viewRequirementGate = async (ctx, g) => {
  try {
    await ctx.infoDialog({ title: `${g.id} · 终稿与检查报告`, content: gateContent(await ctx.api.get(`gates/${encodeURIComponent(g.id)}`)) })
  } catch (e) {
    ctx.toast(e.message, 'bad')
  }
}

/** 确认关卡（理由可不填）。返回 Promise：做完 = 对象，取消 = null。 */
export const approveGate = (ctx, g) =>
  runAction(ctx, { title: `确认 ${g.id}`, intro: introOf(g), content: g.reqGate ? gateContent(g) : undefined, fields: [reasonField(g.kind === 'requirement' ? { hint: `如果你不是指示人 ${g.instructor ?? ''}，代他确认必须写理由：至少 5 个字，写清楚是怎么联系上他的（电话、会议、当面……）。` } : {})], confirmLabel: '确认，继续往下走', path: `gates/${encodeURIComponent(g.id)}/approve`, buildBody: reasonBody, success: r => (r.next?.result === 'queued' ? `${g.id} 已确认；测试环境被占用，部署排队` : `${g.id} 已确认，已派下一棒`) })

/** 驳回关卡：必须写理由。 */
export const rejectGate = (ctx, g) =>
  runAction(ctx, { title: `驳回 ${g.id}`, intro: `驳回后接力停下，这个工作项交给负责人处理，不会自动退回开发。理由会写进审计，也会发给负责人。`, fields: [reasonField({ required: true, label: '驳回理由' })], confirmLabel: '驳回，交给负责人', danger: true, path: `gates/${encodeURIComponent(g.id)}/reject`, buildBody: v => ({ reason: v.reason }), success: `${g.id} 已驳回，已交给负责人` })

/** 看板卡片上的「确认关卡…」：先读关卡再走确认弹窗。 */
export async function openGateFromCard(ctx, id, onDone) {
  let g
  try {
    g = await ctx.api.get(`gates/${encodeURIComponent(id)}`)
  } catch (e) {
    ctx.toast(e.message, 'bad')
    return
  }
  if (g.state !== 'pending') {
    ctx.toast(`${id} 已经是「${gateStateLabel(g.state)}」，不用再处理`)
    onDone?.()
    return
  }
  if (await approveGate(ctx, g)) onDone?.()
}

export default {
  id: 'gates',
  title: '待处理关卡',
  badge: 'gates',
  autoRefresh: true,
  mount(ctx, host) {
    const pendingHost = h('div')
    const recentHost = h('div')
    let reloadPending = () => {}
    let reloadRecent = () => {}
    const refreshAll = () => {
      reloadPending({ silent: true })
      reloadRecent({ silent: true })
    }

    const common = [
      { label: '关卡', render: g => h('div', null, h('code', null, g.id), h('div', { class: 'muted' }, gateKindLabel(g.kind), g.auto ? '（自动放行）' : '')) },
      { label: '工作项', render: g => h('a', { href: '#/board' }, g.workItem) },
      { label: '仓库 · MR', render: g => (g.kind === 'requirement' ? h('div', null, h('code', null, g.requirementRef ?? ''), h('div', { class: 'muted' }, `内容 ${short(g.sha)}${g.repo ? ` · ${g.repo}` : ''}`)) : h('div', null, g.repo, h('div', { class: 'muted' }, `MR ${g.mr} · 提交 ${short(g.sha)}`))) },
      { label: '依据', render: g => g.kind === 'requirement' ? h('div', null, `指示人 ${g.instructor ?? '—'}`, g.checkId ? h('div', { class: 'muted' }, `检查 ${g.checkId}`) : null) : [g.reviewRef ? h('div', null, `${artifactTypeLabel('review')} `, h('code', null, g.reviewRef)) : null, g.mergeRef ? h('div', null, `${artifactTypeLabel('merge')} `, h('code', null, g.mergeRef)) : null] }
    ]

    reloadPending = asyncPanel(pendingHost, async () => {
      const { gates } = await ctx.api.get('gates?state=pending')
      return dataTable(
        [
          ...common,
          { label: '等了', render: g => timeEl(g.createdAt, ctx.now()) },
          {
            label: '操作',
            render: g => h('div', { class: 'row-actions' }, g.kind === 'requirement' ? button('看终稿与报告…', { title: `看 ${g.id} 的终稿、检查报告和和上一版的差异`, onclick: () => viewRequirementGate(ctx, g) }) : null, button('确认…', { tone: 'primary', title: `确认 ${g.id}`, onclick: async () => (await approveGate(ctx, g)) && refreshAll() }), button('驳回…', { title: `驳回 ${g.id}`, onclick: async () => (await rejectGate(ctx, g)) && refreshAll() }))
          }
        ],
        gates,
        { empty: '没有待处理的关卡 ✓', hint: '开启了接力的仓库，审核通过后（合并关卡）、合并成功后（部署关卡，默认自动）会在这里等人拍板。' }
      )
    })

    reloadRecent = asyncPanel(recentHost, async () => {
      const { gates } = await ctx.api.get('gates')
      const done = gates.filter(g => g.state !== 'pending').slice(0, 20)
      return dataTable(
        [
          ...common,
          { label: '结果', render: g => h('div', null, badge(gateStateLabel(g.state), TONE[g.state] ?? 'muted'), g.reason ? h('div', { class: 'muted' }, g.reason) : null) },
          { label: '处理人', render: g => (g.decidedBy ? `${g.decidedBy === 'auto' ? '自动' : g.decidedBy === 'router' ? '母舰（提交更新）' : g.decidedBy} · ` : '—'), cls: '' },
          { label: '时间', render: g => (g.decidedAt ? timeEl(g.decidedAt, ctx.now()) : '—') }
        ],
        done,
        { empty: '还没有处理过的关卡' }
      )
    })

    host.append(section('待处理', { intro: '接力链路里等人拍板的关卡。确认才继续往下派，驳回必须写理由并交给负责人。关卡绑定一个开发提交：开发推了新提交，旧提交的关卡自动作废，不能再确认。' }, pendingHost), section('最近处理过的', {}, recentHost))
    return { refresh: opts => { reloadPending(opts); reloadRecent(opts) } }
  }
}
