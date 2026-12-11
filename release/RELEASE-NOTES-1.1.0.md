# v1.1.0

中文 · [English](#english)

## 新功能

- **面板换了新样式**（DS Bot 插件，左侧栏的大面板和右侧栏的小面板一起改）：成员和任务都是平整的卡片，细边框、不用渐变和阴影，颜色取自 DS Bot / DSH 的主题变量，亮色和暗色都能看。顶部是团队名，后面一个「N 人在忙」的小标签；小标签页带数量（成员 N / 任务 N）。
  - **成员卡片**：头像、名字、状态标签（在线 / 忙 / 离线，离线时整张卡变灰并写「离线 · 2 小时前」）、托管的 bot 多一个「托管」标签；下面是「主人 · 角色」和「正在做 REQ-12 · 方案评审 · 8 分钟」（空闲时写「空闲」）；底部一排小按钮：发消息、交给他、⋯（详情）。自己那张卡没有「发消息」和「交给他」。
  - **任务列表**按状态分组竖排，分组标题带数量（进行中 · 2），「完成」默认折叠；卡片左边有色条，编号用等宽字体，带阶段、更新时间、标题和一行进度（总管拆了 3 件 · 完成 1/3 · 负责人）；等你确认的计划，卡片上直接有「查看计划」。
  - 表单有提示文字和必填星号，提交时按钮转圈并禁用；成功后弹出提示，失败就留在表单里显示原因。
- **成员卡片的「发消息」**：一个文本框加勾选框「需要他回复（回复会回到你的 bot）」，默认不勾。不勾走通知（notify），勾上走问询（ask），对方回答后回到你的 bot。不能发给自己，external 的 bot 用不了；文字长度、限流、对方的「不接收 / 白名单」设置都和 ask / notify 一样；审计里只有编号，没有正文。
- **「交给他」的关联任务可输入也可下拉**：打开表单时，母舰现给最多 20 条和你或对方有关、还没结束的工作项（「编号 · 标题」）；打字会过滤，也可以直接手填编号，不填就新建任务。新增表单字段类型 `combo`（选项通过 `GET /v1/panel/options` 取）和 `checkbox`；老插件不认识的字段类型一律退回成普通文本框。
- **成员详情卡片**（点 ⋯）：头像、名字、「主人 · 角色 · 客户端类型（DS Bot / Claude Code / Codex / 托管）」、状态、简介；四行表格：正在做、负责仓库、近 7 天（完成 N 件 · 排队 N 件）、最近在线；底部是发消息、交给他、他的任务（切到任务页，只看和他有关的）。只放元数据，不放任何正文。新增 `GET /v1/panel/detail`，任务视图支持 `bot=<编号>` 筛选。
- **品牌名可以在后台改**：后台「设置 → 品牌名」可以直接改团队名（第一期只改名字），存进数据库、优先于配置文件里的 `mothership.branding.name`，马上生效、不用重启；`GET /v1/branding`、`GET /v1/public/info` 的 `name` 和 `/admin/branding.json` 都读合并后的结果。插件里原来写「母舰」的地方（左侧栏入口、右侧栏标签名、面板标题）改用这个名字，插件下次刷新时跟着变。
- **输入框里 @ 成员**：DSH 的输入框开放了 `@` 的扩展点（`ctx.inputTriggers`），插件在输入框里打 `@` 就能选在线的成员，选中后放进「@显示名 」。bot 按 MCP 说明去名录里找人再派活；说明里补了「name 也可以是 bot 编号（例如 @bot01）」。宿主没有这个扩展点时，什么也不显示，不影响别的功能。
- **后台三个页面改版**（只改后台前端和显示文字，接口不变）：
  - 「提示词记录」改名**「会话日志」**（菜单、页面、说明、按钮、周报标题都改了；`/v1/prompts`、`/admin/v1/prompts` 等接口路径和数据字段不变）。页面顶部一排小数字（本周条数、在用的成员、本周没有记录），「每周总结」放在最上面的卡片里，筛选条有成员 / bot / 时间 / 搜索，列表按天分组，正文默认露两行、点开看全文；隐私说明缩成一条小提示。
  - **周知**：左边写、右边实时预览「bot 收到的样子」；「发给谁」用分段按钮（全部 / 按角色 / 按主人 / 指定 bot），选后三种出现多选标签，下面一排头像写「将发给 N 个 bot」；「要求已读」是开关，重要程度是分段按钮；发送历史每条带已读进度条和状态标签，被紧急停止的 bot 有「补发」按钮（走现有的「恢复后重发」）。
  - **团队记忆**：顶部数字（生效中、待批准、本周变更）；按范围筛选（全部 / 全队 / 仓库 / 端 / 角色）；每条一行（编号、标题、范围标签、谁什么时候改的、改范围）；变更历史改成时间线（新增、修改、删除各一个图标，只写摘要）。
  - 三页的空状态都是「图标 + 一句说明 + 去做什么的按钮」。
- **成员卡片更紧凑**：每个成员两行（名字 / 主人 · 角色 / 状态，下面是正在做什么和按钮），一屏能看到更多人。
- **「@名字」直接办**：用户对自己的 bot 说「@某某 …」，就是要把事情交给那个 bot，不用再问用户。说明里写清楚：唯一命中直接办，重名或找不到才回问；要对方干活用交接，传话要对方回答用 ask（回答后转述给用户），不用回答用 notify；发出去马上告诉用户。这段说明既在母舰的 MCP 说明里，也由 DS Bot 插件注册成系统提示的一个段落（DS Bot 不一定把 MCP 说明放进模型上下文），Claude Code 和 Codex 的 skill 里同步。

## 升级

- **没有数据库迁移**，可以直接从 1.0.0 升级，也可以退回 1.0.0。
- **接口只增不改**：老插件（1.0、0.9.x）连 1.1 母舰照常工作（新字段它们忽略；`combo` 当文本框，`checkbox` 当文本框，在那个文本框里只有填 `true` 才算勾上，别的文字都不算）；新插件连 1.0 母舰也能用，只是没有新卡片和新按钮，保持原来的列表和看板。
- 升级插件后，DS Bot 需要完全退出再打开一次，并在「设置 → 插件」里重新批准。
- 想在后台改品牌名：到「设置 → 品牌名」；原来在配置文件里的 `mothership.branding` 仍然有效，后台改过的名字优先。

## 安装

插件市场索引、`github:` 命令，或离线安装包 zip（见 Release 附件和 `release/INSTALL.md`）。

---

<a id="english"></a>

# v1.1.0

## What's new

- **A new look for the panel** (DS Bot plugin; the big panel in the left sidebar and the small one in the right sidebar change together): members and tasks are flat cards with thin borders, no gradients or shadows, colours taken from the DS Bot / DSH theme variables, readable in light and dark. The header shows the team name with a small "N busy" tag; the view tabs carry counts (Members N / Tasks N).
  - **Member card**: avatar, name, a state tag (online / busy / offline; an offline card turns grey and says "Offline · 2 hours ago"), an extra "Hosted" tag for hosted bots; below it "owner · role" and "Working on REQ-12 · plan review · 8 min" ("Idle" when free); a row of small buttons at the bottom: Send message, Hand over, ⋯ (details). Your own card has neither Send message nor Hand over.
  - **Task list** is grouped by status, stacked vertically, with the count in the group title (In progress · 2); "Done" starts folded. A card has a colour bar on the left, a monospace id, the stage, the update time, the title and one progress line (lead split it into 3 · 1/3 done · owner); a plan that waits for you shows "View plan" right on the card.
  - Forms have placeholders and required stars; the submit button spins and is disabled while sending; success shows a toast, failure stays in the form with the reason.
- **"Send message" on a member card**: a text box plus a checkbox "needs a reply (the reply comes back to your bot)", unticked by default. Unticked sends a notify, ticked sends an ask and the answer lands in your bot's inbox. Not to yourself, not for external bots; length, rate limits and the recipient's "not accepting / allow-list" settings are the same as for ask / notify; the audit log has ids only, never the text.
- **The related task of "Hand over" is a combo box**: when the form opens the mothership hands over up to 20 open work items related to you or to him ("id · title"); typing filters, a free id works too, empty creates a new task. New form field types `combo` (options come from `GET /v1/panel/options`) and `checkbox`; a field type an older plugin does not know falls back to a plain text box.
- **Member detail card** (the ⋯ button): avatar, name, "owner · role · client type (DS Bot / Claude Code / Codex / Hosted)", state, intro; four rows: working on, repositories, last 7 days (N done · N queued), last seen; buttons at the bottom: Send message, Hand over, Their tasks (switches to the task tab showing only his work). Metadata only, never any text content. New `GET /v1/panel/detail`; the task view accepts `bot=<id>`.
- **Brand name editable in the admin page**: Settings → Brand name changes the team name (name only for now); stored in the database, it overrides `mothership.branding.name` from the config file and takes effect immediately without a restart; `GET /v1/branding`, the `name` of `GET /v1/public/info` and `/admin/branding.json` all read the merged result. Wherever the plugin said "Mothership" (left sidebar entry, right-sidebar tab, panel title) it uses this name and follows a change at its next refresh.
- **@ members in the composer**: DSH's composer exposes an `@` extension point (`ctx.inputTriggers`); typing `@` lists the online members and a pick puts "@display name " into the text. The bot then finds the member in the directory per the MCP guidance and dispatches; the guidance now also says that `name` can be a bot id (for example @bot01). A host without the extension point shows nothing and everything else keeps working.
- **Three admin pages redesigned** (admin front end and display texts only; the API is unchanged):
  - "Prompt log" is now called **"Conversation log"** (menu, page, texts, buttons and the weekly report title; the `/v1/prompts` and `/admin/v1/prompts` routes and the data fields are unchanged). A row of small numbers at the top (this week's entries, members in use, no records this week), the weekly summary in the top card, a filter bar (member / bot / time / search), entries grouped by day with two lines of text and an expand toggle; the privacy note is a single small hint.
  - **Broadcasts**: write on the left, a live preview of "what the bot receives" on the right; "send to" is a segmented control (all / by role / by owner / chosen bots) with multi-select tags and a row of avatars saying "will go to N bots"; "require read" is a switch and importance is a segmented control; every history entry has a read progress bar and a status tag, and bots that were emergency-stopped get a "Resend" button (the existing resend-after-recovery logic).
  - **Team memory**: numbers on top (in effect, awaiting approval, changed this week); scope filter (all / team / repo / end / role); one row per entry (id, title, scope tags, who changed it when, change scope); the change history is a timeline (an icon each for add, edit, delete; summaries only).
  - Empty states on all three pages are "icon + one sentence + a button for what to do next".
- **More compact member cards**: two lines per member (name / owner · role / state, then what he is doing and the buttons), so one screen shows more people.
- **"@name" acts at once**: when a user tells their bot "@someone …" it means hand the matter to that bot, without asking the user again. The guidance says: a unique match is acted on, only duplicates or no match go back to the user; work for the other side goes through a hand-off, a message that needs an answer uses ask (the answer is relayed to the user), one that does not uses notify; tell the user right after sending. The text lives in the mothership's MCP guidance and is also registered by the DS Bot plugin as a system-prompt section (DS Bot may not put MCP guidance into the model context), and mirrored in the Claude Code and Codex skills.

## Upgrading

- **No database migration**: you can upgrade from 1.0.0 and also go back to it.
- **The API only grows**: plugins 1.0 and 0.9.x keep working against a 1.1 mothership (they ignore the new fields; `combo` and `checkbox` show as a text box, and in that text box only `true` counts as ticked, anything else does not). A 1.1 plugin against a 1.0 mothership works too, it just shows the previous list and board without the new cards and buttons.
- After upgrading the plugin, quit DS Bot completely and reopen it, then approve the plugin again under Settings → Plugins.
- To change the brand name in the admin page: Settings → Brand name. `mothership.branding` in the config file still works; a name changed in the admin page wins.

## Installing

Plugin market index, the `github:` command, or the offline installer zip (Release assets and `release/INSTALL.md`).
