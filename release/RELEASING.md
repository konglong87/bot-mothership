# 发版流程 / Release process

中文 · [English](#english)

**每个新版本都要同时做两样**：① GitHub Release；② 一份「离线安装包 zip」（两个插件的 `.tgz` + `install.sh` + `INSTALL.md` + `SHA256SUMS`）。两样都附在同一个 Release 里。（从 0.7.0 起，Release 里还附 `relay-bots-<版本>.tgz`（接力链路的服务 bot，含 systemd 单元和 `relay-upgrade.sh`，**不进 zip**；装到服务器见 `packages/relay-bots/README.md`「在服务器上运行」）。）（从 0.5.0 起，Release 里还附 `claude-code-mothership-<版本>.tgz` 和 `codex-mothership-<版本>.tgz`：它们不是 DSH 插件，**不进 zip**，由 `build-installer.mjs` 一起打好；Claude Code 插件本身走 GitHub marketplace 安装。）（0.2.2 及更早的版本没有 zip，不补。）

## 步骤

1. **改版本号**：五个包加 `relay-bots` 的 `package.json`（必须一样）、`packages/claude-code-mothership/.claude-plugin/plugin.json`、根目录 `.claude-plugin/marketplace.json`、两个客户端的 `src/version.ts`（改完要 `pnpm bundle` 重新打单文件）、`packages/dsh-plugin-mothership/src/version.ts`，README 里写着旧版本号的地方。
2. **测试和构建**（五个包都要；claude-code-mothership 和 codex-mothership 的 `pnpm install` 会提示忽略 esbuild 的构建脚本，用 `--ignore-scripts` 即可，esbuild 照样能用）：
   ```bash
   for d in bot-mothership dsh-plugin-mothership dsh-plugin-mothership-admin claude-code-mothership codex-mothership relay-bots; do (cd packages/$d && pnpm install --frozen-lockfile --ignore-scripts && pnpm typecheck && pnpm test); done
   (cd packages/claude-code-mothership && pnpm bundle) && (cd packages/codex-mothership && pnpm bundle) && git diff --exit-code -- packages/*/dist   # dist/ 里的单文件要提交，必须和源码一致
   claude plugin validate packages/claude-code-mothership && claude plugin validate .   # Claude Code 插件和根目录的 marketplace
   (cd packages/bot-mothership && pnpm build)
   (cd packages/dsh-plugin-mothership && pnpm build && pnpm check:lib)   # lib/ 要提交
   ```
3. **扫一遍**：**敏感词检查**（硬规矩：开源仓库里绝对不能出现公司信息）——`node scripts/deny-words-check.mjs --range origin/main..HEAD`（新增的行和提交说明）和 `node scripts/deny-words-check.mjs`（当前 HEAD 的全部文件）都要通过；词表在本机 `~/.config/bot-mothership/deny-words.txt`（每行一个词，**只留在本机，不进仓库、不进安装包、不贴进聊天或笔记**），缺失时检查会失败；输出只有「文件:行号 第 N 个词」，不会带词的原文。`node release/build-installer.mjs` 开头也会跑一遍，并且检查包里没有任何叫 `deny-words*` 的文件。另外没有密钥、本机路径（`git grep -n "/Users/"`）；没有符号链接被提交（`git ls-tree -r HEAD | awk '$1=="120000"'` 应该是空的）。
4. **提交**，再 `node market/generate.mjs`（把这个版本固定到刚才的提交）、`node market/generate.mjs --check`，提交索引。
5. **构建安装包**：`node release/build-installer.mjs`，输出在 `release/dist/`：`mothership-plugins-<版本>.zip`、两个 `.tgz`、`SHA256SUMS`。构建脚本会自动检查每个 `.tgz` 和 zip：有 macOS 的 AppleDouble 条目（`._*`）或 xattr 就直接失败（预置地址时用纯 Node 改包，不经系统 tar，见 `release/tgz.mjs`）。**手工检查 `.tgz` 要用能看到 pax 头的工具（例如 Python 的 `tarfile`）**：macOS 的 `tar -t` 会把 AppleDouble 藏起来，看不出问题。**先在临时目录里试装一遍**（解压 → `./install.sh <profile> --admin`，用临时的 `DSH_HOME`）。
6. **推送前**：**敏感词检查要过**（推送钩子 `scripts/git-hooks/pre-push` 会自动跑，命中就拒绝推送；启用：`sh scripts/install-hooks.sh`，会改仓库的 `core.hooksPath`，所有工作树共用）；`git log <发布分支> -- docs/acceptance` 要是空的；GitHub 推送保护会拦住像密钥的字符串（测试里的假令牌也算），遇到就把例子改成运行时拼接并重写还没推送的提交，**不要点放行链接**。**先推 main，确认远端 main 就是本地 HEAD，再打 tag、发 Release**（`gh release create --verify-tag`）：
6. **推送、打 tag、发 Release**：
   ```bash
   git push origin main && git tag v<版本> && git push origin v<版本>
   gh release create v<版本> release/dist/mothership-plugins-<版本>.zip release/dist/dsh-plugin-mothership-<版本>.tgz release/dist/dsh-plugin-mothership-admin-<版本>.tgz release/dist/SHA256SUMS \
     --title "v<版本> (pilot)" --notes-file <说明文件> --prerelease
   ```
   说明里要写：新功能、升级要不要做什么（例如「先停 DSH，再运行一次 `mothership-plugin setup --bot <本机 bot>`」）、安装方式（索引、`github:` 命令、**离线安装包 zip**）。
7. **核对线上**：线上索引和本地一致；按索引固定的提交、按 tag、按 Release 的 `.tgz`、**按 zip 里的 `install.sh`** 各装一遍（临时 `DSH_HOME`）。
8. npm 是另一条独立渠道，等有账号再做，不影响以上步骤。

## 注意

- 只推 `main` 和 tag，不 force；已发布的 tag 和 Release 不改。
- 不要提交 `node_modules`（包括符号链接）和 `release/dist/`。

<a id="english"></a>

## English

**Every new version ships two things together**: (1) a GitHub Release; (2) an offline installer zip (the two plugin `.tgz` files + `install.sh` + `INSTALL.md` + `SHA256SUMS`). Both are attached to the same Release. (Versions up to 0.2.2 have no zip and will not get one.) From 0.5.0 the Release also carries `claude-code-mothership-<version>.tgz` and `codex-mothership-<version>.tgz`: they are not DSH plugins and are **not in the zip**; `build-installer.mjs` packs them next to it. The Claude Code plugin itself installs through the GitHub marketplace.

1. **Bump versions**: the `package.json` of all five packages (they must match), `packages/claude-code-mothership/.claude-plugin/plugin.json`, the root `.claude-plugin/marketplace.json`, the two clients' `src/version.ts` (then `pnpm bundle` again), `packages/dsh-plugin-mothership/src/version.ts`, and the READMEs that name the old version.
2. **Test and build** all five packages (`pnpm install --frozen-lockfile --ignore-scripts` for the two clients, then typecheck, test; `pnpm build`; for the member plugin also `pnpm check:lib`, `lib/` is committed). Rebuild the two clients' bundles (`pnpm bundle`) and check `git diff --exit-code -- packages/*/dist` (the bundled files are committed and must match the source); run `claude plugin validate packages/claude-code-mothership` and `claude plugin validate .`.
3. **Scan**: **deny-words check** (hard rule: no company information in this open-source repository) — `node scripts/deny-words-check.mjs --range origin/main..HEAD` (added lines and commit messages) and `node scripts/deny-words-check.mjs` (every file at HEAD) must pass; the word list lives only on this machine at `~/.config/bot-mothership/deny-words.txt` (one word per line, **never committed, packaged, pasted into chat or notes**), a missing list fails the check; the output is only `file:line word #N`, never the word itself. `node release/build-installer.mjs` runs it first and also checks that no package contains a file named `deny-words*`. No secrets or local paths (`git grep -n "/Users/"`); no committed symlinks (`git ls-tree -r HEAD | awk '$1=="120000"'` must be empty).
4. **Commit**, then `node market/generate.mjs` (pins this version to that commit) and `--check`; commit the index.
5. **Build the installer**: `node release/build-installer.mjs` → `release/dist/` (`mothership-plugins-<version>.zip`, the two `.tgz`, `SHA256SUMS`). The script checks every `.tgz` and the zip and fails on macOS AppleDouble (`._*`) entries or xattr headers (presetting an address edits the package in pure Node, not with the system tar — see `release/tgz.mjs`). **When checking a `.tgz` by hand, use a tool that shows pax headers (for example Python's `tarfile`)**: macOS `tar -t` hides AppleDouble entries. **Try it in a throw-away `DSH_HOME` first** (unzip → `./install.sh <profile> --admin`).
6. **Before pushing**: **the deny-words check must pass** (the pre-push hook `scripts/git-hooks/pre-push` runs it and refuses the push on a hit; enable with `sh scripts/install-hooks.sh`, which changes the repository's `core.hooksPath`, shared by all work trees); `git log <release branch> -- docs/acceptance` must be empty. GitHub push protection blocks secret-looking strings (fake tokens in tests included): build such examples at run time and rewrite the unpushed commits, **never use the bypass link**. Push main first, check the remote main equals the local HEAD, only then tag and release (`gh release create --verify-tag`).
6. **Push, tag, Release**: `git push origin main && git tag v<version> && git push origin v<version>`, then `gh release create` with the zip, both `.tgz` and `SHA256SUMS`, `--prerelease`. The notes state what is new, what upgrading requires (e.g. "stop DSH, run `mothership-plugin setup --bot <local bot>` once"), and the install options (index, `github:` command, **offline installer zip**).
7. **Verify online**: the live index equals the local one; install from the pinned commit, from the tag, from the Release `.tgz`, and **from the zip's `install.sh`** (throw-away `DSH_HOME`).
8. npm is a separate channel, to be done once there is an account.

Only push `main` and tags, never force; published tags and Releases are not rewritten. Never commit `node_modules` (symlinks included) or `release/dist/`.
