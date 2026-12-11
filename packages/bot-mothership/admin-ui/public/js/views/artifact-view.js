import { fmtRel, h } from '../dom.js'
import { actorLabel } from '../labels.js'
import { badge, button } from '../ui.js'
import { linkEl } from './shared.js'
import { testSpecReadable } from '../test-spec-readable.js'

/**
 * 共享空间「看内容」：把文件内容排成人看得懂的卡片，不再是一大段 JSON。
 * 只管渲染：所有文字都走 h()（textContent），数据里的标签只会当文字显示；链接只收 https；原始内容折叠在最下面。
 * 缩略图要取附件（带管理员令牌的 GET attachments/:id，走现有接口和权限），其余都不发请求。
 */

const isObj = v => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = v => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v))

/** 提交号只显示前 7 位。 */
export const shortSha = v => str(v).slice(0, 7)

// ---------------------------------------------------------------- 结论

const VERDICTS = {
  test: { pass: ['通过', 'ok'], fail: ['失败', 'bad'], human: ['转人处理', 'warn'] },
  deploy: { ok: ['部署成功', 'ok'], failed: ['部署失败', 'bad'] },
  review: { pass: ['审核通过', 'ok'], changes: ['要修改', 'bad'], human: ['转人处理', 'warn'] },
  merge: { merged: ['已合并', 'ok'], conflict: ['有冲突', 'bad'], blocked: ['被拦住', 'warn'], rejected: ['被拒绝', 'bad'] }
}

/** 结论枚举值 → { text, tone }（列表接口的 verdict 和内容里的 verdict / outcome 是同一套值）；不认识的原样显示。 */
export function verdictLabel(type, key) {
  if (!key) return null
  const hit = VERDICTS[type]?.[key]
  return hit ? { text: hit[0], tone: hit[1] } : { text: str(key), tone: 'muted' }
}

/** 一个产物内容的结论：{ text, tone } 或 null（认不出）。 */
export function verdictOf(type, obj) {
  if (!isObj(obj)) return null
  return verdictLabel(type, type === 'merge' ? obj.outcome : obj.verdict)
}

// ---------------------------------------------------------------- 中文字段名（认不出的类型用）

export const FIELD_LABELS = {
  workItem: '工作项', repo: '仓库', env: '环境', version: '版本', sha: '提交', sourceSha: '源提交', mergedSha: '合并后的提交', targetBranch: '目标分支',
  mr: 'MR', mrId: 'MR', by: '操作人', reason: '原因', summary: '摘要', verdict: '结论', outcome: '结果', code: '代码', failureKind: '失败类型',
  pipelineUrl: '流水线', logUrl: '日志', reviewRef: '审核引用', workItems: '涉及的工作项', title: '标题', name: '名称', detail: '说明', status: '状态',
  steps: '步骤', links: '链接', findings: '审核意见', verified: '已验证', unverified: '未验证', suspectUnrelated: '疑似与本次改动无关', files: '文件', patch: '差异',
  message: '说明', description: '说明', url: '链接', branch: '分支', author: '作者', createdAt: '创建时间', round: '轮次', note: '备注', result: '结果', error: '错误', type: '类型', id: '编号'
}
const fieldLabel = k => FIELD_LABELS[k] ?? k

const FAILURE_KINDS = { build: '构建失败', infra: '基础设施问题', unknown: '原因不明' }

// ---------------------------------------------------------------- 小零件

/** 键值表（dl.facts 同款）。空值的行不显示。 */
function facts(rows) {
  const list = rows.filter(([, v]) => v !== null && v !== undefined && v !== '' && v !== false)
  if (!list.length) return null
  return h('dl', { class: 'facts av-facts' }, list.map(([k, v]) => [h('dt', null, k), h('dd', null, v)]))
}

const SVG_NS = 'http://www.w3.org/2000/svg'
/** 16×16 的线条小图标（描边跟文字色）。 */
function icon(path, cls) {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', cls)
  const p = document.createElementNS(SVG_NS, 'path')
  p.setAttribute('d', path)
  p.setAttribute('fill', 'none')
  p.setAttribute('stroke', 'currentColor')
  p.setAttribute('stroke-width', '1.6')
  p.setAttribute('stroke-linecap', 'round')
  p.setAttribute('stroke-linejoin', 'round')
  svg.append(p)
  return svg
}
const COPY_ICON = 'M5.5 5.5h7v8h-7zM3.5 10.5v-8h7'
const TICK_ICON = 'M3 8.5 6.5 12 13 4.5'

