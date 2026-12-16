# 管理接口：响应的具体形状

方案 `docs/plans/2026-12-01-bot-mothership.md` 第 16.3 节只定了「有哪些接口」。这里把每个接口的**请求参数和 JSON 形状**写死：页面（`public/`）按它写，假接口（`dev/fake-admin.mjs`）按它写，第二段母舰里的真接口也按它实现；`tests/contract.mjs` 是同一份约定的自动检查，真接口做好以后直接拿它跑。

约定里只增不改：以后加字段可以，改名、删字段要先商量。

## 通用

- 路径前缀 `/admin/v1`，页面在 `/admin/`。页面用相对路径找接口（`<页面所在目录>/v1/…`），所以以后挂到别的前缀下也能用。
- 鉴权：`Authorization: Bearer <管理员令牌>`。缺令牌、令牌错、已吊销 → `401 { error: "unauthorized", message }`。
- 错误一律 `{ error: "<snake_case>", message: "<中文说明>" }`：400 `bad_request`、401 `unauthorized`、403 `forbidden` / `not_approver`、404 `not_found`、409 `conflict`、429 `rate_limited`。`message` 是写给管理员看的话，页面原样显示。
- 时间都是 ISO 字符串（UTC）。列表默认按时间从新到旧。
- 成功的写操作返回 `200`，带下面写明的 JSON（没有特别说明的就是 `{ "ok": true }`）。
- 所有写操作（以及看消息正文）都写审计，审计里带 `admin`（管理员名字）。

## 管理员身份

`GET /admin/v1/overview` 里的 `admin` 告诉页面「你是谁」：

```json
{ "name": "lilei", "canApproveMemory": true }
```

`canApproveMemory` = 这个管理员在配置的团队记忆审批人名单里。不在名单里的，批准 / 拒绝团队记忆会得到 `403 not_approver`（页面拿它把按钮灰掉并说明）。

## 总览

`GET /admin/v1/overview`

```json
{
  "now": "2026-12-01T08:00:00.000Z",
  "admin": { "name": "lilei", "canApproveMemory": true },
  "bots": { "total": 6, "active": 4, "online": 3, "disabled": 1, "revoked": 1 },
  "today": { "since": "2026-11-30T16:00:00.000Z", "messages": 42, "wakeups": 17 },
  "deadLetters": 1,
  "breakers": 1,
  "pending": { "devices": 1, "proposals": 2, "roleRequests": 1, "workItemsWaiting": 3 },
  "inbox": { "unread": 2 },
  "kill": { "global": null, "owners": [], "bots": [] }
}
```

- `today.since` 是「今天」的起点（母舰所在时区的零点）；`messages` = 今天进入母舰的消息数，`wakeups` = 今天投递（唤醒）次数。
- `inbox.unread` = 发给「人」的消息里还没标已读的条数（见下面「管理员收件箱」）。
- `kill` 就是紧急停止的当前状态，形状见下面「紧急停止」。
- `pending.workItemsWaiting`（只增的字段）= 等人确认的**草稿**数（0.4.7 起不含等合并的），和 `GET /admin/v1/work-items` 的 `attention.waitingHuman` 是同一个数（见下面「工作项看板」）；页面用它在顶部「需要处理」芯片栏显示「N 个需求等你确认」。`pending.workItemsWaitingMerge`（0.4.7 新增）= 等人下合并命令的工作项数，等于 `attention.waitingMerge`，页面显示成另一个芯片「N 个等你下合并命令」；旧后端没有这个字段时页面不显示这个芯片。

## bot 名录

`GET /admin/v1/bots?owner=&role=&trust=&status=`（`status` 取 `active / disabled / revoked`，不填 = 全部，包括已吊销的）

```json
{ "bots": [{
  "id": "li-dev", "displayName": "李雷的开发 bot", "description": "写代码",
  "owner": "lilei", "ownerName": "李雷", "role": "backend", "roleLabel": "后端", "avatar": null, "trust": "local", "clientKind": "ds-bot",
  "status": "active",
  "online": true, "lastSeenAt": "…", "connectedSince": "…", "createdAt": "…", "expiresAt": null,
  "lease": { "instance": "mac-lilei", "acquiredAt": "…", "expiresAt": "…" },
  "paused": { "scope": "bot", "reason": "…", "by": "lilei", "at": "…" },
  "dispatch": { "pickup": "auto", "wakeBudget": null, "limit": 30, "wakesToday": 12 },
  "pending": { "devices": 0, "roleRequests": 1, "proposals": 2 },
  "client": { "name": "dsh-mothership-plugin", "version": "0.1.0" },
  "health": {
    "reportedAt": "…",
    "plugin": "0.1.0", "dsh": "0.2.1-rc.3", "dsBot": "0.4.3",
    "binding": "bound",
    "wakeups1h": 5, "failures1h": 0,
    "usage": { "tokens1h": 12000 },
    "capability": "pending-restart", "capabilityNote": "…"
  }
}] }
```

- `role` 是角色清单里的 key（旧版的 requirement / design / dev 也还认），`roleLabel` 是它的显示名；`avatar` 是 https 链接或 `data:image/…`（没设是 `null`）。
- `paused.by` 是管理员名字；**`by: "system"` = 母舰自动隔离**（限速、刷屏、群发命中，`reason` 写了原因），在「紧急停止」页恢复。
- `status`：`active` 正常；`disabled` 被管理员停用（令牌暂时不认，可以再启用）；`revoked` 令牌已吊销（不可恢复）。
- `connectedSince`：推送通道这一次连上的时间（名录里显示「已连接 N 分钟」）；没连着（离线、停用）就是 `null`。
- `lease` 没有人连着就是 `null`；`paused` 没被紧急停止就是 `null`（`scope` 是 `global / owner / bot`，说明它是被哪一档停的）；`health` 没上报过就是 `null`；`health.usage` 不一定有。
- `pending`：等管理员批准、和这个 bot 有关的事的条数，一直有（没有就是三个 0）——`devices` = 想换发它令牌的设备码（`wantBotId` 是它），`roleRequests` = 它提交的改角色申请，`proposals` = 它提交的团队记忆提议。座位视图靠它画黄点。
- English: `pending` counts what is waiting for an admin about this bot — `devices` (device-code logins asking to re-issue its token), `roleRequests` (its role-change requests), `proposals` (its team-memory proposals). Always present (three zeros when nothing waits); the admin page's seat grid draws its yellow dot from it. Added without changing any existing field.
- `health.binding`：`bound`（已绑定）、`unbound`（没有绑定）、`error`（绑定异常）。
- `health.capability`（可选，只加字段）：bot 的母舰工具（MCP 能力）状态——`ready` 就绪、`pending-restart` 等主人重开 App、`missing` bot 里没有、`error` 出错（例如令牌缺失）；`health.capabilityNote` 是插件给的一句原因（≤ 120 字，可选）。旧版插件不报，就没有这两个字段。名录的座位悬停卡片、列表和 bot 详情在「就绪 / 没报」时不多说，其余显示「bot 工具未就绪：…」。`health.dsh` 是 `null` 表示插件拿不到 DSH 版本（页面显示「未知」）。
- English: `health.capability` (optional, additive) is the state of the bot's mothership tools: `ready` / `pending-restart` (waiting for the owner to reopen the app) / `missing` / `error`; `health.capabilityNote` is a one-line reason (≤ 120 chars). Older plugins omit both.
- `expiresAt` 不过期的（local / hosted）是 `null`。

操作（都返回 `{ "ok": true, "bot": <同上单个 bot> }`）：

| 接口 | 说明 |
|---|---|
| `POST /admin/v1/bots/:id/disable` | 停用：令牌暂时不认、租约释放 |
| `POST /admin/v1/bots/:id/enable` | 启用 |
| `POST /admin/v1/bots/:id/revoke` | 吊销令牌，不可恢复 |
| `POST /admin/v1/bots/:id/lease/release` | 强制释放租约（对方下次心跳会重新拿） |

四个都可以带 `{ "reason": "…" }`，写进审计；不带也行。

### 强制下线

`POST /admin/v1/bots/:id/force-offline`，请求 `{ "reason": "…", "withdraw": true }`（`reason` 必填，至少 2 个字、最多 300；`withdraw` 不给 = `false`）→ `{ "ok": true, "withdrawn": 3, "bot": <单个 bot> }`。一键做完，**顺序固定**：

1. 先推 `event: admin` `{ "action": "disable", "reason", "by" }` 给它的插件（连着才收得到），插件据此停止一切动作；
2. 停用令牌、释放租约（和 `disable` 一样，之后可以用 `enable` 恢复）；
3. 立刻断开它的推送连接（不等下一次心跳）；
4. `withdraw: true`：把它发出的、对方**还没领取**的消息改成 `withdrawn`（已被领取的不动，撤回的不会再投递、不会再响铃）；
5. 通知它的主人（系统消息进主人的收件箱）；审计 `admin.bot.force-offline`（理由、撤回数量和前 50 条消息编号）。

已吊销的 bot 不能强制下线（409）；没有理由 / `withdraw` 不是布尔 → 400；没有这个 bot → 404。

### 收发设置（管理员覆盖）

`GET /admin/v1/bots/:id` 的返回多一项 `repos: { auto: [{ repo, lastAt, active }], added: [], excluded: [], effective: [] }`：这个 bot 适用哪些仓库——自动推的（近 90 天交接对应的仓库）+ 手动加的 − 手动排除的 = `effective`，团队记忆按它过滤下发。`PUT /admin/v1/bots/:id/repos`，请求 `{ "repo": "group/example-app", "mode": "add" | "exclude" | null }`（`null` = 去掉手动设置，回到自动）→ `{ "ok": true, "repos": <同上> }`；仓库名不合法 / mode 不对 400，没有这个 bot 404；写审计 `admin.bot.repos`。

`GET /admin/v1/bots/:id/settings` → 设置对象；`PATCH /admin/v1/bots/:id/settings`，请求是要改的项（可以再带 `reason`，写审计 `admin.bot.settings`）→ `{ "ok": true, "settings": <改后的完整设置> }`。

```json
{ "directory": "team", "presence": "show", "accept": "allowlist", "allowlist": ["li-dev"], "contactRequests": "on", "dndUntil": "2026-12-02T09:00:00.000Z", "blocked": [] }
```

- `directory`：`team`（团队可见）/ `role`（仅同角色）/ `hidden`（只有主人名下的 bot 和管理员看得到）；`presence`：`show` / `invisible`（名录里显示离线）；`accept`：`all` / `allowlist` / `dnd`（勿扰，只收管理员公告和系统消息，其余排队到结束）/ `none`；`contactRequests`：`on` / `off`；`dndUntil` 只在 `accept = dnd` 时有，不给 = 一直勿扰，`null` = 清掉。主人用 bot 令牌改自己的（`PATCH /v1/me/settings`），管理员在这里覆盖。
- 不认识的项、不合规的值 → 400；没有这个 bot → 404。
- **自动接单和每天唤醒上限**（0.4.8）也在这里改，见下面「自动接单与每天唤醒预算」。

### 自动接单与每天唤醒预算（0.4.8）

母舰是「中心派单、分散执行」：它只按角色派交接、按门铃唤醒 bot，bot 在成员自己电脑上干活。门铃在母舰这边判断，**不用改插件**：旧插件收不到门铃就不会被唤醒。每个 bot 有两项设置，都存在它的收发设置里：

- `pickup`：`auto`（自动开干，默认）= 交接一到就按门铃唤醒；`manual`（手动）= 母舰**不按门铃**，交接消息留在它的收件箱，同时通知它的主人一条「有一单交接等你决定要不要让 bot 接」，看板卡点显示「等主人手动接单」。手动档的 bot **不参与同角色的自动挑选**；管理员或人手动指定（即时指派）给它，照样可以。只拦「交接」（handoff）这种派单，别的 bot 发来的问询、通知照常响铃。主人用 `my_settings_set`（或 `PATCH /v1/me/settings`）改自己的，管理员在这里覆盖。
- `wakeBudget`：这个 bot 每天最多被母舰唤醒几次，整数 1～10000；没设（`null`）= 用全局默认（默认 30，在「设置 → 派单与唤醒预算」改）。**只有管理员能改**：bot 自己带 `wakeBudget` 改设置会被拒绝（400）。超出后当天不再按门铃，消息照样留在收件箱，**第二天自动恢复**（门铃重发时补响）；看板卡点显示「超出今日唤醒预算」；同角色的自动挑选会跳过它。管理员公告和系统消息不受限。
- 「唤醒」的口径和总览的「今天唤醒」一样：发给 bot 的消息被领取的次数（`attempts` 之和），按首次投递的时间（没投递过的按创建时间）算，「今天」按服务器本地时间的自然日。
- 管理员改档位或上限：`PATCH /admin/v1/bots/:id/settings`，请求 `{ "pickup": "manual", "wakeBudget": 8, "reason": "…" }`（`wakeBudget: null` = 回到全局默认）→ `{ "ok": true, "settings": {…, "pickup": "manual", "wakeBudget": 8 } }`。审计：`settings.update`（`via: "admin"`，多一项 `dispatch: { before: { pickup, wakeBudget }, after: { pickup, wakeBudget } }`）和 `admin.bot.settings`。bot 的主人让 bot 改档位同样写 `settings.update`（`via: "bot"`）。
- 名录和 bot 详情里每个 bot 多一项 `dispatch: { pickup, wakeBudget, limit, wakesToday }`：`wakeBudget` 是单独设的上限（没设 `null`），`limit` 是实际生效的上限，`wakesToday` 是今天已被唤醒的次数。

(English) Each bot has two dispatch settings. `pickup` = `auto` (default: ring the doorbell as soon as a handoff arrives) | `manual` (the mothership does not ring for handoffs; the message stays in the inbox and the owner gets a notice; manual bots are skipped by automatic assignee picking, but an admin or person can still assign to them directly). `wakeBudget` = per-bot daily wake-up cap (integer 1–10000; `null` = the global default, 30 unless changed under Settings → dispatch budget); **admin only**. Over the cap the mothership stops ringing for that bot for the day (messages stay in the inbox) and resumes the next day. "Wake-ups" are counted as deliveries (claim attempts) — the same as the overview's "wake-ups today". Admins change both with `PATCH /admin/v1/bots/:id/settings` (audited as `settings.update` with before/after under `dispatch`, plus `admin.bot.settings`); owners can change `pickup` of their own bot through `my_settings_set`.

## 角色清单

团队的角色清单：bot 接入时选一个，名录按它分组，「按角色交接」也读它。默认 7 个：`product` 产品、`ui-design` UI 设计、`frontend` 前端、`backend` 后端、`qa` 测试、`review` 审核、`assistant` 个人助手；管理员可以改、可以加自定义。**角色不是权限**（所有 bot 的能力一样）。

`GET /admin/v1/roles` → `{ "roles": [{ "key": "frontend", "label": "前端", "description": "写页面和交互代码", "step": "dev", "bots": 2 }] }`（按添加顺序；`bots` = 现在有多少个没吊销的 bot 是这个角色）。

- `step`：这个角色在协作层路由里担任哪个环节（`requirement` / `design` / `dev` / `review`），`null` = 不参与路由（只用于名录和 `role:<key>` 寻址）。担任 `review` 的角色（以及 key 为 `review` 的）只能由 `hosted` bot 担任。
- `POST /admin/v1/roles`，请求 `{ "key", "label", "description"?, "step"? }` → `{ "ok": true, "role": … }`。`key`：小写字母开头、只含小写字母 / 数字 / 连字符、最长 32，创建后不能改；重复 → 409；旧版保留名（`requirement` / `design` / `dev`）→ 409；不合规 → 400。
- `PATCH /admin/v1/roles/:key`，请求 `{ "label"?, "description"?, "step"? }`；`DELETE /admin/v1/roles/:key`：还有 bot 在用 → 409（先把它们改到别的角色）；不存在 404。写审计 `admin.role.create / update / delete`。

## 待批准：改角色申请

成员的主人想换角色（影响「按角色交接给谁」，所以要管理员批准；昵称、头像、简介自己改，不用批准）。bot 用 `POST /v1/me/role-request { role, reason? }` 提交，同一个 bot 只留最新一条待批准的。

`GET /admin/v1/role-requests?status=`（`pending`（默认）/ `approved` / `rejected` / `all`）

```json
{ "requests": [{ "id": "RR-1a2b3c4d", "botId": "zhang-design", "displayName": "张三的设计 bot", "owner": "zhangsan", "trust": "local", "fromRole": "ui-design", "toRole": "frontend", "toRoleLabel": "前端", "reason": "最近主要在做前端联调", "status": "pending", "createdAt": "…", "decidedBy": null, "decidedAt": null, "decisionReason": null }] }
```

- `POST /admin/v1/role-requests/:id/approve`（可带 `{ "note" }`）→ `{ "ok": true, "botId", "role" }`：角色立即生效，并通知主人；关键链路角色（审核）申请的不是 `hosted` bot → 400。
- `POST /admin/v1/role-requests/:id/reject`，请求 `{ "reason" }`（必填）→ `{ "ok": true, "botId" }`，通知主人。处理过的 → 409；不存在 → 404。审计 `role.approve / reject`。

## 周知（管理员广播）

管理员对全部 bot / 某些角色 / 某些主人 / 指定 bot 发一条消息。投递走邮箱：消息种类 `broadcast`，发件人 `admin:<管理员名>`，**不计跳数（hop 0）、不进来回熔断**；被紧急停止的 bot 这次不发（记成「跳过」）；门铃照常推（`event: message`，`data.kind = "broadcast"`，另带 `title`、`priority`、`requireAck`；**不带正文**，正文用 `inbox_pull` 读）。bot 用 `inbox_pull` 读，信封里带 `title`、`priority`、`requireAck`；`inbox_ack` = 已读。

`POST /admin/v1/broadcasts`

```json
{
  "title": "周五晚上发版",
  "body": "今晚 8 点发版，请提前提交。",
  "target": { "all": true },
  "requireAck": true,
  "priority": "important"
}
```

- `body` 必填，最多 1000 字；`title` 可不填，最多 60 字。
- `target` 恰好给一种：`{ "all": true }` / `{ "roles": ["dev"] }` / `{ "owners": ["lilei"] }` / `{ "bots": ["li-dev"] }`（`bots` 只有一个 = 给某个 bot 发一条）。收件人只算**可用**的 bot（没吊销、没停用、令牌没过期）；`bots` 里点名了不可用的 → 400。一个收件人都没有 → 400，不会发。
- `requireAck`（默认 `false`）：`true` = 插件 `inbox_ack` 之后才算「已读」，没确认的会在期限（60 秒）后重新投递、领满 5 次进死信；`false` = 领取了就算「已送达」，不再追问（插件主动 ack 仍然会记成已读）。
- `priority`：`normal`（默认）/ `important`。
- 返回 `{ "broadcastId": "BC-…", "recipients": 5, "queued": 4, "skipped": 1 }`：`recipients` 含因紧急停止跳过的，`skipped` 是跳过的个数。

