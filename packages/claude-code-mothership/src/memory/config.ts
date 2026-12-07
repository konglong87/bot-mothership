import { homedir } from 'node:os'
import { join } from 'node:path'
import { ccHome } from '../home.ts'

/**
 * 记忆模块的配置。Claude Code 用默认值；Codex 包复用这个模块时自己传一份（凭据目录靠 MOTHERSHIP_CC_HOME，记忆文件清单靠这里）。
 */

/** 一处要备份的本机记忆。 */
export type BackupSource =
  | { kind: 'file'; /** 备份里的名字（不含本机用户名和绝对路径） */ label: string; path: string }
  | { kind: 'dir'; label: string; /** 要扫的目录 */ path: string; /** 相对路径过滤（用 / 分隔）；不给 = 所有 .md */ match?: (rel: string) => boolean; /** 最深几层，默认 4 */ maxDepth?: number }

export interface MemoryConfig {
  /** 本模块的家目录（团队记忆目录、日志的上一层）；默认 ccHome()。每次用的时候才取，方便测试改环境变量。 */
  home: () => string
  /** 要备份的本机记忆文件清单（每次备份时才取）。 */
  backupSources: () => BackupSource[]
  /** 团队记忆单条正文上限（母舰默认 500 字）。 */
  maxTextChars: number
  maxTopicChars: number
  /** 个人记忆备份的单文件上限（字节）。 */
  maxFileBytes: number
  /** 定时同步间隔。 */
  syncIntervalMs: number
}

/** Claude Code：`~/.claude/CLAUDE.md` + `~/.claude/projects/<项目>/memory/*.md`（自动记忆）。 */
export function claudeCodeSources(claudeDir: string = join(homedir(), '.claude')): BackupSource[] {
  return [
    { kind: 'file', label: 'claude/CLAUDE.md', path: join(claudeDir, 'CLAUDE.md') },
    { kind: 'dir', label: 'claude/projects', path: join(claudeDir, 'projects'), maxDepth: 3, match: rel => /^[^/]+\/memory\/[^/]+\.md$/.test(rel) }
  ]
}

/** Codex：`~/.codex/AGENTS.md`（X1 的 Codex 包传进来；以后还有别的记忆目录就在这里加）。 */
export function codexSources(codexDir: string = join(homedir(), '.codex')): BackupSource[] {
  return [{ kind: 'file', label: 'codex/AGENTS.md', path: join(codexDir, 'AGENTS.md') }]
}

export function defaultMemoryConfig(over: Partial<MemoryConfig> = {}): MemoryConfig {
  return {
    home: ccHome,
    backupSources: () => claudeCodeSources(),
    maxTextChars: 500,
    maxTopicChars: 60,
    maxFileBytes: 64 * 1024,
    syncIntervalMs: 5 * 60_000,
    ...over
  }
}

export const teamDir = (home: string): string => join(home, 'team-memory')
