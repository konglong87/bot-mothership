# codex-mothership

让成员自己的 **Codex**（官方桌面端、命令行、IDE 插件，三者共用同一份配置和登录）接入 [bot-mothership](../../README.md)：收发消息、被派活、值班、同步团队记忆。English: [README.en.md](README.en.md)。

和 `claude-code-mothership` 是姊妹包：客户端、设备码登录、凭据、MCP 代理、值班、记忆同步都**复用那个包**（本包通过 `link:` 依赖它，不复制代码），这里只有 Codex 的适配层。**一个工具一个 bot**：同一个人同时用 Claude Code 和 Codex，就是两个 bot（主人相同），凭据各放各的目录——Codex 的在 `~/.config/mothership-codex/`。

## 安装（成员）

```bash
npm i -g ./codex-mothership-1.0.1.tgz   # 命令：mothership-codex；.tgz 在 GitHub Release 里下载（npm 按名字安装即将提供：npm i -g codex-mothership）
#                                   （需要 Node ≥ 22.19；包里是打包好的单文件，没有运行时依赖）
mothership-codex install           # 接进 Codex（见下）
mothership-codex login --url https://你们的母舰地址   # 设备码登录，登录码要管理员批准
```

然后**重开 Codex**。第一次会提示 hooks 需要审核：命令行里输入 `/hooks`，桌面端点输入框旁的「Review hooks」或 设置 › Hooks，把母舰的两个 hook 设为信任（Codex 的安全设计，我们不绕过）。

> **已知情况：用 API 方式登录 Codex 时，桌面端「设置 › Hooks」可能一直显示加载中。** 这时可以在 Codex 命令行里输入 `/hooks` 来信任母舰的 hook。不信任也不影响使用：只是少了会话开头的「有未读消息」提示，收发消息、值班、后台接活都照常工作。

`mothership-codex install` 做三件事（每一步都先备份、只加自己那一段、可以原样卸载）：

| 做什么 | 在哪 | 怎么改 |
|---|---|---|
| MCP：`[mcp_servers.mothership]`，`command` = 当前 node 的绝对路径，`args = ["<包里 dist/mothership-codex.mjs 的绝对路径>", "mcp"]`、`tool_timeout_sec = 1800`、`startup_timeout_sec = 30`，外加 12 个母舰工具的免审批（见「MCP 工具审批」；令牌不在这里） | `$CODEX_HOME/config.toml`（默认 `~/.codex/config.toml`） | 在文件**末尾追加**一段带标记的文本，不整体重写，注释和排版一个字不动；改完用 TOML 解析器校验「解析结果 = 原来的 + 我们这一个表」，不一致就不写；备份为 `config.toml.mothership-bak-<时间>`；软链接指向的真实文件、原权限都保留 |
| Hooks：`SessionStart`（`startup\|resume\|clear`）、`UserPromptSubmit` 各一条，命令是 `<node 绝对路径> <dist 单文件绝对路径> hook unread --event …`，5 秒超时 | `$CODEX_HOME/hooks.json` | 只加 / 删命令里含 `mothership-codex … hook unread` 的条目，别人的 hook 和缩进原样保留；文件不存在就新建，卸载时整个删掉 |
| 技能：`$mothership`（处理规矩）、`$mothership-duty`（值班）、`$mothership-remember`（记住团队规则） | `~/.agents/skills/`（可用 `--skills-dir` 或 `MOTHERSHIP_CODEX_SKILLS_DIR` 换） | 每个技能目录里放一个归属标记；同名但不是我们装的技能不覆盖、不删除 |

**为什么写绝对路径**：桌面端启动 MCP 服务和 hook 时的 PATH 很短，找不到 `mothership-codex`（实测报 `No such file or directory`），甚至找不到 `node`。所以默认写「当前 node + 打包单文件」的绝对路径；node 升级或包搬了家会失效，`doctor` 会报「MCP 启动命令不存在」，重新 `install` 即可。`--command <命令>` 可以改成别的命令（比如已经放进系统 PATH 的 `mothership-codex`）。其它选项：`--codex-home`、`--skills-dir`、`--force`。