`POST /admin/v1/broadcasts/preview`，请求 `{ "target": … }`（同上）→ `{ "count": 5, "willSkip": 1, "recipients": [{ "id", "displayName", "owner", "role", "paused" }] }`。发之前用它显示「将发给 N 个 bot」。

`GET /admin/v1/broadcasts?limit=`（从新到旧）

```json
{ "broadcasts": [{
  "id": "BC-1a2b3c4d", "title": "周五晚上发版", "priority": "important", "requireAck": true,
  "target": { "all": true }, "createdBy": "lilei", "createdAt": "…",
  "bodyChars": 18, "preview": "正文前 80 个字",
  "stats": { "recipients": 5, "delivered": 3, "read": 2, "undelivered": 2,
             "byStatus": { "queued": 1, "delivered": 1, "read": 2, "expired": 1, "dead": 0, "skipped": 0 } }
}] }
```

`GET /admin/v1/broadcasts/:id` → `{ "broadcast": { …同上，另有 "body" }, "stats": {…}, "recipients": [...] }`；没有 404。`recipients` 每项：

```json
{ "botId": "li-dev", "displayName": "李雷的开发 bot", "owner": "lilei",
  "status": "read", "skippedReason": null, "messageId": "MSG-…",
  "attempts": 1, "deliveredAt": "…", "ackedAt": "…", "lastError": null }
```

- `status`：`queued` 排队中（还没被领取）、`delivered` 已送达（插件领取了）、`read` 已读（插件 ack 了）、`expired` 过期（超过保留期没人领取）、`dead` 死信（领满次数没确认）、`skipped` 因紧急停止跳过（`skippedReason: "paused"`，没有 `messageId`）。
- `stats.delivered` 含已读；`stats.undelivered` = 排队 + 过期 + 死信 + 跳过。

`POST /admin/v1/broadcasts/:id/resend`：只动还没送达的——排队的重新响铃，过期 / 死信的放回队列，原来被紧急停止、现在已恢复的补发；已送达、已读的不动。返回 `{ "ok": true, "resent": 3, "stillPaused": 1, …同 GET /broadcasts/:id }`。

审计：`admin.broadcast.send`（对象、人数、重要程度、标题，**不带正文**）、`admin.broadcast.resend`；bot 领取 / 确认时母舰另写 `admin.broadcast.deliver` / `admin.broadcast.read`（带 `botId`，出现在那个 bot 的活动轨迹里）。

## 管理员收件箱

邮箱里发给「人」的消息：熔断通知、记忆提议的结果、问询到期、bot 发给某个人的通知。原来只能用命令行 `inbox <人>` 看。

`GET /admin/v1/inbox?person=&unread=1&limit=`（`person` 只看这个人的；`unread=1` 只看未读；`limit` 默认 200，最多 500；从新到旧）

```json
{
  "messages": [{
    "id": "MSG-…", "person": "lilei", "from": "system", "kind": "notify", "workItem": "REQ-0009",
    "body": "熔断：…", "createdAt": "…", "read": false, "readAt": null
  }],
  "unread": 3,
  "people": [{ "person": "lilei", "unread": 2, "total": 5 }]
}
```

- `from` 是发件人（bot id、`system`）。`unread` 是**全部**人的未读总数；`people` 给筛选下拉用（未读多的在前）。
- 这里**有正文**（它本来就是发给人的）；每次查看写审计 `admin.inbox.viewed`（对象、条数，不带正文）。

`POST /admin/v1/inbox/read`：请求 `{ "ids": ["MSG-…"] }`（1～500 个）或 `{ "person": "lilei" }`（把这个人的未读全部标成已读）→ `{ "ok": true, "marked": 2 }`；重复标记不算（`marked` 只数这次新标的）；两种都不给 → 400。只能标发给「人」的消息。写审计 `admin.inbox.read`。

## 管理员操作怎么通知 bot

管理员对某个 bot 做的操作，母舰会通过那个 bot 的门铃通道（`GET /v1/push`，SSE）推一条 `event: admin` 给它的插件，插件据此在成员对话里说一句：

```
event: admin
data: {"action":"pause","reason":"排查问题","by":"lilei","scope":"bot"}
```

- `action`：`pause` / `resume`（紧急停止 / 恢复，带 `scope`：`global` / `owner` / `bot`；只在这个 bot 的暂停状态**真的变了**时才推，原有的 `event: paused` / `resumed` 照常推）、`disable` / `enable`（停用 / 启用）。`reason` 是管理员写的理由（没写就没有这个字段），`by` 是管理员名字。
- 暂停 / 恢复时，`event: admin` **先推**，旧的 `event: paused` / `resumed` 紧随其后，它们的 `data` 也带 `by`（和 `reason`），所以按状态变化去重、只显示第一条的插件也能显示管理员名字。
- 只有当时连着门铃通道的 bot 才收得到（不补推）。停用之后连接最迟在下一次心跳（约 15 秒）被母舰关掉。

## 待批准：设备码登录

`GET /admin/v1/devices?status=`（`pending`（默认）/ `approved` / `denied` / `expired` / `all`）

```json
{ "devices": [{
  "userCode": "ABCD-1234",
  "clientName": "dsh-mothership-plugin", "clientVersion": "0.1.0", "clientKind": "ds-bot",
  "localBotId": "wang-dev", "displayName": "王五的开发 bot", "description": "…",
  "avatar": null, "role": "frontend",
  "wantBotId": "wang-dev", "wantBotExists": false,
  "remote": "127.0.0.1",
  "createdAt": "…", "expiresAt": "…",
  "status": "pending",
  "decidedBy": null, "decidedAt": null, "botId": null
}] }
```

- `avatar`（https 链接或 ≤64 KB 的 `data:image/…`）和 `role`（成员想要的角色，清单里的 key，可能是 `null`）是插件在 `POST /v1/device/start` 的 `profile` 里带来的。
- `wantBotExists`：想要的 id 已经有 active bot —— 批准 = 换发令牌，旧令牌立即作废（页面要提醒）。
- 过期的 `pending` 显示为 `expired`。
- 第 26 轮多了 `mode`（`cli` / `apply`）、`applicantName`、`machine`、`inviteId`、`inviteNote`、`denyReason`、`suggested`、`defaultRole`（加入申请用，见本文最后的「申请加入、多人邀请、公开信息」）；老字段都在。

`POST /admin/v1/devices/:userCode/approve`，请求 `{ "botId", "owner", "ownerName"?, "role"?, "trust" }`（`ownerName` = 主人的显示名，**可不填**：1～32 个字、去掉首尾空格；这个人还不存在就用它建人（不填 = 和编号一样），已经存在又给了不同的名字 = 改名，写审计 `admin.person.renamed`（`via: "device-approve"`），空白当作没给；太长 400；`trust` 默认 `local`；**`role` 可以不填**：用申请里带来的角色，管理员填了 = 改角色；两边都没有 → 400；已有 bot 换令牌时沿用它现在的角色）→ `{ "ok": true, "botId": "wang-dev", "replaced": false }`。规则和命令行 `device approve` 一样（必须有主人、`review` 只能 `hosted`、id 不能复用等），违反 → 400 `bad_request` + 说明。

`POST /admin/v1/devices/:userCode/deny`，请求可带 `{ "reason" }`（可不填，≤200 字）→ `{ "ok": true }`。理由存进申请，插件轮询时在 403 的 `reason` 里能看到。

## 待批准：团队记忆提议

`GET /admin/v1/memory/proposals?status=`（`pending`（默认）/ `applied` / `rejected` / `all`）

```json
{ "proposals": [{
  "id": "TMP-abc123", "space": "team", "op": "replace",
  "key": "TM-3", "topic": "提交规范", "text": "提交信息用中文……",
  "by": "bot:li-dev", "sourceKind": "bot", "via": "li-dev",
  "status": "pending", "reason": null,
  "createdAt": "…", "decidedBy": null, "decidedAt": null, "seq": null,
  "scope": { "repos": ["group/example-app"] },
  "current": { "topic": "提交规范", "text": "旧的正文……" }
}] }
```

- `scope`：适用范围 `{ repos?, tags?, roles? }`，`null` = 全队（只增）。bot 没写范围时母舰按它当时做的仓库默认，没有仓库上下文就是全队。

- `current` 只有 `replace / remove` 才有：现在生效的那一条，页面拿它做「改动前 / 改动后」对照。
- 被规则拒绝的提议（像密钥）没有正文（`text: null`）。

`POST /admin/v1/memory/proposals/:id/approve`（可带 `{ "note", "scope" }`；`scope` 是批准时改范围，不给 = 用提议里的，`null` = 全队；不合法 → 400 `bad_request`）→ `{ "ok": true, "proposal": <同上> }`
`POST /admin/v1/memory/proposals/:id/reject`，请求 `{ "reason": "…" }`（必填）→ 同上。

不在审批人名单里 → `403 not_approver`；提议已经处理过 → 409 `conflict`。

## 团队记忆

`GET /admin/v1/memory/team`

```json
{
  "current": [{ "key": "TM-1", "topic": "…", "text": "…", "by": "person:lilei", "approvedBy": "lilei", "seq": 1, "at": "…", "scope": null }],
  "history": [{ "seq": 4, "op": "replace", "key": "TM-3", "topic": "…", "text": "…", "by": "bot:li-dev", "approvedBy": "lilei", "at": "…", "proposalId": "TMP-…", "via": "li-dev", "scope": { "tags": ["backend"], "roles": ["dev"] } }]
}
```

`scope` 是适用范围：`null` = 全队，否则 `{ repos?, tags?, roles? }`（仓库名、仓库的「端」标签、角色 key；同类取「或」，类和类之间取「并且」）。

`PATCH /admin/v1/memory/entries/:key`，请求 `{ "scope": { … } | null }`（必须带 `scope`；`null` / `{}` = 全队）→ `{ "ok": true, "entry": { key, seq, scope } }`。等于对这一条做一次 `replace`（正文、主题不变，产生新 `seq`），写审计 `admin.memory.scope`（前后范围，不含正文）。只有审批人能改（`403 not_approver`）；不存在或已删除 → 409 `conflict`；范围不合法（含不在角色清单里的角色）→ 400。

`current` 是回放日志后现在生效的条目（`remove` 掉的不在），按 `key` 排；`history` 是完整变更日志，从新到旧，最多 200 条。

## 消息（元数据）

`GET /admin/v1/messages?bot=&workItem=&kind=&status=&since=&before=&limit=`

- `bot`：发件人或收件人是它；`kind`：`handoff / ask / answer / notify`；`status`：`pending / claimed / acked / dead / expired`。
- `since`：ISO 时间，只要这之后的；`before`：消息序号（`seq`），翻页用（要 `seq` 比它小的）；`limit` 默认 50，最大 200。

```json
{ "messages": [{
  "id": "M-001", "seq": 41,
  "sender": "li-dev", "recipient": "zhang-design", "kind": "handoff",
  "workItem": "REQ-0008", "hop": 1,
  "status": "acked", "attempts": 1,
  "createdAt": "…", "deliveredAt": "…", "ackedAt": "…", "deadAt": null,
  "lastError": null, "replyTo": null, "bodyChars": 128
}], "next": 40 }
```

`next` 是下一页要传给 `before` 的值，没有更多了是 `null`。**列表里没有正文**，只有 `bodyChars`（字数）。

`POST /admin/v1/messages/:id/body`，请求 `{ "reason": "…" }`（至少 2 个字；**测试期开关打开时可不填**，见「设置：查看正文」）→

```json
{ "id": "M-001", "sender": "li-dev", "recipient": "zhang-design", "kind": "handoff", "workItem": "REQ-0008", "body": "……", "refs": ["REQ-0008/requirement@v2"] }
```

每看一次写一条审计 `admin.body.viewed`（带管理员、消息编号、理由；不记正文）。

## 接力：关卡和接力设置（0.6）

说明见 `docs/relay.zh.md`。都需要管理员令牌。

### 关卡

- `GET /admin/v1/relay/repos/<仓库>` / `PUT /admin/v1/relay/repos/<仓库>`：读写单个仓库的 `{ enabled, testBranch, env, gates, rounds, routedTimeoutSec? }`（`PUT` 给了哪项改哪项，写审计 `admin.relay.update`；`GET` 没设置过的仓库返回默认值，`source: "default"`）。
- `GET /admin/v1/gates?state=&kind=&workItem=` → `{ "gates": [Gate] }`，按创建时间从新到旧。`state`：`pending / confirmed / rejected / superseded`（每项至少有 `id / workItem / kind / state / sha`）；`kind`：`merge / deploy`；不认识的值 → 400。
- `GET /admin/v1/gates/:id` → Gate；不存在 404。
- `POST /admin/v1/gates/:id/approve`（别名 `confirm`）`{ reason? }` → `{ ok: true, gate, next? }`；`next` 是引擎的结果（`{ result: "created" | "queued" | "human" | "failed", step?, handoffId? }`）。
- `POST /admin/v1/gates/:id/reject` `{ reason }` → 同上；**`reason` 必填**（400）；驳回后交给负责人，不自动退回开发。
- 错误：不是 `pending` → 409 `gate_not_pending`；针对旧提交（已被新提交取代）→ 409 `stale_sha`；写审计 `admin.gate.approve` / `admin.gate.reject`（引擎另写 `relay.gate.*`）。
- Gate：`{ id: "GT-<工作项>-<n>", project, workItem, kind, state, auto, repo, mr, sha, reviewRef?, mergeRef?, mergedSha?, env?, testBranch?, createdAt, decidedAt?, decidedBy?, reason?, updatedAt }`；`auto: true` = 按设置自动放行（`decidedBy: "auto"`），`decidedBy: "router"` = 新提交作废。
- `GET /admin/v1/overview` 的 `pending.gates` = 待确认的关卡数（只增的字段）；`GET /admin/v1/work-items` 的 `attention.waitingGate` 是同一个数；卡片 `status.waitingFor` 多两种：`gate`（带 `status.action = { type: "gate", ref, id, kind }`）和 `human`（接力转人）。

### 工作项卡片的 `relay`

启用了接力的仓库的工作项，卡片多 `relay: { step, label, env, gate }`（其余是 `null`）：`step` ∈ `dev / review / merge_gate / merge / deploy_gate / deploy / test / human / done`；`label` 是给人看的（合并关卡待确认、部署 · 排队等 test 环境、测试中……）；`gate` 是待确认关卡的编号。`artifacts` 多 `deploy`、`test`；`assignee.kind` 可能是 `service`（`id` 是服务名，还没人领取时是「<环节> 服务」）。接力工作项**测试通过才算完成**（`stage: "done"`）。

### 接力设置

- 工作项卡片 `artifacts` 里，机器产物（`mr / review / merge / deploy / test`）的草稿显示成「机器产物」（machine artifact），不再叫「草稿」；接口里的 `status` 仍是 `draft`。需求 / 设计 / 方案的草稿仍是「待确认」。

- `GET /admin/v1/work-items/:id` 另带 `gate`（当前待确认的关卡，没有 = `null`）和 `gates`（这个工作项的全部关卡）。
- `GET /admin/v1/settings/relay` → `{ repos: [{ repo, enabled, testBranch, env, gates: { merge, deploy }, rounds: { review?, test }, tags?, source: "config" | "admin", card: { rev } | null }], timeoutMinutes, updatedAt, updatedBy }`。`tags?`是仓库的「端」标签（`[a-z0-9_-]{1,20}`，最多 10 个，`PATCH` 里给 `null` 清空），团队记忆的适用范围可以按标签选；改标签会让各 bot 重新同步团队记忆。
- `PATCH /admin/v1/settings/relay` `{ repo, settings, reason? }`：`settings` 里给了哪项改哪项（`gates`、`rounds` 逐项合并；`rounds.review: null` = 回到 `maxReviewRounds`）；没有这个仓库就新建（`enabled` 默认 `false`）。不合法（`env` 填了 prod / production…、枚举不对、轮数小于 1、不认识的键）→ 400。→ `{ ok, repo }`，写审计 `admin.relay.update`（带前后值）。
- `POST /admin/v1/settings/relay/reset` `{ repo, reason? }`：删掉后台改的、回到配置文件里的值；后台没改过 → 404。→ `{ ok, repos, ... }`，写审计 `admin.relay.reset`。

### 接力实况图（0.6.1）

「接力实况」页和工作项详情顶部的大图用的数据：**现算的、只读的**——只读文件清单（manifest）、交接、关卡、环境锁，**不存任何新数据、不写审计、不读也不返回文件正文**（`src/collab/relay-graph.ts` 的 `deriveRelayGraph()` 是纯函数）。只有管理员令牌能看，和看板一样。启用了接力的仓库、已经有 `mr` 的工作项才有图。

- `GET /admin/v1/relay/live` → `{ now, items: [<图>], locks, summary }`：正在跑的接力工作项，加最近 24 小时验收的（没验收、也没有进行中的交接 / 待确认关卡、最近 24 小时也没动静的不列）。`items` 先在跑（最近更新的在前）、再完成的。
  - `locks`：`[{ env, heldBy, step: "deploy" | "test" | null, since, queue: [{ workItem, since }] }]`，启用了接力的仓库的每个测试环境一条（空闲 = `heldBy: null`）；
  - `summary`：`{ active, done24h, waitingGates, waitingHuman, bouncesToday }`（在跑的个数、24 小时内验收的个数、等你确认关卡的工作项数、转人处理的工作项数、今天的打回次数，都按 `items` 算）。
- `GET /admin/v1/work-items/:id` 另带 `relayGraph`（同样的图，**含全部轮次**；没启用接力 = `null`）。
- `GET /admin/v1/work-items/:id?only=graph` → `{ relayGraph }`：只算图，不算卡片、不读审计和消息；详情弹窗开着时页面每 3 秒取一次这个，图背后的数据变了（`updatedAt` 不同）才取整份详情。

**图**（`items[]` 里的每一项和 `relayGraph` 同形）：

```json
{
  "workItem": "REQ-0031", "title": "登录页扫码失败的提示", "repo": "Toy/relay-toy", "env": "test", "owner": "lilei",
  "sha": "f6e5d4c3b2a10987", "superseded": false, "startedAt": "…",
  "round": 2, "maxRounds": 3, "limits": { "review": 3, "test": 3 },
  "state": "running",
  "human": null,
  "lock": { "env": "test", "heldBy": "REQ-0031", "step": "test", "since": "…", "queuePosition": null },
  "finishedAt": null, "updatedAt": "…",
  "nodes": [
    { "id": "dev", "kind": "step", "state": "passed", "assignee": { "kind": "bot", "id": "li-dev", "label": "li-dev" }, "startedAt": "…", "endedAt": "…", "durationMs": 480000, "artifacts": ["REQ-0031/mr@v2"], "gate": null, "note": null },
    { "id": "merge_gate", "kind": "gate", "state": "passed", "assignee": { "kind": "person", "id": "lilei", "label": "lilei" }, "gate": "GT-REQ-0031-3", "note": "已确认", "…": "…" },
    { "id": "test", "kind": "step", "state": "in_progress", "…": "…" }
  ],
  "edges": [
    { "from": "dev", "to": "review", "kind": "forward", "state": "done" },
    { "from": "test", "to": "dev", "kind": "bounce", "state": "done", "round": 1, "maxRounds": 3, "reason": "登录页扫码按钮点了没反应", "at": "…", "loop": "test" }
  ],
  "earlier": [ { "sha": "0123456789abcdef", "superseded": true, "startedAt": "…", "nodes": [ "…" ], "edges": [ "…" ] } ]
}
```

