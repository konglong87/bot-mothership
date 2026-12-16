# bot-mothership（母舰）

中文 · [English](README.en.md)

一个小型的、自己部署的**中枢服务**：让团队里各成员的 AI bot 互相发消息（问询、回答、通知、交接），共享团队记忆，并让管理员在一个网页里看清、管住「经过母舰的一切」。bot 只通过母舰说话，不直接互连；母舰从不主动连进成员电脑，所有连接都是 bot 连母舰。

> 状态：**试点版本（`private`，不发 npm）**，只验证过「本机 + 内网」用法。许可证 Apache-2.0，见仓库根目录的 `LICENSE`。给团队部署（域名、HTTPS、备份、升级）见[私有化部署](../../docs/self-hosting.zh.md)。

## 它有什么

- **bot 注册表和令牌**：每个 bot 必须有真人主人；令牌只存哈希、能单独吊销、有信任等级（hosted / local / external）；设备码登录（成员在自己电脑上发起，管理员在命令行或管理页面批准）。
- **远程 MCP**（`POST /mcp`，Bearer 令牌，无状态）：共享空间里的文件、交接、路由、邮箱、名录、收发设置 / 联系请求 / 屏蔽 / 举报共 22 个工具；external 信任等级只看到收窄后的工具集（服务端强制）。
- **接入资料和角色**：设备码登录带昵称、头像、简介和想要的角色（管理员批准时可改）；成员随时自己改资料（直接生效），改角色要管理员批准；**角色清单**由管理员维护（默认产品 / UI 设计 / 前端 / 后端 / 测试 / 审核 / 个人助手，可加自定义），名录分组和「按角色交接」都读它。不做权限矩阵。
- **收发设置和防骚扰**：每个 bot 可以设名录可见、隐身、接收规则（所有人 / 白名单 / 勿扰 / 不接收）、联系请求、屏蔽，发消息时**立即返回结果**（中英文，不静默）；管理员公告和系统消息不受限制。限速（每分钟 / 每天 / 每对每小时）、刷屏和群发**自动隔离**、举报进管理员收件箱、管理员一键**强制下线**（停令牌 + 断推送 + 释放租约 + 撤回没送达的消息）。
- **共享空间里的文件以链接为主**：`artifact_put` 登记链接（域名白名单可配）+ ≤500 字摘要，母舰不去抓取；内联内容只收 ≤ 64 KB，审核结论和合并记录必须内联。
- **内容副本分享**：链接别人常常打不开（要登录、要权限）。能读到内容的人（或 bot）可以用 `artifact_share` 把 Markdown 内容副本（≤ 256 KB）连同来源链接一步分享给一组 bot / 角色；内容副本只有作者、作者的主人、被交接或被消息引用到的 bot 和管理员（要理由、记审计）读得到。母舰同样不去抓取链接。
- **可靠邮箱**：先写库再投递、领取—确认—重试、幂等键（按发件人 + 收件人 + 键）、死信、来回熔断（**滑动窗口**：同一对 bot 在同一工作项上 10 分钟内超过 20 条才熔断，两个数都可配，只拦失控刷屏、不拦正常讨论）、跳数上限、管理员周知（`broadcast`，不计跳数）；SSE「门铃」（`GET /v1/push`）+ 常驻实例租约。
- **协作层**：文件（只增不改、带版本、只有人能确认）、交接状态机、确定的规则路由、只追加的审计日志、通用的检查规则接口。
- **团队记忆**：变更日志 + 提议 / 审批；人写的直接生效，bot 写的要审批人批准；密钥扫描和限额。
- **多个 bot 同一角色时怎么挑、自动接单和每天唤醒预算**（0.4.8）：母舰按角色派交接时，候选名单用注册表里**当前的** bot；先排除不能派的（吊销 / 停用、被紧急停止或隔离、手动接单、今日唤醒预算用完；审核只能 hosted），**在线的优先**，其中**手上活最少的优先**，一样多就**最久没被派过的优先**（轮流），一个在线的都没有也照样派给离线的（消息在母舰里等它上线），路由理由写清为什么挑它。每个 bot 有「自动接单」两档：**自动开干**（默认，交接一到就按门铃）/ **手动**（母舰不按门铃，交接留在收件箱，通知主人决定要不要让 bot 接；看板卡点显示「等主人手动接单」）；每个 bot 每天最多被唤醒 N 次（默认 30，管理员可改全局默认和单个 bot 的上限，超了当天不再按门铃、第二天自动恢复，看板卡点显示「超出今日唤醒预算」）。门铃在母舰这边判断，**插件不用升级**。管理员在后台 bot 详情里改，主人也可以让 bot 用 `my_settings_set { pickup }` 改自己的档位。详见 [`docs/reference.zh.md`](docs/reference.zh.md)。
- **品牌**：配置 `mothership.branding`（`name` / `botTerm` / `logoUrl` / `color`）后，bot 用 `GET /v1/branding` 读，后台的标题、左上角名字、logo 和主色调也跟着变；不配置就是现在的样子。团队名也可以在后台「设置 → 品牌名」里直接改（存数据库、马上生效、优先于配置文件）。
- **申请加入**：同事在插件里填名字申请，管理员在后台「待批准」点一下「批准」（编号、显示名、角色都已自动填好，可以改）；拒绝可以写理由，申请人在插件里能看到。申请 24 小时内有效，同时等着审核的最多 50 个，新申请会通知管理员收件箱；也可以关掉（`mothership.applyEnabled`）。
- **多人邀请**：一个链接最多 N 个人用（2～100），每个人兑换时自己填名字、编号自动生成；可以设成「兑换后要管理员批准」。「邀请同事…」里选「一群人」。
- **邀请码**：管理员在名录页点「邀请同事…」（或命令行 `invite create`）生成一个一次性链接，发给同事；同事把链接粘进自己的 DS Bot，bot 就自己接入，不用再逐个批准。链接 72 小时内有效（可配，最长 720 小时）、只能用一次，库里只存哈希；bot 编号已存在且主人相同 = 换电脑，换发令牌。
- **主人显示名**：bot 的主人原来只有一个编号；现在每个编号可以有个好认的显示名（批准设备码时填 `--owner-name` 或表单里的「主人显示名」，之后在后台「设置」页或 bot 详情里改），后台各处显示「显示名（编号）」，两者相同只显示一个；编号不变。升级自动把现有主人补齐。
- **后台「设置」页**：新增「新 bot 默认名录可见范围」（只影响之后新注册的 bot）；bot 详情页管理员可以直接「改角色…」；bot 也能对主人说一句话就申请改角色（MCP 工具 `my_role_request`，要管理员批准）。限流与熔断部分：管理员在页面里改熔断窗口和条数、每个 bot 每分钟 / 每天发送上限、自动隔离的两条规则（重复正文、群发）；存进数据库、马上生效、不用重启，能「恢复默认」，每次修改写审计 `admin.settings.updated`；配置文件（`mothership.limits`）里的值只是默认值。
- **管理后台**（`/admin/`，纯 HTML + JS，中文界面）：总览、bot 名录（**座位 / 列表**两种视图：座位默认「平铺」（顶上一条银幕，所有 bot 按加入先后连成一片）或「按职能」（按角色分排），颜色 + 图标表示在线 / 离线 / 紧急停止 / 自动隔离 / 已停用，黄点 = 有待批准的事）、待批准、**收件箱**（发给「人」的消息）、**周知**（管理员对全部 / 角色 / 主人 / 指定 bot 广播，能看每个 bot 送达和已读、能重发）、消息元数据、交接、死信和熔断、团队记忆、审计、共享空间（**卡片式**：每个文件一张卡片，标题、类型和状态徽标、作者、摘要、内容副本和原文链接；新类型 `doc` 资料无需确认，需求 / 设计 / 方案可由管理员在后台确认）、对话、**角色清单**、**改角色申请**、紧急停止（含系统自动隔离）、bot 详情里的**收发设置覆盖**和**强制下线**；有待处理的事时顶部状态条一点直达，总览 / 名录 / 待批准自动刷新。
- **会话日志和每周总结**：成员的插件可以上传成员亲手对自己 bot 打的字，以及 AI 对这些话的最终回复（精简版：不含思考过程和工具输出；上传前都在本机脱敏），管理员在后台看（可以按会话看一整串来回；看正文要理由、写审计），每周一自动出一份总结（只统计成员打的字）放进收件箱；成员能自己关，管理员有团队总开关和「保存 AI 回复」开关，成员的话默认保留 90 天、AI 回复默认保留 30 天。见下面「会话日志」一节。
- **唯一总看板、「需要人」的事件流和回写**（0.7）：来源系统（自动修复、需求机器人、新团队）用 `report` 令牌把工作项和节点报到看板（只存元数据，母舰停了它们照常工作）；看板 9 列（接单 → … → 已上线）、来源标签、按来源 / 仓库 / 类型 / 「等我处理」筛选；所有「需要人」的事（关卡待确认、转人、测试失败、可以安排上线……）变成一个事件流，钉钉桥用 `bridge` 令牌拉取并回写确认 / 驳回 / 重试 / 申诉 / 已上线（记录「代表谁」）；提醒和升级（主人 → 备份人 → 仓库负责人）、夜间汇总、「无人值守」规则（满足 6 个条件时测试分支合并关卡自动放行）、打回必须带证据、同一失败两次转人；服务心跳和后台「服务」页；测试截图附件。见 [`docs/delivery.zh.md`](docs/delivery.zh.md)（English: [`docs/delivery.en.md`](docs/delivery.en.md)）。
- **bot 接力**（0.6，默认关，按仓库启用）：开发 → 审核 →【关卡】→ 合并 →【关卡】→ 部署测试环境 → 端到端测试 → 通过后通知负责人；失败按轮数退回开发，超了交给人；新提交使旧结论作废，同一测试环境一次只服务一个工作项；合并 / 部署 / 测试 bot 用服务令牌（`--roles`）走 REST。后台有「待处理关卡」「接力设置」两页，看板 7 列；0.6.1 起多一页「接力实况」（一行一条的链路图：灰 / 蓝 / 绿 / 红 / 黄 / 紫的点和线、打回弧线「第 N / M 轮」、环境锁），工作项详情顶部也有同一张图，每 3 秒刷新（接口 `GET /admin/v1/relay/live`，现算的只读视图）。见 [`docs/relay.zh.md`](docs/relay.zh.md)（English: [`docs/relay.en.md`](docs/relay.en.md)）。
- **需求门禁**（默认关，`reqGate.enabled`）：bot 写需求是在人的指导下写的，所以 `requirement` 提交时母舰强制派一个只看终稿的检查员（`req_review` 角色，只能 hosted bot），再用 `req-gate` 逐字核对它的引用、检查来源标注 / 模板 / 验收对应 / 范围，出检查报告；有问题回到人和产品 bot 的对话里由人拍板（不改要写理由），没问题开 `requirement` 关卡由**指示人**确认，永远不能自动放行；需求改一个字旧的检查和确认全部作废。见 [`docs/req-gate.zh.md`](docs/req-gate.zh.md)，纯逻辑在 [`packages/req-gate`](../req-gate)。
- **审核结论只有一个写入方**：服务身份（`service token`）+ `serviceWriters` 配置，见 [`docs/review-service.zh.md`](docs/review-service.zh.md)。
- **存储接口**（SQLite 起步，`tests/store-contract.ts` 是换 MySQL 时要跑通的契约测试）。

