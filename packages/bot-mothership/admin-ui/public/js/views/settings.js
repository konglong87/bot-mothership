import { reasonField } from '../actions.js'
import { fmtTime, h } from '../dom.js'
import { asyncPanel, badge, button, pageHead } from '../ui.js'
import { peopleTable } from './people.js'
import { CARDS, GROUPS, ITEMS, LINKS, SECTIONS } from './settings-items.js'

/**
 * 设置页（1.1.2）：分 4 组，每一项一行；改动先留在页面上，底部一条保存栏统一保存（先确认「改前 → 改后」，再按项提交）。
 * 后端接口、设置键名、校验、审计都和以前一样：每一项走自己那个 section 的 PATCH settings/<section>（一次一项，一项失败不影响别的项）。
 */

const PEOPLE_INTRO = 'bot 的主人只有一个编号（批准时填的）。这里给他们起个好认的显示名，后台各处显示成「显示名（编号）」；编号不会变。新的主人批准时可以直接填显示名，没填就和编号一样。'
const PAGE_INTRO = '改动存在数据库里，保存后马上生效，不用改配置文件、不用重启；配置文件里的值只是默认值。每次修改都会写进审计（admin.settings.updated），记下改前改后和是哪位管理员。'

const groupOfCard = key => CARDS.find(c => c.key === key).group