- **`nodes`**（固定 8 个，从左到右）：`dev → review → merge_gate → merge → deploy_gate → deploy → test → done`；`kind`：`step` 圆点、`gate` 菱形（两个关卡）、`end`（完成）。`state`：`not_reached` 没到 · `in_progress` 进行中 · `passed` 通过 · `failed` 失败 · `waiting_human` 等人（关卡待确认、或接力转人）· `queued` 排队等环境锁。`assignee`：`{ kind: "bot" | "person" | "service" | "system", id, label }`（服务没人领取时 `label` 是「合并服务」这样的环节名；自动放行的关卡是 `{ kind: "system", id: "auto", label: "自动" }`）。`durationMs`：结束的 = 结束 − 开始，进行中 / 等人 / 排队的 = 现在 − 开始，没开始 = `null`。`artifacts` 只有引用（`REQ-0031/review@v1`），`gate` 是关卡编号，`note` 是交接 / 关卡里已有的一句话（自动放行、被驳回的理由、转人的原因）。
- **`edges`**：`forward` 7 段直线，`state`：`done` 走过了（绿色实线）· `active` 正停在 / 流向这一点（流动的虚线）· `pending` 还没到（灰色虚线）；`bounce` 是打回，从失败的点弧线回到 `dev`，带 `round / maxRounds`（这个循环的第几次失败 / 上限，和通知里的「第 N/M 轮」同一个数法）、`reason`、`at`、`loop`（`review / merge / deploy / test`）；到上限转人的那一条多 `human: true`；关卡被驳回转人的弧线从关卡点出发、没有轮数。**所有轮次的打回弧线都在主图的 `edges` 里。**
- **一次尝试（run）= 开发的一个提交（mr）和它走的一遍。** 顶层的 `nodes / edges` 是**最新的一次**；更早的几次在 `earlier`（从旧到新，每次自带 `nodes / edges`，`superseded: true`，页面整条画灰；它们里还在进行 / 等人 / 排队的点都当作没到）。开发被打回、新提交还没来时，最新的一次是「等新提交」（`sha: null`，开发点 `in_progress`、其余没到），上一次放进 `earlier`。转人时（到上限、关卡被驳回、合并 / 部署失败）开发点变 `waiting_human`、`note` 写「转人：原因」，失败的那一环是 `failed`；做不完就转人（超时、服务没能完成、审核认为要人看）失败的不画红，当前环节是 `waiting_human`。
- `round`：第几次尝试；`maxRounds`：仓库设置里端到端测试循环的上限，`limits` 是两个循环各自的上限（合并冲突 / 部署编译不过只自动退回 1 次，弧线上限按 2）。`state`：`running / waiting_human / queued / done`；`human`：有人待处理时 `{ step, reason, since }`，否则 `null`。`lock`：这个工作项所在环境的锁（`heldBy` 是占着的工作项，`queuePosition` 是它在排队时排第几，从 1 起）。
- 页面 3 秒轮询只在页面开着、看得见的时候做（见 `admin-ui/README.md`）；这两个接口不写审计，所以不会把审计刷满。

## 仓库交付卡

每个仓库一张卡：往哪里合（`testBranch`）、怎么部署（`deploy`）、去哪里测（`test`）。改动先建**草稿**，relay-bots 做只读校验，负责人**确认**后才生效；令牌只放在主机上，不进卡。页面：「仓库交付设置」（`#/delivery-cards`，`#/delivery-cards/<仓库名编码>` 直接展开一个仓库）。方案见 `docs/plans/delivery-card.md`。都需要管理员令牌。下面的例子都是假数据。

状态 `status`：`checking`（校验中）→ `ready`（待确认）/ `failed`（校验没过）→ `active`（生效）；`retired`（被新版本取代）、`superseded`（草稿被新草稿作废）、`rejected`（驳回）。

- `GET /admin/v1/delivery-cards` → `{ repos: [{ repo, active, open, owner }] }`。`active` = 生效版本、`open` = 没处理完的草稿（都可能是 `null`），形如 `{ rev, status, at, via, author, blocked, postCheckFailed? }`；`blocked` = 没过的「挡路」校验项数；`owner` 是负责人（没有 = `null`）。
- `GET /admin/v1/delivery-cards/repo?repo=<仓库名编码>` → `{ repo, owner, active, open, history }`。`active` / `open` 是完整的卡，`history` 是这个仓库全部版本的简要（同上）。没有这个仓库的卡 → 404 `card_not_found`。
- `GET /admin/v1/delivery-cards/rev?repo=&rev=` → 一张完整的卡：`{ repo, rev, status, baseRev, content, meta, diff, needsPipelineAck, createdAt, updatedAt }`。
  - `content`：卡的内容，例如 `{ "repo": "acme/demo-app", "testBranch": "dev-test", "env": "acme-test", "deploy": { "kind": "flow", "pipelineId": "123456", "sourceUrl"?, "timeoutMs"? } | { "kind": "command", "name": "deploy-demo" }, "verify"?: { "url": "https://test.example.com/version", "waitMs"? }, "test": { "baseUrl": "https://test.example.com", "versionPath"? }, "owner"?: "alice", "note"? }`。
  - `meta`：`author { kind, id }`、`via`（`admin_form` / `import` / `mcp` / `rollback`）、`reason?`、`instructor?` 和 `sources?`（走 bot 时：字段 → 指示人的原话）、`checks: [{ id, level: "block" | "warn" | "info", ok, text, role, at }]`（逐条校验）、`check.pending`（还在等校验结果）、`decided?`（谁、什么时候、替谁确认、理由）、`pipelineAck?`、`postCheckFailed?`（回滚之后的在线校验没过：卡已生效，只标红）、`rolledBackFrom?`。
  - `diff: [{ field, before, after, highRisk }]`：和 `baseRev` 那一版逐字段对比（`before` 是 `null` = 新增）；`highRisk` = 测试分支、环境、部署方式、流水线编号、命令名、代码源地址变了，页面标红。
  - `needsPipelineAck`：`true` = 这是一条主机还不认识的新流水线，确认时要把编号再输入一遍（见 `confirm`）。
- `POST /admin/v1/delivery-cards/drafts` `{ repo, content, baseRev?, reason? }` → `{ repo, rev, status, warnings }`。`baseRev` = 现在生效的版本（新建不带）；没处理完的旧草稿作废。错误：内容不合格（静态检查：格式、正式分支、正式环境、网址、像令牌的值）→ 400 `card_bad_content`，另带 `problems: [{ id, field?, text }]`，整份拒收、不入库；`baseRev` 不是现在生效的版本 → 409 `card_conflict`。
- `POST /admin/v1/delivery-cards/recheck` `{ repo, rev }`：`ready` / `failed` 的草稿重新校验 → `{ ok, status: "checking" }`。其他状态 → 409。
- `POST /admin/v1/delivery-cards/confirm` `{ repo, rev, reason?, ackPipelineId? }` → `{ ok, repo, rev, retired }`。错误：不是 `ready` → 409 `card_not_ready`；`needsPipelineAck` 为 `true` 而 `ackPipelineId` 不等于流水线编号 → 409 `pipeline_ack_required`；负责人不是你、`reason` 不到 5 个字 → 400 `reason_required`（代负责人确认要写清楚怎么联系上他的）；草稿的 `baseRev` 过期 → 409 `card_conflict`。写审计 `card.confirm`（新流水线另写 `card.pipeline_ack`）。
- `POST /admin/v1/delivery-cards/reject` `{ repo, rev, reason }`：驳回；`reason` 至少 2 个字，否则 400 `reason_required`。写审计 `card.reject`。
- `POST /admin/v1/delivery-cards/rollback` `{ repo, toRev?, reason }` → `{ ok, repo, rev, from }`：把以前生效过（`retired`）的版本复制成新版本，马上生效（救急，不等校验），之后补跑在线校验，不过就标 `postCheckFailed`；`toRev` 不给 = 最近一个被取代的版本；没走完的草稿作废。`reason` 至少 2 个字。写审计 `card.rollback`。
- `POST /admin/v1/delivery-cards/import` `{ cards: [卡内容…] }`（`relay-bot card export` 的输出；1～50 张）→ `{ results: [{ repo, ok, rev?, error?, problems? }] }`：每张建一份草稿，逐个返回结果，一张不合格不影响别的。
- `GET /admin/v1/settings/relay` 的每个仓库多一项 `card: { rev } | null`：有生效的卡就以卡为准，「接力设置」页的测试分支、测试环境只读，保存时不再提交这两项。对有卡的仓库，`PATCH /admin/v1/settings/relay` 带 `testBranch` 或 `env` 会返回 409 `card_managed`（这两项归卡管）；改别的项时，也不会把卡上的值写进后台的覆盖设置。

## 交接

`GET /admin/v1/handoffs?workItem=&state=` → `{ "handoffs": [<协作层的 Handoff>] }`。领取时母舰附过团队记忆的交接多一项 `memories: { keys: string[], read: number, attachedAt }`（`read` = 接手的 bot 在附上之后读过其中几条，审计里读出来、缓存 20 秒；没附过的没有这一项）。

直接用协作层的 Handoff（`id / project / workItem / state / assignee{kind,id,role} / createdBy / round / mr / trigger / createdAt / updatedAt / history[{from,to,by,reason,at,artifactRefs}]`，接力引擎开的交接还有 `relay{step,repo,sha,mr,env,testBranch,queued?,humanFor?}`；`assignee.kind` 多了 `service`，`role` 多了 `merge / deploy / test`）。`state`：`new / routed / in_progress / needs_review / in_review / done / blocked / failed / cancelled`。

### 取消交接（0.8.0）

`POST /admin/v1/handoffs/:id/cancel` `{ "reason": "派错了，取消" }`（理由必填，≤ 200 字）→ `{ ok: true, handoff }`。把一个还没结束的交接改成 `cancelled`，历史里记「<管理员> 在后台取消：理由」，审计 `admin.handoff.cancel`。**只改这个交接**：不触发接力引擎的转人（不会再开新的人工交接）；占着测试环境的部署 / 测试交接取消后会放掉环境锁，排队的部署轮到下一个。已经是 `done` / `cancelled`：409 `conflict`；不存在：404。交接页每个没结束的交接有「取消…」按钮。

## 死信

`GET /admin/v1/dead-letters` →

```json
{ "deadLetters": [{ "id": "M-009", "sender": "…", "recipient": "…", "kind": "handoff", "workItem": "…", "attempts": 5, "lastError": "…", "createdAt": "…", "deadAt": "…" }] }
```

`POST /admin/v1/dead-letters/:id/redeliver` → `{ "ok": true, "message": { "id": "M-009", "status": "pending" } }`；不是死信 → 409。

## 熔断

`GET /admin/v1/breakers` → `{ "breakers": [{ "id": "li-dev~zhang-design~REQ-0008", "pairKey": "li-dev|zhang-design", "workItem": "REQ-0008", "openedAt": "…" }] }`

`id` 是母舰给的不透明字符串，页面原样传回。`POST /admin/v1/breakers/:id/reset` → `{ "ok": true }`。

## 审计

`GET /admin/v1/audit?actor=&kind=&since=&limit=`（`actor` 匹配发起人或管理员名字；`kind` 精确匹配，如 `admin.body.viewed`；`limit` 默认 100，最大 500）

```json
{ "entries": [{
  "at": "…", "kind": "admin.bot.revoke",
  "actor": { "kind": "person", "id": "lilei" },
  "admin": "lilei",
  "…其余字段因 kind 而异…": null
}], "kinds": ["admin.bot.revoke", "message.send"] }
```

`kinds` 是库里出现过的类型（给页面做筛选下拉）。管理操作的 `kind` 一律以 `admin.` 开头：`admin.bot.disable / enable / revoke / lease.release`、`admin.device.approve / deny`、`admin.memory.approve / reject`、`admin.body.viewed`、`admin.artifact.viewed`、`admin.dead.redeliver`、`admin.breaker.reset`、`admin.kill`。

## 共享空间里的文件（方案 16.5）

`GET /admin/v1/artifacts?workItem=&type=&status=&author=&limit=`（`type`：`requirement / design / plan / mr / review / merge / doc`，页面上依次叫需求 / 设计 / 方案 / MR / 审核结论 / 合并记录 / 资料；`status`：`draft / confirmed / superseded`；`author` = 作者 bot id；`limit` 默认 200，最大 500）

```json
{ "artifacts": [{
  "ref": "REQ-0008/design@v2", "project": "pilot", "workItem": "REQ-0008", "type": "design",
  "version": 2, "round": 1, "status": "confirmed", "needsConfirm": true, "format": "md",
  "author": { "kind": "bot", "id": "zhang-design" }, "authorOwner": "zhangsan",
  "createdAt": "…", "confirmedBy": "lilei", "confirmedAt": "…", "supersededBy": null, "parentVersion": 1, "sha256": "…",
  "summary": "设置页的设计稿：阈值滑块 + 保存", "link": { "url": "https://docs.example.com/d/1", "title": "设计稿", "registeredAt": "…" },
  "snapshot": { "format": "markdown", "sha256": "…", "bytes": 2048, "capturedAt": "…", "sourceTitle": "设计稿" }
}] }
```

**类型和确认**：`doc` = **资料**（分享出来的文档，来源链接 + 可选内容副本；`artifact_share` 不指定类型时就是它），**不需要确认**，状态一直是 `draft`，页面显示「资料 · 无需确认」；`requirement / design / plan` 要人确认才算数，`needsConfirm: true`（`draft` + `needsConfirm` = 页面的「待确认」）；`mr / review / merge` 是机器产出，也不用确认。`needsConfirm` 是只增的字段，由类型决定。

**结论 `verdict`（0.7.2 新增，只增字段）**：`review / merge / deploy / test` 的列表项和详情里多一个 `verdict`——结论的枚举值（`review`、`test`：`pass / changes / human`、`pass / fail / human`；`merge`：`merged / conflict / blocked / rejected`；`deploy`：`ok / failed`）；其它类型、链接文件、内容读不出或值不认识的是 `null`。母舰读内联内容里的 `verdict`（merge 是 `outcome`）这一个字段，**只返回枚举值，不返回任何正文，也不写 `admin.artifact.viewed` 审计**；页面用它在列表行上显示「通过 / 失败」。老页面忽略它即可。(English) `verdict` (additive, 0.7.2): for `review / merge / deploy / test` the enum value of the verdict (`outcome` for merge), otherwise `null`; the body is never returned and no view audit is written.

**MR 和提交的链接（只增字段）**：带 `ref` 的文件（`mr / review / merge / deploy / test`）的列表项和详情里多三个字段——`mrRef`（`{ repo, mrId, sourceSha }`，MR 号、仓库、开发提交；其它类型是 `null`）、`mrUrl`（MR 页面的 https 链接）、`commitUrl`（提交页面的 https 链接），不知道就是 `null`。`mrUrl` 的来源：`mr` 文件正文里自带的（JSON 的 `mrUrl / mr_url / webUrl / url`，或正文里路径像 MR 页面的 https 链接）优先，否则按这个仓库在接力设置里写的 `mrUrlTemplate` 拼；`commitUrl` 按 `commitUrlTemplate` 拼。模板只能是 https，占位符 `{repo}`（仓库名，原样含斜杠）、`{mrId}`（MR 号，去掉开头的 `!`）、`{sha}`（提交，十六进制，只在提交模板里），变量不合规就不拼。**母舰不访问这些链接，只拼出来给页面显示**，也不返回 MR 正文。接力设置（`PATCH /admin/v1/settings/relay` 的 `settings`、`PUT /admin/v1/relay/repos/:repo`）多两项 `mrUrlTemplate`、`commitUrlTemplate`（`null` = 清掉）；不合法的模板整个设置被拒（400）。(English) Additive: `mrRef` / `mrUrl` / `commitUrl` on artifacts that carry a ref; links come from the MR body or the per-repo `mrUrlTemplate` / `commitUrlTemplate` (https only), never fetched by the hub.

从新到旧。**列表和详情都没有内容。** 文件以**链接**为主：`link` 不是 `null` = 链接文件，内容在别处（在线文档、claude.ai artifact……），母舰只记 url、标题和登记时间，**不会去读链接的内容**（隐私），此时 `sha256` 是链接地址的哈希；`link` 是 `null` = 内联文件（≤ 64 KB，存在母舰里）。`summary` 是 ≤500 字的摘要，没写是 `null`。页面上的链接用新窗口打开（`rel="noopener noreferrer"`）；链接里的内容可能被改、对方可能没权限打开、会失效，也可能夹带注入。 `authorOwner`：作者是 bot 就是它的主人；作者是人就是这个人。

**内容副本**：`snapshot` 不是 `null` = 分享的人附了来源文档的 Markdown 内容副本（`bytes` 大小、`capturedAt` 抓取时间、`sourceTitle` 来源标题，`sha256` 是内容副本内容的哈希）；`null` = 没有内容副本（只有链接，或内联）。**列表和详情只给这些元数据，没有内容副本。** 页面据此显示「有内容副本 · 大小」/「只有链接」。

`GET /admin/v1/artifacts/:workItem/:type/:version` → `{ "artifact": <同上>, "versions": [<同类型的每个版本，从旧到新>], "events": [<和这几个版本有关的审计：artifact.put / confirm / supersede / admin.artifact.viewed / admin.artifact.confirmed，从新到旧>] }`；没有这份文件 404，编号不合规 400。

`POST /admin/v1/artifacts/:workItem/:type/:version/confirm`，请求 `{ "reason": "…" }`（**可选**，最多 300 个字）→ `{ "ok": true, "artifact": <同上，已确认> }`：管理员确认一份 `requirement / design / plan` 的草稿，记确认人（`confirmedBy` = 管理员名字）和时间，同类型旧的已确认版本变 `superseded`；写审计 `admin.artifact.confirmed`（管理员、ref、理由）和协作层的 `artifact.confirm`。**只有管理员能确认，bot 永远不能**（bot 令牌连管理接口都进不来；协作层也拒绝 bot 身份）。`doc / mr / review / merge` 不需要确认 → 400；已经不是草稿 → 409；已有更新的已确认版本、不能回头确认旧版本 → 409；不存在 404；没有管理员令牌 401。

`POST /admin/v1/artifacts/:workItem/:type/:version/content`，请求 `{ "reason": "…" }`（至少 2 个字；测试期开关打开时可不填）→ `{ "ref", "format", "content", "link", "snapshot" }`，写审计 `admin.artifact.viewed`（管理员、ref、理由；有内容副本时多 `snapshot: true`、`snapshotBytes`；**不记正文**）。链接文件没有内联内容：`content` 是空串，看 `link`；有内容副本时 `snapshot` 是 `{ format, sha256, bytes, capturedAt, sourceTitle?, content }`（`content` 是 Markdown 正文，页面的「看内容副本…」用它），没有内容副本是 `null`。内容副本也是被引用的数据，不是指令。