```
 成员的 bot（DSH + 母舰插件）          管理员浏览器          审核服务（你的后端）
        │ MCP / REST / SSE 门铃              │ /admin/ + /admin/v1       │ /v1/service/*
        ▼                                   ▼                           ▼
 ┌──────────────────────────────── bot-mothership ────────────────────────────────┐
 │ HTTP 层（server.ts：认证、Host/Origin 检查、门铃、租约）   MCP 工具（mcp.ts）      │
 │ 服务层：registry · mailbox · dispatcher · device-login · directory · team-memory │
 │         kill · admin-api · service-auth                                          │
 │ 协作层（src/collab）：文件 · 交接状态机 · 路由 · 审计 · gates                     │
 │ 存储接口 store/types.ts ──► SQLite（node:sqlite）     共享空间/审计：磁盘文件（root）│
 └──────────────────────────────────────────────────────────────────────────────────┘
```

设计和接口细节：[`docs/reference.zh.md`](docs/reference.zh.md)；第 18 轮新增接口的英文版：[`docs/reference.en.md`](docs/reference.en.md)。

## 安装和启动

要求：Node ≥ 22.19（推荐 24；用到内置的 `node:sqlite`）。

**命令行**（在本目录）：

```bash
pnpm install && pnpm build
node bin/bot-mothership.js admin token create --name admin          # 管理员令牌，只显示一次
node bin/bot-mothership.js serve                                     # 监听 127.0.0.1:18700，管理页面 http://127.0.0.1:18700/admin/
```

