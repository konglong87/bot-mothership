import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CollabError, SAFE_ID } from './collab/types.ts'

/**
 * 测试产物里的截图（契约 7.9）：测试 bot / 来源系统用原始字节上传，母舰按文件头核对真实类型，只收 png / jpeg / webp（不收 SVG）。
 * 文件放在数据目录的 attachments/ 下（0600，不进数据库）：<id>.<ext> + <id>.json（工作项、文件名、大小、哈希、谁传的、什么时候）。
 * id = att_ + 工作项和内容哈希的前 16 位：同一工作项里相同的图片得到同一个 id（幂等）。
 */
export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024
export const MAX_PER_ITEM = 40
export const MAX_PER_ITEM_BYTES = 40 * 1024 * 1024
export const DEFAULT_QUOTA_BYTES = 2 * 1024 * 1024 * 1024
export const RETENTION_DAYS = 90
const TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }
const MIME_OF: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }
const ID_RE = /^att_[0-9a-f]{16}$/

export interface AttachmentMeta {
  id: string
  workItem: string
  name: string
  contentType: string
  bytes: number
  sha256: string
  by: string
  at: string
}

/** 文件头核对真实类型：返回 mime，认不出来 undefined。 */
export function sniff(b: Buffer): string | undefined {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return undefined
}

export class Attachments {
  private readonly dir: string
  private readonly now: () => Date
  private readonly quota: number

  constructor(dir: string, now: () => Date, quota = DEFAULT_QUOTA_BYTES) {
    this.dir = dir
    this.now = now
    this.quota = quota
  }

  private metas(): AttachmentMeta[] {
    if (!existsSync(this.dir)) return []
    const out: AttachmentMeta[] = []
    for (const n of readdirSync(this.dir)) {
      if (!n.endsWith('.json')) continue
      try {
        out.push(JSON.parse(readFileSync(join(this.dir, n), 'utf8')) as AttachmentMeta)
      } catch {
        // 坏文件忽略
      }
    }
    return out
  }

  put(service: string, workItem: string, rawName: string, declaredType: string, bytes: Buffer): AttachmentMeta {
    if (!SAFE_ID.test(workItem) || workItem.length > 64) throw new CollabError('BAD_ID', `工作项编号不合法：${workItem}`)
    const type = declaredType.split(';')[0]!.trim().toLowerCase()
    if (!TYPES[type]) throw new CollabError('BAD_CONTENT', `只收 image/png、image/jpeg、image/webp（不收 SVG 和别的类型），收到：${declaredType || '（没有 content-type）'}`)
    if (bytes.length === 0) throw new CollabError('BAD_CONTENT', '图片是空的')
    if (bytes.length > MAX_ATTACHMENT_BYTES) throw new CollabError('TOO_LARGE', `单个图片最大 ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MiB`)
    const real = sniff(bytes)
    if (real !== type) throw new CollabError('BAD_CONTENT', `文件头显示是 ${real ?? '不认识的格式'}，和声明的 ${type} 不符`)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const id = `att_${createHash('sha256').update(`${workItem}:${sha256}`).digest('hex').slice(0, 16)}`
    const all = this.metas()
    const existing = all.find(m => m.id === id)
    if (existing) return existing
    const mine = all.filter(m => m.workItem === workItem)
    if (mine.length >= MAX_PER_ITEM || mine.reduce((n, m) => n + m.bytes, 0) + bytes.length > MAX_PER_ITEM_BYTES) throw new CollabError('TOO_MANY', `每个工作项最多 ${MAX_PER_ITEM} 张、合计 ${MAX_PER_ITEM_BYTES / 1024 / 1024} MiB`)
    if (all.reduce((n, m) => n + m.bytes, 0) + bytes.length > this.quota) throw new CollabError('QUOTA', '附件总量超过配额，请管理员清理')
    const name = `${rawName.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[._-]+/, '').slice(0, 60) || 'screenshot'}`
    const meta: AttachmentMeta = { id, workItem, name, contentType: type, bytes: bytes.length, sha256, by: service, at: this.now().toISOString() }
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    const file = join(this.dir, `${id}.${TYPES[type]}`)
    writeFileSync(file, bytes, { mode: 0o600 })
    chmodSync(file, 0o600)
    writeFileSync(join(this.dir, `${id}.json`), `${JSON.stringify(meta)}\n`, { mode: 0o600 })
    return meta
  }

  meta(id: string): AttachmentMeta | undefined {
    if (!ID_RE.test(id)) return undefined
    try {
      return JSON.parse(readFileSync(join(this.dir, `${id}.json`), 'utf8')) as AttachmentMeta
    } catch {
      return undefined
    }
  }

  read(id: string): { meta: AttachmentMeta; bytes: Buffer } | undefined {
    const meta = this.meta(id)
    if (!meta) return undefined
    const ext = Object.entries(MIME_OF).find(([, m]) => m === meta.contentType)?.[0]
    try {
      return { meta, bytes: readFileSync(join(this.dir, `${id}.${ext}`)) }
    } catch {
      return undefined
    }
  }

  listFor(workItem: string): AttachmentMeta[] {
    return this.metas().filter(m => m.workItem === workItem).sort((a, b) => a.at.localeCompare(b.at))
  }

  /** 保留 90 天：超过的删掉，返回删了几个。 */
  purge(): number {
    const cutoff = this.now().getTime() - RETENTION_DAYS * 86_400_000
    let n = 0
    for (const m of this.metas()) {
      if (Date.parse(m.at) >= cutoff) continue
      const ext = Object.entries(MIME_OF).find(([, t]) => t === m.contentType)?.[0]
      try {
        unlinkSync(join(this.dir, `${m.id}.${ext}`))
        unlinkSync(join(this.dir, `${m.id}.json`))
        n += 1
      } catch {
        // 已经没了
      }
    }
    return n
  }
}

/** 测试产物里 att:<id> 的引用都要存在、而且属于这个工作项（契约 7.9）。 */
export function attachmentRefs(content: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return []
  }
  const out: string[] = []
  const take = (v: unknown) => {
    if (typeof v === 'string' && v.startsWith('att:')) out.push(v.slice(4))
  }
  const p = parsed as { steps?: Array<{ screenshot?: unknown }>; links?: unknown[] }
  for (const s of p.steps ?? []) take(s?.screenshot)
  for (const l of p.links ?? []) take(typeof l === 'string' ? l : (l as { url?: unknown } | null)?.url)
  return out
}
