import { runAction } from '../actions.js'
import { fmtTime, h, timeEl } from '../dom.js'
import { TRUSTS, personLabel, roleLabel, roleOptions, trustLabel } from '../labels.js'
import { badge, button, dataTable } from '../ui.js'

const TTL_OPTIONS = [[24, '1 天（24 小时）'], [72, '3 天（72 小时，默认）'], [168, '7 天（168 小时）'], [720, '30 天（720 小时）']]
export const INVITE_STATUS = { pending: ['待使用', 'info'], used: ['已使用', 'ok'], expired: ['已过期', 'muted'], revoked: ['已作废', 'muted'] }

/** 复制到剪贴板：优先用浏览器的剪贴板接口，不行就选中文字再复制。返回是不是成功。 */
export async function copyText(text, fallbackEl) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      if (fallbackEl) {
        fallbackEl.focus()
        fallbackEl.select?.()
      }
      return document.execCommand('copy')
    } catch {
      return false
    }
  }
}

/** 给同事的话：能直接贴进聊天工具。 */
export const inviteMessage = (link, hours, { maxUses = 1, approval = false } = {}) =>
  maxUses > 1
    ? `邀请你的 DS Bot 接入母舰：${link}（${hours} 小时内有效，最多 ${maxUses} 人可以用${approval ? '，用了以后要管理员批准' : ''}）`
    : `邀请你的 DS Bot 接入母舰：${link}（${hours} 小时内有效，只能用一次${approval ? '，接入前要管理员批准' : ''}）`

/** 链接生成后的弹窗：链接和那段话都带「复制」；链接只显示这一次。 */
async function showLink(ctx, result, { hours, who, maxUses = 1, approval = false }) {
  const message = inviteMessage(result.link, hours, { maxUses, approval })
  const linkBox = h('input', { class: 'invite-link', type: 'text', readonly: true, value: result.link, 'aria-label': '邀请链接', onfocus: e => e.target.select() })
  const msgBox = h('textarea', { class: 'invite-text', readonly: true, rows: 3, 'aria-label': '可以直接贴进聊天工具的话' }, message)
  const copyBtn = (label, text, box) =>
    button(label, {
      tone: 'primary',
      onclick: async e => {
        const btn = e.currentTarget
        const ok = await copyText(text, box)
        ctx.toast(ok ? '已复制' : '复制不了，请手动选中后复制', ok ? 'ok' : 'bad')
        btn.textContent = ok ? '已复制 ✓' : label
      }
    })
  await ctx.infoDialog({
    title: '邀请已生成',
    intro: `把下面这段话发给${who}。链接只显示这一次，关掉就看不到了；${hours} 小时内有效，${maxUses > 1 ? `最多 ${maxUses} 个人可以用` : '只能用一次'}。`,
    closeLabel: '我复制好了，关闭',
    content: h(
      'div',
      { class: 'invite-result' },
      h('label', { class: 'field-label' }, '邀请链接'),
      h('div', { class: 'invite-row' }, linkBox, copyBtn('复制链接', result.link, linkBox)),
      h('label', { class: 'field-label' }, '直接贴进聊天工具的话'),
      msgBox,
      h('div', { class: 'invite-row' }, copyBtn('复制这段话', message, msgBox)),
      h('p', { class: 'muted small-text' }, `到期：${fmtTime(result.expiresAt)}。${approval ? '对方打开链接按提示接入以后，申请会出现在「待批准」里，你批准了他才接入。' : '对方打开链接，按页面上的三步做就接入了，不用你再批准。'}`)
    )
  })
}

/**
 * 「邀请同事…」：填主人编号、显示名、角色、有效期 → 生成 → 弹窗显示链接（只一次）。
 * 成功返回 true（调用方刷新邀请列表）。
 */
