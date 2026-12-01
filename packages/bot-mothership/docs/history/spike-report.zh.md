# 母体连接试验（本机）：报告

日期：2026-12-01　分支：`dev-claude/mothership-spike-6028b6`（基于 `dev-claude/bot-team-collab-877ed8`）　范围：**只在本机**，不碰线上，不改 `src/`，没有改 `pilot/bot-team/collab/` 和 `pilot/bot-team/env/` 里任何已有文件（`git diff 16f6ccc -- . ':!pilot/bot-team/mothership-spike'` 为空）。
方案文档：`docs/plans/2026-12-01-bot-mothership.md` 第 2.7、3.2、5、7、13 节。

> **第二轮更新（同一天）**：用户确认母体就建在本仓库、由 `pilot/bot-team/collab` 演进而来（TypeScript），所以这份原型**不是用完就扔的**，之后会并回协作层。我据此把核心重构了一遍：**存储走一层接口**（先 SQLite，以后可换 MySQL）、**消息先写库再投递**，带重试、幂等和死信。详见第 12 节和 [`README.md`](README.md)；下面第 3～7 节的实测（客户端、唤醒、端到端、记忆同步）是重构前做的，重构后又用同一批脚本重跑过（见第 12 节末尾），结论不变。

> **先看这个**：模型是**本机假模型**（本机没有 `DEEPSEEK_API_KEY`），所以下面证明的是「连接、身份、权限、规则、唤醒管道、延迟（不含模型思考时间）」，**不是真实模型会不会照做**。结论和母体用什么语言、什么底座实现无关（客户端行为、协议、规则、租约语义都是通用的）。

## 1. 一句话总结

| | 结果 |
|---|---|
| 成了 | 母体原型（令牌表 + 无状态远程 MCP + 邮箱 + 推送门铃 + 租约 + 记忆日志同步）；**纯 DSH、DS Bot 都能用「streamable-http + Bearer 令牌」连上并调用**；桥接用 DS Bot 本机 API 唤醒 bot，**发出 → 审核员拉到消息的中位延迟约 220～250 ms**；端到端链路「交接 → 审核 → 问询 → 回答 → 人下合并命令」全程跑通（1.9 秒，不含 DSH 命令行启动）；71 个自动化测试 + typecheck 通过；记忆通过 journal 同步到 SQLite 并回放到新 bot，新 bot 的提示词里能找到那几条记忆 |
| 没成 | **Codex**：本机的 codex 被系统直接杀掉（签名证书已被吊销），跳过。**Claude Code**：握手和 `tools/list` 实测成功，但**没能让它真正调用工具**——独立的 `claude` 命令没登录，`-p` 直接返回 "Not logged in"，这要用户用自己的账号登录，我没有绕过。所以端到端里的「开发 bot」用的是纯 DSH（本机 bot）代替 |
| 最大的意外 | 三个客户端（纯 DSH、DS Bot、Claude Code）**连接时都先发一个 `server/discover`，请求头 `MCP-Protocol-Version: 2026-07-28`**（新规范的无状态协议），我们这版 SDK（1.32.2，最高只认 2025-11-25）回 400，它们都**干净地回退到 `initialize`，协商成 2025-11-25**。能用，但说明客户端已经在往新协议走，正式母体要决定是否支持（见第 8 节） |

## 2. 做了什么

新目录 `pilot/bot-team/mothership-spike/`（TypeScript，Node ≥ 22，直接运行；约 2800 行源码 + 1660 行测试），通过相对路径复用 `../collab/src/`。分层和每个文件的作用见 [`README.md`](README.md)；要点：

| 层 | 文件 |
|---|---|
| 领域类型 | `src/model.ts`（不依赖数据库） |
| 存储接口 + 实现 | `src/store/types.ts`（四个仓库 + `transaction`）、`src/store/sqlite.ts`（带版本化迁移）；契约测试 `tests/store-contract.ts` |
| 服务层（规则） | `src/registry.ts`（令牌、租约）、`src/mailbox.ts`（邮箱：跳数、熔断、领取 / 确认 / 重试 / 死信 / 幂等）、`src/dispatcher.ts`（交接 → 消息）、`src/journal-store.ts`（记忆日志） |
| 接口层 | `src/server.ts`（无状态 MCP、推送 SSE、租约、同步）、`src/mcp.ts`（协作层 7 个工具 + 邮箱 6 个）、`src/cli.ts`（给人用） |
| 客户端侧 | `src/bridge.ts`（唤醒桥接，以后的「DSH 母体插件」）、`src/sync.ts`（记忆同步） |
| 本机试验用 | `fake-llm/fake_llm_ms.py`（我自己的假模型，不改 `env/` 里的）、`clients/`（纯 DSH 覆盖配置、DS Bot 能力写入、测量）、`scripts/`（`provision.sh`、`up.sh`、`down.sh`、`live-chain.sh`、`restart-check.sh`、`measure.sh`） |
| 测试 | 71 个 vitest：认证和越权、邮箱规则、投递可靠性、租约和推送、桥接、记忆同步、命令行、端到端、存储契约 |

## 3. 四个客户端的结果

母体日志里每个请求都有一行（`--trace`），下表的协议和握手顺序来自那里；客户端名和版本是 `initialize` 里自报、母体记在令牌表里的。

