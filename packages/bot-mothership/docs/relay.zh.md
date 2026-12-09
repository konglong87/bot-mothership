# bot 接力：开发 → 审核 → 合并 → 部署测试 → 端到端测试

> 0.7.0 在这条链路上加了「需要人」的事件流、钉钉桥回写、提醒升级、无人值守自动放行、打回证据和重复失败规则，见 [`delivery.zh.md`](delivery.zh.md)。

> 母舰 0.6 起。**默认关**：没有启用接力的仓库，mr / review 完全按原来的规则走（`autoRoute`、`handoff_create` 都不变）。

## 一句话

bot 之间不直接喊话，**交产物**；母舰按规则表**派下一棒**，需要人拍板的地方停在**关卡**，失败按轮数退回开发，超了交给人。

```
开发交 mr ─► 审核（review）──通过──►【关卡 merge】──► 合并（merge）──merged──►【关卡 deploy】──► 部署（deploy）──ok──► 测试（test）──pass──► 通知负责人「测试环境已验收」，结束
   ▲            │ changes              （默认：要人确认）                │ conflict                （默认：自动）         │ failed(build)                        │ fail / human
   └────────────┴──────── 退回开发 ◄───────────────────────────────────┴──────────────────────────────────────────────┴──────────────────────────────────────┘
```

- **生产环境永远不在链里**：规则表里没有任何一条能把工作项送进正式环境；仓库设置里环境名填 `prod / production / live / release / online` 会被拒绝。测试通过后只通知负责人，上线由人按现有流程做。
- **每个产物都带 `workItem`、`repo`、`sha`**：`ref = { repo, mrId, sourceSha }`（`mr`、`deploy`、`test` 必须带；`review`、`merge` 尽量带）。`repo` 写 Codeup 路径（如 `group/example-app`），演练里写裸仓库名；工作项属于哪个仓库取它**第一份带 `repo` 的产物**（通常是 `mr`）。

## 谁交什么

| 产物 | 谁交 | 内容 |
|---|---|---|
| `mr` | 开发方（bot / 人 / 服务如自动修复） | 内容随意（MR 链接等）；`ref = { repo, mrId, sourceSha }` 必填 |
| `review` | 审核 bot | `{ mr, sourceSha, verdict: pass\|changes\|human, findings[], summary }` |
| `merge` | 合并服务 | `{ outcome: merged\|conflict\|blocked\|rejected, reason, mr, by, targetBranch?, sourceSha?, mergedSha?, reviewRef?, code? }`（**沿用 `outcome` 字段，不用 `verdict`**） |
| `deploy` | 部署服务 | `{ verdict: ok\|failed, env, version(=mergedSha), workItems[]?, pipelineUrl?, logUrl?, failureKind?: build\|infra\|unknown, reason? }` |
| `test` | 测试服务 | `{ verdict: pass\|fail\|human, env, version, sha?, summary, verified[], unverified[], steps[{name, ok, detail?, screenshot?}], links[], suspectUnrelated? }` |

`review` / `merge` / `deploy` / `test` 都**必须内联 JSON**（母舰要机器校验）。`merge`、`deploy`、`test` 通过 bot 的 MCP 工具写不进去（工具里没有这些类型），只能由服务身份用 REST 写。

## 规则表

| 来源 | 去向 |
|---|---|
| `mr` | → 审核（审核角色里挑 hosted bot，规则同原来的派单；没有可派的转人） |
| `review` pass | → **关卡 merge**（默认 `human`，可设 `auto`）→ 合并 |
| `review` changes | → 退回开发（`rounds.review`，默认 = `maxReviewRounds`；超了转人） |
| `review` human | → 转人 |
| `merge` merged | → **关卡 deploy**（默认 `auto`，可设 `human`）→ 部署 |
| `merge` conflict | → 退回开发 **1 次**，再冲突转人；`blocked` / `rejected` → 转人 |
| `deploy` ok | → 测试 |
| `deploy` failed | `failureKind=build` → 退回开发 1 次（再失败转人）；其余 → 转人 |
| `test` pass | → 通知负责人「测试环境已验收」，**结束** |
| `test` fail / human | → 退回开发（`rounds.test`，默认 3；超了转人，负责人收到每一轮的原因） |

- **轮数**按「工作项 + 循环类型」数（数产物），后台「接力设置」可改；口径是**第 N 次失败转人**：`rounds.test = 3` → 开发返工 2 次，第 3 次测试失败转人（和审核循环一致）。
- **退回开发**：原开发方是服务（如自动修复）→ 派给它本人（`assignee = service:<名字>`，role `dev`，走服务通道）；是 bot → 派回同一个 bot（不可用再按规则挑）；是人 → 挑一个开发 bot。交接带上 mr 和触发它的结论的引用（测试结论里有步骤和截图）。
- **转人**：开一个派给负责人的交接（`relay.humanFor` 写原因），并给负责人发通知。

### 按 SHA 作废

每份结论、每个关卡、每个交接都绑定一个开发提交。同一工作项来了**新的 `mr`（新 sha）**：

