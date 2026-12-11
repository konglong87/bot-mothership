# 仓库交付卡（0.9.1）

每个仓库一张卡，写清楚「往哪里合、怎么部署、去哪里测」。主机上的合并 / 部署 / 测试服务（relay-bots）从母舰读卡，热更新，不用登录主机改配置文件。设计和取舍见 [docs/plans/delivery-card.md](../../../docs/plans/delivery-card.md)。

**自然语言永远不直接生效**：bot 只能交草稿；草稿先由主机上的服务做只读校验，再由负责人在后台确认。每次改动都写审计，可以一键回到上一版。令牌只在主机文件里，不进卡，也不进对话。

## 流程

```
草稿（后台表单 / 导入 / 交付助手 bot）
  → 静态检查（不过就整份拒收，不入库）
  → checking：relay-merge / relay-deploy / relay-test 各自只读校验，交回结果（默认 3 分钟没交齐，缺的记「未核对」）
  → ready（没有挡路项）或 failed
  → 负责人确认 → active（上一版变 retired）
```

- **负责人**：**当前生效版本**上的 `owner` → 接力设置里这个仓库的 `people.lead` → 都没有就由管理员确认。草稿里写的 `owner` 要等这一版生效后才算数，所以起草的人不能把自己写成负责人来绕过代确认；改 `owner` 算高风险改动。负责人以外的管理员确认算**代确认**，理由至少 5 个字，审计里记 `onBehalfOf`。
- **新流水线**：relay-deploy 报告卡上的流水线不在主机 `deploy.json` 已知的流水线里（D8），确认时要把流水线编号再输入一遍（`ackPipelineId`）。同一条流水线的后续版本沿用这次确认。主机的部署服务也会再核对一遍，没有这一步就不用这张卡。
- **回滚**：把上一个生效过的版本复制成新版本，直接生效（不等校验），之后照样补一遍校验。补校验没过只标红，并发一条紧急通知，不会再自动回滚。
- **并发**：一个仓库同一时刻最多一份没走完的草稿，新草稿让旧草稿作废（superseded）。草稿记着它是在哪个生效版本（baseRev）上改的，确认时生效版本已经变了就返回 409。数据库里的唯一索引保证同一时刻只有一个生效版本。
- **接力引擎**：有生效卡的仓库，测试分支和测试环境以卡为准，「接力设置」页上这两项只读。

## 静态检查（母舰）

| 编号 | 查什么 |
|---|---|
| S1 | 格式；不能有卡以外的字段（令牌、组织 ID、接入点、命令行都写不进去）；值不能像令牌 |
| S2 | 测试分支不能是正式分支（main、master、release、hotfix/**……，和 relay-bots 用同一份清单） |
| S3 | 环境名不能像正式环境 |
| S4 | 网址只能是 http(s)，不带用户名密码，不指向云服务器元数据地址、链路本地地址或 IPv4 映射的 IPv6 地址（relay-bots 请求前还会按 DNS 解析的结果再查一遍） |
| S6 | 别的仓库的生效卡用了同一个环境，但部署方式或地址不同（提醒） |
| S7 | 改了测试分支、环境、部署方式、流水线、代码源、仓库 ID、负责人：确认页上标「高风险改动」（提醒） |

在线校验（M1–M3、D1–D8、T1–T2）由主机上的 relay-bots 做，见 relay-bots 的 README「仓库交付卡」一节。

## 后台

「协作 → 仓库交付设置」：列表、逐字段对比、校验结果、确认 / 驳回 / 重新校验、历史和回滚、新建或修改的表单、从 JSON 导入（`relay-bot card export` 的输出）。接口见 [admin-ui/API.md](../admin-ui/API.md)「仓库交付卡」。

## 服务接口

令牌的 roles 里有 merge / deploy / test 任何一个就能用，不用发新令牌。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/service/delivery-cards` | 生效的卡 `{etag, cards: [{repo, rev, content, pipelineAck?}]}`；带 `If-None-Match` 没变化时回 304 |
| GET | `/v1/service/delivery-cards/rev?repo=&rev=` | 某个生效过的版本 |
| GET | `/v1/service/delivery-card-checks?role=` | 本角色的待校验任务 |
| POST | `/v1/service/delivery-card-checks` | `{repo, rev, role, items}`：只收 checking 状态的、只收自己角色的、每个角色一次；改不了卡的内容和状态 |

## 交付助手（MCP，默认关）

配置 `deliveryCards.mcp: true` 打开后，hosted / local bot 会多三个工具：`delivery_card_guide`、`delivery_card_get`、`delivery_card_draft`。母舰也会在 MCP 说明里下发一句提示，所以不用给 bot 装 Skill。external 看不到这三个工具。**任何等级都没有确认、回滚的工具。**

- `delivery_card_draft` 要带 `instructor`（指导 bot 的人）、`humanText`（人说的话原文）、`sources`（每个关键字段对应的人的原话）。
- 原话要能在 `humanText` 里逐字找到，字段的值要逐字出现在原话里。
- 没写核对版本的网址时，要附上人说「不用核对」的原话。
- 缺原话或者对不上，就返回 `ASK_HUMAN` 和要问人的问题，草稿不提交。

在 bot 基座上建「交付助手」时，它的「关于」只要写一句身份说明，做事步骤由 `delivery_card_guide` 下发。bot 的「关于」里写的仓库信息只是方便它记住，改那里不会生效。

## 配置

```json
{ "deliveryCards": { "mcp": false, "checkRoles": ["merge", "deploy", "test"], "checkTimeoutSec": 180 } }
```

`checkRoles` 是要交在线校验结果的服务。只部署了其中几个服务的话，就只写那几个，否则没部署的那个服务一直交不了结果，草稿永远是「未核对」。

## 升级和回退

迁移 21 新建 `delivery_cards` 表（迁移 20 是 0.9.0 的团队记忆适用范围）。卡表是空的时候，行为和 0.9.0 完全一样。**升到 0.9.1 之后不能直接换回 0.9.0 或更早的版本**（数据库版本比旧代码新，旧代码会拒绝启动），要用升级前备份的数据库。

## 防泄漏

卡只存在母舰数据库和主机上，永远不进开源仓库。代码、测试、文档里的例子一律用假数据（`acme/demo-app`、`123456`、`https://test.example.com`、`alice`）。

扫描脚本是仓库根目录的 `scripts/leak-check.mjs`：
- 它用本机的敏感词清单扫描，清单在仓库外的 `~/.config/bot-mothership/deny-words.txt`，和需求门禁的禁用词表也合在一起用。
- 默认扫待推送的提交（包括提交说明），`--tree` 扫当前所有文件，`--history` 扫全部历史。
- 命中时只报位置，不显示是哪个词；清单是空的就失败。

仓库里的公开检查是 `tests/leak-guard.spec.ts`：
- 交付卡相关文件里的流水线编号、仓库 ID 只能是约定的假值，网址只能指向示例域名或本机。
- 有本机清单时，它还会用清单扫整个仓库和本分支的提交。
