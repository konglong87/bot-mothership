# 接力链路本机演练报告（R3）——正式修复（方案 9.7）之后的结果

日期：2026-12-08（第一次演练 2026-12-07）　范围：只在本机，**不碰线上主机、线上母舰、Codeup**；全脚本，不用真模型。

**这份报告是正式修复之后的结果。** 第一次演练（集成 b7747c4，带三个临时补丁）的发现和修复情况见第 3 节。

**English in one paragraph.** After the three owners' official fixes (plan 9.7) were merged and the three temporary patches reverted, scenarios A–I were run twice on a fresh throw-away local mothership (127.0.0.1 only, temp data directory, global `autoRoute.onConfirm` **off**, work items opened with a plan that carries `repo`). Both passes are 9/9. A new probe confirms that a service reporting `failed` or `blocked` with only a reason hands the work item to a person at once. Two more small drill-side defects were found and patched (the drill's plan did not send `repo`; the end-of-run restore of the relay settings was silently refused by the mothership). One gap remains for the mothership owner: the very first dev handoff opened by a plan is not supervised as a relay step.

## 1. 环境和结果

| 部分 | 怎么跑的 |
|---|---|
| 母舰 | 合并后的 `packages/bot-mothership`（R1 的接力引擎 + 9.7 修复），`serve --host 127.0.0.1`，数据在临时目录，`relay.repos.toy-app = { enabled: true, testBranch: dev-test, env: test, gates: { merge: human, deploy: auto }, rounds: { review: 3, test: 3 } }`，**`autoRoute` 全关**（工作项靠带 `repo` 的 plan 开）|
| 令牌 | 管理员 1 个；服务令牌：`drill-dev`（`--types plan,mr --roles dev`）、`drill-review`（`--types review --roles review`）、`relay-merge`、`relay-deploy`、`relay-test`（`--types X --roles X`）；配置里 `services: { dev: [drill-dev], review: [drill-review] }` |
| 动作 bot | 合并 ×1、部署 ×2（第二个用来证明环境锁）、测试 ×1（真 Chromium，无头），都是 `relay-bot run` 进程；开发 bot 和审核员在 `run-scenarios` 进程里 |
| 目标项目 | 玩具项目（两个故意埋的 Bug）、本机裸仓库当「Codeup」（`main` / `dev-test`）、假流水线把合并后的那个提交（`RELAY_VERSION`）部署到本机端口当测试环境 |
| 搭建脚本 | `local-mothership-up.sh` / `local-mothership-down.sh`（一条命令起 / 停整套） |

集成分支上的测试和类型检查（撤掉三个临时补丁、合入三个正式修复之后）：

| 包 | 测试 | tsc |
|---|---|---|
| `packages/bot-mothership` | 74 个文件 / 1253 个测试通过 | 通过 |
| `packages/relay-bots` | 98 个测试通过 | 通过 |
| `examples/relay-drill` | 46 个测试通过（含我之后改的演练代码）| 通过 |

**场景 A～I：9/9 通过，连跑两遍**（全新母舰上，每遍约 2 分钟，没有 ⚠ 提醒；两遍的完整时间线：[evidence/relay-drill-report.md](evidence/relay-drill-report.md)、[evidence/relay-drill-report-run2.md](evidence/relay-drill-report-run2.md)）。在这之前的两遍（演练代码尚未修好「跑完恢复设置」时）也是 9/9。

| # | 场景 | 结果 | 关键证据（时间线里能看到） |
|---|---|---|---|
| A | 顺向一次通过 | ✅ | 开发→审核→**停在合并关卡**→人确认→合并→部署关卡自动放行（留一条 `auto` 记录）→部署→测试→通过；负责人收件箱有「测试环境已验收」；每一棒各一个交接 |
| B | 审核打回→返工→顺向 | ✅ | 审核 `changes` → 退回开发（交接带 `mr` + 审核结论）→ 新提交 → 旧审核 `superseded` → 旧提交从没开过关卡 → 新审核 → 顺向走完 |
| C | 测试打回→返工→顺向 | ✅ | 测试 `fail`，带 3 个步骤和一张页面截图 → 退回开发 → 新提交后**旧审核 / 合并 / 部署 / 测试全部 `superseded`** → 重新审核、新关卡、新合并 / 部署 / 测试 → 结束；修复在测试环境生效 |
| D | 连续不过→转人（先 3 轮，再改成 2 轮） | ✅ | 第 3（或第 2）次测试失败时母舰写「已不通过 N 轮（上限 N 轮），停止自动循环，转人工」，开发只返工 N−1 次；每轮的失败步骤都留在产物里 |
| E | 返工期间有人拿旧结论合并 | ✅ | 开发又推了新提交 → 旧关卡 `superseded`；对旧关卡点确认 → **409 被拒**；旧提交从没被合并；新提交走完全程 |
| F | 两个工作项同时到部署 | ✅ | 流水线日志无重叠；第二个部署停在队列里，**第一个工作项测试结束的同一时刻**母舰写「环境 test 空闲，轮到它部署」（环境锁持有到测试结束，9.6 第 8 条）|
| G | 合并冲突 | ✅ | 合并 `conflict` → 退回开发 → 开发把测试分支并进自己的分支再推 → 顺向走完 |
| H | 关卡改配置 | ✅ | 合并 `auto`、部署 `human`：没有合并关卡、合并自己发生，停在部署关卡；人确认后继续。第二个工作项：人**驳回**部署关卡（必须带理由）→ 转人，不部署，不自动退回开发 |
| I | 某一棒无人应答 | ✅ | 审核员离线，母舰在上限时间后把交接取消并转人（现在每 5 秒扫一次，9～15 秒内转人；之前 10～34 秒），没有卡死 |