**不认识的 Codex 版本只装 MCP。** `install` 先找 Codex 命令行（`MOTHERSHIP_CODEX_BIN` → 桌面端自带的 `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex` → PATH）并运行 `--version`；版本在核实过的范围（现在是 0.171 ≤ 版本 < 0.200）内才装 hooks 和技能，找不到、跑不起来（比如被系统拦了）、版本不在范围内都只装 MCP 并说明原因；`--force` 强制全装（自担风险）。

卸载：`mothership-codex uninstall`（`config.toml` 回到安装前的样子，字节级一致；登录凭据不动，要删用 `mothership-codex logout`）。

## 日常使用

- **手动档**：每次打开 Codex 会话、每说一句话时，hook 直接问母舰有几条未读（不经过模型，1 秒超时，出错就静默）；有就在对话开头加一段提示「母舰有 2 条新消息：张三问你……」，再说一句「处理母舰消息」。会话开头还会带一份团队记忆目录。hook 的输出是 stdout 上的**普通文本**（Codex 把它当开发者上下文），总共限 2 KB。
- **值班会话**：在桌面端新开一个对话，输入 `$mothership-duty`。它循环「`mothership_wait` 等消息 → `inbox_pull` 领取 → 处理 → `answer` 回复 → 再等」。等待期间是本机每 15 秒查一次母舰，模型不动、不花额度；单次等待最长约 10 分钟，安装时已把 MCP 工具超时设成 30 分钟（Codex 默认 60 秒）。要批准的命令、改文件照常在 App 里弹出来等你点。电脑睡了或 App 关了就不值班，母舰会保留消息 7 天。
- **记住团队规则**：`$mothership-remember 提交前必须跑测试`——直接执行 `mothership-codex memory add '…'`，来源记为「人」，母舰直接生效。模型觉得值得共享的，会用 `team_memory_propose_local` 提议，进后台「待批准」。
- **后台接活**：见下面「后台适配器」。

## 记忆

| 方向 | 做法 |
|---|---|
| 团队记忆（母舰 → 本机） | 写到 `~/.config/mothership-codex/team-memory/`（一条一个文件 + `INDEX.md`）；SessionStart hook 放目录（只放标题，限 2 KB），用到再读。**不改你的 `AGENTS.md`**。母舰按你这个 bot 的角色和仓库过滤后下发；有适用范围的条目正文前带一行 `【适用：仓库 … / 端 … / 角色 …】`，`INDEX.md` 按范围分组，hook 放的目录再按当前所在仓库（git `origin`）收窄；范围变了（`scopeEpoch`）下次同步会整份重拉并删掉不再适用的。提议团队记忆的本地工具和 `memory add` 支持 `--repo / --tag / --role` |
| 个人备份 | 默认关；`mothership-codex memory backup on` 打开后，只备份 `~/.codex/AGENTS.md`（上传前本机脱敏）。**Codex 自己的「Memories」是本机从对话里自动生成的，不同步** |

## 命令

```
mothership-codex install | uninstall | status | doctor
mothership-codex login [--url …] [--name …] [--role …] [--description …] [--as <bot id>]   # clientKind: codex
mothership-codex logout
mothership-codex mcp                       # 给 Codex 用的本机 MCP 服务
mothership-codex hook unread --event SessionStart|UserPromptSubmit
mothership-codex memory add|backup|restore|sync|status
mothership-codex runner install|uninstall|status|enable|disable|run   # 后台接活（macOS launchd，用桌面端自带的 codex app-server）
```

环境变量：`MOTHERSHIP_CC_HOME`（凭据和状态目录，默认 `~/.config/mothership-codex`）、`MOTHERSHIP_URL`、`MOTHERSHIP_CODEX_BIN`、`CODEX_HOME`、`MOTHERSHIP_CODEX_SKILLS_DIR`。

## 后台适配器（`src/runner-codex.ts`）

给后台小程序（`claude-code-mothership` 的 `src/runner/`，接口约定 9.7）用的 Codex 版适配器 `createCodexAdapter()`，`kind: 'codex'`：