/** 复制：小图标按钮（文字只给读屏）；复制成功图标变成对勾，1.5 秒后还原；不能复制就提示手动选中。 */
export function copyButton(ctx, text, label = '复制') {
  const ico = icon(COPY_ICON, 'av-copy-ico')
  const btn = h('button', { type: 'button', class: 'av-copy', title: `复制 ${text}`, 'aria-label': `复制 ${text}` }, ico, h('span', { class: 'vh' }, label))
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text)
      btn.classList.add('done')
      ico.firstChild.setAttribute('d', TICK_ICON)
      btn.title = '已复制'
      ctx.toast?.('已复制')
      setTimeout(() => {
        btn.classList.remove('done')
        ico.firstChild.setAttribute('d', COPY_ICON)
        btn.title = `复制 ${text}`
      }, 1500)
    } catch {
      ctx.toast?.('这个浏览器不让复制，请手动选中', 'bad')
    }
  })
  return btn
}

/** 元信息胶囊：「标签 值」一小块；值是空的就不显示。 */
const chip = (label, value, cls = '') => (value === null || value === undefined || value === '' || value === false ? null : h('span', { class: `av-chip ${cls}`.trim() }, h('span', { class: 'av-chip-k' }, label), ' ', h('span', { class: 'av-chip-v' }, value)))
/** 提交号胶囊：前 7 位（鼠标放上去是全文，等宽字体）+ 复制图标。 */
const shaChip = (ctx, label, v, meta) => (v ? h('span', { class: 'av-chip av-sha' }, h('span', { class: 'av-chip-k' }, label), ' ', commitEl(meta, v), copyButton(ctx, str(v))) : null)
const mrChip = (meta, o) => chip('MR', mrLinkEl(meta, o))
/** MR 号的显示：「!2」。优先用接口给的 mrRef，没有就用正文里的 mr 字段。 */
export const mrLabel = (a, fallback) => {
  const id = a?.mrRef?.mrId ?? fallback
  return id ? `!${str(id).replace(/^!/, '')}` : null
}
/** MR 的显示：有 MR 链接就是可点的「!2 ↗」（新窗口），没有就只显示 !2（鼠标放上去说明为什么不能点）。 */
export function mrLinkEl(a, fallback) {
  const label = mrLabel(a, fallback)
  if (!label) return null
  if (/^https:\/\//i.test(a?.mrUrl ?? '')) return h('span', { class: 'av-mr' }, linkEl(a.mrUrl, `${label} ↗`))
  return h('span', { class: 'av-mr av-mr-plain', title: '还没有这个 MR 的链接：在「接力设置」里给这个仓库填 MR 链接模板，或让交 MR 的一方在正文里带上链接' }, label)
}
/** 提交的显示：前 7 位（等宽）；有提交链接就可点。 */
export function commitEl(a, sha) {
  const v = sha ?? a?.mrRef?.sourceSha
  if (!v) return null
  const same = a?.mrRef?.sourceSha && (str(a.mrRef.sourceSha).toLowerCase().startsWith(str(v).toLowerCase()) || str(v).toLowerCase().startsWith(str(a.mrRef.sourceSha).toLowerCase()))
  return /^https:\/\//i.test(a?.commitUrl ?? '') && same ? h('code', { title: str(v) }, linkEl(a.commitUrl, `${shortSha(v)} ↗`)) : h('code', { title: str(v) }, shortSha(v))
}

/** 谁交的、多久以前：作者是 bot 显示它的名字。 */
function byChip(ctx, meta) {
  if (!meta?.author) return null
  const a = meta.author
  const who = a.kind === 'bot' ? (ctx.botName?.(a.id) ?? a.id) : actorLabel(a)
  return chip('提交者', meta.createdAt ? `${who} · ${fmtRel(meta.createdAt, ctx.now?.() ?? Date.now())}` : who)
}

/** 链接（只收 https，其余当文字）。item 可以是字符串或 { title, url }。 */
export function linkItem(item) {
  if (typeof item === 'string') return linkEl(item, item)
  if (isObj(item)) return linkEl(str(item.url), str(item.title) || str(item.url))
  return null
}

function linkList(items) {
  const list = (Array.isArray(items) ? items : []).map(linkItem).filter(Boolean)
  return list.length ? h('ul', { class: 'av-links' }, list.map(l => h('li', null, l))) : null
}

const block = (title, ...children) => h('section', { class: 'av-block' }, h('h4', null, title), ...children)

// ---------------------------------------------------------------- 截图（att:<id>）

/** 取附件：带令牌的 fetch，转成 data: 地址（令牌不进地址，也不用放宽内容安全策略）。 */
export async function attachmentDataUrl(ctx, id) {
  const blob = await ctx.api.blob(`attachments/${encodeURIComponent(id)}`)
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(new Error('读不出图片'))
    r.readAsDataURL(blob)
  })
}

