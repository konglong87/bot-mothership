# 接力链路演练套件（relay drill）

在本机演练母舰的**接力链路**。bot 之间不直接通知：每个 bot 做完一棒，把产物（*artifact*）交给母舰，母舰按规则表决定下一棒交给谁。被演练的链路：

```
开发 → 审核 →【负责人确认】合并到测试分支 → 部署到测试环境（可设为自动）
     → 端到端测试 → 通过：通知负责人，工作项结束
                  → 不通过：打回开发（轮数可设，默认 3，超了转人）
```

正式环境永远不在链路里。演练证明两种走法：

* **顺向**：一次走完，每一棒自动接上前一棒；
* **打回再顺向**：某一棒不通过 → 带着原因打回开发 → 开发推新提交 → 针对旧提交的所有结论作废（`superseded`）→ 从审核重新顺向走到底。

套件包含除「母舰」和「合并 / 部署 / 测试 bot」（`packages/relay-bots`）之外的所有东西：埋了 Bug 的玩具项目、本机「Codeup」、假流水线、脚本化的开发 bot 和审核员，以及跑场景 A～I 并输出 Markdown 报告的跑批。

## 前提

* Node.js ≥ 22.19（或 ≥ 24）、`git`、`bash`、`curl`。套件本身不需要别的（`pnpm install` 只为跑它自己的测试）。
* 一个跑着接力引擎的**母舰**，并在配置里启用这个仓库（**默认关闭**；每个场景开始前演练也会自己写一遍这些设置）：
  `relay.repos.toy-app = { enabled: true, testBranch: "dev-test", env: "test", gates: { merge: "human", deploy: "auto" }, rounds: { review: 3, test: 3 } }` —— 仓库名写裸仓库名 `toy-app`。
* **令牌**：一个管理员令牌（`msa_…`）和两个服务令牌（`mss_…`）：
  * 管理员：开工作项、扮演负责人点关卡（`POST /admin/v1/gates/:id/confirm|reject`）、读所有数据；
  * dev：`--types plan,mr --roles dev`；
  * review：`--types review --roles review`。
  三个动作 bot 另有各自的服务令牌（`merge`、`deploy`、`test`，名字要和它们的 `serviceName` 一致）。
* **动作 bot** 要连着**同一个演练目录**（配置见 `packages/relay-bots/README.md`）：合并 bot 的仓库填 `toy-app`、测试分支 `dev-test`；部署 bot 执行 `pipeline.sh --root <目录>`，并把合并后的 sha 放在环境变量 `RELAY_VERSION`（退出码见下）；测试 bot 配 `test.envs.test = { baseUrl: "http://127.0.0.1:<环境端口>", versionPath: "/version" }`，规格目录指向仓库检出。
* **测试 bot 用的浏览器**：`ui` 步骤用 Playwright（`playwright-core`）和 Chromium 驱动 —— 先 `npx playwright-core install chromium`，或在它的 `browser.executablePath` 里指向本机的 Chrome / Chromium。没有浏览器，`ui` 步骤跑不了（场景 C、D 就产生不了「测试不通过」）。
* 场景 F 要有意义，请跑**两个以上部署 bot**（只有一个时它自己在串行）。

## 一条命令

```bash
# 1）搭本机环境（一次）。最后一行打印 RELAY_DRILL_ROOT=<目录>；把合并 / 部署 / 测试 bot 指向它。
./setup.sh --env-port 18080

# 2）令牌，然后跑全部场景、看报告
export RELAY_DRILL_ADMIN_TOKEN=msa_…  RELAY_DRILL_DEV_TOKEN=mss_…  RELAY_DRILL_REVIEW_TOKEN=mss_…
./run-scenarios --mothership http://127.0.0.1:8787 --root "$RELAY_DRILL_ROOT"
```

用 `--auto-setup` 代替 `--root` 会新建一个目录、跑完再删（只在动作 bot 启动时才读 `drill.json` 的情况下有用）。清理：`./teardown.sh --root <目录>`。

| 选项 | 含义 |
|---|---|
| `--only A,C` | 只跑这几个场景 |
| `--report 文件` | Markdown 报告写到哪（默认 `./relay-drill-report.md`） |
| `--timeout 秒` | 每次等待的上限（默认 90） |
| `--poll-ms N` | 轮询间隔（默认 400） |
| `--offline-timeout 秒`、`--offline-grace 秒` | 场景 I：已派出的交接最多等多久、再多等多久 |

退出码：`0` 全过、`1` 有失败、`2` 用法不对。令牌只从环境变量读，不会打印，也不会写进报告。
脚本化的开发 bot 和审核员**在 `run-scenarios` 进程里**跑（这样每个场景能给它们换脚本）。想单独跑：`node src/cli.ts dev-bot --mothership … --root …` 或 `reviewer …`（令牌 `RELAY_DRILL_DEV_TOKEN` / `RELAY_DRILL_REVIEW_TOKEN`）。

## 套件里有什么

