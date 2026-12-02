import { readFileSync } from 'node:fs'

/**
 * 预置母舰地址：打包时（release/build-installer.mjs --mothership-url <地址>）写进 tgz 的 preset.json，开源仓库里不写死任何地址。
 * 页面和「申请加入」默认用它，成员不用填。没有这个文件就是没有预置。
 */

/** http(s) 地址，不带账号密码、查询和锚点，去掉末尾斜杠；不合规返回 undefined。 */
export function cleanMothershipUrl(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 300) return undefined
  try {
    const u = new URL(v.trim())
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || u.search || u.hash) return undefined
    return `${u.origin}${u.pathname}`.replace(/\/+$/, '')
  } catch {
    return undefined
  }
}

/** preset.json 在包的根目录（src/ 和 lib/ 都在它的下一层）。 */
export function readPreset(file: URL = new URL('../preset.json', import.meta.url)): { mothershipUrl?: string } {
  try {
    const url = cleanMothershipUrl((JSON.parse(readFileSync(file, 'utf8')) as { mothershipUrl?: unknown }).mothershipUrl)
    return url ? { mothershipUrl: url } : {}
  } catch {
    return {}
  }
}
