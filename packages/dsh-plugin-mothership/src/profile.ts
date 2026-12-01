import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DsBotClient } from './dsbot.ts'
import type { MemberProfile } from './types.ts'

/**
 * 成员在名录里的资料（名字、头像、简介）：默认直接取 DS Bot 里这个 bot 的名字、头像、角色说明——成员在 DS Bot 里本来就会设。
 *
 * 取法（ds-bot 0.4.3）：
 *   名字、角色说明 → 本机 API 的 GET /v1/bots 里有（name、role）；DSH 停着时读 state.json。
 *   头像 → 本机 API **不返回**头像（bot 摘要里没有）。state.json 里 bots[id].avatar 是 `{ shape: 'whale' }`（内置形象，没有图片）
 *          或 `{ image: 'data:image/png;base64,…' }`（成员上传的图，PNG / JPEG / WebP / GIF，DS Bot 自己限 160 KB）。
 *          所以只有「上传过图」的才有头像可带；内置形象没有图，不带。母体收 ≤64 KB 的 data URL，更大的这里没有缩图工具，不带，说明原因。
 */

/** 母体收的头像上限（data URL 字符数）。 */
export const MAX_AVATAR = 64 * 1024

const IMAGE_URL = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/

export interface LocalProfile {
  /** DS Bot 里的名字。 */
  name: string
  /** DS Bot 里的角色说明（一句话，≤200 字）。 */
  description: string
  /** 能带的头像（data URL，≤64 KB）；没有或带不了就没有这个字段。 */
  avatar?: string
  /** 头像没带的原因（给 login 打印用）。 */
  avatarNote?: string
}

const oneLine200 = (v: string): string => v.replace(/\s+/g, ' ').trim().slice(0, 200)

/** 头像的指纹：变了才同步。 */
export const avatarHash = (avatar: string | undefined): string => (avatar ? createHash('sha256').update(avatar).digest('hex').slice(0, 16) : '')

/** 从 state.json 读这个 bot 的名字、角色说明和头像（读不到返回 undefined）。 */
export function readLocalProfile(dsHome: string, bot: string): LocalProfile | undefined {
  let state: { bots?: Record<string, { id?: string; name?: string; role?: string; avatar?: { image?: unknown } }> }
  try {
    state = JSON.parse(readFileSync(join(dsHome, 'state.json'), 'utf8'))
  } catch {
    return undefined
  }
  const hit = Object.entries(state.bots ?? {}).map(([k, v]) => ({ ...v, id: v.id ?? k })).find(b => b.id === bot || b.name === bot)
  if (!hit) return undefined
  const out: LocalProfile = { name: hit.name ?? hit.id, description: oneLine200(hit.role ?? '') }
  const image = hit.avatar?.image
  if (typeof image !== 'string' || !image) out.avatarNote = '这个 bot 用的是 DS Bot 的内置形象（没有上传图片）'
  else if (!IMAGE_URL.test(image)) out.avatarNote = '头像格式不认识（只认 PNG / JPEG / WebP / GIF 的 base64 data URL）'
  else if (image.length > MAX_AVATAR) out.avatarNote = `头像 ${Math.ceil(image.length / 1024)} KB，超过 ${MAX_AVATAR / 1024} KB（插件没有缩图工具）：换一张小一点的图`
  else out.avatar = image
  return out
}

/**
 * 运行中取当前资料：名字和角色说明优先问本机 API（比 state.json 新），头像只能读 state.json；两边都读不到就是 undefined。
 */
export async function currentProfile(o: { dsHome: string; bot: string; ds?: DsBotClient }): Promise<LocalProfile | undefined> {
  const file = readLocalProfile(o.dsHome, o.bot)
  if (!o.ds) return file
  try {
    const hit = await o.ds.resolveBot(o.bot)
    return { name: hit.name, description: oneLine200(hit.role), ...(file?.avatar ? { avatar: file.avatar } : {}), ...(file?.avatarNote ? { avatarNote: file.avatarNote } : {}) }
  } catch {
    return file
  }
}

/** login 要带给母体的资料：`--name` / `--description` 覆盖 DS Bot 里的；头像取 DS Bot 的（取不到就不带）。 */
export function loginProfile(o: { local: LocalProfile | undefined; fallbackName: string; name?: string | undefined; description?: string | undefined; role?: string | undefined }): MemberProfile {
  const description = oneLine200(o.description ?? o.local?.description ?? '')
  return {
    displayName: (o.name ?? o.local?.name ?? o.fallbackName).trim() || o.fallbackName,
    ...(o.local?.avatar ? { avatar: o.local.avatar } : {}),
    ...(description ? { description } : {}),
    ...(o.role ? { role: o.role } : {})
  }
}
