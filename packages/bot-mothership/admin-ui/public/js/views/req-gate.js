import { h } from '../dom.js'
import { badge, button } from '../ui.js'

/** 需求门禁的页面片段：检查报告、和上一版的差异、终稿。工作项详情和关卡详情共用。 */

const KIND = { contradiction: '前后矛盾', logic_gap: '逻辑漏洞', ambiguity: '表述含糊', unverifiable: '验收标准无法验证', edge_case: '边界与异常没写', conflict: '和现有功能冲突', compliance: '合规提示' }
const STATE = { dispatched: '检查中', reported: '已出报告', superseded: '已作废', no_checker: '没有检查员', unreadable: '没有可检查的正文' }
export const checkStateLabel = s => STATE[s] ?? s

const quoted = quotes => (quotes ?? []).map(q => h('blockquote', { class: 'rg-quote' }, q))

/** 检查报告。waivers：整个工作项里人说过「不改」的（报告里的 waived 已经带了理由，这里不重复）。 */
export function reportBlock(r, { onWaive } = {}) {
  if (!r) return h('p', { class: 'muted' }, '还没有检查报告')
  const s = r.stats ?? {}
  return h(
    'div',
    { class: 'rg-report' },
    h('p', null, badge(r.verdict === 'clean' ? '没有要处理的问题' : '有问题要处理', r.verdict === 'clean' ? 'ok' : 'bad'), ' ', h('span', { class: 'muted' }, `清单版本 ${r.checklistRevision || '内置'} · ${r.createdAt}`)),
    h('p', { class: 'muted' }, `规则 ${s.rules ?? 0} 条 · 验收 ${s.acceptance ?? 0} 条 · 人的原话 ${s.humanQuotes ?? 0} 条（对话里核对上 ${s.humanQuotesFound ?? 0}）· 人确认过的建议 ${s.confirmedSuggestions ?? 0} 条 · ${s.chars ?? 0} 字`),
    r.checkerSummary ? h('p', null, h('b', null, '检查员总结：'), r.checkerSummary) : null,
    h('p', { class: r.conflictCheck?.status === 'checked' ? 'muted' : 'rg-warn' }, h('b', null, '和现有功能是否冲突：'), r.conflictCheck?.status === 'checked' ? '已核对' : '未核对', r.conflictCheck?.note ? `（${r.conflictCheck.note}）` : ''),
    r.dropped ? h('p', { class: 'muted' }, `检查员还报了 ${r.dropped} 个问题，引用在原文里找不到，母舰已丢弃。`) : null,
    r.flags?.length ? h('div', { class: 'rg-flags' }, h('h4', null, `要重点看（${r.flags.length}）`), h('ul', null, r.flags.map(f => h('li', null, badge(f.kind === 'compliance' ? '合规提示' : '敏感词', 'warn'), ' ', f.text, quoted(f.quotes))))) : null,
    r.program?.length ? h('div', null, h('h4', null, `程序检查的问题（${r.program.length}）`), h('ul', null, r.program.map(p => h('li', null, p.text)))) : null,
    r.problems?.length ? h('div', null, h('h4', null, `检查员的问题（${r.problems.length}）`), h('ul', null, r.problems.map(p => h('li', null, badge(KIND[p.kind] ?? p.kind, 'bad'), ' ', h('code', null, p.id), quoted(p.quotes), h('div', null, p.explanation), p.fix ? h('div', { class: 'muted' }, `建议：${p.fix}`) : null, onWaive ? h('div', null, button('记「不改」…', { title: `指示人说这条不改：写一句理由，下一轮检查不再提它`, onclick: () => onWaive(p) })) : null)))) : null,
    r.waived?.length
      ? h('div', { class: 'rg-waived' }, h('h4', null, `人说过「不改」（${r.waived.length}）`), h('ul', null, r.waived.map(w => h('li', null, badge(KIND[w.problem.kind] ?? w.problem.kind, 'muted'), quoted(w.problem.quotes), h('div', null, h('b', null, '理由：'), w.waiver.reason), h('div', { class: 'muted' }, `${w.waiver.via === 'bot' ? `产品 bot ${w.waiver.by} 转述` : w.waiver.onBehalfOf ? `${w.waiver.by} 代 ${w.waiver.onBehalfOf} 记的` : `${w.waiver.by} 本人记的`} · ${w.waiver.at}`, w.waiver.via === 'bot' ? ` · 人的原话「${w.waiver.humanQuote ?? ''}」${w.waiver.humanQuoteVerified ? '（对话里核对上了）' : '（对话里没核对上）'}` : '')))))
      : null
  )
}

/** 和上一版的差异（逐行）。 */
export function diffBlock(diff) {
  if (!diff) return h('p', { class: 'muted' }, '这是第一版，没有上一版可比')
  const changed = diff.filter(l => l.op !== 'same').length
  if (!changed) return h('p', { class: 'muted' }, '和上一版一字不差')
  return h('pre', { class: 'rg-diff' }, diff.map(l => h('div', { class: `rg-${l.op}` }, `${l.op === 'add' ? '+ ' : l.op === 'del' ? '- ' : '  '}${l.text}`)))
}

/** 关卡详情弹窗里的内容：终稿、报告、和上一版的差异。g = GET gates/:id 的返回（带 reqGate）。 */
export function gateContent(g) {
  const r = g.reqGate
  if (!r) return h('p', { class: 'muted' }, '没有可显示的内容')
  return h(
    'div',
    { class: 'rg-gate' },
    h('p', { class: 'muted' }, `需求 ${r.ref} · 指示人 ${r.instructor ?? '—'}${r.transcript ? ` · 对话记录 ${r.transcript.turns} 条` : ' · 没有附对话记录'}`),
    h('h3', null, '检查报告'),
    reportBlock(r.report),
    h('h3', null, r.previous ? `和上一版（${r.previous.ref}）的差异` : '和上一版的差异'),
    diffBlock(r.diff),
    h('details', null, h('summary', null, '终稿全文'), h('pre', { class: 'rg-text' }, r.text))
  )
}

/** 工作项详情里的「需求检查」。d = 详情接口返回的 reqGate（没有就不显示）。 */
/** onWaive(problem)：给检查员报的每个问题加「记「不改」…」按钮（只在最新一份报告、有问题要处理时）；没给就不加。 */
export function workItemBlock(d, { onWaive } = {}) {
  if (!d) return null
  const latest = d.latest
  return h(
    'div',
    { class: 'rg-work' },
    h('h3', null, '需求检查'),
    h('p', { class: 'muted' }, d.checks.map(c => `v${c.version} ${checkStateLabel(c.state)}${c.verdict ? (c.verdict === 'clean' ? '（通过）' : '（有问题）') : ''}`).join(' → ') || '没有检查记录'),
    latest?.note && latest.state !== 'reported' ? h('p', { class: 'rg-warn' }, latest.note) : null,
    latest?.report ? reportBlock(latest.report, latest.state === 'reported' && latest.report.verdict === 'problems' ? { onWaive } : {}) : null,
    d.gates?.length ? h('p', null, '关卡：', d.gates.map(g => [h('code', null, g.id), ` ${g.state === 'pending' ? '待指示人确认' : g.state === 'confirmed' ? '已确认' : g.state === 'rejected' ? '已驳回' : '已作废'} `])) : null
  )
}
