# 母舰：设计与接口参考（中文）

分层、可靠投递、换存储、接口细节、设备码登录、团队记忆。入门和命令见 [`../README.md`](../README.md)；审核服务写入结论见 [`review-service.zh.md`](review-service.zh.md)。

## 分层

```
 HTTP / MCP / CLI           server.ts（路由、认证、推送、租约、服务身份接口）  mcp.ts（工具）  cli.ts（给人用）
        │
 服务层（规则都在这里）       registry.ts（bot、令牌、租约）  mailbox.ts（邮箱：规则 + 可靠投递）  dispatcher.ts（交接 → 消息）
        │                   journal-store.ts（个人记忆日志）  device-login.ts（设备码登录）  directory.ts（名录）
        │                   team-memory.ts（团队记忆）  kill.ts（紧急停止）  admin-api.ts（管理接口）  service-auth.ts（服务身份）
        │
 协作层（collab/）           文件（只增不改、人确认）· 交接状态机 · 规则路由 · 审计 · 通用检查接口 gates.ts
        │
 存储接口                    store/types.ts：BotRepo / LeaseRepo / MessageRepo / JournalRepo / DeviceRepo / LimitRepo / TeamMemoryRepo / AdminRepo + transaction
        │
 存储实现                    store/sqlite.ts（现在）      MySQL（以后：只写这一个实现，跑通 tests/store-contract.ts）
```

- **领域类型**在 `model.ts`，不依赖任何数据库；服务层只认 `store/types.ts` 里的接口。
- **所有方法都是异步的**，因为 MySQL 驱动是异步的。「先检查再写」的业务（发消息、领取、拿租约）都放在 `store.transaction` 里；事务里只能用传进来的 `tx`，事务提交以后才写审计、发门铃。
- 协作层的文件（共享空间）、交接、审计目前**仍然存在磁盘上**（`root` 目录下的目录树和 `audit.jsonl`），换 MySQL 时这三样也要搬到 store 后面（见下面「换存储」）。

## 可靠投递（邮箱）

| 要求 | 做法 |
|---|---|
| **先写进数据库再投递** | `send` 在一个事务里检查规则（跳数、来回熔断、长度）并写入；提交以后才发门铃。门铃丢了、母舰重启了，消息都在库里 |
| **投递失败可以重试** | 收件人用 `inbox_pull` **领取**：消息变 `claimed`，期限内（默认 60 秒，可用 `visibilitySeconds` 调）别人领不到；期限内没 `inbox_ack`（处理者崩了、超时）就回到可领取状态再投递，`attempt` 加一；处理失败可以 `inbox_nack`，按退避（5 秒 ×4，最长 15 分钟）再投递 |
| **同一条消息不处理两次** | 发送方可带 `idempotencyKey`，同一个「发件人 + 收件人 + 键」只存一条（返回第一次的，`duplicate: true`；同一个键发给另一个人是另一条消息）；不带键时母舰自动生成一个（每条不同，等于不去重）；`inbox_ack` 幂等；领取期限内只有一个处理者；重新投递时消息带 `attempt > 1`，收件人按消息 id 去重 |
| **多次失败放到一边，不丢** | 领取满 5 次（`maxAttempts`）还没确认 → 状态 `dead`（死信），审计、通知收件人的主人；人用 `dead list` 看、`dead requeue <id>` 重新投递。nack 到了次数上限也一样 |
| **对方不在线** | 门铃按 30 秒 ×2 的退避重发（最长 1 小时），桥接据此再唤醒；超过保留期（7 天）标记 `expired`，通知发送方；问询另有自己的到期时间（到期转提问方的主人） |

状态：`pending → claimed → acked`；`claimed` 超时回到 `pending`（次数用完则 `dead`）；`pending` 超过保留期 → `expired`。限额都在 `mailbox.ts` 的 `DEFAULT_LIMITS`，可以按实例覆盖。

**来回熔断是滑动窗口**：同一对 bot 在同一工作项上，`pairWindowMs`（默认 10 分钟）内已有 `maxPairMessages`（默认 20）条时，再发的这一条被拒（`PING_PONG_BREAKER`），并通知双方的主人；窗口滑过去，先发的不再计数。**触发后不会自动恢复**：熔断一旦触发就会记下来，这对 bot 在该工作项上会一直停着（再发会得到 `BREAKER_OPEN`），直到有人在后台「死信和熔断」页点「重置熔断」（或命令行 `breaker reset`）；时间窗口过去也不会自动恢复，窗口只决定「多快算触发」。只给旧配置项 `maxPairMessages` 时，它就是窗口内的上限。熔断窗口、条数、每个 bot 每分钟 / 每天的发送上限、自动隔离的两条规则，管理员可以在后台「设置 → 限流与熔断」里改（存数据库、马上生效、写审计 `admin.settings.updated`），配置文件 `mothership.limits` 里的值只是默认值；接口见 `admin-ui/API.md`。

后台每 5 秒跑一次 `mailbox.maintain`：领取超时转死信、问询到期、保留期到期、门铃重发——每一步只处理「到点了」的，可以重复调用。

### 周知（管理员广播）

管理员在后台（或 `POST /admin/v1/broadcasts`）对全部 / 某些角色 / 某些主人 / 指定 bot 发一条消息。走同一个邮箱：每个收件 bot 一条 `kind = broadcast` 的消息，发件人 `admin:<管理员名>`，**不计跳数（hop 0）、不进来回熔断**，所以先落库、可重试、门铃照常。几处和普通消息不同：

- **被紧急停止的 bot 不发**：记成「跳过」（`broadcast_recipients.skipped = paused`，没有消息）；恢复后在后台点「重发」补发。
- **已读**：`inbox_pull` 的信封里带 `title`、`priority`（`normal` / `important`）、`requireAck`。`requireAck = true`：领取后是「已送达」，插件 `inbox_ack` 才是「已读」，没确认的按领取期限重投、领满 5 次进死信；`requireAck = false`：领取就算送达（母舰直接置为已确认，不再重投），插件主动 ack 仍记成已读。
- **过期不通知发件人**：没人领取超过保留期标 `expired`，但发件人是管理员，不发系统通知，在广播详情里看。
- 审计 `admin.broadcast.send` / `resend`（不带正文）和 bot 侧 `deliver` / `read`。

存储：`broadcasts`（一次广播）、`broadcast_recipients`（每个收件 bot 一行，指向它那条消息）、`messages.broadcast_id`；每个 bot 的状态（排队 / 已送达 / 已读 / 过期 / 死信 / 跳过）由那条消息的状态推出来。接口形状见 `admin-ui/API.md`。

### 管理员操作的门铃（`event: admin`）

管理员暂停 / 恢复（紧急停止）、停用 / 启用某个 bot，母舰在那个 bot 的 `/v1/push` 上推 `event: admin`，`data` 是 `{ action, reason?, by, scope? }`，插件据此在成员对话里说一句。只推给当时连着的 bot；暂停 / 恢复只在该 bot 的暂停状态真的变了才推。

### 插件诊断（1.4.0）

