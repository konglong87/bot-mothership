import { reasonField, runAction } from '../actions.js'
import { clear, fmtTime, h } from '../dom.js'
import { asyncPanel, badge, button, dataTable, emptyState, filterBar, section } from '../ui.js'

/**
 * 「任务」页（协作组）：总管 bot 的任务树。
 *   列表：每个父任务一行（编号 + 标题、流程模板、状态、n / m 进度、总管）；等人确认计划的任务有「确认计划」「驳回…」。
 *   详情：计划说明、子任务（按步骤先后，带状态、承办、关卡、产物）、简报、事件。人工关卡等人放行的子任务有「放行关卡」。
 * 数据：GET tasks、GET tasks/:id；动作：POST tasks/:id/confirm | reject、POST tasks/:id/gates/:child/confirm。
 */

const STATE = { planning: ['拆计划中', 'info'], awaiting_confirm: ['等人确认计划', 'warn'], running: ['进行中', 'info'], done: ['已完成', 'ok'], failed: ['失败', 'bad'], cancelled: ['已取消', 'muted'] }
const STATE_FILTER = [['', '全部状态'], ['awaiting_confirm', '等人确认计划'], ['running', '进行中'], ['planning', '拆计划中'], ['done', '已完成'], ['failed', '失败'], ['cancelled', '已取消']]
const EVENT = { child_done: '子任务完成', child_failed: '子任务失败', child_stuck: '子任务卡住', child_cancelled: '子任务被取消', child_resumed: '子任务恢复', gate_waiting: '等人放行', ask: '有人提问', plan_rejected: '计划被驳回', all_done: '全部完成', new_task: '新任务', dispatch_failed: '派发失败', gate_confirmed: '关卡已放行' }
const ARTIFACT = { requirement: '需求', design: '设计', plan: '方案', mr: 'MR', doc: '资料', review: '审核结论', merge: '合并记录', deploy: '部署记录', test: '测试结论' }
const ROLE = { requirement: '需求', design: '设计', dev: '开发', review: '审核' }
const HUMAN_TYPES = ['requirement', 'design', 'plan']
const stateBadge = s => badge(...(STATE[s] ?? [s, 'muted']))

const progress = p => h('span', { class: 'task-progress' }, h('progress', { value: p.done, max: Math.max(p.total, 1), 'aria-label': p.label }), ' ', h('span', { class: p.total ? '' : 'muted' }, p.total ? `${p.done} / ${p.total}` : '—'))

/** 确认计划弹窗里要给人看的：模板、总管的说明、每一步（角色、产物、关卡、仓库）。 */
function planContent(task) {
  const plan = task.plan ?? {}
  const steps = plan.steps ?? []
  return h(
    'div',
    { class: 'task-plan' },
    h('p', null, h('b', null, '流程：'), plan.template ?? '—', plan.repos?.length ? h('span', null, ' · 涉及仓库：', plan.repos.join('、')) : null),
    plan.summary ? h('p', null, h('b', null, '总管的说明：'), plan.summary) : null,
    h('ol', null, steps.map(s => h('li', null, s.title, s.repo ? `（${s.repo}）` : '', ' ', h('span', { class: 'muted' }, `${ROLE[s.role] ?? s.role} · ${ARTIFACT[s.artifact] ?? s.artifact}`), ' ', s.gate === 'human' ? badge('人工关卡', 'warn') : null))),
    h('p', { class: 'muted' }, '确认后，母舰按角色和在线情况把子任务派出去；有「人工关卡」的步骤，做完要有人放行，后面的步骤才会开始。')
  )
}