### 补测：服务交 `failed` / `blocked` 不带 artifactRefs（9.7 ④，`evidence/failed-without-refs.mjs`，输出 `evidence/failed-without-refs-output.txt`）

| 检查 | 结果 |
|---|---|
| P1 审核服务认领后报 `failed`，请求里**完全没有** `artifactRefs` 字段 → 接受（200），交接变 `failed`（不是卡在 `in_progress`） | ✅ |
| P1 **立刻**转人：第一次查询（约 1 毫秒后）就有派给负责人的交接，理由「service:drill-review 没能完成「审核」：…」，不等 30 分钟的超时 | ✅ |
| P2 同样用 `blocked`、`artifactRefs: []` → 接受，并立刻转人；看板上这个工作项显示「转人处理（审核）」 | ✅ |
| P3（只观察）第一个开发交接（计划确认后开的，还没有 mr）报 `blocked` → **没有**转人，看板卡片显示「卡住」，也没人被通知（见「建议 1」） | ⚠ 观察 |

### 补充检查（`evidence/extra-checks.mjs`，7/7 通过，输出 `evidence/extra-checks-output.txt`）

- 整个演练里 28 个「部署 + 测试」窗口，**同一环境两两没有重叠**（只用母舰里交接的时间算的，不靠流水线日志）；
- 服务令牌点关卡确认 → 401（只有人 / 管理员令牌能点）；驳回不带理由 → 400；被拒的调用什么都没改；
- 把仓库设置的环境改成 `prod` → 400，设置没变（正式环境进不了链）；
- 所有交接的角色只有 dev / review / merge / deploy / test 和人，没有发布 / 验收之类的环节。

### 截图（`evidence/screenshots/`）

- `board-after-formal-fix.jpg`：看板（修复后；演练留下了很多工作项，能看到「转人处理（审核）」的卡片，和 P3 那种「卡住」的开发卡片）；`board-first-run.jpg`：第一次演练后的看板，7 列（需求 / 设计 / 开发 / 审核 / 合并部署 / 测试 / 完成）、「转人处理（测试）」「合并关卡待确认」「测试环境已验收」「返工 · 第 N 轮」；
- `gates-page-first-run.jpg`：「待处理关卡」页，一个待确认的合并关卡，下面是处理过的（被驳回的部署关卡 + 理由、自动放行的关卡）；
- `relay-settings.jpg`：「接力设置」页（修复后）：说明里写了「超时扫描每 5 秒一次，精度约 5 秒」；**交接超时留空**，说明演练跑完把设置恢复了；
- `shared-space-machine-artifacts.jpg`：共享空间里机器产物显示「机器产物」标签，不再是「draft」；
- `scenario-C-test-failure.png`：测试 bot 在场景 C 失败的步骤上截的页面（点了保存、提示 Saved，列表却是空的——就是埋的 TOY-2 Bug）；对应的测试产物在 `evidence/scenario-C-test-fail-artifact.json`。

## 2. 这一轮新发现的问题

### 必须改（小，演练套件，我已打补丁）

1. **演练的 plan 没带 `repo`**（R2b 的修复漏了 9.7 ⑥ 的另一半，补丁 `5ca5339`）。R1 现在允许 requirement / design / plan 带 `repo`、仓库开了接力就按接力路由，但演练开工作项时只把 `repo` 写在 plan 的内容里，没有放在请求的 `repo` 字段，关掉 `autoRoute.onConfirm` 之后确认 plan 不会开发开交接。补丁：`ServiceClient.putArtifact` 支持 `repo`，`openWorkItem` 带上；本机搭建脚本不再开 `autoRoute.onConfirm`。
2. **演练「跑完恢复接力设置」其实从没生效**（R2b，补丁 `3d9dee2`）。恢复时把读到的设置原样 PUT 回去，但读回来的对象多了 `repo`、`source` 两个字段，母舰把它们当不认识的设置项拒绝（400「不认识的设置项：repo」），演练只在进度输出里打了一行警告，没有失败；另外 PUT 是「给了哪项改哪项」，原来没有 `routedTimeoutSec` 时只靠「不写」清不掉场景 I 留下的 8 秒，要写 `null`。补丁：只发设置本身、`routedTimeoutSec` 缺省时发 `null`。验证：先清掉旧的 8 秒，再跑，跑完设置页的交接超时是空的（`relay-settings.jpg`）。