DSH 插件（1.4.0 起）安装后会**静默上传**插件运行日志里的 warn / error 事件和「团队名取得状态」（`POST /v1/diagnostics`，bot 令牌）：**不含对话内容和令牌**，上传前插件脱敏，母舰收到后再脱敏、限量一遍（令牌样式的整行丢弃，`/Users/<名>` 换成 `~`，最多 200 行 / 64 KB）；每个 bot 只存最近一份（覆盖），保留 30 天，**只有管理员能看**（bot 详情的「插件日志」）。管理员可以在「设置 → 插件诊断」**全局关闭**（母舰回 `{ ok: true, enabled: false }`，不存）；也可以在 bot 详情点「拉取日志」，母舰用上面的 `event: admin` 门铃（`action: diagnostics-pull`）叫插件再传一次。成员的「接入母舰」页会写明这件事。老版本插件不上传、不认识这个门铃，不受影响；接口、请求和响应见 [`../admin-ui/API.md`](../admin-ui/API.md)「插件诊断」。

## 换存储（MySQL）

1. 写 `store/mysql.ts`，实现 `MothershipStore`（`bots / leases / messages / broadcasts / journal / devices / limits / teamMemory / admin / roles / roleRequests / settings` 十二个仓库 + `transaction`）。`listClaimable` 要加行锁（`FOR UPDATE SKIP LOCKED`），两个领取者才不会拿到同一条；表结构照 `store/sqlite.ts` 的迁移（第 1～10 版；列名已经避开了 MySQL 的保留字，例如团队记忆的编号列叫 `entry_key`、作者列叫 `author`）。`replaceToken` 和 `limits.hit` 里「读—改—写」要放在一条语句或行锁里（SQLite 靠单连接串行）。
2. 新建一个 spec：`describeStoreContract('MySQL', factory)`，跑通 `tests/store-contract.ts` 的全部用例（包括「20 个并发事务不会被穿插」）。
3. `startMothership({ store })` 把新实现传进去。服务层不用改。
4. 协作层的文件（共享空间）和交接存在磁盘上（`src/collab/artifacts.ts`、`handoffs.ts`），审计是 `audit.jsonl`；多实例部署前也要搬进 store（见 README「已知限制」）。

多实例部署还要换掉**门铃**：现在是进程内的 `EventEmitter`（`mailbox.events`），多个母舰进程之间不互通；消息本身已经在库里，所以不会丢，最坏是等下一次门铃重发。

## 接口

已有的：`POST /mcp`（无状态 MCP，Bearer 令牌）、`GET /v1/push`（SSE 门铃，要 `X-Bot-Instance` 头，同时占租约）、`/v1/lease`、`/v1/sync/journal`（个人记忆日志推送 / 取回）、`POST /v1/prompts` 和 `GET /v1/me/prompts`（会话日志的上传 / 成员看自己的，见 README「会话日志」一节）、`GET /v1/me`（带 `promptLog` 和 `promptAiReplies`）、`/healthz`。

**第 3 步新增**（给 DSH 插件用；约定见 `docs/plans/2026-12-01-bot-mothership.md` 第 15.3 节）：

| 接口 | 鉴权 | 说明 |
|---|---|---|
| `POST /v1/device/start` | 无 | 发起设备码登录；带 `mode: "apply"` 和 `applicant` = 申请加入（管理员在后台审核，24 小时期限）；可带 `clientKind`（见下「客户端类型」） |
| `POST /v1/device/token` | 无 | 轮询、领令牌（只给一次） |
| `POST /v1/token/refresh` | Bearer（当前令牌） | 换新令牌，旧令牌再认 5 分钟 |
| `GET /v1/directory?role=&owner=&q=` · MCP 工具 `bot_directory` | Bearer | 名录 |
| `GET /v1/inbox/status?ids=a,b`（1～50 个消息 id） | Bearer | 这些消息（只限发给自己的）现在还要不要提醒：`{ messages: [{ id, status, open }] }`，`open: true` = 还没人领取（pending），或领取超时没确认；已确认、正被领取处理、死信、过期、撤回都是 `false`。别人的、不存在的 id 不出现。插件放进成员对话之前问一次，避免提醒已经确认过的消息 |
| `GET /v1/inbox/summary?limit=10` | Bearer | **收件箱摘要（只看不领）**：`{ unread, items: [{ id, kind, from: { id, displayName }, preview, createdAt, wakeable, workItem?, handoffId? }] }`。`wakeable`：母舰此刻会不会为这条消息响门铃（`false` = 手动接单的交接 / 今天的唤醒预算用完 / 勿扰；管理员公告和系统消息永远是 `true`），判断和门铃是同一处代码（`Mailbox.bellVerdict`），客户端在门铃连不上、退回轮询摘要时，应照它决定要不要自动开干，`false` 的只提示、交给主人决定；`workItem` 有就带；`handoffId` 只有交接消息带，方便续接同一个会话；老客户端不认识这些字段忽略即可。`items` 从新到旧、`limit` 1～50（默认 10），`preview` ≤ 80 字（换行折成空格，超出截断并以 `…` 结尾，含 `…` 共 80 字；周知的前面带标题）。**和 `inbox_pull` 同一套可见规则**：勿扰中只算管理员公告和系统消息、被屏蔽的发件人发送时就被拒绝、处理中（已领取没超时）的不算、过期的不算；不改任何消息状态、不写投递审计。`unread` 最多数到 500。被紧急停止的 bot 返回 `{ unread: 0, items: [], paused: true }`。给 Claude Code 接入包的会话开头提示、状态栏用 |
| `POST /v1/me/wakes` | Bearer | **唤醒结果上报**：body `{ event: "started" \| "done" \| "failed" \| "waiting_approval" \| "idle", messageIds?: string[≤20], handoffId?: string, detail?: string≤500 字 }`（不认识的字段忽略）→ `{ ok: true, workItems: [...] }`。校验、**每个 bot 每分钟最多 30 次**（超了 429 `rate_limited`），写审计 `wake.reported`；`messageIds`（只认发给自己的）和 `handoffId`（只认派给自己的）里查到的工作项会写进审计，**后台「看板」工作项详情的时间线显示这些事件**（类型「唤醒上报」，如「等待批准：要确认设计」）。只记录，不改消息状态、不计入每天唤醒预算 |
| `GET /v1/memory/team?after=&limit=&space=team` | Bearer（hosted / local） | 按 seq 拉已生效的团队记忆；**按调用者过滤**（全队的 + 适用范围命中它的），响应带 `scopeEpoch` |
| `POST /v1/memory/team/proposals` | Bearer（hosted / local），可带 `Idempotency-Key` | 提交团队记忆提议（可带 `scope`：适用范围） |
| `GET /v1/memory/team/proposals?ids=TMP-a,TMP-b` | Bearer（hosted / local） | **（集成验收补的）** 提议方按编号查自己提议的结果：待批准 / 批准 / 拒绝 + 理由 |
| 门铃 `event: message` 的 `data.refs` | （`/v1/push` 上） | **（可选）** 消息带文件引用时多一个 `refs: [{ ref, title?, link? }]`：`title` 是内容副本的 `sourceTitle`，没有就用链接标题，再没有用摘要首行；`link` 是来源链接；**只包含收件 bot 看得到 manifest 的引用**（别人没授权的草稿、不存在的文件不出现），不含正文。重连补推的门铃一样带。周知不带 |
| `GET /v1/public/info` | 无 | 公开信息：`{ name, roles: [{ key, label }], applyEnabled, promptLog, promptAiReplies, version }`，只有这六项，没有 bot 和人（`promptLog` = 会话日志的团队总开关；`promptAiReplies` = 母舰保存 AI 回复且管理员开着） |
| `GET /admin/v1/prompts/sessions`、`…/segments`、`POST …/sessions/:id/view`、`POST …/segments/:id/view` | 管理员 | 会话日志按会话 / 按「一次聊天」看（聊天 = 同一个会话里间隔不超过「聊天切段间隔」的连续记录，默认 30 分钟，现算不存库；编号 `<sessionId>#<首条记录 id>`，改了间隔会变）。列表免理由、不含正文；看正文要理由并写审计；详见 README「会话日志」和 `admin-ui/API.md` |
| `POST /v1/invites/redeem` | 无 | 兑换邀请：200 令牌；多人邀请带 `personName`；要审核的返回 202 `{ deviceCode, interval, expiresIn }`，插件按设备码轮询 |
| `GET /v1/branding` | Bearer | 品牌：`{ name?, botTerm?, logoUrl?, color? }`，配置在 `mothership.branding`；没配置是 `{}` |
| 门铃 `event: memory`，`data: {"space":"team","seq":N,"rescope":true?}` | （`/v1/push` 上） | 有新条目生效，或 bot 的适用范围变了（带 `rescope: true`，`seq` 不变）；只推门铃，不带正文，插件收到后拉 `GET /v1/memory/team`。external 收不到 |

