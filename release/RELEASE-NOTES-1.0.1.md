# v1.0.1

中文 · [English](#english)

## 改进

- **测试规格给人看中文清单，不再贴 JSON**：测试规格（`doc` 产物，内容是 `kind: "test-spec"` 的 JSON）的存储不变，测试 bot 读规格的方式也不变。母舰在把它还给 bot 的地方（`artifact_get`、服务读取接口、命令行 `artifact get`）在原来的 `content` 旁边多给一个 `readable`（Markdown）：
  - 第一行 `要验证：…`；
  - 每步一行：`第 N 步｜接口 或 页面｜做什么｜期望`（接口写方法和路径，页面写打开或点击哪里；期望写状态码、必须出现或不能出现的文字）；
  - 不认识的字段列在 `其他：` 下，最后一行是 `确认人：…`（没确认写「还没确认」）。
  - 字段缺失不报错；JSON 解析失败时保留原文，不抛错。
- bot 被告知：给人看时展示 `readable`，只有人明确要看原文 / JSON 时才贴原来的 JSON。这句话写在 `artifact_get` 的说明、母舰下发的 MCP 说明、Claude Code 和 Codex 的 `mothership` 技能，以及 DS Bot 插件挂在能力上的说明里（只增不改）。
- 管理后台「共享空间」看内容：测试规格默认显示可读清单，原始 JSON 折叠在「原始 JSON」下面。

## 升级

- 没有数据库迁移，接口只增不改（多了一个可选的 `readable` 字段），老插件照常工作；升级母舰即可生效。
- DS Bot 插件的能力说明文字有更新：升级插件后重新运行一次 `mothership-plugin setup --bot <本机 bot>`（先停 DSH）才会更新已有的说明。Claude Code 和 Codex 的技能随插件更新。
- 本版本回退到 1.0.0 不需要恢复数据库。

## 安装

插件市场索引、`github:` 命令，或离线安装包 zip（见 Release 附件和 `release/INSTALL.md`）。

---

<a id="english"></a>

# v1.0.1

## Improvements

- **Test specs are shown to people as a readable checklist, not raw JSON**: storage of test specs (a `doc` artifact whose JSON content has `kind: "test-spec"`) is unchanged, and the test bot reads them exactly as before. Wherever the mothership returns one to a bot (`artifact_get`, the service read endpoint, the CLI `artifact get`) it now adds a `readable` field (Markdown) next to the original `content`:
  - first line `要验证：…` (what is to be verified);
  - one line per step: `第 N 步｜接口 or 页面｜what to do｜what is expected` (for an API step the method and path, for a page step where to open or click; the expectation lists status code and text that must or must not appear);
  - unknown fields are listed under `其他：`, and the last line is `确认人：…` (`还没确认` when not yet confirmed).
  - Missing fields do not raise errors; if the JSON cannot be parsed the original text is kept and nothing throws.
- Bots are told: show `readable` to people, and paste the original JSON only when the person asks for the original / JSON. The sentence is in the `artifact_get` description, the MCP instructions the mothership sends, the `mothership` skill of Claude Code and Codex, and the capability description the DS Bot plugin attaches (additive wording only).
- Admin "Shared space" content view: a test spec shows the readable checklist by default, with the original JSON collapsed under "原始 JSON".

## Upgrading

- No database migration; the API only grows (one optional `readable` field), so older plugins keep working. Upgrading the mothership is enough for the new field.
- The DS Bot plugin's capability description text changed: after upgrading the plugin, run `mothership-plugin setup --bot <local bot>` once (with DSH stopped) to update the existing description. The Claude Code and Codex skills update with the plugin.
- Going back to 1.0.0 does not require restoring the database.

## Installing

Plugin market index, the `github:` command, or the offline installer zip (Release assets and `release/INSTALL.md`).
