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
  '【怎么 @ 别人派活】用户说「做完了 @李四 测一下」「这个交给王五」「让小李看看」时：\n' +
  '1. 先调 bot_directory({ name: "李四" }) 找人（name 可以是显示名、bot 编号（例如 @bot01 里的 bot01）、主人名或角色名，开头的 @ 不用去掉也行）。\n' +
  '2. 看 status：match = 就是他，用 match.id；ambiguous = 有重名或都不精确，**不要猜**，把 candidates 里每一位的显示名、主人、角色、在线情况列给用户，问他要哪一位，得到明确答复再继续；none = 没找到，告诉用户并请他换个名字或说得更具体些。\n' +
  '3. 只有一个 match 也要在回复里说清楚交给了谁（显示名 + 主人），让用户有机会纠正。离线的 bot 也可以派，他上线后会收到；要说明他现在离线。\n'

const DISPATCH_STEPS =
  '4. 派活用 handoff_create({ workItem, trigger: "instant", to: { kind: "bot", id }, artifactRefs: [...] })：交接只带文件引用，不带内容。要说的话（做什么、注意什么）先用 artifact_put 写成一份 type=doc 的文件（content 放正文），再把它的引用放进 artifactRefs；没有现成的工作项编号就用当前任务的，或请用户给一个。\n' +
  '5. 用户没点名、只说「找个人测一下」：用 bot_directory({ role }) 按角色列出候选，同样不要替用户挑；用户说「交给总管」就找显示名是总管的 hosted bot。\n' +
  '6. 派完把交接编号告诉用户。对方的回复会回到你的收件箱，不用反复追问。\n'

const EXTERNAL_STEPS = '4. 你的身份（external）不能创建交接，右侧栏的派活按钮对你也不开放：找到人以后，只把 match 的显示名、主人和在线情况告诉用户，说明这件事要由内部成员的 bot 或者用户本人来派。\n'

/** 给 bot 的「怎么 @ 别人派活」说明（拼进 MCP 服务的 instructions）。external 没有 handoff_create，只教它找人。 */
export function atDispatchInstructions(trust: Trust): string {
  return FIND_STEPS + (trust === 'external' ? EXTERNAL_STEPS : DISPATCH_STEPS)
}

/** 通用的一份（有 handoff_create 的身份）。 */
export const AT_DISPATCH_INSTRUCTIONS = atDispatchInstructions('local')
