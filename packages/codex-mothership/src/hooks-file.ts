import { existsSync, readFileSync, realpathSync, unlinkSync } from 'node:fs'
import { writeWithBackup } from './config-toml.ts'

/**
 * Codex 的用户 hooks 文件 `$CODEX_HOME/hooks.json`（官方文档 hooks 页：位置、格式、SessionStart / UserPromptSubmit 的输出）。
 * 只加 / 删我们自己的两条（命令里含 `mothership-codex` 和 ` hook unread`），别人的 hooks 原样保留（内容不动，缩进沿用原文件）。
 * 第一次加载时 Codex 要人在 `/hooks`（桌面端：「Review hooks」）里审核、信任；我们不绕过。
 */

export const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit'] as const
type HookEvent = (typeof HOOK_EVENTS)[number]

/** 文件里只剩我们加的东西时，用这个描述识别「这个文件是我们建的」，卸载时整个删掉。 */
const OWNED_DESCRIPTION = 'Managed by mothership-codex (bot-mothership). Safe to delete with `mothership-codex uninstall`.'

export class HooksFileError extends Error {}

interface HandlerGroup {
  matcher?: string
  hooks: Array<Record<string, unknown>>
  [k: string]: unknown
}
interface HooksJson {
  description?: string
  hooks?: Record<string, HandlerGroup[]>
  [k: string]: unknown
}

export const isOurs = (command: unknown): boolean => typeof command === 'string' && command.includes('mothership-codex') && command.includes(' hook unread')

function ourGroup(event: HookEvent, command: string): HandlerGroup {
  return {
    ...(event === 'SessionStart' ? { matcher: 'startup|resume|clear' } : {}),
    hooks: [{ type: 'command', command: `${command} hook unread --event ${event}`, timeout: 5, statusMessage: '母舰：查看未读' }]
  }
}

const groupIsOurs = (g: HandlerGroup): boolean => Array.isArray(g.hooks) && g.hooks.length > 0 && g.hooks.every(h => isOurs(h.command))

function indentOf(text: string): string | number {
  const m = /^\n?([ \t]+)"/m.exec(text)
  return m?.[1] ?? 2
}

function load(path: string): { data: HooksJson; indent: string | number; existed: boolean } {
  if (!existsSync(path)) return { data: {}, indent: 2, existed: false }
  const text = readFileSync(path, 'utf8')
  let data: unknown
  try {
    data = text.trim() ? JSON.parse(text) : {}
  } catch (error) {
    throw new HooksFileError(`${path} 不是合法的 JSON（${error instanceof Error ? error.message : String(error)}），没有改动它。`)
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HooksFileError(`${path} 的顶层不是对象，没有改动它。`)
  const hooks = (data as HooksJson).hooks
  if (hooks !== undefined && (!hooks || typeof hooks !== 'object' || Array.isArray(hooks))) throw new HooksFileError(`${path} 里的 hooks 不是对象，没有改动它。`)
  return { data: data as HooksJson, indent: indentOf(text), existed: true }
}

const serialize = (data: HooksJson, indent: string | number): string => `${JSON.stringify(data, null, indent)}\n`

export type Change = 'added' | 'updated' | 'unchanged'

/** 加（或把已有的我们的两条更新成当前命令）。返回备份路径（原文件不存在 = null）。 */
export function installHooks(path: string, command: string, now?: () => Date): { change: Change; backup: string | null } {
  const loaded = load(path)
  const { indent, existed } = loaded
  const data: HooksJson = existed ? loaded.data : { description: OWNED_DESCRIPTION }
  const before = JSON.stringify(data)
  const hooks = (data.hooks ??= {})
  for (const event of HOOK_EVENTS) {
    const groups = Array.isArray(hooks[event]) ? hooks[event]! : []
    const others = groups.filter(g => !groupIsOurs(g))
    hooks[event] = [...others, ourGroup(event, command)]
  }
  if (JSON.stringify(data) === before) return { change: 'unchanged', backup: null }
  const backup = writeWithBackup(path, serialize(data, indent), now)
  return { change: existed ? (hasAnyOurs(before) ? 'updated' : 'added') : 'added', backup }
}

const hasAnyOurs = (json: string): boolean => json.includes('mothership-codex')

/** 删掉我们的两条；文件是我们建的、删完没有别的内容了就整个删掉。返回是否动了文件。 */
export function uninstallHooks(path: string, now?: () => Date): { removed: boolean; deletedFile: boolean; backup: string | null } {
  if (!existsSync(path)) return { removed: false, deletedFile: false, backup: null }
  const { data, indent } = load(path)
  const hooks = data.hooks
  let removed = false
  if (hooks) {
    for (const event of Object.keys(hooks)) {
      const groups = hooks[event]
      if (!Array.isArray(groups)) continue
      const kept = groups.filter(g => !groupIsOurs(g))
      if (kept.length !== groups.length) removed = true
      if (kept.length > 0) hooks[event] = kept
      else delete hooks[event]
    }
    if (Object.keys(hooks).length === 0) delete data.hooks
  }
  if (!removed) return { removed: false, deletedFile: false, backup: null }
  const rest = Object.keys(data).filter(k => k !== 'description' || data.description !== OWNED_DESCRIPTION)
  if (rest.length === 0) {
    unlinkSync(existsSync(path) ? realpathSync(path) : path)
    return { removed: true, deletedFile: true, backup: null }
  }
  if (data.description === OWNED_DESCRIPTION) delete data.description
  return { removed: true, deletedFile: false, backup: writeWithBackup(path, serialize(data, indent), now) }
}

export interface HooksState {
  exists: boolean
  /** 两个事件里我们的条目各在不在。 */
  installed: Record<HookEvent, boolean>
  error?: string
}

export function inspectHooks(path: string): HooksState {
  const installed: Record<HookEvent, boolean> = { SessionStart: false, UserPromptSubmit: false }
  if (!existsSync(path)) return { exists: false, installed }
  try {
    const { data } = load(path)
    for (const event of HOOK_EVENTS) installed[event] = (data.hooks?.[event] ?? []).some(g => Array.isArray(g.hooks) && g.hooks.some(h => isOurs(h.command)))
    return { exists: true, installed }
  } catch (error) {
    return { exists: true, installed, error: error instanceof Error ? error.message : String(error) }
  }
}