export async function openInviteDialog(ctx) {
  await ctx.loadRoles()
  const peopleNames = new Map()
  try {
    for (const p of (await ctx.api.get('people')).people) peopleNames.set(p.id, p.displayName)
  } catch {
    /* 读不到就不预填 */
  }
  let created = null
  let submitted = { owner: '', ownerName: '', hours: 72, maxUses: 1, approval: false }
  const done = runAction(ctx, {
    title: '邀请同事',
    intro: '生成一个链接，发给同事；他按链接页面上的三步做，bot 就自己接入了，不用你再逐个批准（想先看一眼的，下面可以选「要你批准」）。可以只邀请一个人（一次性链接），也可以一个链接邀请一群人（每个人自己填名字，编号自动生成）。',
    fields: [
      { name: 'kind', label: '邀请几个人', type: 'select', options: [['one', '一个人（一次性链接，默认）'], ['group', '一群人（多人邀请：同一个链接，最多 N 个人用）']], value: 'one' },
      { name: 'maxUses', label: '最多几个人', value: '5', maxLength: 3, required: true, showWhen: v => v.kind === 'group', hint: '同一个链接最多几个人能用（2～100）。每个人接入时自己填名字，主人编号和 bot 编号自动生成。' },
      { name: 'owner', label: '主人编号', required: true, maxLength: 64, showWhen: v => v.kind !== 'group', hint: '这位同事的编号（字母、数字、点、下划线、连字符），以后他名下的 bot 都按它归属。例如 zhangsan。' },
      { name: 'ownerName', label: '显示名（可不填）', maxLength: 32, showWhen: v => v.kind !== 'group', hint: '给人看的名字，例如「张三」。已经有这个人时会预填现有的。' },
      { name: 'role', label: '角色', type: 'select', options: roleOptions(), required: true },
      { name: 'ttlHours', label: '有效期', type: 'select', options: TTL_OPTIONS, value: '72' },
      { name: 'botId', label: 'bot 编号（可不填）', maxLength: 64, showWhen: v => v.kind !== 'group', hint: '不填就是「主人编号-bot」。' },
      { name: 'trust', label: '信任等级', type: 'select', options: TRUSTS.map(t => [t, trustLabel(t)]), value: 'local', hint: '一般选「本地」；审核角色必须选「托管」。' },
      { name: 'requireApproval', label: '要不要你批准', type: 'select', options: [['no', '不用：同事粘贴链接就直接接入（默认）'], ['yes', '要：同事粘贴链接后，申请出现在「待批准」里，你批准了才接入']], value: 'no' },
      { name: 'note', label: '备注（可不填）', maxLength: 100 }
    ],
    confirmLabel: '生成邀请',
    path: 'invites',
    buildBody: v => {
      const group = v.kind === 'group'
      const approval = v.requireApproval === 'yes'
      submitted = { owner: group ? '' : v.owner.trim(), ownerName: v.ownerName ?? '', hours: Number(v.ttlHours), maxUses: group ? Number(v.maxUses) : 1, approval }
      return {
        ...(group ? { maxUses: Number(v.maxUses) } : { owner: v.owner, ...(v.ownerName ? { ownerName: v.ownerName } : {}), ...(v.botId ? { botId: v.botId } : {}) }),
        role: v.role,
        ttlHours: Number(v.ttlHours),
        trust: v.trust,
        ...(approval ? { requireApproval: true } : {}),
        ...(v.note ? { note: v.note } : {})
      }
    },
    success: () => '邀请已生成'
  }).then(r => {
    created = r
    return r
  })
  // 填的主人编号是已经有的人，就预填他的显示名（你自己改过就不覆盖）
  const dlg = document.querySelector('.overlay .dialog')
  const ownerInput = dlg?.querySelector('input[name="owner"]')
  const nameInput = dlg?.querySelector('input[name="ownerName"]')
  if (ownerInput && nameInput) {
    let touched = false
    nameInput.addEventListener('input', () => {
      touched = true
    })
    ownerInput.addEventListener('input', () => {
      const known = peopleNames.get(ownerInput.value.trim())
      if (!touched && known !== undefined) {
        nameInput.value = known
        nameInput.dispatchEvent(new Event('input', { bubbles: true }))
        touched = false
      }
    })
  }
  await done
  if (!created) return false
  const body = created.result
  await showLink(ctx, body, { hours: submitted.hours, who: submitted.maxUses > 1 ? '要邀请的同事们（贴到群里就行）' : submitted.owner ? `「${personLabel(submitted.owner, submitted.ownerName || undefined)}」` : '同事', maxUses: submitted.maxUses, approval: submitted.approval })
  return true
}

/** 邀请列表：谁、哪个 bot、状态、有效期 / 使用时间；还没用的可以作废。 */
export function invitesTable(ctx, invites, afterChange) {
  const group = i => i.owner === null
  const who = i => (group(i) ? `多人邀请（最多 ${i.maxUses} 人）` : personLabel(i.owner, i.ownerName))
  return dataTable(
    [
      { label: '邀请的人', render: i => h('div', null, h('strong', null, who(i)), i.note ? h('div', { class: 'muted small-text' }, i.note) : null) },
      {
        label: 'bot / 角色',
        render: i =>
          h(
            'div',
            null,
            group(i) ? h('span', null, `已用 ${i.useCount} / ${i.maxUses}`) : h('code', null, i.botId),
            i.requireApproval ? [' ', badge('要批准', 'warn')] : null,
            h('div', { class: 'muted small-text' }, `${i.roleLabel || roleLabel(i.role)} · ${trustLabel(i.trust)}`),
            group(i) && i.uses?.length
              ? h('ul', { class: 'invite-uses' }, i.uses.map(u => h('li', null, u.personName ?? '?', ' · ', u.botId ? h('code', null, u.botId) : badge('等你批准', 'warn'))))
              : null
          )
      },
      { label: '状态', render: i => badge(INVITE_STATUS[i.status]?.[0] ?? i.status, INVITE_STATUS[i.status]?.[1] ?? 'muted'), cls: 'nowrap' },
      {
        label: '时间',
        render: i => {
          if (i.status === 'used') return h('span', null, group(i) ? '用满于 ' : '使用于 ', timeEl(i.usedAt, ctx.now()), i.usedBotId ? ` · ${i.usedBotId}` : '')
          if (i.status === 'revoked') return h('span', null, `${i.revokedBy ?? '管理员'} 作废于 `, timeEl(i.revokedAt, ctx.now()))
          if (i.status === 'expired') return h('span', null, '过期于 ', timeEl(i.expiresAt, ctx.now()))
          return h('span', null, '到期 ', timeEl(i.expiresAt, ctx.now()))
        }
      },
      {
        label: '操作',
        render: i =>
          i.status === 'pending'
            ? button('作废…', {
                tone: 'danger-outline',
                onclick: async () => {
                  const done = await runAction(ctx, {
                    title: `作废邀请：${who(i)}`,
                    intro: group(i) ? `作废后这个链接立刻不能用了（已经用掉的 ${i.useCount} 个名额不受影响，接入的 bot 还在）。要重新邀请就再生成一个。` : '作废后这个链接立刻不能用了（已经发出去的也一样）。要重新邀请就再生成一个。',
                    confirmLabel: '作废',
                    danger: true,
                    path: `invites/${encodeURIComponent(i.id)}`,
                    method: 'delete',
                    success: '已作废'
                  })
                  if (done) afterChange()
                }
              })
            : h('span', { class: 'muted' }, '—')
      }
    ],
    invites,
    { empty: '还没有邀请', hint: '点上面的「邀请同事…」，生成一个链接发给同事。' }
  )
}