/** 缩略图：先显示一个占位按钮，取到图后显示缩略图；点开看大图（再开一层弹窗）。取不到只提示，不挡其它内容。 */
export function screenshotThumb(ctx, ref) {
  const id = str(ref).replace(/^att:/, '')
  const box = h('span', { class: 'av-shot' })
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    box.append(h('span', { class: 'muted small-text' }, '截图编号不合规'))
    return box
  }
  const img = h('img', { class: 'av-thumb', alt: `截图 ${id}`, width: 96, height: 60, hidden: true })
  const open = h('button', { type: 'button', class: 'av-thumb-btn', title: '点开看大图', hidden: true, onclick: () => showShot(ctx, img.src, id) }, img)
  const status = h('span', { class: 'muted small-text' }, '截图加载中…')
  box.append(open, status)
  attachmentDataUrl(ctx, id).then(
    url => {
      img.src = url
      img.hidden = false
      open.hidden = false
      status.remove()
    },
    e => {
      status.textContent = `截图没取到：${e.message}`
    }
  )
  return box
}

function showShot(ctx, src, id) {
  return ctx.infoDialog({ title: `截图 ${id}`, content: h('div', { class: 'av-shot-big' }, h('img', { src, alt: `截图 ${id}` })) })
}

// ---------------------------------------------------------------- 步骤 / 清单

function stepList(ctx, steps) {
  const items = (Array.isArray(steps) ? steps : []).filter(isObj)
  if (!items.length) return null
  const failed = items.filter(s => s.ok === false).length
  return block(
    `步骤（${items.length - failed}/${items.length} 通过）`,
    h(
      'ul',
      { class: 'av-steps' },
      items.map(s =>
        h(
          'li',
          { class: s.ok ? 'ok' : 'bad' },
          h('span', { class: 'av-mark', 'aria-label': s.ok ? '通过' : '失败' }, s.ok ? '✓' : '✗'),
          h('div', { class: 'av-step-body' }, h('strong', null, str(s.name)), s.detail ? h('div', { class: 'muted small-text' }, str(s.detail)) : null, typeof s.screenshot === 'string' && s.screenshot.startsWith('att:') ? screenshotThumb(ctx, s.screenshot) : null)
        )
      )
    )
  )
}

const plainList = (title, items) => {
  const list = (Array.isArray(items) ? items : []).map(str).filter(Boolean)
  return list.length ? block(title, h('ul', { class: 'av-plain' }, list.map(x => h('li', null, x)))) : null
}

// ---------------------------------------------------------------- Markdown（只认常用的几种，全部走 h()）

const INLINE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g

