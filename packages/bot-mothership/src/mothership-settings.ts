import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { defaultConfigPath } from './collab/config.ts'
import { parseTrustProxy } from './client-ip.ts'
import { BrandingSchema, parseBranding } from './branding.ts'
import type { Branding } from './branding.ts'
import { CollabError, SAFE_ID } from './collab/types.ts'
import type { Limits } from './mailbox.ts'
import type { TeamMemoryLimits } from './team-memory.ts'

/**
 * 母舰自己的设置，放在配置文件（同一个 JSON）的 `mothership` 键下——协作层的配置模式会原样保留不认识的键，所以不用动它。
 *
 *   { "root": "...", "mothership": { "memoryApprovers": ["lilei"], "teamMemory": { "maxTextChars": 500, "maxProposalsPerDay": 50 } } }
 */
const SettingsSchema = z.object({
  /** 团队记忆审批人：只有他们能在命令行里批准 / 拒绝 bot 写的团队记忆提议。 */
  memoryApprovers: z.array(z.string().regex(SAFE_ID)).default([]),
  /** 除 127.0.0.1:端口 / localhost:端口 之外还接受的 Host 头（放在反向代理后面、用域名访问时填，例如 "mothership.example.com"）。 */
  extraHosts: z.array(z.string().min(1)).default([]),
  /** 可信代理（单个 IP 或 CIDR，例如 ["127.0.0.1", "172.17.0.0/16"]）：连接来自它们时，来源地址取 X-Forwarded-For 最右侧第一个不在列表里的地址（或 X-Real-IP），限流、审计、设备码申请都用它；默认空 = 不信任这些头。环境变量 MOTHERSHIP_TRUST_PROXY（逗号分隔）优先。 */
  trustProxy: z.array(z.string().min(1)).default([]),
  /** 允许把管理页面嵌进去的网页来源，例如 "http://127.0.0.1:3911"（DSH 管理面板插件的嵌入模式要用）；默认谁都不能嵌。 */
  adminFrameAncestors: z.array(z.string().regex(/^https?:\/\/[^\s;,'"]+$/, '要写成 http(s)://主机:端口')).default([]),
  /** 管理员收件箱：举报、自动隔离这类要管理员看的通知发给谁（人的名字，后台「收件箱」里能看到）。 */
  adminInbox: z.string().regex(SAFE_ID).default('admin'),
  /** 每周一几点（0～23，服务器本地时间，容器里用环境变量 TZ 指定时区）出上周的会话日志总结，默认 8（周一 08:00）。 */
  promptSummaryHour: z.number().int().min(0).max(23).default(8),
  /** 品牌：名字、「bot」的叫法、logo、主色调（见 branding.ts）；不填就是现在的样子。 */
  branding: BrandingSchema.default({}),
  /** 对外的母舰地址（邀请链接 `<地址>/join/<code>` 用），例如 "https://mothership.example.com"；不填就按请求的 Host 推出来（命令行生成邀请时用 --url 或 http://127.0.0.1:18700）。 */
  publicUrl: z.string().regex(/^https?:\/\/[^\s/]+(:\d+)?(\/[^\s]*)?$/, '要写成 http(s)://主机:端口').optional(),
  /** 开放「申请加入」（插件里填名字，管理员在后台审核）；false = 只能靠邀请链接加入，新的申请 403 apply_disabled。默认开放。 */
  applyEnabled: z.boolean().default(true),
  /** 申请加入的期限（小时），默认 24：管理员不一定马上看到。命令行设备码登录还是 10 分钟。 */
  applyTtlHours: z.number().int().min(1).max(720).default(24),
  /** 申请加入按来源地址限速：每小时（默认 30）/ 每分钟（默认 10）最多几次。同一个公司出口或 VPN 后面的同事共用一个地址，团队大就调高。 */
  applyPerIpPerHour: z.number().int().min(1).max(10_000).default(30),
  applyPerIpPerMinute: z.number().int().min(1).max(1000).default(10),
  /** 同时等着审核的申请上限，默认 50；超过 → 429 apply_full。 */
  applyMaxPending: z.number().int().min(1).max(1000).default(50),
  /** /join 页「下载插件」按钮要给的本地插件包（.tgz）路径；不填就没有这个按钮。 */
  pluginPackagePath: z.string().min(1).optional(),
  /** 新 bot 默认的名录可见范围（team 团队可见 / role 只给同角色 / hidden 隐藏）；默认 team。管理员在后台「设置」页改的存在数据库里，优先于它。 */
  newBotDirectory: z.enum(['team', 'role', 'hidden']).default('team'),
  /** 管理员看消息正文 / 文件内容 / 会话日志正文要不要填理由：true（默认，测试期）= 不用填、审计照写；false = 必须写理由。管理员在后台「设置」页改的存在数据库里，优先于它。 */
  viewReasonOptional: z.boolean().default(true),
  /**
   * 限流与熔断的默认值（后台「设置」页里管理员改的存在数据库里，覆盖这里；点「恢复默认」就回到这里的值）。
   * 都不填 = 内置默认：熔断窗口 10 分钟 / 20 条，每分钟 20 条、每天 500 条，重复正文 3 条 / 10 分钟，群发 5 个对象 / 60 秒。
   * 旧配置只给 maxPairMessages 的，它就是熔断窗口内的上限。
   */
  limits: z.object({ maxPairMessages: z.number().int().min(2), pairWindowMs: z.number().int().min(60_000), maxPerMinute: z.number().int().min(1), maxPerDay: z.number().int().min(1), repeatCount: z.number().int().min(2), repeatWindowMs: z.number().int().min(60_000), fanoutCount: z.number().int().min(2), fanoutWindowMs: z.number().int().min(5_000) }).partial().strict().default({}),
  teamMemory: z.object({ maxTextChars: z.number().int().min(1), maxTopicChars: z.number().int().min(1), maxProposalsPerDay: z.number().int().min(1), maxReasonChars: z.number().int().min(1) }).partial().default({})
})

export interface MothershipSettings {
  memoryApprovers: string[]
  extraHosts: string[]
  trustProxy: string[]
  adminFrameAncestors: string[]
  adminInbox: string
  promptSummaryHour: number
  branding: Branding
  newBotDirectory: 'team' | 'role' | 'hidden'
  viewReasonOptional: boolean
  publicUrl?: string
  applyEnabled: boolean
  applyTtlHours: number
  applyMaxPending: number
  applyPerIpPerHour: number
  applyPerIpPerMinute: number
  pluginPackagePath?: string
  limits: Partial<Pick<Limits, 'maxPairMessages' | 'pairWindowMs' | 'maxPerMinute' | 'maxPerDay' | 'repeatCount' | 'repeatWindowMs' | 'fanoutCount' | 'fanoutWindowMs'>>
  teamMemory: Partial<TeamMemoryLimits>
}

/** 读法和协作层一样：显式路径 > 环境变量 MOTHERSHIP_CONFIG > 默认路径；文件不存在、没有 mothership 键都不算错。 */
export function loadMothershipSettings(opts: { configPath?: string; env?: NodeJS.ProcessEnv } = {}): MothershipSettings {
  const env = opts.env ?? process.env
  const explicit = opts.configPath ?? env.MOTHERSHIP_CONFIG
  let file: { mothership?: unknown } = {}
  try {
    file = JSON.parse(readFileSync(explicit ?? defaultConfigPath(env), 'utf8')) as { mothership?: unknown }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new CollabError('BAD_CONFIG', `配置文件读不了：${(error as Error).message}`)
    if (explicit) throw new CollabError('BAD_CONFIG', `指定的配置文件不存在：${explicit}`)
  }
  // 环境变量 MOTHERSHIP_PUBLIC_URL 等价于配置里的 mothership.publicUrl，同时给了以环境变量为准（部署平台上改配置文件不方便）
  const parsed = SettingsSchema.safeParse({ ...((file.mothership ?? {}) as object), ...(env.MOTHERSHIP_PUBLIC_URL ? { publicUrl: env.MOTHERSHIP_PUBLIC_URL } : {}) })
  if (!parsed.success) throw new CollabError('BAD_CONFIG', `mothership 配置不合法：${parsed.error.message}`)
  const trustProxy = env.MOTHERSHIP_TRUST_PROXY !== undefined ? env.MOTHERSHIP_TRUST_PROXY.split(',').map(h => h.trim()).filter(Boolean) : parsed.data.trustProxy
  try {
    parseTrustProxy(trustProxy)
  } catch (error) {
    throw new CollabError('BAD_CONFIG', (error as Error).message)
  }
  return { memoryApprovers: parsed.data.memoryApprovers, extraHosts: parsed.data.extraHosts, trustProxy, adminFrameAncestors: parsed.data.adminFrameAncestors, adminInbox: parsed.data.adminInbox, promptSummaryHour: parsed.data.promptSummaryHour, branding: parseBranding(parsed.data.branding), newBotDirectory: parsed.data.newBotDirectory, viewReasonOptional: parsed.data.viewReasonOptional, ...(parsed.data.publicUrl ? { publicUrl: parsed.data.publicUrl } : {}), applyEnabled: parsed.data.applyEnabled, applyTtlHours: parsed.data.applyTtlHours, applyMaxPending: parsed.data.applyMaxPending, applyPerIpPerHour: parsed.data.applyPerIpPerHour, applyPerIpPerMinute: parsed.data.applyPerIpPerMinute, ...(parsed.data.pluginPackagePath ? { pluginPackagePath: parsed.data.pluginPackagePath } : {}), limits: parsed.data.limits, teamMemory: parsed.data.teamMemory }
}
