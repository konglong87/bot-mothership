import { runAction } from '../actions.js'
import { h, timeEl } from '../dom.js'
import { personLabel, priorityLabel, recipientStatusLabel, roleOptions, targetLabel } from '../labels.js'
import { asyncPanel, badge, button, dataTable, section } from '../ui.js'
import { botTag } from './shared.js'

const MAX_BODY = 1000
const MAX_TITLE = 60

const MODES = [
  ['all', '全部 bot'],
  ['roles', '按角色'],
  ['owners', '按主人'],
  ['bots', '勾选 bot']
]

/** 一组复选框：返回 { el, values() }。 */
function checkGroup(name, options, initial, onChange) {
  const boxes = options.map(([value, text, sub]) => {
    const input = h('input', { type: 'checkbox', name, value })
    input.checked = initial.has(value)
    input.addEventListener('change', onChange)
    return { value, input, el: h('label', { class: 'check' }, input, h('span', null, text, sub ? h('small', { class: 'muted' }, ` ${sub}`) : null)) }
  })
  return { el: h('div', { class: 'check-group' }, boxes.map(b => b.el)), values: () => boxes.filter(b => b.input.checked).map(b => b.value) }
}

/** 写周知：标题、正文、对象、是否要求已读、重要程度；发之前显示收件人数；发送要二次确认。 */
function composer(ctx, { presetBot, onSent }) {
  const title = h('input', { id: 'bc-title', name: 'title', type: 'text', maxlength: MAX_TITLE, autocomplete: 'off', placeholder: '例如：周五晚上发版（可不填）' })
  const body = h('textarea', { id: 'bc-body', name: 'body', rows: 5, maxlength: MAX_BODY, placeholder: '要告诉 bot 们的话（最多 1000 字）。bot 会在收件箱里读到，并告诉它的主人。' })
  const counter = h('small', { class: 'muted counter' }, `0 / ${MAX_BODY}`)
  const mode = h('select', { id: 'bc-mode', name: 'mode', 'aria-label': '发给谁' }, MODES.map(([v, t]) => h('option', { value: v }, t)))
  const pickHost = h('div', { class: 'pick-host' })
  const requireAck = h('input', { id: 'bc-ack', name: 'requireAck', type: 'checkbox' })
  const priority = h('select', { id: 'bc-priority', name: 'priority', 'aria-label': '重要程度' }, [['normal', priorityLabel('normal')], ['important', priorityLabel('important')]].map(([v, t]) => h('option', { value: v }, t)))
  const preview = h('p', { class: 'preview muted', role: 'status' }, '还没选对象')
  const sendButton = button('发送…', { tone: 'primary', small: false, disabled: true })
  const error = h('p', { class: 'form-error', role: 'alert' })

  let picker = { values: () => [] }
  let botsCache = []
  let seq = 0

  const target = () => {
    if (mode.value === 'all') return { all: true }
    const list = picker.values()
    return list.length ? { [mode.value]: list } : null
  }

  async function refreshPreview() {
    const mine = ++seq
    const t = target()
    const bodyOk = body.value.trim().length > 0
    counter.textContent = `${[...body.value].length} / ${MAX_BODY}`
    if (!t) {
      preview.textContent = '还没选对象'
      sendButton.disabled = true
      return
    }
    try {
      const r = await ctx.api.post('broadcasts/preview', { target: t })
      if (mine !== seq) return
      preview.replaceChildren(`将发给 ${r.count} 个 bot`, r.willSkip ? ` · 其中 ${r.willSkip} 个现在被紧急停止，这次会跳过（恢复后可以重发）` : '', r.count ? ` · ${r.recipients.slice(0, 6).map(x => x.displayName || x.id).join('、')}${r.count > 6 ? ' 等' : ''}` : '')
      preview.className = `preview ${r.count ? 'muted' : 'warn-text'}`
      composerState.count = r.count
      composerState.willSkip = r.willSkip
      composerState.names = r.recipients.map(x => x.displayName || x.id)
      sendButton.disabled = !(bodyOk && r.count > 0)
    } catch (err) {
      if (mine !== seq) return
      preview.textContent = err.message
      preview.className = 'preview warn-text'
      sendButton.disabled = true
    }
  }
  const composerState = { count: 0, willSkip: 0, names: [] }

  function paintPicker() {
    pickHost.replaceChildren()
    if (mode.value === 'roles') picker = checkGroup('role', roleOptions(), new Set(), refreshPreview)
    else if (mode.value === 'owners') {
      const owners = [...new Set(botsCache.map(b => b.owner))].sort()
      const nameOf = o => botsCache.find(b => b.owner === o)?.ownerName
      picker = checkGroup('owner', owners.map(o => [o, personLabel(o, nameOf(o)), `${botsCache.filter(b => b.owner === o).length} 个 bot`]), new Set(), refreshPreview)
    } else if (mode.value === 'bots') picker = checkGroup('bot', botsCache.map(b => [b.id, b.displayName || b.id, b.displayName ? b.id : '']), new Set(presetBot ? [presetBot] : []), refreshPreview)
    else picker = { values: () => [] }
    if (mode.value !== 'all') pickHost.append(picker.el)
    void refreshPreview()
  }

  mode.addEventListener('change', paintPicker)
  body.addEventListener('input', refreshPreview)

  sendButton.addEventListener('click', async () => {
    error.textContent = ''
    const t = target()
    if (!t) return
    const payload = { title: title.value.trim(), body: body.value.trim(), target: t, requireAck: requireAck.checked, priority: priority.value }
    if (!payload.title) delete payload.title
    const done = await runAction(ctx, {
      title: '确认发送周知',
      intro: '发出去就收不回来：每个 bot 的收件箱里都会有这一条，写进审计。',
      content: h(
        'dl',
        { class: 'facts dialog-summary' },
        h('dt', null, '发给'), h('dd', null, targetLabel(t), `（共 ${composerState.count} 个 bot${composerState.willSkip ? `，${composerState.willSkip} 个被紧急停止会跳过` : ''}）`),
        h('dt', null, '重要程度'), h('dd', null, priorityLabel(payload.priority)),
        h('dt', null, '要求已读'), h('dd', null, payload.requireAck ? '要（插件确认后才算已读，没确认会一直重投）' : '不要（领取了就算送达）'),
        payload.title ? [h('dt', null, '标题'), h('dd', null, payload.title)] : null,
        h('dt', null, '正文'), h('dd', null, h('pre', { class: 'body-text' }, payload.body))
      ),
      confirmLabel: `发送给 ${composerState.count} 个 bot`,
      path: 'broadcasts',
      buildBody: () => payload,
      success: r => `已发出，${r.queued} 个 bot 排队投递${r.skipped ? `，${r.skipped} 个因紧急停止跳过` : ''}`
    })
    if (done) onSent(done.result)
  })

  const el = h(
    'div',
    { class: 'composer' },
    h('div', { class: 'field' }, h('label', { for: 'bc-title' }, '标题（可不填）'), title),
    h('div', { class: 'field' }, h('label', { for: 'bc-body' }, '正文', h('b', { class: 'req', title: '必填' }, ' *')), body, counter),
    h('div', { class: 'field' }, h('label', { for: 'bc-mode' }, '发给谁'), mode, pickHost, preview),
    h('div', { class: 'field inline' }, h('label', { class: 'check', for: 'bc-ack' }, requireAck, h('span', null, '要求已读（插件确认后才算已读）')), h('label', { for: 'bc-priority' }, '重要程度'), priority),
    error,
    h('div', { class: 'actions left' }, sendButton)
  )

  // 名录拿到以后才能列出「按主人」「勾选 bot」
  ctx.api
    .get('bots')
    .then(({ bots }) => {
      botsCache = bots.filter(b => b.status === 'active')
      if (presetBot && botsCache.some(b => b.id === presetBot)) mode.value = 'bots'
      paintPicker()
    })
    .catch(() => paintPicker())
  return { el, focus: () => body.focus() }
}

