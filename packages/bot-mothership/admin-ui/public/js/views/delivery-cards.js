import { reasonField } from '../actions.js'
import { fmtTime, h } from '../dom.js'
import { asyncPanel, badge, button, dataTable, section } from '../ui.js'

/**
 * 仓库交付设置：每个仓库一张交付卡（往哪里合、怎么部署、去哪里测）。
 * 改动先校验，负责人确认后才生效；令牌只在主机上，不在这里。
 * 地址 #/delivery-cards/<仓库名编码> 直接展开这个仓库。
 */

const STATUS = { checking: ['校验中', 'info'], ready: ['待确认', 'warn'], failed: ['校验没过', 'bad'], active: ['已生效', 'ok'], retired: ['已被取代', 'muted'], superseded: ['已作废', 'muted'], rejected: ['已驳回', 'muted'] }
const VIA = { admin_form: '后台表单', import: '导入', mcp: '交付助手', rollback: '回滚' }
const ROLE = { mothership: '母舰', merge: '合并服务', deploy: '部署服务', test: '测试服务' }
const FIELD = {
  repo: '仓库',
  testBranch: '测试分支',
  env: '测试环境',
  'deploy.kind': '部署方式',
  'deploy.pipelineId': '流水线编号',
  'deploy.sourceUrl': '代码源地址',
  'deploy.versionVar': '版本变量',
  'deploy.timeoutMs': '部署超时（毫秒）',
  'deploy.name': '主机命令名',
  'verify.url': '核对版本网址',
  'verify.waitMs': '等待（毫秒）',
  'test.baseUrl': '测试地址',
  'test.versionPath': '版本路径',
  'codeup.repositoryId': 'Codeup 仓库 ID',
  'codeup.projectId': 'Codeup 项目 ID',
  owner: '负责人',
  note: '备注'
}
const label = f => FIELD[f] ?? f
const KIND = { flow: 'Flow 流水线', command: '主机命令' }
const show = (field, v) => (v === null || v === undefined ? '（没有）' : field === 'deploy.kind' ? (KIND[v] ?? v) : v)
const statusBadge = s => badge(STATUS[s]?.[0] ?? s, STATUS[s]?.[1] ?? 'muted')
const enc = repo => encodeURIComponent(repo)

// ---------- 浏览器端的简单检查（和服务端 S1–S4 同一套意思，服务端才是最终把关） ----------

const PROTECTED = [/^(main|master|trunk|prod|production|stable|release|online|live)$/i, /^(release|releases|hotfix)\/./i]
const looksLikeProd = n => /^(prod|production|online|live|release|master|main)(\b|[-_.]|$)/i.test(n) || /(^|[-_.])(prod|production)([-_.]|$)/i.test(n)
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/
const isHttp = v => {
  try {
    return ['http:', 'https:'].includes(new URL(v).protocol)
  } catch {
    return false
  }
}
const intIn = (v, min, max) => /^\d+$/.test(v) && Number(v) >= min && Number(v) <= max

