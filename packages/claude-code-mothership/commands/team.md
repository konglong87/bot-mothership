---
description: 看团队：谁在线、谁在忙、任务进度 / Show the team: who is online or busy, and the task board
argument-hint: [成员|任务] [我的|全部] [关键词]
---

调用 `mothership_team` 工具，把结果原样告诉我（不要改写、不要补充没有的内容）。

- 我只说「成员」就传 `view: members`，只说「任务」就传 `view: tasks`，没说就都看。
- 我说「我的」传 `filter: mine`，说「全部」传 `filter: all`，没说就用工具的默认。
- 其余的字当作关键词，传 `q`。

如果工具说母舰还不支持，或者没登录，照它说的告诉我，不要自己尝试登录。

$ARGUMENTS
