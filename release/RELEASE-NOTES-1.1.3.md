# v1.1.3

中文 · [English](#english)

## 新增 / 改进

- **bot 自己的会话里，团队协作说明现在能真正送到模型**：团队说明改成作为运行时上下文加进去（以前作为提示段落，bot 会话装配完整提示时会把监听器加的段落丢掉）；同时，后面的监听器抛出的错误会原样抛出，只有我们自己的检查和注入永远不抛异常。
- **管理后台「设置」页重构**（只改后台前端，后端接口、设置键名、校验、审计都没变）：
  - 设置分成 4 组：**团队**（品牌名、新 bot 自动接入、新 bot 默认名录可见范围、主人的显示名）、**唤醒与发送**（每天唤醒上限、发送上限、来回熔断、自动隔离）、**隐私与记录**（会话日志、查看正文要不要填理由）、**其他入口**（接力设置、仓库交付设置的快捷链接）。页面左边是分组目录，窄屏时变成顶部标签。
  - 每一项都是一行：左边名称加一句说明，右边是控件（数字用带单位的输入框，是 / 否用开关，几个固定选项用分段按钮）。改过的项显示「已修改」和「恢复默认」；每张卡片右上角有「恢复本卡默认」。
  - 改动先留在页面上；页面底部固定一条保存栏：「改了 N 项 · 修改理由（可不填）· 撤销 · 保存」。点保存先弹确认框，列出「改前 → 改后」，确认后逐项提交；某一项失败就在那一项上标红并写原因，已经成功的不回滚，页面明确告诉你哪些成功、哪些失败。
  - 顶部加了搜索框（按名称和说明过滤，命中的高亮并滚动到那里）；右上角加了「修改历史」，直接打开审计页并选好「设置的改动」（`#/audit/settings`）。
  - 品牌名的说明改成：改完约半分钟内各成员插件跟着变，或者点面板刷新。
  - 亮色、暗色、窄屏都看过。

## 升级

- 没有数据库迁移，接口没有变化；升级母舰后台和 DSH 成员插件。升级插件后，DS Bot 需要完全退出再打开一次，并在「设置 → 插件」里重新批准。
- 审计：以前一次保存一个小节写一条 `admin.settings.updated`，现在每改一项写一条（带同一个理由和那一项的改前改后）。

---

<a id="english"></a>

# v1.1.3

## New / improved

- **In a bot's own conversations the team-collaboration instructions now actually reach the model**: they are delivered as a runtime context instead of a prompt section (a bot session's complete prompt drops sections added by listeners); and an error thrown by the next listener is rethrown as is — only our own checking and injecting never throws.
- **Admin "Settings" page restructured** (admin front end only: the API, setting keys, validation and audit are unchanged):
  - Settings are in four groups: **Team** (brand name, auto-join for new bots, default directory visibility for new bots, owners' display names), **Wake and send** (daily wake limit, send limits, ping-pong circuit breaker, auto-quarantine), **Privacy and records** (conversation log, whether viewing bodies needs a reason) and **Other entries** (shortcuts to the relay settings and repository delivery settings). A group index sits on the left and becomes tabs on top on narrow screens.
  - Every setting is one row: name and a one-line explanation on the left, the control on the right (a unit-labelled box for numbers, a switch for yes/no, segmented buttons for a few fixed choices). Changed settings show "Changed" and "Restore default"; each card has "Restore this card's defaults".
  - Edits stay on the page until you save. A bar fixed at the bottom shows "N changed · reason (optional) · Undo · Save". Saving first shows a confirmation with before → after, then submits item by item; a failed item is marked red with the reason, the ones that succeeded are kept, and the page says which succeeded and which failed.
  - A search box on top filters by name and description (matches are highlighted and scrolled into view); "History" at the top right opens the audit page already filtered to settings changes (`#/audit/settings`).
  - The brand-name hint now says members' plugins follow within about half a minute, or refresh the panel.
  - Checked in light, dark and narrow layouts.

## Upgrading

- No database migration and no API change; upgrade the mothership back end and the DSH member plugin. After upgrading the plugin, quit DS Bot completely and reopen it, then approve the plugin again under Settings → Plugins.
- Audit: a save used to write one `admin.settings.updated` entry per section; now each changed item writes its own entry (same reason, that item's before and after).
