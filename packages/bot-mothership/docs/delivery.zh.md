# 0.7.0：唯一总看板、「需要人」的事件流和回写

中文 · [English](delivery.en.md)

0.7.0 让**别的系统**（自动修复、需求机器人、新团队的 bot）把工作项和节点报到母舰看板，让**需要人的事**（关卡待确认、转人、测试失败、可以安排上线……）变成一个可以被聊天机器人（例如钉钉桥）拉取的事件流，人在聊天里回复就能回写母舰，并有提醒、升级、夜间汇总和「无人值守」规则。母舰只存元数据，不存正文；0.6.6 的接口、字段、错误码都没有改。

> 所有路径在母舰地址下；认证 `Authorization: Bearer <服务令牌>`（`mss_` 开头）；JSON；时间是 UTC。错误统一 `{ "error", "code", "message" }`。

## 令牌能力

| 能力 | 能做什么 |
|---|---|
| `report` | 上报工作项和节点（只能改自己报的）、上传附件、报心跳、申诉自己上报的工作项 |
| `bridge` | 读事件流和「等某人处理」的列表、做回写动作。**不能**写产物、领交接、上报（给钉钉桥用，最小权限） |

```bash
bot-mothership service token create --name auto-fix --report --token-file /path/to/token   # 不打印令牌
bot-mothership service token create --name dingtalk-bridge --bridge --token-file /path/to/token
bot-mothership service token caps --name auto-fix --add report      # 给已有令牌加能力，令牌不变
```

**令牌命令（0.8.0）**：`--token-file` 会先确认目录可写、文件不存在，再创建；写不进去什么都不建（以前会留下一条丢了令牌值的记录）。`service token rotate --name <名> [--token-file <文件>]` 给同一个服务换新令牌（旧令牌立刻失效，可写类型 / 能领的交接 / 能力不变；写文件失败时旧令牌继续有效）。已吊销的名字不能复用（`ALREADY_EXISTS`），只能用新名字创建。容器里跑时令牌文件要写到容器用户（`node`）能写的目录（例如 `/tmp`），再 `docker cp` 出来。

**命令行协作层命令（0.8.0）**：`artifact put` 写 `mr / review / merge / deploy / test`、或写 / 确认开了接力的仓库的文件，默认拒绝（`USE_REST`）：命令行是自己的一份协作层实例，没有母舰运行时（按注册表派 bot、后台里改的接力设置、事件流、收件箱），派单会按静态配置走，可能派给没人在跑的服务。正式做法是服务令牌走 `POST /v1/service/artifacts`；本机演练明知后果时加 `--local`。**注意：`artifact confirm` 在开了接力的仓库上也被拒了**——以前它是人用命令行确认的唯一办法，现在请在管理后台「共享空间」/「看板」里点确认按钮（后台走母舰运行时）；没开接力的仓库照旧可以用命令行确认。

`GET /v1/service/info` → `{ mothership, contract: 1, caps, features }`。老版本母舰没有这个接口（404）：客户端当作旧版，静默不上报。

## 上报（`report`）

`PUT /v1/service/work-items/:id` 建工作项或补丁更新（只改给了的字段，永远 200）：`title`（建时必填）、`kind`（`bug` / `requirement`，建后锁定）、`source`（`auto-fix` / `wish` / `team`，建后锁定）、`project`、`repo`、`owner`、`externalId`、`externalUrl`、`adminUrl`、`links`（≤ 5 个，https）。未知字段、超长、非 https 一律 400：**不收正文**。首次上报的服务是「上报方」，别的服务改它 → 403 `NOT_OWNER`。

`POST /v1/service/work-items/:id/status`：`{ stage, state, note?, at?, round?, item? }`。

- `stage`：`intake` 接单、`clarify` 澄清、`locate` 定位、`confirm` 待确认、`dev` 开发、`verify` 验证、`mr` 提 MR、`done` 完成、`dropped` 放弃。
- `state`：`in_progress`、`waiting_human`、`done`、`failed`。`done` / `dropped` 只能配 `state: done`。
- 幂等键 `(工作项, stage, state, round)`：同一个只记一次（`recorded: false, duplicate: true`），`note` 不覆盖。带 `item` 可以一次建好工作项再报节点。
- 有产物或交接的工作项，卡片在哪一列由产物和交接决定，上报只进时间线、不倒退；没有产物和交接时由最新上报节点决定。接力仓库里 `done` 只表示来源系统这边结束，测试通过才算完成。
- 每令牌每分钟 120 次（429，带 `retry-after`）；每个工作项最多 200 个节点。

## 事件流和回写（`bridge`）

