import { z } from 'zod'
import type { ToolFn } from './collab/mcp-tools.ts'
import { CollabError } from './collab/types.ts'
import type { Directory } from './directory.ts'
import type { BotRow, Trust } from './model.ts'

/**
 * 「说话 @ 别人派活」的 MCP 部分（1.0 L3）：bot_directory 多一个按名字找人的 name 参数，加一段怎么 @ 别人的说明文字。
 * 这个文件不依赖 mcp.ts：mcp.ts 只需要把原来的 bot_directory 注册换成 registerBotDirectory(tool, deps.directory, bot)，
 * 再把 atDispatchInstructions(bot.trust) 拼进 MCP 服务的 instructions。
 */

export const BOT_DIRECTORY_DESCRIPTION =
  '名录：列出母舰里可用的 bot（id、显示名 displayName、头像 avatar、主人、角色 role{key,label}、信任等级、说明 description、是否在线、最后在线时间）。可以按角色、主人、关键词（id / 显示名 / 说明 / 主人）筛选。不含已吊销的；external 只看到自己和 hosted bot。' +
  '用户说「@李四 …」、「交给王五」时，给 name（显示名 / bot 编号 / 主人名 / 角色名，模糊匹配，开头的 @ 会忽略，例如「@bot01」）：返回 { status, match?, candidates, message }。status=match：找到唯一的一位，match 就是他；status=ambiguous：有重名或都不精确，不要猜，把 candidates 列给用户问清楚；status=none：没找到，问用户。name 不能和 role / owner / q 一起用；自己不在结果里。'

export const botDirectoryShape = {
  role: z.string().max(32).optional().describe('角色清单里的 key，例如 frontend'),
  owner: z.string().max(64).optional(),
  q: z.string().max(100).optional(),
  name: z.string().max(100).optional().describe('按名字找人：显示名 / bot 编号 / 主人名 / 角色名（模糊匹配）。不能和 role / owner / q 一起用')
}

type DirectoryArgs = { role?: string | undefined; owner?: string | undefined; q?: string | undefined; name?: string | undefined }

/** bot_directory 的执行：给了 name 就按名字找，否则和以前一样列。 */
export async function botDirectoryRun(directory: Directory, bot: BotRow, a: DirectoryArgs): Promise<unknown> {
  if (a.name === undefined) return directory.list(bot, a)
  if (a.role !== undefined || a.owner !== undefined || a.q !== undefined) throw new CollabError('BAD_INPUT', 'name 不能和 role / owner / q 一起用：要么按名字找人，要么按条件列')
  return directory.find(bot, a.name)
}

/** 注册 bot_directory（带 name 参数）。 */
export function registerBotDirectory(tool: ToolFn, directory: Directory, bot: BotRow): void {
  tool('bot_directory', BOT_DIRECTORY_DESCRIPTION, botDirectoryShape, async a => botDirectoryRun(directory, bot, a))
}

const FIND_STEPS =
  '【怎么 @ 别人派活】用户的话里出现「@某某」（也包括「交给王五」「让小李看看」），就表示要把这件事交给 / 转给那个 bot：**直接办，不用再问用户**要不要转，也不要拿「会占用对方的唤醒额度」当理由停下来。\n' +
  '1. 先调 bot_directory({ name: "某某" }) 找人（name 可以是显示名、bot 编号（例如 @bot01 里的 bot01）、主人名或角色名，开头的 @ 不用去掉；用户只写了名字的一部分也先查）。\n' +
  '2. 看 status 和 candidates，分三种：\n' +
  '   - 用户写的名字和 match 的显示名或编号完全一样 = 就是他，直接办；\n' +
  '   - 只写了名字的一部分，但只有一位命中（status 为 match，或 ambiguous 但 candidates 只有一位）= 也直接办，**发完马上告诉用户「已转给 <全名>，不对就说一声」**；\n' +
  '   - 重名（candidates 有好几位）或 none（没找到）= **不要猜**，把候选（显示名、主人、角色、在线情况）列给用户问清楚，或请他换个说法。只有这种情况才回问用户。\n'

const DISPATCH_STEPS =
  '3. 分清他要你做什么：\n' +
  '   - 要对方动手干活（改代码、评审、测试、写文档……）：先用 artifact_put 写一份 type=doc 的说明（要说的话放 content），再 handoff_create({ workItem, trigger: "instant", to: { kind: "bot", id }, artifactRefs: [说明的引用] })；没有工作项编号就用当前任务的，或请用户给一个。交接只带文件引用，不带内容。\n' +
  '   - 只是传一句话、要对方回答（例如「收到请回复」「看一下回复我」）：用 ask({ to: 他的 bot 编号, body })，对方回答后会到你的收件箱，由你把回答转述给用户。\n' +
  '   - 不需要回答的通知：用 notify({ to, body })。\n' +
  '4. 发出去以后马上告诉用户「已转给 <显示名>（主人），等他回复」，说清是交接（带编号）、问询还是通知；对方离线也可以发，要说明他现在离线、上线后会收到。回复到了（inbox_pull 里的 answer）再转述给用户，不用反复追问。\n' +
  '5. 用户没点名、只说「找个人测一下」：用 bot_directory({ role }) 按角色列出候选，同样不要替用户挑；用户说「交给总管」就找显示名是总管的 hosted bot。\n'

const EXTERNAL_STEPS = '3. 你的身份（external）不能创建交接，右侧栏的派活按钮对你也不开放：找到人以后，传话要对方回答的用 ask，不用回答的用 notify，发完马上告诉用户「已转给 <显示名>」；要对方动手干活的，只把 match 的显示名、主人和在线情况告诉用户，说明这件事要由内部成员的 bot 或者用户本人来派。\n'

/** 给 bot 的「怎么 @ 别人派活」说明（拼进 MCP 服务的 instructions）。external 没有 handoff_create，只教它找人。 */
export function atDispatchInstructions(trust: Trust): string {
  return FIND_STEPS + (trust === 'external' ? EXTERNAL_STEPS : DISPATCH_STEPS)
}

/** 通用的一份（有 handoff_create 的身份）。 */
export const AT_DISPATCH_INSTRUCTIONS = atDispatchInstructions('local')