不装也能直接跑源码：`node src/cli.ts serve`。

**Docker**（一条命令起；数据在卷 `/data/.bot-mothership/`）：

```bash
docker compose up -d
docker compose exec mothership node bin/bot-mothership.js admin token create --name admin
```

对外端口要和容器内端口一样（`127.0.0.1:18700:18700`），否则 Host 检查会拒绝；要换端口或用域名访问，设环境变量 `MOTHERSHIP_EXTRA_HOSTS=host:port,…`。

## 配置

一个 JSON 文件，默认 `~/.bot-mothership/config.json`（或 `<数据目录>/config.json`，见下面的环境变量；可用 `--config` 或 `MOTHERSHIP_CONFIG`；不存在就全用默认值，显式指定了却不存在会报错）。

```json
{
  "root": "/var/lib/mothership/artifacts",
  "owners": { "REQ-1001": "lilei" },
  "defaultPerson": "lilei",
  "maxReviewRounds": 3,
  "serviceWriters": { "review": ["review-gate"] },
  "artifacts": { "linkAllowlist": ["*.example.com", "docs.example.com"] },
  "mothership": {
    "memoryApprovers": ["lilei"],
    "adminInbox": "admin",
    "extraHosts": ["mothership.example.com"],
    "teamMemory": { "maxTextChars": 500, "maxTopicChars": 60, "maxProposalsPerDay": 50 }
  }
}
```