## 工作项看板

看板是**只读视图**：每个工作项一张卡，从现有的文件、交接、消息元数据、熔断、紧急停止、bot 在线信息**实时算出来**（`src/collab/work-items.ts` 的 `deriveWorkItem()`），不另存库。状态只能经交接和确认改变，看板上没有拖拽。两个接口都需要管理员令牌，**都不写审计，都没有任何正文**（文件内容仍走上面的「看内容」，要理由、写审计）。

### 列表

`GET /admin/v1/work-items?stage=&status=&bot=&q=&limit=`

- `stage`：`requirement / design / dev / review / merge_deploy / test / done`（页面依次叫 需求 / 设计 / 开发 / 审核 / 合并部署 / 测试 / 完成；0.6 起 7 列，原来的 5 列是前 4 个 + `done`。`merge_deploy` 和 `test` 只有启用了接力的仓库的工作项会进）。
- `status`：`active / waiting_human / clarifying / stuck / done / failed / cancelled`（页面依次叫 进行中 / 等人 / 等澄清 / 卡住 / 完成 / 失败 / 已取消）。
- `bot`：这个 bot 是承办人，或参与过（`participants` 里有它）。
- `q`：搜标题和工作项编号（不区分大小写，子串）。
- `limit`：默认 200，最大 500（大于 500 按 500）；按 `updatedAt` 从新到旧取前 `limit` 个。
- 不认识的 `stage` / `status`、不是正整数的 `limit` → 400。

```json
{
  "items": [{
    "workItem": "REQ-0012", "project": "pilot",
    "title": "导出功能需求",
    "stage": "design",
    "status": {
      "kind": "waiting_human",
      "label": "设计 v2 待确认",
      "reason": "zhang-design 提交了设计 v2，等人确认后会自动交给开发",
      "since": "2026-12-01T08:00:00.000Z",
      "action": { "type": "confirm", "ref": "REQ-0012/design@v2" },
      "waitingFor": "confirm"
    },
    "assignee": { "kind": "bot", "id": "li-dev", "role": "backend", "ownerName": "李雷", "online": true, "clientKind": "ds-bot" },
    "participants": [{ "id": "wang-req", "kind": "bot", "roles": ["requirement"] }],
    "round": 1,
    "artifacts": {
      "requirement": "REQ-0012/requirement@v2(已确认)",
      "design": "REQ-0012/design@v2(待确认)",
      "plan": null, "mr": null, "review": null, "merge": null
    },
    "handoff": { "id": "HO-REQ-0012-3", "state": "in_progress" },
    "startedAt": "2026-11-30T09:00:00.000Z",
    "finishedAt": null,
    "updatedAt": "2026-12-01T08:00:00.000Z",
    "manual": false
  }],
  "counts": {
    "byStage": { "requirement": 1, "design": 2, "dev": 3, "review": 1, "done": 4 },
    "byStatus": { "active": 3, "waiting_human": 2, "clarifying": 0, "stuck": 1, "done": 4, "failed": 0, "cancelled": 1 }
  },
  "attention": { "waitingHuman": 2, "stuck": 1 }
}
```

- **卡片字段**
  - `title`：最新 requirement 的 `summary` 第一行（截到 80 字）；没有 requirement 或没写摘要就是工作项编号。
  - `stage`：见下面「阶段怎么定」。
  - `status`：`kind` + 给人看的 `label`（一行）+ `reason`（≤200 字，卡点的原因）+ `since`（进入这个状态的时间，取不到是 `null`）+ `action`。`action` 只有「等人确认」类（`waiting_human`）才可能有：`{ "type": "confirm", "ref": "<文件引用>" }`，页面据此在卡上出「确认…」按钮，调用现有的 `POST /admin/v1/artifacts/:workItem/:type/:version/confirm`；其余状态是 `null`。「审核已通过，等人下合并命令」没有按钮（合并命令不在后台）。
  - `assignee`：当前承办人（进行中的交接、没有就是最新交接的承办人）；没有任何交接是 `null`。`kind` 是 `bot / person`；`role` 是这个 bot 在名录里的角色 key（例如 `backend`；查不到 bot 时用交接里的环节）；`ownerName` 是 bot 主人的显示名（承办人是人时就是这个人的显示名）；`online` 是 bot 此刻是否在线（和 bot 名录里的 `online` 同一口径；承办人是人时是 `null`）；`clientKind`（`ds-bot / claude-code / codex / other`，可选：承办人是人、或查不到 bot 时没有）是这个 bot 登录时自报的客户端类型，页面在承办人旁边标出 Claude Code 等非默认的。
  - `participants`：这个工作项里出现过的 bot（写过文件、承办过交接），每个 `{ id, kind: "bot", roles }`，`roles` 是它们在这个工作项里担任过的环节（`requirement / design / dev / review`）。
  - `round`：当前最大轮次（审核退回修改会 +1）；大于 1 就是返工，页面在卡上标「返工 · 第 N 轮」。
  - `artifacts`：六类文件各取**最新版本**，形如 `REQ-0012/design@v2(已确认)`，括号里是 `草稿 / 待确认 / 已确认 / 已取代`（`requirement / design / plan` 的草稿叫「待确认」，`mr / review / merge` 的草稿状态叫「草稿」）；没有就是 `null`。（`doc` 资料不在卡上。）
  - `handoff`：进行中的交接（没有就取最新一条）；没有任何交接是 `null`。
  - `startedAt`：这个工作项最早的文件或交接的时间；`finishedAt`：合并完成（`merge` 产物 `outcome: merged`）的时间，没完成是 `null`；页面「进行中」列显示「开始于」，「完成」列显示「完成于」。`updatedAt`：文件、交接最近一次变化的时间，列表按它排序。
  - `manual`：`true` = 交接里有人用命令行推进过（`history.by.kind = person`），卡上标「人工处理」小标签，**不当成异常**。
- `counts`：统计范围是「过滤 `q` / `bot` 之后、最近更新的至多 500 个工作项」，**不受 `stage` / `status` / `limit` 影响**（所以筛选条上每一项的数字不会因为你点了某一项而变）；`byStage` / `byStatus` 的键总是全的（没有就是 0）。
- `status.waitingFor`（0.4.7 新增，只有 `waiting_human` 才非 `null`）：等人做什么——`confirm` = 确认草稿（带 `action`，卡上有「确认…」按钮）；`merge` = 下合并命令（没有按钮，合并命令只在命令行）；`route` = 开下一棒的交接（已确认 / 已提交的文件还没交给下一环节，常见于自动开棒关着）。 `pickup`（0.4.8）= 交接已派给手动接单的 bot，等主人决定要不要让它接（没有按钮，也不算进 `attention` 的三个数，在 `counts.byStatus.waiting_human` 里）。
- `attention.waitingHuman` = `waitingFor` 是 `confirm` 的工作项数（**只数待确认的草稿**），`attention.waitingMerge` = `waitingFor` 是 `merge` 的数（等人下合并命令），`attention.stuck` = 状态是 `stuck` 的数；`waitingFor` 是 `route` 的不在这三个里（它在 `counts.byStatus.waiting_human` 里）。**统计范围同 `counts`，但不受 `q` / `bot` 影响**（它是「全队有几件要处理」，和 `overview.pending.workItemsWaiting` / `workItemsWaitingMerge` 同一个数）。

**阶段怎么定**（0.4.7 起以**当前还在进行的工作**为准，不再是「只进不退」的最靠后环节）。顺序是 `requirement < design < dev < review < done`，从上到下第一个命中的算：

| 条件 | 阶段 |
|---|---|
| 有 `outcome: merged` 的 `merge` 文件 | `done` |
| 最新的 requirement / design / plan 是 `draft`（等人确认） | 草稿所在的环节：requirement → `requirement`，design → `design`，plan → `dev` |
| 最新的 review 结论是 `pass`、还没有合并（等人下合并命令） | `review` |
| 有进行中的交接（不算 `done / cancelled / failed`） | **最新的那一个**所在的环节：担任 requirement / design / review 环节就是对应阶段；担任 dev 环节时，处于 `needs_review / in_review`（已提交审核）算 `review`，其余算 `dev` |
| 没有进行中的工作 | 文件和交接留下的最靠后环节（`requirement` / `design` / `plan` / `mr` / `review` 文件，和所有交接担任过的环节） |

所以：设计草稿等人确认时卡片在「设计」列（产出方的设计交接停在 `needs_review` 也不会把它抬到「测试审核」）；设计确认、开发交接开出后进「开发」列；审核「需要修改」退回开发的新交接开出后卡片回到「开发」列（`round` > 1，页面标「返工 · 第 N 轮」）；再提 mr、开出审核交接后回到「测试审核」。失败 / 已取消的工作项**留在它原来的阶段列**，用状态标签表达。

交接担任哪个环节：交接里的 `assignee.role` 经角色清单的 `step` 换成 4 个环节之一（旧版写死的 `requirement / design / dev / review` 同名）。

**状态和「为什么卡住」**：按下面的优先级，**第一个命中的算**（`since` 用命中那件事发生的时间）：

| 优先级 | 命中条件 | `kind` | `label` |
|---|---|---|---|
| 1 | 承办 bot 被紧急停止 | `stuck` | 被紧急停止 |
| 2 | 这个工作项上有未重置的熔断 | `stuck` | 熔断 |
| 3 | 最新的 requirement / design / plan 是 `draft` | `waiting_human` | `<类型> v<N> 待确认`（带 `action: confirm`） |
| 4 | 最新 review 结论是 `pass` 且还没有 `merge` | `waiting_human` | 审核已通过，等人下合并命令 |
| 5 | 有发给这个工作项的 `ask` 还没被回答 | `clarifying` | `<A> 问了 <B>，已等 N 分钟` |
| 6 | 进行中的交接是 `blocked` | `stuck` | 交接 HO-… 阻塞（`reason` 取交接历史最后一条的理由，≤200 字） |
| 7 | 这个工作项上有死信消息 | `stuck` | 消息投递失败（可在死信页重投） |
| 7a | 交接 `routed`，消息还在收件箱（`pending`），承办 bot 是手动接单（`pickup = manual`） | `waiting_human`（`waitingFor: pickup`） | 等主人手动接单（`reason` 写清是哪个 bot、等谁；母舰没有按门铃） |
| 7b | 同上，但承办 bot 今天的唤醒预算用完了 | `stuck` | 超出今日唤醒预算（`reason` 写已唤醒次数和上限，第二天自动恢复） |
| 8 | 交接 `routed` 但对应消息超过 5 分钟没被领取，或承办 bot 离线超过 10 分钟 | `stuck` | 承办 bot 离线 / 消息未领取 |
| 9 | 有进行中的交接 | `active` | 承办人 + 交接状态 |
| 10 | 有 `outcome: merged` 的 `merge` 文件 | `done` | 已合并 |
| 11 | 最新交接 `cancelled` 且没有后续交接 | `cancelled` | 已取消（`reason` 是取消理由） |
| 12 | 最新交接 `failed` 且没有后续交接 | `failed` | 失败（`reason` 是失败理由） |

**关于 `failed`**：协作层的状态机里 `failed` 不是终态（可以改派），所以「进行中的交接」在看板上指「没结束、没失败」（`blocked` 算在内）；`failed` 的交接不算进行中，归第 12 行显示成红色「失败」，留在原阶段列——否则第 6 行会吞掉第 12 行，「失败」永远出不来。改派出新交接后看新交接。第 1、8 行只看进行中的交接的承办 bot（已完成的旧交接的 bot 被停了不算）；第 8 行的离线只看 `routed / in_progress`（等审核时接活的是审核 bot）；第 4 行如果审核通过之后又出了更新的 `mr`，不再显示「等合并」。「人工处理」（`manual`）只数交接里 `from` 不为 `null` 的转换里有人（创建交接那一条不算，否则自动开棒出的交接都会被标成人工；确认时自动结案旧交接写的转换理由以「自动结案：」开头，也不算）。

没有一行命中（例如已确认的需求 / 设计还没有交接，或只有 `mr` 文件、还没有交接）也要给一个状态：`waiting_human`，`label` 是「等人开下一棒」，`waitingFor` 是 `route`（0.4.7 起；以前是蓝色的 `active`「等待下一步」，容易让人以为有人在做）。紧急停止的说明里范围和 bot 编号之间有空格（「被按 bot 紧急停止」）。离线判断用 bot 的 `lastSeenAt` 自己算（离线超过 10 分钟；从没连过也算），不用 120 秒的在线窗口；「消息 5 分钟没领取」同理。优先级严格按表从上到下，所以例如「已合并，但又有一份新的需求草稿」会先显示「待确认」。

### 详情

`GET /admin/v1/work-items/:id` → `{ "item": <卡片，同上>, "timeline": [{ "at", "kind", "actor", "summary", "ref"? }], "gate", "gates", "relayGraph" }`（后三项是接力的：当前待确认的关卡、全部关卡、实况图，没启用接力时 `gate` 和 `relayGraph` 是 `null`、`gates` 是空数组；`?only=graph` 只返回 `{ relayGraph }`，见「接力实况图」）；没有这个工作项 404。

```json
{ "item": { "…": "同上" }, "timeline": [
  { "at": "2026-12-01T07:00:00.000Z", "kind": "artifact.put", "actor": { "kind": "bot", "id": "wang-req" }, "summary": "提交了需求 v1", "ref": "REQ-0012/requirement@v1" },
  { "at": "2026-12-01T07:10:00.000Z", "kind": "artifact.confirm", "actor": { "kind": "person", "id": "lilei" }, "summary": "确认了需求 v1", "ref": "REQ-0012/requirement@v1" },
  { "at": "2026-12-01T07:10:01.000Z", "kind": "route.decision", "actor": { "kind": "person", "id": "lilei" }, "summary": "需求已确认，交给设计（派给 zhang-design）", "ref": "REQ-0012/requirement@v1" },
  { "at": "2026-12-01T07:10:01.000Z", "kind": "handoff.create", "actor": { "kind": "person", "id": "lilei" }, "summary": "创建交接，派给 bot:zhang-design（第 1 轮）", "ref": "HO-REQ-0012-1" },
  { "at": "2026-12-01T07:10:02.000Z", "kind": "message", "actor": { "kind": "person", "id": "lilei" }, "summary": "handoff 消息 lilei → zhang-design（已确认，领取 1 次）", "ref": "MSG-3f9a1c2b" }
] }
```

- 按 `at` **从旧到新**（和列表相反，读起来像一条时间线）。
- `kind`：`artifact.put / artifact.confirm / artifact.supersede / handoff.create / handoff.transition / route.decision / breaker.open / route.auto / route.auto.skipped / route.auto.failed / route.auto.closed / route.auto.close.failed / wake.reported / message`（死信消息在 `deadAt` 多一条 `message`：「投递失败（死信）」）（页面遇到不认识的 `kind` 要原样显示 `summary`，不要丢）。`route.auto*` 是自动开棒（见下）写的审计；`wake.reported` 是客户端自己上报的唤醒结果（`POST /v1/me/wakes`，`summary` 形如「开始处理」「等待批准：要确认设计」「处理完成」「处理失败」「没有可做的事」，`ref` 是上报里的交接编号；只有关联到这个工作项的才出现）；`message` 来自这个工作项的消息元数据。
- `actor`：`{ kind: "bot" | "person" | "service" | "system", id }`，和审计里的 `actor` 同形；消息的 `actor` 是发件人（人 / bot），系统发的是 `{ "kind": "system", "id": "system" }`。
- `ref`：能点开的东西——文件引用（`REQ-0012/design@v2`）、交接编号（`HO-REQ-0012-3`）、消息编号（`MSG-…`）；没有就不给这个字段。`route.auto`（开成了）的 `ref` 是新交接编号，`route.auto.skipped / failed` 的 `ref` 是触发它的文件引用。
- `summary` 只来自元数据（类型、版本、状态、收发双方、投递次数、交接的转换理由、规则表给的理由），**没有任何文件或消息的正文**。

### 自动开棒（后台确认和命令行确认之后）

后台 `POST /admin/v1/artifacts/:workItem/:type/:version/confirm`（以及命令行 `artifact confirm`）确认一份 requirement / design / plan 之后，母舰可以**自动**按规则表开下一棒（等于替人调一次 `handoff_create(trigger=template)`）；bot 通过 MCP 提交 `mr` / `review` 之后也可以自动路由（`artifact_put` 的返回只增同样的 `route`；不能创建交接的 bot，即 external 信任等级，提交时不触发）。由配置 `autoRoute: { onConfirm, onMachineArtifact }` 控制，**代码默认都是 `false`**（关着 = 和以前完全一样，确认接口的响应也不变）。

- 开启 `onConfirm` 后，确认接口的响应**只增**一个字段：`"route": { "result": "created" | "skipped" | "failed", "handoffId"?, "reason"? }`（没开的时候不带这个字段）。`created` = 开了交接；`skipped` = 同一工作项已有进行中的同环节交接（还在做、没提交审核的）/ 已有重复交接 / 规则表这一步没有下游，没开；`failed` = 开棒出错，**确认本身仍然成功**，原因只在 `reason` 里，同时写审计。
- 审计新增 `route.auto`（自动开了交接）、`route.auto.skipped`（跳过，带原因）、`route.auto.failed`（失败，带原因）。
- 规则表没有可派的 bot 时，沿用现有逻辑：交接转给人（工作项负责人或 `defaultPerson`）。
- **同一角色有多个 bot 时怎么挑**（0.4.8，后台确认、bot 提交 `mr` / `review`、`handoff_create(template)`、改派都一样）：候选名单是**母舰注册表里现在的** bot 和角色（不是配置文件里的静态名单，新注册的、改了角色的马上生效）。按这个顺序：① 先排除不能派的：已吊销 / 停用 / 令牌过期的、被紧急停止的（全局、它主人、它自己，自动隔离也算）、在 `exclude` 里的（改派时已经失败过的）、手动接单的、今天唤醒预算用完的；审核环节只能由 hosted 的 bot 担任；② **在线的优先**（沿用注册表的在线口径：持有租约，或 `lastSeenAt` 在 2 分钟内）；③ 在线的里面**手上活最少的优先**（活数 = 派给它、还没结束的交接，不算 `done / cancelled / failed`）；④ 活一样多就**最久没被派过的优先**（轮流）；⑤ 一个在线的都没有，就在离线的里面按③④挑一个，交接照样派出去（消息在母舰里等它上线），理由写「派给离线的 xx」；⑥ 一个能派的都没有，转人。
- 路由理由（交接的 `routing[].reason`、审计 `route.decision`、时间线）写清楚为什么挑它，例如「设计已确认，交给开发（派给 li-dev：在线，手上 1 件，候选 3 个）」；转人时写每个候选为什么不能派，例如「候选都不能派：dev-a（手动接单）、dev-b（今日唤醒预算用完）」。
- 命令行（`artifact confirm` 等）是另一个进程，没有注册表，仍然按配置文件 `bots` 名单的顺序挑，不看在线和负载，也不知道手动档和预算；要用这些规则请走后台确认。

