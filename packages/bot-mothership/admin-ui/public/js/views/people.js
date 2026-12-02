import { runAction } from '../actions.js'
import { h } from '../dom.js'
import { personLabel, setOwnerName } from '../labels.js'
import { button, dataTable } from '../ui.js'

/**
 * 改主人（人）的显示名：编号不变，显示名 1～32 个字（去掉首尾空格）。写审计 admin.person.renamed。
 * person：{ id, displayName }；成功返回 { result }，取消 null。
 */
export function openRenamePersonDialog(ctx, person) {
  return runAction(ctx, {
    title: `改主人的显示名：${personLabel(person.id, person.displayName)}`,
    intro: '编号是唯一标识，不会变；显示名是给人看的，后台各处显示成「显示名（编号）」（两者相同只显示一个）。改动写进审计（admin.person.renamed）。',
    fields: [{ name: 'displayName', label: '显示名', value: person.displayName, required: true, maxLength: 32, hint: '1～32 个字，去掉首尾空格。' }],
    confirmLabel: '保存',
    path: `people/${encodeURIComponent(person.id)}`,
    method: 'patch',
    buildBody: v => ({ displayName: v.displayName }),
    success: r => {
      setOwnerName(r.person.id, r.person.displayName)
      return r.changed ? `已改名：${personLabel(r.person.id, r.person.displayName)}` : '显示名没有变化'
    }
  })
}

/** 「人」的列表：编号、显示名、名下有几个 bot，每行「改名…」。 */
export function peopleTable(ctx, people, afterRename) {
  return dataTable(
    [
      { label: '编号', render: p => h('code', null, p.id), cls: 'nowrap' },
      { label: '显示名', render: p => h('strong', null, p.displayName) },
      { label: '名下的 bot', render: p => `${p.bots} 个`, cls: 'nowrap' },
      { label: '操作', render: p => h('div', { class: 'row-actions' }, button('改名…', { onclick: async () => (await openRenamePersonDialog(ctx, p)) && afterRename() })) }
    ],
    people,
    { empty: '还没有人', hint: 'bot 被批准注册以后，它的主人会自动出现在这里，显示名默认等于编号。' }
  )
}