/** 表单值 → { problems: { 字段: 说明 } }。values 都是字符串（没填 = 空串）。 */
export function checkForm(v) {
  const p = {}
  if (!REPO_RE.test(v.repo) || v.repo.includes('..')) p.repo = '仓库名只含字母、数字、点、下划线、斜杠、连字符'
  const branch = v.testBranch.replace(/^refs\/heads\//, '')
  if (!branch) p.testBranch = '测试分支不能是空的'
  else if (PROTECTED.some(r => r.test(branch))) p.testBranch = `${v.testBranch} 是正式分支（main / master / 发布分支…），接力链路永远不合进去`
  else if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(branch) || branch.includes('..')) p.testBranch = '分支名只能用字母、数字、. _ / -，不能以 - 开头'
  if (!SAFE_ID.test(v.env)) p.env = '环境名只能用字母、数字、. _ -'
  else if (looksLikeProd(v.env)) p.env = `${v.env} 看起来是正式环境，接力链路不碰正式环境`
  if (v.kind === 'flow') {
    if (!/^\d{1,20}$/.test(v.pipelineId)) p['deploy.pipelineId'] = '流水线编号是数字'
    if (v.kind === 'flow' && !v.sourceUrl) p['deploy.sourceUrl'] = 'Flow 部署要写代码源地址：运行时把它切到测试分支，不写就会跑流水线的默认分支'
    if (v.sourceUrl && !/^(ssh:\/\/|git@)/.test(v.sourceUrl) && !isHttp(v.sourceUrl)) p['deploy.sourceUrl'] = '代码源地址要写 https 或 ssh 仓库地址'
    if (v.timeoutMs && !intIn(v.timeoutMs, 60_000, 3_600_000)) p['deploy.timeoutMs'] = '超时要是 60000～3600000 之间的整数（毫秒），或留空'
  } else if (!SAFE_ID.test(v.commandName)) p['deploy.name'] = '命令名只能用字母、数字、. _ -'
  if (v.verifyUrl && !isHttp(v.verifyUrl)) p['verify.url'] = '核对版本的网址只能是 http(s) 网址'
  if (v.waitMs && !intIn(v.waitMs, 0, 1_800_000)) p['verify.waitMs'] = '等待要是 0～1800000 之间的整数（毫秒），或留空'
  if (!isHttp(v.baseUrl)) p['test.baseUrl'] = '测试地址只能是 http(s) 网址'
  if (v.versionPath && !v.versionPath.startsWith('/')) p['test.versionPath'] = '版本路径要以 / 开头'
  if (v.owner && !SAFE_ID.test(v.owner)) p.owner = '负责人只能用字母、数字、. _ -'
  return p
}

/** 表单值 → 提交给接口的卡内容（空的可选项不带；base 里表单没有的项 codeup、versionVar 照原样带上）。 */
export function formToContent(v, base) {
  const num = s => Number(s)
  const deploy = v.kind === 'flow' ? { kind: 'flow', pipelineId: v.pipelineId, ...(v.sourceUrl ? { sourceUrl: v.sourceUrl } : {}), ...(base?.deploy?.versionVar && base.deploy.kind === 'flow' ? { versionVar: base.deploy.versionVar } : {}), ...(v.timeoutMs ? { timeoutMs: num(v.timeoutMs) } : {}) } : { kind: 'command', name: v.commandName }
  return {
    repo: v.repo,
    testBranch: v.testBranch,
    env: v.env,
    ...(base?.codeup ? { codeup: base.codeup } : {}),
    deploy,
    ...(v.verifyUrl ? { verify: { url: v.verifyUrl, ...(v.waitMs ? { waitMs: num(v.waitMs) } : {}) } } : {}),
    test: { baseUrl: v.baseUrl, ...(v.versionPath ? { versionPath: v.versionPath } : {}) },
    ...(v.owner ? { owner: v.owner } : {}),
    ...(v.note ? { note: v.note } : {})
  }
}

/** 卡内容摊平成「字段 → 值」，显示用。 */
function flat(v, path = '', out = {}) {
  if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) flat(x, path ? `${path}.${k}` : k, out)
  else if (v !== undefined) out[path] = String(v)
  return out
}

// ---------- 校验、来源 ----------

function checksBlock(card) {
  const m = card.meta
  const checks = m.checks ?? []
  const mark = c => (c.ok ? ['✓', 'ok'] : c.level === 'block' ? ['✗', 'bad'] : c.level === 'warn' ? ['⚠', 'warn'] : ['ℹ', 'info'])
  return h(
    'div',
    { class: 'dc-checks' },
    h('h3', null, `校验结果（r${card.rev}）`),
    card.status === 'checking' ? h('p', { class: 'dc-note', role: 'status' }, '正在校验：relay-bots 约 30 秒内交回只读检查的结果，点「刷新」看最新状态。') : null,
    checks.length ? h('ul', { class: 'dc-check-list' }, checks.map(c => { const [sym, tone] = mark(c); return h('li', { class: `dc-check dc-check-${tone}`, 'data-check': c.id }, h('span', { class: 'dc-check-mark', 'aria-label': c.ok ? '通过' : c.level === 'block' ? '没过' : c.level === 'warn' ? '提醒' : '说明' }, sym), ' ', h('code', null, c.id), ' ', c.text, h('span', { class: 'muted' }, ` · ${ROLE[c.role] ?? c.role} ${fmtTime(c.at)}`)) })) : h('p', { class: 'muted' }, '还没有校验结果')
  )
}