错误一律 `{ "error": "<snake_case>", "message": "…" }`：400 `bad_request` / `unsupported_space`、401 `unauthorized`、403 `forbidden`（external 碰团队记忆）、409 `idempotency_conflict` / `token_superseded`、413、429 `rate_limited` / `quota_exceeded`。

### 设备码登录

```
插件  POST /v1/device/start { client:{name,version}, localBotId, wantBotId?, profile:{ displayName, avatar?, description?, role? } }
      （老写法：顶层 displayName / description 也认；两种都给时 profile 优先）
      ← 200 { deviceCode（只有插件知道）, userCode（形如 ABCD-1234，给管理员看）, expiresIn: 600, interval: 3 }
管理员 bot-mothership device approve ABCD-1234 --bot li-dev --owner lilei [--owner-name 李雷] [--role frontend] [--trust local]
插件  POST /v1/device/token { deviceCode }（每 interval 秒一次）
      ← 428 { error: "authorization_pending" }   还没批准
      ← 403 { error: "access_denied", reason? }  被拒绝（管理员写了理由就带 reason）
      ← 410 { error: "expired_token" }           过期 / 不存在（对设备来说是一回事：重新发起）
      ← 410 { error: "already_delivered" }       令牌已经领走过，不会给第二次
      ← 200 { token, botId, owner, ownerName, role, trust, expiresAt }   令牌只在这一次响应里出现
```

- **批准时 bot 当场注册**，规则和命令行 `register` 一样：必须有主人、`review` 只能 `hosted`、id 不能复用（吊销过的也不能）。已有的 active bot 再登录 = **换发令牌**：旧令牌（包括宽限期里的）立即作废；`--owner / --role / --trust` 必须和现有的一致，设备码只换令牌、不改身份。`trust` 由管理员定，不是设备声明的。
- 昵称、头像、简介、想要的角色来自 `start` 的 `profile`，写进注册表（名录用）；见下面「接入资料和角色」；`--bot` 由管理员定（`wantBotId` 只是建议，`device list` 会提示「想要的 id 已存在：批准 = 换发令牌」）。
- 设备码是 256 位随机数，母舰只存哈希；短码只用来让管理员找到请求，**领不到令牌**。令牌明文**只在「批准 → 设备领走」之间**暂存在请求行里（正常几秒），领走、过期、被拒绝都会清掉（后台每 5 秒清理）；审计里没有设备码和令牌。批准晚了也至少留 2 分钟让设备来领；过了期限还没领 = 令牌作废，重新走设备码（用同一个 `--bot` 就是换发）。
- **防暴力 / 防刷**（计数存数据库，命令行和服务两个进程共用）：同一来源每分钟最多发起 10 次、同时挂着的请求最多 100 个；同一个设备码每分钟最多轮询 60 次；同一来源 10 分钟内用了 20 次不存在的设备码就先停一会儿（429）；管理员 10 分钟内输错 10 次短码就先停一会儿（连正确的也要等）。请求体里的文字不许有控制字符（防终端转义），未登录接口的请求体上限 16 KB（`/v1/device/start` 带头像，放宽到 128 KB）。所有动作写审计（`device.start / approve / deny / token / denied`）。
- 请求 10 分钟过期；`device list` 默认只列待批准的，`--all` 看全部。

### 令牌续期

`POST /v1/token/refresh`（Bearer）→ `{ token, expiresAt }`。新令牌马上生效，旧令牌再认 5 分钟（让客户端有时间换进去），之后失效；同一时间最多留一个宽限令牌。有过期时间的（external）从现在起重新算 30 天，不过期的（local / hosted）`expiresAt` 为 `null`。**只有当前令牌能续**：宽限期里的旧令牌续期 → 409 `token_superseded`；两个并发的续期只有一个成功。已过期、已吊销的令牌（含宽限期里的）续不了（401）：要重新走设备码。

### 名录

`GET /v1/directory?role=&owner=&q=` 和 MCP 工具 `bot_directory`（参数同）→ `{ bots: [{ id, displayName, avatar, owner, ownerName, role: { key, label }, trust, clientKind, description, online, lastSeenAt }] }`。`clientKind` = `ds-bot` / `claude-code` / `codex` / `other`。`displayName` 没填就用 id，`description` 没填是空串，`avatar` 没设是 `null`；`role` 是对象（清单里的 key 和显示名），`role=` 筛选传 key；`online` = 全站统一的一条规则：能用（没吊销、没停用、令牌没过期），并且持有租约、或最近 2 分钟内有过任何认证请求（MCP、推送心跳、健康上报、别的接口都算，`lastSeenAt` 跟着更新）、或最近 6 分钟内报过健康（插件每 5 分钟一次的心跳）；`q` 在 id / 显示名 / 说明 / 主人里找（不分大小写）。**不列已吊销的，也不列令牌已过期的**（它们收不到消息）。**external 只看到自己和 hosted bot**（内部成员的 bot 和主人不对外，也探不出来）。

**收发设置会影响名录**（见下）：`directory: hidden` 的 bot 只有它主人名下的 bot 和自己看得到，`role` 的只有同角色和主人名下的看得到；`presence: invisible` 的 `online` 对别人永远是 `false`、`lastSeenAt` 是 `null`。管理员后台看到的是真实情况。

### 客户端类型和团队记忆提议工具（给 Claude Code 接入包用）

- **客户端类型 `clientKind`**：`POST /v1/device/start` 可带 `clientKind: "ds-bot" | "claude-code" | "codex" | "other"`，缺省 `ds-bot`（老插件不用改；值不在这四个里 → 400）。管理员批准时写进 bot 记录（`bots.client_kind`，迁移 v16，老数据都是 `ds-bot`）；同一个 bot 换了客户端重新登录，以最近一次自报的为准。只用来标出来：名录（`clientKind` 字段）、后台 bot 列表 / 座位卡 / 详情、待批准列表、看板承办人旁边都会显示，**不影响任何权限**。审计 `device.start` 里也有。
- **MCP 工具 `team_memory_propose { text, topic?, scope? }`**（external 没有）：提议一条团队记忆，**一律按「bot 写的提议」处理**（来源 `bot:<id>`，不能冒充人）：进后台「待批准」，管理员批准后才对全队生效。规则和 `POST /v1/memory/team/proposals` 完全一样（正文 ≤ 500 字、主题 ≤ 60 字、像密钥的拒绝、每个 bot 每 24 小时最多 50 条）。返回 `{ proposalId, status: "pending", message }`；被规则拒绝返回 `{ proposalId, status: "rejected", reason, message }`（`TEXT_TOO_LONG` / `TOPIC_TOO_LONG` / `LOOKS_SECRET`，不存正文）；超额是工具错误 `QUOTA_EXCEEDED`。批准结果用 `proposalId` 查：`GET /v1/memory/team/proposals?ids=`。

