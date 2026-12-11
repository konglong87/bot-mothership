# 仓库交付卡：接入新仓库不再登录主机改 JSON（方案）

状态：**方案，待审**。本阶段只写方案，没有改代码、没有推送、没有碰主机。

## 0. 一句话

母舰给每个仓库存一张「交付卡」（测试分支、测试环境、怎么部署、部署后去哪核对版本、测试环境地址、Codeup 仓库标识）。
relay-bots 的三个服务（merge / deploy / test）从母舰**读**卡，热更新，不用重启，也不用改 `/etc/relay-bots/*.json`。
改卡有两种入口：对 bot 基座的「交付助手」说话，或者在母舰后台填表。两种入口都只能产生**草稿**。
草稿先自动做只读校验，再由负责人确认才生效。每次改动都写审计，可以一键回到上一版。
**令牌只留在主机文件里，不进卡，也不进对话。真实配置只在母舰数据库和主机上，永远不进开源仓库（§13）。自然语言永远不能直接驱动部署。**

---

## 1. 现状和问题

接入一个新仓库，现在要改四处：

| 位置 | 字段 | 谁读 |
|---|---|---|
| 主机 `/etc/relay-bots/merge.json` | `merge.repos.<repo>.testBranch`、`repositoryId` / `projectId` | relay-merge |
| 主机 `/etc/relay-bots/deploy.json` | `deploy.repos.<repo>.env`；`deploy.envs.<env>.flow.pipelineId`、`flow.branches`（流水线代码源地址 → 分支）、`verify.url` / `waitMs`、或者 `command` | relay-deploy |
| 主机 `/etc/relay-bots/test.json` | `test.repos.<repo>.env` / `specRoot`；`test.envs.<env>.baseUrl` / `versionPath` | relay-test |
| 母舰后台「接力设置」（`system_settings` 的 `relay.repos`） | `enabled`、`testBranch`、`env`、关卡、轮数、负责人 | 母舰接力引擎 |

痛点：

1. 要登录主机，改三个 root 才能写的文件，还要重启服务（`relay-upgrade.sh restart`）。
2. **同一个值要写两遍**：`testBranch` 和 `env` 在母舰「接力设置」和主机 JSON 里各有一份，两边对不上时，relay-bots 会报 `BRANCH_MISMATCH`，或者报「交接里的环境和本机配置的不一致」（`roles/merge.ts`、`roles/deploy.ts`、`roles/test.ts`）。
3. 写错了，要等真跑起来才知道，例如流水线代码源地址写错，运行时选分支就不生效。现在只有 `relay-bot check --online` 能提前查，而它要在主机上手工跑。

---

## 2. 设计总览

```
 入口 a：bot 基座「交付助手」（hosted）              入口 b：母舰后台「仓库交付设置」表单
   人说：「demo-app 测试分支 dev-test，流水线 123456…」         管理员填表 / 粘贴 JSON 导入
   bot 调 MCP 工具 delivery_card_draft（带人的原话）             POST /delivery-cards/:repo/drafts
            │                                                          │
            └───────────────────────┬──────────────────────────────────┘
                                    ▼
                    母舰：草稿 rN（draft）——静态校验——→ checking
                                    │  只读在线校验任务
                                    ▼
              relay-merge / relay-deploy / relay-test（在主机上，用主机上的令牌）
              只读检查 Codeup 仓库、测试分支、流水线、核对版本的网址、测试环境
                                    │  回传检查结果（只能回传结果，改不了卡）
                                    ▼
                母舰：ready（全部通过）/ failed（有挡路项）
                                    │  通知负责人（后台待办 + 钉钉）
                                    ▼
                负责人在后台（第二期也可以在钉钉）点「确认生效」→ active（上一版变 retired）
                                    │
                                    ▼
         relay-bots 每 30 秒拉一次（ETag），拉到新版本就换用；正在跑的交接仍用开始时那一版
```

---

## 3. 卡的字段（schema）

一个仓库一张卡，卡有多个版本（`rev` 从 1 开始，只增不改）。下面是**卡的内容**（`content`），用 zod 定义，两个包各放一份，由测试保证两份一致（做法见 §11）：

```ts
DeliveryCardContent = strictObject({
  /** 仓库名 = MR 产物里的 repo（Codeup 路径，如 acme/demo-app）。和卡的主键一致。 */
  repo: string /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/，不能含 ".."

  /** 合并进哪个测试分支。不能是正式分支（沿用 relay-bots 的 DEFAULT_PROTECTED_BRANCHES，再加主机 merge.protectedBranches）。 */
  testBranch: string（isSafeBranchName）

  /** 测试环境名，也是环境锁的名字。不能像正式环境（looksLikeProd）。 */
  env: string /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

  /** 合并 bot 接 Codeup 用；都不写就按「组织 ID/仓库路径」去查（和现在一样）。 */
  codeup?: { repositoryId?: string, projectId?: number }

  /** 怎么部署：二选一。 */
  deploy:
    | { kind: 'flow',
        pipelineId: string /^\d+$/,
        /** 流水线代码源的仓库地址，运行时把它切到 testBranch（即现在的 flow.branches 的键）。
            不写 = 运行时不切分支（用流水线的默认分支）；在线校验会读流水线的代码源，默认分支不是测试分支就挡路，并列出代码源让人选。 */
        sourceUrl?: string（不能带用户名密码）,
        versionVar?: string /^[A-Za-z_][A-Za-z0-9_]*$/（默认 RELAY_VERSION）,
        timeoutMs?: int 60_000..3_600_000 }
    | { kind: 'command',
        /** 只能填主机 deploy.json 里 deploy.commands 已经登记过的命令名，不能填命令本身（理由见 §12 风险 2）。 */
        name: string /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/ }

  /** 部署后核对版本：反复 GET，返回 {sha|commit|version} 等于这次合并的提交才算部署成功。 */
  verify?: { url: http(s) URL, waitMs?: int 0..1_800_000 }

  /** 测试 bot 去哪测。 */
  test: { baseUrl: http(s) URL, versionPath?: string（以 / 开头） }

  /** 负责人：确认这张卡的人（母舰 people 里已有的人）。不写 = 用接力设置里的 people.lead，再没有就只有管理员能确认。 */
  owner?: string（SAFE_ID）

  /** 给人看的备注。 */
  note?: string ≤ 300 字
})
```

**明确不进卡**（只在主机 JSON 里）：

- 母舰地址和服务令牌。
- 云效令牌（`tokenFile` / `tokenEnv`）、接入点 `baseUrl`、`organizationId`。
- `stateDir`、`browser`、`specRoot`、`specFromMothership`、`extraEnvs`、`runUrlTemplate`、归类规则、`pollMs`。
- `command` 的真实命令行和 `cwd`。

理由：这些要么是密钥，要么决定「令牌发到哪台机器」，要么能在主机上执行任意东西。卡的 schema 用 `strictObject`，多出任何字段都整份拒绝。另外：字段名里有 `token` / `secret` / `password` 的，或者值看起来像令牌的（`mss_`、`mst_`、`msa_`、`pt-` 开头，或者 URL 里带用户名密码），一律拒绝。

