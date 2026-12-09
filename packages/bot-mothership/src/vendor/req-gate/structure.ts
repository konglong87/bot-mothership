// 本文件由 packages/req-gate/src 同步而来（在 packages/req-gate 里运行 `pnpm sync`），不要直接改这里。
import { countChars } from './text.ts'
import type { DocItem } from './source.ts'

export interface SectionSpec {
  key: string
  label: string
  aliases: string[]
}

/** 模板必须有的段落。内容没有可写的也要写「无」或「本次不涉及」，不能整段不写（不写 = 没想过）。 */
export const DEFAULT_SECTIONS: SectionSpec[] = [
  { key: 'goal', label: '目标', aliases: ['需求目标', '背景与目标'] },
  { key: 'users', label: '使用者', aliases: ['使用者/角色', '使用者与角色', '角色', '用户'] },
  { key: 'entry', label: '入口', aliases: ['使用入口', '功能入口'] },
  { key: 'flow', label: '正常流程', aliases: ['主流程', '流程', '需求描述'] },
  { key: 'edge', label: '异常与边界', aliases: ['异常', '边界', '异常和边界', '边界与异常'] },
  { key: 'permission', label: '权限', aliases: ['权限要求'] },
  { key: 'data', label: '数据', aliases: ['数据要求'] },
  { key: 'compat', label: '兼容', aliases: ['兼容性', '兼容要求'] },
  { key: 'nongoals', label: '不做', aliases: ['不做什么', '不包含', '本次不做'] },
  { key: 'acceptance', label: '验收标准', aliases: ['验收', '验收条件'] }
]

export interface StructureIssue {
  code: 'no_text' | 'missing_section' | 'empty_section' | 'no_items' | 'acceptance_no_link' | 'acceptance_bad_link' | 'item_uncovered' | 'too_long' | 'too_many_items'
  items: string[]
  text: string
  detail?: string
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')

/** 段落标题行：可带 # 、序号、加粗，冒号后可以直接跟内容。 */
function labelRegex(spec: SectionSpec): RegExp {
  const names = [spec.label, ...spec.aliases].map(n => escape(norm(n))).sort((a, b) => b.length - a.length)
  return new RegExp(`^(?:#{1,6})?(?:\\*\\*)?(?:[0-9一二三四五六七八九十]+[.、)])?(?:\\*\\*)?(?:${names.join('|')})(?:\\*\\*)?(?::(.*))?$`, 'u')
}

/** 逐段检查模板是否齐全：标题在不在、下面有没有内容（标题后的同一行，或到下一个标题之前的行）。 */
export function checkSections(text: string, sections: readonly SectionSpec[]): StructureIssue[] {
  const regexes = sections.map(s => ({ spec: s, re: labelRegex(s) }))
  const lines = text.split(/\r?\n/u)
  const hits = new Map<string, { line: number; inline: string }>()
  const heads: { line: number; key: string }[] = []
  lines.forEach((raw, index) => {
    const line = norm(raw)
    for (const { spec, re } of regexes) {
      const m = re.exec(line)
      if (!m) continue
      heads.push({ line: index, key: spec.key })
      if (!hits.has(spec.key)) hits.set(spec.key, { line: index, inline: (m[1] ?? '').trim() })
      return
    }
  })
  const issues: StructureIssue[] = []
  for (const spec of sections) {
    const hit = hits.get(spec.key)
    if (!hit) {
      issues.push({ code: 'missing_section', items: [], detail: spec.key, text: `缺少「${spec.label}」。没有内容可写也要写「${spec.label}：无」或「本次不涉及」，不能整段不写。` })
      continue
    }
    if (hit.inline) continue
    const next = heads.filter(h => h.line > hit.line).map(h => h.line)[0] ?? lines.length
    const body = lines.slice(hit.line + 1, next).join('').trim()
    if (!body) issues.push({ code: 'empty_section', items: [], detail: spec.key, text: `「${spec.label}」只有标题，下面没有内容。没有可写的也要写「无」。` })
  }
  return issues
}

/** 验收标准 ↔ 规则编号：每条验收标准要对应到存在的规则，每条规则至少被一条验收标准覆盖，没有落空的。 */
export function checkLinks(items: readonly DocItem[]): StructureIssue[] {
  const rules = items.filter(i => i.type === 'rule')
  const acceptance = items.filter(i => i.type === 'acceptance')
  const issues: StructureIssue[] = []
  if (rules.length === 0 || acceptance.length === 0) {
    issues.push({ code: 'no_items', items: [], text: `终稿里没有读到${rules.length === 0 ? '规则条目（R1. …）' : ''}${rules.length === 0 && acceptance.length === 0 ? '和' : ''}${acceptance.length === 0 ? '验收条目（A1. …）' : ''}。规则和验收标准都要一条一条编号写。` })
    return issues
  }
  const known = new Set(rules.map(r => r.id))
  const covered = new Set<string>()
  for (const a of acceptance) {
    if (a.covers.length === 0) issues.push({ code: 'acceptance_no_link', items: [a.id], text: `${a.id} 没有标「对应：R…」：这条验收对着哪条规则？` })
    else {
      const bad = a.covers.filter(c => !known.has(c))
      if (bad.length) issues.push({ code: 'acceptance_bad_link', items: [a.id], text: `${a.id} 对应的 ${bad.join('、')} 不存在。` })
      for (const c of a.covers) covered.add(c)
    }
  }
  for (const r of rules) if (!covered.has(r.id)) issues.push({ code: 'item_uncovered', items: [r.id], text: `${r.id} 没有任何验收标准对应：做完以后怎么看出这条做到了？` })
  return issues
}

/** 范围上限：字数和条目数。 */
export function checkScope(text: string, items: readonly DocItem[], opts: { maxChars: number; maxItems: number }): StructureIssue[] {
  const chars = countChars(text)
  const issues: StructureIssue[] = []
  if (chars === 0) return [{ code: 'no_text', items: [], text: '没有读到需求内容。' }]
  if (chars > opts.maxChars) issues.push({ code: 'too_long', items: [], detail: `${chars}/${opts.maxChars}`, text: `需求终稿 ${chars} 字，超过 ${opts.maxChars} 字的上限。请拆成几个小需求，每个只讲一件事。` })
  const rules = items.filter(i => i.type === 'rule').length
  if (rules > opts.maxItems) issues.push({ code: 'too_many_items', items: [], detail: `${rules}/${opts.maxItems}`, text: `规则有 ${rules} 条，超过 ${opts.maxItems} 条的上限。请拆成几个小需求。` })
  return issues
}