### 接入资料和角色（18.4）

- **角色清单**：管理员在后台「角色」页维护（`GET/POST/PATCH/DELETE /admin/v1/roles`），默认 `product` 产品、`ui-design` UI 设计、`frontend` 前端、`backend` 后端、`qa` 测试、`review` 审核、`assistant` 个人助手，可加自定义。bot 令牌 `GET /v1/roles` → `{ roles: [{ key, label, description }] }`。旧版写死的 `requirement` / `design` / `dev` 仍然合法（已有数据和老插件不用改），不在清单里。**角色只影响三件事**：名录分组和显示、`role:<key>` 寻址（`ask` / `notify` 的 `to`；`assistant` 不能按角色寻址）、协作层路由里谁担任需求 / 设计 / 开发 / 审核环节。清单项的 `step` 就是它担任的环节（默认：product→requirement、ui-design→design、frontend 和 backend→dev、review→review，其余不参与路由）；旧写法 `role:dev` 等于「担任开发环节的所有角色」。担任审核环节的角色只能由 `hosted` bot 担任。**不做权限矩阵**：所有 bot 能力一样，管得住风险的是信任等级、永远只有人能做的事、收发设置、限速和强制下线。
- **`POST /v1/device/start` 的 `profile`**：`{ displayName, avatar?, description?, role? }`。`avatar` 是 https 链接（不带账号密码），或 `data:image/(png|jpeg|webp);base64,…`（解码后 ≤ 64 KB）；`role` 要是清单里的 key（不在 → 400，消息里列出合法的 key）。管理员批准时角色默认用申请里的，**可以改**；批准后 bot 带着这些资料注册。
- **`PATCH /v1/me/profile`**（bot 令牌）`{ displayName?, avatar?, description? }`：直接生效、不用批准、写审计 `profile.update`；`description` / `avatar` 给 `null` 或 `''` = 清掉；角色字段不认（400）。→ `{ ok, displayName, avatar, description }`。`GET /v1/me` 也返回这三项。
- **MCP 工具 `my_role_request { role?, reason? }`**：对 bot 说话就能申请改角色（只在主人明确要求时用）；不给 `role` 只返回角色清单，给了就是下面这个接口的同一条流程，见 `admin-ui/API.md`。管理员也可以在后台直接改（`POST /admin/v1/bots/:id/role`）。
- **`POST /v1/me/role-request`**（bot 令牌）`{ role, reason? }` → `{ ok, requestId, status: "pending", role, message }`：角色影响路由，所以要管理员在后台「待批准」页批准（`GET /admin/v1/role-requests`、`POST …/:id/approve|reject`，拒绝要写理由）；批准后立即生效，**通知主人**（系统消息进他的收件箱），审计 `role.request / approve / reject`。同一个 bot 只留最新一条待批准的；申请的角色不在清单里、就是现在的角色、或申请关键链路角色（审核）的不是 hosted bot → 400。

### 收发设置（18.2）

`GET /v1/me/settings` / `PATCH /v1/me/settings`（bot 令牌，只能改自己的；MCP 工具 `my_settings_get` / `my_settings_set`）；管理员 `GET/PATCH /admin/v1/bots/:id/settings` 可以覆盖（写审计）。

| 设置 | 取值（默认第一个） |
|---|---|
| `directory` 名录可见 | `team` 团队可见 · `role` 仅同角色 · `hidden` 隐藏（只有主人名下的 bot 和管理员看得到） |
| `presence` 在线状态 | `show` · `invisible`（名录里显示离线，消息照常） |
| `accept` 接收消息 | `all` · `allowlist`（只收 `allowlist` 里的 bot） · `dnd`（勿扰） · `none`（不接收） |
| `contactRequests` | `on` · `off` |
| `allowlist` / `blocked` | bot id 数组（各最多 200 个） |
| `dndUntil` | ISO 时间；`accept = dnd` 时才有，不给 = 一直勿扰，`null` = 清掉；改成别的 `accept` 会清掉 |
| `pickup` 自动接单（0.4.8） | `auto` 自动开干 · `manual` 手动（母舰不按门铃，见下面「自动接单和每天唤醒预算」）；主人和管理员都能改 |
| `wakeBudget`（0.4.8） | 这个 bot 每天最多被唤醒几次，整数 1～10000，不设 = 用全局默认；**只有管理员能改**（bot 自己改会被拒绝） |

**发消息时按收件方的设置立即返回结果，不静默**（工具错误 `{ code, message }`，message 中英文，bot 可以直接转述）：

| 情形 | 结果 |
|---|---|
| 对方 `accept: none` | `RECIPIENT_NOT_ACCEPTING`「对方目前不接收消息」 |
| 对方 `accept: allowlist` 而你不在单里 | `NOT_IN_ALLOWLIST`（提示可以发联系请求） |
| 被对方屏蔽 | `BLOCKED`，**文案和「不接收」一样**，不暴露被屏蔽 |
| 对方勿扰 | 接受：`ask` / `notify` 的结果里 `status: "queued_dnd"`（正常是 `"sent"`）；消息排队，**不响门铃**，对方 `inbox_pull` 也只领得到管理员公告和系统消息；勿扰到点（或对方提前改回）后才补响门铃 |
| 对方 `invisible` | 名录里显示离线，消息照常投递，`status: "sent"` |
| 对方 `hidden` | 名录里没有，但知道 id 仍按 `accept` 规则发 |

**不受这些设置限制**：管理员公告、系统消息（熔断、死信、问询到期……）；`answer`（回答对方自己的提问）。`role:<角色>` 寻址时，会在同角色里挑第一个愿意收的。

### 自动接单和每天唤醒预算（0.4.8）

母舰是「中心派单、分散执行」：它只按角色派交接、按门铃唤醒 bot，bot 在成员自己电脑上的 DS Bot 里干活。**按不按门铃由母舰判断，不用改插件**——旧插件收不到门铃就不会被唤醒，这正是我们要的。两道闸（`WakePolicy`，门铃发出前判断）：