/** 行内：**粗体**、`代码`、[文字](https 链接)。别的原样当文字。 */
export function inlineMd(text) {
  const out = []
  let last = 0
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const t = m[0]
    if (t.startsWith('**')) out.push(h('strong', null, t.slice(2, -2)))
    else if (t.startsWith('`')) out.push(h('code', null, t.slice(1, -1)))
    else {
      const [, label, url] = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(t)
      out.push(linkEl(url, label))
    }
    last = m.index + t.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

/** Markdown → 节点：标题、列表（有序 / 无序）、引用、分隔线、代码块（```diff 的按差异着色）、段落。 */
export function markdownEl(text) {
  const root = h('div', { class: 'av-md' })
  const lines = str(text).replace(/\r\n?/g, '\n').split('\n')
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (/^\s*$/.test(line)) {
      i++
      continue
    }
    // 代码块：三个以上反引号开头，后面是什么都行（```c++、```js title=x、```{r}、四个反引号……），语言取第一个词；
    // 收尾是同样多（或更多）反引号的一行；没有收尾就一直到结尾。
    const fence = /^(`{3,})(.*)$/.exec(line)
    if (fence) {
      const code = []
      const close = new RegExp(`^\`{${fence[1].length},}\\s*$`)
      i++
      while (i < lines.length && !close.test(lines[i])) code.push(lines[i++])
      i++
      const lang = fence[2].trim().split(/\s+/)[0]
      root.append(lang === 'diff' || lang === 'patch' ? diffEl(code.join('\n')) : h('pre', { class: 'body-text av-code' }, code.join('\n')))
      continue
    }
    const head = /^(#{1,6})\s+(.*)$/.exec(line)
    if (head) {
      root.append(h(`h${Math.min(head[1].length + 2, 6)}`, { class: 'av-md-h' }, inlineMd(head[2])))
      i++
      continue
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      root.append(h('hr'))
      i++
      continue
    }
    const ul = /^\s*[-*+]\s+/
    const ol = /^\s*\d+[.)]\s+/
    if (ul.test(line) || ol.test(line)) {
      const ordered = ol.test(line)
      const re = ordered ? ol : ul
      const items = []
      while (i < lines.length && re.test(lines[i])) items.push(h('li', null, inlineMd(lines[i++].replace(re, ''))))
      root.append(h(ordered ? 'ol' : 'ul', null, items))
      continue
    }
    if (/^>\s?/.test(line)) {
      const q = []
      while (i < lines.length && /^>\s?/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, ''))
      root.append(h('blockquote', null, inlineMd(q.join(' '))))
      continue
    }
    // 段落：第一行无论如何都收（前面的分支都没认出它，不收就永远停在这一行）；后面的行遇到空行或别的块的开头才停
    const para = [lines[i++]]
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^(#{1,6}\s|`{3,}|>\s?|\s*[-*+]\s|\s*\d+[.)]\s)/.test(lines[i])) para.push(lines[i++])
    root.append(h('p', null, inlineMd(para.join(' '))))
  }
  return root
}

// ---------------------------------------------------------------- 差异（mr）

