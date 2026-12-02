import { createHash } from 'node:crypto'

/**
 * 给没有编号的人自动取编号（申请加入、群邀请）：团队都是技术小白，不让他们想编号。
 *   - 名字全是 ASCII（字母、数字、空格、标点）：转小写，其余换成连字符，例如 "Zhang San" → zhang-san；
 *   - 名字里有汉字等：生成短编号 m-3f9k（4 位 0-9a-z，由 seed 稳定算出，同一个 seed 永远得到同一个）。
 * 撞了（编号已经有人用）：ASCII 的加 -2、-3…；生成的换一个 seed 再算。
 */
const ASCII_ONLY = /^[\x20-\x7e]+$/

/** ASCII 名字转成编号；不是纯 ASCII、转完是空的就返回 null。 */
export function slugOwner(name: string): string | null {
  const t = name.trim()
  if (!ASCII_ONLY.test(t)) return null
  const slug = t
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
  return slug === '' ? null : slug
}

/** 由 seed 稳定算出的短编号：m- 加 4 位 0-9a-z。 */
export function shortId(seed: string): string {
  const n = createHash('sha256').update(seed).digest().readUInt32BE(0)
  return `m-${(n % 36 ** 4).toString(36).padStart(4, '0')}`
}

/** 建议的主人编号。taken(id) = 这个编号已经有人用了。 */
export async function suggestOwnerId(name: string, seed: string, taken: (id: string) => Promise<boolean>): Promise<string> {
  const slug = slugOwner(name)
  if (slug) {
    if (!(await taken(slug))) return slug
    for (let n = 2; n < 1000; n += 1) if (!(await taken(`${slug}-${n}`))) return `${slug}-${n}`
  }
  for (let n = 0; n < 1000; n += 1) {
    const id = shortId(n === 0 ? seed : `${seed}#${n}`)
    if (!(await taken(id))) return id
  }
  throw new Error('编号连续撞车，放弃')
}

/** 建议的 bot 编号：<主人>-bot，撞了加 -2、-3…（吊销过的 bot 编号也算被占用）。 */
export async function suggestBotId(owner: string, taken: (id: string) => Promise<boolean>): Promise<string> {
  const base = `${owner}-bot`
  if (!(await taken(base))) return base
  for (let n = 2; n < 1000; n += 1) if (!(await taken(`${base}-${n}`))) return `${base}-${n}`
  throw new Error('编号连续撞车，放弃')
}