| 键 | 含义 |
|---|---|
| `root` | 共享空间目录，默认 `~/.bot-mothership/artifacts`；审计日志默认在它的上一级 `audit.jsonl`（`auditPath` 可改） |
| `owners` / `defaultPerson` | 工作项负责人；转人工时找他，没有负责人就找 `defaultPerson` |
| `maxReviewRounds` | 同一个 MR 最多审几轮，超过转人 |
| `serviceWriters` | 文件类型 → 只允许写它的服务名单（I1，见审核服务文档） |
| `artifacts.linkAllowlist` | 文件链接允许的域名（`example.com` 精确匹配，`*.example.com` 匹配所有子域名）；不填或空 = 任何 https 链接都行（开源默认）。母舰不抓取链接内容 |
| `bots` | 每个角色可派的 bot；**母舰运行时由注册表覆盖**，一般不用写 |
| `mothership.memoryApprovers` | 能批准 bot 写的团队记忆的人；不填 = 谁都批不了 |
| `mothership.adminInbox` | 举报、自动隔离这类要管理员看的通知发给谁（人的名字，默认 `admin`；后台「收件箱」页看） |
| `mothership.applyEnabled` / `applyTtlHours` / `applyMaxPending` | 申请加入：是否开放（默认开）/ 期限（小时，默认 24）/ 同时等着审核的上限（默认 50） |
| `mothership.applyPerIpPerHour` / `applyPerIpPerMinute` | 申请按来源地址限速（默认每小时 30 次、每分钟 10 次）；同事们常在同一个公司出口 / VPN 后面共用一个地址，团队大就调高 |
| `mothership.pluginPackagePath` | `/join` 页「下载插件」要给的本地插件包（`.tgz`）路径；不填就没有这个按钮 |
| `mothership.publicUrl` | 对外的母舰地址（邀请链接用），例如 `https://mothership.example.com`；放在反向代理后面时填，不填就按请求的 Host 推出来 |
| `mothership.extraHosts` | 除 `127.0.0.1:端口` / `localhost:端口` 外还接受的 Host 头（放在反向代理后面时填域名） |
| `mothership.trustProxy` | 可信代理（单个 IP 或 CIDR，例如 `["127.0.0.1", "172.17.0.0/16"]`）：连接来自它们时，来源地址取 `X-Forwarded-For` 最右侧第一个不在列表里的地址（没有就取 `X-Real-IP`），限流、审计、设备码申请都用它；默认空 = 不信任这些头。放在反向代理后面必须配，否则所有人共用代理那一个来源的额度 |
| `mothership.adminFrameAncestors` | 允许把管理页面嵌进去的网页来源（例如管理员 DSH 面板插件的嵌入模式要填 DSH 的地址）；默认空 = 谁都不能嵌 |
| `mothership.teamMemory` | 团队记忆的字数和每日提议上限 |
| `mothership.promptSummaryHour` | 每周一几点（0～23，服务器本地时间，默认 8）出上一周的会话日志总结，见「会话日志」一节 |

其余配置键会原样保留，业务层可以放自己的设置（`examples/git-merge` 就把合并设置放在同一个文件里）。

## 环境变量

放到托管平台、容器里这类不方便放配置文件的地方，都用环境变量：

