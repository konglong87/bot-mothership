import { reasonField, runAction } from '../actions.js'
import { fmtTime, h } from '../dom.js'
import { badge, button } from '../ui.js'

/**
 * 「设置」页的一张卡片：新 bot 自动接入。
 * 同一个成员名下新建的 bot 用已接入的 bot 的令牌申请加入时，要不要自动批准（默认自动）、每人最多几个 bot（默认 10）。
 * 接口：GET settings/join、PATCH settings/join { values, reason? }、POST settings/join/reset（和「查看正文」那几张卡片一样）。
 * 用法（settings.js 里）：section('新 bot 自动接入', {}, joinSettingsForm(ctx, await ctx.api.get('settings/join'), opts => reload(opts)))
 */
export function joinSettingsForm(ctx, data, reload) {
  const byKey = Object.fromEntries(data.settings.map(s => [s.key, s]))
  const policy = byKey.sameOwnerPolicy
  const max = byKey.sameOwnerMax
  const label = v => (v === 'auto' ? '自动批准' : '管理员审批')

  const select = h('select', { id: 'join-policy', name: 'sameOwnerPolicy', 'aria-describedby': 'join-hint' }, [h('option', { value: 'auto' }, '自动批准'), h('option', { value: 'manual' }, '管理员审批')])
  select.value = policy.value
  const limit = h('input', { id: 'join-max', name: 'sameOwnerMax', type: 'text', inputmode: 'numeric', autocomplete: 'off', value: String(max.value), class: 'setting-input' })
  const reason = h('input', { id: 'join-reason', name: 'reason', type: 'text', maxlength: 300, autocomplete: 'off', placeholder: '例如：先人工把关一段时间' })
  const error = h('p', { class: 'form-error', role: 'alert' })
  const saveButton = button('保存', { tone: 'primary', small: false, disabled: true })
  const resetAll = button('恢复默认', { small: false, disabled: !data.settings.some(s => s.overridden), title: data.settings.some(s => s.overridden) ? '恢复成「自动批准、每人 10 个」' : '现在就是默认值' })

  const dirty = () => ({ ...(select.value !== policy.value ? { sameOwnerPolicy: select.value } : {}), ...(limit.value.trim() !== String(max.value) ? { sameOwnerMax: limit.value.trim() } : {}) })
  const sync = () => {
    saveButton.disabled = Object.keys(dirty()).length === 0
  }
  select.addEventListener('change', sync)
  limit.addEventListener('input', sync)

  saveButton.addEventListener('click', async () => {
    error.textContent = ''
    const values = {}
    const d = dirty()
    if ('sameOwnerPolicy' in d) values.sameOwnerPolicy = d.sameOwnerPolicy
    if ('sameOwnerMax' in d) {
      const n = /^\d+$/.test(d.sameOwnerMax) ? Number(d.sameOwnerMax) : Number.NaN
      if (!Number.isInteger(n) || n < 1 || n > 1000) {
        error.textContent = '每人最多几个 bot：要是 1～1000 之间的整数'
        limit.focus()
        return
      }
      values.sameOwnerMax = n
    }
    saveButton.disabled = true
    try {
      const r = await ctx.api.patch('settings/join', { values, ...(reason.value.trim() ? { reason: reason.value.trim() } : {}) })
      ctx.toast(r.changed.length ? `已保存（${r.changed.length} 项），马上生效` : '没有变化')
      reload({ silent: true })
    } catch (e) {
      error.textContent = e.message
      sync()
    }
  })
  resetAll.addEventListener('click', async () => {
    const done = await runAction(ctx, {
      title: '恢复默认：新 bot 自动接入',
      intro: '恢复成「同一个人的新 bot 自动批准、每人最多 10 个 bot」，马上生效，写进审计（admin.settings.updated）。',
      fields: [reasonField()],
      confirmLabel: '恢复默认',
      path: 'settings/join/reset',
      buildBody: v => (v.reason ? { reason: v.reason } : {}),
      success: r => (r.changed.length ? `已恢复默认（${r.changed.length} 项）` : '本来就是默认值')
    })
    if (done) reload({ silent: true })
  })

  const row = (s, control, meta) =>
    h('div', { class: `setting-row${s.overridden ? ' overridden' : ''}`, 'data-key': s.key }, h('label', { for: control.id, class: 'setting-label' }, s.label), h('div', { class: 'setting-control' }, control, s.key === 'sameOwnerMax' ? h('span', null, '个') : null), h('div', { class: 'setting-meta' }, h('span', { class: 'muted' }, meta), s.overridden ? badge('已修改', 'warn', '和默认值不一样') : null))

  return h(
    'div',
    { class: 'join-form' },
    h('p', { class: 'muted intro' }, '成员在 DS Bot 里新建 bot 后，插件会用他已接入的 bot 的令牌自动申请加入；母舰核对「令牌有效、主人就是申请人、没超过上限」后才会自动批准。不满足的照常等管理员在「待批准」页批准。每次自动批准都写进审计（join.auto_approved，带发起人）。'),
    h(
      'div',
      { class: 'setting-group' },
      h('h3', null, '自动接入规则'),
      h('p', { class: 'setting-summary', id: 'join-hint' }, policy.value === 'auto' ? `现在是「自动批准」：每人最多 ${max.value} 个 bot，超过的等管理员批准。` : '现在是「管理员审批」：所有新 bot 都等管理员批准（自动接入暂停）。'),
      row(policy, select, `默认「${label(policy.default)}」`),
      row(max, limit, `默认 ${max.default} 个 · 范围 1～1000`)
    ),
    h('div', { class: 'field' }, h('label', { for: 'join-reason' }, '修改理由（可不填）'), reason),
    error,
    h('div', { class: 'actions' }, resetAll, saveButton),
    h('p', { class: 'muted small-text' }, data.updatedAt ? `最近一次修改：${data.updatedBy} · ${fmtTime(data.updatedAt)}` : '还没有人改过，现在用的是默认值。')
  )
}
