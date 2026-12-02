// 打包用的 tgz 小工具：不经系统 tar（macOS 的 bsdtar 会把附加属性 com.apple.provenance 打成 AppleDouble「._*」条目和 xattr pax 头，
// pnpm 装包时会把它们落成 `._en.json` 之类的文件，DSH 的插件元数据检查随即报错），纯 Node 读写 ustar / pax。
import { readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync, gzipSync } from 'node:zlib'

const BLOCK = 512

const field = (buf, from, len) => {
  const end = buf.indexOf(0, from)
  return buf.toString('utf8', from, end === -1 || end > from + len ? from + len : end)
}

/** 一个 ustar 头（512 字节）。type：'0' 文件、'x' pax 扩展头。 */
export function tarHeader({ name, size, mode = 0o644, mtime = Math.floor(Date.now() / 1000), type = '0' }) {
  if (Buffer.byteLength(name) > 100) throw new Error(`文件名太长（>100 字节）：${name}`)
  const h = Buffer.alloc(BLOCK)
  const oct = (n, len) => n.toString(8).padStart(len - 1, '0').slice(-(len - 1)) + '\0'
  h.write(name, 0, 'utf8')
  h.write(oct(mode, 8), 100)
  h.write(oct(0, 8), 108)
  h.write(oct(0, 8), 116)
  h.write(oct(size, 12), 124)
  h.write(oct(mtime, 12), 136)
  h.fill(0x20, 148, 156) // 校验和先当空格算
  h.write(type, 156)
  h.write('ustar\0', 257)
  h.write('00', 263)
  let sum = 0
  for (const b of h) sum += b
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
  return h
}

/** 一个条目：头 + 内容（补齐到 512 的整数倍）。 */
export function tarEntry(opts, data) {
  const body = Buffer.from(data)
  const pad = (BLOCK - (body.length % BLOCK)) % BLOCK
  return Buffer.concat([tarHeader({ ...opts, size: body.length }), body, Buffer.alloc(pad)])
}

/** pax 扩展头的内容：每条 "<长度> <键>=<值>\n"。 */
export function paxRecords(pairs) {
  return Buffer.concat(
    Object.entries(pairs).map(([k, v]) => {
      const rest = Buffer.from(` ${k}=${v}\n`)
      let len = rest.length + 1
      while (String(len).length + rest.length !== len) len = String(len).length + rest.length
      return Buffer.concat([Buffer.from(String(len)), rest])
    })
  )
}

const parsePax = body => {
  const out = {}
  let at = 0
  while (at < body.length) {
    const sp = body.indexOf(0x20, at)
    if (sp === -1) break
    const len = Number(body.toString('ascii', at, sp))
    if (!Number.isInteger(len) || len <= 0) break
    const rec = body.toString('utf8', sp + 1, at + len - 1)
    const eq = rec.indexOf('=')
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1)
    at += len
  }
  return out
}

/** 解析 tar：返回条目（名字、类型、pax 记录）和第一个结束块的位置（end）。 */
export function parseTar(buf) {
  const entries = []
  let at = 0
  while (at + BLOCK <= buf.length) {
    const h = buf.subarray(at, at + BLOCK)
    if (h.every(b => b === 0)) break
    const size = parseInt(field(h, 124, 12).trim() || '0', 8)
    const type = String.fromCharCode(h[156] || 0x30)
    const prefix = field(h, 345, 155)
    const name = (prefix ? `${prefix}/` : '') + field(h, 0, 100)
    const bodyStart = at + BLOCK
    const e = { name, type, size, ...(type === 'x' || type === 'g' ? { pax: parsePax(buf.subarray(bodyStart, bodyStart + size)) } : {}) }
    entries.push(e)
    at = bodyStart + Math.ceil(size / BLOCK) * BLOCK
  }
  return { entries, end: at }
}

/** 往 .tgz 里加一个文件（原来的条目一个字节不动地带过去，不带进任何系统附加属性）。 */
export function addFileToTgz(tgzFile, name, data) {
  const tar = gunzipSync(readFileSync(tgzFile))
  const { end } = parseTar(tar)
  const out = Buffer.concat([tar.subarray(0, end), tarEntry({ name }, data), Buffer.alloc(BLOCK * 2)])
  writeFileSync(tgzFile, gzipSync(out, { level: 9 }))
}

/** 检查一个 .tgz：有 `._` 开头的条目（AppleDouble）、.DS_Store、__MACOSX，或任何 pax 头里有 xattr / com.apple 键，就列出问题。 */
export function inspectTgz(tgzFile) {
  const { entries } = parseTar(gunzipSync(readFileSync(tgzFile)))
  const problems = []
  const names = []
  let pendingPath
  for (const e of entries) {
    if (e.type === 'x' || e.type === 'g') {
      for (const [k, v] of Object.entries(e.pax)) {
        if (/xattr|com\.apple|AppleDouble/i.test(k) || /com\.apple\./.test(v)) problems.push(`pax 头里有附加属性：${k}`)
        if (k === 'path') pendingPath = v
      }
      continue
    }
    const name = pendingPath ?? e.name
    pendingPath = undefined
    names.push(name)
    const base = name.split('/').filter(Boolean).at(-1) ?? ''
    if (base.startsWith('._')) problems.push(`AppleDouble 条目：${name}`)
    if (base === '.DS_Store' || name.split('/').includes('__MACOSX')) problems.push(`macOS 杂物：${name}`)
  }
  return { entries: names, problems }
}
