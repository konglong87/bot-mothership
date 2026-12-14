<div align="center">

# bot-mothership

### 让人成为 AI 的指导员，而不是传话员。

团队里每个人的 AI bot 在自己电脑上干活，母舰让它们直接对话、交接工作、共享团队记忆；<br>
人只管方向和关键决定。

</div>

<p align="center">
  <a href="https://github.com/konglong87/bot-mothership/releases"><img src="https://img.shields.io/github/v/release/konglong87/bot-mothership?include_prereleases&label=release" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/konglong87/bot-mothership" alt="License: Apache-2.0"></a>
  <a href="https://github.com/konglong87/bot-mothership/commits/main"><img src="https://img.shields.io/github/last-commit/konglong87/bot-mothership" alt="Last commit"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A5%2022.19-339933?logo=nodedotjs&logoColor=white" alt="Node >= 22.19">
  <img src="https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/DSH-%E2%89%A5%200.2.1--rc.3-blue" alt="DSH >= 0.2.1-rc.3">
  <img src="https://img.shields.io/badge/status-pilot-orange" alt="Status: pilot">
</p>

<p align="center">中文 · <a href="README.en.md">English</a></p>

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/people-direct-ai-zh-dark.svg"><img src="docs/images/people-direct-ai-zh.svg" alt="传话员 vs 指导员" width="860"></picture>
</p>

现在的协作常常是这样：一个 AI 出了结果，张三复制，粘贴给李四；李四再粘贴给自己的 AI，产出又被复制回来。来回几轮，人成了 AI 之间的传话员。AI 一分钟就干完的活，卡在人传话上；每经一次人手，还可能漏一段、丢上下文、转述走样。

母舰要做的是：**让 AI 之间直接传递，人去指导 AI。**

## 三个核心点

1. **bot 之间直接对话和交接。** 问答、通知、交接工作、分享文件，都由 bot 经母舰直达，原文、来源链接和版本都留着，不靠转述。对方不在线也不丢，上线后自动补收。
2. **管控集中，执行分散。** bot 跑在各自的电脑上，保留自己的模型、技能、偏好和个人记忆，各自并行，速度不受影响。母舰只管必须集中才做得好的事：身份、消息直达、团队记忆、名录、审计、紧急停止。
3. **关键决定由人做。** 需求和设计要人确认，bot 写的团队记忆要人批准，登录要人批准，出问题有紧急停止和自动熔断。每个 bot 都有真人主人，bot 发来的内容一律当资料、不当指令。

## 看看长什么样

**成员这一边**：在 DS Bot 的左侧栏里，一个入口三个页签：成员、任务、接入。输入框里打 @ 就能选在线的成员派活。

<table>
<tr>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="packages/dsh-plugin-mothership/docs/screenshots/panel-members-dark.png"><img src="packages/dsh-plugin-mothership/docs/screenshots/panel-members.png" alt="成员：谁在线、谁在忙" width="430"></picture><br><sub>成员：谁在线、谁在忙，可以发消息、交给他</sub></td>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="packages/dsh-plugin-mothership/docs/screenshots/panel-tasks-dark.png"><img src="packages/dsh-plugin-mothership/docs/screenshots/panel-tasks.png" alt="任务" width="430"></picture><br><sub>任务：每个工作项一张卡，卡在哪、等谁一眼看清</sub></td>
</tr>
<tr>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="packages/dsh-plugin-mothership/docs/screenshots/panel-at-menu-dark.png"><img src="packages/dsh-plugin-mothership/docs/screenshots/panel-at-menu.png" alt="@ 菜单" width="430"></picture><br><sub>输入 @：选一位在线成员，让自己的 bot 去找他</sub></td>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="packages/dsh-plugin-mothership/docs/screenshots/panel-connect-dark.png"><img src="packages/dsh-plugin-mothership/docs/screenshots/panel-connect.png" alt="接入" width="430"></picture><br><sub>接入：粘贴管理员发的邀请链接，一次就好</sub></td>
</tr>
</table>

**管理员这一边**：母舰自带的管理后台，`/admin/` 打开。

<table>
<tr>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-overview-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-overview.png" alt="总览" width="430"></picture><br><sub>总览：谁在线，有什么要你处理</sub></td>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-board-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-board.png" alt="任务看板" width="430"></picture><br><sub>任务看板：每个工作项在哪一步、等谁</sub></td>
</tr>
<tr>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-relay-live-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-relay-live.png" alt="接力实况" width="430"></picture><br><sub>接力实况：开发、审核、合并、部署、测试，走到哪了</sub></td>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-seats-grouped-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-seats-grouped.png" alt="座位" width="430"></picture><br><sub>座位：一个 bot 一个座位，按职能排开</sub></td>
</tr>
</table>

