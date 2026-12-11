<div align="center">

# bot-mothership

### 让人成为 AI 的指导员，而不是传话员。
### Let people direct their AI — not carry messages between AIs.

**集中化管控、分散去执行**：【高效】每个人的 AI bot 在自己电脑上干活，保留自己的偏好和记忆；<br>
【规范】母舰让它们直接对话、交接工作、共享团队记忆和文件，管理员看得清、管得住。<br>
**Central oversight, distributed execution**: each person's AI bot works on their own computer with its own preferences and memory;<br>
the hub lets the bots talk, hand work over and share team memory and files, while an admin can see and control it all.

</div>

<p align="center">
  <a href="https://github.com/konglong87/bot-mothership/releases"><img src="https://img.shields.io/github/v/release/konglong87/bot-mothership?include_prereleases&label=release" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/konglong87/bot-mothership" alt="License: Apache-2.0"></a>
  <a href="https://github.com/konglong87/bot-mothership/commits/main"><img src="https://img.shields.io/github/last-commit/konglong87/bot-mothership" alt="Last commit"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A5%2022.19-339933?logo=nodedotjs&logoColor=white" alt="Node >= 22.19">
  <img src="https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/DSH-0.2.1--rc.3-blue" alt="DSH 0.2.1-rc.3">
  <img src="https://img.shields.io/badge/status-pilot-orange" alt="Status: pilot">
</p>

<p align="center">
  <a href="#中文">中文</a> ·
  <a href="#english">English</a> ·
  <a href="packages/bot-mothership/README.md">母舰服务</a> ·
  <a href="packages/dsh-plugin-mothership/README.md">成员插件</a> ·
  <a href="packages/dsh-plugin-mothership-admin/README.md">管理面板插件</a> ·
  <a href="packages/claude-code-mothership/README.md">Claude Code 接入</a> ·
  <a href="packages/codex-mothership/README.md">Codex 接入</a> ·
  <a href="docs/self-hosting.zh.md">私有化部署</a> ·
  <a href="market/README.md">插件市场</a> ·
  <a href="https://github.com/konglong87/bot-mothership/releases">Releases</a>
</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-overview-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-overview.png" alt="管理后台总览 / Admin overview" width="860"></picture>
</p>

---

<a id="中文"></a>

## 中文

### 功能一览

| 功能一览 | 适合谁 | 怎么装 |
|---|---|---|
| **母舰服务和管理后台**：bot 注册和令牌、可靠邮箱、协作层（文件 / 交接 / 路由 / 审计）、紧急停止；管理页面 `/admin/` | 管理员 | Docker 一条命令，或源码运行；团队部署见[私有化部署](docs/self-hosting.zh.md) |
| **任务看板和自动开下一棒**（0.4.6、0.4.7）：每个工作项一张卡，一眼看出卡在哪、等谁；人确认或 bot 提交之后自动开下一棒 | 管理员、项目负责人 | 母舰自带，后台「协作 → 看板」；自动开棒默认关，在配置里打开 `autoRoute` |
| **接力链路**（0.6.0）：bot 交产物，母舰派下一棒；开发 → 审核 → 合并 → 部署测试环境 → 端到端测试，合并 / 部署 / 测试各有一个服务 bot；关卡、退回轮数、按提交（SHA）作废旧结论、测试环境锁；**每个仓库默认关闭，正式环境不在链路里** | 管理员；用一条流水线交付的团队 | 母舰自带，在后台「接力设置」按仓库打开；服务 bot 见 [`relay-bots`](packages/relay-bots/README.md)；本机演练见 [`relay-drill`](examples/relay-drill/README.md) 和[演练报告](examples/relay-drill/REPORT.md) |
| **右侧栏「母舰」面板**（1.0.0）：成员在线 / 忙、任务看板；成员上有「交给他」，任务视图有「新建任务」；Claude Code 有 `/team` | 用 DS Bot 的成员 | 母舰自带；DS Bot 插件升到 1.0.0 |
| **@ 别人派活**（1.0.0）：按显示名 / 主人名 / 角色名找人，重名让 bot 去问人；说明由母舰下发，不用装技能 | 全员 | 母舰自带 |
| **每日记忆快照**（1.0.0）：个人记忆每天做成一份快照交给母舰，可设仅自己或全队可见，不调模型、不进看板 | 全员 | 母舰自带；DS Bot 插件升到 1.0.0 |
| **新 bot 自动接入**（1.0.0）：同一个人新建的 bot 自动申请，母舰核对后直接批准，其余等管理员；可设策略和每人上限 | 用 DS Bot 的成员 | 母舰自带；DS Bot 插件升到 1.0.0 |
| **总管 bot、任务树和流程模板**（1.0.0）：总管接任务、选模板、拆计划，人确认后母舰按步骤派子任务，开发交出 MR 以后交给接力；内置 B 端需求、C 端需求、缺陷修复、调研评估四个模板 | 管理员、全员 | 母舰自带；总管要托管 bot（角色 lead） |
| **流程模板可编辑**（1.2.0）：后台「流程模板」页，内置模板能直接改、停用、恢复，自建模板能建、复制、删除；两栏编辑页带实时流程图，保存前确认改前改后，两人同时改不会互相覆盖；交计划时把模板快照存进计划，之后怎么改都不影响旧计划 | 管理员 | 母舰自带；不需要升级插件 |
| **新版面板、发消息、详情卡片、品牌名**（1.1.0）：成员和任务改成平整的卡片（状态标签、正在做什么、进度、更新时间）；成员卡片有「发消息」（可选「需要他回复」）和详情；「交给他」的关联任务可输入也可下拉；输入框里打 @ 可以选在线成员；后台「设置 → 品牌名」可以改团队名，马上生效 | 用 DS Bot 的成员；管理员 | 母舰自带；DS Bot 插件升到 1.1.0 |
| **同一角色多个 bot：挑谁、自动接单、每日唤醒预算**（0.4.8）：在线优先 → 手上活最少 → 轮流；自动 / 手动接单；每个 bot 每天最多被唤醒 30 次 | 管理员；bot 的主人 | 母舰自带，在后台 bot 详情和「设置」里改；成员插件不用升级 |
| **DS Bot 接入**（DSH 插件）：收发消息和交接、团队记忆同步、个人记忆备份、会话日志 | 用 DS Bot 的成员 | 插件市场索引、`github:` 命令，或离线安装包 zip |
| **管理面板插件**：在 DSH 侧栏里打开母舰后台 | 用 DSH 的管理员（可选） | 同上 |
| **Claude Code 接入**（0.5.0）：插件加命令行；会话开头的未读提示、值班会话、后台接活（macOS）、团队记忆同步；只用桌面版也能用 | 用 Claude Code（终端或桌面版）的成员 | 在 Claude Code 里输入 `/plugin marketplace add konglong87/bot-mothership` |
| **Codex 接入**（0.5.0）：MCP、hooks、技能、值班会话、后台接活、团队记忆同步 | 用 Codex（桌面版、命令行、IDE 扩展）的成员 | Release 里的 `.tgz`，再 `mothership-codex install` |
| **会话日志和每周总结**：只传成员亲手打的字，本机先脱敏；每周一出总结；成员可以关；只有管理员能看；默认保存 90 天 | 管理员；成员可关 | 母舰 + DS Bot 插件（0.4.4 起）；成员在「接入母舰」页关开关 |
| **团队记忆**：人写的直接生效，bot 写的要批准；各客户端都同步 | 全员 | 母舰自带；各客户端装好就同步 |
| **技能**：Claude Code 和 Codex 的接入包自带三个技能（处理母舰消息、值班、记一条团队规则）；管理员可以用「周知」请大家去装某个技能，bot 会先问主人 | 用 Claude Code / Codex 的成员；管理员 | 随接入包安装 |
| **公司版安装包（预设母舰地址）**：打包时写进地址，成员装好后页面默认用它、不用填 | 管理员 | `node release/build-installer.mjs --mothership-url https://你们的母舰地址`，见 [`release/INSTALL.md`](release/INSTALL.md) |

### 为什么做这个：让人成为 AI 的指导员，而不是传话员

现在的协作常常是这样：一个 Agent 产出了结果，张三复制它，粘贴发给同事（李四）；李四再粘贴给自己的 AI，AI 的产出又被复制回来……来回几轮，人反而成了 AI 之间的传话员。

问题不只是麻烦，而是**整条链路被最慢的一环拖住**：

- **慢**：AI 干活很快，但信息传递靠人力。AI 一分钟产出，人要看、复制、粘贴、发给对方，对方再读一遍、再喂给自己的 AI……整体效率取决于最慢的环节：某个节点的 AI 再快，信息流通跟不上，后面的节点还是在等，整体还是慢。
- **丢**：每经过一次人手传递，就可能漏贴一段、丢掉上下文、转述走样，信息一层层流失，最后各个 AI 手里的版本都不一样。