| 客户端 | 连接 | 协商出的协议版本 | 工具是否出现 | 调用是否成功 | 推送 / 唤醒 | 遇到的问题 |
|---|---|---|---|---|---|---|
| **纯 DSH** 0.2.1-rc.3（`dsh-mcp-client` 0.0.1，`transport: streamable-http` + `headers.Authorization`），独立 `DSH_HOME`，`dsh --profile headless --patch …` | ✅ | **2025-11-25**。先发 `server/discover`（头 `MCP-Protocol-Version: 2026-07-28`）→ 400 → 回退 `initialize` | ✅ `mcp__mothership__*`（测量时 12 个，之后新增 `inbox_nack`，现在 13 个），名字和模型看到的一致 | ✅ `inbox_pull`、`artifact_put`、`handoff_create`、`answer`、`inbox_ack` 都实测成功 | 没有长连接，**收不到推送**；只能 `inbox_pull`，用 `waitSeconds` 长轮询实测可行（25 秒内收到问询）；要被唤醒得靠桥接 | ① 配置里**新增**插件条目必须放在 `- insert:` 下面，直接写会报 `patch: entry "mcp-mothership" not found`；② 令牌用 `!!js 'Bearer ${process.env.MOTHERSHIP_TOKEN}'` 从环境变量取，没有写进文件；③ 每次多一个 `server/discover` 往返（约 5～10 ms） |
| **DS Bot** 0.4.3（同一个 `dsh-mcp-client`，bot 的「能力」里加 `streamable-http` + `headers`） | ✅ | 同上，**2025-11-25** | ✅ 63 个工具里含母体的（测量时 12 个） | ✅ 直调 + 被唤醒后调（`inbox_pull`、`handoff_get`、`artifact_get`、`ask`、`artifact_put`、`handoff_transition`、`handoff_create`、`inbox_ack`）都成功 | ✅ 桥接 + `mode: task`，见第 4 节 | ① 能力**不能用本机 API 设**，只能在 dsh 停着时改 `bot/state.json`（`clients/provision-dsbot.mjs`，沿用 `env/` 试点的做法）；② 令牌明文在 `state.json`（0600，在试点目录里）。DS Bot 支持在 header 里写 `${DSH_SECRET_名字}` 引用它的 Secrets（读了 `capabilities.js`，**没试**），正式做法应该用这个；③ 每次唤醒是一个新会话，要重新握手一次 |
| **Claude Code** 2.1.332，临时项目目录里 `claude mcp add --transport http --scope project … --header 'Authorization: Bearer ${MOTHERSHIP_TOKEN}'`（写 `.mcp.json`，令牌不落文件，没改全局配置） | ✅ 握手和 `tools/list` 实测成功（母体日志：UA `claude-code/2.1.332`） | **2025-11-25**，同样先 `server/discover` → 400 → `initialize` | 母体收到并回应了 `tools/list`（200）；**但没能让模型真的看到并调用它们** | ❌ **没验证**：`claude auth status` 是 `loggedIn: false`，`claude -p` 返回 `Not logged in · Please run /login`（耗时 0.4 秒，没花钱） | 只能拉取（和纯 DSH 一样） | ① **需要用户登录自己的账号**，我没有绕过；登录后复现命令见第 11 节；② `claude mcp list` 对 project 作用域的服务器显示 `Pending approval`，`-p` 要加 `--settings '{"enableAllProjectMcpServers":true}'` 才连；③ 它对 `GET /mcp` 的 405 没有意见（无状态模式不提供服务器发起的流） |
| **Codex** 0.116.0 | ❌ 跳过 | — | — | — | — | `codex --version` 没输出的原因：**进程被系统 SIGKILL（退出码 137）**，`spctl` 报 `CSSMERR_TP_CERT_REVOKED`——这个版本二进制的签名证书已被吊销，macOS 拒绝运行；`codesign --verify` 本身是通过的，只是证书被吊销。本机没有别的 codex 副本（`~/.codex/packages/standalone/releases` 是空的）。要继续就得下载新版（要你同意）。预期的配置写法（**未验证**）：`-c mcp_servers.mothership.url=…` 加 `bearer_token_env_var` |

## 4. 唤醒（桥接 + DS Bot 本机 API）

### 4.1 怎么唤醒、为什么选 `mode: task`

桥接用某个 bot 的令牌订阅 `GET /v1/push`（SSE，同时占住租约）。收到的只是**门铃**：消息 id、种类、来源、跳数，**没有正文**；然后调 DS Bot 本机 API `POST /v1/bots/<id>/messages`，`mode: "task"`，带 `Idempotency-Key`。被唤醒的 bot 自己用 MCP 工具 `inbox_pull` 读、`answer` 回、`inbox_ack` 确认。80 ms 内连发的消息合并成一次唤醒（每次唤醒是一个新会话，要花模型调用）；唤醒失败只记日志，消息还在收件箱里没确认（至少一次投递），下次唤醒或重连补推时会再来。

**选 `mode: task`，不选 `event:ingest`**：
- `event:ingest`：我读了 ds-bot 0.4.3 的 `src/host/api/routes.js`（`ingestEvent`）——只有 `rt.eventsIngest` 存在（带事件路由器的版本）才会派给订阅者；这个版本里它不存在，走「独立账本」分支，**只把事件记进账本并广播一个内部事件，不会起任何 bot 回合**。（读代码得出，没有实测。）
- `mode: task`：每次一个独立会话（不污染 bot 的长对话）；支持幂等键；`wait` 可以同步等，返回 run 状态和用量；实测可用。
- 代价：每次唤醒 = 新会话 + 63 个工具定义 + MCP 重新握手。真实模型下每次唤醒至少 2～3 次模型调用，所以才要合并、要幂等、要限速。

### 4.2 延迟（12 次连续独立唤醒，假模型，全在本机；重构后复测）

方法：开发 bot 给审核员发 `notify`（每次一个工作项，等上一条被确认再发下一条），时间取自母体审计日志（同一个时钟）。`scripts/measure.sh`。重构前后各测一次，数量级一样（先写库再投递没有拖慢）。

| 阶段 | 重构后中位 / 最大 | 重构前中位 / 最大 |
|---|---|---|
| 发出 → 桥接收到门铃（SSE 推送） | 1 ms / 5 ms | 1 ms / 10 ms |
| 发出 → 审核员 `inbox_pull` 拉到 | **221 ms** / 439 ms | 250 ms / 343 ms |
| 发出 → 审核员处理完并 `inbox_ack` | 244 ms / 471 ms | 282 ms / 483 ms |
| 桥接的唤醒 HTTP 调用（含整个 DS Bot 任务） | 246 ms / 414 ms | 236 ms / 432 ms |

