# relay-bots（中文）

**English: [README.en.md](README.en.md)**

母舰「接力链路」里的三个**服务 bot**：**合并 bot**、**部署 bot**、**测试 bot**。它们不是聊天 bot，也不靠模型做决定：收到母舰派来的交接后按规则执行，再把**产物**交回母舰，下一棒由母舰的规则表决定。

```
开发 → 审核 → 【人确认】→ 合并 bot → 部署 bot → 测试 bot → 通过：通知负责人，结束
                          merge       deploy      test       不通过：母舰按规则退回开发
```

- bot 之间**不直接通知**：每个 bot 只做「领交接 → 做事 → 交产物 → 推进交接」。
- **正式环境永远不在链路里**：合并 bot 不会合进 `main` / `master` / 发布分支，部署 bot 和测试 bot 不碰名字像正式环境的环境。
- 一个进程只扮演一个角色（`role`），同时只做 1 个交接。
- 第一期的适配器是「本机裸仓库 / 本机脚本 / 浏览器自动化」，可以在一台机器上演练整条链路（见[本机演练](#本机演练)）；也可以接云效 Codeup（合并）和 Codeup Flow（部署），见[接 Codeup](#接-codeup--codeup-flow)。

目录：[三个 bot 做什么](#三个-bot-做什么) · [快速开始](#快速开始) · [发服务令牌](#发服务令牌) · [配置参考](#配置参考) · [合并 bot](#合并-bot) · [部署 bot](#部署-bot) · [测试 bot 和测试规格](#测试-bot-和测试规格) · [安全规则](#安全规则一览) · [本机演练](#本机演练) · [接 Codeup / Codeup Flow](#接-codeup--codeup-flow) · [仓库交付卡](#仓库交付卡母舰-091) · [框架](#框架所有角色共用) · [对母舰接口的假设](#对母舰接口的假设) · [开发](#开发) · [已知限制](#已知限制)

## 三个 bot 做什么

| bot | role | 收到交接后 | 交出的产物 |
|---|---|---|---|
| 合并 | `merge` | 核对「当前提交的审核是 pass、源分支没动」，把源提交合进**测试分支**并推送 | `merge`：`merged` / `conflict` / `blocked` |
| 部署 | `deploy` | 核对合并结果，取环境锁，触发流水线并等结果 | `deploy`：`ok` / `failed`（`failureKind`：`build` / `infra` / `unknown`） |
| 测试 | `test` | 核对部署结果和环境版本，按测试规格对测试环境跑 api / 浏览器步骤 | `test`：`pass` / `fail` / `human`，每一步结果、失败截图链接 |

「合并前要人确认」「部署是否自动」是母舰关卡的设置，不是 bot 的事；bot 只在**自己这一棒**再核对一次输入是不是当前的（按提交 sha）。

## 快速开始

要求 Node ≥ 22.19。开发时直接跑 `src/` 下的 TypeScript，不需要先构建：

```bash
pnpm install
export RELAY_BOT_TOKEN="$(cat ./merge.token)"      # 服务令牌（mss_ 开头），不要写进配置文件
node bin/relay-bot check --config ./relay-bot.json  # 只检查配置和令牌格式，不连母舰
node bin/relay-bot once  --config ./relay-bot.json  # 只处理一轮（最多 1 个交接）后退出，演练脚本用
node bin/relay-bot run   --config ./relay-bot.json  # 持续运行（Ctrl-C / SIGTERM 干净退出）
```

三个角色各起一个进程、各用各的配置和令牌。令牌来源：环境变量 `RELAY_BOT_TOKEN`，或配置里的 `mothership.tokenFile`（一行文本）。**配置文件里写 `token` 会被直接拒绝；日志、错误信息、发给母舰的失败原因里都会把令牌抹成 `***`。** 日志是一行一条 JSON，写到 stderr。

## 发服务令牌

服务令牌（`mss_` 开头）由母舰管理员发，**按产物类型和能领的交接角色授权**；它只能用在 `/v1/service/*`。每个 bot 一个令牌，令牌名就是配置里的 `serviceName`：

```bash
bot-mothership service token create --name relay-merge  --types merge  --roles merge  --token-file ./merge.token
bot-mothership service token create --name relay-deploy --types deploy --roles deploy --token-file ./deploy.token
bot-mothership service token create --name relay-test   --types test   --roles test   --token-file ./test.token
```

`--types` 是能写的产物类型，`--roles` 是能领哪类交接（不给等于 `--types`）。母舰里要接力的仓库还需要开 `relay.repos.<repo>.enabled = true`（默认关；没开的仓库完全按原有规则走），并设好测试分支、环境名、关卡、轮数——这些在母舰后台「接力设置」里，不在 bot 配置里。

## 配置参考

一个 JSON 文件，`role` 决定读哪一段。路径可以写相对路径（相对配置文件所在目录）。

| 配置项 | 默认 | 说明 |
|---|---|---|
| `mothership.url` | 必填 | 母舰地址 |
| `mothership.tokenFile` | — | 令牌文件；环境变量 `RELAY_BOT_TOKEN` 优先 |
| `role` | 必填 | `merge` / `deploy` / `test`，并且要有对应的段 |
| `serviceName` | `relay-merge` | 本服务在母舰里的名字（令牌名）；合并产物的 `by` 写它（只有合并 bot 用到） |
| `pollMs` | `15000` | 没有门铃时看待办的间隔（毫秒） |
| `push` | `false` | `true` 时再连门铃（SSE），响了立刻领；断了照样轮询 |
| `timeoutMs` | `600000` | 单个交接的超时（毫秒） |
| `retryBudgetMs` | `300000` | 母舰不可达（连不上、超时、5xx）时，交产物 / 推进交接最多重试多久（毫秒，指数退避，单次最多等 30 秒） |
| `stateDir` | `.relay-bot` | 锁文件、部署日志、测试截图放这里 |
| `merge.repos.<repo>.path` / `.url` | 二选一（配了 `merge.codeup` 就都不用） | 本机裸仓库路径 / 远端 git 地址（纯 git 合并，见[不用云效令牌](#不用云效令牌纯-git-合并mergereposrepourl)） |
| `merge.repos.<repo>.testBranch` | 必填 | 测试分支；**不能是正式分支**，否则配置直接被拒 |
| `merge.repos.<repo>.repositoryId` / `.projectId` | — | 只在接 Codeup 时用，见[接 Codeup](#接-codeup--codeup-flow) |
| `merge.codeup` | — | 有这一段就用云效 Codeup 合并（取代本机裸仓库） |
| `merge.protectedBranches` | `[]` | 在内置正式分支清单之外**再加**的分支（支持 `*` / `**`） |
| `merge.committer` | `relay-bot <relay-bot@example.invalid>` | 合并提交的署名 |
| `deploy.repos.<repo>.env` | 必填 | 该仓库部署到哪个环境（不能像正式环境） |
| `deploy.envs.<env>.command` | 与 `flow` 二选一 | 部署命令：数组 = 直接执行（推荐），字符串 = `sh -c` |
| `deploy.envs.<env>.flow` / `deploy.codeup` | 与 `command` 二选一 | 用云效 Flow 流水线部署，见[接 Codeup](#接-codeup--codeup-flow) |
| `deploy.envs.<env>.cwd` / `.env` | — | 工作目录 / 额外环境变量（别在这里放密钥明文） |
| `deploy.envs.<env>.timeoutMs` | `900000` | 脚本超时，超时按 `infra` 失败 |
| `deploy.envs.<env>.buildExitCodes` / `.infraExitCodes` | `[10]` / `[20]` | 这些退出码直接判 `build` / `infra` |
| `deploy.envs.<env>.buildPattern` / `.infraPattern` | 见下 | 退出码没命中时，按输出里的文字判 |
| `deploy.envs.<env>.pipelineUrl` | — | 写进 `deploy` 产物的流水线页面链接 |
| `deploy.lockWaitMs` | `600000` | 等环境锁的最长时间 |
| `test.repos.<repo>.env` | 必填 | 该仓库在哪个环境测（不能像正式环境） |
| `test.repos.<repo>.specRoot` | — | 放 `relay-tests/` 的目录（被测项目的检出） |
| `test.envs.<env>.baseUrl` | 必填 | 测试环境访问地址 |
| `test.envs.<env>.versionPath` | — | 如 `"/version"`；写了就先核对环境上跑的版本 |
| `test.stepTimeoutMs` | `10000` | api 步骤的超时 |
| `test.artifactsDir` | `<stateDir>/artifacts` | 截图存放目录 |
| `test.publicBaseUrl` | — | 截图链接前缀；不写就是 `file://` 链接 |
| `test.browser.headless` / `.executablePath` | `true` / — | 浏览器模式 / 指定本机 Chrome 或 Chromium |
| `cards.enabled` | `true` | 从母舰读仓库交付卡（见[仓库交付卡](#仓库交付卡母舰-091)）；`false` = 只用本文件 |
| `cards.pollMs` | `30000` | 拉卡的间隔（带 ETag，没变化时母舰只回 304） |
| `cards.pin` | `[]` | 这些仓库强制用本文件，不管卡（应急） |
| `cards.denyPipelineIds` | `[]` | 正式环境流水线的编号：卡上出现就不用，有人逐个确认过也不行 |
| `deploy.commands.<名字>` | — | 交付卡能引用的部署命令（卡上只写名字，命令本身只在这里） |
| `test.cardSpecRoot` | — | 交付卡来的仓库放 `relay-tests/` 的目录 |

有了[仓库交付卡](#仓库交付卡母舰-091)，`merge.repos` / `deploy.repos` / `deploy.envs` / `test.repos` / `test.envs` 都可以空着（默认 `{}`），只留令牌、接入点这些主机才有的东西。

`repos` 的键要和 MR 产物里的 `repo` 一致：真实环境写 Codeup 路径（如 `group/example-app`），演练里写裸仓库名。**环境名像正式环境**（`prod`、`production`、`online`、`live`、`release`、`main`、`master` 开头，或带 `-prod-` 这样的段）在配置里直接被拒。

## 合并 bot

role `merge`。收到交接后：

1. 读最新的 `mr`（`repo`、`sourceBranch`、`sha`）和 `review`；
2. 核对（任何一条不满足都交 `blocked`，不动仓库）：该仓库配置了测试分支且**不是正式分支**；交接引用的 `mr` 不是旧版本；**当前 sha 的 review 是 `pass`**（review 的 sha 必须等于当前 mr 的 sha，旧结论一律拒绝）；源分支现在的头**就是**审核过的 sha（审核后有人又推了提交也拒绝）；
3. 通过 `GitHost` 把源提交合进测试分支并推送（`--no-ff`；已经在测试分支里就不重复合；推送被拒会重新拉取再合一次）；
4. 交 `merge` 产物（方案 9.5，沿用母舰现有格式，**没有 `verdict`**）：

   `{ outcome: merged|conflict|blocked, reason, mr, by, targetBranch, sourceSha, mergedSha?, reviewRef?, code? }`

   - `merged`：带 `mergedSha`（合并后的提交）；
   - `conflict`：`reason` 列出冲突文件，测试分支保持不变；
   - `blocked`：`reason` 写为什么不行，`code` 是机器可读的原因（`STALE_SHA`、`REVIEW_NOT_PASS`、`NO_REVIEW`、`PROTECTED_BRANCH`、`SOURCE_MOVED`、`SOURCE_BRANCH_MISSING`、`STALE_HANDOFF`、`BRANCH_MISMATCH`、`HOST_REFUSED`、`BOT_ERROR` …）；
   - `reviewRef` 是依据的 review 产物引用；`by` 是 `serviceName`。

**永远不合进正式分支**：内置清单 `main`、`master`、`trunk`、`prod`、`production`、`stable`、`release`、`release/**`、`releases/**`、`hotfix/**`、`online`、`live`；配置的 `protectedBranches` 只能往里**加**。配置里把测试分支写成这些名字，`check` / 启动时直接报错；就算绕过，角色和 `LocalGitHost` 各会再挡一次。

```json
{
  "mothership": { "url": "http://mothership.example.com:18700", "tokenFile": "./merge.token" },
  "role": "merge",
  "serviceName": "relay-merge",
  "merge": {
    "repos": { "Team/toy-app": { "path": "/srv/git/toy-app.git", "testBranch": "dev-test" } },
    "protectedBranches": ["staging"]
  }
}
```

`LocalGitHost` 每次在临时克隆里合并，做完删除，裸仓库只会被 `push`。

## 部署 bot

role `deploy`。收到交接后：读 `mr` 和 `merge` 产物，核对 `merge.outcome` 是 `merged` 且 `sourceSha` 是当前 mr 的 sha → 取**环境锁** → 通过 `Pipeline` 触发流水线并等结果 → 交 `deploy` 产物：

- `ok`：`{ verdict, env, version(=mergedSha), workItems, pipelineUrl?, logUrl?, workItem, repo, sha }`；
- `failed`：多一个 `failureKind` 和 `reason`：`build`（本次代码编译不过，母舰按规则退回开发）/ `infra`（环境问题，转人）/ `unknown`（转人）。

**同一环境同一时刻只跑一个**：状态目录里的锁文件（含 pid；持有者进程不在了就接手），同一进程内、多个进程之间都互斥；等太久交 `infra`。母舰另有环境锁，这里是本机第二道。

### `ScriptPipeline` 和退出码约定（第一期）

运行配置里的**一条本机命令**，通过环境变量拿到上下文：`RELAY_ENV`、`RELAY_VERSION`（=合并后的提交）、`RELAY_WORK_ITEMS`（逗号分隔）；命令里的 `{version}`、`{env}`、`{workItems}` 也会换成这些值（数组命令按参数逐个替换）。

> **流水线脚本必须部署 `RELAY_VERSION`（`{version}`）指定的提交，不能部署分支头。** 合并 bot 合完之后测试分支可能又被别人推进了，部署分支头会让「测过的版本」和「部署的版本」对不上；测试 bot 配了 `versionPath` 时会拒绝测错版本，但脚本一开始就该部署对。

交给命令的只有这三个值，部署 bot 事先校验过：版本必须是 7～64 位十六进制、工作项编号只含字母数字和 `. _ -`，不合格就不运行命令。判断规则：

| 结果 | 判定 |
|---|---|
| 退出码 `0` | 成功（`ok`） |
| 退出码 `10`（`buildExitCodes`） | `failed` / `build` |
| 退出码 `20`（`infraExitCodes`） | `failed` / `infra` |
| 其他退出码，输出匹配 `buildPattern`（默认含 `error TS\d+`、`SyntaxError`、`compilation failed`、`build failed`、`BUILD FAILURE`、`Module not found`） | `failed` / `build` |
| 其他退出码，输出匹配 `infraPattern`（默认含 `ECONNREFUSED`、`ETIMEDOUT`、`EAI_AGAIN`、`ENOSPC`、`EADDRINUSE`、`no space left`、`connection refused/reset/timed out`、`Could not resolve host`、`permission denied`） | `failed` / `infra` |
| 其他 | `failed` / `unknown`（演练脚本用 `30`） |
| 超时（`timeoutMs`，默认 15 分钟） | 杀掉整个进程组，`failed` / `infra` |

完整输出写进日志文件（`<stateDir>/logs/`），`logUrl` 是 `file://` 链接。

```json
{
  "mothership": { "url": "http://mothership.example.com:18700", "tokenFile": "./deploy.token" },
  "role": "deploy",
  "serviceName": "relay-deploy",
  "deploy": {
    "repos": { "Team/toy-app": { "env": "test" } },
    "envs": { "test": { "command": ["./scripts/deploy-test.sh", "--ref", "{version}"], "cwd": "/srv/toy-app", "timeoutMs": 900000 } }
  }
}
```

## 测试 bot 和测试规格

role `test`。收到交接后：读 `mr` 和 `deploy` 产物（`deploy` 必须是 `ok`、针对当前 mr 的 sha、环境和配置一致，否则交 `human`）→（配了 `versionPath` 时）核对环境上跑的版本 → 取测试规格 → 对测试环境跑步骤 → 交 `test` 产物：

`{ verdict: pass|fail|human, env, version, sha, summary, verified[], unverified[], steps[{name, ok, detail?, screenshot?}], links[], suspectUnrelated?, workItem, repo }`

- **通过** = `pass`；某步失败 = `fail`（停在失败那步，后面的步骤记入 `unverified`）；
- 失败的**浏览器步骤**会截一张全页截图存成文件，`screenshot` 和 `links[]` 里是链接——默认 `file://`，配了 `publicBaseUrl` 就是 `https://…/<工作项>/<文件>.png`；api 步骤没有截图；
- 失败的是 `_smoke.json` 里的步骤 → `fail` 且 `suspectUnrelated: true`（可能不是本次改动引起的，母舰仍按「测试不通过」处理）；
- **要人看 = `human`**：测试环境连不上（拒绝连接 / 域名解析失败…）、版本不对、部署产物不对或已过期、规格文件有问题、浏览器起不来、bot 超时。

### 测试规格

规格放在**被测仓库根目录**的 `relay-tests/` 下：

- `relay-tests/<工作项>.json`；没有就取工作项第一个「.」前的部分（`TOY-1.a.k3f9` 用 `TOY-1.json`）；
- `relay-tests/_smoke.json`（可选）每次**先跑**；
- 两者都没有时先问 `StepWriter` 扩展点（第一期不接模型），再没有就用内置冒烟（`GET /` 状态 < 400）。

步骤有两类：`api`（对环境基础地址发一次 HTTP 请求，核对状态码和响应体文字）和 `ui`（浏览器场景：`do` 动作 `goto` / `fill` / `click` / `wait`，`expect` 用 `selector` + `text` / `containsText` / `count`，每条自动等待 `timeoutMs`，默认 2000 毫秒）。字符串里的 `{{rand}}` 每次运行换成同一个随机串。**完整格式、字段和例子见 [`examples/relay-drill/toy-app/relay-tests/FORMAT.md`](../../examples/relay-drill/toy-app/relay-tests/FORMAT.md)**（该目录下还有 `TOY-1.json`、`TOY-2.json`、`_smoke.json` 三个例子）。

只有规格里有 `ui` 步骤才会启动浏览器，见下面的[安装浏览器](#安装浏览器测试-bot)。

### 安装浏览器（测试 bot）

本包依赖 `playwright-core`（版本在 `package.json` 里钉死），它只带驱动，**不带浏览器**。装和它版本对应的 Chromium，在本包目录里执行：

```bash
pnpm exec playwright-core install chromium    # 装的正是当前钉死的版本要的那一版（Linux 服务器缺系统库时加 --with-deps，需要 root）
```

浏览器装到 Playwright 的缓存目录（macOS `~/Library/Caches/ms-playwright`，Linux `~/.cache/ms-playwright`，可用环境变量 `PLAYWRIGHT_BROWSERS_PATH` 改）。不要用不带版本的 `npx playwright-core install`，那会装到别的版本。

**已经有浏览器**（本机 Chrome / Chromium，或别处装好的）：在配置里写 `test.browser.executablePath` 指向可执行文件，就不用再装；版本和驱动差得太远可能不兼容，所以更推荐用上面的命令装对应版本。浏览器起不来时测试 bot 交 `human`（「浏览器启动失败」），不会判成测试不通过。

**版本核对**：`test.envs.<env>.versionPath` 写了（如 `"/version"`）时，先 `GET` 它，返回的 `{"sha": …}` 必须等于 `deploy` 产物的 `version`；不一致（部署错版本 / 被别人覆盖）、读不到 → `human`，一步都不跑。

```json
{
  "mothership": { "url": "http://mothership.example.com:18700", "tokenFile": "./test.token" },
  "role": "test",
  "serviceName": "relay-test",
  "test": {
    "repos": { "Team/toy-app": { "env": "test", "specRoot": "/srv/checkouts/toy-app" } },
    "envs": { "test": { "baseUrl": "http://test.example.com", "versionPath": "/version" } },
    "publicBaseUrl": "https://shots.example.com/relay",
    "browser": { "headless": true }
  }
}
```

## 审核闸门（`relay-bot gate`）

母舰规定「审核通过了吗」只能由受信的**服务**写（见 `bot-mothership` 的 `review-service.zh.md`）。审核员 bot 自己写不了 `review`，它把意见写成一份 `doc`；闸门核对后用服务令牌写 `review`。闸门是确定性代码，不问模型，**不发 MR 评论、不发通知**（影子模式）。

```
审核员 bot ── artifact_put(type=doc, format=json) ──►  母舰  ◄── 闸门（每 15 秒看盯着的工作项）
                                                               └─ 核对通过 → POST /v1/service/artifacts type=review → 接力开合并关卡
```

**审核员的意见**（doc，JSON，内联）：

```json
{ "kind": "review-opinion", "mr": "!42", "sourceSha": "<MR 当前头提交>", "verdict": "pass|changes|human",
  "findings": [ { "level": "must|suggest", "file": "src/a.go", "line": 12, "text": "…" } ], "summary": "…" }
```

**闸门每轮对每个工作项做**：读最新 `mr`（要有 ref）→ 读最新 `doc` → 作者必须是 `reviewers` 里的 bot（以母舰记的作者为准，不信意见里的自称）→ 格式（结论、findings ≤ 50 条、文字 ≤ 2000 字，多余字段丢掉）→ `sourceSha` 必须是当前 mr 的提交（旧提交的意见不写）、`mr` 编号一致 → 「通过」却带「必须改」按「需人工」写 → 当前提交还没有 review 才写。格式不合格的审核员意见写一份「需人工」，让接力转人，不干等超时。母舰暂时不可用不算处理过，下一轮再写；母舰 400 / 409 拒绝的同一份意见不重试。

```bash
bot-mothership service token create --name review-gate --types review --token-file ./review-gate.token   # 令牌权限 0600
# 母舰配置里：{ "serviceWriters": { "review": ["review-gate"] } }（改了要重启母舰）
relay-bot gate check --config gate.json     # 只查配置和令牌格式
relay-bot gate once  --config gate.json     # 一轮，打印每个工作项的结果
relay-bot gate run   --config gate.json     # 持续运行
```

```json
{ "mothership": { "url": "https://mothership.example", "tokenFile": "review-gate.token" }, "project": "demo",
  "reviewers": ["bb01-reviewer-hosted"], "workItems": [], "workItemsFile": "watch.txt", "pollMs": 15000 }
```

- `workItemsFile`：每行一个工作项（`#` 后面是注释），**每轮重读**，加工作项不用重启。这份手工清单现在只是补充：母舰 0.7.0 起有只读接口 `GET /v1/service/review-pending`（令牌 types 要含 `review`），闸门每轮自己问「当前提交有审核交接、还没有 review 产物」的工作项并和手工清单合并（`discover`，默认开；旧母舰 404 自动回退到只看手工清单，每 5 分钟再试）。接口只做发现：谁写的意见、提交对不对、格式合不合格仍按上面的规则核对。
- 令牌：环境变量 `RELAY_BOT_TOKEN` 或 `tokenFile`（权限必须是 0600），配置里写 `token` 会被拒绝；日志里令牌整个抹掉。
- 一个工作项同一个提交只写一份 review；要重新审核，开发提交新的 mr（新提交）。
- 只需要「写 review」这一个权限：令牌不能写别的类型。

## 安全规则一览

- 合并 bot 永远不合进正式分支（配置、角色、`LocalGitHost` 三处各挡一次，源分支是正式分支也拒绝）；
- 部署、测试 bot 拒绝名字像正式环境的环境（配置里写了也拒绝）；
- 输入不是当前的一律拒绝：review / merge / deploy 针对旧 sha、交接引用旧版本、源分支头被人动过；
- 令牌只放环境变量或令牌文件，不进配置、URL、日志、错误信息；用错类型的令牌（非 `mss_`）直接拒绝启动；
- 部署命令是配置里写死的，只会被换入校验过的版本号、环境名、工作项编号；脚本必须部署 `RELAY_VERSION` 指定的提交，不能部署分支头；
- 业务失败（冲突、部署失败、测试不过）如实交产物，程序出错 / 超时如实交一份说明原因的产物并把交接推进到 `failed`，不吞、不编。

## 本机演练

[`examples/relay-drill/`](../../examples/relay-drill/README.md) 是配套的演练套件：一个故意埋了 Bug 的玩具项目、一个本机裸仓库当「Codeup」、一条假流水线（`pipeline.sh`，退出码 `0` / `10` build / `20` infra / `30` unknown，测试环境 `GET /version` 返回当前部署的提交）、演练用的开发 bot 和审核员，以及场景 A～I 的跑批脚本（顺向通过、审核打回、测试打回再顺向、连续不过转人、旧结论被拒、环境排队、合并冲突、关卡设置、bot 离线）。

用本包的三个 bot 跑演练的步骤（路径用 `setup.sh` 最后打印的 `RELAY_DRILL_ROOT`）：

1. 起一个跑着接力引擎的母舰，配好 `relay.repos.toy-app = { enabled: true, testBranch: "dev-test", env: "test", … }`，发好三个服务令牌（见上）；
2. `./setup.sh --env-port 18080` 搭环境（本机裸仓库在 `<RELAY_DRILL_ROOT>/remote.git`，测试分支 `dev-test`）；
3. 三个 bot 的配置指向演练目录，各起一个进程：

   ```jsonc
   // merge：repos 的键是裸仓库名 toy-app
   { "role": "merge", "serviceName": "relay-merge", "mothership": { "url": "…" },
     "merge": { "repos": { "toy-app": { "path": "<RELAY_DRILL_ROOT>/remote.git", "testBranch": "dev-test" } } } }
   // deploy：命令就是演练的假流水线，--ref 指定要部署的提交（默认的退出码约定正好对得上）
   { "role": "deploy", "serviceName": "relay-deploy", "mothership": { "url": "…" },
     "deploy": { "repos": { "toy-app": { "env": "test" } },
                 "envs": { "test": { "command": ["<仓库>/examples/relay-drill/pipeline.sh", "--root", "<RELAY_DRILL_ROOT>", "--ref", "{version}"] } } } }
   // test：规格目录是玩具项目；versionPath 对应测试环境的 /version
   { "role": "test", "serviceName": "relay-test", "mothership": { "url": "…" },
     "test": { "repos": { "toy-app": { "env": "test", "specRoot": "<仓库>/examples/relay-drill/toy-app" } },
               "envs": { "test": { "baseUrl": "http://localhost:18080", "versionPath": "/version" } } } }
   ```

4. 跑场景：`./run-scenarios --mothership … --root "$RELAY_DRILL_ROOT"`（详见演练套件的 README），看生成的 Markdown 报告。

注意：测试 bot 读的是 `specRoot` 目录里**当前**的规格文件，不是从合并后的提交里取；演练里两者一致。

没有母舰也能验证本包自己：`pnpm test` 用一个按方案 9.4 / 9.5 实现的**假母舰**（`tests/fake-mothership.ts`）跑通三个 bot 的顺利和失败分支、合并→部署→测试的接力、打回再顺向。

## 接 Codeup / Codeup Flow

两个适配器都实现了，换适配器不用改 bot 逻辑（`src/adapters/`）：

| 接口 | 本机演练 | 云效 |
|---|---|---|
| `GitHost`（`branchHead`、`merge`） | `LocalGitHost`：本机裸仓库 + git 命令 | **`CodeupGitHost`**：另开一个「源分支 → 测试分支」的合并请求并合并，Codeup 上留有记录 |
| `Pipeline`（`run`） | `ScriptPipeline`：跑一条本机命令 | **`CodeupFlowPipeline`**：带运行变量（`RELAY_VERSION` = 合并后的提交号）触发 Flow 流水线、轮询状态、失败时归类 `build` / `infra` / `unknown` |
| `StepDriver`（浏览器） | `PlaywrightDriver` | — |
| `StepWriter`（写测试步骤） | 默认不写 | 接模型，根据工作项写步骤；仓库里没有规格文件时才问它，返回值按规格格式校验 |

### 不用云效令牌：纯 git 合并（`merge.repos.<repo>.url`）

合并 bot 也可以不走云效接口：把仓库配成远端 git 地址（`url`，Codeup 的 https 或 ssh 地址），用 `LocalGitHost` 直接合并——每次从远端克隆到临时目录，合并，**只把测试分支推回去**（冲突时不推）。凭据由 **git 自己的凭据助手 / ssh 提供**，本程序不读、不打印；`url` 里**不能带用户名密码**（配置会拒绝）。取舍：Codeup 上不会多出「合并请求」记录（只有测试分支上的合并提交）；不需要云效令牌。

```json
"merge": { "repos": { "team/demo-app": { "url": "https://codeup.aliyun.com/<组织>/team/demo-app.git", "testBranch": "relay-test" } } }
```

`url` 和 `path` 只写一个；`url` 与 `merge.codeup`（走接口）也是二选一。

### 令牌（两个适配器通用）

用云效的**个人访问令牌**，通过请求头 `x-yunxiao-token` 发送。令牌**只从环境变量或 0600 权限的文件读**（环境变量优先；默认变量名 `CODEUP_TOKEN`，可用 `tokenEnv` 改；文件用 `tokenFile`，组和其他人可读就拒绝启动）；**不能写进配置文件**，也不会出现在日志、产物或错误信息里（出现了会被抹成 `***`）。文件每次请求现读，换令牌不用重启。

合并 bot 和部署 bot 是两个进程、各配各的令牌，建议**分开建两个令牌**，各只给需要的权限：

| 用途 | 需要的权限范围 | 说明 |
|---|---|---|
| 合并 bot | 代码管理：合并请求「读写」、分支「只读」、代码仓库「只读」 | 令牌所属账号还要是测试分支允许的**合并人**（测试分支的保护规则里） |
| 部署 bot | 流水线：流水线运行实例「读写」（触发、查询、终止）、流水线运行任务「只读」（失败日志） | 只触发和查询指定的流水线 |

接入点默认中心版 `https://openapi-rdc.aliyuncs.com`（`codeup.baseUrl` 可改，Region 版写实例域名）；除本机地址外**必须是 https**，请求不跟随重定向（令牌不会被带到别处）。单次请求超时 30 秒（`codeup.timeoutMs`）。

### 合并 bot 接 Codeup（`merge.codeup`）

```json
{
  "mothership": { "url": "https://mothership.example.com", "tokenFile": "./merge.token" },
  "role": "merge",
  "merge": {
    "codeup": { "organizationId": "<云效组织 ID>", "tokenFile": "./codeup-merge.token" },
    "repos": { "team/demo-app": { "testBranch": "dev-test" } }
  }
}
```

- `repos` 的键是 MR 产物里的 `repo`（Codeup 路径）。仓库在云效里的标识默认用「组织 ID/仓库路径」整体 URL 编码；也可以写 `repositoryId`（数字 ID 或编码路径）、`projectId`（数字 ID，创建合并请求要用；不写就调一次「查询代码库」取）。
- 流程：① 读源分支头（`GetBranch`），必须等于审核过的 sha，测试分支必须存在 → ② 找同一对分支已打开的合并请求，没有就**创建**（`CreateChangeRequest`，标题是合并说明）→ ③ 等云效的冲突检测（`GetChangeRequest.conflictCheckStatus`，最多 60 秒）：有冲突交 `conflict`，**不合并** → ④ **合并**（`MergeChangeRequest`，`no-fast-forward`，不删源分支）→ 取 `mergedRevision` 当 `mergedSha`。
- 冲突时合并请求保持打开：开发推新提交后云效会重新检测，下一轮直接**复用同一个合并请求**，不会越开越多。
- 拿不到冲突文件列表（接口没有直接给），`conflict` 产物的 `reason` 里是合并请求链接，请到页面上看。
- 权限不足（401 / 403）、测试分支保护规则不允许、有未通过的卡点 → `blocked`（`reason` 写云效的原话）；网络错误 / 5xx → 先回头查合并请求是不是已经合上（合上了就算成功，**不会重复提交**），否则按程序出错如实交失败。
- **永远不合进正式分支**：配置、角色、`CodeupGitHost` 三处各挡一次（目标和源分支都查）。

### 部署 bot 接 Codeup Flow（`deploy.envs.<env>.flow`）

```json
{
  "mothership": { "url": "https://mothership.example.com", "tokenFile": "./deploy.token" },
  "role": "deploy",
  "deploy": {
    "codeup": { "organizationId": "<云效组织 ID>", "tokenFile": "./codeup-flow.token" },
    "repos": { "team/demo-app": { "env": "test" } },
    "envs": { "test": { "flow": { "pipelineId": "123456" } } }
  }
}
```

`flow` 的可选项：`versionVar`（运行变量名，默认 `RELAY_VERSION`）、`extraEnvs`（每次都带的固定运行变量，别放密钥）、`runUrlTemplate`（给人看的运行页地址，`{pipelineId}` / `{runId}`；默认 `https://flow.aliyun.com/pipelines/{pipelineId}/builds/{runId}`，**这个默认值没有对着真实环境核对过**，不对就改）、`pollMs`（默认 10000）、`timeoutMs`（默认 900000）、`buildNamePattern` / `infraNamePattern` / `buildPattern` / `infraPattern`（归类规则，见下）。Region 版不写 `organizationId`。

- **触发**：`POST /oapi/v1/flow/organizations/{org}/pipelines/{id}/runs`，`params` 是 JSON 字符串 `{"envs":{"RELAY_VERSION":"<合并后的提交>","RELAY_ENV":"test","RELAY_WORK_ITEMS":"WI-1"}}`。触发**不重试**（重试可能触发两次）。
- **流水线的义务（和 `ScriptPipeline` 一样）**：流水线里要先声明运行变量 `RELAY_VERSION`，并且**部署这个提交，不能部署分支头**（例如第一步 `git checkout $RELAY_VERSION`）。**用一条专门的测试环境流水线**：bot 只按环境名挡正式环境，挡不住你把正式流水线的编号填进去。
- **等待**：每 10 秒 `GET .../runs/{runId}`，`SUCCESS` 成功；`FAIL`、`CANCELED` 等失败；偶尔查询失败（网络、5xx）容忍，连续 5 次才放弃；超时（默认 15 分钟）会 `PUT .../runs/{runId}` **终止这次运行**再按 `infra` 失败返回。
- **归类**：取第一个失败的任务，先看任务 / 阶段**名字**（默认：含「构建、编译、打包、测试、build、compile、test」→ `build`；含「部署、发布、主机、上传、deploy、release、host」→ `infra`；两边都含或都不含再看日志）；再看该任务日志末尾（`GetPipelineJobRunLog`，尽力而为，取不到不影响结果），用和 `ScriptPipeline` 相同的默认文字规则；都看不出 → `unknown`（母舰转人）。
- **链接**：`pipelineUrl` 和 `logUrl` 都是运行页地址（Flow 的步骤日志下载链接要先知道步骤序号，这里不取）。
- 触发或查询被拒（401 / 403 / 404）、云效连不上：按 `infra` 失败返回（母舰转人），不会卡到超时。

### 没有验证过的

两个适配器**只对着假的云效服务测过**（`tests/fake-yunxiao.ts`，形状照官方文档），**没有调用过真实的 Codeup / Flow**。上线演练时要特别确认：运行变量 `envs` 是否要求流水线里预先声明、`GetChangeRequest` 是否返回 `conflictCheckStatus`、合并请求列表的返回形状、默认的运行页地址、测试分支保护规则下令牌账号能否合并。

线上演练用同样的场景 A～I，只对 Codeup 上的测试仓库，不碰业务仓库。

## 仓库交付卡（母舰 0.9.1）

接入一个新仓库，不用再登录主机改这三个文件。每个仓库的「往哪里合、怎么部署、去哪里测」写在母舰的**交付卡**里：后台「仓库交付设置」填表，或者让 bot 基座上的「交付助手」按人说的话起草。三个服务每 30 秒从母舰拉一次卡，热更新，不用重启。设计见 [docs/plans/delivery-card.md](../../docs/plans/delivery-card.md)。

**卡上有什么**：测试分支、测试环境、部署方式（Flow `pipelineId` + 必填的代码源 `sourceUrl`，运行时把它切到测试分支；或者主机上登记过的命令名）、核对版本的网址、测试地址和版本路径、Codeup 仓库 ID。**卡上没有**令牌、接入点、组织 ID、命令行本身，卡的格式里也写不进去。

**谁说了算**：

| 情况 | 用哪个 |
|---|---|
| 仓库有生效的卡，卡也过了本机检查 | 卡（整份替换本文件里这个仓库的设置） |
| 没有卡，或者卡没过本机检查 | 本文件 |
| `cards.pin` 里的仓库 | 本文件 |
| `cards.enabled = false` | 本文件（完全不读卡） |
| 母舰连不上 | 上一次拉到的卡（内存里的，或者 `<stateDir>/cards.json`）；都没有就用本文件 |
| 母舰回 404（旧版本，或者正在重启） | 本文件；10 分钟后再试 |

**卡改不掉的主机护栏**：正式分支（内置的 + `merge.protectedBranches`）、`looksLikeProd`、`cards.denyPipelineIds`、令牌和接入点。**新流水线**：卡上的流水线不在本文件 `deploy.envs.*.flow.pipelineId` 里，就要负责人在后台确认时把编号再输入一遍；没有这一步的卡，部署 bot 不用（日志 `card.rejected_local`）。

**热更新**：每个交接开始时取一份配置，整个交接都用它；卡在中途改了，下一个交接才用新的。部署时还会核对：合并进的分支和卡上现在的测试分支不一样（卡在合并后改了测试分支），就不部署。

**只读在线校验**：卡生效前，母舰让三个服务各做一遍只读检查并交回结果。整个过程只发 GET，不创建、不合并、不触发。

| 服务 | 查什么 |
|---|---|
| relay-merge | 仓库读得到（M1）、测试分支存在（M2）、合并请求接口可读（M3） |
| relay-deploy | 流水线读得到（D1）、名字不像正式环境且不在禁用清单（D2）、`sourceUrl` 写了并且在流水线的代码源里（D3；Flow 部署必须写，默认分支看起来是正式分支时报 D4）、「能不能运行」只读查不了只提醒（D5）、命令已登记（D6）、核对版本的网址能打开并返回提交号（D7）、是不是新流水线（D8，只说是或不是，不上报本机的编号） |
| relay-test | 测试地址能打开（T1）、版本接口返回提交号（T2） |

令牌的 roles 里有 merge / deploy / test 就能读卡、交校验结果，不用发新令牌。交校验结果只能交检查项，改不了卡的内容。

**从现有配置导入**（一次性）：

```bash
relay-bot card export --config /etc/relay-bots/merge.json --config /etc/relay-bots/deploy.json --config /etc/relay-bots/test.json
```

输出是卡的 JSON 数组，粘到后台「仓库交付设置 → 从 JSON 导入」，再走校验、确认。命令只读这几份文件，不连母舰，也不读令牌。用 `--out <文件>` 写文件时权限是 0600；文件在 git 工作区里就拒绝写。**输出是真实配置：不要放进任何 git 仓库**，导入后删掉。

**防泄漏**：`<stateDir>/cards.json`（拉到的卡的快照，0600）在 git 工作区里就不写，日志记 `cards.persist_failed`。仓库根目录的 `scripts/leak-check.mjs` 用本机的敏感词清单扫待推送的提交，清单在仓库外的 `~/.config/bot-mothership/deny-words.txt`；说明见脚本开头。

## 框架（所有角色共用）

| 步骤 | 做法 |
|---|---|
| 领待办 | `GET /v1/service/handoffs?role=<role>&state=routed`，默认每 **15 秒**轮询；`push: true` 时再连 `GET /v1/service/push?role=` 门铃（SSE），响了立刻领，断了照样轮询 |
| 认领 | `POST /v1/service/handoffs/:id/claim`；别人先领了（409）就跳过 |
| 做事 | 调角色的 `handle`，带超时（`timeoutMs`），超时会触发 `AbortSignal` |
| 交产物 | `POST /v1/service/artifacts`，内联 JSON；成功后拿到 `ref`（如 `REQ-1/merge@v1`） |
| 推进交接 | `POST /v1/service/handoffs/:id/transition { to, reason, artifactRefs }` |

- **业务结论走产物**：合并冲突、部署失败、测试不通过都是**正常产物**（merge 用 `outcome`，deploy / test 用 `verdict`），交接推进到 `done`，由母舰按规则表决定去向。
- **程序出错 / 超时**：尽量如实交一份说明原因的产物（merge→`blocked`，deploy→`failed`，test→`human`），交接推进到 `failed`，`reason` 写原因；连产物都交不了（例如读不到 mr）就只推进 `failed`。
- 交产物 / 推进交接遇到 5xx、网络抖动、母舰暂时连不上，会指数退避重试，最多 `retryBudgetMs`（默认 5 分钟），母舰恢复后把这一棒交上去（先产物、后状态）；超过上限才放弃，交接留在原状态等母舰的超时扫描。4xx（母舰明确拒绝）不重试，如实记 `failed`。
- 同一个 bot 进程里同时只做 1 个；`once` 一次最多处理 1 个。

## 对母舰接口的假设

以方案 9.4 / 9.5 为准，没写死的地方我们的约定是：

- 列表返回 `[handoff…]` 或 `{ "handoffs": [...] }`；交接至少有 `id`、`project`、`workItem`，可选 `round`、`artifactRefs`（`REQ-1/mr@v2` 形式）、`testBranch`、`env`。交接带了 `testBranch` / `env` 时必须和本机配置一致，否则拒绝（防配置漂移）。
- 读输入产物用 `GET /v1/service/artifacts?workItem=&type=&which=latest`；`mr`（`{ repo, mr, url, sourceBranch, sha }`）、`review`（母舰现有格式 `{ mr, sourceSha, verdict, findings[], summary }`，`sha` 也认）、`deploy`、`test` 按 9.2，`merge` 按 9.5；`mr` 里的提交号写 `sha` 或 `sourceSha` 都认。
- 产物里的 `repo` 写 Codeup 路径（演练里写裸仓库名）；工作项属于哪个仓库取它第一份带 `repo` 的产物（通常是 `mr`）。
- 交产物时带 `round`（交接的轮次）和 `ref: { repo, mrId, sourceSha }`（`merge`、`deploy`、`test` 三种都带；母舰对 `deploy`、`test` 缺 ref 会直接 400，`merge` 的 `ref.sourceSha` 要和内容里的 `sourceSha` 一致）；bot 按产物**类型**读输入（最新版），不依赖交接里引用的顺序；成功后交接从 `in_progress` 推进到 `done`，出错推进到 `failed`。
- 少量**新增的可选字段**：`deploy.reason`；`deploy`、`test` 里带 `workItem`、`repo`、`sha`（当前 mr 的 sha，供「按 SHA 作废」用）。

## 在服务器上运行（systemd）

`deploy/` 目录是「线上正式形态」：每个角色一个 systemd 服务、专用系统用户、崩了自动重启、日志进 journal、有内存上限，装 / 升 / 回滚一条命令。**这个目录随 npm 包 / Release 的 `relay-bots-<版本>.tgz` 一起发。**

```
/opt/relay-bots/releases/<版本>/   程序（root 所有，只读）；current 是指向当前版本的软链
/etc/relay-bots/<角色>.json        每个角色的配置（不含机密）；有这个文件才启用该角色
/etc/relay-bots/secrets/<角色>/    每个角色自己的令牌目录（属主是该角色的系统用户，0700）
/etc/relay-bots/gate.env           启动闸门的条件（见下）；/etc/relay-bots/hold = 先别跑
/var/lib/relay-bots/<角色>/        状态目录（锁、部署日志、截图）
系统用户：relay-merge / relay-deploy / relay-test / relay-gate（nologin，没有 home）
服务：relay-merge / relay-deploy / relay-test / relay-gate .service + relay-guard.service（守卫）
```

### 安装 / 升级 / 回滚（root）

把包里的 `deploy/relay-upgrade.sh` 放到主机上（或直接 `tar -xzOf relay-bots-<版本>.tgz package/deploy/relay-upgrade.sh > relay-upgrade.sh`），然后：

```bash
bash relay-upgrade.sh install v0.7.0      # 第一次：建用户和目录、装程序和依赖、装单元、起守卫（还不启动业务服务）
bash relay-upgrade.sh upgrade v1.3.2      # 升级：先检查新版本能读现有配置 → 切换 → 逐个重启 → 有服务起不来就自动回滚
bash relay-upgrade.sh rollback            # 回到上一个版本
bash relay-upgrade.sh status              # 看状态（只读）
bash relay-upgrade.sh check               # 每个角色用自己的用户检查配置和令牌文件
bash relay-upgrade.sh check --online      # 另外对真实云效做只读检查：读测试分支、合并请求列表、流水线最近一次运行的代码源（核对 flow.branches 的地址），不创建、不合并、不触发
```

安装会下载 GitHub Release 里的 `relay-bots-<版本>.tgz`，**对 `SHA256SUMS` 校验通过才装**（主机访问不了 GitHub 时：把包和校验值传到主机，设 `RELAY_TGZ=<文件>` 和 `RELAY_SHA256=<校验值>`）。依赖用 `npm install --omit=dev` 装（默认走国内镜像，可用 `RELAY_NPM_REGISTRY` 改），低优先级运行，可用内存低于 600 MB 会中止，旧版本照常跑。要求 Node 22.19+（`RELAY_NODE` 可指定路径）。

### 配置和令牌

1. 配置样例在 `/etc/relay-bots/<角色>.example.json`（装完自动放好）：复制成 `<角色>.json`，填仓库名、组织 ID、流水线 ID 等。**配置里不能有令牌。**
2. **母舰服务令牌**（每个角色一个，在母舰所在主机上生成，**直接写进 0600 文件，不打印**）：

   ```bash
   bash relay-upgrade.sh tokens          # 默认母舰容器名 bot-mothership；已有令牌文件的角色跳过，--rotate 才会换新
   ```

   它给四个服务各发一个令牌：`relay-merge`（写 `merge`、领 `merge`）、`relay-deploy`、`relay-test`（写 `test` 产物、**上传截图**）、`review-gate`（写 `review`；母舰配置里还要有 `serviceWriters.review: ["review-gate"]`）。
3. **云效个人访问令牌**（合并 bot 用「合并请求读写」，部署 bot 用「流水线运行」；可以是同一个令牌）：

   ```bash
   bash relay-upgrade.sh codeup-token    # 提示粘贴（不回显），写进 merge 和 deploy 各自的 0600 文件，只显示长度
   ```

   令牌**不会**出现在命令行、环境变量、日志、产物里；文件每次请求现读，换令牌不用重启。
4. 配置里的 `tokenFile` 写 `/etc/relay-bots/secrets/<角色>/mothership.token`、`.../codeup.token`。服务以各自的系统用户运行，**合并 bot 读不到部署 bot 的令牌**。
5. `bash relay-upgrade.sh check` 通过后 `bash relay-upgrade.sh start`。

### 浏览器（测试 bot）

```bash
bash relay-upgrade.sh browser     # 下载无头 Chromium 到 /opt/relay-bots/browsers，并检查缺的系统库（只列出，不替你装）
```

缺系统库时（`libnss3`、`libgbm1`、`libasound2` 等）按系统用 apt / yum 装。测试 bot 的单元不能收紧 JIT 和命名空间（Chromium 要用），其余沙箱选项照常。内核不让普通用户用命名空间（Chromium 沙箱起不来）时，才在配置里加 `"browser": { "noSandbox": true }`。**中文页面要装中文字体**，否则截图里是方框。

### 心跳、截图

- **心跳**：每个服务每 30 秒 `POST /v1/service/heartbeat`（实例名默认 `<角色>-1`，可用配置 `instance` 改；`"heartbeat": false` 关掉），母舰后台「服务」页看得到；90 秒没心跳 = 离线。母舰是旧版（没有这个接口）时自动静默。连续 3 次交接失败 → 状态 `degraded`；正常停服务 → `draining`。**心跳里没有令牌或任何凭据。**
- **截图**：测试 bot 把截图交给母舰存（`POST /v1/service/attachments`，≤ 2 MiB，png / jpeg），测试产物里写 `att:<附件 id>`。每个 ui 步骤失败时一张；规格里步骤写了 `"screenshot": true` 的通过后一张；整套通过后再留一张最终页面（验收证据）。上传失败不影响测试结论，只在 `unverified` 里写明。`test.uploadScreenshots: false` = 只存本机、写 `file://` 链接（本机演练）。

### 测试步骤从哪来（测试用例助手）

规格的来源按顺序：仓库里的 `relay-tests/<工作项>.json`（+ 每次先跑的 `_smoke.json`）→ 配了 `test.specFromMothership` 时，「测试用例助手」写好、**负责人确认过**的步骤 → 内置通用冒烟。助手把步骤存成母舰里的一份 `doc`：`{ "kind": "test-spec", "workItem": "…", "confirmed": true, "confirmedBy": "<负责人>", "spec": { "steps": [ … ] } }`；测试 bot 只在这些都满足时用它：**母舰记的作者**在 `authors` 名单里（不信内容里的自称）、`workItem` 对得上、`confirmed` 是 `true` 且写了 `confirmedBy`、规格里每一步访问的地址都和被测环境同一个来源（不能让测试 bot 去访问别处）。没有确认 → 不用（回内置冒烟）；有但不合格 → 交 `human` 并写明原因。

```json
"test": { "specFromMothership": { "authors": ["<测试用例助手的 bot id>"] } }
```

### 和同机别的服务抢内存：启动闸门和守卫

同机有别的服务（比如有发版内存余量检查的）时，这几个服务只要在跑就可能让余量不够。所以：

- 每个服务的入口 `relay-run.sh` 先过 `relay-gate-check.sh`（fail closed），不通过就以退出码 75 退出（systemd 不会反复重启它）。**条件按角色区分**：合并 / 部署 / 审核闸门只在 ① 有 `/etc/relay-bots/hold` 文件 ② `gate.env` 里要求在跑的单元没在跑 ③ 有匹配的进程（发版 / 升级脚本）④ 同机服务暂停接单（发版会暂停）⑤ 可用内存不够 时不跑——**同机服务在干活（running≥1）时它们照常跑**，否则返工那一圈（合并、部署正好要跑）会卡住；测试 bot（Chromium 吃内存）另外在同机服务正在干活或状态读不到时也让路。条件写在 `/etc/relay-bots/gate.env`（样例在 `deploy/config/gate.env.example`；都不配 = 只看 hold 文件和内存）。
- `relay-guard.service`（root，常驻）每 3 秒对**每个角色**各过一次它自己的闸门：不通过就只停那个角色（`--no-block`，并行停）；条件恢复并连续通过 120 秒后只把它**自动再启动**（人手动 `stop` 过的不会被拉起）。**重启只由守卫负责**（单元里 `RestartPreventExitStatus=75`，systemd 不会和它抢）：服务自己以 75 退出后停在 `failed`、或撞到 systemd 的启动次数上限（`start-limit-hit`）时，守卫同样把它当成「守卫停掉的」，闸门连续通过后 `reset-failed` + `start`；人手动 `stop` 的单元是 `inactive`，不是 `failed`，不会被拉起。
- **发版 / 维护窗口**：`bash relay-upgrade.sh hold on`（放 hold，给原本在跑的角色记上标记，再停掉全部）→ 做事 → `bash relay-upgrade.sh hold off`（守卫条件通过后把原本在跑的角色自动再起，原本没跑的不会拉；也可以 `start`）。就算忘了，守卫在条件出现后 ≤ 3 秒也会停。
- 正在跑的交接被停掉时：母舰的交接超时会改派 / 转人，不会丢；部署中的流水线运行在云效那边会继续跑完，再次交接时会重新触发。

资源上限（`deploy/systemd/*.service`）：合并 / 部署 / 审核闸门各 `MemoryMax` 160～192 MB，测试 bot 1000 MB（含 Chromium），`OOMScoreAdjust` 偏高（超了先杀这几个）。沙箱：`NoNewPrivileges`、`ProtectSystem=strict`、`ProtectHome`、`PrivateTmp`、`UMask=0077`，除测试 bot 外还有 `PrivateDevices`、`RestrictNamespaces`、`RestrictAddressFamilies`。

### 部署 bot：真流水线、运行时选分支、部署后核对

```json
"envs": { "test-env": {
  "flow": { "pipelineId": "123456", "branches": { "https://codeup.aliyun.com/<组织 ID>/<仓库>.git": "test" } },
  "verify": { "url": "https://<测试环境>/version", "waitMs": 120000 }
} }
```

- `flow.branches`：运行时选分支（云效 `runningBranchs`，键 = 流水线代码源的仓库地址）。**只能是测试分支**：写 `main` / `master` / 发布分支名，配置直接被拒。不写就用流水线里配置的默认分支。
- `verify`：流水线成功后，反复 `GET` 这个地址（返回 `{"sha"|"commit"|"version": "<提交>"}`，每 5 秒一次，最多 `waitMs`），直到等于这次的合并提交；一直对不上 → `failed` / `infra`（部署的不是这个提交：流水线部署了分支头，而分支头在合并后又动了，或服务没重启成功）。
- 测试 bot 的 `versionPath` 同样接受 `sha` / `commit` / `version` 三种键。

## 开发

```bash
pnpm test         # vitest，含假母舰；真浏览器用例在本机有 Chromium 时才跑（或设 RELAY_TEST_CHROMIUM 指到可执行文件）
pnpm typecheck    # tsc --noEmit
pnpm build        # 编译到 lib/
```

## 已知限制

- 交接被认领（`in_progress`）后 bot 进程崩溃：这条交接不会自己回到 `routed`，要靠母舰的超时改派 / 转人。
- 产物写入没有幂等键：交产物成功但推进交接失败时，重试只会重试推进，不会重复交产物；进程在两步之间崩溃才会留下孤儿产物（最新版本为准，规则取最新）。
- 测试 bot 读的是 `specRoot` 目录里当前的规格文件，不是被测提交里的那一份。
- Codeup / Codeup Flow 适配器只对着假的云效服务测过，没有对真实云效验证过（见[接 Codeup](#接-codeup--codeup-flow)）。
