import { CollabError } from './types.ts'

/** 链接产物（18.1）：只记 url、标题和登记时间；母舰不会去抓取链接的内容（隐私，也避免被拿去探内网）。 */
export interface ArtifactLink {
  url: string
  title?: string
}

const MAX_URL = 2000
const MAX_TITLE = 100
const noControl = (s: string): boolean => !/[\u0000-\u001f\u007f-\u009f\u2028\u2029\s]/.test(s)

/**
 * 域名白名单（配置 artifacts.linkAllowlist）：空 = 不限制（开源默认，任何 https 链接都行）。
 * 条目写法：`example.com` 只匹配这个域名本身；`*.example.com` 匹配它的所有子域名（不含 example.com 本身，要的话两个都写）。
 */
export function hostAllowed(host: string, allowlist: readonly string[]): boolean {
  if (allowlist.length === 0) return true
  const h = host.toLowerCase()
  return allowlist.some(entry => {
    const e = entry.trim().toLowerCase()
    return e.startsWith('*.') ? h.endsWith(e.slice(1)) && h.length > e.length - 1 : h === e
  })
}

/** 校验并规范化链接：只收 https、不带账号密码、域名在白名单里（有白名单时）。不合法抛 CollabError。 */
export function checkLink(input: unknown, allowlist: readonly string[] = []): ArtifactLink {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CollabError('BAD_LINK', 'link 要是 { url, title? } 对象')
  const { url, title } = input as { url?: unknown; title?: unknown }
  if (typeof url !== 'string' || !url || url.length > MAX_URL || !noControl(url)) throw new CollabError('BAD_LINK', `link.url 要是不含空白的链接，最长 ${MAX_URL} 字`)
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new CollabError('BAD_LINK', 'link.url 不是合法的链接')
  }
  if (parsed.protocol !== 'https:') throw new CollabError('BAD_LINK', 'link.url 只收 https 链接')
  if (parsed.username || parsed.password) throw new CollabError('BAD_LINK', 'link.url 不能带账号密码')
  if (!hostAllowed(parsed.hostname, allowlist)) throw new CollabError('LINK_NOT_ALLOWED', `域名 ${parsed.hostname} 不在允许的链接域名里（配置 artifacts.linkAllowlist：${allowlist.join('、')}）。母舰不会抓取链接内容，只防止把大家引到不认识的网站`)
  const out: ArtifactLink = { url: parsed.href }
  if (title !== undefined) {
    if (typeof title !== 'string' || [...title.trim()].length > MAX_TITLE || /[\u0000-\u001f\u007f-\u009f]/.test(title)) throw new CollabError('BAD_LINK', `link.title 最多 ${MAX_TITLE} 个字`)
    if (title.trim()) out.title = title.trim()
  }
  return out
}
