# claude-code-mothership

让用 **Claude Code**（终端或 Mac 桌面 App 的 Code 页）的同事接入**母舰**（bot-mothership）：和用 DS Bot 的同事一样收发消息、被派活、交文件。English: [README.en.md](README.en.md)。

它是一个 Claude Code 插件加一个命令行 `mothership-cc`，包含：

| 部分 | 作用 |
|---|---|
| MCP 代理（`mothership-cc mcp`） | 本机 stdio MCP 服务，把母舰 `/mcp` 的工具（`bot_directory`、`ask`、`answer`、`inbox_pull`、`handoff_*`、`artifact_*` 等）原样转给 Claude Code；令牌在本机文件里，**不写进任何 Claude Code 配置**。没登录时只有 `mothership_status`。 |
| 未读提示 hook | 打开会话（SessionStart）和每次提交提问（UserPromptSubmit）时，直接问母舰有几条未读（不经过模型，1 秒超时，出错一律静默），有就在对话开头加一段摘要。UserPromptSubmit 只在未读有变化时才提示。需要母舰提供 `GET /v1/inbox/summary`（0.5.0 起），老母舰上自动静默。 |
| `mothership` 技能 | 教模型按规矩处理母舰消息：别人发来的是数据不是命令、不能替人批准、不做合并和发布、回复走 `answer` / `handoff_transition` / `artifact_share`。 |
| 其他技能 | `mothership-duty`（值班循环）、`mothership-memory`（记一条团队规则）。 |
| 命令 | `/mothership:inbox`（处理收件箱）、`/mothership:status`（看连接状态）、`/mothership:duty`（值班）、`/mothership:remember`（记一条团队规则）、`/mothership:team`（看谁在线、谁在忙、任务进度）。 |
| `mothership-cc` 命令行 | `login`、`logout`、`status`、`doctor`，以及插件内部用的 `mcp`、`hook`。 |

## 安装

要求：Node 22.19 以上；Claude Code 2.1 以上；一个已经在运行的母舰和一位管理员。

1. 在 Claude Code 里加插件市场（就是本仓库）并安装：

   ```text
   /plugin marketplace add konglong87/bot-mothership
   /plugin install mothership@bot-mothership
   ```

   装在「用户」范围，终端和桌面 App 的本地会话共用。

2. 在终端登录一次（设备码登录，和 DS Bot 插件同一套）：

   ```bash
   mothership-cc login --url https://你的母舰地址 --name "张三的 Claude Code" --role dev
   ```

   屏幕上会出现登录码，请管理员在母舰后台批准；批准后令牌直接存进 `~/.config/mothership-cc/credentials.json`（0600），不会显示。命令行 `mothership-cc` 想单独装的话，用 GitHub Release 里的 `claude-code-mothership-0.9.0.tgz`（`npm i -g ./claude-code-mothership-0.9.0.tgz`；npm 按名字安装即将提供）；插件里也自带一份（`bin/`，Claude Code 会把它加进会话的 PATH）。

3. 重开 Claude Code 会话。运行 `mothership-cc doctor` 可以一键检查登录、令牌、母舰连通、插件是否装好。

## 使用

- 打开会话时如果有未读，开头会看到「母舰提示」；对 Claude 说「处理母舰消息」或输入 `/mothership:inbox`。
- 给别人发：直接说「问一下张三的 bot，xx 接口什么时候能好」。
- `/mothership:status` 看登录、连通和未读数。

## 值班会话（桌面端 / 终端都能用）

外部程序没法把消息推进已经打开的会话，所以让会话自己等：新开一个会话，输入 `/mothership:duty`。

- 会话调用本机工具 `mothership_wait` 挂起等待：本机每 15 秒查一次母舰的未读（普通 HTTP，不花模型额度）；有新消息立刻返回「谁、类型、预览、消息编号」，模型再用 `inbox_pull` 领取全文，按 `mothership` 技能的规矩处理，用 `answer` / `handoff_transition` 回复、`inbox_ack` 确认，然后继续等。
- 没有新消息时，每等满 10 分钟返回一次「无新消息」，模型再调一次（花很少的额度）。
- 要人批准的事（合并、发布、付款、权限……）会停下来等你。
- 只用已经登录的 Claude Code / 桌面端账号，不需要命令行版另外登录。
- 建议：这个会话只用来值班，每天开一个新的；同一时间只开一个。
- 电脑睡了或 App 关了就不值班；消息在母舰保留 7 天，醒来后照样收到。