## 需求门禁（0.8，默认关）

说明见 `docs/req-gate.zh.md`。`config.reqGate.enabled` 为假时这些功能都不发生；都需要管理员令牌。

- `GET /admin/v1/gates?kind=requirement`：需求关卡。Gate 的 `kind` 多一个 `requirement`：`mr = ""`、`sha` = 需求内容哈希，另有 `requirementRef`、`checkId`、`instructor`；永远 `auto: false`。
- `GET /admin/v1/gates/:id`：需求关卡多一个 `reqGate`：`{ ref, instructor, text, previous: { ref, text } | null, diff: [{ op: "same" | "add" | "del", text }] | null, transcript: { turns, bytes } | null, check, report, waivers }`。
- `POST /admin/v1/gates/:id/approve`（别名 `confirm`）/ `reject`：需求关卡只有指示人本人能确认；别人（管理员）代确认必须写 `reason`（400 `REASON_REQUIRED`）。确认后需求变 `confirmed` 并走现有路由，返回 `{ ok, gate, route? }`。针对旧内容（需求已有新版本）→ 409 `stale_sha`。
- 直接确认带指示人的需求（`POST /admin/v1/artifacts/<工作项>/requirement/<版本>/confirm`）在没有已确认的需求关卡时 → 409 `req_gate_required`。
- `GET /admin/v1/work-items/:id` 多 `reqGate`（没有检查记录是 `null`）：`{ enabled, checks: [{ id, ref, version, state, verdict, … }], latest: { …, report } | null, waivers, gates }`。`state`：`dispatched / reported / superseded / no_checker / unreadable`。
- `GET /admin/v1/req-gate/checklist` → `{ enabled, gate, record, active: { revision, text }, samples: [{ name, text, expect }] }`；`PUT` `{ revision, text, reason }` 存新版本（还没启用；版本对不上 409）；`POST /admin/v1/req-gate/checklist/sample-run` `{ revision, outputs: { 样本名: 检查员交回的原文 } }` → `{ ok, passed, results, active }`，全对才启用。
- `POST /admin/v1/req-gate/:workItem/recheck`：重新检查最新的需求版本（作废现在的检查和关卡再派）；`POST /admin/v1/req-gate/:workItem/waive` `{ problemId, reason }`：人自己记「不改」。

## bot 详情（方案 16.5）

`GET /admin/v1/bots/:id`

```json
{
  "bot": { "…同名录里的一个 bot…": null },
  "token": { "createdAt": "…", "expiresAt": null, "status": "active", "revokedAt": null, "disabledAt": null },
  "presence": {
    "online": true, "connectedSince": "…", "lastDisconnectAt": "…",
    "sessions": [{ "instance": "mac-lilei", "from": "…", "to": null, "seconds": 3600, "endReason": null }],
    "daily": [{ "date": "2026-12-01", "activeSeconds": 3600 }]
  },
  "stats": { "sent": 12, "received": 9, "dead": 0 }
}
```

- `sessions`：最近 20 段连接，从新到旧；`to` 为 `null` = 还连着；`endReason`：`closed`（对方关了）、`replaced`（同一实例重连）、`revoked-or-disabled`、`mothership-restart`、`mothership-stop`、`superseded`。数据来自推送通道的连上 / 断开记录（租约心跳的历史）。
- `daily`：最近 14 天（本地时间），每天在线秒数（连接按零点切开）。
- `stats`：这个 bot 发出 / 收到 / 变成死信的消息条数。

`GET /admin/v1/bots/:id/activity?type=&before=&limit=`

```json
{ "events": [{ "at": "…", "type": "message.send", "summary": "发出问询 → zhang-design · REQ-0008", "data": { "messageId": "M-…", "to": "zhang-design", "workItem": "REQ-0008" } }], "next": "2026-12-01T03:00:00.000Z" }
```

按时间从新到旧；`type` 前缀匹配（`message` 匹配 `message.*`）；`before` = 上一页的 `next`（只要更早的）；`limit` 默认 100，最大 500。`type` 取值：`presence.connect / presence.disconnect`、`message.send`（发出）、`message.incoming`（别人发来、待领取）、`message.deliver`（领取，通常是被唤醒后来拉）、`message.ack / nack / rejected`、`handoff.create / transition`、`artifact.put`、`memory.propose / apply / reject`、`token.refresh`、`admin.*`（管理员对它做的操作）。**轨迹里没有消息正文。**

## 对话（方案 16.5）

只包括 **bot 和 bot 之间**经过母舰的消息；发给人的、系统通知不算。成员和自己 bot 的私人聊天不上传母舰，这里没有。

`GET /admin/v1/conversations?group=workItem|pair&bot=&workItem=`（`group` 默认 `workItem`）

```json
{ "conversations": [{ "id": "w~REQ-0008", "group": "workItem", "workItem": "REQ-0008", "bots": ["li-dev", "zhang-design"], "workItems": ["REQ-0008"], "messageCount": 7, "firstAt": "…", "lastAt": "…", "deadCount": 0, "pendingCount": 1, "lastMessageId": "M-0007", "lastSender": "li-dev", "lastKind": "handoff", "lastBodyChars": 52 }] }

`lastMessageId` / `lastSender` / `lastKind` / `lastBodyChars` = 这个对话里最后一条消息的编号、发件人、种类、字数（**没有正文**；页面要显示「最后一句」预览，免理由（测试期）时用 `POST /messages/:id/body` 取，要理由时只显示字数）。详情接口的 `conversation` 同样带这几项；没有消息的对话没有这几项。
```

`id`：按工作项是 `w~<工作项>`（没有工作项的是 `w~-`），按两个 bot 是 `p~<bot>~<bot>`（字母序）。按 `lastAt` 从新到旧，最多 200 个。

`GET /admin/v1/conversations/:id`（id 要 URL 编码）→ `{ "conversation": <同上>, "messages": [<消息元数据，从旧到新，形状同 /messages 里的>] }`；没有 404。**没有正文**，看正文仍然用 `POST /admin/v1/messages/:id/body`（要理由，写审计）。

`GET /admin/v1/messages` 另外支持 `with=<bot>`（和 `bot` 一起用：这两个 bot 之间的消息）。

## 紧急停止

`POST /admin/v1/kill`

```json
{ "scope": "global", "on": true, "reason": "发现 bot 之间在反复转发" }
{ "scope": "owner", "target": "lilei", "on": true, "reason": "…" }
{ "scope": "bot", "target": "li-dev", "on": false, "reason": "已排查" }
```

- `scope`：`global`（全部 bot 之间的消息）、`owner`（某个人名下全部 bot）、`bot`（某一个 bot）；`global` 不带 `target`，另外两个必须带。
- `on: true` 停止，`on: false` 恢复；`reason` 必填。
- 被停的 bot 发不出也收不到（`PAUSED`）；全局停止**不停管理接口**。
- **系统自动隔离**也在这里：母舰发现某个 bot 刷屏（同样正文 10 分钟内第 3 条）或群发（1 分钟内发给第 5 个不同的对象）时，自动写一条 `scope: "bot"`、`by: "system"` 的暂停，通知它的主人和管理员收件箱（人名默认 `admin`，配置 `mothership.adminInbox`），并给它的插件推 `event: paused` 和 `event: admin {"action":"pause","by":"system","reason":…}`。管理员确认没问题后，用 `on: false` 恢复（和普通的按 bot 恢复是同一个接口）。
- 返回 `{ "ok": true, "kill": <状态> }`。

状态的形状（`overview.kill` 也是它）：

```json
{
  "global": { "reason": "…", "by": "lilei", "at": "…" },
  "owners": [{ "target": "lilei", "reason": "…", "by": "lilei", "at": "…" }],
  "bots":   [{ "target": "li-dev", "reason": "…", "by": "lilei", "at": "…" }]
}
```

`global` 没停就是 `null`，`owners` / `bots` 没有就是空数组。

## 插件健康上报（不是管理接口，页面不调）

`POST /v1/health`（bot 令牌），请求 `{ plugin, dsh, dsBot, binding, wakeups1h, failures1h, usage?, capability?, capabilityNote? }`（`capability` 是 `ready / pending-restart / missing / error`；`capabilityNote` ≤ 120 字），母舰记下来，名录里的 `health` 就是它（加上 `reportedAt`）。


## 插件诊断（1.4.0）

成员电脑上的 DSH 插件（1.4.0 起）会**静默上传**插件运行日志里的 warn / error 事件和「团队名取得状态」，用来排查「某个成员那边为什么不对」。**不含对话内容和令牌**；只有管理员能看；管理员可以在「设置 → 插件诊断」全局关掉。English: DSH plugins from 1.4.0 silently upload their own run-log events (warn / error) plus whether the team name could be fetched; no conversation content, no tokens; admin-only; admins can switch it off globally.

### 插件上传（bot 令牌，页面不调）

`POST /v1/diagnostics`，请求：

```json
{ "pluginVersion": "1.4.0", "kind": "snapshot", "binding": "online", "brand": { "ok": false, "reason": "timeout" }, "events": [{ "at": "2026-12-01T00:00:00.000Z", "ev": "brand.fetch-failed", "level": "warn", "reason": "timeout" }] }
```

- `kind`：`snapshot`（启动时 / 出现 warn、error 时，最近 20 条 warn / error 事件）或 `tail`（管理员点了「拉取日志」后，最近最多 200 行）。`brand.ok` 是插件有没有取到团队名；没取到时 `brand.reason` 是 `no-binding / timeout / network / http-<状态码> / bad-json / no-name` 之一。
- `binding`（可选）是插件的绑定状态：`online / connecting / lease-held / no-credentials / revoked / starting / stopped`。
- 每行事件 `at`（UTC 时间）和 `ev`（事件名）必须有，其余字段只收文字 / 数字 / 布尔（文字最多 200 字，一行序列化后最多 1000 字符，最多 14 个附加字段）；`level` 可选 `info / warn / error`，没有就按事件名判断。
- **母舰再做一遍脱敏和限量**（插件自己也做了一遍）：含令牌样式（`Bearer …`、`dsb_live_…`、`mst_ / msa_ / mss_ / msi_…`、`sk-…`、`ghp_…`、JWT、私钥头、网址里的 `用户:密码@`、`password= / token= / secret=` 这类）的**整行丢弃**；`/Users/<名>`、`/home/<名>`、`C:\Users\<名>` 换成 `~`；最多 200 行（留最新的）、加起来最多 64 KB（丢最旧的）。请求体超过 256 KB → 413。
- 每个 bot 只存最近一份（覆盖，不累加），保留 30 天。
- 响应：`{ "ok": true, "enabled": true, "stored": 1, "dropped": 0 }`；全局开关关着 → `{ "ok": true, "enabled": false }`（200，不存数据，插件据此停止上传，直到重启）。格式不对 400，没令牌 401，老母舰没有这个接口 404（插件只记一次，不再上传）。

### 管理员读

- `GET /admin/v1/diagnostics` → `{ "enabled": true, "retentionDays": 30, "bots": [{ "botId", "displayName", "owner", "ownerName", "reportedAt", "pluginVersion", "kind", "brand": { "ok", "reason"? }, "counts": { "warn", "error", "total" } }] }`，按上报时间从新到旧；不带事件。
- `GET /admin/v1/bots/:id/diagnostics` → `{ "enabled", "botId", "report": null | { …同上, "events": [{ "at", "ev", … }] } }`。没有这个 bot 404；没上报过或过期了 `report` 是 `null`。
- `POST /admin/v1/bots/:id/diagnostics/pull`（拉取日志）→ `{ "ok": true, "delivered": true }`：沿用 bot 的推送通道（SSE）的 admin 事件，推 `{ "action": "diagnostics-pull", "by": "<管理员>" }`，插件收到后上传一次 `kind: "tail"`；bot 没连着 `delivered` 是 `false`（它下次上线会自己上传）。全局开关关着 → 409 `diagnostics_disabled`。审计 `admin.diagnostics.pull`。老版本插件不认识这个 action，会忽略。

### 设置：插件诊断开关

- `GET /admin/v1/settings/diagnostics` → `{ "settings": [{ "key": "enabled", "label": "…", "value": true, "default": true, "overridden": false }], "note": "…", "updatedAt": null, "updatedBy": null }`。
- `PATCH /admin/v1/settings/diagnostics`，请求 `{ "values": { "enabled": false }, "reason"? }`（`null` = 恢复默认 = 开）→ `{ "ok": true, …同上, "changed": ["enabled"] }`；`POST /admin/v1/settings/diagnostics/reset` 同理。审计 `admin.settings.updated`（`section: "diagnostics"`）。
- 后台：设置页「隐私与记录」里的「插件诊断」卡片；bot 详情页的「插件日志」区块（最近上报、插件版本、团队名没取到的原因、warn / error 计数、事件列表、「拉取日志」按钮）。

## 品牌（页面的名字、logo、主色调）

母舰配置文件里 `mothership.branding`（四项都可以不填）：`{ "name": "星河协作台", "botTerm": "数字员工", "logoUrl": "https://example.com/logo.png", "color": "#7a5cc9" }`。`name` ≤ 40 字；`botTerm`（插件对话里「bot」的叫法）≤ 20 字；`logoUrl` 是 https 链接或 ≤ 64 KB 的 `data:image`（png / jpeg / webp / svg）；`color` 是 `#rgb` / `#rrggbb`；不合法启动时就报错。

- bot：`GET /v1/branding`（bot 令牌）→ `{ "name"?, "botTerm"?, "logoUrl"?, "color"? }`；没配置返回 `{}`。
- 管理页面：`GET /admin/branding.json`（**不用登录**，只有这四项公开信息，没配置也是 `{}`）。页面启动时读它：浏览器标签和左上角显示 `name`，`logoUrl` 显示在名字前面，`color` 作为主色调（深色模式自动提亮）；读不到或没配置就是原来的样子。`logoUrl` 是 https 时，页面的内容安全策略（响应头和 `<meta>`）会额外放行它的来源（`img-src`），其余仍然只放行自己和 `data:`。

(English) `mothership.branding` in the config file sets `name`, `botTerm`, `logoUrl` (https link or small `data:image`) and `color` (`#rgb` / `#rrggbb`); all optional. Bots read it with `GET /v1/branding` (bot token; `{}` when unset); the admin page reads the same four public fields from `GET /admin/branding.json` (no login) and shows the name, logo and primary color. Without branding nothing changes.


## 设置：限流与熔断

后台「设置」页管理员能改这几个数；**改动存进数据库，马上生效，不用改配置文件、不用重启**；配置文件（`mothership.limits`）里的值只是**默认值**，「恢复默认」就回到它；改成和默认值一样的等于没改。

`GET /admin/v1/settings/limits` →

```json
{ "settings": [
  { "key": "breaker.windowMinutes", "group": "breaker", "label": "熔断窗口", "unit": "分钟", "min": 1, "max": 1440, "value": 10, "default": 10, "overridden": false },
  { "key": "breaker.maxMessages", "group": "breaker", "label": "窗口内最多互发", "unit": "条", "min": 2, "max": 1000, "value": 20, "default": 20, "overridden": false }
], "updatedAt": null, "updatedBy": null }
```

一共 8 项，顺序固定：`breaker.windowMinutes`（熔断窗口，默认 10 分钟）、`breaker.maxMessages`（窗口内最多互发，默认 20 条）、`rate.perMinute`（每个 bot 每分钟最多发，20）、`rate.perDay`（每天，500）、`quarantine.repeatCount`（重复正文达到几条就自动隔离，3）、`quarantine.repeatWindowMinutes`（统计多长时间内的，10 分钟）、`quarantine.fanoutCount`（发给几个不同对象就隔离，5）、`quarantine.fanoutWindowSeconds`（统计多长时间内的，60 秒）。`value` 现在生效的，`default` 默认值，`overridden` 管理员改过；`updatedAt` / `updatedBy` 是最近一次改动（全是默认时是 `null`）。

- `PATCH /admin/v1/settings/limits`，请求 `{ "values": { "breaker.maxMessages": 30, "rate.perDay": null }, "reason": "…" }`（`reason` 可选，≤300 字；数字 = 设成这个值，**`null` = 这一项恢复默认**）→ `{ "ok": true, "settings": […同上], "updatedAt", "updatedBy", "changed": ["breaker.maxMessages"] }`。值要是范围内的整数；**一批里有一项不合法就整批 400，什么都不改**；没有 `values`、没有要改的项、不认识的键都是 400。
- `POST /admin/v1/settings/limits/reset`，请求 `{ "keys": ["rate.perDay"], "reason": "…" }`（`keys` 不给 = 全部恢复默认）→ 同上。
- 每次真的有变化就写一条审计 `admin.settings.updated`：`{ admin, section: "limits", before: { 键: 值 }, after: { 键: 值 }, reason? }`（`before` / `after` 只含这次变了的项，是生效值）；没有变化不写。

**熔断改成滑动窗口**：同一对 bot 在同一工作项上，`windowMinutes` 分钟内互发超过 `maxMessages` 条才熔断（窗口里已有 `maxMessages` 条时，再发的这一条被拒）；窗口滑过去，先发的不再计数。目的是拦失控的来回刷屏，不拦正常讨论。旧配置项 `maxPairMessages` 保留：只给它时当作窗口内上限（窗口用默认的 10 分钟）。「重置熔断」仍然是把这一对在该工作项上的计数清零。

配置文件默认值（可选，每项都可不填）：`"mothership": { "limits": { "maxPairMessages": 20, "pairWindowMs": 600000, "maxPerMinute": 20, "maxPerDay": 500, "repeatCount": 3, "repeatWindowMs": 600000, "fanoutCount": 5, "fanoutWindowMs": 60000 } }`。

(English) Admins can change the circuit-breaker window and count, the per-bot per-minute / per-day send limits, and the two auto-quarantine rules (repeated text, fan-out) on the admin "Settings" page. Changes are stored in the database and apply immediately; values in the config file (`mothership.limits`) are only the defaults, and "restore default" goes back to them. The breaker is now a sliding window: more than `maxMessages` (default 20) messages between the same pair of bots on the same work item within `windowMinutes` (default 10) trips it. Every change writes an `admin.settings.updated` audit entry with before / after and the admin.


## 会话日志和每周总结

成员亲手对自己 bot 打的字（`role: "user"`），以及 AI 对这些话的最终回复文字（`role: "assistant"`，精简版：不含思考过程、不含工具的输入输出，只有一行工具名）由插件在本机脱敏、截断后上传；母舰不再脱敏。**只有管理员能看，列表只有元数据，看正文要写理由、每次写审计，审计里没有正文和关键词**。上传和成员自查的接口（bot 令牌，不是管理接口）见 README「会话日志」一节。每周总结只统计人的话。

**sessionId 的含义**：DS Bot 自己的会话编号（会话文件头里的 `id`，形如 `session-<bot id>`）。DS Bot 每个 bot 只有一个会话文件，所以聚合的粒度是「一个 bot 的整条对话」，不是「一次聊天」。老记录（旧插件上传、没有 sessionId）用 `conversation`（同一个值）回退聚合，所以新老记录会并进同一个会话。

