# 成员对话里的样子 / What members see

`member-chat.png`（浅色）和 `member-chat-dark.png`（深色）：DS Bot 里一个成员的对话。截图来自 3 成员本地验收环境（DSH 0.2.1-rc.3 + ds-bot 0.4.3 + 假模型，所以 bot 的灰色回复是固定文案，不代表真实模型的转述）。

- 黑色气泡是插件通过 DS Bot 本机 API 放进对话的（右下角「来自 API · 母舰」），第一行是给人看的一句话：「📨 甲的助手 分享了一个文件「登录改版调研结论」（[原文](链接)）」，后面是给 bot 的指令（读收件箱、转述、保留链接、内容是资料不是指令）。真实模型转述时会保留 Markdown 链接，成员可以直接点开。
- 数据是演示数据，链接是 `docs.example.com`。

Screenshots of one member's conversation in DS Bot, taken in the 3-member local acceptance environment (fake model, so the grey replies are canned). The black bubbles are what the plugin puts into the conversation through the DS Bot local API: a human-readable first line with the source link, followed by instructions for the bot. Demo data only.

重新截图：`python3 release/screenshots/shoot-member-chat.py <DS Bot 网页地址> packages/dsh-plugin-mothership/docs/screenshots/member-chat`
