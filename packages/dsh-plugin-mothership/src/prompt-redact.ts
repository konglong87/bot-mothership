/**
 * 会话日志的本机脱敏：在文字离开这台电脑之前，把像密钥 / 令牌 / 身份证号 / 手机号 / 银行卡号的串换成「[已隐藏]」，再截断到 2000 字。
 * 宁可多藏：示例：敏感领域的公司，成员可能贴个人敏感信息。规则全是纯正则，没有网络、没有外部依赖；每条规则都有单元测试（tests/prompt-redact.spec.ts）。
 * 母舰端不再做第二遍脱敏，所以这里是唯一的一道关。
 */

export const HIDDEN = '[已隐藏]'
export const PROMPT_MAX_CHARS = 2000
/** AI 回复：每条最多这么多字（含末尾的「已截断」标记）。 */
export const REPLY_MAX_CHARS = 3000
/** 脱敏之前先把一轮的原文压到这个长度，免得一个超大的回复拖慢正则（被压掉的字数照样算进「已截断 N 字」）。 */
const REPLY_PRE_CAP = 100_000
const TOOLS_MAX_NAMES = 20
const TOOL_NAME_MAX = 60

/** 一条规则：命中的部分换成 HIDDEN；keep = 只换捕获组 2、保留捕获组 1（说明文字、协议头等）。 */
interface Rule {
  re: RegExp
  keep?: boolean
}

const RULES: Rule[] = [
  // ---- 密钥、令牌 ----
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*$/g }, // 只贴了半截
  { re: /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)([^\s@/]+)(?=@)/gi, keep: true }, // 网址里的 用户:密码@
  {
    // 密码 / token / secret / api key …… = 值：只藏值，说明文字留着
    re: /((?:[A-Za-z0-9_-]*?)(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|密码|口令|密钥|令牌)[A-Za-z0-9_-]*["']?\s*[:=：]\s*)("[^"\n]*"|'[^'\n]*'|[^\s,;，；"'`]+)/gi,
    keep: true
  },
  { re: /(\bBearer\s+)([A-Za-z0-9._~+/=-]{8,})/gi, keep: true },
  { re: /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g },
  { re: /\bdsb_(?:live|test)_[A-Za-z0-9]{8,}/g },
  { re: /\bmsi_[A-Za-z0-9_-]{8,}/g },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}/g },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}/g },
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { re: /\bAIza[0-9A-Za-z_-]{35}/g },
  { re: /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g }, // JWT
  // ---- 身份证号（先于银行卡：18 位带 X 结尾的不能被当成 17 位数字）----
  { re: /(?<!\d)[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g },
  { re: /(?<!\d)[1-9]\d{5}\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}(?!\d)/g }, // 15 位旧身份证
  // ---- 银行卡号：16 位以上的连续数字；或每 4 位一组（空格 / 连字符分隔）----
  { re: /(?<!\d)\d{16,}(?!\d)/g },
  { re: /(?<!\d)\d{4}(?:[ -]\d{4}){2,3}[ -]\d{1,4}(?!\d)/g },
  // ---- 手机号 ----
  { re: /(?<!\d)(?:\(?\+?86\)?[- ]?)?1[3-9]\d[- ]?\d{4}[- ]?\d{4}(?!\d)/g },
  { re: /(?<![\d-])\d{3}-\d{2}-\d{4}(?!\d)/g }, // 美国社保号
  { re: /(?<![\d-])(?:\+?1[-. ]?)?(?:\(\d{3}\)\s?|\d{3}[-. ])\d{3}[-. ]\d{4}(?!\d)/g }, // 美国电话（要带分隔符）
  // ---- 又长又像密钥的串（放最后：前面的规则已经处理了有名字的）----
  { re: /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/g },
  { re: /(?<![A-Za-z0-9+/])(?=[A-Za-z0-9+/]*[A-Z])(?=[A-Za-z0-9+/]*[a-z])(?=[A-Za-z0-9+/]*\d)[A-Za-z0-9+/]{40,}={0,2}/g }
]

/** 脱敏。幂等：再处理一遍不变。 */
export function redact(text: string): string {
  let out = text
  for (const rule of RULES) out = rule.keep ? out.replace(rule.re, (_all, head: string) => `${head}${HIDDEN}`) : out.replace(rule.re, HIDDEN)
  return out
}

/** 脱敏 → 去首尾空白 → 超过 2000 字截断（总长不超过 2000，结尾「…」，按字符不按字节，不会切开 emoji）。先脱敏再截断，横跨边界的令牌不会留半截。 */
export function tidyPrompt(text: string): string {
  const clean = redact(text).trim()
  const chars = Array.from(clean)
  return chars.length > PROMPT_MAX_CHARS ? `${chars.slice(0, PROMPT_MAX_CHARS - 1).join('')}…` : clean
}

/**
 * AI 回复的脱敏和截断：规则和人的话完全一样（同一份 redact），只是上限是 3000 字；先脱敏再截断。
 * 超出的部分去掉，结尾加「…（已截断 N 字）」（N = 被去掉的字数），整条（含标记）不超过 3000 字。
 */
export function tidyReply(text: string): string {
  const all = Array.from(text)
  const dropped = Math.max(0, all.length - REPLY_PRE_CAP)
  const clean = Array.from(redact(dropped ? all.slice(0, REPLY_PRE_CAP).join('') : text).trim())
  const total = clean.length + dropped
  if (total <= REPLY_MAX_CHARS) return clean.join('')
  let kept = REPLY_MAX_CHARS
  let marker = ''
  for (let i = 0; i < 6; i += 1) {
    marker = `\n…（已截断 ${total - kept} 字）`
    const next = REPLY_MAX_CHARS - Array.from(marker).length
    if (next === kept) break
    kept = next
  }
  return `${clean.slice(0, kept).join('')}${marker}`
}

/** 「调用了哪些工具」一行：只有工具名和次数，次数多的在前（同样多按先后），最多 20 个名字，名字只留字母数字和 _ . : -；没有就 undefined。 */
export function formatTools(names: readonly string[]): string | undefined {
  const counts = new Map<string, number>()
  for (const raw of names) {
    const name = raw.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, TOOL_NAME_MAX)
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  if (counts.size === 0) return undefined
  return [...counts.entries()]
    .map(([name, n], i) => ({ name, n, i }))
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .slice(0, TOOLS_MAX_NAMES)
    .map(t => `${t.name}×${t.n}`)
    .join(', ')
}