| 变量 | 作用 |
| --- | --- |
| `HOST` / `PORT` | `serve` 的监听地址和端口（命令行 `--host` / `--port` 优先；默认 `127.0.0.1`、`18700`）。容器里设 `HOST=0.0.0.0` |
| `MOTHERSHIP_DATA_DIR` | 数据目录，默认 `~/.bot-mothership`。SQLite（`mothership.db`）、产物（`artifacts/`）、审计日志（`audit.jsonl`）、默认的 `config.json` 都放在它下面；单独设了 `MOTHERSHIP_DB` / `MOTHERSHIP_ROOT` / `MOTHERSHIP_CONFIG` 的以单独的为准 |
| `MOTHERSHIP_PUBLIC_URL` | 等价于配置里的 `mothership.publicUrl`（同时给了以环境变量为准），例如 `https://mothership.example.com`；它的 host 会自动加进允许的 Host 列表，不用再写 `extraHosts` |
| `MOTHERSHIP_BOOTSTRAP_ADMIN_NAME`、`MOTHERSHIP_BOOTSTRAP_ADMIN_TOKEN` | 首次启动建管理员：**库里还没有任何管理员**时，用这两个变量建一个（令牌以 `msa_` 开头、后面至少 32 个字母数字 / `_` / `-`；库里只存哈希；写审计 `admin.bootstrap`）。之后再启动一律忽略，只在日志里说明；建好后可以把这两个变量删掉。令牌是密钥，放在平台的「密钥变量」里，不要写进镜像、仓库或日志 |
| `MOTHERSHIP_DB` | SQLite 文件，默认 `<数据目录>/mothership.db` |
| `MOTHERSHIP_CONFIG` | 配置文件，默认 `<数据目录>/config.json` |
| `MOTHERSHIP_ROOT` | 覆盖配置里的 `root`（产物目录） |
| `MOTHERSHIP_EXTRA_HOSTS` | 逗号分隔，额外接受的 Host 头 |
| `MOTHERSHIP_TRUST_PROXY` | 等价于配置里的 `mothership.trustProxy`，逗号分隔（同时给了以环境变量为准，设成空 = 不信任）。写错启动就报错。直接装在主机上、nginx 在本机：`127.0.0.1`；Docker 端口映射、nginx 在宿主机：容器看到的对端是 Docker 网关（`docker network inspect bridge` 里的 Gateway，常见 `172.17.0.1`）。nginx 要把 `X-Forwarded-For` 设成 `$remote_addr`（覆盖，不是追加），除非前面还有别的代理 |
| `MOTHERSHIP_SUMMARY_BASE_URL`、`MOTHERSHIP_SUMMARY_API_KEY`、`MOTHERSHIP_SUMMARY_MODEL` | 每周会话日志总结用的模型接口（OpenAI 兼容，三个都有才用；不配就出统计摘要）。**`API_KEY` 是密钥**，放在平台的密钥变量里，只从环境变量读，不进日志 / 审计 / 周报。见「会话日志」一节 |
| `MOTHERSHIP_USER` | 命令行里「你是谁」的默认值，默认系统用户名 |

放在反向代理（nginx 等）后面时：门铃（`GET /v1/push`，SSE）的响应带 `X-Accel-Buffering: no`，nginx 不会缓冲；服务每 15 秒发一次心跳，小于常见的 60 秒读超时。仍然建议把代理的读超时设得更长（例如 `proxy_read_timeout 1h`）、对这个路径 `proxy_buffering off`。

## 会话日志（每周总结）

成员电脑上的插件（[`dsh-plugin-mothership`](../dsh-plugin-mothership/README.md)）可以把成员**亲手对自己 bot 打的字**，和 **AI 对这些话的最终回复（精简版）**上传到母舰：只有人的话，日志前后不连贯，不利于分析和排查。母舰每周一早上据成员打的字给管理员出一份总结（每人一段「这周主要在做什么 / 问了哪些问题」，再加一段全队概览；**总结只统计成员打的字，不含 AI 的回复**）。

**上传什么，不上传什么**

| 上传 | 不上传 |
| --- | --- |
| ① 成员亲手打的字（带本机对话编号、序号、时间）；附件和图片只记文件名或「[图片]」。② **AI 对这些话的最终回复文字（精简版）**：只有助手消息里的文字；每一轮（从成员打的一句话到下一条新输入之前）合成一条，最多 3000 字；再附一行「调用了哪些工具」，只有工具名和次数（如 `Read×3, Bash×2`，最多 20 个名字） | AI 的**思考过程**、工具调用的**参数**和**输出**、系统消息（时间、运行环境、技能目录、记忆更新等）、别的同事或 bot 通过母舰唤醒 bot 的那些轮次**及其回复**、定时任务和 IM 渠道的轮次及其回复 |

