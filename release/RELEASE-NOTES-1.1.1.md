# v1.1.1

中文 · [English](#english)

## 修复

- **升级后面板没有样式**：面板的样式是插件加载时注入页面的一个 `<style>`，1.0.x 用的是固定的 id `mothership-panel-style`，新版看到页面里已经有这个 id 就不再注入，于是按钮变成浏览器默认样子、文字挤在一起。现在样式元素的 id 带版本号（`mothership-panel-style-<版本>`），注入前先把页面里所有旧的 `mothership-panel-style*` 清掉，所以不管页面是不是刷新过，新样式都会生效。
- **输入框里 `@` 的弹出层**：分组标题以前显示内部 id「mothership-members」，现在是「团队成员」；设置了品牌名的话是「<品牌名> 成员」（英文界面：Team members / `<name>` members）。

## 升级

- 没有数据库迁移，接口没有变化；从 1.1.0 或 1.0.x 直接升级插件即可。
- 升级插件后，DS Bot 需要完全退出再打开一次，并在「设置 → 插件」里重新批准。

## 安装

插件市场索引、`github:` 命令，或离线安装包 zip（见 Release 附件和 `release/INSTALL.md`）。

---

<a id="english"></a>

# v1.1.1

## Fixes

- **Panel unstyled after an upgrade**: the panel's styles are one `<style>` element the plugin injects when it loads; 1.0.x used the fixed id `mothership-panel-style`, and the new version skipped its own injection when it found that id already in the page, so buttons looked like browser defaults and the text ran together. The style element's id now carries the version (`mothership-panel-style-<version>`), and every older `mothership-panel-style*` in the page is removed before the new one is added, so the new styles apply whether or not the page was reloaded.
- **The `@` menu in the composer**: the group title used to show the internal id "mothership-members"; it now reads "团队成员" ("Team members"), or "<team name> 成员" ("<team name> members") when a team name is set.

## Upgrading

- No database migration and no API change; upgrade the plugin straight from 1.1.0 or 1.0.x.
- After upgrading the plugin, quit DS Bot completely and reopen it, then approve the plugin again under Settings → Plugins.

## Installing

Plugin market index, the `github:` command, or the offline installer zip (Release assets and `release/INSTALL.md`).