- 针对旧 sha 的 `review / merge / deploy / test` 标成 `superseded`（`supersededByRef` 记是哪份 mr 取代了它们）；
- 针对旧 sha 的 pending 关卡变成 `superseded`，不能再确认；
- 针对旧 sha 的进行中 / 排队的交接取消；
- 之后再来针对旧 sha 的 `review / merge / deploy / test` **直接拒绝**（`STALE_SHA`，REST 409）；`merge` 成功的记录还必须有「已确认（或自动放行）的 merge 关卡」和「针对当前提交、没被作废的审核通过结论」（`reviewRef` 带了就按它校验），否则拒绝（`NO_GATE` / `STALE_SHA`）。

### 环境锁

同一个 `env` 同一时间只服务一个工作项的**部署 + 测试**：锁从部署开始一直持有到这个工作项的测试交接结束（通过 / 不通过 / 要人看 / 转人 / 被新提交作废），测试途中别的工作项的部署一直排队。第二个工作项到部署时，部署交接停在 `new`（`relay.queued = true`，服务看不到），前一个工作项**测试结束（通过、不通过、转人、被作废、部署失败）**后自动放行下一个；排队期间提交又更新了，排队的部署取消。

### 超时

`relay.timeoutMinutes`（默认 30，配置文件里设；仓库设置里的 `routedTimeoutSec` 单独设了秒数就用它）没人领取 / 没做完的接力交接：bot 改派给同角色的别的 bot，没有就转人；服务直接转人（并放掉环境锁）。超时扫描并在母舰每 5 秒一次的后台维护循环里，所以超时秒数的**精度约 5 秒**（`routedTimeoutSec` 填 1 秒也要等下一次扫描）。服务自己把交接标成 `failed` / `blocked`，也是转人。

## 关卡

编号 `GT-<工作项>-<序号>`，存在工作项目录的 `gates/` 下。状态 `pending → confirmed | rejected | superseded`。设成 `auto` 的关卡也留一条记录（`state=confirmed, auto=true, decidedBy=auto`）。

- `GET /admin/v1/gates?workItem=&state=`：关卡列表，每项 `{ id, workItem, kind: merge|deploy, state: pending|confirmed|superseded|rejected, sha, … }`；
- `GET /admin/v1/work-items/:id` 的响应里带 `gate`（当前待确认的关卡，没有 = null）和 `gates`（全部）；
- `POST /admin/v1/gates/:id/approve`（别名 `confirm`）`{ reason? }`：确认，母舰接着派下一棒；
- `POST /admin/v1/gates/:id/reject` `{ reason }`：驳回，**必须写理由**，驳回后转人，**不自动退回开发**；
- **只有人（管理员令牌）能确认**，bot 和服务不行；针对旧提交的关卡确认 → 409 `stale_sha`；不是 pending → 409 `gate_not_pending`。

后台「待处理关卡」页和看板卡片上的「确认关卡…」按钮用的就是这几个接口。

## 服务参与方（合并 / 部署 / 测试 bot、自动修复）

用**服务令牌**（`mss_…`）走 REST，不用 MCP，不受「手动接单」和每天唤醒预算影响。

```bash
bot-mothership service token create --name merge-bot  --types merge  --roles merge  --token-file merge.token
bot-mothership service token create --name deploy-bot --types deploy --roles deploy --token-file deploy.token
bot-mothership service token create --name test-bot   --types test   --roles test   --token-file test.token
```

- `--types`：能写哪些产物类型；`--roles`：能领哪类交接（`merge / deploy / test / dev / review`，不给 = 等于 `--types`）。
- 交接状态机：服务承办的交接交了本棒产物后允许 `in_progress → done | failed`，**必须带 `artifactRefs`**，不走 needs_review / in_review；bot 和人承办的照旧。
- 服务交接失败：`done` 必须带 `artifactRefs`；`failed` / `blocked` 只要理由，refs 可选（交不出产物时不会卡到超时），引擎收到后转人。
- 配置里 `services.<角色>`（如 `"services": { "dev": ["auto-fix"] }`）列出可派的服务参与方：角色里没有能派的 bot 时先派给它们，再转人。
- 交接的承办人类型新增 `service`：还没人领取时 `id = role:<环节>`（任何有这个角色的服务都能领），领取后记成服务名；退回给自动修复这类服务的返工直接派给它本人。

| 接口 | 说明 |
|---|---|
| `GET /v1/service/handoffs?role=merge&state=routed` | 领待办（只看得到「派给它有的角色」和「派给它本人」的；每条带 `relay: { step, repo, sha, mr, env, testBranch }`，`artifactRefs` 是要读的产物） |
| `GET /v1/service/handoffs/:id` | 读一个（看不到的当作不存在，404） |
| `POST /v1/service/handoffs/:id/claim` | 领取（`routed → in_progress`） |
| `POST /v1/service/handoffs/:id/transition` `{ to, reason, artifactRefs? }` | 汇报：`done` / `failed` / `blocked`。交产物时引擎已经给这一棒结案，之后再报 `done` 是幂等的（200）；`failed` / `blocked` → 引擎转人，响应里有 `route` |
| `POST /v1/service/artifacts` | 交产物（已有）。接力仓库的响应里多 `route`（引擎怎么处理的：开了哪一棒、停在哪个关卡、转人…） |
| `GET /v1/service/artifacts?workItem=&type=&version=` | 读产物（已有） |