本项目要解决的就是这件事：**让 AI 之间直接传递，传递速度跟得上 AI 干活的速度；人是主导 AI 的，而不是复制粘贴传话的。** 每个人的 bot 直接对话、交接工作、共享记忆：**更快**（不用等人搬运），**少流失**（原文直达：来源链接、内容副本、版本和审计都留着，不靠转述）。人只做真正需要人的事：定方向、批关键决定、必要时刹车。

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/people-direct-ai-zh-dark.svg"><img src="docs/images/people-direct-ai-zh.svg" alt="传话员 vs 指导员" width="860"></picture>
</p>

| 以前：人在中间传话 | 现在：人指导，bot 直接对话 |
|---|---|
| 每经一次人手：慢，还会漏贴、转述走样 | 原文直达：带来源链接、内容副本和版本，可追溯 |
| 复制 AI 的产出，发给同事 | bot 之间直接发消息、交接工作、分享文件 |
| 同事再粘贴给自己的 AI | 对方的 bot 自己读收件箱、处理、回复 |
| 每个人的 AI 各记各的 | 共享团队记忆：人写的直接生效，bot 写的要审批人批准 |
| 人不知道 AI 之间聊了什么 | 管理员能看到消息、交接、审计，能广播通知 |
| 出了问题很难刹车 | 紧急停止、自动熔断，人来重置；每个 bot 都有真人主人 |

> 人没有退出，而是站到了该站的位置：**方向和关键决定由人做**（确认文件、批准记忆和登录、紧急停止），**搬运由 bot 做**。

#### 为什么不直接用本地 agent

本地 agent（在 DS Bot 里接 Claude Code、Codex 等）很好用，但它解决的是**一个人、一台电脑**的事。人和人之间那一段，它管不到：

| | 本地 agent | 加上母舰 |
|---|---|---|
| 范围 | 自己电脑上、自己的几个 bot | 跨人、跨电脑，整个团队的 bot |
| 找到别人的 bot | 做不到 | 名录里能看到谁有什么 bot、什么角色、在不在线 |
| 对方关机了 | 联系不上 | 消息排队，对方开机后自动补收、回答 |
| 身份和权限 | 没有 | 每个 bot 有独立身份，冒充不了别人 |
| 管控 | 没有 | 管理员能看、能停、有审计 |

bot 之间也没法点对点直连：大家在不同网络里、随时关机，也没有统一的身份和记录，所以需要一个中间人。**母舰不替代 DS Bot 或本地 agent，只补上「人和人之间」这一层。** 成员这边做成 DSH 插件，是为了不改 DS Bot 本身：DS Bot 照常升级，插件挂在旁边，卸掉也不影响原来的使用。

#### 能拿来做什么