**每个版本的元数据**（不属于内容）：

| 字段 | 说明 |
|---|---|
| `repo`、`rev` | 主键 |
| `status` | `draft` → `checking` → `ready` \| `failed` → `active` → `retired`；另有 `rejected`、`superseded`（见 §4.2） |
| `baseRev` | 这份草稿是在哪个 active 版本上改的（没有 = 第一次建卡） |
| `author` | `{kind: person\|bot\|admin, id}` |
| `via` | `admin_form` \| `mcp` \| `import` \| `rollback` |
| `instructor` | 走 bot 时，指导 bot 的那个人（必填） |
| `sources` | 走 bot 时，每个字段对应的人的原话（见 §6.3） |
| `checks` | 校验结果：`[{id, role: mothership\|merge\|deploy\|test, level: block\|warn\|info, ok, text, at}]` |
| `createdAt`、`decidedBy`、`decidedAt`、`decidedVia`、`onBehalfOf`、`reason` | 谁、什么时候、经什么渠道确认或驳回；代人确认时记下替谁确认 |

---

## 4. 存储和迁移

### 4.1 迁移 21（实现时 0.9.0 的团队记忆已经占了 20，所以接在 20 后面）

```sql
-- 0.9.1：仓库交付卡。每行是一张卡的一个版本，版本只增不改。
CREATE TABLE delivery_cards (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,   -- 全局递增，服务端拉卡的 ETag 用它
  repo TEXT NOT NULL,
  rev INTEGER NOT NULL,
  status TEXT NOT NULL,
  base_rev INTEGER,
  content_json TEXT NOT NULL,
  meta_json TEXT NOT NULL,                 -- author / via / instructor / sources / checks / decided*
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (repo, rev)
);
-- 每个仓库最多一个生效版本、最多一个没走完的草稿
CREATE UNIQUE INDEX idx_delivery_cards_active ON delivery_cards (repo) WHERE status = 'active';
CREATE UNIQUE INDEX idx_delivery_cards_open ON delivery_cards (repo) WHERE status IN ('draft', 'checking', 'ready', 'failed');
CREATE INDEX idx_delivery_cards_updated ON delivery_cards (updated_at);
```

- 状态变化一律「比较后写入」：`UPDATE … WHERE repo=? AND rev=? AND status=?`，影响行数是 0 就当冲突处理。再加上两个唯一索引，并发时不会出现两个 active。
- ETag = 所有 `active` 行里最大的 `updated_at` 和 `seq` 的组合。`active` / `retired` 一变化，`updated_at` 就会变。

### 4.2 状态机

```
draft ──静态校验过──▶ checking ──在线校验全部回来──▶ ready（没有挡路项）──确认──▶ active ──有新版本生效──▶ retired
  │                     │                          └▶ failed（有挡路项；可以「重新校验」回到 checking）
  │                     └─ 在线校验 3 分钟没回齐 → 缺的检查项记成「未核对」（挡路）→ failed
  ├─ 静态校验不过：直接拒绝，不入库（返回问题清单）
  ├─ 同一个仓库来了新草稿 → 旧草稿 superseded
  ├─ 负责人驳回 → rejected
  └─ 确认时发现 active 已经不是 baseRev → 409 CARD_CONFLICT（要在新的 active 上重新起草）
```

**回滚**：「回到上一版」不改历史。它把上一个 `retired` 版本的内容复制成新的 `rev`（`via=rollback`），**直接**变 `active`。
回滚要有确认权限，这一点和确认一样；但不用等校验。原因是回滚就是为了救急，而且那份内容以前已经校验过、确认过。
回滚生效后，在后台照样跑一遍在线校验；不过就在卡上标红，并通知负责人，但不会再自动回滚。

### 4.3 升级时的迁移和导入

- 迁移 21 只建表，不导入任何数据。卡表是空的时候，relay-bots 和母舰的行为**和 0.8.1 完全一样**：relay-bots 用主机 JSON，母舰用「接力设置」。
- 导入现有的仓库（一次性，可以重复做）：
  1. 主机上运行 `relay-bot card export --config merge.json --config deploy.json --config test.json`，只读三个文件，按仓库合成卡的内容，打印成 JSON，不连母舰、不带令牌。
  2. 管理员在后台「仓库交付设置 → 导入」里粘贴这份 JSON，每个仓库生成一份草稿（`via=import`），接下来照常校验、确认。
  3. 卡生效后，主机 JSON 里对应仓库的段**可以留着**当兜底（见 §5.3），以后想删再删，不急。
- 「接力设置」里的 `testBranch` / `env`：仓库有生效的卡时，母舰接力引擎改读卡上的值（见 §5.4），后台表单里这两项变成只读，并标出「来自交付卡 r3」。

### 4.4 降级注意

`MIGRATIONS` 有保护：数据库版本比代码新时，母舰拒绝启动。所以**升到 0.9.1 以后，不能直接换回 0.8.x**。
升级前要先备份数据库，要回退时用这份备份。ECS 上的一键命令如果还没有备份这一步，就趁这次加上。这一点要写进 Release 说明。

---

## 5. relay-bots 怎么拉卡、热更新、兜底

### 5.1 轮询，不用 SSE

母舰现在没有服务端推送接口：`/v1/service/push` 在 0.7.x、0.8.x 都返回 404，主机上的 `push` 也是 `false`。为这一个功能加 SSE 不划算，因为卡一天也改不了几次。所以用轮询：

- `GET /v1/service/delivery-cards`，带 `If-None-Match`。没变就返回 304，没有正文。**默认每 30 秒一次**（`cards.pollMs`），三个服务各拉各的。
- 一个交接里引用的卡版本比手上的新（见 §5.5）时，**马上拉一次**，不等 30 秒。
- 母舰是旧版本（接口 404，或者 `/v1/service/info` 的 `features` 里没有 `delivery-cards`）时，就不再拉，只用主机 JSON，日志里只记一行。

### 5.2 热更新：每个交接开始时取一份快照

```
CardSource（新文件 src/cards.ts）
  ├─ 启动：先读 <stateDir>/cards.json（上次拉到的），再去母舰拉
  ├─ 拉到新版本：逐张做本机静态检查（§7 里 S1–S4 再查一遍，加上主机的 denyPipelineIds / pin）
  │     过了的放进快照；没过的那张丢掉，并记日志，这个仓库退回主机 JSON 的配置
  ├─ 写回 <stateDir>/cards.json（原子写，0600）
  └─ 拉失败（母舰挂了、超时、5xx）：保持上一份快照不动，每 30 秒照常重试
```

- 现在的 `buildHandler(config)` 只在启动时建一次。改成按「主机 JSON + 卡快照」合成「生效配置」，再建 handler，**按快照版本缓存**：版本不变就不重建。
- 框架 `process()` 开始处理一个交接时，取当时的 handler，整个交接都用它。**中途来了新版本，不影响正在跑的交接**，下一个交接才换新的。
- 卡里没有的东西（令牌、组织 ID、接入点）一直从主机 JSON 读。云效令牌本来就是每次请求现读文件，这一点不变。
- 部署 bot 现在按 `env` 找流水线（`d.envs[req.env]`），要改成按仓库找，这样两个仓库共用一个环境名也不会串配置。环境锁仍然按 `env`。