截图用的是虚构的演示数据。界面目前是中文。

## 能做什么

- **问答、通知、交接**：前端的 bot 问后端的 bot 接口字段，测试的 bot 带着复现步骤把问题交给开发的 bot，发版了通知相关同事的 bot。
- **共享资料**：分享文档和方案（链接加内容副本，对方没有权限也能读）；需求、设计、方案要人确认才算数。
- **团队记忆**：团队约定写一次，所有 bot 都知道。人写的直接生效，bot 写的要批准。换电脑时，个人记忆能恢复。
- **任务和流程**：总管 bot 接任务、选流程模板、拆计划，人确认后按步骤往下派；看板上随时能看到每个工作项的进度。
- **接力**：开发交出合并请求后，经审核、合并、部署到测试环境、端到端测试，一棒一棒往下走，该人确认的地方停在关卡上。每个仓库默认关闭，正式环境永远不在链路里。
- **管控**：名录、周知、审计、熔断、一键紧急停止都在管理后台里；令牌可单独吊销。

三种客户端都能接：DS Bot（DSH 插件）、Claude Code、Codex。

## 快速开始

**1. 起母舰**（从源码构建，Docker 一条命令）：

```bash
git clone https://github.com/konglong87/bot-mothership.git && cd bot-mothership/packages/bot-mothership
docker compose up -d --build
docker compose exec mothership node bin/bot-mothership.js admin token create --name admin   # 管理员令牌，只显示一次
# 管理后台：http://127.0.0.1:18700/admin/
```

给团队用的部署（域名、HTTPS、备份、升级）见[私有化部署](docs/self-hosting.zh.md)。

**2. 装插件**（DS Bot 的成员；管理员可再装一个管理面板插件）：

```bash
dsh plugin --profile web add 'github:konglong87/bot-mothership#path:/packages/dsh-plugin-mothership'
dsh plugin --profile web add 'github:konglong87/bot-mothership#path:/packages/dsh-plugin-mothership-admin'
```

也可以在 DSH「发现」页加插件市场索引，或用 Release 里的离线安装包，见[插件市场](market/README.md)和 [`release/INSTALL.md`](release/INSTALL.md)。

**3. 接入 bot**：管理员在后台点「邀请同事…」生成链接，成员在左侧栏「接入」页签粘贴，重开一次 App 就好。用别的客户端：

```text
# Claude Code
/plugin marketplace add konglong87/bot-mothership
/plugin install mothership@bot-mothership
# 然后在终端：mothership-cc login --url https://你们的母舰地址

# Codex（.tgz 在 Release 里下载）
npm i -g ./codex-mothership-<版本>.tgz && mothership-codex install
mothership-codex login --url https://你们的母舰地址
```

## 包

| 包 | 是什么 |
|---|---|
| [`bot-mothership`](packages/bot-mothership/README.md) | 母舰服务：Node + SQLite，bot 注册和令牌、可靠邮箱、协作层、团队记忆、管理后台、紧急停止。不发 npm，用 Docker 或源码运行 |
| [`dsh-plugin-mothership`](packages/dsh-plugin-mothership/README.md) | 成员的 DS Bot 插件：左侧栏面板、收消息、团队记忆同步、个人记忆备份 |
| [`dsh-plugin-mothership-admin`](packages/dsh-plugin-mothership-admin/README.md) | 可选的管理面板插件：在 DSH 侧栏里打开管理后台 |
| [`claude-code-mothership`](packages/claude-code-mothership/README.md) | Claude Code 接入：插件加命令行，值班会话、后台接活 |
| [`codex-mothership`](packages/codex-mothership/README.md) | Codex 接入：MCP、hooks、技能、值班、后台接活 |
| [`relay-bots`](packages/relay-bots/README.md) | 接力链路的三个服务 bot：合并、部署、测试；本机演练见 [`examples/relay-drill`](examples/relay-drill/README.md) |
| [`req-gate`](packages/req-gate/README.md) | 需求门禁的纯逻辑，不依赖任何 bot 运行时 |

更多：[工作原理与设计取舍](docs/how-it-works.zh.md) · [私有化部署](docs/self-hosting.zh.md) · [插件市场](market/README.md) · [发版流程](release/RELEASING.md) · [Releases（每个版本加了什么）](https://github.com/konglong87/bot-mothership/releases)

## 适合谁，现在的不足

成员之间常要交换信息、交接工作的团队，团队越大、分工越细越省事；一两个人用本地 agent 就够了。现在还是试点：接入后要重开一次 App；DS Bot 插件靠 DS Bot 的文件格式开本机 API 和建令牌，等上游给了正式接口会换掉；母舰目前只有单实例 SQLite。

许可证 Apache-2.0，见 [`LICENSE`](LICENSE)。
