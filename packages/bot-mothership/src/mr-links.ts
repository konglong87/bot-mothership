/**
 * MR / 提交的页面链接（给管理后台把 MR 号、提交号变成可点的链接）。母舰不去访问这些链接，只是拼出来给页面显示。
 *  - 链接模板按仓库写在接力设置里（`mrUrlTemplate` / `commitUrlTemplate`）：只能是 https，占位符 {repo}（仓库名，原样含斜杠）、
 *    {mrId}（MR 号，去掉开头的 !）、{sha}（提交，十六进制）。
 *  - MR 文件正文里自己带了链接（JSON 的 mrUrl / url / webUrl 字段，或正文里看起来像 MR 页面的 https 链接）就优先用它。
 */

const PLACEHOLDER = /\{([A-Za-z]+)\}/g

/** 模板合法吗：https 开头、没有空白和控制字符、长度 ≤ 300、花括号里只能是允许的占位符。返回错误说明，合法返回 undefined。 */
export function templateProblem(value: string, allowed: readonly string[]): string | undefined {
  if (value.length > 300) return '最多 300 个字符'
  if (!/^https:\/\/[^\s\u0000-\u001f\u007f]+$/.test(value)) return '要以 https:// 开头，不能有空格或控制字符'
  for (const m of value.matchAll(PLACEHOLDER)) if (!allowed.includes(m[1]!)) return `不认识的占位符 {${m[1]}}（只能用 ${allowed.map(a => `{${a}}`).join('、')}）`
  if (/[{}]/.test(value.replace(PLACEHOLDER, ''))) return '花括号只能用来写占位符'
  return undefined
}

/** 页面上要用的链接：只收 https、没有空白、能被 URL 解析、不带用户名密码，长度 ≤ 500；不合格返回 null。 */
export function safeHttps(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 500 || /[\s\u0000-\u001f\u007f]/.test(value)) return null
  try {
    const u = new URL(value)
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null
  } catch {
    return null
  }
}

const REPO_OK = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/
const ID_OK = /^[A-Za-z0-9._-]{1,64}$/
const SHA_OK = /^[0-9a-f]{7,64}$/i
const MR_PATH = /merge[_-]?requests?|\/pulls?\/|\/mrs?\//i

/** 按模板拼链接：变量不合规（仓库名、MR 号、提交里有奇怪字符）就不拼，返回 null。 */
export function fillTemplate(template: string | undefined, vars: { repo?: string; mrId?: string; sha?: string }): string | null {
  if (!template) return null
  const mrId = vars.mrId?.replace(/^!/, '')
  const ok: Record<string, string | undefined> = {
    repo: vars.repo && REPO_OK.test(vars.repo) && !vars.repo.includes('..') ? vars.repo : undefined,
    mrId: mrId && ID_OK.test(mrId) ? mrId : undefined,
    sha: vars.sha && SHA_OK.test(vars.sha) ? vars.sha : undefined
  }
  let missing = false
  const filled = template.replace(PLACEHOLDER, (_all, k: string) => {
    const v = ok[k]
    if (v === undefined) missing = true
    return v ?? ''
  })
  return missing ? null : safeHttps(filled)
}

/** MR 文件正文里自带的 MR 链接：JSON 的 mrUrl / url / webUrl / mr_url 字段，或正文里第一个路径像 MR 页面的 https 链接。 */
export function explicitMrUrl(content: string): string | null {
  const text = content.trim()
  if (text.startsWith('{')) {
    try {
      const o = JSON.parse(text) as Record<string, unknown>
      for (const k of ['mrUrl', 'mr_url', 'webUrl', 'url']) {
        const u = safeHttps(o[k])
        if (u) return u
      }
    } catch {
      /* 不是合法 JSON：按文字找 */
    }
  }
  for (const m of text.matchAll(/https:\/\/[^\s<>()\[\]"'`]+/g)) {
    const u = safeHttps(m[0].replace(/[.,;:!?，。；：！？]+$/, ''))
    if (u && MR_PATH.test(u)) return u
  }
  return null
}
