# v1.5.1

中文 · [English](#english)

这是 1.5.0 的补丁版，**只改 DSH 成员插件**：母舰、后台、两个客户端、relay-bots、req-gate 的代码都没有变，版本号只是和插件对齐。已经部署好 1.5.0 的母舰**不用重新部署**。

## 修复

- **DS Bot 里的 bot 被删掉重建后，插件能自己找回来**（DSH 成员插件）。「接入母舰」页接入的绑定，存的是 DS Bot 里的 bot **id**（`session-<uuid>`）。bot 重建后 id 变了、名字没变，以前插件按 id 找不到，所有需要本机 bot 的任务——**会话日志、个人记忆同步和快照、清理**——每 30 秒失败一次（插件日志里是 `job.failed … DS Bot 里没有 bot：session-…（有：<名字>）`），什么都同步不了，只有「在线」的假象。
  - 现在 id 找不到时，会按接入时记在连接记录里的**名字**再找一次；按名字找回来后记下新 id，并写一条 `local-bot.relinked`（带 `via: 'stored-name'`）。
  - 每次找到 bot 都会把连接记录里的名字刷新成 DS Bot 里现在的名字，所以「改过名、之后又被重建」也能找回来。
  - 真的找不到（bot 被删了没重建，或名字也对不上）时，插件状态里的错误会写明：「这个绑定里记的 bot 在 DS Bot 里已经不存在（常见原因：bot 被删掉重建了）：请在『接入母舰』页把它断开，再重新接入」。配置里写死的绑定行为和以前一样。

## 升级

- **只需要升级成员的 DSH 插件**（重装 `.tgz` / 用市场索引升级），升级后把 DS Bot 完全退出再打开一次，并在「设置 → 插件」里重新批准。母舰不用动。
- **哪些成员会被这个补丁自动修好**：绑定里记的 bot 现在还叫原来的名字的（bot 重建但没改名）。**接入之后又改过名、然后又被重建的**（旧版本不会刷新连接记录里的名字），仍然需要在「接入母舰」页断开再重新接入——页面和插件状态里会写明怎么办。重新接入后，会话日志第一次只记水位，之前的话不补传。
- 怎么判断自己是不是中招：后台 bot 详情的「插件日志」里反复出现 `job.failed`，细节是 `DS Bot 里没有 bot：session-…`。

## 已知限制

- 名字回退只在连接记录里有名字时有效（「接入母舰」页接入的绑定都有）；用配置文件写死绑定的，仍按原来的规则找 bot。
- 没有在别人的真实电脑上验证过这个场景：验证靠假 DS Bot + 假母舰的集成测试（包括「没有这个修复就会失败」的对照）。

## 安装

插件市场索引、`github:` 命令，或离线安装包 zip（见 Release 附件和 `release/INSTALL.md`）。

---

<a id="english"></a>

# v1.5.1

This is a patch release for 1.5.0 and **changes only the DSH member plugin**: the mothership, the admin pages, the two clients, relay-bots and req-gate are unchanged (their version numbers are only aligned with the plugin). A mothership already running 1.5.0 **does not need to be redeployed**.

## Fixed

- **The plugin finds a bot again after it was deleted and recreated in DS Bot** (DSH member plugin). A binding made on the "Connect to the mothership" page stores DS Bot's bot **id** (`session-<uuid>`). After a bot is recreated the id changes while the name stays; the plugin could not find it by id any more, so every job that needs the local bot — **the conversation log, personal memory sync and snapshots, the janitor** — failed every 30 seconds (the plugin log shows `job.failed … DS Bot 里没有 bot：session-…` followed by the names that do exist), and nothing was synced although the plugin looked "online".
  - When the id is not found, the plugin now looks the bot up by the **name** remembered in the connection record; when found, it stores the new id and writes `local-bot.relinked` (with `via: 'stored-name'`).
  - Every time the bot is found, the remembered name is refreshed to DS Bot's current name, so "renamed, then recreated" is found too.
  - When it really cannot be found (the bot was deleted and not recreated, or the name does not match either), the error in the plugin status now says: the bot recorded in this binding no longer exists in DS Bot (usually because it was deleted and recreated) — disconnect it on the Connect page and connect again. Bindings written in the config file behave as before.

## Upgrading

- **Only the members' DSH plugin needs upgrading** (reinstall the `.tgz` or upgrade through the market index); afterwards fully quit DS Bot, reopen it and approve the plugin again under Settings → Plugins. The mothership is untouched.
- **Who is fixed automatically**: bindings whose bot still has the name it had at connect time (recreated, not renamed). Bindings whose bot was **renamed after connecting and then recreated** (older plugins do not refresh the remembered name) still have to be disconnected and connected again on the Connect page; the page and the plugin status say so. After reconnecting, the conversation log records only a watermark the first time; earlier messages are not uploaded.
- How to tell whether you are affected: the bot page's "Plugin log" in the admin shows `job.failed` over and over with `DS Bot 里没有 bot：session-…`.

## Known limitations

- The name fallback works only when the connection record has a name (every binding made on the Connect page has); bindings fixed in the config file still find the bot by the old rules.
- Not verified on another person's real computer: verification is integration tests with a fake DS Bot and a fake mothership (including a control run showing they fail without the fix).

## Install

Plugin market index, the `github:` command, or the offline installer zip (see the Release assets and `release/INSTALL.md`).
