import { h } from '../dom.js'
import { asyncPanel, badge, dataTable, section } from '../ui.js'

/**
 * 「流程模板」页（协作组）：先只读。总管选模板、拆计划时，母舰按模板检查：必需步骤不能去掉，人工关卡不能改。
 * 模板只管到「提 MR」，之后交给现有接力；测试分支、环境这些在「接力设置」里，不在模板里。
 * 数据：GET task-templates（内置 + 后台覆盖，后台改过的盖住同 id 的内置模板）。第二期再做编辑。
 */

const ARTIFACT = { requirement: '需求', design: '设计', plan: '方案', mr: 'MR', doc: '资料', review: '审核结论', merge: '合并记录', deploy: '部署记录', test: '测试结论' }
const ROLE = { requirement: '需求', design: '设计', dev: '开发', review: '审核' }

export default {
  id: 'task-templates',
  title: '流程模板',
  autoRefresh: false,
  mount(ctx, host) {
    const reload = asyncPanel(host, async () => {
      const { templates } = await ctx.api.get('task-templates')
      const titleOf = (t, id) => t.steps.find(s => s.id === id)?.title ?? id
      return section(
        '流程模板',
        { intro: '总管选一个模板拆计划：必需步骤不能去掉，人工关卡不能改，「按仓库拆」的步骤按涉及的仓库各开一个子任务。开发步骤交出 MR 以后接现有接力，模板不再管。现在只读，第二期再做编辑。' },
        templates.length
          ? templates.map(t =>
              h(
                'div',
                { class: 'task-template' },
                h('h3', null, t.name, ' ', h('code', null, t.id)),
                dataTable(
                  [
                    { label: '步骤', render: s => h('span', null, h('strong', null, s.title), ' ', h('code', null, s.id)) },
                    { label: '角色', render: s => ROLE[s.role] ?? s.role },
                    { label: '产物', render: s => ARTIFACT[s.artifact] ?? s.artifact },
                    { label: '必需', render: s => (s.required ? badge('必需', 'info') : h('span', { class: 'muted' }, '可选')) },
                    { label: '关卡', render: s => (s.gate === 'human' ? badge('人工确认', 'warn') : h('span', { class: 'muted' }, '自动')) },
                    { label: '按仓库拆', render: s => (s.perRepo ? badge('按仓库', 'ok') : h('span', { class: 'muted' }, '—')) },
                    { label: '要等', render: s => (s.after?.length ? s.after.map(a => titleOf(t, a)).join('、') : h('span', { class: 'muted' }, '—')) }
                  ],
                  t.steps,
                  { empty: '没有步骤' }
                )
              )
            )
          : h('p', { class: 'empty' }, '没有流程模板')
      )
    })
    return { refresh: opts => reload(opts) }
  }
}