export default {
  id: 'settings',
  title: '设置',
  autoRefresh: false,
  mount(ctx, host) {
    let reload = () => {}
    // 页面上的状态：重新加载（保存、恢复默认之后）也不丢
    const drafts = new Map() // id → 控件里的值（数字 / 文字是字符串，开关是 boolean，分段是选项值）
    const errors = new Map() // id → 这一项为什么没保存
    let result = null // 上一次保存的结果（有失败时才留着）：{ saved: [名称], failed: [{ label, message }] }
    let activeGroup = 'team'
    let query = ''
    let reasonText = ''

    const idOf = spec => `${spec.section}:${spec.key}`
    const domId = spec => `setting-${spec.section}-${spec.key}`.replace(/[^a-z0-9-]/gi, '-')

    /** 把一项的接口数据和这里的静态说明合成运行时的一项。 */
    function makeItem(spec, api) {
      const options = spec.options ? spec.options.map(([value, label]) => ({ value, label })) : (api.options ?? null)
      const item = { ...spec, id: idOf(spec), label: api.label, unit: spec.unit ?? api.unit ?? '', min: spec.min ?? api.min, max: spec.max ?? api.max, default: api.default, overridden: api.overridden, options }
      item.initial = item.type === 'number' ? String(api.value) : api.value
      return item
    }
    const optionLabel = (item, v) => item.options?.find(o => o.value === v)?.label ?? v
    /** 控件里的值 → 展示用的文字（确认框、「恢复默认」里写「改前 → 改后」用）。 */
    function show(item, v) {
      if (item.type === 'toggle') return v ? '开' : '关'
      if (item.type === 'segment') return optionLabel(item, v)
      if (item.type === 'number') return `${v} ${item.unit}`.trim()
      return String(v)
    }
    const norm = v => (typeof v === 'string' ? v.trim() : v)
    const current = item => (drafts.has(item.id) ? drafts.get(item.id) : item.initial)
    const isDirty = item => drafts.has(item.id) && norm(drafts.get(item.id)) !== item.initial

    /** 检查一项的草稿。返回 { value } 或 { error }。 */
    function parse(item) {
      const text = norm(current(item))
      if (item.type === 'number') {
        if (!/^-?\d+$/.test(text)) return { error: `${item.label}要是整数（${item.min}～${item.max} ${item.unit}）` }
        const n = Number(text)
        return n < item.min || n > item.max ? { error: `${item.label}要在 ${item.min}～${item.max} ${item.unit}之间` } : { value: n }
      }
      if (item.type === 'text') {
        const length = [...text].length
        return length < item.min || length > item.max ? { error: `团队名要写 ${item.min}～${item.max} 个字` } : { value: text }
      }
      return { value: text }
    }

    function build(data) {
      const items = ITEMS.map(spec => makeItem(spec, data[spec.section].settings.find(s => s.key === spec.key)))
      for (const item of items) if (drafts.has(item.id) && norm(drafts.get(item.id)) === item.initial) drafts.delete(item.id) // 服务端已经是这个值了
      for (const id of [...errors.keys()]) if (!drafts.has(id)) errors.delete(id)
      const valuesOf = section => Object.fromEntries(data[section].settings.map(s => [s.key, s.value]))
      const nodes = new Map() // item.id → { row, errorEl, restoreLink, dirtyTag, control }
      const cardEls = []
      const units = [] // 搜索用：{ el, text, group, nameEl?, descEl?, label?, desc? }
      const navButtons = new Map()
      const panes = new Map()

      // ---------- 保存栏 ----------
      const countEl = h('strong', { class: 'save-count' })
      const reasonInput = h('input', { id: 'settings-reason', name: 'reason', type: 'text', maxlength: 300, autocomplete: 'off', placeholder: '修改理由（可不填）', 'aria-label': '修改理由（可不填）', value: reasonText, oninput: () => (reasonText = reasonInput.value) })
      const bar = h('div', { class: 'save-bar', role: 'group', 'aria-label': '保存修改' }, countEl, h('span', { class: 'save-sep', 'aria-hidden': 'true' }, '·'), reasonInput, h('span', { class: 'save-sep', 'aria-hidden': 'true' }, '·'), button('撤销', { title: '把没保存的改动全部改回去', onclick: () => undo() }), button('保存', { tone: 'primary', small: false, onclick: () => save() }))
      const resultHost = h('div', { class: 'save-result-host' })
      const dock = h('div', { class: 'save-dock' }, resultHost, bar)

      const dirtyItems = () => items.filter(isDirty)

      function paintResult() {
        resultHost.replaceChildren()
        if (!result) return
        const lines = []
        if (result.saved.length) lines.push(h('p', { class: 'save-result-ok' }, `已保存 ${result.saved.length} 项：${result.saved.join('、')}`))
        lines.push(h('p', { class: 'save-result-bad' }, `失败 ${result.failed.length} 项：`, result.failed.map((f, i) => [i ? '；' : '', h('b', null, f.label), `（${f.message}）`])))
        resultHost.append(
          h(
            'div',
            { class: 'save-result', role: 'alert' },
            h('div', { class: 'save-result-body' }, lines),
            button('知道了', {
              onclick: () => {
                result = null
                paintResult()
                paintBar()
              }
            })
          )
        )
      }

      function paintBar() {
        const dirty = dirtyItems()
        bar.hidden = dirty.length === 0
        dock.hidden = dirty.length === 0 && !result
        countEl.textContent = `改了 ${dirty.length} 项`
        for (const g of GROUPS) navButtons.get(g.key).querySelector('.nav-dirty').hidden = !dirty.some(i => groupOfCard(i.card) === g.key)
      }

      // ---------- 每一行 ----------
      function paintRow(item) {
        const n = nodes.get(item.id)
        const dirty = isDirty(item)
        const err = errors.get(item.id)
        n.row.classList.toggle('dirty', dirty)
        n.row.classList.toggle('failed', Boolean(err))
        n.dirtyTag.hidden = !dirty
        n.errorEl.hidden = !err
        n.errorEl.textContent = err ?? ''
        n.restoreLink.hidden = !item.overridden
        n.control.input?.setAttribute('aria-invalid', err ? 'true' : 'false')
      }

      function onEdit(item, value) {
        if (norm(value) === item.initial) drafts.delete(item.id)
        else drafts.set(item.id, value)
        errors.delete(item.id)
        paintRow(item)
        paintBar()
      }

      function makeControl(item) {
        const id = domId(item)
        const start = current(item)
        if (item.type === 'toggle') {
          const input = h('input', { id, name: item.key, type: 'checkbox', role: 'switch' })
          input.checked = Boolean(start)
          const text = h('span', { class: 'switch-text' }, input.checked ? '开' : '关')
          input.addEventListener('change', () => {
            text.textContent = input.checked ? '开' : '关'
            onEdit(item, input.checked)
          })
          return {
            el: h('label', { class: 'switch', for: id }, input, h('span', { class: 'switch-track', 'aria-hidden': 'true' }), text),
            input,
            write: v => {
              input.checked = Boolean(v)
              text.textContent = input.checked ? '开' : '关'
            },
            focus: () => input.focus()
          }
        }
        if (item.type === 'segment') {
          const set = (v, fire) => {
            for (const b of buttons) b.setAttribute('aria-checked', String(b.dataset.value === v))
            if (fire) onEdit(item, v)
          }
          const buttons = item.options.map(o => h('button', { type: 'button', role: 'radio', class: 'seg-btn', 'data-value': o.value, 'aria-checked': String(o.value === start), onclick: () => set(o.value, true) }, o.label))
          return { el: h('div', { class: 'segmented', role: 'radiogroup', 'data-key': item.key, 'aria-labelledby': `${id}-name` }, buttons), write: v => set(v, false), focus: () => buttons[0].focus() }
        }
        const input = h('input', { id, name: item.key, type: 'text', autocomplete: 'off', class: `setting-input${item.type === 'text' ? ' wide' : ''}`, value: String(start), 'aria-describedby': `${id}-desc` })
        if (item.type === 'number') input.setAttribute('inputmode', 'numeric')
        if (item.type === 'text') {
          input.setAttribute('maxlength', '60')
          if (item.placeholder) input.setAttribute('placeholder', item.placeholder)
        }
        input.addEventListener('input', () => onEdit(item, input.value))
        return { el: h('span', { class: 'set-input-wrap' }, input, item.type === 'number' && item.unit ? h('span', { class: 'set-unit' }, item.unit) : null), input, write: v => (input.value = String(v)), focus: () => input.focus() }
      }

      function metaText(item) {
        if (item.type === 'number') return `默认 ${item.default} ${item.unit} · 范围 ${item.min}～${item.max}`
        if (item.type === 'text') return `默认「${item.default}」 · ${item.min}～${item.max} 个字`
        if (item.type === 'toggle') return `默认 ${item.default ? '开' : '关'}`
        return `默认「${optionLabel(item, item.default)}」`
      }

      function makeRow(item) {
        const id = domId(item)
        const control = makeControl(item)
        const nameEl = h('label', { class: 'set-name', id: `${id}-name`, for: id }, item.label)
        const descEl = h('p', { class: 'set-desc', id: `${id}-desc` }, item.desc)
        const errorEl = h('p', { class: 'set-error', role: 'alert', hidden: true })
        const dirtyTag = h('span', { class: 'badge info dirty-tag', title: '改了，还没保存', hidden: true }, '未保存')
        const restoreLink = h('button', { type: 'button', class: 'link-btn restore-link', title: `恢复成 ${show(item, item.default)}`, hidden: true, onclick: () => restore([item], `恢复默认：${item.label}`) }, '恢复默认')
        const row = h(
          'div',
          { class: `setting-row${item.overridden ? ' overridden' : ''}`, 'data-key': item.key, 'data-section': item.section },
          h('div', { class: 'set-main' }, nameEl, descEl, errorEl),
          h('div', { class: 'set-side' }, h('div', { class: 'set-control' }, control.el), h('div', { class: 'set-meta' }, h('span', { class: 'muted' }, metaText(item)), item.overridden ? badge('已修改', 'warn', '和默认值不一样') : null, dirtyTag, restoreLink))
        )
        nodes.set(item.id, { row, errorEl, restoreLink, dirtyTag, control })
        units.push({ el: row, text: `${item.label} ${item.desc}`, group: groupOfCard(item.card), nameEl, descEl, label: item.label, desc: item.desc })
        paintRow(item)
        return row
      }

      // ---------- 卡片 ----------
      function makeCard(card) {
        if (card.custom) {
          const el = h('section', { class: 'setting-group', 'data-card': card.key }, h('div', { class: 'card-head' }, h('h3', null, card.title)), h('p', { class: 'setting-summary' }, PEOPLE_INTRO), peopleTable(ctx, data.people, () => reload({ silent: true })))
          units.push({ el, text: `${card.title} ${PEOPLE_INTRO}`, group: card.group })
          return el
        }
        const cardItems = items.filter(i => i.card === card.key)
        const values = Object.assign({}, ...[...new Set(cardItems.map(i => i.section))].map(valuesOf))
        const restoreCard = cardItems.length > 1 ? h('button', { type: 'button', class: 'link-btn card-restore', hidden: !cardItems.some(i => i.overridden), onclick: () => restore(cardItems.filter(i => i.overridden), `恢复本卡默认：${card.title}`) }, '恢复本卡默认') : null
        const el = h('section', { class: 'setting-group', 'data-card': card.key }, h('div', { class: 'card-head' }, h('h3', null, card.title), restoreCard), card.summary ? h('p', { class: 'setting-summary' }, card.summary(values, data)) : null, cardItems.map(makeRow))
        cardEls.push(el)
        return el
      }

      // ---------- 目录、分组、搜索 ----------
      const nav = h('nav', { class: 'settings-nav', role: 'tablist', 'aria-label': '设置分组' })
      for (const g of GROUPS) {
        const b = h('button', { type: 'button', role: 'tab', class: 'settings-nav-item', 'data-group': g.key, onclick: () => pickGroup(g.key) }, g.title, h('span', { class: 'nav-count', hidden: true }), h('span', { class: 'nav-dirty', hidden: true, title: '这一组里有没保存的改动' }))
        navButtons.set(g.key, b)
        nav.append(b)
        const body =
          g.key === 'links'
            ? LINKS.map(l => {
                const el = h('a', { class: 'link-card', href: l.href }, h('strong', null, l.title), h('span', { class: 'muted' }, l.desc), h('span', { class: 'link-go', 'aria-hidden': 'true' }, '›'))
                units.push({ el, text: `${l.title} ${l.desc}`, group: 'links' })
                return el
              })
            : CARDS.filter(c => c.group === g.key).map(makeCard)
        panes.set(g.key, h('div', { class: 'settings-pane', role: 'tabpanel', 'data-pane': g.key, hidden: true }, body))
      }

      const emptyEl = h('p', { class: 'settings-empty empty', hidden: true }, '没有找到匹配的设置项。试试换个词，比如「唤醒」「保留」「上限」。')
      const searchInput = h('input', { id: 'settings-search', name: 'q', type: 'search', autocomplete: 'off', placeholder: '搜索设置：按名称和说明', value: query })
      searchInput.addEventListener('input', () => {
        query = searchInput.value
        applyView(true)
      })

      function highlight(el, text, q) {
        el.replaceChildren()
        const at = q ? text.toLowerCase().indexOf(q) : -1
        if (at < 0) el.append(text)
        else el.append(text.slice(0, at), h('mark', null, text.slice(at, at + q.length)), text.slice(at + q.length))
      }

      /** 没搜索时只显示当前分组；搜索时显示所有有命中的分组，每组只留命中的项，第一个命中的滚动到视野里。 */
      function applyView(scroll) {
        const q = query.trim().toLowerCase()
        const counts = new Map(GROUPS.map(g => [g.key, 0]))
        let first = null
        for (const u of units) {
          const hit = !q || u.text.toLowerCase().includes(q)
          u.el.hidden = !hit
          u.el.classList.toggle('hit', Boolean(q) && hit)
          if (u.nameEl) {
            highlight(u.nameEl, u.label, q && hit ? q : '')
            highlight(u.descEl, u.desc, q && hit ? q : '')
          }
          if (q && hit) {
            counts.set(u.group, counts.get(u.group) + 1)
            first ??= u.el
          }
        }
        for (const el of cardEls) el.hidden = Boolean(q) && !units.some(u => !u.el.hidden && el.contains(u.el))
        for (const g of GROUPS) {
          const n = counts.get(g.key)
          const b = navButtons.get(g.key)
          const selected = !q && g.key === activeGroup
          panes.get(g.key).hidden = q ? n === 0 : g.key !== activeGroup
          b.setAttribute('aria-selected', String(selected))
          b.classList.toggle('active', selected)
          b.classList.toggle('no-hit', Boolean(q) && n === 0)
          const count = b.querySelector('.nav-count')
          count.hidden = !q || n === 0
          count.textContent = q && n ? String(n) : ''
        }
        emptyEl.hidden = !q || first !== null
        if (scroll && first) first.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
      }

      function pickGroup(key) {
        activeGroup = key
        query = ''
        searchInput.value = ''
        applyView(false)
      }

      // ---------- 撤销 / 保存 / 恢复默认 ----------
      function undo() {
        drafts.clear()
        errors.clear()
        result = null
        reasonText = ''
        reasonInput.value = ''
        for (const item of items) {
          nodes.get(item.id).control.write(item.initial)
          paintRow(item)
        }
        paintResult()
        paintBar()
      }

      /** 「改前 → 改后」清单（保存和恢复默认的确认框共用）。 */
      const changeList = rows => h('ul', { class: 'change-list' }, rows.map(r => h('li', { 'data-key': r.key }, h('b', null, r.label), '：', h('span', { class: 'from' }, r.from), ' → ', h('span', { class: 'to' }, r.to))))

      async function save() {
        const list = dirtyItems()
        if (!list.length) return
        let bad = null
        for (const item of list) {
          const p = parse(item)
          if (p.error) {
            errors.set(item.id, p.error)
            bad ??= item
          } else errors.delete(item.id)
          paintRow(item)
        }
        if (bad) {
          nodes.get(bad.id).control.focus()
          return
        }
        const reason = reasonInput.value.trim()
        const done = await ctx.openDialog({
          title: '确认保存',
          intro: `改了 ${list.length} 项。确认后马上生效，每一项都写进审计（admin.settings.updated）${reason ? `，理由：${reason}` : ''}。`,
          content: changeList(list.map(i => ({ key: i.key, label: i.label, from: show(i, i.initial), to: show(i, norm(current(i))) }))),
          confirmLabel: `确认保存（${list.length} 项）`,
          submit: () => submitAll(list, reason)
        })
        if (!done) return
        const { saved, failed } = done.result
        for (const item of saved) drafts.delete(item.id)
        for (const f of failed) errors.set(f.item.id, f.message)
        result = failed.length ? { saved: saved.map(i => i.label), failed: failed.map(f => ({ label: f.item.label, message: f.message })) } : null
        if (!failed.length) {
          reasonText = ''
          ctx.toast(`已保存（${saved.length} 项），马上生效`)
        } else if (saved.length) ctx.toast(`部分保存：成功 ${saved.length} 项，失败 ${failed.length} 项，请看标红的项`)
        else ctx.toast('没有保存成功，请看标红的项')
        ctx.refreshOverview?.()?.catch?.(() => {})
        reload({ silent: true })
      }

      /** 一项一项提交（按页面上的顺序）；一项失败，别的照常提交，已经成功的不回滚。 */
      async function submitAll(list, reason) {
        const saved = []
        const failed = []
        for (const item of list) {
          try {
            await ctx.api.patch(`settings/${item.section}`, { values: { [item.key]: parse(item).value }, ...(reason ? { reason } : {}) })
            saved.push(item)
          } catch (e) {
            failed.push({ item, message: e?.message ?? String(e) })
          }
        }
        return { saved, failed }
      }

      /** 恢复默认：单项或一整张卡片里改过的项；确认框里写「当前 → 默认」，理由可不填。 */
      async function restore(list, title) {
        if (!list.length) return
        const done = await ctx.openDialog({
          title,
          intro: `恢复成默认值（配置文件里的值，没配置就是内置的），马上生效，写进审计（admin.settings.updated）。${list.map(i => i.restoreNote ?? '').join('')}`,
          content: changeList(list.map(i => ({ key: i.key, label: i.label, from: show(i, i.initial), to: show(i, i.default) }))),
          fields: [reasonField()],
          confirmLabel: '恢复默认',
          submit: async values => {
            const reason = values.reason ? { reason: values.reason } : {}
            let changed = 0
            for (const section of [...new Set(list.map(i => i.section))]) {
              const mine = list.filter(i => i.section === section)
              const all = ITEMS.filter(s => s.section === section).length === mine.length
              const kind = SECTIONS[section].resetKind
              let r
              if (kind === 'keys') r = await ctx.api.post(`settings/${section}/reset`, { keys: mine.map(i => i.key), ...reason })
              else if (kind === 'join' && !all) r = await ctx.api.patch(`settings/${section}`, { values: Object.fromEntries(mine.map(i => [i.key, null])), ...reason })
              else r = await ctx.api.post(`settings/${section}/reset`, reason)
              changed += r.changed?.length ?? 0
            }
            return changed
          }
        })
        if (!done) return
        for (const item of list) {
          drafts.delete(item.id)
          errors.delete(item.id)
        }
        ctx.toast(done.result ? `已恢复默认（${done.result} 项）` : '本来就是默认值')
        ctx.refreshOverview?.()?.catch?.(() => {})
        reload({ silent: true })
      }

      const updated = Object.values(data)
        .filter(d => d?.updatedAt)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
      const page = h(
        'div',
        { class: 'settings-page' },
        pageHead({ title: '设置', intro: PAGE_INTRO, actions: h('a', { class: 'btn small', href: '#/audit/settings', title: '去审计页，只看设置的改动' }, '修改历史') }),
        h('div', { class: 'settings-toolbar' }, h('label', { class: 'sr-only', for: 'settings-search' }, '搜索设置'), searchInput),
        h('div', { class: 'settings-layout' }, nav, h('div', { class: 'settings-main' }, emptyEl, [...panes.values()], h('p', { class: 'muted small-text settings-updated' }, updated ? `最近一次修改：${updated.updatedBy} · ${fmtTime(updated.updatedAt)}` : '还没有人改过，现在用的都是默认值。'))),
        dock
      )
      applyView(false)
      paintResult()
      paintBar()
      return page
    }

    reload = asyncPanel(host, async () => {
      const [limits, newBot, viewing, diagnostics, wake, promptLog, join, branding, { people }] = await Promise.all([ctx.api.get('settings/limits'), ctx.api.get('settings/new-bot'), ctx.api.get('settings/viewing'), ctx.api.get('settings/diagnostics'), ctx.api.get('settings/wake'), ctx.api.get('settings/prompt-log'), ctx.api.get('settings/join'), ctx.api.get('settings/branding'), ctx.api.get('people')])
      return build({ limits, 'new-bot': newBot, viewing, diagnostics, wake, 'prompt-log': promptLog, join, branding, people })
    })
    return { refresh: opts => reload(opts) }
  }
}
