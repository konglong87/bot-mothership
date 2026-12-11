import { reasonField, runAction } from '../actions.js'
import { fmtTime, h } from '../dom.js'
import { badge, button } from '../ui.js'

/**
 * 「设置」页的一张卡片：品牌名（团队名）。
 * 名字会显示在后台标题、成员侧栏的入口和面板标题上；存数据库，优先于配置文件。后台马上用新名字；成员的 DS Bot 里约半分钟内自动跟着变（点面板的刷新马上变），不用重启。
 * 第一期只改名字；botTerm、logo、主色调还在配置文件 mothership.branding 里配。
 * 接口：GET settings/branding、PATCH settings/branding { values: { name }, reason? }、POST settings/branding/reset。
 */
export function brandingSettingsForm(ctx, data, reload) {
  const name = data.settings.find(s => s.key === 'name')
  const input = h('input', { id: 'brand-name', name: 'name', type: 'text', maxlength: 60, autocomplete: 'off', value: name.value, class: 'setting-input', placeholder: '例如：XX AI 团队' })
  const reason = h('input', { id: 'brand-reason', name: 'reason', type: 'text', maxlength: 300, autocomplete: 'off', placeholder: '例如：统一团队里的叫法' })
  const error = h('p', { class: 'form-error', role: 'alert' })
  const saveButton = button('保存', { tone: 'primary', small: false, disabled: true })
  const resetAll = button('恢复默认', { small: false, disabled: !name.overridden, title: name.overridden ? `恢复成「${name.default}」` : '现在就是默认值' })
  const sync = () => {
    saveButton.disabled = input.value.trim() === name.value
  }
  input.addEventListener('input', sync)

  saveButton.addEventListener('click', async () => {
    error.textContent = ''
    const next = input.value.trim()
    const length = [...next].length
    if (length < 1 || length > 40) {
      error.textContent = '团队名要写 1～40 个字'
      input.focus()
      return
    }
    saveButton.disabled = true
    try {
      const r = await ctx.api.patch('settings/branding', { values: { name: next }, ...(reason.value.trim() ? { reason: reason.value.trim() } : {}) })
      ctx.toast(r.changed.length ? '已保存。成员的 DS Bot 里约半分钟内跟着变（点面板的刷新马上变）' : '没有变化')
      reload({ silent: true })
    } catch (e) {
      error.textContent = e.message
      sync()
    }
  })
  resetAll.addEventListener('click', async () => {
    const done = await runAction(ctx, {
      title: '恢复默认：品牌名',
      intro: `恢复成「${name.default}」（配置文件里写的名字；没写就是「母舰」），成员那边约半分钟内跟着变，写进审计（admin.settings.updated）。`,
      fields: [reasonField()],
      confirmLabel: '恢复默认',
      path: 'settings/branding/reset',
      buildBody: v => (v.reason ? { reason: v.reason } : {}),
      success: r => (r.changed.length ? '已恢复默认' : '本来就是默认值')
    })
    if (done) reload({ silent: true })
  })

  return h(
    'div',
    { class: 'join-form' },
    h('p', { class: 'muted intro' }, '给这个团队的协作台起个名字（例如「XX AI 团队」）。它会显示在后台的标题、成员 DS Bot 侧栏里原来叫「母舰」的入口和右侧栏标签上；改完约半分钟内成员那边自动跟着变，成员点面板里的刷新就是马上变，不用重启 App。'),
    h(
      'div',
      { class: 'setting-group' },
      h(
        'div',
        { class: `setting-row${name.overridden ? ' overridden' : ''}`, 'data-key': 'name' },
        h('label', { for: 'brand-name', class: 'setting-label' }, name.label),
        h('div', { class: 'setting-control' }, input),
        h('div', { class: 'setting-meta' }, h('span', { class: 'muted' }, `默认「${name.default}」 · 1～40 个字`), name.overridden ? badge('已修改', 'warn', '和默认值不一样') : null)
      )
    ),
    h('div', { class: 'field' }, h('label', { for: 'brand-reason' }, '修改理由（可不填）'), reason),
    error,
    h('div', { class: 'actions' }, resetAll, saveButton),
    h('p', { class: 'muted small-text' }, data.updatedAt ? `最近一次修改：${data.updatedBy} · ${fmtTime(data.updatedAt)}` : '还没有人改过，现在用的是默认值。')
  )
}
