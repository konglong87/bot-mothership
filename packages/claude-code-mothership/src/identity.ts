/**
 * 「这个进程是哪个工具的 bot」：命令名（面向用户的提示里写哪个）、产品名、客户端类型（健康上报里写哪个）。
 * 默认是 Claude Code；Codex 包在启动时调 setIdentity 换成自己的（核心包的 MCP 代理、值班、记忆、后台都在它的进程里跑）。
 */
export interface ClientIdentity {
  /** 命令行名，例如 mothership-cc / mothership-codex。 */
  cli: string
  /** 产品名，例如 Claude Code / Codex。 */
  product: string
  /** 母舰名录里的客户端类型（和 login 的 clientKind 一致）。 */
  kind: string
}

const DEFAULT: ClientIdentity = { cli: 'mothership-cc', product: 'Claude Code', kind: 'claude-code' }
let current: ClientIdentity = DEFAULT

export const identity = (): ClientIdentity => current
export const cliName = (): string => current.cli

export function setIdentity(i: Partial<ClientIdentity>): void {
  current = { ...current, ...i }
}

/** 测试用：恢复默认。 */
export function resetIdentity(): void {
  current = DEFAULT
}
