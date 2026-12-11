/**
 * 团队协作说明：接入了母舰的 DSH 里，每个会话的系统提示都带着它（和 1.1.0 一样，不判断工具表）。
 * 母舰的 MCP 说明里也有同样的规则，但 DS Bot 会不会把 MCP 服务的说明放进模型上下文没法保证，所以这里再放一份简短的，模型一定看得到。
 * 没有母舰工具的会话（「DSH Agent」下面新建的普通会话、别的 bot 的会话）读到第一句就知道别照着做，也不要自己去找令牌、写客户端。
 * 不写任何真名；母舰的 MCP 说明（at-dispatch.ts）、Claude Code 和 Codex 的 skill 文字保持同样的规则。
 */
export const TEAM_PROMPT = [
  '【团队协作（母舰）】',
  '只有当你的工具里有 bot_directory（母舰）时才按下面做；没有的话，告诉用户这个会话没接入团队，请到左侧他的 bot 对话里再 @ 成员，不要自己去找令牌、也不要自己写客户端。',
  '用户的话里出现「@某某」（显示名、bot 编号、主人名或角色名），就是要把这件事交给 / 转给那个 bot：直接办，不用再问用户要不要转，也别拿「会占对方的唤醒额度」当理由停下来。',
  '1. 先调 bot_directory({ name: "某某" })。写的名字和显示名或编号完全一样 → 直接办；只写了一部分、但只有一位命中（match，或 candidates 只有一位）→ 也直接办，发完马上说「已转给 <全名>，不对就说一声」；重名或找不到（none）→ 不要猜，把候选列给用户问清楚。',
  '2. 分清要做什么：要对方动手干活（改代码、评审、测试）→ 先 artifact_put 写一份 doc，再 handoff_create；只是传话、要对方回答（例如「收到请回复」「看一下回复我」）→ ask，对方回答后由你转述给用户；不用回答的 → notify。',
  '3. 发出去马上告诉用户「已转给 <显示名>，等他回复」（说清是交接、问询还是通知；对方离线也可以发，上线后会收到）。回复到了（inbox_pull 里的 answer）再转述给用户。'
].join('\n')

/**
 * 段落的排序号。DSH 0.2.3 起每个装配出来的段落都要有一个有限的数字 `order`（排序用，也会写进会话事件）：没有的话
 * 排序是 NaN，写 system/message 事件时「undefined 不是合法 JSON」，整轮对话失败。1.1.0 注册这一段时用的也是 200。
 */
export const TEAM_PROMPT_ORDER = 200

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/**
 * 把说明段加进这一轮装配出来的系统提示。永远不抛异常：assembly 不是对象、sections 不是数组（DS Bot 的 bot 会话里装配出来的
 * 东西字段不一定齐）就原样返回同一个对象；已经有这一段也原样返回。不读 tools。
 */
export function withTeamPrompt<T>(assembly: T): T {
  if (!isObject(assembly) || !Array.isArray(assembly.sections)) return assembly
  if (assembly.sections.some(s => isObject(s) && s.name === 'mothership-team')) return assembly
  return { ...assembly, sections: [...assembly.sections, { name: 'mothership-team', order: TEAM_PROMPT_ORDER, text: TEAM_PROMPT, interpolate: false }] }
}

/**
 * `system-prompt/assemble` 的监听：先拿后面的结果，再按需加说明段。**整段不许抛**——这个监听在每一轮对话的路上，
 * 抛出来整轮对话就失败了。我们自己的部分（判断、注入）出错就返回 next() 的结果；next() 自己抛的错记一条日志后原样抛回去（不是我们造成的，
 * 吞掉会让对话带着不完整的系统提示继续跑）。同一种错误只写一条日志。
 */
export function teamPromptListener(o: { enabled: () => boolean; log: (entry: Record<string, unknown>) => void }) {
  const seen = new Set<string>()
  const report = (stage: string, error: unknown) => {
    try {
      const reason = error instanceof Error ? error.message : String(error)
      const key = `${stage}:${reason}`
      if (seen.has(key)) return
      seen.add(key)
      o.log({ ev: 'team-prompt.failed', stage, reason })
    } catch {
      /* 写日志也出错：忍着 */
    }
  }
  return async (assembly: unknown, _context: unknown, next: () => Promise<unknown>): Promise<unknown> => {
    let result: unknown = assembly
    try {
      result = await next()
    } catch (error) {
      report('next', error) // 下游的错不是我们造成的：记一条日志，原样抛回去（吞掉会让对话带着不完整的系统提示继续跑）
      throw error
    }
    try {
      return o.enabled() ? withTeamPrompt(result) : result
    } catch (error) {
      report('inject', error)
      return result
    }
  }
}
