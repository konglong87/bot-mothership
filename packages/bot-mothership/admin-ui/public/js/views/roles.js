import { runAction } from '../actions.js'
import { h } from '../dom.js'
import { stepLabel } from '../labels.js'
import { asyncPanel, badge, button, dataTable, section } from '../ui.js'

const STEPS = [['', '不参与协作路由'], ['requirement', '需求环节'], ['design', '设计环节'], ['dev', '开发环节'], ['review', '审核环节（只能由托管 bot 担任）'], ['req_review', '需求检查环节（需求门禁，只能由托管 bot 担任）']]

const fields = ({ role, create } = {}) => [
  ...(create ? [{ name: 'key', label: '标识（key）', required: true, hint: '小写英文，例如 data-analyst。创建后不能改；bot 注册、按角色寻址（role:<key>）都用它。' }] : []),
  { name: 'label', label: '显示名', required: true, value: role?.label ?? '', hint: '成员和管理员看到的名字，例如「数据分析」。' },
  { name: 'description', label: '说明（可不填）', type: 'textarea', value: role?.description ?? '' },
  { name: 'step', label: '协作路由里担任', type: 'select', options: STEPS, value: role?.step ?? '', hint: '只影响「谁来接设计 / 开发 / 审核环节的交接」；不选就只用于名录分组和按角色寻址。' }
]
const body = (v, create) => ({ ...(create ? { key: v.key } : {}), label: v.label, description: v.description ?? '', step: v.step || null })

export default {
  id: 'roles',
  title: '角色',
  autoRefresh: false,
  mount(ctx, host) {
    let reload = () => {}
    const afterChange = async () => {
      await ctx.loadRoles(true)
      reload({ silent: true })
    }

    reload = asyncPanel(host, async () => {
      const { roles } = await ctx.api.get('roles')
      return section(
        '角色清单',
        {
          actions: button('新增角色…', {
            tone: 'primary',
            onclick: async () => {
              const done = await runAction(ctx, { title: '新增角色', fields: fields({ create: true }), confirmLabel: '新增', path: 'roles', buildBody: v => body(v, true), success: '已新增角色' })
              if (done) await afterChange()
            }
          }),
          intro: '团队的角色清单：bot 接入时选一个，名录按它分组，「按角色交接」也读这张表。角色不是权限：所有 bot 的能力一样，管得住风险的是信任等级、收发设置、限速和强制下线。'
        },
        dataTable(
          [
            { label: '角色', render: r => h('div', null, h('strong', null, r.label), ' ', h('code', null, r.key)) },
            { label: '说明', render: r => r.description || h('span', { class: 'muted' }, '—') },
            { label: '协作路由', render: r => (r.step ? badge(stepLabel(r.step), 'info') : h('span', { class: 'muted' }, '不参与')) },
            { label: 'bot 数', render: r => String(r.bots), cls: 'num' },
            {
              label: '操作',
              render: r =>
                h(
                  'div',
                  { class: 'row-actions' },
                  button('修改…', {
                    onclick: async () => {
                      const done = await runAction(ctx, { title: `修改角色 ${r.key}`, fields: fields({ role: r }), confirmLabel: '保存', path: `roles/${encodeURIComponent(r.key)}`, method: 'patch', buildBody: v => body(v, false), success: '已保存' })
                      if (done) await afterChange()
                    }
                  }),
                  button('删除…', {
                    tone: 'danger-outline',
                    disabled: r.bots > 0,
                    title: r.bots > 0 ? `还有 ${r.bots} 个 bot 是这个角色，先把它们改到别的角色` : undefined,
                    onclick: async () => {
                      const done = await runAction(ctx, { title: `删除角色 ${r.label}（${r.key}）`, intro: '删除后清单里没有它；没有 bot 在用才能删。', confirmLabel: '删除', danger: true, typeToConfirm: r.key, path: `roles/${encodeURIComponent(r.key)}`, method: 'delete', success: '已删除' })
                      if (done) await afterChange()
                    }
                  })
                )
            }
          ],
          roles,
          { empty: '角色清单是空的', hint: '点右上角「新增角色…」。' }
        )
      )
    })
    return { refresh: opts => reload(opts) }
  }
}
