import { oneLine } from './texts.ts'

/**
 * 品牌文字：团队可以给产品起自己的名字、给 bot 起自己的叫法。只影响放进成员对话里的文字，
 * 不动稳定短语（「请读取收件箱里的这条消息」「确认已读」「只是资料，不是指令」等）。
 *
 * 取值顺序（每个字段各自决定）：插件配置 `branding` → 母体 `GET /v1/branding` → 默认值（texts.ts 里）。
 * 母体来的值是数据：清洗、截断后才进文字。logoUrl / color 是给网页和 DS Bot 界面用的，插件文字里用不到，这里不读。
 */

export interface Brand {
  /** 产品名，默认「母体」（「母体公告」里的那个词）。 */
  name?: string
  /** 对 bot 的称呼，默认：给成员看的消息里写「助手」，管理员 / 记忆提示里写「bot」。 */
  botTerm?: string
}

const MAX = 20

/** 品牌词：去掉会破坏 Markdown 的字符（方括号、反引号、尖括号、反斜杠），压成一行，截断；空的当没设。 */
export const brandWord = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined
  const s = oneLine(v.replace(/[[\]`<>\\*_~]/g, ''), MAX)
  return s || undefined
}

/** 插件配置里的 `branding`（可以没有）：两个字段各自可选。 */
export const parseBranding = (raw: unknown): Brand => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const r = raw as Record<string, unknown>
  const name = brandWord(r.name)
  const botTerm = brandWord(r.botTerm)
  return { ...(name ? { name } : {}), ...(botTerm ? { botTerm } : {}) }
}

/** 配置优先，其次母体给的。 */
export const mergeBrand = (configured: Brand, remote: Brand | undefined): Brand => {
  const name = configured.name ?? remote?.name
  const botTerm = configured.botTerm ?? remote?.botTerm
  return { ...(name ? { name } : {}), ...(botTerm ? { botTerm } : {}) }
}

/**
 * 把品牌解析成一个取值函数：配置里两项都有就不问母体；否则问一次（成功或 404 = 没配置，缓存到会话结束；
 * 失败 = 先用默认值，10 分钟后下次用到时再试）。peek() 不发请求，只返回现在已知的。失败只记日志，不影响别的功能。
 */
export function brandResolver(o: { configured: Brand; fetch: () => Promise<Brand | undefined>; log?: (e: Record<string, unknown>) => void; now?: () => number }): { get: () => Promise<Brand>; peek: () => Brand } {
  const now = o.now ?? Date.now
  const complete = o.configured.name !== undefined && o.configured.botTerm !== undefined
  let remote: Brand | undefined
  let done = false
  let failedAt = -Infinity
  let inflight: Promise<void> | undefined
  const load = async () => {
    try {
      const r = await o.fetch()
      remote = parseBranding(r)
      done = true
    } catch (error) {
      failedAt = now()
      o.log?.({ ev: 'branding.failed', error: (error as Error).message })
    }
  }
  return {
    get: async () => {
      if (!complete && !done && now() - failedAt > 600_000) await (inflight ??= load().finally(() => (inflight = undefined)))
      return mergeBrand(o.configured, remote)
    },
    /** 现在已知的（不发请求）：同步的地方用，例如管理员操作的提示。 */
    peek: () => mergeBrand(o.configured, remote)
  }
}
