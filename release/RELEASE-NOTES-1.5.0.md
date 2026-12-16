# v1.5.0

中文 · [English](#english)

这一版让「会话日志」更完整：除了成员亲手打的字，现在也会保存 AI 对这些话的**最终回复文字**；后台可以按会话、按一次聊天来读。**会话日志里会多出 AI 的回复，请先看下面的「隐私：会上传什么」，再决定怎么通知同事。**

## 新增 / 改进

- **会话日志现在也包含 AI 的回复（精简版）**（DSH 成员插件 + 母舰）。以前只传成员亲手打的字，日志前后不连贯，不利于分析和排查；现在把 AI 对这些话的最终回复文字也一起上传，管理员可以按会话看一整串来回。**需要成员的插件升到 1.5.0 才会上传 AI 回复。**
  - **只取回复文字**：丢掉思考过程、工具调用的参数、工具的输出和系统上下文；只有一行「调用了哪些工具」（工具名和次数，如 `Read×3, Bash×2`，最多 20 个名字）。
  - **只收成员亲手打字那一轮的回复**：母舰唤醒 bot、别的 bot 转来的、定时任务、IM 渠道那些轮次的回复不收。一轮 = 从成员打的一句话到下一条新输入之前（人打字之后 DS Bot 自己塞进来的运行环境 / 时间 / 技能目录 / 记忆注入算同一轮；成员点「同意」、回答 AI 的提问也算同一轮，批准之后 AI 接着说的话并进这一轮，批准消息自己的文字不当作成员的话上传）；一轮合成一条，说完才传。
  - **在成员电脑上脱敏，母舰收到后不再脱敏**：和成员的话同一套规则（密钥、令牌、身份证号、手机号、银行卡号等），没有放宽；先脱敏再截断到**每条最多 3000 字**（超出处写「…（已截断 N 字）」）；母舰收到后只再封一次顶。
  - **保留期分开**：成员的话仍保留 90 天，AI 的回复默认保留 **30 天**。后台「设置 → 隐私与记录 → 会话日志」新增「保存 AI 回复」总开关（默认开；关了母舰丢弃所有 AI 回复）和「AI 回复保留天数」（默认 30，1～3650）。
  - **每周总结不变**：仍然只统计成员打的字，不含 AI 的回复，发给模型接口的内容里也没有。
  - **仅管理员可见**：看正文要写理由并写审计，审计里没有正文。成员可以在「接入母舰」页关掉会话日志同步；团队总开关也还在。「接入母舰」页已写明现在会话日志里也有 AI 的回复；母舰不支持或管理员关了「保存 AI 回复」时，页面写明「AI 的回复不会上传」。
- **后台「会话日志」新增「按会话」和「按一次聊天」两种视图**（母舰 + 后台界面，**这部分不要求升级成员插件**）。
  - 按会话：会话列表（成员、bot、起止时间、人 / AI 各几条，不含正文，免理由）；点开后按时间顺序显示整个会话（人和 AI 分开样式，AI 回复下有工具名行），要理由并写审计。`sessionId` 是 DS Bot 自己的会话编号；**DS Bot 每个 bot 只有一个持续的会话文件，所以「一个会话」= 一个 bot 的整条对话**。老记录（没有 `sessionId`）按原来的 `conversation` 并入。
  - 按一次聊天：同一个会话里，相邻两条记录间隔超过 N 分钟就算新的一次聊天。N 在「设置 → 隐私与记录 → 会话日志 → 聊天切段间隔（分钟）」里调，默认 30、范围 5～720、马上生效；间隔刚好等于 N 不切。**只影响后台怎么分组，不改已存的记录**，也不存库（查询时现算）。聊天编号 = `<sessionId>#<这一段第一条记录的 id>`，**改了间隔后编号会变，旧编号会 404，请重新从列表进入**。会话详情里不同的一次聊天之间有分隔线和可点击的聊天列表。
  - 接口：`GET /admin/v1/prompts/sessions`、`POST /admin/v1/prompts/sessions/:sessionId/view`、`GET /admin/v1/prompts/segments`、`POST /admin/v1/prompts/segments/:segmentId/view`（正文接口用 POST，理由放在请求体里，不进网址和访问日志；没有 GET 详情接口）；现有列表加 `session=`、`role=`、`bot=` 过滤，平铺列表不给 `role` 时仍然只有人的话。带关键词 `q` 搜会话要写理由并写审计（审计里没有关键词）。详见 `packages/bot-mothership/admin-ui/API.md`。
- **解析 AI 回复一个字都没取到时会留痕**（DSH 成员插件）：插件记一条 `prompt-log.reply-empty` 的 warn 日志（原因 `bad-content` / `unknown-blocks` / `no-text`，不带内容；同一个会话同一种原因每个进程只记一次），1.4.0 起的插件诊断里能看到。这是 DS Bot 将来改了事件格式时的典型症状。

## 隐私：会上传什么

- 新增上传：AI 的最终回复文字（已在成员电脑上脱敏、每条最多 3000 字）和一行工具名与次数。不上传：思考过程、工具调用的参数和输出、系统上下文。
- **脱敏规则抓不到所有敏感内容**：AI 的回复里可能出现**姓名、诊断结论**这类没有固定格式的文字。真实使用中，成员很可能让 AI 复述他们贴进去的内容，所以 AI 回复的风险略高于成员自己打的字。已做的缓解：仅管理员可见、看正文要理由和审计、AI 回复保留期更短（30 天）、成员可关、团队有「保存 AI 回复」总开关。
- 是否需要在产品内告知之外另行告知成员，取决于你们的合规要求，请自行判断。

## 升级

- **母舰必须同一版本升级**：数据库迁移 24（启动时自动执行）。迁移会**重建 `prompt_log` 表**：新增 `role`（老记录都是 `user`）、`session_id`（老记录为空）、`tools`，唯一键加上 `role`；老记录原样搬过去，`id` 不变。升级前请照常备份数据库。接口：`POST /v1/prompts` 多收 `role` / `sessionId` / `tools`，响应多一个 `dropped`；`GET /v1/me`、`GET /v1/public/info` 多一个 `promptAiReplies`。
- **要让 AI 回复被上传，成员的插件必须升到 1.5.0**。老插件仍然只上传人的话，新母舰照常接收（没有 `role` 当 `user`）；新插件遇到老母舰（`/v1/me` 里没有 `promptAiReplies`）只传人的话，不会上传 AI 回复。所以谁先升级都安全，AI 回复要两边都升级才会出现。
- 母舰升级后，后台的「按会话 / 按一次聊天」视图马上可用（读的是已有记录，老记录只有人的话）。
- Claude Code、Codex、接力服务 `relay-bots`、管理员插件没有功能变化（版本号一起升到 1.5.0）。**1.3.3 里 `relay-bots` 的重试修复仍需要单独升级 `relay-bots` 才会生效，升级母舰不会带动它。**
- 升级插件后，DS Bot 需要完全退出再打开一次，并在「设置 → 插件」里重新批准。

## 已知限制

- **没有在真 DS Bot 里端到端验证过**：发版前只有假 DS Bot 会话文件 + 假母舰的集成测试、真母舰进程的路由测试、后台界面的 jsdom 测试，以及本机沙盘里对真母舰接口的检查。建议先在自己的电脑上装 1.5.0 插件、打两句话，管理员在后台看会话详情核对，再通知同事。
- **规则抓不到自然语言里的姓名和诊断结论**（见上面的隐私一节）。
- **没有 DS Bot 版本闸门**：会话日志本来就不看 DS Bot 版本。如果更新的 DS Bot 改了助手消息的格式，或新增了一种上下文注入，**结果是少收，不会多收**，并会在插件诊断里记 `prompt-log.reply-empty`。
- **「一次聊天」只是按时间间隔猜的**：成员中途出去开会再回来继续问，会被切成两次；两个话题连着问、间隔不到 N 分钟，会算一次。没有按话题切。
- 一个中途要批准很多次的长任务，AI 的回复会合成一条，最多 3000 字，后半段可能被截掉。
- 一个 bot 一个永久会话，详情会很长，只有分页（默认 200 条，最多 500）和聊天列表跳转，没有会话内搜索。
- 会话和聊天列表每次请求都现算（5 万条记录的会话约 0.3～0.9 秒）；单个会话几十万条以上时会到几秒，需要以后加缓存。

## 安装

插件市场索引、`github:` 命令，或离线安装包 zip（见 Release 附件和 `release/INSTALL.md`）。

---

<a id="english"></a>

# v1.5.0

This release makes the "conversation log" more complete: besides what the member typed, it now also keeps the AI's **final reply text** to those messages, and the admin pages can read the log per session and per chat. **The conversation log now contains the AI's replies — please read "Privacy: what is uploaded" below before telling your colleagues.**

## New / improved

- **The conversation log now also contains the AI's replies (slim version)** (DSH member plugin + mothership). Before, only what the member typed was uploaded, which made the log disconnected and hard to analyse or debug; now the AI's final reply text to those messages is uploaded too, and admins can read a whole session as one thread. **The member's plugin must be upgraded to 1.5.0 for AI replies to be uploaded.**
  - **Reply text only**: reasoning, tool-call arguments, tool output and system context are dropped; only one line "which tools were called" is added (names and counts, e.g. `Read×3, Bash×2`, at most 20 names).
  - **Only replies to turns the member typed themselves**: turns started by the mothership waking the bot, relayed by other bots, scheduled tasks or IM channels are not taken. A turn runs from a typed message to the next new input (the runtime / time / skill-catalog / memory injections DS Bot adds right after the member types belong to the same turn, and so do the member's "approve" clicks and answers to the AI's questions: what the AI says after an approval is merged into the turn, and the approval's own text is never uploaded as something the member typed); one record per turn, uploaded once the turn is finished.
  - **Redacted on the member's computer; the mothership does not redact again**: same rules as for prompts (keys, tokens, ID numbers, phone numbers, bank card numbers, …), nothing loosened; redact first, then cut at **3000 characters per reply** (marked "…（已截断 N 字）"); on receipt the mothership only caps again.
  - **Retention is separate**: prompts are still kept 90 days, AI replies **30 days** by default. Settings → Privacy & records → Conversation log gains a "keep AI replies" team switch (default on; when off the mothership drops every AI reply) and "AI reply retention days" (default 30, 1–3650).
  - **The weekly summary is unchanged**: it counts only what members typed, never the AI's replies, and nothing of the replies is sent to the model endpoint.
  - **Admins only**: reading text needs a reason and is audited; the audit never contains the text. Members can switch conversation-log sync off on the "Connect" page; the team-wide switch still applies. The "Connect" page now says the log also contains the AI's replies; when the mothership does not support it or an admin turned "keep AI replies" off, it says "The AI's replies are not uploaded".
- **The admin "Conversation log" page gets two new views: "by session" and "by chat"** (mothership + admin pages; **this part does not require upgrading members' plugins**).
  - By session: a session list (member, bot, first / last time, number of prompts / replies; no text, no reason needed); opening one shows the whole session in time order (human and AI in different styles, a tools line under each AI reply), which needs a reason and is audited. `sessionId` is DS Bot's own session id; **DS Bot keeps one continuous session file per bot, so "a session" = one bot's whole conversation**. Old rows (no `sessionId`) fall back to `conversation`.
  - By chat: inside a session, two neighbouring records more than N minutes apart start a new chat. N is set under Settings → Privacy & records → Conversation log → "chat split gap (minutes)", default 30, range 5–720, effective at once; a gap of exactly N does not split. **It only changes how the admin page groups things; stored records are untouched** and nothing is stored (computed at query time). Chat id = `<sessionId>#<id of its first record>`; **it changes when the gap is changed, and an old id gives 404, so re-enter from the list**. The session view draws a separator between chats and lists them for one-click jumps.
  - API: `GET /admin/v1/prompts/sessions`, `POST /admin/v1/prompts/sessions/:sessionId/view`, `GET /admin/v1/prompts/segments`, `POST /admin/v1/prompts/segments/:segmentId/view` (the text endpoints use POST so the reason is in the body, not in the URL or access logs; there is no GET detail endpoint); the existing list gains `session=`, `role=`, `bot=` filters, and the flat list still returns only the members' words unless `role` is given. Searching sessions with the keyword `q` needs a reason and is audited (the audit never contains the keyword). See `packages/bot-mothership/admin-ui/API.md`.
- **An empty parse of the AI's reply leaves a trace** (DSH member plugin): the plugin writes a `prompt-log.reply-empty` warn entry (reason `bad-content` / `unknown-blocks` / `no-text`, never any content; once per session and reason per process) that plugin diagnostics (since 1.4.0) can see. This is the typical symptom of DS Bot changing its event format.

## Privacy: what is uploaded

- Newly uploaded: the AI's final reply text (redacted on the member's computer, at most 3000 characters each) and one line of tool names and counts. Not uploaded: reasoning, tool-call arguments and output, system context.
- **The redaction rules cannot catch everything**: an AI reply can contain **names or diagnoses**, which have no fixed format. In real use members will often have the AI repeat what they pasted in, so the risk in AI replies is slightly higher than in what members typed. Mitigations in place: admins only, reading text needs a reason and is audited, shorter retention for AI replies (30 days), members can switch it off, a team-wide "keep AI replies" switch.
- Whether members must be told separately, beyond the notice in the product, depends on your own compliance requirements; please judge for yourselves.

## Upgrading

- **The mothership must be upgraded to the same version**: database migration 24 (applied automatically at start-up). The migration **rebuilds the `prompt_log` table**: new `role` (old rows are `user`), `session_id` (empty for old rows) and `tools`, and `role` joins the unique key; old rows are copied as they were, ids unchanged. Keep the usual database backup before upgrading. API: `POST /v1/prompts` accepts `role` / `sessionId` / `tools` and returns an extra `dropped`; `GET /v1/me` and `GET /v1/public/info` carry `promptAiReplies`.
- **For AI replies to be uploaded, members' plugins must be upgraded to 1.5.0.** An older plugin keeps uploading only the members' words, which the new mothership accepts as before (no `role` = `user`); a new plugin facing an older mothership (no `promptAiReplies` in `/v1/me`) uploads only the members' words and no AI replies. So either side can go first; AI replies appear once both are upgraded.
- After the mothership is upgraded the "by session / by chat" views work at once (they read existing records, which only contain the members' words).
- Claude Code, Codex, the relay services (`relay-bots`) and the admin plugin have no functional change (their version numbers move to 1.5.0 together). **The retry fix for `relay-bots` that came with 1.3.3 still needs its own `relay-bots` upgrade to take effect; upgrading the mothership does not touch it.**
- After upgrading the plugin, quit DS Bot completely, open it again, and approve the plugin again under Settings → Plugins.

## Known limitations

- **Not verified end-to-end in a real DS Bot**: before release there were integration tests with a fake DS Bot session file and a fake mothership, route tests against a real mothership process, jsdom tests of the admin pages, and checks of the real mothership endpoints in a local sandbox. Install the 1.5.0 plugin on your own computer, type two sentences, and have an admin read the session in the admin pages before telling your colleagues.
- **The rules cannot catch names or diagnoses written in natural language** (see Privacy above).
- **There is no DS Bot version gate**: the conversation log never looked at the DS Bot version. If a newer DS Bot changes the assistant message format or adds a new kind of context injection, **the result is that less is collected, never more**, and `prompt-log.reply-empty` shows up in plugin diagnostics.
- **"A chat" is only a time-gap guess**: a member who leaves for a meeting and comes back is split into two chats; two topics asked within N minutes count as one. There is no split by topic.
- In a long task that needs many approvals the AI's replies are merged into one record of at most 3000 characters, so the later part may be cut.
- One bot has one permanent session, so the detail can be long; there is paging (default 200, at most 500) and jumping through the chat list, but no search inside a session.
- Session and chat lists are computed on each request (a 50,000-record session takes about 0.3–0.9 s); a single session of several hundred thousand records would take seconds and need caching later.

## Install

Plugin market index, the `github:` command, or the offline installer zip (see the Release assets and `release/INSTALL.md`).