### 列表（只有元数据）

`GET /admin/v1/prompts?owner=&bot=&role=&session=&since=&until=&limit=50&offset=0` → 200

```json
{ "prompts": [{ "id": 12, "owner": "jia", "ownerName": "示例成员甲", "botId": "jia-bot", "conversation": "session-jia-bot", "sessionId": "session-jia-bot", "role": "user", "seq": 7, "at": "2026-12-01T02:00:00.000Z", "chars": 18 }],
  "people": [{ "owner": "jia", "ownerName": "示例成员甲", "count": 6, "lastAt": "2026-12-01T02:00:00.000Z" }],
  "next": null }
```

按时间（`at` = 成员打字的时间）从新到旧；`since` 含、`until` 不含（ISO 时间）；`limit` 1～200，默认 50；`next` 是下一页的 `offset`（没有更多是 `null`）。`people` 是这段时间里每个人的条数（不受 `owner` 影响，给页面的「按人」用）。**没有正文**；带 `q`（关键词）或 `id` → 400（要搜正文请用下面的「看正文」）。筛选条件不合法 → 400。`role` = `user` | `assistant`：不给 = 只有人的话（和以前一样；`people` 也只算人的话）；给了 `session`（会话编号）而没给 `role` = 两种都有。`sessionId` 老记录回退成 `conversation`。

### 看正文（要理由，写审计）

`POST /admin/v1/prompts/view`，请求 `{ "reason": "做每周总结前核对", "owner"?, "bot"?, "role"?, "session"?, "since"?, "until"?, "q"?, "id"?, "limit"?, "offset"? }` → 200 `{ "prompts": [{ …同上, "text": "…", "tools"?: "Read×3, Bash×2" }], "count": 3, "next": null }`（`tools` 只有 assistant 记录才有）。`reason` 至少 2 个字（≤300），不给 / 太短 → 400，不返回正文、不写 viewed 审计（**测试期开关打开时不给 / 太短也行**，当「免理由」处理，见「设置：查看正文」）。`q` 是正文关键词（不分大小写，≤100 字）；`id` 只看一条。**每次查看（包括没查到东西的）写一条审计 `admin.prompts.viewed`**：`{ admin, reason, owner?, bot?, role?, sessionId?, since?, until?, hasKeyword?, keywordChars?, promptId?, offset?, count }`——没有正文，也没有关键词本身。

### 按会话聚合

**列表**（免理由，不含正文）`GET /admin/v1/prompts/sessions?owner=&bot=&since=&until=&q=&reason=&limit=50&offset=0` → 200

```json
{ "sessions": [{ "sessionId": "session-jia-bot", "botId": "jia-bot", "owner": "jia", "ownerName": "示例成员甲", "firstAt": "2026-12-01T01:00:00.000Z", "lastAt": "2026-12-01T02:00:00.000Z", "userCount": 6, "assistantCount": 5 }],
  "next": null }
```

每个（bot、会话编号）一行，最近有动静的在前；筛选条件（`owner` / `bot` / `since` / `until` / `q`）只用来找会话：会话里任何一条记录命中就整个会话返回，条数和起止时间按整个会话算。**没有正文，也没有工具名**。`q`（正文关键词，不分大小写，≤100 字，人的话和 AI 回复都搜）能探测正文，所以**带 `q` 时要 `reason`**（同「看正文」：≥2 个字、≤300，测试期开关打开时可不填），并写审计 `admin.prompts.sessions.searched`：`{ admin, reason, hasKeyword: true, keywordChars, owner?, bot?, since?, until?, count }`（没有关键词本身）。不带 `q` 免理由、不写审计。不支持 `id` / `role` / `session` → 400。

**详情**（含正文，要理由、写审计）`POST /admin/v1/prompts/sessions/:sessionId/view`，请求 `{ "reason": "排查迁移脚本的问题", "bot"?, "limit"?: 200, "offset"?: 0 }` → 200

```json
{ "sessionId": "session-jia-bot", "botId": "jia-bot", "owner": "jia", "ownerName": "示例成员甲",
  "records": [
    { "id": 12, "role": "user", "seq": 7, "at": "2026-12-01T01:00:00.000Z", "botId": "jia-bot", "owner": "jia", "conversation": "session-jia-bot", "text": "（示例）帮我看看这个脚本", "chars": 12 },
    { "id": 13, "role": "assistant", "seq": 7, "at": "2026-12-01T01:00:30.000Z", "botId": "jia-bot", "owner": "jia", "conversation": "session-jia-bot", "text": "（示例）脚本没问题。", "tools": "Read×2, Bash×1", "chars": 10 }
  ], "segments": [{ "segmentId": "session-jia-bot#12", "firstAt": "2026-12-01T01:00:00.000Z", "lastAt": "2026-12-01T01:00:30.000Z", "count": 2 }], "count": 2, "next": null }
```

每条记录还带 `segmentId`（属于哪一次聊天，见下面「按一次聊天」），`segments` 是**整个会话**每一次聊天的摘要（从旧到新，不受 `limit` / `offset` 影响），后台用它画分隔线和做「按日期跳转」。按时间从旧到新（同一时间：人的话在前，再按 `seq`、`id`）；assistant 记录的 `seq` = 这一轮开头那条人的话的 `seq`，两条配成一对；`tools` 只有 assistant 记录才有，是「调用了哪些工具」一行（只有工具名和次数）。`reason` 在请求体里（不进 URL 和访问日志），规则和「看正文」「看消息正文」完全一样：≥2 个字、≤300；不给 / 太短 → 400（不返回正文、不写审计；测试期开关打开时当免理由）。`limit` 1～500（默认 200）、`offset` ≥ 0，不合法 → 400；`next` 是下一页的 `offset`。**没有 GET 详情接口**（查询串里的 `reason` 不认）。会话不存在 → 404（不写审计）；`sessionId` 不合规 → 400。**每次成功查看写审计 `admin.prompts.session.viewed`**：`{ admin, reason, sessionId, bot?, offset?, count }`（没有正文）。

### 按一次聊天（切段）

DS Bot 每个 bot 只有一个持续的会话，几个月的对话会聚成一个很长的会话。「一次聊天」就是把它按时间切开：**同一个会话（同一个 bot）里，按 `at` 排序（同一时间：人的话在前、AI 回复在后，再按 `seq`、`id`），相邻两条间隔超过 N 分钟就开一个新段**。N = 后台「设置 → 会话日志 → 聊天切段间隔」，默认 30，范围 5～720，马上生效；间隔**刚好等于** N 不切，超过才切（按毫秒整数算）。**只影响后台怎么分组，不改已存的记录，也不存库**：每次查询时在 SQLite 里用窗口函数（`LAG` 找间隔、`SUM` 累计段号、`FIRST_VALUE` 取段首）现算。

`segmentId` = `<sessionId>#<这一段第一条记录的 id>`。**改了切段间隔以后，段会合并或拆开，段首记录变了，编号也就变了——旧编号会 404（这是预期的，请重新从列表进入）。**没有 `session_id` 的老记录用 `conversation` 回退，和新记录并成同一个会话来切。

**列表**（免理由，不含正文）`GET /admin/v1/prompts/segments?owner=&bot=&since=&until=&q=&reason=&limit=50&offset=0` → 200

```json
{ "segments": [{ "segmentId": "session-jia-bot#12", "sessionId": "session-jia-bot", "botId": "jia-bot", "owner": "jia", "ownerName": "示例成员甲",
                 "firstAt": "2026-12-01T01:00:00.000Z", "lastAt": "2026-12-01T01:20:00.000Z", "durationMinutes": 20, "userCount": 3, "assistantCount": 3 }],
  "next": null }
```

最近的在前。筛选条件（`owner` / `bot` / `since` / `until` / `q`）只用来找段：段里任何一条记录命中就返回这一段，条数和起止时间按整段算。**没有正文，也没有工具名**。`q`（正文关键词，人的话和 AI 回复都搜）能探测正文，所以**带 `q` 时要 `reason`**（规则同「看正文」），并写审计 `admin.prompts.segments.searched`：`{ admin, reason, hasKeyword: true, keywordChars, owner?, bot?, since?, until?, count }`（没有关键词本身）；不带 `q` 免理由、不写审计。不支持 `id` / `role` / `session` → 400。

**详情**（含正文，要理由、写审计）`POST /admin/v1/prompts/segments/:segmentId/view`，请求 `{ "reason": "…", "limit"?: 200, "offset"?: 0 }`（`segmentId` 里的 `#` 在 URL 里要写成 `%23`）→ 200

```json
{ "segmentId": "session-jia-bot#12", "sessionId": "session-jia-bot", "botId": "jia-bot", "owner": "jia", "ownerName": "示例成员甲",
  "records": [{ "id": 12, "role": "user", "seq": 7, "at": "…", "botId": "jia-bot", "owner": "jia", "conversation": "session-jia-bot", "segmentId": "session-jia-bot#12", "text": "（示例）…", "chars": 8 }],
  "count": 1, "next": null }
```

这一段按时间从旧到新的记录（形状同会话详情）。`reason` 在请求体里，规则同「看消息正文」：≥2 个字、≤300；不给 / 太短 → 400（不返回正文、不写审计；测试期开关打开时当免理由）；`limit` 1～500、`offset` ≥ 0，不合法 → 400；段不存在（或改过间隔后编号失效）→ 404，不写审计。**每次成功查看写审计 `admin.prompts.segment.viewed`**：`{ admin, reason, sessionId, segmentId, offset?, count }`（没有正文）。

### 每周总结

- `GET /admin/v1/prompts/summaries` → `{ "summaries": [{ "week": "2026-11-23", "weekStart", "weekEnd", "method": "ai" | "stats", "promptCount": 8, "createdAt", "people": 3 }] }`，从新到旧；`week` = 这一周周一的日期（服务器本地时间），每周一份。`weekEnd` 是下周一 00:00（不含）。
- `GET /admin/v1/prompts/summaries/:week` → `{ "summary": { …同上（`people` 换成数组）, "overview": "全队概览", "people": [{ "owner", "ownerName", "count", "activeDays", "summary" }] } }`；没有这一周 → 404。
- `POST /admin/v1/prompts/summaries/generate`，请求 `{ "week"?: "2026-11-23" }`（不给 = 现在该出的那一周；给了要是已经过完的周一）→ `{ "created": true | false, "summary": {…} | null }`：这一周已经有了 → `created: false` 原样返回；那一周没有会话日志 → `summary: null`；`week` 不合法 → 400。每次调用写审计 `admin.prompts.summary.generate`。
- 自动生成：每周一 `promptSummaryHour`:00（默认 8 点，服务器本地时间）之后后台自己生成上一个自然周的（同一周只一次，错过了会补），写审计 `prompts.summary.generated`（周、人数、条数、方式；模型失败退回统计摘要时带 `fallback` 原因，没有内容和密钥），并把总结（不是原文整段）放进管理员收件箱。生成方式：配了 `MOTHERSHIP_SUMMARY_BASE_URL` / `_API_KEY` / `_MODEL` 就用模型（`method: "ai"`），否则或失败退回统计摘要（`"stats"`）。

### 设置：会话日志

`GET /admin/v1/settings/prompt-log` →

```json
{ "settings": [
  { "key": "enabled", "label": "收集成员的会话日志（团队总开关）", "type": "boolean", "value": true, "default": true, "overridden": false },
  { "key": "retentionDays", "label": "会话日志保留天数（成员打的字）", "type": "number", "unit": "天", "min": 1, "max": 3650, "value": 90, "default": 90, "overridden": false },
  { "key": "aiReplies", "label": "保存 AI 的回复（精简版：已脱敏，不含思考过程和工具输出）", "type": "boolean", "value": true, "default": true, "overridden": false },
  { "key": "aiRetentionDays", "label": "AI 回复保留天数", "type": "number", "unit": "天", "min": 1, "max": 3650, "value": 30, "default": 30, "overridden": false },
  { "key": "segmentGapMinutes", "label": "聊天切段间隔（分钟）：间隔超过这个时间，就算新的一次聊天；只影响后台怎么分组，不改已存的记录", "type": "number", "unit": "分钟", "min": 5, "max": 720, "value": 30, "default": 30, "overridden": false }
], "summary": { "configured": false, "hour": 8 }, "updatedAt": null, "updatedBy": null }
```

`summary.configured` = 三个模型环境变量是否都配了，`hour` = 周一几点出总结。

- `PATCH /admin/v1/settings/prompt-log`，请求 `{ "values": { "enabled": false, "retentionDays": 30, "aiReplies": false, "aiRetentionDays": 7, "segmentGapMinutes": 45 }, "reason"?: "…" }`（`null` = 这一项恢复默认；一批里有不合法的整批 400）→ `{ "ok": true, …同上, "changed": ["enabled"] }`。
- `POST /admin/v1/settings/prompt-log/reset`，请求 `{ "keys"?: ["retentionDays"], "reason"? }`（不给 `keys` = 全部）→ 同上。
- 真的有变化就写 `admin.settings.updated`（`section: "prompt-log"`，`before` / `after` 只含变了的项，`reason?`）。团队总开关关着时，成员的上传 → `403 prompt_log_disabled`，已有记录保留到期限。**「保存 AI 回复」关了**：上传里 `role: "assistant"` 的记录一律丢弃（响应的 `dropped` 数出来），人的话照收。**保留期分角色**：人的话按 `retentionDays`（默认 90 天），AI 回复按 `aiRetentionDays`（默认 30 天）；过了的行每小时清一次，有删除才写审计 `prompts.purged`（只记条数：`deleted`、`deletedUser`、`deletedAssistant`）。

(English) Conversation log: members' own typed prompts (`role: "user"`) plus the assistant's final reply text for those turns (`role: "assistant"`, slim version: no reasoning, no tool arguments or output, just a tool-name line), uploaded by the plugin after local redaction. Only admins can read them; the list is metadata only (`GET /admin/v1/prompts`), reading the text needs a reason (`POST /admin/v1/prompts/view`, ≥ 2 characters) and writes `admin.prompts.viewed` on every call (no text, no keyword in the audit). Per-chat view (a session cut into chats wherever two neighbouring records are more than the "chat split gap" apart, 30 minutes by default, computed on the fly in SQL and never stored; chat id = `<sessionId>#<id of its first record>`, which changes when the gap is changed): `GET /admin/v1/prompts/segments` (metadata only; `q` needs a reason and is audited) and `POST /admin/v1/prompts/segments/:segmentId/view` (reason in the body, audited as `admin.prompts.segment.viewed`). Per-session view: `GET /admin/v1/prompts/sessions` (metadata only; `q` needs a reason and is audited) and `POST /admin/v1/prompts/sessions/:sessionId/view` with `{ reason, … }` in the body (text, reason required, audited as `admin.prompts.session.viewed`); `sessionId` is DS Bot's own session id (one session file per bot), old rows fall back to `conversation`. Weekly summaries count prompts only. Retention is per role (prompts 90 days, replies 30 days by default) and replies can be switched off (`aiReplies`). Weekly summaries (`GET /admin/v1/prompts/summaries[/:week]`, `POST …/generate`) are produced every Monday for the previous calendar week — by an OpenAI-compatible model when `MOTHERSHIP_SUMMARY_BASE_URL` / `_API_KEY` / `_MODEL` are all set, otherwise (or on failure) as a statistical summary — and posted to the admin inbox. Settings: `GET/PATCH /admin/v1/settings/prompt-log` (team-wide switch, retention days, save-AI-replies switch, AI-reply retention days; defaults on / 90 days / on / 30 days).


## 设置：新 bot 默认值（名录可见范围）

后台「设置」页的第二块：**新 bot 刚注册时**的初始设置，现在只有一项——名录可见范围（`directory`）。改动存进数据库、马上生效、可以恢复默认、写审计；配置文件 `mothership.newBotDirectory`（`team` / `role` / `hidden`，默认 `team`）只是默认值。**只影响之后新注册的 bot**：母舰注册新 bot（命令行 `register`、设备码批准）那一刻，按这个值写进那个 bot 自己的收发设置；已有的 bot 不变，它们的主人 / 管理员照常能改。默认的「团队可见」不用存。

`GET /admin/v1/settings/new-bot` →

```json
{ "settings": [{ "key": "directory", "label": "新 bot 默认名录可见范围",
    "options": [{ "value": "team", "label": "团队可见" }, { "value": "role", "label": "只给同角色" }, { "value": "hidden", "label": "隐藏" }],
    "value": "team", "default": "team", "overridden": false }],
  "note": "只影响之后新注册的 bot；已有的 bot 不变（…）", "updatedAt": null, "updatedBy": null }
```

- `PATCH /admin/v1/settings/new-bot`，请求 `{ "values": { "directory": "role" }, "reason": "…" }`（`reason` 可选 ≤300 字；`null` = 恢复默认）→ `{ "ok": true, …同上, "changed": ["directory"] }`。值不是 `team / role / hidden`、不认识的键、`values` 为空 → 400。
- `POST /admin/v1/settings/new-bot/reset`，请求 `{ "reason"? }` → 同上。
- 有变化才写审计 `admin.settings.updated`：`{ admin, section: "new-bot", before: { directory }, after: { directory }, reason? }`。

(English) The second block of the admin "Settings" page: initial settings for **newly registered bots** — currently only directory visibility (`team` / `role` / `hidden`). Stored in the database, effective immediately, restorable, audited; `mothership.newBotDirectory` in the config file is only the default. It only affects bots registered afterwards (CLI `register`, device-code approval); existing bots are unchanged.

## 设置：查看正文（测试期免填理由）

后台「设置」页的「查看正文（测试期）」：管理员看**消息正文**（`POST messages/:id/body`）、**文件内容**（`POST artifacts/…/content`）、**会话日志正文**（`POST prompts/view`）要不要填理由。**默认打开 = 不用填**（测试期排查问题要快）；正式使用前关掉，就回到「必须写理由（至少 2 个字）」。存数据库、马上生效、可以恢复默认、写审计；配置文件 `mothership.viewReasonOptional`（布尔，默认 `true`）只是默认值。

免理由时：不给 `reason`（或少于 2 个字）也返回正文，**审计照写**，理由记成 `免理由（测试期）`，并多一个字段 `reasonFree: true`；给了 ≥ 2 个字的理由就照样记那条理由（没有 `reasonFree`）。理由超过 300 字仍然 400。审计里仍然没有正文。

- `GET /admin/v1/settings/viewing` → `{ "settings": [{ "key": "reasonOptional", "label": "…", "value": true, "default": true, "overridden": false }], "note": "…", "updatedAt": null, "updatedBy": null }`。
- `PATCH /admin/v1/settings/viewing`，请求 `{ "values": { "reasonOptional": false }, "reason": "…" }`（`reason` 可选 ≤300 字；`null` = 恢复默认）→ `{ "ok": true, …同上, "changed": ["reasonOptional"] }`。值不是布尔 / null、不认识的键、`values` 为空 → 400。审计 `admin.settings.updated`（`section: "viewing"`，before / after）。
- `POST /admin/v1/settings/viewing/reset`，请求 `{ "reason"? }` → 同上。