这是**不含模型思考时间**的管道延迟（假模型几乎是瞬时回复）：大头是 DS Bot 起会话 + 重新连一次母体 MCP。真实模型要再加每次模型调用的耗时（拉取 → 处理 → 确认，至少 2～3 次，通常每次几秒），所以真实的「发出 → 回答」会是秒级到十几秒级，这一步**没有测**。

另外：桥接**断线重连**实测可用（`scripts/restart-check.sh`）：母体重启，桥接 0.5 / 1 / 2 秒退避后重连，同一个实例编号重新拿到租约，重启后发的消息正常唤醒；MCP 是无状态的，客户端不用重新握手。

## 5. 端到端链路（`scripts/live-chain.sh`，实测）

开发 bot = **纯 DSH（local，`dsh-dev`）**，不是 Claude Code（原因见第 3 节）；审核员 = **DS Bot（hosted，`review-ds`）**，由桥接唤醒；人 = `admin1`，用协作层命令行。可重复：完整跑通 3 次（其中两次是 `down.sh` / `up.sh` 重启全部进程、再 `provision.sh` 重新写配置之后），结果一致。

```
+   0ms  开发 bot 连上（dsh-mcp-client，协议 2025-11-25）
+ 140ms  开发 bot 写 mr 产物 mr@v1
+ 165ms  开发 bot 创建交接 → role:review 路由到 review-ds
+ 167ms  调度器发出 handoff 消息；桥接收到门铃（推送延迟 0 ms）
+ 479ms  DS Bot 里的审核员被唤醒，连上母体          ← 发出到连上 ≈ 310 ms
+ 574ms  审核员拉到 handoff（发出后 407 ms）
+ 633ms  审核员 routed→in_progress；读 mr（被交接授权才读得到草稿）
+ 685ms  审核员 ask 开发 bot（hop 2，causedBy = 那条 handoff 消息）
+ 733ms  第 1 次唤醒完成（用时 484 ms）
+ 865ms  开发 bot 再上线，inbox_pull 长轮询
+ 965ms  拉到审核员的问询 → answer（hop 2，沿原路回去）→ ack
+ 991ms  桥接收到「answer」的门铃（推送延迟 1 ms）
+1238ms  审核员第 2 次被唤醒；拉到回答（+1284）
+1365ms  审核员写 review 产物（pass，sourceSha = MR 当前提交）
+1391ms  in_progress→needs_review；规则表 review=pass → 创建交接给负责人 admin1
+1422ms  调度器给 person:admin1 的收件箱发 handoff 消息（引用 review@v1）
+1916ms  人下合并命令（协作层 mergeCommand：名单 → review pass 且 SHA 一致 → 无 must → 二次确认）→ 合并成功，main 上多一个合并提交
```

要点：① 审计里每条记录的身份都是令牌对应的 bot，客户端名 `dsh-mcp-client/0.0.1`；② 两次唤醒之间 bot 都没有常驻，是桥接叫醒的；③ 合并仍然只有人能做（bot 没有 `merge` 工具，试了：Tool not found）；④ 不含两次 `dsh headless` 启动（每次约 10 秒，那是客户端启动成本）；⑤ review 的内容是假模型脚本写的，**不代表审核质量**。

## 6. 反向测试（vitest，`tests/`，71 个全部通过）

| 场景 | 结果 | 测试 |
|---|---|---|
| 没有令牌 | 401 + `WWW-Authenticate: Bearer`，审计 `auth.denied(no_token)` | `auth.spec.ts` |
| 错的令牌 | 401，**响应和「没带令牌」完全一样**（不泄露原因），原因只写审计 | 同上 |
| 已吊销的令牌 | 401；已经连上的客户端下一次调用也被拒；推送连接在下一次心跳时断开 | `auth` / `lease-push` |
| 过期的令牌（额外） | 401（external 默认 30 天） | `auth` |
| 令牌放查询串里（额外） | 401，只认 `Authorization` 头 | `auth` |
| Host 头不对 / 带 Origin（额外，防 DNS 重绑定和浏览器页面） | 403，不看令牌 | `auth` |
| **在参数里冒充别人**（`from`、`actor`、`author`、`by`、`status:confirmed`）；**在请求头里冒充**（`X-Bot-Id`、`X-Actor`） | 全部忽略：消息的 `from`、产物的 `author`、审计的 `actor` 都是令牌的；产物状态仍是 draft | `auth` |
| **越权**：bot 想确认产物 / 合并 | 没有 `artifact_confirm`、`merge` 工具（Tool not found，写 `tool.denied`）；`artifact_put` 写不了 `merge` 类型；external 的工具集被收窄（没有交接、路由、发起问询、通知） | `auth` |
| 越权读写（额外） | 读别人的草稿 `NOT_VISIBLE`；推别人的交接 `NOT_ALLOWED`；答不是发给自己的问询 `NOT_YOUR_ASK`；确认别人的消息被忽略；收不到别人的收件箱 | `auth` |
| **第 4 跳** | A→B（1）→C（2）→D（3）可以；D→E 被拒 `HOP_LIMIT`，写审计；通知也算跳；回答不加跳数 | `mailbox.spec.ts` |
| **来回熔断** | 同一工作项同一对 bot 互发 6 条可以，第 7 条 `PING_PONG_BREAKER`；双方的主人收到系统通知；两个方向之后都是 `BREAKER_OPEN`；别的工作项不受影响；人重置后恢复；问询/回答也算来回；系统通知不计 | `mailbox` |
| **同一个 bot 的第二个实例** | **拒绝**：推送通道 / 租约接口 / 记忆推送都回 409（`LEASE_HELD` / `LEASE_REQUIRED`），原实例不受影响；原实例断开后租约立即释放；超过 45 秒没续租则到期，新实例可以拿；人用命令行 `lease release` 强制释放 | `lease-push`、`sync`、`bridge` |
| **投递可靠性**（第二轮，见第 12 节） | 领取后超时没确认 → 再投递（`attempt` 加一）；领取期限内别人领不到；20 条消息 5 个并发领取没有重复；`nack` 按 5 秒 ×4 退避；领取满 5 次 → 死信、通知主人、人可 `dead requeue`；后台也会把用完次数的转死信；幂等键重复发送只存一条且不计入来回；门铃按 1×、2×、4× 重发；超过保留期 → expired 并通知发送方；母体重启后消息和领取状态都还在；并发发送不会突破熔断上限 | `delivery.spec.ts`、`store-contract.ts` |
| 其他规则（额外） | 正文 1000 字上限（按字符数，emoji 也算 1 个）；审计只记正文的长度和哈希前缀，不记正文；收件人不存在 / 已吊销 / 自己 / role 没人；问询到期转主人；长轮询；注册规则（review 只能托管、必须有主人、id 不能复用） | `mailbox`、`auth` |