### 5.3 主机 JSON 和卡同时有时，谁说了算

| 情况 | 用哪个 |
|---|---|
| 仓库有生效的卡，卡也过了本机检查 | **用卡**（整份替换主机 JSON 里这个仓库的 repo / env 段） |
| 仓库没有卡，或者卡没过本机检查 | 用主机 JSON（兜底） |
| 主机 JSON 写了 `"cards": { "pin": ["acme/demo-app"] }` | **用主机 JSON**，不管卡（应急：卡出了问题，又一时进不了后台） |
| 主机 JSON 写了 `"cards": { "enabled": false }` | 整个服务不读卡，回到 0.8.1 的行为 |
| 母舰拉不到 | 用上一次拉到的快照（内存里的，或者 `cards.json`）；连快照都没有，就用主机 JSON |

不管用哪一边，**主机上的护栏都一直生效，卡改不掉**：

- 正式分支清单：内置的 + `merge.protectedBranches`。
- `looksLikeProd`。
- 新增的 `cards.denyPipelineIds`：正式环境流水线的编号清单，一次填好，以后不用再动。
- 令牌和接入点只认主机 JSON。
- 「新流水线要人逐个确认」，见下面的 §5.3.1。这一条不依赖禁用清单，清单没填也生效。

#### 5.3.1 新流水线：禁用清单没填时的默认安全做法（审定版）

总控定的规矩：用户没填 `denyPipelineIds` 之前，卡**不能**把流水线编号换成别的，除非这个编号已经在主机 JSON 里，或者已经由人确认过。下面的做法不用等用户先填清单，从第一天起就生效。填了清单以后也**不放松**，只是多挡一层。

1. **「已知流水线」**：relay-deploy 自己算，等于主机 `deploy.json` 里所有 `deploy.envs.*.flow.pipelineId`。这份清单只在主机上，不上报编号本身。
2. **在线校验 D8**：卡上的流水线在不在「已知流水线」里。relay-deploy 只回答在或不在，不把主机上的编号发给母舰。
3. **不在已知清单里 = 新流水线**。确认时，负责人必须在确认框里**把流水线编号再敲一遍**（`ackPipelineId`），和卡上的一字不差，母舰才收。光点「确认」会被拒绝（`PIPELINE_ACK_REQUIRED`）。
   - 母舰把这次逐个确认记在这个版本上：`pipelineAck = {pipelineId, by, at}`。
   - 审计里也记一条：`card.pipeline_ack`。
4. **拉卡时再核对一次**：relay-deploy 拉到卡以后，本机核对。卡上的流水线不是「已知」的，并且这个版本上没有针对**同一个编号**的 `pipelineAck`，就不用这张卡，这个仓库退回主机 JSON，日志里记 `card.rejected_local`。
5. **禁用清单**里的编号，有逐个确认也不行。本机拒绝，D2 校验也挡。
6. **回滚**：复制旧版本内容时，连同旧版本的 `pipelineAck` 一起复制。那个编号当时已经由人确认过。
7. **剩下的风险**：`pipelineAck` 是母舰写的，母舰本身出了问题，这一层就挡不住。不过所有入口都要经过母舰和人工确认，这和整个设计的信任边界一致。最牢靠的办法仍然是 §12 里说的：部署令牌在云效里只授权测试流水线。

### 5.4 母舰这一侧

- 接力引擎取 `testBranch` / `env` 时（`relay.ts` 里的 `relayRepos`）：仓库有 active 的卡，就用卡上的值；没有就用「接力设置」，和现在一样。这样**母舰和 relay-bots 都从同一张卡取值**，`BRANCH_MISMATCH` 这类问题从根上消失。
- 「接力设置」只管怎么跑：开关、关卡、轮数、负责人、提醒、无人值守。交付卡只管往哪里合、往哪里部署、去哪里测。两边分开，不重复。

### 5.5 交接上标卡的版本（第三期，见 §10）

母舰开交接时，在 `relay` 信息里多写一个 `cardRev`。relay-bots 看到快照比它旧，就马上拉一次；拉不到，就按 infra 失败如实上报（「读不到交付卡 r5」），不猜。

在这之前（第一、二期）有一个简单的护栏：部署 bot 核对合并产物的 `targetBranch` 是不是等于卡上的 `testBranch`。不相等就失败，原因写「交付卡在合并之后改了测试分支，请重新走一遍」。

---

## 6. 自然语言入口：走母舰 MCP 工具，不另装 skill

### 6.1 选哪条路

| | bot 基座的 hosted bot 加 skill | **母舰 MCP 工具（推荐）** |
|---|---|---|
| 翻译成结构化字段 | bot 的模型 | bot 的模型（一样） |
| 校验、问「缺什么」 | 写在 skill 里，靠提示词 | **母舰服务端强制**（schema、原话核对、缺字段返回 `ASK_HUMAN`） |
| 安装 | 每个 bot 都要装 skill，改了要重装 | 不用装：母舰在 MCP 说明里下发提示，再用 `delivery_card_guide` 读完整指引，和 0.8.1 的 `req_gate_guide` 一样 |
| 谁都能接 | 只有装了 skill 的 bot | 任何 hosted / local bot；external 看不到 |

所以**翻译由 bot 的模型做，规矩由母舰兜底**。bot 基座上建一个专门的「交付助手」（hosted），「关于」里只写一句身份说明就够了，做事步骤都从 `delivery_card_guide` 读。

关于「写进 bot 的『关于』或者 soul md」：「关于」可以用来放这个仓库的常用信息，方便 bot 记住。但它**本身不会生效**：bot 读到以后，还是要调 `delivery_card_draft` 交草稿，再走校验和人工确认。后台显示的卡才是唯一的依据。这样保证「自然语言永远不直接驱动部署」。

### 6.2 MCP 工具（只在配置 `deliveryCards.mcp` 打开时注册，默认关；`DENIED_TOOLS.external` 加上这三个）

| 工具 | 做什么 |
|---|---|
| `delivery_card_guide {}` | 读指引：要问哪些字段、每个字段要附上人的原话、遇到歧义怎么问、哪些事 bot 不能做 |
| `delivery_card_get {repo}` | 读这个仓库现在生效的卡、没走完的草稿和它的校验结果（只读；没有任何令牌） |
| `delivery_card_draft {repo, content, instructor, sources, baseRev?}` | 交草稿。返回 `{rev, status}`；有问题时返回 `{error: 'ASK_HUMAN', questions: [...]}`，或者返回静态校验的问题清单 |

**没有确认工具、没有回滚工具、没有改主机的工具。** 服务端就不提供这些，所以不只是靠提示词管住。

### 6.3 不能猜：每个关键字段都要有人的原话