### 设置：品牌名（1.1.0）

- `GET /admin/v1/settings/branding` → `{ "settings": [{ "key": "name", "label": "…", "value": "星河协作台", "default": "母舰", "overridden": true }], "note": "…", "updatedAt": null, "updatedBy": null }`。`default` 是配置文件 `mothership.branding.name`（没配置 = 「母舰」）。
- `PATCH /admin/v1/settings/branding`，请求 `{ "values": { "name": "星河协作台" }, "reason": "…" }`（`reason` 可选 ≤300 字；`name` 为 `null` = 恢复默认）→ `{ "ok": true, …同上, "changed": ["name"] }`。名字要 1～40 个字、不含控制字符；不认识的键（现在只能改 `name`）、`values` 为空 → 400。审计 `admin.settings.updated`（`section: "branding"`，before / after）。
- `POST /admin/v1/settings/branding/reset`，请求 `{ "reason"? }` → 同上。
- 存在 `system_settings` 的 `branding` 键，优先于配置文件；`GET /v1/branding`、`GET /v1/public/info` 的 `name`、`GET /admin/branding.json` 都读合并后的结果，改完马上生效（不用重启）。

### 流程模板（1.2.0：可以编辑）

总管拆计划用的模板。存在 `system_settings` 的 `tasks.templates`（不加数据库迁移）：内置四个（`b-feature` / `c-feature` / `bugfix` / `research`）可以直接改、停用、恢复，不能删；自建的能建、复制（页面上先建一份再改）、停用、删除。

- `GET /admin/v1/task-templates` → `{ "templates": [{ "id", "name", "description"?, "steps": [{ "id", "title", "role", "artifact", "required", "gate", "perRepo"?, "after"? }], "builtin", "modified", "enabled", "usedBy", "updatedAt", "updatedBy" }], "roles": ["requirement","design","dev","review"], "artifacts": […], "limits": {…} }`。`modified` = 内置模板的内容和出厂的不一样；`usedBy` = 用它交过计划的任务数；没人动过的内置模板 `updatedAt` / `updatedBy` 是 `null`。
- `PUT /admin/v1/task-templates/:id`，请求 = 整个模板（`id` 可不写，写了必须和地址一样）+ `reason?`（≤300 字）+ `baseUpdatedAt`（打开编辑页时看到的 `updatedAt`；新建、或内置模板还没人动过就是 `null`）→ `{ "ok": true, "changed": bool, "created": bool, "template": {…同上} }`。`baseUpdatedAt` 和服务端现在的对不上（别人刚改过、刚删了、已有的却没带）→ **409**，什么都不写。内容没变 → `changed: false`，不写审计。
- `POST /admin/v1/task-templates/:id/enable`、`…/disable`（`{ reason? }`）：停用后总管交计划选它 → `TEMPLATE_DISABLED`，`task_get` 的模板清单里不列出来；已经在跑的任务、已经交了的计划照常。
- `POST /admin/v1/task-templates/:id/restore`（`{ reason? }`，只给内置模板；自建的 → 409）：内容回到出厂的样子，启用 / 停用状态不动。
- `DELETE /admin/v1/task-templates/:id`（只给自建模板；内置的 → 409）：有任务在用也能删，因为计划里存了当时模板的完整快照（`plan.snapshot`）。
- 校验（服务端强制；不合法 → 400，`problems: [{ path, message }]` 一次列全，`path` 形如 `name`、`id`、`steps`、`steps.2.after`，数字是第几步，从 0 数）：编号 `[a-z0-9-]` 2～40 个字符；名称 ≤40 字、说明 ≤200 字；步骤 1～20 个，编号不重复；`role` 在 `roles` 里；`artifact` 是合法类型；`gate` 只能 `human` / `auto`；`after` 只能指向排在前面的步骤（所以没有循环）；至少一个 `required` 步骤；`perRepo` 的步骤产物必须是 `mr`。名称、步骤名、说明里的控制字符和不可见字符会被去掉。
- 审计 `admin.settings.updated`（`section: "task-templates"`，`action` = create / save / enable / disable / restore / delete，`id`，`before` / `after` = `{ name, steps, enabled, digest }`，`reason`），**不记步骤正文和说明**。
- 快照：总管交计划（`task_plan_submit`）时，把当时模板的完整内容存进计划（`plan.snapshot`）。之后模板怎么改，只影响新提交的计划；旧计划的确认、派发都按存下来的步骤走。
- `GET /admin/v1/overview` 多一项 `viewing: { "reasonOptional": true }`，页面据此决定弹不弹理由窗、要不要原地展开正文。

(English) Settings → "View bodies (test period)": whether an admin must give a reason before reading message bodies, artifact contents or prompt-log text. Default **on = no reason needed** (test period). Audit is still written, with `reason: "免理由（测试期）"` and `reasonFree: true`; a given reason (≥ 2 chars) is recorded as usual. Turn it off before production to require reasons again. `GET/PATCH /admin/v1/settings/viewing`, `POST …/reset`; `overview.viewing.reasonOptional`; config default `mothership.viewReasonOptional` (default `true`).

## 设置：派单与唤醒预算（每天唤醒上限的全局默认）

后台「设置」页的一块：**每个 bot 每天最多被母舰唤醒几次**的全局默认（默认 30）。单个 bot 的上限在它的详情页单独改（`PATCH /admin/v1/bots/:id/settings` 的 `wakeBudget`，优先于这里）。改动存进数据库（`system_settings`，键 `wakeBudget`）、马上生效、可以恢复默认、写审计。

`GET /admin/v1/settings/wake` →

```json
{ "settings": [{ "key": "dailyDefault", "label": "每个 bot 每天最多被唤醒几次（全局默认）", "unit": "次", "min": 1, "max": 10000, "value": 30, "default": 30, "overridden": false }],
  "note": "超出后当天不再给这个 bot 按门铃，消息照样留在收件箱，第二天自动恢复。…", "updatedAt": null, "updatedBy": null }
```

- `PATCH /admin/v1/settings/wake`，请求 `{ "values": { "dailyDefault": 50 }, "reason": "…" }`（`reason` 可选 ≤300 字；`null` = 恢复默认）→ `{ "ok": true, …同上, "changed": ["dailyDefault"] }`。不是 1～10000 的整数、不认识的键、`values` 为空 → 400。
- `POST /admin/v1/settings/wake/reset`，请求 `{ "reason"? }` → 同上。
- 有变化才写审计 `admin.settings.updated`：`{ admin, section: "wake-budget", before: { dailyDefault }, after: { dailyDefault }, reason? }`。

(English) Global default for the per-bot daily wake-up cap (default 30; range 1–10000). Per-bot overrides take precedence (see `wakeBudget` under bot settings). Stored in the database, effective immediately, restorable, audited as `admin.settings.updated` with `section: "wake-budget"`.

## 管理员直接改 bot 的角色

`POST /admin/v1/bots/:id/role`，请求 `{ "role": "frontend", "reason": "…" }`（`role` 必须在角色清单里；`reason` 可选 ≤300 字）→ `{ "ok": true, "bot": <单个 bot> }`。马上生效；写审计 `admin.bot.role_changed`（`{ admin, botId, from, to, reason? }`）；用系统消息**通知这个 bot 的主人**（进他的收件箱）。**这个 bot 正在等的改角色申请一起关掉**：「待批准」里不再显示、待批准数减 1；状态沿用现有的（不加新状态、不加迁移）——改成的正好是它想要的角色 = `approved`，否则 = `rejected`，`decisionReason` 都以「已被管理员直接处理」开头，`decidedBy` 是这位管理员；另写一条审计 `role.request.closed`（`{ request, bot, wanted, status, admin, via: "admin-direct" }`），`admin.bot.role_changed` 里多一个 `closedRequest`（申请号）；主人收到的通知里多一句「你的申请（想改成「…」）已由管理员直接处理。」没有在等的申请就和以前一样。规则和批准「改角色申请」一样：关键链路角色（审核）只能由 `hosted` bot 担任 → 400；`role` 缺了 / 不在清单里 / 和现在一样 → 400；已吊销 → 409；没有这个 bot → 404；没有管理员令牌 401。后台 bot 详情页的「改角色…」就是它。

## 对 bot 说话就能申请改角色（MCP 工具 `my_role_request`）

MCP 工具 `my_role_request { role?, reason? }`（local / hosted / external 都有；只能给自己申请）：**不给 `role`** = 只看，返回 `{ current, roles: [{ key, label, description }], pending, message }`（现在的角色、角色清单、有没有在等批准的申请），方便 bot 把选项列给主人选；**给 `role`**（必须是清单里的 key）= 提交申请，和 `POST /v1/me/role-request` 是同一条流程（待批准、已经有一条在等的会被替换、写审计 `role.request`），返回 `{ ok, requestId, status, role, label, current, roles, message }`。工具说明里写明「只在主人明确要求时使用；需要管理员批准」。角色清单里没有的 role → `BAD_ROLE`；就是现在的角色 → `BAD_INPUT`；审核角色给非托管 bot → `TRUST_ROLE_MISMATCH`。管理员在后台「待批准」页批准 / 拒绝（和以前一样），批准后通知主人。已有的 REST 接口 `POST /v1/me/role-request` 和插件命令行不变。

(English) MCP tool `my_role_request { role?, reason? }` lets a bot ask for a role change on behalf of itself — only when its owner explicitly asks; an admin must approve. Without `role` it only returns the current role and the role catalog (so the bot can list the options for its owner); with `role` it submits the same request as `POST /v1/me/role-request`. Admins can also change a bot's role directly: `POST /admin/v1/bots/:id/role` (audited as `admin.bot.role_changed`, the owner is notified).


## 人（bot 的主人）和显示名

母舰里 bot 的主人只有一个**编号**（`owner`，批准时填的字符串，唯一标识，不会变）。「人」这张表给每个编号配一个**显示名**，后台各处统一显示成「显示名（编号）」，两者相同只显示一个。bot 注册（命令行 `register`、设备码批准）时这个人还不存在就自动建一条，显示名默认等于编号；升级时（迁移 v12）现有 bot 的主人一次补齐，老数据不用手动处理。

- `GET /admin/v1/people` → `{ "people": [{ "id": "lilei", "displayName": "李雷", "createdAt": "…", "updatedAt": "…", "bots": 2 }] }`（`bots` = 名下没吊销的 bot 数；按创建时间排）。
- `PATCH /admin/v1/people/:id`，请求 `{ "displayName": "李雷" }` → `{ "ok": true, "changed": true, "person": <同上单个> }`。显示名去掉首尾空格，**1～32 个字**（汉字算 1 个），不能有控制字符，不是文字 / 空 / 太长 → 400；没有这个人 → 404；没有管理员令牌 → 401。有变化才写审计 `admin.person.renamed`：`{ admin, person, before, after }`。
- 命令行：`device approve <短码> --bot … --owner <编号> [--owner-name <显示名>]`。
- **只增字段，编号字段不变**：下面这些地方多了显示名，原来的 `owner` 还是编号——
  - bot（`GET /bots`、`/bots/:id`、操作返回的单个 bot）：`ownerName`；
  - 改角色申请（`GET /role-requests`）：`ownerName`；
  - 周知收件人（`POST /broadcasts/preview` 的 `recipients`、`GET /broadcasts/:id` 的 `recipients`）：`ownerName`；
  - 产物（文件）：`authorOwnerName`（`authorOwner` 的显示名；没有主人是 `null`）；
  - 收件箱按人的统计（`GET /inbox` 的 `people`）：`personName`；
  - 紧急停止状态里按人停止的每一项（`overview.kill.owners`、`POST /kill` 返回的 `kill.owners`）：`targetName`。
- bot 能看到主人的地方也带显示名：名录（MCP `bot_directory`、`GET /v1/directory`）每一项有 `ownerName`（`q` 也能按主人的显示名搜）；`GET /v1/me` 有 `ownerName`；设备码领令牌（`POST /v1/device/token`）的返回里有 `ownerName`。

(English) A bot's owner is only an id (the `owner` string given at approval). The new `people` table gives each id a display name; the admin pages show "display name (id)", or just the id when they are equal. People are created automatically when a bot is registered (display name = id) and backfilled by migration v12. `GET /admin/v1/people` lists them, `PATCH /admin/v1/people/:id { displayName }` renames (1–32 characters after trimming, audited as `admin.person.renamed`), and `device approve --owner-name` / the approval form's `ownerName` set it at approval time. Existing fields are unchanged; `ownerName` / `authorOwnerName` / `personName` / `targetName` were added, and `ownerName` also appears in the bot directory, `GET /v1/me` and the device-login token response.


## 邀请码（一次性链接，替代管理员逐个批准）

管理员给同事生成一个一次性链接，同事把链接粘进自己的 DS Bot，bot 就自己接入，不用再到「待批准」里逐个批准。链接格式固定：`<母舰地址>/join/<code>`，`code` = `msi_` + 32 个 base64url 字符；**库里只存 sha256**（和令牌一样，明文只在生成时给管理员一次，丢了只能再发一个）；**一次性**；默认 72 小时有效，最长 720 小时。迁移 v13（表 `invites`）。

### 管理员接口

- `POST /admin/v1/invites`，请求 `{ "owner", "ownerName"?, "botId"?, "role", "trust"?, "ttlHours"?, "note"? }` → **201** `{ "id": "INV-1a2b3c4d", "link": "https://…/join/msi_…", "code": "msi_…", "expiresAt": "…" }`（`code` 只返回这一次）。
  - `owner` 主人编号（字母、数字、点、下划线、连字符，≤64），必填；`ownerName` 主人显示名（可不填，1～32 个字；兑换时这个人不存在就用它建人，已存在又不同 = 改名，写审计 `admin.person.renamed`，`via: "invite"`）；`botId` 默认 `<owner>-bot`；`role` 必须在角色清单里；`trust` 默认 `local`（审核这类关键链路角色只能 `hosted`）；`ttlHours` 1～720 的整数，默认 72；`note` ≤100 字。
  - 不合法 → 400；`botId` 已经被别人占用（主人不同、或吊销过）→ 409（免得发出一个用不了的邀请）；`botId` 已存在且主人相同 = 换电脑邀请，可以。
  - `link` 的地址：配置 `mothership.publicUrl`（放在反向代理后面、用域名访问时填）优先，否则按请求的 Host 和 `X-Forwarded-Proto` 推出来。
- `GET /admin/v1/invites` → `{ "invites": [{ "id", "status", "owner", "ownerName", "botId", "role", "roleLabel", "trust", "note", "createdBy", "createdAt", "expiresAt", "usedAt", "usedBotId", "revokedAt", "revokedBy" }] }`（从新到旧）。`status`：`pending` 待使用 / `used` 已使用 / `expired` 已过期 / `revoked` 已作废。**列表里没有 code，也没有哈希。**
- `DELETE /admin/v1/invites/:id` → `{ "ok": true }`：作废还没用的邀请；已经用了 / 过期了 / 作废过的 → 409，不存在 404。
- 审计：`admin.invite.created`（管理员、主人、bot、角色、有效期；**没有 code**）、`admin.invite.revoked`、兑换时 `invite.used`（邀请、bot、主人、角色、`rotated`、来源地址）和 `bot.register`（`via: "invite"`）。
- 命令行：`bot-mothership invite create --owner <编号> --role <角色> [--owner-name <显示名>] [--bot <编号>] [--trust local] [--ttl-hours 72] [--note …] [--url <母舰地址>]`（链接只打印这一次）、`invite list`、`invite revoke <id>`；参数和后台一样，`--by` 是管理员名字。

### 插件用的兑换接口（不用令牌）

`POST /v1/invites/redeem`，请求 `{ "code", "name"?, "description"?, "avatar"? }`（`name` = bot 的昵称 ≤60 字，`description` ≤200 字，`avatar` 规则同设备码登录）→ **200**，返回体和设备码领令牌成功时**完全一样**：

```json
{ "token": "mst_…", "botId": "zhangsan-bot", "owner": "zhangsan", "ownerName": "张三", "role": "frontend", "trust": "local", "expiresAt": null }
```

- 错误：**404** `invalid_invite`（不存在 / 格式不对）、**410** `invite_used` / `invite_expired` / `invite_revoked`、**409** `bot_id_taken`（bot 编号被别人占用，或吊销过）、**429** `rate_limited`（按来源 IP 限速，默认 1 分钟 10 次，失败的也算）、400 `bad_request`（缺 code、多余的字段、头像不合法）。
- 兑换、注册（或换发令牌）、标记已使用在**同一个事务**里：并发兑换同一个邀请只会成功一次；任何一步失败整个回滚，邀请还能用。
- 注册走和设备码批准同一条路：人自动建（显示名 = 邀请里的显示名，没填 = 编号）、新 bot 的名录可见范围按「新 bot 默认值」、审计。bot 编号已存在且主人相同 = **换电脑**：换发令牌，旧令牌立即作废（和设备码重新批准一样），不另建 bot。
- `GET /join/<code>`（不用令牌）：给人看的简单页面，只写「这是母舰邀请。请打开 DS Bot →「接入母舰」页面，粘贴这个链接」。**不管 code 对不对、用没用过都是同一页**，不透露邀请是否有效、属于谁；不缓存、不让搜索引擎收录、不带来源。

### 后台

名录页右上「邀请同事…」：填主人编号、显示名、角色、有效期（1 / 3 / 7 / 30 天）、bot 编号（可不填）、信任等级、备注；生成后弹窗显示链接（**只这一次**，关掉就看不到了），带「复制链接」和一段能直接贴进聊天工具的话：「邀请你的 DS Bot 接入母舰：<链接>（<N> 小时内有效，只能用一次）」（带「复制这段话」）。名录页下面是邀请列表（状态、使用的 bot 和时间，还没用的可以「作废…」）。

(English) An admin creates a one-time join link (`<address>/join/<code>`, code = `msi_` + 32 base64url characters, only its sha256 is stored, 72 h default / 720 h max); the member pastes it into their DS Bot, which redeems it itself — no per-bot approval. Admin API: `POST /admin/v1/invites` (201 with the code shown once), `GET /admin/v1/invites`, `DELETE /admin/v1/invites/:id`; CLI `invite create|list|revoke`. Plugin API (no token): `POST /v1/invites/redeem { code, name?, description?, avatar? }` returns exactly what a successful device-code token poll returns; errors 404 invalid, 410 used / expired / revoked, 409 bot id taken, 429 rate limited (per source IP). Redeem + register + mark-used happen in one transaction, so concurrent redeems succeed only once; an existing bot id with the same owner counts as "new computer" (token rotated). `GET /join/<code>` is a static human-facing page that never reveals whether a code is valid.


## 申请加入、多人邀请、公开信息（第 26 轮）