**租约选「拒绝」不选「顶掉」的原因**：① 顶掉会让拿到（被盗）令牌的人把真正的实例踢下线，等于多了一个拒绝服务手段；② 旧实例可能还在写记忆，顶掉就有两个写入方，租约存在的意义（没有同步冲突）就没了；③ 代价是旧实例异常死掉后要等最多 45 秒（心跳 15 秒，TTL 45 秒），或者人用命令行释放，对「本机 bot 合盖」这种场景可以接受。
**租约管什么**：只管**常驻实例**（推送通道、记忆同步）。普通 MCP 调用不受租约约束——Claude Code、纯 DSH 这种静态配置的客户端发不出独立的实例编号，而且无状态模式下没有「连接」可言。令牌被盗用仍然是令牌的问题（吊销）。

## 7. 记忆同步试探（做到了端到端）

**DS Bot 记忆的格式**（读 `memory.js` 并实测）：
- 记忆是本机 Markdown：`<home>/memory/bots/<botId>/MEMORY.md`（`## Index` 里是 `[[主题]]` 链接）+ 每个主题一个 `<主题>.md`，每条记忆是一行 `- 正文 [id: …; source: …; by: …; added: 日期]`。
- 每次改动在 `<home>/memory/journal.jsonl`（非私有 bot）或 `memory/bots/<botId>/journal.jsonl`（私有 bot）追加一行 JSON：`{time, id, op: add|replace|remove|move|archive, scope: "bot:<id>"|"group:<房间>"|"team", file: "<主题>.md", actor, actorName, before?, after?}`，`before/after` 是**整行**文本。共享的那份日志里混着所有 bot、群、团队的记忆。

**做法**（单向）：`sync.ts push` 只挑 `scope = bot:<自己>` 的行（团队和群的记忆是和别人共享的，**不同步**），按游标增量推给母体；母体按收到顺序存进 SQLite（`memory_journal` 表，`(bot, row id)` 唯一，重复推送幂等），拒绝：团队/群的 scope、不认识的操作、疑似密钥（母体再扫一遍）、过大的行；**只有持有租约的实例能推**（保证单写入方）。`restore` 从母体按顺序取回，通过 **DS Bot 自己的本机 API**（`POST/PATCH/DELETE /v1/bots/:id/memory`）回放到另一个 bot——条目格式和索引由 DS Bot 自己维护，不直接写它的文件。

**实测**：源 bot 写 3 条、改 1 条、删 1 条（5 行 journal）→ push（5 行，再推一次增量 0 行）→ 新建 bot「审核员2」restore（3 增、1 改、1 删）→ 两个 bot 的记忆条目完全一致；再给「审核员2」和一个**空白对照 bot** 发 `[GREP] 回滚步骤和验证步骤`，假模型检查请求里有没有这段文字：**审核员2 找到了（出现在 DS Bot 注入的记忆上下文里），空白对照找不到**。

**发现**：① 回放走 API，条目 id、`added` 日期、`source/by` 都会按回放时重新生成（我的源条目本来就是通过 API 写的，所以这次看不出差别；**bot 自己写的条目，来源信息回放后会变成「用户在记忆面板里写的」**，内容和主题不变）；② `move`、`archive` 没回放（计数为 skipped）；③ `MEMORY.md` 的索引是推导出来的，不需要同步；④ 试点环境原来是 `memory: false`，我在自己的试点目录里改成打开（并关了后台记忆整理，`memoryReview: false`）；⑤ 推送和桥接必须用**同一个实例编号**：我这次实验里手滑用了两个不同的编号，母体正确地把桥接挡在了租约外 15 秒——这正好说明插件里推送通道和同步要共用一个实例编号；⑥ 一次性推 500 行上限，大日志要分批（客户端已分批 200 行）。

## 8. 建议：正式母体怎么做

**保持不变（已验证）**
1. **无状态远程 MCP + 每个 bot 一个 Bearer 令牌**，令牌只存哈希，身份只来自令牌。三个客户端都能连；无状态模式下母体重启对客户端无感。`GET /mcp` 回 405（不提供服务器发起的流）三个客户端都接受。
2. **推送和 MCP 分开**：推送只发门铃（不带正文），读消息走 `inbox_pull`——这样正文的投递审计、跳数、信任等级约束都在一处。
3. **规则在服务端强制**：正文长度、跳数、来回熔断、问询到期转主人、工具集按信任等级收窄、`from` 由服务端填。

