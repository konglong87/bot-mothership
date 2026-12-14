import { clear, h, timeEl } from '../dom.js'
import { badge, button, errorPanel, pageHead } from '../ui.js'
import { flowGraph } from './task-template-flow.js'
import { ARTIFACT_LABEL, GATE_LABEL, LIMITS, ROLE_LABEL, blankStep, checkDraft, diffDrafts, toDraft, toTemplate } from './task-template-model.js'

/**
 * 流程模板的编辑页（#/task-templates/<编号>，新建是 #/task-templates/new）：左边表单，右边实时流程图（窄屏上下排）。
 *   左：名称、编号、说明；步骤列表（每步一行：名称、编号、角色、产物、必需、关卡、按仓库拆、要等；可拖动、也有上移 / 下移 / 删除）；加一步。
 *   右：按「要等」分层画的流程图，人工关卡用菱形和黄色标出来，按仓库拆的步骤用两个示例仓库展开成两路。
 *   不合法的地方在那一行下面标红；还有错误就不能保存。
 *   底部保存栏（有改动才出现）：「改了 N 项 · 修改理由（可不填）· 撤销 · 保存」；点保存先弹确认框，列出改前 → 改后，确认后才提交。
 *   409（别人刚改过）：提示「别人刚改过，请刷新再改」，并给一个「刷新」按钮（会丢掉你没保存的修改）。
 */

const clone = d => ({ ...d, steps: d.steps.map(s => ({ ...s, after: [...s.after] })) })
const enc = encodeURIComponent

function segmented(options, value, onChange, label) {
  let current = value
  const buttons = options.map(([v, text]) => h('button', { type: 'button', role: 'radio', class: 'seg-btn', 'data-value': v, 'aria-checked': String(v === current), onclick: () => set(v, true) }, text))
  const el = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label }, buttons)
  function set(v, emit) {
    current = v
    for (const b of buttons) b.setAttribute('aria-checked', String(b.dataset.value === v))
    if (emit) onChange(v)
  }
  return { el, set }
}

function switchEl(text, checked, onChange, name) {
  const input = h('input', { type: 'checkbox', 'data-field': name, ...(checked ? { checked: true } : {}) })
  input.checked = checked
  input.addEventListener('change', () => onChange(input.checked))
  return { el: h('label', { class: 'switch' }, input, h('span', { class: 'switch-track', 'aria-hidden': 'true' }), h('span', null, text)), input }
}

const optionList = (ids, labels) => ids.map(id => h('option', { value: id }, `${labels[id] ?? id}`))

