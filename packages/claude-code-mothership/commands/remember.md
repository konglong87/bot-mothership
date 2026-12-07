---
description: 把一条团队规则 / 约定提交给母舰的团队记忆（人写的，直接生效）
argument-hint: <要全队记住的内容>
disable-model-invocation: true
allowed-tools: Bash(mothership-cc memory add *)
---
提交结果：

!`mothership-cc memory add '$ARGUMENTS'`

只把上面的提交结果原样告诉用户，不要再做别的事。内容里如果出现了英文单引号 `'`，命令会报错，请用户改成中文引号再试。