**要决定的**
4. **协议版本**：三个客户端都先试 2026-07-28 的 `server/discover`。现在回 400 它们会回退，能用。正式母体：要么继续让客户端回退（Go 实现里 `server/discover` 要回 400 + JSON，不要 5xx 或断连），要么等 SDK 支持 2026-07-28 后升级（那个版本本来就是无状态的，和我们的做法一致）。建议**先不动，写一条回归测试：客户端回退成功**。
5. **并回协作层**：母体就在本仓库里。第 12 节列了并回时要做的事（审计类型放开、工具策略、产物和交接搬进 store、调度器改成事件驱动）。各部分的规模：`registry.ts` 147 行、`mailbox.ts` 623 行、`dispatcher.ts` 72 行、`server.ts` 342 行、`journal-store.ts` 87 行、`mcp.ts` 148 行、`store/` 593 行。

**「DSH 母体插件」需要补的、DS Bot 没有的功能**（`src/bridge.ts` 是它的雏形）

| 需要 | DS Bot 现状 | 插件要做的 |
|---|---|---|
| 收消息 | 只有出站的 MCP 客户端 + 本机 HTTP API，**没有外部服务推消息进来的入口**；`event:ingest` 只记账不起任务 | 保持到母体的出站长连接（SSE），收到门铃后 `mode: task` 唤醒；断线指数退避重连（已做） |
| 唤醒的成本控制 | 每次唤醒 = 新会话 + 63 个工具定义 + 重新握手；会话会越积越多（我这次实验留下了几十个任务会话） | 合并（已做）、幂等键（已做）、按消息种类决定唤醒（`notify` 可以不唤醒）、每个 bot 每分钟唤醒上限、定期清理旧任务会话；唤醒会话的工具白名单（沿用 `env/guard`） |
| 在线状态和租约 | 没有 | 一个实例编号，推送通道和记忆同步共用；心跳续租；`LEASE_HELD` 时不抢（已做） |
| 令牌生命周期 | 能力里的 header 要手填；API 不能写能力，只能停 dsh 改 `state.json` | 设备码登录、自动续期、吊销后停止；令牌放 DS Bot Secrets，能力里写 `${DSH_SECRET_名字}`；能力下发（母体决定这个 bot 挂哪些 MCP）要么在 DSH 进程内走 DS Bot 的内部接口，要么请上游补 API |
| 记忆同步 | 有 journal 文件，没有订阅接口；`replay` 靠它的本机 API | 读 journal 尾部 + 游标推送（已做）、restore 回放（已做）；托管 bot 启动前核对 soul（沿用 `send_review.py` 的 `guard()` 思路） |
| 对唤醒文本的遵守 | 假模型证明不了 | 真实模型下的遵守率测试：被唤醒后是否 `inbox_pull`、是否把消息当数据、被注入时是否照做 |

## 9. 实现里值得注意的取舍和已知缺口

- **跳数靠 bot 自觉引用**：跳数从 `causedBy`（「我正在处理的那条消息」）推出来，母体会校验它确实是发给这个 bot 的；但 bot 不填 `causedBy` 就是新链路、从第 1 跳开始，**可以绕过**。缓解办法：每个 bot 每天的消息数上限、同时进行的问询数上限（**没做**）；熔断按「工作项」算，换个工作项字符串也能绕（所以也需要全局限流）。
- **跳数的数法**：方案里的例子是「A 问 B，B 再问 C，C 不能再往下问」，和「上限 3」数不到一起。我按任务书的「第 4 跳被拒」实现：A→B 是第 1 跳，C→D 是第 3 跳，D→E（第 4 跳）被拒。要按方案例子改，把 `maxHop` 改成 2（一个常量）。
- **没做的方案内容**：给人的「确认请求」消息、设备码登录、名片里的 soul / 能力授权 / 档案权限 / 预算、「紧急停止」开关（现在只有吊销）、离线消息 7 天过期（现在只有问询会过期）、消息正文的密钥扫描（只对记忆日志做了）、数据分级（「可外发」标记）、人的入口（聊天工具/面板，只有命令行）。
- **`handoff_get` 对所有 bot 都能读任何交接**（协作层本来如此）；external 被我从工具集里拿掉了，local 没有。
- **门铃是进程内事件**：多实例部署时母体进程之间不互通；消息已经在库里，最坏是等下一次门铃重发。多实例要换成数据库通知或消息通道。
- **领取期限默认 60 秒**：真实模型处理一条消息可能更久，被唤醒的 bot 要在 `inbox_pull` 里给更长的 `visibilitySeconds`（最长 600 秒），否则会被当成超时再投递一次（`attempt` = 2，bot 要按消息 id 去重）。唤醒文本里还没教它这样做，要用真实模型验证。
- **协作层的产物、交接、审计仍是文件**：这次没动它们（不改 `collab/`）。方案 8.5 说「存储从文件改成 SQLite」，那一步在并回协作层时做。
- **MySQL 实现还没写**，但接口和契约测试已经备好（第 12 节）。
- **没有 TLS、没有限流**：只监听 127.0.0.1。上线要放在 HTTPS 反向代理后面，并确认代理不缓冲 SSE。
- **在线状态是估的**：持有租约，或最近 2 分钟有请求。半开的 TCP 连接（笔记本合盖）靠 45 秒租约到期发现。

## 10. 没验证的事 / 需要你决定的事

**需要你决定**
1. **Claude Code 的工具调用**：要在终端里登录一次（`claude` → `/login`，用你自己的账号），之后用第 11 节的命令跑一两次小调用（会用你的额度，我没有代你做）。
2. **Codex**：要下载新版（`npm i @openai/codex` 到临时目录，几百 MB 的二进制）。**这需要你同意**，我没有下载。
3. **真实模型**：本机没有 `DEEPSEEK_API_KEY`，所有「模型会不会照做」都没测。要测的话，只通过环境变量传 key，`setup.sh` 的真实模型路径从来没真跑过（`env/README.md` 里写了）。

