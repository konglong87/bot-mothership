import { runAction } from '../actions.js'
import { h, timeEl } from '../dom.js'
import { personLabel, priorityLabel, recipientStatusLabel, roleOptions, targetLabel } from '../labels.js'
import { asyncPanel, badge, button, emptyCard, pageHead } from '../ui.js'
import { avatarEl, botTag } from './shared.js'

const MAX_BODY = 1000
const MAX_TITLE = 60

const MODES = [
  ['all', '全部 bot'],
  ['roles', '按角色'],
  ['owners', '按主人'],
  ['bots', '勾选 bot']
]

/** 分段按钮（单选）：返回 { el, value(), set(v) }；每个按钮 role=radio，当前的 aria-checked=true。 */
function segmented(name, options, initial, onChange, label) {
  let current = initial
  const buttons = options.map(([value, text]) => h('button', { type: 'button', role: 'radio', class: 'seg-btn', 'data-seg': name, 'data-value': value, 'aria-checked': String(value === current), onclick: () => set(value, true) }, text))
  const el = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label }, buttons)
  function set(value, fire) {
    current = value
    for (const b of buttons) b.setAttribute('aria-checked', String(b.dataset.value === value))
    if (fire) onChange(value)
  }
  return { el, value: () => current, set: v => set(v, false) }
}

/** 一组复选框（样子是可点的标签）：返回 { el, values() }。 */
function checkGroup(name, options, initial, onChange) {
  const boxes = options.map(([value, text, sub]) => {
    const input = h('input', { type: 'checkbox', name, value })
    input.checked = initial.has(value)
    input.addEventListener('change', onChange)
    return { value, input, el: h('label', { class: 'check chip' }, input, h('span', null, text, sub ? h('small', { class: 'muted' }, ` ${sub}`) : null)) }
  })
  return { el: h('div', { class: 'check-group' }, boxes.map(b => b.el)), values: () => boxes.filter(b => b.input.checked).map(b => b.value) }
}