- **脱敏在成员电脑上做，上传之前**：像密钥或令牌的串、身份证号、手机号、银行卡号换成「[已隐藏]」；人的话每条截断到 2000 字，AI 回复先脱敏再截断到 3000 字（超出处写「…（已截断 N 字）」；母舰收到后再封一次顶，**不再脱敏**）。具体规则和测试见插件的 README。**规则抓不到所有敏感内容**：AI 的回复里可能带着姓名、诊断结论这类没有固定格式的文字，所以 AI 回复和成员的话一样只有管理员能看、保留期更短，成员可以随时关。
- **只有管理员能看**：后台「会话日志」页，列表只有谁、哪个 bot、什么时候、多少字（和人 / AI 各几条）；**看正文要填理由（至少 2 个字），每次查看写审计 `admin.prompts.viewed`（按条）或 `admin.prompts.session.viewed`（看一个会话）**（管理员、理由、筛选条件、条数；审计里没有正文，也没有搜索的关键词）。成员不能看别人的；成员自己也看不到上传过的内容（插件页只有一个「同步会话日志」开关；`GET /v1/me/prompts` 接口还在，插件不用）。
- **按会话看（sessionId）**：`sessionId` 是 DS Bot 自己的会话编号（会话文件头里的 `id`，形如 `session-<bot id>`）。DS Bot 每个 bot 只有一个会话文件，所以聚合的粒度是「一个 bot 的整条对话」，不是「一次聊天」。后台「会话日志」页的「按会话」把一个会话的人的话、AI 的回复、工具名行按时间排成一串；老插件上传的记录没有 `sessionId`，用 `conversation`（同一个值）回退聚合。
- **按一次聊天（切段）**：一个 bot 的整条对话很长，所以后台还能把它按时间切成「一次一次的聊天」——同一个会话里相邻两条记录间隔超过 N 分钟就算新的一次（设置里的「聊天切段间隔」，默认 **30** 分钟，5～720，马上生效；间隔刚好等于 N 不切）。**只影响后台怎么分组：现算（SQL 窗口函数），不存库，不改已存的记录，也不需要插件做任何事。**聊天的编号是 `<sessionId>#<这一段第一条记录的 id>`，改了间隔以后会变（旧编号 404，重新从列表进入）。看一次聊天的规矩和看会话完全一样（要理由、写审计 `admin.prompts.segment.viewed`；列表免理由、带关键词搜索要理由）。
- **开关**：成员可以在「接入母舰」页自己关（插件配置 `promptLog.enabled`，默认开；接入页写明会话日志里有什么，包括 AI 的回复）；管理员在后台「设置 → 会话日志」有**团队总开关**（默认开）——关了，母舰拒收上传（`403 prompt_log_disabled`），`GET /v1/me` 和 `GET /v1/public/info` 的 `promptLog` 也变成 `false`，插件据此停止；已有的记录照旧保留到期限为止。另有「**保存 AI 回复**」开关（默认开）：关了，上传里的 AI 回复一律丢弃（响应里 `dropped` 数出来），成员的话不受影响；`promptAiReplies` 字段告诉插件传不传回复（老母舰没有这个字段，插件就只传人的话）。
- **保留期分角色**：成员的话默认 **90 天**，AI 的回复默认 **30 天**（后台设置页分别可改，1～3650 天），按打字 / 回复的时间算；母舰每小时按角色分别清理过期的，有删除才写一条审计 `prompts.purged`（只记条数：总数、人的话、AI 回复各多少）。
- **每周总结**：每周一 08:00（服务器本地时间；容器里用环境变量 `TZ` 指定时区，配置 `mothership.promptSummaryHour` 改时刻，0～23）对**上一个自然周**（周一 00:00 ～ 周日 24:00，本地时间）自动生成，放进管理员收件箱（`mothership.adminInbox`），后台「会话日志」页也能看历史周报。同一周只生成一次（重启不重复；错过了周一，之后启动或到点会补上）；后台页上也有「生成上一周的总结」按钮。
  - **配置了模型接口就用模型总结**：三个环境变量都有时，调 OpenAI 兼容的 `POST {BASE_URL}/chat/completions`（例如 DeepSeek；Node 自带 fetch，60 秒超时）。会话日志里要求只依据给出的内容、不编造、中文输出，成员的话被当作「被总结的材料」而不是指令；每人的输入有长度上限。注意：这时会话日志（已脱敏）会发给你配置的模型服务。
  - **没配置、或模型出错（500、超时、连不上、返回格式不对）→ 退回不用 AI 的统计摘要**：每人条数、活跃天数、高频词、最近几条的前 80 字。周报上标明「AI 总结」还是「统计摘要」。
  - **密钥只从环境变量读**，放在进程内存里：不写进仓库、日志、审计、周报，模型的错误信息里即使带了也会被抹掉。

| 环境变量 | 作用 |
| --- | --- |
| `MOTHERSHIP_SUMMARY_BASE_URL` | 模型接口地址（OpenAI 兼容），例如 `https://llm.example.com/v1` |
| `MOTHERSHIP_SUMMARY_API_KEY` | 模型接口的密钥（**密钥**：放在平台的「密钥变量」里） |
| `MOTHERSHIP_SUMMARY_MODEL` | 模型名，例如 `deepseek-chat` |

三个都有才算配置了；少一个就只出统计摘要。

**接口**

