# v1.2.1

中文 · [English](#english)

## 新增 / 改进

- **成员页加了「卡片模式」，并且可以分组**（DSH 插件的左侧大面板和右侧栏都有）：
  - **列表 | 卡片 切换**：在「我的 / 全部」那一行的右边。列表就是原来紧凑的两行样子；卡片是网格：头像（首字）、右上角状态小圆点（在线绿、忙黄带转圈、离线灰）、名字（托管的带「托管」标签）、「主人 · 角色」、一行「正在做 工作项 · 步骤 · 用时」（空闲时是灰色的「空闲」；离线的写「离线 · 多久前」）、底部按钮「发消息 · 交给他 · ⋯」（自己的卡片只有 ⋯）。点卡片空白处和点「⋯」一样，打开详情；点按钮只做按钮的事。离线的卡片整张变灰，排在最后。
  - **网格自动换列**：每列至少 220 px，窄屏时一行一张，不出现横向滚动条；颜色和间距沿用面板原有的变量，亮色、暗色都跟着宿主走。
  - **分组**（卡片和列表都能用）：搜索框旁边的「分组：不分组 / 按主人 / 按状态」。**按主人**：每个主人一组，标题「主人名 · N 个 bot · M 个在线」，我自己的组排第一，其余在线多的在前、一样多按名字；**按状态**：忙 / 在线 / 离线三组，标题带数量，离线组默认折叠。每组标题点一下折叠或展开。先按「我的 / 全部」和搜索过滤，再分组，被过滤空了的组不显示。
  - **选择记在本机**（浏览器的 localStorage）：布局、分组方式、哪些组折叠了，**左侧大面板和右侧栏分开记**。默认：左侧大面板用卡片，右侧栏用列表（右侧栏窄，列表一屏能看更多人）；读不到或存不了本机存储时就用默认值，不报错。
  - 没有结构化成员信息的老母舰：成员页照旧，不出现这两个控件。
  - 顺手：卡片里的按钮用键盘按回车，只触发按钮自己，不会同时打开详情。

## 升级

- 只改了 DSH 成员插件的界面：没有数据库迁移，接口没有变化，**母舰本身不需要升级**。Claude Code、Codex、后台和接力服务没有功能变化（版本号一起升到 1.2.1）。
- 升级插件后，DS Bot 需要完全退出再打开一次，并在「设置 → 插件」里重新批准。
- 发版前在隔离的真 DSH 0.2.3-alpha.2 + 真 ds-bot 0.4.9 里实测过：左侧大面板（卡片 + 按主人 / 按状态分组、列表）、右侧栏（列表和卡片）、亮色、暗色、窄屏、记住选择（刷新后还在）、点卡片 / 点按钮，以及 Chief 自己的会话和 DSH Agent 会话仍然正常收发。

## 安装

插件市场索引、`github:` 命令，或离线安装包 zip（见 Release 附件和 `release/INSTALL.md`）。

---

<a id="english"></a>

# v1.2.1

## New / improved

- **The Members page has a card layout and can group** (in the DSH plugin: the big left panel and the right sidebar):
  - **List | Cards switch**, to the right of "Mine / All". The list is the compact two-line row you already know; cards are a grid: avatar (first letter), a status dot in the top-right corner (green online, yellow spinning busy, grey offline), the name (hosted bots get a "Hosted" tag), "owner · role", one line "Working on <item> · <step> · <time>" (a grey "Idle" when there is nothing to do; offline members show "Offline · how long ago"), and a button row "Message · Hand over · ⋯" (your own card only has ⋯). Clicking an empty part of the card opens the detail card, like "⋯"; clicking a button does only what the button does. Offline cards are greyed out as a whole and come last.
  - **The grid adapts**: at least 220 px per column, one card per row on a narrow panel, never a horizontal scrollbar; colours and spacing use the panel's existing variables, so light and dark follow the host.
  - **Grouping** (cards and list): "Group: No grouping / By owner / By status" next to the search box. **By owner**: one group per owner titled "Owner · N bots · M online", your own group first, the rest by most online, ties by name. **By status**: Busy / Online / Offline with counts, offline folded by default. Click a group title to fold or unfold it. Mine / All and search filter first, then the groups are built; a group emptied by the filter is not shown.
  - **Choices are kept on this machine** (browser localStorage): layout, grouping and which groups are folded, **separately for the left panel and the right sidebar**. Defaults: cards on the big left panel, list in the narrow right sidebar; if local storage cannot be read or written the defaults apply without an error.
  - An older mothership that sends no structured member info keeps the old page; the two controls do not appear.
  - Also: pressing Enter on a button inside a card triggers only that button, it no longer opens the detail card at the same time.

## Upgrading

- Only the DSH member plugin's interface changed: no database migration, no API change, **the mothership itself does not need an upgrade**. Claude Code, Codex, the admin and the relay services have no functional change (their version numbers move to 1.2.1 together).
- After upgrading the plugin, quit DS Bot completely and open it again, and approve the plugin again under Settings → Plugins.
- Tested before release in an isolated real DSH 0.2.3-alpha.2 with a real ds-bot 0.4.9: the big left panel (cards grouped by owner / by status, list), the right sidebar (list and cards), light, dark, narrow, remembered choices (kept after a reload), clicking a card / a button, and the chief bot's own session and a DSH Agent session still send and receive normally.

## Install

Plugin market index, the `github:` command, or the offline installer zip (see the Release assets and `release/INSTALL.md`).