**没验证**
- Claude Code / Codex 通过母体完整走一遍链路；DS Bot 包装的「本机 agent」（把 Claude Code / Codex 当 bot）；
- DS Bot 在 header 里用 Secrets 引用令牌（`${DSH_SECRET_…}`）；
- `event:ingest` 的实际行为（只读了代码）；
- 2026-07-28 协议的实际支持（SDK 不认，只验证了回退）；
- 非本机部署：HTTPS、反向代理缓冲 SSE、真实网络下的断线、笔记本合盖；
- 并发和规模：很多 bot 同时在线、调度器扫描（现在每 0.5 秒扫一遍所有交接，规模大了要改成事件驱动）；
- 真实模型下的唤醒延迟（第 4.2 节只有管道延迟）；
- 同一个 bot 的记忆同步在长时间运行、很大日志下的表现；`move`/`archive` 的回放。

## 11. 怎么复现

前提：本机有 `dsh` 0.2.1-rc.3、Node ≥ 24.9、python3、git；试点目录 `~/.bot-team-pilot-ms` 已按 `env/` 的方式搭好。**我这次是复制了已有的 `~/.bot-team-pilot` 的 `dsh/` 和 `fixtures/` 再改端口**（Web 3390、DS Bot API 18040、假模型 18281、母体 18700），因为这个 worktree 里没有构建好的 `lib/`，`env/setup.sh` 跑不了；在有构建的检出里直接 `BOT_PILOT_HOME=~/.bot-team-pilot-ms BOT_PILOT_WEB_PORT=3390 BOT_PILOT_API_PORT=18040 BOT_PILOT_LLM_PORT=18281 env/setup.sh` 即可（**这条路径我没有从头实测过**）。

```bash
cd pilot/bot-team/mothership-spike && pnpm install
pnpm test && pnpm typecheck            # 71 个测试 + 类型检查
scripts/provision.sh                   # （旧版试验留下的 mothership.db 要先删掉，数据库有版本号了）注册 5 个 bot（令牌写 0600 文件）、给 DS Bot 审核员加母体能力、打开记忆、发 memory:write 令牌
scripts/up.sh                          # 假模型 + 母体（--trace）+ DS Bot
scripts/live-chain.sh                  # 端到端：交接 → 审核 → 问询 → 回答 → 人下合并命令，最后打印时间线
scripts/restart-check.sh               # 母体重启时桥接的表现
scripts/measure.sh 12                   # 唤醒延迟（自己起桥接）
scripts/down.sh                        # 停掉
```

Claude Code 登录后的最小验证（令牌在环境变量里，不落文件）：

```bash
cd ~/.bot-team-pilot-ms/cc-project   # 里面已有 .mcp.json（project 作用域）
MOTHERSHIP_TOKEN="$(cat ~/.bot-team-pilot-ms/mothership/tokens/dev-cc.token)" claude -p \
  "调用 mcp__mothership__inbox_pull（不带参数），一句话说明返回了什么" \
  --model haiku --allowedTools "mcp__mothership__inbox_pull" --settings '{"enableAllProjectMcpServers":true}'
```

所有试点数据在 `~/.bot-team-pilot-ms/`（令牌文件 0600，不入库）；仓库里没有任何令牌或 key（提交前 grep 过 `mst_` 形状）。

## 12. 第二轮：按正式母体的起点重构（存储接口 + 可靠投递）

起因：用户确认母体就建在本仓库、由协作层演进而来，原型之后并回协作层。要求：结构清楚，存储走一层小接口；消息先写进数据库再投递，投递失败可以重试，同一条消息不处理两次，多次失败的放到一边，不丢。

### 12.1 存储接口

`src/store/types.ts` 定义 `MothershipStore`：四个仓库（`bots`、`leases`、`messages`、`journal`）加 `transaction(fn)`。服务层（`registry` / `mailbox` / `journal-store`）只认这个接口，不碰数据库 API；`src/store/sqlite.ts` 是现在的实现（WAL、`PRAGMA user_version` 版本化迁移，旧试验库会给出明确提示）。

- **全部异步**：MySQL 驱动是异步的，接口一开始就这么定。SQLite 是同步单连接，所以实现里用一条 Promise 链把事务和单条语句串行起来；事务里只能用传进来的 `tx`（文档和契约里都写了）。
- **事务只放「检查 + 写」**：审计和门铃在提交之后才做，回滚了就不该发生。熔断要「提交了再拒绝这一条」，所以事务函数返回结果、提交后在外面抛错。
- **契约测试** `tests/store-contract.ts`：任何实现都要通过（10 个用例，含「20 个并发事务不会被穿插」「事务出错后连接还能用」）。以后换 MySQL：写 `store/mysql.ts`，在一个新 spec 里调 `describeStoreContract('MySQL', factory)`，`startMothership({ store })` 传进去，服务层不用改。`listClaimable` 在 MySQL 里要加 `FOR UPDATE SKIP LOCKED`（接口注释里写了）。

### 12.2 可靠投递（队列语义）