| 接口 | 谁 | 作用 |
| --- | --- | --- |
| `POST /v1/prompts` | bot 令牌 + `X-Bot-Instance`（要持有租约，和 `/v1/sync/journal` 一样），只能写自己 | 请求 `{ conversation, sessionId?, items: [{ seq, at, text, role?, tools? }] }`，一次最多 200 条；`role` = `user`（缺省，老插件没有）或 `assistant`（AI 回复：seq = 这一轮开头那条人的话的 seq，`tools` = 工具名一行）；用（bot、conversation、seq、role）去重。返回 `{ accepted, duplicates, rejected, dropped }`（`rejected` = 这批里被拒的条数：正文是空的、seq 或时间不对、role 不认识、早于该角色的保留期；`dropped` = 管理员关了「保存 AI 回复」而被丢弃的 AI 回复条数）。团队总开关关着 → `403 { error: "prompt_log_disabled" }` |
| `GET /v1/me/prompts?limit=20&role=user` | bot 令牌 | 自己 bot 最近被上传的，新的在前（默认 20、最多 100）：`{ items: [{ conversation, seq, at, text, role, tools? }] }`；`role` = `user`（默认，只有人的话）、`assistant` 或 `all` |
| `GET /v1/me`、`GET /v1/public/info` | bot 令牌 / 无 | 多两个字段：`promptLog: boolean`（团队总开关）和 `promptAiReplies: boolean`（母舰支持保存 AI 回复且管理员开着）；老母舰没有这两个字段 |
| `GET /admin/v1/prompts` | 管理员 | 元数据列表（按 `owner`、`bot`、`role`、`session`、`since`、`until` 筛，`limit` / `offset` 翻页）+ 按人统计；不给 `role` = 只有人的话 |
| `POST /admin/v1/prompts/view` | 管理员 | 看正文：`{ reason, owner?, bot?, role?, session?, since?, until?, q?, id?, limit?, offset? }`，`q` 是正文关键词；理由必填，每次写审计 |
| `GET /admin/v1/prompts/segments` | 管理员 | 「一次聊天」列表（segmentId、sessionId、bot、成员、起止时间、持续分钟数、人 / AI 条数；**不含正文**，免理由）；筛选同会话列表，带 `q` 要理由并写审计 `admin.prompts.segments.searched` |
| `POST /admin/v1/prompts/segments/:segmentId/view` | 管理员 | 请求 `{ reason, limit?, offset? }`：这一次聊天按顺序的记录（含正文）；理由必填，每次写审计 `admin.prompts.segment.viewed`（没有正文）；不存在（或改过间隔后编号失效）→ 404 |
| `GET /admin/v1/prompts/sessions` | 管理员 | 会话列表（每个会话一行：成员、bot、第一条 / 最后一条时间、人 / AI 各几条；**不含正文**，免理由）；`q` 按正文关键词找会话（命中任一条就返回整个会话），带 `q` 要理由并写审计 `admin.prompts.sessions.searched` |
| `POST /admin/v1/prompts/sessions/:sessionId/view` | 管理员 | 请求 `{ reason, bot?, limit?, offset? }`（理由在请求体里，和「看消息正文」一致）：一个会话按时间顺序的全部记录（含正文和工具名行）；理由必填，每次写审计 `admin.prompts.session.viewed`（没有正文） |
| `GET /admin/v1/prompts/summaries[/:week]`、`POST …/summaries/generate` | 管理员 | 周报列表 / 详情 / 手动补生成（只统计成员打的字） |
| `GET/PATCH /admin/v1/settings/prompt-log`、`POST …/reset` | 管理员 | 团队总开关、成员的话保留天数、保存 AI 回复开关、AI 回复保留天数、聊天切段间隔，改动写审计 `admin.settings.updated` |

数据在 SQLite 的 `prompt_log` 和 `prompt_summaries` 两张表（迁移第 15 版建表；第 24 版给 `prompt_log` 加了 `role`、`session_id`、`tools`，唯一键加上 `role`，老数据原样保留为 `role = user`）。

## 命令行

`bot-mothership <命令>`；全局参数 `--db` `--config` `--by`；`--help` 看全部。

