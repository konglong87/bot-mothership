# 插件市场索引 / Plugin market index

中文 · [English](#english)

`index.json` 是 DSH 插件市场的索引（format 1），登记了两个插件：`dsh-plugin-mothership`、`dsh-plugin-mothership-admin`（母体服务不是 DSH 插件，不在里面）。每个版本固定到一个提交，并带子目录路径，DSH 用 `git+https://…#<提交>&path:/packages/<包>` 安装。

## 用户怎么装

在 DSH 的「发现」页的设置里添加这个索引地址：

```
https://raw.githubusercontent.com/konglong87/bot-mothership/main/market/index.json
```

然后在「发现」里选插件安装。也可以不用市场，直接用命令行：

```bash
dsh plugin --profile web add 'github:konglong87/bot-mothership#path:/packages/dsh-plugin-mothership'
dsh plugin --profile web add 'github:konglong87/bot-mothership#path:/packages/dsh-plugin-mothership-admin'
```

（地址在这个仓库推到 GitHub 之后才生效。）装好后看各插件 README 里的配置和登录步骤。

## 维护者怎么发版

1. 改 `packages/<插件>/package.json` 的版本号；`dsh-plugin-mothership` 要 `pnpm build` 并**提交 `lib/`**（从 Git 安装拿不到构建产物，`pnpm check:lib` 检查提交的 `lib/` 和源码一致）。
2. 提交。
3. `node market/generate.mjs`：把当前版本固定到刚才的提交，写入 `market/index.json`；已经列出的版本不会被改写（要改就提高版本号）。它会用 DSH 自带的校验器检查格式。
4. 提交索引，打 tag（`git tag v0.1.1`），推送。
5. `node market/generate.mjs --check`：随时检查索引合法、每个固定的提交里确实有对应的包（含 `lib/`）。

npm 是另一条独立的渠道：两个插件已去掉 `private`，用 `npm publish`（`publishConfig.access` 已是 public）发布，成员就能按名字在 DSH 的 Plugins → Add plugin 里装。每次发版：改版本号 → 提交 → `node market/generate.mjs` → 提交索引 → 打 tag → `npm publish`（两个插件各一次）。npm 版本不能覆盖，发错只能发新版本。

<a id="english"></a>

## English

`index.json` is a DSH plugin market index (format 1) listing the two plugins `dsh-plugin-mothership` and `dsh-plugin-mothership-admin` (the mothership service is not a DSH plugin, so it is not listed). Each version is pinned to a commit with a sub-directory path; DSH installs it as `git+https://…#<commit>&path:/packages/<package>`.

**For users**: add this index URL in DSH's Discover page settings, then install from Discover:

```
https://raw.githubusercontent.com/konglong87/bot-mothership/main/market/index.json
```

Or skip the market and use the command line:

```bash
dsh plugin --profile web add 'github:konglong87/bot-mothership#path:/packages/dsh-plugin-mothership'
dsh plugin --profile web add 'github:konglong87/bot-mothership#path:/packages/dsh-plugin-mothership-admin'
```

(These addresses work once this repository is pushed to GitHub.) After installing, see each plugin's README for configuration and login.

**For maintainers — releasing**:

1. Bump the version in `packages/<plugin>/package.json`; for `dsh-plugin-mothership` run `pnpm build` and **commit `lib/`** (a Git install gets no build output; `pnpm check:lib` verifies the committed `lib/` matches the source).
2. Commit.
3. `node market/generate.mjs` pins the current version to that commit in `market/index.json`; versions already listed are never rewritten (bump the version instead). It validates the format with DSH's own validator.
4. Commit the index, tag (`git tag v0.1.1`), push.
5. `node market/generate.mjs --check` verifies at any time that the index is valid and every pinned commit really contains the package (including `lib/`).

npm is a separate channel: both plugins have no `private` flag any more and are published with `npm publish` (`publishConfig.access` is public), so members can install by name from DSH's Plugins → Add plugin. Each release: bump version → commit → `node market/generate.mjs` → commit the index → tag → `npm publish` (once per plugin). npm versions cannot be overwritten; a bad release can only be followed by a new version.