| 部分 | 是什么 |
|---|---|
| `toy-app/` | 一个很小的库存记录（一个网页 + 一个接口，无依赖），故意埋**两个 Bug**：`TOY-1` —— 接口收下 0～100 以外的数值（审核看代码能看出来）；`TOY-2` —— 点「保存」后列表不刷新（只有端到端测试能发现）。 |
| `toy-app/relay-tests/` | 给测试 bot 的测试规格：`TOY-1.json`、`TOY-2.json`、`_smoke.json`；格式见 [FORMAT.md](toy-app/relay-tests/FORMAT.md)。 |
| `setup.sh` / `teardown.sh` | 在**一个目录**里搭 / 拆本机环境（默认新建临时目录）：一个裸 git 仓库当「Codeup」（分支 `main`、`dev-test`）、各种工作目录、记录路径和端口的 `drill.json` / `env.sh`。不碰目录以外的任何东西；teardown 只删带 `.relay-drill` 标记的目录。 |
| `pipeline.sh` | 假流水线：检出 `dev-test`（或指定 sha）→ 构建 → 在本机端口重启测试环境。**它部署 `RELAY_VERSION` 指定的 sha**（部署 bot 设成合并后的 sha），哪怕测试分支期间又前进了 —— 部署脚本**必须**部署 `RELAY_VERSION`，不能部署分支头；没有它才退回 `--ref`，再退回测试分支头。退出码：`0` 成功 · `10` 编译不过（→ `failureKind: build`）· `20` 环境问题，例如端口被占、取代码失败（→ `infra`）· `30` 其他，例如同时跑了两个（→ `unknown`）。测试环境的 `GET /version` 返回当前部署的 sha。`<目录>/inject/` 下的标记文件：`delay-sec`（流水线变慢）、`infra-fail`（弄坏环境）。`deploy/history.log` 记录每次运行（用来证明部署从不重叠）。 |
| 脚本化**开发 bot** | role `dev`，走服务通道。第一个交接：从 `main` 切 `fix/<工作项>` → 改 → 推送 → 交 `mr`。收到打回（带 review / test / merge / deploy 产物）：读原因，在同一分支再推一个提交（合并冲突时先把测试分支并进来），交新的 `mr`。不用模型：从第 `correctOnRound` 次尝试起才改对，之前只在 Bug 上方加一行注释。 |
| 脚本化**审核员** | role `review`，走服务通道。按脚本给 `pass` / `changes` / `human`，不看代码。 |
| `run-scenarios` | 跑场景 A～I：准备 → 触发（管理员令牌开工作项、扮演负责人点关卡）→ 等待 → 断言（读母舰的工作项卡片、交接、产物、关卡、收件箱，以及本机 git 和测试环境）→ 报告。 |

工作项编号是 `<Bug>.<场景>.<运行标记>`（如 `TOY-1.A.3ifku`），重复跑不会撞；测试 bot 对它们都用 `TOY-1.json`（第一个点之前的部分）。

## 九个场景

| | 场景 | 断言什么 |
|---|---|---|
| A | 顺向一次通过 | 每一棒自动接上；合并前停下等负责人确认；部署自动；测试通过后工作项结束，负责人后台收件箱（`messages[].body`）里有一条「测试环境已验收」；每一棒各一轮；修复已在测试环境生效。 |
| B | 审核打回 | 审核 `changes` → 带着审核结论的开发交接 → 新提交 → 旧审核 `superseded` → 重新审核 → 旧提交从没开过关卡、没被合并 → 顺向走完。 |
| C | 测试打回 | 测试不通过（带步骤，⚠ 截图）→ 带着测试结论的开发交接 → 开发的原因里点名失败的步骤 → 新提交 → **旧的审核、合并、部署、测试全部 `superseded`** → 新审核、新关卡、新合并 / 部署 / 测试 → 结束。 |
| D | 测试连续不过 | 开发一直改不对：`rounds.test` 轮失败（先 3，再把设置改成 2 重跑）后链路自己停下、转人，每轮都留下可读的步骤，不再多开一轮开发。 |
| E | 旧结论 + 新提交 | 合并关卡在等的时候开发又推了新提交 → 旧关卡不再待确认，**对它点确认被拒绝**；旧提交从没被合并；新提交走完全程。 |
| F | 两个工作项同时到部署 | 流水线放慢到 3 秒：流水线日志和部署交接都显示没有重叠（需要 ≥ 2 个部署 bot）。测试环境是共用的，第一个工作项的测试可能看到第二个的版本 —— 测试 bot 要能应付。 |
| G | 合并冲突 | 队友往 `dev-test` 推了冲突的改动 → 合并 `outcome: conflict` 并写明原因、什么都没推 → 带着合并结论的开发交接 → 开发把测试分支并进来再推 → 顺向走完。（再冲突转人没覆盖。） |
| H | 关卡设置 | `merge = auto`、`deploy = human`：没有合并关卡、合并自己发生；链路停在部署关卡等确认。再开第二个工作项：**驳回**部署关卡必须带理由，驳回后转人（不部署、不自动退回开发）。 |
| I | 没人应答 | 审核员不再应答，已派出的交接最多等 `routedTimeoutSec`：母舰在宽限时间内改派或转人 —— 不卡死。 |

