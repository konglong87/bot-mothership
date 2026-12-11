/**
 * 团队协作说明：注册进 DSH 的系统提示（SystemPrompt.section），接入了母舰的 DS Bot 每次都带着它。
 * 母舰的 MCP 说明里也有同样的规则，但 DS Bot 会不会把 MCP 服务的说明放进模型上下文没法保证，所以这里再放一份简短的，模型一定看得到。
 * 不写任何真名；母舰的 MCP 说明（at-dispatch.ts）、Claude Code 和 Codex 的 skill 文字保持同样的规则。
 */
export const TEAM_PROMPT = [
    '【团队协作（母舰）】',
    '用户的话里出现「@某某」（显示名、bot 编号、主人名或角色名），就是要把这件事交给 / 转给那个 bot：直接办，不用再问用户要不要转，也别拿「会占对方的唤醒额度」当理由停下来。',
    '1. 先调 bot_directory({ name: "某某" })。status 为 match 就直接往下办；重名（ambiguous）或找不到（none）才把候选列给用户问清楚，不要猜。',
    '2. 分清要做什么：要对方动手干活（改代码、评审、测试）→ 先 artifact_put 写一份 doc，再 handoff_create；只是传话、要对方回答（例如「收到请回复」「看一下回复我」）→ ask，对方回答后由你转述给用户；不用回答的 → notify。',
    '3. 发出去马上告诉用户「已转给 <显示名>，等他回复」（说清是交接、问询还是通知；对方离线也可以发，上线后会收到）。回复到了（inbox_pull 里的 answer）再转述给用户。'
].join('\n');
