import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { defaultConfigPath } from './collab/config.ts'
import { BrandingSchema, parseBranding } from './branding.ts'
import type { Branding } from './branding.ts'
import { CollabError, SAFE_ID } from './collab/types.ts'
import type { TeamMemoryLimits } from './team-memory.ts'

/**
 * 母体自己的设置，放在配置文件（同一个 JSON）的 `mothership` 键下——协作层的配置模式会原样保留不认识的键，所以不用动它。
 *
 *   { "root": "...", "mothership": { "memoryApprovers": ["lilei"], "teamMemory": { "maxTextChars": 500, "maxProposalsPerDay": 50 } } }
 */
const SettingsSchema = z.object({
  /** 团队记忆审批人：只有他们能在命令行里批准 / 拒绝 bot 写的团队记忆提议。 */
  memoryApprovers: z.array(z.string().regex(SAFE_ID)).default([]),
  /** 除 127.0.0.1:端口 / localhost:端口 之外还接受的 Host 头（放在反向代理后面、用域名访问时填，例如 "mothership.example.com"）。 */
  extraHosts: z.array(z.string().min(1)).default([]),
  /** 允许把管理页面嵌进去的网页来源，例如 "http://127.0.0.1:3911"（DSH 管理面板插件的嵌入模式要用）；默认谁都不能嵌。 */
  adminFrameAncestors: z.array(z.string().regex(/^https?:\/\/[^\s;,'"]+$/, '要写成 http(s)://主机:端口')).default([]),
  /** 管理员收件箱：举报、自动隔离这类要管理员看的通知发给谁（人的名字，后台「收件箱」里能看到）。 */
  adminInbox: z.string().regex(SAFE_ID).default('admin'),
  /** 品牌：名字、「bot」的叫法、logo、主色调（见 branding.ts）；不填就是现在的样子。 */
  branding: BrandingSchema.default({}),
  teamMemory: z.object({ maxTextChars: z.number().int().min(1), maxTopicChars: z.number().int().min(1), maxProposalsPerDay: z.number().int().min(1), maxReasonChars: z.number().int().min(1) }).partial().default({})
})

export interface MothershipSettings {
  memoryApprovers: string[]
  extraHosts: string[]
  adminFrameAncestors: string[]
  adminInbox: string
  branding: Branding
  teamMemory: Partial<TeamMemoryLimits>
}

/** 读法和协作层一样：显式路径 > 环境变量 MOTHERSHIP_CONFIG > 默认路径；文件不存在、没有 mothership 键都不算错。 */
export function loadMothershipSettings(opts: { configPath?: string; env?: NodeJS.ProcessEnv } = {}): MothershipSettings {
  const env = opts.env ?? process.env
  const explicit = opts.configPath ?? env.MOTHERSHIP_CONFIG
  let file: { mothership?: unknown } = {}
  try {
    file = JSON.parse(readFileSync(explicit ?? defaultConfigPath(), 'utf8')) as { mothership?: unknown }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new CollabError('BAD_CONFIG', `配置文件读不了：${(error as Error).message}`)
    if (explicit) throw new CollabError('BAD_CONFIG', `指定的配置文件不存在：${explicit}`)
  }
  const parsed = SettingsSchema.safeParse(file.mothership ?? {})
  if (!parsed.success) throw new CollabError('BAD_CONFIG', `mothership 配置不合法：${parsed.error.message}`)
  return { memoryApprovers: parsed.data.memoryApprovers, extraHosts: parsed.data.extraHosts, adminFrameAncestors: parsed.data.adminFrameAncestors, adminInbox: parsed.data.adminInbox, branding: parseBranding(parsed.data.branding), teamMemory: parsed.data.teamMemory }
}