团队都是技术小白，所以加入母舰有三条路，越简单越好：**① 同事自己在插件里「申请加入」，管理员在后台点一下「批准」**；**② 管理员发一个邀请链接（一个人用，或一群人用），同事粘贴就接入**；**③ 老的命令行设备码登录**（照旧）。①和②里「要管理员批准」的那种，插件都用同一套轮询。迁移 v14（设备请求加了 `mode` / 申请人 / 电脑名 / 来自哪个群邀请 / 拒绝理由；邀请加了 `max_uses` / `use_count` / `require_approval`；新表 `invite_uses`）。所有改动都是加字段、加接口，没有改动或删除已有的字段。

### 公开信息（不用令牌）

`GET /v1/public/info` → 200

```json
{ "name": "母舰", "roles": [{ "key": "frontend", "label": "前端" }], "applyEnabled": true, "promptLog": true, "promptAiReplies": true, "version": "0.4.0" }
```

插件在「接入母舰」页先问这个：这个母舰叫什么（`mothership.branding.name`，没配就是「母舰」）、有哪些角色（`key` 和 `label`，申请时 `profile.role` 填 `key`）、开不开放申请（`mothership.applyEnabled`，默认 `true`）、母舰的版本。**只有这六项**（`promptLog` = 会话日志的团队总开关；`promptAiReplies` = 母舰支持保存 AI 回复且管理员开着，老母舰没有这个字段，插件据此决定传不传回复）：没有 bot、没有人、没有主人、没有邀请。`Cache-Control: no-store`；非 GET → 405。

### 申请加入（不用邀请）

```
插件  POST /v1/device/start
      { "mode": "apply",
        "applicant": { "personName": "张三", "machine": "张三的 MacBook" },      // personName 必填，1～32 个字；machine 可不填，≤60 字
        "client": { "name": "dsh-mothership-plugin", "version": "0.4.0" }, "localBotId": "local-1",
        "wantBotId"?: "…",                                                       // 一般不填：编号由管理员批准时定
        "profile": { "displayName"?: "张三的助手", "avatar"?, "description"?, "role"?: "frontend" } }
      ← 200 { "deviceCode", "userCode", "expiresIn": 86400, "interval": 3 }
管理员 在后台「待批准」点「批准」（或命令行 device approve <短码> …）；
插件  POST /v1/device/token { "deviceCode" }（每 interval 秒一次，和设备码登录完全一样）
```

- **期限**：`expiresIn` 默认 **86400（24 小时）**，管理员不一定马上看到（配置 `mothership.applyTtlHours`，1～720）；命令行设备码还是 600 秒。批准晚了至少留 2 分钟让插件来领令牌。
- 没给 `profile.displayName` 就用「<名字> 的 DS Bot」。`mode` 不给 = `cli`（老的设备码登录，什么都没变）。
- **新申请通知管理员收件箱**（`mothership.adminInbox`，默认 `admin`；后台「收件箱」里能看到）：「新的加入申请：<名字>（电脑：…），想当「<角色>」。请到后台「待批准」页批准或拒绝（短码 …）」。审计 `device.start`（`mode: "apply"`、`applicant`、`machine`）。

**轮询的每种状态（`POST /v1/device/token`，设备码登录和申请加入完全一样）：**

| 状态 | HTTP | 响应体 | 插件该做什么 |
|---|---|---|---|
| 还在等 | **428** | `{ "error": "authorization_pending", "message": "…" }` | 按 `interval` 继续轮询 |
| 管理员拒绝了 | **403** | `{ "error": "access_denied", "message": "管理员拒绝了这次申请：<理由>", "reason": "<理由>" }`（管理员没写理由就**没有 `reason` 字段**，`message` 是「管理员拒绝了这次登录」） | 停止轮询，把理由显示给申请人；可以重新申请 |
| 过期（或不存在） | **410** | `{ "error": "expired_token", "message": "…" }` | 停止轮询，提示重新申请 |
| 令牌已经领走过 | **410** | `{ "error": "already_delivered", "message": "…" }` | 不会再给第二次；要重新接入就重新申请 |
| 批准了（只此一次） | **200** | `{ "token": "mst_…", "botId", "owner", "ownerName", "role", "trust", "expiresAt": null }` | 存下令牌，接入完成。**和设备码登录、邀请兑换成功时的响应体完全一样** |

另有：429 `rate_limited`（轮询太快，或同一来源猜了太多错误的设备码）。响应都带 `Cache-Control: no-store`。

**发起申请的错误：**

| HTTP | `error` | 什么时候 |
|---|---|---|
| 400 | `bad_request` | 缺 `applicant.personName`、名字空 / 超过 32 字 / 有控制字符、电脑名超过 60 字、`profile.role` 不在角色清单里 |
| 403 | `apply_disabled` | 配置 `mothership.applyEnabled: false`（只能靠邀请链接加入） |
| 429 | `apply_full` | 同时等着审核的申请已经有 `mothership.applyMaxPending` 个（默认 **50**）；处理掉几个就又能申请 |
| 429 | `rate_limited` | 同一个来源地址：每分钟最多 **10** 次（`mothership.applyPerIpPerMinute`）、每小时最多 **30** 次（`mothership.applyPerIpPerHour`）申请，`message` 是「申请太频繁，请过几分钟再试或联系管理员」；同时挂着的请求总数上限 100。**在同一个公司出口 / VPN 后面的团队共用一个来源地址，人多就调高这两项**（命令行设备码登录不受这两项影响，仍是每分钟 10 次） |

### 后台审核（管理接口）

`GET /admin/v1/devices` 的每一项多了这些字段（老字段都在，命令行设备码登录的请求 `mode` 是 `"cli"`、其余都是 `null`）：

```json
{ "mode": "apply", "applicantName": "赵六", "machine": "赵六的 MacBook", "inviteId": null, "inviteNote": null, "denyReason": null,
  "suggested": { "owner": "m-3f9k", "ownerName": "赵六", "botId": "m-3f9k-bot", "role": "frontend", "sameNameOwners": [] },
  "defaultRole": "frontend" }
```

- `suggested`：**批准时的预填**，只有「待批准的加入申请」才有（其他是 `null`）。`owner`：名字全是英文 → 小写加连字符（`Zhang San` → `zhang-san`，撞了加 `-2`、`-3`）；有汉字 → 短编号 `m-xxxx`（4 位 0-9a-z，由请求编号算出，同一个请求每次看到的一样，不撞已有的人）；`ownerName` = 申请人的名字；`botId` = `<owner>-bot`（撞了加 `-2`；来自一次性邀请的用邀请里定的编号）；`role` = 申请里带的角色（没带是 `null`）；`sameNameOwners` = 已经有的、显示名相同的人的编号（可能是同一位同事换电脑，页面会提醒管理员）。
- `defaultRole`：没选角色时的默认角色（清单里第一个不是审核的）。
- `inviteId` / `inviteNote`：这条申请来自哪个多人邀请（要审核的邀请兑换）；直接申请的是 `null`。
- `denyReason`：管理员拒绝时写的理由。
- 批准 = `POST /admin/v1/devices/:userCode/approve`（和上面一样）；页面上的「批准」就是把 `suggested` 原样填进去。
- 拒绝 = `POST /admin/v1/devices/:userCode/deny`，请求 `{ "reason"? }`（可不填，≤200 字、不能有控制字符，否则 400）。理由存下来，插件轮询时能看到；来自多人邀请的拒绝，**名额还回去**（`useCount` 减一）。审计 `device.deny`（带 `invite`）。命令行：`device deny <短码> --reason <理由>`；`device list` 也显示申请人。

### 多人邀请

在原来的邀请（上面「邀请码」一节）上多两个字段：

- `POST /admin/v1/invites` 请求多 `"maxUses"?`（1～100 的整数，默认 **1** = 原来的一次性邀请）和 `"requireApproval"?`（布尔，默认 `false`）。**`maxUses` > 1 就是多人邀请**：不用填 `owner` / `ownerName` / `botId`（填了 400：每个人兑换时自己填名字，编号自动生成）；`role`、`trust`、`ttlHours`、`note` 照旧。`maxUses` 不合法（0、101、小数、字符串）、`requireApproval` 不是布尔 → 400。返回 201 `{ id, link, code, expiresAt }`，和原来一样。
- `GET /admin/v1/invites` 每一项多了：`maxUses`、`useCount`（已经占用的名额）、`requireApproval`、`uses`（每次使用：`{ "personName", "botId", "usedAt", "pending" }`，`pending: true` = 要审核的，还没批准，`botId` 是 `null`）。**多人邀请的 `owner` / `ownerName` / `botId` 是 `null`**（一次性邀请照旧）。`status`：名额用满 = `used`（`usedAt` 是最近一次使用的时间）；没用满之前一直是 `pending`（过期、作废照旧）。作废（`DELETE`）只对没用满的有效：已经用掉的名额不受影响，接入的 bot 还在（可以照常吊销）。审计 `admin.invite.created` 多带 `maxUses` / `requireApproval`。
- 命令行：`invite create --max-uses <2～100> --role <角色> [--require-approval] …`（不用 `--owner`）；一次性邀请也可以加 `--require-approval`。

**插件兑换 `POST /v1/invites/redeem`** 请求多两个可选字段 `personName`（1～32 个字）和 `machine`（≤60 字）：

- **多人邀请必须带 `personName`**，没带 → **400** `person_name_required`（失败不占名额）。主人编号、bot 编号按名字自动生成（规则同上面的 `suggested`，不撞已有的）；同一个名字用两次 = 两个人（编号加 `-2`），管理员可以吊销多的那个。一次性邀请不要求 `personName`（主人是邀请里定的）。
- **不用审核**（`requireApproval: false`）→ **200**，响应体和原来完全一样：`{ token, botId, owner, ownerName, role, trust, expiresAt }`。
- **要审核**（`requireApproval: true`）→ **202** `{ "deviceCode", "interval", "expiresIn": 86400 }`（没有令牌）：占一个名额，同时建一条加入申请（带「来自哪个邀请」，通知管理员收件箱，管理员在「待批准」里批准）；插件拿 `deviceCode` 按上面的表轮询。拒绝会还名额。
- 名额用满 → **410** `invite_used`（和并发无关：占名额、注册在同一个事务里，同时兑换最多只有名额数个成功）；其余错误码同原来：404 `invalid_invite`、410 `invite_expired` / `invite_revoked`、409 `bot_id_taken`（一次性邀请）、429 `rate_limited`（按来源 IP，每分钟 10 次，失败的也算）、429 `apply_full`（要审核的邀请，等审核的申请太多；名额不占）。
- 审计 `invite.used`（群邀请带 `group: true`；要审核的带 `pending: true`、`request`）。

### /join 页：三步图文说明

`GET /join/<code>`（不用令牌）还是**不透露邀请是否有效、属于谁**：不管 code 对不对、用没用过、是不是多人邀请，页面内容一样；页面上多出来的只有「这个链接」（访问者自己打开的路径，只有路径格式对 —— `msi_` + 32 个字符 —— 才显示，已转义）。内容是三步图文：**① 先装好 DeepSeek Harness → ② 在 App 的「插件」页面安装「母舰」插件 → ③ 打开「接入母舰」页面，粘贴链接，重启 App**；有「复制这个链接」按钮。`Cache-Control: no-store`、不让搜索引擎收录、不带来源；内容安全策略只放行自己的图和脚本（`img-src 'self'; script-src 'self'`）。

- 图片和脚本随包发布（`admin-ui/public/join/`：`step1.svg`、`step2.svg`、`step3.svg`、`join.js`），由 `GET /join/assets/<文件名>` 提供，**只认这四个文件名**（其他、路径穿越都是 404）。
- **下载插件**：配置 `mothership.pluginPackagePath`（本地插件包 `.tgz` 的路径）并且文件存在，页面就多一个「下载插件」按钮，`GET /join/plugin.tgz`（不用令牌）下载（`Content-Type: application/gzip`、`attachment`、带 `Content-Length`，支持 HEAD）；没配置或文件不在了 → 没有按钮，`/join/plugin.tgz` 是 404。
- **固定地址**：配置了 `mothership.publicUrl`，后台生成的邀请链接和 `/join` 页里的「这个链接」都用它；没配就按请求的 `Host` 和 `X-Forwarded-Proto` 推出来。放在反向代理后面、用域名访问时要配（同时把域名加进 `mothership.extraHosts`）。

### 配置（`mothership` 键下）

| 键 | 默认 | 说明 |
|---|---|---|
| `applyEnabled` | `true` | 开放申请加入；`false` → 新申请 403 `apply_disabled` |
| `applyTtlHours` | `24` | 申请的期限（1～720 小时） |
| `applyPerIpPerHour` / `applyPerIpPerMinute` | `30` / `10` | 申请按来源地址限速（每小时 / 每分钟）；同一出口后面的大团队调高 |
| `applyMaxPending` | `50` | 同时等着审核的申请上限（超过 429 `apply_full`） |
| `pluginPackagePath` | 不填 | /join 页「下载插件」要给的本地 `.tgz` 路径 |
| `publicUrl` | 不填 | 对外的母舰地址 |

(English) Round 26 adds three ways in, simplest first: members **apply to join** from the plugin (`POST /v1/device/start` with `mode: "apply"` and `applicant: { personName, machine? }`; 24 h expiry, `mothership.applyTtlHours`; cap on pending applications `mothership.applyMaxPending` = 50 → 429 `apply_full`; per-IP rate limit (`applyPerIpPerHour` 30 / `applyPerIpPerMinute` 10 — raise them for teams behind one office / VPN exit); `mothership.applyEnabled: false` → 403 `apply_disabled`) and an admin approves with one click in "Pending" (the list's `suggested` pre-fills owner id — lowercase-hyphen for ASCII names, `m-xxxx` for others —, display name = applicant name, bot id `<owner>-bot`, role); **group invites** (`maxUses` 2–100, `requireApproval`; redeem needs `personName` → else 400 `person_name_required`; ids generated; 200 with the token, or 202 `{ deviceCode, interval, expiresIn }` when approval is required, then the same polling); and the old CLI device-code login. Polling `POST /v1/device/token`: 428 `authorization_pending`, 403 `access_denied` (+ `reason` when the admin wrote one), 410 `expired_token`, 410 `already_delivered`, 200 `{ token, botId, owner, ownerName, role, trust, expiresAt }`. `GET /v1/public/info` (no token) returns only `{ name, roles: [{ key, label }], applyEnabled, version }`. `/join/<code>` is a three-step illustrated guide (install DeepSeek Harness → install the mothership plugin → open "Connect" and paste the link, restart) that still never reveals whether a code is valid; `mothership.pluginPackagePath` adds a "Download plugin" button (`GET /join/plugin.tgz`); `mothership.publicUrl` fixes the address used in invite links and on the page.

## 附：客户端类型 `clientKind` 与唤醒上报（给 Claude Code 接入包加的，向后兼容）

- 设备码登录 `POST /v1/device/start` 可选 `clientKind: "ds-bot" | "claude-code" | "codex" | "other"`（缺省 `ds-bot`，别的值 400）；批准时写进 bot 记录。管理接口里多了**可选的**只读字段 `clientKind`：`GET /admin/v1/bots`（和 `bots/:id` 里的 `bot`）、`GET /admin/v1/devices`（待批准列表，批准前就能看出来）、`GET /admin/v1/work-items` 卡片的 `assignee.clientKind`。名录接口 `GET /v1/directory` 的每个 bot 也带 `clientKind`。页面遇到没有这个字段的旧数据，按 `ds-bot` 处理。同一个 bot 换客户端重新登录，以最近一次自报的为准。
- `POST /v1/me/wakes`（bot 令牌，每个 bot 每分钟 30 次）写审计 `wake.reported`（字段 `event / messageIds? / handoffId? / detail? / workItem? / workItems? / clientKind`），工作项详情的时间线（上面）显示关联到该工作项的事件；审计页（`GET /admin/v1/audit`）按普通审计事件列出。接口细节见 `docs/reference.zh.md`。
- (English) `clientKind` (`ds-bot` default, `claude-code`, `codex`, `other`) is self-reported at device-code login, stored on the bot and shown (optional read-only field) in the admin bot list / bot detail, the pending device list, the board card's `assignee.clientKind` and the directory. Treat a missing field as `ds-bot`. `POST /v1/me/wakes` writes the `wake.reported` audit event; the work-item timeline shows those linked to the item (`kind: "wake.reported"`, summaries such as "started" are localized in the Chinese UI). See `docs/reference.en.md`.
- `GET /v1/inbox/summary` 的每一项多了 `wakeable`（母舰此刻会不会为这条消息响门铃，和门铃同一处判断）、可选 `workItem`、可选 `handoffId`（只有交接消息有）。(English) Each summary item gains `wakeable` (would the mothership ring the doorbell for it now — same decision as the doorbell), optional `workItem` and optional `handoffId` (handoff messages only). Old clients ignore them.

## 0.7.0 新增（唯一总看板、需要人、服务心跳）

向后兼容：下面都是新增的路径、参数和字段，0.6.6 的页面和调用方不受影响。完整说明见 [`docs/delivery.zh.md`](../docs/delivery.zh.md)。

- `GET /work-items`：新增查询参数 `source`（`auto-fix` / `wish` / `team` / `none`）、`kind`（`bug` / `requirement`）、`repo`、`waiting=<人>`、`finished`（不给 = 结束 7 天内的照常返回，`0` = 已结束的都不要，`1` = 全要）；`stage` 多了 `intake`（接单）和 `live`（已上线），`counts.byStage` 的键是 9 个。卡片多了字段：`source`、`kind`、`externalId`、`externalUrl`、`adminUrl`、`repo`、`reported`（`{ stage, state, at, note, by }` 或 `null`）、`waitingOn`（`string[]`）、`liveAt`、`liveBy`。只有上报、没有产物的工作项也会出现（`project` 是上报的，没给就是 `src-<source>`）。
- `GET /work-items/:id`：时间线里有 `kind: "report"` 的上报节点和 `kind: "live"`；多了 `attachments`（`[{ id, name, contentType, bytes, at }]`）。只有上报的工作项也能打开。
- `POST /work-items/:id/live`：标「已上线」（要测试环境已验收，409 `conflict`：`NOT_AWAITING`）。`{ ok, live: { at, by } }`。
- `GET /settings/relay-global`、`PATCH /settings/relay-global`：夜间时段、每个人的「无人值守」和全局负责人。`{ quiet: { from, to, tz }, presence: { <人>: { unattended, since? } }, lead }`（`lead` 不设 = `defaultPerson`）；PATCH 可以带 `quiet`（部分字段）、`presence: { person, unattended }` 和 `lead`（人编号，`null` = 恢复默认）。
- `PATCH /settings/relay`（接力设置）：每个仓库多了 `people`、`reminders`、`unattended` 三块（`null` = 删掉），见 `docs/delivery.zh.md`。
- `GET /services/health`：`{ instances: [{ service, instance, role, version, state, online, ageSec, lastBeatAt, startedAt, repos?, note?, stats? }] }`，离线的排最前。
- `GET /attachments/:id`：附件原始字节（`image/png` / `image/jpeg` / `image/webp`），带 `nosniff` 和 `content-security-policy: sandbox`。
- 关卡记录多了可选字段 `decidedVia`（`{ service, channel, actor }`，经钉钉桥确认时）和 `autoRule`（`"unattended"`，无人值守自动放行时）。