- `sources` 的格式是 `{ "<字段路径>": "人的原话" }`，例如 `{"deploy.pipelineId": "流水线用 123456"}`。
- 关键字段（`testBranch`、`env`、`deploy.*`、`verify.url`、`test.baseUrl`）**必须有原话**，而且字段的值要能在原话里找到：数字、分支名、网址逐字出现（复用 `vendor/req-gate` 的 `squash` / `quoteFinder`）。缺原话或者对不上，就返回 `ASK_HUMAN`，列出要问人的字段。草稿不入库。
- 有歧义时**一定要回问，不能自己选**。母舰返回的 `questions` 举例：
  - 「流水线 123456 有两个代码源（A、B），运行时要切哪一个？」（在线校验发现以后，写进校验结果里）
  - 「你说的『测试环境』是 acme-test 还是 test？」（`env` 的原话里有两个候选）
  - 「没说核对版本的网址，要不要核对？」（`verify` 可以不填，但必须问过；人说「不用」也要附原话）
- 非关键字段（`note`、`timeoutMs`）可以没有原话，确认页上会标出「bot 推断，人没说过」。
- 和需求门禁一样，对话是 bot 自己交上来的，理论上可以伪造。所以确认页上会把每个字段的原话逐条列出来给负责人看，最后靠人把关。

### 6.4 交付助手的典型对话

```
人：demo-app 接一下，测试分支 dev-test，部署用流水线 123456，部署完看 https://test.example.com/version，测试地址 https://test.example.com
bot：（调 delivery_card_get，确认这个仓库还没有卡）
bot：（调 delivery_card_draft）→ ASK_HUMAN：env 没说
bot：测试环境叫什么名字？（同一个环境一次只部署一个工作项，名字用来排队）
人：acme-test
bot：（再调 delivery_card_draft）→ r1，正在校验
     ……大约 1 分钟后（bot 下一次调 delivery_card_get）……
bot：r1 校验结果：✓ 流水线可读，名字是「acme 测试环境」；✓ 测试分支 dev-test 存在；✓ 核对版本的网址能打开；
     ✗ 流水线有两个代码源，要选一个。请问运行时要把哪个仓库切到 dev-test？
```

---

## 7. 校验清单

挡路项（block）有一项没过，就不能确认。提醒项（warn）在确认页上标黄，不挡路。

| # | 谁查 | 查什么 | 级别 |
|---|---|---|---|
| S1 | 母舰（提交时） | schema 合法；没有多余字段；不像令牌、URL 里没有用户名密码 | 拒收 |
| S2 | 母舰 | `testBranch` 名字合法，而且不是正式分支（和 relay-bots 用同一份清单） | 拒收 |
| S3 | 母舰 | `env` 不像正式环境（同一个 `looksLikeProd`） | 拒收 |
| S4 | 母舰 | 网址只能是 http(s)；不能是阿里云元数据地址（`100.100.100.200`）或者链路本地地址（`169.254.*`） | 拒收 |
| S5 | 母舰 | 走 bot 时，关键字段要有原话，并且对得上（§6.3） | `ASK_HUMAN` |
| S6 | 母舰 | 别的仓库的生效卡也用了同一个 `env`，但流水线或地址不一样 | warn |
| S7 | 母舰 | 和当前生效版本相比，改了 `deploy.pipelineId` / `testBranch` / `env`：确认页上标「高风险改动」 | warn |
| M1 | relay-merge（只读） | 用合并令牌读得到这个 Codeup 仓库（`repositoryId`，或者按路径查） | block |
| M2 | relay-merge | 测试分支在仓库里存在（`GetBranch`） | block |
| M3 | relay-merge | 合并请求列表可读（等于现在的 `check --online`） | block |
| D1 | relay-deploy（只读） | 流水线存在，用部署令牌读得到（`GetPipeline` / `ListPipelineRuns`） | block |
| D2 | relay-deploy | 流水线**名字**不像正式环境（`looksLikeProd`），而且编号不在主机的 `cards.denyPipelineIds` 里 | block |
| D3 | relay-deploy | `sourceUrl` 在流水线的代码源里。没写 `sourceUrl` 时：只有一个代码源、而且它的默认分支就是测试分支 → 过；否则挡路，并在结果里列出代码源让人选（**实现时改了：不自动补，卡的内容只能由人改**） | block |
| D4 | relay-deploy | 流水线代码源的默认分支是正式分支，而卡上没有 `sourceUrl`（等于运行时不切分支，会部署 main） | block |
| D5 | relay-deploy | 「令牌能运行这条流水线」：**只读检查做不到**（云效没有试运行接口，触发就是真跑）。标「未核对，第一次真跑时才知道」 | warn |
| D6 | relay-deploy | `deploy.kind=command` 时，命令名在主机的 `deploy.commands` 里 | block |
| D7 | relay-deploy | `verify.url` 能打开：2xx，返回 JSON，并且有 `sha` / `commit` / `version` 字段（值是什么不管） | block |
| T1 | relay-test（只读） | `test.baseUrl` 能打开（2xx / 3xx） | block |
| T2 | relay-test | 写了 `versionPath`：能打开，并且返回带 sha 的 JSON | block |
| D8 | relay-deploy | 流水线在不在主机 deploy.json 的「已知流水线」里（只回答在或不在，不上报主机上的编号）。不在 = 新流水线，确认时要把编号再敲一遍（§5.3.1） | info（确认时强制） |
| X1 | 母舰 | 某个角色的服务 3 分钟没回结果（服务不在线）：它负责的检查项都记成「未核对」 | block |

在线校验**一律在主机上的 relay-bots 里做**，不在母舰里做。原因有三个：

1. 云效令牌只在主机文件里，母舰拿不到，也不应该拿到。
2. `verify.url` 常常是 `http://127.0.0.1:<端口>/version` 这种主机本地地址，而母舰跑在 Docker 里，打不开它。
3. 母舰不去请求草稿里的任意网址，就不会被拿来当跳板（SSRF）。relay-bots 本来就要请求这些网址。

**唯一一次写入**：relay-bots 把校验结果交回母舰（`POST /v1/service/delivery-card-checks`）。它只能交 `checking` 状态的草稿、只能交自己那个角色的检查项，**改不了卡的内容和状态**。所以「服务令牌对卡只读」这条仍然成立，交结果是一个窄的例外，这里写明。

---

## 8. 接口和权限

### 8.1 管理 API（管理员令牌，后台用）

