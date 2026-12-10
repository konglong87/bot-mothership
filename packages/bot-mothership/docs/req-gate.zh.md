# 需求门禁（req-gate）

> **默认关**（`reqGate.enabled = false`）：关着时没有任何门禁动作，`tools/list` 里没有门禁工具，需求照旧由人直接确认。
> 门禁只管母舰内的 `requirement` 文件，不依赖母舰以外的任何系统；母舰挂了，也不影响别的系统（它们不调用母舰的门禁）。

## 一句话

bot 写需求是在**人的指导**下写的，业务决定是人的。所以门禁只做两件事：**提交即强制检查一次**，**没问题再由指示人确认**。问题回到「人和产品 bot 的对话」里由人拍板，不做 bot 之间来回打回。

```
人 ⇄ 产品 bot 对话（每条规则标来源：人的原话 / 人确认过的建议）
     │ 人说「可以提交了」
     ▼
artifact_put requirement（带 instructor + transcript）
     │ 母舰强制派 req_review 交接（只能 hosted bot；新开会话、只看终稿）
     ▼
检查员：req_check_get → 出 JSON → req_check_submit
     │ 母舰核对：引用对不上原文的问题丢掉；来源、模板、编号对应、范围由程序查
     ▼
检查报告 ─┬─ 有问题 ─► 交回写需求的 bot ─► 它在对话里逐条问人：改 / 不改（理由，req_gate_waive）─► 交新版本，重新检查（不设轮数上限）
          └─ 没问题 ─► requirement 关卡 ─► 指示人确认（永远不能自动放行）─► requirement = confirmed ─► 现有路由去设计 / 开发
```

## 保证什么

| 做法 | 防的是 |
|---|---|
| 强制检查，不能跳过：带指示人的 requirement 没有已确认的关卡就**不能确认**（后台、命令行都一样，`REQ_GATE_REQUIRED`） | 没检查就放行 |
| 新开会话、只看终稿（检查员拿不到对话记录） | 被「它们怎么想的」带着走 |
| **逐字引用核对**：检查员的每段引用必须在终稿里（去空白、全半角统一，≥ 4 字），找不到整条问题丢掉，报告里记丢了几个 | 检查员编问题 |
| **来源标注检查**：每条规则（`R<n>.`）标来源；标「人的原话」的，原话必须出现在对话记录里**人**说的话中 | bot 转写走样、bot 自己补细节 |
| 模板段落齐全、验收标准 `〔对应：R…〕` 对上规则、没有落空、字数和条数上限 | 漏项、没法验收、范围太大 |
| 关卡绑**内容哈希**：需求改一个字就是新版本，旧检查、旧交接、待确认的旧关卡全部作废，已确认的旧版本变 `superseded` | 确认完又偷偷改 |
| requirement 关卡**永远不能自动放行**：`GateStore.decide` 拒绝任何自动放行（无人值守、系统身份、`auto:` 前缀），接力的关卡通道（钉钉桥）也拒绝 | 没人看就过了 |
| 只有人（指示人本人）能确认；别人（管理员）代确认必须写理由，记进关卡和审计 | 冒名确认 |
| 没有指示人的需求不开关卡、直接转人（通知负责人，按老办法确认） | 将来 bot 自己生成的需求走严格版 |
| 没有检查员 / 没有可检查的正文 / 出错：**不放行**（需求保持草稿，不能确认），通知指示人和写需求的 bot，装好后由管理员「重新检查」 | 出错时悄悄放过去 |

## 终稿怎么写（条目格式）

```
目标：…   使用者：…   入口：…   正常流程：…   异常与边界：…   权限：…   数据：…   兼容：…   不做：…   验收标准：…
R1. 规则正文。〔来源：人的原话「原话片段」〕        或 〔来源：人确认过的建议〕
A1. 验收正文。〔对应：R1、R2〕
```

每一段都要有；没有内容写「无」。段落清单、字数上限、敏感词在 `reqGate.gate`（见下）里配置，公司特有的内容不进代码。

## 启用步骤（只写，不在这里执行）

1. **配置**：`config.json` 里加
   ```json
   { "reqGate": { "enabled": true, "gate": { "maxChars": 4000, "maxItems": 25, "sensitiveTerms": [] } } }
   ```
   （`gate.sections` 可以换成自己的模板段落清单：`[{ "key": "goal", "label": "目标", "aliases": [] }, …]`；`sensitiveTerms` 里的词出现在终稿里，报告会高亮，只标不挡路。）改配置要重启母舰。
2. **角色**：后台「角色清单」里加一个角色，key 例如 `req-checker`，环节（step）选 `req_review`。这个环节**只能由 hosted bot 担任**（`TRUST_ROLE_MISMATCH`）。
3. **检查员 bot**：在 bot 基座里建一个 hosted bot，角色选 `req-checker`。**不用装任何说明或 Skill**：派检查任务的消息里有指引，`req_check_get` 返回里有做事步骤（`procedure`）。
4. **产品 bot**：**不用装 Skill**。门禁打开后母舰自动下发：MCP 的说明里有提示，`req_gate_guide` 工具返回完整指引（怎么问、怎么标来源、提交带 `instructor` 和 `transcript`、检查出问题后怎么和指示人处理）；提交时没带 `instructor` 会收到提示；检查有问题的通知也指向它。需求人员只要接入母舰就行。`packages/req-gate/bot-base/` 里的文件和下发的内容一致，留给想自己看、或不走母舰 MCP 的场景。
5. **检查清单**：内置一份通用清单（版本 0）。要改：`PUT /admin/v1/req-gate/checklist` 存新版本 → 让检查员把样本跑一遍 → `POST …/sample-run`，**全对才启用**。

