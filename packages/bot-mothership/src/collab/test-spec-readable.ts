/**
 * 测试规格（doc 产物，内容是 { kind: "test-spec", ... } 的 JSON）的可读文本（Markdown）。
 * 存储不变：产物里还是 JSON；母舰把它还给 bot 时，在原内容旁边多给一个 `readable`，bot 把它念给人听。
 * 纯函数、不抛错。管理后台里有一份同样逻辑的浏览器版（admin-ui/public/js/test-spec-readable.js），两边用同一组用例对照。
 */

const MISSING = '（没写）'
const KNOWN_TOP = new Set(['kind', 'workItem', 'confirmed', 'confirmedBy', 'spec'])
const KNOWN_SPEC = new Set(['steps', 'expectation', 'verified', 'unverified', 'version', 'title', 'workItem'])
const KNOWN_STEP = new Set(['name', 'type', 'request', 'expect', 'do', 'screenshot'])

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
const quoted = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter(x => x !== undefined && x !== null && x !== '').map(x => `「${String(x)}」`)

function apiDo(step: Record<string, unknown>): string {
  const r = isObj(step.request) ? step.request : {}
  if (!nonEmpty(r.path)) return MISSING
  return `${nonEmpty(r.method) ? r.method.toUpperCase() : 'GET'} ${r.path}`
}

function apiExpect(step: Record<string, unknown>): string {
  const e = isObj(step.expect) ? step.expect : {}
  const parts: string[] = []
  if (typeof e.status === 'number') parts.push(`状态码 ${e.status}`)
  for (const k of ['bodyContains', 'mustContain', 'contains']) for (const q of quoted(e[k])) parts.push(`必须出现${q}`)
  for (const k of ['notContains', 'mustNotContain', 'bodyNotContains']) for (const q of quoted(e[k])) parts.push(`不能出现${q}`)
  return parts.join('，')
}

function uiDo(step: Record<string, unknown>): string {
  const parts: string[] = []
  for (const a of Array.isArray(step.do) ? step.do : []) {
    if (!isObj(a)) continue
    if (nonEmpty(a.goto)) parts.push(`打开 ${a.goto}`)
    else if (nonEmpty(a.click)) parts.push(`点击 ${a.click}`)
    else if (isObj(a.fill)) parts.push(`在 ${String(a.fill.selector ?? '')} 填「${String(a.fill.text ?? '')}」`)
    else if (typeof a.wait === 'number') parts.push(`等待 ${a.wait} 毫秒`)
  }
  return parts.join('，')
}

function uiExpect(step: Record<string, unknown>): string {
  const list = Array.isArray(step.expect) ? step.expect : isObj(step.expect) ? [step.expect] : []
  const parts: string[] = []
  for (const e of list) {
    if (!isObj(e)) continue
    const sel = String(e.selector ?? '页面')
    if (typeof e.text === 'string') parts.push(`${sel} 的文字是「${e.text}」`)
    if (typeof e.containsText === 'string') parts.push(`${sel} 里包含「${e.containsText}」`)
    if (typeof e.count === 'number') parts.push(e.count === 0 ? `${sel} 不能出现（0 个）` : `${sel} 有 ${e.count} 个`)
  }
  return parts.join('；')
}

function stepLine(raw: unknown, i: number): string {
  const step = isObj(raw) ? raw : {}
  const type = step.type === 'api' ? '接口' : step.type === 'ui' ? '页面' : nonEmpty(step.type) ? step.type : MISSING
  const what = (step.type === 'api' ? apiDo(step) : step.type === 'ui' ? uiDo(step) : '') || MISSING
  const expect = (step.type === 'api' ? apiExpect(step) : step.type === 'ui' ? uiExpect(step) : '') || MISSING
  return `第 ${i + 1} 步｜${type}｜${nonEmpty(step.name) ? `${step.name}：` : ''}${what}｜期望：${expect}`
}

const show = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s*\n\s*/g, ' ') : (JSON.stringify(v) ?? String(v)))

function others(doc: Record<string, unknown>, spec: Record<string, unknown>, steps: unknown[]): string[] {
  const out: string[] = []
  for (const [k, v] of Object.entries(doc)) if (!KNOWN_TOP.has(k)) out.push(`- ${k}：${show(v)}`)
  for (const [k, v] of Object.entries(spec)) if (!KNOWN_SPEC.has(k)) out.push(`- spec.${k}：${show(v)}`)
  steps.forEach((s, i) => {
    if (isObj(s)) for (const [k, v] of Object.entries(s)) if (!KNOWN_STEP.has(k)) out.push(`- 第 ${i + 1} 步.${k}：${show(v)}`)
  })
  return out.length ? ['其他：', ...out] : []
}

/**
 * 内容是测试规格 → 可读文本；不是测试规格 → undefined（不加 readable）。
 * JSON 解析失败：内容看起来是测试规格就原样返回（回退成原文），否则 undefined。永不抛错。
 */
export function testSpecReadable(content: string): string | undefined {
  try {
    let doc: unknown
    try {
      doc = JSON.parse(content)
    } catch {
      return /"kind"\s*:\s*"test-spec"/.test(content) ? content : undefined
    }
    if (!isObj(doc) || doc.kind !== 'test-spec') return undefined
    const spec = isObj(doc.spec) ? doc.spec : {}
    const steps = Array.isArray(spec.steps) ? spec.steps : []
    const confirmed = doc.confirmed === true && nonEmpty(doc.confirmedBy)
    return [`要验证：${nonEmpty(spec.expectation) ? spec.expectation : MISSING}`, ...steps.map(stepLine), ...others(doc, spec, steps), `确认人：${confirmed ? doc.confirmedBy : '还没确认'}`].join('\n')
  } catch {
    return content
  }
}
