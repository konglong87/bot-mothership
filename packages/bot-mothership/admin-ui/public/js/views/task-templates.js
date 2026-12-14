import { runAction, reasonBody, reasonField } from '../actions.js'
import { h, timeEl } from '../dom.js'
import { asyncPanel, badge, button, emptyCard, pageHead, statTiles } from '../ui.js'
import { mountTemplateEditor } from './task-template-edit.js'
import { miniFlow } from './task-template-flow.js'

/**
 * 「流程模板」页（协作组）：每个模板一张卡片，能编辑、复制、启用 / 停用、恢复内置、删除自建的。
 * 总管选一个模板拆计划：必需步骤不能去掉，人工关卡不能改，「按仓库拆」的步骤按涉及的仓库各开一个子任务。开发步骤交出 MR 以后接现有接力，模板不再管。
 * 地址 #/task-templates 是列表；#/task-templates/<编号> 是编辑页；#/task-templates/new 是新建（编辑页在 task-template-edit.js）。
 * 数据：GET task-templates；改动都走 PUT / POST / DELETE task-templates/…（服务端校验，改动写审计）。
 */

const MAX_ID = 40

/** 复制用的编号：<原编号>-copy、-copy-2……，不和现有的重复，不超过 40 个字符。 */
export function copyId(id, taken) {
  const make = n => {
    const suffix = n === 1 ? '-copy' : `-copy-${n}`
    return `${id.slice(0, MAX_ID - suffix.length)}${suffix}`
  }
  let n = 1
  while (taken.has(make(n))) n++
  return make(n)
}

function stateTags(t) {
  return [t.builtin ? badge(t.modified ? '已修改' : '内置', t.modified ? 'warn' : 'info', t.modified ? '内置模板，内容被改过，可以「恢复内置」' : '内置模板') : badge('自建', 'ok', '管理员自己建的模板'), t.enabled ? badge('启用中', 'ok') : badge('已停用', 'bad', '停用后总管选不到它，已经在跑的任务照常跑')]
}

