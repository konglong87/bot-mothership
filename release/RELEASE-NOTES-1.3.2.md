# v1.3.2

中文 · [English](#english)

## 新增 / 改进

- **DS Bot 左下角的「母舰」按钮，图标改成团队名的前两个字**（DSH 成员插件）。1.3.1 只显示第一个字，现在：
  - 中文名取前两个字：`星河协作台` 显示「星河」，默认名显示「母舰」；只有一个字的名字还是一个字。
  - 英文名取前两个词的首字母：`Star Team` 显示 `ST`（最多两个，三个词也只取前两个词）；只有一个词时取它的前两个字母：`Galaxy` 显示 `Ga`。
  - emoji 不会被切开；两个字时用小一号的字（12 px），放在 36 px 的圆里不挤、不溢出，亮色、暗色都和旁边的齿轮、插头一致。
  - 提示文字、显示条件和点击行为都不变；团队改名后图标和提示文字照旧跟着变。

## 升级

- 只改了 DSH 成员插件的界面：没有数据库迁移，接口没有变化，**母舰本身不需要升级**。Claude Code、Codex、后台和接力服务没有功能变化（版本号一起升到 1.3.2）。
- 升级插件后，DS Bot 需要完全退出再打开一次，并在「设置 → 插件」里重新批准。
- 发版前在隔离的真 DSH 0.2.3-alpha.2 + 真 ds-bot 0.4.9 里实测过：中文名和英文名各一次，亮色、暗色都正常。

## 安装

插件市场索引、`github:` 命令，或离线安装包 zip（见 Release 附件和 `release/INSTALL.md`）。

---

<a id="english"></a>

# v1.3.2

## New / improved

- **The "Mothership" button at DS Bot's bottom left now shows the first two characters of the team name** (DSH member plugin). 1.3.1 showed one. Now:
  - Chinese names use the first two characters: `星河协作台` shows "星河", the default name shows "母舰"; a one-character name stays one character.
  - Latin names use the initials of the first two words: `Star Team` shows `ST` (at most two, a three-word name still uses the first two words); a single word gives its first two letters: `Galaxy` shows `Ga`.
  - An emoji is never split; two characters use a smaller font (12 px) so they fit the 36 px circle without crowding or overflow, and match the gear and the plug in light and dark.
  - The tooltip, the conditions for showing it and the click behaviour are unchanged; after a rename the icon and the tooltip still follow.

## Upgrading

- Only the DSH member plugin's interface changed: no database migration, no API change, **the mothership itself does not need an upgrade**. Claude Code, Codex, the admin and the relay services have no functional change (their version numbers move to 1.3.2 together).
- After upgrading the plugin, quit DS Bot completely and open it again, and approve the plugin again under Settings → Plugins.
- Tested before release in an isolated real DSH 0.2.3-alpha.2 with a real ds-bot 0.4.9: one Chinese and one Latin team name, light and dark.

## Install

Plugin market index, the `github:` command, or the offline installer zip (see the Release assets and `release/INSTALL.md`).