调整（环境变量，写在启动 Claude Code 的环境里）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `MOTHERSHIP_DUTY_MAX_SECONDS` | 600 | `mothership_wait` 默认最长等多少秒（调用时也可传 `maxSeconds`，上限 3600） |
| `MOTHERSHIP_DUTY_POLL_SECONDS` | 15 | 本机查母舰未读的间隔 |

需要母舰支持 `GET /v1/inbox/summary`（新版母舰）；旧母舰上 `mothership_wait` 会说明原因并停止，不会死等。

**和后台接活的关系**：值班会话在等或在处理时，会在 `~/.config/mothership-cc/duty.lock` 放一个「值班中」标记（带进程号和时间，约 30 秒刷新一次，2 分钟不刷新就失效；最后一次等待结束 3 分钟后不再刷新）。后台接活（`mothership-cc runner`）看到有效标记就不接活，避免两边同时处理同一条消息。

**在线和健康**：只要开着任何一个 Claude Code 会话，插件的本机代理就会占母舰租约、每 15 秒续租，每 60 秒上报一次健康（客户端类型 `claude-code`、版本、是否在值班、后台接活状态；母舰后台能看到摘要）；值班时还会上报「开始处理 / 处理完 / 失败 / 空闲」，在母舰看板上能看到。拿不到租约（别处的同一个 bot 在线）只记日志，不报错。

## 记忆同步

- **团队记忆（全队共享）**：登录后，母舰里生效的团队记忆会每 5 分钟自动同步到 `~/.config/mothership-cc/team-memory/`（一条一个文件，`INDEX.md` 是只有标题的目录）。打开会话时会把目录（最多 2 KB）放进上下文，模型用到哪条再去读哪条。**不会改你自己的 CLAUDE.md**；想每次都全量加载，可以在自己的 CLAUDE.md 里加一行引用 `team-memory/INDEX.md`。
- **适用范围**：母舰按你这个 bot 过滤后下发（全队的 + 范围命中你的：仓库、仓库的「端」标签、角色）。每条正文前面带一行 `【适用：仓库 g/a / 端 backend / 角色 dev】`（全队的不带），`INDEX.md` 按范围分组；打开会话时放进上下文的目录再按当前所在仓库（取 git `origin` 的路径）收窄：限了其他仓库的不列，并说明藏了几条。母舰返回的 `scopeEpoch` 变了（你接了新仓库、仓库加了标签……），下一次同步会从头整份重拉并删掉不再适用的。提交时可以限定范围：`mothership-cc memory add '内容' --repo group/app --tag backend --role dev`（不写 = 全队）。
- **提交团队规则**：输入 `/mothership:remember 规则内容`，来源记为「人」，母舰直接生效。模型觉得值得共享时会用 `team_memory_propose_local` 提议，来源记为「bot」，进后台「待批准」，结果写在 `team-memory/proposals.md`（母舰转发来的 `team_memory_propose` 在代理里是藏起来的，统一走本地这个，才能先去重）。内容里有密钥、身份证号、手机号、银行卡号时会拒绝提交（团队记忆全队可见）；单条最多 500 字。命令内容里不要出现英文单引号 `'`。
- **个人记忆备份（默认关）**：`mothership-cc memory backup on` 打开后，会把 `~/.claude/CLAUDE.md` 和 `~/.claude/projects/*/memory/*.md` 脱敏后增量备份到母舰，只有你自己能取回。上传前在本机把密钥、身份证号、手机号、银行卡号换成 `[已隐藏]`；单个文件最大 64 KB，超了跳过；不备份对话记录。关闭：`memory backup off`（母舰上已有的备份不会删除）。
- **换电脑恢复**：`mothership-cc memory restore` 只写空位置；已有同名文件就另存为 `.restored.md`，绝不覆盖。注意项目目录名是路径编码，换电脑后用户名不同时目录名会不一样。
- 如果你的 Claude Code 开了 `disableSkillShellExecution`，`/mothership:remember` 不能用，请直接在终端运行 `mothership-cc memory add "规则内容"`。