`GET /v1/service/relay-events?after=<游标>&limit=50&types=a,b`：`after=0` 从头，`after=latest` 只要新的，之后用响应里的 `next`。事件有稳定 id（`EV-<n>`），桥按 id 去重；保留 30 天（游标太老 → 410 `CURSOR_EXPIRED`）。每条事件带仓库、工作项、标题、负责人 / 备份人 / 仓库负责人、`recipients`（现在该找谁）、后台链接、MR、一句话 `text`、`detail` 和这条事件上可以做的 `actions`。

事件类型：`ask.pending`（托管 bot 用 `ask` 问某个人，例如测试用例助手请负责人确认测试规格；`detail`：`askId`、`from`、`question` ≤ 1000 字、`to`、`deadline`；动作 `answer`）、`gate.pending`（关卡待确认）、`gate.decided`、`gate.auto_released`（无人值守自动放行，事后通知）、`gate.superseded`（带作废原因）、`human.required`（转人，带每轮原因）、`handoff.timeout`、`rounds.exceeded`、`repeat.failure`、`merge.conflict`、`deploy.failed`、`test.failed`、`test.passed`（**测试环境已验收，可以安排上线**）、`appeal.pending`、`appeal.decided`、`rework.sent`、`evidence.missing`、`reminder`、`escalation`、`live.marked`、`digest.morning`、`service.offline`、`service.recovered`。

`GET /v1/service/relay-pending?person=<人>`：这个人有权处理、还在等的事。

`POST /v1/service/relay-actions`：

```json
{ "action": "confirm", "target": { "gate": "GT-BUG-3308-1" }, "reason": "…",
  "onBehalfOf": { "channel": "dingtalk", "actor": "<钉钉用户 id>", "person": "alice" },
  "idempotencyKey": "<桥的消息 id>" }
```

| action | 说明 |
|---|---|
| `confirm` | 确认关卡 |
| `reject` | 驳回关卡，**必须带理由**；`then: rework`（桥默认，理由当打回证据）或 `human` |
| `retry` | 对转人的那一棒（`merge` / `deploy` / `test` / `review`）针对同一提交重来，不加轮数 |
| `appeal` | 「不是 Bug / 测试写错了」：返工暂停，交给测试负责人裁决；开发 bot 不得自己改测试 |
| `appeal_rule` | 裁决：`test_stands` / `test_voided` / `not_a_bug`，必须带理由 |
| `mark_live` | 人上线后标「已上线」（测试环境已验收之后才行） |
| `answer` | 回答 bot 的问询：`target: { ask }`，`text` 必填；只有被问的人能答（`NOT_PERMITTED`），复用现有 answer 逻辑，提问的 bot 照常收到回复；重复回答 409 `ALREADY_ANSWERED`，问询过期 409 `ASK_EXPIRED`。提醒同 7.6（只提醒被问的人，不升级） |
| `presence` | 开 / 关自己的「无人值守」：`{ "unattended": true }` |

权限由母舰按仓库的主人 / 备份人 / 仓库负责人判断（403 `NOT_PERMITTED`）；过期关卡拒绝并给原因（409 `GATE_SUPERSEDED` / `GATE_NOT_PENDING` / `NOT_AWAITING`）；同一 `idempotencyKey` 重复提交返回第一次的结果（`replayed: true`）；每个动作写审计 `relay.action`，关卡记录里有 `decidedVia`。桥只是把已验证的钉钉人转成母舰里的「人」，**不会在没人回复时替人确认**。

## 打回、证据、轮数

- 测试 / 审核不过时，母舰给原开发方开 `dev` 交接（来源系统是服务就派给它本人，用现有的 `GET /v1/service/handoffs`、`claim`、`transition` 领）。
- 退回开发的交接带 `relay.evidence`：测试不过 = `loop: test` + `failedSteps`（名字、说明、截图 / 日志附件 id）、轮数和上限；审核要求修改 = `loop: review` + `findings`；人驳回 / 合并冲突等 = `loop: human` + `humanReason`。来源系统领到交接就能据此返工。
- 打回必须带证据：测试 = 失败步骤 + 说明 + 截图或日志；审核 = 至少一条有文字的 `must`；人驳回 = 理由。没证据的退回测试 / 审核方重做（`evidence.missing`），第 2 次仍没有 → 转人。
- 轮数上限默认 3（`rounds.review`、`rounds.test`，每仓库可改）；**同一失败连续两次** → 不再打回，直接转人（`repeat.failure`）。失败指纹：测试 = 第一个失败步骤名 + 失败说明前 80 字；审核 = 所有 `must` 项。

## 人、提醒、升级、夜间、无人值守

每仓库在「接力设置」里加三块（后台 `PATCH /admin/v1/settings/relay`）：

```json
{ "people": { "merge": { "owner": "a", "backup": "b" }, "test": { "owner": "a" }, "release": { "owner": "a" }, "lead": "c" },
  "reminders": { "firstAfterMin": 30, "repeatEveryMin": 60, "maxPerLevel": 3, "escalateAfterMin": 120 },
  "unattended": { "autoRelease": true } }
```