function card(ctx, t, all, reload) {
  const taken = new Set(all.map(x => x.id))
  const who = t.updatedAt ? h('span', null, '最近由 ', h('strong', null, t.updatedBy ?? '?'), ' ', timeEl(t.updatedAt), ' 修改') : h('span', null, t.builtin ? '还没人改过' : '—')
  const done = r => {
    if (r) reload()
  }
  const url = suffix => `task-templates/${encodeURIComponent(t.id)}${suffix}`

  const edit = h('a', { class: 'btn small', href: `#/task-templates/${encodeURIComponent(t.id)}` }, '编辑')
  const copy = button('复制…', {
    title: '复制成一个新的自建模板，再去改它',
    onclick: async () => {
      const res = await ctx.openDialog({
        title: `复制「${t.name}」`,
        intro: '复制出来的是一个新的自建模板（原来的模板不会变）。编号留空会自动生成。',
        fields: [
          { name: 'id', label: '新模板的编号（小写字母、数字、连字符，2～40 个字符）', value: copyId(t.id, taken), hint: '编号建好以后不能改' },
          { name: 'name', label: '新模板的名称', value: `${t.name} 副本`.slice(0, 40), required: true, maxLength: 40 }
        ],
        confirmLabel: '复制并去编辑',
        submit: async v => {
          const id = v.id || copyId(t.id, taken)
          if (taken.has(id)) throw new Error(`编号 ${id} 已经被占用，请换一个（已有的模板不会被覆盖）`)
          const { id: _a, builtin: _b, modified: _c, enabled: _d, usedBy: _e, updatedAt: _f, updatedBy: _g, ...body } = t
          await ctx.api.put(`task-templates/${encodeURIComponent(id)}`, { ...body, name: v.name, baseUpdatedAt: null, create: true })
          return id
        }
      })
      if (!res) return
      ctx.toast('已复制，现在可以改了')
      ctx.navigate(`task-templates/${res.result}`)
    }
  })
  const toggle = t.enabled
    ? button('停用…', {
        title: '停用后总管选不到它',
        onclick: async () =>
          done(
            await runAction(ctx, {
              title: `停用「${t.name}」`,
              intro: '停用后，总管交计划时选不到这个模板（会收到 TEMPLATE_DISABLED），task_get 里也不再列出它。已经在跑的任务和等确认的计划照常跑。随时可以再启用。',
              fields: [reasonField()],
              confirmLabel: '停用',
              path: url('/disable'),
              buildBody: reasonBody,
              success: `已停用「${t.name}」`
            })
          )
      })
    : button('启用', {
        onclick: async () =>
          done(
            await runAction(ctx, {
              title: `启用「${t.name}」`,
              intro: '启用后，总管又能选这个模板拆计划了。',
              fields: [reasonField()],
              confirmLabel: '启用',
              path: url('/enable'),
              buildBody: reasonBody,
              success: `已启用「${t.name}」`
            })
          )
      })
  const restore =
    t.builtin && t.modified
      ? button('恢复内置…', {
          title: '把内容恢复成出厂的写法',
          onclick: async () =>
            done(
              await runAction(ctx, {
                title: `恢复「${t.name}」为内置写法`,
                intro: '这个模板的内容会回到出厂的样子，你改过的步骤都会丢掉（启用 / 停用状态不变）。已经交了计划的任务不受影响。',
                fields: [reasonField()],
                confirmLabel: '恢复内置',
                danger: true,
                path: url('/restore'),
                buildBody: reasonBody,
                success: `已把「${t.name}」恢复成内置写法`
              })
            )
        })
      : null
  const del = t.builtin
    ? null
    : button('删除…', {
        onclick: async () =>
          done(
            await runAction(ctx, {
              title: `删除「${t.name}」`,
              intro: `删除后总管不能再选它。${t.usedBy ? `已经有 ${t.usedBy} 个任务用它交过计划，这些任务照常跑（计划里存着当时的模板）。` : ''}删除不能撤销。`,
              confirmLabel: '删除',
              danger: true,
              typeToConfirm: t.id,
              method: 'delete',
              path: url(''),
              success: `已删除「${t.name}」`
            })
          )
      })

  return h(
    'article',
    { class: `tpl-card${t.enabled ? '' : ' off'}`, 'data-template': t.id },
    h('header', { class: 'tpl-card-head' }, h('div', { class: 'tpl-card-title' }, h('h3', null, t.name), h('code', null, t.id)), h('div', { class: 'tpl-tags' }, stateTags(t))),
    t.description ? h('p', { class: 'tpl-desc muted' }, t.description) : null,
    miniFlow(t.steps),
    h('p', { class: 'tpl-meta muted small-text' }, `${t.steps.length} 个步骤`, ' · ', t.usedBy ? `用过 ${t.usedBy} 次` : '还没用过', ' · ', who),
    h('div', { class: 'tpl-actions' }, edit, copy, toggle, restore, del)
  )
}

export default {
  id: 'task-templates',
  title: '流程模板',
  autoRefresh: false,
  mount(ctx, host, arg) {
    if (arg) return mountTemplateEditor(ctx, host, arg)
    const reload = asyncPanel(host, async () => {
      const { templates } = await ctx.api.get('task-templates')
      const enabled = templates.filter(t => t.enabled).length
      return h(
        'div',
        { class: 'tpl-page' },
        pageHead({
          title: '流程模板',
          intro: '总管选一个模板拆计划：必需步骤不能去掉，人工关卡不能改，「按仓库拆」的步骤按涉及的仓库各开一个子任务。开发步骤交出 MR 以后接现有接力，模板不再管。内置模板也能改，改乱了可以恢复。',
          actions: h('a', { class: 'btn primary small', href: '#/task-templates/new' }, '新建模板')
        }),
        statTiles([
          { label: '模板', value: templates.length },
          { label: '启用中', value: enabled },
          { label: '已停用', value: templates.length - enabled, tone: templates.length - enabled ? 'warn' : '' },
          { label: '内置里改过的', value: templates.filter(t => t.modified).length }
        ]),
        templates.length ? h('div', { class: 'tpl-grid' }, templates.map(t => card(ctx, t, templates, () => reload({ silent: true })))) : emptyCard({ icon: 'task-templates', text: '还没有流程模板', hint: '新建一个，总管就能用它拆计划了', actionLabel: '新建模板', href: '#/task-templates/new' })
      )
    })
    return { refresh: opts => reload(opts) }
  }
}