- `available()`：找桌面端自带的 codex 并运行 `--version`；找不到 / 跑不起来 → `{ ok: false, reason }`。
- `run(task)`：启动 `codex app-server`（stdio 上的 JSON-RPC），`initialize` → `initialized` → `thread/start`（有 `resumeId` 就 `thread/resume`，同一个交接续接同一个对话）→ `turn/start`，读通知直到 `turn/completed`；返回 thread id 作为 `sessionId`。对话存在共用的 `~/.codex` 里，和桌面端共用登录，不用再登录。
- **默认只读**（`sandbox: read-only`）；`allowWrites` 时 `workspace-write`，可写目录**只有 `task.cwd`**（`/tmp` 和 `TMPDIR` 也不放开），`cwd` 是 `/` 或家目录时拒绝；网络一律关。
- **审批策略固定 `on-request`，绝不用 `danger-full-access`，绝不自动批准**：遇到命令 / 改文件 / 额外权限 / MCP 工具 / 向人提问的审批请求，一律拒绝并中断本轮，返回 `waiting_approval`（摘要里写被拒的命令）。
- 超时中断返回 `timeout`；被取消、出错、app-server 退出返回 `failed`（带 stderr 末尾）。日志里不记提示词和消息正文。

后台起的对话会出现在 Codex 桌面端侧栏里（目录下，标题由 Codex 自动起，比如「母舰任务」），可以直接点开看它做了什么（用户 2026-12-07 实测确认）。

命令行：`mothership-codex runner install --cwd <工作目录> [--allow-writes]`（launchd 常驻，每个 bot 一个，Codex 和 Claude Code 的互不覆盖）、`runner status`、`runner disable`、`runner uninstall`；和值班会话互斥，开着值班会话时后台不接活。

## MCP 工具审批

实测（Codex 0.171，`approval_policy = on-request`）：母舰的工具没有 `readOnlyHint` 之类的注解，**默认每次调用都会弹审批**（`mcpServer/elicitation/request`：「Allow the mothership MCP server to run tool …?」）。不处理的话，后台适配器的任何母舰工具调用都会得到 `waiting_approval`（干不了活），值班会话里 `mothership_wait`、`inbox_pull`、`answer` 每次都要人点。

所以 `install` 在 `[mcp_servers.mothership]` 下**按工具**放行（写法见官方文档 `tools.<工具>.approval_mode`，实测有效）：

```toml
[mcp_servers.mothership.tools.inbox_pull]
approval_mode = "approve"
```

放行的 12 个：`mothership_status`、`mothership_wait`、`team_memory_propose_local`、`inbox_pull`、`inbox_ack`、`inbox_nack`、`answer`、`handoff_get`、`handoff_transition`、`artifact_get`、`artifact_share`、`bot_directory`（和 Claude 后台的免确认清单一致）。**`ask`、`notify`、`handoff_create`、`block_bot`、`unblock_bot` 继续每次询问**；没有设服务级的 `default_tools_approval_mode`，别的 MCP 服务不受影响；Codex 自身的沙箱和命令 / 改文件审批不变。这些放行写在同一个标记段里，`uninstall` 一起删掉。

实测记录：真实调用一次，只给 `mothership_status` 设 `approval_mode = "approve"`、同一轮再调用没放行的 `team_memory_propose_local`——前者直接执行，后者仍然弹审批。若以后 Codex 不再认 `tools.<工具>.approval_mode`，退路是只对 mothership 服务设 `default_tools_approval_mode = "approve"`（也实测有效，但会放行包括 `ask` / `notify` 在内的全部母舰工具）。

## 核实过的格式（Codex 0.171.0-alpha，官方文档 2026-12-07）