没写 `people` 的仓库，所有角色都是原来的负责人（行为和 0.6.6 一样）。升级顺序：主人 → 备份人 → 仓库负责人；到负责人还没人理就标「卡住」，每天早上汇总。主人开了「无人值守」（`presence` 动作，或 `PATCH /admin/v1/settings/relay-global`）就不等他，事件直接发给备份人。

**全局负责人** `relay.global.lead`（`PATCH /admin/v1/settings/relay-global` 的 `lead`，`null` = 恢复默认；不设 = 配置里的 `defaultPerson`）：`service.offline` / `service.recovered` 的收件人，以及没配 `people` 的仓库的最后一级。仓库配了 `people` 就以 `people` 为准。

夜间（默认 22:00 → 08:00 Asia/Shanghai，`PATCH /admin/v1/settings/relay-global` 的 `quiet`）不进事件流的是非紧急事件，早上发一条 `digest.morning`；紧急的照发：`rounds.exceeded`、`repeat.failure`、升到仓库负责人的 `escalation`、基础设施类部署失败、`service.offline`、没有 bot 可派 / 超预算。

**无人值守自动放行合并关卡**（只在测试分支）：主人开了无人值守且全部满足才放行——审核是另一个 bot / 服务给的 `pass`（不是 MR 作者、不是主人）、没有合并冲突、审核和测试轮数没到上限、没有「同一失败两次」、没有申诉、目标不是正式分支。放行后发 `gate.auto_released` 事后通知；有任何一条不满足就按上面的规则找备份人（`detail.conditionsFailed` 写明哪条没过）。

## 审核闸门发现待审工作项

`GET /v1/service/review-pending`（令牌的 `types` 里要有 `review`）→ `{ items: [{ workItem, project, repo, mrRef, sourceSha, handoffId, opinionRef }] }`：当前提交上有审核交接、还没有 `review` 结论的工作项（最多 100 条，不含正文）。`opinionRef` 是最新 `doc`（审核员意见）的引用，可能是 `null`。审核闸门用它发现工作项，仍按自己的规则核对后才写 `review`；旧母舰 404 时回退到手写清单。

## 服务心跳

`POST /v1/service/heartbeat`：`{ instance, role, version, state: ok|degraded|draining, startedAt, repos?, note?, stats? }`，建议每 30 秒；返回 `{ nextInSec: 30, staleAfterSec: 90 }`。母舰只存每个（服务, 实例）最新一条（内存里；重启后下一次心跳补上）。**重启后还没收到心跳的实例不会被当成离线**，只有收到过心跳、之后又断了的才算。后台「服务」页（`GET /admin/v1/services/health`）一行一个实例，离线的红色排最前；离线超过 5 分钟发紧急的 `service.offline`。心跳里不能带令牌或凭据。

## 测试截图

`POST /v1/service/attachments?workItem=<编号>&name=<文件名>`，请求体是图片原始字节，`content-type` 只认 `image/png`、`image/jpeg`、`image/webp`（不收 SVG；按文件头核对真实类型）。令牌要有 `report` 能力或能写 `test` 产物。单个 ≤ 2 MiB，每个工作项 ≤ 40 个 / 40 MiB，总量默认 2 GiB。返回 `{ id: "att_…" }`；同一工作项里相同图片得到同一个 id。把 `att:<id>` 写进测试产物的 `steps[].screenshot`（字符串）或 `links[]`（字符串或 `{ url }` 对象，两种都认），母舰会校验它存在且属于这个工作项。读取：`GET /v1/service/attachments/:id`（上报方、上传方、`bridge`、当前持有该工作项交接的服务），管理员 `GET /admin/v1/attachments/:id`（后台工作项详情里点「查看」：用带管理员令牌的请求取回图片，内嵌显示，令牌不进地址）；母舰自己不主动外发截图，钉钉桥只把图私聊给对应事件的 `recipients`；响应带 `nosniff` 和 `content-security-policy: sandbox`。文件放在数据目录的 `attachments/`（0600，不进数据库），保存 90 天。

## 看板

九列：接单 → 需求 → 设计 → 开发 → 审核 → 合并部署 → 测试 → 完成 → 已上线。卡片有来源标签、外部编号 / 链接、仓库；筛选来源 / 仓库 / 类型 / 「等我处理」；「完成」「已上线」默认收起，结束超过 7 天的默认不返回（`?finished=1` 才有，`?finished=0` 全不要）；详情时间线里有上报的节点，完成列的卡片详情里有「标已上线」按钮。查询：`GET /admin/v1/work-items?source=&repo=&kind=&waiting=<人>&finished=`。
