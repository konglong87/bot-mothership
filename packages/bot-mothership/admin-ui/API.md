# 管理接口：响应的具体形状

方案 `docs/plans/2026-12-01-bot-mothership.md` 第 16.3 节只定了「有哪些接口」。这里把每个接口的**请求参数和 JSON 形状**写死：页面（`public/`）按它写，假接口（`dev/fake-admin.mjs`）按它写，第二段母体里的真接口也按它实现；`tests/contract.mjs` 是同一份约定的自动检查，真接口做好以后直接拿它跑。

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
  "pending": { "devices": 1, "proposals": 2 },
  "inbox": { "unread": 2 },
  "kill": { "global": null, "owners": [], "bots": [] }
}
```

- `today.since` 是「今天」的起点（母体所在时区的零点）；`messages` = 今天进入母体的消息数，`wakeups` = 今天投递（唤醒）次数。
- `inbox.unread` = 发给「人」的消息里还没标已读的条数（见下面「管理员收件箱」）。
- `kill` 就是紧急停止的当前状态，形状见下面「紧急停止」。

## bot 名录

`GET /admin/v1/bots?owner=&role=&trust=&status=`（`status` 取 `active / disabled / revoked`，不填 = 全部，包括已吊销的）

```json
{ "bots": [{
  "id": "li-dev", "displayName": "李雷的开发 bot", "description": "写代码",
  "owner": "lilei", "role": "dev", "trust": "local",
  "status": "active",
  "online": true, "lastSeenAt": "…", "connectedSince": "…", "createdAt": "…", "expiresAt": null,
  "lease": { "instance": "mac-lilei", "acquiredAt": "…", "expiresAt": "…" },
  "paused": { "scope": "bot", "reason": "…", "by": "lilei", "at": "…" },
  "client": { "name": "dsh-mothership-plugin", "version": "0.1.0" },
  "health": {
    "reportedAt": "…",
    "plugin": "0.1.0", "dsh": "0.2.1-rc.3", "dsBot": "0.4.3",
    "binding": "bound",
    "wakeups1h": 5, "failures1h": 0,
    "usage": { "tokens1h": 12000 }
  }
}] }
```

- `status`：`active` 正常；`disabled` 被管理员停用（令牌暂时不认，可以再启用）；`revoked` 令牌已吊销（不可恢复）。
- `connectedSince`：推送通道这一次连上的时间（名录里显示「已连接 N 分钟」）；没连着（离线、停用）就是 `null`。
- `lease` 没有人连着就是 `null`；`paused` 没被紧急停止就是 `null`（`scope` 是 `global / owner / bot`，说明它是被哪一档停的）；`health` 没上报过就是 `null`；`health.usage` 不一定有。
- `health.binding`：`bound`（已绑定）、`unbound`（没有绑定）、`error`（绑定异常）。
- `expiresAt` 不过期的（local / hosted）是 `null`。

操作（都返回 `{ "ok": true, "bot": <同上单个 bot> }`）：

| 接口 | 说明 |
|---|---|
| `POST /admin/v1/bots/:id/disable` | 停用：令牌暂时不认、租约释放 |
| `POST /admin/v1/bots/:id/enable` | 启用 |
| `POST /admin/v1/bots/:id/revoke` | 吊销令牌，不可恢复 |
| `POST /admin/v1/bots/:id/lease/release` | 强制释放租约（对方下次心跳会重新拿） |

四个都可以带 `{ "reason": "…" }`，写进审计；不带也行。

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

审计：`admin.broadcast.send`（对象、人数、重要程度、标题，**不带正文**）、`admin.broadcast.resend`；bot 领取 / 确认时母体另写 `admin.broadcast.deliver` / `admin.broadcast.read`（带 `botId`，出现在那个 bot 的活动轨迹里）。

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

管理员对某个 bot 做的操作，母体会通过那个 bot 的门铃通道（`GET /v1/push`，SSE）推一条 `event: admin` 给它的插件，插件据此在成员对话里说一句：

```
event: admin
data: {"action":"pause","reason":"排查问题","by":"lilei","scope":"bot"}
```

- `action`：`pause` / `resume`（紧急停止 / 恢复，带 `scope`：`global` / `owner` / `bot`；只在这个 bot 的暂停状态**真的变了**时才推，原有的 `event: paused` / `resumed` 照常推）、`disable` / `enable`（停用 / 启用）。`reason` 是管理员写的理由（没写就没有这个字段），`by` 是管理员名字。
- 只有当时连着门铃通道的 bot 才收得到（不补推）。停用之后连接最迟在下一次心跳（约 15 秒）被母体关掉。

## 待批准：设备码登录

`GET /admin/v1/devices?status=`（`pending`（默认）/ `approved` / `denied` / `expired` / `all`）

```json
{ "devices": [{
  "userCode": "ABCD-1234",
  "clientName": "dsh-mothership-plugin", "clientVersion": "0.1.0",
  "localBotId": "wang-dev", "displayName": "王五的开发 bot", "description": "…",
  "wantBotId": "wang-dev", "wantBotExists": false,
  "remote": "127.0.0.1",
  "createdAt": "…", "expiresAt": "…",
  "status": "pending",
  "decidedBy": null, "decidedAt": null, "botId": null
}] }
```

- `wantBotExists`：想要的 id 已经有 active bot —— 批准 = 换发令牌，旧令牌立即作废（页面要提醒）。
- 过期的 `pending` 显示为 `expired`。

`POST /admin/v1/devices/:userCode/approve`，请求 `{ "botId", "owner", "role", "trust" }`（`trust` 默认 `local`）→ `{ "ok": true, "botId": "wang-dev", "replaced": false }`。规则和命令行 `device approve` 一样（必须有主人、`review` 只能 `hosted`、id 不能复用等），违反 → 400 `bad_request` + 说明。

`POST /admin/v1/devices/:userCode/deny`，请求可带 `{ "reason" }` → `{ "ok": true }`。

## 待批准：团队记忆提议

`GET /admin/v1/memory/proposals?status=`（`pending`（默认）/ `applied` / `rejected` / `all`）

```json
{ "proposals": [{
  "id": "TMP-abc123", "space": "team", "op": "replace",
  "key": "TM-3", "topic": "提交规范", "text": "提交信息用中文……",
  "by": "bot:li-dev", "sourceKind": "bot", "via": "li-dev",
  "status": "pending", "reason": null,
  "createdAt": "…", "decidedBy": null, "decidedAt": null, "seq": null,
  "current": { "topic": "提交规范", "text": "旧的正文……" }
}] }
```

- `current` 只有 `replace / remove` 才有：现在生效的那一条，页面拿它做「改动前 / 改动后」对照。
- 被规则拒绝的提议（像密钥）没有正文（`text: null`）。

`POST /admin/v1/memory/proposals/:id/approve`（可带 `{ "note" }`）→ `{ "ok": true, "proposal": <同上> }`
`POST /admin/v1/memory/proposals/:id/reject`，请求 `{ "reason": "…" }`（必填）→ 同上。

不在审批人名单里 → `403 not_approver`；提议已经处理过 → 409 `conflict`。

## 团队记忆

`GET /admin/v1/memory/team`

```json
{
  "current": [{ "key": "TM-1", "topic": "…", "text": "…", "by": "person:lilei", "approvedBy": "lilei", "seq": 1, "at": "…" }],
  "history": [{ "seq": 4, "op": "replace", "key": "TM-3", "topic": "…", "text": "…", "by": "bot:li-dev", "approvedBy": "lilei", "at": "…", "proposalId": "TMP-…", "via": "li-dev" }]
}
```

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

`POST /admin/v1/messages/:id/body`，请求 `{ "reason": "…" }`（必填，至少 2 个字）→

```json
{ "id": "M-001", "sender": "li-dev", "recipient": "zhang-design", "kind": "handoff", "workItem": "REQ-0008", "body": "……", "refs": ["REQ-0008/requirement@v2"] }
```

每看一次写一条审计 `admin.body.viewed`（带管理员、消息编号、理由；不记正文）。

## 交接

`GET /admin/v1/handoffs?workItem=&state=` → `{ "handoffs": [<协作层的 Handoff>] }`

直接用协作层的 Handoff（`id / project / workItem / state / assignee{kind,id,role} / createdBy / round / mr / trigger / createdAt / updatedAt / history[{from,to,by,reason,at,artifactRefs}]`）。`state`：`new / routed / in_progress / needs_review / in_review / done / blocked / failed / cancelled`。

## 死信

`GET /admin/v1/dead-letters` →

```json
{ "deadLetters": [{ "id": "M-009", "sender": "…", "recipient": "…", "kind": "handoff", "workItem": "…", "attempts": 5, "lastError": "…", "createdAt": "…", "deadAt": "…" }] }
```

`POST /admin/v1/dead-letters/:id/redeliver` → `{ "ok": true, "message": { "id": "M-009", "status": "pending" } }`；不是死信 → 409。

## 熔断

`GET /admin/v1/breakers` → `{ "breakers": [{ "id": "li-dev~zhang-design~REQ-0008", "pairKey": "li-dev|zhang-design", "workItem": "REQ-0008", "openedAt": "…" }] }`

`id` 是母体给的不透明字符串，页面原样传回。`POST /admin/v1/breakers/:id/reset` → `{ "ok": true }`。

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

## 产物（方案 16.5）

`GET /admin/v1/artifacts?workItem=&type=&status=&author=&limit=`（`type`：`requirement / design / plan / mr / review / merge`；`status`：`draft / confirmed / superseded`；`author` = 作者 bot id；`limit` 默认 200，最大 500）

```json
{ "artifacts": [{
  "ref": "REQ-0008/design@v2", "project": "pilot", "workItem": "REQ-0008", "type": "design",
  "version": 2, "round": 1, "status": "confirmed", "format": "md",
  "author": { "kind": "bot", "id": "zhang-design" }, "authorOwner": "zhangsan",
  "createdAt": "…", "confirmedBy": "lilei", "confirmedAt": "…", "supersededBy": null, "parentVersion": 1, "sha256": "…"
}] }
```

从新到旧。**列表和详情都没有正文。** `authorOwner`：作者是 bot 就是它的主人；作者是人就是这个人。

`GET /admin/v1/artifacts/:workItem/:type/:version` → `{ "artifact": <同上>, "versions": [<同类型的每个版本，从旧到新>], "events": [<和这几个版本有关的审计：artifact.put / confirm / supersede / admin.artifact.viewed，从新到旧>] }`；没有这份产物 404，编号不合规 400。

`POST /admin/v1/artifacts/:workItem/:type/:version/content`，请求 `{ "reason": "…" }`（必填，至少 2 个字）→ `{ "ref", "format", "content" }`，写审计 `admin.artifact.viewed`（管理员、ref、理由；**不记正文**）。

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

只包括 **bot 和 bot 之间**经过母体的消息；发给人的、系统通知不算。成员和自己 bot 的私人聊天不上传母体，这里没有。

`GET /admin/v1/conversations?group=workItem|pair&bot=&workItem=`（`group` 默认 `workItem`）

```json
{ "conversations": [{ "id": "w~REQ-0008", "group": "workItem", "workItem": "REQ-0008", "bots": ["li-dev", "zhang-design"], "workItems": ["REQ-0008"], "messageCount": 7, "firstAt": "…", "lastAt": "…", "deadCount": 0, "pendingCount": 1 }] }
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

`POST /v1/health`（bot 令牌），请求 `{ plugin, dsh, dsBot, binding, wakeups1h, failures1h, usage? }`，母体记下来，名录里的 `health` 就是它（加上 `reportedAt`）。