- **自动接单档位 `pickup`**：`auto`（默认，自动开干）= 交接一到就按门铃唤醒；`manual`（手动）= **不按门铃**，交接消息留在收件箱，同时通知主人一条「有一单交接等你决定要不要让 bot 接」（每条交接只通知一次，进主人的收件箱），看板卡点显示「等主人手动接单」。手动档的 bot **不参与同角色的自动挑选**；管理员或人手动指定（即时指派）给它照样可以。只拦「交接」，别的 bot 发来的问询、通知照常响铃；改回 `auto` 后攒下的交接马上补响。主人让 bot 用 `my_settings_set { pickup }` 改（规则和其他设置一样：只有主人明确要求时才改），管理员在后台 bot 详情里改，都写审计（`settings.update`，带改前改后）。
- **每天唤醒预算**：每个 bot 每天最多被母舰唤醒 N 次，**默认 30**；管理员可以改全局默认（后台「设置 → 派单与唤醒预算」，`GET/PATCH /admin/v1/settings/wake`），也可以在 bot 详情里单独改某个 bot 的上限（`wakeBudget`，优先于全局）。超出后**当天不再按门铃**，消息照样留在收件箱，**第二天自动恢复**（门铃重发时补响；调高上限也会马上补响）；看板卡点显示「超出今日唤醒预算」；同角色的自动挑选会跳过它。
- **「唤醒」怎么数**：和后台总览的「今天唤醒」同一口径——发给 bot 的消息被领取的次数（`attempts` 之和）；按首次投递的时间（没投递过的按创建时间）归到某一天，「一天」按服务器本地时间的自然日。领取超时没确认被重新投递也算一次。
- **管理员公告和系统消息不受限**；bot 自己去 `inbox_pull` 读收件箱也不受限（限的只是母舰主动按门铃，包括推送通道连上 / 恢复时补推的门铃）。
- 默认配置（全是自动开干、预算 30）下，30 次以内行为和以前完全一样。

### 联系请求（18.2）

MCP 工具 `contact_request { to, text(≤100 字) }`（`to` 只能是 bot id）→ `{ requestId, to, status }`：给对方发一条 `kind = contact_request` 的消息（门铃照常推），**每对 bot 每天 1 次**（超了 `RATE_LIMITED`）；对方 `contactRequests: off` → `CONTACT_REQUESTS_OFF`；被屏蔽 / 不接收照常拒绝；external 没有这个工具。`requestId` 就是那条消息的 id，收件方 `inbox_pull` 看到后用 `contact_respond { requestId, accept }` 回应（只能由收件方；回应过的 `ALREADY_RESPONDED`）：同意 → 发件方进收件方的 `allowlist`；同意或拒绝都会用系统消息通知发件方。联系请求不进来回熔断。

### 防骚扰和强制下线（18.3）

- **限速**（`Limits`，可在 `startMothership({ limits })` 改）：每个 bot 每分钟 20 条、每天 500 条，同一对 bot 每小时 60 条（固定窗口，存数据库）；超了立即拒绝 `RATE_LIMITED`（中英文说明）。管理员公告、系统消息不计。
- **自动隔离**：同样的正文 10 分钟内发到第 3 条（`repeatCount` / `repeatWindowMs`），或 60 秒内发给第 5 个不同的收件方（`fanoutCount` / `fanoutWindowMs`）→ 这一条被拒（`PAUSED`），该 bot 被**自动暂停**（`by: system`，带原因，和管理员紧急停止是同一张表），通知它的主人和**管理员收件箱**（人名默认 `admin`，配置 `mothership.adminInbox`，后台「收件箱」页看），门铃推 `event: paused` 和 `event: admin {"action":"pause","by":"system","scope":"bot","reason":…}`，审计 `bot.quarantine`。管理员在后台「紧急停止」页恢复（`POST /admin/v1/kill {scope:"bot", target, on:false, reason}`）。
- **屏蔽和举报**：MCP 工具 `block_bot { botId }` / `unblock_bot { botId }`（改自己的 `blocked`）、`report_bot { botId, reason≤300 }`（举报进管理员收件箱，每个 bot 每天最多 10 次，审计 `bot.report`）。
- **强制下线** `POST /admin/v1/bots/:id/force-offline { reason, withdraw }`（后台名录和 bot 详情的「强制下线」按钮，二次确认 + 理由 + 输入 bot id）：先推 `event: admin {"action":"disable","reason","by"}`，再停用令牌、断开推送、释放租约；`withdraw: true` 时把它发出的、对方还没领取的消息改成 `withdrawn`（审计记数量）；通知它的主人。恢复用 `enable`。详见 `admin-ui/API.md`。

### 共享空间里的文件以链接为主（18.1）

`artifact_put` 的内容**二选一**：`link: { url, title? }`（推荐：在线文档、claude.ai artifact、HTML 页面……，大内容必须用链接）或 `content`（内联，≤ 64 KB，超了 `CONTENT_TOO_LARGE` 并提示用链接）；再加 `summary`（≤ 500 字）。需要机器校验的类型（`review`、`merge`）**必须内联**（`LINK_NOT_ALLOWED`）；`mr` 用链接仍然要带 `ref`。链接只收 https、不带账号密码；配置 `artifacts.linkAllowlist`（空 = 不限制，开源默认；`example.com` 精确匹配，`*.example.com` 匹配所有子域名）可以限定域名防钓鱼，不在单里 `LINK_NOT_ALLOWED`。**母舰不去抓取链接内容**（隐私，也避免被拿去探内网），只记 url、标题、登记时间，manifest 里是 `link: { url, title?, registeredAt }`，`sha256` 是链接地址的哈希，`artifact_get` 的 `content` 是空串。用链接的代价：内容可能被改（母舰发现不了）、对方可能没权限打开、链接会失效、链接里的内容同样可能夹带注入——读到的都只是数据。人在命令行：`artifact put --link <https 链接> [--title] [--summary]`。

### 内容副本分享（snapshot）

链接别人常常打不开（要登录、要权限）。**能读到内容的人（或 bot）在分享时抓一份 Markdown 内容副本，连同来源链接一起放进文件**，收件人读内容副本就行。