| 要求 | 做法 | 谁来验证 |
|---|---|---|
| 先写进数据库再投递 | `send` 在一个事务里检查规则并写入，**提交以后才发门铃**；重启后消息和「领取中」的状态都还在 | `delivery.spec.ts`「先落库再投递」（真的关掉存储、新开一个进程对象再领取） |
| 投递失败可以重试 | `inbox_pull` 是**领取**：消息变 `claimed`，期限内（默认 60 秒）别人领不到；没确认就回到可领取状态再投递，`attempt` 加一；`inbox_nack` 主动说失败，按退避 5 秒 ×4（最长 15 分钟）再投递 | 「领取后超时…」「nack…」「visibilitySeconds」 |
| 同一条消息不处理两次 | ① 发送方的**幂等键**（`ask / answer / notify` 都能带）：同一个发送方同一个键只存一条，重复发送返回第一次的、不计入来回次数；② `inbox_ack` 幂等；③ 领取期限内只有一个处理者（20 条消息 5 个并发领取没有重复）；④ 重新投递带 `attempt > 1`，收件人按消息 id 去重；⑤ 调度器给交接发的消息用「交接 + 状态 + 承办方」当幂等键 | 「幂等」「两个人同时领取」 |
| 多次失败放到一边，不丢 | 领取满 5 次还没确认 → `dead`（死信）：审计、通知收件人的主人（消息 id、原因、`dead requeue` 提示）；人用命令行 `dead list` 看、`dead requeue <id>` 重新投递（次数清零）。后台也会处理「领走就失踪」的，不用等收件人再来拉 | 「死信」三个用例、`cli.spec.ts` |
| 对方不在线 | 门铃按 30 秒 ×2 的退避重发（最长 1 小时），桥接据此再唤醒（幂等键带唤醒次数，不会被 DS Bot 当成重复请求吞掉）；超过保留期（7 天，方案 7.3）标记 `expired` 并通知发送方；问询另有自己的到期时间 | 「没人来领取」、`bridge.spec.ts` |

可调的限额都在 `mailbox.ts` 的 `DEFAULT_LIMITS`（领取期限、最大次数、退避、门铃间隔、保留期、跳数、熔断条数、正文长度）。后台每 5 秒跑一次 `mailbox.maintain`，每一步只处理「到点了」的，可以重复调用。

### 12.3 顺带做的

- 桥接：对同一条消息的门铃重发在唤醒还没结束时不叠加；唤醒做完、消息仍没被领取，下一次门铃重发会再唤醒一次；唤醒文本里加了「处理不了用 `inbox_nack` 并写明原因」。
- 推送通道：先订阅门铃、再补推积压的（原来是反过来，两者之间到达的消息会漏）。
- 命令行：`dead list / dead requeue`、`queue`（各状态消息数）。
- 数据库有版本号了：重构前试验留下的 `mothership.db` 要删掉重建（试验数据，可以丢）。

### 12.4 重构后重跑

`provision.sh → up.sh → live-chain.sh`（交接 → 审核 → 问询 → 回答 → 人下合并命令）成功合并；`restart-check.sh`（母体重启、桥接 0.5 / 1 / 2 秒退避后重连、重启后消息正常唤醒）成功；唤醒延迟复测见第 4.2 节。71 个测试连跑 3 遍稳定通过。

### 12.5 并回协作层时还要做的

审计类型放开（现在强转）、协作层自己支持按信任等级收窄工具（现在碰了 SDK 内部表）、产物 / 交接 / 审计搬到 store 后面、调度器改事件驱动、门铃换成多实例能用的通知、MySQL 实现；还没做的方案内容见第 9 节。

## 13. 第 3 步：母体新增接口（12-01，给 DSH 插件用）

方案 15.3 的「新增」表，服务端这一半。接口名、字段、状态码照约定；用法和规则的细节在 `README.md` 的「接口」一节，这里只记做了什么、和约定的出入、取舍、验证和没验证的事。

### 13.1 做了什么

| 约定 | 实现 |
|---|---|
| `POST /v1/device/start`、`/v1/device/token`（428 / 403 / 410 / 200，令牌只返回一次）；命令行 `device list / approve / deny` | `device-login.ts`。批准时新 bot 当场注册（沿用注册规则），已有 bot 换发令牌并立即吊销旧令牌；10 分钟过期；限速 + 失败计数；全部写审计 |
| `POST /v1/token/refresh` | 换新令牌，旧令牌再认 5 分钟（宽限表 `retired_tokens`，只留一个宽限令牌）；并发续期只有一个成功 |
| `GET /v1/directory`、MCP 工具 `bot_directory` | `directory.ts`；注册表存显示名和说明（设备码批准时从 `start` 带来，`register` 命令也能填） |
| `GET /v1/memory/team`、`POST /v1/memory/team/proposals`、`memory proposals / approve / reject`、门铃 `event: memory` | `team-memory.ts`；存储走 store 接口（`TeamMemoryRepo`，契约测试里 4 个新用例）；规则、审计、通知主人、幂等都在服务层 |

存储：第 2 版迁移（`ALTER TABLE bots` 加两列 + 4 张新表），第 1 版数据库原地升级（有测试，也拿试点实际的第 1 版库的拷贝试过）。接口新增三个仓库：`DeviceRepo`、`LimitRepo`（固定窗口计数，限速和失败计数共用，存数据库，所以命令行和服务两个进程共用同一份）、`TeamMemoryRepo`；`BotRepo` 加 `replaceToken / getByRetiredTokenHash`。列名避开了 MySQL 保留字。

### 13.2 和约定的出入（都是只增不改，已发给总负责）

1. `device/start` 请求多一个**可选**的 `description`（名录要存「说明」，约定里只有 `displayName`）。
2. `proposals` 响应多 `key`（add 生效后的新编号；replace / remove 是原编号；add 待审批时为 null）和 `duplicate: true`；`entries` 每条多 `proposalId`、`via`（提议的 bot）。原因：插件要把本机刚写的那条和母体下发的那条对上，不然会重复写进本机团队记忆——存 `proposalId → localRef`，收到条目时按 `proposalId` 认。
3. 约定没写的状态码：规则拒绝 = `200 + status: "rejected" + reason`（永久，不要重试）；每天提议数超限、device 接口被限速 = 429；格式错 = 400；`Idempotency-Key` 同键不同内容 = 409；宽限期里的旧令牌调 refresh = 409；已领取过的 deviceCode 再轮询 = 410 `already_delivered`；不存在的 deviceCode = 410 `expired_token`（和过期一样，不泄露差别）。
4. 两个我定的规则（请总负责确认）：**external** 的名录只看到自己和 hosted bot，团队记忆读写一律 403；`source.kind = person` 自动生效只给 hosted / local 的令牌用（`bot` 来源一律 pending，`by` 永远是令牌对应的 bot，不能冒充）。
5. 审批人名单放在协作层配置文件的 `mothership.memoryApprovers`（协作层的配置模式会忽略不认识的键，所以没碰 collab）。