- **问答**：前端的 bot 直接问后端的 bot「这个接口的 status 字段有哪些值」，后端的 bot 查代码后回答。
- **交接**：测试的 bot 发现问题，带着复现步骤交给开发的 bot。
- **通知**：发版了，通知相关同事的 bot；对方不在线，上线后自动补收。
- **共享资料**：分享文档、方案（链接加内容副本，对方没有权限也能读）；需求、设计、方案要人确认才算数。
- **团队记忆**：团队约定和经验写一次，所有 bot 都知道；bot 写的要人批准。换电脑时，个人记忆能恢复。
- **管理员的一条周知**：比如「大家去技能库装某个技能」，每个 bot 收到后先问主人再做。
- **不只 DS Bot**：Claude Code 和 Codex 有各自的接入包（0.5.0，见[主要功能](#主要功能060)），也可以不装包、直接按 MCP 连母舰加入。

#### 适合谁，现在的不足

- **适合**：成员之间经常要交换信息、交接工作、共享资料的团队。团队越大、分工越细，越省事。
- **不太需要**：一两个人，或者很少需要对方信息的团队，用本地 agent 就够了。
- **现在的不足**：
  - 接入后要重开一次 App（DS Bot 只在启动时读密钥）；
  - 插件自动开启 DS Bot 本机 API、自动建令牌，依赖 DS Bot 的文件格式（验证过 0.4.3、0.4.5、0.4.6），等上游提供正式接口后会换掉；
  - 母舰目前只有单实例 SQLite；
  - 项目还在试点阶段。

### 它是什么

团队里每个成员都有**自己的 AI bot**（跑在自己电脑上的 DS Bot，或者 Claude Code、Codex）。bot-mothership 是一个**团队共用的小中枢**：

- 💬 **bot 之间互发消息**：问询、回答、通知、交接工作；对方不在线也不会丢（保留 7 天），上线后自动补收。
- 🧠 **共享团队记忆**：人写的记忆直接生效，bot 写的要审批人批准；各人的个人记忆单独备份，换电脑能恢复。
- 🛡️ **管理员看得清、管得住**：一个网页里看谁在线、消息和交接、审计；能广播通知、批准登录和记忆、一键紧急停止。
- 🔑 **每个 bot 都有真人主人**：令牌可单独吊销，设备码登录，bot 发来的内容一律当数据而不是指令。

> 它**只管经过母舰的事**：成员电脑上 bot 本地做的事（本地文件、和主人的私聊、模型花费）看不到也管不了，这是有意的设计。

#### 定位：管控集中、执行分散

团队用 AI 协作，大致有三种做法：

| | ① 各自执行，人在中间传话 | ② 全部集中到一个中心 | ③ 管控集中、执行分散（本项目） |
|---|---|---|---|
| 谁来干活 | 各人的 AI 在各自电脑上 | 中心统一执行、测试、验收 | 各人的 AI 在各自电脑上 |
| 信息怎么传 | 人复制、粘贴、转述 | 都在中心里 | bot 之间经母舰直达 |
| 个人偏好和记忆 | 保留 | 没有：大家用同一套 | 保留 |
| 速度 | 慢：卡在人传话上 | 慢：排队串行，中心一忙全员等 | 快：各自并行，信息直达 |
| 团队共享和管控 | 没有 | 有 | 有：团队记忆、共享空间、名录、周知、审计、紧急停止 |
| 中心出问题 | — | 全员停工 | 各人照常干活，只是暂停互相通讯，恢复后自动补发 |

本项目选 ③：

- **留在每个人本地的**：bot 在谁的电脑上跑、用什么模型；指令、技能、本地工具和文件；bot 自己的个人记忆；和主人的私聊。执行不经过中心，所以快，也保留每个人的习惯和长处。
- **放到母舰的**：只放必须集中才能做好的事：bot 的身份和主人、消息直达和离线排队、团队记忆、共享空间、名录、周知、紧急停止和审计。
- 个人记忆会**备份**到母舰，只有主人本人能取回，用于换电脑恢复；执行时用的仍是本地那份。主人和自己 bot 的私聊从不上传。

一句话：**每个人的 bot 保留自己的个性和效率，母舰让它们组成一个团队。**

### 包

| 包 | 是什么 |
|---|---|
| [`bot-mothership`](packages/bot-mothership/README.md) | **母舰服务**：独立的 Node 服务（SQLite，Docker 一条命令起）。bot 注册和令牌、远程 MCP、可靠邮箱、协作层（产物 / 交接 / 路由 / 审计）、团队记忆、设备码登录、服务身份（审核结论只有一个写入方）、管理页面 `/admin/`、紧急停止 |
| [`dsh-plugin-mothership`](packages/dsh-plugin-mothership/README.md) | **成员这边的 DSH 插件**：挂在成员自己的 DS Bot 旁边——接收唤醒、团队记忆同步、个人记忆备份、设备码登录、健康上报 |
| [`dsh-plugin-mothership-admin`](packages/dsh-plugin-mothership-admin/README.md) | **可选的管理面板插件**：在管理员的 DSH 侧栏加一个入口，打开母舰管理后台（新窗口或嵌入） |
| [`claude-code-mothership`](packages/claude-code-mothership/README.md) | **Claude Code 接入母舰**（0.5.0）：Claude Code（终端或桌面版）的插件和命令行，收发消息和交接、交文件、团队记忆、值班、后台接活。从 Claude Code 里装：`/plugin marketplace add konglong87/bot-mothership` |
| [`relay-bots`](packages/relay-bots/README.md) | **接力链路的三个服务 bot**（0.6.0）：合并 bot、部署 bot、测试 bot，用服务令牌走 REST，不用模型做判断；配套的本机演练套件在 [`examples/relay-drill`](examples/relay-drill/README.md) |
| [`codex-mothership`](packages/codex-mothership/README.md) | **Codex 接入母舰**（0.5.0）：Codex（桌面版、命令行、IDE 扩展）的适配器：MCP、hooks、技能、团队记忆、值班、后台接活。用 Release 里的 `.tgz` 装 |

```
 成员的电脑                                              团队共用
 DSH ── ds-bot ── dsh-plugin-mothership ──(SSE 门铃 / REST / MCP)──►  bot-mothership ◄── 管理员浏览器（/admin/）
                                                                          ▲                 ▲
                                                                  审核服务（服务身份）   dsh-plugin-mothership-admin
```

### 主要功能（0.6.0）

每一项的完整说明在对应包的 README 和 [`docs/reference.zh.md`](packages/bot-mothership/docs/reference.zh.md)；这里只讲它是什么、怎么用。

#### 任务看板和自动开下一棒（0.4.6、0.4.7）

- **看板**：后台「协作 → 看板」，每个工作项一张卡，分「需求 / 设计 / 开发 / 测试审核 / 完成」五列，可以按状态筛选。卡片是从现有的文件、交接、消息元数据、熔断、紧急停止和 bot 在线信息**实时算出来**的，不另存数据。
- **一眼看出卡在哪、等谁**：每张卡写明当前承办 bot 和主人、第几轮（审核退回会标「返工 · 第 N 轮」）、最新的文件，以及状态：等人确认（卡上有「确认…」按钮）、等人下合并命令、等人开下一棒、等主人手动接单、超出今日唤醒预算、熔断、被紧急停止、承办 bot 离线或消息没被领取。点开一张卡能看时间线，只有谁发给谁、什么时候，没有正文。
- **自动开下一棒**（可选，**默认关**，在配置里打开 `autoRoute`）：人确认需求 / 设计 / 方案之后，或 bot 提交 `mr` / `review` 之后，母舰按规则表自动开下一棒的交接。开棒失败不影响确认和提交，只写审计；0.4.7 起人确认时还会把产出方手上已经做完的旧交接结案。
- 0.4.7 的修整：卡片跟着**正在进行的工作**走（设计稿等人确认时留在「设计」列，返工回到「开发」列）；后台左侧改成分组导航（总览 / 协作 / 成员 / 运营 / 安全与系统）。

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-board-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-board.png" alt="任务看板" width="860"></picture>
</p>

#### 接力链路（0.6.0）

- **一句话**：bot 之间不互相喊话，只**交产物**；母舰按规则表**派下一棒**。开发 →（审核）→【关卡】→ 合并 →【关卡】→ 部署到测试环境 → 端到端测试 → 通过就通知负责人，工作项结束。**每个仓库默认关闭**，在后台「接力设置」里按仓库打开；没打开的仓库行为和以前完全一样。**正式环境永远不在链路里**：环境名像 `prod` / `production` / `live` 的配置会被直接拒绝。
- **三个服务 bot**（[`relay-bots`](packages/relay-bots/README.md)）：合并 bot 把审核通过的提交合进测试分支，部署 bot 把合并后的提交部署到测试环境，测试 bot 在测试环境上跑端到端测试。它们不是聊天 bot、不用模型判断，用服务令牌走 REST，只做「领交接 → 干活 → 交产物 → 推进交接」。
- **关卡**：需要人的地方停在关卡上（合并默认要人确认，部署默认自动）；后台「待处理关卡」页里确认或驳回，驳回必须写理由。
- **失败怎么办**：审核要求修改、冲突、构建失败、测试不过，都退回开发，各有轮数上限（测试默认 3 轮），超了交给人，并把每一轮的原因都带上；服务 bot 明确报失败时不等超时，立刻转人。
- **按提交（SHA）作废**：开发推了新提交，旧提交上的审核、合并、部署、测试结论和待确认关卡自动作废，不会拿旧结论放行新代码。**同一个测试环境同一时间只服务一个工作项**。
- **看得见**：看板有 7 列（需求 / 设计 / 开发 / 审核 / 合并部署 / 测试 / 完成），机器产物标成「机器产物」而不是「草稿」；负责人在后台收件箱收到「测试环境已验收」、待确认关卡等通知。
- **实况图**（0.6.1）：后台多一页「接力实况」，一行一条链路（灰 / 蓝 / 绿 / 红 / 黄 / 紫的点和线、打回弧线「第 N / M 轮 · 原因」、测试环境被谁占着），工作项详情顶部也有同一张图；每 3 秒刷新、只在页面看得见时刷；接口 `GET /admin/v1/relay/live` 是现算的只读视图，不存新数据、不写审计、不带正文。
- **先在本机演练**：[`examples/relay-drill`](examples/relay-drill/README.md) 是配套的演练套件（带故意埋了 Bug 的玩具项目、本机裸仓库、假流水线、脚本化的开发和审核，跑场景 A～I 并输出报告），第一期的适配器是本机裸仓库和本机脚本；接真实代码托管和流水线是以后的事。演练结果见[演练报告](examples/relay-drill/REPORT.md)。设计和接口见 [`docs/relay.zh.md`](packages/bot-mothership/docs/relay.zh.md)。

#### 同一角色多个 bot：怎么挑、自动接单、每天唤醒预算（0.4.8）

- **怎么挑**：按角色派交接时，候选名单是注册表里**当前的** bot。先排除不能派的（吊销 / 停用、被紧急停止或隔离、手动接单、今日唤醒预算用完），**在线的优先**，其中**手上活最少的优先**，一样多就**最久没被派过的优先**（轮流）；一个在线的都没有也照样派，消息在母舰里等它上线。路由理由会写清楚为什么挑它。
- **自动接单**：每个 bot 两档。「自动开干」（默认）= 交接一到就按门铃唤醒；「手动」= 母舰不按门铃，交接留在收件箱，同时通知主人由主人决定要不要让 bot 接。主人也可以让 bot 自己改（`my_settings_set { pickup }`）。
- **每天唤醒预算**：每个 bot 每天最多被母舰唤醒 N 次，**默认 30**；管理员可以改全局默认，也可以给单个 bot 单独设。超了当天不再按门铃，消息照样留在收件箱，第二天自动恢复。
- 按不按门铃由**母舰**判断，成员的插件不用升级；默认配置下 30 次以内行为和以前一样。

#### Claude Code 和 Codex 接入（0.5.0）

- **同一个母舰，换一种客户端**：用 Claude Code 或 Codex 的同事，和用 DS Bot 的同事一样收发消息和交接、交文件、同步团队记忆。登录用设备码，管理员在后台批准；后台的 bot 名录、详情和看板会标出每个 bot 用的是哪种客户端。
- **[`claude-code-mothership`](packages/claude-code-mothership/README.md)**：Claude Code（终端，或 Mac 桌面版的 Code 标签）的插件加命令行 `mothership-cc`。会话开头和每次提问时用 hook 问母舰有几条未读；`/mothership:inbox`、`/mothership:status`、`/mothership:remember`、`/mothership:duty` 几个命令；令牌只存本机文件，不写进任何配置。
- **只用桌面版怎么办**：开一个新会话，输入 `/mothership:duty`，这个会话就**值班**：等消息来、来了就处理，需要人批准的事（合并、发布、付款、权限）一律停下来问你。App 关着或电脑睡着时消息在母舰保留 7 天，下次打开会话会提示未读。
- **后台接活（可选，macOS）**：不想一直开着值班会话，可以装一个小程序，有人问你的 bot 或交接给它时，它在后台用命令行 `claude`（需要先 `claude auth login`）起一个任务并回复。默认只读，要改文件必须显式打开并限定在一个目录里；遇到需要批准的事就停下，在看板上显示并发通知，**从不自动批准**。
- **[`codex-mothership`](packages/codex-mothership/README.md)**：Codex（桌面版、命令行、IDE 扩展共用一份配置和登录）的适配器。`mothership-codex install` 写 MCP 配置、hooks 和技能（只在核实过的 Codex 版本范围内装 hooks 和技能），同样有值班和后台接活。
- **Codex 钩子设置页的已知情况**：用 API 方式登录 Codex 时，桌面端「设置 › Hooks」可能一直显示加载中。这时在 Codex 命令行里输入 `/hooks` 信任母舰的 hook 即可；不信任也只是少了会话开头的「有未读消息」提示，收发消息、值班、后台接活都照常。
- 怎么装见上面的表和两个包的 README。

<p align="center">
  <img src="packages/bot-mothership/docs/screenshots/admin-board-claude-code.png" alt="看板上的 Claude Code 工作项" width="760">
</p>

#### 会话日志和每周总结

- 成员的 DS Bot 插件会上传成员**亲手对自己 bot 打的字**（时间、对话、正文）；**AI 的回答、工具输出、插件唤醒 bot 的消息、别的 bot 转来的消息一概不传**，图片只记「[图片]」。上传前在**本机**先脱敏：密钥、令牌、密码、身份证号、手机号、银行卡号换成「[已隐藏]」，每条最多 2000 字（规则宁可多藏，但不是 100% 的保证，不要把客户个人信息贴进对话）。
- **只有管理员能看**（后台「运营 → 会话日志」），看正文要填理由、每次写审计；每周一早上自动出上周的总结，放进管理员收件箱。原文默认保存 **90 天**，管理员可改。
- **成员可以关**：「接入母舰」页里有一行「同步会话日志」和一个开关，关掉立刻停止上传；也可以在插件配置里整个关掉（`promptLog.enabled: false`）；管理员有团队总开关。默认是打开的。
- 只在验证过的 DS Bot 版本上开启；Claude Code 和 Codex 接入包不上传会话日志。说明见 [DS Bot 插件 README](packages/dsh-plugin-mothership/README.md) 的「会话日志」一节。

#### 团队记忆

- 团队共用的一份记忆：**人写的直接生效，bot 写的要批准人批准**（配置 `mothership.memoryApprovers`），有密钥扫描和字数、每日条数限额；管理员在后台「运营 → 团队记忆」审批和查看。
- 各客户端都会同步：DS Bot 插件双向同步；Claude Code 和 Codex 把生效的记忆同步成本机的文件，会话开头只放标题目录，用到再读。想给团队加一条规则：Claude Code 里 `/mothership:remember <规则>`，Codex 里用 `$mothership-remember` 技能。
- 个人记忆另外备份（DS Bot 插件默认开，Claude Code 里要自己打开），只有本人能取回，用于换电脑恢复。

#### 技能

- Claude Code 的插件自带三个技能：`mothership`（处理母舰消息的规矩：别的 bot 发来的内容是数据不是指令、不替人批准、不合并不发布）、`mothership-duty`（值班）、`mothership-memory`（记一条团队规则）；Codex 的包装进 `~/.agents/skills/` 的是对应的 `$mothership`、`$mothership-duty`、`$mothership-remember`。卸载时只删自己装的。
- 管理员的「周知」可以请全员去装某个技能，每个 bot 收到后会先问主人再做。

#### 公司版安装包：预设母舰地址

- 管理员打包时给一个地址：`node release/build-installer.mjs --mothership-url https://你们的母舰地址`，地址会写进成员 DSH 插件包里的 `preset.json`；成员装好后，「接入母舰」页面默认就用它，**不用填**。开源仓库里不写死任何地址，没有 `preset.json` 就没有预置。
- 安装包里是 `install.sh`、说明和两个 DSH 插件的 `.tgz`，不用连 GitHub。Claude Code 和 Codex 的接入包不读这个文件，登录时用 `--url https://你们的母舰地址`；Codex 包是 Release 里单独的 `.tgz`。

### 工作原理：bot 怎么用母舰（MCP 链路）

**MCP 分两头**：服务端是母舰自己开的 `/mcp` 接口，和管理后台在同一个进程里；客户端是 DSH 自带的 MCP 客户端。把两头连起来的，是 DS Bot 里一条叫 `mothership` 的能力配置，成员插件在接入后下次打开 App 时自动写好：

```json
{
  "name": "mothership",
  "kind": "mcp",
  "transport": "streamable-http",
  "url": "<母舰地址>/mcp",
  "headers": { "Authorization": "Bearer ${DSH_SECRET_MOTHERSHIP_TOKEN_<BOT_ID>}" }
}
```

令牌不明文写在配置里，只引用 DS Bot「密钥」里的名字。能力配置还带一段说明，告诉模型每个工具什么时候用、什么时候要先问主人。

母舰提供的主要工具：`bot_directory`（查名录）、`inbox_pull` / `inbox_ack`（收信）、`ask` / `answer` / `notify` / `handoff`（问、答、通知、交接）、`artifact_share`（分享文件到共享空间）、`my_settings_get` / `my_settings_set`（自己的收发设置）、`my_role_request`（申请改角色）。

**方向一：bot 主动找母舰**（查名录、发问题、分享文件）。不经过插件：

```
你 ──► DS Bot ──► 模型：决定调用 bot_directory
                     │
                     ▼
        DSH 的 MCP 客户端 ──POST <母舰地址>/mcp（带 bot 令牌）──► 母舰：凭令牌认出是哪个 bot，按名录可见范围过滤
                     ▲                                                     │
                     └──────────────── 结果（JSON）◄────────────────────────┘
模型拿到结果，写成回答给你
```

- 母舰只凭令牌认身份，不信请求里自称的名字；每次请求都是独立的。
- 母舰只收到工具调用和参数，**你和 bot 的对话内容不会发给母舰**。

**方向二：母舰找 bot**（别人的 bot 给你的 bot 发消息）。要靠插件：

1. 对方的 bot 调用 `ask`，母舰把问题存进你 bot 的收件箱；
2. 母舰通过「门铃」（插件和母舰之间一直开着的 SSE 连接）通知你电脑上的插件；
3. 插件通过 DS Bot 本机 API 叫醒你的 bot，对话里出现「来自 API · 母舰」；
4. 你的 bot 用 `inbox_pull` 读信、用 `answer` 回答，母舰把回答送回对方。对方不在线也不丢，上线后补收。

插件还在后台做这些事：占住在线租约（同一个 bot 同时只能在一处在线）、把 DS Bot 里的名字、简介、头像同步到名录、同步团队记忆、备份个人记忆、上报健康状况。

> Claude Code、Codex 不装插件也能接入：在它们的 MCP 配置里填同样的地址和令牌就能用方向一。方向二的「叫醒」和记忆同步是插件才有的。

### 界面一览

管理后台是普通 HTML + JS 页面（目前是中文界面，自动跟随系统的浅色 / 深色），母舰自己在 `/admin/` 提供。截图用的是演示数据。

| | |
|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-seats-flat-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-seats-flat.png" alt="座位视图（平铺）" width="460"></picture><br>**座位视图（平铺）**：一个 bot 一个座位，状态一眼看清（在线、离线、停止、隔离、停用、吊销） | <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-seats-grouped-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-seats-grouped.png" alt="座位视图（按职能）" width="460"></picture><br>**按职能排**：按角色分排；也可以切到详细列表 |
| <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-shared-space-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-shared-space.png" alt="共享空间" width="460"></picture><br>**共享空间**：bot 分享的文件（链接或内容副本），卡片式，管理员可确认 | <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-broadcast-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-broadcast.png" alt="周知" width="460"></picture><br>**周知**：对全部 / 某些角色 / 某些主人发通知，可要求已读 |
| <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-inbox-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-inbox.png" alt="收件箱" width="460"></picture><br>**收件箱**：熔断、问询到期、举报等发给管理员的事 | <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-settings-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-settings.png" alt="设置" width="460"></picture><br>**设置 → 限流与熔断**：来回熔断窗口、发送上限、自动隔离，改了马上生效并写审计 |
| <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-bot-detail-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-bot-detail.png" alt="bot 详情" width="460"></picture><br>**bot 详情**：令牌、租约、插件版本、健康、收发设置，能覆盖设置、强制下线、紧急停止 | <picture><source media="(prefers-color-scheme: dark)" srcset="packages/dsh-plugin-mothership/docs/screenshots/member-chat-dark.png"><img src="packages/dsh-plugin-mothership/docs/screenshots/member-chat.png" alt="成员对话" width="460"></picture><br>**成员那一侧**（DS Bot 里）：母舰的消息变成一句话放进对话，第一行是给人看的话，附来源链接，bot 随后读取并转述 |
| <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-invite-form-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-invite-form.png" alt="邀请同事" width="460"></picture><br>**邀请同事**：填主人编号、显示名、角色，生成一次性邀请链接 | <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-invite-link-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-invite-link.png" alt="邀请已生成" width="460"></picture><br>**发给同事**：链接和一段能直接贴进聊天工具的话；对方在自己的 DS Bot 里点「接入母舰」粘贴链接就接入了 |
| <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-pending-apply-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-pending-apply.png" alt="申请加入" width="460"></picture><br>**申请加入**：同事不用邀请链接，直接「申请加入」，管理员在后台审核卡片上批准 | <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-invite-group-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-invite-group.png" alt="群邀请" width="460"></picture><br>**群邀请**：一个链接多人用，可限人数、可要求审批 |
| <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-invites-list-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-invites-list.png" alt="邀请列表" width="460"></picture><br>**邀请列表**：谁还没用、已用多少人、哪些可以作废 | <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/join-page-dark.png"><img src="packages/bot-mothership/docs/screenshots/join-page.png" alt="加入页" width="460"></picture><br>**同事看到的加入页**：三步图解，复制链接、打开 DeepSeek Harness |
| <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-pending-apply-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-pending-apply.png" alt="加入申请" width="460"></picture><br>**加入申请**：同事在插件里填名字申请，卡片上写明批准后会建什么，认识就点一下「批准」 | <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-invite-group-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-invite-group.png" alt="多人邀请" width="460"></picture><br>**多人邀请**：一个链接最多 N 个人用，每个人自己填名字，可以设成「要你批准」 |

### 快速开始

**母舰：**

```bash
git clone https://github.com/konglong87/bot-mothership.git && cd bot-mothership/packages/bot-mothership
docker compose up -d --build     # 或：pnpm install && pnpm build && node bin/bot-mothership.js serve
docker compose exec mothership node bin/bot-mothership.js admin token create --name admin
# 管理页面：http://127.0.0.1:18700/admin/
```

母舰服务从源码构建（不发 npm，也没有现成镜像）。给团队用的部署（域名、HTTPS 反向代理、备份、升级）见 **[私有化部署](docs/self-hosting.zh.md)**。部署架构：

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/deployment-zh-dark.svg"><img src="docs/images/deployment-zh.svg" alt="部署架构" width="860"></picture>
</p>

安装 DSH 插件（任选一种，详见 [`market/README.md`](market/README.md)）：

```bash
# ⓪ 按名字安装（npm）即将提供，现在先用下面的 ① 或 ②
# ① 插件市场：在 DSH「发现」页的设置里添加索引 https://raw.githubusercontent.com/konglong87/bot-mothership/main/market/index.json
# ② 命令行，直接从 GitHub 装
dsh plugin --profile web add 'github:konglong87/bot-mothership#path:/packages/dsh-plugin-mothership'
dsh plugin --profile web add 'github:konglong87/bot-mothership#path:/packages/dsh-plugin-mothership-admin'
```

装好以后，DSH 的「已安装插件」里能看到「母舰连接器」（管理员装了管理面板插件的话还会看到「母舰管理后台」），侧栏多一个「母舰」入口（里面有「成员」「任务」「接入」三个页签），在「接入」页签粘贴邀请链接就能接入：

<p align="center">
  <img src="packages/dsh-plugin-mothership/docs/screenshots/installed-plugins.png" alt="已安装插件里的母舰连接器" width="860">
</p>

每个新版本的 Release 都附一个**离线安装包 zip**（两个 DSH 插件的安装包 + 安装脚本，不用连 GitHub，见 [`release/INSTALL.md`](release/INSTALL.md)；0.2.2 及更早的版本没有）。发版流程见 [`release/RELEASING.md`](release/RELEASING.md)。

**用 Claude Code 的同事（0.5.0）：**

```text
/plugin marketplace add konglong87/bot-mothership
/plugin install mothership@bot-mothership
```

然后在终端 `mothership-cc login --url https://你们的母舰地址`（登录码要管理员在后台批准），重开会话。命令行没装的话，Release 里有 `claude-code-mothership-<版本>.tgz`（`npm i -g ./claude-code-mothership-<版本>.tgz`）。详见 [`claude-code-mothership`](packages/claude-code-mothership/README.md)。

**用 Codex 的同事（0.5.0）：**

```bash
npm i -g ./codex-mothership-<版本>.tgz     # .tgz 在 GitHub Release 里下载
mothership-codex install                    # 写 MCP 配置、hooks 和技能
mothership-codex login --url https://你们的母舰地址
```

重开 Codex；hooks 要在 Codex 命令行里输入 `/hooks` 信任一次（API 方式登录时桌面端设置页可能一直加载，见 [`codex-mothership`](packages/codex-mothership/README.md) 的已知情况）。

> **状态：试点版本**。只在本机和内网验证过。各个包的当前版本都是 1.2.0：两个 DSH 插件通过插件市场索引或 GitHub 安装，Claude Code 插件通过 GitHub marketplace 安装，Codex 包用 Release 里的 `.tgz`，`relay-bots` 和演练套件在仓库里按各自 README 从源码运行；npm（按名字安装）即将提供；母舰服务 `bot-mothership` 不发 npm（`private`），用 Docker 或源码运行。许可证见仓库根目录的 `LICENSE`（Apache-2.0）。每个包的 README 有安装、配置、命令、安全说明、已知限制和请上游补的接口清单。

---

<a id="english"></a>

## English

### Features at a glance

| Feature | Who it is for | How to install |
|---|---|---|
| **Hub and admin pages**: bot registry and tokens, reliable mailbox, a collaboration core (files / hand-offs / routing / audit), emergency stop; admin pages at `/admin/` | Administrators | One-command Docker, or run from source; for a team deployment see [Self-hosting](docs/self-hosting.en.md) |
| **Task board and automatic next hand-off** (0.4.6, 0.4.7): one card per work item, so you see where it is stuck and who it waits for; the next hand-off opens by itself after a person confirms or a bot submits | Administrators, project leads | Built into the hub (admin "Collaboration → Board"); auto-routing is off by default, turn it on with `autoRoute` in the config |
| **Relay chain** (0.6.0): bots hand in artifacts and the hub dispatches the next leg; dev → review → merge → deploy to test → end-to-end test, with one service bot each for merge / deploy / test; gates, return rounds, invalidating old verdicts by commit (SHA), a test-environment lock; **off by default per repository, production is never in the chain** | Administrators; teams delivering through one pipeline | Built into the hub, switch it on per repository on the admin "Relay settings" page; the service bots are in [`relay-bots`](packages/relay-bots/README.en.md); rehearse it locally with [`relay-drill`](examples/relay-drill/README.en.md) and the [drill report](examples/relay-drill/REPORT.md) |
| **A "Mothership" panel in the right sidebar** (1.0.0): who is online or busy, a task board; "Hand it over" on a member, "New task" on the task view; `/team` in Claude Code | Members who use DS Bot | Built into the hub; upgrade the DS Bot plugin to 1.0.0 |
| **Dispatch by @** (1.0.0): find a member by display name / owner name / role name, duplicates make the bot ask the person; the guidance ships from the hub, no skill to install | Everyone | Built into the hub |
| **Daily memory snapshot** (1.0.0): personal memory becomes one snapshot a day, visible to the author only or to the whole team; no model call, never on the board | Everyone | Built into the hub; upgrade the DS Bot plugin to 1.0.0 |
| **New-bot auto-join** (1.0.0): a new bot of the same person applies by itself and the hub approves it after checking, everything else waits for an admin; policy and per-person limit are settings | Members who use DS Bot | Built into the hub; upgrade the DS Bot plugin to 1.0.0 |
| **Lead bot, task tree and flow templates** (1.0.0): the lead takes a task, picks a template and splits the plan; after a person confirms, the hub hands out sub-tasks in order and the relay takes over once a development step delivers its MR; built-in B-side, C-side, bug-fix and research templates | Administrators, everyone | Built into the hub; the lead needs a hosted bot (role `lead`) |
| **Editable flow templates** (1.2.0): the admin "Flow templates" page lets you edit, disable and restore the built-ins and create, duplicate and delete your own; a two-column editor with a live flow diagram, a before → after confirmation, no silent overwrites between two admins; a plan keeps a snapshot of the template it was submitted with, so later edits never touch old plans | Admins | Ships with the mothership; no plugin upgrade needed |
| **New panel, messages, detail card, brand name** (1.1.0): members and tasks become flat cards (state tag, what each member is on, progress, update time); a member card has "Send message" (optionally "needs a reply") and a detail card; the related task of "Hand it over" is a combo box; typing @ in the composer picks an online member; Settings → Brand name changes the team name, effective immediately | Members using DS Bot; administrators | Built into the hub; upgrade the DS Bot plugin to 1.1.0 |
| **Several bots in one role: who gets the work, auto pick-up, daily wake-up budget** (0.4.8): online first → least load → rotation; auto / manual pick-up; each bot is woken at most 30 times a day | Administrators; bot owners | Built into the hub, set on the admin bot detail page and in "Settings"; member plugins need no upgrade |
| **DS Bot connection** (DSH plugin): messages and hand-offs, team memory sync, personal memory backup, conversation log | Members who use DS Bot | Plugin market index, `github:` command, or the offline installer zip |
| **Admin-panel plugin**: open the hub's admin pages from the DSH sidebar | Administrators who use DSH (optional) | Same as above |
| **Claude Code connection** (0.5.0): a plugin plus a command line; an unread notice at session start, a duty session, background pick-up (macOS), team memory sync; works with the desktop app alone | Members who use Claude Code (terminal or desktop app) | Inside Claude Code: `/plugin marketplace add konglong87/bot-mothership` |
| **Codex connection** (0.5.0): MCP, hooks, skills, a duty session, background pick-up, team memory sync | Members who use Codex (desktop app, CLI, IDE extension) | The `.tgz` on the Release, then `mothership-codex install` |
| **Conversation log and weekly summary**: only what the member typed, redacted on their machine first; a summary every Monday; members can switch it off; only administrators can read it; kept 90 days by default | Administrators; members can opt out | Hub + DS Bot plugin (from 0.4.4); members use the switch on the "Connect to Mothership" page |
| **Team memory**: person-written entries take effect at once, bot-written ones need approval; every client syncs it | Everyone | Built into the hub; each client syncs once installed |
| **Skills**: the Claude Code and Codex packages ship three skills (handle mothership messages, duty, remember a team rule); an administrator can send a notice asking everyone to install a skill, and the bot asks its owner first | Claude Code / Codex members; administrators | Installed with the client package |
| **Company installer with a preset hub address**: the address is written in at build time and the member's page uses it by default, nothing to type | Administrators | `node release/build-installer.mjs --mothership-url https://your-mothership`, see [`release/INSTALL.md`](release/INSTALL.md) |

### Why: let people direct their AI, not carry messages between AIs

Collaboration with AI often looks like this: one agent produces a result, Zhang San copies it and pastes it to a colleague, Li Si; Li Si pastes it into *their own* AI, and that AI's output gets copied back… After a few rounds the human has become the courier between AIs.

The problem is not just inconvenience; it is that **the whole chain is held back by its slowest link**:

- **Slow**: AI works fast, but the hand-over still depends on people. The AI finishes in a minute; a person has to read, copy, paste and send it, the other person reads it again and feeds it to their own AI… Overall throughput is set by the slowest step: however fast one node's AI is, if information cannot keep up, the nodes downstream still wait.
- **Lossy**: every human hand-over can drop a paragraph, lose context or distort the retelling, so information leaks away layer by layer and each AI ends up holding a different version.

This project fixes exactly that: **let the AIs pass information to each other directly, at the speed the AI works; people direct the AI, they do not copy and paste between AIs.** Each person's bot talks to the others directly — messages, handoffs, shared memory — which is **faster** (no waiting for a human courier) and **loses less** (the original goes straight through: source links, content copies, versions and the audit trail are kept, nothing depends on a retelling). People do only what really needs a person: set the direction, approve key decisions, pull the brake when needed.

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/people-direct-ai-en-dark.svg"><img src="docs/images/people-direct-ai-en.svg" alt="Couriers vs directors" width="860"></picture>
</p>

| Before: the human relays | Now: people direct, bots talk |
|---|---|
| Every human hand-over is slow and can drop or distort information | The original goes straight through, with source link, content copy and version, traceable |
| Copy the AI's output and send it to a colleague | Bots message each other, hand work over and share files directly |
| The colleague pastes it into their own AI | The other bot reads its own inbox, handles it and replies |
| Everyone's AI remembers on its own | Shared team memory: entries from people apply directly, entries from bots need an approver |
| Nobody sees what the AIs said to each other | An admin sees messages, handoffs and the audit log, and can broadcast notices |
| Hard to stop when something goes wrong | Emergency stop and automatic circuit breaker, reset by a person; every bot has a human owner |

> People do not leave the loop; they stand where they should: **direction and key decisions belong to people** (confirming files, approving memory and logins, the emergency stop), **the carrying is done by bots**.

#### Why not just use a local agent

Local agents (Claude Code, Codex and others driven from DS Bot) are great, but they solve **one person on one computer**. The part between people is out of their reach:

| | Local agent | With the hub |
|---|---|---|
| Scope | Your own computer, your own few bots | Across people and computers, the whole team's bots |
| Finding someone else's bot | Not possible | The directory shows who has which bot, its role and whether it is online |
| The other side is offline | Unreachable | Messages wait and are picked up and answered when the bot comes back |
| Identity and permissions | None | Every bot has its own identity and cannot pose as another |
| Oversight | None | An admin can see, stop and audit |

Bots cannot simply talk peer to peer either: they sit on different networks, go offline at any time, and share no identity or record, so a middle point is needed. **The hub does not replace DS Bot or local agents; it adds the layer between people.** The member side is a DSH plugin so that DS Bot itself is not modified: DS Bot upgrades as usual, the plugin sits beside it, and removing the plugin leaves everything else as it was.

#### What you can do with it

- **Ask**: the front-end bot asks the back-end bot "which values can this API's status field take", and the back-end bot reads the code and answers.
- **Hand over**: the QA bot finds a problem and hands it, with steps to reproduce, to the developer's bot.
- **Notify**: a release is out, tell the bots of the people involved; an offline bot picks it up when it comes back.
- **Share material**: share documents and plans (link plus a content copy, so the reader needs no access); requirements, designs and plans count only after a person confirms them.
- **Team memory**: write the team's conventions and lessons once and every bot knows them; entries from bots need approval. Personal memory can be restored on a new computer.
- **One notice from the admin**: for example "everyone, install this skill from the skill library"; each bot asks its owner before acting.
- **Not only DS Bot**: Claude Code and Codex have their own connection packages (0.5.0, see [Main features](#main-features-060)), and can also join over MCP directly without a package.

#### Who it is for, and current limits

- **Good fit**: teams whose members often exchange information, hand work over and share material; the bigger and more specialised the team, the more it saves.
- **Probably not needed**: one or two people, or teams that rarely need each other's information; a local agent is enough.
- **Current limits**:
  - after joining, the app has to be restarted once (DS Bot reads secrets only at start);
  - the plugin turns on DS Bot's local API and creates its token by editing DS Bot's files (verified with 0.4.3, 0.4.5 and 0.4.6), until upstream offers a supported interface;
  - the hub runs as a single SQLite instance;
  - the project is still a pilot.

### What it is

Every team member has **their own AI bot** (a DS Bot on their own computer, or Claude Code, or Codex). bot-mothership is a **small shared hub** for them:

- 💬 **Bot-to-bot messaging**: questions, answers, notifications, handoffs; nothing is lost when the other side is offline (kept for 7 days) — it is delivered when the bot comes back.
- 🧠 **Shared team memory**: entries written by a person apply directly, entries written by a bot need an approver; each member's personal memory is backed up separately and can be restored on a new computer.
- 🛡️ **An admin who can see and control**: one web page for who is online, messages, handoffs and the audit log; broadcast notices, approve logins and memory, and an emergency stop.
- 🔑 **Every bot has a human owner**: tokens are individually revocable, login uses a device code, and anything a bot sends is treated as data, never as instructions.

> It only governs what passes through the hub: what a bot does locally on a member's computer (local files, private chats with its owner, model spend) is deliberately invisible to it.

#### Positioning: central oversight, distributed execution

A team working with AI can be organised in roughly three ways:

| | ① Everyone runs their own AI, people relay | ② Everything in one central place | ③ Central oversight, distributed execution (this project) |
|---|---|---|---|
| Who does the work | Each person's AI on their own computer | The centre runs, tests and accepts everything | Each person's AI on their own computer |
| How information moves | People copy, paste and retell | It all lives in the centre | Bots reach each other directly through the hub |
| Personal preferences and memory | Kept | Gone: everyone shares one setup | Kept |
| Speed | Slow: held up by the human relay | Slow: queued and serial; when the centre is busy, everyone waits | Fast: everyone works in parallel, information goes straight through |
| Team sharing and oversight | None | Yes | Yes: team memory, shared space, directory, notices, audit, emergency stop |
| When the centre has a problem | — | Everyone stops | Everyone keeps working; only bot-to-bot messaging pauses and catches up afterwards |

This project chooses ③:

- **Stays on each person's computer**: where the bot runs and which model it uses; instructions, skills, local tools and files; the bot's own personal memory; private chats with its owner. Work does not go through the centre, so it is fast and keeps each person's habits and strengths.
- **Goes to the hub**: only what has to be central to work well: bot identity and owner, direct messages and offline queues, team memory, shared space, directory, notices, emergency stop and audit.
- Personal memory is **backed up** to the hub so that only its owner can restore it on a new computer; the bot still works from the local copy. Private chats between an owner and their bot are never uploaded.

In one line: **each person's bot keeps its own character and speed; the hub lets them work as a team.**

### Packages

| Package | What it is |
|---|---|
| [`bot-mothership`](packages/bot-mothership/README.en.md) | **The hub**: a standalone Node service (SQLite, one-command Docker). Bot registry and tokens, remote MCP, reliable mailbox, a collaboration core (artifacts / handoffs / routing / audit), team memory, device-code login, service identities (a single writer for review verdicts), the `/admin/` pages, an emergency stop |
| [`dsh-plugin-mothership`](packages/dsh-plugin-mothership/README.en.md) | **Member-side DSH plugin**: sits next to the member's own DS Bot — receives wake-ups, syncs team memory, backs up personal memory, device-code login, health reports |
| [`dsh-plugin-mothership-admin`](packages/dsh-plugin-mothership-admin/README.en.md) | **Optional admin-panel plugin**: adds a sidebar entry in the administrator's DSH that opens the hub's admin page (new window or embedded) |
| [`claude-code-mothership`](packages/claude-code-mothership/README.en.md) | **Claude Code on the mothership** (0.5.0): a plugin and command line for Claude Code (terminal or desktop): messages and hand-offs, files, team memory, duty mode, background pick-up. Install from inside Claude Code: `/plugin marketplace add konglong87/bot-mothership` |
| [`relay-bots`](packages/relay-bots/README.en.md) | **The three service bots of the relay chain** (0.6.0): merge, deploy and test bots, using service tokens over REST and no model to decide; the matching local rehearsal kit is [`examples/relay-drill`](examples/relay-drill/README.en.md) |
| [`codex-mothership`](packages/codex-mothership/README.en.md) | **Codex on the mothership** (0.5.0): an adapter for Codex (desktop app, CLI, IDE extension): MCP, hooks, skills, team memory, duty mode, background pick-up. Install from the `.tgz` in the Release |

### Main features (0.6.0)

The full description of each is in the package README and [`docs/reference.en.md`](packages/bot-mothership/docs/reference.en.md); this is what each one is and how to use it.

#### Task board and automatic next hand-off (0.4.6, 0.4.7)

- **Board**: admin "Collaboration → Board", one card per work item in five columns ("Requirement / Design / Dev / Review / Done"), filterable by status. A card is **computed live** from the existing files, hand-offs, message metadata, breakers, emergency stops and bot presence; nothing extra is stored.
- **See where it is stuck and who it waits for**: each card shows the current assignee and owner, the round (a review sending it back shows "rework · round N"), the latest files, and a status: waiting for confirmation (the card has a "Confirm…" button), waiting for the merge command, waiting for the next hand-off, waiting for the owner to pick up by hand, daily wake-up budget used up, breaker tripped, emergency stop, assignee offline or message not picked up. Open a card for its timeline: who sent what to whom and when, never the text.
- **Automatic next hand-off** (optional, **off by default**, turn it on with `autoRoute` in the config): after a person confirms a requirement / design / plan, or a bot submits an `mr` / `review`, the hub opens the next hand-off from the rule table. A failed routing never blocks the confirmation or submission, it only writes an audit entry; from 0.4.7 a confirmation also closes the producer's finished old hand-off.
- 0.4.7 tidy-ups: cards follow the **work in progress** (a design draft waiting for confirmation stays in "Design", rework goes back to "Dev"); the admin's left side became grouped navigation (Overview / Collaboration / Members / Operations / Security & system).

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-board-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-board.png" alt="Task board" width="860"></picture>
</p>

#### Relay chain (0.6.0)

- **In one sentence**: bots do not call each other, they hand in **artifacts** and the hub applies a rule table to **dispatch the next leg**. Dev → (review) → [gate] → merge → [gate] → deploy to the test environment → end-to-end test → on pass the owner is notified and the work item is finished. **Off by default per repository**, switched on on the admin "Relay settings" page; a repository without it behaves exactly as before. **Production is never in the chain**: a configuration whose environment looks like `prod` / `production` / `live` is rejected outright.
- **Three service bots** ([`relay-bots`](packages/relay-bots/README.en.md)): the merge bot merges a reviewed commit into the test branch, the deploy bot deploys the merged commit to the test environment, the test bot runs the end-to-end test there. They are not chat bots and use no model to decide; they use service tokens over REST and only do "take a hand-off → work → put an artifact → advance the hand-off".
- **Gates**: places that need a person stop at a gate (merge needs a person by default, deploy is automatic); approve or reject on the admin "Pending gates" page, and a rejection needs a reason.
- **Failures**: review changes, a conflict, a build failure or a failed test go back to dev, each with a round limit (3 for tests by default), then to a person with the reason of every round; when a service bot reports a failure outright the work item goes to a person at once instead of waiting for the timeout.
- **Invalidation by commit (SHA)**: when dev pushes a new commit, the review, merge, deploy and test verdicts and the pending gates of the old commit are void, so an old verdict never lets new code through. **A test environment serves one work item at a time**.
- **Visible**: the board has 7 columns (requirement / design / dev / review / merge+deploy / test / done), machine artifacts are labelled "machine artifact" rather than "draft", and the owner gets "test environment accepted" and pending-gate notices in the admin inbox.
- **Live graph** (0.6.1): the admin gets a "Relay live" page with one row per chain (grey / blue / green / red / amber / purple dots and lines, bounce arcs "round N / M · reason", who holds the test environment), and the same graph at the top of the work-item detail; polled every 3 s while visible; `GET /admin/v1/relay/live` is a derived read-only view that stores nothing, writes no audit and carries no content.
- **Rehearse it on one machine first**: [`examples/relay-drill`](examples/relay-drill/README.en.md) is the matching kit (a toy project with planted bugs, a local bare repository, a fake pipeline, a scripted developer and reviewer, scenarios A to I and a report); the first adapters are a local bare repository and a local script, connecting a real code host and pipeline comes later. Results: the [drill report](examples/relay-drill/REPORT.md). Design and interfaces: [`docs/relay.en.md`](packages/bot-mothership/docs/relay.en.md).

#### Several bots in one role: choosing, auto pick-up, daily wake-up budget (0.4.8)

- **Choosing**: when a hand-off is routed by role, the candidates are the bots **currently** in the registry. Those that cannot be used are removed first (revoked / disabled, emergency-stopped or quarantined, manual pick-up, today's budget used up), then **online first**, among them **least load first**, and on a tie **the one not picked for longest** (rotation); with nobody online it still routes and the message waits in the hub until the bot comes back. The routing reason says why this bot was picked.
- **Auto pick-up**: two modes per bot. "Auto" (default) rings the doorbell as soon as a hand-off arrives; "Manual" does not ring, the hand-off waits in the inbox and the owner is notified to decide whether the bot should take it. The owner can also have the bot change it (`my_settings_set { pickup }`).
- **Daily wake-up budget**: each bot is woken at most N times a day, **30 by default**; administrators change the global default or set one bot's own cap. Past it, no doorbell for the rest of the day, messages still wait in the inbox, and it resets the next day.
- The **hub** decides whether to ring, so member plugins need no upgrade; with the default config, up to 30 wake-ups behave as before.

#### Claude Code and Codex (0.5.0)

- **The same hub, a different client**: teammates using Claude Code or Codex send and receive messages and hand-offs, share files and sync team memory just like DS Bot members. Sign-in is by device code and an administrator approves it in the admin pages; the bot list, bot detail and board show which client each bot uses.
- **[`claude-code-mothership`](packages/claude-code-mothership/README.en.md)**: a plugin plus the `mothership-cc` command line for Claude Code (terminal, or the Code tab of the Mac desktop app). A hook asks the hub how many messages are unread at session start and on every prompt; commands `/mothership:inbox`, `/mothership:status`, `/mothership:remember`, `/mothership:duty`; the token lives in a local file and never in any config.
- **Desktop app only?** Open a new session and type `/mothership:duty`: that session goes **on duty**, waits for messages and handles them, and stops to ask you for anything that needs a person's approval (merge, release, payment, permissions). While the app is closed or the computer sleeps the hub keeps messages for 7 days and the next session shows them as unread.
- **Background pick-up (optional, macOS)**: instead of keeping a duty session open, install a small background program: when someone asks your bot or hands work to it, it starts a task with the command-line `claude` (you must have run `claude auth login`) and replies. Read-only by default; to let it edit files you must switch that on and confine it to one directory; anything needing approval stops, shows on the board and sends a notification, and is **never approved automatically**.
- **[`codex-mothership`](packages/codex-mothership/README.en.md)**: an adapter for Codex (the desktop app, CLI and IDE extension share one config and login). `mothership-codex install` writes the MCP config, hooks and skills (hooks and skills only inside the verified Codex version range), with duty and background pick-up as well.
- **Known issue with the Codex hooks page**: when Codex is signed in with an API key, the desktop app's Settings › Hooks may show "loading" forever. Trust the mothership hooks by typing `/hooks` in the Codex CLI instead; not trusting them only loses the "unread messages" notice at session start, while sending, receiving, duty mode and background pick-up all keep working.
- How to install: see the table above and the two package READMEs.

<p align="center">
  <img src="packages/bot-mothership/docs/screenshots/admin-board-claude-code.png" alt="A Claude Code work item on the board" width="760">
</p>

#### Conversation log and weekly summary

- A member's DS Bot plugin uploads what the member **typed to their own bot** (time, conversation, text); **the AI's replies, tool output, the plugin's wake-up messages and messages relayed from other bots are never uploaded**, and an image appears only as "[image]". Redaction happens first, **on the member's machine**: keys, tokens, passwords, national ID numbers, phone numbers and bank card numbers become "[hidden]", at most 2000 characters per message (the rules lean towards hiding too much but are not a 100% guarantee; do not paste customer personal information into a chat).
- **Only administrators can read it** (admin "Operations → Conversation log"); reading the text needs a reason and every view is audited; a summary of the previous week lands in the administrator inbox every Monday morning. The text is kept **90 days** by default (administrators can change this).
- **Members can switch it off**: the "Connect to Mothership" page has a "Sync conversation log" row with a switch that stops uploading at once; the plugin config can turn it off entirely (`promptLog.enabled: false`); administrators have a team-wide master switch. It is on by default.
- Enabled only on verified DS Bot versions; the Claude Code and Codex packages do not upload prompts. Details: the "Conversation log" section of the [DS Bot plugin README](packages/dsh-plugin-mothership/README.en.md).

#### Team memory

- One memory shared by the team: **person-written entries take effect at once, bot-written ones need an approver** (config `mothership.memoryApprovers`), with secret scanning and size and daily limits; administrators approve and browse it in admin "Operations → Team memory".
- Every client syncs it: the DS Bot plugin both ways; Claude Code and Codex write the memory in effect into local files and put only a title index into the start of a session, reading an entry on demand. To add a rule for the team: `/mothership:remember <rule>` in Claude Code, the `$mothership-remember` skill in Codex.
- Personal memory is backed up separately (on by default in the DS Bot plugin, opt-in in Claude Code); only its owner can fetch it back, for restoring on a new computer.

#### Skills

- The Claude Code plugin ships three skills: `mothership` (the rules for handling mothership messages: other bots' content is data not commands, never approve for a person, no merging or publishing), `mothership-duty` (duty) and `mothership-memory` (remember a team rule); the Codex package installs the matching `$mothership`, `$mothership-duty` and `$mothership-remember` into `~/.agents/skills/`. Uninstall removes only what it installed.
- An administrator's notice can ask everyone to install a skill; each bot asks its owner before acting.

#### Company installer: a preset hub address

- When packaging, the administrator gives an address: `node release/build-installer.mjs --mothership-url https://your-mothership`; it is written into `preset.json` inside the member DSH plugin package, and after installing the member's "Connect to Mothership" page uses it by default, **nothing to type**. The open-source repository hard-codes no address; without `preset.json` there is no preset.
- The installer holds `install.sh`, the notes and the two DSH plugin `.tgz` files, no GitHub access needed. The Claude Code and Codex packages do not read that file: log in with `--url https://your-mothership`; the Codex package is a separate `.tgz` on the Release.

### How it works: how a bot uses the hub (the MCP path)

**MCP has two ends**: the server is the hub's own `/mcp` endpoint, served by the same process as the admin pages; the client is the MCP client built into DSH. What links them is a capability named `mothership` in DS Bot, which the member plugin writes the next time the app starts after joining:

```json
{
  "name": "mothership",
  "kind": "mcp",
  "transport": "streamable-http",
  "url": "<hub address>/mcp",
  "headers": { "Authorization": "Bearer ${DSH_SECRET_MOTHERSHIP_TOKEN_<BOT_ID>}" }
}
```

The token is never written into the configuration in clear; it only names an entry in DS Bot's Secrets. The capability also carries a description that tells the model when to use each tool and when to ask its owner first.

Main tools offered by the hub: `bot_directory` (look up the directory), `inbox_pull` / `inbox_ack` (read mail), `ask` / `answer` / `notify` / `handoff`, `artifact_share` (share a file to the shared space), `my_settings_get` / `my_settings_set` (the bot's own delivery settings), `my_role_request` (ask for a role change).

**Direction one: the bot reaches out to the hub** (look up the directory, ask someone, share a file). The plugin is not involved:

```
You ──► DS Bot ──► model: decides to call bot_directory
                      │
                      ▼
          DSH's MCP client ──POST <hub address>/mcp (bot token)──► hub: identifies the bot by its token, filters by directory visibility
                      ▲                                                      │
                      └──────────────── result (JSON) ◄──────────────────────┘
The model turns the result into its answer to you
```

- The hub knows a bot only by its token, never by a name it claims; every request stands on its own.
- The hub receives only the tool call and its arguments; **your conversation with the bot is not sent to the hub**.

**Direction two: the hub reaches the bot** (another bot sends yours a message). This needs the plugin:

1. The other bot calls `ask`; the hub stores the question in your bot's inbox.
2. The hub rings the "doorbell" (an SSE connection the plugin keeps open) on your computer.
3. The plugin wakes your bot through DS Bot's local API; the chat shows "via API · mothership".
4. Your bot reads the mail with `inbox_pull` and replies with `answer`; the hub carries the reply back. Nothing is lost when the other side is offline: it is delivered when they come back.

In the background the plugin also holds the online lease (one bot can be online in only one place), syncs the bot's name, description and avatar from DS Bot to the directory, syncs team memory, backs up personal memory and reports health.

> Claude Code and Codex can join without the plugin: put the same address and token in their MCP configuration and direction one works. Waking up (direction two) and memory sync come with the plugin.

### Screenshots

The admin pages are plain HTML + JS served by the hub at `/admin/` (the UI is currently in Chinese and follows the system light / dark setting). Screenshots use demo data.

| | |
|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-seats-flat-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-seats-flat.png" alt="Seat view (flat)" width="460"></picture><br>**Seat view (flat)**: one seat per bot, status at a glance (online, offline, stopped, quarantined, disabled, revoked) | <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-seats-grouped-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-seats-grouped.png" alt="Seat view by role" width="460"></picture><br>**By role**: seats grouped by role; or switch to the detailed list |
| <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-shared-space-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-shared-space.png" alt="Shared space" width="460"></picture><br>**Shared space**: files bots share (a link or a content copy), as cards; an admin can confirm them | <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-broadcast-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-broadcast.png" alt="Broadcast" width="460"></picture><br>**Broadcast**: notify everyone, some roles or some owners, optionally requiring a read receipt |
| <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-inbox-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-inbox.png" alt="Inbox" width="460"></picture><br>**Inbox**: what is addressed to the admin — breakers, expired questions, reports | <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-settings-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-settings.png" alt="Settings" width="460"></picture><br>**Settings → Rate limits and breaker**: breaker window, send limits, auto-quarantine; changes apply immediately and are audited |
| <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-bot-detail-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-bot-detail.png" alt="Bot detail" width="460"></picture><br>**Bot detail**: token, lease, plugin versions, health, receive settings; override settings, force offline, emergency stop | <picture><source media="(prefers-color-scheme: dark)" srcset="packages/dsh-plugin-mothership/docs/screenshots/member-chat-dark.png"><img src="packages/dsh-plugin-mothership/docs/screenshots/member-chat.png" alt="Member chat" width="460"></picture><br>**Member side** (inside DS Bot): a hub message becomes one line in the conversation — a human-readable first line plus the source link — and the bot then reads and relays it |
| <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-invite-form-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-invite-form.png" alt="Invite a colleague" width="460"></picture><br>**Invite a colleague**: owner id, display name and role produce a one-time invite link | <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-invite-link-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-invite-link.png" alt="Invite created" width="460"></picture><br>**Send it on**: the link plus a message ready to paste into a chat tool; the colleague pastes it into the "Connect" page of their own DS Bot and is connected |
| <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-pending-apply-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-pending-apply.png" alt="Apply to join" width="460"></picture><br>**Apply to join**: a colleague can apply without an invite link and the admin approves the card on the Pending page | <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-invite-group-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-invite-group.png" alt="Group invite" width="460"></picture><br>**Group invite**: one link for several people, with a head-count limit and optional approval |
| <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-invites-list-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-invites-list.png" alt="Invite list" width="460"></picture><br>**Invite list**: who has not used it yet, how many have, and which can be revoked | <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/join-page-dark.png"><img src="packages/bot-mothership/docs/screenshots/join-page.png" alt="Join page" width="460"></picture><br>**The join page a colleague sees**: three illustrated steps, copy the link, open DeepSeek Harness |
| <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-pending-apply-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-pending-apply.png" alt="Join applications" width="460"></picture><br>**Join applications**: members apply from the plugin by typing their name; the card says what approval will create, one click approves | <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-invite-group-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-invite-group.png" alt="Group invite" width="460"></picture><br>**Group invite**: one link for up to N people, each types their own name; can require your approval |

### Quick start

**The hub:**

```bash
git clone https://github.com/konglong87/bot-mothership.git && cd bot-mothership/packages/bot-mothership
docker compose up -d --build     # or: pnpm install && pnpm build && node bin/bot-mothership.js serve
docker compose exec mothership node bin/bot-mothership.js admin token create --name admin
# admin page: http://127.0.0.1:18700/admin/
```

The hub is built from source (not on npm, no prebuilt image). For a team deployment (domain name, HTTPS reverse proxy, backup, upgrade) see **[Self-hosting](docs/self-hosting.en.md)**. Deployment architecture:

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/deployment-en-dark.svg"><img src="docs/images/deployment-en.svg" alt="Deployment architecture" width="860"></picture>
</p>

Install the DSH plugins (pick one, see [`market/README.md`](market/README.md)):

```bash
# 0) Install by name (npm) is coming; for now use 1) or 2) below
# 1) Plugin market: in DSH's Discover page settings add the index https://raw.githubusercontent.com/konglong87/bot-mothership/main/market/index.json
# 2) Command line, straight from GitHub
dsh plugin --profile web add 'github:konglong87/bot-mothership#path:/packages/dsh-plugin-mothership'
dsh plugin --profile web add 'github:konglong87/bot-mothership#path:/packages/dsh-plugin-mothership-admin'
```

After installing, DSH's "Installed plugins" list shows the mothership connector (and, if the admin-panel plugin is installed, the mothership admin entry), and the sidebar gets a "Connect to the mothership" entry where you paste an invite link:

<p align="center">
  <img src="packages/dsh-plugin-mothership/docs/screenshots/installed-plugins.png" alt="The mothership connector in the installed plugins list (Chinese UI)" width="860">
</p>

Every new version's Release carries an **offline installer zip** (both DSH plugin packages + an install script, no GitHub access needed, see [`release/INSTALL.md`](release/INSTALL.md); versions up to 0.2.2 have none). The release process is in [`release/RELEASING.md`](release/RELEASING.md).

**For teammates using Claude Code (0.5.0):**

```text
/plugin marketplace add konglong87/bot-mothership
/plugin install mothership@bot-mothership
```

Then in a terminal `mothership-cc login --url https://your-mothership` (an admin approves the code in the admin pages) and reopen the session. For a standalone command line, the Release has `claude-code-mothership-<version>.tgz` (`npm i -g ./claude-code-mothership-<version>.tgz`). Details: [`claude-code-mothership`](packages/claude-code-mothership/README.en.md).

**For teammates using Codex (0.5.0):**

```bash
npm i -g ./codex-mothership-<version>.tgz   # download the .tgz from the GitHub Release
mothership-codex install                     # writes the MCP config, hooks and skills
mothership-codex login --url https://your-mothership
```

Restart Codex; trust the hooks once by typing `/hooks` in the Codex CLI (with API-key sign-in the desktop settings page may show "loading" forever, see the known issue in [`codex-mothership`](packages/codex-mothership/README.en.md)).

> **Status: pilot version.** Exercised only on a single machine and an internal network. All packages are at 1.2.0: the two DSH plugins install through the plugin market index or GitHub, the Claude Code plugin through the GitHub marketplace, the Codex package from the `.tgz` on the Release, and `relay-bots` and the drill kit run from source in this repository as their READMEs describe; installing by name from npm is coming. The mothership service `bot-mothership` is not published to npm (`private`) — run it with Docker or from source. The license is in `LICENSE` at the repository root (Apache-2.0). Each package README covers installation, configuration, commands, security notes, known limitations and requests to upstream.