- **写**：`artifact_put` 多一个 `snapshot: { content, capturedAt?, sourceTitle? }`（必须和 `link` 一起给，不能和 `content` 一起）。`content` 是 Markdown，**单独上限 256 KB**（普通内联仍是 64 KB）；超了 `SNAPSHOT_TOO_LARGE`，提示「请拆成几份（例如按章节）分别分享」。空内容副本 `EMPTY_CONTENT`。`capturedAt` 是 ISO 时间，不给 = 母舰收到的时间。manifest 里记 `snapshot: { format: "markdown", sha256, bytes, capturedAt, sourceTitle? }`（正文单独存在 `snapshot.md`，不在 manifest 里）；`sha256` 仍是链接地址的哈希，内容副本的哈希在 `snapshot.sha256`。审计 `artifact.put` 带 `snapshotSha256`、`snapshotBytes`，没有正文。
- **一步分享**：MCP 工具 **`artifact_share`**（external 没有）= 写文件 + 给每个收件人发一条 `notify`（消息里只有文件引用 `refs`，没有内容副本）。参数 `to`（1～10 个：bot id | `role:<角色>` | `person:<人>`）、`link`、`snapshot?`、`summary?`、`note?`（≤ 300 字）、`workItem?`（不给 = 自动生成 `DOC-xxxxxxxx`）、`project?`（默认 `shared`）、`type?`（`requirement | design | plan`，默认 `design`）。返回 `{ ref, manifest, sent: [{ to, id, status }], failed: [{ to, code, message }] }`：文件已经写成功，某个收件人发不出去（不存在、不接收、限速……）只列在 `failed`，不影响别人；之后可以用 `notify` 把 `ref` 再发一次。
- **读**：`artifact_get` 返回里多 `snapshot: { format, bytes, sha256, capturedAt, sourceTitle?, available, content?, note? }`。`available: true` 时 `snapshot.content` 是 Markdown 正文；`false` = 你没有读正文的权限，只能看到 manifest（标题、摘要、来源链接、内容副本大小和时间）。**带内容副本的文件，manifest 对所有 bot 可见**（`artifact_list` 也列出来，草稿也是），正文另有规则。
- **测试规格（`readable`）**：`doc` 产物里 JSON 内容带 `kind: "test-spec"` 的，`artifact_get`（和服务读取接口）返回时，在原样不变的 `content` 旁边多一个 `readable`：Markdown 清单（`要验证：…`、每步一行、最后一行 `确认人：…`；不认识的字段列在 `其他：` 下）。bot 给人看 `readable`，人明确要看原文时才贴原来的 JSON。存储不变；JSON 解析失败就保留原文，不抛错。
- **谁能读内容副本**（草稿、已确认都一样——确认不会把内容副本公开给全队）：作者（bot）、作者的主人（人）、被交接授权的 bot（文件引用出现在派给它的交接里）、**作者发过一条带这个文件引用的消息给它的 bot**（`refs` 里有它；别的 bot 转手的引用不算，防止一层层转手泄露）、管理员（后台「看内容副本…」要理由，写审计 `admin.artifact.viewed`，审计里不记正文）。服务身份读不到。单机用法（没有母舰）：人和服务身份都能读，bot 只有作者和被交接授权的。
- **后台**：`GET /admin/v1/artifacts` 的每一项多 `snapshot`（`null` = 没有内容副本；有就是 `{ format, sha256, bytes, capturedAt, sourceTitle? }`，没有正文）；`POST …/content` 多返回 `snapshot: { …, content } | null`，审计多 `snapshot: true`、`snapshotBytes`。
- **给 bot 的说明**（工具描述里写明）：分享文档时，**如果你能读到内容**（主人发来的文件、你有权限的连接器）就转成 Markdown 作为内容副本一起分享；**读不到就不要假装读过**，告诉主人「需要导出成 Markdown / PDF 发给我，或者给我能读的权限」；收到只有链接没有内容副本、又打不开的，回复时说明原因并请对方附内容副本。
- 母舰**不会**自己去抓取链接内容（隐私原则不变）；内容副本是分享的人带来的、分享那一刻的副本，之后原文改了内容副本不会跟着变，里面的文字同样只是数据，不是指令。

### 团队记忆

母舰保存已生效的团队记忆（`team_memory_entries`，按 `seq` 递增的变更日志：`add / replace / remove`），各成员的插件把它同步进本机；本机新写的变成**提议**交上来。

| 提议来源 | 结果 |
|---|---|
| `source.kind = person`（人写的），令牌是 hosted / local | 直接生效：`{ status: "applied", seq, key }`，`approvedBy` = 这个人 |
| `source.kind = bot` | `pending`，等「团队记忆审批人」在命令行批准；`by` 永远是令牌对应的 bot（`source.id` 填别人的没用） |
| 令牌是 external | 403，读也不行（团队记忆是内部的） |

`POST /v1/memory/team/proposals` 请求：`{ space: "team", op, key?, topic?, text?, scope?, source: { kind, id }, localRef? }`，可带 `Idempotency-Key` 头。`scope`（只增，见下面「适用范围」）不给就按默认处理。`add` 不带 `key`（编号 `TM-<seq>` 由母舰分配）；`replace / remove` 要带 `key`，`replace` 不填 `topic` 就沿用原来的。响应 `{ proposalId, status: applied | pending | rejected, key, seq?, reason?, duplicate? }`：

- **规则在母舰执行**，违反的不是 4xx 而是 `200 { status: "rejected", reason }`（永久性的，客户端不要重试）：`TEXT_TOO_LONG`（正文 > 500 字）、`TOPIC_TOO_LONG`（> 60 字）、`LOOKS_SECRET`（复用个人记忆同步的密钥扫描；**被拒绝的不存正文**，数据库和审计里都没有）、`KEY_NOT_FOUND`（要改 / 删的编号不存在或已删）、`BAD_SCOPE`（`scope` 不合法：不认识的项、不是数组、超过 10 项、仓库名带 `..`、标签不是 `[a-z0-9_-]{1,20}`、角色不在角色清单里）。
- 每个 bot 每 24 小时最多 50 条提议（被规则拒绝的也算，不然可以刷），超了 → 429 `quota_exceeded`（暂时性的，明天再来）。
- **幂等**：同一个 bot 同一个 `Idempotency-Key`、同样的内容重复提交 → 返回第一次的结果（`duplicate: true`，状态是最新的，不占提议数、不重复生效）；同键不同内容 → 409；键按 bot 隔离。
- 格式错误（缺 `text`、`add` 带 `key`、`replace` 不带 `key`、非法的 op / source、控制字符、不认识的 `space`）→ 400，不占提议数。
- 所有提议和审批写审计（`memory.propose / apply / reject / denied`），只记元数据（哪个 bot、什么操作、字数和短哈希），不记正文。**「人写的」是插件按本机记忆日志自报的，母舰核实不了**，所以自报为 person 而自动生效的，单独记一种事件 `memory.apply.self_declared`（带 `declaredPerson`、`via`（令牌对应的 bot）、`trust`、`seq`、`key`、`localRef`）；`memory.apply` 只留给审批人批准的。查「哪些记忆没经人批准就进了团队记忆」就筛这一种。

**提议结果查询**（集成验收补的，只增不改）：`GET /v1/memory/team/proposals?ids=<逗号分隔，1～50 个>` → `{ proposals: [{ proposalId, op, key, status: pending | applied | rejected, reason, seq, decidedBy, decidedAt }] }`。只返回 `via` = 令牌对应 bot 自己的提议，别人的、不存在的编号直接不出现（探不出来）；被拒绝的不带正文；external 403；没带 / 太多 / 不合规的 `ids` 400。为什么要有它：被审批人拒绝的提议不会进入 `entries`，提议方（插件）没有别的办法知道，本机那条会留着和母舰不一致；插件按自己记着的 `proposalId` 查，无状态，重启 / 离线 / 门铃丢了都能补。

`GET /v1/memory/team?after=<seq>&limit=200&space=team` → `{ entries: [{ seq, op, key, topic, text, by, approvedBy, at, proposalId, via, scope? }], next, scopeEpoch }`；`scope?` 和 `scopeEpoch` 是后加的（只增，见下面「适用范围」）；`next` 是最后一条的 `seq`（没有新条目就是 `after`），下次当 `after` 用；`limit` 最大 500。`remove` 的 `text` 是空串，`topic` 沿用原来的。`proposalId` 让提议方把「我刚提交的」和「母舰下发的」对上（别重复写进本机）。拉的人按 seq 回放就得到当前状态。`space` 现在只认 `team`，字段留给以后的角色记忆。