export default {
  id: 'tasks',
  title: '任务',
  autoRefresh: true,
  mount(ctx, host) {
    let reload = () => {}
    let selected = null
    let stateFilter = ''
    const detailHost = h('div', { class: 'task-detail' })

    const afterChange = () => {
      ctx.refreshOverview?.()
      reload({ silent: true })
      if (selected) showDetail(selected, { silent: true })
    }

    const confirmPlan = async t => {
      const d = await ctx.api.get(`tasks/${encodeURIComponent(t.id)}`)
      const done = await runAction(ctx, { title: `确认计划：${t.title}`, content: planContent(d.task), confirmLabel: '确认计划', path: `tasks/${encodeURIComponent(t.id)}/confirm`, buildBody: () => ({ planHash: d.task.plan?.hash }), success: '计划已确认，母舰开始派活' })
      if (done) afterChange()
    }
    const rejectPlan = async t => {
      const done = await runAction(ctx, { title: `驳回计划：${t.title}`, intro: '理由会原样给总管，它按理由改好计划再交。', fields: [reasonField({ required: true, label: '驳回理由' })], confirmLabel: '驳回', danger: true, path: `tasks/${encodeURIComponent(t.id)}/reject`, buildBody: v => ({ reason: v.reason }), success: '已驳回，等总管重交计划' })
      if (done) afterChange()
    }
    const releaseGate = async (task, child) => {
      const done = await runAction(ctx, { title: `放行关卡：${child.title}${child.repo ? `（${child.repo}）` : ''}`, intro: '这一步的承办人已经交了产物，你看过没问题就放行；放行后母舰才会派后面的步骤。', confirmLabel: '放行', path: `tasks/${encodeURIComponent(task.id)}/gates/${encodeURIComponent(child.id)}/confirm`, buildBody: () => ({}), success: '已放行' })
      if (done) afterChange()
    }

    const retryChild = async (task, child) => {
      const done = await runAction(ctx, { title: `重试：${child.title}${child.repo ? `（${child.repo}）` : ''}`, intro: '没结束的旧交接会取消，母舰重新写说明、按角色和在线重新派。', confirmLabel: '重试', path: `tasks/${encodeURIComponent(task.id)}/children/${encodeURIComponent(child.id)}/retry`, buildBody: () => ({}), success: '已重新派' })
      if (done) afterChange()
    }

    const planActions = t => (t.state === 'awaiting_confirm' ? h('div', { class: 'row-actions' }, button('确认计划…', { tone: 'primary', onclick: () => confirmPlan(t) }), button('驳回…', { tone: 'danger-outline', onclick: () => rejectPlan(t) })) : null)

    function childRows(d) {
      return dataTable(
        [
          { label: '子任务', render: k => h('div', null, h('code', null, k.id), ' ', k.title, k.repo ? h('span', { class: 'muted' }, `（${k.repo}）`) : null) },
          { label: '状态', render: k => h('span', null, stateBadge(k.state), k.waitingGate ? [' ', badge('等人放行', 'warn')] : null, k.stuck ? [' ', badge('卡住', 'bad')] : null) },
          { label: '承办', render: k => (k.handoff ? h('span', null, k.handoff.assignee, ' ', h('span', { class: 'muted' }, k.handoff.state)) : h('span', { class: 'muted' }, k.state === 'planning' ? '等前面的步骤' : '—')) },
          { label: '关卡', render: k => (k.gate === 'human' ? badge('人工', 'warn') : h('span', { class: 'muted' }, '自动')) },
          { label: '产物', render: k => (k.artifactRef ? h('code', null, k.artifactRef) : h('span', { class: 'muted' }, k.artifact ? `待交 ${ARTIFACT[k.artifact] ?? k.artifact}` : '—')) },
          {
            label: '操作',
            render: k => {
              if (k.state === 'failed' || k.state === 'cancelled') return button('重试…', { tone: 'primary', onclick: () => retryChild(d.task, k) })
              if (!k.waitingGate) return null
              if (HUMAN_TYPES.includes(k.artifact)) return h('span', { class: 'muted' }, `在「文件」页确认这份${ARTIFACT[k.artifact]}`)
              return button('放行关卡…', { tone: 'primary', onclick: () => releaseGate(d.task, k) })
            }
          }
        ],
        d.children,
        { empty: d.task.state === 'awaiting_confirm' ? '计划确认后才会有子任务' : '还没有子任务', hint: d.task.state === 'planning' ? '总管还在拆计划。' : undefined }
      )
    }

    async function showDetail(id, { silent = false } = {}) {
      selected = id
      if (!silent) clear(detailHost).append(h('p', { class: 'loading', role: 'status' }, '加载中…'))
      try {
        const d = await ctx.api.get(`tasks/${encodeURIComponent(id)}`)
        if (selected !== id) return
        clear(detailHost).append(
          section(
            `${d.task.title}`,
            { actions: h('div', { class: 'row-actions' }, planActions(d.task), button('收起', { onclick: () => { selected = null; clear(detailHost) } })), intro: `${d.task.id} · 流程 ${d.task.template ?? '未选'} · 总管 ${d.task.leadBot} · ${d.progress.label}` },
            d.task.plan?.summary ? h('p', null, h('b', null, '总管的计划说明：'), d.task.plan.summary) : null,
            h('h3', null, '子任务'),
            childRows(d),
            h('h3', null, '简报'),
            d.task.brief ? h('pre', { class: 'task-brief' }, d.task.brief) : emptyState('总管还没有写简报'),
            h('h3', null, '事件'),
            d.events.length
              ? h('ul', { class: 'task-events' }, [...d.events].reverse().map(e => h('li', null, badge(EVENT[e.kind] ?? e.kind, e.kind === 'child_failed' || e.kind === 'dispatch_failed' || e.kind === 'child_cancelled' ? 'bad' : e.kind === 'child_done' || e.kind === 'all_done' ? 'ok' : e.kind === 'gate_waiting' || e.kind === 'plan_rejected' ? 'warn' : 'muted'), ' ', h('span', { class: 'muted' }, fmtTime(e.at)), e.kind === 'plan_rejected' && e.data.reason ? h('div', null, `理由：${e.data.reason}`) : e.data.child ? h('span', { class: 'muted' }, ` · ${e.data.child}`) : null)))
              : emptyState('还没有事件')
          )
        )
      } catch (error) {
        if (selected === id) clear(detailHost).append(h('div', { class: 'error-panel', role: 'alert' }, h('p', null, error.message)))
      }
    }

    const bar = filterBar([{ name: 'state', label: '状态', type: 'select', options: STATE_FILTER, value: '' }], v => {
      stateFilter = v.state
      reload()
    })
    const list = h('div', { class: 'task-list' })
    reload = asyncPanel(list, async () => {
      const { tasks } = await ctx.api.get(`tasks${stateFilter ? `?state=${encodeURIComponent(stateFilter)}` : ''}`)
      return dataTable(
        [
          { label: '任务', render: t => h('div', null, h('code', null, t.id), ' ', h('strong', null, t.title)) },
          { label: '流程', render: t => (t.template ? t.template : h('span', { class: 'muted' }, '未选')) },
          { label: '状态', render: t => stateBadge(t.state) },
          { label: '进度', render: t => progress(t.progress) },
          { label: '总管', render: t => t.leadBot },
          { label: '操作', render: t => h('div', { class: 'row-actions' }, button('详情', { onclick: () => showDetail(t.id) }), planActions(t)) }
        ],
        tasks,
        { empty: '还没有任务', hint: '人把一件事交给总管 bot，它会在这里建任务、拆计划；计划要你确认后才会派活。' }
      )
    })

    host.append(
      section('任务', { intro: '总管 bot 接人的需求、选流程模板、拆计划；计划你确认一次，母舰按角色和在线情况把子任务派出去，开发交出 MR 以后接现有接力。' }, bar.el, list),
      detailHost
    )
    return { refresh: opts => reload(opts) }
  }
}
