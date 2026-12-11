/**
 * 团队协作说明：注册进 DSH 的系统提示（SystemPrompt.section），接入了母舰的 DS Bot 每次都带着它。
 * 母舰的 MCP 说明里也有同样的规则，但 DS Bot 会不会把 MCP 服务的说明放进模型上下文没法保证，所以这里再放一份简短的，模型一定看得到。
 * 不写任何真名；母舰的 MCP 说明（at-dispatch.ts）、Claude Code 和 Codex 的 skill 文字保持同样的规则。
 */
export const TEAM_PROMPT = [
  '【团队协作（母舰）】',
  '用户的话里出现「@某某」（显示名、bot 编号、主人名或角色名），就是要把这件事交给 / 转给那个 bot：直接办，不用再问用户要不要转，也别拿「会占对方的唤醒额度」当理由停下来。',
  '1. 先调 bot_directory({ name: "某某" })。写的名字和显示名或编号完全一样 → 直接办；只写了一部分、但只有一位命中（match，或 candidates 只有一位）→ 也直接办，发完马上说「已转给 <全名>，不对就说一声」；重名或找不到（none）→ 不要猜，把候选列给用户问清楚。',
  '2. 分清要做什么：要对方动手干活（改代码、评审、测试）→ 先 artifact_put 写一份 doc，再 handoff_create；只是传话、要对方回答（例如「收到请回复」「看一下回复我」）→ ask，对方回答后由你转述给用户；不用回答的 → notify。',
  '3. 发出去马上告诉用户「已转给 <显示名>，等他回复」（说清是交接、问询还是通知；对方离线也可以发，上线后会收到）。回复到了（inbox_pull 里的 answer）再转述给用户。'
].join('\n')

/** 工具表里有母舰的 bot_directory：原名，或带能力名前缀（mcp__<能力名>__bot_directory、<能力名>:bot_directory）。 */
const HAS_MOTHERSHIP_TOOLS = /(^|__|:)bot_directory$/

interface AssemblyLike {
  sections: Array<{ name: string; text: string; interpolate?: boolean }>
  tools: Array<{ name: string }>
}

/**
 * 只在**有母舰工具的会话**里加这一段说明：DS Bot 只把 bot 的能力挂到这个 bot 自己的会话上，「DSH Agent」下面新建的普通会话没有
 * bot_directory、ask 这些工具，再让模型去调就只会得到「工具没挂载」（还可能让它自己去翻密钥、写客户端）。
 * 判断依据是这一轮装配出来的工具表；没有就原样返回（同一个对象）。
 */
export function withTeamPrompt<T extends AssemblyLike>(assembly: T): T {
  if (!assembly.tools.some(t => HAS_MOTHERSHIP_TOOLS.test(t.name))) return assembly
  if (assembly.sections.some(s => s.name === 'mothership-team')) return assembly
  return { ...assembly, sections: [...assembly.sections, { name: 'mothership-team', text: TEAM_PROMPT, interpolate: false }] }
}