function sourceBlock(card) {
  const m = card.meta
  const sources = Object.entries(m.sources ?? {})
  return h(
    'div',
    { class: 'dc-source' },
    h('p', { class: 'muted' }, `来源：${VIA[m.via] ?? m.via} · 提交人 ${m.author?.id ?? '—'}${m.instructor ? ` · 指示人 ${m.instructor}` : ''} · ${fmtTime(card.createdAt)}${m.reason ? ` · 理由：${m.reason}` : ''}`),
    sources.length ? h('ul', null, sources.map(([f, q]) => h('li', null, `${label(f)} ← 「${q}」`))) : null
  )
}

// ---------- 对比 ----------

function diffBlock(open, active) {
  const baseLabel = open.baseRev ? `r${open.baseRev}（生效中）` : '（没有上一版）'
  return h(
    'div',
    { class: 'dc-diff-wrap' },
    open.baseRev && active && open.baseRev !== active.rev ? h('p', { class: 'dc-alert', role: 'alert' }, `这份草稿是在 r${open.baseRev} 上改的，现在生效的是 r${active.rev}：确认会被拒绝，请在最新的版本上重新改。`) : null,
    open.diff.length
      ? h('table', { class: 'data dc-diff' }, h('thead', null, h('tr', null, h('th', null, '字段'), h('th', null, baseLabel), h('th', null, `r${open.rev}（草稿）`))), h('tbody', null, open.diff.map(d => h('tr', { class: d.highRisk ? 'dc-risk' : '', 'data-field': d.field }, h('td', null, label(d.field)), h('td', { class: 'dc-before' }, show(d.field, d.before)), h('td', { class: 'dc-after' }, show(d.field, d.after), d.highRisk ? [' ', badge('高风险改动', 'bad', '测试分支、环境、部署方式、流水线、代码源地址、仓库 ID 或负责人变了：确认前请逐项核对')] : null)))))
      : h('p', { class: 'muted' }, '和生效版本一字不差')
  )
}

function contentTable(card) {
  return h('table', { class: 'data dc-diff' }, h('thead', null, h('tr', null, h('th', null, '字段'), h('th', null, `r${card.rev}（生效中）`))), h('tbody', null, Object.entries(flat(card.content)).map(([f, v]) => h('tr', { 'data-field': f }, h('td', null, label(f)), h('td', null, show(f, v))))))
}

// ---------- 表单 ----------