## 测试规格格式

每个工作项一个文件，放在仓库根目录：`relay-tests/<工作项>.json`（找不到就取第一个 `.` 之前的部分），另有可选的 `relay-tests/_smoke.json`，每次先跑（它失败 = `fail` 且 `suspectUnrelated`）。规格是一串步骤，每步有必填的 `name` 和 `type`：

* `api` —— `request: { method, path, json? }`，`expect: { status?, bodyContains? }`（不写 `status` = 小于 400 都算）；
* `ui` —— `do: [ {goto}, {fill: {selector, text}}, {click}, {wait} ]`，`expect: [ {selector, text | containsText | count, timeoutMs?} ]`，重试到成立或超过 `timeoutMs`（默认 2000）；失败的 `ui` 步骤附截图链接。

任何字符串里的 `{{rand}}` 每次运行替换成同一个随机串。测试 bot 测之前会拿 `GET /version`（`{"sha": …}`）和部署的版本比对。完整格式和例子：[FORMAT.md](toy-app/relay-tests/FORMAT.md)。

## 怎么看报告

`relay-drill-report.md` 先是汇总表（通过 / 失败、耗时），然后每个场景有：

* **步骤** —— ✅ / ❌ 加耗时，失败的步骤带原因；
* **提醒** —— ⚠️ 没能验证或看着不对的事（例如失败的测试步骤没带截图），不判失败；
* **失败原因** —— 第一个不成立的断言，或哪个等待超时；
* **时间线** —— 交接、产物（带最终状态，如 `superseded`）、关卡、模拟负责人做的事，按时间合在一起，附相对开始的秒数。

失败后母舰上的工作项会留着：用报告里的编号在后台看板里找。手工排查时好用的东西：`<目录>/inject/delay-sec`（流水线睡几秒）、`<目录>/inject/infra-fail`（流水线退出 20）、`deploy/env.log`、`deploy/history.log`。

## 演练对母舰的假设

方案里没写清的都集中在 `src/mothership.ts` 一个文件里，母舰那边变了只改这一处：

* 工作项沿用现有方式开：dev 令牌交 `plan`，管理员确认（规则 `plan-confirmed → dev`）；
* `GET /admin/v1/gates?workItem=&state=` → `{ gates: [{ id, workItem, kind: merge | deploy, state, sha }] }`（编号 `GT-<工作项>-<n>`）；确认 / 驳回照方案（驳回必须带理由）；
* `GET` / `PUT /admin/v1/relay/repos/:repo` 收发完整的设置对象，含（仅场景 I 用的）`routedTimeoutSec`；
* 交接读 `GET /admin/v1/handoffs?workItem=`，要 `assignee.role` 和 `history[]`；「转人」= 出现 `assignee.kind` 为 `person` 的交接；
* 服务参与方做完直接把认领的交接转 `done` / `failed` 并带产物引用；
* merge 产物用 `outcome`（merged | conflict | blocked），不是 `verdict`；review 产物沿用母舰现有格式 `{ mr, sourceSha, verdict, findings[], summary }`，引用里的 `mrId` / `sourceSha` 和内容一致；
* 关卡列表里还有母舰自己放行的关卡的记录（`auto: true`、状态 `confirmed`）；演练只把其余的当作负责人的关卡（对 `auto` 记录不点确认，也不算「出现了关卡」）；
* 不依赖 `artifactRefs` 的顺序 —— 脚本化开发按**类型**找打回的结论（review / merge / deploy / test）；真母舰发的是 `[mr, 结论]`；
* 一次演练结束后，仓库的接力设置恢复成演练前的样子（场景会改关卡、轮数和 `routedTimeoutSec`）；
* 负责人收件箱读 `GET /admin/v1/inbox` → `messages[]`（`workItem`、`body`）；
* 「轮数上限 N」= 第 N 次失败时链路停下（N 次测试失败 → 转人），和现有审核循环的数法一致。

## 测试

```bash
pnpm install && pnpm test && pnpm typecheck     # 约 3 分钟
```

场景跑在进程内的小假母舰上（`tests/fakes/`，方案的规则表），合并 / 部署 / 测试 bot 用替身（真 git、真假流水线、规格在模拟的浏览器 DOM 里跑）。`tests/catches-misbehaviour.spec.ts` 证明：母舰不作废旧结论、接受过期关卡、没有环境锁、忽略关卡设置或从不超时的时候，场景会**失败**。其余测试覆盖：setup / teardown 的安全、每个流水线退出码、每份规格只在自己的 Bug 上失败、修复表、脚本化的 bot 和命令行。
只用 `127.0.0.1` 和示例域名；不联系任何外部服务。