没有 SSE 门铃，服务**每 15 秒轮询**一次 `GET /v1/service/handoffs`。

## 配置

配置文件（协作层的 JSON，和 `autoRoute` 同一层）：

```json
{
  "relay": {
    "timeoutMinutes": 30,
    "repos": {
      "group/example-app": {
        "enabled": true,
        "testBranch": "dev-test",
        "env": "test",
        "gates": { "merge": "human", "deploy": "auto" },
        "rounds": { "review": 3, "test": 3 },
        "routedTimeoutSec": 1800
      }
    }
  }
}
```

`enabled` 默认 `false`。`rounds.review` 不填 = 用 `maxReviewRounds`（老配置不用改）。后台「接力设置」页改的存在数据库里（`system_settings`，键 `relay.repos`），马上生效、写审计 `admin.relay.update`，**整份覆盖**配置文件里同名仓库；`POST /admin/v1/settings/relay/reset` 恢复默认。接口：`GET/PATCH /admin/v1/settings/relay`、`POST /admin/v1/settings/relay/reset`，以及按仓库读写 `GET/PUT /admin/v1/relay/repos/<仓库>`（仓库名里的斜杠可以直接写，也可以编码成 `%2F`；body 是 `{ enabled, testBranch, env, gates, rounds, routedTimeoutSec? }`，给了哪项改哪项）（见 `admin-ui/API.md`）。

## 负责人通知

结束通知、关卡待确认、转人，都发给工作项**负责人**：配置的 `owners[<工作项>]` → 确认过这个工作项需求的人 → `defaultPerson`。先进后台「收件箱」（`kind = notify`），聊天工具等通道以后接。命令行（`artifact put`）写的产物也会路由，但命令行进程没有收件箱，通知只写审计 `relay.notify`。

## 看板

7 列：**需求 / 设计 / 开发 / 审核 / 合并部署 / 测试 / 完成**。合并和部署一列，卡片上的 `relay.label` 标出具体哪一步（合并关卡待确认、合并中、部署关卡待确认、部署中、部署 · 排队等环境、测试中、转人处理、测试环境已验收）。接力仓库的工作项**测试通过才算「完成」**；没启用接力的仓库，合并成功仍然直接算完成。

## 实况图（0.6.1）

后台有一页**「接力实况」**（侧栏「协作」组，在「接力设置」前面），工作项详情（看板上点卡片、实况页点一行）顶部也有同一张大图：

- **点和线**：开发 → 审核 → 合并关卡 → 合并 → 部署关卡 → 部署 → 测试 → 完成，圆点是环节、菱形是关卡；灰 = 没到、蓝色呼吸 = 进行中、绿 = 通过、红 = 失败、黄 = 等人（关卡待确认、转人）、紫 = 排队等环境锁。走过的线是绿色实线，停着 / 正在流向的一段是流动的虚线，还没到的是灰色虚线。点下面写用时，鼠标放上去看谁、开始 / 结束时间和文件。
- **打回**：红色弧线从失败的环节回到「开发」，写「第 N / M 轮 · 原因」（N = 这个循环的第几次失败，M = 仓库设置里的上限，和通知里的「第 N/M 轮」同一个数法）；到上限转人时开发点变黄、写「转人」，弧线变黄。关卡被驳回转人：关卡点红，开发点黄。
- **新提交取代旧的**：同一个 MR 推了新提交，旧的一次整条变灰（详情里折叠在「更早的 N 次尝试」），新的一次接着画；打回的弧线一直留在图上，一眼看出打回了几轮。
- **页面**：「接力实况」每个接力工作项一行，最上面一条是每个测试环境被谁占着、谁在排队、几个关卡等你确认、几个转人、今天打回几次；在跑的在前，验收的留 24 小时；点一行打开详情。这两处**每 3 秒刷新，只在页面开着且看得见时**（其他页面仍是 12 秒）；系统设了「减弱动态效果」就不动。
- **接口**：`GET /admin/v1/relay/live`、`GET /admin/v1/work-items/:id` 的 `relayGraph`（含全部轮次），`?only=graph` 只取图。都是**现算的只读视图**：只读文件清单、交接、关卡和环境锁，不存新数据、不写审计、不读也不返回文件正文；只有管理员令牌能看。形状见 `admin-ui/API.md`「接力实况图」。
- 本机演练（`examples/relay-drill`）跑起来时打开「接力实况」，能看到图跟着每一棒动。

## 审计

`relay.route`（每次路由的结果）、`relay.gate.open / approve / reject / superseded`、`relay.invalidate`、`relay.stale.denied`、`relay.rework`、`relay.human`、`relay.done`、`relay.env.queued / promote`、`relay.timeout`、`relay.notify`、`relay.failed`（引擎出错，产物已经写好，不影响写入）。