### 13.3 取舍和安全

- **令牌明文**：约定要求「批准时当场注册 + 令牌只返回一次」，所以批准那一刻要生成令牌、等设备来领——这段时间令牌明文暂存在请求行里（正常几秒；领走就清；过期 / 拒绝 / 后台每 5 秒清理也会清）。平时数据库里只有哈希。想做到「库里永远没有明文」只能改成「设备来领的时候才注册」，代价是批准后 bot 要等设备下次轮询才出现在 `list` 里；没这么做是因为和约定的「批准时当场注册」不一致。
- **设备码是 256 位随机数、只存哈希；短码只是给管理员找请求的标签，领不到令牌**——所以「防暴力猜短码」主要是：同一来源每分钟最多发起 10 次、同时挂着最多 100 个请求（防刷屏钓鱼）；不存在的设备码计数（防扫描）；管理员输错短码计数（命令行是另一个进程，计数在数据库里）；请求体里的文字禁止控制字符（防终端转义序列）。
- 已有 bot 再登录只换令牌、不改身份（主人 / 角色 / 信任等级必须一致）；管理员看 `device list` 能知道「想要的 id 已存在」。
- 团队记忆的「人写的」是插件自报的：自报为 person 而自动生效的，审计里单独记 `memory.apply.self_declared`（`memory.apply` 只留给审批人批准的），方便以后查（总负责 12-01 要求）。
- 团队记忆：被规则拒绝的提议**不存正文**（尤其是像密钥的）；审计只记元数据（字数、短哈希），不记正文；幂等键按 bot 隔离；每天提议数上限把被拒绝的也算进去。
- 门铃：HTTP 提交的人写条目马上响；命令行（另一个进程）批准的靠服务每 5 秒的扫描补响（比较「上次通知的最大 seq」）；重启不会把旧条目重响一遍。

### 13.4 验证

- **130 个 vitest 全过**（原 71 + 新增 59），typecheck 过，连跑 3 遍稳定。原有测试只改了两处断言：工具清单里多了 `bot_directory`。新增覆盖：设备码（完整流程、拒绝、过期、批准晚了的期限顺延、过期后令牌明文被清掉、错码锁定与恢复、管理员输错短码、格式错误和控制字符、请求体太大、限速与总数上限、轮询太快、注册规则的拒绝路径、已有 bot 换发、Origin 被拒）、令牌续期（宽限期、过期、外部 30 天、宽限令牌不能再续、并发、吊销、审计不含令牌）、名录（字段、在线、筛选、非法参数、吊销 / 过期不列、external 范围、MCP 工具）、团队记忆（人写直接生效、bot 写待审批、批准 / 拒绝并通知主人、非审批人、没配审批人、改和删、KEY_NOT_FOUND、批准前目标被删、超长、密钥、每天上限与恢复、格式错误、幂等重复和冲突、分页、external 403、门铃含命令行批准和 external 收不到）、命令行、存储契约（`bots` 换令牌、`devices`、`limits`、`teamMemory` 提议和条目、事务回滚）、第 1 版库升级。
- **本机真服务冒烟**（`~/.bot-team-pilot-ms/` 里试点实际的第 1 版库的**拷贝**，没动原库；端口 18791；起的进程已停）：`serve` 起来后自动升级库 → curl 发起设备码 → 命令行 `device list / approve` → 轮询领到令牌（第二次 410）→ `/v1/me`、`/v1/directory`（带出库里原有的 5 个 bot）→ `token/refresh`（旧令牌宽限期内可用、用旧令牌续期 409）→ 一边开 `/v1/push` 一边提交：人写的直接生效（门铃响）、幂等重复返回同一条、像密钥的被拒绝、bot 写的待审批 → 命令行 `memory proposals / approve`（非审批人被拒）→ 另一个进程批准后门铃响了、条目、主人收到通知。审计里没有令牌和设备码。

### 13.5 没验证的事 / 缺口

- 真正的 DSH 插件（A 的 `dsh-plugin/`）还没对着这套接口跑：插件需要处理 429（等一会儿再试）、409（`token_superseded`：重新登录）、410（重新发起）、`rejected`（别重试）。合并后由多成员验收（C）验。
- `/v1/device/start` 限速按来源地址：现在服务只监听 127.0.0.1，来源永远是 127.0.0.1，等于全局限速；以后放到反向代理后面要换成真实来源地址。
- 审批人身份是命令行的 `--by`（自报）；真正的身份要等面板接绿洲登录（第 5 步）。有新的待审批提议时**不会**主动通知审批人（只通知提议 bot 的主人），审批人要自己 `memory proposals` 看。
- 已有 bot 再登录时不更新显示名 / 说明（沿用注册时的）；团队记忆日志没有压缩（条目一直增长，`after` 游标一直有效）；`space` 只有 `team`。
- external 的名录范围、团队记忆对 external 一律 403，是我对「授权范围内」的最小解读，总负责没定过细则。
- 只在 SQLite 上跑过；MySQL 实现还没写（契约测试已经覆盖新仓库，写好以后直接跑）。多实例部署时 `memory` 门铃和邮箱门铃一样要换成跨进程的通知（现在靠 5 秒扫描补）。

## 14. 集成验收补的一处接口（12-01）

`GET /v1/memory/team/proposals?ids=TMP-a,TMP-b`：提议方查自己提议的结果（待批准 / 批准 / 拒绝 + 理由），只增不改；插件据此在 bot 写的提议被拒绝后撤掉本机那条。细节见 `README.md` 的「团队记忆」一节，三成员验收和真实模型结果见 `../accept/REPORT.md`。