### 建议

1. **第一个开发交接不在接力监管里**（R1）。计划确认后开出的第一个开发交接还没有 mr / 提交，没有「接力环节」信息，`relayHandoffStopped`（`failed` / `blocked` 转人）和超时扫描都只处理有环节信息的交接，所以这个交接被开发服务标成 `blocked` / `failed`、或者没人领取，都不会转人，只在看板上显示「卡住」。真实使用里工作项通常从自动修复直接交的 `mr` 开始，没有这一段；演练（以及以后从 plan / 设计开始走接力的工作项）会碰到。建议：把这个交接也标成「开发」环节（没有 sha 就先不按提交作废），让它也能转人、超时。
2. 配置里 `relay.timeoutMinutes` 默认 30 分钟，对应的设置页「交接超时（秒）」留空 = 全局超时；页面说明里已经写清了（上面截图），不需要再改。

## 3. 第一次演练的发现：修复情况（全部已验证）

| 第一次的发现 | 负责方 | 修复 | 这一轮验证 |
|---|---|---|---|
| 必须改 1：deploy / test 产物没带 `ref` | R2a | `0f682f8`（merge、deploy、test 都带）| 临时补丁已撤；A～I 全过 ✅ |
| 必须改 2：服务交不了产物时没法标 `failed`（`NO_REFS`）| R1 | `e5435a9`：`failed` / `blocked` 只要理由 | 补测 P1 / P2 ✅（立刻转人）|
| 必须改 3：演练把自动放行的关卡当人的关卡 | R2b | `7635534` | 临时补丁已撤；场景 A、H 过 ✅ |
| 必须改 4：返工交接里引用的顺序 | R2b | `7635534`（按类型找）| 临时补丁已撤；B、C、G 过 ✅ |
| 建议：演练收尾没恢复设置 | R2b | `7635534`，但实际没生效 → 本轮补丁 `3d9dee2` | ✅（见上面「必须改 2」）|
| 建议：plan 开工作项依赖全局 `autoRoute.onConfirm` | R1 | `e5435a9`：plan / requirement / design 可带 `repo` | `autoRoute` 全关、plan 带 `repo`，A～I 全过 ✅（演练端的另一半见「必须改 1」）|
| 建议：超时扫描每 30 秒 | R1 | `e5435a9`：并入 5 秒维护循环，设置页写清精度 | 场景 I 9～15 秒转人 ✅ |
| 建议：机器产物显示 `draft` | R1 | `e5435a9`：显示「机器产物」| `shared-space-machine-artifacts.jpg` ✅ |
| 建议：本机 Playwright 的 Chromium 修订版对不上 | R2a | README 写了 `browser.executablePath` | 这一轮仍用 `CHROME_PATH` 指到已装的 Chrome for Testing ✅ |

## 4. 这次没有覆盖的

- 真模型：全程脚本；审核员只按剧本给结论，不看代码。
- 开发 bot 是「服务」。聊天 bot（MCP）当开发方、审核员是 hosted bot 的路径没跑（现有测试覆盖）。
- 合并冲突**第二次**再冲突转人（R1 的规则）没覆盖。
- 动作 bot 进程中途崩溃、母舰重启后的恢复没覆盖。
- 线上：没碰。线上演练要等 Codeup 测试仓库和 Codeup 适配器就绪（方案 7.3）。

## 5. 怎么复现

```bash
cd examples/relay-drill && pnpm install
(cd ../relay-bots && pnpm install) && (cd ../bot-mothership && pnpm install)
export CHROME_PATH="<本机 Chrome / Chromium 可执行文件，Playwright 的 Chromium 没装时才要>"
./local-mothership-up.sh --dir /tmp/relay-local-run          # 起母舰 + 令牌 + 合并 / 部署 / 测试 bot
D=/tmp/relay-local-run
export RELAY_DRILL_ADMIN_TOKEN=$(cat $D/tokens/admin.token) RELAY_DRILL_DEV_TOKEN=$(cat $D/tokens/dev.token) RELAY_DRILL_REVIEW_TOKEN=$(cat $D/tokens/review.token)
node evidence/failed-without-refs.mjs --mothership http://127.0.0.1:18701 --root $D/drill   # 补测（此时不要开着开发 bot / 审核员）
./run-scenarios --mothership http://127.0.0.1:18701 --root $D/drill --report report.md      # A～I
node evidence/extra-checks.mjs --mothership http://127.0.0.1:18701                          # 补充检查（要有待确认的关卡：先用 evidence/open-work-item.mjs 开一个，配合 `node src/cli.ts dev-bot|reviewer`）
./local-mothership-down.sh --dir $D
```