仓库名里有斜杠，所以仓库名一律放在查询参数或请求体里，不放在路径里。这样不会和 `revs/…` 这样的路径段混在一起。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/delivery-cards` | 所有仓库：生效版本、没走完的草稿、负责人 |
| GET | `/delivery-cards/repo?repo=` | 一个仓库：生效版本、草稿和校验结果、历史版本列表 |
| GET | `/delivery-cards/rev?repo=&rev=` | 某个版本全文，加上和它的 baseRev 逐字段的差异 |
| POST | `/delivery-cards/drafts` | `{repo, content, baseRev?, reason?}` 建草稿 |
| POST | `/delivery-cards/recheck` | `{repo, rev}` 重新校验（`failed` → `checking`） |
| POST | `/delivery-cards/confirm` | `{repo, rev, reason?, ackPipelineId?}` 确认生效。代别人确认时，理由至少 5 个字；新流水线要把 `ackPipelineId` 再敲一遍（§5.3.1） |
| POST | `/delivery-cards/reject` | `{repo, rev, reason}` 驳回 |
| POST | `/delivery-cards/rollback` | `{repo, toRev?, reason}` 回到上一版（不写 `toRev` 就是上一个 retired 版本） |
| POST | `/delivery-cards/import` | `{cards: [...]}` 批量建草稿 |

错误码：
- `CARD_CONFLICT`（409）：baseRev 过时了。
- `CARD_NOT_READY`（409）：还没通过校验。
- `CARD_BAD_CONTENT`（400）：附问题清单。
- `PIPELINE_ACK_REQUIRED`（409）。
- `REASON_REQUIRED`（400）。
- `CARD_NOT_FOUND`（404）。

### 8.2 服务 API（服务令牌）

| 方法 | 路径 | 谁能用 |
|---|---|---|
| GET | `/v1/service/delivery-cards` | 令牌的 roles 里有 merge / deploy / test 任何一个。返回 `{etag, cards: [{repo, rev, content, pipelineAck?}]}`，只含 active 的；支持 `If-None-Match` → 304 |
| GET | `/v1/service/delivery-cards/rev?repo=&rev=` | 同上；可以读任何非草稿版本（第三期给 `cardRev` 用） |
| GET | `/v1/service/delivery-card-checks?role=deploy` | 同上，只能看自己角色的待校验任务：`[{repo, rev, content}]` |
| POST | `/v1/service/delivery-card-checks` | 同上；`{repo, rev, role, items: [...]}`，只收 `checking` 状态的草稿，并且 `role` 要在令牌的 roles 里 |

**不用发新令牌，也不用加新能力**：现在 relay-merge / relay-deploy / relay-test 的令牌已经带着各自的 role。`/v1/service/info` 的 `features` 里加上 `delivery-cards`。

### 8.3 权限一览

| 动作 | 管理员（后台） | 负责人（person） | hosted / local bot | external bot | 服务令牌 | 钉钉桥 |
|---|---|---|---|---|---|---|
| 读卡 | ✓ | ✓（后台） | ✓（`delivery_card_get`） | ✗ | ✓（只读） | ✗ |
| 写草稿 | ✓ | — | ✓（要有 instructor 和原话） | ✗ | ✗ | ✗ |
| 交校验结果 | ✗ | ✗ | ✗ | ✗ | ✓（只限自己角色、只限 checking） | ✗ |
| 确认 / 驳回 | ✓（代别人确认要写理由，至少 2 个字，审计记 onBehalfOf） | ✓（自己是这张卡的 owner，或者是接力设置里的 lead） | ✗ | ✗ | ✗ | 第二期：✓（代负责人，走 `relay-actions`） |
| 回滚 | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ |

**永远不能自动生效**：没有 auto 规则，「无人值守」也管不到这里。

### 8.4 审计

`card.draft`、`card.rejected_input`（静态校验不过，只记问题的种类，不记原文）、`card.check`、`card.ready`、`card.failed`、`card.confirm`、`card.reject`、`card.superseded`、`card.rollback`、`card.applied`（relay-bots 用上新版本时，由心跳带上来；见 §10 第三期）。每条都带 `before` / `after` 的版本号和差异。

### 8.5 通知

- 草稿进入 `ready` / `failed`：relay-events 加一个类型 `card.pending`（普通级别），收件人是负责人，正文写校验结果摘要，附上后台链接。钉钉桥按现有的方式把它推出去。
- 第一期钉钉只发**通知和链接**，到后台点确认。钉钉里的「确认 / 驳回」按钮要钉钉桥认识新的 `target.card`，放到第二期，需要先看钉钉桥的代码。
- 走 bot 的草稿，同时用现有的 `notify` 告诉写草稿的 bot 结果，bot 再转告人。

---

## 9. 和需求门禁（0.8.1）能不能共用一套

**能共用的，直接复用：**

1. 「不能猜」的做法：字段带人的原话，服务端逐字核对（`vendor/req-gate` 的 `squash`、`quoteFinder`）。
2. 下发指引的做法：MCP 说明里写一句提示，加一个 `*_guide` 工具，不用装 skill（`REQ_GATE_INSTRUCTIONS`、`req_gate_guide`）。
3. 确认的规矩：只有人能确认；管理员代确认要写理由，并在审计和页面上标「X 代 Y 确认」；永远不能自动放行；状态变化先比较再写入，防止并发出两个。
4. 后台的样式：`rg-diff`、`rg-quote` 改个前缀就能用。

**不建议做成一个通用的「草稿 → 校验 → 确认」引擎：**

| | 需求门禁 | 交付卡 |
|---|---|---|
| 挂在哪 | 工作项（文件存储，`GT-<工作项>-n` 关卡） | 仓库（SQLite，和工作项无关） |
| 谁校验 | 模型（检查员 bot，走交接） | 程序（母舰静态检查 + 主机 relay-bots 只读调用） |
| 生效后 | 需求被确认，然后去路由 | 配置被 relay-bots 拉走 |

两边只有流程的形状一样，存储、校验者、生效方式都不同。硬抽成一个通用框架，1～2 天内做不完，还会去碰 0.8.1 刚稳定下来的门禁代码。结论：**这次共用上面 4 点，不抽框架**。等出现第三个类似需求时再抽。卡也不借用 `GT-` 关卡（关卡是按工作项存的），只借用 relay-events 的通知通道。

---

## 10. 分期和工作量

| 期 | 内容 | 估计 |
|---|---|---|
| **第一期：卡能用、能确认、能回滚** | 母舰：迁移 21、`DeliveryCardStore`（状态机、比较后写入）、静态校验 S1–S7、管理 API、服务 API（读卡 + 校验任务 + 交结果）、接力引擎从卡读 testBranch/env、审计、`card.pending` 通知、后台「仓库交付设置」页（列表、表单、差异、确认、驳回、回滚、历史、导入）。relay-bots：`CardSource`（轮询、ETag、快照文件、兜底、pin、denyPipelineIds）、按快照合成配置、每个交接取一份 handler、部署按仓库找流水线、在线校验任务（M1–M3、D1–D7、T1–T2，复用 `onlineCheck` 的代码）、`relay-bot card export`。防泄漏：公开检查、私有检查脚本、`stateDir` 的 git 工作区检查（§13）。文档：README 加「交付卡」一节，`admin-ui/API.md` | **约 1.75 天** |
| **第二期：自然语言入口** | 母舰：三个 MCP 工具、原话核对 S5、`ASK_HUMAN`、指引文本、external 看不到这三个工具。bot 基座：建「交付助手」（hosted），「关于」写一句身份说明（**要动 bot 基座，等总控批准**） | **约 0.5 天** |
| 第三期（可选） | 交接带 `cardRev`；心跳带 `cardsRev`（后台显示「relay-deploy 已用上 r5」，要等母舰先支持新字段，因为心跳是严格校验，多一个字段旧母舰会拒绝）；钉钉按钮确认（要改钉钉桥） | 0.5～1 天 |

用户预期 1～2 天：**第一期加第二期大约 2.25 天**，到这里就能做到「说一句话或者填一张表，负责人确认，不碰主机」。第三期是锦上添花，可以晚做。
如果一定要压到 1.5 天以内，可以先不做「导入」（第一个仓库手工在后台填）和历史版本页（回滚只做「回到上一版」）。

**发版**：母舰和 relay-bots 一起升到 0.9.1（有新迁移、新功能），用 ECS 上现有的一键命令。
**先升母舰，再升 relay-bots**。反过来也安全：新 relay-bots 碰到旧母舰会得到 404，就只用主机 JSON。
升级后的第一件事：在主机上 `relay-bot card export`，在后台导入，确认。确认前后跑一遍试点，结果应该一模一样。

---

## 11. 测试计划

**母舰（vitest）**

- 迁移：在 19 版的数据库副本上升到 20，表和索引都在，老数据不变。
- 状态机：draft → checking → ready → active → retired；新草稿让旧草稿 superseded；驳回；baseRev 过时返回 409；回滚生成新版本并直接生效，然后跑校验，不过就标红；同时确认两份草稿，只有一份成功。
- 防泄漏：公开检查对放进去的真实形状的值（24 位十六进制、非 example 域名）会失败；`stateDir` 在 git 工作区里时拒绝写快照；私有检查脚本在清单缺失时失败，命中时不显示命中的词，并且会扫到提交说明。
- 静态校验：每个正式分支名都被拒（**测试读取 relay-bots 的 `DEFAULT_PROTECTED_BRANCHES` 和 `looksLikeProd` 的源码，和母舰里的那份做对比**，做法和 `req-gate-vendor.spec.ts` 一样）；像令牌的值、URL 带用户名密码、元数据地址、多余字段都被拒。
- 权限：bot 调不到确认；external 看不到三个工具，直接调用也被拒；服务令牌改不了内容；只能交自己角色的检查项；只能交 checking 状态的草稿；不是负责人的人确认返回 403；管理员代确认没写理由返回 400。
- 服务 API：ETag / 304；只返回 active；读历史版本。
- 校验超时：某个角色 3 分钟没回，记成「未核对」，草稿变 failed。
- 接力引擎：有卡时用卡上的 testBranch/env，没卡时和 0.8.1 一样（老测试全部原样通过）。
- MCP：关键字段没有原话 → `ASK_HUMAN`；原话里找不到这个值 → `ASK_HUMAN`；有原话 → 建出草稿。
- 后台页面（`admin-ui/tests/*.spec.mjs`）：表单校验、差异高亮、高风险改动标红、「bot 推断」标出来、代人确认显示「X 代 Y」。

**relay-bots（vitest，用假母舰和假云效）**

- 合成配置：卡优先；pin 的仓库用主机 JSON；卡过不了本机检查（正式分支、`denyPipelineIds`）就丢掉这张卡，退回主机 JSON；`cards.enabled=false` 时完全不读卡。
- 热更新：交接 A 跑到一半时卡更新了，A 仍然用旧配置，下一个交接 B 用新配置；没变化时不重建 handler。
- 兜底：母舰 500 / 超时就保持上一份；重启后从 `cards.json` 恢复；旧母舰返回 404，只用主机 JSON，日志只记一行。
- 在线校验：流水线名字像正式环境 → 挡路；默认分支是 main 而且没有 sourceUrl → 挡路；只有一个代码源且默认分支是测试分支 → 过；有两个 → 挡路；verify 地址打不开 → 挡路；令牌 403 → 挡路，原因写「令牌无效或权限不够」；整个过程中假云效**没有收到任何非 GET 请求**。
- 部署：合并产物的 targetBranch 和卡上的不一样 → 失败。
- `card export`：用现在主机上那三份 JSON 的形状，导出的卡内容正确，而且没有令牌相关字段。

**演练（`examples/relay-drill`）**：加一个场景 J，只靠后台的卡接入一个新仓库，全程不改 JSON，顺向跑通。再加一个场景 K：链路跑到一半时改卡，正在跑的交接不受影响。

**线上验收（第一期发版后，人在回路里）**

1. 导入线上那三份 JSON，在后台确认，再跑一遍试点：结果和 0.8.1 一致。
2. 在后台把 `verify.url` 改成一个错的地址：校验挡住，确认按钮是灰的。
3. 回滚：一键回到上一版，relay-deploy 在 30 秒内用上。全程没有登录主机。

---

## 12. 风险

1. **误填正式流水线**（最大的风险）。这里一共有六道防线：
   - D2：流水线名字像正式环境就挡。
   - D2：主机的 `denyPipelineIds`。
   - D4：默认分支是正式分支，又没有切分支，就挡。
   - S2：测试分支不能是正式分支。
   - S7：确认页把流水线改动标成高风险。
   - 人工确认。

   剩下的漏洞：一条名字普通、又允许运行时切分支的正式流水线，前三道都挡不住。所以：
   - **请用户把正式流水线的编号填进 `denyPipelineIds`**，只需要填一次。
   - **最牢靠的办法**：部署 bot 用的云效令牌，在云效里只授权测试流水线。这样写错了，云效也会拒绝。
   - 流水线自己的义务不变：只部署 `RELAY_VERSION` 这个提交。
2. **令牌**：
   - 令牌不进卡，schema 里没有这个字段，像令牌的值也会被拒。
   - 卡**不能改**云效接入点和组织 ID。否则改一下接入点，就能把令牌发到别人的机器上。
   - 部署方式是 `command` 时，卡只能填主机上登记过的命令名，否则改卡就等于在主机上执行任意命令。
   - 不支持 `extraEnvs`，避免往流水线里塞东西。
   - 核对版本、打开测试地址这些请求，都不带任何令牌。
3. **并发修改**：
   - 一个仓库只能有一份没走完的草稿。
   - 确认时检查 baseRev，不对就返回 409，要重新起草。
   - 两个唯一索引加上比较后写入，保证同一时刻只有一个生效版本。
   - relay-bots 每个交接用一份固定的快照，中途换版本不影响它。
4. **母舰挂了**：relay-bots 继续用上一份快照（内存里的或者文件里的）。母舰以外的服务（例如 auto-fix）不读卡，完全不受影响。不过接力本来就要母舰派交接，母舰挂着时也没有交接可做，所以这一条主要是保证母舰恢复时不会读到空配置。
5. **bot 理解错了**：关键字段必须有人的原话，有歧义就回问，确认页逐条列出原话，最后由人确认。bot 没有确认工具。
6. **母舰降级**：迁移 21 之后不能直接换回 0.9.0 或更早（§4.4），要用升级前的备份。
7. **两份清单不一致**：正式分支清单和 `looksLikeProd` 在两个包里各有一份，用测试保证它们一样（§11）。
8. **在线校验的真实接口形状**：`GetPipeline` 返回的名字和代码源字段，现在的代码只对着假云效测过。第一期上线前，要在主机上用 `check --online` 对线上那条真实的测试流水线核对一次。只读，全部是 GET。
9. **真实配置泄漏进开源仓库**：见 §13。

---

## 13. 交付卡的数据怎样保证不进开源仓库

**硬规矩**：开源仓库里任何地方都不能出现以下内容，包括代码、测试、文档、例子、提交说明、Release 说明，拆开拼写也不行：

- 公司名、内部域名、人名；
- 云效的组织 ID，Codeup 的仓库 ID、项目 ID，流水线编号；
- 内部 IP 和端口。

真实配置只存在两个地方：

- 母舰数据库；
- 主机上，包括 `/etc/relay-bots/*.json` 和 relay-bots 的 `stateDir`。

仓库里只放代码、schema 和假数据。

### 13.1 存放的地方

- 卡只存在母舰的 SQLite 里。数据库在母舰的数据目录，也就是 Docker 数据卷里，不在任何仓库里。母舰**不提供**「把卡导出成仓库文件」或「提交到 git」这类功能。
- relay-bots 的快照 `cards.json` 放在 `stateDir` 里，线上是 `/var/lib/relay-bots/<角色>`，权限 0600。
  - 启动时先检查：`stateDir` 在某个 git 工作区里（往上能找到 `.git`），就拒绝写快照，并报错。这样在开发机上演练时，快照不会写进仓库目录。
  - `relay-bot card export --out <文件>` 也做同样的检查。默认只打印到标准输出，不写文件。
- 仓库的 `.gitignore` 加上 `.relay-bot/`、`cards.json`、`*.card.json`，作为兜底。

### 13.2 不走任何会进仓库的渠道

- 提交说明、Release 说明、市场索引（`market/`）、安装包都是从仓库生成的，不读母舰数据库，所以卡的内容进不去。
- 交付助手收到的人的原话（`sources`）存在母舰数据库里。bot 基座里「关于」的文字也只存在 bot 基座里。这两样都不进仓库。
- 仓库里的指引文本（`delivery_card_guide`）和 README，例子一律用假数据。
- 报问题、开 PR 时，不贴卡的 JSON、不贴母舰日志原文。需要举例时，用下面这套假数据。

### 13.3 统一的假数据

| 东西 | 假值 |
|---|---|
| 组织 | `acme` |
| 仓库 | `acme/demo-app`、`acme/shop-web` |
| 流水线编号 | `123456`、`123457` |
| 仓库 ID / 项目 ID | `1001` / `2001` |
| 网址 | `https://test.example.com`、`https://example.org` |
| 本机地址 | `http://127.0.0.1:<端口>`（文档里不写真实端口） |
| 人 | `alice`、`bob` |
| bot | `helper-bot` |
| 测试环境 | `acme-test` |

这份方案就是按这套写的。初稿里曾经用了线上的真实值，在推送前已经全部换掉，并改写了那次本地提交，所以初稿从来没有离开过本机。

### 13.4 两层自动检查

**第一层：仓库里的公开检查。** 用 vitest 写，CI 里也跑。它不需要知道任何真实值：

- 扫描交付卡相关的源码、测试、文档、例子和后台页面。
- `pipelineId`、`repositoryId`、`projectId`、`organizationId` 这些字段的值，只认上表里的假值。
- 网址的主机只认 `example.com` / `example.org` 及其子域名、`localhost`、`127.0.0.1`。
- 出现 24 位十六进制、形状像云效组织 ID 的字符串，就失败。

**第二层：开发机上的私有检查。** 清单不进仓库：

- 真实的敏感词（公司名、内部域名、人名、真实编号）放在开发机的 `~/.config/bot-mothership/deny-words.txt`（也读需求门禁的 `~/.config/req-gate/forbidden-words.txt`）。这个文件在仓库外，权限 0600。
- 仓库里只放脚本 `scripts/leak-check.mjs`。它扫描**所有待推送的提交**，包括每个提交的改动和提交说明，不只看最新的一版。
- 发现敏感词就失败。输出只报文件和行号，不显示命中的词。
- 装成本机的 `pre-push` 钩子（本机 `core.hooksPath` 设置）。ECS 上的一键发版命令，第一步也先跑它。
- 清单文件不存在时，脚本报错并失败，不会因为忘了配置就放行。

建好私有检查之后，先对整个仓库历史跑一遍。如果有命中，要另外处理，不在本方案范围内。

---

## 14. 后台草图（沿用现有的 `panel` / `relay-field` / `badge` / `button` / `openDialog` 样式，和「接力设置」页放在同一个分组里）

**列表**

```
┌ 仓库交付设置 ─────────────────────────────────────────────────────────────┐
│ 每个仓库一张卡：往哪里合、怎么部署、去哪里测。改动先校验，负责人确认后生效，      │
│ relay-bots 30 秒内用上，不用登录主机。令牌只在主机上，不在这里。                 │
│                                                                            │
│ 仓库                  生效版本   草稿            负责人   relay-bots 已用上     │
│ acme/demo-app         r3 ✓      r4 待确认 ●     alice     r3（deploy、merge、test）│
│ acme/shop-web         —          r1 校验没过 ✗   —        只用主机 JSON          │
│ [ 新建卡 ]  [ 从 JSON 导入 ]                                                │
└────────────────────────────────────────────────────────────────────────────┘
```

**一个仓库（草稿待确认）**

```
┌ acme/demo-app ──────────────────────── [已生效 r3] [草稿 r4 · 待确认] ─┐
│ 字段            r3（生效中）              r4（草稿）                        │
│ 测试分支        dev-test                  dev-test                         │
│ 测试环境        acme-test               acme-test                      │
│ 部署方式        Flow 123456              Flow 123457  ⚠ 高风险改动         │
│ 代码源          …/demo-app.git            …/demo-app.git                   │
│ 核对版本        https://test.example.com/version（没变）                     │
│ 测试地址        https://…（没变）                                           │
│                                                                           │
│ 来源：交付助手 · 指示人 alice · 12-11 10:02                                 │
│   部署方式 ← 「流水线换成 123457」  ✓ 原话核对上了                           │
│                                                                           │
│ 校验（12-11 10:03）                                                        │
│   ✓ D1 流水线 123457 可读（名字「acme 测试 v2」）                          │
│   ✓ D2 名字不像正式环境，也不在主机禁用清单里                                  │
│   ✓ D3 代码源只有一个，已补上                                                │
│   ✓ D7 核对版本的网址能打开                                                  │
│   ⚠ D5 能不能运行：只读检查做不到，第一次真跑时才知道                           │
│                                                                           │
│ 理由 [____________]   [ 确认生效 ]  [ 驳回 ]  [ 重新校验 ]                   │
│ ▸ 历史版本（r1 r2 r3）  [ 回到上一版 r2 ]                                   │
└───────────────────────────────────────────────────────────────────────────┘
```

**表单**（新建或改卡，用的就是「接力设置」的 `relay-field` 网格）：仓库、测试分支、测试环境、部署方式（单选 Flow / 主机命令；选 Flow 显示流水线编号、代码源（可空）、超时；选主机命令显示下拉框，选项是 relay-deploy 上报的命令名）、核对版本的网址、等待时间、测试地址、版本路径、负责人（人员选择器）、备注、理由。浏览器端先做 S1–S4 同样的检查，再提交。

---

## 15. 待总控 / 用户定的事

总控 12-10 审定：

1. **谁能确认**：卡上的 `owner` → 接力设置的 `people.lead` → 管理员。**已同意。**
2. **正式流水线禁用清单** `cards.denyPipelineIds`：**已同意**。编号由用户本人写进主机，不在对话里出现。用户填之前，按 §5.3.1 的默认安全做法执行。
3. **版本号**：原定 0.9.0，后来 0.9.0 给了团队记忆，交付卡改为 **0.9.1**（12-11 总控定）。版本号在发版那一步再改，开发提交里不改。
4. **钉钉按钮**放第三期：**已同意**。
5. **交付助手**：第二期在 bot 基座新建一个 hosted bot。**已同意**。建 bot、改 bot 基座都要总控批时段，代码这边只提供 MCP 工具和指引。

开发规矩：
- 在本分支本地提交，不推送；全量测试通过。
- 做完先找人独立复核，复核内容包括 §12 的六道防线逐条有测试、防泄漏扫描。
- 复核过了再由总控批推送和发版；主机部署单独批时段。

---

## 16. 实现记录（第一、二期，本地提交，未推送）

- 母舰：`src/delivery-card.ts`（字段和静态检查，两个包共用；relay-bots 的 `src/vendor/delivery-card.ts` 是逐字拷贝，两边都有测试比对）、`src/delivery-cards.ts`（状态机、权限、校验、回滚、导入、交付助手）、`src/delivery-card-guide.ts`（MCP 指引）、迁移 20、后台接口、服务接口、`relay-hub` 的 `card.pending` / `card.post_check_failed` 事件、接力引擎读卡；后台页面 `admin-ui/public/js/views/delivery-cards.js`；文档 `packages/bot-mothership/docs/delivery-card.zh.md`。
- relay-bots：`src/cards.ts`（拉卡、快照、合成配置、每个交接一份 handler）、`src/card-checks.ts`（只读在线校验）、`src/card-export.ts` + `relay-bot card export`；配置新增 `cards`、`deploy.commands`、`test.cardSpecRoot`；README「仓库交付卡」一节。
- 防泄漏：`scripts/leak-check.mjs`、`packages/bot-mothership/tests/leak-guard.spec.ts`、`.gitignore`。
- 和方案的出入：D3 不自动补 `sourceUrl`（服务交结果改不了卡的内容）；`card.applied` 审计和心跳带版本号放到第三期；第一期没做 `card.rejected_input` 审计（静态检查不过的草稿不入库，也不记审计）。

### 16.1 独立复核后的修改（12-10）

1. **负责人看当前生效版本**：确认人 = 当前生效版本上的 `owner` → 接力设置的 `people.lead` → 管理员。草稿里写的 `owner` 不算数，否则起草的人把自己写成负责人就能绕过代确认的理由。改 `owner` 算高风险改动，要现在的负责人确认。`owner` 要是母舰里已有的人；bot 填 `owner` 也要附人的原话。
2. **Flow 部署必须写 `sourceUrl`**：最近一次运行用的分支不一定是流水线的默认分支，读不准，所以没写 `sourceUrl` 一律挡路（D3，默认分支看起来是正式分支时报 D4）；部署服务拉卡时也不用没写 `sourceUrl` 的 Flow 卡。读不到运行记录时同样挡路。
3. **D2 禁用清单的在线校验**有了能变红的测试（断言 `ok: false, level: block`）。
4. **母舰回 404**：不再永久停拉。之后 10 分钟内只用主机 JSON（快照文件留着），也不领校验任务；到点再试，恢复了就接着用卡。
5. **防 SSRF**：静态检查拦截 IPv4 映射的 IPv6 地址（`[::ffff:…]`）；relay-bots 请求卡里的网址之前先解析 DNS，解析到元数据地址、链路本地地址或映射地址就不请求。
6. **高风险字段**加上 `codeup.repositoryId`、`codeup.projectId`、`owner`。
7. **卡上没写 `verify`** = 这个仓库部署后不核对版本，不再退回主机同名环境的 `verify`（整份替换）。
8. **回滚作废草稿**补写 `card.superseded` 审计。
9. **防泄漏脚本**：
   - 文件名也扫；文件名本身命中时，连文件名一起隐藏。
   - 删掉的文件记原来的文件名。
   - 去掉零宽字符、软连字符、引号、加号、逗号、冒号以后再比，所以 `'xx' + 'yy'` 这种拼接写法也认得出。
   - 二进制文件按文字比；合并提交按第一个父提交算改动。
10. **公开检查**：
    - 文件清单改为「固定清单 + 本分支所有改动的文件」。
    - 文件读不到就失败。
    - 也查 `git@主机:` 这种地址。
    - 失败信息只显示前两个字符和长度。
11. **已知的、不在本次范围的**：
    - `scripts/leak-check.mjs --tree` 在 main 上原有的 `packages/req-gate/tests/guide.spec.ts:7` 报 1 处。那里用拼接写法放了公司词，需求门禁 0.8.2 的分支已经改成读本机词表。
    - `--history` 在已经公开的 6 个旧提交里报命中，另外本地分支 `dev-claude/live-sandbox` 上的 1 个提交也有命中。

    这几处要总控另外决定怎么处理。

### 16.2 第二轮复核后的修改

1. 写了 `sourceUrl`、但读运行记录出错时，D3 挡路。流水线没有历史运行时仍然只提醒：这种多半是新流水线，确认时本来就要再敲一遍编号。
2. 母舰回 404 时，先查 `/v1/service/info` 的 `features`。确实没有 `delivery-cards` 才退回主机 JSON；有这个接口或者问不到，就当作出错处理，继续用快照（和 §5.3 一致）。
3. leak-check 用 `core.quotePath=false`，中文文件名在提交模式下也能查到，带引号的路径也认得出。
4. 补了几处去掉代码后测试不会变红的缺口：
   - `codeup.*` 算高风险改动；
   - 卡上不写 `verify` 时不退回用主机的 verify（整机部署测试）；
   - 回滚写 `card.superseded` 审计；
   - 内容命中时文件名一起隐藏。
5. `card export`：流水线没配 `flow.branches` 时给出提醒。
6. 公开检查把改了名的文件也算进去；只放行形如 `${变量}` 的模板主机名。
7. relay-bots 本角色一个仓库都没配（主机 JSON 为空、也没有能用的卡）时，记一行 `cards.no_repos`。
8. 记下、不改：
   - 部署时核对版本、测试时打开网址，都没有做 DNS 检查，只有在线校验做了。卡要先过校验、再经人确认，风险低。
   - 多代码源的流水线，卡上只能切一个代码源。

### 16.3 改成 0.9.1（12-11 总控定）

- 0.9.0 给了团队记忆的适用范围，它占用了迁移 20。交付卡改成 **0.9.1**，迁移改成 **21**，迁移测试也跟着改了，并新增「从 v20 的老库升上来」的测试。
- 分支已经 rebase 到 0.9.0 之后的 main（b621975）。改版本号的旧提交和 leak-check 的两个提交，内容 main 上已经有了，rebase 时成了空提交，自动丢掉。
- 用户的正式敏感词清单扫出第一个方案提交里有一个内部产品名，已经用 filter-branch 改写掉了；这些提交只在本地，从没推送过。现在 `--range origin/main..HEAD` 和 `--tree` 都是 0 命中。
- 0.9.1 一起带上 14b110a（写最后活动时间失败时只记日志，不再断开连接）。
