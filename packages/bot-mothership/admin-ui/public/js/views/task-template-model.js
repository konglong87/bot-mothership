/**
 * 流程模板页（列表 + 编辑页）共用的数据和规则：中文名、校验、改动对比。
 * 校验规则和服务端（src/collab/templates.ts 的 checkTemplate）保持一致；前端先提示，服务端才是最终说了算的，保存时它的问题清单会原样标回来。
 */

export const ROLE_LABEL = { requirement: '需求', design: '设计', dev: '开发', review: '审核' }
export const ARTIFACT_LABEL = { requirement: '需求', design: '设计', plan: '方案', mr: 'MR', doc: '资料', review: '审核结论', merge: '合并记录', deploy: '部署记录', test: '测试结论', memory: '记忆' }
export const GATE_LABEL = { auto: '自动', human: '人工确认' }

export const LIMITS = { nameMax: 40, descriptionMax: 200, stepsMax: 20, stepIdMax: 40, titleMax: 40 }
const TEMPLATE_ID = /^[a-z0-9-]{2,40}$/
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
// 和服务端一样：控制字符和不可见字符去掉；零宽连接符（U+200D，emoji 组合要用）留着；不换行空格换成普通空格
const INVISIBLE = /(?!\u200d)[\p{Cc}\p{Cf}\u2028\u2029]/gu
const len = s => [...s].length
export const clean = v => (typeof v === 'string' ? v.replace(/\u00a0/g, ' ').replace(INVISIBLE, '').trim() : '')

/** 服务端给的模板 → 编辑用的草稿（每一步带一个不变的 uid，拖动、改编号时用来认人）。 */
export function toDraft(t) {
  let n = 0
  return {
    id: t.id,
    name: t.name,
    description: t.description ?? '',
    steps: t.steps.map(s => ({ uid: `u${++n}`, id: s.id, title: s.title, role: s.role, artifact: s.artifact, required: !!s.required, gate: s.gate, perRepo: !!s.perRepo, after: [...(s.after ?? [])] }))
  }
}

/** 草稿 → 提交给服务端的模板（没用的字段不带）。 */
export function toTemplate(d) {
  return {
    id: d.id,
    name: d.name,
    ...(d.description.trim() ? { description: d.description } : {}),
    steps: d.steps.map(s => ({ id: s.id, title: s.title, role: s.role, artifact: s.artifact, required: s.required, gate: s.gate, ...(s.perRepo ? { perRepo: true } : {}), ...(s.after.length ? { after: s.after } : {}) }))
  }
}

let seq = 0
/** 新的一步：编号 step-N（不和已有的重复）。 */
export function blankStep(existing) {
  const ids = new Set(existing.map(s => s.id))
  let n = existing.length + 1
  while (ids.has(`step-${n}`)) n++
  return { uid: `n${++seq}`, id: `step-${n}`, title: '', role: 'dev', artifact: 'doc', required: true, gate: 'auto', perRepo: false, after: [] }
}

/**
 * 找出所有不合法的地方：[{ path, message }]，path 是 `id` / `name` / `description` / `steps` / `steps.2.after`（数字是第几步，从 0 数）。
 * roles / artifacts 是服务端给的可选清单；takenIds（新建页用）是已经有的模板编号，撞上就标红。
 */
export function checkDraft(d, { roles = Object.keys(ROLE_LABEL), artifacts = Object.keys(ARTIFACT_LABEL), requireId = true, takenIds } = {}) {
  const problems = []
  const add = (path, message) => void problems.push({ path, message })
  if (requireId && !TEMPLATE_ID.test(d.id)) add('id', '编号只能用小写字母、数字和连字符（-），2 到 40 个字符')
  else if (requireId && takenIds?.has(d.id)) add('id', '编号已经被占用，请换一个（要改它请回列表点「编辑」）')
  const name = clean(d.name)
  if (len(name) < 1) add('name', '名称不能为空')
  else if (len(name) > LIMITS.nameMax) add('name', `名称最多 ${LIMITS.nameMax} 个字`)
  if (len(clean(d.description)) > LIMITS.descriptionMax) add('description', `说明最多 ${LIMITS.descriptionMax} 个字`)
  if (d.steps.length === 0) add('steps', '至少要有一个步骤')
  else if (d.steps.length > LIMITS.stepsMax) add('steps', `步骤最多 ${LIMITS.stepsMax} 个，现在有 ${d.steps.length} 个`)
  const seen = new Set()
  d.steps.forEach((s, i) => {
    const at = f => `steps.${i}.${f}`
    if (!SAFE_ID.test(s.id) || len(s.id) > LIMITS.stepIdMax) add(at('id'), `步骤编号只能用字母、数字、点、下划线、连字符，以字母或数字开头，最多 ${LIMITS.stepIdMax} 个字符`)
    else if (seen.has(s.id)) add(at('id'), `步骤编号重复：${s.id}`)
    const title = clean(s.title)
    if (len(title) < 1) add(at('title'), '步骤名称不能为空')
    else if (len(title) > LIMITS.titleMax) add(at('title'), `步骤名称最多 ${LIMITS.titleMax} 个字`)
    if (!roles.includes(s.role)) add(at('role'), `角色要从这几个里选：${roles.join('、')}`)
    if (!artifacts.includes(s.artifact)) add(at('artifact'), '产物类型不对')
    if (s.perRepo && s.artifact !== 'mr') add(at('artifact'), '按仓库拆的步骤，产物必须是 MR（MR 交出去以后由接力接手）')
    for (const a of s.after) if (!seen.has(a)) add(at('after'), `要等的步骤 ${a} 不存在，或不在这一步前面（只能等排在前面的步骤）`)
    seen.add(s.id)
  })
  if (d.steps.length > 0 && !d.steps.some(s => s.required)) add('steps', '模板至少要有一个必需步骤')
  return problems
}

