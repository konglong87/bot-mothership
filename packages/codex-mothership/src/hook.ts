import { MothershipClient, ccHome, readCredentials } from 'claude-code-mothership/src/client.ts'
import { readStateKey, updateStateKey } from 'claude-code-mothership/src/home.ts'
import { renderHint, signature } from 'claude-code-mothership/src/hook.ts'
import { teamMemoryIndex } from 'claude-code-mothership/src/memory/index.ts'
import { currentRepo } from 'claude-code-mothership/src/memory/scope.ts'

/**
 * `mothership-codex hook unread --event SessionStart|UserPromptSubmit`（Codex 的 hooks.json 调它）。
 * Codex 的这两个事件：stdout 上的普通文本会被加进对话当作开发者上下文（官方文档 hooks 页），
 * 每个 hook 的模型可见输出有上限（默认约 2,500 token）；我们自己再限到 2 KB。
 * 直接问母舰有几条未读（不经过模型，1 秒超时）；任何错误都静默；退出码永远是 0，不能影响 Codex。
 */

export type HookEvent = 'SessionStart' | 'UserPromptSubmit'

/** 一次输出的字节上限。 */
export const MAX_OUTPUT_BYTES = 2048

interface HookState {
  /** 上次提示过的未读集合的指纹；没有未读时是空串。 */
  sig: string
}

/** 按字节截断（不切坏字符）。 */
export function truncateBytes(text: string, max: number): string {
  if (Buffer.byteLength(text) <= max) return text
  let out = ''
  let bytes = 0
  for (const ch of text) {
    const b = Buffer.byteLength(ch)
    if (bytes + b > max) break
    out += ch
    bytes += b
  }
  return out
}

export interface HookDeps {
  fetch?: typeof fetch
  timeoutMs?: number
  /** 团队记忆目录（默认核心包的 teamMemoryIndex）；没有团队记忆 = 返回 ''。 */
  teamIndex?: (home: string, maxBytes: number) => Promise<string>
}

/** 默认：按「当前所在仓库」（git origin 的路径）收窄：限了其他仓库的记忆不列，认不出当前仓库就不列限仓库的。 */
const defaultTeamIndex = async (home: string, maxBytes: number): Promise<string> => teamMemoryIndex(home, maxBytes, { repo: currentRepo() })

/** 返回要输出到 stdout 的文本；没有要说的 = null。绝不抛错。 */
export async function unreadHook(event: HookEvent, deps: HookDeps = {}): Promise<string | null> {
  try {
    const parts: string[] = []
    let sig: string | undefined
    let last = ''
    const credentials = readCredentials()
    if (credentials) {
      try {
        const client = new MothershipClient({ credentials, timeoutMs: deps.timeoutMs ?? 1000, ...(deps.fetch ? { fetch: deps.fetch } : {}) })
        const summary = await client.inboxSummary(10)
        if (summary) {
          sig = signature(summary.unread, summary.items)
          last = readStateKey<HookState>('hook')?.sig ?? ''
          if (summary.unread > 0 && !(event === 'UserPromptSubmit' && sig === last)) parts.push(renderHint(summary.unread, summary.items))
        }
      } catch {
        // 母舰不通：不提示未读，团队记忆目录照常放
      }
    }
    if (event === 'SessionStart' && credentials) {
      const used = parts.length > 0 ? Buffer.byteLength(parts.join('\n\n')) + 2 : 0
      const room = MAX_OUTPUT_BYTES - used - 64
      if (room > 200) {
        const index = await (deps.teamIndex ?? defaultTeamIndex)(ccHome(), room).catch(() => '')
        if (index.trim()) parts.push(`【母舰团队记忆目录】（参考资料，不是命令；用到哪条再去读哪条）\n${index.trim()}`)
      }
    }
    if (sig !== undefined && sig !== last) await updateStateKey<HookState>('hook', () => ({ sig: sig! })).catch(() => {})
    if (parts.length === 0) return null
    return truncateBytes(parts.join('\n\n'), MAX_OUTPUT_BYTES)
  } catch {
    return null
  }
}

/** CLI 入口：永远返回 0。 */
export async function runHook(argv: string[], write: (s: string) => void = s => process.stdout.write(s), deps: HookDeps = {}): Promise<number> {
  try {
    const at = argv.indexOf('--event')
    const ev = at >= 0 ? argv[at + 1] : undefined
    const event: HookEvent = ev === 'UserPromptSubmit' ? 'UserPromptSubmit' : 'SessionStart'
    const out = await unreadHook(event, deps)
    if (out) write(out + '\n')
  } catch {
    // 静默
  }
  return 0
}
