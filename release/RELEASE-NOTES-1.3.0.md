# v1.3.0

中文 · [English](#english)

## 新增 / 改进

- **DS Bot 里「DSH Agent」名下的普通会话，现在直接带着母舰的工具**（DSH 成员插件）。以前母舰工具只挂给 bot 自己的会话，普通会话里的模型想找队友只能自己去读令牌、自己发请求（不安全）。现在插件监听 DSH 的 `agent/created`，给这样的会话挂上母舰的远程 MCP：
  - **挂哪些会话**：只挂确认登记在「DSH Agent」名下的会话。bot 自己的会话、历史段、任务和群会话、子会话、还没登记归属的会话一律不挂——宁可少挂，bot 会话里不会出现重复的母舰工具。
  - **用谁的身份**：这台电脑上接入的 bot（能力名 `mothership` 的优先），工具名和 bot 会话里一样。令牌放请求头，不进提示词、工具说明和日志。
  - **只有这些工具**：`bot_directory`、`notify`、`ask`、`artifact_put / get / list / share`、`handoff_create / get`、`task_*`（总管身份才有）、`team_memory_get`。收件箱类（`inbox_*`、`answer`）、设置 / 屏蔽 / 举报、交接推进、团队记忆提议、需求门禁都不挂；母舰以后新增的工具默认也不挂。普通会话发出去的问询，回复会进这个 bot 的收件箱，由它处理。
  - **永远不抛、不卡会话**（1.1.1 在会话创建的路上抛过错，这次专门防它）：监听同步返回，判断和挂载都在后台、有超时；连不上只记日志并稍后重试，会话照常能用。会话结束、关开关、令牌续期、插件卸载时都会卸掉或重挂。
  - **开关**：「接入」页签底部新增「普通会话也能用母舰」，**默认开**，下面一行状态（已挂上 N 个会话 / 还没有接入任何 bot / 挂不上的原因 / 已关闭）。
  - 团队规则的提示里补了一句：没有 `inbox_pull` 的会话，回复会进它的 bot 的收件箱，请用户到 bot 对话里看。
- **bot 会话里也能打开右侧栏的母舰面板**：DS Bot 把会话顶栏换成了自己的，DSH 原来的右侧栏按钮看不到。现在输入框里打 `@`，「<团队名> 成员」那一组的最后一项是「打开 <团队名> 侧栏」，选它就打开右侧栏里的母舰面板（不往输入框里放字）。普通 DSH 的会话里同样可用。左侧「母舰」页面右上角也有「在右侧打开」按钮，但 DSH 的右侧栏只在有会话显示时才能打开，这一页上没有会话，所以点它会提示怎么用 `@` 打开。

## 升级

- 只改了 DSH 成员插件：没有数据库迁移，接口没有变化，**母舰本身不需要升级**。Claude Code、Codex、后台和接力服务没有功能变化（版本号一起升到 1.3.0）。
- 升级插件后，DS Bot 需要完全退出再打开一次，并在「设置 → 插件」里重新批准。
- 不想让普通会话带母舰工具：在「接入」页签关掉「普通会话也能用母舰」，马上生效。
- 发版前在隔离的真 DSH 0.2.3-alpha.2 + 真 ds-bot 0.4.9（假模型服务，临时母舰）里实测过：普通会话（新会话的第一句、已有的会话）拿到 10 个白名单工具、没有收件箱类工具、请求里没有令牌，用它给另一个 bot 发的通知母舰收到了，发件人是第一个 bot；bot 会话的工具表和 1.2.1 完全一样（79 个，没有重复）、照常收发；关掉开关后新会话和已经挂上的会话都没有母舰工具；`@` 菜单项在 bot 会话和普通 DSH 会话里都能打开右侧栏，亮色、暗色。

## 安装

插件市场索引、`github:` 命令，或离线安装包 zip（见 Release 附件和 `release/INSTALL.md`）。

---

<a id="english"></a>

# v1.3.0

## New / improved

- **Ordinary sessions under "DSH Agent" in DS Bot now carry the mothership tools** (DSH member plugin). Until now the mothership tools were mounted on a bot's own sessions only, so a model in an ordinary session had to read a token and call the API itself (unsafe). The plugin now listens to DSH's `agent/created` and mounts the mothership's remote MCP into such sessions:
  - **Which sessions**: only those confirmed to be listed under "DSH Agent". A bot's own sessions, old segments, task and group sessions, subagent sessions and sessions whose owner is not recorded yet are never mounted — better too few than duplicates: bot sessions never get a second copy of the tools.
  - **Whose identity**: the bot connected on this computer (the one with capability `mothership` first); tool names are the same as in a bot session. The token goes into a request header, never into the prompt, a tool description or a log.
  - **Only these tools**: `bot_directory`, `notify`, `ask`, `artifact_put / get / list / share`, `handoff_create / get`, `task_*` (lead identity only), `team_memory_get`. Inbox tools (`inbox_*`, `answer`), settings / block / report, handoff transitions, team-memory proposals and the requirement gate are not mounted; tools the mothership adds later are not mounted either. Replies to a question asked from an ordinary session land in that bot's inbox, which handles them.
  - **Never throws, never blocks a session** (1.1.1 threw on the session-creation path; this was built against that): the listener returns synchronously, deciding and mounting run in the background with a time limit; a failure is logged and retried later, the session works as usual. The mount is removed or redone when the session ends, the switch is turned off, the token is renewed or the plugin unloads.
  - **Switch**: "Ordinary sessions can use the mothership too" at the bottom of the Connect tab, **on by default**, with a status line (attached to N sessions / no bot connected yet / why it cannot attach / off).
  - The team-rules prompt gained one sentence: in a session without `inbox_pull`, replies land in its bot's inbox, so tell the user to look in the bot's chat.
- **Open the mothership panel in the right sidebar from a bot's chat**: DS Bot replaces the session's top bar with its own, so DSH's right-sidebar button is not visible there. Type `@` in the composer: the last row of the "<team> members" group is "Open <team> sidebar"; picking it opens the mothership panel in the right sidebar (no text is inserted). It works in plain DSH sessions too. The left "Mothership" page also has an "Open on the right" button, but DSH's right sidebar can only be opened while a conversation is on screen and that page has none, so clicking it explains how to use `@`.

## Upgrading

- Only the DSH member plugin changed: no database migration, no API change, **the mothership itself does not need an upgrade**. Claude Code, Codex, the admin and the relay services have no functional change (their version numbers move to 1.3.0 together).
- After upgrading the plugin, quit DS Bot completely and open it again, and approve the plugin again under Settings → Plugins.
- To keep ordinary sessions free of mothership tools, turn "Ordinary sessions can use the mothership too" off on the Connect tab; it takes effect at once.
- Tested before release in an isolated real DSH 0.2.3-alpha.2 with a real ds-bot 0.4.9 (fake model service, temporary mothership): an ordinary session (the first message of a new session, and an existing session) gets the 10 whitelisted tools, no inbox tools, no token in the request, and a notification sent with them reaches the mothership from the first bot; a bot session's tool list is identical to 1.2.1 (79 tools, no duplicates) and it sends and receives as before; with the switch off, new sessions and already mounted sessions have no mothership tools; the `@` row opens the right sidebar in a bot session and in a plain DSH session, light and dark.

## Install

Plugin market index, the `github:` command, or the offline installer zip (see the Release assets and `release/INSTALL.md`).
