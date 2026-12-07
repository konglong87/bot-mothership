import { homedir } from 'node:os'
import { join } from 'node:path'

/** Codex 配置目录：`CODEX_HOME`，否则 `~/.codex`（桌面端、命令行、IDE 共用）。 */
export function codexHome(env: NodeJS.ProcessEnv = process.env): string {
  const v = env.CODEX_HOME
  return v && v.trim() ? v.trim() : join(homedir(), '.codex')
}

export const configTomlPath = (home: string): string => join(home, 'config.toml')
export const hooksJsonPath = (home: string): string => join(home, 'hooks.json')
export const agentsMdPath = (home: string): string => join(home, 'AGENTS.md')

/** 官方文档里「用户」范围的技能目录：`$HOME/.agents/skills`。可用 MOTHERSHIP_CODEX_SKILLS_DIR 换。 */
export function userSkillsDir(env: NodeJS.ProcessEnv = process.env): string {
  const v = env.MOTHERSHIP_CODEX_SKILLS_DIR
  return v && v.trim() ? v.trim() : join(homedir(), '.agents', 'skills')
}

/** Codex 这个 bot 在本机的数据目录（凭据、状态、日志、团队记忆），和 Claude Code 分开：一个工具一个 bot。 */
export const defaultDataHome = (): string => join(homedir(), '.config', 'mothership-codex')

/** 没设 MOTHERSHIP_CC_HOME 就设成 Codex 自己的目录（核心包的 ccHome() 读这个变量）。 */
export function ensureDataHomeEnv(env: NodeJS.ProcessEnv = process.env): string {
  if (!env.MOTHERSHIP_CC_HOME || !env.MOTHERSHIP_CC_HOME.trim()) env.MOTHERSHIP_CC_HOME = defaultDataHome()
  return env.MOTHERSHIP_CC_HOME
}