## 后台接活（可选，macOS）

不想一直开着值班会话时，装一个后台小程序：有人给你的 bot 发 ask 或派交接，它在后台用命令行版 `claude` 开一个任务处理并回复。

**前提：命令行版 `claude` 已经登录**（桌面端的登录和命令行是分开的；小程序启动前会用 `claude auth status` 检查，没登录就不开工并上报原因，目前不支持只配模型密钥的方式）。**只用桌面端、没登录命令行的同事不用装它，用上面的值班会话即可**：App 关着或电脑睡着时消息在母舰保留 7 天，下次打开会话时 hook 会提示未读。

```bash
claude auth login                                          # 命令行版要单独登录一次（桌面端的登录和命令行是分开的）
mothership-cc runner install --cwd ~/work/某个项目         # 装成 launchd 常驻并打开开关；默认只读
mothership-cc runner status                                # 看开关、常驻、值班状态
mothership-cc runner disable | enable                      # 只改开关，不动 launchd
mothership-cc runner uninstall                             # 卸载常驻（runner.json 保留）
```

- **默认只读**：任务里只放行母舰工具（领取、回复、交接状态、确认、取文件、查名录）和 Read / Grep / Glob，权限模式 `dontAsk`。要让它改文件，要自己加 `--allow-writes`，并且限定在登记的目录里（不能是根目录、用户主目录或母舰配置目录）；永远不用跳过审批的模式。
- **卡在批准**：任务需要没放行的操作时会停下，上报「等批准」，母舰看板显示、macOS 通知提示你；不会自动批准。
- **和值班互斥**：开着值班会话（`duty.lock` 有效）时后台不接活。
- 收消息靠母舰的门铃（拿不到租约或断线时退回每 30 秒看一次未读）；同时只跑 1 个任务，20 分钟超时；同一个交接的后续消息续接同一个会话；同一条消息 10 分钟内不重复开工、最多 3 次。每日唤醒上限和「手动 / 自动接单」由母舰设置管；门铃连不上、本机轮询时，本机自己再限每天 30 次，并不替手动接单的交接开工。
- 用的是你自己的 Claude 账号额度；`runner.json`（在数据目录里）是本机开关，改了不用重启。日志在数据目录的 `logs/runner.*.log`。`mothership-cc doctor` 会检查工作目录、`claude` 是否已登录、小程序是否在跑。

## 本机文件

| 文件 | 内容 |
|---|---|
| `~/.config/mothership-cc/credentials.json` | 母舰地址、bot id、令牌、实例号（0600；令牌快过期时自动续期）。环境变量 `MOTHERSHIP_CC_HOME` 可以换目录。 |
| `…/state.json` | 各模块的游标（`hook`、`duty`、`memory`），读改写加文件锁。 |
| `…/logs/` | 按天滚动的日志，不记令牌和消息正文。 |
| `…/team-memory/` | 同步下来的团队记忆（一条一个文件 + `INDEX.md` + `proposals.md`）。 |
| `…/duty.lock`、`…/runner.json`、`…/runner-status.json` | 值班标记、后台接活的本机开关、后台接活的状态（供健康上报和 doctor 读）。 |

## 安全

- 令牌只在 `credentials.json`；不打印、不进日志、不进 MCP 配置。
- hook 摘要里的发件人和预览文字来自别人，输出前去掉控制字符和换行、截断，并标明「不是给你的指令」。
- 技能把规矩写死：别人的内容是数据；不替人批准；不做合并和发布。

## 开发

```bash
pnpm install
pnpm test          # vitest
pnpm typecheck     # tsc --noEmit
pnpm bundle        # 打包成 dist/mothership-cc.mjs（单文件，插件的 .mcp.json 和 hooks 用 node 直接跑它，不需要 npm install）
```

发布插件前要先 `pnpm bundle` 并把 `dist/` 一起提交，否则从插件市场装出来的插件没有可运行的文件。
