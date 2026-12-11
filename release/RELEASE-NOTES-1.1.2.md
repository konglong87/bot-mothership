# v1.1.2

中文 · [English](#english)

## 修复（紧急）

- **装了 1.1.1 以后，bot 的会话每一轮都失败**（报错「Cannot read properties of undefined (reading 'some')」）：1.1.1 给系统提示加团队协作说明时，要先看这一轮装配出来的工具表，而 DS Bot 的 bot 会话里装配出来的东西没有 `tools` 字段，读它就抛了异常，把整轮对话拖垮。现在：
  - 这个监听**永远不抛异常**：整段包了保护，任何一个字段缺失或类型不对（`tools`、`sections` 不是数组等）都原样放行；出错时返回原来的结果，写一条日志（`team-prompt.failed`，同一种错误只记一次）。
  - **根因**（在 DSH 0.2.3 + ds-bot 0.4.9 里复现并确认）：bot 会话里装配出来的东西没有 `tools`；而且 DSH 0.2.3 起每个提示段落都要带一个数字 `order`，我们加的那一段没写，写进会话事件时变成「不是合法 JSON」，整轮失败。现在段落带 `order: 200`（1.1.0 注册这一段时也是 200）。
  - 不再靠工具表判断：接入了母舰就每个会话都带这段说明（和 1.1.0 一样），但第一句改成条件：只有工具里有 `bot_directory`（母舰）才按下面做；没有的话，告诉用户这个会话没接入团队，请到左侧他的 bot 对话里再 @ 成员，不要自己去找令牌、也不要自己写客户端。后面的规则不变。

## 升级

- 没有数据库迁移，接口没有变化；从 1.1.1 直接升级插件即可。升级后 DS Bot 需要完全退出再打开一次，并在「设置 → 插件」里重新批准。

---

<a id="english"></a>

# v1.1.2

## Fixes (urgent)

- **After installing 1.1.1 every turn of a bot's conversation failed** ("Cannot read properties of undefined (reading 'some')"): 1.1.1 looked at the tool list of each assembled system prompt before adding the team-collaboration block, and the prompt DS Bot assembles for a bot's own sessions has no `tools` field, so reading it threw and took the whole turn down. Now:
  - The listener **never throws**: it is wrapped, any missing or wrongly typed field (`tools`, `sections` not arrays, …) is passed through untouched; on an error it returns the original result and writes one log line (`team-prompt.failed`, once per kind of error).
  - **Root cause** (reproduced and confirmed on DSH 0.2.3 + ds-bot 0.4.9): the prompt assembled for a bot session has no `tools`; and since DSH 0.2.3 every prompt section must carry a numeric `order`, which the section we added did not, so writing the session event failed with "not JSON-serializable" and the whole turn failed. The section now carries `order: 200` (what 1.1.0 used when it registered it).
  - The tool list is no longer consulted: once connected to a mothership, every session carries the block (as in 1.1.0), but its first sentence is now a condition: follow what comes next only when your tools include `bot_directory` (mothership); otherwise tell the user this session is not connected to the team, ask them to @ members in their own bot's conversation on the left, and do not hunt for tokens or write a client yourself. The rules after that are unchanged.

## Upgrading

- No database migration and no API change; upgrade the plugin straight from 1.1.1. After upgrading, quit DS Bot completely and reopen it, then approve the plugin again under Settings → Plugins.
