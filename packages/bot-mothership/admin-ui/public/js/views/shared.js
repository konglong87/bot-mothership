import { reasonField } from '../actions.js'
import { h } from '../dom.js'
import { kindLabel, personLabel } from '../labels.js'
import { button } from '../ui.js'

/** 测试期开关：看正文不用填理由（母舰设置「查看正文（测试期）」，默认开；审计照写）。读的是总览里的 viewing，12 秒刷新一次。 */
export const reasonFree = ctx => ctx.overview?.viewing?.reasonOptional === true

/** 看正文类的按钮字：免理由时不带省略号（点了就看，不再弹窗）。 */
export const viewLabel = (ctx, text) => (reasonFree(ctx) ? text : `${text}…`)

/**
 * 看一条消息的正文。要理由时：先填理由（至少 2 个字），母舰写审计 admin.body.viewed，再把正文显示在弹窗里；
 * 免理由（测试期）时：直接看，审计照写（理由记成「免理由（测试期）」）。消息页、对话页、bot 详情页共用。
 */
export async function viewMessageBody(ctx, m) {
  if (reasonFree(ctx)) {
    let b
    try {
      b = await ctx.api.post(`messages/${encodeURIComponent(m.id)}/body`, {})
    } catch (e) {
      ctx.toast(e.message, 'bad')
      return
    }
    await showBody(ctx, b)
    return
  }
  const done = await ctx.openDialog({
    title: `查看消息正文 ${m.id}`,
    intro: h('p', { class: 'intro' }, `${m.sender} → ${m.recipient} · ${m.kind}。消息正文默认不显示；查看会写进审计（admin.body.viewed），记下是哪位管理员、什么理由。`),
    fields: [reasonField({ required: true, hint: '例如：排查 REQ-0008 为什么卡住' })],
    confirmLabel: '查看正文',
    submit: v => ctx.api.post(`messages/${encodeURIComponent(m.id)}/body`, { reason: v.reason })
  })
  if (!done) return
  await showBody(ctx, done.result)
}

const showBody = (ctx, b) =>
  ctx.infoDialog({
    title: `消息正文 ${b.id}`,
    intro: `${b.sender} → ${b.recipient} · ${kindLabel(b.kind)}${b.workItem ? ` · ${b.workItem}` : ''}。这次查看已写入审计。`,
    content: h('div', null, h('pre', { class: 'body-text' }, b.body), b.refs?.length ? h('p', { class: 'muted' }, `引用：${b.refs.join('、')}`) : null)
  })

/**
 * 正文按钮 + 原地展开：免理由时点一下就在原处展开正文（再点收起；每次展开写一条审计，收起再展开会再写一条）；
 * 要理由时还是原来的「看正文…」弹窗。`extra` 是紧跟按钮的内容（比如字数）。
 */
export function bodyToggle(ctx, m, extra = null) {
  if (!reasonFree(ctx)) return h('div', { class: 'row-actions' }, button('看正文…', { onclick: () => viewMessageBody(ctx, m) }), extra)
  const box = h('div', { class: 'body-inline', hidden: true })
  const toggle = button('展开正文', { onclick: onToggle })
  async function onToggle() {
    if (!box.hidden) {
      box.hidden = true
      toggle.textContent = '展开正文'
      return
    }
    toggle.disabled = true
    try {
      const b = await ctx.api.post(`messages/${encodeURIComponent(m.id)}/body`, {})
      box.replaceChildren(...[h('pre', { class: 'body-text' }, b.body), b.refs?.length ? h('p', { class: 'muted small-text' }, `引用：${b.refs.join('、')}`) : null].filter(Boolean)) // replaceChildren(null) 会把 null 当文字显示出来
      box.hidden = false
      toggle.textContent = '收起正文'
    } catch (e) {
      ctx.toast(e.message, 'bad')
    }
    toggle.disabled = false
  }
  return h('div', { class: 'body-toggle' }, h('div', { class: 'row-actions' }, toggle, extra), box)
}

/** bot 的名字：显示名为主、id 为辅（小字）；没有显示名就只显示 id。 */
export function botTag(ctx, id) {
  if (!id) return h('span', { class: 'muted' }, '—')
  if (id === 'system') return h('span', { class: 'muted' }, '母舰（系统）')
  if (id.startsWith('admin:')) return h('span', null, '管理员 ', h('strong', null, id.slice(6)))
  if (id.startsWith('person:')) return h('span', null, '人 ', h('strong', null, personLabel(id.slice(7))))
  if (!ctx.hasBotName(id)) return h('code', { class: 'bot-id' }, id)
  return h('span', { class: 'bot-tag' }, ctx.botName(id), ' ', h('small', { class: 'bot-id muted' }, id))
}

/**
 * bot 头像：data:image 的直接显示（页面的内容安全策略只放行自己和 data:）；https 链接不去加载（免得管理员的浏览器被拿去访问别人的服务器），
 * 只给一个「头像链接」，点开在新窗口里看。没设就是名字的首字。
 */
export function avatarEl(avatar, name = '') {
  if (avatar && avatar.startsWith('data:image/')) return h('img', { class: 'avatar', src: avatar, alt: `${name} 的头像`, width: 32, height: 32 })
  if (avatar) return h('a', { class: 'avatar avatar-link', href: avatar, target: '_blank', rel: 'noopener noreferrer', title: '头像是一个链接，点开在新窗口看' }, [...(name || '?')][0])
  return h('span', { class: 'avatar avatar-text', 'aria-hidden': 'true' }, [...(name || '?')][0])
}

/** 链接（新窗口打开，不带来源、不带 opener）。只接受 https。 */
export function linkEl(url, text) {
  if (!/^https:\/\//i.test(url ?? '')) return h('span', null, text ?? url ?? '—')
  return h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text || url)
}
