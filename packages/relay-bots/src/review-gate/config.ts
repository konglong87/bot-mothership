import { readFileSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { z } from 'zod'
import { resolveIn } from '../config.ts'

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export const GateConfigSchema = z
  .object({
    mothership: z.object({ url: z.url(), /** 令牌文件（一行，mss_ 开头，权限 0600）。优先用环境变量 RELAY_BOT_TOKEN；令牌不写进配置文件。 */ tokenFile: z.string().optional() }).strict(),
    /** 工作项在母舰里属于哪个项目。 */
    project: z.string().regex(ID),
    /** 谁的意见算「审核员的意见」：母舰记的作者必须是这些 bot（manifest.author = bot + 名字），不看意见里的自称。 */
    reviewers: z.array(z.string().regex(ID)).min(1).max(10),
    /** 盯哪些工作项（试点用；母舰目前没有「列出有待审核意见的工作项」的服务接口）。 */
    workItems: z.array(z.string().regex(ID)).max(100).default([]),
    /** 每行一个工作项（# 开头和行尾 # 后面是注释）；每轮重读，不用重启。写错了沿用上一次读到的。 */
    workItemsFile: z.string().optional(),
    pollMs: z.number().int().min(1000).default(15_000),
    /** 向母舰要待审工作项（GET /v1/service/review-pending，0.7.0 起）；旧母舰自动回退到只看 workItems / workItemsFile。 */
    discover: z.boolean().default(true),
    /** 给母舰报心跳（契约 7.8）；母舰是旧版时自动静默。 */
    heartbeat: z.boolean().default(true),
    /** 心跳里的实例名，默认 review-gate-1。 */
    instance: z.string().regex(ID).optional()
  })
  .strict()
export type GateConfig = z.infer<typeof GateConfigSchema>

export class GateConfigError extends Error {}

function parseList(text: string): string[] | undefined {
  const out: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*/, '').trim()
    if (!line) continue
    if (!ID.test(line)) return undefined
    if (!out.includes(line)) out.push(line)
  }
  return out
}

/** 读配置并做静态检查；令牌出现在配置里直接拒绝。`workItems()` 每次调用都重读清单文件。 */
export function loadGateConfig(path: string): { config: GateConfig; dir: string; workItems: () => string[] } {
  const file = resolve(path)
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new GateConfigError(`读不了配置文件 ${file}：${(error as Error).message}`)
  }
  const m = raw && typeof raw === 'object' ? (raw as { token?: unknown; mothership?: unknown }) : {}
  if ('token' in m || (m.mothership && typeof m.mothership === 'object' && 'token' in m.mothership)) throw new GateConfigError('配置文件里不能写令牌：用环境变量 RELAY_BOT_TOKEN 或 mothership.tokenFile')
  const parsed = GateConfigSchema.safeParse(raw)
  if (!parsed.success) throw new GateConfigError(`配置不对：${parsed.error.issues.map(i => `${i.path.join('.') || '(根)'} ${i.message}`).join('；')}`)
  const config = parsed.data
  const dir = dirname(file)
  let lastGood: string[] = []
  const workItems = (): string[] => {
    if (config.workItemsFile) {
      try {
        const list = parseList(readFileSync(resolveIn(dir, config.workItemsFile), 'utf8'))
        if (list) lastGood = list
      } catch {
        // 读不了就沿用上一次的
      }
    }
    return [...new Set([...config.workItems, ...lastGood])]
  }
  workItems()
  return { config, dir, workItems }
}

/** 令牌：环境变量 RELAY_BOT_TOKEN 优先，其次 tokenFile（权限不能比 0600 宽）。必须是服务令牌（mss_ 开头）。 */
export function readGateToken(config: GateConfig, dir: string, env: NodeJS.ProcessEnv = process.env): string {
  let t = env.RELAY_BOT_TOKEN?.trim()
  if (!t && config.mothership.tokenFile) {
    const file = resolveIn(dir, config.mothership.tokenFile)
    try {
      if (statSync(file).mode & 0o077) throw new GateConfigError('令牌文件的权限太宽：只能是文件主人可读写（chmod 600）')
      t = readFileSync(file, 'utf8').trim()
    } catch (error) {
      if (error instanceof GateConfigError) throw error
      throw new GateConfigError(`读不了令牌文件：${(error as NodeJS.ErrnoException).code ?? 'error'}`)
    }
  }
  if (!t) throw new GateConfigError('没有令牌：设环境变量 RELAY_BOT_TOKEN，或在配置里写 mothership.tokenFile')
  if (!t.startsWith('mss_')) throw new GateConfigError('令牌不是服务令牌（应以 mss_ 开头；用 `bot-mothership service token create --name review-gate --types review` 发）')
  return t
}
