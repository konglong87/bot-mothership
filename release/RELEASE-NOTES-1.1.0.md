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

## 升级

- **没有数据库迁移**，可以直接从 1.0.0 升级，也可以退回 1.0.0。
- **接口只增不改**：老插件（1.0、0.9.x）连 1.1 母舰照常工作（新字段它们忽略；`combo` 当文本框，`checkbox` 当文本框，勾选框写的任意文字都不算勾）；新插件连 1.0 母舰也能用，只是没有新卡片和新按钮，保持原来的列表和看板。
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

## Upgrading

- **No database migration**: you can upgrade from 1.0.0 and also go back to it.
- **The API only grows**: plugins 1.0 and 0.9.x keep working against a 1.1 mothership (they ignore the new fields; `combo` and `checkbox` show as a text box, and anything typed into the checkbox's text box does not count as ticked). A 1.1 plugin against a 1.0 mothership works too, it just shows the previous list and board without the new cards and buttons.
- After upgrading the plugin, quit DS Bot completely and reopen it, then approve the plugin again under Settings → Plugins.
- To change the brand name in the admin page: Settings → Brand name. `mothership.branding` in the config file still works; a name changed in the admin page wins.

## Installing

Plugin market index, the `github:` command, or the offline installer zip (Release assets and `release/INSTALL.md`).