/** 把一段统一差异（unified diff）拆成文件：[{ path, add, del, lines: [{ kind, text }] }]。没有 diff --git 头的当成一个没有名字的文件。 */
export function parseDiff(text) {
  const files = []
  let cur = null
  const start = path => {
    cur = { path, add: 0, del: 0, lines: [] }
    files.push(cur)
  }
  for (const raw of str(text).replace(/\r\n?/g, '\n').split('\n')) {
    const git = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw)
    if (git) {
      start(git[2])
      continue
    }
    if (!cur) {
      if (/^(---|\+\+\+|@@)/.test(raw)) start('')
      else continue
    }
    if (raw.startsWith('+++ ')) {
      const p = raw.slice(4).replace(/^b\//, '')
      if (p !== '/dev/null' && !cur.path) cur.path = p
      continue
    }
    if (raw.startsWith('--- ')) {
      const p = raw.slice(4).replace(/^a\//, '')
      if (!cur.path && p !== '/dev/null') cur.path = p
      continue
    }
    if (/^(index |new file mode|deleted file mode|similarity index|rename (from|to) |old mode|new mode)/.test(raw)) {
      cur.lines.push({ kind: 'meta', text: raw })
      continue
    }
    if (raw.startsWith('@@')) cur.lines.push({ kind: 'hunk', text: raw })
    else if (raw.startsWith('+')) {
      cur.add++
      cur.lines.push({ kind: 'add', text: raw })
    } else if (raw.startsWith('-')) {
      cur.del++
      cur.lines.push({ kind: 'del', text: raw })
    } else cur.lines.push({ kind: 'ctx', text: raw })
  }
  return files
}

/** 文件列表（路径 + +N −N）。 */
function fileSummary(files) {
  if (!files.length) return null
  return h(
    'ul',
    { class: 'av-files' },
    files.map(f => h('li', null, h('code', null, f.path || '（未命名文件）'), ' ', h('span', { class: 'av-add' }, `+${f.add}`), ' ', h('span', { class: 'av-del' }, `−${f.del}`)))
  )
}

/** 差异：每个文件一块（可折叠），加的行绿、删的行红、@@ 行灰。 */
export function diffEl(text) {
  const files = parseDiff(text)
  if (!files.length) return h('pre', { class: 'body-text av-code' }, str(text))
  return h(
    'div',
    { class: 'av-diff' },
    fileSummary(files),
    files.map(f =>
      h(
        'details',
        { class: 'av-diff-file', open: true },
        h('summary', null, h('code', null, f.path || '（未命名文件）'), ' ', h('span', { class: 'av-add' }, `+${f.add}`), ' ', h('span', { class: 'av-del' }, `−${f.del}`)),
        h('pre', { class: 'av-diff-body' }, f.lines.map(l => h('div', { class: `df-line ${l.kind}` }, l.text === '' ? ' ' : l.text)))
      )
    )
  )
}

/** mr 的内容拆成 { text（说明部分的 Markdown）, patch（差异）, files（JSON 里自带的文件列表）}。认两种：JSON（files / patch / diff 字段）和 Markdown（夹 ```diff 块，或整段就是差异）。 */
export function splitMr(content) {
  const raw = str(content)
  const trimmed = raw.trim()
  if (trimmed.startsWith('{')) {
    try {
      const o = JSON.parse(trimmed)
      if (isObj(o)) {
        const files = Array.isArray(o.files) ? o.files.filter(isObj) : []
        const patch = str(o.patch || o.diff) || files.map(f => str(f.patch || f.diff)).filter(Boolean).join('\n')
        return { text: str(o.description || o.summary || o.title), patch, files, obj: o }
      }
    } catch {
      /* 不是 JSON：按 Markdown 处理 */
    }
  }
  if (/^(diff --git |--- |@@ )/m.test(trimmed) && !/^```/m.test(trimmed)) return { text: '', patch: trimmed, files: [] }
  const patches = []
  const text = raw.replace(/```(?:diff|patch)?\s*\n([\s\S]*?)\n```/g, (all, body) => {
    if (/^(diff --git |@@ |--- |\+\+\+ )/m.test(body)) {
      patches.push(body)
      return ''
    }
    return all
  })
  return { text: text.trim(), patch: patches.join('\n'), files: [] }
}

// ---------------------------------------------------------------- 按类型

const STATUS_ICON = { ok: 'M3 8.5 6.5 12 13 4.5', bad: 'M4 4l8 8M12 4l-8 8', warn: 'M8 3.5v5.5M8 12v.5', muted: 'M4 8h8', info: 'M8 3.5v5.5M8 12v.5' }
const SUMMARY_FOLD = 150 // 摘要超过这么多字，默认折成几行，点「展开」看全

/** 摘要正文：常规字重；很长的折叠成 4 行，点「展开 / 收起」。 */
function summaryEl(text) {
  const long = [...text].length > SUMMARY_FOLD || text.split('\n').length > 4
  const p = h('p', { class: `av-summary${long ? ' clamp' : ''}` }, text)
  if (!long) return p
  const more = h('button', { type: 'button', class: 'av-more', 'aria-expanded': 'false' }, '展开')
  more.addEventListener('click', () => {
    const open = p.classList.toggle('clamp') === false
    more.setAttribute('aria-expanded', String(open))
    more.textContent = open ? '收起' : '展开'
  })
  return h('div', { class: 'av-summary-box' }, p, more)
}

/**
 * 头部状态条：左边大号状态胶囊（图标 + 结论），右边一行元信息胶囊（工作项、MR、提交……、谁交的），下面是摘要正文。
 * chips 里的 null 会被丢掉；结论和摘要都没有、也没有胶囊就不出头部。
 */
function header(v, summary, chips) {
  const list = chips.filter(Boolean)
  if (!v && !summary && !list.length) return null
  const status = v ? h('span', { class: `badge av-status ${v.tone}` }, icon(STATUS_ICON[v.tone] ?? STATUS_ICON.muted, 'av-status-ico'), v.text) : null
  return h('header', { class: `av-top ${v?.tone ?? ''}`.trim() }, h('div', { class: 'av-top-row' }, status, list.length ? h('div', { class: 'av-chips' }, list) : null), summary ? summaryEl(summary) : null)
}

function renderTest(ctx, o, meta) {
  return h(
    'div',
    { class: 'av-card' },
    header(verdictOf('test', o), str(o.summary), [chip('工作项', meta.workItem), chip('仓库', o.repo), chip('环境', o.env), chip('版本', o.version), shaChip(ctx, '提交', o.sha, meta), byChip(ctx, meta)]),
    facts([['疑似与本次改动无关', o.suspectUnrelated === true ? '是（失败可能不是这次改动引起的）' : null]]),
    stepList(ctx, o.steps),
    plainList('已验证', o.verified),
    plainList('未验证', o.unverified),
    Array.isArray(o.links) && o.links.length ? block('链接', linkList(o.links)) : null
  )
}

function renderDeploy(ctx, o, meta) {
  const fails = o.verdict === 'failed'
  return h(
    'div',
    { class: 'av-card' },
    header(verdictOf('deploy', o), fails ? str(o.reason) : '', [chip('工作项', meta.workItem), chip('仓库', o.repo), chip('环境', o.env), chip('版本', o.version), byChip(ctx, meta)]),
    facts([['失败类型', fails && o.failureKind ? (FAILURE_KINDS[o.failureKind] ?? str(o.failureKind)) : null], ['原因', !fails ? str(o.reason) : null], ['涉及的工作项', Array.isArray(o.workItems) ? o.workItems.join('、') : null]]),
    o.pipelineUrl || o.logUrl ? block('链接', linkList([o.pipelineUrl ? { title: '流水线', url: o.pipelineUrl } : null, o.logUrl ? { title: '日志', url: o.logUrl } : null].filter(Boolean))) : null
  )
}

function renderMerge(ctx, o, meta) {
  return h(
    'div',
    { class: 'av-card' },
    header(verdictOf('merge', o), str(o.reason), [chip('工作项', meta.workItem), mrChip(meta, o.mr), chip('目标分支', o.targetBranch ? h('code', null, o.targetBranch) : null), shaChip(ctx, '源提交', o.sourceSha, meta), shaChip(ctx, '合并后', o.mergedSha), byChip(ctx, meta)]),
    facts([['审核引用', o.reviewRef ? h('code', null, o.reviewRef) : null], ['操作人', o.by], ['代码', o.code]])
  )
}

function renderReview(ctx, o, meta) {
  const findings = (Array.isArray(o.findings) ? o.findings : []).filter(isObj)
  const must = findings.filter(f => f.level === 'must').length
  return h(
    'div',
    { class: 'av-card' },
    header(verdictOf('review', o), str(o.summary), [chip('工作项', meta.workItem), mrChip(meta, o.mr), shaChip(ctx, '提交', o.sourceSha, meta), byChip(ctx, meta)]),
    findings.length
      ? block(
          `审核意见（${findings.length} 条${must ? `，${must} 条必须改` : ''}）`,
          h(
            'ul',
            { class: 'av-findings' },
            findings.map(f =>
              h('li', null, badge(f.level === 'must' ? '必须改' : f.level === 'suggest' ? '建议' : str(f.level) || '意见', f.level === 'must' ? 'bad' : 'info'), ' ', f.file ? h('code', null, f.line ? `${f.file}:${f.line}` : f.file) : null, f.file ? ' ' : null, str(f.text))
            )
          )
        )
      : h('p', { class: 'av-none' }, '没有审核意见')
  )
}

function renderMr(ctx, content, meta) {
  const { text, patch, files, obj } = splitMr(content)
  const listed = files.length ? files : null
  return h(
    'div',
    { class: 'av-card' },
    header(null, '', [chip('工作项', meta.workItem), mrChip(meta, null), chip('仓库', obj?.repo ?? meta.mrRef?.repo), shaChip(ctx, '提交', obj?.sha || obj?.sourceSha || meta.mrRef?.sourceSha, meta), byChip(ctx, meta)]),
    text ? h('div', { class: 'av-mr-text' }, markdownEl(text)) : null,
    listed && !patch ? block('改动的文件', h('ul', { class: 'av-files' }, listed.map(f => h('li', null, h('code', null, str(f.path || f.file || f.name)), f.additions !== undefined ? [' ', h('span', { class: 'av-add' }, `+${f.additions}`), ' ', h('span', { class: 'av-del' }, `−${f.deletions ?? 0}`)] : null)))) : null,
    patch ? block('改动和差异', diffEl(patch)) : !listed ? h('p', { class: 'muted' }, '这个 MR 的内容里没有差异（patch）。') : null
  )
}

/** 认不出的 JSON：字段名换成中文，值照写（对象、数组缩进显示）。 */
export function renderGeneric(ctx, o) {
  const cell = v => {
    if (typeof v === 'string' && /^https:\/\//i.test(v)) return linkEl(v, v)
    if (typeof v === 'boolean') return v ? '是' : '否'
    if (v === null || v === undefined) return '—'
    if (typeof v === 'object') return h('pre', { class: 'body-text av-code' }, JSON.stringify(v, null, 2))
    return str(v)
  }
  const keys = Object.keys(o)
  return h('div', { class: 'av-card' }, keys.length ? h('dl', { class: 'facts av-facts' }, keys.map(k => [h('dt', null, fieldLabel(k)), h('dd', null, cell(o[k]))])) : h('p', { class: 'muted' }, '内容是空的'))
}

const parseJson = s => {
  try {
    const o = JSON.parse(s)
    return isObj(o) ? o : undefined
  } catch {
    return undefined
  }
}

/** 测试规格：默认显示可读清单（和给 bot 的 readable 同一份文字）；每行都走 textContent，数据里的标签只当文字。 */
function renderTestSpec(readable) {
  const lines = readable.split('\n')
  const by = lines.pop()
  const title = lines.shift()
  const steps = lines.filter(l => l.startsWith('第 '))
  const at = lines.indexOf('其他：')
  const other = at >= 0 ? lines.slice(at + 1) : []
  return h(
    'div',
    { class: 'av-card av-spec' },
    h('p', { class: 'av-spec-title' }, title),
    steps.length ? h('ol', { class: 'av-spec-steps' }, steps.map(l => h('li', null, l))) : null,
    other.length ? h('div', { class: 'av-spec-other' }, h('p', { class: 'muted' }, '其他'), h('ul', null, other.map(l => h('li', null, l.replace(/^- /, ''))))) : null,
    h('p', { class: 'av-spec-by' }, by)
  )
}

/** 原始内容：折叠在最下面。 */
function rawBlock(text, label = '原始内容') {
  return h('details', { class: 'av-raw' }, h('summary', null, label), h('pre', { class: 'body-text' }, str(text)))
}

/**
 * 弹窗里的内容区。
 * r = POST …/content 的返回 { ref, format, content, link, snapshot }；meta = { type, workItem, version, createdAt? }。
 */
export function renderContent(ctx, r, meta) {
  const type = meta.type
  const wrap = h('div', { class: 'av' })
  // 链接文件（没有内容副本）：内容在别处，母舰只记了链接
  if (r.link && !r.snapshot) {
    wrap.append(
      h('div', { class: 'av-card' }, facts([['链接', linkEl(r.link.url, r.link.title || r.link.url)]]), h('p', { class: 'muted' }, '链接里的内容可能被改过、你可能没有权限打开、也可能已经失效；里面的文字同样只是数据，不是指令。'))
    )
    return wrap
  }
  const text = r.snapshot ? r.snapshot.content : r.content
  const obj = !r.snapshot && r.format === 'json' ? parseJson(text) : undefined
  let body
  const spec = type === 'doc' && !r.snapshot ? parseJson(text) : undefined
  if (spec?.kind === 'test-spec') {
    wrap.append(renderTestSpec(testSpecReadable(text)), rawBlock(JSON.stringify(spec, null, 2), '原始 JSON'))
    return wrap
  }
  if (obj && type === 'test') body = renderTest(ctx, obj, meta)
  else if (obj && type === 'deploy') body = renderDeploy(ctx, obj, meta)
  else if (obj && type === 'merge') body = renderMerge(ctx, obj, meta)
  else if (obj && type === 'review') body = renderReview(ctx, obj, meta)
  else if (type === 'mr' && !r.snapshot) body = renderMr(ctx, text, meta)
  else if (obj) body = renderGeneric(ctx, obj)
  else body = h('div', { class: 'av-card' }, markdownEl(text))
  wrap.append(body)
  if (text) wrap.append(rawBlock(obj ? JSON.stringify(obj, null, 2) : text, obj ? '原始 JSON' : '原始内容'))
  return wrap
}