/** 编辑页要对比的「一项一项」：返回 [{ key, label, before, after }]（before / after 是给人看的文字，新增的没有 before，删除的没有 after）。 */
export function diffDrafts(a, b) {
  const out = []
  const fmt = v => (v === '' || v === undefined ? '（空）' : String(v))
  const field = (key, label, x, y) => {
    if (x !== y) out.push({ key, label, before: fmt(x), after: fmt(y) })
  }
  field('name', '模板名称', a.name, b.name)
  field('description', '说明', a.description.trim(), b.description.trim())
  const byUid = new Map(a.steps.map(s => [s.uid, s]))
  const names = new Map()
  for (const s of [...a.steps, ...b.steps]) names.set(s.uid, `「${s.title || s.id}」`)
  const afterText = (s, list) => (s.after.length ? s.after.map(x => list.find(y => y.id === x)?.title || x).join('、') : '不用等')
  for (const s of b.steps) {
    const o = byUid.get(s.uid)
    const who = `步骤${names.get(s.uid)}`
    if (!o) {
      out.push({ key: `add:${s.uid}`, label: `新增${who}`, before: '', after: `${ROLE_LABEL[s.role] ?? s.role} · ${ARTIFACT_LABEL[s.artifact] ?? s.artifact} · ${s.required ? '必需' : '可选'} · ${GATE_LABEL[s.gate]}${s.perRepo ? ' · 按仓库拆' : ''}` })
      continue
    }
    field(`${s.uid}:title`, `${who} 的名称`, o.title, s.title)
    field(`${s.uid}:id`, `${who} 的编号`, o.id, s.id)
    field(`${s.uid}:role`, `${who} 的角色`, ROLE_LABEL[o.role] ?? o.role, ROLE_LABEL[s.role] ?? s.role)
    field(`${s.uid}:artifact`, `${who} 的产物`, ARTIFACT_LABEL[o.artifact] ?? o.artifact, ARTIFACT_LABEL[s.artifact] ?? s.artifact)
    field(`${s.uid}:required`, `${who} 的必需`, o.required ? '必需' : '可选', s.required ? '必需' : '可选')
    field(`${s.uid}:gate`, `${who} 的关卡`, GATE_LABEL[o.gate], GATE_LABEL[s.gate])
    field(`${s.uid}:perRepo`, `${who} 按仓库拆`, o.perRepo ? '是' : '否', s.perRepo ? '是' : '否')
    // 要等的是同一批步骤（只是被等的步骤改了名）不算改动：按步骤的 uid 比
    const uidsOf = (x, list) => x.after.map(id => list.find(y => y.id === id)?.uid ?? id).sort().join()
    if (uidsOf(o, a.steps) !== uidsOf(s, b.steps)) out.push({ key: `${s.uid}:after`, label: `${who} 要等`, before: afterText(o, a.steps), after: afterText(s, b.steps) })
  }
  for (const o of a.steps) if (!b.steps.some(s => s.uid === o.uid)) out.push({ key: `del:${o.uid}`, label: `删除步骤${names.get(o.uid)}`, before: `${ROLE_LABEL[o.role] ?? o.role} · ${ARTIFACT_LABEL[o.artifact] ?? o.artifact}`, after: '' })
  const keptA = a.steps.filter(s => b.steps.some(x => x.uid === s.uid)).map(s => s.uid)
  const keptB = b.steps.filter(s => a.steps.some(x => x.uid === s.uid)).map(s => s.uid)
  if (keptA.join() !== keptB.join()) out.push({ key: 'order', label: '步骤顺序', before: keptA.map(u => names.get(u)).join(' → '), after: keptB.map(u => names.get(u)).join(' → ') })
  return out
}
