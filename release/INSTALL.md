# bot-mothership DSH 插件：离线安装包 / Offline installer

中文 · [English](#english)

这个文件夹里有：两个插件的安装包（`.tgz`）、`install.sh`、`SHA256SUMS`。不用连 GitHub。

## 前提

- 已经装好 DSH（`@deepseek-ai/dsh`，验证过 0.2.1-rc.3）和 ds-bot（0.4.3）。
- macOS 或 Linux（Windows 没有现成脚本，见最后）。

## 安装

```bash
./install.sh <你的 profile 名>             # 成员：装 dsh-plugin-mothership
./install.sh <你的 profile 名> --admin     # 管理员：再装 dsh-plugin-mothership-admin
```

脚本做三件事：校验文件、把安装包放到 `~/.dsh/plugin-packages/`（解压目录以后删了也不影响）、对每个包执行 `dsh plugin --profile <profile> add file:<路径>`。它不改别的东西。

## 装好以后

插件默认是关闭的，要配置并登录：成员看 `dsh-plugin-mothership` 的 README（在 [GitHub 仓库](https://github.com/konglong87/bot-mothership) 的 `packages/dsh-plugin-mothership/`），管理员再看 `dsh-plugin-mothership-admin` 的 README。

## 升级

拿到新版本的安装包，再运行一次 `./install.sh`。已经登录过的 bot 升级后，先停 DSH，再运行一次 `mothership-plugin setup --bot <本机 bot>`（Release 说明里会写这个版本要不要做）。

## 不用脚本（含 Windows）

手动运行两条命令（路径换成你的）：

```bash
dsh plugin --profile <profile> add file:/绝对路径/dsh-plugin-mothership-<版本>.tgz
dsh plugin --profile <profile> add file:/绝对路径/dsh-plugin-mothership-admin-<版本>.tgz   # 管理员
```

<a id="english"></a>

## English

This folder contains the two plugin packages (`.tgz`), `install.sh` and `SHA256SUMS`. No GitHub access is needed.

**Prerequisites**: DSH (`@deepseek-ai/dsh`, verified with 0.2.1-rc.3) and ds-bot (0.4.3) installed; macOS or Linux (Windows: use the manual commands below).

```bash
./install.sh <your profile>             # members: installs dsh-plugin-mothership
./install.sh <your profile> --admin     # administrators: also installs dsh-plugin-mothership-admin
```

The script verifies the files, copies the packages to `~/.dsh/plugin-packages/` (so deleting this folder later is harmless) and runs `dsh plugin --profile <profile> add file:<path>` for each. It changes nothing else.

**After installing**: the plugins are disabled by default; configure and log in following the README of `dsh-plugin-mothership` (in the [GitHub repository](https://github.com/konglong87/bot-mothership) under `packages/dsh-plugin-mothership/`), and for administrators the README of `dsh-plugin-mothership-admin`.

**Upgrading**: get the new installer and run `./install.sh` again. For bots that are already logged in, stop DSH and run `mothership-plugin setup --bot <local bot>` once (the release notes say whether a version needs it).

**Manual install (also Windows)**: `dsh plugin --profile <profile> add file:/absolute/path/dsh-plugin-mothership-<version>.tgz` (and the `-admin-` package for administrators).