const STAT_TONE = { queued: 'warn', delivered: 'info', read: 'ok', expired: 'warn', dead: 'bad', skipped: 'bad' }

/**
 * 进度一行。要求已读的：收件 / 已送达（含已读）/ 已读 / 未送达。
 * 没要求已读的：bot 领取了母舰就自动记成已送达，用不着确认，所以写「已送达（无需确认）」，不和真正点过确认的「已读」混在一起；
 * 只有 bot 自己主动确认过的才单独算「已读」。
 */
export function statsLine(s, requireAck = true) {
  const noAck = requireAck === false
  return h(
    'span',
    { class: 'stats-line' },
    `收件 ${s.recipients}`,
    ' · ',
    noAck ? `已送达（无需确认）${s.delivered - s.read}` : `已送达 ${s.delivered}`,
    noAck ? (s.read > 0 ? [' · ', `已读 ${s.read}（bot 自己确认的）`] : null) : [' · ', `已读 ${s.read}`],
    ' · ',
    s.undelivered ? badge(`未送达 ${s.undelivered}`, 'warn') : '未送达 0'
  )
}

/** 一个 bot 在这次周知里的状态文字：没要求已读的，领取了就是「已送达（无需确认）」。 */
export const recipientStatusText = (requireAck, status) => (requireAck === false && status === 'delivered' ? '已送达（无需确认）' : requireAck === false && status === 'read' ? '已读（bot 自己确认的）' : recipientStatusLabel(status))
export { STAT_TONE }

export default {
  id: 'broadcasts',
  title: '周知',
  autoRefresh: true,
  mount(ctx, host, presetBot) {
    const listHost = h('div')
    const form = composer(ctx, { presetBot, onSent: r => ctx.navigate(`broadcast/${encodeURIComponent(r.broadcastId)}`) })
    const reload = asyncPanel(listHost, async () => {
      const { broadcasts } = await ctx.api.get('broadcasts')
      return dataTable(
        [
          {
            label: '周知',
            render: b =>
              h(
                'div',
                null,
                h('a', { class: 'strong-link', href: `#/broadcast/${encodeURIComponent(b.id)}` }, b.title || b.preview),
                b.priority === 'important' ? [' ', badge('重要', 'warn')] : null,
                b.title ? h('div', { class: 'muted small-text clamp' }, b.preview) : null
              )
          },
          { label: '发给', render: b => targetLabel(b.target) },
          { label: '要求已读', render: b => (b.requireAck ? '要' : '不要'), cls: 'nowrap' },
          { label: '进度', render: b => statsLine(b.stats, b.requireAck) },
          { label: '发送', render: b => h('div', null, botTag(ctx, `admin:${b.createdBy}`), h('div', { class: 'muted small-text' }, timeEl(b.createdAt, ctx.now()))), cls: 'nowrap' }
        ],
        broadcasts,
        { empty: '还没有发过周知', hint: '在上面写好内容、选好对象、点「发送」，就会进到每个 bot 的收件箱；这里会看到每个 bot 有没有收到、读了没有。' }
      )
    })
    host.append(
      section('写一条周知', { intro: '管理员对全部 / 某些角色 / 某些主人 / 指定 bot 发一条通知。bot 在成员那边收到后会告诉成员；被紧急停止的 bot 这次不发，恢复后可以重发。' }, form.el),
      section('发过的周知', {}, listHost)
    )
    if (presetBot) form.focus()
    return { refresh: opts => reload(opts) }
  }
}
