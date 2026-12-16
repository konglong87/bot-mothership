# v1.4.0

中文 · [English](#english)

这一版加了「插件诊断」：DSH 成员插件会把运行日志上传到团队母舰，管理员在后台就能看到每个成员的插件有没有出问题、为什么出问题。**请先看下面的「隐私：会上传什么」，再决定怎么通知同事。**

## 新增 / 改进

- **插件运行日志会静默上传到团队母舰，仅管理员可见**（DSH 成员插件 + 母舰）。**安装新插件后即生效，没有成员侧的开关，也没有弹窗**：成员插件把自己 `plugin.log` 里的 warn / error 事件、「团队名取得状态」、插件版本和绑定状态传给母舰。
  - 上传前先在本机脱敏：含令牌样式的整行丢弃，家目录（`/Users/<名>`、`/home/<名>`）换成 `~`；每行最多 1000 字符，最多 200 行 / 60 KB。母舰收到后再脱敏、限量一遍。
  - 频率：连上母舰时传一次；之后出现 warn / error 时再传，同一个 bot 最少间隔 10 分钟。上传失败只记本地日志，不会重试风暴，也不影响会话、唤醒和母舰业务；老母舰（没有这个接口，404）记一次后不再传。
  - 母舰每个 bot 只存最近一份（新的覆盖旧的），保留 30 天。后台 bot 详情新增「插件日志」区块（最近上报时间、插件版本、团队名没取到的原因、绑定状态、warn / error 计数、事件列表）和「拉取日志」按钮（母舰给该 bot 的插件响一声门铃，插件再传一次最近的日志；插件当时没连着母舰的推送通道则传不到，下次上线时自己会传）。
  - **管理员可以在「设置 → 隐私与记录 → 插件诊断」里全局关闭**（默认开）。关闭后母舰不再保存（接口照常回 200，只是不存），插件不报错、停止上传直到重启；「拉取日志」也不可用。**没有逐成员的开关。** 改动会写进审计。
  - 成员的「接入母舰」页面底部写着一行：运行日志（不含对话内容和令牌）会上传到团队母舰，仅管理员可见。
- **取不到团队名时，本地日志里会留下原因**（DSH 成员插件）：事件 `brand.fetch-failed`，`reason` 是 `no-binding`（这台电脑没接入）、`timeout`、`network`（只附错误类别，如 `ECONNREFUSED`，不带地址和错误信息）、`http-<状态码>`、`bad-json`、`no-name`；同一个原因只记一次，恢复后记 `brand.recovered`。用来排查「左下角显示默认的『母舰』而不是团队名」。
- **修复：成员页上 bot 一直显示「忙」的误报**（DSH 成员插件）。插件里 bot 的忙碌状态现在只在有排队中（`queued`）或运行中（`running`）的任务时才显示。以前只要 DS Bot 本机 API 里最近 20 条任务中有一条「不在完成名单里」的就报忙；而 DS Bot 还有 `needs_verification`（任务投递到一半被打断，比如 App 退出或重启，之后没人处理就永远停在那）、`stopped`、`waiting_human`、`idle` 等状态，所以一条停在 `needs_verification` 的旧任务会让 bot 一直显示「忙」，而它其实没在干活。现在其余状态和认不出的状态都不算忙；清理旧任务的程序也把 `needs_verification` 当成已结束，不再留在插件自己起的任务记录里。升级后，已经显示「忙」的 bot 会在插件下一次检查时变回「在线」；母舰那边的旧「忙」最多再保留 30 分钟。
- **新配置项** `diagnostics.minIntervalMs`（成员插件配置，默认 600000，毫秒）：同一个 bot 两次自动上传之间最少隔多久。**没有「关闭」配置项**，关闭只能由管理员在后台全局设置。

## 隐私：会上传什么

- 上传：插件自己的运行事件（事件名和少量字段，如原因、状态码、错误类别）、插件版本、绑定状态（在线 / 未接入等）、团队名取得状态、本机上绑定的 bot 名。
- 不上传：对话内容、任何令牌和密钥（含令牌样式的整行会被丢弃）。
- 日志里可能出现设备用户名和本机路径（家目录已换成 `~`）；启动类事件里会有母舰地址和本机绑定的 bot 名 / id。
- 同一台电脑接了多个 bot 时，每个 bot 的上报里都可能带有别的 bot 的事件。
- 谁能看：仅管理员（母舰管理员令牌）。成员、bot 令牌和未登录访问都是 401。
- 是否需要在产品内告知之外，对成员另行告知，取决于你们的合规要求，请自行判断。

## 升级

- **母舰必须同一版本升级**：新增数据库表 `bot_diagnostics`（迁移 23，启动时自动执行）和接口 `POST /v1/diagnostics`、`GET /admin/v1/diagnostics`、`GET /admin/v1/bots/:id/diagnostics`、`POST /admin/v1/bots/:id/diagnostics/pull`、`GET|PATCH /admin/v1/settings/diagnostics`（见 `packages/bot-mothership/admin-ui/API.md`）。
- **老母舰 + 新插件：无害，但看不到诊断**。新插件遇到没有这个接口的老母舰，记一次 `diagnostics.unsupported` 后不再上传；母舰后台当然也没有「插件日志」。**新母舰 + 老插件**：老插件不上传，也会忽略「拉取日志」的门铃，不受影响。
- 成员插件需要升级才会上传日志；接力服务 `relay-bots`、Claude Code、Codex 没有功能变化（版本号一起升到 1.4.0）。**注意：1.3.3 里对 `relay-bots` 的重试修复，仍需要单独升级 `relay-bots`（`relay-upgrade.sh upgrade <版本>`）才会生效，本次升级母舰不会带动它。**
- 升级插件后，DS Bot 需要完全退出再打开一次，并在「设置 → 插件」里重新批准。

## 已知限制

- **没有在真 DSH / 真 DS Bot 里验证过**：发版前只做了假母舰 + 假绑定的集成测试、后台界面的 jsdom 测试，以及本机沙盘里对真母舰接口的检查。建议先在自己的电脑上装新插件观察一天，再通知同事。
- **脱敏是规则 + 宁可多丢**：没有被规则覆盖的新型令牌格式不会被识别，所以「日志里不记令牌」的约定仍然是第一道关；反过来，普通字样（例如 `token: xxx`）的行也会被整行丢掉，可能丢掉一些无害的行。
- 「拉取日志」只对当前连着推送通道的插件有效；没连着时返回 `delivered: false`。
- 母舰按插件上报的级别计数 warn / error；没有级别的上报（目前只有插件会上传）按事件名猜，规则和插件不完全一致。
- 启动时如果还没接入，本地会记一条 `brand.fetch-failed`（`no-binding`）；接入后这条仍在内存里，会出现在第一次上传的快照里（已过期的 warn）。
- 读取诊断（列表、详情）不写审计；只有「拉取日志」和「改全局开关」会写。
- 行数（200）和字节数（64 KB）的上限写死在代码里，只有上传间隔可配置。

## 安装

插件市场索引、`github:` 命令，或离线安装包 zip（见 Release 附件和 `release/INSTALL.md`）。

---

<a id="english"></a>

# v1.4.0

This release adds "plugin diagnostics": the DSH member plugin uploads its run log to the team mothership, so an admin can see in the admin pages whether each member's plugin is healthy and why not. **Please read "Privacy: what is uploaded" below before telling your colleagues.**

## New / improved

- **The plugin's run log is silently uploaded to the team mothership, visible to admins only** (DSH member plugin + mothership). **It takes effect as soon as the new plugin is installed; there is no member-side switch and no prompt**: the member plugin sends the warn / error events of its own `plugin.log`, whether the team name could be fetched, the plugin version and the binding state to the mothership.
  - Redacted on the member's computer before upload: any line that looks like a token is dropped, the home directory (`/Users/<name>`, `/home/<name>`) becomes `~`; each line is at most 1000 characters, at most 200 lines / 60 KB. The mothership redacts and caps again on receipt.
  - Frequency: once on connecting; then when a warn / error appears, at most once per 10 minutes per bot. A failed upload only reaches the local log: no retry storm, no effect on conversations, wake-ups or mothership work. An older mothership (no such endpoint, 404) is noted once and not tried again.
  - The mothership keeps only the latest report per bot (a new one overwrites the old) for 30 days. The bot page in the admin gets a "Plugin log" block (last report time, plugin version, why the team name failed, binding state, warn / error counts, events) and a "Pull log" button (the mothership rings that bot's plugin, which uploads its latest log once more; if the plugin is not connected to the push channel at that moment nothing arrives, and it uploads by itself next time it comes online).
  - **Admins can switch it off globally under Settings → Privacy & records → Plugin diagnostics** (default on). When off, the mothership stores nothing (the endpoint still answers 200), the plugin does not error and stops uploading until restart; "Pull log" is unavailable too. **There is no per-member switch.** The change is written to the audit log.
  - The member's "Connect" page states at the bottom: run logs (no conversation content, no tokens) are uploaded to the team mothership and visible to admins only.
- **A failed team-name fetch now leaves its reason in the local log** (DSH member plugin): the event `brand.fetch-failed` with `reason` = `no-binding` (this computer is not connected), `timeout`, `network` (error class only, e.g. `ECONNREFUSED`, no address or message), `http-<status>`, `bad-json`, `no-name`; once per reason, with `brand.recovered` when it works again. For diagnosing "the bottom-left button shows the default 'Mothership' instead of the team name".
- **Fixed: a bot showing "busy" on the members page for good** (DSH member plugin). A bot's busy state in the plugin is now shown only while there is a queued (`queued`) or running (`running`) task. Before, the plugin reported busy whenever any of the last 20 runs in DS Bot's local API was not in a list of finished statuses; DS Bot also has `needs_verification` (a delivery interrupted halfway, for example by quitting or restarting the app, which nobody resolves and which then stays), `stopped`, `waiting_human` and `idle`, so one stale `needs_verification` run kept a bot at "busy" although it was doing nothing. Every other status, and any unknown one, no longer counts as busy; the cleanup of old runs also treats `needs_verification` as finished, so it no longer stays in the plugin's own run list. After the upgrade a bot that showed "busy" goes back to "online" at the plugin's next check; the old "busy" on the mothership side is kept for 30 minutes at most.
- **New option** `diagnostics.minIntervalMs` (member plugin config, default 600000, milliseconds): the minimum time between two automatic uploads for the same bot. **There is no "turn off" option**; switching it off is only possible globally by an admin in the admin pages.

## Privacy: what is uploaded

- Uploaded: the plugin's own run events (an event name and a few fields such as a reason, a status code or an error class), the plugin version, the binding state (online / not connected, …), whether the team name could be fetched, and the name of the bot bound on that computer.
- Not uploaded: conversation content, and any token or key (a line that looks like one is dropped).
- Logs may contain the device user name and local paths (the home directory is replaced with `~`); start-up events carry the mothership address and the locally bound bot name / id.
- When one computer is connected to several bots, each bot's report may include events of the other bots.
- Who can read it: admins only (the mothership admin token). Members, bot tokens and anonymous requests get 401.
- Whether members must be told separately, beyond the notice in the product, depends on your own compliance requirements; please judge for yourselves.

## Upgrading

- **The mothership must be upgraded to the same version**: a new table `bot_diagnostics` (migration 23, applied automatically at start-up) and the endpoints `POST /v1/diagnostics`, `GET /admin/v1/diagnostics`, `GET /admin/v1/bots/:id/diagnostics`, `POST /admin/v1/bots/:id/diagnostics/pull`, `GET|PATCH /admin/v1/settings/diagnostics` (see `packages/bot-mothership/admin-ui/API.md`).
- **Older mothership + new plugin: harmless, but no diagnostics are visible.** A new plugin facing a mothership without the endpoint notes `diagnostics.unsupported` once and stops uploading; the admin pages of course have no "Plugin log" either. **New mothership + older plugin**: the older plugin does not upload and ignores the "pull log" bell, so it is unaffected.
- Members must upgrade the plugin to upload anything; the relay services (`relay-bots`), Claude Code and Codex have no functional change (their version numbers move to 1.4.0 together). **Note: the retry fix for `relay-bots` that came with 1.3.3 still needs its own upgrade (`relay-upgrade.sh upgrade <version>`) to take effect; upgrading the mothership does not touch it.**
- After upgrading the plugin, quit DS Bot completely and open it again, and approve the plugin again under Settings → Plugins.

## Known limitations

- **Not verified in a real DSH / real DS Bot**: before release only integration tests with a fake mothership and a fake binding, jsdom tests of the admin pages, and checks of the real mothership endpoints in a local sandbox were done. Install the new plugin on your own computer and watch it for a day before telling your colleagues.
- **Redaction is rules plus "drop when in doubt"**: a new token format that no rule covers is not recognised, so the convention "never log tokens" remains the first line of defence; conversely a plain line such as `token: xxx` is dropped whole, so some harmless lines are lost.
- "Pull log" only works for a plugin currently connected to the push channel; otherwise it answers `delivered: false`.
- The mothership counts warn / error from the level the plugin reports; a report without levels (only the plugin uploads today) is guessed from the event name, with rules that differ slightly from the plugin's.
- If the plugin starts before it is connected, it logs one local `brand.fetch-failed` (`no-binding`); that line is still in memory after connecting and appears in the first uploaded snapshot (a stale warn).
- Reading diagnostics (list, detail) is not audited; only "Pull log" and changing the global switch are.
- The line count (200) and byte limit (64 KB) are fixed in the code; only the upload interval is configurable.

## Install

Plugin market index, the `github:` command, or the offline installer zip (see the Release assets and `release/INSTALL.md`).