function cardForm(ctx, { base, baseRev, onDone, onCancel }) {
  const c = base ?? {}
  const idp = `dc-f-${Math.random().toString(36).slice(2, 7)}`
  const top = h('p', { class: 'form-error', role: 'alert' })
  const errs = {}
  const text = (name, value, attrs = {}) => h('input', { id: `${idp}-${name}`, name, type: 'text', autocomplete: 'off', value: value ?? '', ...attrs })
  const inputs = {
    repo: text('repo', c.repo, base ? { readonly: true } : { placeholder: '例如 acme/demo-app' }),
    testBranch: text('testBranch', c.testBranch, { placeholder: '例如 dev-test' }),
    env: text('env', c.env, { placeholder: '例如 acme-test' }),
    pipelineId: text('pipelineId', c.deploy?.kind === 'flow' ? c.deploy.pipelineId : '', { placeholder: '例如 123456' }),
    sourceUrl: text('sourceUrl', c.deploy?.kind === 'flow' ? c.deploy.sourceUrl : '', { placeholder: '例如 https://codeup.example.com/acme/demo-app.git' }),
    timeoutMs: text('timeoutMs', c.deploy?.kind === 'flow' ? c.deploy.timeoutMs : '', { placeholder: '可不填' }),
    commandName: text('commandName', c.deploy?.kind === 'command' ? c.deploy.name : '', { placeholder: '主机上登记过的命令名' }),
    verifyUrl: text('verifyUrl', c.verify?.url, { placeholder: '例如 https://test.example.com/version（可不填）' }),
    waitMs: text('waitMs', c.verify?.waitMs, { placeholder: '可不填' }),
    baseUrl: text('baseUrl', c.test?.baseUrl, { placeholder: '例如 https://test.example.com' }),
    versionPath: text('versionPath', c.test?.versionPath, { placeholder: '例如 /version（可不填）' }),
    owner: text('owner', c.owner, { placeholder: '例如 alice（可不填）' }),
    note: text('note', c.note, { maxlength: 300 }),
    reason: text('reason', '', { maxlength: 300, placeholder: '例如：流水线换了新的' })
  }
  const kindRadio = (value, text) => {
    const el = h('input', { type: 'radio', name: 'kind', value })
    el.checked = (c.deploy?.kind ?? 'flow') === value
    return h('label', { class: 'dc-radio' }, el, ' ', text)
  }
  const kinds = h('div', { class: 'dc-radios', role: 'radiogroup', 'aria-label': '部署方式' }, kindRadio('flow', 'Flow 流水线'), kindRadio('command', '主机命令'))
  const kind = () => kinds.querySelector('input:checked')?.value ?? 'flow'
  const field = (key, name, input, hint) => {
    errs[key] = h('span', { class: 'dc-field-error', 'data-error': key, role: 'alert' })
    return h('div', { class: 'relay-field', 'data-field': key }, h('label', { class: 'relay-field-label', for: input.id }, name), input, hint ? h('span', { class: 'relay-field-hint' }, hint) : null, errs[key])
  }
  const flowFields = [field('deploy.pipelineId', '流水线编号', inputs.pipelineId, '云效 Flow 流水线的数字编号；新流水线确认时要再输入一遍'), field('deploy.sourceUrl', '代码源地址', inputs.sourceUrl, '流水线里要切到测试分支的那个代码源'), field('deploy.timeoutMs', '部署超时（毫秒，可空）', inputs.timeoutMs)]
  const cmdFields = [field('deploy.name', '主机命令名', inputs.commandName, '只写名字，命令本身登记在主机上')]
  const sync = () => {
    for (const el of flowFields) el.hidden = kind() !== 'flow'
    for (const el of cmdFields) el.hidden = kind() !== 'command'
  }
  kinds.addEventListener('change', sync)
  sync()

  const values = () => ({ ...Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value.trim()])), kind: kind() })
  const showProblems = list => {
    top.textContent = ''
    for (const e of Object.values(errs)) e.textContent = ''
    const rest = []
    for (const [f, text] of list) {
      if (errs[f]) errs[f].textContent = errs[f].textContent ? `${errs[f].textContent}；${text}` : text
      else rest.push(text)
    }
    top.textContent = rest.join('；')
  }

  let busy = false
  async function submit() {
    if (busy) return
    const v = values()
    const local = checkForm(v)
    showProblems(Object.entries(local))
    if (Object.keys(local).length) return
    busy = true
    try {
      const r = await ctx.api.post('delivery-cards/drafts', { repo: v.repo, content: formToContent(v, base), ...(baseRev ? { baseRev } : {}), ...(v.reason ? { reason: v.reason } : {}) })
      ctx.toast(`已提交草稿 ${v.repo} r${r.rev}，正在校验`)
      onDone(v.repo)
    } catch (e) {
      if (Array.isArray(e.problems) && e.problems.length) showProblems(e.problems.map(p => [p.field ?? '', `${p.id ? `${p.id} ` : ''}${p.text}`]))
      else top.textContent = e.message
    } finally {
      busy = false
    }
  }

  return h(
    'section',
    { class: 'panel dc-form', 'data-form': 'card' },
    h('div', { class: 'panel-head' }, h('h2', null, base ? `修改 ${c.repo}（在 r${baseRev} 上）` : '新建交付卡')),
    h('p', { class: 'muted intro' }, '提交后先校验，负责人确认了才生效。这里不填任何令牌，令牌只放在主机文件里。'),
    h(
      'div',
      { class: 'relay-fields' },
      field('repo', '仓库', inputs.repo, '仓库路径，例如 acme/demo-app'),
      field('testBranch', '测试分支', inputs.testBranch, '合并到哪个分支；不能是 main / master / 发布分支'),
      field('env', '测试环境', inputs.env, '也是环境锁的名字；不能像正式环境'),
      h('div', { class: 'relay-field' }, h('span', { class: 'relay-field-label' }, '部署方式'), kinds),
      flowFields,
      cmdFields,
      field('verify.url', '核对版本网址（可空）', inputs.verifyUrl, '部署后反复访问，返回这次合并的提交才算成功'),
      field('verify.waitMs', '等待毫秒（可空）', inputs.waitMs),
      field('test.baseUrl', '测试地址', inputs.baseUrl, '测试 bot 去哪测'),
      field('test.versionPath', '版本路径（可空）', inputs.versionPath, '以 / 开头'),
      field('owner', '负责人（可空）', inputs.owner, '确认这张卡的人'),
      field('note', '备注（可空）', inputs.note)
    ),
    h('div', { class: 'relay-save' }, field('reason', '理由（可不填）', inputs.reason), h('div', { class: 'filter-actions' }, button('提交草稿', { tone: 'primary', small: false, onclick: submit }), button('取消', { small: false, onclick: onCancel }))),
    top
  )
}