/** 写周知：标题、正文、对象、是否要求已读、重要程度；发之前显示收件人数；发送要二次确认。 */
function composer(ctx, { presetBot, onSent }) {
  const title = h('input', { id: 'bc-title', name: 'title', type: 'text', maxlength: MAX_TITLE, autocomplete: 'off', placeholder: '例如：周五晚上发版（可不填）' })
  const body = h('textarea', { id: 'bc-body', name: 'body', rows: 5, maxlength: MAX_BODY, placeholder: '要告诉 bot 们的话（最多 1000 字）。bot 会在收件箱里读到，并告诉它的主人。' })
  const counter = h('small', { class: 'muted counter' }, `0 / ${MAX_BODY}`)
  const modeSeg = segmented('mode', MODES, 'all', () => paintPicker(), '发给谁')
  const mode = { get value() { return modeSeg.value() }, set value(v) { modeSeg.set(v) } }
  const pickHost = h('div', { class: 'pick-host' })
  const requireAck = h('input', { id: 'bc-ack', name: 'requireAck', type: 'checkbox', role: 'switch' })
  const prioritySeg = segmented('priority', [['normal', priorityLabel('normal')], ['important', priorityLabel('important')]], 'normal', () => paintBotPreview(), '重要程度')
  const priority = { get value() { return prioritySeg.value() } }
  const preview = h('p', { class: 'preview muted', role: 'status' }, '还没选对象')
  const avatarRow = h('div', { class: 'avatar-row', 'aria-label': '收件人' })
  const botPreview = h('div', { class: 'bot-preview', 'data-testid': 'bot-preview' })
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
    paintBotPreview()
    if (!t) {
      preview.textContent = '还没选对象'
      avatarRow.replaceChildren()
      sendButton.disabled = true
      return
    }
    try {
      const r = await ctx.api.post('broadcasts/preview', { target: t })
      if (mine !== seq) return
      preview.replaceChildren(`将发给 ${r.count} 个 bot`, r.willSkip ? ` · 其中 ${r.willSkip} 个现在被紧急停止，这次会跳过（恢复后可以重发）` : '', r.count ? ` · ${r.recipients.slice(0, 6).map(x => x.displayName || x.id).join('、')}${r.count > 6 ? ' 等' : ''}` : '')
      preview.className = `preview ${r.count ? 'muted' : 'warn-text'}`
      avatarRow.replaceChildren(...r.recipients.slice(0, 14).map(x => h('span', { class: 'avatar-chip', title: x.displayName || x.id }, avatarEl(null, x.displayName || x.id))), r.count > 14 ? h('span', { class: 'muted small-text' }, `等 ${r.count} 个`) : null)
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

  /** 右边：bot 收到的样子（示意）。 */
  function paintBotPreview() {
    const important = priority.value === 'important'
    const text = body.value.trim()
    botPreview.replaceChildren(
      h('div', { class: 'bot-msg-head' }, h('strong', null, title.value.trim() || '（没有标题）'), important ? badge('重要', 'warn') : null),
      text ? h('p', { class: 'bot-msg-body' }, text) : h('p', { class: 'bot-msg-body muted' }, '这里会随着你写的内容实时变化。'),
      requireAck.checked ? h('p', { class: 'muted small-text' }, '要求已读：bot 处理完要点确认，没确认会一直重投。') : h('p', { class: 'muted small-text' }, '不要求已读：bot 领取了就算送达。')
    )
  }
  title.addEventListener('input', paintBotPreview)
  requireAck.addEventListener('change', paintBotPreview)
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
    { class: 'composer bc-layout' },
    h(
      'div',
      { class: 'bc-left card-block' },
      h('div', { class: 'field' }, h('label', { for: 'bc-title' }, '标题（可不填）'), title),
      h('div', { class: 'field' }, h('label', { for: 'bc-body' }, '正文', h('b', { class: 'req', title: '必填' }, ' *')), body, counter),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, '发给谁'), modeSeg.el, pickHost, preview, avatarRow),
      h('div', { class: 'field inline' }, h('label', { class: 'switch', for: 'bc-ack' }, requireAck, h('span', { class: 'switch-track', 'aria-hidden': 'true' }), h('span', null, '要求已读（插件确认后才算已读）')), h('span', { class: 'field-label' }, '重要程度'), prioritySeg.el),
      error,
      h('div', { class: 'actions left' }, sendButton)
    ),
    h('aside', { class: 'bc-right card-block', 'aria-label': 'bot 收到的样子' }, h('h3', null, 'bot 收到的样子'), h('p', { class: 'muted small-text' }, '示意：收件箱里这一条大概长这样。'), botPreview)
  )
  paintBotPreview()

  // 名录拿到以后才能列出「按主人」「勾选 bot」
  ctx.api
    .get('bots')
    .then(({ bots }) => {
      botsCache = bots.filter(b => b.status === 'active')
      if (presetBot && botsCache.some(b => b.id === presetBot)) modeSeg.set('bots')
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

    /** 补发：走现有的「重发给还没送达的」接口（被紧急停止、恢复了的会补上），不新造接口。 */
    async function resend(b) {
      const done = await runAction(ctx, {
        title: '补发给还没送达的 bot',
        intro: `「${b.title || b.preview}」：排队的会重新响铃，过期和死信的放回队列，已经恢复的（原来被紧急停止的）补发；仍被紧急停止的这次还是跳过。已送达、已读的不会重发。`,
        confirmLabel: '补发',
        path: `broadcasts/${encodeURIComponent(b.id)}/resend`,
        success: r => (r.resent ? `已补发 ${r.resent} 个${r.stillPaused ? `，${r.stillPaused} 个仍被紧急停止` : ''}` : r.stillPaused ? `没有可补发的：${r.stillPaused} 个仍被紧急停止` : '没有需要补发的')
      })
      if (done) reload({ silent: true })
    }

    const reload = asyncPanel(listHost, async () => {
      const { broadcasts } = await ctx.api.get('broadcasts')
      if (!broadcasts.length) return emptyCard({ icon: 'broadcasts', text: '还没有发过周知', hint: '在上面写好内容、选好对象、点「发送」，就会进到每个 bot 的收件箱；这里会看到每个 bot 有没有收到、读了没有。', actionLabel: '去写第一条', onAction: () => form.focus() })
      return h(
        'div',
        { class: 'bc-history' },
        broadcasts.map(b => {
          const total = b.stats.recipients
          const done = b.requireAck ? b.stats.read : b.stats.delivered
          const skipped = b.stats.byStatus?.skipped ?? 0
          const pct = total ? Math.round((done / total) * 100) : 0
          const state = b.stats.undelivered === 0 ? badge('全部送达', 'ok') : skipped ? badge(`${skipped} 个被紧急停止`, 'bad') : badge(`未送达 ${b.stats.undelivered}`, 'warn')
          return h(
            'article',
            { class: 'bc-item card-block', 'data-id': b.id },
            h('div', { class: 'bc-item-head' }, h('a', { class: 'strong-link', href: `#/broadcast/${encodeURIComponent(b.id)}` }, b.title || b.preview), b.priority === 'important' ? badge('重要', 'warn') : null, state, skipped ? button('补发', { tone: 'primary', title: '走「恢复后重发」：已经恢复的 bot 会补发，仍被紧急停止的还是跳过', onclick: () => resend(b) }) : null),
            b.title ? h('p', { class: 'muted small-text clamp-2' }, b.preview) : null,
            h('div', { class: 'bc-progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': total, 'aria-valuenow': done }, h('span', { class: 'bc-progress-bar', style: `width:${pct}%` })),
            h('div', { class: 'bc-item-foot muted small-text' }, h('span', { class: 'bc-progress-text' }, `${b.requireAck ? '已读' : '已送达'} ${done}/${total}`), statsLine(b.stats, b.requireAck), h('span', null, `发给 ${targetLabel(b.target)}`), h('span', null, b.requireAck ? '要求已读' : '无需确认'), h('span', null, botTag(ctx, `admin:${b.createdBy}`), ' · ', timeEl(b.createdAt, ctx.now())))
          )
        })
      )
    })
    host.append(
      pageHead({ title: '周知', intro: '管理员对全部 / 某些角色 / 某些主人 / 指定 bot 发一条通知；被紧急停止的 bot 这次不发，恢复后可以补发。', actions: button('刷新', { onclick: () => reload() }) }),
      form.el,
      h('section', { class: 'bc-history-wrap' }, h('div', { class: 'card-title' }, h('h3', null, '发送历史')), listHost)
    )
    if (presetBot) form.focus()
    return { refresh: opts => reload(opts) }
  }
}