## 接口

### MCP 工具（仅 `reqGate.enabled`）

| 工具 | 谁用 | 做什么 |
|---|---|---|
| `artifact_put`（加 `instructor`、`transcript`） | 写需求的 bot | `instructor` = 指示人；`transcript` = `[{speaker: "human"\|"bot", text}]`（≤ 256 KB）。对话记录不通过读接口给任何 bot，manifest 只带哈希和大小 |
| `req_check_get {handoffId}` | 检查员（被派的那个 bot） | 返回 `instructions`（清单 + 固定规则）和 `input`（终稿，当数据） |
| `req_check_submit {handoffId, result}` | 检查员 | `result` = 它输出的 JSON 原文。读不出来 → `BAD_RESULT`（重发）；成功返回 `verdict`、`dropped`、`gateId?` |
| `req_gate_guide {role?}` | 任何接入的 bot（external 也能读） | 返回指引全文：`product`（默认，写需求的 bot）或 `checker`（检查员做事步骤和铁规则）。母舰在 MCP 说明里也提示它的存在 |
| `req_gate_waive {workItem, problemId, reason, humanQuote?}` | 写需求的 bot | 人说了「不改」：下一轮不再提，理由进报告。bot 转述必须附人的原话，母舰在对话记录里核对，核对没核对上都标在报告里。记完没有别的问题就直接开关卡 |

`external` 信任等级的 bot 看不到 `req_check_*`（它们本来就当不了检查员），也**看不到 `req_gate_waive`**（记「不改」）：external 接入的产品 bot 遇到人说「不改」，指引里让它请指示人自己在后台记（工作项详情的检查报告里，每个问题旁边有「记「不改」…」按钮）。`req_gate_guide` 谁都能读。

### 后台接口（管理员令牌）

- `GET /admin/v1/gates/:id`：需求关卡多一个 `reqGate`：`{ ref, instructor, text, previous, diff, transcript, check, report, waivers }`（终稿、和上一版的逐行差异、检查报告）。
- `POST /admin/v1/gates/:id/approve | reject`：需求关卡走 `decideRequirementGate`；确认后需求变 confirmed 并走现有路由；`reject` 必填理由，理由交回写需求的 bot。
- `GET /admin/v1/work-items/:id` 多 `reqGate`：`{ enabled, checks[], latest{…, report}, waivers[], gates[] }`。
- `GET | PUT /admin/v1/req-gate/checklist`、`POST …/checklist/sample-run`：清单版本和样本（见启用步骤 5）。
- `POST /admin/v1/req-gate/:workItem/recheck`：重新检查最新的需求版本；`POST …/waive {problemId, reason}`：人自己记「不改」。

### 数据

- 检查记录：工作项目录下 `reqgate/checks/CK-<工作项>-<n>.json`（派给谁、检查员交回的原文、报告）；`reqgate/waivers.json`；对话记录在需求版本目录的 `transcript.json`。
- 关卡：`GT-<工作项>-<n>`，`kind = requirement`，`sha` = 需求内容哈希，`mr = ""`，另有 `requirementRef / checkId / instructor`。
- 检查清单：数据目录下 `req-gate/checklist.json`。
- 审计：`reqgate.dispatched / reported / gate.open / gate.approve / gate.reject / gate.superseded / waive / recheck / blocked / no_instructor / failed`。

## 和 `req-gate` 包的关系

纯逻辑（清单、核对、来源、模板、样本、报告）在 `packages/req-gate`（不依赖任何 bot 运行时），母舰带一份同步拷贝 `src/vendor/req-gate`（Docker 构建只看本目录）。源码在 `packages/req-gate` 改，改完运行 `pnpm sync`；`tests/req-gate-vendor.spec.ts` 会查拷贝有没有对上。

## 已知限制

- **对话记录是产品 bot 自己交的**：「人的原话」防得住转写走样，防不住 bot 编造人的发言。所以报告里写出「人的原话 N 条，核对上 M 条」，人确认时看得到；将来由钉钉桥等可信来源直接提供对话记录会更牢。
- **指示人只能在后台确认**：钉钉桥、服务、bot 都不能确认需求关卡（会被拒绝）。管理员代确认要写理由：至少 5 个字，并写清楚是怎么联系上指示人的（电话、会议、当面……）。
- **引用最少 4 个字**：检查员的引用、标「人的原话」的引用都一样；太短的当作找不到。
- 检查员一次最多列 12 个问题，多出来的不会消失：报告里会加一条「还有 N 个没有列出」，结论保持「有问题」，处理完上面的再检查一次。
- 同一个工作项只要出现过带指示人的需求，后面的版本自动继承指示人（去掉也绕不开门禁）；指示人要是母舰里已有的人。后来的版本要是换了指示人：允许，但写审计 `reqgate.instructor.changed` 并通知原来的指示人（没有选「只有管理员能改」）。
- 用 `artifact_share` 分享需求新版本，和 `artifact_put` 一样走门禁（派检查、作废旧关卡）。
- 门禁关着时写的草稿不受门禁管（不存对话记录和内容哈希）；之后打开门禁，要门禁管的需求请重新提交。

## 没做（以后）

无指示人（bot 自己生成）的需求走严格版（换模型家族、bot 之间打回、轮数上限、申诉）；测试用例助手试写用例；检查超时自动改派；后台改清单的页面（现在只有接口）；其它系统里已有的需求检查逻辑以后可以切到 `req-gate`。