// ---------- 导入 ----------

function importPanel(ctx, { onDone, onCancel }) {
  const area = h('textarea', { name: 'json', rows: 10, class: 'dc-json', placeholder: '粘贴 relay-bot card export 的输出：一个卡数组，或 {"cards":[…]}', spellcheck: 'false' })
  const error = h('p', { class: 'form-error', role: 'alert' })
  const results = h('div', { class: 'dc-import-results' })
  async function submit() {
    error.textContent = ''
    let data
    try {
      data = JSON.parse(area.value)
    } catch {
      return void (error.textContent = '不是合法的 JSON，请检查有没有多余或缺少的括号、逗号')
    }
    const cards = Array.isArray(data) ? data : Array.isArray(data?.cards) ? data.cards : null
    if (!cards || cards.length === 0) return void (error.textContent = '要是一个卡数组，或 {"cards":[…]}，至少一张卡')
    try {
      const r = await ctx.api.post('delivery-cards/import', { cards })
      results.replaceChildren(h('ul', null, r.results.map(x => h('li', { class: x.ok ? 'dc-ok' : 'dc-bad', 'data-repo': x.repo }, x.ok ? `✓ ${x.repo} 已建成草稿 r${x.rev}，正在校验` : `✗ ${x.repo}：${x.error ?? '失败'}`, x.problems?.length ? h('ul', null, x.problems.map(p => h('li', null, `${p.field ? `${p.field}：` : ''}${p.text}`))) : null))))
      onDone()
    } catch (e) {
      error.textContent = e.message
    }
  }
  return h('section', { class: 'panel dc-import', 'data-form': 'import' }, h('div', { class: 'panel-head' }, h('h2', null, '从 JSON 导入')), h('p', { class: 'muted intro' }, '每张卡建成一份草稿，逐个返回结果；有问题的卡整份拒收，其余不受影响。'), area, h('div', { class: 'filter-actions' }, button('导入', { tone: 'primary', small: false, onclick: submit }), button('关闭', { small: false, onclick: onCancel })), error, results)
}

// ---------- 一个仓库 ----------

