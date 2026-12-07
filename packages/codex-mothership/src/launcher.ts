import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

/**
 * 写进 config.toml 和 hooks.json 的启动命令。Codex（尤其桌面端）启动 MCP 服务和 hook 时的 PATH 很短，
 * 找不到 `mothership-codex`、甚至找不到 `node`，所以默认写绝对路径：当前 node + 打包好的单文件（dist/mothership-codex.mjs）。
 * 返回命令前缀（不含子命令），例如 [ '/usr/local/bin/node', '/opt/codex-mothership/dist/mothership-codex.mjs' ]。
 */

export const BUNDLE_NAME = 'mothership-codex.mjs'

export interface LauncherDeps {
  node?: string
  argv1?: string | undefined
  exists?: (p: string) => boolean
  realpath?: (p: string) => string
}

export function resolveLauncher(d: LauncherDeps = {}): string[] {
  const node = d.node ?? process.execPath
  const argv1 = d.argv1 ?? process.argv[1]
  const exists = d.exists ?? existsSync
  const real = d.realpath ?? ((p: string) => realpathSync(p))
  if (!argv1) return ['mothership-codex']
  let entry: string
  try {
    entry = real(argv1)
  } catch {
    return ['mothership-codex']
  }
  if (basename(entry) === BUNDLE_NAME) return [node, entry]
  const bundled = join(dirname(entry), '..', 'dist', BUNDLE_NAME)
  if (basename(entry) === 'mothership-codex' && exists(bundled)) return [node, real(bundled)]
  return basename(entry) === 'mothership-codex' ? [node, entry] : ['mothership-codex']
}

/** 给 shell 用的引用（hook 命令是一整条字符串，路径里可能有空格）。 */
export const shellQuote = (s: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`)
export const shellJoin = (parts: string[]): string => parts.map(shellQuote).join(' ')