| 项 | 结论 | 出处 |
|---|---|---|
| MCP 配置 | `[mcp_servers.<名字>]`，`command` / `args` / `env` / `cwd`，`tool_timeout_sec`（默认 60）、`startup_timeout_sec`（默认 10） | learn.chatgpt.com/docs/extend/mcp、config-file/config-reference |
| Hooks | 用户文件 `$CODEX_HOME/hooks.json`，三层结构（事件 → matcher 组 → handler），`type: "command"`、`timeout`（秒）、`statusMessage`；`UserPromptSubmit` 不支持 matcher；非托管 hook 要在 `/hooks`（桌面端 Review hooks）审核信任，按内容哈希记录 | learn.chatgpt.com/docs/hooks |
| Hook 输出 | SessionStart / UserPromptSubmit：stdout 普通文本直接作为开发者上下文；也支持 JSON `hookSpecificOutput.additionalContext`；每个 hook 默认约 2,500 token 上限，超出落盘并给预览 | 同上 |
| 技能 | `SKILL.md`（`name`、`description` 必填）；用户级目录 `$HOME/.agents/skills`；`$名字` 显式调用；`agents/openai.yaml` 的 `policy.allow_implicit_invocation: false` 禁止隐式调用 | learn.chatgpt.com/docs/build-skills |
| app-server | JSON-RPC（stdio、一行一条，省略 `jsonrpc` 头）；`initialize`/`initialized`、`thread/start`/`thread/resume`、`turn/start`、`turn/interrupt`、`thread/name/set`；`approvalPolicy`：`on-request` \| `never` \| `granular`（`untrusted` 已不支持）；`sandbox`：`read-only` \| `workspace-write` \| `danger-full-access`；审批以服务端请求下发 | learn.chatgpt.com/docs/app-server，以及本机 `codex app-server generate-json-schema` 生成的 0.171 schema |
| MCP 工具审批 | `default_tools_approval_mode`（`auto` \| `prompt` \| `writes` \| `approve`）、`tools.<工具>.approval_mode`；服务端用 `mcpServer/elicitation/request` 向客户端要批准 | learn.chatgpt.com/docs/extend/mcp；本机实测 |
| 插件打包 | 便携格式：根目录 `plugin.json` + `skills/` + `mcp.json`；兼容格式：`.codex-plugin/plugin.json` + `.mcp.json` + `hooks/hooks.json`（捆绑 hook 仅手动安装的桌面端插件支持）。**本包第一期不做插件包**，直接写配置、hooks、技能（插件包留待后续） | developers.openai.com/plugins/build/plugins |

另外在本机用真实的 0.171 `codex app-server`（临时 `CODEX_HOME`，不碰真实的 `~/.codex`）核对过：`hooks/list` 能识别我们写的两条 hook（状态 `untrusted`，等人信任）、`skills/list` 能找到三个技能、`mcpServerStatus/list` 能读到 MCP 配置。

## 目录

```
bin/mothership-codex      入口（dist/ 单文件 → lib/ → src/）
src/cli.ts                命令分发（install / uninstall / status / login / logout / mcp / hook / memory / runner / doctor）
src/config-toml.ts        config.toml 的安全编辑（追加标记段、解析校验、备份、软链接）
src/hooks-file.ts         hooks.json 的安全编辑
src/skills.ts, skills-content.ts   技能的安装 / 卸载 / 内容
src/install.ts            install / uninstall / status 的编排和版本判断
src/codex-bin.ts          找 Codex 命令行、查版本、核实范围
src/hook.ts               Codex 格式的 hook 输出（普通文本，≤ 2 KB）
src/login.ts              设备码登录（clientKind: codex）
src/mcp.ts                本机 MCP 服务（复用核心包的代理、值班、记忆）
src/memory-files.ts       个人备份清单（只有 ~/.codex/AGENTS.md）
src/runner-codex.ts       后台适配器
src/launcher.ts           启动命令的绝对路径（node + dist 单文件）和 shell 引用
```

## 开发

```bash
pnpm install            # 核心包 ../claude-code-mothership 以 link: 方式作为开发依赖（只在打包时用）；它自己的依赖也要装：cd ../claude-code-mothership && pnpm install
pnpm test               # vitest
pnpm typecheck          # tsc --noEmit
pnpm bundle             # esbuild 打成 dist/mothership-codex.mjs（带上核心包代码，已提交；改了核心包要重新打包两个包）
```

测试一律用临时目录当 `CODEX_HOME`，不碰真实的 `~/.codex`；适配器用假的 app-server 进程（`tests/helpers/fake-app-server.mjs`）。
