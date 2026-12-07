import { readFileSync, unlinkSync } from 'node:fs'
import { atomicWriteFileSync, credentialsPath, ensureHome } from './home.ts'

/** `credentials.json`（0600，原子写）。令牌只在这里：不打印、不进日志、不进 MCP 配置。 */
export interface Credentials {
  url: string
  botId: string
  token: string
  instance: string
  expiresAt?: string
}

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0

/** 没登录、文件坏了、缺字段 = null（调用方当作「没登录」）。 */
export function readCredentials(): Credentials | null {
  try {
    const v = JSON.parse(readFileSync(credentialsPath(), 'utf8')) as Record<string, unknown> | null
    if (!v || typeof v !== 'object' || !str(v.url) || !str(v.botId) || !str(v.token) || !str(v.instance)) return null
    return { url: v.url.replace(/\/+$/, ''), botId: v.botId, token: v.token, instance: v.instance, ...(str(v.expiresAt) ? { expiresAt: v.expiresAt } : {}) }
  } catch {
    return null
  }
}

export function writeCredentials(c: Credentials): void {
  ensureHome()
  const clean: Credentials = { url: c.url.replace(/\/+$/, ''), botId: c.botId, token: c.token, instance: c.instance, ...(c.expiresAt ? { expiresAt: c.expiresAt } : {}) }
  atomicWriteFileSync(credentialsPath(), JSON.stringify(clean, null, 2) + '\n', 0o600)
}

/** 退出登录：删掉凭据文件。本来就没有 = false。 */
export function clearCredentials(): boolean {
  try {
    unlinkSync(credentialsPath())
    return true
  } catch {
    return false
  }
}