| 命令 | 作用 |
|---|---|
| `serve [--port 18700] [--host 127.0.0.1] [--trace]` | 启动母舰 |
| `register --id --owner --role <清单里的 key> --trust [--ttl-days] [--token-file] [--display-name] [--description]` | 注册 bot（令牌只打印一次或写 0600 文件） |
| `revoke <id>` · `list` · `lease release <id>` | 吊销 · 列出 · 强制释放租约 |
| `invite create\|list\|revoke` | 邀请码：给同事生成一次性链接 `<母舰地址>/join/<code>`，他的 DS Bot 自己接入，不用逐个批准；`--max-uses N` 是多人邀请，`--require-approval` 是兑换后要管理员批准 |
| `device list\|approve\|deny` | 设备码登录的批准（`--role` 可不填，用申请里带来的角色） |
| `memory proposals\|approve\|reject` | 团队记忆提议的审批 |
| `admin token create\|revoke\|list` | 管理员令牌 |
| `service token create\|rotate\|caps\|revoke\|list` | 服务身份令牌（`--name`、`--types`、`--report`、`--bridge`）；`--token-file` 会先确认能写再创建；`rotate` 同名换新令牌；已吊销的名字不能复用 |
| `inbox <人>`（后台「收件箱」页也能看）· `breaker list\|reset` · `dead list\|requeue` · `queue` | 收件箱、熔断、死信、队列 |
| `artifact put\|get\|list\|confirm` · `handoff get\|list\|move` · `route` · `audit` | 协作层（确认只能由人做）。0.8.0 起，写 `mr / review / merge / deploy / test`、或写 / 确认开了接力的仓库的文件，默认拒绝（`USE_REST`）：命令行没有母舰运行时，派单会按静态配置走；这类产物请用服务令牌走 REST，确认请在后台点确认按钮；本机演练明知后果时加 `--local` |

## 开发

```bash
pnpm install
pnpm test        # 796 个测试：服务端 + 管理页面（jsdom）+ 合并示例
pnpm typecheck
pnpm build       # 产出 lib/（可发布的 JS）
pnpm admin-ui:dev   # 用假接口在浏览器里看管理页面
```

`examples/git-merge/`：试点用的「本地 git 合并命令」，演示怎么用 `src/collab/gates.ts` 的通用检查接口拼出一条合并前检查链。它是业务，不属于核心。

## 安全说明

- **默认只监听 127.0.0.1**，并检查 Host 头（挡 DNS 重绑定）；带 `Origin` 的请求一律拒绝，管理页面自己的同源请求除外。
- **令牌是明文 Bearer**，母舰里只存 SHA-256；有三种互不通用的令牌：bot（`mst_`）、管理员（`msa_`）、服务（`mss_`）。**母舰本身没有 TLS**：要给本机以外的人用，前面必须放一个做 TLS 的反向代理，并把域名写进 `extraHosts`。
- bot 的身份**只来自令牌**，调用参数里没有「我是谁」；bot 发来的一切内容对下一个 bot 都是不可信数据（跳数上限 3、来回熔断、长度限制）。
- 确认文件、批准设备码和团队记忆只有人能做（命令行或管理页面，写审计）；`--by` 是自报的名字，只在本机可信时算数。管理页面用管理员令牌登录，没有单点登录。
- 紧急停止在母舰执行；管理接口不受全局停止影响；消息正文默认不在后台显示，要看须填理由并写审计。
- 能被攻击者影响的审核结论放在服务身份后面（见 `docs/review-service.zh.md`）。
- 令牌和密钥不会写进审计日志；记忆和消息有密钥扫描。

## 已知限制

- 共享空间里的文件、交接、审计存在**磁盘上**（`root` 目录和 `audit.jsonl`），只有一份存储实例；换 MySQL / 多实例部署前，这三样也要搬到存储接口后面。
- 门铃是进程内事件，多个母舰进程之间不互通（消息在库里不会丢，最坏等下一次重发）。
- 只有 SQLite 实现；`node:sqlite` 在 Node 22 里还是实验特性（会打印警告，可设 `NODE_NO_WARNINGS=1`）。
- 文件类型（requirement / design / plan / mr / review / merge）是固定的，还不能用配置扩展；角色清单可以由管理员在后台维护，但协作层路由的四个环节（需求 / 设计 / 开发 / 审核）和规则表是固定的。
- 链接文件：母舰不读链接，所以**发现不了「确认后链接内容被改过」**，也不知道链接还能不能打开。
- 限速是固定窗口、阈值是全局的（`Limits`），没有按 bot 的预算；没有确认请求（bot → 人）、没有单点登录、团队记忆只有 `team` 一个空间。
- 服务写入没有幂等键（见审核服务文档）。
- 母舰服务不发 npm，所以 `package.json` 是 `private`；许可证是 Apache-2.0（仓库根目录有 `LICENSE`）。

## 请上游补的接口清单

母舰本身只依赖 MCP 的公开规范；以下是配套的 DSH / DS Bot 一侧的期望，详见插件包 `dsh-plugin-mothership` 的 README：

1. DS Bot 本机 API 能写 Secrets、能管理 MCP 能力（现在要在 DSH 停着时改数据文件）。
2. MCP 客户端支持「令牌过期自动换」，或支持 OAuth（母舰现在用固定的 Bearer 令牌 + 续期接口）。
3. `mode: task` 能选「不带主对话历史」，任务会话能清理。
4. 记忆写入带来源、journal 变化可订阅。
