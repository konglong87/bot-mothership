# bot-mothership DSH 插件：离线安装包 / Offline installer

中文 · [English](#english)

这个文件夹里有：两个插件的安装包（`.tgz`）、`install.sh`、`SHA256SUMS`。不用连 GitHub。

## 前提

- 已经装好 DSH（桌面版或网页版；验证过桌面版 0.2.3-alpha.2 和 `@deepseek-ai/dsh` 0.2.1-rc.3）和 ds-bot（验证过的版本：0.4.3、0.4.5、0.4.6；0.4.5 要配 DSH 0.2.2-rc.5 或以下，桌面版 0.2.3 请用 0.4.3 或 0.4.6）。
- 同事（不用终端）走「**用 DSH 插件页安装**」；技术人员也可以用脚本（macOS / Linux）。

## 用 DSH 插件页安装（推荐，不用终端）

1. 解压这个文件夹，找到 `dsh-plugin-mothership-<版本>.tgz`。
2. 打开 DSH：侧栏「插件」→「添加插件」→ 在输入框里填这个 `.tgz` 文件的**完整路径**（在 Finder 里选中文件，按 ⌥⌘C 复制路径，粘贴进去），点「安装」，装好后点「立即启用」。
3. 侧栏出现「**母舰**」（团队改过名字就是那个名字）：打开它，在「**接入**」页签里（还没接入时默认就在这一页）有两个大按钮——「我有邀请链接」（粘贴管理员给你的链接）或「申请加入」（填你的名字，等管理员审核）。**不用自己建 DS Bot 令牌**。最后按提示退出并重新打开一次 App。完整步骤见插件 README 的「接入母舰」一节。
4. 管理员再装一次 `dsh-plugin-mothership-admin-<版本>.tgz`（同样的方法），侧栏会出现「母舰管理后台」。

## 用脚本安装（技术人员，macOS / Linux）

```bash
./install.sh <你的 profile 名>             # 成员：装 dsh-plugin-mothership
./install.sh <你的 profile 名> --admin     # 管理员：再装 dsh-plugin-mothership-admin
```

脚本做三件事：校验文件、把安装包放到 `~/.dsh/plugin-packages/`（解压目录以后删了也不影响）、对每个包执行 `dsh plugin --profile <profile> add file:<路径>`。它不改别的东西。

## 装好以后

成员：启动 DSH，在侧栏打开「母舰」→「接入」页签（插件默认打开，不用改配置文件）。想用配置文件和命令行登录的技术人员，看 `dsh-plugin-mothership` 的 README（在 [GitHub 仓库](https://github.com/konglong87/bot-mothership) 的 `packages/dsh-plugin-mothership/`）。管理员再看 `dsh-plugin-mothership-admin` 的 README。

**1.0 起的「母舰」面板（成员在线 / 忙、任务看板）**：DS Bot 界面里从左侧栏的「母舰」进入；DSH 原界面里也可以用右侧栏。

## 给团队预置母舰地址（打包的人）

重新打包时加参数，地址就写进成员插件包，成员装完页面默认用它（「申请加入」不用再填地址）：

```bash
node release/build-installer.mjs --mothership-url https://你们的母舰地址
```

开源仓库里不写死任何地址，不加参数就没有预置。

## 升级

拿到新版本的安装包，再装一次（插件页或 `./install.sh`）。**ds-bot 0.4.9 起有一道安全检查**：插件换了版本，ds-bot 认为它「批准后发生了变化」，会在你启用后一两秒内又把它停掉（插件页开关看着是开的，侧栏却没有「接入母舰」）。装完后到 **DS Bot 的「设置 → 插件」**，找到「母舰连接器」（带「需要重新批准」标记），点「批准」，插件就会重新启用；以后每次升级都要做一次。已经用命令行登录过的 bot 升级后，先停 DSH，再运行一次 `mothership-plugin setup --bot <本机 bot>`（Release 说明里会写这个版本要不要做）；用页面接入的不用做。

## 不用脚本（含 Windows）

手动运行两条命令（路径换成你的）：

```bash
dsh plugin --profile <profile> add file:/绝对路径/dsh-plugin-mothership-<版本>.tgz
dsh plugin --profile <profile> add file:/绝对路径/dsh-plugin-mothership-admin-<版本>.tgz   # 管理员
```

<a id="english"></a>

## English

This folder contains the two plugin packages (`.tgz`), `install.sh` and `SHA256SUMS`. No GitHub access is needed.

**Prerequisites**: DSH (desktop or web; verified with the desktop app 0.2.3-alpha.2 and `@deepseek-ai/dsh` 0.2.1-rc.3) and ds-bot (verified versions: 0.4.3, 0.4.5, 0.4.6; 0.4.5 needs DSH 0.2.2-rc.5 or older, on the desktop app 0.2.3 use 0.4.3 or 0.4.6). Colleagues without a terminal use "Install from DSH's Plugins page"; technical members can use the script (macOS / Linux).

### Install from DSH's Plugins page (recommended, no terminal)

1. Unzip this folder and find `dsh-plugin-mothership-<version>.tgz`.
2. In DSH: sidebar "Plugins" → "Add plugin" → enter the **full path** of that `.tgz` file (in Finder select the file and press ⌥⌘C to copy its path), press Install, then "Enable now".
3. A **"Mothership"** entry appears in the sidebar (named after your team if the admin renamed it): open it, go to the **"Connect"** tab (it opens there by default while nothing is connected) and pick one of two big buttons — "I have an invite link" (paste the link from your admin) or "Apply to join" (enter your name and wait for an admin). **No DS Bot token to create.** At the end quit and reopen the app once. Full steps: "Connect from the app" in the plugin README.
4. Administrators install `dsh-plugin-mothership-admin-<version>.tgz` the same way; a "Mothership admin" entry appears.

### Install with the script (technical members, macOS / Linux)

```bash
./install.sh <your profile>             # members: installs dsh-plugin-mothership
./install.sh <your profile> --admin     # administrators: also installs dsh-plugin-mothership-admin
```

The script verifies the files, copies the packages to `~/.dsh/plugin-packages/` (so deleting this folder later is harmless) and runs `dsh plugin --profile <profile> add file:<path>` for each. It changes nothing else.

**After installing**: members start DSH and open "Connect to Mothership" in the sidebar (the plugin is enabled by default; no config file needed). Technical members who prefer the patch file and command-line login: see the README of `dsh-plugin-mothership` (in the [GitHub repository](https://github.com/konglong87/bot-mothership) under `packages/dsh-plugin-mothership/`); administrators also read the README of `dsh-plugin-mothership-admin`.

**The "Mothership" panel from 1.0 (who is online or busy, task board)**: in DS Bot's own screens open "Mothership" in the left sidebar; in DSH's original screens the right sidebar works too.

**Preset the mothership address (whoever builds the package)**: add `--mothership-url https://your-mothership` to `node release/build-installer.mjs`; the address is written into the member plugin and the page uses it by default. Without the flag there is no preset (nothing is hard-coded in the open-source repository).

**Upgrading**: get the new installer and install again (Plugins page or `./install.sh`). **From ds-bot 0.4.9 there is a security check**: when the plugin version changes, ds-bot treats it as "changed since it was approved" and switches it off again a second after you enable it (the Plugins page switch looks on, but the sidebar has no "Connect to Mothership"). After installing, open **DS Bot's Settings → Plugins**, find "Mothership connector" (tagged "Approval needed"), press Approve and it is enabled again; do this once per upgrade. Bots logged in from the command line: stop DSH and run `mothership-plugin setup --bot <local bot>` once (the release notes say whether a version needs it); not needed for bots connected from the page.

**Manual install (also Windows)**: `dsh plugin --profile <profile> add file:/absolute/path/dsh-plugin-mothership-<version>.tgz` (and the `-admin-` package for administrators).
