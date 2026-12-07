import { codexSources, defaultMemoryConfig } from 'claude-code-mothership/src/memory/config.ts'
import type { MemoryConfig } from 'claude-code-mothership/src/memory/config.ts'
import { agentsMdPath, codexHome } from './paths.ts'

/**
 * Codex 的记忆（第一期，和 Claude Code 同一套模块）：
 *  - 团队记忆：母舰 → 本机 `~/.config/mothership-codex/team-memory/`（目录由 hook 放进会话；不改用户的 AGENTS.md）；
 *  - 个人备份（默认关，`mothership-codex memory backup on` 打开）：只备份 `~/.codex/AGENTS.md`（脱敏后）；
 *    Codex 自己的「Memories」是本机从对话里自动生成的，不同步。
 */

/** 个人备份的文件清单：只有 AGENTS.md。 */
export const codexBackupFiles = (home: string = codexHome()): string[] => [agentsMdPath(home)]

/** 记忆模块用的配置：家目录靠 MOTHERSHIP_CC_HOME，备份清单换成 Codex 的。 */
export function codexMemoryConfig(home: () => string = () => codexHome()): MemoryConfig {
  return defaultMemoryConfig({ backupSources: () => codexSources(home()) })
}
