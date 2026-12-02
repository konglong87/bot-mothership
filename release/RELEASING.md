# 发版流程 / Release process

中文 · [English](#english)

**每个新版本都要同时做两样**：① GitHub Release；② 一份「离线安装包 zip」（两个插件的 `.tgz` + `install.sh` + `INSTALL.md` + `SHA256SUMS`）。两样都附在同一个 Release 里。（0.2.2 及更早的版本没有 zip，不补。）

## 步骤

1. **改版本号**：两个插件的 `packages/dsh-plugin-mothership*/package.json`（两个必须一样），`packages/dsh-plugin-mothership/src/version.ts`，README 里写着旧版本号的地方。
2. **测试和构建**（三个包都要）：
   ```bash
   for d in bot-mothership dsh-plugin-mothership dsh-plugin-mothership-admin; do (cd packages/$d && pnpm install --frozen-lockfile && pnpm typecheck && pnpm test); done
   (cd packages/bot-mothership && pnpm build)
   (cd packages/dsh-plugin-mothership && pnpm build && pnpm check:lib)   # lib/ 要提交
   ```
3. **扫一遍**：没有公司专用词、密钥、本机路径（`git grep -n "/Users/"`）；没有符号链接被提交（`git ls-tree -r HEAD | awk '$1=="120000"'` 应该是空的）。
4. **提交**，再 `node market/generate.mjs`（把这个版本固定到刚才的提交）、`node market/generate.mjs --check`，提交索引。
5. **构建安装包**：`node release/build-installer.mjs`，输出在 `release/dist/`：`mothership-plugins-<版本>.zip`、两个 `.tgz`、`SHA256SUMS`。构建脚本会自动检查每个 `.tgz` 和 zip：有 macOS 的 AppleDouble 条目（`._*`）或 xattr 就直接失败（预置地址时用纯 Node 改包，不经系统 tar，见 `release/tgz.mjs`）。**手工检查 `.tgz` 要用能看到 pax 头的工具（例如 Python 的 `tarfile`）**：macOS 的 `tar -t` 会把 AppleDouble 藏起来，看不出问题。**先在临时目录里试装一遍**（解压 → `./install.sh <profile> --admin`，用临时的 `DSH_HOME`）。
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

**Every new version ships two things together**: (1) a GitHub Release; (2) an offline installer zip (the two plugin `.tgz` files + `install.sh` + `INSTALL.md` + `SHA256SUMS`). Both are attached to the same Release. (Versions up to 0.2.2 have no zip and will not get one.)

1. **Bump versions**: both plugins' `package.json` (they must match), `packages/dsh-plugin-mothership/src/version.ts`, and the READMEs that name the old version.
2. **Test and build** all three packages (typecheck, test; `pnpm build`; for the member plugin also `pnpm check:lib`, `lib/` is committed).
3. **Scan**: no company-specific words, secrets or local paths (`git grep -n "/Users/"`); no committed symlinks (`git ls-tree -r HEAD | awk '$1=="120000"'` must be empty).
4. **Commit**, then `node market/generate.mjs` (pins this version to that commit) and `--check`; commit the index.
5. **Build the installer**: `node release/build-installer.mjs` → `release/dist/` (`mothership-plugins-<version>.zip`, the two `.tgz`, `SHA256SUMS`). The script checks every `.tgz` and the zip and fails on macOS AppleDouble (`._*`) entries or xattr headers (presetting an address edits the package in pure Node, not with the system tar — see `release/tgz.mjs`). **When checking a `.tgz` by hand, use a tool that shows pax headers (for example Python's `tarfile`)**: macOS `tar -t` hides AppleDouble entries. **Try it in a throw-away `DSH_HOME` first** (unzip → `./install.sh <profile> --admin`).
6. **Push, tag, Release**: `git push origin main && git tag v<version> && git push origin v<version>`, then `gh release create` with the zip, both `.tgz` and `SHA256SUMS`, `--prerelease`. The notes state what is new, what upgrading requires (e.g. "stop DSH, run `mothership-plugin setup --bot <local bot>` once"), and the install options (index, `github:` command, **offline installer zip**).
7. **Verify online**: the live index equals the local one; install from the pinned commit, from the tag, from the Release `.tgz`, and **from the zip's `install.sh`** (throw-away `DSH_HOME`).
8. npm is a separate channel, to be done once there is an account.

Only push `main` and tags, never force; published tags and Releases are not rewritten. Never commit `node_modules` (symlinks included) or `release/dist/`.