export function mountTemplateEditor(ctx, host, arg) {
  const isNew = arg === 'new'
  const root = h('div', { class: 'tpl-edit' })
  host.replaceChildren(root)
  root.append(h('p', { class: 'loading', role: 'status' }, '加载中…'))
  let disposed = false
  load()
  return { refresh: () => {}, dispose: () => void (disposed = true) }

  async function load() {
    let data
    try {
      data = await ctx.api.get('task-templates')
    } catch (error) {
      if (!disposed) clear(root).append(errorPanel(error, load))
      return
    }
    if (disposed) return
    const found = isNew ? null : data.templates.find(t => t.id === arg)
    if (!isNew && !found) {
      clear(root).append(h('div', { class: 'error-panel', role: 'alert' }, h('p', null, `没有流程模板「${arg}」（可能刚被删除了）`), h('a', { class: 'btn small', href: '#/task-templates' }, '回到模板列表')))
      return
    }
    build(data, found)
  }

  function build(data, found) {
    const roles = data.roles?.length ? data.roles : Object.keys(ROLE_LABEL)
    const takenIds = isNew ? new Set(data.templates.map(t => t.id)) : undefined
    const artifacts = data.artifacts?.length ? data.artifacts : Object.keys(ARTIFACT_LABEL)
    const meta = { builtin: !!found?.builtin, modified: !!found?.modified, enabled: found ? found.enabled : true, updatedAt: found?.updatedAt ?? null, updatedBy: found?.updatedBy ?? null, base: found ? (found.updatedAt ?? null) : null }
    const orig = found ? toDraft(found) : { id: '', name: '', description: '', steps: [blankStep([])] }
    let draft = clone(orig)
    let serverProblems = []
    let conflict = false
    let touched = !isNew // 新建页一打开不要满屏红字：动了才开始检查
    let dragFrom = null
    const rows = new Map() // uid → { el, err, inputs, chipText }

    // ---------- 头部 ----------
    const back = h('a', { class: 'btn small', href: '#/task-templates', onclick: onBack }, '← 返回列表')
    const tags = h('div', { class: 'tpl-tags' }, isNew ? badge('新建', 'info') : [meta.builtin ? badge(meta.modified ? '已修改' : '内置', meta.modified ? 'warn' : 'info') : badge('自建', 'ok'), meta.enabled ? badge('启用中', 'ok') : badge('已停用', 'bad')])
    const stamp = !isNew && meta.updatedAt ? h('span', { class: 'muted small-text' }, '最近由 ', h('strong', null, meta.updatedBy ?? '?'), ' ', timeEl(meta.updatedAt), ' 修改') : null

    // ---------- 基本信息 ----------
    const errs = {}
    const errEl = key => (errs[key] = h('small', { class: 'tpl-error', 'data-error': key, role: 'alert' }))
    const nameInput = h('input', { id: 'tpl-name', type: 'text', autocomplete: 'off', placeholder: '例如：B 端需求', 'data-field': 'name' })
    nameInput.value = draft.name
    const idInput = h('input', { id: 'tpl-id', type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: '例如：b-feature', 'data-field': 'id', ...(isNew ? {} : { readonly: true }) })
    idInput.value = draft.id
    const descInput = h('textarea', { id: 'tpl-desc', rows: 2, placeholder: '这个模板适合什么事（选填，最多 200 字）', 'data-field': 'description' })
    descInput.value = draft.description
    nameInput.addEventListener('input', () => ((draft.name = nameInput.value), edited()))
    idInput.addEventListener('input', () => ((draft.id = idInput.value.trim()), edited()))
    descInput.addEventListener('input', () => ((draft.description = descInput.value), edited()))
    const basic = h(
      'section',
      { class: 'panel tpl-basic' },
      h('div', { class: 'panel-head' }, h('h2', null, '基本信息')),
      h('div', { class: 'tpl-basic-grid' }, h('div', { class: 'field' }, h('label', { for: 'tpl-name' }, '模板名称', h('b', { class: 'req' }, ' *')), nameInput, errEl('name')), h('div', { class: 'field' }, h('label', { for: 'tpl-id' }, '编号', h('b', { class: 'req' }, ' *')), idInput, isNew ? h('small', { class: 'muted' }, '小写字母、数字、连字符，2～40 个字符；建好以后不能改') : h('small', { class: 'muted' }, '编号建好以后不能改（想换编号，请「复制」成新模板）'), errEl('id'))),
      h('div', { class: 'field' }, h('label', { for: 'tpl-desc' }, '说明'), descInput, errEl('description'))
    )

    // ---------- 步骤 ----------
    const list = h('div', { class: 'tpl-steps', role: 'list' })
    const stepsErr = errEl('steps')
    const stepCount = h('span', { class: 'muted' })
    const addBtn = h('button', { type: 'button', class: 'btn small', onclick: addStep }, '＋ 加一步')
    const stepsPanel = h('section', { class: 'panel tpl-steps-panel' }, h('div', { class: 'panel-head' }, h('h2', null, '步骤'), h('div', { class: 'panel-actions' }, stepCount)), h('p', { class: 'muted small-text intro' }, '按顺序排。「要等」只能选排在前面的步骤，所以不会绕成圈；拖动左边的手柄、或用 ↑ ↓ 换顺序。'), stepsErr, list, h('div', { class: 'tpl-add' }, addBtn))

    function buildRow(s, i) {
      const refs = { chipText: new Map(), inputs: {} }
      const handle = h('button', { type: 'button', class: 'tpl-handle', draggable: 'true', title: '按住拖动换顺序', 'aria-label': `拖动步骤 ${i + 1} 换顺序` }, '⠿')
      const title = h('input', { type: 'text', class: 'tpl-in-title', autocomplete: 'off', placeholder: '步骤名称', 'aria-label': `步骤 ${i + 1} 的名称`, 'data-field': 'title' })
      title.value = s.title
      const id = h('input', { type: 'text', class: 'tpl-in-id', autocomplete: 'off', spellcheck: 'false', placeholder: '编号', 'aria-label': `步骤 ${i + 1} 的编号`, 'data-field': 'id' })
      id.value = s.id
      const role = h('select', { 'aria-label': `步骤 ${i + 1} 的角色`, 'data-field': 'role' }, optionList(roles, ROLE_LABEL))
      role.value = s.role
      const artifact = h('select', { 'aria-label': `步骤 ${i + 1} 的产物`, 'data-field': 'artifact' }, optionList(artifacts, ARTIFACT_LABEL))
      artifact.value = s.artifact
      refs.inputs = { title, id, role, artifact }
      title.addEventListener('input', () => {
        s.title = title.value
        paintChipText()
        edited()
      })
      id.addEventListener('input', () => {
        const old = s.id
        s.id = id.value.trim()
        for (const o of draft.steps) o.after = o.after.map(a => (a === old ? s.id : a)) // 别的步骤「要等」的它跟着改名
        paintChipText()
        edited()
      })
      role.addEventListener('change', () => ((s.role = role.value), edited()))
      artifact.addEventListener('change', () => ((s.artifact = artifact.value), edited()))
      const required = switchEl('必需', s.required, v => ((s.required = v), edited()), 'required')
      const perRepo = switchEl('按仓库拆', s.perRepo, v => ((s.perRepo = v), edited()), 'perRepo')
      const gate = segmented(Object.entries(GATE_LABEL), s.gate, v => ((s.gate = v), edited()), `步骤 ${i + 1} 的关卡`)
      const up = h('button', { type: 'button', class: 'btn small', title: '上移', 'aria-label': `步骤 ${i + 1} 上移`, 'data-act': 'up', disabled: i === 0, onclick: () => moveStep(i, i - 1) }, '↑')
      const down = h('button', { type: 'button', class: 'btn small', title: '下移', 'aria-label': `步骤 ${i + 1} 下移`, 'data-act': 'down', disabled: i === draft.steps.length - 1, onclick: () => moveStep(i, i + 2) }, '↓')
      const del = h('button', { type: 'button', class: 'btn small danger', title: '删除这一步', 'aria-label': `删除步骤 ${i + 1}`, 'data-act': 'delete', disabled: draft.steps.length <= 1, onclick: () => removeStep(i) }, '删除')
      const chips = h('div', { class: 'tpl-after', 'data-field': 'after' })
      if (i === 0) chips.append(h('span', { class: 'muted small-text' }, '第一步，没有可等的步骤'))
      for (const prev of draft.steps.slice(0, i)) {
        const input = h('input', { type: 'checkbox', 'data-target': prev.uid })
        input.checked = s.after.includes(prev.id)
        const text = h('span', null, prev.title || prev.id)
        refs.chipText.set(prev.uid, text)
        input.addEventListener('change', () => {
          const target = draft.steps.find(x => x.uid === prev.uid)
          s.after = input.checked ? [...s.after.filter(a => a !== target.id), target.id] : s.after.filter(a => a !== target.id)
          edited()
        })
        chips.append(h('label', { class: 'check chip' }, input, text))
      }
      const err = h('div', { class: 'tpl-step-error', role: 'alert' })
      const el = h(
        'div',
        { class: 'tpl-step', role: 'listitem', 'data-uid': s.uid, 'data-index': i },
        h('div', { class: 'tpl-step-head' }, handle, h('span', { class: 'tpl-step-no' }, String(i + 1)), title, id, h('div', { class: 'tpl-step-btns' }, up, down, del)),
        h('div', { class: 'tpl-step-body' }, h('label', { class: 'tpl-mini-field' }, h('span', null, '角色'), role), h('label', { class: 'tpl-mini-field' }, h('span', null, '产物'), artifact), required.el, perRepo.el, h('div', { class: 'tpl-mini-field' }, h('span', null, '关卡'), gate.el)),
        h('div', { class: 'tpl-step-after' }, h('span', { class: 'tpl-mini-label' }, '要等'), chips),
        err
      )
      // 拖动：手柄开始拖，落在哪一行的上半 / 下半就插在它前 / 后
      handle.addEventListener('dragstart', e => {
        dragFrom = draft.steps.indexOf(s)
        el.classList.add('dragging')
        try {
          e.dataTransfer?.setData('text/plain', s.uid)
          if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
        } catch {
          /* 有的环境不让写 */
        }
      })
      handle.addEventListener('dragend', clearDrag)
      el.addEventListener('dragover', e => {
        if (dragFrom === null) return
        e.preventDefault()
        const r = el.getBoundingClientRect()
        const after = typeof e.clientY === 'number' && r.height > 0 && e.clientY > r.top + r.height / 2
        for (const x of list.children) x.classList.remove('drop-before', 'drop-after')
        el.classList.add(after ? 'drop-after' : 'drop-before')
      })
      el.addEventListener('drop', e => {
        if (dragFrom === null) return
        e.preventDefault()
        const r = el.getBoundingClientRect()
        const after = typeof e.clientY === 'number' && r.height > 0 && e.clientY > r.top + r.height / 2
        const to = draft.steps.indexOf(s) + (after ? 1 : 0)
        const from = dragFrom
        clearDrag()
        moveStep(from, to)
      })
      refs.el = el
      refs.err = err
      refs.chips = chips
      return refs
    }

    function clearDrag() {
      dragFrom = null
      for (const x of list.children) x.classList.remove('dragging', 'drop-before', 'drop-after')
    }

    function paintChipText() {
      for (const r of rows.values()) for (const [uid, span] of r.chipText) span.textContent = draft.steps.find(x => x.uid === uid)?.title || draft.steps.find(x => x.uid === uid)?.id || ''
    }

    /** 人改了什么：先把服务端上一次说的问题清掉（那是针对旧内容的），再重新检查、重画。 */
    function edited() {
      touched = true
      serverProblems = []
      derive()
    }

    function rebuildSteps(focusUid, quiet = false) {
      rows.clear()
      clear(list)
      draft.steps.forEach((s, i) => {
        const r = buildRow(s, i)
        rows.set(s.uid, r)
        list.append(r.el)
      })
      if (focusUid) rows.get(focusUid)?.inputs.title.focus()
      if (quiet) derive()
      else edited()
    }

    /** 顺序变了以后，「要等」只能指向前面的步骤：不再在前面的去掉，并告诉人。 */
    function pruneAfter() {
      let removed = 0
      draft.steps.forEach((s, i) => {
        const keep = s.after.filter(a => draft.steps.slice(0, i).some(x => x.id === a))
        removed += s.after.length - keep.length
        s.after = keep
      })
      if (removed) ctx.toast?.(`有 ${removed} 个「要等」不再指向前面的步骤，已经去掉`)
    }

    function moveStep(from, to) {
      if (from < 0 || from >= draft.steps.length) return
      const next = Math.max(0, Math.min(draft.steps.length, to))
      const [m] = draft.steps.splice(from, 1)
      draft.steps.splice(from < next ? next - 1 : next, 0, m)
      pruneAfter()
      rebuildSteps()
    }

    function removeStep(i) {
      if (draft.steps.length <= 1) return
      const [gone] = draft.steps.splice(i, 1)
      for (const s of draft.steps) s.after = s.after.filter(a => a !== gone.id)
      rebuildSteps()
    }

    function addStep() {
      if (draft.steps.length >= LIMITS.stepsMax) return
      const s = blankStep(draft.steps)
      draft.steps.push(s)
      rebuildSteps(s.uid)
    }

    // ---------- 右边：实时流程图 ----------
    const graphHost = h('div', { class: 'tpl-graph-wrap' })
    const preview = h(
      'aside',
      { class: 'panel tpl-preview' },
      h('div', { class: 'panel-head' }, h('h2', null, '流程图（实时）')),
      graphHost,
      h('p', { class: 'muted small-text tpl-legend' }, h('span', { class: 'tpl-key human' }, '◆'), ' 人工确认关卡　', h('span', { class: 'tpl-key optional' }, '┄'), ' 可选步骤　按仓库拆的步骤用两个示例仓库展开成两路。')
    )

    // ---------- 保存栏 ----------
    // 和设置页（1.1.3）同一套：底部 .save-dock，里面是「改了 N 项 · 理由 · 撤销 · 保存」，出问题的提示放在它上面的 .save-result
    const reason = h('input', { id: 'tpl-reason', name: 'reason', type: 'text', maxlength: 300, autocomplete: 'off', placeholder: '修改理由（可不填）', 'aria-label': '修改理由（可不填）' })
    const countEl = h('strong', { class: 'save-count' })
    const barMsg = h('span', { class: 'tpl-bar-msg save-result-bad', role: 'status' })
    const undoBtn = button('撤销', { title: '把没保存的改动全部改回去', onclick: undo })
    const saveBtn = h('button', { type: 'button', class: 'btn primary', 'data-act': 'save', onclick: save }, '保存')
    const sep = () => h('span', { class: 'save-sep', 'aria-hidden': 'true' }, '·')
    const bar = h('div', { class: 'save-bar', role: 'group', 'aria-label': '保存修改' }, countEl, sep(), reason, barMsg, sep(), undoBtn, saveBtn)
    const resultHost = h('div', { class: 'save-result-host' })
    const dock = h('div', { class: 'save-dock', hidden: true }, resultHost, bar)

    const layout = h('div', { class: 'tpl-layout' }, h('div', { class: 'tpl-left' }, basic, stepsPanel), preview)
    clear(root).append(
      pageHead({ title: isNew ? '新建流程模板' : `编辑流程模板：${found.name}`, intro: isNew ? '先填名称和编号，再一步一步加。保存时母舰会再检查一遍。' : '改完底部会出现保存栏；保存前会让你确认改前 → 改后。已经交了计划的任务不受影响，只有之后新提交的计划才用新的内容。', actions: back }),
      h('div', { class: 'tpl-edit-meta' }, tags, stamp),
      layout,
      dock
    )

    // ---------- 校验、保存栏、图 ----------
    function changes() {
      const items = diffDrafts(orig, draft)
      if (isNew && draft.id) items.unshift({ key: 'id', label: '编号', before: '', after: draft.id })
      return items
    }
    const allProblems = () => {
      if (!touched) return []
      const seen = new Set()
      return [...checkDraft(draft, { roles, artifacts, requireId: isNew, takenIds }), ...serverProblems].filter(p => (seen.has(`${p.path}|${p.message}`) ? false : seen.add(`${p.path}|${p.message}`)))
    }

    function derive() {
      const problems = allProblems()
      for (const e of Object.values(errs)) e.textContent = ''
      for (const r of rows.values()) {
        r.err.textContent = ''
        for (const input of Object.values(r.inputs)) input.removeAttribute('aria-invalid')
        r.chips.removeAttribute('aria-invalid')
        r.el.classList.remove('invalid')
      }
      const perRow = new Map()
      for (const p of problems) {
        const m = /^steps\.(\d+)\.(\w+)$/.exec(p.path)
        if (m) {
          const s = draft.steps[Number(m[1])]
          if (!s) continue
          const list = perRow.get(s.uid) ?? []
          list.push(p.message)
          perRow.set(s.uid, list)
          const r = rows.get(s.uid)
          if (r) {
            r.el.classList.add('invalid')
            if (r.inputs[m[2]]) r.inputs[m[2]].setAttribute('aria-invalid', 'true')
            if (m[2] === 'after') r.chips.setAttribute('aria-invalid', 'true')
          }
        } else if (errs[p.path]) errs[p.path].textContent = errs[p.path].textContent ? `${errs[p.path].textContent}；${p.message}` : p.message
      }
      for (const [uid, msgs] of perRow) rows.get(uid).err.textContent = msgs.join('；')
      nameInput.toggleAttribute('aria-invalid', !!errs.name.textContent)
      idInput.toggleAttribute('aria-invalid', !!errs.id.textContent)
      stepCount.textContent = `${draft.steps.length} / ${LIMITS.stepsMax}`
      addBtn.disabled = draft.steps.length >= LIMITS.stepsMax
      clear(graphHost).append(flowGraph(draft.steps))
      paintBar(problems)
    }

    function paintBar(problems = allProblems()) {
      const n = changes().length
      dock.hidden = n === 0 && !conflict
      countEl.textContent = `改了 ${n} 项`
      saveBtn.disabled = n === 0 || problems.length > 0
      saveBtn.title = problems.length ? `还有 ${problems.length} 处不合法，改好才能保存` : ''
      barMsg.textContent = problems.length ? `还有 ${problems.length} 处不合法，不能保存` : ''
      resultHost.replaceChildren()
      if (conflict) resultHost.append(h('div', { class: 'save-result', role: 'alert' }, h('div', { class: 'save-result-body' }, h('p', { class: 'save-result-bad' }, '别人刚改过，请刷新再改（你这次的修改没有保存）')), button('刷新', { tone: 'primary', title: '载入别人改过的版本（会丢掉你没保存的修改）', onclick: () => load() })))
    }

    async function undo() {
      if (changes().length === 0 && !conflict) return
      const done = await ctx.openDialog({ title: '撤销所有修改？', intro: '这一页没保存的修改都会丢掉，回到打开时的样子。', confirmLabel: '撤销修改', danger: true, submit: async () => true })
      if (!done) return
      draft = clone(orig)
      serverProblems = []
      conflict = false
      touched = !isNew
      nameInput.value = draft.name
      idInput.value = draft.id
      descInput.value = draft.description
      reason.value = ''
      rebuildSteps(undefined, true)
    }

    /** 「改前 → 改后」清单（样式和设置页的确认框一样）。 */
    function diffList(items) {
      return h('ul', { class: 'change-list' }, items.map(i => h('li', { 'data-key': i.key }, h('b', null, i.label), i.before !== '' || i.after !== '' ? '：' : null, i.before !== '' ? [h('span', { class: 'from' }, i.before), ' → '] : null, i.after !== '' ? h('span', { class: 'to' }, i.after) : i.before !== '' ? h('span', { class: 'to' }, '（删除）') : null)))
    }

    async function save() {
      const problems = allProblems()
      if (problems.length || changes().length === 0) return paintBar(problems)
      const items = changes()
      const done = await ctx.openDialog({
        title: isNew ? '确认创建' : '确认保存',
        intro: isNew ? `创建「${draft.name}」（${draft.id}）。确认后马上生效，写进审计（admin.settings.updated）${reason.value.trim() ? `，理由：${reason.value.trim()}` : ''}。` : `改了 ${items.length} 项。确认后马上生效，写进审计（admin.settings.updated）${reason.value.trim() ? `，理由：${reason.value.trim()}` : ''}。`,
        content: diffList(items),
        confirmLabel: isNew ? '确认创建' : `确认保存（${items.length} 项）`,
        submit: async () => {
          try {
            return await ctx.api.put(`task-templates/${enc(draft.id)}`, { ...toTemplate(draft), baseUpdatedAt: meta.base, ...(isNew ? { create: true } : {}), ...(reason.value.trim() ? { reason: reason.value.trim() } : {}) })
          } catch (error) {
            if (error?.status === 409) {
              conflict = true
              paintBar()
              throw new Error('别人刚改过，请刷新再改（你这次的修改没有保存）')
            }
            if (Array.isArray(error?.problems)) {
              serverProblems = error.problems
              derive()
            }
            throw error
          }
        }
      })
      if (!done) return
      ctx.toast?.(isNew ? `已创建「${draft.name}」` : `已保存（${items.length} 项），马上生效`)
      ctx.refreshOverview?.()
      if (isNew) ctx.navigate(`task-templates/${draft.id}`)
      else load()
    }

    function onBack(e) {
      if (changes().length === 0) return
      e.preventDefault()
      ctx.openDialog({ title: '放弃没保存的修改？', intro: '这一页有没保存的修改，现在离开会丢掉。', confirmLabel: '放弃并离开', danger: true, submit: async () => true }).then(r => r && ctx.navigate('task-templates'))
    }

    rebuildSteps(undefined, true)
  }
}
