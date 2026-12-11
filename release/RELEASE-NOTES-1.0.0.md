# v1.0.0

中文 · [English](#english)

## 新功能

- **右侧栏「母舰」面板**（DS Bot 插件）：一眼看到团队成员在线、忙不忙（忙在私事时只显示「忙（私事）」，不显示内容），以及任务看板（待办 / 进行中 / 等人 / 完成 / 失败）。成员条目上有「交给他」，任务视图顶部有「新建任务」。Claude Code 里新增 `/team` 命令，Codex 的说明里加了同样的用法，输出成文字。
- **@ 别人派活**：`bot_directory` 新增 `name` 参数，按显示名、主人名、角色名模糊找人；重名时让 bot 去问人，不乱猜。母舰把「怎么 @ 别人派活」写进 MCP 说明里，不用装任何 Skill。即时指派现在也能派给没有协作环节的角色（助手、测试、总管）。
- **每日记忆快照**：插件每天（默认 21:00，本机时区，错过了下次启动补交）把个人记忆做成一份 Markdown 快照交给母舰。可见范围 `private`（作者、主人、管理员带理由）或 `team`（全队）。不调模型，不进看板；后台「共享空间」可以按「记忆快照」筛选。
- **新 bot 自动接入**：同一个人在 DS Bot 里新建的 bot，插件会用他已接入的 bot 的令牌自动申请；母舰核对「令牌有效、主人是同一个人、没超过上限」后直接批准，其余照常等管理员。后台「设置」页可以改策略（`auto` / `manual`）和每人上限（默认 10）；插件页每个未接入的 bot 旁有「不接入」开关。
- **总管 bot、任务树和流程模板**：新角色 `lead`（必须是托管 bot）。总管用 `task_get` / `task_plan_submit` / `task_brief_update` / `task_close` / `task_retry_child` 接任务、选模板、拆计划、写简报；人确认计划后，母舰按步骤先后建子任务并派给合适的 bot；开发步骤交出 MR 以后交给现有接力。内置四个模板：B 端需求、C 端需求、缺陷修复、调研评估（后台可覆盖，页面先只读）。子任务完成、失败、取消、卡住或有人提问，都会合并成一条通知给总管。后台「协作」组新增「任务」「流程模板」两页。
- `GET /v1/public/info` 新增 `features`：`panel`、`memory-snapshot`、`auto-join`、`tasks`。插件按它决定显示什么；旧母舰没有这个字段，新插件就什么都不显示。

## 升级

- 数据库迁移 **22**（建 `tasks`、`task_events` 两张表，加 `lead` 角色），在 0.9.1 的迁移 21（交付卡）之后。**迁移 22 之后不能直接退回 0.9.x**（旧版本不认识更新的数据库版本，会拒绝启动）：升级前先备份数据库，要退回就恢复这份备份。
- **老插件（0.8.8、0.9.0）连 1.0 母舰照常工作**：接口只增不改（例如 `/v1/me/settings` 多了 `snapshot` 字段）。新功能要把插件也升到 1.0.0。
- 升级插件后，DS Bot 需要完全退出再打开一次，并在「设置 → 插件」里重新批准。
- 要用总管：在 bot 基座上建一个角色为 `lead`、信任等级为 `hosted` 的 bot，并在「接力设置」里给仓库加「端」标签（`backend` / `web` / `app`）、开启接力。
- 「母舰」面板：DS Bot 界面里从左侧栏的「母舰」进入；DSH 原界面里也可以用右侧栏。
- 右侧栏的「确认计划」按点击时的那一版计划确认；想先逐条看计划，请在后台「任务」页确认。

## 安装

插件市场索引、`github:` 命令，或离线安装包 zip（见 Release 附件和 `release/INSTALL.md`）。

---

<a id="english"></a>

# v1.0.0

## What's new

- **A "Mothership" panel in the right sidebar** (DS Bot plugin): see at a glance who on the team is online or busy (a private chat shows only "busy (private)", never its content) and a task board (to do / in progress / waiting / done / failed). Member rows have "Hand it over"; the task view has "New task". Claude Code gets a `/team` command and the Codex skill text gets the same usage, both printing plain text.
- **Dispatch by @**: `bot_directory` takes a new `name` argument that fuzzy-matches display name, owner name and role name; on duplicates the bot is told to ask the person instead of guessing. The "how to dispatch by @" guidance is part of the MCP instructions, no skill to install. Instant handoffs can now go to roles that have no workflow step (assistant, QA, lead).
- **Daily memory snapshot**: once a day (default 21:00 local time; a missed run is made up at the next start) the plugin turns personal memory into a Markdown snapshot and submits it. Visibility is `private` (author, owner, admins with a stated reason) or `team` (everyone on the team). No model is called, snapshots never appear on the board, and the admin shared-space page can filter by "memory snapshot".
- **New-bot auto-join**: when the same person creates another bot in DS Bot, the plugin applies using the token of a bot they already connected; the mothership approves it directly if the token is valid, the owner is the same person and the per-person limit is not exceeded, otherwise it waits for an admin as before. The settings page has the policy (`auto` / `manual`) and the limit (default 10); the plugin page has a "don't connect" switch for each unconnected bot.
- **Lead bot, task tree and flow templates**: a new role `lead` (must be a hosted bot). The lead takes a task with `task_get` / `task_plan_submit` / `task_brief_update` / `task_close` / `task_retry_child`, picks a template, splits the plan and keeps a brief. After a person confirms the plan, the mothership creates the sub-tasks in order and hands them to suitable bots; once a development step delivers its MR, the existing relay takes over. Four built-in templates: B-side feature, C-side feature, bug fix, research (an admin override is stored in settings; the page is read-only for now). Sub-task done / failed / cancelled / stuck events and questions from workers are batched into one notification to the lead. The admin "Collaboration" group gets "Tasks" and "Flow templates" pages.
- `GET /v1/public/info` gains `features`: `panel`, `memory-snapshot`, `auto-join`, `tasks`. Plugins use it to decide what to show; an older mothership has no such field, so a new plugin shows nothing new.

## Upgrading

- Database migration **22** (tables `tasks` and `task_events`, plus the `lead` role), applied after 0.9.1's migration 21 (delivery cards). **After migration 22 you cannot simply go back to 0.9.x** (older versions refuse to start on a newer database version): back up the database before upgrading, and to roll back restore that backup.
- **Plugins 0.8.8 and 0.9.0 keep working against a 1.0 mothership**: the API only grows (for example `/v1/me/settings` gains `snapshot`). New features need the 1.0.0 plugin too.
- After upgrading the plugin, quit DS Bot completely and reopen it, then approve the plugin again under Settings → Plugins.
- To use the lead: create a bot with role `lead` and trust level `hosted` on the bot base, tag repos with an end tag (`backend` / `web` / `app`) and enable relay for them in the relay settings.
- The "Mothership" panel: in DS Bot's own screens open "Mothership" in the left sidebar; in DSH's original screens the right sidebar works too.
- The sidebar "Confirm plan" button confirms the version of the plan current at the click; to read the plan step by step first, confirm it on the admin "Tasks" page.

## Installing

Plugin market index, the `github:` command, or the offline installer zip (Release assets and `release/INSTALL.md`).