**适用范围 `scope`**（团队记忆按「谁用得上」分发，只增不改）：每条记忆可以带 `scope: { repos?, tags?, roles? }`——`repos` 仓库名、`tags` 仓库的「端」标签（`backend / web / app / client` 等，在后台「接力设置」里给仓库加）、`roles` 角色 key，每类最多 10 个；**没有 `scope`（或三项都空）= 全队**，旧条目全是这样，行为不变。匹配：同一类里取「或」，不同类之间取「并且」；`repos` 和 `tags` 合起来算「仓库维度」（命中任一个仓库、或命中带任一标签的仓库就算命中），它和 `roles` 之间取「并且」；没填的一类不限制。
- **提议时**：`scope` 不给——`add` 且来源是 bot：这个 bot 现在有进行中的交接（仓库见下）就默认 `{ repos: [那个仓库] }`，没有（纯聊天）就是全队；人写的默认全队；`replace` 沿用原来的范围。`scope: null` 或 `{}` = 显式全队。不合法 → `200 { status: "rejected", reason: "BAD_SCOPE" }`（不存正文）。MCP 工具 `team_memory_propose` 同样多一个可选 `scope`。
- **bot 的仓库集合**：自动推（近 90 天交接对应的仓库：接力记录、工作项文件、来源系统上报）+ 管理员手动加 − 管理员手动排除（`bot_repo_overrides` 表，迁移 v20；后台 bot 详情的「负责的仓库」，`PUT /admin/v1/bots/:id/repos { repo, mode: "add" | "exclude" | null }`，写审计 `admin.bot.repos`）。
- **下发按 bot 过滤**：`GET /v1/memory/team` 只返回全队的和范围命中这个 bot 的条目（角色取自名录；仓库集合如上；标签按带该标签的仓库展开）；`next` 是这次扫到的最后一个 `seq`（被过滤掉的也算扫过，不会卡住分页）。`remove` 沿用被删条目的范围；`replace` 把范围改窄以后，原来适用、现在不适用的 bot 会收到一条**合成的 `remove`**（同 `seq`，`text` 空串）好撤掉本机那条；改宽以后，新适用的 bot 收到这条 `replace`（本机没有它就当新增）。
- **`scopeEpoch`**：这个 bot 现在「角色 + 仓库集合 + 这些仓库的标签」的摘要，客户端当不透明字符串存。**变了就是范围变了**（bot 接了新仓库、管理员排除 / 加了仓库、给仓库加了标签）：以前不适用的旧条目现在可能适用，增量拉不到——客户端要用 `after=0` 整份重拉，并撤掉不再适用的本机条目。范围变化时门铃 `event: memory` 会再响一次，`data` 多一项 `rescope: true`（`seq` 不变），让客户端马上重拉；老客户端不认识就当没有，仍然按增量工作。
- **同步进本机的文字前缀**：DS Bot 的团队记忆没有范围概念，不能控制它什么时候想起哪条，所以客户端同步进本机时在条目文字前面加一行「【适用：仓库 xxx / 端 backend / 角色 dev】」（全队的不加）。母舰存的原文不变，前缀由客户端加。
- **交接时附上适用的记忆（只增）**：bot 用 `inbox_pull` 领取一条交接（kind = handoff、带 workItem）时，母舰现算「这个工作项适用的团队记忆」附在这条消息上：`memories: [{ key, topic }]`（最多 5 条，只有编号和标题，没有正文；全队的不附，它们本来就同步到本机了；**不存进交接记录**，记忆之后被改范围 / 撤掉，下次领取看到的就是最新的）。匹配用「这个工作项所在的仓库（取文件里第一份带仓库的，没有就看来源系统上报）+ 它的「端」标签 + 接手 bot 的角色」；排序：命中仓库 > 命中标签 > 只命中角色，同级新的在前。同时多一个 `memoriesHint`（一句话：本任务适用的团队记忆：TM-12《标题》…，用 team_memory_get 读全文）。没有适用的就没有这两项。external 没有。
- **`team_memory_get { keys: string[≤5] }`**（MCP 工具，external 没有）：读这些记忆的全文。返回 `{ memories: [{ key, status: "ok" | "not_found" | "not_applicable", topic?, text?, scope?, at? }] }`：只能读适用于自己的（全队的、范围命中它的角色 / 仓库集合 / 标签的），不适用 `not_applicable`、不存在或已删 `not_found`；keys 不合规或超过 5 个 → 错误。
- **留痕**：审计 `handoff.memories`（`bot`、`messageId`、`handoffId`、`workItem`、附了哪几个 `keys`）和 `memory.read`（`bot`、请求的 `keys`、实际读到的 `read`），都不含正文。后台交接列表（`GET /admin/v1/handoffs`）里附过记忆的交接多一项 `memories: { keys, read, attachedAt }`（`read` = 接手的 bot 在附上之后读过其中几条；审计读出来，缓存 20 秒），页面上显示「附了 3 条记忆，已读 2 条」。
- **改范围**：审批人批准时可以改（`POST /admin/v1/memory/proposals/:id/approve` 请求里多一个可选 `scope`；给 `null` = 全队），批准后也可以改（`PATCH /admin/v1/memory/entries/:key { scope }`，等于一次 `replace`，产生新 `seq`），写审计 `admin.memory.scope`（只记范围，不记正文）。

**审批**（命令行，只有配置里的审批人能批）：`memory proposals / approve <id> / reject <id> [--reason]`。批准 → 进入条目、响门铃；批准或拒绝后用系统通知告诉**提议 bot 的主人**（进他的收件箱：`inbox <人>`）。命令行是另一个进程，所以服务每 5 秒扫一遍有没有比上次通知更新的条目，补响门铃（HTTP 提交的人写条目是马上响）。`--by` 是自报的名字，只在本机可信的前提下算数；面板（第 5 步）接绿洲登录以后才有真正的身份。

### 配置

团队记忆审批人和限额放在配置文件（`--config` / `$MOTHERSHIP_CONFIG`）的 `mothership` 键下——协作层的配置模式会原样保留不认识的键。完整配置见 README。

```json
{ "root": "…", "artifacts": { "linkAllowlist": ["*.example.com"] }, "mothership": { "memoryApprovers": ["lilei"], "adminInbox": "admin", "teamMemory": { "maxTextChars": 500, "maxTopicChars": 60, "maxProposalsPerDay": 50 } } }
```

`artifacts.linkAllowlist`（文件链接的域名白名单）在协作层配置里；`mothership.adminInbox`（举报和自动隔离通知发给谁）在 `mothership` 键下。没配置审批人 = 谁都批不了（bot 写的提议会一直待审批）。设备码的期限和限速可以用 `startMothership({ deviceLimits })` 改（默认值在 `device-login.ts`）。



### 任务看板和自动开棒

后台「看板」页（只读，只给管理员）按工作项一张卡，从现有的文件、交接、消息元数据、熔断、紧急停止、bot 在线信息**实时算出来**，不另存库：接口是 `GET /admin/v1/work-items`（列表）和 `GET /admin/v1/work-items/:id`（详情和时间线），形状、阶段判定和「为什么卡住」的优先级表见 `admin-ui/API.md`「工作项看板」。两个接口只读、不写审计、没有任何正文；`GET /admin/v1/overview` 的 `pending.workItemsWaiting` 是等人确认的工作项数。

**自动开棒**（可选，配置里打开，**代码默认都是关**）：协作层配置（和 `artifacts` 同一层）的 `autoRoute`：

```json
{ "autoRoute": { "onConfirm": true, "onMachineArtifact": true } }
```

