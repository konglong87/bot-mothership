import { hostname } from 'node:os'
import { deviceLogin } from 'claude-code-mothership/src/login.ts'
import type { LoginOptions } from 'claude-code-mothership/src/login.ts'
import type { Credentials } from 'claude-code-mothership/src/credentials.ts'

/**
 * 设备码登录：直接用核心包的 deviceLogin，登录请求里的客户端类型是 `codex`，
 * 母舰名录里这个 bot 就显示为 Codex；一个工具一个 bot，凭据在 MOTHERSHIP_CC_HOME（默认 ~/.config/mothership-codex/）。
 */

export const CLIENT_KIND = 'codex'
export const CLIENT_NAME = 'codex-mothership'

/** 母舰只收 [A-Za-z0-9._-]{1,64}。 */
export const defaultCodexBotId = (): string => `codex-${hostname().replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40) || 'host'}`

export type CodexLoginOptions = Omit<LoginOptions, 'localBotId' | 'displayName' | 'clientKind' | 'clientName'> & { displayName?: string; localBotId?: string }

export function codexLogin(o: CodexLoginOptions): Promise<Credentials> {
  return deviceLogin({
    ...o,
    displayName: o.displayName ?? `${process.env.USER ?? '成员'} 的 Codex`,
    localBotId: o.localBotId ?? defaultCodexBotId(),
    clientKind: CLIENT_KIND,
    clientName: CLIENT_NAME
  })
}
