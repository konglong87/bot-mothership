# v1.3.1

中文 · [English](#english)

## 新增 / 改进

- **DS Bot 的 bot 模式里，左下角有「母舰」按钮了**（DSH 成员插件）。DS Bot 把 DSH 左栏的插件入口整个藏了（它的样式 `nav[class*="_panelList"]{display:none}`），成员在 bot 模式里看不到「母舰」入口，只能靠输入框里的 `@` 菜单项。现在 DS Bot 自己那排左下角圆按钮（齿轮、插头）后面多一个圆按钮：
  - 图标是团队名的第一个字（默认「母」），提示文字是「打开 <团队名> 侧栏」，团队改名后跟着变；样式和旁边的按钮一样（大小、圆形、悬停效果，亮色、暗色都一致）。
  - 点了打开右侧栏里的母舰面板；当时没有会话显示（DSH 只能在有会话显示时打开右侧栏）就提示「先打开一个会话，再点这里」，不抛错、不影响页面。
  - 只在「插件列表被 DS Bot 藏起来」并且「DS Bot 的左下角按钮行存在」时才出现：纯 DSH 和经典 Agent 模式里原来的左侧「母舰」入口照旧，不会多出这个按钮。找不到那一行（DS Bot 改版、窄栏模式）就什么都不显示，不按固定位置猜，最坏只是按钮不出现，不会错位或挡住别的东西。
  - 实现：在 DSH 的 `shell.overlay` 里登记一个不画东西的组件，用 React portal 把按钮放进 DS Bot 的按钮行；用节流的 MutationObserver 加每 3 秒一次的慢速检查跟踪那一行的出现和消失，组件卸载时全部清理。（DSH 自己的 `sidebar.footer.action` 槽位在 DS Bot 的 bot 模式下不可见：DS Bot 把原生侧栏收成了 1 px 宽，所以没有用它。）

## 升级

- 只改了 DSH 成员插件的界面：没有数据库迁移，接口没有变化，**母舰本身不需要升级**。Claude Code、Codex、后台和接力服务没有功能变化（版本号一起升到 1.3.1）。
- 升级插件后，DS Bot 需要完全退出再打开一次，并在「设置 → 插件」里重新批准。
- 发版前在隔离的真 DSH 0.2.3-alpha.2 + 真 ds-bot 0.4.9 里实测过：bot 模式里按钮在齿轮、插头后面，亮色和暗色都和它们一致；点了在 bot 会话里打开面板；经典 Agent 模式和纯 DSH 里没有按钮、左侧「母舰」入口还在；bot 会话照常回复、工具和 1.3.0 一样。「没有会话显示」时的提示在 DS Bot 里造不出这个状态（它的页面总有会话在屏幕上），由单元测试覆盖。

## 安装

插件市场索引、`github:` 命令，或离线安装包 zip（见 Release 附件和 `release/INSTALL.md`）。

---

<a id="english"></a>

# v1.3.1

## New / improved

- **DS Bot's bot mode now has a "Mothership" button at the bottom left** (DSH member plugin). DS Bot hides DSH's whole left plugin list (its CSS `nav[class*="_panelList"]{display:none}`), so in bot mode a member saw no "Mothership" entry and had only the `@` menu row in the composer. There is now one more round button after DS Bot's own button row (the gear and the plug):
  - Its icon is the first character of the team name (default "母"), its tooltip is "Open <team> sidebar", and both follow a rename; it looks like its neighbours (size, round shape, hover effect, light and dark).
  - A click opens the mothership panel in the right sidebar; when no conversation is on screen (DSH can open the right sidebar only for a conversation that is on screen) it says "Open a conversation first, then click here", never throws and never breaks the page.
  - It appears only while DS Bot has hidden the plugin list **and** DS Bot's bottom-left button row exists: plain DSH and DS Bot's classic Agent mode keep their normal left "Mothership" entry and get no extra button. If the row cannot be found (a DS Bot redesign, the narrow rail) nothing is shown and nothing is guessed from fixed positions: at worst the button is absent, never misplaced or covering something.
  - How: a component with no output of its own is registered in DSH's `shell.overlay` slot and puts the button into DS Bot's row with a React portal; a throttled MutationObserver plus a slow check every 3 seconds follow the row as it appears and disappears, and everything is cleaned up when the component unmounts. (DSH's own `sidebar.footer.action` slot was not used: in DS Bot's bot mode the native sidebar is collapsed to 1 px wide, so anything there is off screen.)

## Upgrading

- Only the DSH member plugin's interface changed: no database migration, no API change, **the mothership itself does not need an upgrade**. Claude Code, Codex, the admin and the relay services have no functional change (their version numbers move to 1.3.1 together).
- After upgrading the plugin, quit DS Bot completely and open it again, and approve the plugin again under Settings → Plugins.
- Tested before release in an isolated real DSH 0.2.3-alpha.2 with a real ds-bot 0.4.9: in bot mode the button sits after the gear and the plug and matches them in light and dark; a click opens the panel in a bot conversation; classic Agent mode and plain DSH show no button and keep the left "Mothership" entry; a bot conversation replies as before with the same tools as 1.3.0. The "no conversation on screen" note cannot be produced in DS Bot (its pages always have a conversation on screen) and is covered by a unit test.

## Install

Plugin market index, the `github:` command, or the offline installer zip (see the Release assets and `release/INSTALL.md`).