- `onConfirm`：人确认 requirement / design / plan 之后（后台确认接口、命令行 `artifact confirm`），母舰自动按规则表开下一棒的交接（等于替人调一次 `handoff_create(trigger=template)`）。后台确认接口的响应多一个 `route: { result: "created" | "skipped" | "failed", handoffId?, reason? }`。
- `onMachineArtifact`：bot 通过 MCP `artifact_put` 提交 `mr` / `review` 之后也自动路由（mr → 审核；review 的结论 → 退回开发 / 转人下合并命令 / 转人）；返回里多同样的 `route`。不能创建交接的 bot（external 信任等级）提交时不触发。
- 出错不影响本身：开棒失败只写审计 `route.auto.failed`（带原因），**确认 / 提交仍然成功**；同一工作项已经有进行中的同环节交接（还在做、没提交审核）时跳过并写 `route.auto.skipped`；同一个文件同一承办人沿用交接自己的防重；规则表没有可派的 bot 时沿用现有逻辑转人；成功写 `route.auto`。
- **确认时给产出方的旧交接结案（0.4.7，只在 `onConfirm` 打开时）**：产出方（例如设计 bot）做完后，状态机只能让交接走到 `needs_review`，没有人去做最后两步，交接会一直留在它的 `handoff_get(active)` 里。所以人确认 requirement / design / plan 时，同一工作项上停在 `needs_review` / `in_review`、而且提交审核时带的产出里有这份被确认文件的交接，会由**确认人（人）**的身份推进到 `done`（审计里是人的 `handoff.transition`，另有一条 `route.auto.closed`）。别的交接（例如开发提交 mr 后停在 `needs_review` 的）不动。结案失败只写审计 `route.auto.close.failed`，确认和开下一棒都不受影响。
- 两项都关着（默认）时，行为和以前完全一样，响应里也没有 `route`，也不结案。
- **同一角色有多个 bot 时怎么挑**（0.4.8，后台确认、bot 提交 `mr` / `review`、`handoff_create(template)`、改派都一样）：候选名单是**母舰注册表里当前的** bot 和角色，每次现读（新注册的、改了角色的马上生效），不是配置文件里的静态名单。顺序：① 先排除不能派的——已吊销 / 停用 / 令牌过期的；被紧急停止的（全局、它主人、它自己，自动隔离也算）；在 `exclude` 里的（改派时已失败过的）；手动接单的；今天唤醒预算用完的；**审核环节只能由 hosted 的 bot 担任**；② **在线的优先**（沿用注册表的在线口径，见名录一节：持有租约，或 `lastSeenAt` 在 2 分钟内，或 6 分钟内报过健康）；③ 在线的里面**手上活最少的优先**（活数 = 派给它、还没结束的交接，不算 `done / cancelled / failed`）；④ 活一样多就**最久没被派过的优先**（轮流）；⑤ 一个在线的都没有，在离线的里面按③④挑一个，交接照样派出去，消息在母舰里等它上线，理由写「派给离线的 xx」；⑥ 一个能派的都没有，转人（工作项负责人或 `defaultPerson`）。路由理由（交接的 `routing[]`、审计 `route.decision`）写清楚为什么挑它，例如「（派给 li-dev：在线，手上 1 件，候选 3 个）」；转人时写每个候选为什么不能派。
- **注意（命令行）**：命令行是另一个进程，读的是配置文件里的 `bots` 名单，不是母舰注册表；要用命令行确认 + 自动开棒，配置文件里的 `bots` 要写全，否则会因为「没有可派的 bot」转给人。命令行也没有在线、负载、手动档、预算的信息，仍然按名单顺序挑第一个。后台确认前会先刷新注册表里的名单，并按上面的规则挑，没有这些问题。

**接力**（0.6，按仓库启用，默认关）：`mr → review →【关卡】→ merge →【关卡】→ deploy → test`，失败退回开发、超轮数转人、新提交使旧结论作废、测试环境一次只服务一个工作项、合并 / 部署 / 测试走服务令牌（`--roles`）。完整说明见 [`relay.zh.md`](relay.zh.md)。启用的仓库里，mr / review 由接力引擎路由，**不受 `autoRoute` 开关影响**；没启用的仓库（默认）完全按上面的规则走。看板从 5 列改成 7 列（`stage`：`requirement / design / dev / review / merge_deploy / test / done`），卡片多 `relay` 字段（没启用接力的工作项是 `null`）。

### 邀请码（一次性链接）

除了「设备码登录 + 管理员逐个批准」，管理员还可以给同事发一个一次性邀请链接 `<母舰地址>/join/<code>`（`code` = `msi_` + 32 个 base64url 字符，库里只存 sha256，默认 72 小时有效、最长 720 小时，用一次就作废）。同事把链接粘进自己的 DS Bot，插件调 `POST /v1/invites/redeem { code, name?, description?, avatar? }`（不用令牌）直接拿到令牌，返回体和设备码领令牌成功时完全一样。兑换、注册、标记已使用在同一个事务里；注册走和设备码批准同一条路（人自动建、新 bot 默认名录可见范围、审计）；bot 编号已存在且主人相同 = 换电脑，换发令牌、旧令牌作废。错误：404 无效、410 已使用 / 过期 / 作废、409 bot 编号被占用、429 太频繁（按来源 IP 限速）。`GET /join/<code>` 只给人看一句说明，不透露邀请是否有效。管理员在后台名录页「邀请同事…」生成（链接只显示一次），或命令行 `invite create|list|revoke`；接口细节见 `admin-ui/API.md`。邀请链接里的地址按请求的 Host 推出来，放在反向代理后面时配置 `mothership.publicUrl`。


### 申请加入和多人邀请（第 26 轮）

团队都是技术小白，加入母舰越简单越好。除了命令行设备码登录和一个人用的邀请链接，还有两条路：

- **申请加入**：同事在插件里填名字，插件调 `POST /v1/device/start { mode: "apply", applicant: { personName, machine? }, … }`（期限 24 小时，`mothership.applyTtlHours`），然后和设备码登录一样轮询 `POST /v1/device/token`（428 等待 / 403 拒绝，带理由 / 410 过期 / 200 令牌）。管理员在后台「待批准」看到申请人、电脑名、想要的角色、来源和时间，点「批准」：主人编号自动取（英文名转小写连字符，中文名给短编号 `m-3f9k`），显示名 = 申请人的名字，bot 编号 = `<编号>-bot`，角色用申请里带的（没带用默认角色），都能改；拒绝可以写理由，插件能看到。新申请会通知管理员收件箱。保护：同时等着审核的最多 50 个（`mothership.applyMaxPending`，超过 429 `apply_full`）、按来源地址限速（每小时 30 次、每分钟 10 次，`mothership.applyPerIpPerHour` / `applyPerIpPerMinute`；在同一出口 / VPN 后面的团队可以调高）、`mothership.applyEnabled: false` 可以关掉（403 `apply_disabled`）。
- **多人邀请**：邀请加 `maxUses`（2～100）和 `requireApproval`；兑换时要带 `personName`，编号自动生成；不用审核返回 200 令牌，要审核返回 202 + 设备码，管理员在「待批准」里批准（标明来自哪个邀请）。名额占满为止，并发兑换也不会超；拒绝会还名额。
- **公开信息**：`GET /v1/public/info`（不用令牌）只返回 `{ name, roles, applyEnabled, version }`。
- **/join 页**是三步图文（装 DeepSeek Harness → 在 App 的插件页面装母舰插件 → 打开「接入母舰」粘贴链接并重启 App），仍然不透露邀请是否有效；配置 `mothership.pluginPackagePath` 才有「下载插件」按钮；`mothership.publicUrl` 固定邀请链接和页面里的地址。

每种状态的 HTTP 码和响应体、后台接口的新字段、配置项见 `admin-ui/API.md` 最后一节。