function repoDetail(ctx, data, { reload, edit }) {
  const { active, open, history } = data
  const card = open ?? active
  const error = h('p', { class: 'form-error', role: 'alert' })
  const reason = h('input', { id: 'dc-reason', name: 'reason', type: 'text', maxlength: 300, autocomplete: 'off', placeholder: '例如：已和负责人确认过' })
  const ack = open?.needsPipelineAck ? h('input', { id: 'dc-ack', name: 'ackPipelineId', type: 'text', autocomplete: 'off' }) : null
  const chars = s => [...s.trim()].length

  async function call(path, body, done) {
    error.textContent = ''
    try {
      await ctx.api.post(path, body)
      ctx.toast(done)
      reload({ silent: true })
    } catch (e) {
      error.textContent = e.message
    }
  }
  function confirm() {
    error.textContent = ''
    const why = reason.value.trim()
    if (data.owner && data.owner !== ctx.admin?.name && chars(why) < 5) return void (error.textContent = `这张卡的负责人是 ${data.owner}：替他确认要写理由（至少 5 个字，写清楚怎么联系上他的）`)
    if (ack && ack.value.trim() !== open.content.deploy.pipelineId) return void (error.textContent = `流水线 ${open.content.deploy.pipelineId} 是新流水线：请把编号再输入一遍，表示你核对过它不是正式环境的流水线`)
    void call('delivery-cards/confirm', { repo: data.repo, rev: open.rev, ...(why ? { reason: why } : {}), ...(ack ? { ackPipelineId: ack.value.trim() } : {}) }, `${data.repo} r${open.rev} 已生效`)
  }
  function reject() {
    error.textContent = ''
    const why = reason.value.trim()
    if (chars(why) < 2) return void (error.textContent = '驳回要写理由（至少 2 个字）')
    void call('delivery-cards/reject', { repo: data.repo, rev: open.rev, reason: why }, `已驳回 ${data.repo} r${open.rev}`)
  }
  const recheck = () => call('delivery-cards/recheck', { repo: data.repo, rev: open.rev }, `已重新校验 ${data.repo} r${open.rev}`)

  const lastRetired = [...history].reverse().find(x => x.status === 'retired')
  async function rollback() {
    const done = await ctx.openDialog({
      title: `${data.repo} 回到上一版 r${lastRetired.rev}`,
      intro: `把 r${lastRetired.rev} 的内容复制成新版本，马上生效（救急，不等校验），之后再补跑一遍在线校验；没走完的草稿作废。`,
      fields: [reasonField({ required: true, hint: '例如：新流水线跑不通，先退回去' })],
      confirmLabel: '回到上一版',
      danger: true,
      submit: v => ctx.api.post('delivery-cards/rollback', { repo: data.repo, toRev: lastRetired.rev, reason: v.reason })
    })
    if (done) {
      ctx.toast(`${data.repo} 已回到 r${lastRetired.rev} 的内容（新版本 r${done.result.rev}）`)
      reload({ silent: true })
    }
  }

  return h(
    'section',
    { class: 'panel dc-repo', 'data-repo': data.repo },
    h('div', { class: 'panel-head' }, h('h2', null, data.repo), h('div', { class: 'panel-actions' }, active ? badge(`已生效 r${active.rev}`, 'ok') : badge('还没有生效版本', 'muted'), open ? badge(`草稿 r${open.rev} · ${STATUS[open.status]?.[0] ?? open.status}`, STATUS[open.status]?.[1] ?? 'muted') : null, data.owner ? badge(`负责人 ${data.owner}`, 'info') : null, button('刷新', { onclick: () => reload() }), button(active ? '修改…' : '新建草稿…', { onclick: () => edit(active) }))),
    active?.meta.postCheckFailed ? h('p', { class: 'dc-alert', role: 'alert' }, `r${active.rev} 回滚之后的在线校验没过：卡已经生效，但里面有问题，请看下面的校验结果并联系负责人；不会再自动回滚。`) : null,
    open ? [diffBlock(open, active), sourceBlock(open)] : active ? [contentTable(active), sourceBlock(active)] : null,
    card ? checksBlock(card) : null,
    open?.status === 'checking' ? h('p', { class: 'muted' }, '校验结果出来之前不能确认。') : null,
    open && (open.status === 'ready' || open.status === 'failed')
      ? h(
          'div',
          { class: 'dc-decide' },
          ack ? h('div', { class: 'relay-field dc-ack' }, h('label', { class: 'relay-field-label', for: 'dc-ack' }, '把流水线编号再输入一遍'), ack, h('span', { class: 'relay-field-hint' }, `流水线 ${open.content.deploy.pipelineId} 不在主机已知的流水线里，是新流水线。重新输入编号，表示你核对过它不是正式环境的流水线；以后沿用同一条流水线就不用再输入。`)) : null,
          h('div', { class: 'relay-save' }, h('div', { class: 'relay-field' }, h('label', { class: 'relay-field-label', for: 'dc-reason' }, data.owner && data.owner !== ctx.admin?.name ? `理由（替 ${data.owner} 确认要写，至少 5 个字）` : '理由（驳回要写；确认可不填）'), reason), h('div', { class: 'filter-actions' }, open.status === 'ready' ? button('确认生效', { tone: 'primary', small: false, onclick: confirm }) : null, button('驳回', { small: false, onclick: reject }), button('重新校验', { small: false, onclick: recheck })))
        )
      : null,
    error,
    h('details', { class: 'dc-history' }, h('summary', null, `历史版本（${history.length}）`), h('ul', null, [...history].reverse().map(x => h('li', { 'data-rev': x.rev }, `r${x.rev} `, statusBadge(x.status), h('span', { class: 'muted' }, ` ${VIA[x.via] ?? x.via} · ${x.author?.id ?? '—'} · ${fmtTime(x.at)}${x.blocked ? ` · 挡路 ${x.blocked} 项` : ''}`)))), lastRetired ? button(`回到上一版 r${lastRetired.rev}`, { onclick: rollback }) : null)
  )
}

