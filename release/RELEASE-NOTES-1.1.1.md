# v1.1.1

中文 · [English](#english)

## 修复

- **升级后面板没有样式**：面板的样式是插件加载时注入页面的一个 `<style>`，1.0.x 用的是固定的 id `mothership-panel-style`，新版看到页面里已经有这个 id 就不再注入，于是按钮变成浏览器默认样子、文字挤在一起。现在样式元素的 id 带版本号（`mothership-panel-style-<版本>`），注入前先把页面里所有旧的 `mothership-panel-style*` 清掉，所以不管页面是不是刷新过，新样式都会生效。
- **输入框里 `@` 的弹出层**：分组标题以前显示内部 id「mothership-members」，现在是「团队成员」；设置了品牌名的话是「<品牌名> 成员」（英文界面：Team members / `<name>` members）。

## 改进

- **团队协作提示只给用得上的会话**：「@某某 就转给那个 bot」的说明以前加在每一个 DSH 会话里，现在只加到工具清单里有母舰工具（`bot_directory` 等）的会话；DSH 自己的 Agent 会话不再带这一大段。
- **令牌的可用 bot 范围跟着接入走**：如果插件在用的 DS Bot 本机 API 令牌是「只给选定的 bot」，每次启动时（DS Bot 还没读文件的那个窗口）把所有已接入母舰的本机 bot 补进这把令牌的 `botIds`——在 DS Bot 里新建 bot、自动接入以后，不用再手动改令牌。只补不减；只在验证过的 DS Bot 版本上改（0.4.3 / 0.4.5 / 0.4.6 / 0.4.7 / 0.4.9）；只动这一把令牌的 `botIds`（按 keyId 找），其他字段和别的令牌原样；原子写；日志只有一行（`apitoken.scope-synced`，不含令牌）。接入页新增一句提示：「新 bot 接入后，重开一次 App 就能用了」。
- **日志不再刷屏**：DS Bot 里一直找不到某个 bot 时，`mirror.deferred` 的重试间隔越来越长（最长 1 分钟），日志只在第 1、2、4、8… 次写一条。
- **侧栏只有一个入口**：原来的「母舰」和「接入母舰」两个入口合成一个，名字用团队的品牌名（没设就是「母舰」），里面三个页签：成员 / 任务 / 接入（「接入」就是原来的整个接入页，行为不变）。还没接入任何 bot 时默认打开「接入」，否则默认「成员」；有 bot 等你重开 App 时「接入」页签上有数字，别的页签下面有一行提醒，点它就过去。右侧栏的原生标签页不变（没有「接入」页签）。以前接入页的入口 id 不再有侧栏入口，也没有重复入口。

## 修复（续）

- **改了品牌名，侧栏入口和右侧栏标签不跟着变**：宿主只在登记时读一次名字，所以名字变了（后台改名、或刚取到）就撤掉旧登记、用新名字重新登记（左侧入口和右侧栏标签类型都是）。插件还会每隔二十秒自己问一次名字；面板里点刷新则马上重问（不用缓存）。后台「设置 → 品牌名」卡片的文字改成「约半分钟内成员那边自动跟着变，点面板刷新马上变」，不再写「下次刷新」。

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

## Improvements

- **The team-collaboration prompt only goes where it is useful**: the "@name hands it to that bot" instructions used to be added to every DSH session; they are now added only to sessions whose tool list has the mothership tools (`bot_directory` and friends). DSH's own Agent sessions no longer carry that block.
- **The token's bot scope follows the connections**: when the DS Bot local API token the plugin uses is "selected bots only", every start (in the window before DS Bot reads its files) adds all bots connected to the mothership to that token's `botIds`, so a bot you create in DS Bot and that auto-connects needs no manual token edit. Add-only; only on verified DS Bot versions (0.4.3 / 0.4.5 / 0.4.6 / 0.4.7 / 0.4.9); only that one token's `botIds` (found by key id), every other field and token untouched; atomic write; one log line (`apitoken.scope-synced`, no token value). The connect page now says: "After a new bot joins, reopen the app once and it is ready to use."
- **Quieter logs**: when DS Bot cannot find a bot, the `mirror.deferred` retries back off (up to 1 minute) and the log is written only on attempts 1, 2, 4, 8…
- **One sidebar entry**: the old "Mothership" and "Connect to Mothership" entries are merged into one, named by the team's brand (default "Mothership"), with three tabs: Members / Tasks / Connect ("Connect" is the whole old connect page, behaviour unchanged). It opens on "Connect" while no bot is connected and on "Members" otherwise; when bots wait for an app reopen the "Connect" tab shows a number and the other tabs a one-line reminder that jumps there. The right-sidebar native tab is unchanged (no "Connect" tab). The old connect entry no longer has a sidebar entry, and there is no duplicate.

## Fixes (continued)

- **Renaming the team did not rename the sidebar entry or the right-sidebar tab**: the host reads a name once, at registration, so a changed name (renamed in admin, or just fetched) now disposes the old registration and registers again with the new name (the left entry and the right-sidebar tab type). The plugin also asks for the name every twenty seconds by itself, and the panel's refresh button asks at once (no cache). The admin "Settings → Brand name" card now says members see the change within about half a minute (immediately on a panel refresh), not "next refresh".

## Upgrading

- No database migration and no API change; upgrade the plugin straight from 1.1.0 or 1.0.x.
- After upgrading the plugin, quit DS Bot completely and reopen it, then approve the plugin again under Settings → Plugins.

## Installing

Plugin market index, the `github:` command, or the offline installer zip (Release assets and `release/INSTALL.md`).
