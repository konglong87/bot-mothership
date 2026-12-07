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
  <a href="market/README.md">插件市场</a> ·
  <a href="https://github.com/konglong87/bot-mothership/releases">Releases</a>
</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-overview-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-overview.png" alt="管理后台总览 / Admin overview" width="860"></picture>
</p>

---

<a id="中文"></a>

## 中文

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
- **不只 DS Bot**：Claude Code、Codex 不装插件，直接按 MCP 连母舰也能加入。

#### 适合谁，现在的不足

- **适合**：成员之间经常要交换信息、交接工作、共享资料的团队。团队越大、分工越细，越省事。
- **不太需要**：一两个人，或者很少需要对方信息的团队，用本地 agent 就够了。
- **现在的不足**：
  - 接入后要重开一次 App（DS Bot 只在启动时读密钥）；
  - 插件自动开启 DS Bot 本机 API、自动建令牌，依赖 DS Bot 的文件格式（验证过 0.4.5、0.4.5、0.4.6），等上游提供正式接口后会换掉；
  - 母舰目前只有单实例 SQLite；
  - 项目还在试点阶段。

### 它是什么

团队里每个成员都有**自己的 AI bot**（跑在自己电脑上的 DS Bot）。bot-mothership 是一个**团队共用的小中枢**：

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
| [`codex-mothership`](packages/codex-mothership/README.md) | **Codex 接入母舰**（0.5.0）：Codex（桌面版、命令行、IDE 扩展）的适配器：MCP、hooks、技能、团队记忆、值班、后台接活。用 Release 里的 `.tgz` 装 |

```
 成员的电脑                                              团队共用
 DSH ── ds-bot ── dsh-plugin-mothership ──(SSE 门铃 / REST / MCP)──►  bot-mothership ◄── 管理员浏览器（/admin/）
                                                                          ▲                 ▲
                                                                  审核服务（服务身份）   dsh-plugin-mothership-admin
```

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

装好以后，DSH 的「已安装插件」里能看到「母舰连接器」（管理员装了管理面板插件的话还会看到「母舰管理后台」），侧栏多一个「接入母舰」入口，粘贴邀请链接就能接入：

<p align="center">
  <img src="packages/dsh-plugin-mothership/docs/screenshots/installed-plugins.png" alt="已安装插件里的母舰连接器" width="860">
</p>

每个新版本的 Release 还会附一个**离线安装包 zip**（两个插件的安装包 + 安装脚本，不用连 GitHub，见 [`release/INSTALL.md`](release/INSTALL.md)）；这从下一个版本开始。发版流程见 [`release/RELEASING.md`](release/RELEASING.md)。

> **状态：试点版本**。只在本机和内网验证过。两个 DSH 插件的当前版本是 0.5.0，通过插件市场索引或 GitHub 安装，npm（按名字安装）即将提供；母舰服务 `bot-mothership` 不发 npm（`private`），用 Docker 或源码运行。许可证见仓库根目录的 `LICENSE`（Apache-2.0）。每个包的 README 有安装、配置、命令、安全说明、已知限制和请上游补的接口清单。

---

<a id="english"></a>

## English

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
- **Not only DS Bot**: Claude Code and Codex can join over MCP directly, without the plugin.

#### Who it is for, and current limits

- **Good fit**: teams whose members often exchange information, hand work over and share material; the bigger and more specialised the team, the more it saves.
- **Probably not needed**: one or two people, or teams that rarely need each other's information; a local agent is enough.
- **Current limits**:
  - after joining, the app has to be restarted once (DS Bot reads secrets only at start);
  - the plugin turns on DS Bot's local API and creates its token by editing DS Bot's files (verified with 0.4.5, 0.4.5 and 0.4.6), until upstream offers a supported interface;
  - the hub runs as a single SQLite instance;
  - the project is still a pilot.

### What it is

Every team member has **their own AI bot** (a DS Bot on their own computer). bot-mothership is a **small shared hub** for them:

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
| [`codex-mothership`](packages/codex-mothership/README.en.md) | **Codex on the mothership** (0.5.0): an adapter for Codex (desktop app, CLI, IDE extension): MCP, hooks, skills, team memory, duty mode, background pick-up. Install from the `.tgz` in the Release |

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

Every new version's Release also carries an **offline installer zip** (both plugin packages + an install script, no GitHub access needed, see [`release/INSTALL.md`](release/INSTALL.md)); this starts with the next version. The release process is in [`release/RELEASING.md`](release/RELEASING.md).

> **Status: pilot version.** Exercised only on a single machine and an internal network. The two DSH plugins are at 0.5.0 and install through the plugin market index or GitHub; installing by name from npm is coming. The mothership service `bot-mothership` is not published to npm (`private`) — run it with Docker or from source. The license is in `LICENSE` at the repository root (Apache-2.0). Each package README covers installation, configuration, commands, security notes, known limitations and requests to upstream.