// ---------- 页面 ----------

export default {
  id: 'delivery-cards',
  title: '仓库交付设置',
  autoRefresh: false,
  mount(ctx, host, arg) {
    const formHost = h('div')
    const detailHost = h('div')
    const listHost = h('div')
    let reloadDetail = () => {}
    const reloadList = asyncPanel(listHost, async () => {
      const data = await ctx.api.get('delivery-cards')
      return dataTable(
        [
          { label: '仓库', render: r => h('a', { href: `#/delivery-cards/${enc(r.repo)}` }, r.repo) },
          { label: '生效版本', render: r => (r.active ? h('span', null, `r${r.active.rev} ✓`, r.active.postCheckFailed ? [' ', badge('回滚后校验没过', 'bad')] : null) : h('span', { class: 'muted' }, '—')) },
          { label: '草稿', render: r => (r.open ? h('span', null, `r${r.open.rev} `, statusBadge(r.open.status), r.open.blocked ? [' ', badge(`挡路 ${r.open.blocked} 项`, 'bad')] : null) : h('span', { class: 'muted' }, '—')) },
          { label: '负责人', render: r => r.owner ?? h('span', { class: 'muted' }, '—') }
        ],
        data.repos,
        { empty: '还没有交付卡', hint: '点「新建卡」，或者「从 JSON 导入」relay-bot card export 的输出。' }
      )
    })
    const refreshAll = () => {
      reloadList({ silent: true })
      reloadDetail({ silent: true })
    }
    const closeForm = () => formHost.replaceChildren()
    /** 提交成功后：地址不同就换地址（页面会重新挂载并展开这个仓库），已经在这个仓库就直接重读。 */
    const openRepo = repo => {
      const target = `#/delivery-cards/${enc(repo)}`
      closeForm()
      if (location.hash === target) {
        reloadList({ silent: true })
        detailRepo(repo)
      } else location.hash = target
    }
    function edit(base) {
      formHost.replaceChildren(cardForm(ctx, { base: base?.content, baseRev: base?.rev, onDone: openRepo, onCancel: closeForm }))
      formHost.firstChild.scrollIntoView?.({ block: 'start' })
    }
    function detailRepo(repo) {
      reloadDetail = asyncPanel(detailHost, async () => repoDetail(ctx, await ctx.api.get(`delivery-cards/repo?repo=${enc(repo)}`), { reload: opts => { reloadList({ silent: true }); return reloadDetail(opts) }, edit }))
    }
    if (arg) detailRepo(arg)

    host.append(
      section(
        '仓库交付设置',
        { intro: '每个仓库一张卡：往哪里合、怎么部署、去哪里测。改动先校验，负责人确认后生效，relay-bots 约 30 秒内用上，不用登录主机。令牌只在主机上，不在这里。', actions: [button('新建卡', { onclick: () => edit(null) }), button('从 JSON 导入', { onclick: () => formHost.replaceChildren(importPanel(ctx, { onDone: () => reloadList({ silent: true }), onCancel: closeForm })) }), button('刷新', { onclick: refreshAll })] },
        listHost
      ),
      formHost,
      detailHost
    )
    return { refresh: opts => { reloadList(opts); reloadDetail(opts) } }
  }
}
